'use client';

import { formatDateIN } from '@/lib/dateFormat';
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { KeyRound, RefreshCw, Search, ShieldAlert, X, ChevronDown } from 'lucide-react';
import { Button, Badge, Input, ErrorState } from '@enterprise-hms/ui';
import { platformAdminApi } from '@/lib/api';

const PAGE_SIZE = 15;

const STATUS_OPTIONS = [
  { value: '', label: 'All Statuses' },
  { value: 'VALID', label: 'Valid' },
  { value: 'EXPIRING_SOON', label: 'Expiring Soon' },
  { value: 'GRACE_PERIOD', label: 'Grace Period' },
  { value: 'EXPIRED', label: 'Expired' },
  { value: 'REVOKED', label: 'Revoked' },
  { value: 'INVALID', label: 'Invalid' },
  { value: 'MISSING', label: 'Missing' },
];

export default function PlatformLicensesPage() {
  const [licenses, setLicenses] = useState<any[]>([]);
  const [summary, setSummary] = useState<Record<string, number> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);

  const [activeLic, setActiveLic] = useState<any>(null);
  const [expiresAt, setExpiresAt] = useState('');
  const [gracePeriodDays, setGracePeriodDays] = useState('14');
  const [maxUsers, setMaxUsers] = useState('100');
  const [maxBeds, setMaxBeds] = useState('200');
  const [maxHospitals, setMaxHospitals] = useState('1');
  const [maxBranches, setMaxBranches] = useState('');
  const [modalError, setModalError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [revokeTarget, setRevokeTarget] = useState<any>(null);
  const [revokeReason, setRevokeReason] = useState('License revoked by Platform Admin');
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [revoking, setRevoking] = useState(false);

  const loadLicenses = useCallback(async (silent = false) => {
    try {
      if (!silent) setLoading(true);
      setError(null);
      const res = (await platformAdminApi.getLicenses()) as any;
      setLicenses(res.data || []);
      setSummary(res.summary || null);
    } catch (err: any) {
      if (!silent) setError(err.message || 'Failed to load licenses');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadLicenses();
  }, [loadLicenses]);

  const filteredLicenses = useMemo(() => {
    const q = search.trim().toLowerCase();
    return licenses.filter((l) => {
      if (statusFilter && l.status !== statusFilter) return false;
      if (q) {
        const hay = `${l.organizationName || ''} ${l.tenantCode || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [licenses, search, statusFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredLicenses.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const paginatedLicenses = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredLicenses.slice(start, start + PAGE_SIZE);
  }, [filteredLicenses, safePage]);

  useEffect(() => {
    setPage(1);
  }, [search, statusFilter]);

  const openRenewModal = (lic: any) => {
    setActiveLic(lic);
    setModalError(null);
    setExpiresAt(
      lic.expiresAt
        ? new Date(lic.expiresAt).toISOString().slice(0, 10)
        : new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10)
    );
    setGracePeriodDays(String(lic.gracePeriodDays ?? 14));
    setMaxUsers(String(lic.limits?.maxUsers ?? lic.limits?.users ?? 100));
    setMaxBeds(String(lic.limits?.maxBeds ?? lic.limits?.beds ?? 200));
    setMaxHospitals(String(lic.limits?.maxHospitals ?? lic.limits?.hospitals ?? 1));
    const existingBranches = lic.limits?.maxBranches ?? lic.limits?.branches;
    setMaxBranches(existingBranches !== undefined && existingBranches !== null ? String(existingBranches) : '');
  };

  const handleRenew = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeLic) return;
    if (!expiresAt) {
      setModalError('Expiry date is required.');
      return;
    }
    if (new Date(expiresAt).getTime() <= Date.now()) {
      setModalError('Expiry date must be in the future.');
      return;
    }

    const parsedGrace = gracePeriodDays.trim() !== '' ? Number(gracePeriodDays) : 14;
    const parsedUsers = maxUsers.trim() !== '' ? Number(maxUsers) : 100;
    const parsedBeds = maxBeds.trim() !== '' ? Number(maxBeds) : 200;
    const parsedHospitals = maxHospitals.trim() !== '' ? Number(maxHospitals) : 1;
    const parsedBranches = maxBranches.trim() !== '' ? Number(maxBranches) : undefined;

    if (Number.isNaN(parsedGrace) || parsedGrace < 0 || parsedGrace > 90) {
      setModalError('Grace days must be between 0 and 90.');
      return;
    }
    if (Number.isNaN(parsedUsers) || parsedUsers < 1 || parsedUsers > 100000) {
      setModalError('Max users must be between 1 and 100,000.');
      return;
    }
    if (Number.isNaN(parsedBeds) || parsedBeds < 0 || parsedBeds > 50000) {
      setModalError('Max beds must be between 0 and 50,000.');
      return;
    }
    if (Number.isNaN(parsedHospitals) || parsedHospitals < 1 || parsedHospitals > 100) {
      setModalError('Max hospitals must be between 1 and 100.');
      return;
    }
    if (parsedBranches !== undefined && (Number.isNaN(parsedBranches) || parsedBranches < 1 || parsedBranches > 1000)) {
      setModalError('Max branches must be between 1 and 1,000.');
      return;
    }

    try {
      setSaving(true);
      setModalError(null);
      await platformAdminApi.updateCustomerLicense(activeLic.tenantId, {
        expiresAt,
        gracePeriodDays: parsedGrace,
        maxUsers: parsedUsers,
        maxBeds: parsedBeds,
        maxHospitals: parsedHospitals,
        ...(parsedBranches !== undefined ? { maxBranches: parsedBranches } : {}),
      });
      setActiveLic(null);
      await loadLicenses();
    } catch (err: any) {
      setModalError(err.message || 'License update failed');
    } finally {
      setSaving(false);
    }
  };

  const openRevokeModal = (lic: any) => {
    setRevokeTarget(lic);
    setRevokeReason('License revoked by Platform Admin');
    setRevokeError(null);
  };

  const handleConfirmRevoke = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!revokeTarget) return;
    try {
      setRevoking(true);
      setRevokeError(null);
      await platformAdminApi.updateCustomerLicense(revokeTarget.tenantId, {
        revoke: true,
        revokeReason: revokeReason.trim() || 'License revoked by Platform Admin',
      });
      setRevokeTarget(null);
      await loadLicenses();
    } catch (err: any) {
      setRevokeError(err.message || 'Failed to revoke license');
    } finally {
      setRevoking(false);
    }
  };

  const counts = summary || {
    total: licenses.length,
    valid: licenses.filter((l) => l.status === 'VALID').length,
    expiringSoon: licenses.filter((l) => l.status === 'EXPIRING_SOON').length,
    gracePeriod: licenses.filter((l) => l.status === 'GRACE_PERIOD').length,
    expired: licenses.filter((l) => l.status === 'EXPIRED').length,
    revoked: licenses.filter((l) => l.status === 'REVOKED').length,
    invalid: licenses.filter((l) => l.status === 'INVALID').length,
    missing: licenses.filter((l) => l.status === 'MISSING').length,
  };

  const attentionCount = (counts.expiringSoon || 0) + (counts.gracePeriod || 0);
  const blockedCount = (counts.expired || 0) + (counts.revoked || 0) + (counts.invalid || 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-text">Licenses &amp; Subscriptions</h1>
          <p className="text-sm text-text-muted mt-0.5">
            Ed25519 signed customer licenses, validity, grace periods, and usage limits.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void loadLicenses()} disabled={loading} className="h-8 whitespace-nowrap self-start sm:self-auto">
          <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      {/* Summary KPIs */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <button
          type="button"
          onClick={() => setStatusFilter('')}
          className={`text-left p-3.5 rounded-xl border transition-colors ${
            statusFilter === '' ? 'bg-surface border-primary' : 'bg-surface border-border hover:bg-surface-subtle'
          }`}
        >
          <div className="text-[11px] font-semibold uppercase text-text-muted">Total Customers</div>
          <div className="text-xl font-bold text-text mt-1">{loading && licenses.length === 0 ? '—' : counts.total}</div>
        </button>
        <button
          type="button"
          onClick={() => setStatusFilter('VALID')}
          className={`text-left p-3.5 rounded-xl border transition-colors ${
            statusFilter === 'VALID' ? 'bg-surface border-primary' : 'bg-surface border-border hover:bg-surface-subtle'
          }`}
        >
          <div className="text-[11px] font-semibold uppercase text-text-muted">Active / Valid</div>
          <div className="text-xl font-bold text-text mt-1">{loading && licenses.length === 0 ? '—' : counts.valid}</div>
        </button>
        <button
          type="button"
          onClick={() => setStatusFilter(counts.gracePeriod > 0 ? 'GRACE_PERIOD' : 'EXPIRING_SOON')}
          className={`text-left p-3.5 rounded-xl border transition-colors ${
            statusFilter === 'EXPIRING_SOON' || statusFilter === 'GRACE_PERIOD'
              ? 'bg-surface border-primary'
              : 'bg-surface border-border hover:bg-surface-subtle'
          }`}
        >
          <div className="text-[11px] font-semibold uppercase text-text-muted">Expiring / Grace</div>
          <div className="text-xl font-bold text-text mt-1">{loading && licenses.length === 0 ? '—' : attentionCount}</div>
        </button>
        <button
          type="button"
          onClick={() => setStatusFilter(counts.revoked > 0 ? 'REVOKED' : 'EXPIRED')}
          className={`text-left p-3.5 rounded-xl border transition-colors ${
            statusFilter === 'EXPIRED' || statusFilter === 'REVOKED' || statusFilter === 'INVALID'
              ? 'bg-surface border-primary'
              : 'bg-surface border-border hover:bg-surface-subtle'
          }`}
        >
          <div className="text-[11px] font-semibold uppercase text-text-muted">Expired / Revoked</div>
          <div className="text-xl font-bold text-text mt-1">{loading && licenses.length === 0 ? '—' : blockedCount}</div>
        </button>
        <button
          type="button"
          onClick={() => setStatusFilter('MISSING')}
          className={`text-left p-3.5 rounded-xl border transition-colors ${
            statusFilter === 'MISSING' ? 'bg-surface border-primary' : 'bg-surface border-border hover:bg-surface-subtle'
          }`}
        >
          <div className="text-[11px] font-semibold uppercase text-text-muted">Missing License</div>
          <div className="text-xl font-bold text-text mt-1">{loading && licenses.length === 0 ? '—' : counts.missing}</div>
        </button>
      </div>

      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
        <div className="relative flex-1 max-w-sm">
          <Search className="w-4 h-4 text-text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by customer name or code..."
            className="w-full h-9 pl-9 pr-3 text-xs bg-surface border border-border rounded-md text-text placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-ring focus:border-brand"
          />
        </div>
        <div className="flex items-center gap-2">
          <div className="relative inline-flex items-center">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter by license status"
              className="h-9 pl-3 pr-8 text-xs font-medium bg-surface border border-border rounded-md text-text cursor-pointer focus:outline-none focus:ring-2 focus:ring-ring focus:border-brand"
            >
              {STATUS_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <ChevronDown className="w-3.5 h-3.5 text-text-muted pointer-events-none absolute right-2.5" aria-hidden="true" />
          </div>
          {(search || statusFilter) && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setSearch('');
                setStatusFilter('');
              }}
            >
              Clear
            </Button>
          )}
        </div>
      </div>

      {error && <ErrorState title="Licenses Error" message={error} onRetry={loadLicenses} />}

      <div className="bg-surface border border-border rounded-xl shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-surface-subtle border-b border-border text-text-muted uppercase font-semibold">
              <tr>
                <th className="px-4 py-3">Customer</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Modules</th>
                <th className="px-4 py-3">Expires At</th>
                <th className="px-4 py-3">Days Left</th>
                <th className="px-4 py-3">Limits</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {paginatedLicenses.length === 0 && !loading ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-text-muted">
                    No customer licenses match your current filter.
                  </td>
                </tr>
              ) : (
                paginatedLicenses.map((l) => {
                  const maxU = l.limits?.maxUsers ?? l.limits?.users;
                  const maxB = l.limits?.maxBeds ?? l.limits?.beds;
                  const maxH = l.limits?.maxHospitals ?? l.limits?.hospitals;
                  const maxBr = l.limits?.maxBranches ?? l.limits?.branches;
                  const actionLabel =
                    l.status === 'MISSING'
                      ? 'Issue License'
                      : l.status === 'REVOKED' || l.status === 'EXPIRED' || l.status === 'INVALID' || l.needsReissue
                      ? 'Re-issue'
                      : 'Renew / Edit';

                  return (
                    <tr key={l.tenantId} className="hover:bg-surface-subtle/50">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-text">{l.organizationName}</div>
                        <div className="font-mono text-[11px] text-text-muted">{l.tenantCode}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge
                            variant={
                              l.status === 'VALID'
                                ? 'stable'
                                : l.status === 'EXPIRING_SOON' || l.status === 'GRACE_PERIOD'
                                ? 'warning'
                                : 'critical'
                            }
                            size="sm"
                          >
                            {l.status}
                          </Badge>
                          {l.needsReissue && (
                            <Badge variant="warning" size="sm">
                              LEGACY SIG
                            </Badge>
                          )}
                        </div>
                        {l.revokedReason && (
                          <div className="text-[11px] text-critical-text mt-1 max-w-xs truncate" title={l.revokedReason}>
                            {l.revokedReason}
                          </div>
                        )}
                        {!l.revokedReason && l.verificationError && l.status === 'INVALID' && (
                          <div className="text-[11px] text-critical-text mt-1">{l.verificationError}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-text-muted">
                        {l.enabledModulesCount ?? l.modules?.length ?? 0} enabled
                      </td>
                      <td className="px-4 py-3">
                        <div>{l.expiresAt ? formatDateIN(l.expiresAt) : '—'}</div>
                        {l.issuedAt && (
                          <div className="text-[11px] text-text-muted">
                            Issued {formatDateIN(l.issuedAt)}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono">
                        {l.status === 'GRACE_PERIOD'
                          ? `${l.graceDaysRemaining ?? 0}d grace`
                          : l.daysRemaining !== null && l.daysRemaining !== undefined
                          ? `${l.daysRemaining}d`
                          : '—'}
                      </td>
                      <td className="px-4 py-3 text-text-muted">
                        {l.limits
                          ? `${maxU ?? '-'} users / ${maxB ?? '-'} beds / ${maxH ?? 1} hosp / ${maxBr ?? '∞'} br`
                          : '—'}
                      </td>
                      <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap">
                        <Button variant="outline" size="sm" onClick={() => openRenewModal(l)}>
                          <KeyRound className="w-3.5 h-3.5 mr-1" />
                          {actionLabel}
                        </Button>
                        {l.status !== 'REVOKED' && l.status !== 'MISSING' && (
                          <Button variant="destructive" size="sm" onClick={() => openRevokeModal(l)}>
                            Revoke
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {filteredLicenses.length > PAGE_SIZE && (
          <div className="flex items-center justify-between px-4 py-3 border-t border-border text-xs text-text-muted">
            <div>
              Showing {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, filteredLicenses.length)} of{' '}
              {filteredLicenses.length}
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                Previous
              </Button>
              <span>
                Page {safePage} of {totalPages}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                Next
              </Button>
            </div>
          </div>
        )}
      </div>

      {activeLic && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-xs p-4">
          <div className="w-full max-w-md bg-surface border border-border rounded-xl p-6 shadow-xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-text">
                  {activeLic.status === 'MISSING'
                    ? 'Issue License'
                    : activeLic.status === 'REVOKED'
                    ? 'Re-issue Revoked License'
                    : 'Renew / Edit License'}
                </h2>
                <p className="text-xs text-text-muted">{activeLic.organizationName}</p>
              </div>
              <Button variant="ghost" size="sm" disabled={saving} onClick={() => setActiveLic(null)}>
                <X className="w-4 h-4" />
              </Button>
            </div>

            {activeLic.status === 'REVOKED' && (
              <div className="p-3 rounded-lg bg-warning-bg border border-warning-border text-xs text-warning-text flex items-start gap-2">
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  Currently revoked{activeLic.revokedReason ? `: ${activeLic.revokedReason}` : '.'} Issuing a new
                  license will restore write access.
                </div>
              </div>
            )}

            {activeLic.needsReissue && (
              <div className="p-3 rounded-lg bg-warning-bg border border-warning-border text-xs text-warning-text">
                This license uses a legacy signature format (v1). Re-issuing will upgrade it to deep canonical Ed25519
                signing (v2).
              </div>
            )}

            {modalError && (
              <div className="p-3 rounded-lg bg-critical-bg border border-critical-border text-xs text-critical-text">
                {modalError}
              </div>
            )}

            <form onSubmit={handleRenew} className="space-y-3">
              <Input
                label="New Expiry Date"
                type="date"
                required
                value={expiresAt}
                onChange={(e) => setExpiresAt(e.target.value)}
              />
              <div className="grid grid-cols-2 gap-3">
                <Input
                  label="Grace Days (0–90)"
                  type="number"
                  min={0}
                  max={90}
                  required
                  value={gracePeriodDays}
                  onChange={(e) => setGracePeriodDays(e.target.value)}
                />
                <Input
                  label="Max Users"
                  type="number"
                  min={1}
                  max={100000}
                  required
                  value={maxUsers}
                  onChange={(e) => setMaxUsers(e.target.value)}
                />
                <Input
                  label="Max Beds"
                  type="number"
                  min={0}
                  max={50000}
                  required
                  value={maxBeds}
                  onChange={(e) => setMaxBeds(e.target.value)}
                />
                <Input
                  label="Max Hospitals"
                  type="number"
                  min={1}
                  max={100}
                  required
                  value={maxHospitals}
                  onChange={(e) => setMaxHospitals(e.target.value)}
                />
                <Input
                  label="Max Branches (incl. main)"
                  type="number"
                  min={1}
                  max={1000}
                  placeholder="Unlimited"
                  value={maxBranches}
                  onChange={(e) => setMaxBranches(e.target.value)}
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" disabled={saving} onClick={() => setActiveLic(null)}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" isLoading={saving}>
                  Sign &amp; Issue License
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {revokeTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-xs p-4">
          <div className="w-full max-w-md bg-surface border border-border rounded-xl p-6 shadow-xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-text">
                Revoke License: {revokeTarget.organizationName}
              </h2>
              <Button variant="ghost" size="sm" disabled={revoking} onClick={() => setRevokeTarget(null)}>
                <X className="w-4 h-4" />
              </Button>
            </div>
            <div className="p-3 rounded-lg bg-critical-bg border border-critical-border text-xs text-critical-text">
              Revoking this license will block write operations for {revokeTarget.organizationName} until a new license is
              issued. Existing limits will be preserved.
            </div>
            {revokeError && (
              <div className="p-3 rounded-lg bg-critical-bg border border-critical-border text-xs text-critical-text">
                {revokeError}
              </div>
            )}
            <form onSubmit={handleConfirmRevoke} className="space-y-3">
              <Input
                label="Revocation Reason *"
                required
                value={revokeReason}
                onChange={(e) => setRevokeReason(e.target.value)}
                placeholder="Enter reason for revoking this license"
              />
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" disabled={revoking} onClick={() => setRevokeTarget(null)}>
                  Cancel
                </Button>
                <Button type="submit" variant="destructive" isLoading={revoking} disabled={!revokeReason.trim()}>
                  Confirm Revoke
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
