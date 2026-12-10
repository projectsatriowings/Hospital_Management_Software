'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { Activity, RefreshCw } from 'lucide-react';
import { Button, Badge, ErrorState, Skeleton } from '@enterprise-hms/ui';
import { physiotherapyApi } from '@/lib/api';

export default function PhysiotherapyPage() {
  const [plans, setPlans] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadPlans = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await physiotherapyApi.getPlans();
      setPlans(Array.isArray(res?.data) ? res.data : []);
    } catch (err: any) {
      setError(err?.message || 'Failed to load physiotherapy plans');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadPlans();
  }, [loadPlans]);

  const activePlans = plans.filter((p) => p.status === 'ACTIVE').length;
  const totalSessions = plans.reduce(
    (sum, p) => sum + (Array.isArray(p.sessions) ? p.sessions.length : 0),
    0
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-text tracking-tight flex items-center gap-2">
            <Activity className="w-5 h-5 text-brand" />
            Physiotherapy &amp; Rehabilitation
          </h1>
          <p className="text-xs text-text-muted mt-0.5">
            Monitor active rehabilitation plans, therapy schedules, and completed session outcomes.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={loadPlans} disabled={loading}>
          <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      {error && <ErrorState title="Physiotherapy data unavailable" message={error} onRetry={loadPlans} />}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-surface border border-border rounded-xl p-4">
          <div className="text-xs text-text-muted">Total Therapy Plans</div>
          <div className="text-2xl font-bold font-mono text-text mt-1">{plans.length}</div>
        </div>
        <div className="bg-surface border border-border rounded-xl p-4">
          <div className="text-xs text-text-muted">Active Plans</div>
          <div className="text-2xl font-bold font-mono text-brand mt-1">{activePlans}</div>
        </div>
        <div className="bg-surface border border-border rounded-xl p-4">
          <div className="text-xs text-text-muted">Completed Therapy Sessions</div>
          <div className="text-2xl font-bold font-mono text-stable-text mt-1">{totalSessions}</div>
        </div>
      </div>

      <div className="bg-surface border border-border rounded-xl shadow-xs overflow-hidden">
        <div className="p-4 border-b border-border bg-surface-subtle/50 flex items-center justify-between">
          <h2 className="text-sm font-bold text-text">Rehabilitation Plans</h2>
          <span className="text-xs text-text-muted">{plans.length} plans</span>
        </div>
        {loading ? (
          <div className="p-6 space-y-3">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : plans.length === 0 ? (
          <div className="p-8 text-center text-xs text-text-muted">
            No physiotherapy treatment plans recorded yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-text-muted">
              <thead className="bg-surface-subtle border-b border-border uppercase font-semibold">
                <tr>
                  <th className="px-4 py-3">Plan ID</th>
                  <th className="px-4 py-3">Diagnosis / Goal</th>
                  <th className="px-4 py-3">Sessions Logged</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {plans.map((p) => (
                  <tr key={p.id} className="hover:bg-surface-subtle/50">
                    <td className="px-4 py-3 font-mono text-text font-semibold">{p.id}</td>
                    <td className="px-4 py-3 text-text">{p.diagnosis || p.treatmentGoal || 'Rehabilitation'}</td>
                    <td className="px-4 py-3 font-mono">
                      {Array.isArray(p.sessions) ? p.sessions.length : 0} / {p.plannedSessions || '—'}
                    </td>
                    <td className="px-4 py-3">
                      <Badge variant={p.status === 'COMPLETED' ? 'stable' : 'info'} size="sm">
                        {p.status}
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
