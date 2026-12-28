'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { findAllergyConflicts } from '@enterprise-hms/types';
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
  FileText,
  Pill,
  Search,
  CheckCircle2,
  AlertTriangle,
  ArrowLeft,
  Printer,
} from 'lucide-react';
import { pharmacyApi, inventoryApi, invalidateClientGetCache } from '@/lib/api';
import { formatDateIN, formatTimeIN, formatStatusLabel } from '@/lib/dateFormat';
import { usePermissions } from '@/lib/permissions';
import { useHospitalProfile } from '@/lib/hospitalProfile';
import { AutoSyncBadge } from '@/components/AutoSyncBadge';

function buildPrescriptionPrintHtml(rx: any, hospitalName: string): string {
  const esc = (v: any) =>
    String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  const pat = rx?.patient || {};
  const rows = (rx?.items || [])
    .map((it: any, idx: number) => {
      const baseName = it.medicationName || it.drugName || 'Medication';
      const strength = it.strength || it.product?.strength || '';
      const medLabel =
        strength && !String(baseName).toLowerCase().includes(String(strength).toLowerCase())
          ? `${baseName} ${strength}`
          : baseName;
      return `<tr>
        <td>${idx + 1}</td>
        <td><strong>${esc(medLabel)}</strong></td>
        <td>${esc(it.dosage || '—')}</td>
        <td>${esc(it.frequency || '—')}</td>
        <td>${esc(it.duration || '—')}</td>
        <td style="text-align:right">${esc(it.quantity ?? '—')}</td>
        <td>${esc(it.instructions || '—')}</td>
      </tr>`;
    })
    .join('');
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Pharmacy Prescription - ${esc(rx.prescriptionNumber || rx.id)}</title>
  <style>
    @page { size: A4; margin: 14mm; }
    body { font-family: Arial, sans-serif; color: black; font-size: 11px; line-height: 1.4; margin: 0; }
    .sheet { border: 1.5px solid black; background: white; }
    .top { display: grid; grid-template-columns: 2fr 1fr; border-bottom: 1px solid black; }
    .brand { display: flex; align-items: center; gap: 12px; padding: 10px 12px; border-right: 1px solid black; }
    .rx-badge { width: 44px; height: 44px; border-radius: 9999px; background: maroon; color: white; display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 16px; flex-shrink: 0; }
    .brand h1 { margin: 0; font-size: 14px; text-transform: uppercase; letter-spacing: 0.4px; }
    .brand p { margin: 2px 0 0; font-size: 10px; color: darkslategray; }
    .doc-box { display: flex; flex-direction: column; }
    .doc-title { background: gainsboro; border-bottom: 1px solid black; padding: 5px 8px; text-align: center; font-weight: 700; font-size: 11px; text-transform: uppercase; letter-spacing: 0.5px; }
    .doc-meta { padding: 8px 10px; display: flex; flex-direction: column; gap: 4px; font-size: 11px; }
    .doc-row { display: flex; justify-content: space-between; gap: 8px; }
    .info { display: grid; grid-template-columns: 1fr 1fr; border-bottom: 1px solid black; }
    .info-col { padding: 8px 10px; display: flex; flex-direction: column; gap: 3px; }
    .info-col:first-child { border-right: 1px solid black; }
    table { width: 100%; border-collapse: collapse; }
    th, td { border-bottom: 1px solid silver; border-right: 1px solid black; padding: 6px 8px; text-align: left; font-size: 11px; }
    th:last-child, td:last-child { border-right: none; }
    th { background: whitesmoke; border-bottom: 1px solid black; text-transform: uppercase; font-size: 10px; }
    .footer { display: grid; grid-template-columns: 2fr 1fr; border-top: 1px solid black; font-size: 10px; }
    .footer-left { padding: 8px 10px; border-right: 1px solid black; }
    .footer-right { padding: 8px 10px; display: flex; flex-direction: column; justify-content: space-between; text-align: center; }
    .sig-line { border-top: 1px solid black; margin-top: 26px; padding-top: 3px; }
    .bottom-bar { display: flex; justify-content: space-between; padding: 5px 10px; border-top: 1px solid black; font-size: 10px; }
  </style>
</head>
<body>
  <div class="sheet">
    <div class="top">
      <div class="brand">
        <div class="rx-badge">Rx</div>
        <div>
          <h1>${esc(hospitalName || 'Hospital Pharmacy')}</h1>
          <p>Main Branch Dispensary</p>
        </div>
      </div>
      <div class="doc-box">
        <div class="doc-title">Pharmacy Prescription</div>
        <div class="doc-meta">
          <div class="doc-row"><span>Rx No.</span><strong>${esc(rx.prescriptionNumber || rx.id?.slice(0, 8))}</strong></div>
          <div class="doc-row"><span>Status</span><strong>${esc(rx.status || 'ACTIVE')}</strong></div>
          <div class="doc-row"><span>Date</span><strong>${esc(formatDateIN(rx.createdAt || new Date()))}</strong></div>
        </div>
      </div>
    </div>
    <div class="info">
      <div class="info-col">
        <div><span style="color:dimgray">Patient:</span> <strong>${esc(pat.firstName)} ${esc(pat.lastName)}</strong></div>
        <div><span style="color:dimgray">MRN:</span> <strong>${esc(pat.mrn || '—')}</strong></div>
      </div>
      <div class="info-col">
        <div><span style="color:dimgray">Doctor:</span> <strong>${esc(rx.prescriber || (rx.doctor?.user ? `Dr. ${rx.doctor.user.firstName} ${rx.doctor.user.lastName}` : 'Physician'))}</strong></div>
      </div>
    </div>
    <table>
      <thead><tr><th>#</th><th>Medicine</th><th>Dosage</th><th>Frequency</th><th>Duration</th><th style="text-align:right">Qty</th><th>Instructions</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="7">No medication items</td></tr>'}</tbody>
    </table>
    <div class="footer">
      <div class="footer-left">
        <strong>Note:</strong> This is the ordered prescription copy. Dispensed quantities, batch/expiry, and billing totals appear on the <strong>Bill of Supply</strong> generated at dispense.
      </div>
      <div class="footer-right">
        <strong>For Hospital Pharmacy</strong>
        <div class="sig-line">Authorized Prescriber / Pharmacist</div>
      </div>
    </div>
    <div class="bottom-bar">
      <span>Printed ${esc(formatDateIN(new Date()))}</span>
      <strong>Thank you! Get well soon.</strong>
    </div>
  </div>
  <script>window.onload = function () { window.print(); };</script>
</body>
</html>`;
}

function writePrintWindow(target: Window | null, html: string): boolean {
  if (!target || target.closed) return false;
  target.document.open();
  target.document.write(html);
  target.document.close();
  return true;
}

function openPrescriptionPrintWindow(rx: any, hospitalName: string, targetWindow?: Window | null) {
  const html = buildPrescriptionPrintHtml(rx, hospitalName);
  const w = targetWindow && !targetWindow.closed
    ? targetWindow
    : window.open('', '_blank', 'width=850,height=900');
  return writePrintWindow(w, html);
}

function medCore(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/\b\d+(\.\d+)?\s*(mg|mcg|g|gm|ml|iu|%|tab|tabs|tablet|tablets|cap|caps|capsule|capsules|syp|syrup|inj|drops)\b/gi, ' ')
    .replace(/\b(tab|tablet|tablets|cap|capsule|capsules|syrup|inj|injection|drops|ointment|cream|gel)\b/gi, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function extractStrength(raw: string): string | null {
  const m = String(raw || '').toLowerCase().match(/(\d+(?:\.\d+)?)\s*(mg|mcg|g|gm|ml|iu|%)/i);
  if (!m) return null;
  const unit = m[2].toLowerCase() === 'gm' ? 'g' : m[2].toLowerCase();
  return `${Number(m[1])}${unit}`;
}

function medMatchesProduct(
  prescribedName: string,
  productName: string,
  genericName?: string | null,
  productStrength?: string | null
): boolean {
  const medStrength = extractStrength(prescribedName);
  const prodStrength = extractStrength(productName) || extractStrength(productStrength || '');
  if (medStrength && (!prodStrength || medStrength !== prodStrength)) {
    return false;
  }
  const m = medCore(prescribedName);
  const p = medCore(productName);
  const g = medCore(genericName || '');
  if (!m) return false;
  const mTokens = m.split(/\s+/).filter((t) => t.length >= 4);
  const check = (cand: string) => {
    if (!cand) return false;
    if (cand === m) return true;
    if (cand.length >= 4 && m.length >= 4 && (cand.includes(m) || m.includes(cand))) return true;
    const cTokens = cand.split(/\s+/).filter((t) => t.length >= 4);
    return mTokens.some((mt) => cTokens.includes(mt));
  };
  return check(p) || check(g);
}

export default function PrescriptionQueuePage() {
  const { can, ready: permsReady } = usePermissions();
  const hospitalName = useHospitalProfile()?.name || 'Hospital';
  const canDispense = can('pharmacy.dispense');
  const [queue, setQueue] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [printingRxId, setPrintingRxId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  // Dispensing Modal State
  const [isDispenseOpen, setIsDispenseOpen] = useState(false);
  const [dismissedItemIds, setDismissedItemIds] = useState<string[]>([]);
  const [openExtraItemIdx, setOpenExtraItemIdx] = useState<number | null>(null);
  const [extraItems, setExtraItems] = useState<Array<{ productId: string; batchId: string; quantity: string }>>([]);
  const [billPreview, setBillPreview] = useState<any | null>(null);
  const [openingDispenseId, setOpeningDispenseId] = useState<string | null>(null);
  const [selectedRx, setSelectedRx] = useState<any | null>(null);
  const [locations, setLocations] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [selectedLocationId, setSelectedLocationId] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [dispenseFormItems, setDispenseFormItems] = useState<Record<string, { quantity: number | string; batchId: string; productId?: string; skipReason?: string }>>({});
  const [creatingIndentId, setCreatingIndentId] = useState<string | null>(null);
  const [createdIndents, setCreatedIndents] = useState<Record<string, string>>({});
  const [allergyOverrideChecked, setAllergyOverrideChecked] = useState(false);
  const [allergyOverrideReason, setAllergyOverrideReason] = useState('');
  const dispenseLockRef = React.useRef(false);
  const dispenseIdempKeyRef = React.useRef<string>('');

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

  const fetchQueue = useCallback(async (silent = false) => {
    try {
      if (!silent) setLoading(true);
      else setRefreshing(true);
      setError(null);
      const [queueRes, locsRes, itemsRes] = await Promise.all([
        pharmacyApi.getQueue(),
        inventoryApi.listLocations().catch(() => ({ data: [] })),
        inventoryApi.listItems().catch(() => ({ data: [] })),
      ]);
      setQueue(queueRes.data || []);
      const locList = locsRes.data || [];
      setLocations(locList);
      setProducts(itemsRes.data || []);
      if (locList.length > 0) {
        const preferredLoc = locList.find((l: any) => l.type === 'PHARMACY') || locList[0];
        setSelectedLocationId((prev) => prev || preferredLoc.id);
      }
      setLastUpdated(new Date());
    } catch (err: any) {
      if (!silent) setError(err?.message || 'Failed to load prescription queue');
    } finally {
      if (!silent) setLoading(false);
      setRefreshing(false);
    }
  }, []);

  const modalOpenRef = React.useRef(false);
  useEffect(() => {
    modalOpenRef.current = isDispenseOpen;
  }, [isDispenseOpen]);

  useEffect(() => {
    void fetchQueue();
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible' && !modalOpenRef.current) {
        void fetchQueue(true);
      }
    }, 10000);
    const onFocus = () => {
      if (!modalOpenRef.current) void fetchQueue(true);
    };
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
    };
  }, [fetchQueue]);

  const handleOpenDispense = async (rx: any) => {
    if (openingDispenseId) return;
    setOpeningDispenseId(rx.id);
    setModalError(null);
    dispenseLockRef.current = false;
    dispenseIdempKeyRef.current =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `disp-${Date.now()}-${rx.id}`;
    try {
      const detail = await pharmacyApi.getPrescription(rx.id);
      const rxData = detail?.data;
      if (!rxData) {
        throw new Error('Could not load prescription details.');
      }
      setSelectedRx(rxData);
      const stockedLocationId =
        (rxData.items || [])
          .map((item: any) => item.recommendedBatch?.locationId || item.fefoBatches?.[0]?.locationId)
          .find(Boolean) ||
        locations.find((l: any) => l.type === 'PHARMACY')?.id ||
        selectedLocationId ||
        locations[0]?.id ||
        '';
      if (stockedLocationId) {
        setSelectedLocationId(stockedLocationId);
      }
      const initial: any = {};
      (rxData.items || []).forEach((item: any) => {
        const defaultQty =
          item.remainingQuantity !== null && item.remainingQuantity !== undefined
            ? item.remainingQuantity
            : item.quantity || 1;
        const locBatches = (item.fefoBatches || []).filter(
          (b: any) => !stockedLocationId || b.locationId === stockedLocationId
        );
        const locStock = locBatches.reduce((sum: number, b: any) => sum + (b.availableQty || 0), 0);
        const canDispenseLine = Boolean(item.productId) && locStock > 0 && defaultQty > 0;
        initial[item.id] = {
          quantity: canDispenseLine ? Math.min(defaultQty, locStock) : 0,
          batchId: locBatches.length === 1 && locBatches[0].availableQty >= defaultQty ? locBatches[0].id : '',
          productId: item.productId || '',
          skipReason: canDispenseLine ? '' : 'not-in-stock-indent',
        };
      });
      setCreatedIndents({});
      setAllergyOverrideChecked(false);
      setAllergyOverrideReason('');
      setDispenseFormItems(initial);
      setIsDispenseOpen(true);
    } catch (err: any) {
      const msg = err?.message || 'Failed to load prescription details';
      setError(msg);
      addToast({ title: 'Error', description: msg, variant: 'error' });
    } finally {
      setOpeningDispenseId(null);
    }
  };

  const handleConfirmDispense = async () => {
    if (!selectedRx || dispenseLockRef.current || isSubmitting) return;
    if (!selectedLocationId) {
      const msg = 'No pharmacy storage location is selected. Configure a location in Inventory first.';
      setModalError(msg);
      addToast({ title: 'Location Required', description: msg, variant: 'error' });
      return;
    }

    dispenseLockRef.current = true;
    try {
      setIsSubmitting(true);
      setModalError(null);
      const itemsToDispense = [];
      
      for (const item of selectedRx.items || []) {
        const formItem = dispenseFormItems[item.id] || { quantity: 0, batchId: '', productId: item.productId || '' };
        const qty = parseInt(String(formItem.quantity || 0), 10);
        const resolvedProductId = formItem.productId || item.productId;
        const linkedProd = resolvedProductId && !item.productId ? products.find((p: any) => p.id === resolvedProductId) : null;
        const allItemBatches = (item.fefoBatches && item.fefoBatches.length > 0 ? item.fefoBatches : linkedProd?.batches) || [];
        const locationBatches = allItemBatches.filter((b: any) => b.locationId === selectedLocationId);
        const locationStock = locationBatches.reduce((sum: number, b: any) => sum + (b.availableQty || 0), 0);

        // Per-line skip for non-stock / indent items so mixed Rx in-stock lines dispense cleanly
        if (!resolvedProductId || locationStock <= 0 || qty <= 0) {
          continue;
        }

        if (qty > 0) {
          const medLabel = item.medicationName || item.drugName || 'Medication';
          const selectedBatch = formItem.batchId
            ? locationBatches.find((b: any) => b.id === formItem.batchId)
            : null;
          if (formItem.batchId && !selectedBatch) {
            throw new Error(`Selected batch for ${medLabel} is not in the chosen pharmacy location.`);
          }
          if (selectedBatch) {
            if (qty > selectedBatch.availableQty) {
              throw new Error(
                `Not enough stock in batch ${selectedBatch.batchNumber} for ${medLabel}. Available: ${selectedBatch.availableQty}, Requested: ${qty}. Switch to "Auto-select via FEFO" to split across batches.`
              );
            }
          } else if (locationStock < qty) {
            throw new Error(
              `Not enough stock for ${medLabel} in the selected location. Available: ${locationStock}, Requested: ${qty}`
            );
          }

          itemsToDispense.push({
            productId: resolvedProductId,
            batchId: selectedBatch ? selectedBatch.id : undefined,
            quantity: qty,
            instructions: item.instructions || undefined,
          });
        }
      }

      const validExtraItems = extraItems.filter((ex) => ex.productId && (parseInt(String(ex.quantity || 0), 10) || 0) > 0);
      if (itemsToDispense.length === 0 && validExtraItems.length === 0 && dismissedItemIds.length === 0) {
         throw new Error("No valid items to dispense. Check quantities and stock.");
      }

      const activeAllergies = (selectedRx.patient?.allergies || []).filter((a: any) => !a.status || a.status === 'ACTIVE');
      const dispensingMedNames = (selectedRx.items || [])
        .filter((it: any) => {
          const fi = dispenseFormItems[it.id];
          return fi && parseInt(String(fi.quantity || 0), 10) > 0;
        })
        .map((it: any) => it.medicationName || it.drugName || '');
      const rxAllergyConflicts = findAllergyConflicts(dispensingMedNames, activeAllergies);
      if (rxAllergyConflicts.length > 0 && (!allergyOverrideChecked || allergyOverrideReason.trim().length < 5)) {
        throw new Error(
          `${rxAllergyConflicts[0].warning} Confirm override and enter clinical rationale (min 5 chars) to dispense.`
        );
      }

      let newRxStatus = 'DISPENSED';
      let onInpatientBill = false;
      if (itemsToDispense.length > 0) {
        const dispRes = await pharmacyApi.dispense(
          {
            prescriptionId: selectedRx.id,
            patientId: selectedRx.patientId,
            locationId: selectedLocationId,
            items: itemsToDispense,
            ...(rxAllergyConflicts.length > 0 && allergyOverrideChecked
              ? { overrideAllergyRationale: allergyOverrideReason.trim() }
              : {}),
          },
          dispenseIdempKeyRef.current
        );

        newRxStatus = dispRes?.data?.prescriptionStatus || dispRes?.data?.status || 'DISPENSED';
        onInpatientBill = Boolean(dispRes?.data?.onInpatientBill);
      } else {
        await pharmacyApi.completePrescription(selectedRx.id);
        newRxStatus = 'DISPENSED';
      }
      if (validExtraItems.length > 0) {
        const extraRes = await pharmacyApi.dispense({
          patientId: selectedRx.patientId,
          locationId: selectedLocationId,
          items: validExtraItems.map((ex) => ({
            productId: ex.productId,
            batchId: ex.batchId || undefined,
            quantity: parseInt(String(ex.quantity), 10),
          })),
        });
        onInpatientBill = onInpatientBill || Boolean(extraRes?.data?.onInpatientBill);
      }
      setQueue((prev) =>
        newRxStatus === 'DISPENSED'
          ? prev.filter((r) => r.id !== selectedRx.id)
          : prev.map((r) => (r.id === selectedRx.id ? { ...r, status: newRxStatus } : r))
      );
      setIsDispenseOpen(false);
      const rxBillRows = (selectedRx.items || [])
        .map((it: any) => {
          const fi = dispenseFormItems[it.id];
          const qty = parseInt(String(fi?.quantity || 0), 10);
          if (!qty || qty <= 0) return null;
          const prod = products.find((p: any) => p.id === (fi?.productId || it.productId));
          const batch = (prod?.batches || []).find((b: any) => b.id === fi?.batchId) || (it.fefoBatches || []).find((b: any) => b.id === fi?.batchId);
          const rate = Number(batch?.sellingPrice ?? batch?.sellingRate ?? batch?.unitPrice ?? batch?.price ?? prod?.sellingPrice ?? prod?.sellingRate ?? prod?.unitPrice ?? prod?.price ?? batch?.mrp ?? prod?.mrp ?? 0);
          const mrp = Number(batch?.mrp ?? prod?.mrp ?? rate ?? 0);
          return {
            name: prod?.name || it.medicationName || it.drugName || 'Medicine',
            pack: prod?.packSize || '-',
            batch: batch?.batchNumber || '-',
            exp: batch?.expiryDate ? new Date(batch.expiryDate).toLocaleDateString('en-GB', { month: '2-digit', year: '2-digit' }) : '-',
            qty,
            mrp,
            rate,
            amount: rate * qty,
          };
        })
        .filter(Boolean);
      const extraBillRows = extraItems
        .map((ex) => {
          const qty = parseInt(String(ex.quantity || 0), 10);
          if (!ex.productId || !qty || qty <= 0) return null;
          const prod = products.find((p: any) => p.id === ex.productId);
          const batch = (prod?.batches || []).find((b: any) => b.id === ex.batchId);
          const rate = Number(batch?.sellingPrice ?? batch?.sellingRate ?? batch?.unitPrice ?? batch?.price ?? prod?.sellingPrice ?? prod?.sellingRate ?? prod?.unitPrice ?? prod?.price ?? batch?.mrp ?? prod?.mrp ?? 0);
          const mrp = Number(batch?.mrp ?? prod?.mrp ?? rate ?? 0);
          return {
            name: prod?.name || 'Item',
            pack: prod?.packSize || '-',
            batch: batch?.batchNumber || '-',
            exp: batch?.expiryDate ? new Date(batch.expiryDate).toLocaleDateString('en-GB', { month: '2-digit', year: '2-digit' }) : '-',
            qty,
            mrp,
            rate,
            amount: rate * qty,
          };
        })
        .filter(Boolean);
      const allBillRows = [...rxBillRows, ...extraBillRows];
      if (allBillRows.length > 0) {
        const subTotal = allBillRows.reduce((s: number, r: any) => s + r.amount, 0);
        setBillPreview({
          billNo: `SCH-${String(selectedRx.id || '').slice(0, 6).toUpperCase()}`,
          date: new Date().toLocaleString('en-IN'),
          patientName: `${selectedRx.patient?.firstName || ''} ${selectedRx.patient?.lastName || ''}`.trim(),
          mobile: selectedRx.patient?.mobile || '-',
          doctorName: selectedRx.doctor?.user ? `Dr. ${selectedRx.doctor.user.firstName} ${selectedRx.doctor.user.lastName}` : '-',
          rxNo: String(selectedRx.id || '').slice(0, 8),
          rows: allBillRows,
          subTotal,
          // A ward patient's medicines are added to the running inpatient bill; nothing is collected here
          onInpatientBill,
        });
      }
      setExtraItems([]);
      addToast({
        title: 'Success',
        description: newRxStatus === 'PARTIALLY_DISPENSED' ? 'Partial dispense recorded' : 'Prescription dispensed successfully',
        variant: 'success',
      });
      invalidateClientGetCache('/pharmacy');
      invalidateClientGetCache('/billing');
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('hms:refresh-badges'));
      await fetchQueue(true);
    } catch (err: any) {
      // Rotate idempotency key after a failed submit so retries after fixing form inputs execute cleanly
      dispenseIdempKeyRef.current =
        typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID()
          : `disp-${Date.now()}-${selectedRx.id}`;
      const msg = err?.message || 'Dispensing failed';
      setModalError(msg);
      addToast({ title: 'Dispense Failed', description: msg, variant: 'error' });
    } finally {
      dispenseLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const filteredQueue = queue.filter((rx) => {
    if (rx.status === 'DISPENSED' || rx.status === 'COMPLETED') return false;
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    const patientName = `${rx.patient?.firstName} ${rx.patient?.lastName}`.toLowerCase();
    const mrn = (rx.patient?.mrn || '').toLowerCase();
    const rxNum = (rx.prescriptionNumber || '').toLowerCase();
    return patientName.includes(q) || mrn.includes(q) || rxNum.includes(q);
  });

  return (
    <div className="space-y-6">
      <ToastContainer toasts={toasts} onDismiss={(id) => setToasts(t => t.filter(x => x.id !== id))} />
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <Link href="/pharmacy" className="text-text-muted hover:text-text-muted transition-colors">
              <ArrowLeft className="w-5 h-5 mr-1" />
            </Link>
            <h1 className="text-2xl font-bold text-text tracking-tight">Prescription Queue</h1>
          </div>
          <p className="text-text-muted mt-1">
            Review outpatient and emergency prescriptions for FEFO batch fulfillment.
          </p>
        </div>
        <div className="flex items-center space-x-3">
          <AutoSyncBadge
            lastUpdated={lastUpdated}
            refreshing={loading || refreshing}
            onRefresh={() => void fetchQueue()}
            intervalSeconds={10}
          />
        </div>
      </div>

      {/* Filter Bar */}
      <div className="bg-surface p-4 rounded-xl border border-border shadow-sm flex flex-col sm:flex-row gap-3 items-center justify-between">
        <div className="relative w-full sm:w-80">
          <Search className="w-4 h-4 absolute left-3 top-3 text-text-muted" />
          <input
            type="text"
            placeholder="Search by Patient, MRN, or Rx #..."
            className="w-full pl-9 pr-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>
        <span className="text-xs text-text-muted font-medium">
          {filteredQueue.length} prescription(s) pending
        </span>
      </div>

      {/* Queue Table */}
      {loading ? (
        <div className="space-y-3 bg-surface p-6 rounded-xl border border-border">
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : error ? (
        <ErrorState title="Failed to load prescription queue" message={error} onRetry={fetchQueue} />
      ) : filteredQueue.length === 0 ? (
        <EmptyState
          title="No Prescriptions Waiting"
          description="There are currently no active prescriptions awaiting fulfillment in the queue."
        />
      ) : (
        <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-text-muted">
            <thead className="bg-surface-subtle border-b border-border text-text-muted uppercase text-xs font-semibold">
              <tr>
                <th className="px-5 py-3">Prescription #</th>
                <th className="px-5 py-3">Patient</th>
                <th className="px-5 py-3">Prescriber</th>
                <th className="px-5 py-3">Medications</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filteredQueue.map((rx) => (
                <tr key={rx.id} className="hover:bg-surface-subtle/60 transition-colors">
                  <td className="px-5 py-3 font-mono text-sm font-semibold text-text">
                    {rx.prescriptionNumber}
                    <div className="text-xs font-normal text-text-muted">
                      {formatTimeIN(rx.createdAt)}
                    </div>
                  </td>

                  <td className="px-5 py-3">
                    <div className="font-semibold text-text">
                      {rx.patient?.firstName} {rx.patient?.lastName}
                    </div>
                    <div className="text-xs text-text-muted font-mono">
                      MRN: {rx.patient?.mrn}
                    </div>
                  </td>

                  <td className="px-5 py-3 text-text">
                    {rx.prescriber}
                  </td>

                  <td className="px-5 py-3">
                    <Badge variant="neutral" size="sm">
                      {rx.itemCount} item(s)
                    </Badge>
                  </td>

                  <td className="px-5 py-3">
                    <Badge variant="warning">{formatStatusLabel(rx.status)}</Badge>
                  </td>

                  <td className="px-5 py-3 text-right">
                    <div className="inline-flex items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={printingRxId === rx.id}
                        onClick={async () => {
                          if (printingRxId === rx.id) return;
                          // Queue payload already includes items/patient/prescriber — print synchronously so popups are never blocked or stuck loading
                          if (Array.isArray(rx.items) && (rx.items.length > 0 || rx.itemCount === 0)) {
                            const ok = openPrescriptionPrintWindow(rx, hospitalName);
                            if (!ok) {
                              addToast({
                                title: 'Popup Blocked',
                                description: 'Please allow popups to print prescription.',
                                variant: 'error',
                              });
                            }
                            return;
                          }
                          const preOpened = window.open('', '_blank', 'width=850,height=900');
                          if (!preOpened) {
                            addToast({
                              title: 'Popup Blocked',
                              description: 'Please allow popups to print prescription.',
                              variant: 'error',
                            });
                            return;
                          }
                          writePrintWindow(
                            preOpened,
                            '<!doctype html><html><body style="font-family:Arial,sans-serif;padding:32px;text-align:center"><h3>Preparing prescription print view…</h3><p>Please wait a moment.</p></body></html>'
                          );
                          try {
                            setPrintingRxId(rx.id);
                            const detail = await pharmacyApi.getPrescription(rx.id, { timeoutMs: 8000 });
                            openPrescriptionPrintWindow(detail?.data || rx, hospitalName, preOpened);
                          } catch (err: any) {
                            writePrintWindow(
                              preOpened,
                              `<!doctype html><html><body style="font-family:Arial,sans-serif;padding:32px;max-width:480px;margin:40px auto"><h3>Unable to load prescription</h3><p>${String(err?.message || 'Please close this window and click Print again.')}</p><button onclick="window.close()" style="padding:8px 16px;cursor:pointer">Close Window</button></body></html>`
                            );
                            addToast({
                              title: 'Print Failed',
                              description: err?.message || 'Could not load prescription for printing',
                              variant: 'error',
                            });
                          } finally {
                            setPrintingRxId(null);
                          }
                        }}
                      >
                        <Printer className="w-3.5 h-3.5 mr-1" />
                        {printingRxId === rx.id ? 'Printing...' : 'Print Rx'}
                      </Button>
                      {canDispense ? (
                        <Button
                          variant="primary"
                          size="sm"
                          isLoading={openingDispenseId === rx.id}
                          disabled={openingDispenseId === rx.id}
                          onClick={() => handleOpenDispense(rx)}
                        >
                          <Pill className="w-3.5 h-3.5 mr-1" />
                          {openingDispenseId === rx.id ? 'Loading...' : 'Dispense'}
                        </Button>
                      ) : (
                        <span className="text-xs text-text-muted">Pharmacist role required</span>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </div>
      )}

      {/* FEFO Dispense Confirmation Modal */}
      <Dialog
        isOpen={isDispenseOpen}
        onClose={() => setIsDispenseOpen(false)}
        title="Fulfill Prescription (FEFO Batch Picking)"
        maxWidth="2xl"
        footer={
          <>
            <Button variant="secondary" onClick={() => setIsDispenseOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={handleConfirmDispense}
              disabled={
                isSubmitting ||
                !selectedRx ||
                (Object.values(dispenseFormItems).reduce((sum: number, s: any) => sum + (parseInt(String(s?.quantity || 0), 10) || 0), 0) <= 0 &&
                  !extraItems.some((ex) => ex.productId && (parseInt(String(ex.quantity || 0), 10) || 0) > 0) &&
                  dismissedItemIds.length === 0)
              }
            >
              {isSubmitting ? 'Dispensing...' : 'Confirm & Dispense'}
            </Button>
          </>
        }
      >
        {selectedRx && (
          <div className="space-y-4">
            <div className="bg-surface-subtle p-3 rounded-lg border border-border">
              <div className="font-semibold text-text">
                Patient: {selectedRx.patient?.firstName} {selectedRx.patient?.lastName} (MRN: {selectedRx.patient?.mrn})
              </div>
              <div className="text-xs text-text-muted mt-1">
                Prescription #{selectedRx.prescriptionNumber || selectedRx.id.slice(0, 8)}
              </div>
            </div>

            {(() => {
              const activeAllergies = (selectedRx.patient?.allergies || []).filter((a: any) => !a.status || a.status === 'ACTIVE');
              if (activeAllergies.length === 0) return null;
              const medNames = (selectedRx.items || []).map((it: any) => it.medicationName || it.drugName || '');
              const conflicts = findAllergyConflicts(medNames, activeAllergies);
              return (
                <div className="p-3 rounded-lg bg-critical-bg border border-critical-border text-critical-text text-xs space-y-2">
                  <div>
                    <strong>Patient Allergies:</strong>{' '}
                    {activeAllergies.map((a: any) => `${a.allergen}${a.severity ? ` (${a.severity})` : ''}`).join(', ')}
                  </div>
                  {conflicts.length > 0 && (
                    <>
                      <p className="font-semibold">{conflicts[0].warning}</p>
                      <label className="flex items-center gap-2 font-medium cursor-pointer">
                        <input
                          type="checkbox"
                          checked={allergyOverrideChecked}
                          onChange={(e) => setAllergyOverrideChecked(e.target.checked)}
                        />
                        <span>Confirm prescriber-approved allergy override</span>
                      </label>
                      {allergyOverrideChecked && (
                        <input
                          type="text"
                          value={allergyOverrideReason}
                          onChange={(e) => setAllergyOverrideReason(e.target.value)}
                          placeholder="Override rationale / prescriber confirmation (min 5 chars)..."
                          className="w-full px-2.5 py-1.5 border border-critical-border rounded bg-surface text-text text-xs"
                        />
                      )}
                    </>
                  )}
                </div>
              );
            })()}

            <Select
              label="Dispensing Pharmacy Location"
              value={selectedLocationId}
              onChange={(e) => {
                const nextLocId = e.target.value;
                setSelectedLocationId(nextLocId);
                setDispenseFormItems((prev) => {
                  const next = { ...prev };
                  (selectedRx.items || []).forEach((it: any) => {
                    const cur = next[it.id];
                    if (!cur) return;
                    const linked = cur.productId && !it.productId ? products.find((p: any) => p.id === cur.productId) : null;
                    const batches = ((it.fefoBatches && it.fefoBatches.length > 0 ? it.fefoBatches : linked?.batches) || [])
                      .filter((b: any) => b.locationId === nextLocId);
                    const locStock = batches.reduce((s: number, b: any) => s + (b.availableQty || 0), 0);
                    const defaultQty =
                      it.remainingQuantity !== null && it.remainingQuantity !== undefined
                        ? it.remainingQuantity
                        : it.quantity || 1;
                    const curQty = parseInt(String(cur.quantity || 0), 10);
                    const nextQty = locStock > 0 ? Math.min(curQty > 0 ? curQty : defaultQty, locStock) : 0;
                    const nextBatch = batches.length === 1 && batches[0].availableQty >= nextQty ? batches[0].id : '';
                    next[it.id] = { ...cur, batchId: nextBatch, quantity: nextQty };
                  });
                  return next;
                });
              }}
              options={
                locations.length > 0
                  ? locations.map((loc) => ({ value: loc.id, label: loc.name }))
                  : [{ value: '', label: 'No storage location configured' }]
              }
            />
            {locations.length === 0 && (
              <div className="p-2.5 text-xs bg-warning-bg text-warning-text border border-warning-border rounded-lg flex items-center justify-between">
                <span>No pharmacy storage locations exist yet.</span>
                <Link href="/inventory" className="font-semibold underline ml-2">
                  Configure in Inventory &rarr;
                </Link>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-text uppercase mb-2">
                Medication List
              </label>
              <div className="space-y-3 max-h-[60vh] overflow-y-auto pr-2">
                {selectedRx.items?.filter((item: any) => !dismissedItemIds.includes(item.id)).map((item: any) => {
                  const formItem = dispenseFormItems[item.id] || { quantity: '', batchId: '', productId: '' };
                  const activeProductId = formItem.productId || item.productId || '';
                  const prescribedLabel = `${item.medicationName || item.drugName || ''}${
                    item.strength && !String(item.medicationName || '').toLowerCase().includes(String(item.strength).toLowerCase())
                      ? ` ${item.strength}`
                      : ''
                  }`.trim();
                  const matchingProducts = products.filter((p: any) =>
                    medMatchesProduct(prescribedLabel, p.name || '', p.generic?.name, p.strength)
                  );
                  const linkedProd = activeProductId ? products.find((p: any) => p.id === activeProductId) : null;
                  const allItemBatches = (item.fefoBatches && item.fefoBatches.length > 0 ? item.fefoBatches : linkedProd?.batches) || [];
                  const locationBatches = allItemBatches.filter(
                    (b: any) => !selectedLocationId || b.locationId === selectedLocationId
                  );
                  const locationStock = locationBatches.reduce((sum: number, b: any) => sum + (b.availableQty || 0), 0);
                  const hasStock = locationBatches.length > 0;
                  const alreadyComplete = item.remainingQuantity === 0 && (item.quantity || 0) > 0;
                  
                  return (
                    <div key={item.id} className="p-3 bg-surface border border-border rounded-lg text-sm">
                      <div className="flex flex-col sm:flex-row sm:justify-between sm:items-start gap-2 mb-3">
                        <div>
                          <span className="font-bold text-text">{prescribedLabel}</span>
                          {alreadyComplete ? (
                            <Badge variant="stable" className="ml-2">Already Dispensed</Badge>
                          ) : !activeProductId || !hasStock ? (
                            <span className="inline-flex items-center gap-1.5 ml-2">
                              <Badge variant="critical">Not in Stock</Badge>
                              <button
                                type="button"
                                title="Remove from dispense list"
                                onClick={() => setDismissedItemIds((prev) => [...prev, item.id])}
                                className="inline-flex items-center justify-center w-5 h-5 rounded-full text-text-muted hover:text-critical hover:bg-critical-bg transition-colors"
                              >
                                x
                              </button>
                            </span>
                          ) : null}
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-1 text-xs text-text-muted mt-1.5 bg-surface-subtle px-2.5 py-1.5 rounded border border-border">
                            <div><span className="font-semibold text-text">Dosage:</span> {item.dosage || '—'}</div>
                            <div><span className="font-semibold text-text">Frequency:</span> {item.frequency || '—'}</div>
                            <div><span className="font-semibold text-text">Duration:</span> {item.duration ? `${item.duration}` : '—'}</div>
                            <div><span className="font-semibold text-text">Rx Qty:</span> {item.quantity === null || item.quantity === 0 ? 'PRN' : item.quantity}</div>
                          </div>
                          {item.dispensedQuantity > 0 && (
                            <div className="text-xs text-primary font-medium mt-1">
                              Dispensed: {item.dispensedQuantity} / {item.quantity || item.dispensedQuantity} (Remaining: {item.remainingQuantity ?? 0})
                            </div>
                          )}
                        </div>
                        <div className="w-24 shrink-0">
                          <Input
                            label="Dispense Qty"
                            type="number"
                            min="0"
                            max={item.remainingQuantity !== null && item.remainingQuantity !== undefined ? item.remainingQuantity : undefined}
                            value={formItem.quantity}
                            onChange={(e) => setDispenseFormItems(prev => ({
                              ...prev,
                              [item.id]: { ...prev[item.id], quantity: e.target.value }
                            }))}
                            disabled={!activeProductId || alreadyComplete || !hasStock}
                          />
                        </div>
                      </div>

                      {!item.productId && matchingProducts.length > 0 && (
                        <div className="mb-2">
                          <Select
                            label="Matching Inventory SKU"
                            value={activeProductId}
                            onChange={(e) => {
                              const nextProdId = e.target.value;
                              const prod = matchingProducts.find((p: any) => p.id === nextProdId);
                              const hasStockInCurrent = (prod?.batches || []).some((b: any) => b.locationId === selectedLocationId);
                              const nextLocId = !hasStockInCurrent && prod?.recommendedLocationId ? prod.recommendedLocationId : selectedLocationId;
                              if (nextLocId && nextLocId !== selectedLocationId) {
                                setSelectedLocationId(nextLocId);
                              }
                              const locBatches = (prod?.batches || []).filter((b: any) => !nextLocId || b.locationId === nextLocId);
                              const locStock = locBatches.reduce((s: number, b: any) => s + (b.availableQty || 0), 0);
                              const defaultQty =
                                item.remainingQuantity !== null && item.remainingQuantity !== undefined
                                  ? item.remainingQuantity
                                  : item.quantity || 1;
                              const nextQty = nextProdId && locStock > 0 ? Math.min(defaultQty, locStock) : 0;
                              const nextBatchId = locBatches.length === 1 && locBatches[0].availableQty >= nextQty ? locBatches[0].id : '';
                              setDispenseFormItems((prev) => ({
                                ...prev,
                                [item.id]: { ...prev[item.id], productId: nextProdId, batchId: nextBatchId, quantity: nextQty },
                              }));
                            }}
                            options={[
                              { value: '', label: '-- Select Matching SKU --' },
                              ...matchingProducts.map((p: any) => {
                                const locQty = (p.batches || [])
                                  .filter((b: any) => !selectedLocationId || b.locationId === selectedLocationId)
                                  .reduce((s: number, b: any) => s + (b.availableQty || 0), 0);
                                return {
                                  value: p.id,
                                  label: `${p.name} (${p.code}) — Stock: ${locQty}${locQty !== p.totalStock ? ` (Total: ${p.totalStock})` : ''}`,
                                };
                              }),
                            ]}
                          />
                        </div>
                      )}

                      {hasStock && activeProductId ? (
                        <div className="bg-surface-subtle p-2 rounded border border-border">
                          <Select
                            label="Select Batch (Default is FEFO)"
                            value={formItem.batchId}
                            onChange={(e) => setDispenseFormItems(prev => ({
                              ...prev,
                              [item.id]: { ...prev[item.id], batchId: e.target.value }
                            }))}
                            options={[
                              { value: '', label: 'Auto-select via FEFO' },
                              ...locationBatches.map((b: any) => ({
                                value: b.id,
                                label: `${b.batchNumber} (Exp: ${formatDateIN(b.expiryDate)}) - Qty: ${b.availableQty}`,
                              })),
                            ]}
                          />
                        </div>
                      ) : !alreadyComplete ? (
                        <div className="mt-2 text-xs bg-warning-bg text-warning-text p-2 rounded border border-warning-border flex flex-wrap items-center justify-between gap-2">
                          <span className="flex items-center">
                            <AlertTriangle className="w-3.5 h-3.5 mr-1 shrink-0" />
                            {!activeProductId
                              ? 'Skipped (not-in-stock-indent) — order / purchase indent required. Substitution requires doctor approval.'
                              : `Skipped (not-in-stock-indent in selected location: ${locationStock}, Total: ${item.availableStock ?? linkedProd?.totalStock ?? 0}).`}
                          </span>
                          {createdIndents[item.id] ? (
                            <span className="font-mono font-semibold text-stable-text">
                              Indent {createdIndents[item.id]}
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={creatingIndentId === item.id}
                              onClick={async () => {
                                try {
                                  setCreatingIndentId(item.id);
                                  const medName = item.medicationName || item.drugName || 'Medication';
                                  const reqQty = Math.max(1, Number(item.remainingQuantity ?? item.quantity ?? 1));
                                  const patientName = selectedRx.patient
                                    ? `${selectedRx.patient.firstName} ${selectedRx.patient.lastName}`.trim()
                                    : undefined;
                                  const prescriberName = selectedRx.doctor?.user
                                    ? `Dr. ${selectedRx.doctor.user.firstName} ${selectedRx.doctor.user.lastName}`.trim()
                                    : undefined;
                                  const res = await pharmacyApi.createIndent({
                                    prescriptionId: selectedRx.id,
                                    prescriptionItemId: item.id,
                                    medicineName: medName,
                                    requestedQty: reqQty,
                                    patientId: selectedRx.patientId,
                                    patientName,
                                    prescriberName,
                                  });
                                  const indentId = res?.data?.indentId;
                                  if (indentId) {
                                    setCreatedIndents((prev) => ({ ...prev, [item.id]: indentId }));
                                    addToast({
                                      title: `Indent ${indentId} Created`,
                                      description: `${medName} × ${reqQty} for ${patientName || 'Patient'}`,
                                      variant: 'success',
                                    });
                                  }
                                } catch (err: any) {
                                  addToast({
                                    title: 'Indent Failed',
                                    description: err?.message || 'Could not create indent',
                                    variant: 'error',
                                  });
                                } finally {
                                  setCreatingIndentId(null);
                                }
                              }}
                              className="font-semibold underline shrink-0 cursor-pointer"
                            >
                              {creatingIndentId === item.id ? 'Creating Indent...' : 'Create Prefilled Indent →'}
                            </button>
                          )}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>

            {modalError && (
              <div className="p-2.5 text-xs bg-critical-bg text-critical-text border border-critical-border rounded-lg">
                {modalError}
              </div>
            )}

            {/* Extra OTC / Walk-in Items */}
            <div className="pt-3 border-t border-border space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase text-text-muted">Additional Items (Optional)</span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setExtraItems((prev) => [...prev, { productId: '', batchId: '', quantity: '1' }])}
                >
                  + Add Item
                </Button>
              </div>
              {extraItems.map((ex, idx) => {
                const prod = products.find((p: any) => p.id === ex.productId);
                const batches = (prod?.batches || []).filter((b: any) => !selectedLocationId || b.locationId === selectedLocationId);
                return (
                  <div key={idx} className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end bg-surface-subtle p-2 rounded border border-border">
                    <div className="relative">
                      <Input
                        label="Item"
                        placeholder="Search & select item..."
                        value={prod ? prod.name : (ex as any).searchText || ''}
                        onFocus={() => setOpenExtraItemIdx(idx)}
                        onBlur={() => setTimeout(() => setOpenExtraItemIdx((cur) => (cur === idx ? null : cur)), 150)}
                        onChange={(e) => {
                          const val = e.target.value;
                          setOpenExtraItemIdx(idx);
                          const matched = products.find((p: any) => p.name.toLowerCase() === val.trim().toLowerCase());
                          const firstBatch = matched
                            ? (matched.batches || []).find((b: any) => !selectedLocationId || b.locationId === selectedLocationId)
                            : null;
                          setExtraItems((prev) =>
                            prev.map((row, i) =>
                              i === idx
                                ? { ...row, searchText: val, productId: matched?.id || '', batchId: firstBatch?.id || '' }
                                : row
                            )
                          );
                        }}
                      />
                      {openExtraItemIdx === idx && (
                        <div className="absolute z-50 left-0 right-0 bottom-full mb-1 max-h-48 overflow-y-auto bg-surface border border-border rounded-lg shadow-lg py-1">
                          {products
                            .filter((p: any) =>
                              p.name.toLowerCase().includes(String((ex as any).searchText || '').trim().toLowerCase())
                            )
                            .map((p: any) => (
                              <button
                                key={p.id}
                                type="button"
                                onMouseDown={(e) => {
                                  e.preventDefault();
                                  const firstBatch = (p.batches || []).find(
                                    (b: any) => !selectedLocationId || b.locationId === selectedLocationId
                                  );
                                  setExtraItems((prev) =>
                                    prev.map((row, i) =>
                                      i === idx
                                        ? { ...row, searchText: p.name, productId: p.id, batchId: firstBatch?.id || '' }
                                        : row
                                    )
                                  );
                                  setOpenExtraItemIdx(null);
                                }}
                                className="w-full text-left px-3 py-1.5 text-xs text-text hover:bg-surface-subtle transition-colors"
                              >
                                {p.name}
                              </button>
                            ))}
                        </div>
                      )}
                    </div>
                    <Select
                      label="Batch"
                      value={ex.batchId}
                      onChange={(e) =>
                        setExtraItems((prev) => prev.map((row, i) => (i === idx ? { ...row, batchId: e.target.value } : row)))
                      }
                      options={[
                        { value: '', label: 'Select batch...' },
                        ...batches.map((b: any) => ({ value: b.id, label: `${b.batchNumber} (Qty: ${b.availableQty})` })),
                      ]}
                    />
                    <Input
                      label="Qty"
                      type="number"
                      min="1"
                      value={ex.quantity}
                      onChange={(e) =>
                        setExtraItems((prev) => prev.map((row, i) => (i === idx ? { ...row, quantity: e.target.value } : row)))
                      }
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setExtraItems((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      Remove
                    </Button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </Dialog>

      {/* Bill of Supply Modal */}
      <Dialog isOpen={Boolean(billPreview)} onClose={() => setBillPreview(null)} title="Bill of Supply" maxWidth="3xl">
        {billPreview && (() => {
          const totalMrpSavings = billPreview.rows.reduce(
            (sum: number, r: any) => sum + Math.max(0, (Number(r.mrp || 0) - Number(r.rate || 0)) * Number(r.qty || 0)),
            0
          );
          const toWords = (n: number) => {
            const num = Math.round(n);
            if (num === 0) return 'Zero Rupees Only';
            const a = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
            const b = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
            const convert = (x: number): string => {
              if (x < 20) return a[x];
              if (x < 100) return b[Math.floor(x / 10)] + (x % 10 ? ' ' + a[x % 10] : '');
              if (x < 1000) return a[Math.floor(x / 100)] + ' Hundred' + (x % 100 ? ' ' + convert(x % 100) : '');
              if (x < 100000) return convert(Math.floor(x / 1000)) + ' Thousand' + (x % 1000 ? ' ' + convert(x % 1000) : '');
              return convert(Math.floor(x / 100000)) + ' Lakh' + (x % 100000 ? ' ' + convert(x % 100000) : '');
            };
            return `${convert(num)} Rupees Only`;
          };
          return (
            <div className="space-y-4 text-xs">
              <style>{`
                @page {
                  size: A5 landscape;
                  margin: 6mm;
                }
                @media print {
                  html, body {
                    height: 100% !important;
                    overflow: hidden !important;
                    margin: 0 !important;
                    padding: 0 !important;
                  }
                  body * { visibility: hidden !important; }
                  #bill-of-supply-print, #bill-of-supply-print * { visibility: visible !important; }
                  #bill-of-supply-print {
                    position: absolute !important;
                    left: 0 !important;
                    top: 0 !important;
                    width: 100% !important;
                    margin: 0 !important;
                    page-break-inside: avoid !important;
                    break-inside: avoid !important;
                    -webkit-print-color-adjust: exact !important;
                    print-color-adjust: exact !important;
                  }
                }
              `}</style>
              <div id="bill-of-supply-print" className="border-[1.5px] border-border bg-surface text-text font-sans">
                {/* Top Header */}
                <div className="grid grid-cols-12 border-b border-border">
                  <div className="col-span-8 flex items-center gap-3 p-2.5 border-r border-border">
                    <div className="w-12 h-12 rounded-full bg-[maroon] text-brand-foreground flex items-center justify-center font-bold text-lg shrink-0">
                      Rx
                    </div>
                    <div className="leading-tight">
                      <h2 className="text-base font-bold uppercase tracking-wide">Hospital Pharmacy</h2>
                      <p className="text-[11px] text-text-muted">Main Branch Dispensary</p>
                      <p className="text-[11px] text-text-muted">D.L. No: - &nbsp;&nbsp; GSTIN: -</p>
                    </div>
                  </div>
                  <div className="col-span-4 flex flex-col">
                    <div className="bg-surface-subtle border-b border-border py-1 px-2 text-center font-bold text-[11px] tracking-wide uppercase">
                      Bill of Supply
                    </div>
                    <div className="p-2 flex-1 flex flex-col justify-center space-y-1 text-[11px]">
                      <div className="flex justify-between">
                        <span className="text-text-muted">Bill No.</span>
                        <span className="font-bold">{billPreview.billNo}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-text-muted">Date</span>
                        <span className="font-semibold">{billPreview.date}</span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Patient & Doctor Info */}
                <div className="grid grid-cols-12 border-b border-border text-[11px]">
                  <div className="col-span-6 p-2 border-r border-border space-y-0.5">
                    <div className="flex gap-3">
                      <span className="text-text-muted w-12">Patient</span>
                      <span className="font-bold">{billPreview.patientName}</span>
                    </div>
                    <div className="flex gap-3">
                      <span className="text-text-muted w-12">Mobile</span>
                      <span className="font-bold">{billPreview.mobile}</span>
                    </div>
                  </div>
                  <div className="col-span-6 p-2 space-y-0.5">
                    <div className="flex gap-3">
                      <span className="text-text-muted w-12">Doctor</span>
                      <span className="font-bold">{billPreview.doctorName}</span>
                    </div>
                    <div className="flex gap-3">
                      <span className="text-text-muted w-12">Rx No.</span>
                      <span className="font-bold">{billPreview.rxNo}</span>
                    </div>
                  </div>
                </div>

                {/* Items Table */}
                <div className="min-h-[220px] flex flex-col">
                  <table className="w-full border-collapse text-[11px] flex-1">
                    <thead>
                      <tr className="bg-surface-subtle border-b border-border">
                        <th className="border-r border-border py-1 px-1.5 text-center w-8">#</th>
                        <th className="border-r border-border py-1 px-2 text-left">MEDICINE</th>
                        <th className="border-r border-border py-1 px-1.5 text-center w-14">PACK</th>
                        <th className="border-r border-border py-1 px-1.5 text-left w-20">BATCH</th>
                        <th className="border-r border-border py-1 px-1.5 text-center w-14">EXP</th>
                        <th className="border-r border-border py-1 px-1.5 text-center w-14">QTY</th>
                        <th className="border-r border-border py-1 px-1.5 text-right w-16">MRP</th>
                        <th className="border-r border-border py-1 px-1.5 text-right w-16">RATE</th>
                        <th className="border-r border-border py-1 px-1.5 text-center w-12">DISC</th>
                        <th className="py-1 px-2 text-right w-20">AMOUNT</th>
                      </tr>
                    </thead>
                    <tbody>
                      {billPreview.rows.map((r: any, i: number) => (
                        <tr key={i} className="border-b border-dashed border-border align-top">
                          <td className="border-r border-border py-1.5 px-1.5 text-center">{i + 1}</td>
                          <td className="border-r border-border py-1.5 px-2 font-bold uppercase">{r.name}</td>
                          <td className="border-r border-border py-1.5 px-1.5 text-center">{r.pack}</td>
                          <td className="border-r border-border py-1.5 px-1.5">{r.batch}</td>
                          <td className="border-r border-border py-1.5 px-1.5 text-center">{r.exp}</td>
                          <td className="border-r border-border py-1.5 px-1.5 text-center">{r.qty}</td>
                          <td className="border-r border-border py-1.5 px-1.5 text-right">{r.mrp.toFixed(2)}</td>
                          <td className="border-r border-border py-1.5 px-1.5 text-right">{r.rate.toFixed(2)}</td>
                          <td className="border-r border-border py-1.5 px-1.5 text-center">-</td>
                          <td className="py-1.5 px-2 text-right font-bold">{r.amount.toFixed(2)}</td>
                        </tr>
                      ))}
                      {/* Filler row to extend vertical column lines */}
                      <tr className="h-28">
                        <td className="border-r border-border" />
                        <td className="border-r border-border" />
                        <td className="border-r border-border" />
                        <td className="border-r border-border" />
                        <td className="border-r border-border" />
                        <td className="border-r border-border" />
                        <td className="border-r border-border" />
                        <td className="border-r border-border" />
                        <td className="border-r border-border" />
                        <td />
                      </tr>
                    </tbody>
                  </table>
                </div>

                {/* Summary & Totals */}
                <div className="grid grid-cols-12 border-t border-border text-[11px]">
                  <div className="col-span-8 p-2 border-r border-border flex flex-col justify-between space-y-2">
                    <div>
                      <p className="font-bold">Items: {billPreview.rows.length}</p>
                      <p className="text-text-muted mt-1">Amount in words:</p>
                      <p className="font-bold">{toWords(billPreview.subTotal)}</p>
                    </div>
                    {totalMrpSavings > 0 && (
                      <p className="font-bold">You saved Rs. {totalMrpSavings.toFixed(2)} on MRP</p>
                    )}
                  </div>
                  <div className="col-span-4 flex flex-col">
                    <div className="flex justify-between px-2 py-1 border-b border-border">
                      <span>Sub Total</span>
                      <span>{billPreview.subTotal.toFixed(2)}</span>
                    </div>
                    <div className="flex justify-between px-2 py-1.5 bg-surface-subtle border-b border-border font-bold text-xs">
                      <span>NET PAYABLE</span>
                      <span>Rs. {billPreview.subTotal.toFixed(2)}</span>
                    </div>
                    <div className="px-2 py-1 space-y-0.5">
                      <div className="flex justify-between">
                        <span>Paid</span>
                        <span className="font-bold">
                          {billPreview.onInpatientBill ? '0.00' : `${billPreview.subTotal.toFixed(2)} (CASH)`}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span>Balance</span>
                        <span className="font-bold">
                          {billPreview.onInpatientBill ? billPreview.subTotal.toFixed(2) : '0.00'}
                        </span>
                      </div>
                      {billPreview.onInpatientBill && <p className="font-bold">Added to inpatient bill</p>}
                    </div>
                  </div>
                </div>

                {/* Terms & Signature */}
                <div className="grid grid-cols-12 border-t border-border text-[10px]">
                  <div className="col-span-8 p-2 border-r border-border">
                    <p className="font-bold mb-0.5">Terms &amp; Conditions - E&amp;OE</p>
                    <p>1. Medicines once sold will not be taken back or exchanged. Thank you!</p>
                    <p>2. Please check the medicines and expiry dates before leaving the counter.</p>
                  </div>
                  <div className="col-span-4 p-2 flex flex-col justify-between items-center text-center">
                    <p className="font-bold">For Hospital Pharmacy</p>
                    <div className="w-full border-t border-border mt-6 pt-0.5">
                      Registered Pharmacist
                    </div>
                  </div>
                </div>

                {/* Footer */}
                <div className="flex justify-between items-center px-2 py-1 border-t border-border text-[10px]">
                  <span>Printed {billPreview.date}</span>
                  <span className="font-bold">Thank you! Get well soon.</span>
                </div>
              </div>

              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => setBillPreview(null)}>Close</Button>
                <Button onClick={() => window.print()}>Print Bill of Supply</Button>
              </div>
            </div>
          );
        })()}
      </Dialog>
    </div>
  );
}
