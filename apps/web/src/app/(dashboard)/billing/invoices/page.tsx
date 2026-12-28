'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { FileText, Download, Printer, IndianRupee, MessageCircle } from 'lucide-react';
import { billingApi, patientsApi, invalidateClientGetCache } from '@/lib/api';
import { formatDateIN, formatDateTimeIN, formatStatusLabel } from '@/lib/dateFormat';
import { useIntegrationChannels } from '@/lib/useIntegrationChannels';
import { usePermissions } from '@/lib/permissions';
import { useHospitalProfile } from '@/lib/hospitalProfile';
import { validateMoney } from '@/lib/validation';
import { whatsAppLink, billWhatsAppMessage } from '@/lib/whatsapp';
import { AutoSyncBadge } from '@/components/AutoSyncBadge';
import { Button, Badge, Dialog, Input, Select, TableSkeletonRows, ToastContainer } from '@enterprise-hms/ui';
import type { ToastMessage, ToastVariant } from '@enterprise-hms/ui';

function numberToWordsIN(amount: number): string {
  const safe = Math.max(0, Number(amount) || 0);
  const rupees = Math.floor(safe);
  const paise = Math.round((safe - rupees) * 100);
  if (rupees === 0 && paise === 0) return 'Zero Rupees Only';
  const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eighteen', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  ones[8] = 'Eight';
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const twoDigits = (x: number): string => (x < 20 ? ones[x] : `${tens[Math.floor(x / 10)]}${x % 10 ? ' ' + ones[x % 10] : ''}`).trim();
  const threeDigits = (x: number): string => (x >= 100 ? `${ones[Math.floor(x / 100)]} Hundred${x % 100 ? ' ' + twoDigits(x % 100) : ''}` : twoDigits(x)).trim();
  const intWords = (val: number) => {
    if (val === 0) return 'Zero';
    const crore = Math.floor(val / 10000000);
    const lakh = Math.floor((val % 10000000) / 100000);
    const thousand = Math.floor((val % 100000) / 1000);
    const rest = val % 1000;
    const parts: string[] = [];
    if (crore) parts.push(`${threeDigits(crore)} Crore`);
    if (lakh) parts.push(`${twoDigits(lakh)} Lakh`);
    if (thousand) parts.push(`${twoDigits(thousand)} Thousand`);
    if (rest) parts.push(threeDigits(rest));
    return parts.join(' ');
  };
  return paise > 0
    ? `Rupees ${intWords(rupees)} and ${twoDigits(paise)} Paise Only`
    : `Rupees ${intWords(rupees)} Only`;
}

function openInvoicePrintWindow(
  bill: any,
  hospitalName: string,
  hospitalGstin?: string | null,
  existingWin?: Window | null,
  hospitalAddress?: string | null
) {
  const esc = (v: any) =>
    String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  const pat = bill?.patient || {};
  const totalTax = Number(bill.totalTax ?? bill.taxAmount ?? 0);
  const cgst = Number((totalTax / 2).toFixed(2));
  const sgst = Number((totalTax - cgst).toFixed(2));
  const grossTotal = Number(bill.grossTotal ?? 0);
  const effectiveGstin = String(hospitalGstin || bill?.hospital?.gstin || '').trim();
  const hasRegisteredGstin = Boolean(effectiveGstin && effectiveGstin.toLowerCase() !== 'unregistered');
  const docHeading = totalTax > 0 && !hasRegisteredGstin
    ? 'Bill of Supply / Proforma (GSTIN Not Configured)'
    : bill.status === 'DRAFT'
      ? 'Proforma Estimate (Unfinalized Draft)'
      : 'Tax Invoice & Bill of Supply';
  const rowsHtml = (bill?.items || [])
    .map((it: any, idx: number) => {
      const desc = it.serviceName || it.description || it.chargeMaster?.name || 'Clinical Service';
      const mod = String(it.sourceModule || it.chargeCategory || it.chargeMaster?.category || '').toUpperCase();
      const hsnSac = it.hsnSacCode || it.hsnCode || (mod === 'PHARMACY' ? '3004' : '999311');
      const qty = Number(it.quantity ?? 1);
      const rate = Number(it.unitPrice ?? 0);
      const tax = Number(it.taxAmount ?? 0);
      const lineTotal =
        Number(it.lineTotal ?? it.netAmount ?? it.totalAmount ?? it.totalPrice ?? 0) ||
        Number((qty * rate + tax).toFixed(2));
      return `<tr>
        <td>${idx + 1}</td>
        <td><strong>${esc(desc)}</strong></td>
        <td>${esc(hsnSac)}</td>
        <td style="text-align:right">${esc(qty)}</td>
        <td style="text-align:right">Rs. ${rate.toFixed(2)}</td>
        <td style="text-align:right">Rs. ${tax.toFixed(2)}</td>
        <td style="text-align:right">Rs. ${lineTotal.toFixed(2)}</td>
      </tr>`;
    })
    .join('');
  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Tax Invoice - ${esc(bill.billNumber)}</title>
  <style>
    @page { size: A4; margin: 16mm; }
    body { font-family: Arial, sans-serif; color: black; font-size: 12px; line-height: 1.5; }
    .hdr { border-bottom: 2px solid black; padding-bottom: 8px; margin-bottom: 12px; display: flex; justify-content: space-between; align-items: flex-end; }
    .hdr h1 { margin: 0; font-size: 17px; }
    .meta { background: whitesmoke; padding: 10px; border-radius: 6px; margin-bottom: 14px; display: grid; grid-template-columns: 1fr 1fr; gap: 4px 16px; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; }
    th, td { border: 1px solid silver; padding: 6px 8px; text-align: left; font-size: 11px; }
    th { background: whitesmoke; text-transform: uppercase; font-size: 10px; }
    .tot { margin-top: 14px; margin-left: auto; width: 260px; font-size: 12px; }
    .tot div { display: flex; justify-content: space-between; padding: 2px 0; }
    .tot .grand { border-top: 1px solid black; font-weight: bold; font-size: 13px; padding-top: 4px; margin-top: 4px; }
  </style>
</head>
<body>
  <div class="hdr">
    <div>
      <h1>${esc(hospitalName || 'Hospital')}</h1>
      ${hospitalAddress ? `<div style="font-size:10px;color:slategray">${esc(hospitalAddress)}</div>` : ''}
      <div>${esc(docHeading)}</div>
      <div><strong>GSTIN:</strong> ${esc(hasRegisteredGstin ? effectiveGstin : 'Not Configured')} · <strong>Place of Supply:</strong> Intrastate</div>
    </div>
    <div style="text-align:right">
      <div><strong>Invoice #:</strong> ${esc(bill.billNumber)}</div>
      <div><strong>Date:</strong> ${esc(formatDateIN(bill.billDate || bill.createdAt))} · ${esc(bill.status)}</div>
    </div>
  </div>
  <div class="meta">
    <div><strong>Patient:</strong> ${esc(pat.firstName)} ${esc(pat.lastName)}</div>
    <div><strong>MRN:</strong> ${esc(pat.mrn || '—')}</div>
    <div><strong>Bill Type:</strong> ${esc(bill.billType || 'OPD')}</div>
    <div><strong>Printed:</strong> ${esc(formatDateTimeIN(new Date()))}</div>
  </div>
  <table>
    <thead><tr><th>#</th><th>Service / Charge</th><th>HSN/SAC</th><th style="text-align:right">Qty</th><th style="text-align:right">Rate</th><th style="text-align:right">GST</th><th style="text-align:right">Total</th></tr></thead>
    <tbody>${rowsHtml || '<tr><td colspan="7">No line items</td></tr>'}</tbody>
  </table>
  <div class="tot">
    <div><span>Subtotal</span><span>Rs. ${Number(bill.subTotal ?? bill.grossTotal ?? 0).toFixed(2)}</span></div>
    <div><span>Discount</span><span>-Rs. ${Number(bill.totalDiscount ?? bill.discountAmount ?? 0).toFixed(2)}</span></div>
    <div><span>CGST</span><span>Rs. ${cgst.toFixed(2)}</span></div>
    <div><span>SGST</span><span>Rs. ${sgst.toFixed(2)}</span></div>
    <div><span>IGST</span><span>Rs. 0.00</span></div>
    <div><span>Total Tax / GST</span><span>Rs. ${totalTax.toFixed(2)}</span></div>
    <div class="grand"><span>Gross Total</span><span>Rs. ${grossTotal.toFixed(2)}</span></div>
    <div><span>Paid</span><span>Rs. ${Number(bill.paidAmount ?? 0).toFixed(2)}</span></div>
    <div><strong>Balance Due</strong><strong>Rs. ${Number(bill.outstandingAmount ?? 0).toFixed(2)}</strong></div>
  </div>
  <div style="margin-top:14px;font-size:11px"><strong>Amount in Words:</strong> ${esc(numberToWordsIN(grossTotal))}</div>
  <script>window.onload = function () { window.print(); };</script>
</body>
</html>`;
  const w = existingWin || window.open('', '_blank', 'width=850,height=900');
  if (w) {
    w.document.open();
    w.document.write(html);
    w.document.close();
    return true;
  }
  return false;
}

export default function InvoicesList() {
  const { can } = usePermissions();
  const hospitalProfile = useHospitalProfile();
  const hospitalName = hospitalProfile?.name || 'Hospital';
  const hospitalGstin = (hospitalProfile as any)?.gstin || (hospitalProfile as any)?.gstNumber || null;
  const integrationChannels = useIntegrationChannels();
  const canPay = can('billing.payments.create');
  const canEdit = can('billing.bills.edit');
  const [bills, setBills] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [printingId, setPrintingId] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const pushToast = (variant: ToastVariant, title: string, description?: string) => {
    const id = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}`;
    setToasts((prev) => [...prev, { id, variant, title, description }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  };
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
  const [payError, setPayError] = useState<string | null>(null);

  // Advance Deposit Modal
  const [isAdvOpen, setIsAdvOpen] = useState(false);
  const [advPatients, setAdvPatients] = useState<any[]>([]);
  const [advPatientId, setAdvPatientId] = useState('');
  const [advAmount, setAdvAmount] = useState('');
  const [advMethod, setAdvMethod] = useState<'CASH' | 'CARD' | 'UPI' | 'BANK_TRANSFER'>('CASH');
  const [isSubmittingAdv, setIsSubmittingAdv] = useState(false);
  const [downloadingPdfId, setDownloadingPdfId] = useState<string | null>(null);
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

  // Invoice Line Items & Tax/Discount Breakdown Modal
  const [isDetailOpen, setIsDetailOpen] = useState(false);
  const [detailBill, setDetailBill] = useState<any | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const handleOpenBillDetail = async (bill: any) => {
    setDetailBill(bill);
    setIsDetailOpen(true);
    setDetailLoading(true);
    try {
      const res = await billingApi.getBill(bill.id);
      if (res?.data) setDetailBill(res.data);
    } catch {
      // Keep summary bill row already loaded
    } finally {
      setDetailLoading(false);
    }
  };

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

  const modalOpenRef = useRef(false);
  useEffect(() => {
    modalOpenRef.current = Boolean(isPayOpen || isAdvOpen || isCnOpen || isDiscOpen || isAcctOpen || isDetailOpen);
  }, [isPayOpen, isAdvOpen, isCnOpen, isDiscOpen, isAcctOpen, isDetailOpen]);

  const loadBills = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    else setRefreshing(true);
    try {
      const [res, advRes, patRes] = await Promise.all([
        billingApi.getBills({
          status: filterStatus || undefined,
          billType: filterType || undefined,
          limit: 100,
        }),
        billingApi.getAdvances().catch(() => ({ meta: { patientBalances: {} } })),
        patientsApi.list({ limit: 100 }).catch(() => ({ data: [] })),
      ]);
      if (res.data) setBills(res.data);
      if (advRes?.meta?.patientBalances) setPatientBalances(advRes.meta.patientBalances);
      if (patRes?.data) setAdvPatients(patRes.data);
      setLastUpdated(new Date());
    } catch (err: any) {
      if (!silent) setActionMsg({ type: 'error', text: err.message || 'Failed to load invoices' });
    } finally {
      if (!silent) setLoading(false);
      setRefreshing(false);
    }
  }, [filterStatus, filterType]);

  useEffect(() => {
    void loadBills();
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible' && !modalOpenRef.current) {
        void loadBills(true);
      }
    }, 10000);
    const onFocus = () => {
      if (!modalOpenRef.current) void loadBills(true);
    };
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
    };
  }, [loadBills]);

  const handleOpenPay = (bill: any) => {
    setSelectedBill(bill);
    setPayAmount(Number(bill.outstandingAmount ?? bill.grossTotal ?? 0).toFixed(2));
    setTransRef('');
    setPayError(null);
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
    if (!selectedBill || isSubmittingPay) return;
    setPayError(null);

    const moneyErr = validateMoney(payAmount, true, 'Payment amount');
    if (moneyErr || Number(payAmount) <= 0) {
      setPayError(moneyErr || 'Payment amount must be greater than 0');
      return;
    }

    setIsSubmittingPay(true);
    try {
      if (payMethod === 'ONLINE') {
        await handleOnlinePayment();
        return;
      }
      const res = await billingApi.processPayment(selectedBill.id, {
        amount: parseFloat(payAmount),
        paymentMethod: payMethod,
        transactionRef: transRef || undefined,
      });
      const updatedBill = res?.data?.bill;
      const receiptNum = res?.data?.payment?.receiptNumber;
      if (updatedBill) {
        setBills((prev) =>
          prev.map((b) =>
            b.id === updatedBill.id
              ? { ...b, ...updatedBill, outstandingAmount: updatedBill.balanceAmount ?? updatedBill.outstandingAmount ?? 0 }
              : b
          )
        );
      }
      setIsPayOpen(false);
      setActionMsg({
        type: 'success',
        text: receiptNum
          ? `Payment of ₹${parseFloat(payAmount).toFixed(2)} (${payMethod}) recorded. Receipt ${receiptNum}.`
          : `Payment of ₹${parseFloat(payAmount).toFixed(2)} recorded.`,
      });
      await loadBills();
    } catch (err: any) {
      setPayError(err?.message || 'Payment failed');
    } finally {
      setIsSubmittingPay(false);
    }
  };

  const [finalizingId, setFinalizingId] = useState<string | null>(null);

  const handleFinalize = async (billId: string) => {
    if (finalizingId) return;
    try {
      setFinalizingId(billId);
      setActionMsg(null);
      await billingApi.finalizeBill(billId);
      setBills((prev) =>
        prev.map((b) => (b.id === billId ? { ...b, status: 'INVOICED' } : b))
      );
      setActionMsg({ type: 'success', text: 'Invoice finalized successfully' });
      pushToast('success', 'Invoice finalized', 'Bill is now finalized and ready for payment collection.');
      invalidateClientGetCache('/billing');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('hms:refresh-badges'));
      }
      void loadBills();
    } catch (err: any) {
      const msg = err.message || 'Finalization failed';
      setActionMsg({ type: 'error', text: msg });
      pushToast('error', 'Finalization failed', msg);
    } finally {
      setFinalizingId(null);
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
    if (!advPatientId || !advAmount || isSubmittingAdv) return;
    try {
      setIsSubmittingAdv(true);
      setActionMsg(null);
      await billingApi.createAdvance({
        patientId: advPatientId,
        amount: parseFloat(advAmount),
        paymentMethod: advMethod,
      });
      setIsAdvOpen(false);
      setAdvAmount('');
      setActionMsg({ type: 'success', text: 'Advance deposit collected successfully' });
      pushToast('success', 'Advance collected', 'Advance deposit recorded successfully.');
      loadBills();
    } catch (err: any) {
      setActionMsg({ type: 'error', text: err.message || 'Failed to record advance' });
    } finally {
      setIsSubmittingAdv(false);
    }
  };

  const filteredBills = bills.filter((b) => {
    if (filterType && b.billType !== filterType) return false;
    if (!search) return true;
    const term = search.trim().toLowerCase();
    const num = (b.billNumber || '').toLowerCase();
    const pat = `${b.patient?.firstName || ''} ${b.patient?.lastName || ''}`.toLowerCase();
    const mrn = (b.patient?.mrn || '').toLowerCase();
    const gross = String(Number(b.grossTotal || 0).toFixed(2));
    const grossInt = String(Math.round(Number(b.grossTotal || 0)));
    const outstanding = String(Number(b.outstandingAmount || 0).toFixed(2));
    const paid = String(Number(b.paidAmount || 0).toFixed(2));
    const numericTerm = term.replace(/[,₹\s]/g, '');
    const amountMatch =
      numericTerm.length > 0 &&
      (gross.includes(numericTerm) ||
        grossInt === numericTerm ||
        outstanding.includes(numericTerm) ||
        paid.includes(numericTerm));
    return num.includes(term) || pat.includes(term) || mrn.includes(term) || amountMatch;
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
        <div className="flex flex-wrap items-center gap-2">
          <AutoSyncBadge
            lastUpdated={lastUpdated}
            refreshing={loading || refreshing}
            onRefresh={() => void loadBills()}
            intervalSeconds={10}
          />
          {canPay && (
            <Button variant="secondary" onClick={() => setIsAdvOpen(true)}>
              Collect Advance
            </Button>
          )}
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
        {loading && bills.length === 0 ? (
          <TableSkeletonRows rows={5} cols={7} />
        ) : (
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
                    <div className="text-xs text-text-muted">{formatDateIN(b.billDate)}</div>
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
                    {Array.isArray(b.items) && b.items.length > 0 && (
                      <div className="text-[11px] text-text-muted mt-1 truncate max-w-[200px]" title={b.items.map((it: any) => it.serviceName).filter(Boolean).join(', ')}>
                        {b.items.slice(0, 2).map((it: any) => it.serviceName).filter(Boolean).join(', ')}
                        {b.items.length > 2 ? ` +${b.items.length - 2}` : ''}
                      </div>
                    )}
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
                      {formatStatusLabel(b.status)}
                    </Badge>
                  </td>
                  <td className="px-5 py-3.5 text-right font-bold text-text tabular-nums">
                    ₹{(b.grossTotal || 0).toFixed(2)}
                  </td>
                  <td className="px-5 py-3.5 text-right font-bold tabular-nums">
                    {b.status === 'DRAFT' ? (
                      <span className="text-xs font-normal text-text-muted">Draft (Not AR)</span>
                    ) : (
                      <span className={b.outstandingAmount > 0 ? 'text-critical' : 'text-text-muted'}>
                        ₹{(b.outstandingAmount || 0).toFixed(2)}
                      </span>
                    )}
                  </td>
                  <td className="px-5 py-3.5 text-right space-x-2">
                    {b.status === 'DRAFT' && can('billing.bills.finalize') && (
                      <Button
                        variant="secondary"
                        size="sm"
                        isLoading={finalizingId === b.id}
                        disabled={finalizingId === b.id}
                        onClick={() => handleFinalize(b.id)}
                      >
                        {finalizingId === b.id ? 'Finalizing...' : 'Finalize'}
                      </Button>
                    )}
                    {b.outstandingAmount > 0 && b.status === 'DRAFT' && canEdit && (
                      <Button size="sm" variant="outline" onClick={() => handleOpenDiscount(b)}>
                        Draft Discount
                      </Button>
                    )}
                    {b.outstandingAmount > 0 && b.status !== 'CANCELLED' && b.status !== 'DRAFT' && (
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
                          <Button size="sm" variant="outline" onClick={() => handleOpenCreditNote(b)}>
                            Credit Note
                          </Button>
                        )}
                      </>
                    )}
                    <Button size="sm" variant="outline" onClick={() => handleOpenBillDetail(b)}>
                      Details
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => handleOpenPatientAccount(b.patientId)}>
                      Account
                    </Button>
                    <button
                      type="button"
                      disabled={printingId === b.id}
                      onClick={async () => {
                        if (printingId) return;
                        const printWin = window.open('', '_blank', 'width=850,height=900');
                        if (!printWin) {
                          pushToast('error', 'Popup Blocked', 'Please allow popups to print the invoice.');
                          return;
                        }
                        try {
                          printWin.document.open();
                          printWin.document.write('<!doctype html><html><body style="font-family:sans-serif;padding:24px;color:darkslategray">Preparing invoice print preview...</body></html>');
                          printWin.document.close();
                        } catch {
                          // ignore cross-origin/popup write quirks
                        }
                        setPrintingId(b.id);
                        try {
                          const fullRes = await Promise.race([
                            billingApi.getBill(b.id).catch(() => null),
                            new Promise<null>((resolve) => setTimeout(() => resolve(null), 2500)),
                          ]);
                          openInvoicePrintWindow(
                            fullRes?.data || b,
                            hospitalName,
                            hospitalGstin,
                            printWin,
                            (hospitalProfile as any)?.address || null
                          );
                        } finally {
                          setPrintingId(null);
                        }
                      }}
                      className="inline-flex items-center text-xs font-semibold px-2.5 py-1.5 rounded-lg border border-border text-text hover:bg-surface-subtle cursor-pointer disabled:opacity-50"
                    >
                      <Printer className="w-3.5 h-3.5 mr-1" />
                      {printingId === b.id ? 'Opening...' : 'Print'}
                    </button>
                    <button
                      type="button"
                      disabled={downloadingPdfId === b.id}
                      onClick={async () => {
                        if (downloadingPdfId) return;
                        setDownloadingPdfId(b.id);
                        try {
                          const patSlug = `${b.patient?.firstName || ''}-${b.patient?.lastName || ''}`
                            .trim()
                            .replace(/[^a-zA-Z0-9-]+/g, '-')
                            .replace(/^-|-$/g, '');
                          const fileName = patSlug ? `Invoice-${b.billNumber}-${patSlug}.pdf` : `Invoice-${b.billNumber}.pdf`;
                          const out = await billingApi.downloadInvoicePdf(b.id, fileName);
                          const kb = out ? ` (${(out.sizeBytes / 1024).toFixed(1)} KB)` : '';
                          const confirmText = `Invoice PDF downloaded: ${out?.filename || fileName}${kb}`;
                          setActionMsg({ type: 'success', text: confirmText });
                          pushToast('success', 'Invoice PDF Downloaded', confirmText);
                        } catch (err: any) {
                          setActionMsg({ type: 'error', text: err?.message || 'Failed to download invoice PDF' });
                          pushToast('error', 'PDF Download Failed', err?.message || 'Could not download invoice PDF');
                        } finally {
                          setDownloadingPdfId(null);
                        }
                      }}
                      className="inline-flex items-center text-xs font-semibold px-2.5 py-1.5 rounded-lg border border-border text-text hover:bg-surface-subtle cursor-pointer disabled:opacity-50"
                    >
                      <Download className="w-3.5 h-3.5 mr-1" />
                      {downloadingPdfId === b.id ? 'Downloading...' : 'PDF'}
                    </button>
                    {integrationChannels.whatsapp && whatsAppLink(b.patient?.mobile, billWhatsAppMessage(b)) && (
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
        )}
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
              {Array.from(
                new Map(
                  [...advPatients, ...bills.filter((b) => b.patient).map((b) => b.patient)].map((p: any) => [p.id, p])
                ).values()
              ).map((p: any) => (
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
            <Button variant="secondary" type="button" onClick={() => setIsAdvOpen(false)} disabled={isSubmittingAdv}>Cancel</Button>
            <Button type="submit" isLoading={isSubmittingAdv} disabled={isSubmittingAdv || !advPatientId || !advAmount}>Collect Advance</Button>
          </div>
        </form>
      </Dialog>

      {/* Collect Payment Modal */}
      <Dialog isOpen={isPayOpen} onClose={() => setIsPayOpen(false)} title={`Collect Payment for ${selectedBill?.billNumber}`}>
        <form onSubmit={handleProcessPayment} className="space-y-4">
          {payError && (
            <div className="p-3 rounded-lg bg-critical-bg border border-critical-border text-critical-text text-xs">
              {payError}
            </div>
          )}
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
              max={Number(selectedBill?.outstandingAmount || 0).toFixed(2)}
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
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 bg-surface-subtle p-3 rounded-lg border border-border">
              <div>Billed (Gross): <span className="font-bold">₹{(acctData.summary?.totalBilled || 0).toFixed(2)}</span></div>
              <div>Discounts: <span className="font-bold text-stable">−₹{(acctData.summary?.totalDiscounts || 0).toFixed(2)}</span></div>
              <div>Tax / GST: <span className="font-bold">₹{(acctData.summary?.totalTax || 0).toFixed(2)}</span></div>
              <div>Paid: <span className="font-bold text-stable">₹{(acctData.summary?.totalPaidOnBills || 0).toFixed(2)}</span></div>
              <div>Outstanding: <span className="font-bold text-critical">₹{(acctData.summary?.outstandingAmount || 0).toFixed(2)}</span></div>
              <div>Deposit Balance: <span className="font-bold">₹{(acctData.summary?.availableDepositBalance || 0).toFixed(2)}</span></div>
            </div>
            {(acctData.bills || []).length > 0 && (
              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-text-muted uppercase">Invoice Breakdown</p>
                <div className="max-h-40 overflow-y-auto border border-border rounded-lg divide-y divide-border">
                  {(acctData.bills || []).map((ab: any) => (
                    <div key={ab.id} className="px-3 py-2 flex items-center justify-between text-xs">
                      <div>
                        <span className="font-mono font-semibold text-text">{ab.billNumber}</span>
                        <span className="text-text-muted ml-2">({ab.status})</span>
                      </div>
                      <div className="text-right tabular-nums text-text-muted">
                        Gross ₹{Number(ab.grossTotal || 0).toFixed(2)}
                        {Number(ab.discountAmount || 0) > 0 && ` · Disc −₹${Number(ab.discountAmount).toFixed(2)}`}
                        {Number(ab.taxAmount || 0) > 0 && ` · GST ₹${Number(ab.taxAmount).toFixed(2)}`}
                        {' · '}
                        <strong className="text-text">Net ₹{Number(ab.netPayable ?? ab.grossTotal ?? 0).toFixed(2)}</strong>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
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

      {/* Invoice Line Items & Tax/Discount Breakdown Modal */}
      <Dialog
        isOpen={isDetailOpen}
        onClose={() => setIsDetailOpen(false)}
        title={`Invoice Details — ${detailBill?.billNumber || ''}`}
        maxWidth="2xl"
      >
        {detailLoading && !detailBill?.items ? (
          <div className="py-8 text-center text-sm text-text-muted">Loading invoice line items...</div>
        ) : detailBill ? (
          <div className="space-y-4 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 bg-surface-subtle p-3 rounded-lg border border-border text-xs">
              <div>
                <div className="font-semibold text-text">
                  {detailBill.patient?.firstName} {detailBill.patient?.lastName} ({detailBill.patient?.mrn || 'N/A'})
                </div>
                <div className="text-text-muted">
                  Type: {detailBill.billType || 'OPD'} · Created {detailBill.createdAt ? formatDateTimeIN(detailBill.createdAt) : '-'}
                </div>
              </div>
              <Badge variant={detailBill.status === 'PAID' ? 'stable' : detailBill.status === 'CANCELLED' ? 'critical' : 'warning'}>
                {detailBill.status}
              </Badge>
            </div>

            <div className="border border-border rounded-lg overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-surface-subtle border-b border-border text-text-muted uppercase font-semibold">
                    <tr>
                      <th className="px-3 py-2">Charge / Service</th>
                      <th className="px-3 py-2 text-right">Qty</th>
                      <th className="px-3 py-2 text-right">Unit Price</th>
                      <th className="px-3 py-2 text-right">Tax / GST</th>
                      <th className="px-3 py-2 text-right">Discount</th>
                      <th className="px-3 py-2 text-right">Line Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {(detailBill.items || []).length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-3 py-4 text-center text-text-muted">
                          No line items recorded on this bill.
                        </td>
                      </tr>
                    ) : (
                      (detailBill.items || []).map((it: any) => (
                        <tr key={it.id}>
                          <td className="px-3 py-2">
                            <div className="font-medium text-text">{it.serviceName || it.description || it.chargeMaster?.name || 'Service Charge'}</div>
                            {(it.sourceModule || it.category) && (
                              <div className="text-[11px] text-text-muted">{it.sourceModule || it.category}</div>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums">{it.quantity ?? 1}</td>
                          <td className="px-3 py-2 text-right tabular-nums">₹{Number(it.unitPrice || 0).toFixed(2)}</td>
                          <td className="px-3 py-2 text-right tabular-nums">₹{Number(it.taxAmount || 0).toFixed(2)}</td>
                          <td className="px-3 py-2 text-right tabular-nums">₹{Number(it.discountAmount || 0).toFixed(2)}</td>
                          <td className="px-3 py-2 text-right font-semibold tabular-nums">
                            ₹{Number(it.lineTotal ?? it.netAmount ?? it.totalAmount ?? it.amount ?? 0).toFixed(2)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="bg-surface-subtle border border-border rounded-lg p-3 space-y-1.5 text-xs">
              <div className="flex justify-between">
                <span className="text-text-muted">Gross Subtotal</span>
                <span className="font-mono font-medium">₹{Number(detailBill.subTotal ?? detailBill.grossTotal ?? 0).toFixed(2)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-text-muted">
                  Discount {detailBill.discountReason ? `(${detailBill.discountReason})` : ''}
                </span>
                <span className="font-mono text-stable">−₹{Number(detailBill.totalDiscount ?? detailBill.discountAmount ?? 0).toFixed(2)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-text-muted">Tax / GST</span>
                <span className="font-mono">₹{Number(detailBill.totalTax ?? detailBill.taxAmount ?? 0).toFixed(2)}</span>
              </div>
              <div className="flex justify-between pt-1.5 border-t border-border font-semibold text-sm">
                <span>Net Payable</span>
                <span className="font-mono">₹{Number(detailBill.netPayable ?? detailBill.grossTotal ?? 0).toFixed(2)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-text-muted">Amount Paid</span>
                <span className="font-mono text-stable">₹{Number(detailBill.paidAmount || 0).toFixed(2)}</span>
              </div>
              <div className="flex justify-between font-bold">
                <span>Outstanding Balance</span>
                <span className={`font-mono ${Number(detailBill.outstandingAmount || 0) > 0 ? 'text-critical' : 'text-stable'}`}>
                  ₹{Number(detailBill.outstandingAmount || 0).toFixed(2)}
                </span>
              </div>
            </div>
          </div>
        ) : null}
      </Dialog>

      <ToastContainer
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </div>
  );
}
