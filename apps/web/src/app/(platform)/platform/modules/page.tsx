'use client';

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Boxes, RefreshCw, Save, CheckCircle2, Search, X } from 'lucide-react';
import { Button, Badge, Select, Input, ErrorState, ToastContainer, ToastMessage } from '@enterprise-hms/ui';
import { platformAdminApi } from '@/lib/api';

export default function PlatformModulesPage() {
  const [customers, setCustomers] = useState<any[]>([]);
  const [customerSearch, setCustomerSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [moduleSearch, setModuleSearch] = useState('');
  const [modules, setModules] = useState<any[]>([]);
  const [selectedTenantId, setSelectedTenantId] = useState('');
  const [enabledMods, setEnabledMods] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const toastSeqRef = useRef(0);
  const addToast = useCallback((toast: Omit<ToastMessage, 'id'>) => {
    toastSeqRef.current += 1;
    const id = `mod-toast-${Date.now()}-${toastSeqRef.current}`;
    setToasts((prev) => [...prev.filter((t) => t.title !== toast.title), { ...toast, id }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5000);
  }, []);
  const reqSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const selectedTenantIdRef = useRef('');
  const modulesCountRef = useRef(0);
  useEffect(() => {
    selectedTenantIdRef.current = selectedTenantId;
    modulesCountRef.current = modules.length;
  }, [selectedTenantId, modules.length]);

  useEffect(() => {
    const trimmed = customerSearch.trim();
    if (trimmed === debouncedSearch) return;
    const t = setTimeout(() => setDebouncedSearch(trimmed), 150);
    return () => clearTimeout(t);
  }, [customerSearch, debouncedSearch]);

  const loadAll = useCallback(async (opts?: { preserveSavedMsg?: boolean }) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++reqSeqRef.current;
    try {
      setLoading(true);
      setError(null);
      const searchVal = debouncedSearch || undefined;
      const [modRes, firstPage] = await Promise.all([
        modulesCountRef.current === 0 ? platformAdminApi.getModules() : Promise.resolve(null),
        platformAdminApi.getCustomers(
          { search: searchVal, compact: true, page: 1, limit: 200 },
          controller.signal
        ),
      ]);
      if (modRes?.data?.modules) {
        setModules(modRes.data.modules);
      }
      let list: any[] = [...(firstPage.data || [])];
      const totalPages = Number(firstPage.meta?.totalPages || 1);
      if (totalPages > 1) {
        const restPages = await Promise.all(
          Array.from({ length: totalPages - 1 }, (_, idx) =>
            platformAdminApi.getCustomers(
              { search: searchVal, compact: true, page: idx + 2, limit: 200 },
              controller.signal
            )
          )
        );
        for (const p of restPages) {
          if (Array.isArray(p.data)) list = list.concat(p.data);
        }
      }
      if (seq !== reqSeqRef.current) return;
      const qLower = debouncedSearch.toLowerCase();
      if (qLower) {
        const directMatches = list.filter(
          (c: any) =>
            String(c.tenantCode || '').toLowerCase().includes(qLower) ||
            String(c.organizationName || '').toLowerCase().includes(qLower) ||
            String(c.contactEmail || '').toLowerCase().includes(qLower)
        );
        if (directMatches.length > 0) {
          list = directMatches;
        }
      }
      setCustomers(list);
      const currentSelected = selectedTenantIdRef.current;
      const exactMatch = qLower
        ? list.find(
            (c: any) =>
              String(c.tenantCode || '').toLowerCase() === qLower ||
              String(c.organizationName || '').toLowerCase() === qLower
          )
        : undefined;
      if (debouncedSearch && (list.length === 1 || exactMatch)) {
        const target = exactMatch || list[0];
        setSelectedTenantId(target.tenantId);
        setEnabledMods(target.enabledModules || ['foundation']);
        if (!opts?.preserveSavedMsg && currentSelected !== target.tenantId) {
          setSavedMsg(null);
        }
      } else if (currentSelected && !list.some((c: any) => c.tenantId === currentSelected)) {
        setSelectedTenantId('');
        setEnabledMods([]);
        if (!opts?.preserveSavedMsg) setSavedMsg(null);
      } else if (currentSelected) {
        const updated = list.find((c: any) => c.tenantId === currentSelected);
        if (updated && !opts?.preserveSavedMsg) {
          setEnabledMods(updated.enabledModules || ['foundation']);
        }
      }
    } catch (err: any) {
      if (err?.name === 'AbortError' || err?.code === 'REQUEST_ABORTED' || seq !== reqSeqRef.current) return;
      setError(err.message || 'Failed to load modules');
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }, [debouncedSearch]);

  const filteredModules = useMemo(() => {
    const q = moduleSearch.trim().toLowerCase();
    if (!q) return modules;
    return modules.filter((m) => {
      const idText = String(m.id || '').toLowerCase();
      const nameText = String(m.name || '').toLowerCase();
      const descText = String(m.description || '').toLowerCase();
      return idText.includes(q) || nameText.includes(q) || descText.includes(q);
    });
  }, [modules, moduleSearch]);

  const resolvedPreview = useMemo(() => {
    const byId = new Map(modules.map((m) => [m.id, m]));
    const all = new Set<string>(['foundation']);
    const autoAdded = new Set<string>();
    const visit = (id: string, isAuto: boolean) => {
      if (all.has(id)) return;
      const mod = byId.get(id);
      if (mod && (mod.status === 'DEFERRED' || mod.status === 'COMING_SOON')) return;
      if (mod) {
        for (const dep of mod.requires || []) visit(dep, true);
      }
      all.add(id);
      if (isAuto && !enabledMods.includes(id)) autoAdded.add(id);
    };
    for (const id of enabledMods) visit(id, false);
    return { all: Array.from(all), autoAdded: Array.from(autoAdded) };
  }, [modules, enabledMods]);

  useEffect(() => {
    void loadAll();
    return () => {
      abortRef.current?.abort();
    };
  }, [loadAll]);

  const selectedCustomer = useMemo(
    () => customers.find((c) => c.tenantId === selectedTenantId) || null,
    [customers, selectedTenantId]
  );

  const handleSelectCustomer = (tid: string) => {
    setSelectedTenantId(tid);
    setSavedMsg(null);
    if (!tid) {
      setEnabledMods([]);
      return;
    }
    const found = customers.find((c) => c.tenantId === tid);
    setEnabledMods(found?.enabledModules || ['foundation']);
  };

  const handleSave = async () => {
    if (!selectedTenantId || !selectedCustomer) return;
    try {
      setSaving(true);
      setError(null);
      setSavedMsg(null);
      const res = await platformAdminApi.updateCustomerModules(selectedTenantId, resolvedPreview.all);
      const updatedList: string[] = res.data?.enabledModules || resolvedPreview.all;
      setEnabledMods(updatedList);
      setCustomers((prev) =>
        prev.map((c) => (c.tenantId === selectedTenantId ? { ...c, enabledModules: updatedList } : c))
      );
      const msg = `${selectedCustomer.organizationName}: ${updatedList.length} modules saved & active.`;
      setSavedMsg(msg);
      addToast({ title: 'Customer Modules Updated', description: msg, variant: 'success' });
      await loadAll({ preserveSavedMsg: true });
    } catch (err: any) {
      const msg = err.message || 'Failed to save module entitlements';
      setError(msg);
      addToast({ title: 'Save Failed', description: msg, variant: 'error' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <ToastContainer toasts={toasts} onDismiss={(id) => setToasts((t) => t.filter((x) => x.id !== id))} />
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-text">Module Management</h1>
          <p className="text-sm text-text-muted mt-0.5">
            Configure customer-specific module entitlements with automatic dependency resolution.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void loadAll()} disabled={loading}>
          <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      {error && <ErrorState title="Module Error" message={error} onRetry={() => void loadAll()} />}

      <div className="bg-surface border border-border rounded-xl p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 w-full lg:max-w-2xl">
            <div className="relative">
              <Input
                label="Search Organization"
                leftAdornment={<Search className="w-4 h-4" />}
                placeholder="Name, code, or city..."
                value={customerSearch}
                onChange={(e) => {
                  const val = e.target.value;
                  setCustomerSearch(val);
                  if (val.trim() === '') setDebouncedSearch('');
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    setDebouncedSearch(customerSearch.trim());
                  }
                }}
                className="pr-8"
              />
              {customerSearch && (
                <button
                  type="button"
                  aria-label="Clear organization search"
                  onClick={() => {
                    setCustomerSearch('');
                    setDebouncedSearch('');
                  }}
                  className="absolute right-2.5 bottom-2.5 text-text-muted hover:text-text cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
            <Select
              label={`Select Customer Organization * (${customers.length} matching)`}
              value={selectedTenantId}
              onChange={(e) => handleSelectCustomer(e.target.value)}
              options={[
                {
                  value: '',
                  label:
                    loading && customers.length === 0
                      ? '-- Loading organizations... --'
                      : customers.length === 0
                      ? '-- No matching organizations --'
                      : `-- Select Customer Organization (${customers.length} found) --`,
                },
                ...customers.map((c) => ({
                  value: c.tenantId,
                  label: `${c.organizationName} (${c.tenantCode}) · ${(c.enabledModules || []).length} mods`,
                })),
              ]}
            />
          </div>
          <div className="flex items-center gap-3">
            {savedMsg && (
              <span className="text-xs text-stable flex items-center gap-1 font-medium">
                <CheckCircle2 className="w-4 h-4" /> {savedMsg}
              </span>
            )}
            <Button
              variant="primary"
              size="sm"
              isLoading={saving}
              disabled={!selectedTenantId || !selectedCustomer}
              onClick={handleSave}
            >
              <Save className="w-4 h-4 mr-1.5" />
              Save Customer Modules
            </Button>
          </div>
        </div>

        {!selectedCustomer ? (
          <div className="p-4 rounded-lg bg-surface-subtle border border-border text-xs text-text-muted">
            Select a customer organization above to view or edit its module entitlements. Save is disabled until an organization is explicitly selected.
          </div>
        ) : (() => {
          const savedSet = new Set(selectedCustomer.enabledModules || ['foundation']);
          const activeCatalogCount = modules.filter(
            (m) => m.status !== 'DEFERRED' && m.status !== 'COMING_SOON'
          ).length || resolvedPreview.all.length;
          const deferredCatalogCount = Math.max(0, modules.length - activeCatalogCount);
          const hasUnsavedChanges =
            resolvedPreview.all.length !== savedSet.size ||
            resolvedPreview.all.some((id) => !savedSet.has(id));
          return (
            <div className="p-3 rounded-lg bg-brand/5 border border-brand/20 text-xs text-text flex flex-wrap items-center justify-between gap-2">
              <span>
                Editing modules for: <strong>{selectedCustomer.organizationName}</strong> ({selectedCustomer.tenantCode})
              </span>
              <div className="flex items-center gap-2">
                {hasUnsavedChanges && (
                  <Badge variant="warning" size="sm">
                    Unsaved changes
                  </Badge>
                )}
                <Badge variant={hasUnsavedChanges ? 'info' : 'stable'} size="sm">
                  {resolvedPreview.all.length} of {activeCatalogCount} in-scope ({modules.length} total incl. {deferredCatalogCount} deferred)
                </Badge>
              </div>
            </div>
          );
        })()}

        {resolvedPreview.autoAdded.length > 0 && (
          <div className="p-3 rounded-lg bg-info-bg border border-info-border text-xs text-info-text">
            Required dependencies will be enabled automatically:{' '}
            <strong>
              {resolvedPreview.autoAdded
                .map((id) => modules.find((m) => m.id === id)?.name || id)
                .join(', ')}
            </strong>
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1">
          <div className="relative w-full sm:w-80">
            <Input
              placeholder="Filter modules by name or code (e.g. RIS, pharmacy)..."
              leftAdornment={<Search className="w-4 h-4" />}
              value={moduleSearch}
              onChange={(e) => setModuleSearch(e.target.value)}
              className="pr-8"
            />
            {moduleSearch && (
              <button
                type="button"
                aria-label="Clear module filter"
                onClick={() => setModuleSearch('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-muted hover:text-text cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
          <span className="text-xs text-text-muted">
            Showing {filteredModules.length} of {modules.length} modules
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 pt-2">
          {filteredModules.length === 0 ? (
            <div className="col-span-full p-6 text-center text-xs text-text-muted border border-border rounded-lg">
              No modules match &quot;{moduleSearch}&quot;.{' '}
              <button type="button" onClick={() => setModuleSearch('')} className="text-brand underline ml-1">
                Clear filter
              </button>
            </div>
          ) : null}
          {filteredModules.map((m) => {
            const isDeferred = m.status === 'DEFERRED' || m.status === 'COMING_SOON';
            const checked = !isDeferred && resolvedPreview.all.includes(m.id);
            const isAuto = !isDeferred && resolvedPreview.autoAdded.includes(m.id);
            const statusLabel =
              m.status === 'DEFERRED'
                ? 'Deferred'
                : m.status === 'COMING_SOON'
                ? 'Planned'
                : m.id === 'foundation'
                ? 'Core (Always On)'
                : checked
                ? 'Enabled'
                : 'Available';
            return (
              <label
                key={m.id}
                className={`p-3 rounded-lg border text-xs flex items-start gap-2.5 ${
                  isDeferred
                    ? 'border-border bg-surface-subtle opacity-75 cursor-not-allowed'
                    : checked
                    ? 'border-brand bg-brand/5 cursor-pointer'
                    : 'border-border bg-surface-subtle cursor-pointer'
                }`}
              >
                <input
                  type="checkbox"
                  disabled={!selectedCustomer || m.id === 'foundation' || isDeferred}
                  checked={selectedCustomer ? checked : false}
                  onChange={() =>
                    setEnabledMods((prev) =>
                      prev.includes(m.id) ? prev.filter((x) => x !== m.id) : [...prev, m.id]
                    )
                  }
                  className="mt-0.5"
                />
                <div className="min-w-0">
                  <div className="font-semibold text-text flex flex-wrap items-center gap-1.5">
                    <Boxes className="w-3.5 h-3.5 text-brand shrink-0" />
                    <span>{m.name}</span>
                    <Badge
                      variant={
                        m.status === 'DEFERRED' || m.status === 'COMING_SOON'
                          ? 'warning'
                          : checked
                          ? 'stable'
                          : 'neutral'
                      }
                      size="sm"
                    >
                      {statusLabel}
                    </Badge>
                    {isAuto && <Badge variant="neutral" size="sm">Needed</Badge>}
                  </div>
                  <p className="text-[11px] text-text-muted mt-0.5">{m.description}</p>
                  {isDeferred && m.statusReason && (
                    <p className="text-[10px] text-warning-text mt-1">{m.statusReason}</p>
                  )}
                  {(m.requires || []).filter((r: string) => r !== 'foundation').length > 0 && (
                    <Badge variant="outline" size="sm" className="mt-1">
                      Needs:{' '}
                      {(m.requires || [])
                        .filter((r: string) => r !== 'foundation')
                        .map((r: string) => modules.find((x) => x.id === r)?.name || r)
                        .join(', ')}
                    </Badge>
                  )}
                </div>
              </label>
            );
          })}
        </div>
      </div>
    </div>
  );
}
