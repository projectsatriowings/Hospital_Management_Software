'use client';
import { VitalsWorkflowPanel } from '@/components/vitals/VitalsWorkflowPanel';

import { formatTimeIN } from '@/lib/dateFormat';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Button,
  Badge,
  DateInput,
  Input,
  Select,
  TableSkeletonRows,
  ErrorState,
  EmptyState,
  ToastContainer,
} from '@enterprise-hms/ui';
import type { ToastMessage, ToastVariant } from '@enterprise-hms/ui';
import {
  Clock,
  Volume2,
  Stethoscope,
  CheckCircle2,
  UserX,
  RotateCcw,
  Users,
  Monitor,
  XCircle,
  AlertTriangle,
  Undo2,
} from 'lucide-react';
import { schedulingApi, opdApi, authApi, invalidateClientGetCache } from '@/lib/api';

function hasPerm(perms: string[], roles: string[], target: string): boolean {
  if (
    roles.includes('System Administrator') ||
    roles.includes('Super Admin') ||
    perms.includes('*')
  ) {
    return true;
  }
  if (perms.includes(target)) return true;
  return perms.some((p) => {
    if (p.endsWith('.*')) return target.startsWith(p.slice(0, -1));
    if (p.endsWith('.')) return target.startsWith(p);
    return false;
  });
}

function localDateStr(d = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

function buildFallbackBoard(items: any[]) {
  const calling = items
    .filter((c: any) => c.status === 'CALLED' || c.status === 'IN_CONSULTATION')
    .sort((a: any, b: any) => {
      const aTime = a.calledTime ? new Date(a.calledTime).getTime() : a.consultStartTime ? new Date(a.consultStartTime).getTime() : 0;
      const bTime = b.calledTime ? new Date(b.calledTime).getTime() : b.consultStartTime ? new Date(b.consultStartTime).getTime() : 0;
      return bTime - aTime;
    })
    .slice(0, 5);
  const waiting = items.filter((w: any) => w.status === 'WAITING').slice(0, 10);
  const completed = items.filter((cmp: any) => cmp.status === 'COMPLETED').slice(0, 5);
  return {
    nowCalling: calling.map((c: any) => ({
      token: c.queueNumber,
      patientName: c.patient ? `${c.patient.firstName} ${c.patient.lastName?.slice(0, 1) || ''}.` : 'Patient',
      doctorName: c.doctor?.user ? `Dr. ${c.doctor.user.firstName} ${c.doctor.user.lastName}` : 'Doctor',
      room: c.department?.name || 'OPD',
      status: c.status,
      calledAt: c.calledTime,
    })),
    nextTokens: waiting.map((w: any) => ({ token: w.queueNumber, priority: w.priority })),
    recentlyCompleted: completed.map((cmp: any) => cmp.queueNumber),
  };
}

function formatTime(iso?: string | null): string {
  if (!iso) return '—';
  return formatTimeIN(iso);
}

export default function QueueBoardPage() {
  const router = useRouter();
  const [queueItems, setQueueItems] = useState<any[]>([]);
  const [displayBoard, setDisplayBoard] = useState<any>(null);
  const [doctorsList, setDoctorsList] = useState<Array<{ id: string; name: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Filters
  const [dateFilter, setDateFilter] = useState(() => localDateStr());
  const [statusFilter, setStatusFilter] = useState('');
  const [doctorFilter, setDoctorFilter] = useState('');
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const showToast = useCallback((title: string, description?: string, variant: ToastVariant = 'info') => {
    const id = `toast-${Date.now().toString(36)}-${typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID().slice(0, 6) : '0'}`;
    setToasts((prev) => [...prev, { id, title, description, variant }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  // Permissions & Concurrency Guards
  const [canManageQueue, setCanManageQueue] = useState(true);
  const [canConsult, setCanConsult] = useState(true);
  const [canRecordVitals, setCanRecordVitals] = useState(false);
  // A doctor with a doctor type opens this page on their own patients, without the front-desk tools
  const [isDoctorView, setIsDoctorView] = useState(false);
  const [myDoctorId, setMyDoctorId] = useState('');
  const [viewReady, setViewReady] = useState(false);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    let doctorLogin = false;
    try {
      doctorLogin = Array.isArray(JSON.parse(localStorage.getItem('hms_user') || '{}').doctorAccess);
    } catch {}
    // Everyone else sees the whole queue straight away
    if (!doctorLogin) setViewReady(true);
    setIsDoctorView(doctorLogin);

    const meRequest = authApi
      .getMe()
      .then((res: any) => {
        const perms: string[] = res?.data?.permissions || [];
        const roles: string[] = res?.data?.roles || [];
        setCanManageQueue(hasPerm(perms, roles, 'scheduling.queue.manage'));
        setCanConsult(hasPerm(perms, roles, 'opd.consultation.create'));
        setCanRecordVitals(hasPerm(perms, roles, 'opd.vitals.create'));
        return res?.data;
      })
      .catch(() => null);

    const doctorsRequest = schedulingApi
      .getDoctors()
      .then((res: any) => {
        if (res?.data) setDoctorsList(res.data);
        return res?.data || [];
      })
      .catch(() => []);

    Promise.all([meRequest, doctorsRequest]).then(([me, doctors]: [any, any[]]) => {
      if (me) setIsDoctorView(Array.isArray(me.doctorAccess));
      const mine = Array.isArray(me?.doctorAccess) ? doctors.find((d) => d.userId === me.id) : undefined;
      if (mine) {
        setMyDoctorId(mine.id);
        setDoctorFilter(mine.id);
      }
      setViewReady(true);
    });
  }, []);

  const loadQueue = useCallback(async (silent = false) => {
    const seq = ++requestSeqRef.current;
    try {
      if (!silent) setLoading(true);
      setError(null);
      const qRes = await schedulingApi.getQueue({
        date: dateFilter || undefined,
        status: statusFilter || undefined,
        doctorId: doctorFilter || undefined,
      });
      if (seq !== requestSeqRef.current) return;
      const items = qRes.data || [];
      setQueueItems(items);
      setDisplayBoard((qRes as any).displayBoard || buildFallbackBoard(items));
    } catch (err: any) {
      if (seq !== requestSeqRef.current) return;
      const msg = err?.message || 'Failed to load OPD queue data';
      setError(msg);
      showToast('Queue sync failed', msg, 'error');
    } finally {
      if (seq === requestSeqRef.current && !silent) {
        setLoading(false);
      }
    }
  }, [dateFilter, statusFilter, doctorFilter, showToast]);

  useEffect(() => {
    if (!viewReady) return;
    loadQueue();
    const interval = setInterval(() => document.visibilityState === 'visible' && loadQueue(true), 15000);
    return () => clearInterval(interval);
  }, [loadQueue, viewReady]);

  const handleUpdateStatus = async (id: string, status: string) => {
    if (updatingId) return;
    setFeedback(null);
    try {
      setUpdatingId(id);
      const res = await schedulingApi.updateQueueStatus(id, status);
      const updatedItem = res?.data;
      setQueueItems((prev) => {
        const nextItems = prev.map((q) =>
          q.id === id
            ? {
                ...q,
                ...(updatedItem || {}),
                status,
              }
            : q
        );
        setDisplayBoard(buildFallbackBoard(nextItems));
        return nextItems;
      });
      setUpdatingId(null);
      const statusLabel = status.replace('_', ' ');
      setFeedback({ type: 'success', message: `Queue token updated to ${statusLabel}.` });
      showToast('Queue updated', `Queue token updated to ${statusLabel}.`, 'success');
      invalidateClientGetCache('/scheduling');
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('hms:refresh-badges'));
      void loadQueue(true);
    } catch (err: any) {
      setFeedback({ type: 'error', message: `Status update failed: ${err.message}` });
      showToast('Queue update failed', err?.message || 'Please retry.', 'error');
    } finally {
      setUpdatingId(null);
    }
  };

  // Start Consult: mark IN_CONSULTATION, open/create the encounter, go to consult screen
  const startConsultForItem = async (item: any) => {
    if (item.status !== 'IN_CONSULTATION') {
      await schedulingApi.updateQueueStatus(item.id, 'IN_CONSULTATION');
    }
    const res = await opdApi.startEncounter({
      patientId: item.patientId,
      doctorId: item.doctorId,
      branchId: item.branchId,
      departmentId: item.departmentId,
      appointmentId: item.appointmentId || undefined,
      type: 'OPD',
    });
    const encId = res?.data?.id || (res as any)?.data?.encounter?.id;
    if (encId) {
      router.push(`/opd/consultation/${encId}`);
      return;
    }
    await loadQueue();
  };

  const handleStartConsult = async (item: any) => {
    if (updatingId) return;
    setFeedback(null);
    try {
      setUpdatingId(item.id);
      await startConsultForItem(item);
    } catch (err: any) {
      setFeedback({ type: 'error', message: `Start consultation failed: ${err.message}` });
      await loadQueue();
    } finally {
      setUpdatingId(null);
    }
  };

  // Nurse / triage vitals entry: open or create the encounter without moving the queue status to IN_CONSULTATION
  const handleRecordVitals = async (item: any) => {
    if (updatingId) return;
    setFeedback(null);
    try {
      setUpdatingId(item.id);
      const res = await opdApi.getEncounters({ patientId: item.patientId });
      const encounters: any[] = res.data || [];
      const open = encounters.find(
        (e) =>
          (item.appointmentId ? e.appointmentId === item.appointmentId : true) &&
          e.status !== 'COMPLETED' &&
          e.status !== 'CANCELLED' &&
          e.status !== 'CLOSED'
      ) || encounters.find((e) => e.status !== 'COMPLETED' && e.status !== 'CANCELLED' && e.status !== 'CLOSED');

      if (open?.id) {
        router.push(`/opd/consultation/${open.id}`);
        return;
      }
      const created = await opdApi.startEncounter({
        patientId: item.patientId,
        doctorId: item.doctorId,
        branchId: item.branchId,
        departmentId: item.departmentId,
        appointmentId: item.appointmentId,
        type: 'OPD',
        triageOnly: true,
      });
      if (created?.data?.id) {
        router.push(`/opd/consultation/${created.data.id}`);
      } else {
        throw new Error('Could not open encounter for vitals entry');
      }
    } catch (err: any) {
      setFeedback({ type: 'error', message: `Open vitals failed: ${err.message}` });
    } finally {
      setUpdatingId(null);
    }
  };

  // Re-open the consultation screen for a token already IN_CONSULTATION
  const handleOpenConsultation = async (item: any) => {
    if (updatingId) return;
    setFeedback(null);
    try {
      setUpdatingId(item.id);
      const res = await opdApi.getEncounters({ patientId: item.patientId });
      const encounters: any[] = res.data || [];
      const open = encounters.find(
        (e) =>
          (item.appointmentId ? e.appointmentId === item.appointmentId : true) &&
          e.status !== 'COMPLETED' &&
          e.status !== 'CANCELLED' &&
          e.status !== 'CLOSED'
      ) || encounters.find((e) => e.status !== 'COMPLETED' && e.status !== 'CANCELLED' && e.status !== 'CLOSED');

      if (open?.id) {
        router.push(`/opd/consultation/${open.id}`);
        return;
      }
      await startConsultForItem(item);
    } catch (err: any) {
      setFeedback({ type: 'error', message: `Open consultation failed: ${err.message}` });
    } finally {
      setUpdatingId(null);
    }
  };

  // Every row is the doctor's own patient, so the doctor column would only repeat their name
  const showDoctorColumn = !(isDoctorView && myDoctorId && doctorFilter === myDoctorId);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-text">
            {isDoctorView ? 'My Queue' : <>OPD Queue &amp; Token Board</>}
          </h1>
          <p className="text-sm text-text-muted mt-1">
            {isDoctorView
              ? 'Your checked-in patients. Call the next one, or start the consultation.'
              : 'Real-time outpatient consultation token calling and waiting room display monitor.'}
          </p>
          {!isDoctorView && (
            <div className="mt-2 inline-flex flex-wrap items-center gap-2 px-2.5 py-1 rounded-md bg-surface-subtle border border-border text-xs text-text-muted">
              <span className="font-semibold text-text">Workflow:</span>
              <span>Check-in creates a token</span>
              <span>&rarr;</span>
              <span className="text-info font-medium">Call</span>
              <span>&rarr;</span>
              <span className="text-brand font-medium">Start Consultation</span>
              <span>&rarr;</span>
              <span className="text-stable font-medium">Complete</span>
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => loadQueue()} isLoading={loading}>
            <RotateCcw className="w-3.5 h-3.5 mr-1" />
            Refresh Queue
          </Button>
          {isDoctorView ? (
            <Link href="/opd">
              <Button variant="outline" size="sm">
                <Stethoscope className="w-3.5 h-3.5 mr-1" />
                All Consultations
              </Button>
            </Link>
          ) : (
            <>
              <Link href="/queue/display" target="_blank" rel="noopener noreferrer">
                <Button variant="outline" size="sm">
                  <Monitor className="w-3.5 h-3.5 mr-1" />
                  TV Display
                </Button>
              </Link>
              <Link href="/appointments">
                <Button variant="primary" size="sm">
                  <Users className="w-4 h-4 mr-1.5" />
                  Check In Next Patient
                </Button>
              </Link>
            </>
          )}
        </div>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`flex items-center justify-between gap-3 px-4 py-3 rounded-xl border text-sm ${
            feedback.type === 'success'
              ? 'bg-stable-bg border-stable-border text-stable-text'
              : 'bg-critical-bg border-critical-border text-critical-text'
          }`}
        >
          <div className="flex items-center gap-2">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span>{feedback.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-xs font-medium underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Large Live Display Board Banner */}
      {!error && !isDoctorView && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 p-6 bg-surface text-brand-foreground rounded-2xl shadow-lg border border-border space-y-4">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div className="flex items-center gap-2">
                <Volume2 className="w-5 h-5 text-info animate-pulse" />
                <span className="text-xs uppercase tracking-wider font-semibold text-info">
                  Live Consultation Station
                </span>
              </div>
              {!loading && (
                <span className="text-xs font-mono text-text-muted">Auto-sync active</span>
              )}
            </div>

            {loading && !displayBoard ? (
              <div className="py-8 text-center text-text-muted text-sm">
                Loading live consultation board...
              </div>
            ) : displayBoard?.nowCalling?.length === 0 ? (
              <div className="py-8 text-center text-text-muted text-sm">
                No patient currently being called to a consultation room.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {displayBoard?.nowCalling?.map((item: any, idx: number) => (
                  <div
                    key={idx}
                    className="p-4 bg-surface-raised/80 border border-border rounded-xl space-y-2"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-3xl font-extrabold text-info tabular-nums">
                        {item.token}
                      </span>
                      <Badge variant={item.status === 'IN_CONSULTATION' ? 'warning' : 'stable'}>
                        {item.status.replace('_', ' ')}
                      </Badge>
                    </div>
                    <div>
                      <h3 className="font-bold text-text text-base">{item.patientName}</h3>
                      <p className="text-xs text-text-muted">
                        {item.doctorName} • {item.room}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="p-6 bg-surface border border-border rounded-2xl shadow-sm space-y-4">
            <h3 className="font-semibold text-sm text-text border-b border-border pb-2">
              Up Next in Queue
            </h3>
            {displayBoard?.nextTokens?.length === 0 ? (
              <p className="text-xs text-text-muted py-4 text-center">No waiting tokens.</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {displayBoard?.nextTokens?.map((w: any, idx: number) => (
                  <div
                    key={idx}
                    className="px-3 py-1.5 bg-surface-subtle border border-border rounded-lg text-xs font-mono font-bold text-text tabular-nums"
                  >
                    {w.token}
                  </div>
                ))}
              </div>
            )}

            <h3 className="font-semibold text-sm text-text border-b border-border pb-2 pt-2">
              Recently Completed
            </h3>
            {displayBoard?.recentlyCompleted?.length === 0 ? (
              <p className="text-xs text-text-muted py-2">No completed tokens today.</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {displayBoard?.recentlyCompleted?.map((token: string, idx: number) => (
                  <span
                    key={idx}
                    className="px-2 py-1 bg-stable-bg text-stable-text border border-stable-border rounded text-xs font-mono tabular-nums"
                  >
                    {token}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Filter Bar */}
      <div className="p-4 bg-surface border border-border rounded-xl shadow-sm grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
        <DateInput
          label="Queue Date"
          value={dateFilter}
          onChange={(e) => setDateFilter(e.target.value)}
        />
        <Select
          label="Status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          options={[
            { value: '', label: 'All Statuses' },
            { value: 'WAITING', label: 'Waiting' },
            { value: 'CALLED', label: 'Called' },
            { value: 'SKIPPED', label: 'Skipped' },
            { value: 'IN_CONSULTATION', label: 'In Consultation' },
            { value: 'COMPLETED', label: 'Completed' },
            { value: 'CANCELLED', label: 'Cancelled' },
            { value: 'NO_SHOW', label: 'No Show' },
          ]}
        />
        <Select
          label="Doctor"
          value={doctorFilter}
          onChange={(e) => setDoctorFilter(e.target.value)}
          options={[
            { value: '', label: 'All Doctors' },
            ...doctorsList.map((d) => ({ value: d.id, label: d.name })),
          ]}
        />
        <div>
          {(statusFilter || doctorFilter !== myDoctorId) && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setStatusFilter('');
                setDoctorFilter(myDoctorId);
              }}
            >
              Clear Filters
            </Button>
          )}
        </div>
      </div>

      {/* Operator Queue Control Table */}
      <div className="bg-surface rounded-xl border border-border shadow-sm p-5 space-y-4">
        <h3 className="font-bold text-text text-base">{isDoctorView ? 'Patients' : 'Queue Operator Management Table'}</h3>

        {loading && queueItems.length === 0 ? (
          <TableSkeletonRows rows={4} cols={7} />
        ) : error ? (
          <ErrorState title="Failed to Load Queue" message={error} onRetry={loadQueue} />
        ) : queueItems.length === 0 ? (
          <EmptyState
            icon={<Clock className="w-8 h-8 text-text-muted" />}
            title="Queue Empty"
            description="Patients checked in for OPD appointments will appear here with token numbers."
            actionLabel="View Appointments"
            onAction={() => router.push('/appointments')}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm text-text-muted">
              <thead className="bg-surface-subtle border-b border-border text-text-muted uppercase text-xs font-semibold">
                <tr>
                  <th className="px-4 py-3">Token</th>
                  <th className="px-4 py-3">Patient</th>
                  {showDoctorColumn && <th className="px-4 py-3">Doctor &amp; Dept</th>}
                  <th className="px-4 py-3">Timestamps</th>
                  <th className="px-4 py-3">Priority</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {queueItems.map((item: any) => {
                  const isRowBusy = updatingId === item.id;
                  const anyBusy = updatingId !== null;
                  return (
                    <tr key={item.id} className="hover:bg-surface-subtle/50 transition-colors">
                      <td className="px-4 py-3 font-mono font-bold text-info-text tabular-nums">
                        <div>{item.queueNumber}</div>
                        {item.appointmentId && (
                          <div className="text-[10px] font-sans font-normal text-text-muted">
                            Appt linked
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <Link
                          href={`/patients/${item.patientId}`}
                          className="font-medium text-text hover:text-info-text hover:underline"
                        >
                          {item.patient?.firstName} {item.patient?.lastName}
                        </Link>
                        <p className="text-xs text-text-muted font-mono">{item.patient?.mrn}</p>
                      </td>
                      {showDoctorColumn && (
                        <td className="px-4 py-3">
                          <div className="text-text">
                            Dr. {item.doctor?.user?.firstName} {item.doctor?.user?.lastName}
                          </div>
                          <div className="text-xs text-text-muted">
                            {item.department?.name || 'OPD'}
                          </div>
                        </td>
                      )}
                      <td className="px-4 py-3 text-[11px] tabular-nums text-text-muted space-y-0.5">
                        <div>In: {formatTime(item.checkInTime)}</div>
                        {item.calledTime && <div>Called: {formatTime(item.calledTime)}</div>}
                        {item.consultStartTime && (
                          <div>Start: {formatTime(item.consultStartTime)}</div>
                        )}
                        {item.consultEndTime && <div>End: {formatTime(item.consultEndTime)}</div>}
                      </td>
                      <td className="px-4 py-3">
                        <Badge variant={item.priority === 'EMERGENCY' ? 'critical' : 'neutral'}>
                          {item.priority}
                        </Badge>
                      </td>
                      <td className="px-4 py-3">
                        <Badge
                          variant={
                            item.status === 'COMPLETED'
                              ? 'stable'
                              : item.status === 'IN_CONSULTATION'
                              ? 'warning'
                              : item.status === 'CALLED'
                              ? 'info'
                              : item.status === 'NO_SHOW' || item.status === 'CANCELLED'
                              ? 'critical'
                              : 'neutral'
                          }
                        >
                          {item.status.replace('_', ' ')}
                        </Badge>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          {item.status === 'WAITING' && (
                            <>
                              {canManageQueue && (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  isLoading={isRowBusy}
                                  disabled={anyBusy}
                                  onClick={() => handleUpdateStatus(item.id, 'CALLED')}
                                >
                                  <Volume2 className="w-3.5 h-3.5 mr-1 text-info" />
                                  Call
                                </Button>
                              )}
                              {canConsult && (
                                <Button
                                  variant="primary"
                                  size="sm"
                                  isLoading={isRowBusy}
                                  disabled={anyBusy}
                                  onClick={() => handleStartConsult(item)}
                                >
                                  <Stethoscope className="w-3.5 h-3.5 mr-1" />
                                  Start Consult
                                </Button>
                              )}
                              {!canConsult && canRecordVitals && (
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  isLoading={isRowBusy}
                                  disabled={anyBusy}
                                  onClick={() => handleRecordVitals(item)}
                                >
                                  <Stethoscope className="w-3.5 h-3.5 mr-1" />
                                  Record Vitals
                                </Button>
                              )}
                              {canManageQueue && (
                                <>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    title="Skip Token"
                                    disabled={anyBusy}
                                    onClick={() => handleUpdateStatus(item.id, 'SKIPPED')}
                                  >
                                    Skip
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    title="Cancel Token"
                                    disabled={anyBusy}
                                    onClick={() => handleUpdateStatus(item.id, 'CANCELLED')}
                                  >
                                    <XCircle className="w-3.5 h-3.5" />
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    title="Mark No Show"
                                    disabled={anyBusy}
                                    onClick={() => handleUpdateStatus(item.id, 'NO_SHOW')}
                                    className="text-critical hover:text-critical-text hover:bg-critical-bg"
                                  >
                                    <UserX className="w-3.5 h-3.5" />
                                  </Button>
                                </>
                              )}
                            </>
                          )}

                          {!canManageQueue && !canConsult && canRecordVitals && (item.status === 'WAITING' || item.status === 'CALLED') && (
                            <Button
                              variant="secondary"
                              size="sm"
                              isLoading={isRowBusy}
                              disabled={anyBusy}
                              onClick={() => handleRecordVitals(item)}
                            >
                              <Stethoscope className="w-3.5 h-3.5 mr-1" />
                              Record Vitals
                            </Button>
                          )}

                          {canManageQueue && item.status === 'SKIPPED' && (
                            <>
                              <Button
                                variant="outline"
                                size="sm"
                                isLoading={isRowBusy}
                                disabled={anyBusy}
                                onClick={() => handleUpdateStatus(item.id, 'CALLED')}
                              >
                                <Volume2 className="w-3.5 h-3.5 mr-1 text-info" />
                                Recall
                              </Button>
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={anyBusy}
                                onClick={() => handleUpdateStatus(item.id, 'WAITING')}
                              >
                                <Undo2 className="w-3.5 h-3.5 mr-1" />
                                Waiting
                              </Button>
                            </>
                          )}

                          {canManageQueue && item.status === 'CALLED' && (
                            <>
                              {canConsult && (
                                <Button
                                  variant="primary"
                                  size="sm"
                                  isLoading={isRowBusy}
                                  disabled={anyBusy}
                                  onClick={() => handleStartConsult(item)}
                                >
                                  <Stethoscope className="w-3.5 h-3.5 mr-1" />
                                  Start Consult
                                </Button>
                              )}
                              {!canConsult && canRecordVitals && (
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  isLoading={isRowBusy}
                                  disabled={anyBusy}
                                  onClick={() => handleRecordVitals(item)}
                                >
                                  <Stethoscope className="w-3.5 h-3.5 mr-1" />
                                  Record Vitals
                                </Button>
                              )}
                              <Button
                                variant="outline"
                                size="sm"
                                title="Recall Patient"
                                disabled={anyBusy}
                                onClick={() => handleUpdateStatus(item.id, 'CALLED')}
                              >
                                <Volume2 className="w-3.5 h-3.5 mr-1 text-info" />
                                Recall
                              </Button>
                              <Button
                                variant="outline"
                                size="sm"
                                title="Return to Waiting"
                                disabled={anyBusy}
                                onClick={() => handleUpdateStatus(item.id, 'WAITING')}
                              >
                                <Undo2 className="w-3.5 h-3.5 mr-1" />
                                Waiting
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                title="Skip Token"
                                disabled={anyBusy}
                                onClick={() => handleUpdateStatus(item.id, 'SKIPPED')}
                              >
                                Skip
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                title="Cancel Token"
                                disabled={anyBusy}
                                onClick={() => handleUpdateStatus(item.id, 'CANCELLED')}
                              >
                                <XCircle className="w-3.5 h-3.5" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                title="Mark No Show"
                                disabled={anyBusy}
                                onClick={() => handleUpdateStatus(item.id, 'NO_SHOW')}
                                className="text-critical hover:text-critical-text hover:bg-critical-bg"
                              >
                                <UserX className="w-3.5 h-3.5" />
                              </Button>
                            </>
                          )}

                          {item.status === 'IN_CONSULTATION' && (
                            <>
                              <Button
                                variant="primary"
                                size="sm"
                                isLoading={isRowBusy}
                                disabled={anyBusy}
                                onClick={() => handleOpenConsultation(item)}
                              >
                                <Stethoscope className="w-3.5 h-3.5 mr-1" />
                                {!canConsult && canRecordVitals ? 'Record Vitals' : 'Open Consultation'}
                              </Button>
                              {canManageQueue && (
                                <>
                                  <Button
                                    variant="secondary"
                                    size="sm"
                                    disabled={anyBusy}
                                    onClick={() => handleUpdateStatus(item.id, 'COMPLETED')}
                                  >
                                    <CheckCircle2 className="w-3.5 h-3.5 mr-1 text-stable" />
                                    Complete
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    title="Cancel Token"
                                    disabled={anyBusy}
                                    onClick={() => handleUpdateStatus(item.id, 'CANCELLED')}
                                  >
                                    <XCircle className="w-3.5 h-3.5" />
                                  </Button>
                                </>
                              )}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {toasts.length > 0 && (
        <ToastContainer
          toasts={toasts}
          onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
        />
      )}
      {canRecordVitals && (
        <div className="mt-6">
          <VitalsWorkflowPanel mode={isDoctorView ? 'DOCTOR' : 'NURSE'} />
        </div>
      )}
    </div>
  );
}
