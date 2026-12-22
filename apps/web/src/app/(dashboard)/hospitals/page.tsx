'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { Building2, Search, Plus, MapPin, Settings, GitBranch, Layers, X, ChevronDown } from 'lucide-react';
import { Button, ErrorState, Badge } from '@enterprise-hms/ui';
import { authApi, hospitalsApi, branchesApi, departmentsApi, licensingApi } from '@/lib/api';

export default function HospitalsPage() {
  const [hospitals, setHospitals] = useState<any[]>([]);
  const [branches, setBranches] = useState<any[]>([]);
  const [departments, setDepartments] = useState<any[]>([]);
  const [selectedBranchId, setSelectedBranchId] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [isPlatformTenant, setIsPlatformTenant] = useState(false);
  const [maxBranches, setMaxBranches] = useState<number | null>(null);

  const [showAddBranch, setShowAddBranch] = useState(false);
  const [branchForm, setBranchForm] = useState({ name: '', code: '', address: '', contact: '' });
  const [branchError, setBranchError] = useState<string | null>(null);
  const [savingBranch, setSavingBranch] = useState(false);

  const [showAddDept, setShowAddDept] = useState(false);
  const [deptForm, setDeptForm] = useState({ name: '', code: '', type: 'CLINICAL', branchId: '' });
  const [deptError, setDeptError] = useState<string | null>(null);
  const [savingDept, setSavingDept] = useState(false);

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const [meRes, hospRes, branchRes, licRes] = await Promise.all([
        authApi.getMe().catch(() => null),
        hospitalsApi.getHospitals(),
        branchesApi.getBranches().catch(() => ({ data: [] })),
        licensingApi.getStatus().catch(() => null),
      ]);
      setIsPlatformTenant(meRes?.data?.isPlatformTenant === true);
      const rawMaxBr = licRes?.data?.limits?.maxBranches ?? licRes?.data?.limits?.branches;
      setMaxBranches(typeof rawMaxBr === 'number' && rawMaxBr >= 1 ? rawMaxBr : null);
      setHospitals(hospRes?.data || []);
      const bList = Array.isArray(branchRes?.data) ? branchRes.data : [];
      setBranches(bList);
      const activeBranch = selectedBranchId || bList[0]?.id || '';
      if (activeBranch && !selectedBranchId) setSelectedBranchId(activeBranch);

      const deptRes = await departmentsApi
        .getDepartments({ branchId: activeBranch || undefined, includeInactive: true })
        .catch(() => ({ data: [] }));
      setDepartments(Array.isArray(deptRes?.data) ? deptRes.data : []);
    } catch (err: any) {
      setError(err?.message || 'Failed to load hospital facilities');
    } finally {
      setLoading(false);
    }
  }, [selectedBranchId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const generateBranchCode = (name: string): string => {
    const words = name
      .toUpperCase()
      .replace(/[^A-Z0-9\s]/g, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    let prefix = words[0] || 'BR';
    if (prefix.length < 3 && words.length > 1) {
      prefix = (words[0] + words[1]).slice(0, 16);
    }
    prefix = prefix.slice(0, 16);
    if (prefix.length < 2) prefix = prefix.padEnd(2, 'X');

    const taken = new Set(branches.map((b) => String(b.code || '').trim().toUpperCase()));
    for (let i = 1; i <= 99; i++) {
      const candidate = `${prefix}-${String(i).padStart(2, '0')}`;
      if (!taken.has(candidate)) return candidate;
    }
    return `${prefix}-${Date.now().toString().slice(-3)}`;
  };

  const handleCreateBranch = async (e: React.FormEvent) => {
    e.preventDefault();
    setBranchError(null);
    setSavingBranch(true);
    try {
      const code = branchForm.code.trim() || generateBranchCode(branchForm.name);
      await branchesApi.createBranch({
        name: branchForm.name,
        code,
        address: branchForm.address || undefined,
        contact: branchForm.contact || undefined,
      });
      setShowAddBranch(false);
      setBranchForm({ name: '', code: '', address: '', contact: '' });
      await loadData();
    } catch (err: any) {
      setBranchError(err?.message || 'Failed to create branch');
    } finally {
      setSavingBranch(false);
    }
  };

  const handleCreateDept = async (e: React.FormEvent) => {
    e.preventDefault();
    setDeptError(null);
    setSavingDept(true);
    try {
      await departmentsApi.createDepartment({
        name: deptForm.name,
        code: deptForm.code,
        type: deptForm.type,
        branchId: deptForm.branchId || selectedBranchId || branches[0]?.id,
      });
      setShowAddDept(false);
      setDeptForm({ name: '', code: '', type: 'CLINICAL', branchId: '' });
      await loadData();
    } catch (err: any) {
      setDeptError(err?.message || 'Failed to create department');
    } finally {
      setSavingDept(false);
    }
  };

  const handleToggleDeptStatus = async (dept: any) => {
    try {
      await departmentsApi.updateDepartment(dept.id, { isActive: !dept.isActive });
      await loadData();
    } catch (err: any) {
      setError(err?.message || 'Failed to update department status');
    }
  };

  const activeBranchCount = branches.filter((b) => b.isActive !== false).length;
  const branchLimitReached = !isPlatformTenant && maxBranches !== null && activeBranchCount >= maxBranches;

  const filteredHospitals = hospitals.filter(
    (h) =>
      h.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      (h.city && h.city.toLowerCase().includes(searchTerm.toLowerCase()))
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-text tracking-tight">Hospitals, Branches &amp; Departments</h1>
          <p className="text-xs text-text-muted mt-0.5">
            {isPlatformTenant
              ? 'Manage facilities or provision new client hospitals with edition presets and admin logins.'
              : 'Manage your hospital network, campus branches, and clinical departments.'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {isPlatformTenant ? (
            <>
              <Link href="/platform/hospitals">
                <Button variant="outline" size="sm" leftIcon={<Building2 className="w-4 h-4" aria-hidden="true" />}>
                  Client Hospitals
                </Button>
              </Link>
              <Link href="/platform/onboarding">
                <Button variant="primary" size="sm" leftIcon={<Plus className="w-4 h-4" aria-hidden="true" />}>
                  Add Hospital
                </Button>
              </Link>
            </>
          ) : (
            <>
              <Button
                variant="outline"
                size="sm"
                disabled={branchLimitReached}
                title={
                  branchLimitReached
                    ? `Licensed branch limit reached (${activeBranchCount}/${maxBranches}, including the main branch)`
                    : undefined
                }
                leftIcon={<Plus className="w-4 h-4" aria-hidden="true" />}
                onClick={() => {
                  setBranchError(null);
                  setShowAddBranch(true);
                }}
              >
                Add Branch
              </Button>
              <Link href="/settings/hospital">
                <Button variant="outline" size="sm" leftIcon={<Settings className="w-4 h-4" aria-hidden="true" />}>
                  Hospital Settings
                </Button>
              </Link>
            </>
          )}
        </div>
      </div>

      {error && <ErrorState title="Unable to load facilities" message={error} onRetry={loadData} />}

      {/* Hospitals Table */}
      <div className="bg-surface border border-border rounded-xl shadow-xs overflow-hidden">
        <div className="p-4 border-b border-border bg-surface-subtle/50 flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="relative w-full sm:w-80">
            <Search className="w-4 h-4 text-text-muted absolute left-3 top-2.5" />
            <input
              type="text"
              placeholder="Search hospitals by name, city..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-9 pr-3 py-1.5 border border-border rounded-lg text-xs bg-surface focus:outline-hidden focus:ring-2 focus:ring-brand"
            />
          </div>
          <span className="text-xs text-text-muted font-medium">
            {filteredHospitals.length} facilities registered
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs text-text-muted">
            <thead className="bg-surface-subtle border-b border-border text-text-muted uppercase font-semibold">
              <tr>
                <th className="px-6 py-3">Facility Name</th>
                <th className="px-6 py-3">Location</th>
                <th className="px-6 py-3">Active Branches</th>
                <th className="px-6 py-3">Status</th>
                <th className="px-6 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {loading ? (
                <tr>
                  <td colSpan={5} className="px-6 py-8 text-center text-text-muted">
                    Loading facility registry...
                  </td>
                </tr>
              ) : filteredHospitals.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-6 py-8 text-center text-text-muted">
                    No matching hospital facilities found.
                  </td>
                </tr>
              ) : (
                filteredHospitals.map((hospital) => (
                  <tr key={hospital.id} className="hover:bg-surface-subtle/50 transition-colors">
                    <td className="px-6 py-3.5">
                      <div className="font-semibold text-text">{hospital.name}</div>
                      {hospital.legalName && (
                        <div className="text-[11px] text-text-muted">{hospital.legalName}</div>
                      )}
                    </td>
                    <td className="px-6 py-3.5">
                      <div className="flex items-center gap-1.5 text-text-muted">
                        <MapPin className="w-3.5 h-3.5 text-text-muted" />
                        <span>
                          {hospital.city ? `${hospital.city}${hospital.state ? `, ${hospital.state}` : ''}` : 'Primary Campus'}
                        </span>
                      </div>
                    </td>
                    <td className="px-6 py-3.5 font-mono text-text">{hospital.branchCount ?? 1} Branches</td>
                    <td className="px-6 py-3.5">
                      <Badge variant={hospital.isActive ? 'stable' : 'neutral'} size="sm">
                        {hospital.isActive ? 'Active' : 'Inactive'}
                      </Badge>
                    </td>
                    <td className="px-6 py-3.5 text-right">
                      <Link
                        href="/settings/hospital"
                        className="inline-flex items-center gap-1 text-info-text hover:underline font-medium text-xs"
                      >
                        <Settings className="w-3.5 h-3.5" />
                        Manage
                      </Link>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Branches & Departments Management */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Branches Card */}
        <div className="bg-surface border border-border rounded-xl shadow-xs overflow-hidden">
          <div className="p-4 border-b border-border bg-surface-subtle/50 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <GitBranch className="w-4 h-4 text-brand" />
              <h2 className="text-sm font-bold text-text">
                Campus Branches ({loading ? '—' : activeBranchCount}
                {!isPlatformTenant && maxBranches !== null ? ` / ${maxBranches}` : ''})
              </h2>
            </div>
            {!isPlatformTenant && (
              <Button
                variant="outline"
                size="sm"
                disabled={branchLimitReached}
                title={
                  branchLimitReached
                    ? `Licensed branch limit reached (${activeBranchCount}/${maxBranches}, including the main branch)`
                    : undefined
                }
                leftIcon={<Plus className="w-3.5 h-3.5" />}
                onClick={() => {
                  setBranchError(null);
                  setShowAddBranch(true);
                }}
              >
                New Branch
              </Button>
            )}
          </div>
          {branchLimitReached && (
            <div className="px-4 py-2 border-b border-warning-border bg-warning-bg text-[11px] text-warning-text">
              Branch limit reached ({activeBranchCount}/{maxBranches}, including the main branch). Upgrade your license to add more branches.
            </div>
          )}
          <div className="divide-y divide-border">
            {branches.length === 0 ? (
              <div className="p-6 text-center text-xs text-text-muted">No branches configured.</div>
            ) : (
              branches.map((b) => (
                <div
                  key={b.id}
                  onClick={() => setSelectedBranchId(b.id)}
                  className={`p-4 flex items-center justify-between cursor-pointer hover:bg-surface-subtle/50 ${selectedBranchId === b.id ? 'bg-surface-subtle/70' : ''
                    }`}
                >
                  <div>
                    <div className="text-xs font-semibold text-text">
                      {b.name} <span className="font-mono text-[11px] text-text-muted">({b.code})</span>
                    </div>
                    <div className="text-[11px] text-text-muted">{b.address || 'No address set'}</div>
                  </div>
                  <Badge variant={b.isActive ? 'stable' : 'neutral'} size="sm">
                    {b.isActive ? 'Active' : 'Inactive'}
                  </Badge>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Departments Card */}
        <div className="bg-surface border border-border rounded-xl shadow-xs overflow-hidden">
          <div className="p-4 border-b border-border bg-surface-subtle/50 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-brand" />
              <h2 className="text-sm font-bold text-text">Departments ({departments.length})</h2>
            </div>
            <div className="flex items-center gap-2">
              {branches.length > 0 && (
                <div className="relative inline-flex items-center">
                  <select
                    value={selectedBranchId}
                    onChange={(e) => setSelectedBranchId(e.target.value)}
                    aria-label="Select branch for departments"
                    className="h-8 pl-2.5 pr-7 border border-border rounded-md text-xs font-medium bg-surface text-text cursor-pointer focus:outline-none focus:ring-2 focus:ring-ring focus:border-brand"
                  >
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="w-3.5 h-3.5 text-text-muted pointer-events-none absolute right-2" aria-hidden="true" />
                </div>
              )}
              <Button
                variant="outline"
                size="sm"
                leftIcon={<Plus className="w-3.5 h-3.5" />}
                onClick={() => {
                  setDeptError(null);
                  setDeptForm({ ...deptForm, branchId: selectedBranchId || branches[0]?.id || '' });
                  setShowAddDept(true);
                }}
              >
                Add Dept
              </Button>
            </div>
          </div>
          <div className="divide-y divide-border max-h-80 overflow-y-auto">
            {departments.length === 0 ? (
              <div className="p-6 text-center text-xs text-text-muted">No departments in this branch.</div>
            ) : (
              departments.map((d) => (
                <div key={d.id} className="p-4 flex items-center justify-between">
                  <div>
                    <div className="text-xs font-semibold text-text">
                      {d.name} <span className="font-mono text-[11px] text-text-muted">({d.code})</span>
                    </div>
                    <div className="text-[11px] text-text-muted">
                      {d.type || 'CLINICAL'} · {d.doctorCount ?? 0} doctors · {d.staffCount ?? 0} staff
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant={d.isActive ? 'stable' : 'neutral'} size="sm">
                      {d.isActive ? 'Active' : 'Inactive'}
                    </Badge>
                    <button
                      type="button"
                      onClick={() => handleToggleDeptStatus(d)}
                      className="text-xs text-info-text hover:underline"
                    >
                      {d.isActive ? 'Disable' : 'Enable'}
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Add Branch Modal */}
      {showAddBranch && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm p-4">
          <form
            onSubmit={handleCreateBranch}
            className="w-full max-w-md rounded-xl border border-border bg-surface p-6 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-text">Add Campus Branch</h2>
              <Button type="button" variant="ghost" size="sm" onClick={() => setShowAddBranch(false)}>
                <X className="w-4 h-4" />
              </Button>
            </div>
            {branchError && (
              <div className="rounded-lg border border-critical-border bg-critical-bg px-3 py-2 text-xs text-critical-text">
                {branchError}
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-text mb-1">Branch Name</label>
              <input
                required
                value={branchForm.name}
                onChange={(e) => setBranchForm({ ...branchForm, name: e.target.value })}
                className="w-full px-3 py-1.5 border border-border rounded-lg text-xs bg-surface"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-text mb-1">Address</label>
              <input
                value={branchForm.address}
                onChange={(e) => setBranchForm({ ...branchForm, address: e.target.value })}
                className="w-full px-3 py-1.5 border border-border rounded-lg text-xs bg-surface"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-text mb-1">Contact</label>
              <input
                value={branchForm.contact}
                onChange={(e) => setBranchForm({ ...branchForm, contact: e.target.value })}
                className="w-full px-3 py-1.5 border border-border rounded-lg text-xs bg-surface"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setShowAddBranch(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" size="sm" disabled={savingBranch}>
                {savingBranch ? 'Creating...' : 'Create Branch'}
              </Button>
            </div>
          </form>
        </div>
      )}

      {/* Add Department Modal */}
      {showAddDept && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm p-4">
          <form
            onSubmit={handleCreateDept}
            className="w-full max-w-md rounded-xl border border-border bg-surface p-6 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-text">Add Department</h2>
              <Button type="button" variant="ghost" size="sm" onClick={() => setShowAddDept(false)}>
                <X className="w-4 h-4" />
              </Button>
            </div>
            {deptError && (
              <div className="rounded-lg border border-critical-border bg-critical-bg px-3 py-2 text-xs text-critical-text">
                {deptError}
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-text mb-1">Department Name</label>
              <input
                required
                value={deptForm.name}
                onChange={(e) => setDeptForm({ ...deptForm, name: e.target.value })}
                className="w-full px-3 py-1.5 border border-border rounded-lg text-xs bg-surface"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-text mb-1">Type</label>
              <select
                value={deptForm.type}
                onChange={(e) => setDeptForm({ ...deptForm, type: e.target.value })}
                className="w-full px-3 py-1.5 border border-border rounded-lg text-xs bg-surface"
              >
                <option value="CLINICAL">Clinical</option>
                <option value="DIAGNOSTIC">Diagnostic</option>
                <option value="SUPPORT">Support</option>
                <option value="ADMIN">Administration</option>
              </select>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setShowAddDept(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" size="sm" disabled={savingDept}>
                {savingDept ? 'Creating...' : 'Create Department'}
              </Button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
