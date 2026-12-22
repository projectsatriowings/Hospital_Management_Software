'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { ShieldCheck, Plus, RefreshCw, History, Search } from 'lucide-react';
import { insuranceApi, billingApi } from '@/lib/api';
import { formatDateIN, formatDateTimeIN } from '@/lib/dateFormat';
import { Button, Badge, Dialog, Input, Select, Skeleton, TableSkeletonRows } from '@enterprise-hms/ui';

export default function InsuranceDashboard() {
  const [providers, setProviders] = useState<any[]>([]);
  const [claims, setClaims] = useState<any[]>([]);
  const [claimSummary, setClaimSummary] = useState<any>(null);
  const [bills, setBills] = useState<any[]>([]);
  const [preAuths, setPreAuths] = useState<any[]>([]);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [searchTerm, setSearchTerm] = useState('');
  const [loading, setLoading] = useState(true);

  // Audit Trail Modal
  const [auditClaim, setAuditClaim] = useState<any | null>(null);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditData, setAuditData] = useState<{ auditLogs: any[]; settlements: any[] }>({
    auditLogs: [],
    settlements: [],
  });

  // Adjudicate Claim Modal
  const [isAdjOpen, setIsAdjOpen] = useState(false);
  const [adjStatus, setAdjStatus] = useState('APPROVED');
  const [adjApproved, setAdjApproved] = useState('');
  const [adjResp, setAdjResp] = useState('0');
  const [adjRemarks, setAdjRemarks] = useState('');
  const [isSubmittingAdj, setIsSubmittingAdj] = useState(false);

  // Submit Claim Modal
  const [isSubmitOpen, setIsSubmitOpen] = useState(false);
  const [selectedBillId, setSelectedBillId] = useState('');
  const [selectedProviderId, setSelectedProviderId] = useState('');
  const [claimAmount, setClaimAmount] = useState('');
  const [claimRemarks, setClaimRemarks] = useState('');
  const [isSubmittingClaim, setIsSubmittingClaim] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const canSettleClaims = React.useMemo(() => {
    if (typeof window === 'undefined') return true;
    try {
      const raw = localStorage.getItem('hms_user');
      if (!raw) return true;
      const u = JSON.parse(raw);
      const perms: string[] = Array.isArray(u?.permissions) ? u.permissions : [];
      const roles: string[] = Array.isArray(u?.roles) ? u.roles : [];
      if (
        perms.includes('*') ||
        perms.includes('insurance.claims.settle') ||
        perms.includes('insurance.*')
      ) {
        return true;
      }
      return (
        roles.includes('Hospital Admin') ||
        roles.includes('Billing Clerk') ||
        roles.includes('Super Admin') ||
        roles.includes('System Administrator')
      );
    } catch {
      return true;
    }
  }, []);

  // Settle Claim Modal
  const [isSettleOpen, setIsSettleOpen] = useState(false);
  const [activeClaim, setActiveClaim] = useState<any | null>(null);
  const [settleAmount, setSettleAmount] = useState('');
  const [deductAmount, setDeductAmount] = useState('0');
  const [settleRef, setSettleRef] = useState('');
  const [settleError, setSettleError] = useState<string | null>(null);
  const [isSubmittingSettle, setIsSubmittingSettle] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [pRes, cRes, bRes, paRes] = await Promise.all([
        insuranceApi.getProviders(),
        insuranceApi.getClaims({
          status: statusFilter !== 'ALL' ? statusFilter : undefined,
          search: searchTerm.trim() || undefined,
          limit: 100,
        }),
        billingApi.getBills({ limit: 100 }),
        insuranceApi.getPreAuths().catch(() => ({ data: [] })),
      ]);
      if (pRes.data) setProviders(pRes.data);
      if (cRes.data) setClaims(cRes.data);
      if ((cRes as any).summary) setClaimSummary((cRes as any).summary);
      if (bRes.data) setBills(bRes.data);
      if (paRes.data) setPreAuths(paRes.data);
    } catch (err: any) {
      setFeedback({ type: 'error', message: err?.message || 'Failed to load insurance records' });
    } finally {
      setLoading(false);
    }
  }, [statusFilter, searchTerm]);

  useEffect(() => {
    const t = setTimeout(() => {
      void loadData();
    }, 200);
    return () => clearTimeout(t);
  }, [loadData]);

  const openClaimAudit = async (claim: any) => {
    setAuditClaim(claim);
    setAuditLoading(true);
    setAuditData({ auditLogs: [], settlements: [] });
    try {
      const res = await insuranceApi.getClaimAudit(claim.id);
      if (res?.data) {
        setAuditData({
          auditLogs: res.data.auditLogs || [],
          settlements: res.data.settlements || [],
        });
      }
    } catch (err: any) {
      setFeedback({ type: 'error', message: err?.message || 'Failed to load claim audit history' });
    } finally {
      setAuditLoading(false);
    }
  };

  const handleSubmitClaim = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBillId || !selectedProviderId) return;

    setIsSubmittingClaim(true);
    setClaimError(null);
    setFeedback(null);
    try {
      const res = await insuranceApi.createClaim({
        billId: selectedBillId,
        providerId: selectedProviderId,
        claimedAmount: parseFloat(claimAmount),
        remarks: claimRemarks || undefined,
      });
      if (res?.data) {
        setClaims((prev) => [res.data, ...prev]);
      }
      setIsSubmitOpen(false);
      setSelectedBillId('');
      setSelectedProviderId('');
      setClaimAmount('');
      setClaimRemarks('');
      setFeedback({ type: 'success', message: 'Insurance claim submitted successfully.' });
      void loadData();
    } catch (err: any) {
      const msg = err?.message || 'Failed to submit insurance claim';
      setClaimError(msg);
      setFeedback({ type: 'error', message: msg });
    } finally {
      setIsSubmittingClaim(false);
    }
  };

  const getClaimSettleableBalance = (claim: any) => {
    if (typeof claim.settleableBalance === 'number') {
      return Math.max(0, claim.settleableBalance);
    }
    const alreadySettled = (claim.settlements || []).reduce(
      (sum: number, s: any) => sum + (s.amount || 0),
      0
    );
    const cap = claim.approvedAmount && claim.approvedAmount > 0 ? claim.approvedAmount : claim.claimedAmount || 0;
    const remainingCap = Math.max(0, cap - alreadySettled);
    const billUnpaid =
      claim.bill != null
        ? Math.max(0, (claim.bill.grossTotal || 0) - (claim.bill.paidAmount || 0))
        : remainingCap;
    return Math.max(0, Number(Math.min(remainingCap, billUnpaid).toFixed(2)));
  };

  const handleOpenSettle = (claim: any) => {
    setActiveClaim(claim);
    setSettleError(null);
    const defaultAmt = getClaimSettleableBalance(claim);
    setSettleAmount(defaultAmt.toFixed(2));
    setDeductAmount('0');
    setSettleRef(`SETTLE-${Date.now().toString().slice(-6)}`);
    setIsSettleOpen(true);
  };

  const handleProcessSettle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeClaim || isSubmittingSettle) return;

    const maxSettleable = getClaimSettleableBalance(activeClaim);
    const parsedAmt = parseFloat(settleAmount);
    if (!Number.isFinite(parsedAmt) || parsedAmt <= 0) {
      setSettleError('Settlement amount must be greater than ₹0.00.');
      return;
    }
    if (parsedAmt > maxSettleable + 0.01) {
      setSettleError(`Settlement amount (₹${parsedAmt.toFixed(2)}) exceeds settleable balance (₹${maxSettleable.toFixed(2)}).`);
      return;
    }

    setIsSubmittingSettle(true);
    setSettleError(null);
    setFeedback(null);
    try {
      await insuranceApi.settleClaim(activeClaim.id, {
        settledAmount: parsedAmt,
        deductionAmount: parseFloat(deductAmount) || 0,
        transactionRef: settleRef || undefined,
      });
      setIsSettleOpen(false);
      setFeedback({ type: 'success', message: `Claim ${activeClaim.claimNumber} settled successfully.` });
      await loadData();
    } catch (err: any) {
      const msg = err.message || 'Settlement failed';
      setSettleError(msg);
      setFeedback({ type: 'error', message: msg });
    } finally {
      setIsSubmittingSettle(false);
    }
  };

  const totalClaimed = Number(
    claimSummary?.totalClaimed ?? claims.reduce((sum, c) => sum + (c.claimedAmount || 0), 0)
  );
  const pendingAdjudicationCount = Number(
    claimSummary?.pendingAdjudicationCount ??
      claims.filter((c) => c.status === 'SUBMITTED' || c.status === 'UNDER_REVIEW').length
  );
  const readyToSettleCount = Number(
    claimSummary?.readyToSettleCount ??
      claims.filter((c) => {
        const st = c.effectiveStatus || c.status;
        return ['APPROVED', 'PARTIALLY_APPROVED', 'PARTIALLY_SETTLED'].includes(st) && Number(c.settleableBalance ?? 1) > 0.009;
      }).length
  );
  const settledCount = Number(
    claimSummary?.settledCount ??
      claims.filter((c) => (c.effectiveStatus || c.status) === 'SETTLED').length
  );
  const totalSettledValue = Number(
    claimSummary?.totalSettled ??
      claims.reduce(
        (sum, c) => sum + (c.settlements || []).reduce((s: number, st: any) => s + Number(st.amount || 0), 0),
        0
      )
  );
  const claimableBills = bills.filter(
    (b) => !['DRAFT', 'CANCELLED', 'PAID'].includes(b.status) && (b.grossTotal || 0) - (b.paidAmount || 0) > 0.01
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <ShieldCheck className="w-6 h-6 text-info" />
            <h1 className="text-2xl font-bold text-text tracking-tight">Insurance & Third-Party Claims</h1>
          </div>
          <p className="text-text-muted mt-1">Pre-authorization, payer master, claims adjudication, and cashless settlements</p>
        </div>
        <div className="flex space-x-3">
          <Button variant="secondary" onClick={() => loadData()} disabled={loading}>
            <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ?'animate-spin' : ''}`} />
            Refresh
          </Button>
          <Button onClick={() => setIsSubmitOpen(true)}>
            <Plus className="w-4 h-4 mr-1.5" />
            Submit Claim
          </Button>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3 rounded-lg border text-sm ${
            feedback.type === 'error'
              ? 'bg-critical-bg border-critical-border text-critical-text'
              : 'bg-stable-bg border-stable-border text-stable-text'
          }`}
        >
          {feedback.message}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="bg-surface p-5 rounded-xl border border-border shadow-sm">
          <span className="text-xs font-semibold text-text-muted uppercase">Recognized Payers & TPAs</span>
          {loading && providers.length === 0 ? (
            <Skeleton className="h-9 w-16 mt-2" />
          ) : (
            <p className="text-3xl font-bold text-text mt-2 tabular-nums">{providers.length}</p>
          )}
        </div>

        <div className="bg-surface p-5 rounded-xl border border-warning-border shadow-sm bg-warning-bg/20">
          <span className="text-xs font-semibold text-warning-text uppercase">Pending Adjudication</span>
          {loading && claims.length === 0 && !claimSummary ? (
            <Skeleton className="h-9 w-16 mt-2" />
          ) : (
            <p className="text-3xl font-bold text-warning-text mt-2 tabular-nums">
              {pendingAdjudicationCount}
              <span className="block text-[11px] font-normal text-text-muted mt-1">
                Ready to Settle: {readyToSettleCount}
              </span>
            </p>
          )}
        </div>

        <div className="bg-surface p-5 rounded-xl border border-border shadow-sm">
          <span className="text-xs font-semibold text-text-muted uppercase">Total Claimed Value</span>
          {loading && claims.length === 0 && !claimSummary ? (
            <Skeleton className="h-9 w-28 mt-2" />
          ) : (
            <p className="text-3xl font-bold text-text mt-2 tabular-nums">₹{totalClaimed.toFixed(2)}</p>
          )}
        </div>

        <div className="bg-surface p-5 rounded-xl border border-border shadow-sm">
          <span className="text-xs font-semibold text-text-muted uppercase">Total Settled Value</span>
          {loading && claims.length === 0 && !claimSummary ? (
            <Skeleton className="h-9 w-28 mt-2" />
          ) : (
            <p className="text-3xl font-bold text-stable mt-2 tabular-nums">
              ₹{totalSettledValue.toFixed(2)}
              <span className="block text-[11px] font-normal text-text-muted mt-1">
                Settled Claims: {settledCount}
              </span>
            </p>
          )}
        </div>
      </div>

      <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
        <div className="p-4 border-b border-border bg-surface-subtle/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h3 className="font-semibold text-text text-sm">Insurance Claims Ledger</h3>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-text-muted absolute left-2.5 top-2.5" />
              <Input
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Claim #, Bill #, Patient..."
                className="pl-8 h-8 text-xs w-48"
              />
            </div>
            <Select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="h-8 text-xs"
            >
              <option value="ALL">All Statuses</option>
              <option value="SUBMITTED">Submitted</option>
              <option value="UNDER_REVIEW">Under Review</option>
              <option value="APPROVED">Approved</option>
              <option value="PARTIALLY_APPROVED">Partially Approved</option>
              <option value="PARTIALLY_SETTLED">Partially Settled</option>
              <option value="SETTLED">Settled</option>
              <option value="REJECTED">Rejected</option>
            </Select>
          </div>
        </div>

        {loading && claims.length === 0 ? (
          <TableSkeletonRows rows={4} cols={6} />
        ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-text-muted">
            <thead className="bg-surface-subtle border-b border-border text-text-muted uppercase text-xs font-semibold">
              <tr>
                <th className="px-5 py-3.5">Claim # / Date</th>
                <th className="px-5 py-3.5">Patient</th>
                <th className="px-5 py-3.5">Payer / TPA</th>
                <th className="px-5 py-3.5 text-right">Claimed</th>
                <th className="px-5 py-3.5 text-right">Approved</th>
                <th className="px-5 py-3.5">Status</th>
                <th className="px-5 py-3.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {claims.map((c) => (
                <tr key={c.id} className="hover:bg-surface-subtle/60 transition-colors">
                  <td className="px-5 py-3.5">
                    <span className="font-bold font-mono text-text">{c.claimNumber}</span>
                    <div className="text-xs text-text-muted">{formatDateIN(c.submissionDate)}</div>
                  </td>
                  <td className="px-5 py-3.5 font-semibold text-text">
                    {c.bill?.patient?.firstName} {c.bill?.patient?.lastName}
                    <div className="text-xs text-text-muted font-mono">Bill: {c.bill?.billNumber}</div>
                  </td>
                  <td className="px-5 py-3.5 font-medium text-text">
                    {c.provider?.name}
                    {c.tpa && <div className="text-xs text-text-muted">TPA: {c.tpa.name}</div>}
                  </td>
                  <td className="px-5 py-3.5 text-right font-bold text-text tabular-nums">
                    ₹{(c.claimedAmount || 0).toFixed(2)}
                  </td>
                  <td className="px-5 py-3.5 text-right font-bold text-stable tabular-nums">
                    {c.approvedAmount != null ? `₹${c.approvedAmount.toFixed(2)}` : '—'}
                    {c.approvedAmount != null && Number(c.claimedAmount || 0) > Number(c.approvedAmount || 0) && (
                      <div className="text-[11px] font-medium text-warning-text">
                        Shortfall: ₹{(Number(c.claimedAmount || 0) - Number(c.approvedAmount || 0)).toFixed(2)}
                        {Number(c.patientResponsibility || 0) > 0 ? ` (Patient: ₹${Number(c.patientResponsibility).toFixed(2)})` : ' (Write-off / Non-payable)'}
                      </div>
                    )}
                    {c.bill && (
                      <div className="text-[11px] font-normal text-text-muted">
                        Due: ₹{Math.max(0, Number(c.billOutstanding ?? (c.bill.grossTotal || 0) - (c.bill.paidAmount || 0))).toFixed(2)}
                      </div>
                    )}
                  </td>
                  <td className="px-5 py-3.5">
                    <Badge
                      variant={
                        c.status === 'SETTLED'
                          ? 'stable'
                          : c.status === 'REJECTED' || c.status === 'CANCELLED'
                          ? 'critical'
                          : c.status === 'APPROVED' || c.status === 'PARTIALLY_APPROVED' || c.status === 'PARTIALLY_SETTLED'
                          ? 'info'
                          : 'warning'
                      }
                      size="sm"
                    >
                      {String(c.status || '').replace(/_/g, ' ')}
                    </Badge>
                  </td>
                  <td className="px-5 py-3.5 text-right space-x-2">
                    {['SUBMITTED', 'UNDER_REVIEW'].includes(c.status) && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setActiveClaim(c);
                          setAdjStatus('APPROVED');
                          const billUnpaid =
                            c.bill != null
                              ? Math.max(0, (c.bill.grossTotal || 0) - (c.bill.paidAmount || 0))
                              : c.claimedAmount;
                          const defaultApproved = Math.min(c.claimedAmount || 0, billUnpaid || 0);
                          setAdjApproved(defaultApproved.toFixed(2));
                          setAdjResp(Math.max(0, (billUnpaid || 0) - defaultApproved).toFixed(2));
                          setAdjRemarks('');
                          setIsAdjOpen(true);
                        }}
                      >
                        Adjudicate
                      </Button>
                    )}
                    {canSettleClaims &&
                      ['APPROVED', 'PARTIALLY_APPROVED', 'PARTIALLY_SETTLED'].includes(c.status) &&
                      getClaimSettleableBalance(c) > 0.009 && (
                        <Button size="sm" variant="secondary" onClick={() => handleOpenSettle(c)}>
                          Settle
                        </Button>
                      )}
                    <Button size="sm" variant="ghost" onClick={() => void openClaimAudit(c)} title="View Claim Audit & Settlements">
                      <History className="w-3.5 h-3.5 mr-1" />
                      Audit
                    </Button>
                  </td>
                </tr>
              ))}
              {claims.length === 0 && !loading && (
                <tr>
                  <td colSpan={7} className="px-5 py-8 text-center text-sm text-text-muted">
                    {statusFilter !== 'ALL' || searchTerm.trim()
                      ? 'No matching insurance claims found for current filters.'
                      : 'No insurance claims submitted yet.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        )}
      </div>

      {/* Submit Claim Modal */}
      <Dialog isOpen={isSubmitOpen} onClose={() => setIsSubmitOpen(false)} title="Submit Insurance Claim">
        <form onSubmit={handleSubmitClaim} className="space-y-4">
          {claimError && (
            <div className="p-2.5 rounded-lg bg-critical-bg border border-critical-border text-critical-text text-xs">
              {claimError}
            </div>
          )}
          <div>
            <label className="block text-xs font-semibold text-text mb-1">Select Bill Invoice *</label>
            <Select
              className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-surface focus:outline-none focus:ring-2 focus:ring-brand"
              value={selectedBillId}
              onChange={(e) => {
                setSelectedBillId(e.target.value);
                const b = claimableBills.find((x) => x.id === e.target.value);
                if (b) {
                  const unpaid = Math.max(0, (b.grossTotal || 0) - (b.paidAmount || 0));
                  setClaimAmount(unpaid.toFixed(2));
                }
              }}
              required
            >
              <option value="">-- Choose Finalized Unpaid Bill --</option>
              {claimableBills.map((b) => {
                const unpaid = Math.max(0, (b.grossTotal || 0) - (b.paidAmount || 0));
                return (
                  <option key={b.id} value={b.id}>
                    {b.billNumber} - {b.patient?.firstName} {b.patient?.lastName} (Due: ₹{unpaid.toFixed(2)})
                  </option>
                );
              })}
            </Select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-text mb-1">Insurance Provider *</label>
            <Select
              className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-surface focus:outline-none focus:ring-2 focus:ring-brand"
              value={selectedProviderId}
              onChange={(e) => setSelectedProviderId(e.target.value)}
              required
            >
              <option value="">-- Choose Payer --</option>
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.code})
                </option>
              ))}
            </Select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-text mb-1">Claimed Amount (₹) *</label>
            <Input
              type="number"
              step="0.01"
              value={claimAmount}
              onChange={(e) => setClaimAmount(e.target.value)}
              required
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-text mb-1">Remarks / Diagnosis Notes</label>
            <Input
              value={claimRemarks}
              onChange={(e) => setClaimRemarks(e.target.value)}
              placeholder="e.g. Acute emergency trauma and lab diagnostics"
            />
          </div>

          <div className="flex justify-end space-x-3 pt-3 border-t border-border">
            <Button variant="secondary" type="button" onClick={() => setIsSubmitOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={isSubmittingClaim || !selectedBillId || !selectedProviderId}>
              {isSubmittingClaim ? 'Submitting...' : 'Submit Claim'}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Settle Claim Modal */}
      <Dialog isOpen={isSettleOpen} onClose={() => setIsSettleOpen(false)} title={`Settle Claim ${activeClaim?.claimNumber || ''}`}>
        <form onSubmit={handleProcessSettle} className="space-y-4">
          {settleError && (
            <div className="p-2.5 rounded-lg bg-critical-bg border border-critical-border text-critical-text text-xs">
              {settleError}
            </div>
          )}
          <div className="p-3 bg-surface-subtle rounded-lg text-xs space-y-1.5">
            <div className="flex justify-between">
              <span className="text-text-muted">Payer:</span>
              <span className="font-semibold text-text">{activeClaim?.provider?.name}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-text-muted">Claimed Amount:</span>
              <span className="font-bold text-text tabular-nums">₹{(activeClaim?.claimedAmount || 0).toFixed(2)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-text-muted">Already Settled:</span>
              <span className="font-semibold text-text tabular-nums">₹{Number(activeClaim?.alreadySettled || 0).toFixed(2)}</span>
            </div>
            <div className="flex justify-between border-t border-border pt-1">
              <span className="text-text-muted font-medium">Settleable Balance:</span>
              <span className="font-bold text-stable tabular-nums">₹{activeClaim ? getClaimSettleableBalance(activeClaim).toFixed(2) : '0.00'}</span>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-text mb-1">Approved Settlement Amount (₹) *</label>
            <Input
              type="number"
              step="0.01"
              value={settleAmount}
              onChange={(e) => setSettleAmount(e.target.value)}
              required
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-text mb-1">Deduction / Patient Responsibility (₹)</label>
            <Input
              type="number"
              step="0.01"
              value={deductAmount}
              onChange={(e) => setDeductAmount(e.target.value)}
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-text mb-1">Settlement Bank / NEFT Ref #</label>
            <Input
              value={settleRef}
              onChange={(e) => setSettleRef(e.target.value)}
              placeholder="e.g. NEFT-987654321"
            />
          </div>

          <div className="flex justify-end space-x-3 pt-3 border-t border-border">
            <Button variant="secondary" type="button" onClick={() => setIsSettleOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={isSubmittingSettle || !settleAmount}>
              {isSubmittingSettle ? 'Processing...' : 'Confirm Settlement'}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Adjudicate Claim Modal */}
      <Dialog isOpen={isAdjOpen} onClose={() => setIsAdjOpen(false)} title={`Adjudicate Claim ${activeClaim?.claimNumber || ''}`}>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!activeClaim) return;
            setIsSubmittingAdj(true);
            try {
              await insuranceApi.adjudicateClaim(activeClaim.id, {
                status: adjStatus,
                approvedAmount: adjStatus === 'REJECTED' ? 0 : parseFloat(adjApproved || '0'),
                patientResponsibility: parseFloat(adjResp || '0'),
                remarks: adjRemarks || undefined,
              });
              setIsAdjOpen(false);
              setFeedback({ type: 'success', message: `Claim ${activeClaim.claimNumber} marked as ${adjStatus.replace(/_/g, ' ')}.` });
              await loadData();
            } catch (err: any) {
              setFeedback({ type: 'error', message: err.message || 'Failed to adjudicate claim' });
            } finally {
              setIsSubmittingAdj(false);
            }
          }}
          className="space-y-4"
        >
          <div>
            <label className="block text-xs font-semibold text-text mb-1">Adjudication Decision</label>
            <Select
              value={adjStatus}
              onChange={(e: any) => {
                const next = e.target.value;
                setAdjStatus(next);
                if (next === 'REJECTED') {
                  setAdjApproved('0.00');
                  const billUnpaid =
                    activeClaim?.bill != null
                      ? Math.max(0, (activeClaim.bill.grossTotal || 0) - (activeClaim.bill.paidAmount || 0))
                      : activeClaim?.claimedAmount || 0;
                  setAdjResp(billUnpaid.toFixed(2));
                } else if (next === 'APPROVED' && activeClaim) {
                  const billUnpaid =
                    activeClaim.bill != null
                      ? Math.max(0, (activeClaim.bill.grossTotal || 0) - (activeClaim.bill.paidAmount || 0))
                      : activeClaim.claimedAmount;
                  const def = Math.min(activeClaim.claimedAmount || 0, billUnpaid || 0);
                  setAdjApproved(def.toFixed(2));
                  setAdjResp(Math.max(0, (billUnpaid || 0) - def).toFixed(2));
                }
              }}
            >
              <option value="APPROVED">Approved</option>
              <option value="PARTIALLY_APPROVED">Partially Approved</option>
              <option value="UNDER_REVIEW">Under Review</option>
              <option value="REJECTED">Rejected</option>
            </Select>
          </div>
          {adjStatus !== 'REJECTED' && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-text mb-1">Insurer Approved (₹)</label>
                <Input type="number" step="0.01" value={adjApproved} onChange={(e) => setAdjApproved(e.target.value)} required />
              </div>
              <div>
                <label className="block text-xs font-semibold text-text mb-1">Patient Responsibility (₹)</label>
                <Input type="number" step="0.01" value={adjResp} onChange={(e) => setAdjResp(e.target.value)} />
              </div>
            </div>
          )}
          <div>
            <label className="block text-xs font-semibold text-text mb-1">Remarks</label>
            <Input value={adjRemarks} onChange={(e) => setAdjRemarks(e.target.value)} placeholder="TPA / insurer adjudication notes" />
          </div>
          <div className="flex justify-end space-x-3 pt-3 border-t border-border">
            <Button variant="secondary" type="button" onClick={() => setIsAdjOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={isSubmittingAdj}>
              {isSubmittingAdj ? 'Saving...' : 'Save Decision'}
            </Button>
          </div>
        </form>
      </Dialog>

      {preAuths.length > 0 && (
        <div className="bg-surface border border-border rounded-xl p-4 shadow-xs">
          <h2 className="text-sm font-bold text-text mb-2">Recent Pre-Authorizations ({preAuths.length})</h2>
          <div className="divide-y divide-border text-xs">
            {preAuths.slice(0, 5).map((pa: any) => (
              <div key={pa.id} className="py-2 flex items-center justify-between">
                <div>
                  <span className="font-mono font-semibold">{pa.preAuthNumber}</span> — {pa.treatmentDetails}
                </div>
                <div className="flex items-center space-x-3">
                  <span className="font-mono">₹{(pa.approvedAmount || 0).toFixed(2)}</span>
                  <Badge variant={pa.status === 'APPROVED' ? 'stable' : pa.status === 'REJECTED' ? 'critical' : 'warning'} size="sm">
                    {pa.status}
                  </Badge>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Claim Audit & Settlement History Modal */}
      <Dialog
        isOpen={Boolean(auditClaim)}
        onClose={() => setAuditClaim(null)}
        title={`Claim Audit Trail — ${auditClaim?.claimNumber || ''}`}
      >
        {auditLoading ? (
          <div className="py-6 text-center text-xs text-text-muted">Loading claim audit history...</div>
        ) : (
          <div className="space-y-4 text-xs">
            <div>
              <h4 className="font-semibold text-text mb-1.5">Settlement Transactions ({auditData.settlements.length})</h4>
              {auditData.settlements.length === 0 ? (
                <p className="text-text-muted">No settlements recorded yet.</p>
              ) : (
                <div className="divide-y divide-border border border-border rounded-lg">
                  {auditData.settlements.map((s: any) => (
                    <div key={s.id} className="p-2.5 flex items-center justify-between">
                      <div>
                        <div className="font-mono font-semibold text-text">{s.transactionRef}</div>
                        <div className="text-text-muted">
                          {formatDateTimeIN(s.settlementDate)} · {s.recordedBy ? `${s.recordedBy.firstName} ${s.recordedBy.lastName}` : 'System'}
                        </div>
                      </div>
                      <span className="font-bold text-stable tabular-nums">₹{Number(s.amount || 0).toFixed(2)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div>
              <h4 className="font-semibold text-text mb-1.5">Audit Events ({auditData.auditLogs.length})</h4>
              {auditData.auditLogs.length === 0 ? (
                <p className="text-text-muted">No audit events logged yet.</p>
              ) : (
                <div className="divide-y divide-border border border-border rounded-lg max-h-60 overflow-y-auto">
                  {auditData.auditLogs.map((log: any) => (
                    <div key={log.id} className="p-2.5 space-y-0.5">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-text">{String(log.action).replace(/_/g, ' ')}</span>
                        <span className="text-text-muted">{formatDateTimeIN(log.createdAt)}</span>
                      </div>
                      <div className="text-text-muted">
                        By {log.user ? `${log.user.firstName} ${log.user.lastName}` : 'System'}
                        {log.after?.status ? ` · Status: ${log.after.status}` : ''}
                        {log.after?.approvedAmount !== undefined ? ` · Approved: ₹${Number(log.after.approvedAmount).toFixed(2)}` : ''}
                        {log.after?.settledAmount !== undefined ? ` · Settled: ₹${Number(log.after.settledAmount).toFixed(2)}` : ''}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
