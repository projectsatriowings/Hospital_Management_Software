'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { FlaskConical, Plus, Pencil, Trash2, ArrowLeft, RefreshCw } from 'lucide-react';
import { laboratoryApi } from '@/lib/api';
import { Button, Badge, Dialog, Input, Select, Skeleton, ErrorState } from '@enterprise-hms/ui';

type ParamRow = {
  name: string;
  code: string;
  unit: string;
  minRange: string;
  maxRange: string;
  criticalLow: string;
  criticalHigh: string;
};

const emptyParam = (): ParamRow => ({
  name: '',
  code: '',
  unit: '',
  minRange: '',
  maxRange: '',
  criticalLow: '',
  criticalHigh: '',
});

export default function LabCatalogPage() {
  const [categories, setCategories] = useState<any[]>([]);
  const [services, setServices] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editing, setEditing] = useState<any | null>(null);
  const [form, setForm] = useState({ name: '', code: '', categoryId: '', price: '', turnaroundTime: '' });
  const [params, setParams] = useState<ParamRow[]>([emptyParam()]);
  const [newCategory, setNewCategory] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState('');

  const loadData = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [cRes, sRes] = await Promise.all([
        laboratoryApi.getCatalogCategories(),
        laboratoryApi.getCatalogServices(),
      ]);
      if (cRes.data) setCategories(cRes.data);
      if (sRes.data) setServices(sRes.data);
    } catch (err: any) {
      setLoadError(err?.message || 'Failed to load laboratory catalog');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const openCreate = () => {
    setEditing(null);
    setForm({ name: '', code: '', categoryId: categories[0]?.id || '', price: '', turnaroundTime: '' });
    setParams([emptyParam()]);
    setNewCategory('');
    setError('');
    setIsModalOpen(true);
  };

  const openEdit = (svc: any) => {
    setEditing(svc);
    setForm({
      name: svc.name || '',
      code: svc.code || '',
      categoryId: svc.categoryId || '',
      price: svc.price != null ? String(svc.price) : '',
      turnaroundTime: svc.turnaroundTime != null ? String(svc.turnaroundTime) : '',
    });
    const rows: ParamRow[] = (svc.panels || []).map((p: any) => {
      const par = p.parameter || {};
      const range = (par.ranges || [])[0] || {};
      return {
        name: par.name || '',
        code: par.code || '',
        unit: par.unit || '',
        minRange: range.minRange != null ? String(range.minRange) : '',
        maxRange: range.maxRange != null ? String(range.maxRange) : '',
        criticalLow: range.criticalLow != null ? String(range.criticalLow) : '',
        criticalHigh: range.criticalHigh != null ? String(range.criticalHigh) : '',
      };
    });
    setParams(rows.length > 0 ? rows : [emptyParam()]);
    setNewCategory('');
    setError('');
    setIsModalOpen(true);
  };

  const updateParam = (idx: number, field: keyof ParamRow, value: string) => {
    setParams((prev) => prev.map((p, i) => (i === idx ? { ...p, [field]: value } : p)));
  };

  const num = (v: string) => (v.trim() === '' ? undefined : Number(v));

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    setError('');
    try {
      let categoryId = form.categoryId;
      if (newCategory.trim()) {
        const cRes = await laboratoryApi.createCatalogCategory({ name: newCategory.trim() });
        categoryId = cRes.data?.id;
      }
      const payload: any = {
        name: form.name,
        code: form.code.trim() ? form.code.toUpperCase() : undefined,
        categoryId,
        price: num(form.price),
        turnaroundTime: num(form.turnaroundTime),
        resultType: params.filter((p) => p.name.trim()).length > 1 ? 'PANEL' : 'NUMERIC',
        parameters: params
          .filter((p) => p.name.trim())
          .map((p) => ({
            name: p.name,
            code: p.code.trim() ? p.code.toUpperCase() : undefined,
            unit: p.unit || undefined,
            ranges: [
              {
                gender: 'ANY',
                minRange: num(p.minRange),
                maxRange: num(p.maxRange),
                criticalLow: num(p.criticalLow),
                criticalHigh: num(p.criticalHigh),
              },
            ],
          })),
      };
      if (editing) {
        await laboratoryApi.updateCatalogService(editing.id, payload);
      } else {
        await laboratoryApi.createCatalogService(payload);
      }
      setIsModalOpen(false);
      loadData();
    } catch (err: any) {
      setError(err.message || 'Failed to save test');
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async (svc: any) => {
    if (!confirm(`Deactivate test "${svc.name}"? It will no longer appear in the catalog.`)) return;
    try {
      await laboratoryApi.deleteCatalogService(svc.id);
      loadData();
    } catch (err: any) {
      alert(err.message || 'Failed to deactivate test');
    }
  };

  const grouped = categories.map((cat) => ({
    category: cat,
    services: services.filter((s) => s.categoryId === cat.id),
  }));
  const ungrouped = services.filter((s) => !categories.some((c) => c.id === s.categoryId));

  const renderServiceRow = (svc: any) => (
    <div key={svc.id} className="flex items-center justify-between p-3 border border-border rounded-lg">
      <div>
        <div className="font-semibold text-text text-sm">
          {svc.name} <Badge variant="neutral">{svc.code}</Badge>
        </div>
        <div className="text-xs text-text-muted mt-0.5">
          {svc.price != null ? `Rs. ${svc.price}` : 'No price'}
          {svc.turnaroundTime ? ` · TAT ${svc.turnaroundTime} min` : ''} · {(svc.panels || []).length} parameter(s)
          {(svc.panels || []).length > 0 && (
            <span> — {(svc.panels || []).map((p: any) => p.parameter?.name).filter(Boolean).join(', ')}</span>
          )}
        </div>
      </div>
      <div className="flex space-x-2 shrink-0">
        <Button variant="secondary" onClick={() => openEdit(svc)}>
          <Pencil className="w-3.5 h-3.5 mr-1" /> Edit
        </Button>
        <Button variant="destructive" onClick={() => handleDelete(svc)}>
          <Trash2 className="w-3.5 h-3.5 mr-1" /> Deactivate
        </Button>
      </div>
    </div>
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <FlaskConical className="w-6 h-6 text-info" />
            <h1 className="text-2xl font-bold text-text tracking-tight">Laboratory Test Catalog</h1>
          </div>
          <p className="text-text-muted mt-1">
            Tests, prices and reference ranges. Result entry auto-fills units and flags (LOW / HIGH / CRITICAL) from these ranges.
          </p>
        </div>
        <div className="flex space-x-3">
          <Link href="/laboratory">
            <Button variant="secondary">
              <ArrowLeft className="w-4 h-4 mr-1.5" /> Lab Hub
            </Button>
          </Link>
          <Button variant="secondary" onClick={() => loadData()} disabled={loading}>
            <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </Button>
          <Button onClick={openCreate}>
            <Plus className="w-4 h-4 mr-1.5" /> Add Test
          </Button>
        </div>
      </div>

      {loading ? (
        <div className="space-y-4">
          {[1, 2].map((i) => (
            <div key={i} className="bg-surface p-5 rounded-xl border border-border shadow-sm space-y-3">
              <Skeleton className="h-5 w-40" />
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
            </div>
          ))}
        </div>
      ) : loadError ? (
        <ErrorState title="Failed to load catalog" message={loadError} onRetry={loadData} />
      ) : services.length === 0 ? (
        <div className="p-8 text-center text-sm text-text-muted bg-surface border border-border rounded-xl">
          No tests in the catalog yet. Click &ldquo;Add Test&rdquo; to create the first one.
        </div>
      ) : (
        <div className="space-y-6">
          {grouped
            .filter((g) => g.services.length > 0)
            .map((g) => (
              <div key={g.category.id} className="bg-surface p-5 rounded-xl border border-border shadow-sm space-y-3">
                <h2 className="font-bold text-text">{g.category.name}</h2>
                {g.services.map(renderServiceRow)}
              </div>
            ))}
          {ungrouped.length > 0 && (
            <div className="bg-surface p-5 rounded-xl border border-border shadow-sm space-y-3">
              <h2 className="font-bold text-text">Other</h2>
              {ungrouped.map(renderServiceRow)}
            </div>
          )}
        </div>
      )}

      <Dialog isOpen={isModalOpen} onClose={() => setIsModalOpen(false)} title={editing ? 'Edit Test' : 'Add Test'}>
        <form onSubmit={handleSave} className="space-y-4 max-h-[70vh] overflow-y-auto pr-1">
          {error && (
            <div className="p-3 bg-critical-bg border border-critical-border rounded-lg text-xs text-critical-text">{error}</div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-text mb-1">Test Name *</label>
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Vitamin D Total" required />
            </div>
            <div>
              <label className="block text-xs font-semibold text-text mb-1">Category</label>
              <Select
                className="w-full px-3 py-2 border border-border rounded-lg text-sm bg-surface focus:outline-none focus:ring-2 focus:ring-brand"
                value={form.categoryId}
                onChange={(e: any) => setForm({ ...form, categoryId: e.target.value })}
              >
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </Select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-text mb-1">Or New Category</label>
              <Input value={newCategory} onChange={(e) => setNewCategory(e.target.value)} placeholder="Leave blank to use selected" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-text mb-1">Price (Rs.)</label>
              <Input type="number" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} placeholder="e.g. 1200" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-text mb-1">Turnaround (minutes)</label>
              <Input type="number" value={form.turnaroundTime} onChange={(e) => setForm({ ...form, turnaroundTime: e.target.value })} placeholder="e.g. 480" />
            </div>
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-text">Parameters & Reference Ranges</h3>
              <Button variant="secondary" type="button" onClick={() => setParams((p) => [...p, emptyParam()])}>
                <Plus className="w-3.5 h-3.5 mr-1" /> Add Parameter
              </Button>
            </div>
            {params.map((p, idx) => (
              <div key={idx} className="border border-border rounded-lg p-3 space-y-2">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <Input value={p.name} onChange={(e) => updateParam(idx, 'name', e.target.value)} placeholder="Parameter name" />
                  <Input value={p.unit} onChange={(e) => updateParam(idx, 'unit', e.target.value)} placeholder="Unit (e.g. g/dL)" />
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <Input type="number" step="any" value={p.minRange} onChange={(e) => updateParam(idx, 'minRange', e.target.value)} placeholder="Normal min" />
                  <Input type="number" step="any" value={p.maxRange} onChange={(e) => updateParam(idx, 'maxRange', e.target.value)} placeholder="Normal max" />
                  <Input type="number" step="any" value={p.criticalLow} onChange={(e) => updateParam(idx, 'criticalLow', e.target.value)} placeholder="Critical low" />
                  <Input type="number" step="any" value={p.criticalHigh} onChange={(e) => updateParam(idx, 'criticalHigh', e.target.value)} placeholder="Critical high" />
                </div>
                {params.length > 1 && (
                  <button
                    type="button"
                    className="text-xs text-critical-text font-semibold cursor-pointer"
                    onClick={() => setParams((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    Remove parameter
                  </button>
                )}
              </div>
            ))}
          </div>

          <div className="flex justify-end space-x-3 pt-3 border-t border-border">
            <Button variant="secondary" type="button" onClick={() => setIsModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={isSaving}>
              {isSaving ? 'Saving...' : editing ? 'Save Changes' : 'Add Test'}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
