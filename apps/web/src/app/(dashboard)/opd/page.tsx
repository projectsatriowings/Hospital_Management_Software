'use client';
import { VitalsWorkflowPanel } from '@/components/vitals/VitalsWorkflowPanel';

import { formatDateTimeIN } from '@/lib/dateFormat';
import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Stethoscope, RefreshCw, ListOrdered, Calendar, ArrowRight, Clock, ChevronDown } from 'lucide-react';
import { Button, Badge, ErrorState, Skeleton } from '@enterprise-hms/ui';
import { opdApi, schedulingApi, invalidateClientGetCache } from '@/lib/api';
import { useUserPermissions } from '@/lib/useUserPermissions';

export default function OpdOverviewPage() {
  const router = useRouter();
  const { can } = useUserPermissions();
  const canConsult = can('opd.consultation.create');

  const [encounters, setEncounters] = useState<any[]>([]);
  const [waitingQueue, setWaitingQueue] = useState<any[]>([]);
  const [startingQueueId, setStartingQueueId] = useState<string | null>(null);
  const [completingEncounterId, setCompletingEncounterId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [queueError, setQueueError] = useState(false);

  const hasLoadedOnceRef = React.useRef(false);
  const loadEncounters = useCallback(async (silent = false) => {
    try {
      if (!silent && !hasLoadedOnceRef.current) setLoading(true);
      setError(null);
      setQueueError(false);
      const [encRes, queueRes] = await Promise.all([
        opdApi.getEncounters(statusFilter ? { status: statusFilter } : undefined),
        schedulingApi.getQueue().catch(() => {
          setQueueError(true);
          return { data: [] };
        }),
      ]);
      hasLoadedOnceRef.current = true;
      setEncounters(Array.isArray(encRes?.data) ? encRes.data : []);
      const qList = Array.isArray(queueRes?.data) ? queueRes.data : [];
      setWaitingQueue(qList.filter((q: any) => q.status === 'WAITING' || q.status === 'CALLED'));
    } catch (err: any) {
      if (!silent) setError(err?.message || 'Failed to load OPD consultations');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    void loadEncounters();
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void loadEncounters(true);
      }
    }, 15000);
    const onFocus = () => void loadEncounters(true);
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
    };
  }, [loadEncounters]);

  const handleStartConsult = async (item: any) => {
    if (startingQueueId) return;
    setError(null);
    try {
      setStartingQueueId(item.id);
      const existingOpen = encounters.find(
        (e: any) =>
          (e.status === 'IN_PROGRESS' || e.status === 'OPEN') &&
          ((item.appointmentId && e.appointmentId === item.appointmentId) ||
            (!item.appointmentId && e.patientId === item.patientId))
      );
      if (existingOpen?.id) {
        if (item.status !== 'IN_CONSULTATION') {
          await schedulingApi.updateQueueStatus(item.id, 'IN_CONSULTATION').catch(() => {});
        }
        router.push(`/opd/consultation/${existingOpen.id}`);
        return;
      }
      const res = await opdApi.startEncounter({
        patientId: item.patientId,
        doctorId: item.doctorId,
        branchId: item.branchId,
        departmentId: item.departmentId,
        appointmentId: item.appointmentId,
        type: 'OPD',
      });
      if (item.status !== 'IN_CONSULTATION') {
        await schedulingApi.updateQueueStatus(item.id, 'IN_CONSULTATION').catch(() => {});
      }
      if (res.data?.id) {
        router.push(`/opd/consultation/${res.data.id}`);
        return;
      }
      await loadEncounters();
    } catch (err: any) {
      setError(err?.message || 'Failed to start consultation');
    } finally {
      setStartingQueueId(null);
    }
  };

  const handleCompleteEncounter = async (encId: string) => {
    if (completingEncounterId) return;
    setError(null);
    setNotice(null);
    try {
      setCompletingEncounterId(encId);
      await opdApi.closeEncounter(encId);
      setNotice('Consultation marked completed.');
      invalidateClientGetCache('/opd');
      invalidateClientGetCache('/scheduling');
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('hms:refresh-badges'));
      await loadEncounters(true);
    } catch (err: any) {
      setError(err?.message || 'Failed to complete consultation');
    } finally {
      setCompletingEncounterId(null);
    }
  };

  const inProgress = encounters.filter((e) => e.status === 'IN_PROGRESS' || e.status === 'OPEN').length;
  const completed = encounters.filter((e) => e.status === 'COMPLETED').length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-xl font-bold text-text tracking-tight flex items-center gap-2">
            <Stethoscope className="w-5 h-5 text-brand shrink-0" />
            OPD Supervisory Overview
          </h1>
          <p className="text-xs text-text-muted mt-0.5">
            Monitor checked-in waiting patients, active consultations, and completed visits.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="relative inline-flex items-center">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter OPD encounters by status"
              className="h-8 pl-3 pr-8 border border-border rounded-md text-xs font-medium bg-surface text-text cursor-pointer focus:outline-none focus:ring-2 focus:ring-ring focus:border-brand"
            >
              <option value="">All Statuses</option>
              <option value="OPEN">Open</option>
              <option value="IN_PROGRESS">In Progress</option>
              <option value="COMPLETED">Completed</option>
            </select>
            <ChevronDown className="w-3.5 h-3.5 text-text-muted pointer-events-none absolute right-2.5" aria-hidden="true" />
          </div>
          <Button variant="outline" size="sm" onClick={() => void loadEncounters()} disabled={loading} className="h-8 whitespace-nowrap">
            <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
          <Link href="/queue" className="shrink-0">
            <Button variant="outline" size="sm" className="h-8 whitespace-nowrap">
              <ListOrdered className="w-3.5 h-3.5 shrink-0" />
              Queue Board
            </Button>
          </Link>
          <Link href="/appointments" className="shrink-0">
            <Button variant="primary" size="sm" className="h-8 whitespace-nowrap">
              <Calendar className="w-3.5 h-3.5 shrink-0" />
              Appointments
            </Button>
          </Link>
        </div>
      </div>

      {error && <ErrorState title="OPD overview unavailable" message={error} onRetry={loadEncounters} />}

      {notice && (
        <div role="status" className="p-3 rounded-xl bg-stable-bg border border-stable-border text-stable-text text-xs font-medium flex items-center justify-between">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="underline text-[11px]">Dismiss</button>
        </div>
      )}

      {!(error && encounters.length === 0) && (
      <>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <div className="bg-surface border border-border rounded-xl p-4">
          <div className="text-xs text-text-muted">Checked-In / Waiting</div>
          {loading ? (
            <Skeleton className="h-8 w-14 mt-1.5" />
          ) : queueError ? (
            <div className="text-2xl font-bold font-mono text-text-muted mt-1" title="Queue failed to load">—</div>
          ) : (
            <div className="text-2xl font-bold font-mono text-warning-text mt-1">{waitingQueue.length}</div>
          )}
        </div>
        <div className="bg-surface border border-border rounded-xl p-4">
          <div className="text-xs text-text-muted">Total Encounters</div>
          {loading ? (
            <Skeleton className="h-8 w-14 mt-1.5" />
          ) : (
            <div className="text-2xl font-bold font-mono text-text mt-1">{encounters.length}</div>
          )}
        </div>
        <div className="bg-surface border border-border rounded-xl p-4">
          <div className="text-xs text-text-muted">Active / Pending</div>
          {loading ? (
            <Skeleton className="h-8 w-14 mt-1.5" />
          ) : (
            <div className="text-2xl font-bold font-mono text-brand mt-1">{inProgress}</div>
          )}
        </div>
        <div className="bg-surface border border-border rounded-xl p-4">
          <div className="text-xs text-text-muted">Completed Consultations</div>
          {loading ? (
            <Skeleton className="h-8 w-14 mt-1.5" />
          ) : (
            <div className="text-2xl font-bold font-mono text-stable-text mt-1">{completed}</div>
          )}
        </div>
      </div>

      {waitingQueue.length > 0 && (
        <div className="bg-surface border border-border rounded-xl shadow-xs overflow-hidden">
          <div className="p-4 border-b border-border bg-surface-subtle/50 flex items-center justify-between">
            <h2 className="text-sm font-bold text-text flex items-center gap-2">
              <Clock className="w-4 h-4 text-brand" />
              Checked-In Patients Waiting ({waitingQueue.length})
            </h2>
            <Link href="/queue" className="text-xs font-medium text-brand hover:underline">
              Open Full Queue Board
            </Link>
          </div>
          <div className="divide-y divide-border">
            {waitingQueue.map((item) => (
              <div key={item.id} className="p-4 flex flex-wrap items-center justify-between gap-3 hover:bg-surface-subtle/40 text-xs">
                <div className="flex items-center gap-3">
                  <span className="px-2.5 py-1 rounded-md bg-brand/10 text-brand font-mono font-bold">
                    {item.queueNumber || item.tokenNumber || '—'}
                  </span>
                  <div>
                    <div className="font-semibold text-text">
                      {item.patient ? `${item.patient.firstName} ${item.patient.lastName}` : item.patientId}
                      {item.patient?.mrn ? (
                        <span className="ml-2 font-mono text-[11px] text-text-muted">({item.patient.mrn})</span>
                      ) : null}
                    </div>
                    <div className="text-text-muted">
                      {item.doctor?.user
                        ? `Dr. ${item.doctor.user.firstName} ${item.doctor.user.lastName}`
                        : 'Assigned Doctor'}
                      {item.department?.name ? ` · ${item.department.name}` : ''}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant={item.status === 'CALLED' ? 'info' : 'warning'} size="sm">
                    {String(item.status || '').replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase())}
                  </Badge>
                  {canConsult && (
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={startingQueueId === item.id}
                      onClick={() => handleStartConsult(item)}
                    >
                      <Stethoscope className="w-3.5 h-3.5 mr-1" />
                      {startingQueueId === item.id ? 'Starting...' : 'Start Consult'}
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="bg-surface border border-border rounded-xl shadow-xs overflow-hidden">
        <div className="p-4 border-b border-border bg-surface-subtle/50 flex items-center justify-between">
          <h2 className="text-sm font-bold text-text">OPD Encounters</h2>
          <span className="text-xs text-text-muted">{encounters.length} visits</span>
        </div>
        {loading ? (
          <div className="p-6 space-y-3">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : encounters.length === 0 ? (
          <div className="p-8 text-center text-xs text-text-muted">
            No OPD encounters found for the selected filter.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-text-muted">
              <thead className="bg-surface-subtle border-b border-border uppercase font-semibold">
                <tr>
                  <th className="px-4 py-3">Patient</th>
                  <th className="px-4 py-3">Doctor</th>
                  <th className="px-4 py-3">Department</th>
                  <th className="px-4 py-3">Started</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Consultation</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {encounters.map((enc) => (
                  <tr key={enc.id} className="hover:bg-surface-subtle/50">
                    <td className="px-4 py-3 font-semibold text-text">
                      {enc.patient ? `${enc.patient.firstName} ${enc.patient.lastName}` : enc.patientId}
                    </td>
                    <td className="px-4 py-3">
                      {enc.doctor?.user
                        ? `Dr. ${enc.doctor.user.firstName} ${enc.doctor.user.lastName}`
                        : 'Assigned Doctor'}
                    </td>
                    <td className="px-4 py-3">{enc.department?.name || 'OPD'}</td>
                    <td className="px-4 py-3 font-mono text-[11px]">
                      {formatDateTimeIN(enc.startTime || enc.createdAt)}
                    </td>
                    <td className="px-4 py-3">
                      <Badge
                        variant={enc.status === 'COMPLETED' ? 'stable' : enc.status === 'CANCELLED' ? 'critical' : 'info'}
                        size="sm"
                      >
                        {enc.status}
                      </Badge>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center justify-end gap-2">
                        {canConsult && (enc.status === 'OPEN' || enc.status === 'IN_PROGRESS') && (
                          <button
                            type="button"
                            disabled={completingEncounterId === enc.id}
                            onClick={() => handleCompleteEncounter(enc.id)}
                            className="px-2 py-1 text-[11px] font-semibold rounded bg-stable-bg text-stable-text border border-stable-border hover:opacity-90 disabled:opacity-50"
                          >
                            {completingEncounterId === enc.id ? 'Completing...' : 'Complete'}
                          </button>
                        )}
                        <Link
                          href={`/opd/consultation/${enc.id}`}
                          className="inline-flex items-center gap-1 text-brand hover:underline font-medium"
                        >
                          View <ArrowRight className="w-3 h-3" />
                        </Link>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      </>
      )}
      <div className="mt-6">
        <VitalsWorkflowPanel mode="DOCTOR" />
      </div>
    </div>
  );
}
