'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  Button,
  Badge,
  Dialog,
  Input,
  Select,
  Textarea,
  EmptyState,
  ErrorState,
  Skeleton,
} from '@enterprise-hms/ui';
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  Clock,
  UserPlus,
  ShieldAlert,
  Flame,
  User,
  HeartPulse,
  RefreshCw,
} from 'lucide-react';
import { emergencyApi } from '@/lib/api';
import { PatientPicker, SelectedPatient } from '@/components/PatientPicker';

interface ErBoardPatient {
  encounterId: string;
  patient: {
    id: string;
    mrn: string;
    firstName: string;
    lastName: string;
    gender: string;
    allergies?: Array<{ allergen: string }>;
    alerts?: Array<{ description: string; severity: string }>;
  };
  priority: 'RED' | 'ORANGE' | 'YELLOW' | 'GREEN' | 'BLUE';
  priorityRank: number;
  chiefComplaint: string;
  consciousness: string;
  painScore: number | null;
  arrivalMode: string;
  arrivalTime: string;
  elapsedMinutes: number;
  waitThresholdMinutes?: number;
  waitBreached?: boolean;
  escalationLevel?: 'CRITICAL' | 'BREACHED' | 'WARNING' | 'NORMAL';
  attendingDoctor: string | null;
  latestVitals?: {
    bloodPressure?: string;
    pulseRate?: number;
    temperature?: number;
    oxygenSaturation?: number;
  } | null;
  status: string;
  stage?: 'WAITING' | 'TRIAGED' | 'IN_TREATMENT' | 'AWAITING_ADMISSION';
}

const ER_STAGES = [
  { id: 'WAITING', label: 'Waiting', hint: 'Registered, not triaged' },
  { id: 'TRIAGED', label: 'Triaged', hint: 'Waiting for a doctor' },
  { id: 'IN_TREATMENT', label: 'In Treatment', hint: 'Doctor attending' },
  { id: 'AWAITING_ADMISSION', label: 'Awaiting Admission', hint: 'Admit decided, needs a bed' },
] as const;

export default function EmergencyDashboard() {
  const [boardData, setBoardData] = useState<{
    patients: ErBoardPatient[];
    counts: { total: number; red: number; orange: number; yellow: number; green: number; blue: number; breachedCount?: number };
  }>({
    patients: [],
    counts: { total: 0, red: 0, orange: 0, yellow: 0, green: 0, blue: 0, breachedCount: 0 },
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [fastRegError, setFastRegError] = useState<string | null>(null);

  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  // Fast-register Modal
  const [isFastRegOpen, setIsFastRegOpen] = useState(false);
  const [isSubmittingFastReg, setIsSubmittingFastReg] = useState(false);
  const [linkedPatient, setLinkedPatient] = useState<SelectedPatient | null>(null);
  const [fastRegForm, setFastRegForm] = useState({
    firstName: 'Unknown',
    lastName: '',
    gender: 'UNKNOWN',
    estimatedAge: '',
    arrivalMode: 'AMBULANCE',
    priority: '',
    chiefComplaint: '',
    isMlc: false,
    policeStation: '',
  });

  // Triage Modal
  const [isTriageOpen, setIsTriageOpen] = useState(false);
  const [selectedEncounterId, setSelectedEncounterId] = useState<string | null>(null);
  const [isSubmittingTriage, setIsSubmittingTriage] = useState(false);
  const [triageForm, setTriageForm] = useState({
    priority: 'YELLOW' as 'RED' | 'ORANGE' | 'YELLOW' | 'GREEN' | 'BLUE',
    chiefComplaint: '',
    consciousness: 'ALERT' as 'ALERT' | 'VERBAL' | 'PAIN' | 'UNRESPONSIVE',
    painScore: '0',
    systolic: '',
    diastolic: '',
    heartRate: '',
    oxygenSaturation: '',
    temperature: '',
    isMlc: false,
    policeStation: '',
  });

  const fetchBoard = useCallback(async (background = false) => {
    try {
      if (!background) setLoading(true);
      setError(null);
      const res = await emergencyApi.getBoard();
      setBoardData(
        res?.data && Array.isArray(res.data.patients)
          ? res.data
          : { counts: { red: 0, orange: 0, yellow: 0, green: 0, blue: 0, total: 0 }, patients: [] }
      );
    } catch (err: any) {
      if (!background) setError(err?.message || 'Failed to load emergency tracking board');
    } finally {
      if (!background) setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchBoard(false);
    const interval = setInterval(() => document.visibilityState === 'visible' && fetchBoard(true), 15000); // Polling every 15s for live board
    return () => clearInterval(interval);
  }, [fetchBoard]);

  const handleFastRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fastRegForm.chiefComplaint) return;
    setFastRegError(null);
    try {
      setIsSubmittingFastReg(true);
      await emergencyApi.fastRegister({
        ...fastRegForm,
        patientId: linkedPatient?.id || undefined,
        priority: fastRegForm.priority || undefined,
        estimatedAge: fastRegForm.estimatedAge ? parseInt(fastRegForm.estimatedAge, 10) : undefined,
      });
      setIsFastRegOpen(false);
      setFastRegError(null);
      setLinkedPatient(null);
      setFastRegForm({
        firstName: 'Unknown',
        lastName: '',
        gender: 'UNKNOWN',
        estimatedAge: '',
        arrivalMode: 'AMBULANCE',
        priority: '',
        chiefComplaint: '',
        isMlc: false,
        policeStation: '',
      });
      await fetchBoard();
    } catch (err: any) {
      setFastRegError(err?.message || 'Fast registration failed');
    } finally {
      setIsSubmittingFastReg(false);
    }
  };

  const handleTriageSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEncounterId) return;
    try {
      setIsSubmittingTriage(true);
      await emergencyApi.triage({
        encounterId: selectedEncounterId,
        priority: triageForm.priority,
        chiefComplaint: triageForm.chiefComplaint,
        consciousness: triageForm.consciousness,
        painScore: parseInt(triageForm.painScore, 10) || 0,
        vitals: {
          systolic: triageForm.systolic ? parseFloat(triageForm.systolic) : undefined,
          diastolic: triageForm.diastolic ? parseFloat(triageForm.diastolic) : undefined,
          heartRate: triageForm.heartRate ? parseFloat(triageForm.heartRate) : undefined,
          oxygenSaturation: triageForm.oxygenSaturation ? parseFloat(triageForm.oxygenSaturation) : undefined,
          temperature: triageForm.temperature ? parseFloat(triageForm.temperature) : undefined,
        },
        isMlc: triageForm.isMlc,
        policeStation: triageForm.policeStation || undefined,
      });
      setIsTriageOpen(false);
      await fetchBoard();
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('hms:refresh-badges'));
    } catch (err: any) {
      alert(err?.message || 'Triage submission failed');
    } finally {
      setIsSubmittingTriage(false);
    }
  };

  const [busyId, setBusyId] = useState<string | null>(null);
  const [dispositionFor, setDispositionFor] = useState<string | null>(null);
  const [dispositionForm, setDispositionForm] = useState({ disposition: 'DISCHARGE', notes: '', transferHospital: '' });

  const handleStartTreatment = async (encounterId: string) => {
    try {
      setBusyId(encounterId);
      await emergencyApi.startTreatment(encounterId);
      await fetchBoard();
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('hms:refresh-badges'));
    } catch (err: any) {
      alert(err?.message || 'Could not start treatment');
    } finally {
      setBusyId(null);
    }
  };

  const openDisposition = (encounterId: string) => {
    setDispositionForm({ disposition: 'DISCHARGE', notes: '', transferHospital: '' });
    setDispositionFor(encounterId);
  };

  const handleDispositionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dispositionFor) return;
    try {
      setBusyId(dispositionFor);
      await emergencyApi.disposition(dispositionFor, {
        disposition: dispositionForm.disposition,
        notes: dispositionForm.notes || undefined,
        transferHospital: dispositionForm.transferHospital || undefined,
      });
      const disposedEncId = dispositionFor;
      const disposedPatient = boardData.patients.find((p) => p.encounterId === disposedEncId);
      setDispositionFor(null);
      if (dispositionForm.disposition === 'ADMIT' && typeof window !== 'undefined') {
        const qs = new URLSearchParams({
          sourceEncounterId: disposedEncId,
          ...(disposedPatient?.patient?.id ? { patientId: disposedPatient.patient.id } : {}),
        }).toString();
        window.location.href = `/ipd/admissions?${qs}`;
        return;
      }
      await fetchBoard();
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('hms:refresh-badges'));
    } catch (err: any) {
      alert(err?.message || 'Could not save the disposition');
    } finally {
      setBusyId(null);
    }
  };

  const getPriorityBadgeVariant = (priority: string): 'critical' | 'warning' | 'stable' | 'info' | 'neutral' => {
    switch (priority) {
      case 'RED':
        return 'critical';
      case 'ORANGE':
        return 'warning';
      case 'YELLOW':
        return 'warning';
      case 'GREEN':
        return 'stable';
      case 'BLUE':
        return 'info';
      default:
        return 'neutral';
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <Activity className="w-6 h-6 text-critical" />
            <h1 className="text-2xl font-bold text-text tracking-tight">Emergency Department (ER)</h1>
          </div>
          <p className="text-text-muted mt-1">Live ESI Triage tracking board, emergency intake, and resuscitation management.</p>
        </div>
        <div className="flex items-center space-x-3">
          <Button variant="secondary" onClick={() => fetchBoard()} disabled={loading}>
            <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ?'animate-spin' : ''}`} />
            Refresh
          </Button>
          <Button variant="destructive" onClick={() => setIsFastRegOpen(true)}>
            <UserPlus className="w-4 h-4 mr-1.5" />
            Fast-Track ER Intake
          </Button>
        </div>
      </div>

      {/* Triage Acuity Stat Cards */}
      {!(error && boardData.patients.length === 0) && (
      <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
        <div className="bg-critical-bg border border-critical-border p-4 rounded-xl">
          <div className="flex items-center space-x-1.5 text-critical-text text-xs font-semibold uppercase">
            <Flame className="w-4 h-4" />
            <span>Level 1: Red</span>
          </div>
          {loading && boardData.patients.length === 0 ? (
            <Skeleton className="h-8 w-12 mt-1.5" />
          ) : (
            <div className="text-2xl font-bold text-critical-text mt-1 tabular-nums">
              {boardData.counts.red}
            </div>
          )}
          <span className="text-xs text-critical">Immediate / Resus</span>
        </div>

        <div className="bg-warning-bg border border-warning-border p-4 rounded-xl">
          <div className="flex items-center space-x-1.5 text-warning-text text-xs font-semibold uppercase">
            <AlertOctagon className="w-4 h-4" />
            <span>Level 2: Orange</span>
          </div>
          {loading && boardData.patients.length === 0 ? (
            <Skeleton className="h-8 w-12 mt-1.5" />
          ) : (
            <div className="text-2xl font-bold text-warning-text mt-1 tabular-nums">
              {boardData.counts.orange}
            </div>
          )}
          <span className="text-xs text-warning">Emergent (&lt;15m)</span>
        </div>

        <div className="bg-warning-bg border border-warning-border p-4 rounded-xl">
          <div className="flex items-center space-x-1.5 text-warning-text text-xs font-semibold uppercase">
            <Clock className="w-4 h-4" />
            <span>Level 3: Yellow</span>
          </div>
          {loading && boardData.patients.length === 0 ? (
            <Skeleton className="h-8 w-12 mt-1.5" />
          ) : (
            <div className="text-2xl font-bold text-warning-text mt-1 tabular-nums">
              {boardData.counts.yellow}
            </div>
          )}
          <span className="text-xs text-warning">Urgent (&lt;60m)</span>
        </div>

        <div className="bg-stable-bg border border-stable-border p-4 rounded-xl">
          <div className="flex items-center space-x-1.5 text-stable-text text-xs font-semibold uppercase">
            <HeartPulse className="w-4 h-4" />
            <span>Level 4: Green</span>
          </div>
          {loading && boardData.patients.length === 0 ? (
            <Skeleton className="h-8 w-12 mt-1.5" />
          ) : (
            <div className="text-2xl font-bold text-stable-text mt-1 tabular-nums">
              {boardData.counts.green}
            </div>
          )}
          <span className="text-xs text-stable">Less Urgent</span>
        </div>

        <div className="bg-info-bg border border-info-border p-4 rounded-xl">
          <div className="flex items-center space-x-1.5 text-info-text text-xs font-semibold uppercase">
            <User className="w-4 h-4" />
            <span>Level 5: Blue</span>
          </div>
          {loading && boardData.patients.length === 0 ? (
            <Skeleton className="h-8 w-12 mt-1.5" />
          ) : (
            <div className="text-2xl font-bold text-info-text mt-1 tabular-nums">
              {boardData.counts.blue}
            </div>
          )}
          <span className="text-xs text-info">Non-Urgent</span>
        </div>

        <div className="bg-surface-subtle border border-border p-4 rounded-xl">
          <div className="text-text-muted text-xs font-semibold uppercase">Total Active</div>
          {loading && boardData.patients.length === 0 ? (
            <Skeleton className="h-8 w-12 mt-1.5" />
          ) : (
            <div className="text-2xl font-bold text-text mt-1 tabular-nums">
              {boardData.counts.total}
            </div>
          )}
          <span className="text-xs text-text-muted">In ER</span>
        </div>
      </div>
      )}

      {/* ER Wait Escalation Alert Banner */}
      {(() => {
        const breached = boardData.patients.filter((p) => {
          const mins = p.arrivalTime ? Math.max(0, Math.floor((nowMs - new Date(p.arrivalTime).getTime()) / 60_000)) : p.elapsedMinutes;
          const threshold = p.waitThresholdMinutes ?? ({ RED: 5, ORANGE: 10, YELLOW: 30, GREEN: 60, BLUE: 120 }[p.priority] ?? 30);
          return p.waitBreached || mins > threshold;
        });
        if (breached.length === 0) return null;
        return (
          <div role="alert" className="p-3.5 rounded-xl bg-critical-bg border border-critical-border text-critical-text flex flex-wrap items-center justify-between gap-2 text-xs font-medium">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                <strong>Wait Time Escalation:</strong> {breached.length} active ER patient{breached.length === 1 ? '' : 's'} exceeded triage wait threshold.
              </span>
            </div>
            <Badge variant="critical" size="sm">{breached.length} Breached</Badge>
          </div>
        );
      })()}

      {/* Main Board Content */}
      {loading && boardData.patients.length === 0 ? (
        <div className="space-y-3 bg-surface p-6 rounded-xl border border-border shadow-sm">
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : error ? (
        <ErrorState title="Failed to load emergency board" message={error} onRetry={() => fetchBoard(false)} />
      ) : boardData.patients.length === 0 ? (
        <EmptyState
          title="No Active Emergency Patients"
          description="The Emergency Department tracking board currently has no waiting or admitted patients."
          actionLabel="Register Emergency Walk-in"
          onAction={() => setIsFastRegOpen(true)}
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
          {ER_STAGES.map((stage) => {
            const cards = boardData.patients.filter((p) => (p.stage || 'WAITING') === stage.id);
            return (
              <section key={stage.id} className="bg-surface border border-border rounded-xl shadow-sm flex flex-col min-h-[180px]">
                <header className="px-4 py-3 border-b border-border bg-surface-subtle/70 flex items-center justify-between">
                  <div>
                    <h3 className="font-semibold text-sm text-text">{stage.label}</h3>
                    <p className="text-[11px] text-text-muted">{stage.hint}</p>
                  </div>
                  <Badge variant="neutral" size="sm">{cards.length}</Badge>
                </header>
                <div className="p-3 space-y-3 flex-1">
                  {cards.length === 0 && <p className="text-xs text-text-muted italic text-center py-6">No patients</p>}
                  {cards.map((p) => {
                    const liveElapsed = p.arrivalTime
                      ? Math.max(p.elapsedMinutes, Math.floor((nowMs - new Date(p.arrivalTime).getTime()) / 60_000))
                      : p.elapsedMinutes;
                    const threshold = p.waitThresholdMinutes ?? ({ RED: 5, ORANGE: 10, YELLOW: 30, GREEN: 60, BLUE: 120 }[p.priority] ?? 30);
                    const isBreached = p.waitBreached || liveElapsed > threshold;
                    const isWarning = !isBreached && liveElapsed >= Math.floor(threshold * 0.75);
                    return (
                    <article
                      key={p.encounterId}
                      className={`rounded-lg border p-3 space-y-2 ${
                        isBreached
                          ? 'border-critical-border bg-critical-bg/40'
                          : isWarning
                            ? 'border-warning-border bg-warning-bg/30'
                            : 'border-border bg-surface'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-semibold text-sm text-text truncate">
                            {p.patient.firstName} {p.patient.lastName}
                          </div>
                          <div className="text-[11px] text-text-muted font-mono">
                            {p.patient.mrn} &bull; {p.patient.gender}
                          </div>
                        </div>
                        {p.stage !== 'WAITING' && (
                          <Badge variant={getPriorityBadgeVariant(p.priority)} size="sm">
                            {p.priority}
                          </Badge>
                        )}
                      </div>
                      {p.patient.alerts && p.patient.alerts.length > 0 && (
                        <div className="flex items-center gap-1 text-[11px] text-critical font-medium">
                          <ShieldAlert className="w-3.5 h-3.5" /> MLC / Alert
                        </div>
                      )}
                      <p className="text-xs text-text line-clamp-2">{p.chiefComplaint}</p>
                      <div className="text-[11px] text-text-muted font-mono">
                        {p.latestVitals?.bloodPressure && <span>BP {p.latestVitals.bloodPressure} </span>}
                        {p.latestVitals?.pulseRate && <span>HR {p.latestVitals.pulseRate} </span>}
                        {p.latestVitals?.oxygenSaturation && <span>SpO2 {p.latestVitals.oxygenSaturation}%</span>}
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[11px] text-text-muted">
                        <span className={`flex items-center gap-1 font-mono ${isBreached ? 'text-critical-text font-bold' : isWarning ? 'text-warning-text font-semibold' : ''}`}>
                          <Clock className="w-3 h-3" />
                          {liveElapsed}m / {threshold}m
                          {isBreached && (
                            <Badge variant="critical" size="sm">ESCALATED</Badge>
                          )}
                        </span>
                        <span className="truncate">{p.attendingDoctor || 'Unassigned'}</span>
                      </div>
                      <div className="flex flex-wrap gap-2 pt-1">
                        {(p.stage === 'WAITING' || p.stage === 'TRIAGED') && (
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => {
                              setSelectedEncounterId(p.encounterId);
                              const bpParts = (p.latestVitals?.bloodPressure || '').split('/');
                              const sys = bpParts[0]?.trim() || '';
                              const dia = bpParts[1]?.trim() || '';
                              setTriageForm((prev) => ({
                                ...prev,
                                priority: p.priority,
                                chiefComplaint: p.chiefComplaint === 'Pending assessment' ? '' : p.chiefComplaint,
                                consciousness: p.consciousness as any,
                                painScore: p.painScore != null ? String(p.painScore) : '0',
                                systolic: sys,
                                diastolic: dia,
                                heartRate: p.latestVitals?.pulseRate != null ? String(p.latestVitals.pulseRate) : '',
                                oxygenSaturation: p.latestVitals?.oxygenSaturation != null ? String(p.latestVitals.oxygenSaturation) : '',
                                temperature: p.latestVitals?.temperature != null ? String(p.latestVitals.temperature) : '',
                              }));
                              setIsTriageOpen(true);
                            }}
                          >
                            {p.stage === 'WAITING' ? 'Triage' : 'Update Triage'}
                          </Button>
                        )}
                        {p.stage === 'TRIAGED' && (
                          <Button size="sm" disabled={busyId === p.encounterId} onClick={() => handleStartTreatment(p.encounterId)}>
                            Start Treatment
                          </Button>
                        )}
                        {p.stage === 'IN_TREATMENT' && (
                          <Button size="sm" onClick={() => openDisposition(p.encounterId)}>
                            Disposition
                          </Button>
                        )}
                        {p.stage === 'AWAITING_ADMISSION' && (
                          <a
                            href={`/ipd/admissions?sourceEncounterId=${encodeURIComponent(p.encounterId)}&patientId=${encodeURIComponent(p.patient.id)}`}
                            className="text-xs font-semibold text-brand hover:underline"
                          >
                            Admit in IPD &rarr;
                          </a>
                        )}
                      </div>
                    </article>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      )}

      {/* Disposition */}
      <Dialog isOpen={Boolean(dispositionFor)} onClose={() => setDispositionFor(null)} title="Emergency Disposition">
        <form onSubmit={handleDispositionSubmit} className="space-y-4">
          <Select
            label="Outcome"
            value={dispositionForm.disposition}
            onChange={(e) => setDispositionForm({ ...dispositionForm, disposition: e.target.value })}
            options={[
              { value: 'DISCHARGE', label: 'Discharge home' },
              { value: 'ADMIT', label: 'Admit to ward / ICU' },
              { value: 'TRANSFER', label: 'Transfer to another hospital' },
              { value: 'LAMA', label: 'Left against medical advice' },
              { value: 'DECEASED', label: 'Deceased' },
            ]}
          />
          {dispositionForm.disposition === 'TRANSFER' && (
            <Input
              label="Receiving hospital"
              value={dispositionForm.transferHospital}
              onChange={(e) => setDispositionForm({ ...dispositionForm, transferHospital: e.target.value })}
              required
            />
          )}
          <Textarea
            label="Notes"
            value={dispositionForm.notes}
            onChange={(e) => setDispositionForm({ ...dispositionForm, notes: e.target.value })}
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setDispositionFor(null)}>
              Cancel
            </Button>
            <Button type="submit" disabled={busyId === dispositionFor}>
              Save Disposition
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Fast-Track Emergency Intake Modal */}
      <Dialog
        isOpen={isFastRegOpen}
        onClose={() => setIsFastRegOpen(false)}
        title="Fast-Track Emergency Intake"
      >
        <form onSubmit={handleFastRegister} className="space-y-4">
          <p className="text-xs text-text-muted">
            Link an existing registered patient (keeps their MRN) or leave blank for fast-track walk-in intake.
          </p>

          <PatientPicker
            label="Link Existing Patient (Optional — prevents duplicate MRN)"
            value={linkedPatient?.id}
            selectedPatient={linkedPatient}
            onSelect={(p) => {
              setFastRegError(null);
              setLinkedPatient(p);
              if (p) {
                setFastRegForm((prev) => ({
                  ...prev,
                  firstName: p.firstName || prev.firstName,
                  lastName: p.lastName || '',
                  gender: (p.gender as any) || prev.gender,
                }));
              }
            }}
            placeholder="Search by Name, MRN, or Mobile..."
          />
          {fastRegError && (
            <div role="alert" className="p-3 rounded-lg bg-critical-bg border border-critical-border text-critical-text text-xs font-medium flex items-center justify-between gap-2">
              <span>{fastRegError}</span>
              <button
                type="button"
                onClick={() => {
                  setIsFastRegOpen(false);
                  setFastRegError(null);
                }}
                className="underline font-bold shrink-0 cursor-pointer"
              >
                View ER Board
              </button>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <Input
              label="First Name"
              value={fastRegForm.firstName}
              onChange={(e) => setFastRegForm({ ...fastRegForm, firstName: e.target.value })}
              required
            />
            <Input
              label="Last Name"
              placeholder="Optional"
              value={fastRegForm.lastName}
              onChange={(e) => setFastRegForm({ ...fastRegForm, lastName: e.target.value })}
            />
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <Select
              label="Gender"
              value={fastRegForm.gender}
              onChange={(e) => setFastRegForm({ ...fastRegForm, gender: e.target.value })}
              options={[
                { value: 'UNKNOWN', label: 'Unknown' },
                { value: 'MALE', label: 'Male' },
                { value: 'FEMALE', label: 'Female' },
                { value: 'OTHER', label: 'Other' },
              ]}
            />
            <Input
              label="Estimated Age"
              type="number"
              placeholder="e.g. 35"
              value={fastRegForm.estimatedAge}
              onChange={(e) => setFastRegForm({ ...fastRegForm, estimatedAge: e.target.value })}
            />
            <Select
              label="Arrival Mode"
              value={fastRegForm.arrivalMode}
              onChange={(e) => setFastRegForm({ ...fastRegForm, arrivalMode: e.target.value })}
              options={[
                { value: 'AMBULANCE', label: 'Ambulance' },
                { value: 'WALK_IN', label: 'Walk-in' },
                { value: 'WHEELCHAIR', label: 'Wheelchair' },
              ]}
            />
          </div>

          <Select
            label="ESI Triage Priority (Optional — leave untriaged to place in Waiting)"
            value={fastRegForm.priority}
            onChange={(e) => setFastRegForm({ ...fastRegForm, priority: e.target.value })}
            options={[
              { value: '', label: 'Not Triaged Yet (Waiting)' },
              { value: 'RED', label: 'Level 1 — RED (Resuscitation)' },
              { value: 'ORANGE', label: 'Level 2 — ORANGE (Emergent)' },
              { value: 'YELLOW', label: 'Level 3 — YELLOW (Urgent)' },
              { value: 'GREEN', label: 'Level 4 — GREEN (Less Urgent)' },
              { value: 'BLUE', label: 'Level 5 — BLUE (Non-Urgent)' },
            ]}
          />

          <Textarea
            label="Chief Complaint / Triage Assessment"
            placeholder="e.g., Acute chest pain, shortness of breath, or injury details..."
            value={fastRegForm.chiefComplaint}
            onChange={(e) => setFastRegForm({ ...fastRegForm, chiefComplaint: e.target.value })}
            required
            rows={3}
          />

          <div className="border border-border p-3 rounded-lg bg-surface-subtle space-y-3">
            <div className="flex items-center space-x-2">
              <input
                type="checkbox"
                id="isMlc"
                checked={fastRegForm.isMlc}
                onChange={(e) => setFastRegForm({ ...fastRegForm, isMlc: e.target.checked })}
                className="rounded border-border text-critical focus:ring-critical"
              />
              <label htmlFor="isMlc" className="text-sm font-medium text-text">
                Medico-Legal Case (MLC)
              </label>
            </div>

            {fastRegForm.isMlc && (
              <Input
                label="Police Station Jurisdiction"
                placeholder="e.g., Central Police Station"
                value={fastRegForm.policeStation}
                onChange={(e) => setFastRegForm({ ...fastRegForm, policeStation: e.target.value })}
              />
            )}
          </div>

          <div className="flex justify-end space-x-3 pt-3 border-t border-border">
            <Button variant="secondary" type="button" onClick={() => setIsFastRegOpen(false)}>
              Cancel
            </Button>
            <Button variant="destructive" type="submit" disabled={isSubmittingFastReg}>
              {isSubmittingFastReg ? 'Registering...' : 'Complete Intake'}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Triage Modal */}
      <Dialog
        isOpen={isTriageOpen}
        onClose={() => setIsTriageOpen(false)}
        title="Emergency Triage Assessment"
      >
        <form onSubmit={handleTriageSubmit} className="space-y-4">
          <Select
            label="ESI Acuity Priority"
            value={triageForm.priority}
            onChange={(e) => setTriageForm({ ...triageForm, priority: e.target.value as any })}
            options={[
              { value: 'RED', label: 'Level 1: RED (Immediate Resuscitation)' },
              { value: 'ORANGE', label: 'Level 2: ORANGE (Emergent - <15 mins)' },
              { value: 'YELLOW', label: 'Level 3: YELLOW (Urgent - <60 mins)' },
              { value: 'GREEN', label: 'Level 4: GREEN (Less Urgent)' },
              { value: 'BLUE', label: 'Level 5: BLUE (Non-Urgent)' },
            ]}
          />

          <Textarea
            label="Clinical Complaint"
            value={triageForm.chiefComplaint}
            onChange={(e) => setTriageForm({ ...triageForm, chiefComplaint: e.target.value })}
            required
            rows={2}
          />

          <div className="grid grid-cols-2 gap-3">
            <Select
              label="Consciousness (AVPU)"
              value={triageForm.consciousness}
              onChange={(e) => setTriageForm({ ...triageForm, consciousness: e.target.value as any })}
              options={[
                { value: 'ALERT', label: 'Alert' },
                { value: 'VERBAL', label: 'Responds to Voice' },
                { value: 'PAIN', label: 'Responds to Pain' },
                { value: 'UNRESPONSIVE', label: 'Unresponsive' },
              ]}
            />
            <Input
              label="Pain Score (0-10)"
              type="number"
              min="0"
              max="10"
              value={triageForm.painScore}
              onChange={(e) => setTriageForm({ ...triageForm, painScore: e.target.value })}
            />
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <Input
              label="Systolic BP"
              placeholder="120"
              value={triageForm.systolic}
              onChange={(e) => setTriageForm({ ...triageForm, systolic: e.target.value })}
            />
            <Input
              label="Diastolic BP"
              placeholder="80"
              value={triageForm.diastolic}
              onChange={(e) => setTriageForm({ ...triageForm, diastolic: e.target.value })}
            />
            <Input
              label="Heart Rate"
              placeholder="72 bpm"
              value={triageForm.heartRate}
              onChange={(e) => setTriageForm({ ...triageForm, heartRate: e.target.value })}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Input
              label="SpO2 (%)"
              placeholder="98%"
              value={triageForm.oxygenSaturation}
              onChange={(e) => setTriageForm({ ...triageForm, oxygenSaturation: e.target.value })}
            />
            <Input
              label="Temp (°C)"
              placeholder="37.0"
              value={triageForm.temperature}
              onChange={(e) => setTriageForm({ ...triageForm, temperature: e.target.value })}
            />
          </div>

          <div className="flex justify-end space-x-3 pt-3 border-t border-border">
            <Button variant="secondary" type="button" onClick={() => setIsTriageOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" disabled={isSubmittingTriage}>
              {isSubmittingTriage ? 'Saving Triage...' : 'Save Triage & Emit Charges'}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
