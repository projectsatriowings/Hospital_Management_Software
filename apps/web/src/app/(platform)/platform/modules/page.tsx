'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { Boxes, RefreshCw, Save, CheckCircle2 } from 'lucide-react';
import { Button, Badge, Select, ErrorState } from '@enterprise-hms/ui';
import { platformAdminApi } from '@/lib/api';

export default function PlatformModulesPage() {
  const [customers, setCustomers] = useState<any[]>([]);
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
        platformAdminApi.getCustomers({ limit: 100 }),
        platformAdminApi.getModules(),
      ]);
      const list = custRes.data || [];
      setCustomers(list);
      setModules(modRes.data?.modules || []);
      if (list.length > 0 && !selectedTenantId) {
        setSelectedTenantId(list[0].tenantId);
        setEnabledMods(list[0].enabledModules || ['foundation']);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load modules');
    } finally {
      setLoading(false);
    }
  }, [selectedTenantId]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleSelectCustomer = (tid: string) => {
    setSelectedTenantId(tid);
    setSavedMsg(null);
    const found = customers.find((c) => c.tenantId === tid);
    setEnabledMods(found?.enabledModules || ['foundation']);
  };

  const handleSave = async () => {
    if (!selectedTenantId) return;
    try {
      setSaving(true);
      setError(null);
      setSavedMsg(null);
      const res = await platformAdminApi.updateCustomerModules(selectedTenantId, enabledMods);
      setEnabledMods(res.data?.enabledModules || enabledMods);
      setSavedMsg('Saved. Modules a ticked module needs were added. Staff see the change on their next page load.');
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
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div className="w-full sm:w-80">
            <Select
              label="Select Customer Organization"
              value={selectedTenantId}
              onChange={(e) => handleSelectCustomer(e.target.value)}
              options={customers.map((c) => ({
                value: c.tenantId,
                label: `${c.organizationName} (${c.tenantCode})`,
              }))}
            />
          </div>
          <div className="flex items-center gap-3">
            {savedMsg && (
              <span className="text-xs text-stable flex items-center gap-1 font-medium">
                <CheckCircle2 className="w-4 h-4" /> {savedMsg}
              </span>
            )}
            <Button variant="primary" size="sm" isLoading={saving} disabled={!selectedTenantId} onClick={handleSave}>
              <Save className="w-4 h-4 mr-1.5" />
              Save Customer Modules
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 pt-2">
          {modules.map((m) => {
            const checked = enabledMods.includes(m.id);
            return (
              <label
                key={m.id}
                className={`p-3 rounded-lg border text-xs cursor-pointer flex items-start gap-2.5 ${
                  checked ? 'border-brand bg-brand/5' : 'border-border bg-surface-subtle'
                }`}
              >
                <input
                  type="checkbox"
                  disabled={m.id === 'foundation'}
                  checked={checked}
                  onChange={() =>
                    setEnabledMods((prev) =>
                      prev.includes(m.id) ? prev.filter((x) => x !== m.id) : [...prev, m.id]
                    )
                  }
                  className="mt-0.5"
                />
                <div className="min-w-0">
                  <div className="font-semibold text-text flex items-center gap-1.5">
                    <Boxes className="w-3.5 h-3.5 text-brand shrink-0" />
                    <span>{m.name}</span>
                  </div>
                  <p className="text-[11px] text-text-muted mt-0.5">{m.description}</p>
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
