'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Boxes, RefreshCw, Save, CheckCircle2, Search } from 'lucide-react';
import { Button, Badge, Select, Input, ErrorState } from '@enterprise-hms/ui';
import { platformAdminApi } from '@/lib/api';

export default function PlatformModulesPage() {
  const [customers, setCustomers] = useState<any[]>([]);
  const [customerSearch, setCustomerSearch] = useState('');
  const [modules, setModules] = useState<any[]>([]);
  const [selectedTenantId, setSelectedTenantId] = useState('');
  const [enabledMods, setEnabledMods] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const [custRes, modRes] = await Promise.all([
        platformAdminApi.getCustomers({ search: customerSearch.trim() || undefined, limit: 100 }),
        platformAdminApi.getModules(),
      ]);
      const list = custRes.data || [];
      setCustomers(list);
      setModules(modRes.data?.modules || []);
      if (customerSearch.trim() && list.length === 1) {
        setSelectedTenantId(list[0].tenantId);
        setEnabledMods(list[0].enabledModules || ['foundation']);
        setSavedMsg(null);
      } else {
        setSelectedTenantId((prev) => {
          if (prev && !list.some((c: any) => c.tenantId === prev)) {
            setEnabledMods([]);
            setSavedMsg(null);
            return '';
          }
          return prev;
        });
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load modules');
    } finally {
      setLoading(false);
    }
  }, [customerSearch]);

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
    const t = setTimeout(loadAll, 200);
    return () => clearTimeout(t);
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
      setEnabledMods(res.data?.enabledModules || resolvedPreview.all);
      setSavedMsg('Saved. Dependencies were resolved automatically. Staff see the change on their next page load.');
      await loadAll();
    } catch (err: any) {
      setError(err.message || 'Failed to save module entitlements');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-text">Module Management</h1>
          <p className="text-sm text-text-muted mt-0.5">
            Configure customer-specific module entitlements with automatic dependency resolution.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={loadAll} disabled={loading}>
          <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      {error && <ErrorState title="Module Error" message={error} onRetry={loadAll} />}

      <div className="bg-surface border border-border rounded-xl p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 w-full lg:max-w-2xl">
            <Input
              label="Search Organization"
              leftAdornment={<Search className="w-4 h-4" />}
              placeholder="Name, code, or city..."
              value={customerSearch}
              onChange={(e) => setCustomerSearch(e.target.value)}
            />
            <Select
              label="Select Customer Organization *"
              value={selectedTenantId}
              onChange={(e) => handleSelectCustomer(e.target.value)}
              options={[
                {
                  value: '',
                  label:
                    customers.length === 0
                      ? '-- No matching organizations --'
                      : '-- Select Customer Organization --',
                },
                ...customers.map((c) => ({
                  value: c.tenantId,
                  label: `${c.organizationName} (${c.tenantCode})`,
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
        ) : (
          <div className="p-3 rounded-lg bg-brand/5 border border-brand/20 text-xs text-text flex items-center justify-between">
            <span>
              Editing modules for: <strong>{selectedCustomer.organizationName}</strong> ({selectedCustomer.tenantCode})
            </span>
          </div>
        )}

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

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 pt-2">
          {modules.map((m) => {
            const isDeferred = m.status === 'DEFERRED' || m.status === 'COMING_SOON';
            const checked = !isDeferred && resolvedPreview.all.includes(m.id);
            const isAuto = !isDeferred && resolvedPreview.autoAdded.includes(m.id);
            const statusLabel =
              m.status === 'DEFERRED'
                ? 'Deferred'
                : m.status === 'COMING_SOON'
                ? 'Coming Soon'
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
