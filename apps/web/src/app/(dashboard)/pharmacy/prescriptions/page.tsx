'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { findAllergyConflicts } from '@enterprise-hms/types';
import {
  Button,
  Badge,
  Dialog,
  Input,
  Select,
  EmptyState,
  ErrorState,
  Skeleton,
  ToastContainer,
  ToastMessage,
} from '@enterprise-hms/ui';
import {
  FileText,
  Pill,
  Search,
  CheckCircle2,
  AlertTriangle,
  ArrowLeft,
  Printer,
} from 'lucide-react';
import { pharmacyApi, inventoryApi, invalidateClientGetCache } from '@/lib/api';
import { formatDateIN, formatTimeIN, formatStatusLabel } from '@/lib/dateFormat';
import { usePermissions } from '@/lib/permissions';
import { useHospitalProfile } from '@/lib/hospitalProfile';
import { AutoSyncBadge } from '@/components/AutoSyncBadge';

function buildPrescriptionPrintHtml(rx: any, hospitalName: string): string {
  const esc = (v: any) =>
    String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  const pat = rx?.patient || {};
  const rows = (rx?.items || [])
    .map((it: any, idx: number) => {
      const baseName = it.medicationName || it.drugName || 'Medication';
      const strength = it.strength || it.product?.strength || '';
      const medLabel =
        strength && !String(baseName).toLowerCase().includes(String(strength).toLowerCase())
          ? `${baseName} ${strength}`
          : baseName;
      return `<tr>
        <td>${idx + 1}</td>
        <td><strong>${esc(medLabel)}</strong></td>
        <td>${esc(it.dosage || '—')}</td>
        <td>${esc(it.frequency || '—')}</td>
        <td>${esc(it.duration || '—')}</td>
        <td style="text-align:right">${esc(it.quantity ?? '—')}</td>
        <td>${esc(it.instructions || '—')}</td>
      </tr>`;
    })
    .join('');
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Prescription - ${esc(rx.prescriptionNumber || rx.id)}</title>
  <style>
    @page { size: A4; margin: 16mm; }
    body { font-family: Arial, sans-serif; color: black; font-size: 12px; line-height: 1.5; }
    .hdr { border-bottom: 2px solid black; padding-bottom: 8px; margin-bottom: 12px; display: flex; justify-content: space-between; align-items: flex-end; }
    .hdr h1 { margin: 0; font-size: 16px; }
    .meta { background: whitesmoke; padding: 10px; border-radius: 6px; margin-bottom: 14px; display: grid; grid-template-columns: 1fr 1fr; gap: 4px 16px; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; }
    th, td { border: 1px solid silver; padding: 6px 8px; text-align: left; font-size: 11px; }
    th { background: whitesmoke; text-transform: uppercase; font-size: 10px; }
    .sig { margin-top: 28px; text-align: right; font-size: 11px; }
  </style>
</head>
<body>
  <div class="hdr">
    <div>
      <h1>${esc(hospitalName || 'Hospital')} — Pharmacy Prescription</h1>
      <div>Rx #: <strong>${esc(rx.prescriptionNumber || rx.id?.slice(0, 8))}</strong> · Status: ${esc(rx.status || 'ACTIVE')}</div>
    </div>
    <div style="text-align:right">
      <div><strong>Prescriber:</strong> ${esc(rx.prescriber || (rx.doctor?.user ? `Dr. ${rx.doctor.user.firstName} ${rx.doctor.user.lastName}` : 'Physician'))}</div>
      <div><strong>Date:</strong> ${esc(formatDateIN(rx.createdAt || new Date()))}</div>
    </div>
  </div>
  <div class="meta">
    <div><strong>Patient:</strong> ${esc(pat.firstName)} ${esc(pat.lastName)}</div>
    <div><strong>MRN:</strong> ${esc(pat.mrn || '—')}</div>
  </div>
  <table>
    <thead><tr><th>#</th><th>Medicine</th><th>Dosage</th><th>Frequency</th><th>Duration</th><th style="text-align:right">Qty</th><th>Instructions</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="7">No medication items</td></tr>'}</tbody>
  </table>
  <div class="sig"><div>__________________________</div><div><strong>Authorized Prescriber / Pharmacist</strong></div></div>
  <script>window.onload = function () { window.print(); };</script>
</body>
</html>`;
}

function writePrintWindow(target: Window | null, html: string): boolean {
  if (!target || target.closed) return false;
  target.document.open();
  target.document.write(html);
  target.document.close();
  return true;
}

function openPrescriptionPrintWindow(rx: any, hospitalName: string, targetWindow?: Window | null) {
  const html = buildPrescriptionPrintHtml(rx, hospitalName);
  const w = targetWindow && !targetWindow.closed
    ? targetWindow
    : window.open('', '_blank', 'width=850,height=900');
  return writePrintWindow(w, html);
}

function medCore(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/\b\d+(\.\d+)?\s*(mg|mcg|g|gm|ml|iu|%|tab|tabs|tablet|tablets|cap|caps|capsule|capsules|syp|syrup|inj|drops)\b/gi, ' ')
    .replace(/\b(tab|tablet|tablets|cap|capsule|capsules|syrup|inj|injection|drops|ointment|cream|gel)\b/gi, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function extractStrength(raw: string): string | null {
  const m = String(raw || '').toLowerCase().match(/(\d+(?:\.\d+)?)\s*(mg|mcg|g|gm|ml|iu|%)/i);
  if (!m) return null;
  const unit = m[2].toLowerCase() === 'gm' ? 'g' : m[2].toLowerCase();
  return `${Number(m[1])}${unit}`;
}

function medMatchesProduct(
  prescribedName: string,
  productName: string,
  genericName?: string | null,
  productStrength?: string | null
): boolean {
  const medStrength = extractStrength(prescribedName);
  const prodStrength = extractStrength(productName) || extractStrength(productStrength || '');
  if (medStrength && (!prodStrength || medStrength !== prodStrength)) {
    return false;
  }
  const m = medCore(prescribedName);
  const p = medCore(productName);
  const g = medCore(genericName || '');
  if (!m) return false;
  const mTokens = m.split(/\s+/).filter((t) => t.length >= 4);
  const check = (cand: string) => {
    if (!cand) return false;
    if (cand === m) return true;
    if (cand.length >= 4 && m.length >= 4 && (cand.includes(m) || m.includes(cand))) return true;
    const cTokens = cand.split(/\s+/).filter((t) => t.length >= 4);
    return mTokens.some((mt) => cTokens.includes(mt));
  };
  return check(p) || check(g);
}

export default function PrescriptionQueuePage() {
  const { can, ready: permsReady } = usePermissions();
  const hospitalName = useHospitalProfile()?.name || 'Hospital';
  const canDispense = can('pharmacy.dispense');
  const [queue, setQueue] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [printingRxId, setPrintingRxId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  // Dispensing Modal State
  const [isDispenseOpen, setIsDispenseOpen] = useState(false);
  const [openingDispenseId, setOpeningDispenseId] = useState<string | null>(null);
  const [selectedRx, setSelectedRx] = useState<any | null>(null);
  const [locations, setLocations] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [selectedLocationId, setSelectedLocationId] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [dispenseFormItems, setDispenseFormItems] = useState<Record<string, { quantity: number | string; batchId: string; productId?: string; skipReason?: string }>>({});
  const [creatingIndentId, setCreatingIndentId] = useState<string | null>(null);
  const [createdIndents, setCreatedIndents] = useState<Record<string, string>>({});
  const [allergyOverrideChecked, setAllergyOverrideChecked] = useState(false);
  const [allergyOverrideReason, setAllergyOverrideReason] = useState('');
  const dispenseLockRef = React.useRef(false);
  const dispenseIdempKeyRef = React.useRef<string>('');

  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const toastSeqRef = React.useRef(0);
  const addToast = useCallback((toast: Omit<ToastMessage, 'id'>) => {
    toastSeqRef.current += 1;
    const id = `toast-${Date.now()}-${toastSeqRef.current}`;
    setToasts((prev) => {
      if (prev.some((t) => t.title === toast.title && t.description === toast.description)) {
        return prev;
      }
      return [...prev, { ...toast, id }];
    });
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5000);
  }, []);

  const fetchQueue = useCallback(async (silent = false) => {
    try {
      if (!silent) setLoading(true);
      else setRefreshing(true);
      setError(null);
      const [queueRes, locsRes, itemsRes] = await Promise.all([
        pharmacyApi.getQueue(),
        inventoryApi.listLocations().catch(() => ({ data: [] })),
        inventoryApi.listItems().catch(() => ({ data: [] })),
      ]);
      setQueue(queueRes.data || []);
      const locList = locsRes.data || [];
      setLocations(locList);
      setProducts(itemsRes.data || []);
      if (locList.length > 0) {
        const preferredLoc = locList.find((l: any) => l.type === 'PHARMACY') || locList[0];
        setSelectedLocationId((prev) => prev || preferredLoc.id);
      }
      setLastUpdated(new Date());
    } catch (err: any) {
      if (!silent) setError(err?.message || 'Failed to load prescription queue');
    } finally {
      if (!silent) setLoading(false);
      setRefreshing(false);
    }
  }, []);

  const modalOpenRef = React.useRef(false);
  modalOpenRef.current = isDispenseOpen;

  useEffect(() => {
    void fetchQueue();
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible' && !modalOpenRef.current) {
        void fetchQueue(true);
      }
    }, 10000);
    const onFocus = () => {
      if (!modalOpenRef.current) void fetchQueue(true);
    };
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
    };
  }, [fetchQueue]);

  const handleOpenDispense = async (rx: any) => {
    if (openingDispenseId) return;
    setOpeningDispenseId(rx.id);
    setModalError(null);
    dispenseLockRef.current = false;
    dispenseIdempKeyRef.current =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `disp-${Date.now()}-${rx.id}`;
    try {
      const detail = await pharmacyApi.getPrescription(rx.id);
      const rxData = detail?.data;
      if (!rxData) {
        throw new Error('Could not load prescription details.');
      }
      setSelectedRx(rxData);
      const stockedLocationId =
        (rxData.items || [])
          .map((item: any) => item.recommendedBatch?.locationId || item.fefoBatches?.[0]?.locationId)
          .find(Boolean) ||
        locations.find((l: any) => l.type === 'PHARMACY')?.id ||
        selectedLocationId ||
        locations[0]?.id ||
        '';
      if (stockedLocationId) {
        setSelectedLocationId(stockedLocationId);
      }
      const initial: any = {};
      (rxData.items || []).forEach((item: any) => {
        const defaultQty =
          item.remainingQuantity !== null && item.remainingQuantity !== undefined
            ? item.remainingQuantity
            : item.quantity || 1;
        const locBatches = (item.fefoBatches || []).filter(
          (b: any) => !stockedLocationId || b.locationId === stockedLocationId
        );
        const locStock = locBatches.reduce((sum: number, b: any) => sum + (b.availableQty || 0), 0);
        const canDispenseLine = Boolean(item.productId) && locStock > 0 && defaultQty > 0;
        initial[item.id] = {
          quantity: canDispenseLine ? Math.min(defaultQty, locStock) : 0,
          batchId: locBatches.length === 1 && locBatches[0].availableQty >= defaultQty ? locBatches[0].id : '',
          productId: item.productId || '',
          skipReason: canDispenseLine ? '' : 'not-in-stock-indent',
        };
      });
      setCreatedIndents({});
      setAllergyOverrideChecked(false);
      setAllergyOverrideReason('');
      setDispenseFormItems(initial);
      setIsDispenseOpen(true);
    } catch (err: any) {
      const msg = err?.message || 'Failed to load prescription details';
      setError(msg);
      addToast({ title: 'Error', description: msg, variant: 'error' });
    } finally {
      setOpeningDispenseId(null);
    }
  };

  const handleConfirmDispense = async () => {
    if (!selectedRx || dispenseLockRef.current || isSubmitting) return;
    if (!selectedLocationId) {
      const msg = 'No pharmacy storage location is selected. Configure a location in Inventory first.';
      setModalError(msg);
      addToast({ title: 'Location Required', description: msg, variant: 'error' });
      return;
    }

    dispenseLockRef.current = true;
    try {
      setIsSubmitting(true);
      setModalError(null);
      const itemsToDispense = [];
      
      for (const item of selectedRx.items || []) {
        const formItem = dispenseFormItems[item.id] || { quantity: 0, batchId: '', productId: item.productId || '' };
        const qty = parseInt(String(formItem.quantity || 0), 10);
        const resolvedProductId = formItem.productId || item.productId;
        const linkedProd = resolvedProductId && !item.productId ? products.find((p: any) => p.id === resolvedProductId) : null;
        const allItemBatches = (item.fefoBatches && item.fefoBatches.length > 0 ? item.fefoBatches : linkedProd?.batches) || [];
        const locationBatches = allItemBatches.filter((b: any) => b.locationId === selectedLocationId);
        const locationStock = locationBatches.reduce((sum: number, b: any) => sum + (b.availableQty || 0), 0);

        // Per-line skip for non-stock / indent items so mixed Rx in-stock lines dispense cleanly
        if (!resolvedProductId || locationStock <= 0 || qty <= 0) {
          continue;
        }

        if (qty > 0) {
          const medLabel = item.medicationName || item.drugName || 'Medication';
          const selectedBatch = formItem.batchId
            ? locationBatches.find((b: any) => b.id === formItem.batchId)
            : null;
          if (formItem.batchId && !selectedBatch) {
            throw new Error(`Selected batch for ${medLabel} is not in the chosen pharmacy location.`);
          }
          if (selectedBatch) {
            if (qty > selectedBatch.availableQty) {
              throw new Error(
                `Not enough stock in batch ${selectedBatch.batchNumber} for ${medLabel}. Available: ${selectedBatch.availableQty}, Requested: ${qty}. Switch to "Auto-select via FEFO" to split across batches.`
              );
            }
          } else if (locationStock < qty) {
            throw new Error(
              `Not enough stock for ${medLabel} in the selected location. Available: ${locationStock}, Requested: ${qty}`
            );
          }

          itemsToDispense.push({
            productId: resolvedProductId,
            batchId: selectedBatch ? selectedBatch.id : undefined,
            quantity: qty,
            instructions: item.instructions || undefined,
          });
        }
      }

      if (itemsToDispense.length === 0) {
         throw new Error("No valid items to dispense. Check quantities and stock.");
      }

      const activeAllergies = (selectedRx.patient?.allergies || []).filter((a: any) => !a.status || a.status === 'ACTIVE');
      const dispensingMedNames = (selectedRx.items || [])
        .filter((it: any) => {
          const fi = dispenseFormItems[it.id];
          return fi && parseInt(String(fi.quantity || 0), 10) > 0;
        })
        .map((it: any) => it.medicationName || it.drugName || '');
      const rxAllergyConflicts = findAllergyConflicts(dispensingMedNames, activeAllergies);
      if (rxAllergyConflicts.length > 0 && (!allergyOverrideChecked || allergyOverrideReason.trim().length < 5)) {
        throw new Error(
          `${rxAllergyConflicts[0].warning} Confirm override and enter clinical rationale (min 5 chars) to dispense.`
        );
      }

      const dispRes = await pharmacyApi.dispense(
        {
          prescriptionId: selectedRx.id,
          patientId: selectedRx.patientId,
          locationId: selectedLocationId,
          items: itemsToDispense,
          ...(rxAllergyConflicts.length > 0 && allergyOverrideChecked
            ? { overrideAllergyRationale: allergyOverrideReason.trim() }
            : {}),
        },
        dispenseIdempKeyRef.current
      );

      const newRxStatus = dispRes?.data?.prescriptionStatus || dispRes?.data?.status || 'DISPENSED';
      setQueue((prev) =>
        newRxStatus === 'DISPENSED'
          ? prev.filter((r) => r.id !== selectedRx.id)
          : prev.map((r) => (r.id === selectedRx.id ? { ...r, status: newRxStatus } : r))
      );
      setIsDispenseOpen(false);
      addToast({
        title: 'Success',
        description: newRxStatus === 'PARTIALLY_DISPENSED' ? 'Partial dispense recorded' : 'Prescription dispensed successfully',
        variant: 'success',
      });
      invalidateClientGetCache('/pharmacy');
      invalidateClientGetCache('/billing');
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('hms:refresh-badges'));
      await fetchQueue(true);
    } catch (err: any) {
      // Rotate idempotency key after a failed submit so retries after fixing form inputs execute cleanly
      dispenseIdempKeyRef.current =
        typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID()
          : `disp-${Date.now()}-${selectedRx.id}`;
      const msg = err?.message || 'Dispensing failed';
      setModalError(msg);
      addToast({ title: 'Dispense Failed', description: msg, variant: 'error' });
    } finally {
      dispenseLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const filteredQueue = queue.filter((rx) => {
    if (rx.status === 'DISPENSED' || rx.status === 'COMPLETED') return false;
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    const patientName = `${rx.patient?.firstName} ${rx.patient?.lastName}`.toLowerCase();
    const mrn = (rx.patient?.mrn || '').toLowerCase();
    const rxNum = (rx.prescriptionNumber || '').toLowerCase();
    return patientName.includes(q) || mrn.includes(q) || rxNum.includes(q);
  });

  return (
    <div className="space-y-6">
      <ToastContainer toasts={toasts} onDismiss={(id) => setToasts(t => t.filter(x => x.id !== id))} />
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <Link href="/pharmacy" className="text-text-muted hover:text-text-muted transition-colors">
              <ArrowLeft className="w-5 h-5 mr-1" />
            </Link>
            <h1 className="text-2xl font-bold text-text tracking-tight">Prescription Queue</h1>
          </div>
          <p className="text-text-muted mt-1">
            Review outpatient and emergency prescriptions for FEFO batch fulfillment.
          </p>
        </div>
        <div className="flex items-center space-x-3">
          <AutoSyncBadge
            lastUpdated={lastUpdated}
            refreshing={loading || refreshing}
            onRefresh={() => void fetchQueue()}
            intervalSeconds={10}
          />
        </div>
      </div>

      {/* Filter Bar */}
      <div className="bg-surface p-4 rounded-xl border border-border shadow-sm flex flex-col sm:flex-row gap-3 items-center justify-between">
        <div className="relative w-full sm:w-80">
          <Search className="w-4 h-4 absolute left-3 top-3 text-text-muted" />
          <input
            type="text"
            placeholder="Search by Patient, MRN, or Rx #..."
            className="w-full pl-9 pr-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>
        <span className="text-xs text-text-muted font-medium">
          {filteredQueue.length} prescription(s) pending
        </span>
      </div>

      {/* Queue Table */}
      {loading ? (
        <div className="space-y-3 bg-surface p-6 rounded-xl border border-border">
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : error ? (
        <ErrorState title="Failed to load prescription queue" message={error} onRetry={fetchQueue} />
      ) : filteredQueue.length === 0 ? (
        <EmptyState
          title="No Prescriptions Waiting"
          description="There are currently no active prescriptions awaiting fulfillment in the queue."
        />
      ) : (
        <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-text-muted">
            <thead className="bg-surface-subtle border-b border-border text-text-muted uppercase text-xs font-semibold">
              <tr>
                <th className="px-5 py-3">Prescription #</th>
                <th className="px-5 py-3">Patient</th>
                <th className="px-5 py-3">Prescriber</th>
                <th className="px-5 py-3">Medications</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filteredQueue.map((rx) => (
                <tr key={rx.id} className="hover:bg-surface-subtle/60 transition-colors">
                  <td className="px-5 py-3 font-mono text-sm font-semibold text-text">
                    {rx.prescriptionNumber}
                    <div className="text-xs font-normal text-text-muted">
                      {formatTimeIN(rx.createdAt)}
                    </div>
                  </td>

                  <td className="px-5 py-3">
                    <div className="font-semibold text-text">
                      {rx.patient?.firstName} {rx.patient?.lastName}
                    </div>
                    <div className="text-xs text-text-muted font-mono">
                      MRN: {rx.patient?.mrn}
                    </div>
                  </td>

                  <td className="px-5 py-3 text-text">
                    {rx.prescriber}
                  </td>

                  <td className="px-5 py-3">
                    <Badge variant="neutral" size="sm">
                      {rx.itemCount} item(s)
                    </Badge>
                  </td>

                  <td className="px-5 py-3">
                    <Badge variant="warning">{formatStatusLabel(rx.status)}</Badge>
                  </td>

                  <td className="px-5 py-3 text-right">
                    <div className="inline-flex items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={printingRxId === rx.id}
                        onClick={async () => {
                          if (printingRxId === rx.id) return;
                          // Queue payload already includes items/patient/prescriber — print synchronously so popups are never blocked or stuck loading
                          if (Array.isArray(rx.items) && (rx.items.length > 0 || rx.itemCount === 0)) {
                            const ok = openPrescriptionPrintWindow(rx, hospitalName);
                            if (!ok) {
                              addToast({
                                title: 'Popup Blocked',
                                description: 'Please allow popups to print prescription.',
                                variant: 'error',
                              });
                            }
                            return;
                          }
                          const preOpened = window.open('', '_blank', 'width=850,height=900');
                          if (!preOpened) {
                            addToast({
                              title: 'Popup Blocked',
                              description: 'Please allow popups to print prescription.',
                              variant: 'error',
                            });
                            return;
                          }
                          writePrintWindow(
                            preOpened,
                            '<!doctype html><html><body style="font-family:Arial,sans-serif;padding:32px;text-align:center"><h3>Preparing prescription print view…</h3><p>Please wait a moment.</p></body></html>'
                          );
                          try {
                            setPrintingRxId(rx.id);
                            const detail = await pharmacyApi.getPrescription(rx.id, { timeoutMs: 8000 });
                            openPrescriptionPrintWindow(detail?.data || rx, hospitalName, preOpened);
                          } catch (err: any) {
                            writePrintWindow(
                              preOpened,
                              `<!doctype html><html><body style="font-family:Arial,sans-serif;padding:32px;max-width:480px;margin:40px auto"><h3>Unable to load prescription</h3><p>${String(err?.message || 'Please close this window and click Print again.')}</p><button onclick="window.close()" style="padding:8px 16px;cursor:pointer">Close Window</button></body></html>`
                            );
                            addToast({
                              title: 'Print Failed',
                              description: err?.message || 'Could not load prescription for printing',
                              variant: 'error',
                            });
                          } finally {
                            setPrintingRxId(null);
                          }
                        }}
                      >
                        <Printer className="w-3.5 h-3.5 mr-1" />
                        {printingRxId === rx.id ? 'Printing...' : 'Print'}
                      </Button>
                      {canDispense ? (
                        <Button
                          variant="primary"
                          size="sm"
                          isLoading={openingDispenseId === rx.id}
                          disabled={openingDispenseId === rx.id}
                          onClick={() => handleOpenDispense(rx)}
                        >
                          <Pill className="w-3.5 h-3.5 mr-1" />
                          {openingDispenseId === rx.id ? 'Loading...' : 'Dispense'}
                        </Button>
                      ) : (
                        <span className="text-xs text-text-muted">Pharmacist role required</span>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </div>
      )}

      {/* FEFO Dispense Confirmation Modal */}
      <Dialog
        isOpen={isDispenseOpen}
        onClose={() => setIsDispenseOpen(false)}
        title="Fulfill Prescription (FEFO Batch Picking)"
        maxWidth="2xl"
        footer={
          <>
            <Button variant="secondary" onClick={() => setIsDispenseOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={handleConfirmDispense}
              disabled={
                isSubmitting ||
                !selectedRx ||
                Object.values(dispenseFormItems).reduce((sum: number, s: any) => sum + (parseInt(String(s?.quantity || 0), 10) || 0), 0) <= 0
              }
            >
              {isSubmitting ? 'Dispensing...' : 'Confirm & Dispense'}
            </Button>
          </>
        }
      >
        {selectedRx && (
          <div className="space-y-4">
            <div className="bg-surface-subtle p-3 rounded-lg border border-border">
              <div className="font-semibold text-text">
                Patient: {selectedRx.patient?.firstName} {selectedRx.patient?.lastName} (MRN: {selectedRx.patient?.mrn})
              </div>
              <div className="text-xs text-text-muted mt-1">
                Prescription #{selectedRx.prescriptionNumber || selectedRx.id.slice(0, 8)}
              </div>
            </div>

            {(() => {
              const activeAllergies = (selectedRx.patient?.allergies || []).filter((a: any) => !a.status || a.status === 'ACTIVE');
              if (activeAllergies.length === 0) return null;
              const medNames = (selectedRx.items || []).map((it: any) => it.medicationName || it.drugName || '');
              const conflicts = findAllergyConflicts(medNames, activeAllergies);
              return (
                <div className="p-3 rounded-lg bg-critical-bg border border-critical-border text-critical-text text-xs space-y-2">
                  <div>
                    <strong>Patient Allergies:</strong>{' '}
                    {activeAllergies.map((a: any) => `${a.allergen}${a.severity ? ` (${a.severity})` : ''}`).join(', ')}
                  </div>
                  {conflicts.length > 0 && (
                    <>
                      <p className="font-semibold">{conflicts[0].warning}</p>
                      <label className="flex items-center gap-2 font-medium cursor-pointer">
                        <input
                          type="checkbox"
                          checked={allergyOverrideChecked}
                          onChange={(e) => setAllergyOverrideChecked(e.target.checked)}
                        />
                        <span>Confirm prescriber-approved allergy override</span>
                      </label>
                      {allergyOverrideChecked && (
                        <input
                          type="text"
                          value={allergyOverrideReason}
                          onChange={(e) => setAllergyOverrideReason(e.target.value)}
                          placeholder="Override rationale / prescriber confirmation (min 5 chars)..."
                          className="w-full px-2.5 py-1.5 border border-critical-border rounded bg-surface text-text text-xs"
                        />
                      )}
                    </>
                  )}
                </div>
              );
            })()}

            <Select
              label="Dispensing Pharmacy Location"
              value={selectedLocationId}
              onChange={(e) => {
                const nextLocId = e.target.value;
                setSelectedLocationId(nextLocId);
                setDispenseFormItems((prev) => {
                  const next = { ...prev };
                  (selectedRx.items || []).forEach((it: any) => {
                    const cur = next[it.id];
                    if (!cur) return;
                    const linked = cur.productId && !it.productId ? products.find((p: any) => p.id === cur.productId) : null;
                    const batches = ((it.fefoBatches && it.fefoBatches.length > 0 ? it.fefoBatches : linked?.batches) || [])
                      .filter((b: any) => b.locationId === nextLocId);
                    const locStock = batches.reduce((s: number, b: any) => s + (b.availableQty || 0), 0);
                    const defaultQty =
                      it.remainingQuantity !== null && it.remainingQuantity !== undefined
                        ? it.remainingQuantity
                        : it.quantity || 1;
                    const curQty = parseInt(String(cur.quantity || 0), 10);
                    const nextQty = locStock > 0 ? Math.min(curQty > 0 ? curQty : defaultQty, locStock) : 0;
                    const nextBatch = batches.length === 1 && batches[0].availableQty >= nextQty ? batches[0].id : '';
                    next[it.id] = { ...cur, batchId: nextBatch, quantity: nextQty };
                  });
                  return next;
                });
              }}
              options={
                locations.length > 0
                  ? locations.map((loc) => ({ value: loc.id, label: loc.name }))
                  : [{ value: '', label: 'No storage location configured' }]
              }
            />
            {locations.length === 0 && (
              <div className="p-2.5 text-xs bg-warning-bg text-warning-text border border-warning-border rounded-lg flex items-center justify-between">
                <span>No pharmacy storage locations exist yet.</span>
                <Link href="/inventory" className="font-semibold underline ml-2">
                  Configure in Inventory &rarr;
                </Link>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-text uppercase mb-2">
                Medication List
              </label>
              <div className="space-y-3 max-h-[60vh] overflow-y-auto pr-2">
                {selectedRx.items?.map((item: any) => {
                  const formItem = dispenseFormItems[item.id] || { quantity: '', batchId: '', productId: '' };
                  const activeProductId = formItem.productId || item.productId || '';
                  const prescribedLabel = `${item.medicationName || item.drugName || ''}${
                    item.strength && !String(item.medicationName || '').toLowerCase().includes(String(item.strength).toLowerCase())
                      ? ` ${item.strength}`
                      : ''
                  }`.trim();
                  const matchingProducts = products.filter((p: any) =>
                    medMatchesProduct(prescribedLabel, p.name || '', p.generic?.name, p.strength)
                  );
                  const linkedProd = activeProductId ? products.find((p: any) => p.id === activeProductId) : null;
                  const allItemBatches = (item.fefoBatches && item.fefoBatches.length > 0 ? item.fefoBatches : linkedProd?.batches) || [];
                  const locationBatches = allItemBatches.filter(
                    (b: any) => !selectedLocationId || b.locationId === selectedLocationId
                  );
                  const locationStock = locationBatches.reduce((sum: number, b: any) => sum + (b.availableQty || 0), 0);
                  const hasStock = locationBatches.length > 0;
                  const alreadyComplete = item.remainingQuantity === 0 && (item.quantity || 0) > 0;
                  
                  return (
                    <div key={item.id} className="p-3 bg-surface border border-border rounded-lg text-sm">
                      <div className="flex flex-col sm:flex-row sm:justify-between sm:items-start gap-2 mb-3">
                        <div>
                          <span className="font-bold text-text">{prescribedLabel}</span>
                          {alreadyComplete ? (
                            <Badge variant="stable" className="ml-2">Already Dispensed</Badge>
                          ) : !activeProductId ? (
                            <Badge variant="critical" className="ml-2">Not in Stock</Badge>
                          ) : null}
                          <div className="text-xs text-text-muted mt-1">
                            {item.dosage} &bull; {item.frequency} &bull; {item.duration}
                          </div>
                          <div className="text-xs text-text-muted italic mt-1">
                            Rx Qty: {item.quantity === null || item.quantity === 0 ? 'As needed / unspecified' : item.quantity}
                            {item.dispensedQuantity > 0 && (
                              <span className="ml-2 text-primary font-medium not-italic">
                                (Dispensed: {item.dispensedQuantity} / {item.quantity || item.dispensedQuantity}, Remaining: {item.remainingQuantity ?? 0})
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="w-24 shrink-0">
                          <Input
                            label="Dispense Qty"
                            type="number"
                            min="0"
                            max={item.remainingQuantity !== null && item.remainingQuantity !== undefined ? item.remainingQuantity : undefined}
                            value={formItem.quantity}
                            onChange={(e) => setDispenseFormItems(prev => ({
                              ...prev,
                              [item.id]: { ...prev[item.id], quantity: e.target.value }
                            }))}
                            disabled={!activeProductId || alreadyComplete || !hasStock}
                          />
                        </div>
                      </div>

                      {!item.productId && matchingProducts.length > 0 && (
                        <div className="mb-2">
                          <Select
                            label="Matching Inventory SKU"
                            value={activeProductId}
                            onChange={(e) => {
                              const nextProdId = e.target.value;
                              const prod = matchingProducts.find((p: any) => p.id === nextProdId);
                              const hasStockInCurrent = (prod?.batches || []).some((b: any) => b.locationId === selectedLocationId);
                              const nextLocId = !hasStockInCurrent && prod?.recommendedLocationId ? prod.recommendedLocationId : selectedLocationId;
                              if (nextLocId && nextLocId !== selectedLocationId) {
                                setSelectedLocationId(nextLocId);
                              }
                              const locBatches = (prod?.batches || []).filter((b: any) => !nextLocId || b.locationId === nextLocId);
                              const locStock = locBatches.reduce((s: number, b: any) => s + (b.availableQty || 0), 0);
                              const defaultQty =
                                item.remainingQuantity !== null && item.remainingQuantity !== undefined
                                  ? item.remainingQuantity
                                  : item.quantity || 1;
                              const nextQty = nextProdId && locStock > 0 ? Math.min(defaultQty, locStock) : 0;
                              const nextBatchId = locBatches.length === 1 && locBatches[0].availableQty >= nextQty ? locBatches[0].id : '';
                              setDispenseFormItems((prev) => ({
                                ...prev,
                                [item.id]: { ...prev[item.id], productId: nextProdId, batchId: nextBatchId, quantity: nextQty },
                              }));
                            }}
                            options={[
                              { value: '', label: '-- Select Matching SKU --' },
                              ...matchingProducts.map((p: any) => {
                                const locQty = (p.batches || [])
                                  .filter((b: any) => !selectedLocationId || b.locationId === selectedLocationId)
                                  .reduce((s: number, b: any) => s + (b.availableQty || 0), 0);
                                return {
                                  value: p.id,
                                  label: `${p.name} (${p.code}) — Stock: ${locQty}${locQty !== p.totalStock ? ` (Total: ${p.totalStock})` : ''}`,
                                };
                              }),
                            ]}
                          />
                        </div>
                      )}

                      {hasStock && activeProductId ? (
                        <div className="bg-surface-subtle p-2 rounded border border-border">
                          <Select
                            label="Select Batch (Default is FEFO)"
                            value={formItem.batchId}
                            onChange={(e) => setDispenseFormItems(prev => ({
                              ...prev,
                              [item.id]: { ...prev[item.id], batchId: e.target.value }
                            }))}
                            options={[
                              { value: '', label: 'Auto-select via FEFO' },
                              ...locationBatches.map((b: any) => ({
                                value: b.id,
                                label: `${b.batchNumber} (Exp: ${formatDateIN(b.expiryDate)}) - Qty: ${b.availableQty}`,
                              })),
                            ]}
                          />
                        </div>
                      ) : !alreadyComplete ? (
                        <div className="mt-2 text-xs bg-warning-bg text-warning-text p-2 rounded border border-warning-border flex flex-wrap items-center justify-between gap-2">
                          <span className="flex items-center">
                            <AlertTriangle className="w-3.5 h-3.5 mr-1 shrink-0" />
                            {!activeProductId
                              ? 'Skipped (not-in-stock-indent) — order / purchase indent required. Substitution requires doctor approval.'
                              : `Skipped (not-in-stock-indent in selected location: ${locationStock}, Total: ${item.availableStock ?? linkedProd?.totalStock ?? 0}).`}
                          </span>
                          {createdIndents[item.id] ? (
                            <span className="font-mono font-semibold text-stable-text">
                              Indent {createdIndents[item.id]}
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={creatingIndentId === item.id}
                              onClick={async () => {
                                try {
                                  setCreatingIndentId(item.id);
                                  const medName = item.medicationName || item.drugName || 'Medication';
                                  const reqQty = Math.max(1, Number(item.remainingQuantity ?? item.quantity ?? 1));
                                  const patientName = selectedRx.patient
                                    ? `${selectedRx.patient.firstName} ${selectedRx.patient.lastName}`.trim()
                                    : undefined;
                                  const prescriberName = selectedRx.doctor?.user
                                    ? `Dr. ${selectedRx.doctor.user.firstName} ${selectedRx.doctor.user.lastName}`.trim()
                                    : undefined;
                                  const res = await pharmacyApi.createIndent({
                                    prescriptionId: selectedRx.id,
                                    prescriptionItemId: item.id,
                                    medicineName: medName,
                                    requestedQty: reqQty,
                                    patientId: selectedRx.patientId,
                                    patientName,
                                    prescriberName,
                                  });
                                  const indentId = res?.data?.indentId;
                                  if (indentId) {
                                    setCreatedIndents((prev) => ({ ...prev, [item.id]: indentId }));
                                    addToast({
                                      title: `Indent ${indentId} Created`,
                                      description: `${medName} × ${reqQty} for ${patientName || 'Patient'}`,
                                      variant: 'success',
                                    });
                                  }
                                } catch (err: any) {
                                  addToast({
                                    title: 'Indent Failed',
                                    description: err?.message || 'Could not create indent',
                                    variant: 'error',
                                  });
                                } finally {
                                  setCreatingIndentId(null);
                                }
                              }}
                              className="font-semibold underline shrink-0 cursor-pointer"
                            >
                              {creatingIndentId === item.id ? 'Creating Indent...' : 'Create Prefilled Indent →'}
                            </button>
                          )}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>

            {modalError && (
              <div className="p-2.5 text-xs bg-critical-bg text-critical-text border border-critical-border rounded-lg">
                {modalError}
              </div>
            )}
          </div>
        )}
      </Dialog>
    </div>
  );
}
