'use client';

import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import Link from 'next/link';
import { otApi, encountersApi, schedulingApi, invalidateClientGetCache } from '@/lib/api';
import { usePermissions } from '@/lib/permissions';
import { formatStatusLabel } from '@/lib/dateFormat';
import { formatBloodGroup } from '@/lib/validation';
import { AutoSyncBadge } from '@/components/AutoSyncBadge';
import { DateInput, Select, Skeleton } from '@enterprise-hms/ui';
import { PatientPicker } from '@/components/PatientPicker';

function cleanDiagnosisDisplay(raw?: string | null): { diagnosis: string; anaesthesiaTag: string | null } {
  const text = String(raw || '').trim();
  if (!text) return { diagnosis: '', anaesthesiaTag: null };
  const match = text.match(/(?:^|\|\s*)Anaesthesia:\s*([^|]+?)(?=\s*\||$)/i);
  const cleaned = text
    .replace(/(?:^|\|\s*)Anaesthesia:\s*[^|]+?(?=\s*\||$)/gi, '')
    .replace(/^[\s|]+|[\s|]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  const rawTag = match ? match[1].trim() : '';
  return {
    diagnosis: cleaned,
    anaesthesiaTag: rawTag ? formatStatusLabel(rawTag.replace(/\s+/g, '_').toUpperCase()) : null,
  };
}

function formatDoctorOptionLabel(d: any): string {
  const fullName =
    [d.user?.firstName || d.firstName, d.user?.lastName || d.lastName]
      .filter(Boolean)
      .join(' ')
      .trim() ||
    String(d.name || '')
      .replace(/^Dr\.?\s+/i, '')
      .trim();
  return fullName ? `Dr. ${fullName}` : 'Doctor';
}

function istDateAndTimeToIso(dateStr: string, timeStr: string): string {
  const normalizedTime = timeStr.length === 5 ? `${timeStr}:00` : timeStr;
  return new Date(`${dateStr}T${normalizedTime}+05:30`).toISOString();
}

function formatIstTime(iso: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(iso));
}

function formatIstDate(iso: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(new Date(iso));
}

export default function OTDashboard() {
  const { can } = usePermissions();
  const canCreateRequest = can('ot.requests.create');
  const canScheduleOt = can('ot.schedules.create');
  const canUpdateSchedule = can('ot.schedules.update');
  const canWriteOpNote = can('ot.notes.create');
  const canLogImplant = can('ot.implants.create');
  const canCreateTheatre = can('ot.theatres.create');
  const [showTheatreModal, setShowTheatreModal] = useState(false);
  const [theatreName, setTheatreName] = useState('');
  const [theatreCode, setTheatreCode] = useState('');
  const [theatreType, setTheatreType] = useState('MAJOR');
  const [theatreSubmitting, setTheatreSubmitting] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [theatres, setTheatres] = useState<any[]>([]);
  const [schedules, setSchedules] = useState<any[]>([]);
  const [requests, setRequests] = useState<any[]>([]);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Scheduling Modal
  const [showScheduleModal, setShowScheduleModal] = useState(false);
  const [scheduleMode, setScheduleMode] = useState<'request' | 'direct'>('direct');
  const [selectedRequestId, setSelectedRequestId] = useState('');
  const [directPatientId, setDirectPatientId] = useState('');
  const [directProcedure, setDirectProcedure] = useState('');
  const [directDiagnosis, setDirectDiagnosis] = useState('');
  const [directPriority, setDirectPriority] = useState<'ROUTINE' | 'URGENT' | 'EMERGENCY'>('ROUTINE');
  const [selectedOtId, setSelectedOtId] = useState('');
  const [surgeonUserId, setSurgeonUserId] = useState('');
  const [anaesthetistUserId, setAnaesthetistUserId] = useState('');
  const [anaesthesiaType, setAnaesthesiaType] = useState('GENERAL');
  const [procedureFee, setProcedureFee] = useState('');
  const [scheduleDate, setScheduleDate] = useState(() =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date())
  );
  const [startTimeIst, setStartTimeIst] = useState('10:00');
  const [endTimeIst, setEndTimeIst] = useState('11:00');
  const [doctors, setDoctors] = useState<any[]>([]);
  const [scheduleModalError, setScheduleModalError] = useState<string | null>(null);
  const [schedulingSubmitting, setSchedulingSubmitting] = useState(false);

  // Assign Team Modal
  const [teamSchedule, setTeamSchedule] = useState<any | null>(null);
  const [teamUserId, setTeamUserId] = useState('');
  const [teamRole, setTeamRole] = useState<'SURGEON' | 'ASST_SURGEON' | 'ANESTHETIST' | 'SCRUB_NURSE' | 'CIRCULATING_NURSE'>('SURGEON');
  const [teamSubmitting, setTeamSubmitting] = useState(false);
  const [teamError, setTeamError] = useState<string | null>(null);
  const [otSearch, setOtSearch] = useState('');

  const openTeamModal = async (schedule: any) => {
    setTeamSchedule(schedule);
    setTeamUserId('');
    setTeamRole('SURGEON');
    setTeamError(null);
    if (doctors.length === 0) {
      try {
        const docRes = await otApi.getDoctors().catch(() => schedulingApi.getDoctors()).catch(() => ({ data: [] }));
        if (docRes?.data?.length) setDoctors(docRes.data);
      } catch {
        // ignore
      }
    }
  };

  const handleAssignTeamMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!teamSchedule || !teamUserId) {
      setTeamError('Please select a clinician / staff member.');
      return;
    }
    try {
      setTeamSubmitting(true);
      setTeamError(null);
      await otApi.addTeamMember(teamSchedule.id, { userId: teamUserId, role: teamRole });
      setNotice({ type: 'success', text: 'Surgical team member assigned.' });
      setTeamUserId('');
      invalidateClientGetCache('/ot');
      await loadData(true);
      setTeamSchedule(null);
    } catch (err: any) {
      setTeamError(err?.message || 'Failed to assign team member.');
    } finally {
      setTeamSubmitting(false);
    }
  };

  // New Request Modal
  const [showRequestModal, setShowRequestModal] = useState(false);
  const [selectedPatientId, setSelectedPatientId] = useState('');
  const [procedureName, setProcedureName] = useState('');
  const [diagnosis, setDiagnosis] = useState('');
  const [priority, setPriority] = useState('ROUTINE');
  const [requestSubmitting, setRequestSubmitting] = useState(false);

  // WHO Checklist Modal — always starts empty/unchecked so clinician manually verifies each step
  const emptyWhoChecklist = {
    patientIdentityConfirmed: false,
    surgicalSiteMarked: false,
    anaesthesiaMachineCheckComplete: false,
    pulseOximeterFunctioning: false,
    knownAllergiesReviewed: false,
    difficultAirwayAssessed: false,
    bloodLossRiskAssessed: false,
    teamIntroduced: false,
    verbalConfirmationPatientSiteProcedure: false,
    anticipatedCriticalEventsReviewed: false,
    antibioticProphylaxisGiven: false,
    essentialImagingDisplayed: false,
    procedureNameRecorded: false,
    instrumentNeedleSpongeCountComplete: false,
    specimenLabeledCorrectly: false,
    equipmentIssuesIdentified: false,
    keyConcernsForRecoveryReviewed: false,
  };
  const [checklistSchedule, setChecklistSchedule] = useState<any>(null);
  const [whoChecklist, setWhoChecklist] = useState(emptyWhoChecklist);

  // Procedure Note Modal
  const [noteSchedule, setNoteSchedule] = useState<any>(null);
  const [noteSubmitting, setNoteSubmitting] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [noteForm, setNoteForm] = useState({
    preOpDiagnosis: '',
    postOpDiagnosis: '',
    findings: '',
    procedureDetails: '',
    complications: 'None',
    bloodLoss: 50,
  });

  // Implants / Consumables Modal
  const [implantSchedule, setImplantSchedule] = useState<any>(null);
  const [implantForm, setImplantForm] = useState({
    itemName: '',
    serialNumber: '',
    manufacturer: '',
    quantity: 1,
    cost: 0,
  });
  const [implantSubmitting, setImplantSubmitting] = useState(false);

  // Separate Anaesthesia Record Modal
  const [anaesthesiaSchedule, setAnaesthesiaSchedule] = useState<any>(null);
  const [anaesthesiaSubmitting, setAnaesthesiaSubmitting] = useState(false);
  const [anaesthesiaError, setAnaesthesiaError] = useState<string | null>(null);
  const [anaesthesiaForm, setAnaesthesiaForm] = useState({
    anaesthesiaType: 'GENERAL',
    asaGrade: 'ASA I',
    airwayManagement: '',
    agentsUsed: '',
    inductionTime: '',
    extubationTime: '',
    intraOpVitalsNotes: '',
    recoveryStatus: 'STABLE_PACU',
    complications: 'None',
  });

  const otModalOpenRef = useRef(false);
  useEffect(() => {
    otModalOpenRef.current = Boolean(
      showTheatreModal ||
        showScheduleModal ||
        showRequestModal ||
        checklistSchedule ||
        noteSchedule ||
        anaesthesiaSchedule ||
        implantSchedule
    );
  }, [
    showTheatreModal,
    showScheduleModal,
    showRequestModal,
    checklistSchedule,
    noteSchedule,
    anaesthesiaSchedule,
    implantSchedule,
  ]);

  const loadData = useCallback(async (silent = false) => {
    try {
      if (!silent) setLoading(true);
      else setRefreshing(true);
      const [thRes, schRes, reqRes] = await Promise.allSettled([
        otApi.getTheatres(),
        otApi.getSchedules(),
        otApi.getRequests(),
      ]);
      if (thRes.status === 'fulfilled') setTheatres(thRes.value.data || []);
      if (schRes.status === 'fulfilled') setSchedules(schRes.value.data || []);
      if (reqRes.status === 'fulfilled') setRequests(reqRes.value.data || []);
      if (thRes.status === 'rejected' && schRes.status === 'rejected') {
        setNotice({
          type: 'error',
          text: (schRes.reason as any)?.message || 'Failed to load operating theatre schedules.',
        });
      }
      setLastUpdated(new Date());
    } catch (err: any) {
      if (!silent) {
        setNotice({ type: 'error', text: err?.message || 'Failed to load OT data' });
      }
    } finally {
      if (!silent) setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible' && !otModalOpenRef.current) {
        void loadData(true);
      }
    }, 10000);
    const onFocus = () => {
      if (!otModalOpenRef.current) void loadData(true);
    };
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [loadData]);

  const openNewRequestModal = async () => {
    setShowRequestModal(true);
    setNotice(null);
  };

  const handleCreateRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPatientId || !procedureName.trim()) {
      setNotice({ type: 'error', text: 'Patient and procedure name are required' });
      return;
    }

    try {
      setRequestSubmitting(true);
      let encounterId: string | undefined;
      try {
        const encRes = await encountersApi.getActiveForPatient(selectedPatientId);
        encounterId = encRes?.data?.encounterId;
      } catch {
        // Backend will resolve or create an active IPD encounter if none exists
      }

      await otApi.createRequest({
        patientId: selectedPatientId,
        encounterId,
        procedureName: procedureName.trim(),
        diagnosis: diagnosis.trim() || undefined,
        priority,
      });

      setNotice({ type: 'success', text: 'Surgery request created successfully' });
      setShowRequestModal(false);
      setSelectedPatientId('');
      setProcedureName('');
      setDiagnosis('');
      invalidateClientGetCache('/ot');
      await loadData(true);
    } catch (err: any) {
      setNotice({ type: 'error', text: err.message || 'Failed to create surgery request' });
    } finally {
      setRequestSubmitting(false);
    }
  };

  const openScheduleModal = async () => {
    setScheduleModalError(null);
    setNotice(null);
    const hasPending = requests.some((r) => r.status === 'REQUESTED');
    setScheduleMode(hasPending ? 'request' : 'direct');
    if (!selectedOtId && theatres.length > 0) setSelectedOtId(theatres[0].id);
    setShowScheduleModal(true);
    try {
      const docRes =
        doctors.length === 0
          ? await otApi
              .getDoctors()
              .catch(() => schedulingApi.getDoctors())
              .catch(() => ({ data: [] }))
          : { data: doctors };
      if (docRes?.data?.length) setDoctors(docRes.data);
    } catch {
      // ignore background dropdown load errors
    }
  };

  const handleScheduleSurgery = async (e: React.FormEvent) => {
    e.preventDefault();
    setScheduleModalError(null);
    if (!selectedOtId || !/^\d{4}-\d{2}-\d{2}$/.test(scheduleDate) || !startTimeIst || !endTimeIst) {
      setScheduleModalError('Theatre, a valid date (dd/mm/yyyy), start time, and end time (IST) are required.');
      return;
    }
    if (scheduleMode === 'request' && !selectedRequestId) {
      setScheduleModalError('Select a pending surgery request or switch to Direct Patient Booking.');
      return;
    }
    if (scheduleMode === 'direct' && (!directPatientId || !directProcedure.trim())) {
      setScheduleModalError('Patient and procedure name are required.');
      return;
    }

    try {
      setSchedulingSubmitting(true);
      const scheduledStart = istDateAndTimeToIso(scheduleDate, startTimeIst);
      const scheduledEnd = istDateAndTimeToIso(scheduleDate, endTimeIst);
      const res = await otApi.createSchedule({
        ...(scheduleMode === 'request'
          ? { requestId: selectedRequestId }
          : {
              patientId: directPatientId,
              procedureName: directProcedure.trim(),
              diagnosis: directDiagnosis.trim() || undefined,
              priority: directPriority,
            }),
        otId: selectedOtId,
        surgeonUserId: surgeonUserId || undefined,
        anaesthetistUserId: anaesthetistUserId || undefined,
        anaesthesiaType,
        procedureFee: procedureFee.trim() === '' ? undefined : Number(procedureFee),
        scheduledStart,
        scheduledEnd,
      });

      const savedStart = res?.data?.scheduledStart;
      const savedIstDateIso = savedStart
        ? new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Asia/Kolkata',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
          }).format(new Date(savedStart))
        : scheduleDate;
      if (savedIstDateIso !== scheduleDate) {
        const msg = `Date mismatch detected: requested ${formatIstDate(`${scheduleDate}T00:00:00+05:30`)}, server returned ${formatIstDate(savedStart)}.`;
        setScheduleModalError(msg);
        setNotice({ type: 'error', text: msg });
        return;
      }

      const confirmedDate = savedStart
        ? `${formatIstDate(savedStart)} ${formatIstTime(savedStart)}`
        : formatIstDate(`${scheduleDate}T00:00:00+05:30`);
      setNotice({
        type: 'success',
        text: `${res.message || 'Surgery scheduled'} (${confirmedDate})`,
      });
      setShowScheduleModal(false);
      setDirectProcedure('');
      setDirectDiagnosis('');
      setProcedureFee('');
      setSelectedRequestId('');
      invalidateClientGetCache('/ot');
      await loadData(true);
    } catch (err: any) {
      const msg = err.message || 'Failed to schedule surgery';
      setScheduleModalError(msg);
      setNotice({ type: 'error', text: msg });
    } finally {
      setSchedulingSubmitting(false);
    }
  };

  const handleStatusChange = async (scheduleId: string, status: string) => {
    try {
      const res: any = await otApi.updateScheduleStatus(scheduleId, status);
      const doneText = `Surgery status updated to ${formatStatusLabel(status)}`;
      setNotice(
        res?.billingWarning
          ? { type: 'error', text: `${doneText}. ${res.billingWarning}` }
          : { type: 'success', text: doneText }
      );
      invalidateClientGetCache('/ot');
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('hms:refresh-badges'));
      await loadData(true);
    } catch (err: any) {
      setNotice({ type: 'error', text: err.message || 'Status update failed' });
    }
  };

  const handleSaveWhoChecklist = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await otApi.submitWhoChecklist(checklistSchedule.id, whoChecklist);
      setNotice({ type: 'success', text: res.message || 'WHO checklist certified' });
      setChecklistSchedule(null);
      await loadData();
    } catch (err: any) {
      setNotice({ type: 'error', text: err.message || 'Failed to save checklist' });
    }
  };

  const canCreateOpNote = useMemo(() => {
    if (typeof window === 'undefined') return true;
    try {
      const raw = localStorage.getItem('hms_user');
      if (!raw) return true;
      const u = JSON.parse(raw);
      const perms: string[] = Array.isArray(u?.permissions) ? u.permissions : [];
      const roles: string[] = Array.isArray(u?.roles) ? u.roles : [];
      if (perms.includes('*') || perms.includes('ot.notes.create') || perms.includes('ot.*')) return true;
      return roles.includes('Doctor') || roles.includes('Super Admin') || roles.includes('System Administrator');
    } catch {
      return true;
    }
  }, []);

  const handleSaveNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (noteSubmitting || !noteSchedule) return;
    setNoteSubmitting(true);
    setNoteError(null);
    try {
      await otApi.addProcedureNote(noteSchedule.id, {
        ...noteForm,
        bloodLoss: Math.max(0, Math.round(Number(noteForm.bloodLoss) || 0)),
      });
      setNotice({ type: 'success', text: 'Surgical procedure note recorded' });
      setNoteSchedule(null);
      await loadData();
    } catch (err: any) {
      const msg = err?.message || 'Failed to save procedure note';
      setNoteError(msg);
      setNotice({ type: 'error', text: msg });
    } finally {
      setNoteSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-text tracking-tight">Operating Theatre Suite (OT)</h1>
          <p className="text-text-muted text-sm mt-0.5">
            Surgical booking, conflict-aware theatre scheduling, WHO safety checklists, and operative records.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <AutoSyncBadge
            lastUpdated={lastUpdated}
            refreshing={loading || refreshing}
            onRefresh={() => void loadData()}
            intervalSeconds={10}
          />
          {canCreateTheatre && (
            <button
              onClick={() => {
                setTheatreName('');
                setTheatreCode('');
                setTheatreType('MAJOR');
                setShowTheatreModal(true);
                setNotice(null);
              }}
              className="inline-flex items-center px-3.5 py-2 border border-border text-sm font-medium rounded-lg text-text bg-surface hover:bg-surface-subtle shadow-sm"
            >
              + Add Theatre
            </button>
          )}
          {canCreateRequest && (
            <button
              onClick={openNewRequestModal}
              className="inline-flex items-center px-3.5 py-2 border border-border text-sm font-medium rounded-lg text-text bg-surface hover:bg-surface-subtle shadow-sm"
            >
              + Surgery Request
            </button>
          )}
          {canScheduleOt && (
            <button
              onClick={() => void openScheduleModal()}
              className="inline-flex items-center px-4 py-2 border border-transparent text-sm font-medium rounded-lg text-brand-foreground bg-brand hover:bg-brand-hover shadow-sm"
            >
              Schedule OT Slot
            </button>
          )}
        </div>
      </div>

      {/* Toast Notification */}
      {notice && (
        <div
          className={`fixed top-4 right-4 z-[9999] p-4 rounded-xl shadow-xl font-medium text-sm flex justify-between items-center min-w-[300px] animate-in slide-in-from-top-2 ${ notice.type ==='success'
              ? 'bg-stable-bg text-stable-text border border-stable-border'
              : 'bg-critical-bg text-critical-text border border-critical-border'
          }`}
        >
          <span>{notice.text}</span>
          <button onClick={() => setNotice(null)} className="font-bold ml-4 opacity-80 hover:opacity-100">X</button>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
        <div className="bg-surface p-5 rounded-xl border border-border shadow-sm">
          <p className="text-xs text-text-muted font-semibold uppercase tracking-wider">Active Theatres</p>
          {loading ? <Skeleton className="h-8 w-14 mt-2" /> : <p className="text-2xl font-bold text-text mt-2">{theatres.length}</p>}
          <p className="text-xs text-text-muted mt-1">Major, Minor, Cardiac, Endoscopy</p>
        </div>
        <div className="bg-surface p-5 rounded-xl border border-border shadow-sm">
          <p className="text-xs text-text-muted font-semibold uppercase tracking-wider">Surgeries Scheduled</p>
          {loading ? (
            <Skeleton className="h-8 w-14 mt-2" />
          ) : (
            <p className="text-2xl font-bold text-info mt-2">
              {schedules.filter((s) => s.status === 'SCHEDULED' || s.status === 'PREPARING').length}
            </p>
          )}
          <p className="text-xs text-text-muted mt-1">Pending operative execution</p>
        </div>
        <div className="bg-surface p-5 rounded-xl border border-border shadow-sm">
          <p className="text-xs text-text-muted font-semibold uppercase tracking-wider">Surgeries In-Progress</p>
          {loading ? (
            <Skeleton className="h-8 w-14 mt-2" />
          ) : (
            <p className="text-2xl font-bold text-warning mt-2">
              {schedules.filter((s) => s.status === 'IN_PROGRESS').length}
            </p>
          )}
          <p className="text-xs text-text-muted mt-1">Currently on table</p>
        </div>
        <div className="bg-surface p-5 rounded-xl border border-border shadow-sm">
          <p className="text-xs text-text-muted font-semibold uppercase tracking-wider">Surgeries Completed</p>
          {loading ? (
            <Skeleton className="h-8 w-14 mt-2" />
          ) : (
            <p className="text-2xl font-bold text-stable mt-2">
              {schedules.filter((s) => s.status === 'COMPLETED').length}
            </p>
          )}
          <p className="text-xs text-text-muted mt-1">Post-op recovery and cleaning</p>
        </div>
      </div>

      {/* Operating Theatres Live Status */}
      <div className="bg-surface border border-border rounded-xl p-5 shadow-sm space-y-3">
        <h2 className="text-base font-semibold text-text">Operating Theatre Live Status</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {theatres.map((th) => (
            <div
              key={th.id}
              className={`p-4 rounded-lg border ${ th.status ==='IN_USE'
                  ? 'bg-critical-bg border-critical-border text-critical-text'
                  : th.status === 'AVAILABLE'
                  ? 'bg-stable-bg border-stable-border text-stable-text'
                  : 'bg-surface-subtle border-border text-text'
              }`}
            >
              <div className="flex justify-between items-center">
                <span className="font-bold text-sm">{th.name}</span>
                <span className={`text-[10px] uppercase font-bold px-1.5 py-0.5 rounded ${ th.status ==='IN_USE' ? 'bg-critical-bg text-critical-text' : 'bg-stable-bg text-stable-text'
                }`}>
                  {th.status}
                </span>
              </div>
              <p className="text-xs text-text-muted mt-1">Type: {th.type} ({th.code})</p>
              {th.schedules && th.schedules.length > 0 && (
                <p className="text-xs font-medium text-text mt-2 truncate">
                  Next: {th.schedules[0].request?.procedureName}
                </p>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Main Surgery Schedule Table */}
      <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
        <div className="p-4 border-b border-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold text-text">Surgical Schedule & Operative Worklist</h2>
            <span className="text-xs text-text-muted">{schedules.length} surgical cases</span>
          </div>
          <input
            type="search"
            value={otSearch}
            onChange={(e) => setOtSearch(e.target.value)}
            placeholder="Search patient, MRN, procedure, theatre..."
            className="px-3 py-1.5 border border-border rounded-lg text-xs bg-surface text-text w-full sm:w-64"
          />
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-text-muted">
            <thead className="bg-surface-subtle border-b border-border text-text-muted uppercase text-xs font-semibold">
              <tr>
                <th className="px-5 py-3">Scheduled Time</th>
                <th className="px-5 py-3">Theatre</th>
                <th className="px-5 py-3">Patient</th>
                <th className="px-5 py-3">Procedure & Diagnosis</th>
                <th className="px-5 py-3">Surgical Team</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border text-xs">
              {loading ? (
                <tr>
                  <td colSpan={7} className="px-5 py-8 text-center text-text-muted">
                    Loading surgical schedules...
                  </td>
                </tr>
              ) : schedules.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-5 py-8 text-center text-text-muted">
                    No surgeries scheduled. Click &quot;Schedule OT Slot&quot; to book an operative session.
                  </td>
                </tr>
              ) : (
                schedules
                  .filter((s) => {
                    const q = otSearch.trim().toLowerCase();
                    if (!q) return true;
                    const p = s.request?.patient;
                    const hay = `${p?.firstName || ''} ${p?.lastName || ''} ${p?.mrn || ''} ${s.request?.procedureName || ''} ${s.ot?.name || ''}`.toLowerCase();
                    return hay.includes(q);
                  })
                  .map((s) => {
                  const patient = s.request?.patient;
                  const startStr = formatIstTime(s.scheduledStart);
                  const endStr = formatIstTime(s.scheduledEnd);
                  const durationMins = Math.max(
                    0,
                    Math.round((new Date(s.scheduledEnd).getTime() - new Date(s.scheduledStart).getTime()) / 60000)
                  );

                  const parsedDiag = cleanDiagnosisDisplay(s.request?.diagnosis);

                  return (
                    <tr key={s.id} className="hover:bg-surface-subtle/50">
                      <td className="px-5 py-4 font-mono">
                        <strong className="text-text">{startStr} - {endStr} IST</strong>
                        <span className="text-[11px] text-text-muted block font-sans">
                          {formatIstDate(s.scheduledStart)} · {durationMins} mins
                        </span>
                      </td>
                      <td className="px-5 py-4 font-semibold text-text">
                        {s.ot?.name}
                      </td>
                      <td className="px-5 py-4">
                        <strong className="text-text">{patient?.firstName} {patient?.lastName}</strong>
                        <span className="text-text-muted block text-[11px]">
                          MRN: {patient?.mrn} • Blood: {formatBloodGroup(patient?.bloodGroup, 'Unspecified')}
                        </span>
                      </td>
                      <td className="px-5 py-4">
                        <strong className="text-info-text block">{s.request?.procedureName}</strong>
                        <span className="text-text-muted text-[11px]">
                          {parsedDiag.diagnosis || 'Elective procedure'}
                        </span>
                        {Array.isArray(s.notes) && s.notes[0] && (
                          <span className="block text-[10px] text-text-muted mt-0.5">
                            Pre-op: {s.notes[0].preOpDiagnosis} · Post-op: {s.notes[0].postOpDiagnosis}
                          </span>
                        )}
                        {(s.anaesthesiaRecord?.anaesthesiaType || parsedDiag.anaesthesiaTag) && (
                          <span className="block text-[10px] text-text-muted mt-0.5">
                            Anaesthesia:{' '}
                            {s.anaesthesiaRecord?.anaesthesiaType
                              ? formatStatusLabel(s.anaesthesiaRecord.anaesthesiaType)
                              : parsedDiag.anaesthesiaTag}
                          </span>
                        )}
                      </td>
                      <td className="px-5 py-4">
                        {s.team && s.team.length > 0 ? (
                          <div className="space-y-0.5">
                            {s.team.map((t: any) => {
                              const memberName =
                                [t.user?.firstName, t.user?.lastName].filter(Boolean).join(' ').trim() ||
                                t.user?.name ||
                                'Staff';
                              return (
                                <span key={t.id} className="block text-[11px] text-text-muted">
                                  <strong>{t.role}:</strong> {memberName}
                                </span>
                              );
                            })}
                          </div>
                        ) : (
                          <span className="text-text-muted italic">Team unassigned</span>
                        )}
                      </td>
                      <td className="px-5 py-4">
                        <span
                          className={`text-xs px-2.5 py-0.5 rounded-full font-bold ${ s.status ==='COMPLETED'
                              ? 'bg-stable-bg text-stable-text'
                              : s.status === 'IN_PROGRESS'
                              ? 'bg-warning-bg text-warning-text'
                              : 'bg-info-bg text-info-text'
                          }`}
                        >
                          {formatStatusLabel(s.status)}
                        </span>
                      </td>
                      <td className="px-5 py-4 text-right space-y-1">
                        <div className="flex items-center justify-end gap-1.5">
                          {canUpdateSchedule && s.status === 'SCHEDULED' && (() => {
                            const scheduledMs = s.scheduledStart ? new Date(s.scheduledStart).getTime() : NaN;
                            const isFutureScheduled =
                              Number.isFinite(scheduledMs) && scheduledMs > Date.now() + 30 * 60 * 1000;
                            const hasTeam = Array.isArray(s.team) && s.team.length > 0;
                            return !hasTeam ? (
                              <button
                                type="button"
                                onClick={() => void openTeamModal(s)}
                                title="Assign surgical team member (Surgeon / Anaesthetist / Nurse)"
                                className="px-2.5 py-1 bg-info text-brand-foreground hover:opacity-90 rounded text-[11px] font-bold"
                              >
                                Assign Team
                              </button>
                            ) : (
                              <button
                                onClick={() => handleStatusChange(s.id, 'IN_PROGRESS')}
                                disabled={isFutureScheduled}
                                title={
                                  isFutureScheduled
                                    ? 'Future scheduled surgery cannot be started until within 30 minutes of scheduled time'
                                    : undefined
                                }
                                className="px-2.5 py-1 bg-warning hover:bg-warning text-brand-foreground rounded text-[11px] font-bold disabled:opacity-45 disabled:cursor-not-allowed"
                              >
                                {isFutureScheduled ? 'Future Slot' : 'Start Surgery'}
                              </button>
                            );
                          })()}
                          {canUpdateSchedule && s.status === 'IN_PROGRESS' && (
                            <button
                              onClick={() => handleStatusChange(s.id, 'COMPLETED')}
                              className="px-2.5 py-1 bg-stable hover:bg-stable text-brand-foreground rounded text-[11px] font-bold"
                            >
                              Complete Surgery
                            </button>
                          )}
                          {canUpdateSchedule && (
                            <button
                              onClick={() => {
                                const saved = s.whoChecklist?.checklist;
                                setWhoChecklist(
                                  saved && typeof saved === 'object'
                                    ? { ...emptyWhoChecklist, ...saved }
                                    : { ...emptyWhoChecklist }
                                );
                                setChecklistSchedule(s);
                              }}
                              className="px-2.5 py-1 bg-info-bg text-info-text hover:bg-info-bg rounded text-[11px] font-semibold border border-info-border"
                            >
                              WHO Checklist
                            </button>
                          )}
                          {canWriteOpNote && (
                            <button
                              onClick={() => {
                                setNoteSchedule(s);
                                setNoteError(null);
                                const existingNote = Array.isArray(s.notes) && s.notes.length > 0 ? s.notes[0] : null;
                                const cleanRequestDiag = cleanDiagnosisDisplay(s.request?.diagnosis).diagnosis;
                                if (existingNote) {
                                  setNoteForm({
                                    preOpDiagnosis: existingNote.preOpDiagnosis || cleanRequestDiag,
                                    postOpDiagnosis: existingNote.postOpDiagnosis || cleanRequestDiag,
                                    findings: existingNote.findings || '',
                                    procedureDetails: existingNote.procedureDetails || '',
                                    complications: existingNote.complications || 'None',
                                    bloodLoss: Number(existingNote.bloodLoss) || 0,
                                  });
                                } else {
                                  setNoteForm({
                                    preOpDiagnosis: cleanRequestDiag,
                                    postOpDiagnosis: '',
                                    findings: '',
                                    procedureDetails: '',
                                    complications: 'None',
                                    bloodLoss: 50,
                                  });
                                }
                              }}
                              className="px-2.5 py-1 bg-surface-subtle text-text hover:bg-surface-subtle rounded text-[11px] font-semibold"
                            >
                              {Array.isArray(s.notes) && s.notes.length > 0 ? 'Op Note (Saved)' : 'Op Note'}
                            </button>
                          )}
                          {(canUpdateSchedule || canWriteOpNote) && (
                            <button
                              onClick={() => {
                                const rec = s.anaesthesiaRecord;
                                setAnaesthesiaError(null);
                                setAnaesthesiaSchedule(s);
                                setAnaesthesiaForm({
                                  anaesthesiaType: rec?.anaesthesiaType || 'GENERAL',
                                  asaGrade: rec?.asaGrade || 'ASA I',
                                  airwayManagement: rec?.airwayManagement || '',
                                  agentsUsed: rec?.agentsUsed || '',
                                  inductionTime: rec?.inductionTime || '',
                                  extubationTime: rec?.extubationTime || '',
                                  intraOpVitalsNotes: rec?.intraOpVitalsNotes || '',
                                  recoveryStatus: rec?.recoveryStatus || 'STABLE_PACU',
                                  complications: rec?.complications || 'None',
                                });
                              }}
                              className="px-2.5 py-1 bg-surface-subtle text-text hover:bg-surface-subtle rounded text-[11px] font-semibold border border-border"
                            >
                              {s.anaesthesiaRecord ? 'Anaesthesia (Saved)' : 'Anaesthesia'}
                            </button>
                          )}
                          {canLogImplant && (
                            <button
                              onClick={() => {
                                setImplantSchedule(s);
                                setImplantForm({ itemName: '', serialNumber: '', manufacturer: '', quantity: 1, cost: 0 });
                              }}
                              className="px-2.5 py-1 bg-surface-subtle text-text hover:bg-surface-subtle rounded text-[11px] font-semibold border border-border"
                            >
                              Implants
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Schedule Slot Modal (with conflict detection) */}
      {showScheduleModal && (
        <div className="fixed inset-0 z-50 bg-surface/50 flex items-center justify-center p-4">
          <div className="bg-surface rounded-xl shadow-xl max-w-lg w-full p-6 space-y-4">
            <div className="border-b border-border pb-3 flex justify-between items-center">
              <div>
                <h3 className="text-base font-bold text-text">Schedule Operating Theatre Slot</h3>
                <p className="text-xs text-text-muted">Automated conflict detection prevents overlapping bookings.</p>
              </div>
              <button onClick={() => setShowScheduleModal(false)} className="text-text-muted font-bold">x</button>
            </div>

            <form onSubmit={handleScheduleSurgery} className="space-y-3">
              {scheduleModalError && (
                <div className="p-2.5 rounded-lg bg-critical-bg border border-critical-border text-critical-text text-xs">
                  {scheduleModalError}
                </div>
              )}

              <div className="flex gap-2 border-b border-border pb-2 text-xs">
                <button
                  type="button"
                  onClick={() => setScheduleMode('direct')}
                  className={`px-3 py-1 rounded-md font-medium ${
                    scheduleMode === 'direct'
                      ? 'bg-brand text-brand-foreground'
                      : 'bg-surface-subtle text-text-muted'
                  }`}
                >
                  Direct Patient Booking
                </button>
                <button
                  type="button"
                  onClick={() => setScheduleMode('request')}
                  className={`px-3 py-1 rounded-md font-medium ${
                    scheduleMode === 'request'
                      ? 'bg-brand text-brand-foreground'
                      : 'bg-surface-subtle text-text-muted'
                  }`}
                >
                  From Pending Request ({requests.filter((r) => r.status === 'REQUESTED').length})
                </button>
              </div>

              {scheduleMode === 'request' ? (
                <div>
                  <label className="block text-xs font-medium text-text mb-1">Select Surgery Request *</label>
                  <Select
                    value={selectedRequestId}
                    onChange={(e) => setSelectedRequestId(e.target.value)}
                    className="w-full px-3 py-2 border border-border rounded-lg text-xs bg-surface"
                    required
                  >
                    <option value="">-- Choose Request --</option>
                    {requests
                      .filter((r) => r.status === 'REQUESTED')
                      .map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.procedureName} - {r.patient?.firstName} {r.patient?.lastName} ({r.priority})
                        </option>
                      ))}
                  </Select>
                </div>
              ) : (
                <div className="space-y-3">
                  <div>
                    <PatientPicker
                      label="Patient"
                      value={directPatientId}
                      onSelect={(patient) => setDirectPatientId(patient?.id || '')}
                      required
                    />
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <div className="col-span-2">
                      <label className="block text-xs font-medium text-text mb-1">Procedure *</label>
                      <input
                        type="text"
                        placeholder="e.g. Laparoscopic Appendectomy"
                        value={directProcedure}
                        onChange={(e) => setDirectProcedure(e.target.value)}
                        className="w-full px-3 py-1.5 border border-border rounded-lg text-xs bg-surface"
                        required
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-text mb-1">Priority</label>
                      <Select
                        value={directPriority}
                        onChange={(e) => setDirectPriority(e.target.value as any)}
                        className="w-full px-2 py-1.5 border border-border rounded-lg text-xs bg-surface"
                      >
                        <option value="ROUTINE">Routine</option>
                        <option value="URGENT">Urgent</option>
                        <option value="EMERGENCY">Emergency</option>
                      </Select>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-text mb-1">Pre-Op Diagnosis</label>
                    <input
                      type="text"
                      placeholder="e.g. Acute appendicitis"
                      value={directDiagnosis}
                      onChange={(e) => setDirectDiagnosis(e.target.value)}
                      className="w-full px-3 py-1.5 border border-border rounded-lg text-xs bg-surface"
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-text mb-1">Operating Theatre *</label>
                  <Select
                    value={selectedOtId}
                    onChange={(e) => setSelectedOtId(e.target.value)}
                    className="w-full px-3 py-2 border border-border rounded-lg text-xs bg-surface"
                    required
                  >
                    <option value="">-- Choose Theatre --</option>
                    {theatres.map((th) => (
                      <option key={th.id} value={th.id}>
                        {th.name} ({th.type})
                      </option>
                    ))}
                  </Select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-text mb-1">Surgeon</label>
                  <Select
                    value={surgeonUserId}
                    onChange={(e) => setSurgeonUserId(e.target.value)}
                    className="w-full px-3 py-2 border border-border rounded-lg text-xs bg-surface"
                  >
                    <option value="">-- Optional / Assign Later --</option>
                    {doctors.map((d) => (
                      <option key={d.id} value={d.userId || d.user?.id || ''}>
                        {formatDoctorOptionLabel(d)}
                      </option>
                    ))}
                  </Select>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-text mb-1">Date (IST) *</label>
                  <DateInput
                    value={scheduleDate}
                    onChange={(e) => setScheduleDate(e.target.value)}
                    className="px-2.5 py-1.5 text-xs"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-text mb-1">Start (IST) *</label>
                  <input
                    type="time"
                    value={startTimeIst}
                    onChange={(e) => setStartTimeIst(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-border rounded-lg text-xs bg-surface"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-text mb-1">End (IST) *</label>
                  <input
                    type="time"
                    value={endTimeIst}
                    onChange={(e) => setEndTimeIst(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-border rounded-lg text-xs bg-surface"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-text mb-1">Anaesthetist</label>
                  <Select
                    value={anaesthetistUserId}
                    onChange={(e) => setAnaesthetistUserId(e.target.value)}
                    className="w-full px-3 py-2 border border-border rounded-lg text-xs bg-surface"
                  >
                    <option value="">-- Optional / Assign Later --</option>
                    {doctors.map((d) => (
                      <option key={d.id} value={d.userId || d.user?.id || ''}>
                        {formatDoctorOptionLabel(d)}
                      </option>
                    ))}
                  </Select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-text mb-1">Anaesthesia Type</label>
                  <Select
                    value={anaesthesiaType}
                    onChange={(e) => setAnaesthesiaType(e.target.value)}
                    className="w-full px-3 py-2 border border-border rounded-lg text-xs bg-surface"
                  >
                    <option value="GENERAL">General Anaesthesia</option>
                    <option value="SPINAL">Spinal Anaesthesia</option>
                    <option value="EPIDURAL">Epidural Anaesthesia</option>
                    <option value="REGIONAL">Regional Nerve Block</option>
                    <option value="LOCAL">Local Anaesthesia</option>
                    <option value="SEDATION">Monitored Anaesthesia Care / Sedation</option>
                  </Select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-text mb-1">Procedure Fee (INR)</label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={procedureFee}
                  onChange={(e) => setProcedureFee(e.target.value)}
                  placeholder="Leave empty to use the hospital tariff"
                  className="w-full px-3 py-2 border border-border rounded-lg text-xs bg-surface"
                />
              </div>

              <div className="flex justify-end gap-3 pt-3 border-t border-border">
                <button
                  type="button"
                  onClick={() => setShowScheduleModal(false)}
                  className="px-4 py-2 border border-border rounded-lg text-xs text-text"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={schedulingSubmitting}
                  className="px-4 py-2 bg-brand hover:bg-brand-hover text-brand-foreground rounded-lg text-xs font-semibold disabled:opacity-50"
                >
                  {schedulingSubmitting ? 'Checking Conflict & Booking...' : 'Confirm OT Booking'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* WHO Checklist Modal */}
      {checklistSchedule && (
        <div className="fixed inset-0 z-50 bg-surface/50 flex items-center justify-center p-4">
          <div className="bg-surface rounded-xl shadow-xl max-w-xl w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="border-b border-border pb-3 flex justify-between items-center">
              <div>
                <h3 className="text-base font-bold text-text">WHO Surgical Safety Checklist</h3>
                <p className="text-xs text-text-muted">Sign In • Time Out • Sign Out verification</p>
              </div>
              <button onClick={() => setChecklistSchedule(null)} className="text-text-muted font-bold">x</button>
            </div>

            <form onSubmit={handleSaveWhoChecklist} className="space-y-4 text-xs">
              <div className="p-3 bg-info-bg border border-info-border rounded-lg space-y-2">
                <p className="font-bold text-info-text uppercase">Part 1: Sign In (Before Induction of Anaesthesia)</p>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={whoChecklist.patientIdentityConfirmed}
                    onChange={(e) => setWhoChecklist({ ...whoChecklist, patientIdentityConfirmed: e.target.checked })}
                  />
                  <span>Patient identity, site, procedure, and consent confirmed</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={whoChecklist.surgicalSiteMarked}
                    onChange={(e) => setWhoChecklist({ ...whoChecklist, surgicalSiteMarked: e.target.checked })}
                  />
                  <span>Surgical site marked by operating surgeon</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={whoChecklist.anaesthesiaMachineCheckComplete}
                    onChange={(e) => setWhoChecklist({ ...whoChecklist, anaesthesiaMachineCheckComplete: e.target.checked })}
                  />
                  <span>Anaesthesia machine and medication safety check complete</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={whoChecklist.pulseOximeterFunctioning}
                    onChange={(e) => setWhoChecklist({ ...whoChecklist, pulseOximeterFunctioning: e.target.checked })}
                  />
                  <span>Pulse oximeter on patient and functioning</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={whoChecklist.knownAllergiesReviewed}
                    onChange={(e) => setWhoChecklist({ ...whoChecklist, knownAllergiesReviewed: e.target.checked })}
                  />
                  <span>Known allergies reviewed with team</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={whoChecklist.difficultAirwayAssessed}
                    onChange={(e) => setWhoChecklist({ ...whoChecklist, difficultAirwayAssessed: e.target.checked })}
                  />
                  <span>Difficult airway / aspiration risk assessed</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={whoChecklist.bloodLossRiskAssessed}
                    onChange={(e) => setWhoChecklist({ ...whoChecklist, bloodLossRiskAssessed: e.target.checked })}
                  />
                  <span>Risk of &gt;500ml blood loss (or &gt;7ml/kg in children) assessed</span>
                </label>
              </div>

              <div className="p-3 bg-warning-bg border border-warning-border rounded-lg space-y-2">
                <p className="font-bold text-warning-text uppercase">Part 2: Time Out (Before Skin Incision)</p>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={whoChecklist.teamIntroduced}
                    onChange={(e) => setWhoChecklist({ ...whoChecklist, teamIntroduced: e.target.checked })}
                  />
                  <span>All team members introduced by name and role</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={whoChecklist.verbalConfirmationPatientSiteProcedure}
                    onChange={(e) => setWhoChecklist({ ...whoChecklist, verbalConfirmationPatientSiteProcedure: e.target.checked })}
                  />
                  <span>Verbal confirmation: patient, surgical site, and procedure</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={whoChecklist.anticipatedCriticalEventsReviewed}
                    onChange={(e) => setWhoChecklist({ ...whoChecklist, anticipatedCriticalEventsReviewed: e.target.checked })}
                  />
                  <span>Anticipated critical events reviewed (surgeon, anaesthesia, nursing)</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={whoChecklist.antibioticProphylaxisGiven}
                    onChange={(e) => setWhoChecklist({ ...whoChecklist, antibioticProphylaxisGiven: e.target.checked })}
                  />
                  <span>Antibiotic prophylaxis given within last 60 minutes (or N/A confirmed)</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={whoChecklist.essentialImagingDisplayed}
                    onChange={(e) => setWhoChecklist({ ...whoChecklist, essentialImagingDisplayed: e.target.checked })}
                  />
                  <span>Essential imaging displayed</span>
                </label>
              </div>

              <div className="p-3 bg-stable-bg border border-stable-border rounded-lg space-y-2">
                <p className="font-bold text-stable-text uppercase">Part 3: Sign Out (Before Patient Leaves OT)</p>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={whoChecklist.procedureNameRecorded}
                    onChange={(e) => setWhoChecklist({ ...whoChecklist, procedureNameRecorded: e.target.checked })}
                  />
                  <span>Name of procedure recorded as performed</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={whoChecklist.instrumentNeedleSpongeCountComplete}
                    onChange={(e) => setWhoChecklist({ ...whoChecklist, instrumentNeedleSpongeCountComplete: e.target.checked })}
                  />
                  <span>Instrument, sponge, and needle counts complete</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={whoChecklist.specimenLabeledCorrectly}
                    onChange={(e) => setWhoChecklist({ ...whoChecklist, specimenLabeledCorrectly: e.target.checked })}
                  />
                  <span>Specimen labeled with patient MRN and name</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={whoChecklist.keyConcernsForRecoveryReviewed}
                    onChange={(e) => setWhoChecklist({ ...whoChecklist, keyConcernsForRecoveryReviewed: e.target.checked })}
                  />
                  <span>Key concerns for post-op recovery and management reviewed</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={whoChecklist.equipmentIssuesIdentified}
                    onChange={(e) => setWhoChecklist({ ...whoChecklist, equipmentIssuesIdentified: e.target.checked })}
                  />
                  <span>Any equipment issues identified during surgery (optional flag)</span>
                </label>
              </div>

              <div className="flex justify-end gap-3 pt-3 border-t border-border">
                <button
                  type="button"
                  onClick={() => setChecklistSchedule(null)}
                  className="px-4 py-2 border border-border rounded-lg text-xs text-text"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-stable hover:bg-stable text-brand-foreground rounded-lg text-xs font-semibold"
                >
                  Certify WHO Checklist
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Operative Note Modal */}
      {noteSchedule && (
        <div className="fixed inset-0 z-50 bg-surface/50 flex items-center justify-center p-4">
          <div className="bg-surface rounded-xl shadow-xl max-w-lg w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="border-b border-border pb-3 flex justify-between items-center">
              <div>
                <h3 className="text-base font-bold text-text">Operative Procedure Note</h3>
                <p className="text-xs text-text-muted">Document surgical findings, technique, and estimated blood loss.</p>
              </div>
              <button onClick={() => setNoteSchedule(null)} className="text-text-muted font-bold">x</button>
            </div>

            <form onSubmit={handleSaveNote} className="space-y-3">
              {!canCreateOpNote && (
                <div className="p-2.5 rounded border border-warning-border bg-warning-bg text-warning-text text-xs">
                  Read-only view: Recording or editing operative procedure notes requires a Doctor role (<code>ot.notes.create</code>).
                </div>
              )}
              {noteError && (
                <div className="p-2.5 rounded border border-critical-border bg-critical-bg text-critical-text text-xs">
                  {noteError}
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-text mb-1">Pre-op Diagnosis *</label>
                  <input
                    type="text"
                    value={noteForm.preOpDiagnosis}
                    onChange={(e) => setNoteForm({ ...noteForm, preOpDiagnosis: e.target.value })}
                    className="w-full px-3 py-1.5 border border-border rounded text-xs"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-text mb-1">Post-op Diagnosis *</label>
                  <input
                    type="text"
                    value={noteForm.postOpDiagnosis}
                    onChange={(e) => setNoteForm({ ...noteForm, postOpDiagnosis: e.target.value })}
                    className="w-full px-3 py-1.5 border border-border rounded text-xs"
                    required
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-text mb-1">Intraoperative Findings *</label>
                <textarea
                  rows={2}
                  value={noteForm.findings}
                  onChange={(e) => setNoteForm({ ...noteForm, findings: e.target.value })}
                  placeholder="Pathology visual findings, tissue state..."
                  className="w-full px-3 py-1.5 border border-border rounded text-xs"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-text mb-1">Procedure Details / Technique *</label>
                <textarea
                  rows={3}
                  value={noteForm.procedureDetails}
                  onChange={(e) => setNoteForm({ ...noteForm, procedureDetails: e.target.value })}
                  placeholder="Incision, dissection, resection, closure details..."
                  className="w-full px-3 py-1.5 border border-border rounded text-xs"
                  required
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-text mb-1">Estimated Blood Loss (ml)</label>
                  <input
                    type="number"
                    value={noteForm.bloodLoss}
                    onChange={(e) => setNoteForm({ ...noteForm, bloodLoss: Number(e.target.value) })}
                    className="w-full px-3 py-1.5 border border-border rounded text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-text mb-1">Complications</label>
                  <input
                    type="text"
                    value={noteForm.complications}
                    onChange={(e) => setNoteForm({ ...noteForm, complications: e.target.value })}
                    className="w-full px-3 py-1.5 border border-border rounded text-xs"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-3 pt-3 border-t border-border">
                <button
                  type="button"
                  onClick={() => { setNoteSchedule(null); setNoteError(null); }}
                  disabled={noteSubmitting}
                  className="px-4 py-2 border border-border rounded-lg text-xs text-text disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={noteSubmitting || !canCreateOpNote}
                  className="px-4 py-2 bg-brand hover:bg-brand-hover text-brand-foreground rounded-lg text-xs font-semibold disabled:opacity-50"
                >
                  {noteSubmitting ? 'Saving...' : 'Save Procedure Note'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* New Request Modal */}
      {showRequestModal && (
        <div className="fixed inset-0 z-50 bg-surface/50 flex items-center justify-center p-4">
          <div className="bg-surface rounded-xl shadow-xl max-w-md w-full p-6 space-y-4">
            <div className="border-b border-border pb-3 flex justify-between items-center">
              <h3 className="text-base font-bold text-text">New Surgery Request</h3>
              <button onClick={() => setShowRequestModal(false)} className="text-text-muted font-bold">x</button>
            </div>
            <form onSubmit={handleCreateRequest} className="space-y-3">
              <div>
                <PatientPicker
                  label="Select Patient"
                  value={selectedPatientId}
                  onSelect={(patient) => setSelectedPatientId(patient?.id || '')}
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-text mb-1">Procedure Name *</label>
                <input
                  type="text"
                  value={procedureName}
                  onChange={(e) => setProcedureName(e.target.value)}
                  placeholder="e.g. Laparoscopic Cholecystectomy"
                  className="w-full px-3 py-1.5 border border-border rounded text-xs"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-text mb-1">Diagnosis</label>
                <input
                  type="text"
                  value={diagnosis}
                  onChange={(e) => setDiagnosis(e.target.value)}
                  placeholder="e.g. Symptomatic cholelithiasis"
                  className="w-full px-3 py-1.5 border border-border rounded text-xs"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-text mb-1">Priority</label>
                <Select
                  value={priority}
                  onChange={(e) => setPriority(e.target.value)}
                  className="w-full px-3 py-2 border border-border rounded-lg text-xs bg-surface"
                >
                  <option value="ROUTINE">Routine</option>
                  <option value="URGENT">Urgent</option>
                  <option value="EMERGENCY">Emergency</option>
                </Select>
              </div>

              <div className="flex justify-end gap-3 pt-3 border-t border-border">
                <button
                  type="button"
                  onClick={() => setShowRequestModal(false)}
                  className="px-4 py-2 border border-border rounded-lg text-xs text-text"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={requestSubmitting}
                  className="px-4 py-2 bg-brand hover:bg-brand-hover text-brand-foreground rounded-lg text-xs font-semibold disabled:opacity-50"
                >
                  {requestSubmitting ? 'Creating...' : 'Create Request'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Operating Theatre Modal */}
      {showTheatreModal && (
        <div className="fixed inset-0 bg-overlay z-50 flex items-center justify-center p-4">
          <div className="bg-surface border border-border rounded-xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-text">Add Operating Theatre</h3>
              <button
                type="button"
                onClick={() => setShowTheatreModal(false)}
                className="text-sm text-text-muted hover:text-text"
              >
                Close
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!theatreName.trim() || !theatreCode.trim()) {
                  setNotice({ type: 'error', text: 'Theatre name and code are required' });
                  return;
                }
                try {
                  setTheatreSubmitting(true);
                  await otApi.createTheatre({
                    name: theatreName.trim(),
                    code: theatreCode.trim().toUpperCase(),
                    type: theatreType,
                  });
                  setShowTheatreModal(false);
                  setNotice({ type: 'success', text: `Operating theatre ${theatreName.trim()} created.` });
                  await loadData();
                } catch (err: any) {
                  setNotice({ type: 'error', text: err?.message || 'Failed to create operating theatre' });
                } finally {
                  setTheatreSubmitting(false);
                }
              }}
              className="space-y-3"
            >
              <div>
                <label className="block text-xs font-medium text-text mb-1">Theatre Name *</label>
                <input
                  type="text"
                  required
                  value={theatreName}
                  onChange={(e) => setTheatreName(e.target.value)}
                  placeholder="e.g. OT-1 Major General"
                  className="w-full px-3 py-2 text-sm border border-border rounded-lg bg-surface text-text"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-text mb-1">Theatre Code *</label>
                <input
                  type="text"
                  required
                  value={theatreCode}
                  onChange={(e) => setTheatreCode(e.target.value.toUpperCase())}
                  placeholder="e.g. OT-01"
                  className="w-full px-3 py-2 text-sm border border-border rounded-lg bg-surface text-text font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-text mb-1">Type</label>
                <Select
                  value={theatreType}
                  onChange={(e: any) => setTheatreType(e.target.value)}
                  options={[
                    { value: 'MAJOR', label: 'Major OT' },
                    { value: 'MINOR', label: 'Minor OT' },
                    { value: 'CARDIAC', label: 'Cardiac OT' },
                    { value: 'ENDOSCOPY', label: 'Endoscopy Suite' },
                  ]}
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-border">
                <button
                  type="button"
                  onClick={() => setShowTheatreModal(false)}
                  className="px-3 py-1.5 text-xs border border-border rounded-lg text-text"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={theatreSubmitting}
                  className="px-4 py-1.5 text-xs font-semibold rounded-lg bg-brand text-brand-foreground"
                >
                  {theatreSubmitting ? 'Saving...' : 'Create Theatre'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Implants / Consumables Modal */}
      {implantSchedule && (
        <div className="fixed inset-0 z-50 bg-surface/50 flex items-center justify-center p-4">
          <div className="bg-surface rounded-xl shadow-xl max-w-md w-full p-6 space-y-4 border border-border">
            <div className="border-b border-border pb-3 flex justify-between items-center">
              <h3 className="text-base font-bold text-text">Record Implant / Consumable</h3>
              <button onClick={() => setImplantSchedule(null)} className="text-text-muted font-bold">x</button>
            </div>
            {Array.isArray(implantSchedule.implants) && implantSchedule.implants.length > 0 && (
              <div className="bg-surface-subtle/60 border border-border rounded-lg p-3 space-y-1.5 max-h-36 overflow-y-auto">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-text-muted">
                  Recorded Implants ({implantSchedule.implants.length})
                </div>
                {implantSchedule.implants.map((imp: any) => (
                  <div key={imp.id} className="text-xs text-text flex items-center justify-between gap-2 border-t border-border/60 pt-1">
                    <span className="font-medium truncate">{imp.implantName || imp.itemName}</span>
                    <span className="text-[11px] text-text-muted font-mono shrink-0">
                      {[imp.serialNumber, imp.manufacturer].filter(Boolean).join(' · ') || 'Recorded'}
                    </span>
                  </div>
                ))}
              </div>
            )}
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (implantSubmitting || !implantForm.itemName.trim()) return;
                setImplantSubmitting(true);
                try {
                  const res: any = await otApi.addImplant(implantSchedule.id, {
                    patientId: implantSchedule.request?.patientId,
                    implantName: implantForm.itemName.trim(),
                    itemName: implantForm.itemName.trim(),
                    serialNumber: implantForm.serialNumber.trim() || undefined,
                    manufacturer: implantForm.manufacturer.trim() || undefined,
                    quantity: Number(implantForm.quantity) || 1,
                    cost: Number(implantForm.cost) || 0,
                  });
                  setImplantSchedule(null);
                  setNotice(
                    res?.billingWarning
                      ? { type: 'error', text: `Implant / consumable recorded. ${res.billingWarning}` }
                      : { type: 'success', text: 'Implant / consumable recorded.' }
                  );
                  await loadData();
                } catch (err: any) {
                  setNotice({ type: 'error', text: err?.message || 'Failed to record implant' });
                } finally {
                  setImplantSubmitting(false);
                }
              }}
              className="space-y-3"
            >
              <div>
                <label className="block text-xs font-semibold text-text mb-1">Item Name *</label>
                <input
                  required
                  className="w-full border border-border rounded-lg px-3 py-2 text-xs bg-surface text-text"
                  value={implantForm.itemName}
                  onChange={(e) => setImplantForm((p) => ({ ...p, itemName: e.target.value }))}
                  placeholder="e.g. Titanium Plate / Mesh"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-text mb-1">Serial / Lot No.</label>
                  <input
                    className="w-full border border-border rounded-lg px-3 py-2 text-xs bg-surface text-text"
                    value={implantForm.serialNumber}
                    onChange={(e) => setImplantForm((p) => ({ ...p, serialNumber: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-text mb-1">Manufacturer</label>
                  <input
                    className="w-full border border-border rounded-lg px-3 py-2 text-xs bg-surface text-text"
                    value={implantForm.manufacturer}
                    onChange={(e) => setImplantForm((p) => ({ ...p, manufacturer: e.target.value }))}
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-text mb-1">Quantity</label>
                  <input
                    type="number"
                    min={1}
                    className="w-full border border-border rounded-lg px-3 py-2 text-xs bg-surface text-text"
                    value={implantForm.quantity}
                    onChange={(e) => setImplantForm((p) => ({ ...p, quantity: Number(e.target.value) || 1 }))}
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-text mb-1">Unit Cost (INR)</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    className="w-full border border-border rounded-lg px-3 py-2 text-xs bg-surface text-text"
                    value={implantForm.cost}
                    onChange={(e) => setImplantForm((p) => ({ ...p, cost: Number(e.target.value) || 0 }))}
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-border">
                <button
                  type="button"
                  onClick={() => setImplantSchedule(null)}
                  className="px-3 py-1.5 text-xs border border-border rounded-lg text-text"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={implantSubmitting}
                  className="px-4 py-1.5 text-xs font-semibold rounded-lg bg-brand text-brand-foreground"
                >
                  {implantSubmitting ? 'Saving...' : 'Save Implant'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Separate Anaesthesia Record Modal */}
      {anaesthesiaSchedule && (
        <div className="fixed inset-0 z-50 bg-surface/50 flex items-center justify-center p-4">
          <div className="bg-surface rounded-xl shadow-xl max-w-lg w-full p-6 space-y-4 border border-border max-h-[90vh] overflow-y-auto">
            <div className="border-b border-border pb-3 flex justify-between items-center">
              <div>
                <h3 className="text-base font-bold text-text">Anaesthesia Record</h3>
                <p className="text-xs text-text-muted">
                  {anaesthesiaSchedule.request?.patient?.firstName} {anaesthesiaSchedule.request?.patient?.lastName} • {anaesthesiaSchedule.request?.procedureName}
                </p>
              </div>
              <button onClick={() => setAnaesthesiaSchedule(null)} className="text-text-muted font-bold">x</button>
            </div>
            {anaesthesiaError && (
              <div className="p-2.5 rounded-lg bg-critical-bg border border-critical-border text-xs text-critical-text">
                {anaesthesiaError}
              </div>
            )}
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (anaesthesiaSubmitting || !anaesthesiaForm.agentsUsed.trim()) return;
                setAnaesthesiaSubmitting(true);
                setAnaesthesiaError(null);
                try {
                  await otApi.saveAnaesthesiaRecord(anaesthesiaSchedule.id, anaesthesiaForm);
                  setAnaesthesiaSchedule(null);
                  setNotice({ type: 'success', text: 'Anaesthesia record saved and audited.' });
                  await loadData();
                } catch (err: any) {
                  setAnaesthesiaError(err?.message || 'Failed to save anaesthesia record');
                } finally {
                  setAnaesthesiaSubmitting(false);
                }
              }}
              className="space-y-3"
            >
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-text mb-1">Anaesthesia Type *</label>
                  <select
                    className="w-full border border-border rounded-lg px-3 py-2 text-xs bg-surface text-text"
                    value={anaesthesiaForm.anaesthesiaType}
                    onChange={(e) => setAnaesthesiaForm((p) => ({ ...p, anaesthesiaType: e.target.value }))}
                  >
                    <option value="GENERAL">General Anaesthesia</option>
                    <option value="SPINAL">Spinal</option>
                    <option value="EPIDURAL">Epidural</option>
                    <option value="REGIONAL">Regional Block</option>
                    <option value="LOCAL">Local</option>
                    <option value="SEDATION">Monitored Sedation</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-text mb-1">ASA Physical Status *</label>
                  <select
                    className="w-full border border-border rounded-lg px-3 py-2 text-xs bg-surface text-text"
                    value={anaesthesiaForm.asaGrade}
                    onChange={(e) => setAnaesthesiaForm((p) => ({ ...p, asaGrade: e.target.value }))}
                  >
                    <option value="ASA I">ASA I</option>
                    <option value="ASA II">ASA II</option>
                    <option value="ASA III">ASA III</option>
                    <option value="ASA IV">ASA IV</option>
                    <option value="ASA V">ASA V</option>
                    <option value="ASA E">ASA E (Emergency)</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-text mb-1">Agents / Drugs Administered *</label>
                <input
                  required
                  className="w-full border border-border rounded-lg px-3 py-2 text-xs bg-surface text-text"
                  value={anaesthesiaForm.agentsUsed}
                  onChange={(e) => setAnaesthesiaForm((p) => ({ ...p, agentsUsed: e.target.value }))}
                  placeholder="e.g. Propofol 150mg, Fentanyl 100mcg, Sevoflurane"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-text mb-1">Airway Management</label>
                  <input
                    className="w-full border border-border rounded-lg px-3 py-2 text-xs bg-surface text-text"
                    value={anaesthesiaForm.airwayManagement}
                    onChange={(e) => setAnaesthesiaForm((p) => ({ ...p, airwayManagement: e.target.value }))}
                    placeholder="e.g. ETT 7.5mm / LMA"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-text mb-1">Recovery Status *</label>
                  <select
                    className="w-full border border-border rounded-lg px-3 py-2 text-xs bg-surface text-text"
                    value={anaesthesiaForm.recoveryStatus}
                    onChange={(e) => setAnaesthesiaForm((p) => ({ ...p, recoveryStatus: e.target.value }))}
                  >
                    <option value="STABLE_PACU">Stable in PACU</option>
                    <option value="ICU_TRANSFER">Transferred to ICU</option>
                    <option value="WARD_READY">Ready for Ward</option>
                    <option value="DELAYED_RECOVERY">Delayed Recovery</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-text mb-1">Induction Time</label>
                  <input
                    type="time"
                    className="w-full border border-border rounded-lg px-3 py-2 text-xs bg-surface text-text"
                    value={anaesthesiaForm.inductionTime}
                    onChange={(e) => setAnaesthesiaForm((p) => ({ ...p, inductionTime: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-text mb-1">Extubation / Reversal Time</label>
                  <input
                    type="time"
                    className="w-full border border-border rounded-lg px-3 py-2 text-xs bg-surface text-text"
                    value={anaesthesiaForm.extubationTime}
                    onChange={(e) => setAnaesthesiaForm((p) => ({ ...p, extubationTime: e.target.value }))}
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-text mb-1">Intra-Op Vitals &amp; Monitoring Notes</label>
                <textarea
                  rows={2}
                  className="w-full border border-border rounded-lg px-3 py-2 text-xs bg-surface text-text"
                  value={anaesthesiaForm.intraOpVitalsNotes}
                  onChange={(e) => setAnaesthesiaForm((p) => ({ ...p, intraOpVitalsNotes: e.target.value }))}
                  placeholder="BP, SpO2, EtCO2, fluid balance..."
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-text mb-1">Anaesthesia Complications</label>
                <input
                  className="w-full border border-border rounded-lg px-3 py-2 text-xs bg-surface text-text"
                  value={anaesthesiaForm.complications}
                  onChange={(e) => setAnaesthesiaForm((p) => ({ ...p, complications: e.target.value }))}
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-border">
                <button
                  type="button"
                  onClick={() => setAnaesthesiaSchedule(null)}
                  className="px-3 py-1.5 text-xs border border-border rounded-lg text-text"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={anaesthesiaSubmitting}
                  className="px-4 py-1.5 text-xs font-semibold rounded-lg bg-brand text-brand-foreground"
                >
                  {anaesthesiaSubmitting ? 'Saving...' : 'Save Anaesthesia Record'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Assign Surgical Team Modal */}
      {teamSchedule && (
        <div className="fixed inset-0 bg-text/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-surface rounded-xl max-w-md w-full p-6 shadow-xl border border-border">
            <div className="flex justify-between items-center mb-4 pb-3 border-b border-border">
              <div>
                <h2 className="text-base font-bold text-text">Assign Surgical Team</h2>
                <p className="text-xs text-text-muted">
                  {teamSchedule.request?.procedureName || teamSchedule.procedureName || 'Surgery'} — {teamSchedule.patient?.firstName} {teamSchedule.patient?.lastName}
                </p>
              </div>
              <button type="button" onClick={() => setTeamSchedule(null)} className="text-text-muted hover:text-text">
                x
              </button>
            </div>
            {teamError && (
              <div className="mb-3 p-2.5 bg-critical-bg border border-critical-border text-critical-text rounded text-xs">
                {teamError}
              </div>
            )}
            <form onSubmit={handleAssignTeamMember} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-text mb-1">Role *</label>
                <Select
                  value={teamRole}
                  onChange={(e) => setTeamRole(e.target.value as any)}
                  className="w-full px-3 py-2 border border-border rounded-lg text-xs bg-surface"
                >
                  <option value="SURGEON">Primary Surgeon</option>
                  <option value="ASST_SURGEON">Assistant Surgeon</option>
                  <option value="ANESTHETIST">Anaesthetist</option>
                  <option value="SCRUB_NURSE">Scrub Nurse</option>
                  <option value="CIRCULATING_NURSE">Circulating Nurse</option>
                </Select>
              </div>
              <div>
                <label className="block text-xs font-medium text-text mb-1">Clinician / Staff *</label>
                <Select
                  value={teamUserId}
                  onChange={(e) => setTeamUserId(e.target.value)}
                  className="w-full px-3 py-2 border border-border rounded-lg text-xs bg-surface"
                  required
                >
                  <option value="">-- Select Clinician --</option>
                  {doctors.map((d) => (
                    <option key={d.userId || d.id} value={d.userId || d.id}>
                      {d.name || `${d.firstName || ''} ${d.lastName || ''}`.trim()} {d.specialization ? `(${d.specialization})` : ''}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-border">
                <button
                  type="button"
                  onClick={() => setTeamSchedule(null)}
                  className="px-3 py-1.5 text-xs border border-border rounded-lg text-text"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={teamSubmitting || !teamUserId}
                  className="px-4 py-1.5 text-xs font-semibold rounded-lg bg-brand text-brand-foreground disabled:opacity-50"
                >
                  {teamSubmitting ? 'Assigning...' : 'Assign Team Member'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
