'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  Button,
  Badge,
  DateInput,
  Dialog,
  Input,
  Select,
  Textarea,
  EmptyState,
  ErrorState,
  Skeleton,
} from '@enterprise-hms/ui';
import {
  Boxes,
  Plus,
  AlertTriangle,
  AlertOctagon,
  Search,
  Package,
  Layers,
  ArrowUpDown,
  RefreshCw,
} from 'lucide-react';
import { inventoryApi } from '@/lib/api';
import { formatDateIN, formatDateTimeIN } from '@/lib/dateFormat';

export default function InventoryDashboard() {
  const [items, setItems] = useState<any[]>([]);
  const [batches, setBatches] = useState<any[]>([]);
  const [locations, setLocations] = useState<any[]>([]);
  const [ledgers, setLedgers] = useState<any[]>([]);
  const [alerts, setAlerts] = useState<{ lowStock: any[]; expiringBatches: any[] }>({
    lowStock: [],
    expiringBatches: [],
  });
  const [valuation, setValuation] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTab, setActiveTab] = useState<'products' | 'batches' | 'ledger'>('products');

  // New Storage Location Modal State
  const [isLocationOpen, setIsLocationOpen] = useState(false);
  const [isSubmittingLocation, setIsSubmittingLocation] = useState(false);
  const [locationForm, setLocationForm] = useState({
    name: '',
    type: 'PHARMACY' as 'PHARMACY' | 'MAIN_STORE' | 'WARD_STORE',
  });

  // New Product Modal State
  const [isProductOpen, setIsProductOpen] = useState(false);
  const [isUnitDropdownOpen, setIsUnitDropdownOpen] = useState(false);
  const [isSubmittingProduct, setIsSubmittingProduct] = useState(false);
  const [productForm, setProductForm] = useState({
    name: '',
    code: '',
    categoryName: 'Pharmaceuticals',
    unitName: 'Tablet',
    reorderLevel: '10',
    batchNumber: '',
    expiryDate: '',
    quantity: '',
    costPrice: '',
    sellingPrice: '',
  });

  // Transfer Stock Modal State
  const [isTransferOpen, setIsTransferOpen] = useState(false);
  const [isSubmittingTransfer, setIsSubmittingTransfer] = useState(false);
  const [transferForm, setTransferForm] = useState({
    batchId: '',
    productId: '',
    fromLocationId: '',
    toLocationId: '',
    quantity: '1',
    notes: '',
  });

  // Receive Batch Modal State
  const [isReceiveOpen, setIsReceiveOpen] = useState(false);
  const [isSubmittingBatch, setIsSubmittingBatch] = useState(false);
  const [batchForm, setBatchForm] = useState({
    productId: '',
    locationId: '',
    batchNumber: '',
    expiryDate: '',
    quantity: '',
    purchaseRate: '',
    mrp: '',
    sellingRate: '',
    supplierName: '',
  });
  const [receiveModalError, setReceiveModalError] = useState<string | null>(null);

  // Stock Adjustment Modal State
  const [isAdjustOpen, setIsAdjustOpen] = useState(false);
  const [isSubmittingAdjust, setIsSubmittingAdjust] = useState(false);
  const [adjustForm, setAdjustForm] = useState({
    productId: '',
    batchId: '',
    locationId: '',
    quantity: '-1',
    reason: 'Damaged packaging write-off',
  });

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const [itemsRes, batchesRes, locsRes, alertsRes, ledgerRes, valRes] = await Promise.all([
        inventoryApi.listItems(),
        inventoryApi.listBatches(),
        inventoryApi.listLocations(),
        inventoryApi.getAlerts().catch(() => ({ data: { lowStock: [], expiringBatches: [] } })),
        inventoryApi.getLedger().catch(() => ({ data: [] })),
        inventoryApi.getValuation().catch(() => ({ data: null })),
      ]);

      const itemList = itemsRes.data || [];
      const batchList = batchesRes.data || [];
      const locList = locsRes.data || [];

      setItems(itemList);
      setBatches(batchList);
      setLocations(locList);
      setLedgers(ledgerRes.data || []);
      setAlerts(alertsRes.data || { lowStock: [], expiringBatches: [] });
      setValuation(valRes?.data || null);

      if (itemList.length > 0) {
        setBatchForm((prev) => (prev.productId ? prev : { ...prev, productId: itemList[0].id }));
        setAdjustForm((prev) => (prev.productId ? prev : { ...prev, productId: itemList[0].id }));
      }
      if (locList.length > 0) {
        const preferredLoc = locList.find((l: any) => l.type === 'PHARMACY') || locList[0];
        setBatchForm((prev) => (prev.locationId ? prev : { ...prev, locationId: preferredLoc.id }));
        setAdjustForm((prev) => (prev.locationId ? prev : { ...prev, locationId: preferredLoc.id }));
      }
      if (batchList.length > 0) {
        setAdjustForm((prev) => (prev.batchId ? prev : { ...prev, batchId: batchList[0].id }));
        setTransferForm((prev) =>
          prev.batchId
            ? prev
            : {
                ...prev,
                batchId: batchList[0].id,
                productId: batchList[0].productId,
                fromLocationId: batchList[0].locationId,
                toLocationId: locList.find((l: any) => l.id !== batchList[0].locationId)?.id || '',
              }
        );
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load inventory data');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleReceiveBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!batchForm.productId || !batchForm.locationId || !batchForm.batchNumber || !batchForm.expiryDate) {
      setNotice({ type: 'error', text: 'Please fill all required fields' });
      return;
    }

    try {
      setNotice(null);
      setIsSubmittingBatch(true);
      await inventoryApi.receiveBatch({
        productId: batchForm.productId,
        locationId: batchForm.locationId,
        batchNumber: batchForm.batchNumber,
        expiryDate: batchForm.expiryDate,
        quantity: parseInt(batchForm.quantity, 10),
        purchaseRate: parseFloat(batchForm.purchaseRate),
        mrp: parseFloat(batchForm.mrp),
        sellingRate: parseFloat(batchForm.sellingRate),
        supplierName: batchForm.supplierName,
      });
      setIsReceiveOpen(false);
      setReceiveModalError(null);
      setBatchForm((prev) => ({
        ...prev,
        batchNumber: '',
        expiryDate: '',
        quantity: '',
        purchaseRate: '',
        mrp: '',
        sellingRate: '',
        supplierName: '',
      }));
      setNotice({ type: 'success', text: 'Stock batch received and recorded in ledger' });
      await loadData();
    } catch (err: any) {
      const msg = err?.message || 'Failed to receive batch';
      setReceiveModalError(msg);
      setNotice({ type: 'error', text: msg });
    } finally {
      setIsSubmittingBatch(false);
    }
  };

  const handleStockAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustForm.batchId) return;

    try {
      setNotice(null);
      setIsSubmittingAdjust(true);
      await inventoryApi.adjustStock({
        productId: adjustForm.productId,
        batchId: adjustForm.batchId,
        locationId: adjustForm.locationId,
        quantity: parseInt(adjustForm.quantity, 10),
        reason: adjustForm.reason,
      });
      setIsAdjustOpen(false);
      setNotice({ type: 'success', text: 'Stock adjustment recorded' });
      await loadData();
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Failed to adjust stock' });
    } finally {
      setIsSubmittingAdjust(false);
    }
  };

  const handleCreateLocation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!locationForm.name.trim()) return;
    try {
      setNotice(null);
      setIsSubmittingLocation(true);
      const res = await inventoryApi.createLocation({
        name: locationForm.name.trim(),
        type: locationForm.type,
      });
      setIsLocationOpen(false);
      setLocationForm({ name: '', type: 'PHARMACY' });
      if (res?.data?.id) {
        setBatchForm((prev) => ({ ...prev, locationId: res.data.id }));
      }
      setNotice({ type: 'success', text: `Storage location "${res?.data?.name || locationForm.name}" created` });
      await loadData();
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Failed to create storage location' });
    } finally {
      setIsSubmittingLocation(false);
    }
  };

  const handleCreateProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setNotice(null);
      setIsSubmittingProduct(true);
      const itemRes = await inventoryApi.createItem({
        name: productForm.name,
        code: productForm.code,
        categoryName: productForm.categoryName,
        unitName: productForm.unitName,
        reorderLevel: parseInt(productForm.reorderLevel, 10) || 10,
      });
      // The item exists from here on. A stock problem must not look like a failed item,
      // or the user will create the same item again.
      const createdId = itemRes?.data?.id;
      const stockLocation = locations.find((l: any) => l.type === 'PHARMACY') || locations[0];
      let stockError: string | null = null;
      if (!stockLocation?.id) {
        stockError = 'there is no storage location yet';
      } else {
        try {
          const sellingRate = parseFloat(productForm.sellingPrice) || 0;
          await inventoryApi.receiveBatch({
            productId: createdId,
            locationId: stockLocation.id,
            batchNumber: productForm.batchNumber,
            expiryDate: productForm.expiryDate,
            quantity: parseInt(productForm.quantity, 10),
            purchaseRate: parseFloat(productForm.costPrice) || 0,
            mrp: 0, // not asked on this form, same as Receive Stock Batch
            sellingRate,
          });
        } catch (err: any) {
          stockError = err?.message || 'the stock could not be recorded';
        }
      }
      setIsProductOpen(false);
      setProductForm({
        name: '',
        code: '',
        categoryName: 'Pharmaceuticals',
        unitName: 'Tablet',
        reorderLevel: '10',
        batchNumber: '',
        expiryDate: '',
        quantity: '',
        costPrice: '',
        sellingPrice: '',
      });
      setNotice(
        stockError
          ? {
              type: 'error',
              text: `Item saved, but its stock was not added: ${stockError}. Do not create the item again. Add the stock with Receive Stock Batch.`,
            }
          : { type: 'success', text: 'Item and opening stock saved' }
      );
      await loadData();
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Failed to create item' });
    } finally {
      setIsSubmittingProduct(false);
    }
  };

  const handleTransferStock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!transferForm.batchId || !transferForm.toLocationId) return;
    try {
      setNotice(null);
      setIsSubmittingTransfer(true);
      await inventoryApi.transferStock({
        productId: transferForm.productId,
        batchId: transferForm.batchId,
        fromLocationId: transferForm.fromLocationId,
        toLocationId: transferForm.toLocationId,
        quantity: parseInt(transferForm.quantity, 10),
        notes: transferForm.notes || undefined,
      });
      setIsTransferOpen(false);
      setNotice({ type: 'success', text: 'Stock transferred between locations' });
      await loadData();
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Stock transfer failed' });
    } finally {
      setIsSubmittingTransfer(false);
    }
  };

  const filteredItems = items.filter((item) => {
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return item.name?.toLowerCase().includes(q) || item.code?.toLowerCase().includes(q);
  });

  const totalStockCount = items.reduce((sum, item) => sum + (item.totalStock || 0), 0);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <Boxes className="w-6 h-6 text-info" />
            <h1 className="text-2xl font-bold text-text tracking-tight">Inventory & Materials Management</h1>
          </div>
          <p className="text-text-muted mt-1">Multi-store stock tracking, FEFO batch control, and stock ledger adjustments.</p>
        </div>
        <div className="flex items-center gap-2 shrink-0 whitespace-nowrap">
          <Button variant="secondary" onClick={() => loadData()} disabled={loading} title="Refresh" aria-label="Refresh">
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </Button>
          <Button variant="secondary" onClick={() => setIsProductOpen(true)}>
            <Plus className="w-4 h-4 mr-1.5" />
            New Item
          </Button>
          <Button variant="secondary" onClick={() => setIsAdjustOpen(true)}>
            <ArrowUpDown className="w-4 h-4 mr-1.5" />
            Stock Adjustment
          </Button>
          <Button variant="primary" onClick={() => setIsReceiveOpen(true)}>
            <Plus className="w-4 h-4 mr-1.5" />
            Receive Stock Batch
          </Button>
        </div>
      </div>

      {notice && (
        <div
          className={`p-3 rounded-lg border text-sm ${
            notice.type === 'error'
              ? 'bg-critical-bg border-critical-border text-critical-text'
              : 'bg-stable-bg border-stable-border text-stable-text'
          }`}
        >
          {notice.text}
        </div>
      )}

      {/* KPI Stat Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-surface p-5 rounded-xl border border-border shadow-sm">
          <span className="text-xs font-semibold text-text-muted uppercase">Item Master Catalog</span>
          {loading && items.length === 0 ? (
            <Skeleton className="h-9 w-16 mt-2" />
          ) : (
            <div className="text-3xl font-bold text-text mt-1 tabular-nums">{items.length}</div>
          )}
          <span className="text-xs text-text-muted">Active SKUs registered</span>
        </div>

        <div className="bg-surface p-5 rounded-xl border border-border shadow-sm">
          <span className="text-xs font-semibold text-text-muted uppercase">Total Available Units</span>
          {loading && items.length === 0 ? (
            <Skeleton className="h-9 w-20 mt-2" />
          ) : (
            <div className="text-3xl font-bold text-info mt-1 tabular-nums">{totalStockCount}</div>
          )}
          <span className="text-xs text-text-muted">
            {loading && locations.length === 0 ? 'Loading locations...' : `Across ${locations.length} store locations`}
          </span>
        </div>

        <div className="bg-surface p-5 rounded-xl border border-warning-border shadow-sm bg-warning-bg/30">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-warning-text uppercase">Low Stock Alerts</span>
            <AlertTriangle className="w-4 h-4 text-warning" />
          </div>
          {loading && items.length === 0 ? (
            <Skeleton className="h-9 w-16 mt-2" />
          ) : (
            <div className="text-3xl font-bold text-warning-text mt-1 tabular-nums">
              {alerts.lowStock.length}
            </div>
          )}
          <span className="text-xs text-warning">Items below reorder point</span>
        </div>

        <div className="bg-surface p-5 rounded-xl border border-critical-border shadow-sm bg-critical-bg/30">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-critical-text uppercase">Near Expiry Batches</span>
            <AlertOctagon className="w-4 h-4 text-critical" />
          </div>
          {loading && items.length === 0 ? (
            <Skeleton className="h-9 w-16 mt-2" />
          ) : (
            <div className="text-3xl font-bold text-critical-text mt-1 tabular-nums">
              {alerts.expiringBatches.length}
            </div>
          )}
          <span className="text-xs text-critical">Expiring within 90 days</span>
        </div>
      </div>

      {/* Tabs & Search */}
      <div className="flex flex-col sm:flex-row justify-between items-center gap-3">
        <div className="flex space-x-2 border-b border-border w-full sm:w-auto">
          <button
            onClick={() => setActiveTab('products')}
            className={`pb-3 px-3 text-sm font-semibold flex items-center border-b-2 transition-colors ${ activeTab ==='products'
                ? 'border-brand text-info'
                : 'border-transparent text-text-muted hover:text-text'
            }`}
          >
            <Package className="w-4 h-4 mr-1.5" />
            Product Catalog ({items.length})
          </button>
          <button
            onClick={() => setActiveTab('batches')}
            className={`pb-3 px-3 text-sm font-semibold flex items-center border-b-2 transition-colors ${ activeTab ==='batches'
                ? 'border-brand text-info'
                : 'border-transparent text-text-muted hover:text-text'
            }`}
          >
            <Layers className="w-4 h-4 mr-1.5" />
            FEFO Batch Tracking ({batches.length})
          </button>
          <button
            onClick={() => setActiveTab('ledger')}
            className={`pb-3 px-3 text-sm font-semibold flex items-center border-b-2 transition-colors ${ activeTab ==='ledger'
                ? 'border-brand text-info'
                : 'border-transparent text-text-muted hover:text-text'
            }`}
          >
            <ArrowUpDown className="w-4 h-4 mr-1.5" />
            Stock Movement Ledger ({ledgers.length})
          </button>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-4 h-4 absolute left-3 top-3 text-text-muted" />
          <input
            type="text"
            placeholder="Search items or SKU..."
            className="w-full pl-9 pr-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>
      </div>

      {/* Main View */}
      {loading ? (
        <div className="space-y-3 bg-surface p-6 rounded-xl border border-border">
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : error ? (
        <ErrorState title="Failed to load inventory" message={error} onRetry={loadData} />
      ) : activeTab === 'products' ? (
        filteredItems.length === 0 ? (
          <EmptyState
            title="No Inventory Products Found"
            description="Create your first medicine or medical supply in the item master."
            actionLabel="Receive Stock Batch"
            onAction={() => setIsReceiveOpen(true)}
          />
        ) : (
          <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
            <table className="w-full text-left text-sm text-text-muted">
              <thead className="bg-surface-subtle border-b border-border text-text-muted uppercase text-xs font-semibold">
                <tr>
                  <th className="px-5 py-3">Item / SKU</th>
                  <th className="px-5 py-3">Category</th>
                  <th className="px-5 py-3">Unit</th>
                  <th className="px-5 py-3">Reorder Point</th>
                  <th className="px-5 py-3">Stock Units</th>
                  <th className="px-5 py-3">Stock Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filteredItems.map((item) => (
                  <tr key={item.id} className="hover:bg-surface-subtle/60 transition-colors">
                    <td className="px-5 py-3">
                      <div className="font-semibold text-text">{item.name}</div>
                      <div className="text-xs text-text-muted font-mono">{item.code}</div>
                    </td>
                    <td className="px-5 py-3 text-text">{item.category}</td>
                    <td className="px-5 py-3 text-text">{item.unit}</td>
                    <td className="px-5 py-3 tabular-nums font-mono">{item.reorderLevel}</td>
                    <td className="px-5 py-3 font-bold text-text tabular-nums">
                      {item.totalStock}
                    </td>
                    <td className="px-5 py-3">
                      {item.totalStock === 0 ? (
                        <Badge variant="critical">Out of Stock</Badge>
                      ) : item.isLowStock ? (
                        <Badge variant="warning">Low Stock</Badge>
                      ) : (
                        <Badge variant="stable">Adequate</Badge>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </div>
        )
      ) : activeTab === 'batches' ? (
        <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-text-muted">
            <thead className="bg-surface-subtle border-b border-border text-text-muted uppercase text-xs font-semibold">
              <tr>
                <th className="px-5 py-3">Product</th>
                <th className="px-5 py-3">Batch #</th>
                <th className="px-5 py-3">Location</th>
                <th className="px-5 py-3">Available Qty</th>
                <th className="px-5 py-3">Selling Rate</th>
                <th className="px-5 py-3">Expiry Date (FEFO)</th>
                <th className="px-5 py-3 text-right">Status / Control</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {batches.map((b) => {
                const isExpired = new Date(b.expiryDate) <= new Date();
                return (
                  <tr key={b.id} className="hover:bg-surface-subtle/60 transition-colors">
                    <td className="px-5 py-3 font-semibold text-text">
                      {b.product?.name} ({b.product?.code})
                    </td>
                    <td className="px-5 py-3 font-mono font-bold text-text">{b.batchNumber}</td>
                    <td className="px-5 py-3 text-text">{b.location?.name}</td>
                    <td className="px-5 py-3 font-bold text-text tabular-nums">{b.availableQty}</td>
                    <td className="px-5 py-3 font-mono">₹{(b.sellingRate || 0).toFixed(2)}</td>
                    <td className="px-5 py-3">
                      <span className={`font-mono text-xs font-semibold ${isExpired ?'text-critical' : 'text-text'}`}>
                        {formatDateIN(b.expiryDate)}
                      </span>
                      {isExpired && <Badge variant="critical" size="sm" className="ml-2">Expired</Badge>}
                    </td>
                    <td className="px-5 py-3 text-right space-x-2">
                      <Badge
                        variant={b.status === 'ACTIVE' ? 'stable' : b.status === 'QUARANTINED' ? 'warning' : 'critical'}
                        size="sm"
                      >
                        {b.status || 'ACTIVE'}
                      </Badge>
                      {b.status === 'ACTIVE' && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={async () => {
                            try {
                              await inventoryApi.updateBatchStatus(b.id, {
                                status: 'QUARANTINED',
                                reason: 'Quality inspection hold',
                              });
                              setNotice({ type: 'success', text: `Batch ${b.batchNumber} quarantined` });
                              loadData();
                            } catch (err: any) {
                              setNotice({ type: 'error', text: err.message || 'Failed to quarantine batch' });
                            }
                          }}
                        >
                          Quarantine
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
          {valuation && (
            <div className="px-5 py-3 bg-surface-subtle border-t border-border flex flex-wrap gap-6 text-xs">
              <div>Active Stock Cost: <span className="font-mono font-bold text-text">₹{Number(valuation.activeStockValue || 0).toFixed(2)}</span></div>
              <div>Non-Usable / Hold Cost: <span className="font-mono font-bold text-warning">₹{Number(valuation.nonUsableStockValue || 0).toFixed(2)}</span></div>
              <div>Total Retail Value: <span className="font-mono font-bold text-stable">₹{Number(valuation.totalRetailValue || 0).toFixed(2)}</span></div>
            </div>
          )}
        </div>
      ) : (
        <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-text-muted">
            <thead className="bg-surface-subtle border-b border-border text-text-muted uppercase text-xs font-semibold">
              <tr>
                <th className="px-5 py-3">Timestamp</th>
                <th className="px-5 py-3">Type</th>
                <th className="px-5 py-3">Product / Batch</th>
                <th className="px-5 py-3">Location</th>
                <th className="px-5 py-3 text-right">Qty Delta</th>
                <th className="px-5 py-3">Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {ledgers.map((l) => (
                <tr key={l.id} className="hover:bg-surface-subtle/60 transition-colors">
                  <td className="px-5 py-3 text-xs font-mono">{formatDateTimeIN(l.createdAt)}</td>
                  <td className="px-5 py-3">
                    <Badge variant={l.quantity > 0 ? 'stable' : 'warning'} size="sm">{l.transactionType}</Badge>
                  </td>
                  <td className="px-5 py-3 font-medium text-text">
                    {l.product?.name} <span className="font-mono text-xs text-text-muted">({l.batch?.batchNumber})</span>
                  </td>
                  <td className="px-5 py-3">{l.location?.name}</td>
                  <td className={`px-5 py-3 text-right font-mono font-bold ${l.quantity > 0 ? 'text-stable' : 'text-critical'}`}>
                    {l.quantity > 0 ? `+${l.quantity}` : l.quantity}
                  </td>
                  <td className="px-5 py-3 text-xs">{l.notes || '—'}</td>
                </tr>
              ))}
              {ledgers.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-5 py-8 text-center text-sm text-text-muted">No stock movements recorded yet.</td>
                </tr>
              )}
            </tbody>
          </table>
          </div>
        </div>
      )}

      {/* New Storage Location Modal */}
      <Dialog isOpen={isLocationOpen} onClose={() => setIsLocationOpen(false)} title="Create Storage Location">
        <form onSubmit={handleCreateLocation} className="space-y-4">
          <Input
            label="Location Name *"
            placeholder="e.g. Main Pharmacy Store"
            value={locationForm.name}
            onChange={(e) => setLocationForm({ ...locationForm, name: e.target.value })}
            required
          />
          <Select
            label="Store Type *"
            value={locationForm.type}
            onChange={(e) => setLocationForm({ ...locationForm, type: e.target.value as any })}
            options={[
              { value: 'PHARMACY', label: 'Pharmacy Store' },
              { value: 'MAIN_STORE', label: 'Central / Main Store' },
              { value: 'WARD_STORE', label: 'Ward Sub-Store' },
            ]}
          />
          <div className="flex justify-end space-x-3 pt-3 border-t border-border">
            <Button variant="secondary" type="button" onClick={() => setIsLocationOpen(false)}>Cancel</Button>
            <Button variant="primary" type="submit" disabled={isSubmittingLocation || !locationForm.name.trim()}>
              {isSubmittingLocation ? 'Creating...' : 'Create Location'}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* New Product Modal */}
      <Dialog isOpen={isProductOpen} onClose={() => setIsProductOpen(false)} title="Register New Inventory Item">
        <form onSubmit={handleCreateProduct} className="space-y-4">
          <Input label="Item Name *" value={productForm.name} onChange={(e) => setProductForm({ ...productForm, name: e.target.value })} required />
          <Input label="Reorder Level" type="number" min="0" value={productForm.reorderLevel} onChange={(e) => setProductForm({ ...productForm, reorderLevel: e.target.value })} />
          <div className="grid grid-cols-2 gap-3">
            <Input label="Category" value={productForm.categoryName} onChange={(e) => setProductForm({ ...productForm, categoryName: e.target.value })} />
            <div className="relative">
              <Input
                label="Unit"
                placeholder="Type or select unit..."
                value={productForm.unitName}
                onFocus={() => setIsUnitDropdownOpen(true)}
                onBlur={() => setTimeout(() => setIsUnitDropdownOpen(false), 150)}
                onChange={(e) => {
                  setProductForm({ ...productForm, unitName: e.target.value });
                  setIsUnitDropdownOpen(true);
                }}
              />
              {isUnitDropdownOpen && (
                <div className="absolute z-50 left-0 right-0 mt-1 max-h-44 overflow-y-auto bg-surface border border-border rounded-lg shadow-lg py-1">
                  {['Tablet', 'Capsule', 'Injection', 'Syrup', 'Drops', 'Ointment', 'Cream', 'Gel', 'Inhaler', 'Powder', 'Sachet', 'Vial', 'Ampoule', 'Bottle', 'Strip', 'Box', 'Piece']
                    .filter((u) => u.toLowerCase().includes(productForm.unitName.trim().toLowerCase()))
                    .map((u) => (
                      <button
                        key={u}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          setProductForm({ ...productForm, unitName: u });
                          setIsUnitDropdownOpen(false);
                        }}
                        className="w-full text-left px-3 py-1.5 text-xs text-text hover:bg-surface-subtle transition-colors"
                      >
                        {u}
                      </button>
                    ))}
                </div>
              )}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Input label="Batch Number *" placeholder="e.g. BATCH-2026-A1" value={productForm.batchNumber} onChange={(e) => setProductForm({ ...productForm, batchNumber: e.target.value })} required />
            <Input label="Expiry Date *" type="date" value={productForm.expiryDate} onChange={(e) => setProductForm({ ...productForm, expiryDate: e.target.value })} required />
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Input label="Received Qty *" type="number" min="1" value={productForm.quantity} onChange={(e) => setProductForm({ ...productForm, quantity: e.target.value })} required />
            <Input label="Purchase Rate (₹) *" type="number" step="0.01" min="0" value={productForm.costPrice} onChange={(e) => setProductForm({ ...productForm, costPrice: e.target.value })} required />
            <Input label="Selling Rate (₹) *" type="number" step="0.01" min="0" value={productForm.sellingPrice} onChange={(e) => setProductForm({ ...productForm, sellingPrice: e.target.value })} required />
          </div>
          <div className="flex justify-end space-x-3 pt-3 border-t border-border">
            <Button variant="secondary" type="button" onClick={() => setIsProductOpen(false)}>Cancel</Button>
            <Button variant="primary" type="submit" disabled={isSubmittingProduct}>{isSubmittingProduct ? 'Saving...' : 'Create Item'}</Button>
          </div>
        </form>
      </Dialog>

      {/* Transfer Stock Modal */}
      <Dialog isOpen={isTransferOpen} onClose={() => setIsTransferOpen(false)} title="Transfer Stock Between Locations">
        <form onSubmit={handleTransferStock} className="space-y-4">
          <Select
            label="Source Batch"
            value={transferForm.batchId}
            onChange={(e) => {
              const b = batches.find((x) => x.id === e.target.value);
              setTransferForm({
                ...transferForm,
                batchId: e.target.value,
                productId: b?.productId || '',
                fromLocationId: b?.locationId || '',
              });
            }}
            options={batches.map((b) => ({
              value: b.id,
              label: `${b.product?.name} (${b.batchNumber}) @ ${b.location?.name} — Qty: ${b.availableQty}`,
            }))}
          />
          <Select
            label="Destination Location"
            value={transferForm.toLocationId}
            onChange={(e) => setTransferForm({ ...transferForm, toLocationId: e.target.value })}
            options={locations
              .filter((l) => l.id !== transferForm.fromLocationId)
              .map((l) => ({ value: l.id, label: `${l.name} (${l.type})` }))}
          />
          <Input
            label="Quantity to Transfer"
            type="number"
            min="1"
            value={transferForm.quantity}
            onChange={(e) => setTransferForm({ ...transferForm, quantity: e.target.value })}
            required
          />
          <Input
            label="Transfer Notes"
            value={transferForm.notes}
            onChange={(e) => setTransferForm({ ...transferForm, notes: e.target.value })}
            placeholder="e.g. Ward replenishment"
          />
          <div className="flex justify-end space-x-3 pt-3 border-t border-border">
            <Button variant="secondary" type="button" onClick={() => setIsTransferOpen(false)}>Cancel</Button>
            <Button variant="primary" type="submit" disabled={isSubmittingTransfer || !transferForm.toLocationId}>
              {isSubmittingTransfer ? 'Transferring...' : 'Confirm Transfer'}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Receive Stock Batch Modal */}
      <Dialog
        isOpen={isReceiveOpen}
        onClose={() => { setIsReceiveOpen(false); setReceiveModalError(null); }}
        title="Receive New Inventory Stock Batch"
      >
        <form onSubmit={handleReceiveBatch} className="space-y-4">
          {receiveModalError && (
            <div role="alert" className="p-2.5 rounded-lg bg-critical-bg border border-critical-border text-critical-text text-xs">
              {receiveModalError}
            </div>
          )}
          <Select
            label="Product / SKU"
            value={batchForm.productId}
            onChange={(e) => setBatchForm({ ...batchForm, productId: e.target.value })}
            options={items.map((i) => ({ value: i.id, label: `${i.name} (${i.code})` }))}
          />

          <div className="space-y-1.5">
            <Select
              label="Storage Location"
              value={batchForm.locationId}
              onChange={(e) => setBatchForm({ ...batchForm, locationId: e.target.value })}
              options={
                locations.length > 0
                  ? locations.map((loc) => ({ value: loc.id, label: `${loc.name} (${loc.type})` }))
                  : [{ value: '', label: 'No storage locations configured' }]
              }
            />
            {locations.length === 0 && (
              <div className="flex items-center justify-between text-xs bg-warning-bg text-warning-text border border-warning-border px-2.5 py-1.5 rounded-md">
                <span>Create a Pharmacy or Main Store location before receiving stock.</span>
                <button
                  type="button"
                  onClick={() => {
                    setIsReceiveOpen(false);
                    setIsLocationOpen(true);
                  }}
                  className="font-semibold underline ml-2 shrink-0"
                >
                  + Create Location
                </button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Input
              label="Batch Number"
              placeholder="e.g. BATCH-2026-A1"
              value={batchForm.batchNumber}
              onChange={(e) => setBatchForm({ ...batchForm, batchNumber: e.target.value })}
              required
            />
            <DateInput
              label="Expiry Date *"
              value={batchForm.expiryDate}
              onChange={(e) => setBatchForm({ ...batchForm, expiryDate: e.target.value })}
              required
            />
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <Input
              label="Received Qty"
              type="number"
              min="1"
              value={batchForm.quantity}
              onChange={(e) => setBatchForm({ ...batchForm, quantity: e.target.value })}
              required
            />
            <Input
              label="Purchase Rate (₹)"
              value={batchForm.purchaseRate}
              onChange={(e) => setBatchForm({ ...batchForm, purchaseRate: e.target.value })}
              required
            />
            <Input
              label="Selling Rate (₹)"
              value={batchForm.sellingRate}
              onChange={(e) => setBatchForm({ ...batchForm, sellingRate: e.target.value })}
              required
            />
          </div>

          <Input
            label="Supplier"
            value={batchForm.supplierName}
            onChange={(e) => setBatchForm({ ...batchForm, supplierName: e.target.value })}
          />

          <div className="flex justify-end space-x-3 pt-3 border-t border-border">
            <Button variant="secondary" type="button" onClick={() => setIsReceiveOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" disabled={isSubmittingBatch}>
              {isSubmittingBatch ? 'Saving...' : 'Add to Stock'}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Stock Adjustment Modal */}
      <Dialog
        isOpen={isAdjustOpen}
        onClose={() => setIsAdjustOpen(false)}
        title="Stock Adjustment / Write-Off"
      >
        <form onSubmit={handleStockAdjustment} className="space-y-4">
          <Select
            label="Select Batch to Adjust"
            value={adjustForm.batchId}
            onChange={(e) => {
              const b = batches.find((x) => x.id === e.target.value);
              setAdjustForm({
                ...adjustForm,
                batchId: e.target.value,
                productId: b?.productId || adjustForm.productId,
                locationId: b?.locationId || adjustForm.locationId,
              });
            }}
            options={batches.map((b) => ({
              value: b.id,
              label: `${b.product?.name} (Batch: ${b.batchNumber}, Available: ${b.availableQty})`,
            }))}
          />

          <Input
            label="Adjustment Quantity (negative to deduct, positive to add)"
            type="number"
            value={adjustForm.quantity}
            onChange={(e) => setAdjustForm({ ...adjustForm, quantity: e.target.value })}
            required
          />

          <Textarea
            label="Audit Justification / Reason"
            value={adjustForm.reason}
            onChange={(e) => setAdjustForm({ ...adjustForm, reason: e.target.value })}
            required
            rows={2}
          />

          <div className="flex justify-end space-x-3 pt-3 border-t border-border">
            <Button variant="secondary" type="button" onClick={() => setIsAdjustOpen(false)}>
              Cancel
            </Button>
            <Button variant="destructive" type="submit" disabled={isSubmittingAdjust || !adjustForm.batchId}>
              {isSubmittingAdjust ? 'Adjusting...' : 'Confirm Adjustment'}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
