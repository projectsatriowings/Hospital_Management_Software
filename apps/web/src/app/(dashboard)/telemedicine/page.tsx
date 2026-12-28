'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import Link from 'next/link';
import {
  Button,
  Badge,
  Skeleton,
  DateInput,
  ErrorState,
  EmptyState,
  Dialog,
} from '@enterprise-hms/ui';
import {
  Video,
  VideoOff,
  PhoneCall,
  PhoneOff,
  Copy,
  Check,
  RotateCcw,
  UserX,
  Stethoscope,
  Clock,
  ChevronDown,
} from 'lucide-react';
import { telemedicineApi, schedulingApi } from '@/lib/api';
import { formatDateTimeIN, formatStatusLabel } from '@/lib/dateFormat';
import { usePermissions } from '@/lib/permissions';
import VideoCall from '@/components/VideoCall';

const STATUS_VARIANT: Record<string, string> = {
  SCHEDULED: 'info',
  WAITING: 'warning',
  IN_PROGRESS: 'stable',
  COMPLETED: 'neutral',
  CANCELLED: 'critical',
  NO_SHOW: 'critical',
};

// Remembers the open call for this tab, so it comes back after a page refresh
const OPEN_CALL_KEY = 'hms_open_video_call';

function formatDateTime(value?: string) {
  return formatDateTimeIN(value, '-');
}

export default function TelemedicinePage() {
  const { can } = usePermissions();
  const canCreate = can('telemedicine.create');
  const canConsult = can('telemedicine.consult');
  const canUpdate = can('telemedicine.update');
  const [sessions, setSessions] = useState<any[]>([]);
  const [appointments, setAppointments] = useState<any[]>([]);
  const [selectedAppointment, setSelectedAppointment] = useState('');
  const [activeSession, setActive] = useState<any>(null);
  const restoredCallRef = useRef(false);
  const setActiveSession = useCallback((session: any) => {
    try {
      if (session) sessionStorage.setItem(OPEN_CALL_KEY, session.id);
      else sessionStorage.removeItem(OPEN_CALL_KEY);
    } catch {
      // Private browsing: the call works, it just does not reopen after a refresh
    }
    setActive(session);
  }, []);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  // A link copied from a local address cannot be opened on the patient's phone
  const [isLocalAddress, setIsLocalAddress] = useState(false);
  const [rescheduleTarget, setRescheduleTarget] = useState<any | null>(null);
  const [rescheduleDate, setRescheduleDate] = useState('');
  const [rescheduleStart, setRescheduleStart] = useState('10:00');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadData = useCallback(async (background = false) => {
    try {
      if (!background) setLoading(true);
      setError(null);
      const [sRes, aRes] = await Promise.all([
        telemedicineApi.listSessions(),
        schedulingApi.getAppointments({ type: 'VIDEO', limit: 30 }).catch(() => ({ data: [] })),
      ]);
      const sessionList = sRes.data || [];
      const existingAppointmentIds = new Set(sessionList.map((s: any) => s.appointmentId).filter(Boolean));
      const eligibleAppointments = (aRes.data || []).filter(
        (a: any) =>
          a.type === 'VIDEO' &&
          !['CANCELLED', 'COMPLETED', 'NO_SHOW', 'REJECTED'].includes(a.status) &&
          !a.telemedicineSession &&
          !existingAppointmentIds.has(a.id)
      );
      setSessions(sessionList);
      if (!restoredCallRef.current) {
        restoredCallRef.current = true;
        let openCallId: string | null = null;
        try {
          openCallId = sessionStorage.getItem(OPEN_CALL_KEY);
        } catch {}
        const openCall = sessionList.find((s: any) => s.id === openCallId && s.status === 'IN_PROGRESS');
        if (openCall) setActive(openCall);
      }
      setAppointments(eligibleAppointments);
    } catch (err: any) {
      if (!background) setError(err.message || 'Failed to load telemedicine sessions');
    } finally {
      if (!background) setLoading(false);
    }
  }, []);

  useEffect(() => {
    setIsLocalAddress(['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname));
    loadData(false);
    const interval = setInterval(() => document.visibilityState === 'visible' && loadData(true), 20000);
    return () => clearInterval(interval);
  }, [loadData]);

  const runAction = async (fn: () => Promise<any>) => {
    try {
      setActionError(null);
      await fn();
      await loadData();
    } catch (err: any) {
      setActionError(err.message || 'Action failed');
    }
  };

  const handleCreate = () => {
    if (!selectedAppointment) {
      setActionError('Please select an appointment first');
      return;
    }
    runAction(async () => {
      await telemedicineApi.createSession({ appointmentId: selectedAppointment });
      setSelectedAppointment('');
    });
  };

  const handleStart = (session: any) =>
    runAction(async () => {
      const res = await telemedicineApi.startSession(session.id);
      setActiveSession(res.data);
    });

  const handleEnd = (session: any) =>
    runAction(async () => {
      await telemedicineApi.endSession(session.id);
      if (activeSession?.id === session.id) setActiveSession(null);
    });

  const [manualCopyUrl, setManualCopyUrl] = useState<string | null>(null);

  const copyPatientLink = async (session: any) => {
    const url = `${window.location.origin}${session.joinPath}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(session.id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      setManualCopyUrl(url);
    }
  };

  if (error && sessions.length === 0) {
    return <ErrorState title="Could not load telemedicine" message={error} onRetry={() => loadData(false)} />;
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-text">Telemedicine</h1>
          <p className="text-sm text-text-muted mt-1">
            Video consultations with patients at home. Prescriptions and notes work
            exactly like a normal OPD visit.
          </p>
          <div className="mt-2 inline-flex items-center gap-2 px-2.5 py-1 rounded-md bg-surface-subtle border border-border text-xs text-text-muted">
            <span className="font-semibold text-text">Workflow:</span>
            <span>Create session</span>
            <span>&rarr;</span>
            <span>Share patient link</span>
            <span>&rarr;</span>
            <span className="text-warning font-medium">Patient consent</span>
            <span>&rarr;</span>
            <span className="text-brand font-medium">Start consult</span>
            <span>&rarr;</span>
            <span className="text-stable font-medium">Prescribe &amp; end</span>
          </div>
        </div>
        <Button variant="outline" size="sm" onClick={() => loadData(false)}>
          <RotateCcw className="w-3.5 h-3.5 mr-1" />
          Refresh
        </Button>
      </div>

      {loading && sessions.length === 0 ? (
        <div className="space-y-4">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-36 w-full" />
        </div>
      ) : (
        <>

      {actionError && (
        <div className="p-3 rounded-xl bg-critical-bg text-critical-text border border-critical-border text-sm">
          {actionError}
        </div>
      )}

      {isLocalAddress && (
        <div className="p-3 rounded-xl bg-warning-bg text-warning-text border border-warning-border text-xs">
          HMS is open on this computer&apos;s own address, so patient links copied here open only on this computer.
          Patients can join from home when HMS is opened on its public https:// address.
        </div>
      )}

      {/* Active video panel */}
      {activeSession && (
        <div className="p-4 bg-surface border border-border rounded-2xl shadow-sm space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Video className="w-5 h-5 text-stable" />
              <span className="font-semibold text-text">
                Live consult — {activeSession.patientName}
              </span>
              <Badge variant="stable">IN PROGRESS</Badge>
            </div>
            <div className="flex items-center gap-2">
              {activeSession.encounterId && (
                <Link href={`/opd/consultation/${activeSession.encounterId}`} target="_blank" title="Opens in a new tab, so the call continues">
                  <Button variant="outline" size="sm">
                    <Stethoscope className="w-3.5 h-3.5 mr-1" />
                    Open Consultation
                  </Button>
                </Link>
              )}
              <Button variant="destructive" size="sm" onClick={() => handleEnd(activeSession)}>
                <PhoneOff className="w-3.5 h-3.5 mr-1" />
                End Consult
              </Button>
            </div>
          </div>
          {activeSession.videoMode === 'EXTERNAL' ? (
            <iframe
              src={activeSession.videoUrl}
              className="w-full h-[480px] rounded-xl border border-border"
              allow="camera; microphone; fullscreen; display-capture"
              title="Telemedicine video consultation"
            />
          ) : (
            <VideoCall
              key={activeSession.id}
              role="doctor"
              otherName={activeSession.patientName || 'the patient'}
              sync={(body, options) => telemedicineApi.syncCall(activeSession.id, body, options)}
              onClosed={() => {
                setActiveSession(null);
                void loadData(true);
              }}
            />
          )}
        </div>
      )}

      {/* Create session */}
      <div className="p-6 bg-surface border border-border rounded-2xl shadow-sm space-y-4">
        <h3 className="font-semibold text-sm text-text border-b border-border pb-2">
          New Video Consultation
        </h3>
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1 flex items-center">
            <select
              className="w-full h-[38px] pl-3 pr-9 rounded-md border border-border bg-surface text-text text-sm cursor-pointer focus:outline-none focus:ring-2 focus:ring-ring focus:border-brand"
              value={selectedAppointment}
              onChange={(e) => setSelectedAppointment(e.target.value)}
            >
              <option value="">
                {appointments.length > 0
                  ? 'Select a scheduled video appointment…'
                  : 'No unlinked video appointments available'}
              </option>
              {appointments.map((a: any) => {
                const pName = a.patientName || (a.patient ? `${a.patient.firstName || ''} ${a.patient.lastName || ''}`.trim() : 'Patient');
                const dName = a.doctorName || (a.doctor?.user ? `${a.doctor.user.firstName || ''} ${a.doctor.user.lastName || ''}`.trim() : 'Doctor');
                return (
                  <option key={a.id} value={a.id}>
                    {pName} — {dName} — {formatDateTime(a.startTime)}
                  </option>
                );
              })}
            </select>
            <ChevronDown className="w-4 h-4 text-text-muted pointer-events-none absolute right-3" aria-hidden="true" />
          </div>
          {canCreate && (
            <Button variant="primary" onClick={handleCreate} disabled={!selectedAppointment} className="whitespace-nowrap shrink-0">
              <Video className="w-4 h-4 shrink-0" />
              Create Session
            </Button>
          )}
        </div>
        {appointments.length === 0 && (
          <p className="text-xs text-warning-text bg-warning-bg border border-warning-border rounded-lg px-3 py-2">
            No unlinked Video Consultation appointments found.{' '}
            <Link href="/appointments" className="font-semibold underline">
              Book a Video Consultation in Appointments &rarr;
            </Link>
          </p>
        )}
        <p className="text-xs text-text-muted">
          After creating, copy the patient link and send it to the patient (WhatsApp /
          SMS). The patient opens the link, gives consent, and joins the video call —
          no login needed.
        </p>
      </div>

      {/* Sessions list */}
      <div className="space-y-4">
        <h3 className="font-semibold text-sm text-text">Consultation Sessions</h3>
        {sessions.length === 0 ? (
          <EmptyState
            title="No telemedicine sessions yet"
            description="Create a session from a scheduled appointment above."
          />
        ) : (
          sessions.map((s: any) => (
            <div
              key={s.id}
              className="p-5 bg-surface border border-border rounded-2xl shadow-sm space-y-3"
            >
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-text">{s.patientName}</span>
                    <Badge variant={(STATUS_VARIANT[s.status] as any) || 'neutral'}>
                      {formatStatusLabel(s.status)}
                    </Badge>
                    {s.consentGiven ? (
                      <Badge variant="stable">Consent given</Badge>
                    ) : (
                      <Badge variant="warning">Consent pending</Badge>
                    )}
                  </div>
                  <p className="text-xs text-text-muted mt-1 flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5" />
                    {formatDateTime(s.appointment?.startTime)} • Dr. {String(s.doctorName || '').replace(/^Dr\.?\s+/i, '')}
                    {s.specialization ? ` (${s.specialization})` : ''}
                    {s.durationSeconds
                      ? ` • Duration: ${Math.round(s.durationSeconds / 60)} min`
                      : ''}
                    {s.joinExpiresAt
                      ? ` • Link ${s.isExpired ? 'Expired' : 'Expires'}: ${formatDateTime(s.joinExpiresAt)}`
                      : ''}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={Boolean(s.isExpired) || ['NO_SHOW', 'COMPLETED', 'CANCELLED'].includes(s.status)}
                    onClick={() => copyPatientLink(s)}
                  >
                    {copiedId === s.id ? (
                      <Check className="w-3.5 h-3.5 mr-1" />
                    ) : (
                      <Copy className="w-3.5 h-3.5 mr-1" />
                    )}
                    {copiedId === s.id ? 'Copied!' : 'Copy Patient Link'}
                  </Button>

                  {canConsult && (s.status === 'SCHEDULED' || s.status === 'WAITING') && (
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={!s.consentGiven}
                      onClick={() => handleStart(s)}
                    >
                      <PhoneCall className="w-3.5 h-3.5 mr-1" />
                      Start Consult
                    </Button>
                  )}

                  {s.status === 'IN_PROGRESS' && (
                    <>
                      {canConsult && (
                        <Button variant="primary" size="sm" onClick={() => setActiveSession(s)}>
                          <Video className="w-3.5 h-3.5 mr-1" />
                          Open Video
                        </Button>
                      )}
                      {s.encounterId && (
                        <Link href={`/opd/consultation/${s.encounterId}`} target="_blank" title="Opens in a new tab, so the call continues">
                          <Button variant="outline" size="sm">
                            <Stethoscope className="w-3.5 h-3.5 mr-1" />
                            Consultation
                          </Button>
                        </Link>
                      )}
                      {canConsult && (
                        <Button variant="destructive" size="sm" onClick={() => handleEnd(s)}>
                          <PhoneOff className="w-3.5 h-3.5 mr-1" />
                          End
                        </Button>
                      )}
                    </>
                  )}

                  {canUpdate && (s.status === 'SCHEDULED' || s.status === 'WAITING') && !s.isExpired && (
                    <>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setRescheduleTarget(s);
                          setRescheduleDate(
                            s.appointment?.appointmentDate
                              ? String(s.appointment.appointmentDate).slice(0, 10)
                              : new Date().toISOString().slice(0, 10)
                          );
                          setRescheduleStart('10:00');
                        }}
                      >
                        <Clock className="w-3.5 h-3.5 mr-1" />
                        Reschedule
                      </Button>
                      {(s.status === 'SCHEDULED' || s.status === 'WAITING') && (
                        <>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => runAction(() => telemedicineApi.markNoShow(s.id))}
                          >
                            <UserX className="w-3.5 h-3.5 mr-1" />
                            No-show
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => runAction(() => telemedicineApi.cancelSession(s.id))}
                          >
                            <VideoOff className="w-3.5 h-3.5 mr-1" />
                            Cancel
                          </Button>
                        </>
                      )}
                    </>
                  )}
                </div>
              </div>
              {!s.consentGiven && (s.status === 'SCHEDULED' || s.status === 'WAITING') && (
                <p className="text-xs text-text-muted">
                  Waiting for the patient to open the link and give consent. The Start
                  button enables automatically after consent.
                </p>
              )}
              {rescheduleTarget?.id === s.id && (
                <div className="pt-3 border-t border-border flex flex-wrap items-end gap-2 text-xs">
                  <div>
                    <label className="block text-text-muted mb-1">New Date</label>
                    <DateInput
                      value={rescheduleDate}
                      onChange={(e) => setRescheduleDate(e.target.value)}
                      className="px-2.5 py-1.5 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-text-muted mb-1">Start Time (IST)</label>
                    <input
                      type="time"
                      value={rescheduleStart}
                      onChange={(e) => setRescheduleStart(e.target.value)}
                      className="px-2.5 py-1.5 rounded border border-border bg-surface text-text"
                    />
                  </div>
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => {
                      if (!/^\d{4}-\d{2}-\d{2}$/.test(rescheduleDate) || !rescheduleStart) {
                        setActionError('Enter a valid reschedule date (dd/mm/yyyy) and start time (IST).');
                        return;
                      }
                      const startIso = `${rescheduleDate}T${rescheduleStart}:00+05:30`;
                      const endMs = new Date(startIso).getTime() + 30 * 60 * 1000;
                      const endIso = new Date(endMs).toISOString();
                      void runAction(async () => {
                        await telemedicineApi.rescheduleSession(s.id, {
                          appointmentDate: `${rescheduleDate}T00:00:00.000Z`,
                          startTime: new Date(startIso).toISOString(),
                          endTime: endIso,
                        });
                        setRescheduleTarget(null);
                      });
                    }}
                  >
                    Confirm Reschedule
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setRescheduleTarget(null)}>
                    Cancel
                  </Button>
                </div>
              )}
            </div>
          ))
        )}
      </div>
        </>
      )}

      <Dialog
        isOpen={Boolean(manualCopyUrl)}
        onClose={() => setManualCopyUrl(null)}
        title="Copy Patient Join Link"
        description="Clipboard access was unavailable. Copy the link below manually."
        maxWidth="md"
      >
        {manualCopyUrl && (
          <div className="space-y-4">
            <input
              type="text"
              readOnly
              value={manualCopyUrl}
              onFocus={(e) => e.currentTarget.select()}
              className="w-full px-3 py-2 border border-border rounded-lg text-xs bg-surface-subtle text-text"
              autoFocus
            />
            <div className="flex justify-end">
              <Button type="button" variant="outline" onClick={() => setManualCopyUrl(null)}>
                Close
              </Button>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
