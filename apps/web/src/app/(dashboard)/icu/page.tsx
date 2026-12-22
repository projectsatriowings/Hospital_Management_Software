'use client';

import { formatDateTimeIN } from '@/lib/dateFormat';
import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { HeartPulse, RefreshCw, AlertTriangle, BedDouble, Activity, Plus } from 'lucide-react';
import { Button, Badge, Dialog, ErrorState, Input, Skeleton } from '@enterprise-hms/ui';
import { icuApi, ipdApi } from '@/lib/api';

export default function IcuPage() {
  const [flowsheets, setFlowsheets] = useState<any[]>([]);
  const [admissions, setAdmissions] = useState<any[]>([]);
  const [icuBedStats, setIcuBedStats] = useState<{ available: number; occupied: number; total: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [recordOpen, setRecordOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const emptyForm = {
    encounterId: '',
    heartRate: '',
    bpSystolic: '',
    bpDiastolic: '',
    spo2: '',
    respRate: '',
    temperature: '',
    gcs: '',
    ventMode: '',
    fio2: '',
    peep: '',
    ivIntake: '',
    enteralIntake: '',
    urineOutput: '',
    drainOutput: '',
    notes: '',
  };
  const [form, setForm] = useState(emptyForm);
  const setField = (k: keyof typeof emptyForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));
  const num = (v: string) => (v.trim() === '' ? undefined : Number(v));

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const [flowRes, admRes, bedRes] = await Promise.allSettled([
        icuApi.getFlowsheets(),
        ipdApi.getAdmissions({ status: 'ACTIVE' }),
        ipdApi.getBedBoard(),
      ]);
      const errors: string[] = [];
      const allActiveAdms = admRes.status === 'fulfilled' && Array.isArray(admRes.value?.data) ? admRes.value.data : [];
      const icuOnlyAdms = allActiveAdms.filter((a: any) =>
        (a.bedAllocations || []).some(
          (ba: any) =>
            ba.bed?.bedType === 'ICU' ||
            ba.bed?.bedType === 'VENTILATOR' ||
            ba.bed?.ward?.wardType === 'ICU'
        )
      );
      const icuEncIds = new Set(icuOnlyAdms.map((a: any) => a.encounterId).filter(Boolean));
      if (flowRes.status === 'fulfilled') {
        const rawFlows = Array.isArray(flowRes.value?.data) ? flowRes.value.data : [];
        setFlowsheets(rawFlows.filter((f: any) => icuEncIds.has(f.encounterId)));
      } else {
        errors.push((flowRes.reason as any)?.message || 'Failed to load ICU flowsheets');
      }
      if (admRes.status === 'fulfilled') {
        setAdmissions(icuOnlyAdms);
      } else {
        errors.push((admRes.reason as any)?.message || 'Failed to load active admissions');
      }
      if (bedRes.status === 'fulfilled' && bedRes.value?.data) {
        const bb = bedRes.value.data;
        setIcuBedStats({
          available: Number(bb.icuAvailableBeds ?? 0),
          occupied: Number(bb.icuOccupiedBeds ?? 0),
          total: Number(bb.icuTotalBeds ?? 0),
        });
      }
      if (errors.length > 0) {
        setError(errors.join(' · '));
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load ICU monitoring data');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const patientLabel = (a: any) =>
    `${[a.patient?.firstName, a.patient?.lastName].filter(Boolean).join(' ') || 'Patient'}${a.patient?.mrn ? ` (${a.patient.mrn})` : ''}${
      a.bedAllocations?.[0]?.bed?.bedNumber ? ` · Bed ${a.bedAllocations[0].bed.bedNumber}` : ''
    }`;
  const patientByEncounter = new Map(admissions.filter((a) => a.encounterId).map((a) => [a.encounterId, patientLabel(a)]));

  const saveObservation = async () => {
    setFormError(null);
    if (!form.encounterId) {
      setFormError('Select the admitted patient');
      return;
    }
    const vitals = {
      heartRate: num(form.heartRate),
      bpSystolic: num(form.bpSystolic),
      bpDiastolic: num(form.bpDiastolic),
      spo2: num(form.spo2),
      respRate: num(form.respRate),
      temperature: num(form.temperature),
      gcs: num(form.gcs),
    };
    if (Object.values(vitals).every((v) => v === undefined)) {
      setFormError('Enter at least one vital sign');
      return;
    }
    if (Object.values(vitals).some((v) => v !== undefined && Number.isNaN(v))) {
      setFormError('Vital signs must be numbers');
      return;
    }
    const vent =
      form.ventMode || form.fio2 || form.peep
        ? { mode: form.ventMode || undefined, fio2: num(form.fio2), peep: num(form.peep) }
        : undefined;
    try {
      setSaving(true);
      const res: any = await icuApi.createFlowsheet({
        encounterId: form.encounterId,
        vitalSigns: vitals,
        ventilatorParams: vent,
        fluidBalance: {
          ivIntake: num(form.ivIntake) ?? 0,
          enteralIntake: num(form.enteralIntake) ?? 0,
          urineOutput: num(form.urineOutput) ?? 0,
          drainOutput: num(form.drainOutput) ?? 0,
        },
        notes: form.notes.trim() || undefined,
      });
      const alarms: string[] = res?.data?.criticalAlarms || [];
      setNotice(alarms.length ? `Saved. Critical alarms: ${alarms.join(', ')}` : 'Observation saved.');
      setRecordOpen(false);
      setForm(emptyForm);
      loadData();
    } catch (err: any) {
      setFormError(err?.message || 'Could not save the observation');
    } finally {
      setSaving(false);
    }
  };

  const criticalCount = flowsheets.filter(
    (f) => Array.isArray(f.criticalAlarms) && f.criticalAlarms.length > 0
  ).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-text tracking-tight flex items-center gap-2">
            <HeartPulse className="w-5 h-5 text-brand" />
            Intensive Care Unit (ICU) Monitoring
          </h1>
          <p className="text-xs text-text-muted mt-0.5">
            Supervisory ICU flowsheets, acuity indicators, critical alarms, and inpatient charts.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={loadData} disabled={loading}>
            <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => setRecordOpen(true)}
            disabled={!admissions.some((a) => Boolean(a.encounterId))}
          >
            <Plus className="w-4 h-4 mr-1.5" />
            Record Observation
          </Button>
          <Link href="/ipd/bed-board">
            <Button variant="outline" size="sm">
              <BedDouble className="w-4 h-4 mr-1.5" />
              Bed Board
            </Button>
          </Link>
        </div>
      </div>

      {error && <ErrorState title="ICU data unavailable" message={error} onRetry={loadData} />}
      {notice && (
        <p role="status" className="p-2 rounded-lg text-xs bg-stable-bg text-stable-text border border-stable-border">
          {notice}
        </p>
      )}

      <Dialog
        isOpen={recordOpen}
        onClose={() => setRecordOpen(false)}
        title="Record ICU Observation"
        description="Bedside vitals, ventilator settings and fluid balance. Alarms are calculated automatically."
        maxWidth="2xl"
      >
        <div className="space-y-4 text-xs">
          <label className="block">
            <span className="text-text font-medium">Admitted patient *</span>
            <select
              className="mt-1 w-full px-3 py-2 border border-border rounded-lg bg-surface text-text"
              value={form.encounterId}
              onChange={setField('encounterId')}
            >
              <option value="">Select patient…</option>
              {admissions
                .filter((a) => a.encounterId)
                .map((a) => (
                  <option key={a.id} value={a.encounterId}>
                    {patientLabel(a)}
                  </option>
                ))}
            </select>
          </label>
          <div>
            <p className="font-semibold text-text mb-2">Vital signs</p>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <Input label="Heart rate (/min)" inputMode="numeric" value={form.heartRate} onChange={setField('heartRate')} />
              <Input label="BP systolic" inputMode="numeric" value={form.bpSystolic} onChange={setField('bpSystolic')} />
              <Input label="BP diastolic" inputMode="numeric" value={form.bpDiastolic} onChange={setField('bpDiastolic')} />
              <Input label="SpO₂ (%)" inputMode="numeric" value={form.spo2} onChange={setField('spo2')} />
              <Input label="Resp. rate (/min)" inputMode="numeric" value={form.respRate} onChange={setField('respRate')} />
              <Input label="Temp (°C)" inputMode="decimal" value={form.temperature} onChange={setField('temperature')} />
              <Input label="GCS (3–15)" inputMode="numeric" value={form.gcs} onChange={setField('gcs')} />
            </div>
          </div>
          <div>
            <p className="font-semibold text-text mb-2">Ventilator (if on support)</p>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              <Input label="Mode" placeholder="e.g. SIMV" value={form.ventMode} onChange={setField('ventMode')} />
              <Input label="FiO₂ (%)" inputMode="numeric" value={form.fio2} onChange={setField('fio2')} />
              <Input label="PEEP" inputMode="numeric" value={form.peep} onChange={setField('peep')} />
            </div>
          </div>
          <div>
            <p className="font-semibold text-text mb-2">Fluid balance (mL)</p>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <Input label="IV intake" inputMode="numeric" value={form.ivIntake} onChange={setField('ivIntake')} />
              <Input label="Oral / enteral" inputMode="numeric" value={form.enteralIntake} onChange={setField('enteralIntake')} />
              <Input label="Urine output" inputMode="numeric" value={form.urineOutput} onChange={setField('urineOutput')} />
              <Input label="Drain output" inputMode="numeric" value={form.drainOutput} onChange={setField('drainOutput')} />
            </div>
          </div>
          <label className="block">
            <span className="text-text font-medium">Notes</span>
            <textarea
              className="mt-1 w-full px-3 py-2 border border-border rounded-lg bg-surface text-text min-h-[60px]"
              value={form.notes}
              onChange={setField('notes')}
            />
          </label>
          {formError && (
            <p role="alert" className="p-2 rounded-lg bg-critical-bg text-critical-text border border-critical-border">
              {formError}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button variant="outline" size="sm" onClick={() => setRecordOpen(false)} disabled={saving}>
              Cancel
            </Button>
            <Button variant="primary" size="sm" onClick={saveObservation} isLoading={saving}>
              Save Observation
            </Button>
          </div>
        </div>
      </Dialog>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-surface border border-border rounded-xl p-4">
          <div className="text-xs text-text-muted">ICU Beds Available</div>
          {loading ? (
            <Skeleton className="h-8 w-14 mt-1.5" />
          ) : (
            <div className="text-2xl font-bold font-mono text-stable mt-1">
              {icuBedStats ? `${icuBedStats.available} / ${icuBedStats.total}` : '—'}
            </div>
          )}
        </div>
        <div className="bg-surface border border-border rounded-xl p-4">
          <div className="text-xs text-text-muted">Active IPD / ICU Admissions</div>
          {loading ? (
            <Skeleton className="h-8 w-14 mt-1.5" />
          ) : (
            <div className="text-2xl font-bold font-mono text-text mt-1">{error && admissions.length === 0 ? '—' : admissions.length}</div>
          )}
        </div>
        <div className="bg-surface border border-border rounded-xl p-4">
          <div className="text-xs text-text-muted">Recorded ICU Flowsheets</div>
          {loading ? (
            <Skeleton className="h-8 w-14 mt-1.5" />
          ) : (
            <div className="text-2xl font-bold font-mono text-text mt-1">{error && flowsheets.length === 0 ? '—' : flowsheets.length}</div>
          )}
        </div>
        <div className="bg-surface border border-border rounded-xl p-4">
          <div className="text-xs text-text-muted flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 text-critical-text" /> Critical Acuity Alarms
          </div>
          {loading ? (
            <Skeleton className="h-8 w-14 mt-1.5" />
          ) : (
            <div className="text-2xl font-bold font-mono text-critical-text mt-1">{error && flowsheets.length === 0 ? '—' : criticalCount}</div>
          )}
        </div>
      </div>

      <div className="bg-surface border border-border rounded-xl shadow-xs overflow-hidden">
        <div className="p-4 border-b border-border bg-surface-subtle/50 flex items-center justify-between">
          <h2 className="text-sm font-bold text-text flex items-center gap-2">
            <Activity className="w-4 h-4 text-brand" />
            Recent ICU Flowsheet Assessments
          </h2>
          <span className="text-xs text-text-muted">{flowsheets.length} entries</span>
        </div>
        {loading ? (
          <div className="p-6 space-y-3">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : flowsheets.length === 0 ? (
          <div className="p-8 text-center text-xs text-text-muted">
            No ICU flowsheet records found for the current hospital scope.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-text-muted">
              <thead className="bg-surface-subtle border-b border-border uppercase font-semibold">
                <tr>
                  <th className="px-4 py-3">Recorded At</th>
                  <th className="px-4 py-3">Patient</th>
                  <th className="px-4 py-3">Acuity Indicator</th>
                  <th className="px-4 py-3">Critical Alarms</th>
                  <th className="px-4 py-3">Fluid Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {flowsheets.map((f) => (
                  <tr key={f.id} className="hover:bg-surface-subtle/50">
                    <td className="px-4 py-3 font-mono text-[11px] text-text">
                      {formatDateTimeIN(f.recordTime || f.createdAt)}
                    </td>
                    <td className="px-4 py-3 text-[11px]">{patientByEncounter.get(f.encounterId) || f.patientLabel || 'Admitted Patient'}</td>
                    <td className="px-4 py-3">
                      <Badge
                        variant={
                          f.preliminaryAcuityIndicator === 'CRITICAL' || f.preliminaryAcuityIndicator === 'HIGH'
                            ? 'critical'
                            : f.preliminaryAcuityIndicator === 'MODERATE'
                            ? 'warning'
                            : 'stable'
                        }
                        size="sm"
                      >
                        {String(f.preliminaryAcuityIndicator || 'LOW').replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase())}
                      </Badge>
                    </td>
                    <td className="px-4 py-3 text-text">
                      {Array.isArray(f.criticalAlarms) && f.criticalAlarms.length > 0
                        ? f.criticalAlarms
                            .map((a: string) =>
                              String(a || '')
                                .replace(/_/g, ' ')
                                .toLowerCase()
                                .replace(/\b\w/g, (c) => c.toUpperCase())
                            )
                            .join(', ')
                        : 'None'}
                    </td>
                    <td className="px-4 py-3 font-mono">
                      {f.fluidBalance ? `Net ${f.fluidBalance.netBalance ?? 0} mL` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
