'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import Link from 'next/link';
import { CreditCard, FileText, ArrowUpRight, IndianRupee, Clock, AlertCircle, Plus } from 'lucide-react';
import { billingApi, patientsApi } from '@/lib/api';
import { useUserPermissions } from '@/lib/useUserPermissions';
import { AutoSyncBadge } from '@/components/AutoSyncBadge';
import { Button, Badge, Dialog, Input, Select, Skeleton } from '@enterprise-hms/ui';

function toIstDateStr(d = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

function getBillingScopeBounds(scope: 'all' | 'today' | '7d' | '30d'): { from?: string; to?: string; label: string } {
  if (scope === 'all') return { label: 'All Time' };
  const now = new Date();
  const to = toIstDateStr(now);
  if (scope === 'today') return { from: to, to, label: 'Today' };
  const start = new Date(now);
  start.setUTCDate(start.getUTCDate() - (scope === '7d' ? 6 : 29));
  return { from: toIstDateStr(start), to, label: scope === '7d' ? 'Last 7 Days' : 'Last 30 Days' };
}

export default function BillingDashboard() {
  const { can } = useUserPermissions();
  const [bills, setBills] = useState<any[]>([]);
  const [payments, setPayments] = useState<any[]>([]);
  const [summary, setSummary] = useState<any>(null);
  const [patients, setPatients] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [scope, setScope] = useState<'all' | 'today' | '7d' | '30d'>('all');
  const [error, setError] = useState<string | null>(null);

  // Quick Bill Modal
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [form, setForm] = useState({
    patientId: '',
    billType: 'OPD',
    serviceName: 'General Clinical Consultation',
    quantity: 1,
    unitPrice: 50.0,
  });

  const modalOpenRef = useRef(false);
  useEffect(() => {
    modalOpenRef.current = isCreateOpen;
  }, [isCreateOpen]);

  const loadData = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
      setSummary(null);
      setBills([]);
      setPayments([]);
    } else setRefreshing(true);
    setError(null);
    try {
      const bounds = getBillingScopeBounds(scope);
      const dateParams = bounds.from && bounds.to ? { from: bounds.from, to: bounds.to } : undefined;
      const [summaryRes, billsRes, paymentsRes] = await Promise.all([
        billingApi.getSummary(dateParams).catch(() => null),
        billingApi.getBills({ limit: 100, ...(dateParams || {}) }),
        billingApi.getPayments(dateParams),
      ]);

      if (summaryRes?.data) setSummary(summaryRes.data);
      if (billsRes.data) setBills(billsRes.data);
      if (paymentsRes.data) setPayments(paymentsRes.data);
      setLastUpdated(new Date());
    } catch (err: any) {
      if (!silent) setError(err.message || 'Failed to load billing metrics');
    } finally {
      if (!silent) setLoading(false);
      setRefreshing(false);
    }
  }, [scope]);

  useEffect(() => {
    void loadData();
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible' && !modalOpenRef.current) {
        void loadData(true);
      }
    }, 10000);
    const onFocus = () => {
      if (!modalOpenRef.current) void loadData(true);
    };
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
    };
  }, [loadData]);

  useEffect(() => {
    if (!isCreateOpen || patients.length > 0) return;
    patientsApi
      .list({ limit: 50 })
      .then((res) => {
        if (res?.data) setPatients(res.data);
      })
      .catch(() => { });
  }, [isCreateOpen, patients.length]);

  const handleCreateBill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.patientId) return;

    setIsSubmitting(true);
    try {
      await billingApi.createBill({
        patientId: form.patientId,
        billType: form.billType,
        items: [
          {
            serviceName: form.serviceName,
            quantity: Number(form.quantity),
            unitPrice: Number(form.unitPrice),
          },
        ],
      });
      setIsCreateOpen(false);
      loadData();
    } catch (err: any) {
      alert(err.message || 'Failed to create bill invoice');
    } finally {
      setIsSubmitting(false);
    }
  };

  const fallbackCollected = payments
    .filter((p) => p.paymentType !== 'ADVANCE' && (!p.status || p.status === 'SUCCESS' || p.status === 'COMPLETED'))
    .reduce((sum, p) => sum + (p.amount || 0), 0);
  const totalRevenue = Number(summary?.collectedRevenue ?? fallbackCollected);
  const totalBilled = Number(
    summary?.billedRevenue ??
    bills.filter((b) => b.status !== 'CANCELLED').reduce((s, b) => s + (b.grossTotal || 0), 0)
  );
  const totalOutstanding = Number(
    summary?.outstandingBalance ??
    bills
      .filter((b) => ['INVOICED', 'FINALIZED', 'PARTIALLY_PAID'].includes(b.status))
      .reduce((sum, b) => sum + Math.max(0, (b.grossTotal || 0) - (b.paidAmount || 0)), 0)
  );
  const scopeMeta = getBillingScopeBounds(scope);
  const totalInvoiceCount = Number(summary?.totalBills ?? bills.length);
  const pendingBillsCount = Number(
    summary?.outstandingCount ??
    bills.filter((b) => ['INVOICED', 'FINALIZED', 'PARTIALLY_PAID'].includes(b.status) && Math.max(0, (b.grossTotal || 0) - (b.paidAmount || 0)) > 0).length
  );
  const draftBills = bills.filter((b) => b.status === 'DRAFT').length;
  const fmtInr = (val: number) =>
    Number(val || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <CreditCard className="w-6 h-6 text-info" />
            <h1 className="text-2xl font-bold text-text tracking-tight">Revenue & Billing Hub</h1>
            <Badge variant="info" size="sm">Scope: {scopeMeta.label}</Badge>
          </div>
          <p className="text-text-muted mt-1">Financial operations, patient invoices, payments, and claims ({scopeMeta.label})</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={scope}
            onChange={(e) => setScope(e.target.value as 'all' | 'today' | '7d' | '30d')}
            aria-label="Billing summary scope"
            className="px-2.5 py-1.5 border border-border rounded-lg text-xs bg-surface text-text"
          >
            <option value="all">All Time</option>
            <option value="today">Today</option>
            <option value="7d">Last 7 Days</option>
            <option value="30d">Last 30 Days</option>
          </select>
          <AutoSyncBadge
            lastUpdated={lastUpdated}
            refreshing={loading || refreshing}
            onRefresh={() => void loadData()}
            intervalSeconds={10}
          />
          <Link href="/billing/invoices">
            <Button variant="secondary">All Invoices</Button>
          </Link>
          {can('billing.bills.create') && (
            <Button onClick={() => setIsCreateOpen(true)}>
              <Plus className="w-4 h-4 mr-1.5" />
              Create Bill
            </Button>
          )}
        </div>
      </div>

      {error && (
        <div className="bg-critical-bg border border-critical-border p-4 rounded-xl text-critical-text text-sm flex items-center space-x-2">
          <AlertCircle className="w-4 h-4 shrink-0 text-critical" />
          <span>{error}</span>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-surface p-5 rounded-xl border border-border shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-text-muted uppercase">Total Collections</span>
            <IndianRupee className="w-4 h-4 text-stable" />
          </div>
          {loading && !summary && payments.length === 0 ? (
            <Skeleton className="h-9 w-32 mt-2" />
          ) : (
            <>
              <p className="text-3xl font-bold text-stable mt-2 tabular-nums">₹{fmtInr(totalRevenue)}</p>
              <p className="text-xs text-text-muted mt-1 tabular-nums">Billed: ₹{fmtInr(totalBilled)}</p>
            </>
          )}
        </div>

        <div className="bg-surface p-5 rounded-xl border border-warning-border shadow-sm bg-warning-bg/30">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-warning-text uppercase">Outstanding Receivables</span>
            <Clock className="w-4 h-4 text-warning" />
          </div>
          {loading && !summary && bills.length === 0 ? (
            <Skeleton className="h-9 w-32 mt-2" />
          ) : (
            <>
              <p className="text-3xl font-bold text-warning-text mt-2 tabular-nums">₹{fmtInr(totalOutstanding)}</p>
              <p className="text-xs text-text-muted mt-1 tabular-nums">{pendingBillsCount} pending bill(s) · {scopeMeta.label}</p>
            </>
          )}
        </div>

        <div className="bg-surface p-5 rounded-xl border border-border shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-text-muted uppercase">Finalized &amp; Paid Invoices</span>
            <FileText className="w-4 h-4 text-text-muted" />
          </div>
          {loading && !summary && bills.length === 0 ? (
            <Skeleton className="h-9 w-16 mt-2" />
          ) : (
            <>
              <p className="text-3xl font-bold text-text mt-2 tabular-nums">{totalInvoiceCount}</p>
              <p className="text-xs text-text-muted mt-1 tabular-nums">{scopeMeta.label} (excl. cancelled)</p>
            </>
          )}
        </div>

        <div className="bg-surface p-5 rounded-xl border border-border shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-text-muted uppercase">Draft / Unfinalized</span>
            <AlertCircle className="w-4 h-4 text-info" />
          </div>
          {loading && bills.length === 0 ? (
            <Skeleton className="h-9 w-16 mt-2" />
          ) : (
            <p className="text-3xl font-bold text-text mt-2 tabular-nums">{draftBills}</p>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Recent Bills */}
        <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
          <div className="p-4 border-b border-border flex justify-between items-center bg-surface-subtle/50">
            <h3 className="font-semibold text-text text-sm">Recent Invoices</h3>
            <Link href="/billing/invoices" className="text-xs font-semibold text-info hover:text-info-text flex items-center">
              View All <ArrowUpRight className="w-3.5 h-3.5 ml-1" />
            </Link>
          </div>
          <div className="divide-y divide-border">
            {bills.map((b) => (
              <div key={b.id} className="p-4 hover:bg-surface-subtle/60 transition-colors flex justify-between items-center">
                <div>
                  <p className="font-semibold text-text text-sm">
                    {b.patient?.firstName} {b.patient?.lastName}
                  </p>
                  <p className="text-xs text-text-muted mt-0.5 font-mono">
                    {b.billNumber} &bull; {b.billType}
                  </p>
                </div>
                <div className="text-right">
                  <Badge variant={b.status === 'PAID' ? 'stable' : b.status === 'FINALIZED' ? 'warning' : 'neutral'} size="sm">
                    {b.status}
                  </Badge>
                  <p className="text-sm font-bold text-text mt-1 tabular-nums">₹{(b.grossTotal || 0).toFixed(2)}</p>
                </div>
              </div>
            ))}
            {bills.length === 0 && !loading && (
              <div className="p-6 text-center text-sm text-text-muted">No recent bills found.</div>
            )}
          </div>
        </div>

        {/* Recent Collections */}
        <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
          <div className="p-4 border-b border-border flex justify-between items-center bg-surface-subtle/50">
            <h3 className="font-semibold text-text text-sm">Recent Payment Receipts</h3>
            <Link href="/billing/payments" className="text-xs font-semibold text-info hover:text-info-text flex items-center">
              View Collections <ArrowUpRight className="w-3.5 h-3.5 ml-1" />
            </Link>
          </div>
          <div className="divide-y divide-border">
            {payments.map((p) => (
              <div key={p.id} className="p-4 hover:bg-surface-subtle/60 transition-colors flex justify-between items-center">
                <div>
                  <p className="font-mono font-bold text-text text-sm">{p.receiptNumber}</p>
                  <p className="text-xs text-text-muted mt-0.5">
                    {p.patient ? `${p.patient.firstName} ${p.patient.lastName}` : 'Patient'} &bull; {p.paymentMethod}
                  </p>
                </div>
                <div className="text-right">
                  <Badge variant="stable" size="sm">
                    {p.status}
                  </Badge>
                  <p className="text-sm font-bold text-stable mt-1 tabular-nums">+₹{(p.amount || 0).toFixed(2)}</p>
                </div>
              </div>
            ))}
            {payments.length === 0 && !loading && (
              <div className="p-6 text-center text-sm text-text-muted">No payment receipts recorded yet.</div>
            )}
          </div>
        </div>
      </div>

      {/* Quick Create Bill Modal */}
      <Dialog isOpen={isCreateOpen} onClose={() => setIsCreateOpen(false)} title="Create New Bill Invoice">
        <form onSubmit={handleCreateBill} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-text mb-1">Select Patient *</label>
            <Select
              className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-surface focus:outline-none focus:ring-2 focus:ring-brand"
              value={form.patientId}
              onChange={(e) => setForm({ ...form, patientId: e.target.value })}
              required
            >
              <option value="">-- Choose Patient --</option>
              {patients.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.firstName} {p.lastName} (MRN: {p.mrn})
                </option>
              ))}
            </Select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-text mb-1">Bill Type</label>
              <Select
                className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-surface focus:outline-none focus:ring-2 focus:ring-brand"
                value={form.billType}
                onChange={(e) => setForm({ ...form, billType: e.target.value })}
              >
                <option value="OPD">OPD Consultation</option>
                <option value="IPD">Inpatient Stay</option>
                <option value="EMERGENCY">Emergency Care</option>
                <option value="PHARMACY">Pharmacy Medication</option>
              </Select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-text mb-1">Quantity</label>
              <Input
                type="number"
                min="1"
                value={form.quantity}
                onChange={(e) => setForm({ ...form, quantity: parseInt(e.target.value, 10) || 1 })}
                required
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-text mb-1">Service / Item Description *</label>
            <Input
              value={form.serviceName}
              onChange={(e) => setForm({ ...form, serviceName: e.target.value })}
              placeholder="e.g. Cardiology OPD Specialist Consultation"
              required
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-text mb-1">Unit Price (₹) *</label>
            <Input
              type="number"
              step="0.01"
              value={form.unitPrice}
              onChange={(e) => setForm({ ...form, unitPrice: parseFloat(e.target.value) || 0 })}
              required
            />
          </div>

          <div className="flex justify-end space-x-3 pt-3 border-t border-border">
            <Button variant="secondary" type="button" onClick={() => setIsCreateOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={isSubmitting || !form.patientId}>
              {isSubmitting ? 'Creating...' : 'Create Invoice'}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
