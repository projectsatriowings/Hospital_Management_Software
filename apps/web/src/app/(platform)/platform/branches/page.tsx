'use client';

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Building2, GitBranch, Plus, RefreshCw, Search, X } from 'lucide-react';
import { Button, Badge, Input, Select, ErrorState } from '@enterprise-hms/ui';
import { PinLocalitySelector } from '@/components/PinCodeLookup';
import { platformAdminApi } from '@/lib/api';
import {
  validateFreeText,
  validateIndianMobile,
  validatePinCode,
  restrictDigits,
} from '@/lib/validation';

const DEFAULT_BRANCH_DEPARTMENTS = [
  { name: 'General Medicine', code: 'GEN', type: 'CLINICAL' },
  { name: 'Outpatient Department (OPD)', code: 'OPD', type: 'CLINICAL' },
  { name: 'Emergency Department', code: 'ER', type: 'EMERGENCY' },
  { name: 'Laboratory', code: 'LAB', type: 'DIAGNOSTIC' },
  { name: 'Pharmacy', code: 'PHARM', type: 'PHARMACY' },
  { name: 'Radiology', code: 'RAD', type: 'DIAGNOSTIC' },
] as const;

export default function PlatformBranchesPage() {
  const [branches, setBranches] = useState<any[]>([]);
  const [customers, setCustomers] = useState<any[]>([]);
  const [customerSearch, setCustomerSearch] = useState('');
  const [filterTenantId, setFilterTenantId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const reqSeqRef = React.useRef(0);
  const abortRef = React.useRef<AbortController | null>(null);

  const [addOpen, setAddOpen] = useState(false);
  const [targetTenantId, setTargetTenantId] = useState('');
  const [branchName, setBranchName] = useState('');
  const [branchCode, setBranchCode] = useState('');
  const [branchCodeEdited, setBranchCodeEdited] = useState(false);
  const [branchPhone, setBranchPhone] = useState('');
  const [branchAddress, setBranchAddress] = useState('');
  const [branchCity, setBranchCity] = useState('');
  const [branchState, setBranchState] = useState('TAMIL NADU');
  const [branchPinCode, setBranchPinCode] = useState('');
  const [branchIsActive, setBranchIsActive] = useState(true);
  const [selectedDeptCodes, setSelectedDeptCodes] = useState<string[]>(['GEN', 'OPD', 'ER']);
  const [branchLocality, setBranchLocality] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const selectedCustomer = useMemo(
    () => customers.find((c) => c.tenantId === targetTenantId) || null,
    [customers, targetTenantId]
  );

  const generateBranchCode = (name: string, tenantId: string): string => {
    const words = name
      .toUpperCase()
      .replace(/[^A-Z0-9\s]/g, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (words.length === 0) return '';
    let prefix = words[0];
    if (prefix.length < 3 && words.length > 1) {
      prefix = (words[0] + words[1]).slice(0, 16);
    }
    prefix = prefix.slice(0, 16);
    if (prefix.length < 2) prefix = prefix.padEnd(2, 'X');

    const taken = new Set(
      branches
        .filter((b) => !tenantId || b.hospital?.tenantId === tenantId || b.hospital?.tenant?.id === tenantId)
        .map((b) => String(b.code || '').trim().toUpperCase())
    );
    for (let i = 1; i <= 99; i++) {
      const candidate = `${prefix}-${String(i).padStart(2, '0')}`;
      if (!taken.has(candidate)) return candidate;
    }
    return `${prefix}-${Date.now().toString().slice(-3)}`;
  };

  const loadCustomers = useCallback(async (signal?: AbortSignal) => {
    const firstPage = await platformAdminApi.getCustomers({ page: 1, limit: 200, compact: true }, signal);
    let custs: any[] = [...(firstPage.data || [])];
    const totalPages = Number(firstPage.meta?.totalPages || 1);
    if (totalPages > 1) {
      const restPages = await Promise.all(
        Array.from({ length: totalPages - 1 }, (_, idx) =>
          platformAdminApi.getCustomers({ page: idx + 2, limit: 200, compact: true }, signal)
        )
      );
      for (const p of restPages) {
        if (Array.isArray(p.data)) custs = custs.concat(p.data);
      }
    }
    return custs;
  }, []);

  const customersLoadedRef = useRef(false);
  const branchesLoadedOnceRef = useRef(false);
  const load = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++reqSeqRef.current;
    try {
      if (!branchesLoadedOnceRef.current) setLoading(true);
      setError(null);
      const q = customerSearch.trim() || undefined;
      const [brRes, custs] = await Promise.all([
        platformAdminApi.getBranches(
          { tenantId: filterTenantId || undefined, search: q },
          controller.signal
        ),
        !customersLoadedRef.current ? loadCustomers(controller.signal) : Promise.resolve(null),
      ]);
      if (seq !== reqSeqRef.current) return;
      branchesLoadedOnceRef.current = true;
      setBranches(brRes.data || []);
      if (custs !== null) {
        customersLoadedRef.current = true;
        setCustomers(custs);
      }
    } catch (err: any) {
      if (err?.name === 'AbortError' || err?.code === 'REQUEST_ABORTED' || seq !== reqSeqRef.current) return;
      setError(err.message || 'Failed to load branches');
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }, [filterTenantId, customerSearch, loadCustomers]);

  useEffect(() => {
    const t = setTimeout(load, 300);
    return () => {
      clearTimeout(t);
      abortRef.current?.abort();
    };
  }, [load]);

  const handleAddBranch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetTenantId) return;
    setFormError(null);

    const validationErr =
      validateFreeText(branchName, { min: 2, max: 100, required: true, label: 'Branch name' }) ||
      (!/^[A-Za-z0-9_-]{2,20}$/.test(branchCode.trim())
        ? 'Branch code must be 2-20 alphanumeric/hyphen characters'
        : null) ||
      validateIndianMobile(branchPhone, 'Branch contact phone') ||
      validateFreeText(branchAddress, { min: 10, max: 300, required: true, label: 'Branch address' }) ||
      validateFreeText(branchCity, { min: 2, max: 80, required: true, label: 'City' }) ||
      validateFreeText(branchState, { min: 2, max: 80, required: true, label: 'State' }) ||
      validatePinCode(branchPinCode, true) ||
      (selectedDeptCodes.length === 0 ? 'Select at least one initial department for this branch' : null);

    if (validationErr) {
      setFormError(validationErr);
      return;
    }

    const fullAddress = [branchAddress.trim(), branchCity.trim(), branchState.trim(), branchPinCode.trim()]
      .filter(Boolean)
      .join(', ');

    const departments = DEFAULT_BRANCH_DEPARTMENTS.filter((d) => selectedDeptCodes.includes(d.code));

    try {
      setSaving(true);
      await platformAdminApi.addCustomerBranch(targetTenantId, {
        name: branchName.trim(),
        code: branchCode.trim().toUpperCase(),
        phone: branchPhone.trim(),
        address: fullAddress,
        city: branchCity.trim(),
        isActive: branchIsActive,
        departments,
      });
      setAddOpen(false);
      setBranchName('');
      setBranchCode('');
      setBranchCodeEdited(false);
      setBranchPhone('');
      setBranchAddress('');
      setBranchCity('');
      setBranchState('TAMIL NADU');
      setBranchPinCode('');
      setBranchIsActive(true);
      setSelectedDeptCodes(['GEN', 'OPD', 'ER']);
      setBranchLocality('');
      setFormError(null);
      await load();
    } catch (err: any) {
      setFormError(err.message || 'Failed to add branch');
    } finally {
      setSaving(false);
    }
  };

  const groupedBranches = useMemo(() => {
    const map = new Map<
      string,
      { tenantId: string; organizationName: string; hospitalName: string; items: any[] }
    >();
    for (const b of branches) {
      const tenantId = b.hospital?.tenant?.id || b.hospital?.tenantId || b.hospital?.id || 'unknown';
      const organizationName = b.hospital?.tenant?.name || b.hospital?.name || 'Unknown Organization';
      const hospitalName = b.hospital?.name || '';
      const existing = map.get(tenantId);
      if (existing) {
        existing.items.push(b);
      } else {
        map.set(tenantId, { tenantId, organizationName, hospitalName, items: [b] });
      }
    }
    return Array.from(map.values());
  }, [branches]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-text">Branch Management</h1>
          <p className="text-sm text-text-muted mt-0.5">
            View and provision hospital branches across all customer organizations.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={load} disabled={loading}>
            <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
          <Button variant="primary" size="sm" onClick={() => setAddOpen(true)}>
            <Plus className="w-4 h-4 mr-1.5" />
            Add Branch
          </Button>
        </div>
      </div>

      {error && <ErrorState title="Branches Error" message={error} onRetry={load} />}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-2xl">
        <Input
          label="Search Branches / Customer"
          leftAdornment={<Search className="w-4 h-4" />}
          placeholder="Branch code (e.g. QASCRATCH-01), name, city, or customer..."
          value={customerSearch}
          onChange={(e) => setCustomerSearch(e.target.value)}
        />
        <Select
          label="Filter by Customer"
          value={filterTenantId}
          onChange={(e) => setFilterTenantId(e.target.value)}
          options={[
            { value: '', label: 'All Customer Organizations' },
            ...customers.map((c) => ({ value: c.tenantId, label: `${c.organizationName} (${c.tenantCode})` })),
          ]}
        />
      </div>

      {!loading && groupedBranches.length === 0 ? (
        <div className="bg-surface border border-border rounded-xl p-8 text-center text-sm text-text-muted">
          No branches found for the selected customer organization.
        </div>
      ) : (
        <div className="space-y-4">
          {groupedBranches.map((group) => (
            <div
              key={group.tenantId}
              className="bg-surface border border-border rounded-xl shadow-xs overflow-hidden"
            >
              <div className="bg-surface-subtle border-b border-border px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-brand/10 text-brand flex items-center justify-center">
                    <Building2 className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-sm text-text">{group.organizationName}</span>
                      <Badge variant="neutral" size="sm">
                        {group.items.length} {group.items.length === 1 ? 'Branch' : 'Branches'}
                      </Badge>
                    </div>
                    {group.hospitalName && group.hospitalName !== group.organizationName && (
                      <div className="text-[11px] text-text-muted">{group.hospitalName}</div>
                    )}
                  </div>
                </div>
                {group.tenantId !== 'unknown' && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setTargetTenantId(group.tenantId);
                      setFormError(null);
                      setAddOpen(true);
                    }}
                  >
                    <Plus className="w-3.5 h-3.5 mr-1" />
                    Add Branch
                  </Button>
                )}
              </div>

              <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-surface-subtle/60 border-b border-border text-text-muted uppercase font-semibold">
                  <tr>
                    <th className="px-4 py-2.5">Branch</th>
                    <th className="px-4 py-2.5">Address &amp; Contact</th>
                    <th className="px-4 py-2.5">Departments / Staff</th>
                    <th className="px-4 py-2.5">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {group.items.map((b) => (
                    <tr key={b.id} className="hover:bg-surface-subtle/50">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-text flex items-center gap-1.5">
                          <GitBranch className="w-3.5 h-3.5 text-brand" />
                          {b.name}
                        </div>
                        <div className="font-mono text-[11px] text-text-muted">{b.code}</div>
                      </td>
                      <td className="px-4 py-3 text-text-muted">
                        <div>{b.address || b.city || '—'}</div>
                        {b.contact && <div className="text-[11px] font-mono">{b.contact}</div>}
                      </td>
                      <td className="px-4 py-3 text-text-muted">
                        {b._count?.departments ?? 0} {(b._count?.departments ?? 0) === 1 ? 'dept' : 'depts'} &middot; {b._count?.staff ?? 0} staff &middot; {b._count?.doctors ?? 0} {(b._count?.doctors ?? 0) === 1 ? 'doctor' : 'doctors'}
                      </td>
                      <td className="px-4 py-3">
                        <Badge variant={b.isActive ? 'stable' : 'neutral'} size="sm">
                          {b.isActive ? 'Active' : 'Inactive'}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            </div>
          ))}
        </div>
      )}

      {addOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-xs p-4">
          <div className="w-full max-w-lg bg-surface border border-border rounded-xl shadow-xl flex flex-col max-h-[90vh]">
            <div className="flex items-center justify-between px-6 py-4 border-b border-border shrink-0">
              <h2 className="text-base font-bold">Add Branch to Customer</h2>
              <Button variant="ghost" size="sm" onClick={() => setAddOpen(false)}>
                <X className="w-4 h-4" />
              </Button>
            </div>
            <form onSubmit={handleAddBranch} className="flex flex-col min-h-0 flex-1">
              <div className="px-6 py-4 space-y-3 overflow-y-auto flex-1">
                {formError && (
                  <div className="p-2.5 rounded-lg bg-critical-bg border border-critical-border text-xs text-critical-text">
                    {formError}
                  </div>
                )}
                <Select
                  label="Customer Organization *"
                  value={targetTenantId}
                  onChange={(e) => {
                    const nextTid = e.target.value;
                    setTargetTenantId(nextTid);
                    if (!branchCodeEdited && branchName.trim()) {
                      setBranchCode(generateBranchCode(branchName, nextTid));
                    }
                  }}
                  options={[
                    { value: '', label: '-- Select Customer Organization --' },
                    ...customers.map((c) => ({ value: c.tenantId, label: `${c.organizationName} (${c.tenantCode})` })),
                  ]}
                />
                {selectedCustomer && (
                  <div className="p-2.5 rounded-lg bg-brand/5 border border-brand/20 text-xs text-text">
                    Adding branch to: <strong>{selectedCustomer.organizationName}</strong> ({selectedCustomer.tenantCode})
                  </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Input
                    label="Branch Name *"
                    value={branchName}
                    onChange={(e) => {
                      const nextName = e.target.value.toUpperCase();
                      setBranchName(nextName);
                      if (!branchCodeEdited) {
                        setBranchCode(generateBranchCode(nextName, targetTenantId));
                      }
                    }}
                    placeholder="SOUTH CAMPUS"
                  />
                  <Input
                    label="Branch Code (Auto-generated) *"
                    value={branchCode}
                    onChange={(e) => {
                      const nextCode = e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 20);
                      setBranchCode(nextCode);
                      setBranchCodeEdited(nextCode.length > 0);
                    }}
                    placeholder="Auto-fills from branch name"
                  />
                </div>
                <Input
                  label="Contact Phone (10 digits) *"
                  inputMode="numeric"
                  maxLength={10}
                  value={branchPhone}
                  onChange={(e) => setBranchPhone(restrictDigits(e.target.value, 10))}
                  placeholder="9876543210"
                />
                <Input
                  label="Street Address (min 10 chars) *"
                  value={branchAddress}
                  onChange={(e) => setBranchAddress(e.target.value.toUpperCase())}
                  placeholder="NO. 14, ANNA SALAI, TEYNAMPET"
                />
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <Input
                    label="PIN Code *"
                    inputMode="numeric"
                    maxLength={6}
                    value={branchPinCode}
                    onChange={(e) => setBranchPinCode(restrictDigits(e.target.value, 6))}
                    placeholder="600001"
                  />
                  <Input
                    label="City / District *"
                    value={branchCity}
                    onChange={(e) => setBranchCity(e.target.value.toUpperCase())}
                    placeholder="CHENNAI"
                  />
                  <Input
                    label="State *"
                    value={branchState}
                    onChange={(e) => setBranchState(e.target.value.toUpperCase())}
                  />
                </div>
                <PinLocalitySelector
                  pinCode={branchPinCode}
                  locality={branchLocality}
                  uppercase
                  label="Area / Locality (Optional, editable)"
                  onLocalityChange={(val) => setBranchLocality(val)}
                  onSelectLocality={(opt) => {
                    setBranchLocality(opt.name);
                    if (opt.district) setBranchCity(opt.district);
                    if (opt.state) setBranchState(opt.state);
                    setBranchAddress((prev) =>
                      prev.trim().length > 0
                        ? prev
                        : [opt.name, opt.block && opt.block !== opt.district ? opt.block : ''].filter(Boolean).join(', ')
                    );
                  }}
                />

                <div>
                  <label className="block text-xs font-medium text-text mb-1.5">
                    Initial Departments *
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {DEFAULT_BRANCH_DEPARTMENTS.map((dept) => {
                      const checked = selectedDeptCodes.includes(dept.code);
                      return (
                        <label
                          key={dept.code}
                          className="flex items-center gap-2 rounded-lg border border-border bg-surface-subtle px-2.5 py-2 text-xs text-text cursor-pointer hover:border-brand/50"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setSelectedDeptCodes((prev) =>
                                checked ? prev.filter((c) => c !== dept.code) : [...prev, dept.code]
                              )
                            }
                            className="rounded border-border text-brand focus:ring-brand"
                          />
                          <span className="font-medium">{dept.name}</span>
                          <span className="ml-auto font-mono text-[10px] text-text-muted">{dept.code}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                <label className="flex items-center gap-2 text-xs text-text cursor-pointer">
                  <input
                    type="checkbox"
                    checked={branchIsActive}
                    onChange={(e) => setBranchIsActive(e.target.checked)}
                    className="rounded border-border text-brand focus:ring-brand"
                  />
                  <span>Activate branch immediately</span>
                </label>
              </div>

              <div className="flex justify-end gap-2 px-6 py-3 border-t border-border bg-surface shrink-0 rounded-b-xl">
                <Button type="button" variant="outline" onClick={() => setAddOpen(false)}>Cancel</Button>
                <Button type="submit" variant="primary" isLoading={saving} disabled={!targetTenantId}>
                  Create Branch
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
