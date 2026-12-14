'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { ClipboardList, RefreshCw, Search } from 'lucide-react';
import { Badge, Button, EmptyState, ErrorState, Input, Skeleton } from '@enterprise-hms/ui';
import { settingsApi } from '@/lib/api';

export default function HospitalAuditLogsPage() {
  const [logs, setLogs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  const loadLogs = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await settingsApi.getAuditLogs({ search: search.trim() || undefined, limit: 100 });
      setLogs(Array.isArray(res?.data) ? res.data : []);
    } catch (err: any) {
      setError(err?.message || 'Failed to load audit logs.');
    } finally {
      setLoading(false);
    }
  }, [search]);

  useEffect(() => {
    loadLogs();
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
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9"
          />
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
                <th className="px-4 py-3">Record ID</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {logs.map((log) => (
                <tr key={log.id} className="hover:bg-surface-subtle/50">
                  <td className="px-4 py-3 text-text-muted whitespace-nowrap">
                    {new Date(log.createdAt).toLocaleString('en-IN')}
                  </td>
                  <td className="px-4 py-3 font-medium text-text">{log.actorName}</td>
                  <td className="px-4 py-3">
                    <Badge variant="neutral">{log.action}</Badge>
                  </td>
                  <td className="px-4 py-3 text-text">{log.entity}</td>
                  <td className="px-4 py-3 font-mono text-text-muted">
                    {String(log.entityId || '').slice(0, 14)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
