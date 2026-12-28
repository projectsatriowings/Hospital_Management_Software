'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { CreditCard, Download, Printer, RotateCcw } from 'lucide-react';
import { billingApi } from '@/lib/api';
import { usePermissions } from '@/lib/permissions';
import { formatDateTimeIN } from '@/lib/dateFormat';
import { useHospitalProfile } from '@/lib/hospitalProfile';
import { AutoSyncBadge } from '@/components/AutoSyncBadge';
import { Button, Badge, Input, Dialog, Select, TableSkeletonRows } from '@enterprise-hms/ui';

function openReceiptPrintWindow(p: any, hospitalName: string, hospitalGstin?: string | null) {
  const esc = (v: any) =>
    String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  const patName = p.patient ? `${p.patient.firstName || ''} ${p.patient.lastName || ''}`.trim() : 'Walk-in';
  const billLabel = p.bill?.billNumber || (p.paymentType === 'ADVANCE' ? 'Advance Deposit' : 'Direct Payment');
  const taxAmt = Number(p.bill?.totalTax ?? p.bill?.taxAmount ?? 0);
  const cgst = Number((taxAmt / 2).toFixed(2));
  const sgst = Number((taxAmt - cgst).toFixed(2));
  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Payment Receipt - ${esc(p.receiptNumber)}</title>
  <style>
    @page { size: A5; margin: 14mm; }
    body { font-family: Arial, sans-serif; color: black; font-size: 12px; line-height: 1.6; }
    .hdr { text-align: center; border-bottom: 2px solid black; padding-bottom: 8px; margin-bottom: 14px; }
    .hdr h1 { margin: 0; font-size: 16px; }
    .box { border: 1px solid silver; border-radius: 6px; padding: 12px; }
    .row { display: flex; justify-content: space-between; padding: 4px 0; border-bottom: 1px solid whitesmoke; }
    .amt { font-size: 15px; font-weight: bold; color: darkgreen; border-top: 1px solid black; margin-top: 8px; padding-top: 8px; }
    .ftr { margin-top: 20px; text-align: center; font-size: 10px; color: dimgray; }
  </style>
</head>
<body>
  <div class="hdr">
    <h1>${esc(hospitalName || 'Hospital')}</h1>
    ${hospitalGstin ? `<div style="font-size:10px"><strong>GSTIN:</strong> ${esc(hospitalGstin)}</div>` : ''}
    <div>OFFICIAL PAYMENT RECEIPT</div>
  </div>
  <div class="box">
    <div class="row"><span>Receipt Number</span><strong>${esc(p.receiptNumber)}</strong></div>
    <div class="row"><span>Payment Date</span><span>${esc(formatDateTimeIN(p.paymentDate || p.createdAt))}</span></div>
    <div class="row"><span>Patient</span><strong>${esc(patName)}${p.patient?.mrn ? ` (${esc(p.patient.mrn)})` : ''}</strong></div>
    <div class="row"><span>Against Bill</span><span>${esc(billLabel)}${p.bill?.billType ? ` (${esc(p.bill.billType)})` : ''}</span></div>
    <div class="row"><span>Payment Mode</span><span>${esc(p.paymentMethod)}${p.transactionRef ? ` (${esc(p.transactionRef)})` : ''}</span></div>
    ${taxAmt > 0 ? `<div class="row"><span>GST Included (CGST / SGST)</span><span>Rs. ${cgst.toFixed(2)} + Rs. ${sgst.toFixed(2)}</span></div>` : ''}
    <div class="row amt"><span>Amount Received</span><span>Rs. ${Number(p.amount || 0).toFixed(2)}</span></div>
  </div>
  <div class="ftr">Electronically generated receipt · Printed ${esc(formatDateTimeIN(new Date()))}</div>
  <script>window.onload = function () { window.print(); };</script>
</body>
</html>`;
  const w = window.open('', '_blank', 'width=720,height=800');
  if (w) {
    w.document.open();
    w.document.write(html);
    w.document.close();
    return true;
  }
  return false;
}

export default function PaymentsList() {
  const { can } = usePermissions();
  const canRefund = can('billing.bills.update') || can('billing.refunds.approve');
  const hospitalProfile = useHospitalProfile();
  const hospitalName = hospitalProfile?.name || 'Hospital';
  const hospitalGstin = (hospitalProfile as any)?.gstin || (hospitalProfile as any)?.gstNumber || null;
  const [payments, setPayments] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [downloadingReceiptId, setDownloadingReceiptId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'SUCCESS' | 'REVERSED' | 'REFUNDED'>('ALL');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Refund modal
  const [refundTarget, setRefundTarget] = useState<any | null>(null);
  const [refundAmount, setRefundAmount] = useState('');
  const [refundMethod, setRefundMethod] = useState<'CASH' | 'CARD' | 'UPI' | 'BANK_TRANSFER' | 'ORIGINAL_METHOD'>('ORIGINAL_METHOD');
  const [refundReason, setRefundReason] = useState('');
  const [submittingRefund, setSubmittingRefund] = useState(false);

  const modalOpenRef = useRef(false);
  useEffect(() => {
    modalOpenRef.current = Boolean(refundTarget);
  }, [refundTarget]);

  const loadPayments = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    else setRefreshing(true);
    try {
      const res = await billingApi.getPayments();
      if (res.data) setPayments(res.data);
      setFeedback((prev) => (prev?.type === 'error' ? null : prev));
      setLastUpdated(new Date());
    } catch (err: any) {
      if (!silent) setFeedback({ type: 'error', text: err.message || 'Failed to load payments' });
    } finally {
      if (!silent) setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadPayments();
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible' && !modalOpenRef.current) {
        void loadPayments(true);
      }
    }, 10000);
    const onFocus = () => {
      if (!modalOpenRef.current) void loadPayments(true);
    };
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
    };
  }, [loadPayments]);

  const handleOpenRefund = (p: any) => {
    const refundedSoFar = (p.refunds || []).reduce((s: number, r: any) => s + (r.amount || 0), 0);
    const maxRefund = Math.max(0, (p.amount || 0) - refundedSoFar);
    setRefundTarget(p);
    setRefundAmount(maxRefund.toFixed(2));
    setRefundMethod('ORIGINAL_METHOD');
    setRefundReason('');
  };

  const handleSubmitRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!refundTarget) return;
    setSubmittingRefund(true);
    setFeedback(null);
    try {
      await billingApi.refundPayment(refundTarget.id, {
        amount: parseFloat(refundAmount),
        refundMethod,
        reason: refundReason,
      });
      setRefundTarget(null);
      setFeedback({ type: 'success', text: 'Refund processed successfully' });
      await loadPayments();
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Refund failed' });
    } finally {
      setSubmittingRefund(false);
    }
  };

  const filteredPayments = payments.filter((p) => {
    if (statusFilter !== 'ALL' && p.status !== statusFilter) return false;
    if (!search) return true;
    const term = search.toLowerCase();
    const rcpt = (p.receiptNumber || '').toLowerCase();
    const pat = `${p.patient?.firstName || ''} ${p.patient?.lastName || ''}`.toLowerCase();
    const bill = (p.bill?.billNumber || '').toLowerCase();
    const status = (p.status || '').toLowerCase();
    const ptype = (p.paymentType || '').toLowerCase();
    const tref = (p.transactionRef || '').toLowerCase();
    return rcpt.includes(term) || pat.includes(term) || bill.includes(term) || status.includes(term) || ptype.includes(term) || tref.includes(term);
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <CreditCard className="w-6 h-6 text-info" />
            <h1 className="text-2xl font-bold text-text tracking-tight">Payments & Receipts</h1>
          </div>
          <p className="text-text-muted mt-1">Audit trail of point-of-sale collections, digital transactions, refunds, and payment receipts</p>
        </div>
        <AutoSyncBadge
          lastUpdated={lastUpdated}
          refreshing={loading || refreshing}
          onRefresh={() => void loadPayments()}
          intervalSeconds={10}
        />
      </div>

      {feedback && (
        <div
          className={`p-3 rounded-lg border text-sm ${
            feedback.type === 'error'
              ? 'bg-critical-bg border-critical-border text-critical-text'
              : 'bg-stable-bg border-stable-border text-stable-text'
          }`}
        >
          {feedback.text}
        </div>
      )}

      <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
        <div className="p-4 border-b border-border bg-surface-subtle/60 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
          <Input
            placeholder="Search by Receipt #, Patient, Bill #, POS, or Status..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full sm:w-96 bg-surface"
          />
          <select
            aria-label="Filter payments by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as any)}
            className="h-10 rounded-lg border border-border bg-surface px-3 text-sm text-text"
          >
            <option value="ALL">All Statuses</option>
            <option value="SUCCESS">SUCCESS</option>
            <option value="REVERSED">REVERSED</option>
            <option value="REFUNDED">REFUNDED</option>
          </select>
        </div>

        {loading && payments.length === 0 ? (
          <TableSkeletonRows rows={5} cols={7} />
        ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-text-muted">
            <thead className="bg-surface-subtle border-b border-border text-text-muted uppercase text-xs font-semibold">
              <tr>
                <th className="px-5 py-3.5">Receipt # / Date</th>
                <th className="px-5 py-3.5">Patient</th>
                <th className="px-5 py-3.5">Against Bill #</th>
                <th className="px-5 py-3.5">Method & Ref</th>
                <th className="px-5 py-3.5 text-right">Amount</th>
                <th className="px-5 py-3.5">Status</th>
                <th className="px-5 py-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filteredPayments.map((p) => (
                <tr key={p.id} className="hover:bg-surface-subtle/60 transition-colors">
                  <td className="px-5 py-3.5">
                    <span className="font-bold font-mono text-text">{p.receiptNumber}</span>
                    <div className="text-xs text-text-muted">{formatDateTimeIN(p.paymentDate)}</div>
                  </td>
                  <td className="px-5 py-3.5 font-semibold text-text">
                    {p.patient ? `${p.patient.firstName} ${p.patient.lastName}` : 'Walk-in'}
                  </td>
                  <td className="px-5 py-3.5 font-mono text-xs text-text">
                    {p.bill?.billNumber || (p.paymentType === 'ADVANCE' ? 'Advance Deposit (Liability)' : 'Direct Payment')}
                    {p.paymentType === 'ADVANCE_APPLICATION' && (
                      <div className="text-[10px] font-sans text-text-muted">Advance Allocation (Non-Cash)</div>
                    )}
                  </td>
                  <td className="px-5 py-3.5">
                    <span className="font-semibold text-text text-xs px-2 py-0.5 rounded bg-surface-subtle">
                      {p.paymentMethod}
                    </span>
                    {p.transactionRef && (
                      <div className="text-xs text-text-muted font-mono mt-0.5">{p.transactionRef}</div>
                    )}
                  </td>
                  <td className="px-5 py-3.5 text-right font-bold text-stable tabular-nums">
                    ₹{(p.amount || 0).toFixed(2)}
                  </td>
                  <td className="px-5 py-3.5">
                    <Badge
                      variant={
                        p.status === 'SUCCESS'
                          ? 'stable'
                          : p.status === 'REFUNDED'
                          ? 'critical'
                          : 'warning'
                      }
                      size="sm"
                    >
                      {p.status}
                    </Badge>
                  </td>
                  <td className="px-5 py-3.5 text-right space-x-2">
                    {canRefund && (p.status === 'SUCCESS' || p.status === 'PARTIALLY_REFUNDED') && p.paymentType !== 'ADVANCE_APPLICATION' && (
                      <button
                        type="button"
                        onClick={() => handleOpenRefund(p)}
                        className="inline-flex items-center text-xs font-semibold px-2.5 py-1.5 rounded-lg border border-border text-critical-text hover:bg-critical-bg cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5 mr-1" />
                        Refund
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        const ok = openReceiptPrintWindow(p, hospitalName, hospitalGstin);
                        if (!ok) {
                          setFeedback({ type: 'error', text: 'Popup blocked. Allow popups to print receipt.' });
                        }
                      }}
                      className="inline-flex items-center text-xs font-semibold px-2.5 py-1.5 rounded-lg border border-border text-text hover:bg-surface-subtle cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5 mr-1" />
                      Print
                    </button>
                    <button
                      type="button"
                      disabled={downloadingReceiptId === p.id}
                      onClick={async () => {
                        if (downloadingReceiptId) return;
                        setDownloadingReceiptId(p.id);
                        setFeedback(null);
                        try {
                          const out = await billingApi.downloadReceiptPdf(p.id, `Receipt-${p.receiptNumber}.pdf`);
                          const kb = out ? ` (${(out.sizeBytes / 1024).toFixed(1)} KB)` : '';
                          setFeedback({
                            type: 'success',
                            text: `Receipt PDF downloaded: ${out?.filename || `Receipt-${p.receiptNumber}.pdf`}${kb}`,
                          });
                        } catch (err: any) {
                          setFeedback({ type: 'error', text: err?.message || 'Failed to download receipt PDF' });
                        } finally {
                          setDownloadingReceiptId(null);
                        }
                      }}
                      className="inline-flex items-center text-xs font-semibold px-2.5 py-1.5 rounded-lg border border-border text-text hover:bg-surface-subtle cursor-pointer disabled:opacity-50"
                    >
                      <Download className="w-3.5 h-3.5 mr-1" />
                      {downloadingReceiptId === p.id ? 'Downloading...' : 'Receipt PDF'}
                    </button>
                  </td>
                </tr>
              ))}
              {filteredPayments.length === 0 && !loading && (
                <tr>
                  <td colSpan={7} className="px-5 py-8 text-center text-sm text-text-muted">
                    No payment receipts found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        )}
      </div>

      {/* Refund Modal */}
      <Dialog
        isOpen={Boolean(refundTarget)}
        onClose={() => setRefundTarget(null)}
        title={`Issue Refund for ${refundTarget?.receiptNumber || ''}`}
      >
        <form onSubmit={handleSubmitRefund} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-text mb-1">Refund Amount (₹) *</label>
            <Input
              type="number"
              step="0.01"
              min="0.01"
              value={refundAmount}
              onChange={(e) => setRefundAmount(e.target.value)}
              required
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-text mb-1">Refund Method *</label>
            <Select
              className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-surface"
              value={refundMethod}
              onChange={(e: any) => setRefundMethod(e.target.value)}
            >
              <option value="ORIGINAL_METHOD">Original Payment Method</option>
              <option value="CASH">Cash</option>
              <option value="CARD">Card</option>
              <option value="UPI">UPI</option>
              <option value="BANK_TRANSFER">Bank Transfer</option>
            </Select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-text mb-1">Reason for Refund *</label>
            <Input
              value={refundReason}
              onChange={(e) => setRefundReason(e.target.value)}
              placeholder="e.g. Cancelled test or duplicate charge"
              required
            />
          </div>
          <div className="flex justify-end space-x-3 pt-3 border-t border-border">
            <Button variant="secondary" type="button" onClick={() => setRefundTarget(null)}>Cancel</Button>
            <Button variant="destructive" type="submit" disabled={submittingRefund}>
              {submittingRefund ? 'Processing...' : 'Confirm Refund'}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
