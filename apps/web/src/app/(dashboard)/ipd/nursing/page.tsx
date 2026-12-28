'use client';

import { formatTimeIN } from '@/lib/dateFormat';
import { useState, useEffect, useRef, useCallback } from 'react';
import Link from 'next/link';
import { ipdApi, patientsApi, invalidateClientGetCache } from '@/lib/api';
import { usePermissions } from '@/lib/permissions';
import { AutoSyncBadge } from '@/components/AutoSyncBadge';
import { Select, Button, Dialog, Textarea, Input, Skeleton, ErrorState, ToastContainer } from '@enterprise-hms/ui';
import type { ToastMessage, ToastVariant } from '@enterprise-hms/ui';
import { calculateNews2 } from '@enterprise-hms/types';
import { AlertCircle, FileText, Activity, FlaskConical, Pill } from 'lucide-react';

export default function NursingStationPage() {
  const { can } = usePermissions();
  const canRecordNursing = can('ipd.nursing.create');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeAdmissions, setActiveAdmissions] = useState<any[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [wardFilter, setWardFilter] = useState('ALL');
  
  // Handover state
  const [handoverModalOpen, setHandoverModalOpen] = useState(false);
  const [selectedAdmForHandover, setSelectedAdmForHandover] = useState<any>(null);
  const [handoverNote, setHandoverNote] = useState('');
  const [submittingHandover, setSubmittingHandover] = useState(false);

  // NEWS2 vitals state
  const [vitalsModalOpen, setVitalsModalOpen] = useState(false);
  const [selectedAdmForVitals, setSelectedAdmForVitals] = useState<any>(null);
  const [vitals, setVitals] = useState({
    respRate: '',
    spo2: '',
    spo2Scale: 'SCALE_1' as 'SCALE_1' | 'SCALE_2',
    bpSystolic: '',
    bpDiastolic: '',
    pulse: '',
    temperature: '',
    consciousness: 'ALERT',
    onOxygen: false,
  });
  const [news2Result, setNews2Result] = useState<any>(null);

  const liveNews2 = (() => {
    const num = (v: string) => (v.trim() === '' ? undefined : Number(v));
    const hasAny =
      vitals.respRate.trim() !== '' ||
      vitals.spo2.trim() !== '' ||
      vitals.bpSystolic.trim() !== '' ||
      vitals.pulse.trim() !== '' ||
      vitals.temperature.trim() !== '';
    if (!hasAny) return null;
    const rr = num(vitals.respRate);
    const sp = num(vitals.spo2);
    const sbp = num(vitals.bpSystolic);
    const dbp = num(vitals.bpDiastolic);
    const hr = num(vitals.pulse);
    const tmp = num(vitals.temperature);
    const outOfRange =
      (rr !== undefined && (rr < 4 || rr > 80)) ||
      (sp !== undefined && (sp < 30 || sp > 100)) ||
      (sbp !== undefined && (sbp < 30 || sbp > 350)) ||
      (dbp !== undefined && (dbp < 20 || dbp > 250)) ||
      (hr !== undefined && (hr < 20 || hr > 300)) ||
      (tmp !== undefined && (tmp < 25 || tmp > 45));
    if (outOfRange) return null;
    return calculateNews2({
      respRate: rr,
      spo2: sp,
      spo2Scale: vitals.spo2Scale,
      onOxygen: vitals.onOxygen,
      bpSystolic: sbp,
      pulse: hr,
      temperature: tmp,
      consciousness: vitals.consciousness,
    });
  })();
  const [submittingVitals, setSubmittingVitals] = useState(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const vitalsSubmitLockRef = useRef(false);
  const vitalsIdempotencyKeyRef = useRef<string>('');

  const showToast = useCallback((title: string, description?: string, variant: ToastVariant = 'info') => {
    const id = `toast-${Date.now().toString(36)}-${typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID().slice(0, 6) : '0'}`;
    setToasts((prev) => [...prev, { id, title, description, variant }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const modalOpenRef = useRef(false);
  useEffect(() => {
    modalOpenRef.current = Boolean(handoverModalOpen || vitalsModalOpen);
  }, [handoverModalOpen, vitalsModalOpen]);

  const loadData = useCallback(async (silent = false) => {
    try {
      if (!silent) setLoading(true);
      else setRefreshing(true);
      setLoadError(null);
      const res = await ipdApi.getNursingWorklist();
      setActiveAdmissions(res.data || []);
      setLastUpdated(new Date());
    } catch (err: any) {
      if (!silent) {
        setLoadError(err?.message || 'Failed to load nursing worklist data');
      }
    } finally {
      if (!silent) setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible' && !modalOpenRef.current) {
        void loadData(true);
      }
    }, 10000);
    const onFocus = () => {
      if (!modalOpenRef.current) void loadData(true);
    };
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
    };
  }, [loadData]);

  const filtered = activeAdmissions.filter((adm) => {
    const name = `${adm.patient?.firstName || ''} ${adm.patient?.lastName || ''}`.toLowerCase();
    const mrn = (adm.patient?.mrn || '').toLowerCase();
    const bed = adm.bedAllocations?.[0]?.bed?.bedNumber?.toLowerCase() || '';
    const q = searchTerm.toLowerCase();
    const matchesSearch = !q || name.includes(q) || mrn.includes(q) || bed.includes(q);

    const wardName = adm.bedAllocations?.[0]?.bed?.ward?.name;
    const matchesWard = wardFilter === 'ALL' || wardName === wardFilter;

    return matchesSearch && matchesWard;
  });

  const wards = Array.from(
    new Set(
      activeAdmissions
        .map((adm) => adm.bedAllocations?.[0]?.bed?.ward?.name)
        .filter(Boolean)
    )
  );

  const handleSaveHandover = async () => {
    if (!selectedAdmForHandover || !handoverNote.trim()) return;
    try {
      setSubmittingHandover(true);
      await ipdApi.createNursingNote(selectedAdmForHandover.id, {
        observation: handoverNote.trim(),
        intervention: 'Shift Handover'
      });
      setHandoverModalOpen(false);
      setHandoverNote('');
      setSelectedAdmForHandover(null);
      invalidateClientGetCache('/ipd');
      await loadData(true);
    } catch (err) {
      console.error(err);
    } finally {
      setSubmittingHandover(false);
    }
  };
  
  const openHandover = (adm: any) => {
    setSelectedAdmForHandover(adm);
    setHandoverNote('');
    setHandoverModalOpen(true);
  };

  const openVitals = (adm: any) => {
    setSelectedAdmForVitals(adm);
    setVitals({ respRate: '', spo2: '', spo2Scale: 'SCALE_1', bpSystolic: '', bpDiastolic: '', pulse: '', temperature: '', consciousness: 'ALERT', onOxygen: false });
    setNews2Result(null);
    vitalsSubmitLockRef.current = false;
    vitalsIdempotencyKeyRef.current =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `news2-${Date.now()}-${activeAdmissions.length}`;
    setVitalsModalOpen(true);
  };

  const handleSaveVitals = async () => {
    if (!selectedAdmForVitals || vitalsSubmitLockRef.current || submittingVitals) return;
    if (
      !vitals.respRate.trim() ||
      !vitals.spo2.trim() ||
      !vitals.bpSystolic.trim() ||
      !vitals.bpDiastolic.trim() ||
      !vitals.pulse.trim() ||
      !vitals.temperature.trim()
    ) {
      showToast(
        'Vitals required',
        'Please enter RR, SpO2, Systolic BP, Diastolic BP, Pulse, and Temperature before saving.',
        'error'
      );
      return;
    }
    const num = (v: string) => (v.trim() === '' ? undefined : Number(v));
    const rrVal = Number(vitals.respRate);
    const spo2Val = Number(vitals.spo2);
    const sbpVal = Number(vitals.bpSystolic);
    const dbpVal = Number(vitals.bpDiastolic);
    const pulseVal = Number(vitals.pulse);
    const tempVal = Number(vitals.temperature);
    if (!Number.isFinite(rrVal) || rrVal < 4 || rrVal > 80) {
      showToast('Invalid Respiratory Rate', 'Respiratory Rate must be between 4 and 80 /min.', 'error');
      return;
    }
    if (!Number.isFinite(spo2Val) || spo2Val < 30 || spo2Val > 100) {
      showToast('Invalid SpO2', 'SpO2 must be between 30% and 100%.', 'error');
      return;
    }
    if (!Number.isFinite(sbpVal) || sbpVal < 30 || sbpVal > 350 || !Number.isFinite(dbpVal) || dbpVal < 20 || dbpVal > 250) {
      showToast('Invalid Blood Pressure', 'Systolic BP (30–350) and Diastolic BP (20–250) must be within clinical range.', 'error');
      return;
    }
    if (sbpVal <= dbpVal) {
      showToast('Invalid Blood Pressure', 'Systolic BP must be greater than Diastolic BP.', 'error');
      return;
    }
    if (!Number.isFinite(pulseVal) || pulseVal < 20 || pulseVal > 300) {
      showToast('Invalid Pulse Rate', 'Pulse Rate must be between 20 and 300 bpm.', 'error');
      return;
    }
    if (!Number.isFinite(tempVal) || tempVal < 25 || tempVal > 45) {
      showToast('Invalid Temperature', 'Temperature must be between 25 °C and 45 °C.', 'error');
      return;
    }
    vitalsSubmitLockRef.current = true;
    try {
      setSubmittingVitals(true);
      const res = await ipdApi.createNursingAssessment(selectedAdmForVitals.id, {
        idempotencyKey: vitalsIdempotencyKeyRef.current,
        recordedAt: new Date().toISOString(),
        vitals: {
          respRate: num(vitals.respRate),
          spo2: num(vitals.spo2),
          spo2Scale: vitals.spo2Scale,
          onOxygen: vitals.onOxygen,
          bpSystolic: num(vitals.bpSystolic),
          bpDiastolic: num(vitals.bpDiastolic),
          pulse: num(vitals.pulse),
          temperature: num(vitals.temperature),
          consciousness: vitals.consciousness,
        },
      });
      const savedNews2 = res.data?.news2 || null;
      setNews2Result(savedNews2);
      setVitalsModalOpen(false);
      invalidateClientGetCache('/ipd');
      await loadData(true);
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('hms:refresh-badges'));
      showToast(
        'NEWS2 assessment saved',
        savedNews2
          ? `NEWS2 Score ${savedNews2.score} (${savedNews2.risk} risk) recorded.`
          : 'Vitals recorded successfully.',
        savedNews2?.risk === 'HIGH' ? 'warning' : 'success'
      );
    } catch (err: any) {
      showToast(
        'Failed to save NEWS2 assessment',
        err?.message || 'Unable to save vitals. Your entered values were preserved so you can retry.',
        'error'
      );
    } finally {
      vitalsSubmitLockRef.current = false;
      setSubmittingVitals(false);
    }
  };

  // KPIs — count due/overdue MAR doses (scheduled <= now + 30 min window or DELAYED)
  const dueCutoffMs = Date.now() + 30 * 60 * 1000;
  const isDueNow = (a: any) =>
    a.status === 'DELAYED' || !a.scheduledTime || new Date(a.scheduledTime).getTime() <= dueCutoffMs;

  const totalMedsDue = filtered.reduce((acc, adm) => {
    let due = 0;
    adm.medicationOrders?.forEach((o: any) => {
      due += (o.administrations || []).filter(isDueNow).length;
    });
    return acc + due;
  }, 0);

  const totalPendingOrders = filtered.reduce((acc, adm) => {
    return acc + (adm.inpatientOrders?.length || 0);
  }, 0);

  const totalAlerts = filtered.reduce((acc, adm) => {
    return acc + (adm.patient?.alerts?.length || 0);
  }, 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-text tracking-tight">Nursing Workstation</h1>
          <p className="text-text-muted text-sm mt-0.5">
            Manage your ward worklist: monitor tasks due, track medications, and record shift handovers.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <AutoSyncBadge
            lastUpdated={lastUpdated}
            refreshing={loading || refreshing}
            onRefresh={() => void loadData()}
            intervalSeconds={10}
          />
          <Link
            href="/ipd/bed-board"
            className="inline-flex items-center px-4 py-2 border border-border text-sm font-medium rounded-lg text-text bg-surface hover:bg-surface-subtle shadow-sm transition-colors"
          >
            Bed Board Visualizer
          </Link>
        </div>
      </div>

      {/* Summary KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
        <div className="bg-surface p-5 rounded-xl border border-border shadow-sm">
          <p className="text-xs text-text-muted font-semibold uppercase tracking-wider">Active Inpatients</p>
          {loading ? <Skeleton className="h-8 w-14 mt-2" /> : loadError ? <p className="text-2xl font-bold text-text-muted mt-2">—</p> : <p className="text-2xl font-bold text-text mt-2 tabular-nums">{filtered.length}</p>}
          <p className="text-xs text-text-muted mt-1">Currently in selected ward(s)</p>
        </div>
        <div className="bg-surface p-5 rounded-xl border border-border shadow-sm">
          <p className="text-xs text-text-muted font-semibold uppercase tracking-wider">Meds Due / Overdue</p>
          {loading ? <Skeleton className="h-8 w-14 mt-2" /> : loadError ? <p className="text-2xl font-bold text-text-muted mt-2">—</p> : <p className="text-2xl font-bold text-critical mt-2 tabular-nums">{totalMedsDue}</p>}
          <p className="text-xs text-text-muted mt-1">From MAR schedule</p>
        </div>
        <div className="bg-surface p-5 rounded-xl border border-border shadow-sm">
          <p className="text-xs text-text-muted font-semibold uppercase tracking-wider">Pending Ward Orders</p>
          {loading ? <Skeleton className="h-8 w-14 mt-2" /> : loadError ? <p className="text-2xl font-bold text-text-muted mt-2">—</p> : <p className="text-2xl font-bold text-warning mt-2 tabular-nums">{totalPendingOrders}</p>}
          <p className="text-xs text-text-muted mt-1">IPD Lab, Rad &amp; Dietary</p>
        </div>
        <div className="bg-surface p-5 rounded-xl border border-border shadow-sm">
          <p className="text-xs text-text-muted font-semibold uppercase tracking-wider">Critical Alerts</p>
          {loading ? <Skeleton className="h-8 w-14 mt-2" /> : loadError ? <p className="text-2xl font-bold text-text-muted mt-2">—</p> : <p className="text-2xl font-bold text-critical mt-2 tabular-nums">{totalAlerts}</p>}
          <p className="text-xs text-text-muted mt-1">Active patient flags</p>
        </div>
      </div>

      {loadError && (
        <ErrorState
          title="Unable to Load Nursing Worklist"
          message={loadError}
          onRetry={loadData}
        />
      )}

      {/* Main Worklist Table */}
      <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
        <div className="p-4 border-b border-border flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 bg-surface-subtle/30">
          <input
            type="text"
            placeholder="Search patient, bed number, MRN..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full sm:w-80 px-3 py-1.5 border border-border rounded-lg text-sm focus:outline-none focus:ring-1 focus:ring-brand bg-surface"
          />
          <Select
            value={wardFilter}
            onChange={(e) => setWardFilter(e.target.value)}
            className="px-3 py-1.5 border border-border rounded-lg text-sm bg-surface focus:outline-none focus:ring-1 focus:ring-brand w-full sm:w-auto"
          >
            <option value="ALL">All Wards</option>
            {wards.map((w: any) => (
              <option key={w} value={w}>{w}</option>
            ))}
          </Select>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-text">
            <thead className="bg-surface-subtle border-b border-border text-text-muted uppercase text-xs font-semibold">
              <tr>
                <th className="px-6 py-4 whitespace-nowrap">Bed & Ward</th>
                <th className="px-6 py-4">Patient & Flags</th>
                <th className="px-6 py-4">Admission Reason</th>
                <th className="px-6 py-4">Tasks Due</th>
                <th className="px-6 py-4">Latest Handover</th>
                <th className="px-6 py-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {loading ? (
                <tr>
                  <td colSpan={6} className="px-6 py-8 text-center text-text-muted">
                    Loading nursing station registry...
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-6 py-8 text-center text-text-muted">
                    No active inpatients found for this criteria.
                  </td>
                </tr>
              ) : (
                filtered.map((adm) => {
                  const alloc = adm.bedAllocations?.[0];
                  const bed = alloc?.bed;
                  
                  const age = adm.patient?.dateOfBirth ? Math.floor((new Date().getTime() - new Date(adm.patient.dateOfBirth).getTime()) / 31557600000) : '?';
                  
                  const medsCount =
                    adm.medicationOrders?.reduce(
                      (acc: number, curr: any) =>
                        acc + (curr.administrations || []).filter(isDueNow).length,
                      0
                    ) || 0;
                  const ordersCount = adm.inpatientOrders?.length || 0;
                  
                  const activeAllergies = adm.patient?.allergies || [];
                  const activeAlerts = adm.patient?.alerts || [];
                  const latestNote = adm.nursingNotes?.[0];

                  return (
                    <tr key={adm.id} className="hover:bg-surface-subtle/50 transition-colors">
                      <td className="px-6 py-4 whitespace-nowrap align-top">
                        {bed ? (
                          <div>
                            <span className="font-bold text-text text-base">{bed.bedNumber}</span>
                            <span className="text-xs text-text-muted block mt-0.5">
                              {bed.ward?.name || 'General'}
                            </span>
                          </div>
                        ) : (
                          <span className="text-xs text-warning font-semibold bg-warning-bg px-2 py-0.5 rounded-full border border-warning-border">
                            Unallocated
                          </span>
                        )}
                      </td>
                      <td className="px-6 py-4 align-top">
                        <div className="font-semibold text-text">
                          {adm.patient?.firstName} {adm.patient?.lastName}
                        </div>
                        <div className="text-xs text-text-muted mt-0.5 flex flex-wrap items-center gap-1.5">
                          <span>{adm.patient?.mrn} • {age}Y / {adm.patient?.gender?.charAt(0)}</span>
                          {adm.latestNews2 && adm.latestNews2.news2Score !== null && adm.latestNews2.news2Score !== undefined && (
                            <span className={`px-1.5 py-0.5 rounded font-bold text-[10px] ${
                              adm.latestNews2.news2Risk === 'HIGH'
                                ? 'bg-critical-bg text-critical-text border border-critical-border'
                                : adm.latestNews2.news2Risk === 'MEDIUM'
                                ? 'bg-warning-bg text-warning-text border border-warning-border'
                                : 'bg-stable-bg text-stable-text border border-stable-border'
                            }`}>
                              NEWS2: {adm.latestNews2.news2Score} ({adm.latestNews2.news2Risk || 'LOW'})
                            </span>
                          )}
                        </div>
                        
                        {(activeAllergies.length > 0 || activeAlerts.length > 0) && (
                          <div className="mt-2 flex flex-wrap gap-1">
                            {activeAllergies.map((al: any) => (
                              <span key={al.id} className="inline-flex items-center gap-1 text-[10px] font-semibold text-critical bg-critical-bg border border-critical-border px-1.5 py-0.5 rounded">
                                <AlertCircle className="w-3 h-3" />
                                {al.allergen}
                              </span>
                            ))}
                            {activeAlerts.map((al: any) => (
                              <span key={al.id} className="inline-flex items-center gap-1.5 text-[10px] font-semibold text-critical-text bg-critical-bg border border-critical-border px-2 py-0.5 rounded">
                                <Activity className="w-3 h-3 shrink-0" />
                                <span className="truncate max-w-[200px]" title={al.description || al.title}>
                                  {al.description || al.title || 'Clinical Alert'}
                                </span>
                                <button
                                  type="button"
                                  onClick={async () => {
                                    try {
                                      await patientsApi.resolveAlert(adm.patientId, al.id, 'Acknowledged by nurse');
                                      showToast('Alert acknowledged', 'Clinical alert cleared and audited.', 'success');
                                      await loadData();
                                      if (typeof window !== 'undefined') window.dispatchEvent(new Event('hms:refresh-badges'));
                                    } catch (e: any) {
                                      showToast('Acknowledge failed', e?.message || 'Unable to resolve alert', 'error');
                                    }
                                  }}
                                  className="underline font-bold ml-1 hover:no-underline cursor-pointer"
                                >
                                  Ack
                                </button>
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="px-6 py-4 align-top">
                        <div className="text-sm">
                          {adm.reason || 'General inpatient care'}
                        </div>
                        <div className="text-xs text-text-muted mt-1 font-mono">
                          {adm.admissionNumber}
                        </div>
                      </td>
                      <td className="px-6 py-4 align-top">
                        <div className="space-y-1.5">
                          <div className="flex items-center gap-1.5 text-xs font-medium">
                            <Pill className={`w-3.5 h-3.5 ${medsCount > 0 ? 'text-critical' : 'text-stable'}`} />
                            <span className={medsCount > 0 ? 'text-critical font-bold' : 'text-text-muted'}>
                              {medsCount} Meds Due
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 text-xs font-medium">
                            <FlaskConical className={`w-3.5 h-3.5 ${ordersCount > 0 ? 'text-warning' : 'text-stable'}`} />
                            <span className={ordersCount > 0 ? 'text-warning font-bold' : 'text-text-muted'}>
                              {ordersCount} Orders Pending
                            </span>
                          </div>
                        </div>
                      </td>
                      <td className="px-6 py-4 align-top max-w-xs">
                        {latestNote ? (
                          <div>
                            <div className="text-xs font-medium text-text truncate" title={latestNote.observation}>
                              &ldquo;{latestNote.observation}&rdquo;
                            </div>
                            <div className="text-[10px] text-text-muted mt-1 flex justify-between items-center">
                              <span>By {latestNote.nurse?.firstName} {latestNote.nurse?.lastName}</span>
                              <span>{formatTimeIN(latestNote.createdAt)}</span>
                            </div>
                          </div>
                        ) : (
                          <span className="text-xs text-text-muted italic">No handover notes</span>
                        )}
                      </td>
                      <td className="px-6 py-4 align-top text-right space-y-2">
                        <Link
                          href={`/ipd/chart/${adm.id}?tab=mar`}
                          className="w-full inline-flex justify-center items-center gap-1 text-xs font-semibold text-brand hover:text-brand-hover bg-brand-bg px-3 py-1.5 rounded-lg border border-brand/20 transition-colors"
                        >
                          <Pill className="w-3.5 h-3.5" /> {medsCount > 0 ? `Administer MAR (${medsCount})` : 'Open MAR'}
                        </Link>
                        <Link
                          href={`/ipd/chart/${adm.id}`}
                          className="w-full inline-flex justify-center items-center gap-1 text-xs font-semibold text-text hover:bg-surface-subtle px-3 py-1.5 rounded-lg border border-border transition-colors"
                        >
                          <FileText className="w-3.5 h-3.5" /> Open Chart
                        </Link>
                        {canRecordNursing && (
                        <>
                        <button
                          onClick={() => openHandover(adm)}
                          className="w-full inline-flex justify-center items-center gap-1 text-xs font-semibold text-text hover:bg-surface-subtle px-3 py-1.5 rounded-lg border border-border transition-colors mt-2"
                        >
                          Log Handover
                        </button>
                        <button
                          onClick={() => openVitals(adm)}
                          className="w-full inline-flex justify-center items-center gap-1 text-xs font-semibold text-text hover:bg-surface-subtle px-3 py-1.5 rounded-lg border border-border transition-colors mt-2"
                        >
                          <Activity className="w-3.5 h-3.5" /> Record Vitals (NEWS2)
                        </button>
                        </>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
      
      <Dialog 
        isOpen={handoverModalOpen} 
        onClose={() => setHandoverModalOpen(false)}
        title="Shift Handover Note"
      >
        <div className="space-y-4">
          <p className="text-sm text-text-muted">
            Record clinical status and handover instructions (SBAR format recommended) for {selectedAdmForHandover?.patient?.firstName} {selectedAdmForHandover?.patient?.lastName}.
          </p>
          <Textarea
            value={handoverNote}
            onChange={(e) => setHandoverNote(e.target.value)}
            placeholder="Situation, Background, Assessment, Recommendation..."
            rows={5}
            className="w-full text-sm"
          />
          <div className="flex justify-end gap-3 pt-4 border-t border-border mt-6">
            <Button variant="outline" onClick={() => setHandoverModalOpen(false)}>
              Cancel
            </Button>
            <Button 
              onClick={handleSaveHandover} 
              disabled={submittingHandover || !handoverNote.trim()}
            >
              {submittingHandover ? 'Saving...' : 'Save Note'}
            </Button>
          </div>
        </div>
      </Dialog>

      <Dialog
        isOpen={vitalsModalOpen}
        onClose={() => setVitalsModalOpen(false)}
        title="Record Vitals — NEWS2 Early Warning Score"
      >
        <div className="space-y-4">
          <p className="text-sm text-text-muted">
            Enter current vitals for {selectedAdmForVitals?.patient?.firstName} {selectedAdmForVitals?.patient?.lastName}.
            The NEWS2 score and risk band are calculated automatically.
          </p>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-text mb-1">Respiratory Rate (/min) *</label>
              <Input type="number" required value={vitals.respRate} onChange={(e) => setVitals({ ...vitals, respRate: e.target.value })} placeholder="Enter RR" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-text mb-1">SpO2 (%) *</label>
              <Input type="number" required value={vitals.spo2} onChange={(e) => setVitals({ ...vitals, spo2: e.target.value })} placeholder="Enter SpO2" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-text mb-1">Systolic BP (mmHg) *</label>
              <Input type="number" required value={vitals.bpSystolic} onChange={(e) => setVitals({ ...vitals, bpSystolic: e.target.value })} placeholder="Enter SBP" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-text mb-1">Diastolic BP (mmHg) *</label>
              <Input type="number" required value={vitals.bpDiastolic} onChange={(e) => setVitals({ ...vitals, bpDiastolic: e.target.value })} placeholder="Enter DBP" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-text mb-1">Pulse (/min) *</label>
              <Input type="number" required value={vitals.pulse} onChange={(e) => setVitals({ ...vitals, pulse: e.target.value })} placeholder="Enter Pulse" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-text mb-1">Temperature (°C) *</label>
              <Input type="number" required step="0.1" value={vitals.temperature} onChange={(e) => setVitals({ ...vitals, temperature: e.target.value })} placeholder="Enter Temp" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-text mb-1">Consciousness</label>
              <Select
                className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-surface focus:outline-none focus:ring-2 focus:ring-brand"
                value={vitals.consciousness}
                onChange={(e: any) => setVitals({ ...vitals, consciousness: e.target.value })}
              >
                <option value="ALERT">Alert</option>
                <option value="CONFUSION">New Confusion</option>
                <option value="VOICE">Responds to Voice</option>
                <option value="PAIN">Responds to Pain</option>
                <option value="UNRESPONSIVE">Unresponsive</option>
              </Select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-text mb-1">SpO2 Scale</label>
              <Select
                className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-surface focus:outline-none focus:ring-2 focus:ring-brand"
                value={vitals.spo2Scale}
                onChange={(e: any) => setVitals({ ...vitals, spo2Scale: e.target.value as 'SCALE_1' | 'SCALE_2' })}
              >
                <option value="SCALE_1">Scale 1 (Standard)</option>
                <option value="SCALE_2">Scale 2 (Hypercapnic / COPD)</option>
              </Select>
            </div>
            <div className="flex items-end pb-2">
              <label className="flex items-center gap-2 text-sm text-text cursor-pointer">
                <input
                  type="checkbox"
                  checked={vitals.onOxygen}
                  onChange={(e) => setVitals({ ...vitals, onOxygen: e.target.checked })}
                />
                On supplemental oxygen (+2)
              </label>
            </div>
          </div>

          {(news2Result || liveNews2) && (() => {
            const active = news2Result || liveNews2;
            const isPreview = !news2Result;
            return (
              <div className={`p-4 rounded-lg border text-center ${active.risk === 'HIGH' ? 'bg-critical-bg border-critical-border text-critical-text' : active.risk === 'MEDIUM' ? 'bg-warning-bg border-warning-border text-warning-text' : 'bg-stable-bg border-stable-border text-stable-text'}`}>
                <div className="text-[11px] uppercase tracking-wider font-semibold opacity-80">
                  {isPreview ? 'Live NEWS2 Preview' : 'Saved NEWS2 Result'}
                </div>
                <div className="text-3xl font-bold mt-0.5">{active.score}</div>
                <div className="text-sm font-semibold">
                  NEWS2 Score — {active.risk} RISK
                  {active.redFlag && ' (RED FLAG)'}
                </div>
                <div className="text-xs mt-1">{active.escalationAlert}</div>
                {active.components && Object.keys(active.components).length > 0 && (() => {
                  const NEWS2_LABELS: Record<string, string> = {
                    respRate: 'Resp. Rate',
                    spo2: 'SpO2',
                    oxygen: 'Supplemental O2',
                    onOxygen: 'Supplemental O2',
                    bpSystolic: 'Systolic BP',
                    pulse: 'Heart Rate',
                    temperature: 'Temperature',
                    consciousness: 'Consciousness',
                  };
                  return (
                  <div className="mt-2 flex flex-wrap justify-center gap-1.5 text-[11px]">
                    {Object.entries(active.components).map(([k, v]: [string, any]) => (
                      <span key={k} className="px-2 py-0.5 rounded bg-surface/80 border border-border font-medium">
                        {NEWS2_LABELS[k] || k}: {v}
                      </span>
                    ))}
                  </div>
                  );
                })()}
              </div>
            );
          })()}

          <div className="flex justify-end gap-3 pt-4 border-t border-border mt-6">
            <Button variant="outline" onClick={() => setVitalsModalOpen(false)} disabled={submittingVitals}>
              Close
            </Button>
            <Button onClick={handleSaveVitals} disabled={submittingVitals} isLoading={submittingVitals}>
              {submittingVitals ? 'Saving NEWS2...' : 'Save & Calculate NEWS2'}
            </Button>
          </div>
        </div>
      </Dialog>

      {toasts.length > 0 && (
        <ToastContainer
          toasts={toasts}
          onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
        />
      )}
    </div>
  );
}
