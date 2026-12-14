'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { Activity, RefreshCw } from 'lucide-react';
import { Button, Badge, ErrorState } from '@enterprise-hms/ui';
import { platformAdminApi } from '@/lib/api';

export default function PlatformActivityPage() {
  const [logs, setLogs] = useState<any[]>([]);
  const [meta, setMeta] = useState({ page: 1, totalPages: 1, total: 0 });
  const [page, setPage] = useState(1);
  const [actionFilter, setActionFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const reqSeqRef = React.useRef(0);

  const load = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    try {
      setLoading(true);
      setError(null);
      const res = await platformAdminApi.getActivity({
        page,
        limit: 30,
        action: actionFilter.trim() || undefined,
      });
      if (seq !== reqSeqRef.current) return;
      setLogs(res.data || []);
      if (res.meta) setMeta(res.meta);
    } catch (err: any) {
      if (seq !== reqSeqRef.current) return;
      setError(err.message || 'Failed to load platform activity');
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }, [page, actionFilter]);

  useEffect(() => {
    const timer = setTimeout(load, 250);
    return () => clearTimeout(timer);
  }, [load]);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-text">Activity Logs</h1>
          <p className="text-sm text-text-muted mt-0.5">
            Platform-level audit trail for onboarding, module changes, lifecycle transitions, and licensing.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={load} disabled={loading}>
          <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      {error && <ErrorState title="Activity Error" message={error} onRetry={load} />}

      <div className="flex items-center gap-3">
        <input
          type="text"
          placeholder="Filter by action (e.g. ONBOARD, LICENSE, SUSPENDED)..."
          value={actionFilter}
          onChange={(e) => {
            setPage(1);
            setActionFilter(e.target.value);
          }}
          className="w-full sm:w-80 px-3 py-1.5 rounded-lg border border-border bg-surface text-xs"
        />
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
            {logs.length === 0 ? (
              <tr>
                <td colSpan={5} className="p-8 text-center text-text-muted">
                  No platform activity logs found.
                </td>
              </tr>
            ) : (
              logs.map((l) => (
                <tr key={l.id} className="hover:bg-surface-subtle/50">
                  <td className="px-4 py-3 text-text-muted whitespace-nowrap">
                    {new Date(l.createdAt).toLocaleString()}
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
                  <td className="px-4 py-3 font-mono text-[11px] text-text-muted max-w-xs truncate">
                    {l.after ? JSON.stringify(l.after) : '—'}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
        </div>

        {meta.totalPages > 1 && (
          <div className="p-3 border-t border-border flex items-center justify-between text-xs text-text-muted">
            <span>
              Page {meta.page} of {meta.totalPages} ({meta.total} entries)
            </span>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                Previous
              </Button>
              <Button variant="outline" size="sm" disabled={page >= meta.totalPages} onClick={() => setPage((p) => p + 1)}>
                Next
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
