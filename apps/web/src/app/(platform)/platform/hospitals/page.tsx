'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import {
  Search,
  RefreshCw,
  PlusCircle,
  Eye,
  Boxes,
  KeyRound,
  PauseCircle,
  PlayCircle,
  PowerOff,
  Edit3,
  GitBranch,
  X,
  EyeOff,
} from 'lucide-react';
import { Button, Badge, Input, Select, ErrorState, Skeleton } from '@enterprise-hms/ui';
import { platformAdminApi } from '@/lib/api';

export default function PlatformHospitalsPage() {
  const [customers, setCustomers] = useState<any[]>([]);
  const [meta, setMeta] = useState({ page: 1, limit: 20, total: 0, totalPages: 1 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [orgType, setOrgType] = useState('');
  const [status, setStatus] = useState('');
  const [licenseStatus, setLicenseStatus] = useState('');
  const [page, setPage] = useState(1);

  // Detail / Edit / Modules / License Modals
  const [detailCustomer, setDetailCustomer] = useState<any>(null);
  const [editCustomer, setEditCustomer] = useState<any>(null);
  const [editForm, setEditForm] = useState<any>({});
  const [modulesModal, setModulesModal] = useState<any>(null);
  const [catalogModules, setCatalogModules] = useState<any[]>([]);
  const [selectedMods, setSelectedMods] = useState<string[]>([]);
  const [licenseModal, setLicenseModal] = useState<any>(null);
  const [licenseForm, setLicenseForm] = useState({
    expiresAt: '',
    gracePeriodDays: '14',
    maxUsers: '100',
    maxBeds: '200',
    maxHospitals: '1',
  });
  const [actionBusy, setActionBusy] = useState(false);
  const [lifecycleModal, setLifecycleModal] = useState<{
    customer: any;
    action: 'suspend' | 'deactivate';
  } | null>(null);
  const [lifecycleReason, setLifecycleReason] = useState('');
  const [editBranchModal, setEditBranchModal] = useState<any>(null);
  const [editBranchForm, setEditBranchForm] = useState({
    name: '',
    code: '',
    contact: '',
    address: '',
    isActive: true,
  });
  const [editBranchError, setEditBranchError] = useState<string | null>(null);

  // Reset User Password Modal
  const [resetUserTarget, setResetUserTarget] = useState<any>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [resetPasswordConfirm, setResetPasswordConfirm] = useState('');
  const [showResetPassword, setShowResetPassword] = useState(false);
  const [resettingPassword, setResettingPassword] = useState(false);
  const [resetPasswordError, setResetPasswordError] = useState<string | null>(null);
  const [resetPasswordSuccess, setResetPasswordSuccess] = useState<string | null>(null);

  const reqSeqRef = React.useRef(0);
  const abortRef = React.useRef<AbortController | null>(null);

  const loadCustomers = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++reqSeqRef.current;
    try {
      setLoading(true);
      setError(null);
      const res = await platformAdminApi.getCustomers(
        {
          search: search.trim() || undefined,
          organizationType: orgType || undefined,
          status: status || undefined,
          licenseStatus: licenseStatus || undefined,
          page,
          limit: 20,
        },
        controller.signal
      );
      if (seq !== reqSeqRef.current) return;
      setCustomers(res.data || []);
      if (res.meta) setMeta(res.meta);
    } catch (err: any) {
      if (err?.name === 'AbortError' || seq !== reqSeqRef.current) return;
      setError(err.message || 'Failed to load customer hospitals');
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }, [search, orgType, status, licenseStatus, page]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadCustomers();
    }, 300);
    return () => {
      clearTimeout(timer);
      abortRef.current?.abort();
    };
  }, [loadCustomers]);

  const handleCustomerError = useCallback(
    (err: any, fallback: string, staleTenantId?: string) => {
      const msg = err?.message || fallback;
      if (err?.status === 404 || /customer tenant not found/i.test(msg)) {
        if (staleTenantId) {
          setCustomers((prev) => prev.filter((c) => c.tenantId !== staleTenantId));
          if (detailCustomer?.tenantId === staleTenantId) setDetailCustomer(null);
        }
        setModulesModal(null);
        setEditCustomer(null);
        setLicenseModal(null);
        setLifecycleModal(null);
        void loadCustomers();
        setError('This customer organization no longer exists. The list has been refreshed.');
        return;
      }
      setError(msg);
    },
    [detailCustomer?.tenantId, loadCustomers]
  );

  const openDetails = async (tenantId: string) => {
    try {
      const [res, modRes] = await Promise.all([
        platformAdminApi.getCustomer(tenantId),
        catalogModules.length === 0 ? platformAdminApi.getModules().catch(() => null) : Promise.resolve(null),
      ]);
      if (modRes?.data?.modules) {
        setCatalogModules(modRes.data.modules);
      }
      setDetailCustomer(res.data);
    } catch (err: any) {
      handleCustomerError(err, 'Failed to load customer details', tenantId);
    }
  };

  const openModules = async (c: any) => {
    try {
      if (catalogModules.length === 0) {
        const res = await platformAdminApi.getModules();
        setCatalogModules(res.data?.modules || []);
      }
      setSelectedMods(c.enabledModules || ['foundation']);
      setModulesModal(c);
    } catch (err: any) {
      setError(err.message || 'Failed to load module catalog');
    }
  };

  const handleSaveModules = async () => {
    if (!modulesModal) return;
    try {
      setActionBusy(true);
      const tid = modulesModal.tenantId;
      await platformAdminApi.updateCustomerModules(tid, selectedMods);
      setModulesModal(null);
      await loadCustomers();
      if (detailCustomer?.tenantId === tid) {
        await openDetails(tid);
      }
    } catch (err: any) {
      handleCustomerError(err, 'Failed to update modules', modulesModal?.tenantId);
    } finally {
      setActionBusy(false);
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editCustomer) return;
    try {
      setActionBusy(true);
      const tid = editCustomer.tenantId;
      await platformAdminApi.updateCustomer(tid, editForm);
      setEditCustomer(null);
      await loadCustomers();
      if (detailCustomer?.tenantId === tid) {
        await openDetails(tid);
      }
    } catch (err: any) {
      handleCustomerError(err, 'Failed to update customer', editCustomer?.tenantId);
    } finally {
      setActionBusy(false);
    }
  };

  const handleSaveLicense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!licenseModal) return;
    try {
      setActionBusy(true);
      const tid = licenseModal.tenantId;
      await platformAdminApi.updateCustomerLicense(tid, {
        expiresAt: licenseForm.expiresAt,
        gracePeriodDays: licenseForm.gracePeriodDays.trim() !== '' ? Number(licenseForm.gracePeriodDays) : 14,
        maxUsers: licenseForm.maxUsers.trim() !== '' ? Number(licenseForm.maxUsers) : 100,
        maxBeds: licenseForm.maxBeds.trim() !== '' ? Number(licenseForm.maxBeds) : 0,
        maxHospitals: licenseForm.maxHospitals.trim() !== '' ? Number(licenseForm.maxHospitals) : 1,
      });
      setLicenseModal(null);
      await loadCustomers();
      if (detailCustomer?.tenantId === tid) {
        await openDetails(tid);
      }
    } catch (err: any) {
      handleCustomerError(err, 'Failed to update license', licenseModal?.tenantId);
    } finally {
      setActionBusy(false);
    }
  };

  const handleLifecycleAction = async (c: any, action: 'activate' | 'suspend' | 'deactivate') => {
    if (action === 'suspend' || action === 'deactivate') {
      setLifecycleReason(
        action === 'suspend'
          ? 'Administrative suspension'
          : 'Account deactivated by Platform Admin'
      );
      setLifecycleModal({ customer: c, action });
      return;
    }

    try {
      setActionBusy(true);
      await platformAdminApi.activateCustomer(c.tenantId);
      await loadCustomers();
      if (detailCustomer?.tenantId === c.tenantId) {
        await openDetails(c.tenantId);
      }
    } catch (err: any) {
      handleCustomerError(err, 'Status update failed', c.tenantId);
    } finally {
      setActionBusy(false);
    }
  };

  const handleConfirmLifecycle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lifecycleModal) return;
    const { customer, action } = lifecycleModal;
    try {
      setActionBusy(true);
      const cleanReason = lifecycleReason.trim();
      if (action === 'suspend') {
        await platformAdminApi.suspendCustomer(
          customer.tenantId,
          cleanReason || 'Administrative suspension'
        );
      } else {
        await platformAdminApi.deactivateCustomer(
          customer.tenantId,
          cleanReason || 'Account deactivated by Platform Admin'
        );
      }
      setLifecycleModal(null);
      await loadCustomers();
      if (detailCustomer?.tenantId === customer.tenantId) {
        await openDetails(customer.tenantId);
      }
    } catch (err: any) {
      handleCustomerError(err, 'Status update failed', customer.tenantId);
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-text">Hospitals &amp; Clinics</h1>
          <p className="text-sm text-text-muted mt-0.5">
            Manage all customer organizations, modules, licenses, and account status.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={loadCustomers} disabled={loading}>
            <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
          <Link href="/platform/onboarding">
            <Button variant="primary" size="sm">
              <PlusCircle className="w-4 h-4 mr-1.5" />
              Add New Hospital
            </Button>
          </Link>
        </div>
      </div>

      {error && <ErrorState title="Error" message={error} onRetry={loadCustomers} />}

      {/* Search & Filters */}
      <div className="bg-surface border border-border rounded-xl p-4 grid grid-cols-1 sm:grid-cols-4 gap-3">
        <div className="relative">
          <Search className="w-4 h-4 text-text-muted absolute left-3 top-2.5" />
          <input
            type="text"
            placeholder="Search name, code, branch code, city..."
            value={search}
            onChange={(e) => {
              setPage(1);
              setSearch(e.target.value);
            }}
            className="w-full pl-9 pr-3 py-1.5 rounded-lg border border-border bg-background text-xs"
          />
        </div>
        <Select
          value={orgType}
          onChange={(e) => {
            setPage(1);
            setOrgType(e.target.value);
          }}
          options={[
            { value: '', label: 'All Types' },
            { value: 'HOSPITAL', label: 'Hospital' },
            { value: 'CLINIC', label: 'Clinic' },
            { value: 'DIAGNOSTIC_CENTRE', label: 'Diagnostic Centre' },
          ]}
        />
        <Select
          value={status}
          onChange={(e) => {
            setPage(1);
            setStatus(e.target.value);
          }}
          options={[
            { value: '', label: 'All Account Statuses' },
            { value: 'ACTIVE', label: 'Active' },
            { value: 'SUSPENDED', label: 'Suspended' },
            { value: 'INACTIVE', label: 'Inactive' },
          ]}
        />
        <Select
          value={licenseStatus}
          onChange={(e) => {
            setPage(1);
            setLicenseStatus(e.target.value);
          }}
          options={[
            { value: '', label: 'All License Statuses' },
            { value: 'VALID', label: 'Valid' },
            { value: 'EXPIRING_SOON', label: 'Expiring Soon' },
            { value: 'GRACE_PERIOD', label: 'Grace Period' },
            { value: 'EXPIRED', label: 'Expired' },
            { value: 'REVOKED', label: 'Revoked' },
            { value: 'MISSING', label: 'Missing' },
          ]}
        />
      </div>

      {/* Customers Table */}
      <div className="bg-surface border border-border rounded-xl shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-surface-subtle border-b border-border text-text-muted uppercase font-semibold">
              <tr>
                <th className="px-4 py-3">Organization / Hospital</th>
                <th className="px-4 py-3">Type &amp; Code</th>
                <th className="px-4 py-3">Contact</th>
                <th className="px-4 py-3">Branches</th>
                <th className="px-4 py-3">Modules</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">License</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {loading && customers.length === 0 ? (
                <tr>
                  <td colSpan={8} className="p-6">
                    <Skeleton className="h-16 w-full" />
                  </td>
                </tr>
              ) : customers.length === 0 ? (
                <tr>
                  <td colSpan={8} className="p-8 text-center text-text-muted">
                    No customer organizations match your filters.
                  </td>
                </tr>
              ) : (
                customers.map((c) => (
                  <tr key={c.tenantId} className="hover:bg-surface-subtle/50">
                    <td className="px-4 py-3">
                      <div className="font-semibold text-text">{c.organizationName}</div>
                      <div className="text-[11px] text-text-muted">{c.hospitalName}</div>
                    </td>
                    <td className="px-4 py-3">
                      <Badge variant="outline" size="sm">{c.organizationType}</Badge>
                      <div className="font-mono text-[11px] text-text-muted mt-1">{c.tenantCode}</div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="text-text">{c.contactEmail || '—'}</div>
                      <div className="text-[11px] text-text-muted">{c.contactPhone || '—'}</div>
                    </td>
                    <td className="px-4 py-3 font-mono">{c.branchCount}</td>
                    <td className="px-4 py-3 font-mono">{(c.enabledModules || []).length}</td>
                    <td className="px-4 py-3">
                      <Badge
                        variant={
                          c.status === 'ACTIVE'
                            ? 'stable'
                            : c.status === 'SUSPENDED'
                            ? 'critical'
                            : 'neutral'
                        }
                        size="sm"
                      >
                        {c.status}
                      </Badge>
                    </td>
                    <td className="px-4 py-3">
                      <Badge
                        variant={
                          c.license?.status === 'VALID'
                            ? 'stable'
                            : c.license?.status === 'EXPIRING_SOON' || c.license?.status === 'GRACE_PERIOD'
                            ? 'warning'
                            : 'critical'
                        }
                        size="sm"
                      >
                        {c.license?.status || 'MISSING'}
                      </Badge>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => openDetails(c.tenantId)}
                        title="View and manage hospital details"
                      >
                        <Eye className="w-3.5 h-3.5 mr-1.5" />
                        View Details
                      </Button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {meta.totalPages > 1 && (
          <div className="p-3 border-t border-border flex items-center justify-between text-xs text-text-muted">
            <span>
              Page {meta.page} of {meta.totalPages} ({meta.total} customers)
            </span>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                Previous
              </Button>
              <Button variant="outline" size="sm" disabled={page >= meta.totalPages} onClick={() => setPage((p) => p + 1)}>
                Next
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* DETAIL MODAL */}
      {detailCustomer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-xs p-4">
          <div className="w-full max-w-2xl bg-surface border border-border rounded-xl p-6 shadow-xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-lg font-bold text-text">{detailCustomer.organizationName}</h2>
                <p className="text-xs text-text-muted font-mono">
                  {detailCustomer.tenantCode} &middot; {detailCustomer.organizationType} &middot; {detailCustomer.status}
                </p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => setDetailCustomer(null)}>
                <X className="w-4 h-4" />
              </Button>
            </div>

            {/* Unified Management Actions inside View Details */}
            <div className="flex flex-wrap items-center gap-2 pt-1 pb-2 border-b border-border">
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  const primaryHosp = detailCustomer.hospitals?.[0];
                  setEditCustomer(detailCustomer);
                  setEditForm({
                    organizationName: detailCustomer.organizationName,
                    organizationType: detailCustomer.organizationType,
                    hospitalName: primaryHosp?.name || detailCustomer.hospitalName || '',
                    contactPerson: detailCustomer.contactPerson || '',
                    contactEmail: detailCustomer.contactEmail || '',
                    contactPhone: detailCustomer.contactPhone || '',
                    city: primaryHosp?.city || detailCustomer.city || '',
                    state: primaryHosp?.state || detailCustomer.state || '',
                  });
                }}
              >
                <Edit3 className="w-3.5 h-3.5 mr-1.5" />
                Edit Details
              </Button>
              <Button variant="outline" size="sm" onClick={() => openModules(detailCustomer)}>
                <Boxes className="w-3.5 h-3.5 mr-1.5" />
                Edit Modules
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setLicenseModal(detailCustomer);
                  setLicenseForm({
                    expiresAt: detailCustomer.license?.expiresAt
                      ? new Date(detailCustomer.license.expiresAt).toISOString().slice(0, 10)
                      : new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10),
                    gracePeriodDays: String(detailCustomer.license?.gracePeriodDays ?? 14),
                    maxUsers: String(detailCustomer.license?.limits?.maxUsers ?? 100),
                    maxBeds: String(detailCustomer.license?.limits?.maxBeds ?? 200),
                    maxHospitals: String(detailCustomer.license?.limits?.maxHospitals ?? 1),
                  });
                }}
              >
                <KeyRound className="w-3.5 h-3.5 mr-1.5" />
                Manage License
              </Button>
              {detailCustomer.status !== 'ACTIVE' && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={actionBusy}
                  onClick={() => handleLifecycleAction(detailCustomer, 'activate')}
                >
                  <PlayCircle className="w-3.5 h-3.5 mr-1.5 text-stable" />
                  Activate
                </Button>
              )}
              {detailCustomer.status === 'ACTIVE' && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={actionBusy}
                  onClick={() => handleLifecycleAction(detailCustomer, 'suspend')}
                >
                  <PauseCircle className="w-3.5 h-3.5 mr-1.5 text-warning" />
                  Suspend
                </Button>
              )}
              {detailCustomer.status !== 'INACTIVE' && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={actionBusy}
                  onClick={() => handleLifecycleAction(detailCustomer, 'deactivate')}
                >
                  <PowerOff className="w-3.5 h-3.5 mr-1.5 text-critical" />
                  Deactivate
                </Button>
              )}
            </div>

            {detailCustomer.suspendedReason && detailCustomer.status === 'SUSPENDED' && (
              <div className="p-2.5 rounded-lg bg-warning-bg border border-warning-border text-xs text-warning-text">
                <strong>Suspension Note:</strong> {detailCustomer.suspendedReason}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs bg-surface-subtle p-3 rounded-lg border border-border">
              <div>
                <span className="text-text-muted">Contact Person:</span>{' '}
                <span className="font-medium text-text">{detailCustomer.contactPerson || '—'}</span>
              </div>
              <div>
                <span className="text-text-muted">Email:</span>{' '}
                <span className="font-medium text-text">{detailCustomer.contactEmail || '—'}</span>
              </div>
              <div>
                <span className="text-text-muted">Phone:</span>{' '}
                <span className="font-medium text-text">{detailCustomer.contactPhone || '—'}</span>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="p-3 rounded-lg bg-surface-subtle border border-border">
                <div className="text-text-muted">Users</div>
                <div className="text-lg font-bold">
                  {detailCustomer.usage?.userCount ?? 0}
                  {detailCustomer.license?.limits?.maxUsers !== undefined && (
                    <span className="text-xs font-normal text-text-muted">
                      {' '}/ {detailCustomer.license.limits.maxUsers} max
                    </span>
                  )}
                </div>
              </div>
              <div className="p-3 rounded-lg bg-surface-subtle border border-border">
                <div className="text-text-muted">Branches</div>
                <div className="text-lg font-bold">{detailCustomer.usage?.branchCount ?? 0}</div>
              </div>
              <div className="p-3 rounded-lg bg-surface-subtle border border-border">
                <div className="text-text-muted">Beds</div>
                <div className="text-lg font-bold">
                  {detailCustomer.usage?.bedCount ?? 0}
                  {detailCustomer.license?.limits?.maxBeds !== undefined && (
                    <span className="text-xs font-normal text-text-muted">
                      {' '}/ {detailCustomer.license.limits.maxBeds} max
                    </span>
                  )}
                </div>
              </div>
              <div className="p-3 rounded-lg bg-surface-subtle border border-border">
                <div className="text-text-muted">License</div>
                <div className="text-sm font-bold mt-1">{detailCustomer.license?.status}</div>
              </div>
            </div>

            <div className="space-y-2 text-xs">
              <div className="font-semibold text-text">Enabled Modules ({(detailCustomer.enabledModules || []).length})</div>
              <div className="flex flex-wrap gap-1.5">
                {(detailCustomer.enabledModules || []).map((m: string) => {
                  const modMeta = catalogModules.find((cm: any) => cm.id === m);
                  return (
                    <Badge key={m} variant={m === 'foundation' ? 'neutral' : 'outline'} size="sm">
                      {modMeta?.name || (m === 'foundation' ? 'Core Foundation (Always On)' : m)}
                    </Badge>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <div className="font-semibold text-text">
                  Branches ({detailCustomer.usage?.branchCount ?? 0})
                </div>
                <Link href="/platform/branches" className="text-[11px] font-medium text-brand hover:underline">
                  Manage All Branches
                </Link>
              </div>
              <div className="divide-y divide-border border border-border rounded-lg">
                {(detailCustomer.hospitals || []).flatMap((h: any) => h.branches || []).map((b: any) => (
                  <div key={b.id} className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <GitBranch className="w-3.5 h-3.5 text-brand" />
                        <span className="font-semibold text-text">{b.name}</span>
                        <span className="font-mono text-[11px] text-text-muted">({b.code})</span>
                        <Badge variant={b.isActive ? 'stable' : 'neutral'} size="sm">
                          {b.isActive ? 'Active' : 'Inactive'}
                        </Badge>
                      </div>
                      <div className="text-text-muted">
                        {b.address || 'No address'}
                        {b.contact ? ` · ${b.contact}` : ''}
                      </div>
                      <div className="text-[11px] text-text-muted">
                        Departments ({b.departments?.length ?? 0}):{' '}
                        {b.departments && b.departments.length > 0
                          ? b.departments.map((d: any) => d.name).join(', ')
                          : 'None'}
                      </div>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setEditBranchError(null);
                        setEditBranchForm({
                          name: b.name || '',
                          code: b.code || '',
                          contact: b.contact || '',
                          address: b.address || '',
                          isActive: Boolean(b.isActive),
                        });
                        setEditBranchModal(b);
                      }}
                    >
                      <Edit3 className="w-3.5 h-3.5 mr-1" />
                      Edit
                    </Button>
                  </div>
                ))}
                {(detailCustomer.hospitals || []).flatMap((h: any) => h.branches || []).length === 0 && (
                  <div className="p-3 text-text-muted">No branches configured yet.</div>
                )}
              </div>
            </div>

            <div className="space-y-2 text-xs">
              <div className="font-semibold text-text">Admin &amp; Staff Accounts</div>
              <div className="divide-y divide-border border border-border rounded-lg">
                {(detailCustomer.users || []).map((u: any) => (
                  <div key={u.id} className="p-2.5 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="font-medium text-text">{u.firstName} {u.lastName}</span>{' '}
                      <span className="text-text-muted font-mono">({u.email})</span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <Badge variant="neutral" size="sm">{u.roles?.join(', ') || 'Staff'}</Badge>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setResetUserTarget(u);
                          setResetPassword('');
                          setResetPasswordConfirm('');
                          setShowResetPassword(false);
                          setResetPasswordError(null);
                          setResetPasswordSuccess(null);
                        }}
                      >
                        <KeyRound className="w-3 h-3 mr-1" />
                        Reset Password
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Reset User Password Modal */}
      {resetUserTarget && detailCustomer && (
        <div className="fixed inset-0 bg-overlay z-[60] flex items-center justify-center p-4">
          <div className="bg-surface border border-border rounded-xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-text">Reset User Password</h2>
                <p className="text-xs text-text-muted mt-0.5">
                  {resetUserTarget.firstName} {resetUserTarget.lastName} ({resetUserTarget.email})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setResetUserTarget(null)}
                className="p-1 text-text-muted hover:text-text cursor-pointer"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {resetPasswordError && (
              <div className="p-2.5 rounded-lg bg-critical-bg border border-critical-border text-xs text-critical-text">
                {resetPasswordError}
              </div>
            )}
            {resetPasswordSuccess && (
              <div className="p-2.5 rounded-lg bg-stable-bg border border-stable-border text-xs text-stable-text">
                {resetPasswordSuccess}
              </div>
            )}

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setResetPasswordError(null);
                setResetPasswordSuccess(null);
                if (resetPassword.length < 8) {
                  setResetPasswordError('Password must be at least 8 characters.');
                  return;
                }
                if (resetPassword !== resetPasswordConfirm) {
                  setResetPasswordError('Passwords do not match.');
                  return;
                }
                try {
                  setResettingPassword(true);
                  const res = await platformAdminApi.resetCustomerUserPassword(
                    detailCustomer.tenant.id,
                    resetUserTarget.id,
                    resetPassword
                  );
                  setResetPasswordSuccess(res?.message || 'Password reset successfully.');
                  setResetPassword('');
                  setResetPasswordConfirm('');
                } catch (err: any) {
                  setResetPasswordError(err?.message || 'Failed to reset password.');
                } finally {
                  setResettingPassword(false);
                }
              }}
              className="space-y-3"
            >
              <div className="relative">
                <Input
                  label="New Temporary Password *"
                  type={showResetPassword ? 'text' : 'password'}
                  value={resetPassword}
                  onChange={(e) => setResetPassword(e.target.value)}
                  placeholder="Minimum 8 characters"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowResetPassword((p) => !p)}
                  aria-label={showResetPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2.5 top-[30px] text-text-muted hover:text-text cursor-pointer"
                >
                  {showResetPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              <Input
                label="Confirm New Password *"
                type={showResetPassword ? 'text' : 'password'}
                value={resetPasswordConfirm}
                onChange={(e) => setResetPasswordConfirm(e.target.value)}
                placeholder="Re-enter password"
                required
              />
              <div className="flex justify-end gap-2 pt-2 border-t border-border">
                <Button type="button" variant="outline" onClick={() => setResetUserTarget(null)}>
                  Close
                </Button>
                <Button type="submit" variant="primary" isLoading={resettingPassword}>
                  Reset Password
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* EDIT BRANCH MODAL */}
      {editBranchModal && detailCustomer && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-background/80 backdrop-blur-xs p-4">
          <div className="w-full max-w-lg bg-surface border border-border rounded-xl p-6 shadow-xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold">Edit Branch — {editBranchModal.name}</h2>
              <Button variant="ghost" size="sm" onClick={() => setEditBranchModal(null)}>
                <X className="w-4 h-4" />
              </Button>
            </div>
            {editBranchError && (
              <div className="p-2.5 rounded-lg bg-critical-bg border border-critical-border text-xs text-critical-text">
                {editBranchError}
              </div>
            )}
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setEditBranchError(null);
                try {
                  setActionBusy(true);
                  await platformAdminApi.updateCustomerBranch(
                    detailCustomer.tenantId,
                    editBranchModal.id,
                    {
                      name: editBranchForm.name.trim(),
                      code: editBranchForm.code.trim().toUpperCase(),
                      contact: editBranchForm.contact.trim(),
                      address: editBranchForm.address.trim(),
                      isActive: editBranchForm.isActive,
                    }
                  );
                  setEditBranchModal(null);
                  await openDetails(detailCustomer.tenantId);
                  await loadCustomers();
                } catch (err: any) {
                  setEditBranchError(err.message || 'Failed to update branch');
                } finally {
                  setActionBusy(false);
                }
              }}
              className="space-y-3"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Input
                  label="Branch Name *"
                  value={editBranchForm.name}
                  onChange={(e) =>
                    setEditBranchForm((prev) => ({ ...prev, name: e.target.value.toUpperCase() }))
                  }
                  required
                />
                <Input
                  label="Branch Code *"
                  value={editBranchForm.code}
                  onChange={(e) =>
                    setEditBranchForm((prev) => ({
                      ...prev,
                      code: e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 20),
                    }))
                  }
                  required
                />
              </div>
              <Input
                label="Contact Phone"
                inputMode="numeric"
                maxLength={10}
                value={editBranchForm.contact}
                onChange={(e) =>
                  setEditBranchForm((prev) => ({
                    ...prev,
                    contact: e.target.value.replace(/\D/g, '').slice(0, 10),
                  }))
                }
              />
              <Input
                label="Address *"
                value={editBranchForm.address}
                onChange={(e) =>
                  setEditBranchForm((prev) => ({ ...prev, address: e.target.value.toUpperCase() }))
                }
                required
              />
              <label className="flex items-center gap-2 text-xs text-text cursor-pointer">
                <input
                  type="checkbox"
                  checked={editBranchForm.isActive}
                  onChange={(e) =>
                    setEditBranchForm((prev) => ({ ...prev, isActive: e.target.checked }))
                  }
                  className="rounded border-border text-brand focus:ring-brand"
                />
                <span>Branch Active</span>
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setEditBranchModal(null)}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" isLoading={actionBusy}>
                  Save Branch
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* EDIT MODAL */}
      {editCustomer && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-background/80 backdrop-blur-xs p-4">
          <div className="w-full max-w-lg bg-surface border border-border rounded-xl p-6 shadow-xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold">Edit {editCustomer.organizationName}</h2>
              <Button variant="ghost" size="sm" onClick={() => setEditCustomer(null)}>
                <X className="w-4 h-4" />
              </Button>
            </div>
            <form onSubmit={handleSaveEdit} className="space-y-3">
              <Input
                label="Organization Name"
                value={editForm.organizationName || ''}
                onChange={(e) => setEditForm({ ...editForm, organizationName: e.target.value })}
              />
              <Input
                label="Hospital Name"
                value={editForm.hospitalName || ''}
                onChange={(e) => setEditForm({ ...editForm, hospitalName: e.target.value })}
              />
              <div className="grid grid-cols-2 gap-3">
                <Input
                  label="Contact Person"
                  value={editForm.contactPerson || ''}
                  onChange={(e) => setEditForm({ ...editForm, contactPerson: e.target.value })}
                />
                <Input
                  label="Contact Phone"
                  value={editForm.contactPhone || ''}
                  onChange={(e) => setEditForm({ ...editForm, contactPhone: e.target.value })}
                />
              </div>
              <Input
                label="Contact Email"
                type="email"
                value={editForm.contactEmail || ''}
                onChange={(e) => setEditForm({ ...editForm, contactEmail: e.target.value })}
              />
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setEditCustomer(null)}>Cancel</Button>
                <Button type="submit" variant="primary" isLoading={actionBusy}>Save Changes</Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODULES MODAL */}
      {modulesModal && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-background/80 backdrop-blur-xs p-4">
          <div className="w-full max-w-2xl bg-surface border border-border rounded-xl p-6 shadow-xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold">Modules for {modulesModal.organizationName}</h2>
                <p className="text-xs text-text-muted">Required dependencies are resolved automatically on save.</p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => setModulesModal(null)}>
                <X className="w-4 h-4" />
              </Button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {catalogModules.map((m) => (
                <label key={m.id} className="flex items-center gap-2 p-2 rounded-lg border border-border text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={m.id === 'foundation'}
                    checked={selectedMods.includes(m.id)}
                    onChange={() =>
                      setSelectedMods((prev) =>
                        prev.includes(m.id) ? prev.filter((x) => x !== m.id) : [...prev, m.id]
                      )
                    }
                  />
                  <span className="truncate font-medium">{m.name}</span>
                </label>
              ))}
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-border">
              <Button variant="outline" onClick={() => setModulesModal(null)}>Cancel</Button>
              <Button variant="primary" isLoading={actionBusy} onClick={handleSaveModules}>
                Save Entitlements
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Reset User Password Modal */}
      {resetUserTarget && detailCustomer && (
        <div className="fixed inset-0 bg-overlay z-[60] flex items-center justify-center p-4">
          <div className="bg-surface border border-border rounded-xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-text">Reset User Password</h2>
                <p className="text-xs text-text-muted mt-0.5">
                  {resetUserTarget.firstName} {resetUserTarget.lastName} ({resetUserTarget.email})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setResetUserTarget(null)}
                className="p-1 text-text-muted hover:text-text cursor-pointer"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {resetPasswordError && (
              <div className="p-2.5 rounded-lg bg-critical-bg border border-critical-border text-xs text-critical-text">
                {resetPasswordError}
              </div>
            )}
            {resetPasswordSuccess && (
              <div className="p-2.5 rounded-lg bg-stable-bg border border-stable-border text-xs text-stable-text">
                {resetPasswordSuccess}
              </div>
            )}

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setResetPasswordError(null);
                setResetPasswordSuccess(null);
                if (resetPassword.length < 8) {
                  setResetPasswordError('Password must be at least 8 characters.');
                  return;
                }
                if (resetPassword !== resetPasswordConfirm) {
                  setResetPasswordError('Passwords do not match.');
                  return;
                }
                try {
                  setResettingPassword(true);
                  const res = await platformAdminApi.resetCustomerUserPassword(
                    detailCustomer.tenant.id,
                    resetUserTarget.id,
                    resetPassword
                  );
                  setResetPasswordSuccess(res?.message || 'Password reset successfully.');
                  setResetPassword('');
                  setResetPasswordConfirm('');
                } catch (err: any) {
                  setResetPasswordError(err?.message || 'Failed to reset password.');
                } finally {
                  setResettingPassword(false);
                }
              }}
              className="space-y-3"
            >
              <div className="relative">
                <Input
                  label="New Temporary Password *"
                  type={showResetPassword ? 'text' : 'password'}
                  value={resetPassword}
                  onChange={(e) => setResetPassword(e.target.value)}
                  placeholder="Minimum 8 characters"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowResetPassword((p) => !p)}
                  aria-label={showResetPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2.5 top-[30px] text-text-muted hover:text-text cursor-pointer"
                >
                  {showResetPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              <Input
                label="Confirm New Password *"
                type={showResetPassword ? 'text' : 'password'}
                value={resetPasswordConfirm}
                onChange={(e) => setResetPasswordConfirm(e.target.value)}
                placeholder="Re-enter password"
                required
              />
              <div className="flex justify-end gap-2 pt-2 border-t border-border">
                <Button type="button" variant="outline" onClick={() => setResetUserTarget(null)}>
                  Close
                </Button>
                <Button type="submit" variant="primary" isLoading={resettingPassword}>
                  Reset Password
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* LICENSE MODAL */}
      {licenseModal && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-background/80 backdrop-blur-xs p-4">
          <div className="w-full max-w-md bg-surface border border-border rounded-xl p-6 shadow-xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold">License: {licenseModal.organizationName}</h2>
              <Button variant="ghost" size="sm" onClick={() => setLicenseModal(null)}>
                <X className="w-4 h-4" />
              </Button>
            </div>
            <form onSubmit={handleSaveLicense} className="space-y-3">
              <Input
                label="Expiry Date *"
                type="date"
                value={licenseForm.expiresAt}
                onChange={(e) => setLicenseForm({ ...licenseForm, expiresAt: e.target.value })}
              />
              <div className="grid grid-cols-2 gap-3">
                <Input
                  label="Grace Period (Days)"
                  type="number"
                  value={licenseForm.gracePeriodDays}
                  onChange={(e) => setLicenseForm({ ...licenseForm, gracePeriodDays: e.target.value })}
                />
                <Input
                  label="Max Users"
                  type="number"
                  value={licenseForm.maxUsers}
                  onChange={(e) => setLicenseForm({ ...licenseForm, maxUsers: e.target.value })}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Input
                  label="Max Beds"
                  type="number"
                  value={licenseForm.maxBeds}
                  onChange={(e) => setLicenseForm({ ...licenseForm, maxBeds: e.target.value })}
                />
                <Input
                  label="Max Hospitals"
                  type="number"
                  value={licenseForm.maxHospitals}
                  onChange={(e) => setLicenseForm({ ...licenseForm, maxHospitals: e.target.value })}
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setLicenseModal(null)}>Cancel</Button>
                <Button type="submit" variant="primary" isLoading={actionBusy}>Issue / Renew License</Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* SUSPEND / DEACTIVATE CONFIRMATION MODAL */}
      {lifecycleModal && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-background/80 backdrop-blur-xs p-4">
          <div className="w-full max-w-md bg-surface border border-border rounded-xl p-6 shadow-xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-text">
                {lifecycleModal.action === 'suspend' ? 'Suspend Organization' : 'Deactivate Organization'}:{' '}
                {lifecycleModal.customer.organizationName}
              </h2>
              <Button variant="ghost" size="sm" disabled={actionBusy} onClick={() => setLifecycleModal(null)}>
                <X className="w-4 h-4" />
              </Button>
            </div>
            <div
              className={`p-3 rounded-lg border text-xs ${
                lifecycleModal.action === 'suspend'
                  ? 'bg-warning-bg border-warning-border text-warning-text'
                  : 'bg-critical-bg border-critical-border text-critical-text'
              }`}
            >
              {lifecycleModal.action === 'suspend'
                ? 'Suspending this organization immediately terminates active sessions and blocks logins while preserving all hospital data.'
                : 'Deactivating this organization marks it INACTIVE, terminates active sessions, and blocks logins.'}
            </div>
            <form onSubmit={handleConfirmLifecycle} className="space-y-3">
              <Input
                label={lifecycleModal.action === 'suspend' ? 'Suspension Reason *' : 'Deactivation Reason *'}
                required
                value={lifecycleReason}
                onChange={(e) => setLifecycleReason(e.target.value)}
                placeholder="Enter reason"
              />
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" disabled={actionBusy} onClick={() => setLifecycleModal(null)}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="destructive"
                  isLoading={actionBusy}
                  disabled={!lifecycleReason.trim()}
                >
                  {lifecycleModal.action === 'suspend' ? 'Confirm Suspend' : 'Confirm Deactivate'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
