'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { Droplets, RefreshCw, Activity } from 'lucide-react';
import { Button, Badge, ErrorState, Skeleton } from '@enterprise-hms/ui';
import { dialysisApi } from '@/lib/api';

export default function DialysisPage() {
  const [sessions, setSessions] = useState<any[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadSessions = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await dialysisApi.getSessions(statusFilter ? { status: statusFilter } : undefined);
      setSessions(Array.isArray(res?.data) ? res.data : []);
    } catch (err: any) {
      setError(err?.message || 'Failed to load dialysis sessions');
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    loadSessions();
  }, [loadSessions]);

  const scheduled = sessions.filter((s) => s.status === 'SCHEDULED').length;
  const active = sessions.filter((s) => s.status === 'IN_PROGRESS').length;
  const completed = sessions.filter((s) => s.status === 'COMPLETED').length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-text tracking-tight flex items-center gap-2">
            <Droplets className="w-5 h-5 text-brand" />
            Dialysis Unit Supervision
          </h1>
          <p className="text-xs text-text-muted mt-0.5">
            Monitor scheduled, active, and completed hemodialysis sessions across the hospital.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter dialysis sessions by status"
            className="px-3 py-1.5 border border-border rounded-lg text-xs bg-surface text-text"
          >
            <option value="">All Statuses</option>
            <option value="SCHEDULED">Scheduled</option>
            <option value="IN_PROGRESS">In Progress</option>
            <option value="COMPLETED">Completed</option>
          </select>
          <Button variant="outline" size="sm" onClick={loadSessions} disabled={loading}>
            <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        </div>
      </div>

      {error && <ErrorState title="Dialysis data unavailable" message={error} onRetry={loadSessions} />}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-surface border border-border rounded-xl p-4">
          <div className="text-xs text-text-muted">Scheduled Sessions</div>
          <div className="text-2xl font-bold font-mono text-text mt-1">{scheduled}</div>
        </div>
        <div className="bg-surface border border-border rounded-xl p-4">
          <div className="text-xs text-text-muted">Active Sessions</div>
          <div className="text-2xl font-bold font-mono text-brand mt-1">{active}</div>
        </div>
        <div className="bg-surface border border-border rounded-xl p-4">
          <div className="text-xs text-text-muted">Completed Sessions</div>
          <div className="text-2xl font-bold font-mono text-stable-text mt-1">{completed}</div>
        </div>
      </div>

      <div className="bg-surface border border-border rounded-xl shadow-xs overflow-hidden">
        <div className="p-4 border-b border-border bg-surface-subtle/50 flex items-center justify-between">
          <h2 className="text-sm font-bold text-text flex items-center gap-2">
            <Activity className="w-4 h-4 text-brand" />
            Dialysis Session Registry
          </h2>
          <span className="text-xs text-text-muted">{sessions.length} sessions</span>
        </div>
        {loading ? (
          <div className="p-6 space-y-3">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : sessions.length === 0 ? (
          <div className="p-8 text-center text-xs text-text-muted">
            No dialysis sessions recorded yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-text-muted">
              <thead className="bg-surface-subtle border-b border-border uppercase font-semibold">
                <tr>
                  <th className="px-4 py-3">Session ID</th>
                  <th className="px-4 py-3">Modality / Machine</th>
                  <th className="px-4 py-3">Scheduled</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {sessions.map((s) => (
                  <tr key={s.id} className="hover:bg-surface-subtle/50">
                    <td className="px-4 py-3 font-mono text-text font-semibold">{s.id}</td>
                    <td className="px-4 py-3">{s.dialysisType || s.machineId || 'Hemodialysis'}</td>
                    <td className="px-4 py-3 font-mono text-[11px]">
                      {s.scheduledAt ? new Date(s.scheduledAt).toLocaleString() : '—'}
                    </td>
                    <td className="px-4 py-3">
                      <Badge
                        variant={
                          s.status === 'COMPLETED' ? 'stable' : s.status === 'IN_PROGRESS' ? 'info' : 'neutral'
                        }
                        size="sm"
                      >
                        {s.status}
                      </Badge>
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
