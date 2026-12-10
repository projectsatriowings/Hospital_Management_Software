'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { HeartPulse, RefreshCw, AlertTriangle, BedDouble, Activity } from 'lucide-react';
import { Button, Badge, ErrorState, Skeleton } from '@enterprise-hms/ui';
import { icuApi, ipdApi } from '@/lib/api';

export default function IcuPage() {
  const [flowsheets, setFlowsheets] = useState<any[]>([]);
  const [admissions, setAdmissions] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const [flowRes, admRes] = await Promise.all([
        icuApi.getFlowsheets().catch(() => ({ data: [] })),
        ipdApi.getAdmissions({ status: 'ADMITTED' }).catch(() => ({ data: [] })),
      ]);
      setFlowsheets(Array.isArray(flowRes?.data) ? flowRes.data : []);
      setAdmissions(Array.isArray(admRes?.data) ? admRes.data : []);
    } catch (err: any) {
      setError(err?.message || 'Failed to load ICU monitoring data');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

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
          <Link href="/ipd/bed-board">
            <Button variant="primary" size="sm">
              <BedDouble className="w-4 h-4 mr-1.5" />
              Bed Board
            </Button>
          </Link>
        </div>
      </div>

      {error && <ErrorState title="ICU data unavailable" message={error} onRetry={loadData} />}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-surface border border-border rounded-xl p-4">
          <div className="text-xs text-text-muted">Active IPD / ICU Admissions</div>
          <div className="text-2xl font-bold font-mono text-text mt-1">{admissions.length}</div>
        </div>
        <div className="bg-surface border border-border rounded-xl p-4">
          <div className="text-xs text-text-muted">Recorded ICU Flowsheets</div>
          <div className="text-2xl font-bold font-mono text-text mt-1">{flowsheets.length}</div>
        </div>
        <div className="bg-surface border border-border rounded-xl p-4">
          <div className="text-xs text-text-muted flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 text-critical-text" /> Critical Acuity Alarms
          </div>
          <div className="text-2xl font-bold font-mono text-critical-text mt-1">{criticalCount}</div>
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
                  <th className="px-4 py-3">Encounter</th>
                  <th className="px-4 py-3">Acuity Indicator</th>
                  <th className="px-4 py-3">Critical Alarms</th>
                  <th className="px-4 py-3">Fluid Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {flowsheets.map((f) => (
                  <tr key={f.id} className="hover:bg-surface-subtle/50">
                    <td className="px-4 py-3 font-mono text-[11px] text-text">
                      {new Date(f.recordTime || f.createdAt).toLocaleString()}
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px]">{f.encounterId?.slice(0, 8)}...</td>
                    <td className="px-4 py-3">
                      <Badge
                        variant={
                          f.preliminaryAcuityIndicator === 'CRITICAL'
                            ? 'critical'
                            : f.preliminaryAcuityIndicator === 'WARNING'
                            ? 'warning'
                            : 'stable'
                        }
                        size="sm"
                      >
                        {f.preliminaryAcuityIndicator || 'STABLE'}
                      </Badge>
                    </td>
                    <td className="px-4 py-3 text-text">
                      {Array.isArray(f.criticalAlarms) && f.criticalAlarms.length > 0
                        ? f.criticalAlarms.join(', ')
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
