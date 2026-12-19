'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { FlaskConical, ScanLine, X } from 'lucide-react';
import { Button, Select, Textarea, Input } from '@enterprise-hms/ui';
import { authApi, laboratoryApi, radiologyApi, invalidateClientGetCache } from '@/lib/api';
import { usePermissions } from '@/lib/permissions';

type Priority = 'ROUTINE' | 'URGENT' | 'STAT';

const MODALITIES = ['X-RAY', 'ULTRASOUND', 'CT', 'MRI', 'ECG', 'ECHO', 'MAMMOGRAPHY'];

/**
 * Lets the doctor order lab tests and scans from the consultation. Orders are linked to this
 * visit, appear in the lab / radiology worklists, and add charges to the patient's bill.
 */
export default function OrderTestsPanel({
  patientId,
  encounterId,
  doctorId,
  disabled,
  onOrderPlaced,
}: {
  patientId: string;
  encounterId: string;
  doctorId?: string;
  disabled?: boolean;
  onOrderPlaced?: () => void | Promise<void>;
}) {
  const { can } = usePermissions();
  const canOrderLab = can('opd.orders.create') || can('laboratory.orders.create');
  const canOrderScan = can('opd.orders.create') || can('radiology.orders.create');
  const [modules, setModules] = useState<string[]>([]);
  const [catalog, setCatalog] = useState<any[]>([]);
  const [catalogLoading, setCatalogLoading] = useState<boolean>(true);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<any[]>([]);
  const [priority, setPriority] = useState<Priority>('ROUTINE');
  const [notes, setNotes] = useState('');
  const [scan, setScan] = useState({ modality: 'X-RAY', bodyPart: '', indication: '' });
  const [busy, setBusy] = useState<'lab' | 'scan' | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [repeatPrompt, setRepeatPrompt] = useState<{
    kind: 'lab' | 'scan';
    warning: string;
    reason: string;
  } | null>(null);

  const buildOrderIdempotencyKey = (kind: 'lab' | 'scan', testSignature: string, repeatReason?: string) => {
    const windowBucket = Math.floor(Date.now() / 30_000);
    const base = `${kind}:${encounterId || patientId}:${testSignature}:${windowBucket}`;
    return repeatReason ? `${base}:repeat:${repeatReason.trim().slice(0, 40)}` : base;
  };

  const loadCatalog = React.useCallback(() => {
    setCatalogLoading(true);
    setCatalogError(null);
    laboratoryApi
      .getCatalogServices()
      .then((r: any) => setCatalog(Array.isArray(r?.data) ? r.data : []))
      .catch((err: any) => setCatalogError(err?.message || 'Could not load lab test catalog.'))
      .finally(() => setCatalogLoading(false));
  }, []);

  useEffect(() => {
    let active = true;
    authApi
      .getCapabilities()
      .then((res: any) => {
        if (!active) return;
        const m: string[] = res?.data?.enabledModules || [];
        setModules(m);
        if (m.includes('laboratory')) {
          loadCatalog();
        } else {
          setCatalogLoading(false);
        }
      })
      .catch(() => {
        if (active) setCatalogLoading(false);
      });
    return () => {
      active = false;
    };
  }, [loadCatalog]);

  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    const unselected = catalog.filter((s) => !selected.some((x) => x.id === s.id));
    if (!q) return unselected.slice(0, 8);
    return unselected
      .filter((s) => `${s.name} ${s.code}`.toLowerCase().includes(q))
      .slice(0, 8);
  }, [search, catalog, selected]);

  const hasLab = modules.includes('laboratory');
  const hasScan = modules.includes('radiology');
  if (!hasLab && !hasScan) return null;

  if (!canOrderLab && !canOrderScan) {
    return (
      <div className="bg-surface border border-border rounded-xl p-5 shadow-sm space-y-2">
        <h3 className="text-sm font-semibold text-text">Order Tests &amp; Scans</h3>
        <p className="text-xs text-text-muted">
          Ordering laboratory investigations and radiology scans requires a clinician (Doctor role).
        </p>
      </div>
    );
  }

  const orderLab = async (allowRepeat = false, repeatReason?: string) => {
    if (!selected.length || busy) return;
    setBusy('lab');
    setMessage(null);
    try {
      const testSig = selected.map((s) => s.code || s.name).sort().join('|').slice(0, 80);
      const res = await laboratoryApi.createOrder({
        patientId,
        encounterId,
        doctorId,
        priority,
        clinicalNotes: notes || undefined,
        idempotencyKey: buildOrderIdempotencyKey('lab', testSig, repeatReason),
        ...(allowRepeat ? { allowRepeat: true, repeatReason } : {}),
        items: selected.map((s) => ({
          testCode: s.code,
          testName: s.name,
          price: typeof s.price === 'number' ? s.price : undefined,
          sampleType: s.specimenType?.name || 'Blood',
          specimenType: s.specimenType?.name || 'Blood',
        })),
      });
      const orderId = res?.data?.id || 'Created';
      const replayNote = res?.data?.idempotentReplay ? ' (duplicate click prevented — existing order returned)' : '';
      setMessage({
        ok: true,
        text: `Lab order placed (Order ID: ${orderId})${replayNote}. ${selected.length} test(s) sent to the lab worklist.`,
      });
      setSelected([]);
      setNotes('');
      setRepeatPrompt(null);
      invalidateClientGetCache('/opd');
      invalidateClientGetCache('/laboratory');
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('hms:refresh-badges'));
      void onOrderPlaced?.();
    } catch (err: any) {
      if (err?.code === 'DUPLICATE_PENDING_ORDER' || err?.status === 409) {
        setRepeatPrompt({
          kind: 'lab',
          warning: err?.message || 'A pending lab order already exists for this encounter.',
          reason: '',
        });
      } else {
        setMessage({ ok: false, text: err?.message || 'Could not place the lab order.' });
      }
    } finally {
      setBusy(null);
    }
  };

  const orderScan = async (allowRepeat = false, repeatReason?: string) => {
    if (busy) return;
    if (!scan.bodyPart.trim()) {
      setMessage({ ok: false, text: 'Enter the body part for the scan.' });
      return;
    }
    setBusy('scan');
    setMessage(null);
    try {
      const cleanBodyPart = scan.bodyPart.trim();
      const res = await radiologyApi.createOrder({
        patientId,
        encounterId,
        doctorId,
        priority,
        modality: scan.modality,
        bodyPart: cleanBodyPart,
        clinicalIndication: scan.indication || undefined,
        idempotencyKey: buildOrderIdempotencyKey('scan', `${scan.modality}:${cleanBodyPart}`, repeatReason),
        ...(allowRepeat ? { allowRepeat: true, repeatReason } : {}),
      });
      const orderId = res?.data?.id || 'Created';
      const replayNote = res?.data?.idempotentReplay ? ' (duplicate click prevented — existing order returned)' : '';
      setMessage({
        ok: true,
        text: `${scan.modality} ${cleanBodyPart} ordered (Order ID: ${orderId})${replayNote}. Radiology will schedule it.`,
      });
      setScan({ modality: scan.modality, bodyPart: '', indication: '' });
      setRepeatPrompt(null);
      invalidateClientGetCache('/opd');
      invalidateClientGetCache('/radiology');
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('hms:refresh-badges'));
      void onOrderPlaced?.();
    } catch (err: any) {
      if (err?.code === 'DUPLICATE_PENDING_ORDER' || err?.status === 409) {
        setRepeatPrompt({
          kind: 'scan',
          warning: err?.message || 'A pending scan order already exists for this encounter.',
          reason: '',
        });
      } else {
        setMessage({ ok: false, text: err?.message || 'Could not place the scan order.' });
      }
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="bg-surface border border-border rounded-xl p-5 shadow-sm space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
        <h3 className="text-sm font-semibold text-text">Order Tests &amp; Scans</h3>
        <div className="w-36">
          <Select
            aria-label="Priority"
            value={priority}
            onChange={(e) => setPriority(e.target.value as Priority)}
            options={[
              { value: 'ROUTINE', label: 'Routine' },
              { value: 'URGENT', label: 'Urgent' },
              { value: 'STAT', label: 'STAT (immediate)' },
            ]}
          />
        </div>
      </div>

      {message && (
        <div
          role="status"
          className={`p-2.5 rounded-lg border text-xs ${
            message.ok
              ? 'bg-stable-bg border-stable-border text-stable-text'
              : 'bg-critical-bg border-critical-border text-critical-text'
          }`}
        >
          {message.text}
        </div>
      )}

      {repeatPrompt && (
        <div className="p-3 rounded-lg border border-warning-border bg-warning-bg space-y-2 text-xs">
          <p className="font-semibold text-warning-text">Pending Duplicate Order Detected</p>
          <p className="text-warning-text">{repeatPrompt.warning}</p>
          <Input
            placeholder="Enter clinical reason for intentional repeat (min 3 chars)..."
            value={repeatPrompt.reason}
            onChange={(e) => setRepeatPrompt((p) => (p ? { ...p, reason: e.target.value } : p))}
            disabled={busy !== null}
          />
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="primary"
              isLoading={busy === repeatPrompt.kind}
              disabled={busy !== null || repeatPrompt.reason.trim().length < 3}
              onClick={() => {
                if (repeatPrompt.kind === 'lab') {
                  void orderLab(true, repeatPrompt.reason.trim());
                } else {
                  void orderScan(true, repeatPrompt.reason.trim());
                }
              }}
            >
              Confirm Repeat Order
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={() => setRepeatPrompt(null)}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}

      {hasLab && (
        <div className="space-y-2">
          <p className="flex items-center gap-1.5 text-xs font-semibold text-text">
            <FlaskConical className="w-4 h-4 text-info" /> Lab tests
          </p>
          {catalogLoading ? (
            <div className="space-y-2 py-1" aria-busy="true" aria-label="Loading lab test catalog">
              <div className="h-9 rounded-lg bg-surface-subtle animate-pulse" />
              <div className="h-4 w-48 rounded bg-surface-subtle animate-pulse" />
            </div>
          ) : catalogError ? (
            <div className="flex items-center justify-between gap-2 text-xs text-critical-text">
              <span>{catalogError}</span>
              <button type="button" onClick={loadCatalog} className="underline font-medium">
                Retry
              </button>
            </div>
          ) : catalog.length === 0 ? (
            <p className="text-xs text-text-muted">
              No lab tests are set up yet. Ask the lab or admin to add tests in Laboratory &gt; Test Catalog.
            </p>
          ) : (
            <>
              <Input
                placeholder="Search tests, e.g. CBC, sugar, thyroid"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                disabled={disabled}
              />
              {matches.length > 0 && (
                <ul className="border border-border rounded-lg divide-y divide-border max-h-56 overflow-y-auto">
                  {matches.map((s) => (
                    <li key={s.id}>
                      <button
                        type="button"
                        className="w-full text-left px-3 py-2 text-xs hover:bg-surface-subtle flex justify-between gap-2"
                        onClick={() => {
                          setSelected((p) => [...p, s]);
                          setSearch('');
                        }}
                      >
                        <span className="text-text">{s.name}</span>
                        <span className="text-text-muted">{typeof s.price === 'number' ? `₹${s.price}` : s.code}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {selected.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {selected.map((s) => (
                    <span key={s.id} className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-info-bg text-info-text text-xs">
                      {s.name}
                      <button
                        type="button"
                        aria-label={`Remove ${s.name}`}
                        onClick={() => setSelected((p) => p.filter((x) => x.id !== s.id))}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <Textarea
                placeholder="Clinical notes for the lab (optional)"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                rows={2}
                disabled={disabled}
              />
              <Button size="sm" onClick={() => void orderLab(false)} isLoading={busy === 'lab'} disabled={disabled || busy !== null || !selected.length}>
                Order {selected.length || ''} lab test{selected.length === 1 ? '' : 's'}
              </Button>
            </>
          )}
        </div>
      )}

      {hasScan && (
        <div className="space-y-2 border-t border-border pt-3">
          <p className="flex items-center gap-1.5 text-xs font-semibold text-text">
            <ScanLine className="w-4 h-4 text-info" /> Scans &amp; imaging
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <Select
              aria-label="Scan type"
              value={scan.modality}
              onChange={(e) => setScan((p) => ({ ...p, modality: e.target.value }))}
              options={MODALITIES.map((m) => ({ value: m, label: m }))}
              disabled={disabled}
            />
            <Input
              placeholder="Body part, e.g. Chest"
              value={scan.bodyPart}
              onChange={(e) => setScan((p) => ({ ...p, bodyPart: e.target.value }))}
              disabled={disabled}
            />
          </div>
          <Input
            placeholder="Reason for the scan (optional)"
            value={scan.indication}
            onChange={(e) => setScan((p) => ({ ...p, indication: e.target.value }))}
            disabled={disabled}
          />
          <Button size="sm" variant="outline" onClick={() => void orderScan(false)} isLoading={busy === 'scan'} disabled={disabled || busy !== null}>
            Order scan
          </Button>
        </div>
      )}
    </div>
  );
}
