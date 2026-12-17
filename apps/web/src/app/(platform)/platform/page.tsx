'use client';

import React, { useEffect, useState, useCallback, useRef } from 'react';
import Link from 'next/link';
import {
  Building2,
  Stethoscope,
  CheckCircle2,
  PauseCircle,
  GitBranch,
  Boxes,
  AlertTriangle,
  RefreshCw,
  PlusCircle,
  ArrowRight,
  Activity,
  Users,
  Server,
  Clock,
} from 'lucide-react';
import { Button, Badge, Skeleton, ErrorState } from '@enterprise-hms/ui';
import { platformAdminApi } from '@/lib/api';
import { BUILD_INFO } from '@/lib/buildInfo';
import { formatDateTimeIN, formatTimeIN } from '@/lib/dateFormat';

export default function PlatformOverviewPage() {
  const [data, setData] = useState<any>(null);
  const [health, setHealth] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [orgTypeFilter, setOrgTypeFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [showAllModules, setShowAllModules] = useState(false);
  const requestSeqRef = useRef(0);

  const loadOverview = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    try {
      setLoading(true);
      setError(null);
      const [overviewRes, healthRes] = await Promise.all([
        platformAdminApi.getOverview({
          organizationType: orgTypeFilter,
          status: statusFilter,
        }),
        platformAdminApi.getHealth().catch(async () => {
          try {
            const apiBase = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1').replace(/\/$/, '');
            const r = await fetch(`${apiBase}/health`, { credentials: 'include', cache: 'no-store' });
            if (!r.ok) return null;
            const h = await r.json();
            return {
              data: {
                status: h.status,
                build: {
                  version: h.version,
                  commit: h.commit,
                  buildDate: h.buildDate,
                  displayVersion: h.displayVersion,
                },
                uptime: { uptimeSeconds: h.uptimeSeconds ?? 0, memoryRssMb: h.memory?.rssMb ?? 0 },
                database: {
                  status: h.database === 'connected' ? 'OPERATIONAL' : 'UNAVAILABLE',
                  operational: h.database === 'connected' ? 'OPERATIONAL' : 'UNAVAILABLE',
                  connected: h.database === 'connected',
                },
                redis: {
                  configured: h.redis !== 'not_configured',
                  status: h.redis,
                  rawStatus: String(h.redis || 'NOT_CONFIGURED').toUpperCase(),
                },
                queue: {
                  status: h.queue === 'bullmq_redis' ? 'OPERATIONAL' : 'INLINE_FALLBACK',
                },
                disk: h.disk,
                storage: { provider: 'LOCAL' },
              },
            };
          } catch {
            return null;
          }
        }),
      ]);
      if (seq !== requestSeqRef.current) return;
      setData(overviewRes.data);
      if (healthRes?.data) setHealth(healthRes.data);
    } catch (err: any) {
      setError(err.message || 'Failed to load platform overview');
    } finally {
      setLoading(false);
    }
  }, [orgTypeFilter, statusFilter]);

  useEffect(() => {
    loadOverview();
    const interval = setInterval(() => document.visibilityState === 'visible' && loadOverview(), 30000);
    return () => clearInterval(interval);
  }, [loadOverview]);

  if (loading && !data) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {[1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
            <Skeleton key={i} className="h-24 rounded-xl" />
          ))}
        </div>
      </div>
    );
  }

  if (error) {
    return <ErrorState title="Platform Overview Error" message={error} onRetry={loadOverview} />;
  }

  const kpis = [
    { label: 'Total Organizations', value: data?.totalCustomers ?? 0, icon: Building2, tone: 'text-brand' },
    { label: 'Hospitals', value: data?.totalHospitals ?? 0, icon: Building2, tone: 'text-brand' },
    { label: 'Clinics', value: data?.totalClinics ?? 0, icon: Stethoscope, tone: 'text-info' },
    { label: 'Diagnostic Centres', value: data?.totalDiagnosticCentres ?? 0, icon: Activity, tone: 'text-info' },
    { label: 'Active Customers', value: data?.activeCustomers ?? 0, icon: CheckCircle2, tone: 'text-stable' },
    { label: 'Suspended Customers', value: data?.suspendedCustomers ?? 0, icon: PauseCircle, tone: 'text-critical' },
    { label: 'Total Branches', value: data?.totalBranches ?? 0, icon: GitBranch, tone: 'text-text' },
    { label: 'Registered Users', value: data?.totalRegisteredUsers ?? 0, icon: Users, tone: 'text-text' },
    { label: 'Active Users', value: data?.activeUsers ?? 0, icon: Users, tone: 'text-stable' },
    { label: 'Catalog Modules', value: data?.totalCatalogModules ?? 0, icon: Boxes, tone: 'text-brand' },
    { label: 'Enabled Entitlements', value: data?.enabledModulesAcrossCustomers ?? 0, icon: Boxes, tone: 'text-brand' },
    { label: 'Licenses Expiring Soon', value: data?.licensesExpiringSoon ?? 0, icon: AlertTriangle, tone: 'text-warning' },
  ];

  const moduleAdoption: Array<{ moduleId: string; name: string; enabledCount: number }> =
    data?.moduleAdoption || [];

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-text">Platform Overview</h1>
          <p className="text-sm text-text-muted mt-0.5 flex items-center gap-2">
            <span>Live database metrics across all Atriowings customer organizations.</span>
            {data?.lastUpdated && (
              <span className="inline-flex items-center gap-1 font-mono text-xs text-text-muted">
                <Clock className="w-3.5 h-3.5" /> Updated {formatTimeIN(data.lastUpdated)}
              </span>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={orgTypeFilter}
            onChange={(e) => setOrgTypeFilter(e.target.value)}
            aria-label="Filter by organization type"
            className="px-2.5 py-1.5 border border-border rounded-lg text-xs bg-surface text-text"
          >
            <option value="ALL">All Org Types</option>
            <option value="HOSPITAL">Hospitals</option>
            <option value="CLINIC">Clinics</option>
            <option value="DIAGNOSTIC_CENTRE">Diagnostic Centres</option>
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter by status"
            className="px-2.5 py-1.5 border border-border rounded-lg text-xs bg-surface text-text"
          >
            <option value="ALL">All Statuses</option>
            <option value="ACTIVE">Active</option>
            <option value="SUSPENDED">Suspended</option>
            <option value="INACTIVE">Inactive</option>
          </select>

          <Button variant="outline" size="sm" onClick={loadOverview} disabled={loading}>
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

      {/* KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
        {kpis.map((k) => {
          const Icon = k.icon;
          return (
            <div key={k.label} className="bg-surface border border-border rounded-xl p-4 shadow-xs">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-text-muted">{k.label}</span>
                <Icon className={`w-4 h-4 ${k.tone}`} />
              </div>
              <div className="text-2xl font-bold text-text mt-2 tabular-nums">{k.value}</div>
            </div>
          );
        })}
      </div>

      {/* Platform Health & Module Adoption */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-surface border border-border rounded-xl shadow-xs overflow-hidden">
          <div className="p-4 border-b border-border flex items-center justify-between">
            <h2 className="text-sm font-bold text-text flex items-center gap-2">
              <Server className="w-4 h-4 text-brand" />
              Platform Health &amp; Infrastructure
            </h2>
            {health?.checkedAt && (
              <span className="text-[11px] font-mono text-text-muted">
                {formatTimeIN(health.checkedAt)}
              </span>
            )}
          </div>
          <div className="p-4 grid grid-cols-2 gap-3 text-xs">
            <div className="col-span-2 p-3 rounded-lg border border-border bg-surface-subtle flex flex-wrap items-center justify-between gap-2" data-testid="platform-build-version">
              <div>
                <div className="text-text-muted">Active Release &amp; Build</div>
                <div className="mt-0.5 font-mono font-semibold text-text">
                  {health?.build?.displayVersion || BUILD_INFO.displayVersion}
                </div>
              </div>
              <div className="text-right">
                <div className="text-text-muted">Deployed (IST)</div>
                <div className="mt-0.5 font-mono text-text">
                  {health?.build?.buildDate
                    ? formatDateTimeIN(health.build.buildDate)
                    : BUILD_INFO.formattedBuildDate || '—'}
                </div>
              </div>
            </div>
            <div className="p-3 rounded-lg border border-border bg-surface-subtle">
              <div className="text-text-muted">PostgreSQL Database</div>
              <div className="mt-1 flex items-center gap-2">
                {(() => {
                  const dbStatus = String(health?.database?.operational || health?.database?.status || '').toUpperCase();
                  const isOk = dbStatus === 'OPERATIONAL' || dbStatus === 'CONNECTED' || health?.database?.connected === true;
                  const label = isOk ? 'OPERATIONAL' : health ? dbStatus || 'UNAVAILABLE' : 'PROBE_UNAVAILABLE';
                  return (
                    <Badge variant={isOk ? 'stable' : 'critical'} size="sm">
                      {label}
                    </Badge>
                  );
                })()}
                {typeof health?.database?.latencyMs === 'number' && (
                  <span className="font-mono text-text">{health.database.latencyMs} ms</span>
                )}
              </div>
            </div>
            <div className="p-3 rounded-lg border border-border bg-surface-subtle">
              <div className="text-text-muted">Queue / Cache / Storage</div>
              <div className="mt-1 flex items-center gap-1.5 flex-wrap font-semibold text-text">
                {(() => {
                  const rRaw = String(health?.redis?.rawStatus || health?.redis?.status || '').toUpperCase();
                  const badgeVariant =
                    rRaw === 'CONNECTED'
                      ? 'stable'
                      : rRaw === 'NOT_CONFIGURED'
                      ? 'info'
                      : 'warning';
                  const badgeLabel =
                    rRaw === 'CONNECTED'
                      ? 'Redis Connected'
                      : rRaw === 'NOT_CONFIGURED'
                      ? 'In-Memory Cache (No Redis)'
                      : health
                      ? 'Redis Unavailable'
                      : 'Health Probe Unavailable';
                  const qStatus = String(health?.queue?.status || '').toUpperCase();
                  const qLabel =
                    qStatus === 'OPERATIONAL'
                      ? 'BullMQ Redis'
                      : qStatus === 'INLINE_FALLBACK'
                      ? 'Inline Queue Fallback'
                      : qStatus || 'UNKNOWN';
                  return (
                    <>
                      <Badge variant={badgeVariant} size="sm">
                        {badgeLabel}
                      </Badge>
                      <span className="text-xs font-normal text-text-muted">
                        Queue: {qLabel} · {health?.storage?.provider || 'LOCAL'}
                      </span>
                    </>
                  );
                })()}
              </div>
            </div>
            <div className="p-3 rounded-lg border border-border bg-surface-subtle">
              <div className="text-text-muted">Host Disk &amp; Uptime</div>
              <div className="mt-1 flex items-center gap-2 flex-wrap">
                <Badge variant={health?.disk?.alert ? 'critical' : 'stable'} size="sm">
                  {health?.disk?.usedPercent !== null && health?.disk?.usedPercent !== undefined
                    ? `Disk ${health.disk.usedPercent}%`
                    : 'Disk N/A'}
                </Badge>
                <span className="font-mono text-text">
                  Up {Math.floor((health?.uptime?.uptimeSeconds || 0) / 3600)}h{' '}
                  {Math.floor(((health?.uptime?.uptimeSeconds || 0) % 3600) / 60)}m · {health?.uptime?.memoryRssMb ?? 0} MB
                </span>
              </div>
            </div>
            <div className="p-3 rounded-lg border border-border bg-surface-subtle">
              <div className="text-text-muted">Slow Queries (15m)</div>
              <div className="mt-1 flex items-center gap-2">
                <span className="font-mono font-bold text-base text-text">
                  {health?.database?.slowQueriesLast15m ?? 0}
                </span>
                {health?.database?.slowQueryAlert && (
                  <Badge variant="critical" size="sm">ALERT</Badge>
                )}
              </div>
            </div>
            <div className="p-3 rounded-lg border border-border bg-surface-subtle">
              <div className="text-text-muted">Failed Scheduled Reports (24h)</div>
              <div className="mt-1 font-mono font-bold text-base text-text">
                {health?.failedScheduledReports24h ?? 0}
              </div>
            </div>
            <div className="p-3 rounded-lg border border-border bg-surface-subtle">
              <div className="text-text-muted">Failed Integrations (24h)</div>
              <div className="mt-1 font-mono font-bold text-base text-text">
                {health?.failedIntegrations24h ?? 0}
              </div>
            </div>
          </div>
        </div>

        <div className="bg-surface border border-border rounded-xl shadow-xs overflow-hidden flex flex-col">
          <div className="p-4 border-b border-border flex items-center justify-between">
            <h2 className="text-sm font-bold text-text flex items-center gap-2">
              <Boxes className="w-4 h-4 text-brand" />
              Module Adoption Across Organizations
            </h2>
            <Link href="/platform/modules" className="text-xs text-brand hover:underline flex items-center gap-1">
              Manage Modules <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
          <div className="p-4 flex-1 flex flex-col justify-between">
            {moduleAdoption.length === 0 ? (
              <div className="text-xs text-text-muted py-6 text-center">No module entitlements recorded.</div>
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3">
                  {(showAllModules ? moduleAdoption : moduleAdoption.slice(0, 8)).map((m) => {
                    const totalOrgs = Math.max(data?.totalCustomers || 0, moduleAdoption[0]?.enabledCount || 1);
                    const pct = Math.min(100, Math.round((m.enabledCount / totalOrgs) * 100));
                    const displayName =
                      m.name === m.moduleId
                        ? m.name.charAt(0).toUpperCase() + m.name.slice(1).replace(/[-_]/g, ' ')
                        : m.name;
                    return (
                      <div key={m.moduleId} className="space-y-1">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-medium text-text truncate" title={displayName}>
                            {displayName}
                          </span>
                          <span className="font-mono text-[11px] font-semibold text-text-muted tabular-nums shrink-0">
                            {m.enabledCount}
                          </span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-surface-subtle overflow-hidden">
                          <div
                            className="h-full rounded-full bg-brand transition-all duration-300"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
                {moduleAdoption.length > 8 && (
                  <div className="mt-3 pt-2.5 border-t border-border/60 flex items-center justify-between text-xs">
                    <span className="text-text-muted">
                      Showing {showAllModules ? moduleAdoption.length : 8} of {moduleAdoption.length} active modules
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowAllModules((prev) => !prev)}
                      className="text-brand font-medium hover:underline cursor-pointer"
                    >
                      {showAllModules ? 'Show top 8' : `Show all (${moduleAdoption.length})`}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Recently Onboarded Customers */}
        <div className="bg-surface border border-border rounded-xl shadow-xs overflow-hidden">
          <div className="p-4 border-b border-border flex items-center justify-between">
            <h2 className="text-sm font-bold text-text">Recently Onboarded Customers</h2>
            <Link href="/platform/hospitals" className="text-xs text-brand hover:underline flex items-center gap-1">
              View all <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
          <div className="divide-y divide-border">
            {(data?.recentlyOnboarded || []).length === 0 ? (
              <div className="p-6 text-center text-xs text-text-muted">No customer organizations yet.</div>
            ) : (
              data.recentlyOnboarded.map((c: any) => (
                <div key={c.tenantId} className="p-4 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-semibold text-sm text-text truncate">{c.hospitalName}</div>
                    <div className="text-xs text-text-muted truncate">
                      {c.code} &middot; {c.organizationType} &middot; {c.enabledModulesCount} modules
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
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
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Recent Platform Activity */}
        <div className="bg-surface border border-border rounded-xl shadow-xs overflow-hidden">
          <div className="p-4 border-b border-border flex items-center justify-between">
            <h2 className="text-sm font-bold text-text flex items-center gap-2">
              <Activity className="w-4 h-4 text-brand" />
              Recent Platform Activity
            </h2>
            <Link href="/platform/activity" className="text-xs text-brand hover:underline flex items-center gap-1">
              Full log <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
          <div className="divide-y divide-border">
            {(data?.recentActivity || []).length === 0 ? (
              <div className="p-6 text-center text-xs text-text-muted">No platform audit logs yet.</div>
            ) : (
              data.recentActivity.map((log: any) => (
                <div key={log.id} className="p-3.5 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <div className="font-semibold text-text truncate">{log.action.replace(/_/g, ' ')}</div>
                    <div className="text-text-muted truncate">
                      {log.after?.organizationName || log.after?.email || log.after?.tenantCode || log.entity}
                    </div>
                  </div>
                  <div className="text-text-muted shrink-0 font-mono">
                    {formatDateTimeIN(log.createdAt)}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
