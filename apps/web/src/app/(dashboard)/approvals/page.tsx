'use client';

import { formatDateTimeIN } from '@/lib/dateFormat';
import React, { useState, useEffect, useCallback } from 'react';
import { FileCheck, RefreshCw, CheckCircle2, XCircle, Clock, ChevronDown } from 'lucide-react';
import { Button, Badge, ErrorState, Skeleton } from '@enterprise-hms/ui';
import { approvalsApi } from '@/lib/api';

export default function ApprovalsInboxPage() {
  const [items, setItems] = useState<any[]>([]);
  const [statusFilter, setStatusFilter] = useState<'PENDING' | 'APPROVED' | 'REJECTED' | 'ALL'>('PENDING');
  const [typeFilter, setTypeFilter] = useState<string>('ALL');
  const [mineOnly, setMineOnly] = useState<boolean>(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [comments, setComments] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadApprovals = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await approvalsApi.list({
        status: statusFilter,
        type: typeFilter,
        ...(mineOnly ? { mine: 'true' } : {}),
      });
      setItems(Array.isArray(res?.data) ? res.data : []);
    } catch (err: any) {
      setError(err?.message || 'Failed to load approvals inbox');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, typeFilter, mineOnly]);

  useEffect(() => {
    loadApprovals();
  }, [loadApprovals]);

  const handleDecision = async (item: any, decision: 'APPROVED' | 'REJECTED') => {
    setActionError(null);
    setBusyId(item.id);
    try {
      await approvalsApi.decide(item.type, item.id, {
        decision,
        comments: comments[item.id] || undefined,
      });
      await loadApprovals();
    } catch (err: any) {
      setActionError(err?.message || 'Failed to record approval decision');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-text tracking-tight flex items-center gap-2">
            <FileCheck className="w-5 h-5 text-brand" />
            Central Approvals Inbox
          </h1>
          <p className="text-xs text-text-muted mt-0.5">
            Hospital-scoped maker-checker approvals for discounts &gt;25%, refunds, purchase requests, leaves, journals, and DPDP requests.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={loadApprovals} disabled={loading}>
          <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3 bg-surface border border-border rounded-xl p-3">
        <div className="flex items-center gap-1">
          {(['PENDING', 'APPROVED', 'REJECTED', 'ALL'] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors ${
                statusFilter === st
                  ? 'bg-brand text-brand-foreground'
                  : 'bg-surface-subtle text-text-muted hover:text-text'
              }`}
            >
              {st}
            </button>
          ))}
        </div>

        <div className="relative inline-flex items-center">
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            aria-label="Filter by approval category"
            className="h-8 pl-3 pr-8 border border-border rounded-md text-xs font-medium bg-surface text-text cursor-pointer focus:outline-none focus:ring-2 focus:ring-ring focus:border-brand"
          >
            <option value="ALL">All Categories</option>
            <option value="DISCOUNT_ABOVE_25">Discounts &gt; 25%</option>
            <option value="REFUND">Refunds</option>
            <option value="PURCHASE_REQUEST">Purchase Requests</option>
            <option value="LEAVE_REQUEST">Leave Requests</option>
            <option value="FINANCIAL_JOURNAL">Financial Journals</option>
            <option value="PRIVACY_REQUEST">DPDP Privacy Requests</option>
          </select>
          <ChevronDown className="w-3.5 h-3.5 text-text-muted pointer-events-none absolute right-2.5" aria-hidden="true" />
        </div>

        <label className="flex items-center gap-2 text-xs text-text cursor-pointer ml-auto">
          <input
            type="checkbox"
            checked={mineOnly}
            onChange={(e) => setMineOnly(e.target.checked)}
          />
          <span>My Submitted Requests Only</span>
        </label>
      </div>

      {error && <ErrorState title="Approvals inbox unavailable" message={error} onRetry={loadApprovals} />}

      {actionError && (
        <div className="rounded-xl border border-critical-border bg-critical-bg px-4 py-3 text-xs text-critical-text">
          {actionError}
        </div>
      )}

      <div className="bg-surface border border-border rounded-xl shadow-xs overflow-hidden">
        {loading ? (
          <div className="p-6 space-y-3">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        ) : items.length === 0 ? (
          <div className="p-10 text-center text-xs text-text-muted">
            No approval requests match the selected filters.
          </div>
        ) : (
          <div className="divide-y divide-border">
            {items.map((item) => (
              <div key={`${item.type}-${item.id}`} className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="info" size="sm">{item.type}</Badge>
                    <span className="text-sm font-semibold text-text">{item.title}</span>
                    <Badge
                      variant={
                        item.status === 'APPROVED'
                          ? 'stable'
                          : item.status === 'REJECTED'
                          ? 'critical'
                          : 'warning'
                      }
                      size="sm"
                    >
                      {item.status}
                    </Badge>
                  </div>
                  <div className="text-xs text-text-muted">
                    Ref: <span className="font-mono text-text">{item.reference || item.entityId}</span>
                    {item.amount !== null && item.amount !== undefined && (
                      <> · Amount: <span className="font-mono text-text">₹{Number(item.amount).toLocaleString()}</span></>
                    )}
                    {' · '}Reason: {item.reason}
                  </div>
                  <div className="text-[11px] text-text-muted flex items-center gap-1.5">
                    <Clock className="w-3 h-3" /> Submitted {formatDateTimeIN(item.createdAt)}
                  </div>
                </div>

                {item.status === 'PENDING' && (
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <input
                      type="text"
                      placeholder="Decision comment (optional)"
                      value={comments[item.id] || ''}
                      onChange={(e) => setComments({ ...comments, [item.id]: e.target.value })}
                      className="px-2.5 py-1.5 border border-border rounded-lg text-xs bg-surface text-text w-48"
                    />
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={busyId === item.id}
                      leftIcon={<CheckCircle2 className="w-3.5 h-3.5" />}
                      onClick={() => handleDecision(item, 'APPROVED')}
                    >
                      Approve
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busyId === item.id}
                      leftIcon={<XCircle className="w-3.5 h-3.5 text-critical-text" />}
                      onClick={() => handleDecision(item, 'REJECTED')}
                    >
                      Reject
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
