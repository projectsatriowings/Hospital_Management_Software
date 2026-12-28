'use client';

import { useEffect, useMemo, useState } from 'react';
import { request } from '@/lib/api';
import { Button, Input } from '@enterprise-hms/ui';

interface PlanConfig {
  id: 'STANDARD' | 'PREMIUM' | 'CUSTOM';
  name: string;
  tagline: string;
  description: string;
  allowAdditionalBranches: boolean;
  defaultLimits: {
    maxBranches: number;
    maxUsers: number;
    maxBeds: number;
    storageGb: number;
  };
  modules: string[];
  pricePerMonth: number;
  yearlyPrice?: number;
  setupFee?: number;
  isActive?: boolean;
}

interface ModulePricingItem {
  moduleId: string;
  name: string;
  category: string;
  description: string;
  monthlyPrice: number;
  yearlyPrice: number;
  setupFee: number;
  isActive: boolean;
}

interface PricingHistoryItem {
  id: string;
  timestamp: string;
  updatedBy: string;
  note: string;
}

export default function PlatformPlansPage() {
  const [activeTab, setActiveTab] = useState<'plans' | 'modules' | 'history'>('plans');
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [plans, setPlans] = useState<Record<string, PlanConfig>>({});
  const [modulePricing, setModulePricing] = useState<Record<string, ModulePricingItem>>({});
  const [pricingHistory, setPricingHistory] = useState<PricingHistoryItem[]>([]);

  // Tab 2 filters
  const [modSearch, setModSearch] = useState('');
  const [modCategory, setModCategory] = useState('ALL');
  const [modStatus, setModStatus] = useState<'ALL' | 'ACTIVE' | 'INACTIVE'>('ALL');

  const loadConfig = async () => {
    try {
      setLoading(true);
      setNotice(null);
      const res = await request<any>('/platform-admin/subscription-plans');
      const planList: PlanConfig[] = res?.data?.plans || [];
      const planMap: Record<string, PlanConfig> = {};
      planList.forEach((p) => {
        planMap[p.id] = {
          ...p,
          yearlyPrice: p.yearlyPrice ?? (p.pricePerMonth ? p.pricePerMonth * 12 : 0),
          setupFee: p.setupFee ?? 0,
          isActive: p.isActive ?? true,
        };
      });
      setPlans(planMap);

      const mpList: ModulePricingItem[] = res?.data?.modulePricing || [];
      const mpMap: Record<string, ModulePricingItem> = {};
      mpList.forEach((m) => {
        mpMap[m.moduleId] = m;
      });
      setModulePricing(mpMap);
      setPricingHistory(res?.data?.pricingHistory || []);
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Failed to load subscription plans' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadConfig();
  }, []);

  const updatePlan = (id: string, patch: Partial<PlanConfig>) => {
    setPlans((prev) => ({
      ...prev,
      [id]: { ...prev[id], ...patch },
    }));
  };

  const updatePlanLimit = (id: string, key: keyof PlanConfig['defaultLimits'], value: number) => {
    setPlans((prev) => ({
      ...prev,
      [id]: {
        ...prev[id],
        defaultLimits: { ...prev[id].defaultLimits, [key]: value },
      },
    }));
  };

  const togglePlanModule = (planId: 'STANDARD' | 'PREMIUM' | 'CUSTOM', modId: string) => {
    if (modId === 'foundation') return;
    setPlans((prev) => {
      const cur = prev[planId]?.modules || [];
      const next = cur.includes(modId) ? cur.filter((m) => m !== modId) : [...cur, modId];
      return { ...prev, [planId]: { ...prev[planId], modules: next } };
    });
  };

  const updateModulePriceField = (modId: string, patch: Partial<ModulePricingItem>) => {
    setModulePricing((prev) => ({
      ...prev,
      [modId]: { ...prev[modId], ...patch },
    }));
  };

  const saveAll = async (historyNote?: string) => {
    try {
      setSaving(true);
      setNotice(null);
      const modulePrices: Record<string, number> = {};
      Object.values(modulePricing).forEach((m) => {
        modulePrices[m.moduleId] = m.monthlyPrice;
      });
      const res = await request<any>('/platform-admin/subscription-plans', {
        method: 'PUT',
        body: JSON.stringify({
          plans,
          modulePricing,
          modulePrices,
          historyNote: historyNote || 'Updated plans & module pricing configuration',
        }),
      });
      if (Array.isArray(res?.data?.pricingHistory)) {
        setPricingHistory(res.data.pricingHistory);
      }
      setNotice({ type: 'success', text: 'Plans and module pricing saved to database.' });
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Failed to save configuration' });
    } finally {
      setSaving(false);
    }
  };

  const allModules = useMemo(() => Object.values(modulePricing), [modulePricing]);
  const categories = useMemo(
    () => ['ALL', ...Array.from(new Set(allModules.map((m) => m.category || 'General')))],
    [allModules]
  );
  const filteredModules = useMemo(() => {
    return allModules.filter((m) => {
      if (modCategory !== 'ALL' && m.category !== modCategory) return false;
      if (modStatus === 'ACTIVE' && !m.isActive) return false;
      if (modStatus === 'INACTIVE' && m.isActive) return false;
      if (modSearch.trim()) {
        const q = modSearch.trim().toLowerCase();
        if (!m.name.toLowerCase().includes(q) && !m.moduleId.toLowerCase().includes(q)) return false;
      }
      return true;
    });
  }, [allModules, modCategory, modStatus, modSearch]);

  if (loading) {
    return <div className="p-6 text-sm text-text-muted">Loading Plans &amp; Module Pricing...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-text">Plans &amp; Module Pricing</h1>
          <p className="text-sm text-text-muted mt-0.5">
            Database-driven configuration for Standard, Premium, and Custom plans, plus individual module pricing.
          </p>
        </div>
        <Button variant="primary" onClick={() => saveAll()} disabled={saving}>
          {saving ? 'Saving...' : 'Save Plans & Pricing'}
        </Button>
      </div>

      {notice && (
        <div
          className={`p-3 rounded-lg border text-sm ${
            notice.type === 'success'
              ? 'bg-stable-bg border-stable-border text-stable-text'
              : 'bg-critical-bg border-critical-border text-critical-text'
          }`}
        >
          {notice.text}
        </div>
      )}

      {/* 3 Main Tabs */}
      <div className="flex items-center gap-2 border-b border-border">
        {[
          { id: 'plans', label: '1. Plan Configuration' },
          { id: 'modules', label: `2. Individual Module Pricing (${allModules.length})` },
          { id: 'history', label: `3. Pricing History (${pricingHistory.length})` },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id as any)}
            className={`px-4 py-2 text-sm font-semibold border-b-2 transition-colors ${
              activeTab === tab.id
                ? 'border-primary text-primary'
                : 'border-transparent text-text-muted hover:text-text'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* TAB 1: PLAN CONFIGURATION */}
      {activeTab === 'plans' && (
        <div className="space-y-6">
          {(['STANDARD', 'PREMIUM', 'CUSTOM'] as const).map((planId) => {
            const p = plans[planId];
            if (!p) return null;
            const standardMods = new Set(['foundation', ...(plans.STANDARD?.modules || [])]);
            const effectiveSelected =
              planId === 'PREMIUM'
                ? Array.from(new Set([...standardMods, ...(p.modules || [])]))
                : Array.from(new Set(['foundation', ...(p.modules || [])]));

            return (
              <div key={planId} className="bg-surface border border-border rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-border">
                  <div className="flex items-center gap-3">
                    <h2 className="text-lg font-bold text-text">{p.name} Plan</h2>
                    <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-surface-subtle text-text">
                      {effectiveSelected.length} / {allModules.length} Modules
                    </span>
                    <label className="inline-flex items-center gap-1.5 text-xs font-medium text-text cursor-pointer">
                      <input
                        type="checkbox"
                        checked={p.isActive ?? true}
                        onChange={(e) => updatePlan(planId, { isActive: e.target.checked })}
                      />
                      <span>{p.isActive ?? true ? 'Active' : 'Inactive'}</span>
                    </label>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => saveAll(`Updated ${p.name} plan configuration`)}
                    disabled={saving}
                  >
                    Save {p.name}
                  </Button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <Input
                    label="Plan Name"
                    value={p.name}
                    onChange={(e) => updatePlan(planId, { name: e.target.value })}
                  />
                  <Input
                    label="Plan Description"
                    value={p.description}
                    onChange={(e) => updatePlan(planId, { description: e.target.value })}
                  />
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
                  <Input
                    label="Monthly Price (₹)"
                    type="number"
                    min="0"
                    value={String(p.pricePerMonth ?? 0)}
                    onChange={(e) => {
                      const monthly = Math.max(0, Number(e.target.value) || 0);
                      updatePlan(planId, { pricePerMonth: monthly, yearlyPrice: monthly * 12 });
                    }}
                  />
                  <Input
                    label="Yearly Price (₹)"
                    type="number"
                    min="0"
                    value={String(p.yearlyPrice ?? 0)}
                    onChange={(e) => updatePlan(planId, { yearlyPrice: Number(e.target.value) || 0 })}
                  />
                  <Input
                    label="Setup Fee (₹)"
                    type="number"
                    min="0"
                    value={String(p.setupFee ?? 0)}
                    onChange={(e) => updatePlan(planId, { setupFee: Number(e.target.value) || 0 })}
                  />
                  <Input
                    label="Max Branches"
                    type="number"
                    min="1"
                    disabled={planId === 'STANDARD'}
                    value={String(planId === 'STANDARD' ? 1 : p.defaultLimits.maxBranches)}
                    onChange={(e) => updatePlanLimit(planId, 'maxBranches', Math.max(1, Number(e.target.value) || 1))}
                  />
                  <Input
                    label="Max Users"
                    type="number"
                    min="1"
                    value={String(p.defaultLimits.maxUsers)}
                    onChange={(e) => updatePlanLimit(planId, 'maxUsers', Math.max(1, Number(e.target.value) || 1))}
                  />
                  <Input
                    label="Max Beds"
                    type="number"
                    min="0"
                    value={String(p.defaultLimits.maxBeds)}
                    onChange={(e) => updatePlanLimit(planId, 'maxBeds', Math.max(0, Number(e.target.value) || 0))}
                  />
                  <Input
                    label="Storage (GB)"
                    type="number"
                    min="1"
                    value={String(p.defaultLimits.storageGb)}
                    onChange={(e) => updatePlanLimit(planId, 'storageGb', Math.max(1, Number(e.target.value) || 1))}
                  />
                </div>

                {/* Module Selection */}
                <div>
                  <p className="text-xs font-semibold uppercase text-text-muted mb-2">
                    Included Modules ({effectiveSelected.length} selected)
                    {planId === 'PREMIUM' && ' — Standard modules are automatically included'}
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                    {allModules.map((mod) => {
                      const isCore = mod.moduleId === 'foundation';
                      const includedInStd = planId === 'PREMIUM' && standardMods.has(mod.moduleId);
                      const checked = isCore || includedInStd || (p.modules || []).includes(mod.moduleId);
                      const disabled = isCore || includedInStd;
                      return (
                        <label
                          key={mod.moduleId}
                          className={`flex items-center justify-between gap-2 p-2.5 rounded-lg border text-xs cursor-pointer ${
                            checked ? 'border-primary/50 bg-primary/5' : 'border-border bg-surface-subtle/40'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={disabled}
                              onChange={() => togglePlanModule(planId, mod.moduleId)}
                            />
                            <span className="font-medium text-text truncate">{mod.name}</span>
                          </div>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-semibold shrink-0 ${
                              checked
                                ? 'bg-stable-bg text-stable-text'
                                : 'bg-surface-subtle text-text-muted'
                            }`}
                          >
                            {isCore ? 'Mandatory' : includedInStd ? 'From Standard' : checked ? 'Included' : 'Not Included'}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* TAB 2: INDIVIDUAL MODULE PRICING */}
      {activeTab === 'modules' && (
        <div className="bg-surface border border-border rounded-xl p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Input
                placeholder="Search module name or ID..."
                value={modSearch}
                onChange={(e) => setModSearch(e.target.value)}
              />
              <select
                value={modCategory}
                onChange={(e) => setModCategory(e.target.value)}
                className="px-3 py-2 rounded-lg border border-border bg-surface text-sm text-text"
              >
                {categories.map((c) => (
                  <option key={c} value={c}>
                    {c === 'ALL' ? 'All Categories' : c}
                  </option>
                ))}
              </select>
              <select
                value={modStatus}
                onChange={(e) => setModStatus(e.target.value as any)}
                className="px-3 py-2 rounded-lg border border-border bg-surface text-sm text-text"
              >
                <option value="ALL">All Statuses</option>
                <option value="ACTIVE">Active</option>
                <option value="INACTIVE">Inactive</option>
              </select>
            </div>
            <Button size="sm" variant="primary" onClick={() => saveAll('Updated individual module prices')} disabled={saving}>
              Save All Module Prices
            </Button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="border-b border-border text-left text-xs uppercase text-text-muted">
                  <th className="py-2 pr-3">Module</th>
                  <th className="py-2 px-2">Description</th>
                  <th className="py-2 px-2 w-32">Monthly (₹)</th>
                  <th className="py-2 px-2 w-32">Yearly (₹)</th>
                  <th className="py-2 px-2 w-32">Setup Fee (₹)</th>
                  <th className="py-2 pl-2 text-center w-24">Status</th>
                </tr>
              </thead>
              <tbody>
                {filteredModules.map((mod) => {
                  const isCore = mod.moduleId === 'foundation';
                  return (
                    <tr key={mod.moduleId} className="border-b border-border/60">
                      <td className="py-2 pr-3">
                        <div className="font-semibold text-text">{mod.name}</div>
                        <div className="text-xs text-text-muted font-mono">{mod.moduleId}</div>
                      </td>
                      <td className="py-2 px-2">
                        <Input
                          value={mod.description}
                          disabled={isCore}
                          onChange={(e) => updateModulePriceField(mod.moduleId, { description: e.target.value })}
                        />
                      </td>
                      <td className="py-2 px-2">
                        <Input
                          type="number"
                          min="0"
                          disabled={isCore}
                          value={String(mod.monthlyPrice)}
                          onChange={(e) => {
                            const monthly = Math.max(0, Number(e.target.value) || 0);
                            updateModulePriceField(mod.moduleId, { monthlyPrice: monthly, yearlyPrice: monthly * 12 });
                          }}
                        />
                      </td>
                      <td className="py-2 px-2">
                        <Input
                          type="number"
                          min="0"
                          disabled={isCore}
                          value={String(mod.yearlyPrice)}
                          onChange={(e) =>
                            updateModulePriceField(mod.moduleId, { yearlyPrice: Math.max(0, Number(e.target.value) || 0) })
                          }
                        />
                      </td>
                      <td className="py-2 px-2">
                        <Input
                          type="number"
                          min="0"
                          disabled={isCore}
                          value={String(mod.setupFee)}
                          onChange={(e) =>
                            updateModulePriceField(mod.moduleId, { setupFee: Math.max(0, Number(e.target.value) || 0) })
                          }
                        />
                      </td>
                      <td className="py-2 pl-2 text-center">
                        <input
                          type="checkbox"
                          checked={mod.isActive}
                          disabled={isCore}
                          onChange={(e) => updateModulePriceField(mod.moduleId, { isActive: e.target.checked })}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: PRICING HISTORY */}
      {activeTab === 'history' && (
        <div className="bg-surface border border-border rounded-xl p-4">
          {pricingHistory.length === 0 ? (
            <p className="text-sm text-text-muted">No pricing changes recorded yet.</p>
          ) : (
            <div className="divide-y divide-border">
              {pricingHistory.map((h) => (
                <div key={h.id} className="py-3 flex items-center justify-between gap-4 text-sm">
                  <div>
                    <div className="font-medium text-text">{h.note}</div>
                    <div className="text-xs text-text-muted">Updated by {h.updatedBy}</div>
                  </div>
                  <div className="text-xs text-text-muted whitespace-nowrap">
                    {new Date(h.timestamp).toLocaleString('en-IN')}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
