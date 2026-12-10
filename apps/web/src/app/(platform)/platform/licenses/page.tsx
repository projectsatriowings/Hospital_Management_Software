'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { KeyRound, RefreshCw, X } from 'lucide-react';
import { Button, Badge, Input, ErrorState } from '@enterprise-hms/ui';
import { platformAdminApi } from '@/lib/api';

export default function PlatformLicensesPage() {
  const [licenses, setLicenses] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeLic, setActiveLic] = useState<any>(null);
  const [expiresAt, setExpiresAt] = useState('');
  const [gracePeriodDays, setGracePeriodDays] = useState('14');
  const [maxUsers, setMaxUsers] = useState('100');
  const [maxBeds, setMaxBeds] = useState('200');
  const [saving, setSaving] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<any>(null);
  const [revokeReason, setRevokeReason] = useState('License revoked by Platform Admin');
  const [revoking, setRevoking] = useState(false);

  const loadLicenses = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await platformAdminApi.getLicenses();
      setLicenses(res.data || []);
    } catch (err: any) {
      setError(err.message || 'Failed to load licenses');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadLicenses();
  }, [loadLicenses]);

  const handleRenew = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeLic) return;
    try {
      setSaving(true);
      await platformAdminApi.updateCustomerLicense(activeLic.tenantId, {
        expiresAt,
        gracePeriodDays: Number(gracePeriodDays) || 14,
        maxUsers: maxUsers.trim() !== '' ? Number(maxUsers) : 100,
        maxBeds: maxBeds.trim() !== '' ? Number(maxBeds) : 0,
      });
      setActiveLic(null);
      await loadLicenses();
    } catch (err: any) {
      setError(err.message || 'License update failed');
    } finally {
      setSaving(false);
    }
  };

  const openRevokeModal = (lic: any) => {
    setRevokeTarget(lic);
    setRevokeReason('License revoked by Platform Admin');
  };

  const handleConfirmRevoke = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!revokeTarget) return;
    try {
      setRevoking(true);
      await platformAdminApi.updateCustomerLicense(revokeTarget.tenantId, {
        expiresAt: revokeTarget.expiresAt || new Date().toISOString(),
        revoke: true,
        revokeReason: revokeReason.trim() || 'License revoked by Platform Admin',
      });
      setRevokeTarget(null);
      await loadLicenses();
    } catch (err: any) {
      setError(err.message || 'Failed to revoke license');
    } finally {
      setRevoking(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-text">Licenses &amp; Subscriptions</h1>
          <p className="text-sm text-text-muted mt-0.5">
            Ed25519 signed customer licenses, validity, grace periods, and usage limits.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={loadLicenses} disabled={loading}>
          <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      {error && <ErrorState title="Licenses Error" message={error} onRetry={loadLicenses} />}

      <div className="bg-surface border border-border rounded-xl shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-surface-subtle border-b border-border text-text-muted uppercase font-semibold">
            <tr>
              <th className="px-4 py-3">Customer</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Expires At</th>
              <th className="px-4 py-3">Days Left</th>
              <th className="px-4 py-3">Limits</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {licenses.map((l) => (
              <tr key={l.tenantId} className="hover:bg-surface-subtle/50">
                <td className="px-4 py-3">
                  <div className="font-semibold text-text">{l.organizationName}</div>
                  <div className="font-mono text-[11px] text-text-muted">{l.tenantCode}</div>
                </td>
                <td className="px-4 py-3">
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
                </td>
                <td className="px-4 py-3">
                  {l.expiresAt ? new Date(l.expiresAt).toLocaleDateString() : '—'}
                </td>
                <td className="px-4 py-3 font-mono">
                  {l.daysRemaining !== null ? `${l.daysRemaining}d` : '—'}
                </td>
                <td className="px-4 py-3 text-text-muted">
                  {l.limits ? `${l.limits.maxUsers ?? '-'} users / ${l.limits.maxBeds ?? '-'} beds` : '—'}
                </td>
                <td className="px-4 py-3 text-right space-x-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setActiveLic(l);
                      setExpiresAt(
                        l.expiresAt
                          ? new Date(l.expiresAt).toISOString().slice(0, 10)
                          : new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10)
                      );
                      setGracePeriodDays(String(l.gracePeriodDays ?? 14));
                      setMaxUsers(String(l.limits?.maxUsers ?? 100));
                      setMaxBeds(String(l.limits?.maxBeds ?? 200));
                    }}
                  >
                    <KeyRound className="w-3.5 h-3.5 mr-1" />
                    Renew / Edit
                  </Button>
                  {l.status !== 'REVOKED' && l.status !== 'MISSING' && (
                    <Button variant="destructive" size="sm" onClick={() => openRevokeModal(l)}>
                      Revoke
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      </div>

      {activeLic && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-xs p-4">
          <div className="w-full max-w-md bg-surface border border-border rounded-xl p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold">Renew License: {activeLic.organizationName}</h2>
              <Button variant="ghost" size="sm" onClick={() => setActiveLic(null)}>
                <X className="w-4 h-4" />
              </Button>
            </div>
            <form onSubmit={handleRenew} className="space-y-3">
              <Input label="New Expiry Date *" type="date" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} />
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <Input label="Grace Days" type="number" value={gracePeriodDays} onChange={(e) => setGracePeriodDays(e.target.value)} />
                <Input label="Max Users" type="number" value={maxUsers} onChange={(e) => setMaxUsers(e.target.value)} />
                <Input label="Max Beds" type="number" value={maxBeds} onChange={(e) => setMaxBeds(e.target.value)} />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setActiveLic(null)}>Cancel</Button>
                <Button type="submit" variant="primary" isLoading={saving}>Sign &amp; Issue License</Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {revokeTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-xs p-4">
          <div className="w-full max-w-md bg-surface border border-border rounded-xl p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-text">
                Revoke License: {revokeTarget.organizationName}
              </h2>
              <Button variant="ghost" size="sm" disabled={revoking} onClick={() => setRevokeTarget(null)}>
                <X className="w-4 h-4" />
              </Button>
            </div>
            <div className="p-3 rounded-lg bg-critical-bg border border-critical-border text-xs text-critical-text">
              Revoking this license will block write operations for {revokeTarget.organizationName} until a new license is issued.
            </div>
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
