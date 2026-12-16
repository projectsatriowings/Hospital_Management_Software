'use client';

import React, { useState, useEffect } from 'react';
import { CreditCard, Download, RefreshCw, RotateCcw } from 'lucide-react';
import { billingApi } from '@/lib/api';
import { formatDateTimeIN } from '@/lib/dateFormat';
import { Button, Badge, Input, Dialog, Select, TableSkeletonRows } from '@enterprise-hms/ui';

export default function PaymentsList() {
  const [payments, setPayments] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Refund modal
  const [refundTarget, setRefundTarget] = useState<any | null>(null);
  const [refundAmount, setRefundAmount] = useState('');
  const [refundMethod, setRefundMethod] = useState<'CASH' | 'CARD' | 'UPI' | 'BANK_TRANSFER' | 'ORIGINAL_METHOD'>('ORIGINAL_METHOD');
  const [refundReason, setRefundReason] = useState('');
  const [submittingRefund, setSubmittingRefund] = useState(false);

  const loadPayments = async () => {
    setLoading(true);
    try {
      const res = await billingApi.getPayments();
      if (res.data) setPayments(res.data);
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Failed to load payments' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadPayments();
  }, []);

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
    if (!search) return true;
    const term = search.toLowerCase();
    const rcpt = (p.receiptNumber || '').toLowerCase();
    const pat = `${p.patient?.firstName || ''} ${p.patient?.lastName || ''}`.toLowerCase();
    const bill = (p.bill?.billNumber || '').toLowerCase();
    return rcpt.includes(term) || pat.includes(term) || bill.includes(term);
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
        <Button variant="secondary" onClick={() => loadPayments()} disabled={loading}>
          <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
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
        <div className="p-4 border-b border-border bg-surface-subtle/60 flex items-center justify-between">
          <Input
            placeholder="Search by Receipt #, Patient, or Bill #..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full sm:w-80 bg-surface"
          />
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
                    {p.bill?.billNumber || (p.paymentType === 'ADVANCE' ? 'Advance Deposit' : 'Direct Payment')}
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
                    {(p.status === 'SUCCESS' || p.status === 'PARTIALLY_REFUNDED') && (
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
                      onClick={async () => {
                        try {
                          await billingApi.downloadReceiptPdf(p.id, `Receipt-${p.receiptNumber}.pdf`);
                        } catch (err: any) {
                          setFeedback({ type: 'error', text: err?.message || 'Failed to download receipt PDF' });
                        }
                      }}
                      className="inline-flex items-center text-xs font-semibold px-2.5 py-1.5 rounded-lg border border-border text-text hover:bg-surface-subtle cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5 mr-1" />
                      Receipt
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
