'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import {
  Button,
  Badge,
  Dialog,
  Input,
  Select,
  EmptyState,
  ErrorState,
  Skeleton,
  ToastContainer,
  ToastMessage,
} from '@enterprise-hms/ui';
import {
  Pill,
  FileText,
  AlertTriangle,
  AlertOctagon,
  ShoppingCart,
  CheckCircle2,
  Plus,
  Trash2,
  Printer,
} from 'lucide-react';
import { pharmacyApi, inventoryApi, settingsApi } from '@/lib/api';
import { formatDateTimeIN } from '@/lib/dateFormat';
import { usePermissions } from '@/lib/permissions';
import { useHospitalProfile } from '@/lib/hospitalProfile';
import { AutoSyncBadge } from '@/components/AutoSyncBadge';

function openPharmacyDispensingPrintWindow(disp: any, hospitalName: string, isPos = false, hospitalGstin?: string | null) {
  const esc = (v: any) =>
    String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  const patName = isPos
    ? disp.customerName || 'Walk-in Customer'
    : `${disp.patient?.firstName || ''} ${disp.patient?.lastName || ''}`.trim() || 'Patient';
  const rows = (disp.items || [])
    .map((it: any, idx: number) => {
      const baseName = it.product?.name || it.productName || it.medicineName || 'Medication';
      const strength = it.strength || it.product?.strength || it.dosage || '';
      const label =
        strength && !baseName.toLowerCase().includes(String(strength).toLowerCase())
          ? `${baseName} ${strength}`
          : baseName;
      const route = it.route ? ` (${it.route})` : '';
      const batchNo = it.batchNumber || it.batch?.batchNumber || 'FEFO';
      const expRaw = it.expiryDate || it.batch?.expiryDate;
      const expStr = expRaw ? ` (Exp: ${formatDateTimeIN(expRaw).split(',')[0]})` : '';
      return `<tr>
        <td>${idx + 1}</td>
        <td><strong>${esc(label)}${esc(route)}</strong></td>
        <td>${esc(batchNo)}${esc(expStr)}</td>
        <td style="text-align:right">${esc(it.quantity)}</td>
        <td style="text-align:right">Rs. ${Number(it.totalPrice ?? (Number(it.unitPrice || 0) * Number(it.quantity || 1))).toFixed(2)}</td>
      </tr>`;
    })
    .join('');
  const taxAmt = Number(disp.taxAmount ?? disp.totalTax ?? 0);
  const cgst = Number((taxAmt / 2).toFixed(2));
  const sgst = Number((taxAmt - cgst).toFixed(2));
  const pharmacistName = disp.dispensedBy
    ? `${disp.dispensedBy.firstName || ''} ${disp.dispensedBy.lastName || ''}`.trim()
    : 'Licensed Pharmacist';
  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Pharmacy Receipt - ${esc(disp.receiptNumber || (disp.id ? disp.id.slice(0, 8).toUpperCase() : 'PHM'))}</title>
  <style>
    @page { size: A5; margin: 14mm; }
    body { font-family: Arial, sans-serif; color: black; font-size: 11px; line-height: 1.5; }
    .hdr { border-bottom: 2px solid black; padding-bottom: 6px; margin-bottom: 10px; }
    .hdr h1 { margin: 0; font-size: 15px; }
    .meta { background: whitesmoke; padding: 8px; border-radius: 4px; margin-bottom: 10px; }
    table { width: 100%; border-collapse: collapse; margin-top: 6px; }
    th, td { border: 1px solid silver; padding: 5px 6px; text-align: left; }
    th { background: whitesmoke; font-size: 10px; text-transform: uppercase; }
    .tot { margin-top: 10px; text-align: right; font-weight: bold; font-size: 12px; }
  </style>
</head>
<body>
  <div class="hdr">
    <h1>${esc(hospitalName || 'Hospital')} — Pharmacy Dispensing Receipt</h1>
    ${hospitalGstin ? `<div><strong>GSTIN:</strong> ${esc(hospitalGstin)}</div>` : ''}
    <div>${disp.receiptNumber ? `Receipt: ${esc(disp.receiptNumber)} · ` : ''}Date: ${esc(formatDateTimeIN(disp.createdAt || new Date()))}</div>
  </div>
  <div class="meta">
    <div><strong>Customer / Patient:</strong> ${esc(patName)}${disp.patient?.mrn ? ` (MRN: ${esc(disp.patient.mrn)})` : ''}</div>
    <div><strong>Dispensed By:</strong> ${esc(pharmacistName)}</div>
    ${disp.paymentMethod ? `<div><strong>Payment Mode:</strong> ${esc(disp.paymentMethod)}</div>` : ''}
  </div>
  <table>
    <thead><tr><th>#</th><th>Item (Strength / Route)</th><th>Batch &amp; Expiry</th><th style="text-align:right">Qty</th><th style="text-align:right">Amount</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="5">No items</td></tr>'}</tbody>
  </table>
  <div class="tot">
    ${taxAmt > 0 ? `<div style="font-weight:normal;font-size:10px">CGST: Rs. ${cgst.toFixed(2)} | SGST: Rs. ${sgst.toFixed(2)} (HSN 3004)</div>` : ''}
    <div>Total: Rs. ${Number(disp.totalAmount || 0).toFixed(2)}</div>
  </div>
  <script>window.onload = function () { window.print(); };</script>
</body>
</html>`;
  const w = window.open('', '_blank', 'width=760,height=820');
  if (w) {
    w.document.open();
    w.document.write(html);
    w.document.close();
    return true;
  }
  return false;
}

export default function PharmacyDashboard() {
  const { can, ready: permsReady } = usePermissions();
  const hospitalProfile = useHospitalProfile();
  const hospitalName = hospitalProfile?.name || 'Hospital';
  const hospitalGstin = (hospitalProfile as any)?.gstin || (hospitalProfile as any)?.gstNumber || null;
  const canDispense = can('pharmacy.dispense');
  const canPos = can('pharmacy.pos');
  const [dispensings, setDispensings] = useState<any[]>([]);
  const [queueCount, setQueueCount] = useState<number>(0);
  const [inventoryAlerts, setInventoryAlerts] = useState<{ lowStock: any[]; expiringBatches: any[] }>({
    lowStock: [],
    expiringBatches: [],
  });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Walk-in POS Sale Modal State
  const [isPosOpen, setIsPosOpen] = useState(false);
  const [isSubmittingPos, setIsSubmittingPos] = useState(false);
  const [products, setProducts] = useState<any[]>([]);
  const [locations, setLocations] = useState<any[]>([]);
  const [posForm, setPosForm] = useState({
    customerName: 'Walk-in Customer',
    customerPhone: '',
    locationId: '',
    paymentMethod: 'CASH' as 'CASH' | 'CARD' | 'UPI',
  });
  const [posItems, setPosItems] = useState<{ productId: string; quantity: number }[]>([]);
  const [currentItem, setCurrentItem] = useState({ productId: '', quantity: '1' });
  const [posSuccess, setPosSuccess] = useState<any | null>(null);
  const [posError, setPosError] = useState<string | null>(null);
  const [gstPercent, setGstPercent] = useState<number>(0);
  const [returnTarget, setReturnTarget] = useState<any | null>(null);
  const [viewBillTarget, setViewBillTarget] = useState<any | null>(null);
  const [returnReason, setReturnReason] = useState('Patient medication return');
  const [isReturning, setIsReturning] = useState(false);
  
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const toastSeqRef = React.useRef(0);
  const addToast = useCallback((toast: Omit<ToastMessage, 'id'>) => {
    toastSeqRef.current += 1;
    const id = `toast-${Date.now()}-${toastSeqRef.current}`;
    setToasts((prev) => {
      if (prev.some((t) => t.title === toast.title && t.description === toast.description)) {
        return prev;
      }
      return [...prev, { ...toast, id }];
    });
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5000);
  }, []);

  const canInventoryView = can('inventory.view');
  const canReadSettings = can('settings.update') || can('settings.read');

  const hasLoadedOnceRef = React.useRef(false);
  const loadData = useCallback(async (silent = false) => {
    if (!permsReady) return;
    try {
      if (!silent && !hasLoadedOnceRef.current) setLoading(true);
      setError(null);
      const [dispRes, queueRes, alertsRes, prodsRes, locsRes, settingsRes, tenantSettingsRes] = await Promise.all([
        pharmacyApi.getDispensings().catch(() => ({ data: [] })),
        pharmacyApi.getQueue().catch(() => ({ data: [] })),
        canInventoryView
          ? inventoryApi.getAlerts().catch(() => ({ data: { lowStock: [], expiringBatches: [] } }))
          : Promise.resolve({ data: { lowStock: [], expiringBatches: [] } }),
        canInventoryView ? inventoryApi.listItems().catch(() => ({ data: [] })) : Promise.resolve({ data: [] }),
        canInventoryView ? inventoryApi.listLocations().catch(() => ({ data: [] })) : Promise.resolve({ data: [] }),
        canReadSettings ? settingsApi.getSettings('hospital').catch(() => ({ data: [] })) : Promise.resolve({ data: [] }),
        canReadSettings ? settingsApi.getSettings('system').catch(() => ({ data: [] })) : Promise.resolve({ data: [] }),
      ]);

      setDispensings(dispRes.data || []);
      setQueueCount(queueRes.data ? queueRes.data.length : 0);
      setInventoryAlerts(alertsRes.data || { lowStock: [], expiringBatches: [] });
      const prodList = prodsRes.data || [];
      setProducts(prodList);
      const findGst = (rows: any) =>
        Array.isArray(rows) ? rows.find((s: any) => s.key === 'billing.gstPercent') : null;
      const gstRow = findGst(settingsRes?.data) || findGst(tenantSettingsRes?.data);
      const parsedGst = Number(gstRow?.value || 0);
      setGstPercent(Number.isFinite(parsedGst) && parsedGst > 0 ? Math.min(100, parsedGst) : 0);
      const locList = locsRes.data || [];
      setLocations(locList);
      if (locList.length > 0) {
        const pharmacyLocId = locList.find((l: any) => l.type === 'PHARMACY')?.id;
        // Prefer the location that holds the most active stock so POS catalog matches Inventory
        const stockByLoc = new Map<string, number>();
        for (const p of prodList) {
          for (const b of p.batches || []) {
            if (b.locationId && Number(b.availableQty ?? b.quantityAvailable ?? 0) > 0) {
              stockByLoc.set(b.locationId, (stockByLoc.get(b.locationId) || 0) + Number(b.availableQty ?? b.quantityAvailable ?? 0));
            }
          }
        }
        const highestStockLocId = Array.from(stockByLoc.entries()).sort((a, b) => b[1] - a[1])[0]?.[0];
        const defaultLocId =
          (pharmacyLocId && (stockByLoc.get(pharmacyLocId) || 0) > 0 ? pharmacyLocId : null) ||
          highestStockLocId ||
          pharmacyLocId ||
          locList[0].id;
        setPosForm((prev) => (prev.locationId ? prev : { ...prev, locationId: defaultLocId }));
      }
      hasLoadedOnceRef.current = true;
      setLastUpdated(new Date());
    } catch (err: any) {
      if (!silent) setError(err?.message || 'Failed to load pharmacy data');
    } finally {
      if (!silent) setLoading(false);
      setRefreshing(false);
    }
  }, [permsReady, canInventoryView, canReadSettings]);

  const modalOpenRef = React.useRef(false);
  useEffect(() => {
    modalOpenRef.current = Boolean(isPosOpen || returnTarget);
  }, [isPosOpen, returnTarget]);

  useEffect(() => {
    void loadData();
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible' && !modalOpenRef.current) {
        setRefreshing(true);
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

  const getLocationStock = (prod: any, locId: string) => {
    if (!prod) return 0;
    if (Array.isArray(prod.batches) && prod.batches.length > 0) {
      return prod.batches
        .filter((b: any) => !locId || b.locationId === locId)
        .reduce((sum: number, b: any) => sum + (b.availableQty || 0), 0);
    }
    return prod.totalStock || 0;
  };

  const handleAddItem = () => {
    if (!currentItem.productId) {
      addToast({ title: 'Validation Error', description: 'Please select a product', variant: 'error' });
      return;
    }
    const qty = parseInt(currentItem.quantity, 10);
    if (!qty || qty < 1) {
      addToast({ title: 'Validation Error', description: 'Quantity must be at least 1', variant: 'error' });
      return;
    }
    const prod = products.find(p => p.id === currentItem.productId);
    const availableAtLoc = getLocationStock(prod, posForm.locationId);
    if (prod && qty > availableAtLoc) {
      addToast({ title: 'Validation Error', description: `Cannot exceed available stock of ${availableAtLoc} at selected location`, variant: 'error' });
      return;
    }

    setPosItems(prev => {
      const existing = prev.find(i => i.productId === currentItem.productId);
      if (existing) {
        return prev.map(i => i.productId === currentItem.productId ? { ...i, quantity: i.quantity + qty } : i);
      }
      return [...prev, { productId: currentItem.productId, quantity: qty }];
    });
    setCurrentItem({ productId: '', quantity: '1' });
  };

  const handlePosSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingPos) return;
    setPosError(null);
    if (!posForm.locationId) {
      const msg = 'Dispensing location is required.';
      setPosError(msg);
      addToast({ title: 'Validation Error', description: msg, variant: 'error' });
      return;
    }
    if (!posForm.customerName.trim()) {
      const msg = 'Customer name is required.';
      setPosError(msg);
      addToast({ title: 'Validation Error', description: msg, variant: 'error' });
      return;
    }

    let itemsToSubmit = [...posItems];
    if (itemsToSubmit.length === 0 && currentItem.productId) {
      const qty = parseInt(currentItem.quantity, 10) || 1;
      const prod = products.find((p) => p.id === currentItem.productId);
      const availableAtLoc = getLocationStock(prod, posForm.locationId);
      if (prod && qty > availableAtLoc) {
        const msg = `Cannot exceed available stock of ${availableAtLoc} at selected location`;
        setPosError(msg);
        addToast({ title: 'Validation Error', description: msg, variant: 'error' });
        return;
      }
      itemsToSubmit = [{ productId: currentItem.productId, quantity: qty }];
    }

    if (itemsToSubmit.length === 0) {
      const msg = 'Please select and add at least one medicine item.';
      setPosError(msg);
      addToast({ title: 'Validation Error', description: msg, variant: 'error' });
      return;
    }

    try {
      setIsSubmittingPos(true);
      const res = await pharmacyApi.posSale({
        customerName: posForm.customerName.trim(),
        customerPhone: posForm.customerPhone.trim() || undefined,
        locationId: posForm.locationId,
        paymentMethod: posForm.paymentMethod,
        items: itemsToSubmit,
      });
      setPosSuccess(res.data);
      setPosItems([]);
      setCurrentItem({ productId: '', quantity: '1' });
      addToast({ title: 'Success', description: 'Sale completed successfully', variant: 'success' });
      await loadData();
    } catch (err: any) {
      const msg = err?.message || 'Unknown error occurred';
      setPosError(msg);
      addToast({ title: 'POS Sale Failed', description: msg, variant: 'error' });
    } finally {
      setIsSubmittingPos(false);
    }
  };

  const handleReturnAll = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!returnTarget) return;
    setIsReturning(true);
    try {
      await pharmacyApi.returnMedications({
        dispensingId: returnTarget.id,
        items: (returnTarget.items || []).map((it: any) => ({
          productId: it.productId,
          batchId: it.batchId,
          quantity: it.quantity,
          reason: returnReason,
        })),
      });
      setReturnTarget(null);
      addToast({ title: 'Returned', description: 'Medication stock restored to batch', variant: 'success' });
      await loadData();
    } catch (err: any) {
      addToast({ title: 'Return Failed', description: err?.message || 'Return failed', variant: 'error' });
    } finally {
      setIsReturning(false);
    }
  };

  const revenueTotal = dispensings.reduce((sum, d) => sum + (d.totalAmount || 0), 0);

  return (
    <div className="space-y-6">
      <ToastContainer toasts={toasts} onDismiss={(id) => setToasts(t => t.filter(x => x.id !== id))} />
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <Pill className="w-6 h-6 text-stable" />
            <h1 className="text-2xl font-bold text-text tracking-tight">Pharmacy & Dispensing</h1>
          </div>
          <p className="text-text-muted mt-1">
            Prescription queue fulfillment, FEFO batch picking, walk-in POS, and stock control.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <AutoSyncBadge
            lastUpdated={lastUpdated}
            refreshing={loading || refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void loadData(true);
            }}
            intervalSeconds={10}
          />
          {canPos && (
            <Button variant="secondary" onClick={() => { setPosSuccess(null); setPosError(null); setIsPosOpen(true); }}>
              <ShoppingCart className="w-4 h-4 mr-1.5" />
              Walk-in POS Sale
            </Button>
          )}
          <Link href="/pharmacy/prescriptions">
            <Button variant="primary">
              <FileText className="w-4 h-4 mr-1.5" />
              Prescription Queue ({queueCount})
            </Button>
          </Link>
        </div>
      </div>

      {permsReady && !canDispense && !canPos && (
        <div className="p-3 bg-info-bg/50 border border-info-border rounded-xl text-xs text-info-text flex items-center justify-between gap-2">
          <span>
            Supervisory read-only view: Dispensing prescriptions and OTC POS sales require a <strong>Pharmacist</strong> role.
          </span>
          <Link href="/users" className="font-semibold underline shrink-0">
            Manage Roles &rarr;
          </Link>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-surface p-5 rounded-xl border border-border shadow-sm">
          <span className="text-xs font-semibold text-text-muted uppercase">Prescriptions Waiting</span>
          {loading && dispensings.length === 0 ? (
            <Skeleton className="h-9 w-16 mt-2" />
          ) : (
            <div className="text-3xl font-bold text-text mt-1 tabular-nums">{queueCount}</div>
          )}
          <span className="text-xs text-info font-medium">Pending fulfillment</span>
        </div>

        <div className="bg-surface p-5 rounded-xl border border-border shadow-sm">
          <span className="text-xs font-semibold text-text-muted uppercase">Total Dispensed Value</span>
          {loading && dispensings.length === 0 ? (
            <Skeleton className="h-9 w-28 mt-2" />
          ) : (
            <div className="text-3xl font-bold text-stable mt-1 tabular-nums">
              ₹{revenueTotal.toFixed(2)}
            </div>
          )}
          <span className="text-xs text-text-muted font-medium">
            {loading && dispensings.length === 0 ? 'Loading transactions...' : `${dispensings.length} completed transactions`}
          </span>
        </div>

        <div className="bg-surface p-5 rounded-xl border border-warning-border shadow-sm bg-warning-bg/30">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-warning-text uppercase">Low Stock Alerts</span>
            <AlertTriangle className="w-4 h-4 text-warning" />
          </div>
          {loading && dispensings.length === 0 ? (
            <Skeleton className="h-9 w-16 mt-2" />
          ) : (
            <div className="text-3xl font-bold text-warning-text mt-1 tabular-nums">
              {inventoryAlerts.lowStock.length}
            </div>
          )}
          <span className="text-xs text-warning font-medium">At or below reorder level</span>
        </div>

        <div className="bg-surface p-5 rounded-xl border border-critical-border shadow-sm bg-critical-bg/30">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-critical-text uppercase">Near Expiry (&lt;90d)</span>
            <AlertOctagon className="w-4 h-4 text-critical" />
          </div>
          {loading && dispensings.length === 0 ? (
            <Skeleton className="h-9 w-16 mt-2" />
          ) : (
            <div className="text-3xl font-bold text-critical-text mt-1 tabular-nums">
              {inventoryAlerts.expiringBatches.length}
            </div>
          )}
          <span className="text-xs text-critical font-medium">Batches requiring FEFO priority</span>
        </div>
      </div>

      {/* Main Dispensings Feed */}
      {loading && dispensings.length === 0 ? (
        <div className="space-y-3 bg-surface p-6 rounded-xl border border-border">
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : error ? (
        <ErrorState title="Failed to load pharmacy data" message={error} onRetry={loadData} />
      ) : dispensings.length === 0 ? (
        <EmptyState
          title="No Dispensings Recorded"
          description="Dispense medications from the prescription queue or perform a walk-in OTC POS sale."
          actionLabel="Open Prescription Queue"
          onAction={() => window.location.href = '/pharmacy/prescriptions'}
        />
      ) : (
        <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
          <div className="p-4 border-b border-border bg-surface-subtle/70 flex justify-between items-center">
            <h3 className="font-semibold text-text">Recent Pharmacy Dispensings</h3>
            <span className="text-xs text-text-muted">{dispensings.length} records</span>
          </div>

          <div className="divide-y divide-border">
            {dispensings.map((disp) => (
              <div key={disp.id} className="p-4 hover:bg-surface-subtle/60 transition-colors flex justify-between items-center">
                <div>
                  <div className="flex items-center space-x-2">
                    <span className="font-semibold text-text">
                      {disp.patient?.firstName} {disp.patient?.lastName}
                    </span>
                    <span className="text-xs font-mono text-text-muted">MRN: {disp.patient?.mrn}</span>
                  </div>
                  <div className="text-xs text-text-muted mt-1">
                    {disp.items?.length || 0} item(s) dispensed by{' '}
                    {disp.dispensedBy ? `${disp.dispensedBy.firstName} ${disp.dispensedBy.lastName}` : 'Pharmacist'}
                    {' '}&bull; {formatDateTimeIN(disp.createdAt)}
                  </div>
                </div>

                <div className="flex items-center gap-4 shrink-0">
                  <div className="text-right">
                    <Badge variant={disp.status === 'COMPLETED' ? 'stable' : 'warning'}>
                      {disp.status}
                    </Badge>
                    <div className="text-sm font-bold text-text mt-1 tabular-nums">
                      ₹{(disp.totalAmount || 0).toFixed(2)}
                    </div>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => setViewBillTarget(disp)}>
                    View
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Return Medication Modal */}
      {/* View Bill of Supply Modal */}
      <Dialog isOpen={Boolean(viewBillTarget)} onClose={() => setViewBillTarget(null)} title="Bill of Supply" maxWidth="3xl">
        {viewBillTarget && (
          <div className="space-y-4 text-xs">
            <div className="border-[1.5px] border-border bg-surface text-text font-sans">
              <div className="grid grid-cols-12 border-b border-border">
                <div className="col-span-8 flex items-center gap-3 p-2.5 border-r border-border">
                  <div className="w-12 h-12 rounded-full bg-[maroon] text-brand-foreground flex items-center justify-center font-bold text-lg shrink-0">
                    Rx
                  </div>
                  <div className="leading-tight">
                    <h2 className="text-base font-bold uppercase tracking-wide">{hospitalName || 'Hospital Pharmacy'}</h2>
                    <p className="text-[11px] text-text-muted">Main Branch Dispensary</p>
                    <p className="text-[11px] text-text-muted">GSTIN: {hospitalGstin || '-'}</p>
                  </div>
                </div>
                <div className="col-span-4 flex flex-col">
                  <div className="bg-surface-subtle border-b border-border py-1 px-2 text-center font-bold text-[11px] tracking-wide uppercase">
                    Bill of Supply
                  </div>
                  <div className="p-2 flex-1 flex flex-col justify-center space-y-1 text-[11px]">
                    <div className="flex justify-between">
                      <span className="text-text-muted">Bill No.</span>
                      <span className="font-bold">SCH-{String(viewBillTarget.id || '').slice(0, 6).toUpperCase()}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-text-muted">Date</span>
                      <span className="font-semibold">{formatDateTimeIN(viewBillTarget.createdAt)}</span>
                    </div>
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-12 border-b border-border text-[11px]">
                <div className="col-span-6 p-2 border-r border-border space-y-0.5">
                  <div className="flex gap-3">
                    <span className="text-text-muted w-12">Patient</span>
                    <span className="font-bold">{viewBillTarget.patient?.firstName} {viewBillTarget.patient?.lastName}</span>
                  </div>
                  <div className="flex gap-3">
                    <span className="text-text-muted w-12">MRN</span>
                    <span className="font-bold">{viewBillTarget.patient?.mrn || '-'}</span>
                  </div>
                </div>
                <div className="col-span-6 p-2 space-y-0.5">
                  <div className="flex gap-3">
                    <span className="text-text-muted w-14">Status</span>
                    <span className="font-bold">{viewBillTarget.status}</span>
                  </div>
                  <div className="flex gap-3">
                    <span className="text-text-muted w-14">Billed By</span>
                    <span className="font-bold">{viewBillTarget.dispensedBy ? `${viewBillTarget.dispensedBy.firstName} ${viewBillTarget.dispensedBy.lastName}` : 'Pharmacist'}</span>
                  </div>
                </div>
              </div>
              <table className="w-full border-collapse text-[11px]">
                <thead>
                  <tr className="bg-surface-subtle border-b border-border">
                    <th className="border-r border-border py-1 px-1.5 text-center w-8">#</th>
                    <th className="border-r border-border py-1 px-2 text-left">MEDICINE</th>
                    <th className="border-r border-border py-1 px-1.5 text-left w-24">BATCH</th>
                    <th className="border-r border-border py-1 px-1.5 text-center w-14">QTY</th>
                    <th className="border-r border-border py-1 px-1.5 text-right w-20">RATE</th>
                    <th className="py-1 px-2 text-right w-24">AMOUNT</th>
                  </tr>
                </thead>
                <tbody>
                  {(viewBillTarget.items || []).map((it: any, i: number) => {
                    const qty = Number(it.quantity || 0);
                    const rate = Number(it.unitPrice || it.sellingPrice || (qty > 0 ? (it.totalPrice || 0) / qty : 0));
                    const amt = Number(it.totalPrice || rate * qty);
                    return (
                      <tr key={i} className="border-b border-dashed border-border">
                        <td className="border-r border-border py-1.5 px-1.5 text-center">{i + 1}</td>
                        <td className="border-r border-border py-1.5 px-2 font-bold uppercase">{it.product?.name || it.medicationName || 'Medicine'}</td>
                        <td className="border-r border-border py-1.5 px-1.5">{it.batch?.batchNumber || '-'}</td>
                        <td className="border-r border-border py-1.5 px-1.5 text-center">{qty}</td>
                        <td className="border-r border-border py-1.5 px-1.5 text-right">{rate.toFixed(2)}</td>
                        <td className="py-1.5 px-2 text-right font-bold">{amt.toFixed(2)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <div className="flex justify-between items-center px-3 py-2 bg-surface-subtle border-t border-border font-bold text-xs">
                <span>Items: {(viewBillTarget.items || []).length}</span>
                <span>NET PAYABLE: Rs. {Number(viewBillTarget.totalAmount || 0).toFixed(2)}</span>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setViewBillTarget(null)}>Close</Button>
            </div>
          </div>
        )}
      </Dialog>

      {/* Return Modal */}
      <Dialog
        isOpen={Boolean(returnTarget)}
        onClose={() => setReturnTarget(null)}
        title="Return Dispensed Medications to Stock"
      >
        <form onSubmit={handleReturnAll} className="space-y-4">
          <p className="text-sm text-text-muted">
            Restores all {returnTarget?.items?.length || 0} line item(s) from dispensing for{' '}
            <span className="font-semibold text-text">
              {returnTarget?.patient?.firstName} {returnTarget?.patient?.lastName}
            </span>{' '}
            back into batch inventory.
          </p>
          <Input
            label="Return Reason"
            value={returnReason}
            onChange={(e) => setReturnReason(e.target.value)}
            required
          />
          <div className="flex justify-end space-x-3 pt-3 border-t border-border">
            <Button variant="secondary" type="button" onClick={() => setReturnTarget(null)}>Cancel</Button>
            <Button variant="destructive" type="submit" disabled={isReturning}>
              {isReturning ? 'Restoring...' : 'Confirm Return'}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Walk-in POS Sale Modal */}
      <Dialog
        isOpen={isPosOpen}
        onClose={() => setIsPosOpen(false)}
        title="Walk-in OTC Pharmacy POS Sale"
      >
        {posSuccess ? (
          <div className="space-y-4 py-2">
            <div className="text-center space-y-2">
              <CheckCircle2 className="w-12 h-12 text-stable mx-auto" />
              <h3 className="text-lg font-bold text-text">Sale Completed Successfully</h3>
              <p className="text-sm text-text-muted">
                Receipt <span className="font-mono font-bold text-text">{posSuccess.receiptNumber}</span> &bull; {posSuccess.paymentMethod}
              </p>
            </div>
            <div className="border border-border rounded-lg p-3 bg-surface-subtle text-xs space-y-1.5">
              {(posSuccess.items || []).map((it: any, i: number) => (
                <div key={i} className="flex justify-between text-text">
                  <span>{it.productName} &times; {it.quantity}</span>
                  <span className="font-medium tabular-nums">₹{Number(it.totalPrice || 0).toFixed(2)}</span>
                </div>
              ))}
              <div className="border-t border-border pt-1.5 flex justify-between text-text-muted">
                <span>Subtotal</span>
                <span className="tabular-nums">₹{Number(posSuccess.subtotal ?? posSuccess.totalAmount ?? 0).toFixed(2)}</span>
              </div>
              <div className="flex justify-between text-text-muted">
                <span>GST ({Number(posSuccess.gstPercent ?? gstPercent).toFixed(1)}%)</span>
                <span className="tabular-nums">₹{Number(posSuccess.taxAmount ?? 0).toFixed(2)}</span>
              </div>
              <div className="border-t border-border pt-1.5 flex justify-between font-bold text-sm text-stable">
                <span>Grand Total</span>
                <span className="tabular-nums">₹{Number(posSuccess.totalAmount ?? 0).toFixed(2)}</span>
              </div>
            </div>
            <p className="text-xs text-text-muted text-center">
              Mode: {posSuccess.receiptMode} &bull; Stock ledger updated with FEFO deduction.
            </p>
            <div className="flex justify-center gap-2">
              <Button
                variant="outline"
                type="button"
                onClick={() => {
                  const ok = openPharmacyDispensingPrintWindow(posSuccess, hospitalName, true, hospitalGstin);
                  if (!ok) addToast({ title: 'Popup Blocked', description: 'Allow popups to print receipt.', variant: 'error' });
                }}
              >
                <Printer className="w-3.5 h-3.5 mr-1.5" />
                Print Receipt
              </Button>
              {posSuccess.billId && (
                <Link href={`/billing?billId=${posSuccess.billId}`}>
                  <Button variant="secondary" type="button">View Invoice</Button>
                </Link>
              )}
              <Button variant="primary" onClick={() => setIsPosOpen(false)}>
                Done
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={handlePosSubmit} className="space-y-4">
            {posError && (
              <div className="p-3 rounded-lg bg-critical-bg border border-critical-border text-xs text-critical-text">
                {posError}
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <Input
                label="Customer Name"
                value={posForm.customerName}
                onChange={(e) => setPosForm({ ...posForm, customerName: e.target.value })}
                required
              />
              <Input
                label="Customer Phone"
                value={posForm.customerPhone}
                onChange={(e) => setPosForm({ ...posForm, customerPhone: e.target.value })}
              />
            </div>

            <Select
              label="Dispensing Location"
              value={posForm.locationId}
              onChange={(e) => setPosForm({ ...posForm, locationId: e.target.value })}
              options={
                locations.length > 0
                  ? locations.map((loc) => ({ value: loc.id, label: loc.name }))
                  : [{ value: '', label: 'No dispensing location configured' }]
              }
            />

            <div className="border border-border rounded-lg p-3 space-y-3 bg-surface-subtle/50">
              <h4 className="text-xs font-semibold text-text uppercase">Line Items</h4>
              {posItems.length > 0 && (
                <div className="space-y-2 mb-3">
                  {posItems.map((item, idx) => {
                    const p = products.find(x => x.id === item.productId);
                    return (
                      <div key={idx} className="flex justify-between items-center text-sm bg-surface p-2 rounded border border-border">
                        <span className="font-medium text-text">{p?.name}</span>
                        <div className="flex items-center space-x-3">
                          <span className="text-text-muted">Qty: {item.quantity}</span>
                          <button
                            type="button"
                            className="text-critical hover:text-critical-text"
                            onClick={() => setPosItems(prev => prev.filter((_, i) => i !== idx))}
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
              {products.length === 0 && (
                <div className="p-2.5 text-xs bg-warning-bg text-warning-text border border-warning-border rounded-lg flex items-center justify-between gap-2">
                  <span>No medicines in catalog yet. Add items and stock in Inventory before dispensing.</span>
                  <Link href="/inventory" className="font-semibold underline shrink-0">
                    Inventory &rarr;
                  </Link>
                </div>
              )}
              <div className="flex space-x-2 items-end">
                <div className="flex-1">
                  <Select
                    label="Select Medicine / Product"
                    value={currentItem.productId}
                    onChange={(e) => {
                      const nextProdId = e.target.value;
                      const prod = products.find((p) => p.id === nextProdId);
                      if (prod && getLocationStock(prod, posForm.locationId) === 0 && prod.recommendedLocationId) {
                        setPosForm((prev) => ({ ...prev, locationId: prod.recommendedLocationId }));
                      }
                      setCurrentItem({ ...currentItem, productId: nextProdId });
                    }}
                    options={[
                      { value: '', label: products.length > 0 ? '-- Select Item --' : 'No medicines in catalog yet' },
                      ...products.map((p) => {
                        const locStock = getLocationStock(p, posForm.locationId);
                        const isOos = locStock <= 0;
                        return {
                          value: p.id,
                          disabled: isOos,
                          label: `${p.name} (${p.code}) - ${isOos ? 'Out of stock (0)' : `Stock: ${locStock}`}${locStock !== p.totalStock ? ` (Total: ${p.totalStock})` : ''}`,
                        };
                      }),
                    ]}
                  />
                </div>
                <div className="w-24">
                  <Input
                    label="Qty"
                    type="number"
                    min="1"
                    value={currentItem.quantity}
                    onChange={(e) => {
                      const raw = e.target.value;
                      if (raw === '') {
                        setCurrentItem({ ...currentItem, quantity: '' });
                        return;
                      }
                      const num = parseInt(raw, 10);
                      setCurrentItem({ ...currentItem, quantity: Number.isFinite(num) && num >= 1 ? String(num) : '1' });
                    }}
                  />
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={
                    !currentItem.productId ||
                    !Number.isFinite(Number(currentItem.quantity)) ||
                    Number(currentItem.quantity) < 1 ||
                    getLocationStock(products.find((p) => p.id === currentItem.productId), posForm.locationId) <= 0
                  }
                  onClick={handleAddItem}
                >
                  <Plus className="w-4 h-4" /> Add
                </Button>
              </div>
            </div>

            <Select
              label="Payment Method"
              value={posForm.paymentMethod}
              onChange={(e) => setPosForm({ ...posForm, paymentMethod: e.target.value as any })}
              options={[
                { value: 'CASH', label: 'Cash' },
                { value: 'CARD', label: 'Card' },
                { value: 'UPI', label: 'UPI' },
              ]}
            />

            {(() => {
              const previewItems =
                posItems.length > 0
                  ? posItems
                  : currentItem.productId
                    ? [{ productId: currentItem.productId, quantity: parseInt(currentItem.quantity, 10) || 1 }]
                    : [];
              const subtotal = previewItems.reduce((sum, it) => {
                const prod = products.find((p) => p.id === it.productId);
                const firstBatch = Array.isArray(prod?.batches)
                  ? prod.batches.find((b: any) => Number(b?.sellingRate || b?.mrp || 0) > 0) || prod.batches[0]
                  : null;
                const firstBatchRate = Number(firstBatch?.sellingRate || firstBatch?.mrp || 0);
                const price = Number(
                  prod?.sellingRate || firstBatchRate || prod?.mrp || prod?.sellingPrice || prod?.unitPrice || 0
                );
                return sum + price * it.quantity;
              }, 0);
              const gstAmount = gstPercent > 0 ? Math.round(((subtotal * gstPercent) / 100) * 100) / 100 : 0;
              const grandTotal = Math.round((subtotal + gstAmount) * 100) / 100;
              return previewItems.length > 0 ? (
                <div className="border border-border rounded-lg p-3 bg-surface-subtle text-xs space-y-1">
                  <div className="flex justify-between text-text-muted">
                    <span>Estimated Subtotal</span>
                    <span className="tabular-nums">₹{subtotal.toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between text-text-muted">
                    <span>GST ({gstPercent.toFixed(1)}%)</span>
                    <span className="tabular-nums">₹{gstAmount.toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between font-bold text-sm text-text border-t border-border pt-1">
                    <span>Estimated Total</span>
                    <span className="tabular-nums">₹{grandTotal.toFixed(2)}</span>
                  </div>
                </div>
              ) : null;
            })()}

            <div className="flex justify-end space-x-3 pt-3 border-t border-border">
              <Button variant="secondary" type="button" onClick={() => setIsPosOpen(false)}>
                Cancel
              </Button>
              <Button variant="primary" type="submit" disabled={isSubmittingPos || (posItems.length === 0 && !currentItem.productId)}>
                {isSubmittingPos ? 'Processing...' : 'Complete POS Sale'}
              </Button>
            </div>
          </form>
        )}
      </Dialog>
    </div>
  );
}
