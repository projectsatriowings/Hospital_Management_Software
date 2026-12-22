'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { radiologyApi } from '@/lib/api';
import { formatDateTimeIN } from '@/lib/dateFormat';
import { Badge, Button, Skeleton, TableSkeletonRows } from '@enterprise-hms/ui';

export default function RadiologyDashboard() {
  const [studies, setStudies] = useState<any[]>([]);
  const [stats, setStats] = useState<{
    scheduled: number;
    inProgress: number;
    reported: number;
    verified: number;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    loadDashboard();
  }, []);

  const loadDashboard = async () => {
    try {
      setLoading(true);
      setError(null);
      const [wlRes, statsRes]: any[] = await Promise.all([
        radiologyApi.getWorklist({ limit: 50 }),
        radiologyApi.getStats().catch(() => null),
      ]);
      const list = wlRes?.data?.studies || wlRes?.data || [];
      const arr = Array.isArray(list) ? list : [];
      setStudies(arr);
      if (statsRes?.data) {
        setStats({
          scheduled: Number(statsRes.data.scheduled ?? 0) + Number(statsRes.data.ordered ?? 0),
          inProgress: Number(statsRes.data.inProgress ?? 0),
          reported: Number(statsRes.data.reported ?? 0),
          verified: Number(statsRes.data.verified ?? 0),
        });
      } else {
        setStats({
          scheduled: arr.filter((s: any) => s.status === 'SCHEDULED' || s.status === 'ORDERED').length,
          inProgress: arr.filter((s: any) => s.status === 'IN_PROGRESS' || s.status === 'ARRIVED' || s.status === 'PERFORMED').length,
          reported: arr.filter((s: any) => s.status === 'REPORTED').length,
          verified: arr.filter((s: any) => s.status === 'VERIFIED').length,
        });
      }
    } catch (err: any) {
      setStudies([]);
      setStats(null);
      setError(err?.message || 'Failed to load radiology dashboard.');
    } finally {
      setLoading(false);
    }
  };

  const scheduled = stats?.scheduled ?? 0;
  const inProgress = stats?.inProgress ?? 0;
  const verificationPending = stats?.reported ?? 0;
  const verified = stats?.verified ?? 0;

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-text">Radiology Imaging & Reporting</h1>
          <p className="text-sm text-text-muted mt-1">Imaging study tracking, modality worklist, and radiologist diagnostic reporting</p>
        </div>
        <div className="flex gap-3">
          <Link href="/radiology/worklist">
            <Button variant="outline">Imaging Worklist</Button>
          </Link>
        </div>
      </div>

      {error ? (
        <div
          role="alert"
          className="p-6 bg-critical-bg border border-critical-border text-critical-text rounded-xl flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4"
        >
          <div className="space-y-1">
            <p className="font-semibold text-sm">Unable to load radiology studies</p>
            <p className="text-sm">{error}</p>
          </div>
          <Button variant="outline" size="sm" onClick={loadDashboard}>
            Retry
          </Button>
        </div>
      ) : (
        <>
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="bg-surface p-6 rounded-xl border border-border shadow-sm">
          <p className="text-xs font-semibold text-text-muted uppercase tracking-wider">Scheduled</p>
          {loading ? <Skeleton className="h-9 w-16 mt-2" /> : <p className="text-3xl font-bold text-text mt-2 tabular-nums">{error ? '—' : scheduled}</p>}
          <p className="text-xs text-text-muted mt-1">Pending acquisition</p>
        </div>
        <div className="bg-surface p-6 rounded-xl border border-border shadow-sm">
          <p className="text-xs font-semibold text-text-muted uppercase tracking-wider">In Progress</p>
          {loading ? <Skeleton className="h-9 w-16 mt-2" /> : <p className="text-3xl font-bold text-info mt-2 tabular-nums">{error ? '—' : inProgress}</p>}
          <p className="text-xs text-text-muted mt-1">Modality acquisition</p>
        </div>
        <div className="bg-surface p-6 rounded-xl border border-border shadow-sm">
          <p className="text-xs font-semibold text-text-muted uppercase tracking-wider">Awaiting Verification</p>
          {loading ? <Skeleton className="h-9 w-16 mt-2" /> : <p className="text-3xl font-bold text-warning mt-2 tabular-nums">{error ? '—' : verificationPending}</p>}
          <p className="text-xs text-text-muted mt-1">Report drafted</p>
        </div>
        <div className="bg-surface p-6 rounded-xl border border-border shadow-sm">
          <p className="text-xs font-semibold text-text-muted uppercase tracking-wider">Verified Reports</p>
          {loading ? <Skeleton className="h-9 w-16 mt-2" /> : <p className="text-3xl font-bold text-stable mt-2 tabular-nums">{error ? '—' : verified}</p>}
          <p className="text-xs text-text-muted mt-1">Signed by radiologist</p>
        </div>
      </div>

      <div className="bg-surface rounded-xl border border-border shadow-sm overflow-hidden">
        <div className="p-4 border-b border-border flex justify-between items-center bg-surface-subtle">
          <h2 className="text-base font-semibold text-text">Recent Imaging Studies</h2>
          <Button variant="ghost" size="sm" onClick={loadDashboard}>Refresh</Button>
        </div>
        {loading && studies.length === 0 ? (
          <TableSkeletonRows rows={5} cols={7} />
        ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-text-muted">
            <thead className="bg-surface-subtle border-b border-border text-xs font-semibold uppercase text-text-muted">
              <tr>
                <th className="px-6 py-3">Study / Ordered (IST)</th>
                <th className="px-6 py-3">Patient</th>
                <th className="px-6 py-3">Modality</th>
                <th className="px-6 py-3">Procedure</th>
                <th className="px-6 py-3">Priority</th>
                <th className="px-6 py-3">Status</th>
                <th className="px-6 py-3 text-right">Study / Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {studies.slice(0, 10).map((study) => {
                const patient = study.patient || study.orderItem?.order?.patient;
                const priority = study.priority || study.orderItem?.order?.priority || 'ROUTINE';
                return (
                <tr key={study.id} className="hover:bg-surface-subtle/50">
                  <td className="px-6 py-4">
                    <div className="font-mono font-medium text-text text-xs">{study.studyNumber}</div>
                    <div className="text-xs text-text-muted mt-0.5">
                      {formatDateTimeIN(study.orderedAt || study.createdAt)}
                    </div>
                  </td>
                  <td className="px-6 py-4">
                    <div className="font-medium text-text">
                      {patient ? `${patient.firstName} ${patient.lastName}` : 'Unknown Patient'}
                    </div>
                    <div className="text-xs text-text-muted">
                      MRN: {patient?.mrn || 'N/A'}
                    </div>
                  </td>
                  <td className="px-6 py-4">
                    <span className="font-semibold text-text text-xs bg-surface-subtle px-2.5 py-1 rounded">
                      {study.modality}
                    </span>
                  </td>
                  <td className="px-6 py-4 text-text">
                    {study.orderItem?.testName || `${study.modality} ${study.bodyPart || ''}`.trim() || 'Imaging Procedure'}
                  </td>
                  <td className="px-6 py-4">
                    <Badge variant={priority === 'STAT' ? 'critical' : priority === 'URGENT' ? 'warning' : 'neutral'}>
                      {priority}
                    </Badge>
                  </td>
                  <td className="px-6 py-4">
                    <Badge
                      variant={
                        study.status === 'VERIFIED'
                          ? 'stable'
                          : study.status === 'REPORTED'
                          ? 'warning'
                          : study.status === 'IN_PROGRESS'
                          ? 'info'
                          : 'neutral'
                      }
                    >
                      {study.status}
                    </Badge>
                  </td>
                  <td className="px-6 py-4 text-right">
                    {study.pacsUrl ? (
                      <a
                        href={study.pacsUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-xs font-medium text-info hover:text-info-text underline"
                      >
                        Open PACS Viewer
                      </a>
                    ) : (
                      <Link href="/radiology/worklist" className="text-xs font-medium text-brand hover:underline">
                        Open Worklist
                      </Link>
                    )}
                  </td>
                </tr>
                );
              })}
              {studies.length === 0 && !loading && (
                <tr>
                  <td colSpan={7} className="px-6 py-8 text-center text-text-muted text-sm">
                    No imaging studies found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        )}
      </div>
        </>
      )}
    </div>
  );
}
