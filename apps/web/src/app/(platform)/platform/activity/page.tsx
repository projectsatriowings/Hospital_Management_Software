'use client';

import { formatDateTimeIN } from '@/lib/dateFormat';
import React, { useState, useEffect, useCallback } from 'react';
import { Activity, RefreshCw, ChevronDown } from 'lucide-react';
import { Button, Badge, ErrorState } from '@enterprise-hms/ui';
import { platformAdminApi } from '@/lib/api';

function formatActivityDetails(log: any): string {
  const after = log?.after;
  if (!after || typeof after !== 'object') return '—';
  const hiddenKeys = new Set(['tenantId', 'hospitalId', 'branchId', 'userId', 'adminUserId', 'roleId', 'subscriptionId', 'id']);
  const parts: string[] = [];
  for (const [k, v] of Object.entries(after)) {
    if (hiddenKeys.has(k) || v === null || v === undefined || v === '') continue;
    if (typeof v === 'object') continue;
    const label = k.replace(/([A-Z])/g, ' $1').replace(/^./, (s) => s.toUpperCase());
    parts.push(`${label}: ${String(v)}`);
  }
  return parts.length > 0 ? parts.join(' • ') : 'Action recorded';
}

export default function PlatformActivityPage() {
  const [logs, setLogs] = useState<any[]>([]);
  const [meta, setMeta] = useState({ page: 1, totalPages: 1, total: 0 });
  const [page, setPage] = useState(1);
  const [actionFilter, setActionFilter] = useState('');
  const [entityFilter, setEntityFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const reqSeqRef = React.useRef(0);
  const abortRef = React.useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++reqSeqRef.current;
    try {
      setLoading(true);
      setError(null);
      const res = await platformAdminApi.getActivity(
        {
          page,
          limit: 30,
          action: actionFilter.trim() || undefined,
          entity: entityFilter || undefined,
        },
        controller.signal
      );
      if (seq !== reqSeqRef.current) return;
      setLogs(res.data || []);
      if (res.meta) setMeta(res.meta);
    } catch (err: any) {
      if (err?.name === 'AbortError' || err?.code === 'REQUEST_ABORTED' || seq !== reqSeqRef.current) return;
      setError(err.message || 'Failed to load platform activity');
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }, [page, actionFilter, entityFilter]);

  useEffect(() => {
    const timer = setTimeout(load, 300);
    return () => {
      clearTimeout(timer);
      abortRef.current?.abort();
    };
  }, [load]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-text">Activity Logs</h1>
          <p className="text-sm text-text-muted mt-0.5">
            Platform-level audit trail for onboarding, module changes, lifecycle transitions, and licensing.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={load} disabled={loading} className="h-8 whitespace-nowrap self-start sm:self-auto">
          <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      {error && <ErrorState title="Activity Error" message={error} onRetry={load} />}

      <div className="flex flex-wrap items-center gap-3">
        <input
          type="text"
          placeholder="Filter by action (e.g. ONBOARD, LICENSE, SUSPENDED)..."
          value={actionFilter}
          onChange={(e) => {
            setPage(1);
            setActionFilter(e.target.value);
          }}
          className="w-full sm:w-80 h-9 px-3 rounded-md border border-border bg-surface text-xs text-text focus:outline-none focus:ring-2 focus:ring-ring focus:border-brand"
        />
        <div className="relative inline-flex items-center">
          <select
            value={entityFilter}
            aria-label="Filter by entity type"
            onChange={(e) => {
              setPage(1);
              setEntityFilter(e.target.value);
            }}
            className="h-9 pl-3 pr-8 rounded-md border border-border bg-surface text-xs font-medium text-text cursor-pointer focus:outline-none focus:ring-2 focus:ring-ring focus:border-brand"
          >
            <option value="">All Types</option>
            <option value="CustomerTenant">Customer / Onboarding / License</option>
            <option value="Branch">Branch</option>
            <option value="Hospital">Hospital</option>
          </select>
          <ChevronDown className="w-3.5 h-3.5 text-text-muted pointer-events-none absolute right-2.5" aria-hidden="true" />
        </div>
        <span className="text-xs text-text-muted">
          {loading ? 'Filtering...' : `${meta.total} matching entries`}
        </span>
      </div>

      <div className="bg-surface border border-border rounded-xl shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-surface-subtle border-b border-border text-text-muted uppercase font-semibold">
            <tr>
              <th className="px-4 py-3">Timestamp</th>
              <th className="px-4 py-3">Action</th>
              <th className="px-4 py-3">Entity</th>
              <th className="px-4 py-3">Actor</th>
              <th className="px-4 py-3">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {loading && logs.length === 0 ? (
              <tr>
                <td colSpan={5} className="p-8 text-center text-text-muted">
                  Loading platform activity logs…
                </td>
              </tr>
            ) : logs.length === 0 ? (
              <tr>
                <td colSpan={5} className="p-8 text-center text-text-muted">
                  No platform activity logs found.
                </td>
              </tr>
            ) : (
              logs.map((l) => (
                <tr key={l.id} className="hover:bg-surface-subtle/50">
                  <td className="px-4 py-3 text-text-muted whitespace-nowrap">
                    {formatDateTimeIN(l.createdAt)}
                  </td>
                  <td className="px-4 py-3">
                    <Badge variant="outline" size="sm" className="font-mono">
                      <Activity className="w-3 h-3 mr-1" />
                      {l.action}
                    </Badge>
                  </td>
                  <td className="px-4 py-3 text-text-muted">
                    <span className="font-medium text-text">{l.entity}</span>
                    {l.after?.organizationName || l.after?.tenantCode || l.after?.email
                      ? ` · ${l.after.organizationName || l.after.tenantCode || l.after.email}`
                      : ''}
                  </td>
                  <td className="px-4 py-3 text-text">{l.user?.email || 'System'}</td>
                  <td className="px-4 py-3 text-xs text-text-muted max-w-md truncate" title={formatActivityDetails(l)}>
                    {formatActivityDetails(l)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
        </div>

        {logs.length > 0 && (
          <div className="p-3 border-t border-border flex items-center justify-between text-xs text-text-muted">
            <span>
              Page {meta.page} of {Math.max(1, meta.totalPages)} ({meta.total} entries)
            </span>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                Previous
              </Button>
              <Button variant="outline" size="sm" disabled={page >= Math.max(1, meta.totalPages)} onClick={() => setPage((p) => p + 1)}>
                Next
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
