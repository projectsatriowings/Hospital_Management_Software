'use client';

import { formatDateTimeIN } from '@/lib/dateFormat';
import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Activity, CheckCircle2, AlertTriangle, RefreshCw, Settings2, PlugZap, Clock, Server } from 'lucide-react';
import { Badge, Button, Dialog, ErrorState, Input, Skeleton } from '@enterprise-hms/ui';
import { settingsApi } from '@/lib/api';

function statusBadge(status: string): { label: string; variant: 'stable' | 'warning' | 'critical' | 'info' | 'neutral' } {
  switch (status) {
    case 'ACTIVE':
      return { label: 'Active (Verified)', variant: 'stable' };
    case 'CONFIGURED':
      return { label: 'Configured (Unchecked)', variant: 'info' };
    case 'ERROR':
      return { label: 'Error', variant: 'critical' };
    case 'DEFERRED':
      return { label: 'Deferred (Roadmap)', variant: 'neutral' };
    case 'LOCAL_FALLBACK':
      return { label: 'Local Disk', variant: 'info' };
    default:
      return { label: 'Not Configured', variant: 'warning' };
  }
}

export default function HospitalIntegrationsPage() {
  const [items, setItems] = useState<any[]>([]);
  const [systemStatus, setSystemStatus] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ ok: boolean; text: string } | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);

  const [editingItem, setEditingItem] = useState<any | null>(null);
  const [formValues, setFormValues] = useState<Record<string, string>>({});
  const [savingConfig, setSavingConfig] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const loadIntegrations = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const [res, statusRes] = await Promise.all([
        settingsApi.getIntegrations(),
        settingsApi.getSystemStatus().catch(() => null),
      ]);
      setItems(Array.isArray(res?.data) ? res.data : []);
      if (statusRes?.data) setSystemStatus(statusRes.data);
    } catch (err: any) {
      setError(err?.message || 'Failed to load integration status.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadIntegrations();
  }, [loadIntegrations]);

  const openConfigure = (item: any) => {
    setEditingItem(item);
    setFormValues({ ...(item.configuredFields || {}) });
    setModalError(null);
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingItem || savingConfig) return;
    try {
      setSavingConfig(true);
      setModalError(null);
      const res = await settingsApi.saveIntegration(editingItem.id, formValues);
      if (res?.data) {
        setItems((prev) => prev.map((it) => (it.id === editingItem.id ? res.data : it)));
      }
      setBanner({ ok: true, text: `${editingItem.name} settings saved securely.` });
      setEditingItem(null);
      void loadIntegrations();
    } catch (err: any) {
      setModalError(err?.message || 'Failed to save integration credentials.');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleTestConnection = async (item: any) => {
    if (testingId) return;
    try {
      setTestingId(item.id);
      setBanner(null);
      const res = await settingsApi.testIntegration(item.id);
      const result = res?.data?.result;
      const updated = res?.data?.integration;
      if (updated) {
        setItems((prev) => prev.map((it) => (it.id === item.id ? updated : it)));
      }
      setBanner({
        ok: result?.status === 'ACTIVE',
        text: `${item.name}: ${result?.message || 'Health check completed.'}`,
      });
    } catch (err: any) {
      setBanner({
        ok: false,
        text: `${item.name} test failed: ${err?.message || 'Unknown error'}`,
      });
    } finally {
      setTestingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-text flex items-center gap-2">
            <Activity className="w-6 h-6 text-brand" />
            External Integrations &amp; Gateways
          </h1>
          <p className="text-sm text-text-muted mt-1">
            Per-tenant encrypted credentials, live connection testing, and verified readiness for Notifications, Payments, ABDM, and PACS/DICOM.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link href="/settings/hospital">
            <Button variant="outline">Hospital Settings</Button>
          </Link>
          <Button variant="secondary" onClick={loadIntegrations} disabled={loading}>
            <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        </div>
      </div>

      {banner && (
        <div
          role="status"
          className={`p-3.5 rounded-xl border text-xs flex items-center justify-between gap-2 ${
            banner.ok
              ? 'bg-stable-bg border-stable-border text-stable-text'
              : 'bg-critical-bg border-critical-border text-critical-text'
          }`}
        >
          <span className="flex items-center gap-2 font-medium">
            {banner.ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertTriangle className="w-4 h-4 shrink-0" />}
            {banner.text}
          </span>
          <button type="button" onClick={() => setBanner(null)} className="underline">
            Dismiss
          </button>
        </div>
      )}

      {systemStatus && (
        <div className="bg-surface border border-border rounded-xl p-4 shadow-xs space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
            <h2 className="text-sm font-bold text-text flex items-center gap-2">
              <Server className="w-4 h-4 text-brand" />
              System Health, Redis, Queue &amp; Uptime
            </h2>
            <div className="flex items-center gap-2 text-[11px] font-mono text-text-muted">
              <span>{systemStatus.build?.displayVersion || 'v1.0.0'}</span>
              <span>•</span>
              <span>Checked {new Date(systemStatus.checkedAt).toLocaleTimeString()}</span>
            </div>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3 text-xs">
            <div className="p-3 rounded-lg border border-border bg-surface-subtle">
              <div className="text-text-muted">PostgreSQL DB</div>
              <div className="mt-1 flex items-center gap-1.5 flex-wrap">
                <Badge variant={systemStatus.database?.operational === 'OPERATIONAL' ? 'stable' : 'critical'} size="sm">
                  {systemStatus.database?.operational || 'UNKNOWN'}
                </Badge>
                <span className="font-mono text-text">{systemStatus.database?.latencyMs ?? 0} ms</span>
              </div>
              {systemStatus.database?.slowQueryAlert && (
                <div className="mt-1 text-[10px] text-critical-text font-medium">
                  Slow queries (15m): {systemStatus.database.slowQueriesLast15m}
                </div>
              )}
            </div>
            <div className="p-3 rounded-lg border border-border bg-surface-subtle">
              <div className="text-text-muted">Redis Cache</div>
              <div className="mt-1">
                <Badge
                  variant={
                    systemStatus.redis?.rawStatus === 'CONNECTED'
                      ? 'stable'
                      : systemStatus.redis?.rawStatus === 'NOT_CONFIGURED'
                        ? 'warning'
                        : 'critical'
                  }
                  size="sm"
                >
                  {systemStatus.redis?.rawStatus || 'UNKNOWN'}
                </Badge>
              </div>
            </div>
            <div className="p-3 rounded-lg border border-border bg-surface-subtle">
              <div className="text-text-muted">Background Queue</div>
              <div className="mt-1 flex items-center gap-1.5 flex-wrap">
                <Badge
                  variant={
                    systemStatus.queue?.status === 'OPERATIONAL'
                      ? 'stable'
                      : systemStatus.queue?.status === 'NOT_CONFIGURED'
                        ? 'warning'
                        : 'critical'
                  }
                  size="sm"
                >
                  {systemStatus.queue?.status || 'UNKNOWN'}
                </Badge>
              </div>
              <div className="mt-1 text-[10px] text-text-muted">{systemStatus.queue?.backend}</div>
            </div>
            <div className="p-3 rounded-lg border border-border bg-surface-subtle">
              <div className="text-text-muted">Host Disk</div>
              <div className="mt-1 flex items-center gap-1.5 flex-wrap">
                <Badge variant={systemStatus.disk?.alert ? 'critical' : 'stable'} size="sm">
                  {systemStatus.disk?.usedPercent !== null && systemStatus.disk?.usedPercent !== undefined
                    ? `${systemStatus.disk.usedPercent}% used`
                    : 'N/A'}
                </Badge>
              </div>
              {systemStatus.disk?.freeMb !== null && systemStatus.disk?.freeMb !== undefined && (
                <div className="mt-1 text-[10px] text-text-muted">{systemStatus.disk.freeMb} MB free</div>
              )}
            </div>
            <div className="p-3 rounded-lg border border-border bg-surface-subtle">
              <div className="text-text-muted">API Uptime &amp; RAM</div>
              <div className="mt-1 font-mono font-semibold text-text">
                {Math.floor((systemStatus.uptime?.uptimeSeconds || 0) / 3600)}h{' '}
                {Math.floor(((systemStatus.uptime?.uptimeSeconds || 0) % 3600) / 60)}m
              </div>
              <div className="mt-1 text-[10px] text-text-muted">
                RSS: {systemStatus.uptime?.memoryRssMb ?? 0} MB
              </div>
            </div>
          </div>
        </div>
      )}

      {error ? (
        <ErrorState title="Integrations Unavailable" message={error} onRetry={loadIntegrations} />
      ) : loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Skeleton height={140} className="w-full" />
          <Skeleton height={140} className="w-full" />
          <Skeleton height={140} className="w-full" />
          <Skeleton height={140} className="w-full" />
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {items.map((item) => {
            const badge = statusBadge(item.status);
            return (
              <div
                key={item.id}
                className="bg-surface border border-border rounded-xl p-5 shadow-sm flex flex-col justify-between gap-3"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-[11px] font-semibold text-text-muted uppercase tracking-wider">
                        {item.category}
                      </p>
                      <h2 className="text-sm font-bold text-text">{item.name}</h2>
                    </div>
                    <Badge variant={badge.variant}>{badge.label}</Badge>
                  </div>

                  {item.endpoint && (
                    <p className="text-xs font-mono text-info-text truncate" title={item.endpoint}>
                      {item.endpoint}
                    </p>
                  )}

                  <p className="text-xs text-text-muted leading-relaxed">{item.notes}</p>

                  {item.status === 'ERROR' && item.lastError && (
                    <p className="text-xs text-critical-text bg-critical-bg border border-critical-border rounded-md px-2.5 py-1.5">
                      {item.lastError}
                    </p>
                  )}
                </div>

                <div className="pt-3 border-t border-border/60 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-text-muted flex items-center gap-1">
                    <Clock className="w-3 h-3" />
                    {item.lastCheckedAt
                      ? `Checked ${formatDateTimeIN(item.lastCheckedAt)}${
                          typeof item.latencyMs === 'number' ? ` (${item.latencyMs}ms)` : ''
                        }`
                      : 'Never health-checked'}
                  </span>

                  <div className="flex items-center gap-2">
                    {item.configurable && (
                      <Button size="sm" variant="outline" onClick={() => openConfigure(item)}>
                        <Settings2 className="w-3.5 h-3.5 mr-1" />
                        Configure
                      </Button>
                    )}
                    {item.testable && (
                      <Button
                        size="sm"
                        variant="secondary"
                        isLoading={testingId === item.id}
                        disabled={
                          testingId !== null ||
                          item.status === 'NOT_CONFIGURED' ||
                          item.status === 'DEFERRED'
                        }
                        title={
                          item.status === 'NOT_CONFIGURED' || item.status === 'DEFERRED'
                            ? 'Configure credentials first to run a health check'
                            : 'Run live connection health check'
                        }
                        onClick={() => void handleTestConnection(item)}
                      >
                        <PlugZap className="w-3.5 h-3.5 mr-1" />
                        Test Connection
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Dialog
        isOpen={Boolean(editingItem)}
        onClose={() => setEditingItem(null)}
        title={editingItem ? `Configure ${editingItem.name}` : 'Configure Integration'}
      >
        {editingItem && (
          <form onSubmit={handleSaveConfig} className="space-y-3">
            {modalError && (
              <div className="p-2.5 rounded-lg bg-critical-bg border border-critical-border text-critical-text text-xs">
                {modalError}
              </div>
            )}
            {(editingItem.fields || []).map((field: any) => (
              <div key={field.key}>
                <Input
                  label={`${field.label}${field.required ? ' *' : ''}`}
                  type={field.secret ? 'password' : 'text'}
                  placeholder={field.placeholder || (field.secret ? 'Enter secret...' : '')}
                  value={formValues[field.key] ?? ''}
                  onChange={(e) =>
                    setFormValues((prev) => ({ ...prev, [field.key]: e.target.value }))
                  }
                  required={Boolean(field.required)}
                />
              </div>
            ))}
            <p className="text-[11px] text-text-muted">
              Credentials are encrypted at rest per organization using AES-256-GCM. Masked values (`••••`) remain unchanged unless replaced.
            </p>
            <div className="flex justify-end gap-2 pt-3 border-t border-border">
              <Button
                type="button"
                variant="outline"
                disabled={savingConfig}
                onClick={() => setEditingItem(null)}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary" isLoading={savingConfig}>
                Save Credentials
              </Button>
            </div>
          </form>
        )}
      </Dialog>
    </div>
  );
}
