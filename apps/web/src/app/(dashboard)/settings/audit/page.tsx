'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { ClipboardList, RefreshCw, Search, ChevronDown } from 'lucide-react';
import { Badge, Button, EmptyState, ErrorState, Input, Skeleton } from '@enterprise-hms/ui';
import { settingsApi } from '@/lib/api';
import { formatDateTimeIN } from '@/lib/dateFormat';

export default function HospitalAuditLogsPage() {
  const [logs, setLogs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [actionFilter, setActionFilter] = useState('');
  const [sortOrder, setSortOrder] = useState<'desc' | 'asc'>('desc');
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState<{ page: number; totalPages: number; total: number }>({
    page: 1,
    totalPages: 1,
    total: 0,
  });

  const reqSeqRef = React.useRef(0);

  const loadLogs = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    try {
      setLoading(true);
      setError(null);
      const res = await settingsApi.getAuditLogs({
        search: search.trim() || undefined,
        action: actionFilter.trim() || undefined,
        sortOrder,
        page,
        limit: 50,
      });
      if (seq !== reqSeqRef.current) return;
      setLogs(Array.isArray(res?.data) ? res.data : []);
      if (res?.pagination) {
        setPagination(res.pagination);
      }
    } catch (err: any) {
      if (seq !== reqSeqRef.current) return;
      setError(err?.message || 'Failed to load audit logs.');
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }, [search, actionFilter, sortOrder, page]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadLogs();
    }, 250);
    return () => clearTimeout(timer);
  }, [loadLogs]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-text flex items-center gap-2">
            <ClipboardList className="w-6 h-6 text-brand" />
            Hospital Audit Trail
          </h1>
          <p className="text-sm text-text-muted mt-1">
            Immutable security, clinical, and administrative activity log for your organization.
          </p>
        </div>
        <Button variant="secondary" onClick={loadLogs} disabled={loading}>
          <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      <div className="bg-surface border border-border rounded-xl p-4 shadow-sm flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-text-muted absolute left-3 top-1/2 -translate-y-1/2" />
          <Input
            placeholder="Filter by action, entity, or record ID..."
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            className="pl-9"
          />
        </div>
        <Input
          placeholder="Action filter (e.g. LOGIN, CLAIM SETTLED)..."
          value={actionFilter}
          onChange={(e) => {
            setActionFilter(e.target.value);
            setPage(1);
          }}
          className="sm:w-56"
        />
        {(search || actionFilter) && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setSearch('');
              setActionFilter('');
              setPage(1);
            }}
          >
            Clear
          </Button>
        )}
        <div className="relative inline-flex items-center">
          <select
            aria-label="Sort audit logs"
            value={sortOrder}
            onChange={(e) => {
              setSortOrder(e.target.value as 'desc' | 'asc');
              setPage(1);
            }}
            className="h-[38px] pl-3 pr-8 rounded-md border border-border bg-surface text-xs font-medium text-text cursor-pointer focus:outline-none focus:ring-2 focus:ring-ring focus:border-brand"
          >
            <option value="desc">Newest first</option>
            <option value="asc">Oldest first</option>
          </select>
          <ChevronDown className="w-3.5 h-3.5 text-text-muted pointer-events-none absolute right-2.5" aria-hidden="true" />
        </div>
      </div>

      {error ? (
        <ErrorState title="Audit Trail Unavailable" message={error} onRetry={loadLogs} />
      ) : loading ? (
        <div className="space-y-3">
          <Skeleton height={48} className="w-full" />
          <Skeleton height={48} className="w-full" />
          <Skeleton height={48} className="w-full" />
        </div>
      ) : logs.length === 0 ? (
        <EmptyState
          title="No Audit Events Found"
          description="No matching administrative or clinical audit records were found."
        />
      ) : (
        <div className="bg-surface border border-border rounded-xl shadow-sm overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="bg-surface-subtle border-b border-border text-text-muted uppercase">
              <tr>
                <th className="px-4 py-3">Timestamp</th>
                <th className="px-4 py-3">Actor</th>
                <th className="px-4 py-3">Action</th>
                <th className="px-4 py-3">Entity</th>
                <th className="px-4 py-3">Details / Record</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {logs.map((log) => (
                <tr key={log.id} className="hover:bg-surface-subtle/50">
                  <td className="px-4 py-3 text-text-muted whitespace-nowrap">
                    {formatDateTimeIN(log.createdAt)}
                  </td>
                  <td className="px-4 py-3 font-medium text-text">{log.actorName}</td>
                  <td className="px-4 py-3">
                    <Badge variant="neutral">{String(log.action || '').replace(/_/g, ' ')}</Badge>
                  </td>
                  <td className="px-4 py-3 text-text">{log.entity}</td>
                  <td className="px-4 py-3 text-text-muted">
                    {log.details && <div className="font-medium text-text">{log.details}</div>}
                    <div className="font-mono text-[11px]">{String(log.entityId || '').slice(0, 14)}</div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {pagination.totalPages > 1 && (
            <div className="px-4 py-3 border-t border-border bg-surface-subtle/30 flex items-center justify-between text-xs text-text-muted">
              <span>
                Page {pagination.page} of {pagination.totalPages} ({pagination.total} events)
              </span>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page <= 1 || loading}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  Previous
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page >= pagination.totalPages || loading}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
