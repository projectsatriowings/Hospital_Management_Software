'use client';

import React, { useState, useEffect } from 'react';
import { FileText, Download, IndianRupee, CheckCircle2, AlertCircle, RefreshCw, MessageCircle } from 'lucide-react';
import { billingApi } from '@/lib/api';
import { usePermissions } from '@/lib/permissions';
import { validateMoney } from '@/lib/validation';
import { whatsAppLink, billWhatsAppMessage } from '@/lib/whatsapp';
import { Button, Badge, Dialog, Input, Select } from '@enterprise-hms/ui';

export default function InvoicesList() {
  const { can } = usePermissions();
  const canPay = can('billing.payments.create');
  const canEdit = can('billing.bills.edit');
  const [bills, setBills] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [filterStatus, setFilterStatus] = useState('');
  const [filterType, setFilterType] = useState('');
  const [search, setSearch] = useState('');

  // Payment Modal
  const [isPayOpen, setIsPayOpen] = useState(false);
  const [selectedBill, setSelectedBill] = useState<any | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState<'CASH' | 'CARD' | 'UPI' | 'BANK_TRANSFER' | 'ONLINE'>('CASH');
  const [transRef, setTransRef] = useState('');
  const [isSubmittingPay, setIsSubmittingPay] = useState(false);

  // Advance Deposit Modal
  const [isAdvOpen, setIsAdvOpen] = useState(false);
  const [advPatientId, setAdvPatientId] = useState('');
  const [advAmount, setAdvAmount] = useState('');
  const [advMethod, setAdvMethod] = useState<'CASH' | 'CARD' | 'UPI' | 'BANK_TRANSFER'>('CASH');
  const [patientBalances, setPatientBalances] = useState<Record<string, number>>({});
  const [actionMsg, setActionMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Credit Note Modal
  const [isCnOpen, setIsCnOpen] = useState(false);
  const [cnAmount, setCnAmount] = useState('');
  const [cnReason, setCnReason] = useState('');
  const [isSubmittingCn, setIsSubmittingCn] = useState(false);

  // Discount Modal
  const [isDiscOpen, setIsDiscOpen] = useState(false);
  const [discType, setDiscType] = useState<'FIXED' | 'PERCENTAGE'>('FIXED');
  const [discValue, setDiscValue] = useState('');
  const [discCategory, setDiscCategory] = useState('BILLING_DISCOUNT');
  const [discReason, setDiscReason] = useState('');
  const [isSubmittingDisc, setIsSubmittingDisc] = useState(false);

  // Patient Account Statement Modal
  const [isAcctOpen, setIsAcctOpen] = useState(false);
  const [acctData, setAcctData] = useState<any | null>(null);
  const [acctLoading, setAcctLoading] = useState(false);

  const handleOpenCreditNote = (bill: any) => {
    setSelectedBill(bill);
    setCnAmount('');
    setCnReason('');
    setIsCnOpen(true);
  };

  const handleSubmitCreditNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBill) return;
    setIsSubmittingCn(true);
    try {
      await billingApi.issueCreditNote(selectedBill.id, {
        amount: parseFloat(cnAmount),
        reason: cnReason,
      });
      setIsCnOpen(false);
      setActionMsg({ type: 'success', text: `Credit note issued for ${selectedBill.billNumber}` });
      loadBills();
    } catch (err: any) {
      setActionMsg({ type: 'error', text: err.message || 'Failed to issue credit note' });
    } finally {
      setIsSubmittingCn(false);
    }
  };

  const handleOpenDiscount = (bill: any) => {
    setSelectedBill(bill);
    setDiscType('FIXED');
    setDiscValue('');
    setDiscReason('');
    setIsDiscOpen(true);
  };

  const handleSubmitDiscount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBill) return;
    setIsSubmittingDisc(true);
    try {
      await billingApi.applyDiscount(selectedBill.id, {
        discountType: discType,
        value: parseFloat(discValue),
        category: discCategory,
        reason: discReason,
      });
      setIsDiscOpen(false);
      setActionMsg({ type: 'success', text: `Discount applied to ${selectedBill.billNumber}` });
      loadBills();
    } catch (err: any) {
      setActionMsg({ type: 'error', text: err.message || 'Failed to apply discount' });
    } finally {
      setIsSubmittingDisc(false);
    }
  };

  const handleOpenPatientAccount = async (patientId: string) => {
    setIsAcctOpen(true);
    setAcctLoading(true);
    try {
      const res = await billingApi.getPatientAccount(patientId);
      setAcctData(res.data || null);
    } catch (err: any) {
      setActionMsg({ type: 'error', text: err.message || 'Failed to load patient account' });
      setIsAcctOpen(false);
    } finally {
      setAcctLoading(false);
    }
  };

  const loadBills = async () => {
    setLoading(true);
    try {
      const [res, advRes] = await Promise.all([
        billingApi.getBills({
          status: filterStatus || undefined,
          billType: filterType || undefined,
          limit: 100,
        }),
        billingApi.getAdvances().catch(() => ({ meta: { patientBalances: {} } })),
      ]);
      if (res.data) setBills(res.data);
      if (advRes?.meta?.patientBalances) setPatientBalances(advRes.meta.patientBalances);
    } catch (err: any) {
      setActionMsg({ type: 'error', text: err.message || 'Failed to load invoices' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadBills();
  }, [filterStatus, filterType]);

  const handleOpenPay = (bill: any) => {
    setSelectedBill(bill);
    setPayAmount(String(bill.outstandingAmount || bill.grossTotal));
    setTransRef('');
    setIsPayOpen(true);
  };

  const loadRazorpayScript = (): Promise<boolean> => {
    return new Promise((resolve) => {
      if ((window as any).Razorpay) return resolve(true);
      const script = document.createElement('script');
      script.src = 'https://checkout.razorpay.com/v1/checkout.js';
      script.onload = () => resolve(true);
      script.onerror = () => resolve(false);
      document.body.appendChild(script);
    });
  };

  const handleOnlinePayment = async () => {
    if (!selectedBill) return;
    const orderRes = await billingApi.payOnline(selectedBill.id, parseFloat(payAmount));
    const d = orderRes.data;

    // Simulator mode (Razorpay keys not added yet): settle with a test signature
    if (!d.keyId) {
      await billingApi.verifyOnlinePayment(selectedBill.id, {
        orderId: d.orderId,
        paymentId: 'pay_simulated_' + Date.now(),
        signature: 'simulated_signature',
      });
      alert('Test-mode online payment recorded. Add Razorpay keys in the server .env to accept real payments.');
      setIsPayOpen(false);
      loadBills();
      return;
    }

    const loaded = await loadRazorpayScript();
    if (!loaded) {
      alert('Could not load Razorpay checkout. Please check the internet connection.');
      return;
    }

    const rzp = new (window as any).Razorpay({
      key: d.keyId,
      amount: Math.round(d.amount * 100),
      currency: d.currency || 'INR',
      order_id: d.orderId,
      name: 'Hospital Billing',
      description: `Bill ${d.billNumber}`,
      prefill: {
        name: d.patientName || '',
        contact: d.patientMobile || '',
      },
      handler: async (response: any) => {
        try {
          await billingApi.verifyOnlinePayment(selectedBill.id, {
            orderId: response.razorpay_order_id,
            paymentId: response.razorpay_payment_id,
            signature: response.razorpay_signature,
          });
          setIsPayOpen(false);
          loadBills();
        } catch (err: any) {
          alert(err.message || 'Payment verification failed. Please contact support with the payment ID.');
        }
      },
      modal: {
        ondismiss: () => {
          // Payment stays PENDING; staff can retry or collect another way
        },
      },
    });
    rzp.open();
  };

  const handleProcessPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBill) return;

    const moneyErr = validateMoney(payAmount, true, 'Payment amount');
    if (moneyErr || Number(payAmount) <= 0) {
      alert(moneyErr || 'Payment amount must be greater than 0');
      return;
    }

    setIsSubmittingPay(true);
    try {
      if (payMethod === 'ONLINE') {
        await handleOnlinePayment();
        return;
      }
      await billingApi.processPayment(selectedBill.id, {
        amount: parseFloat(payAmount),
        paymentMethod: payMethod,
        transactionRef: transRef || undefined,
      });
      setIsPayOpen(false);
      loadBills();
    } catch (err: any) {
      alert(err.message || 'Payment failed');
    } finally {
      setIsSubmittingPay(false);
    }
  };

  const handleFinalize = async (billId: string) => {
    try {
      setActionMsg(null);
      await billingApi.finalizeBill(billId);
      setActionMsg({ type: 'success', text: 'Invoice finalized successfully' });
      loadBills();
    } catch (err: any) {
      setActionMsg({ type: 'error', text: err.message || 'Finalization failed' });
    }
  };

  const handleApplyAdvance = async (billId: string) => {
    try {
      setActionMsg(null);
      await billingApi.applyAdvance(billId);
      setActionMsg({ type: 'success', text: 'Patient advance applied to invoice' });
      loadBills();
    } catch (err: any) {
      setActionMsg({ type: 'error', text: err.message || 'Failed to apply advance' });
    }
  };

  const handleCreateAdvance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!advPatientId || !advAmount) return;
    try {
      setActionMsg(null);
      await billingApi.createAdvance({
        patientId: advPatientId,
        amount: parseFloat(advAmount),
        paymentMethod: advMethod,
      });
      setIsAdvOpen(false);
      setAdvAmount('');
      setActionMsg({ type: 'success', text: 'Advance deposit collected successfully' });
      loadBills();
    } catch (err: any) {
      setActionMsg({ type: 'error', text: err.message || 'Failed to record advance' });
    }
  };

  const filteredBills = bills.filter((b) => {
    if (!search) return true;
    const term = search.toLowerCase();
    const num = (b.billNumber || '').toLowerCase();
    const pat = `${b.patient?.firstName || ''} ${b.patient?.lastName || ''}`.toLowerCase();
    const mrn = (b.patient?.mrn || '').toLowerCase();
    return num.includes(term) || pat.includes(term) || mrn.includes(term);
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <FileText className="w-6 h-6 text-info" />
            <h1 className="text-2xl font-bold text-text tracking-tight">Patient Invoices & Bills</h1>
          </div>
          <p className="text-text-muted mt-1">Review finalized bills, outstanding balances, and print official tax invoices</p>
        </div>
        <div className="flex gap-2">
          {canPay && (
            <Button variant="secondary" onClick={() => setIsAdvOpen(true)}>
              Collect Advance
            </Button>
          )}
          <Button variant="secondary" onClick={() => loadBills()} disabled={loading}>
            <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ?'animate-spin' : ''}`} />
            Refresh
          </Button>
        </div>
      </div>

      {actionMsg && (
        <div
          className={`p-3 rounded-lg border text-sm ${
            actionMsg.type === 'error'
              ? 'bg-critical-bg border-critical-border text-critical-text'
              : 'bg-stable-bg border-stable-border text-stable-text'
          }`}
        >
          {actionMsg.text}
        </div>
      )}

      <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
        {/* Filters */}
        <div className="p-4 border-b border-border bg-surface-subtle/60 flex flex-col sm:flex-row items-center justify-between gap-3">
          <Input
            placeholder="Search by Bill #, Patient, or MRN..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full sm:w-80 bg-surface"
          />
          <div className="flex space-x-3 w-full sm:w-auto">
            <Select
              value={filterType}
              onChange={(e) => setFilterType(e.target.value)}
              className="px-3 py-2 border border-border rounded-lg text-xs bg-surface focus:outline-none focus:ring-2 focus:ring-brand"
            >
              <option value="">All Care Types</option>
              <option value="OPD">OPD Consultation</option>
              <option value="IPD">Inpatient</option>
              <option value="EMERGENCY">Emergency Care</option>
              <option value="PHARMACY">Pharmacy</option>
            </Select>
            <Select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
              className="px-3 py-2 border border-border rounded-lg text-xs bg-surface focus:outline-none focus:ring-2 focus:ring-brand"
            >
              <option value="">All Statuses</option>
              <option value="DRAFT">Draft</option>
              <option value="INVOICED">Finalized / Invoiced</option>
              <option value="PARTIALLY_PAID">Partially Paid</option>
              <option value="PAID">Paid in Full</option>
              <option value="CANCELLED">Cancelled</option>
            </Select>
          </div>
        </div>

        {/* Invoices Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-text-muted">
            <thead className="bg-surface-subtle border-b border-border text-text-muted uppercase text-xs font-semibold">
              <tr>
                <th className="px-5 py-3.5">Bill # / Date</th>
                <th className="px-5 py-3.5">Patient</th>
                <th className="px-5 py-3.5">Type</th>
                <th className="px-5 py-3.5">Status</th>
                <th className="px-5 py-3.5 text-right">Gross Total</th>
                <th className="px-5 py-3.5 text-right">Outstanding</th>
                <th className="px-5 py-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filteredBills.map((b) => (
                <tr key={b.id} className="hover:bg-surface-subtle/60 transition-colors">
                  <td className="px-5 py-3.5">
                    <span className="font-bold font-mono text-text">{b.billNumber}</span>
                    <div className="text-xs text-text-muted">{new Date(b.billDate).toLocaleDateString()}</div>
                  </td>
                  <td className="px-5 py-3.5">
                    <div className="font-semibold text-text">
                      {b.patient?.firstName} {b.patient?.lastName}
                    </div>
                    <div className="text-xs text-text-muted font-mono">MRN: {b.patient?.mrn}</div>
                  </td>
                  <td className="px-5 py-3.5">
                    <span className="text-xs font-semibold px-2 py-0.5 rounded bg-surface-subtle text-text">
                      {b.billType}
                    </span>
                  </td>
                  <td className="px-5 py-3.5">
                    <Badge
                      variant={
                        b.status === 'PAID'
                          ? 'stable'
                          : b.status === 'INVOICED' || b.status === 'FINALIZED' || b.status === 'PARTIALLY_PAID'
                          ? 'warning'
                          : b.status === 'CANCELLED'
                          ? 'critical'
                          : 'neutral'
                      }
                      size="sm"
                    >
                      {b.status}
                    </Badge>
                  </td>
                  <td className="px-5 py-3.5 text-right font-bold text-text tabular-nums">
                    ₹{(b.grossTotal || 0).toFixed(2)}
                  </td>
                  <td className="px-5 py-3.5 text-right font-bold tabular-nums">
                    <span className={b.outstandingAmount > 0 ? 'text-critical' : 'text-text-muted'}>
                      ₹{(b.outstandingAmount || 0).toFixed(2)}
                    </span>
                  </td>
                  <td className="px-5 py-3.5 text-right space-x-2">
                    {b.status === 'DRAFT' && can('billing.bills.finalize') && (
                      <Button variant="secondary" size="sm" onClick={() => handleFinalize(b.id)}>
                        Finalize
                      </Button>
                    )}
                    {b.outstandingAmount > 0 && b.status !== 'CANCELLED' && (
                      <>
                        {canPay && (patientBalances[b.patientId] || 0) > 0 && (
                          <Button size="sm" variant="secondary" onClick={() => handleApplyAdvance(b.id)}>
                            Apply Adv (₹{patientBalances[b.patientId].toFixed(0)})
                          </Button>
                        )}
                        {canPay && (
                          <Button size="sm" onClick={() => handleOpenPay(b)}>
                            <IndianRupee className="w-3.5 h-3.5 mr-1" />
                            Pay
                          </Button>
                        )}
                        {canEdit && (
                          <Button size="sm" variant="outline" onClick={() => handleOpenDiscount(b)}>
                            Discount
                          </Button>
                        )}
                        {canEdit && b.status !== 'DRAFT' && (
                          <Button size="sm" variant="outline" onClick={() => handleOpenCreditNote(b)}>
                            Credit Note
                          </Button>
                        )}
                      </>
                    )}
                    <Button size="sm" variant="ghost" onClick={() => handleOpenPatientAccount(b.patientId)}>
                      Account
                    </Button>
                    <button
                      type="button"
                      onClick={() => billingApi.downloadInvoicePdf(b.id, `Invoice-${b.billNumber}.pdf`)}
                      className="inline-flex items-center text-xs font-semibold px-2.5 py-1.5 rounded-lg border border-border text-text hover:bg-surface-subtle cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5 mr-1" />
                      PDF
                    </button>
                    {whatsAppLink(b.patient?.mobile, billWhatsAppMessage(b)) && (
                      <a
                        href={whatsAppLink(b.patient?.mobile, billWhatsAppMessage(b))!}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center text-xs font-semibold px-2.5 py-1.5 rounded-lg border border-border text-text hover:bg-surface-subtle"
                        title="Send bill summary on WhatsApp (free)"
                      >
                        <MessageCircle className="w-3.5 h-3.5 mr-1" />
                        WhatsApp
                      </a>
                    )}
                  </td>
                </tr>
              ))}
              {filteredBills.length === 0 && !loading && (
                <tr>
                  <td colSpan={7} className="px-5 py-8 text-center text-sm text-text-muted">
                    No matching invoices found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Collect Advance Deposit Modal */}
      <Dialog isOpen={isAdvOpen} onClose={() => setIsAdvOpen(false)} title="Collect Patient Advance Deposit">
        <form onSubmit={handleCreateAdvance} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-text mb-1">Patient *</label>
            <Select
              className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-surface"
              value={advPatientId}
              onChange={(e) => setAdvPatientId(e.target.value)}
              required
            >
              <option value="">-- Choose Patient --</option>
              {Array.from(new Map(bills.filter((b) => b.patient).map((b) => [b.patientId, b.patient])).values()).map((p: any) => (
                <option key={p.id} value={p.id}>
                  {p.firstName} {p.lastName} ({p.mrn})
                </option>
              ))}
            </Select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-text mb-1">Advance Amount (₹) *</label>
            <Input type="number" step="0.01" min="1" value={advAmount} onChange={(e) => setAdvAmount(e.target.value)} required />
          </div>
          <div>
            <label className="block text-xs font-semibold text-text mb-1">Payment Method *</label>
            <Select
              className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-surface"
              value={advMethod}
              onChange={(e: any) => setAdvMethod(e.target.value)}
            >
              <option value="CASH">Cash</option>
              <option value="CARD">Card</option>
              <option value="UPI">UPI</option>
              <option value="BANK_TRANSFER">Bank Transfer</option>
            </Select>
          </div>
          <div className="flex justify-end space-x-3 pt-3 border-t border-border">
            <Button variant="secondary" type="button" onClick={() => setIsAdvOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={!advPatientId || !advAmount}>Collect Advance</Button>
          </div>
        </form>
      </Dialog>

      {/* Collect Payment Modal */}
      <Dialog isOpen={isPayOpen} onClose={() => setIsPayOpen(false)} title={`Collect Payment for ${selectedBill?.billNumber}`}>
        <form onSubmit={handleProcessPayment} className="space-y-4">
          <div className="p-3 bg-surface-subtle rounded-lg text-xs space-y-1">
            <div className="flex justify-between">
              <span className="text-text-muted">Patient:</span>
              <span className="font-semibold text-text">
                {selectedBill?.patient?.firstName} {selectedBill?.patient?.lastName} ({selectedBill?.patient?.mrn})
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-text-muted">Total Gross:</span>
              <span className="font-semibold text-text">₹{(selectedBill?.grossTotal || 0).toFixed(2)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-text-muted">Outstanding:</span>
              <span className="font-bold text-critical">₹{(selectedBill?.outstandingAmount || 0).toFixed(2)}</span>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-text mb-1">Amount to Pay (₹) *</label>
            <Input
              type="number"
              step="0.01"
              value={payAmount}
              onChange={(e) => setPayAmount(e.target.value)}
              required
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-text mb-1">Payment Method *</label>
            <Select
              className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-surface focus:outline-none focus:ring-2 focus:ring-brand"
              value={payMethod}
              onChange={(e: any) => setPayMethod(e.target.value)}
            >
              <option value="CASH">Cash</option>
              <option value="CARD">Credit / Debit Card</option>
              <option value="UPI">UPI Digital Payment</option>
              <option value="BANK_TRANSFER">Bank Wire Transfer</option>
              <option value="ONLINE">Online — Razorpay (Card / UPI / NetBanking)</option>
            </Select>
          </div>

          {payMethod !== 'ONLINE' ? (
            <div>
              <label className="block text-xs font-semibold text-text mb-1">Transaction Reference (Optional)</label>
              <Input
                value={transRef}
                onChange={(e) => setTransRef(e.target.value)}
                placeholder="e.g. Card Authorization Code or UPI Ref #"
              />
            </div>
          ) : (
            <p className="text-xs text-text-muted">
              The patient pays securely through Razorpay (card, UPI, netbanking). The
              bill updates automatically after payment.
            </p>
          )}

          <div className="flex justify-end space-x-3 pt-3 border-t border-border">
            <Button variant="secondary" type="button" onClick={() => setIsPayOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={isSubmittingPay || !payAmount}>
              {isSubmittingPay
                ? 'Processing...'
                : payMethod === 'ONLINE'
                ? 'Pay with Razorpay'
                : 'Confirm Receipt'}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Credit Note Modal */}
      <Dialog isOpen={isCnOpen} onClose={() => setIsCnOpen(false)} title={`Issue Credit Note — ${selectedBill?.billNumber || ''}`}>
        <form onSubmit={handleSubmitCreditNote} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-text mb-1">Credit Amount (INR) *</label>
            <Input
              type="number"
              step="0.01"
              min="0.01"
              max={selectedBill?.outstandingAmount}
              value={cnAmount}
              onChange={(e) => setCnAmount(e.target.value)}
              required
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-text mb-1">Adjustment Reason *</label>
            <Input
              value={cnReason}
              onChange={(e) => setCnReason(e.target.value)}
              placeholder="e.g. Tariff correction or service adjustment"
              required
            />
          </div>
          <div className="flex justify-end space-x-3 pt-3 border-t border-border">
            <Button variant="secondary" type="button" onClick={() => setIsCnOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={isSubmittingCn || !cnAmount || !cnReason}>
              {isSubmittingCn ? 'Issuing...' : 'Issue Credit Note'}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Apply Discount Modal */}
      <Dialog isOpen={isDiscOpen} onClose={() => setIsDiscOpen(false)} title={`Apply Discount — ${selectedBill?.billNumber || ''}`}>
        <form onSubmit={handleSubmitDiscount} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-text mb-1">Discount Type</label>
              <Select value={discType} onChange={(e: any) => setDiscType(e.target.value)}>
                <option value="FIXED">Fixed (INR)</option>
                <option value="PERCENTAGE">Percentage (%)</option>
              </Select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-text mb-1">Value *</label>
              <Input
                type="number"
                step="0.01"
                min="0.01"
                value={discValue}
                onChange={(e) => setDiscValue(e.target.value)}
                required
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold text-text mb-1">Category *</label>
            <Input value={discCategory} onChange={(e) => setDiscCategory(e.target.value)} required />
          </div>
          <div>
            <label className="block text-xs font-semibold text-text mb-1">Reason *</label>
            <Input value={discReason} onChange={(e) => setDiscReason(e.target.value)} required />
          </div>
          <div className="flex justify-end space-x-3 pt-3 border-t border-border">
            <Button variant="secondary" type="button" onClick={() => setIsDiscOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={isSubmittingDisc || !discValue || !discReason}>
              {isSubmittingDisc ? 'Applying...' : 'Apply Discount'}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Patient Account Statement Modal */}
      <Dialog isOpen={isAcctOpen} onClose={() => setIsAcctOpen(false)} title="Patient Financial Account Statement">
        {acctLoading ? (
          <div className="py-8 text-center text-sm text-text-muted">Loading patient account...</div>
        ) : acctData ? (
          <div className="space-y-4 text-sm">
            <div className="font-semibold text-text">
              {acctData.patient?.firstName} {acctData.patient?.lastName} ({acctData.patient?.mrn})
            </div>
            <div className="grid grid-cols-2 gap-3 bg-surface-subtle p-3 rounded-lg border border-border">
              <div>Billed: <span className="font-bold">₹{(acctData.summary?.totalBilled || 0).toFixed(2)}</span></div>
              <div>Paid: <span className="font-bold text-stable">₹{(acctData.summary?.totalPaidOnBills || 0).toFixed(2)}</span></div>
              <div>Outstanding: <span className="font-bold text-critical">₹{(acctData.summary?.outstandingAmount || 0).toFixed(2)}</span></div>
              <div>Deposit Balance: <span className="font-bold">₹{(acctData.summary?.availableDepositBalance || 0).toFixed(2)}</span></div>
            </div>
            <div className="max-h-56 overflow-y-auto border border-border rounded-lg divide-y divide-border">
              {(acctData.transactions || []).slice(0, 15).map((tx: any) => (
                <div key={tx.id} className="px-3 py-2 flex justify-between items-center text-xs">
                  <div>
                    <span className="font-semibold">{tx.type}</span> · <span className="font-mono">{tx.reference}</span>
                  </div>
                  <div className="font-mono">
                    {tx.debit > 0 ? `+₹${tx.debit.toFixed(2)}` : `-₹${tx.credit.toFixed(2)}`}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
