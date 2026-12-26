'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Users,
  Building2,
  Layers,
  ShieldCheck,
  Activity,
  Calendar,
  ArrowRight,
  RefreshCw,
  AlertTriangle,
  Wallet,
  Package,
  UserCheck,
  Clock,
  ChevronDown,
} from 'lucide-react';
import { Button, Badge, DateInput, NumberCounter, Skeleton, ErrorState } from '@enterprise-hms/ui';
import { analyticsApi, authApi, branchesApi, departmentsApi, settingsApi } from '@/lib/api';
import { formatTimeIN, formatDateIN, formatDateTimeIN } from '@/lib/dateFormat';
import QuickActions from '@/components/QuickActions';
import MyDayDashboard from '@/components/MyDayDashboard';

const OVERVIEW_ROLES = ['Hospital Admin', 'Super Admin', 'System Administrator'];
const DOCTOR_ADMIN_VIEW_KEY = 'hms_doctor_admin_dashboard';

/**
 * Admins (and anyone with analytics access) get the hospital-wide overview.
 * Every other login (doctor, nurse, reception, pharmacy, lab, billing) gets its own work dashboard.
 */
export default function DashboardPage() {
  const router = useRouter();
  const [view, setView] = useState<'loading' | 'both' | 'overview' | 'my-day'>('loading');
  const [userName, setUserName] = useState<string | undefined>();
  const [isAdminUser, setIsAdminUser] = useState<boolean>(false);
  const [defaultBranchId, setDefaultBranchId] = useState<string>('all');
  // A clinic's doctor can also be its admin: show their patients and clinic overview together by default
  const [isDoctorAdmin, setIsDoctorAdmin] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const decide = (
      roles: string[],
      permissions: string[],
      userBranchId?: string,
      isPlatformTenant?: boolean
    ) => {
      if (isPlatformTenant) {
        if (!cancelled) router.replace('/platform');
        return;
      }
      const admin =
        roles.some((r) => OVERVIEW_ROLES.includes(r)) ||
        permissions.includes('*');
      const overview = admin || permissions.includes('analytics.view');
      const storedBranch =
        typeof window !== 'undefined' ? localStorage.getItem('hms_selected_branch_id') || '' : '';
      if (!cancelled) {
        setIsAdminUser(admin);
        setDefaultBranchId(admin ? 'all' : userBranchId || storedBranch || '');
        const doctorAdmin = admin && roles.includes('Doctor');
        setIsDoctorAdmin(doctorAdmin);
        if (doctorAdmin) {
          const saved =
            typeof window !== 'undefined' ? localStorage.getItem(DOCTOR_ADMIN_VIEW_KEY) : null;
          setView(saved === 'overview' || saved === 'my-day' || saved === 'both' ? saved : 'both');
        } else {
          setView(overview ? 'overview' : 'my-day');
        }
      }
    };

    // Mount dashboard view immediately from cached session while validating in background
    try {
      const raw = localStorage.getItem('hms_user');
      if (raw) {
        const u = JSON.parse(raw);
        if (u?.firstName) setUserName(u.firstName);
        if (Array.isArray(u?.roles) || Array.isArray(u?.permissions)) {
          decide(u.roles || [], u.permissions || [], u.branchId, Boolean(u.isPlatformTenant));
        }
      }
    } catch {}

    authApi
      .getMe()
      .then((res: any) => {
        const d = res?.data || {};
        setUserName(d.firstName || d.user?.firstName);
        decide(
          Array.isArray(d.roles) ? d.roles : [],
          Array.isArray(d.permissions) ? d.permissions : [],
          d.branchId || d.user?.branchId,
          Boolean(d.isPlatformTenant)
        );
      })
      .catch(() => {
        try {
          const u = JSON.parse(localStorage.getItem('hms_user') || '{}');
          decide(u.roles || [], u.permissions || [], u.branchId, Boolean(u.isPlatformTenant));
        } catch {
          decide([], []);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [router]);

  if (view === 'loading') {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-40" />
      </div>
    );
  }
  const dashboard =
    view === 'overview' ? (
      <HospitalOverviewDashboard isAdminProp={isAdminUser} initialBranchId={defaultBranchId} />
    ) : (
      <MyDayDashboard userName={userName} showAdminTasks={!isDoctorAdmin} />
    );
  if (!isDoctorAdmin) return dashboard;

  const switchView = (next: 'both' | 'overview' | 'my-day') => {
    localStorage.setItem(DOCTOR_ADMIN_VIEW_KEY, next);
    setView(next);
  };
  return (
    <div className="space-y-6">
      <div role="group" aria-label="Dashboard view" className="inline-flex rounded-lg border border-border bg-surface p-1">
        {(
          [
            ['both', 'Combined'],
            ['my-day', 'My patients'],
            ['overview', 'Clinic overview'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={view === id}
            onClick={() => switchView(id)}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
              view === id ? 'bg-brand text-brand-foreground' : 'text-text-muted hover:text-text'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {view === 'both' ? (
        <div className="space-y-8">
          <MyDayDashboard userName={userName} showAdminTasks={false} />
          <div className="border-t border-border pt-6">
            <HospitalOverviewDashboard isAdminProp={isAdminUser} initialBranchId={defaultBranchId} />
          </div>
        </div>
      ) : (
        dashboard
      )}
    </div>
  );
}

function toIstDateStr(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

function getRangeBounds(preset: 'today' | '7d' | '30d'): { from: string; to: string } {
  const now = new Date();
  const to = toIstDateStr(now);
  const start = new Date(now);
  if (preset === '7d') {
    start.setUTCDate(start.getUTCDate() - 6);
  } else if (preset === '30d') {
    start.setUTCDate(start.getUTCDate() - 29);
  }
  return { from: toIstDateStr(start), to };
}

function HospitalOverviewDashboard({
  isAdminProp,
  initialBranchId,
}: {
  isAdminProp: boolean;
  initialBranchId: string;
}) {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editionName, setEditionName] = useState<string>('');
  const [tenantName, setTenantName] = useState<string>('');
  const [isPlatformTenant, setIsPlatformTenant] = useState(false);
  const [enabledModules, setEnabledModules] = useState<string[] | null>(null);
  const [catalogModules, setCatalogModules] = useState<
    Array<{ id: string; name: string; status: string; statusReason?: string; enabledForTenant?: boolean }>
  >([]);
  const [permissions, setPermissions] = useState<string[]>([]);
  const [roles, setRoles] = useState<string[]>([]);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);

  // Filters
  const [datePreset, setDatePreset] = useState<'today' | '7d' | '30d' | 'custom'>('today');
  const [customFrom, setCustomFrom] = useState<string>('');
  const [customTo, setCustomTo] = useState<string>('');
  const [branchId, setBranchId] = useState<string>(initialBranchId || (isAdminProp ? 'all' : ''));
  const [departmentId, setDepartmentId] = useState<string>('all');
  const [branches, setBranches] = useState<Array<{ id: string; name: string }>>([]);
  const [departments, setDepartments] = useState<Array<{ id: string; name: string }>>([]);

  // Live DB-backed payload
  const [data, setData] = useState<any>(null);
  const [readiness, setReadiness] = useState<{ items: any[]; completed: number; total: number; allReady: boolean } | null>(null);
  const [seedingMasters, setSeedingMasters] = useState(false);
  const requestSeqRef = useRef(0);
  // Profile, modules and branch list are loaded once; the timer only refreshes live numbers.
  const metaLoadedRef = useRef(false);

  useEffect(() => {
    try {
      const rawModules = localStorage.getItem('hms_enabled_modules');
      if (rawModules) {
        const parsedModules = JSON.parse(rawModules);
        if (Array.isArray(parsedModules)) setEnabledModules(parsedModules);
      }
    } catch { }
  }, []);

  const loadData = useCallback(
    async (isManual = false) => {
      if (datePreset === 'custom') {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(customFrom) || !/^\d{4}-\d{2}-\d{2}$/.test(customTo)) {
          setLoading(false);
          setRefreshing(false);
          return;
        }
        if (customFrom > customTo) {
          setError('Custom start date cannot be after end date.');
          setLoading(false);
          setRefreshing(false);
          return;
        }
      }
      const seq = ++requestSeqRef.current;
      if (isManual) setRefreshing(true);
      setError(null);
      try {
        const bounds =
          datePreset === 'custom' && customFrom && customTo
            ? { from: customFrom, to: customTo }
            : getRangeBounds(datePreset === 'custom' ? 'today' : datePreset);
        const { from, to } = bounds;
        const needMeta = isManual || !metaLoadedRef.current;
        const effectiveBranchParam = !isAdminProp && branchId === 'all' ? undefined : branchId || undefined;
        const [dashRes, capRes, meRes, branchesRes, deptsRes, readyRes] = await Promise.all([
          analyticsApi.getDashboard({ from, to, branchId: effectiveBranchParam, departmentId }),
          needMeta ? authApi.getCapabilities().catch(() => null) : Promise.resolve(null),
          needMeta ? authApi.getMe().catch(() => null) : Promise.resolve(null),
          needMeta ? branchesApi.getAllowedBranches().catch(() => ({ data: [] })) : Promise.resolve(null),
          departmentsApi
            .getDepartments({ branchId: effectiveBranchParam && effectiveBranchParam !== 'all' ? effectiveBranchParam : undefined })
            .catch(() => ({ data: [] })),
          isAdminProp && needMeta ? settingsApi.getSetupReadiness().catch(() => null) : Promise.resolve(null),
        ]);

        if (seq !== requestSeqRef.current) return;
        if (needMeta) metaLoadedRef.current = true;

        if (capRes?.data) {
          if (capRes.data.editionName) setEditionName(capRes.data.editionName);
          if (Array.isArray(capRes.data.enabledModules)) {
            setEnabledModules(capRes.data.enabledModules);
            localStorage.setItem('hms_enabled_modules', JSON.stringify(capRes.data.enabledModules));
          }
          if (Array.isArray(capRes.data.catalogModules)) {
            setCatalogModules(capRes.data.catalogModules);
          }
          if (typeof capRes.data.isPlatformTenant === 'boolean') {
            setIsPlatformTenant(capRes.data.isPlatformTenant);
          }
        }
        if (meRes?.data) {
          if (meRes.data.tenantName) setTenantName(meRes.data.tenantName);
          if (Array.isArray(meRes.data.permissions)) setPermissions(meRes.data.permissions);
          if (Array.isArray(meRes.data.roles)) setRoles(meRes.data.roles);
          if (typeof meRes.data.isPlatformTenant === 'boolean') {
            setIsPlatformTenant(meRes.data.isPlatformTenant);
          }
        }
        if (Array.isArray(branchesRes?.data)) {
          setBranches(branchesRes.data);
          if (!isAdminProp && (!branchId || branchId === 'all') && branchesRes.data.length > 0) {
            setBranchId(branchesRes.data[0].id);
          }
        }
        if (Array.isArray(deptsRes?.data)) setDepartments(deptsRes.data);

        if (dashRes?.data) {
          setData(dashRes.data);
          if (Array.isArray(dashRes.data.enabledModules)) {
            setEnabledModules(dashRes.data.enabledModules);
            localStorage.setItem('hms_enabled_modules', JSON.stringify(dashRes.data.enabledModules));
          }
          setLastUpdated(dashRes.data.lastUpdated || new Date().toISOString());
        }
        if (readyRes?.data) {
          setReadiness(readyRes.data);
        }
      } catch (err: any) {
        setError(err?.message || 'Failed to load hospital dashboard metrics');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [datePreset, customFrom, customTo, branchId, departmentId, isAdminProp]
  );

  useEffect(() => {
    loadData();
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') loadData(false);
    }, 60000);
    return () => clearInterval(interval);
  }, [loadData]);

  const isAdminUser =
    roles.includes('System Administrator') ||
    roles.includes('Super Admin') ||
    roles.includes('Hospital Admin') ||
    permissions.includes('*');

  const canViewAppointments =
    Boolean(enabledModules?.includes('scheduling')) &&
    (isAdminUser || permissions.includes('scheduling.appointments.read') || permissions.includes('scheduling.appointments.create'));

  const canRegisterPatient =
    Boolean(enabledModules?.includes('patients')) &&
    (isAdminUser || permissions.includes('patients.create') || permissions.includes('patients.read'));

  const ho = data?.hospitalOverview;
  const po = data?.patientOverview;
  const co = data?.clinicalOperations;
  const fo = data?.financialOverview;
  const io = data?.inventoryOverview;
  const hro = data?.hrOverview;
  const pendingActions = data?.pendingActions || [];
  const departmentComparison: any[] = data?.departmentComparison || [];
  const warnings: string[] = data?.warnings || [];
  const hourlyDistribution: number[] = data?.hourlyDistribution || [];
  const recentAudit: any[] = data?.recentAudit || [];

  const hasModule = (m: string) => Boolean(enabledModules?.includes(m));

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <h1 className="text-xl font-bold text-text tracking-tight">
              {ho?.hospitalName || tenantName || 'Hospital Overview'}
            </h1>
            {ho?.status && (
              <Badge variant={ho.status === 'ACTIVE' ? 'stable' : 'critical'} size="sm">
                {ho.status}
              </Badge>
            )}
            {editionName && !isPlatformTenant && (
              <Badge variant="info" size="sm">
                {editionName}
              </Badge>
            )}
            {lastUpdated && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-surface-subtle border border-border font-mono text-[11px] text-text-muted whitespace-nowrap shrink-0">
                <Clock className="w-3 h-3 shrink-0" />
                Updated {formatTimeIN(lastUpdated)}
              </span>
            )}
          </div>
          <p className="text-xs text-text-muted mt-1">
            Live database-backed hospital operations across authorized branches and modules.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="relative inline-flex items-center">
            <select
              value={datePreset}
              onChange={(e) => {
                const next = e.target.value as 'today' | '7d' | '30d' | 'custom';
                setDatePreset(next);
                if (next === 'custom' && (!customFrom || !customTo)) {
                  const todayStr = toIstDateStr(new Date());
                  if (!customFrom) setCustomFrom(todayStr);
                  if (!customTo) setCustomTo(todayStr);
                }
              }}
              aria-label="Date range filter"
              className="h-8 pl-3 pr-8 border border-border rounded-md text-xs font-medium bg-surface text-text cursor-pointer focus:outline-none focus:ring-2 focus:ring-ring focus:border-brand"
            >
              <option value="today">Today</option>
              <option value="7d">Last 7 Days</option>
              <option value="30d">Last 30 Days</option>
              <option value="custom">Custom Range</option>
            </select>
            <ChevronDown className="w-3.5 h-3.5 text-text-muted pointer-events-none absolute right-2.5" aria-hidden="true" />
          </div>

          {datePreset === 'custom' && (
            <div className="flex items-center gap-1.5">
              <DateInput
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
                aria-label="Custom start date"
                className="w-36 h-8 px-2 py-1 text-xs"
              />
              <DateInput
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
                aria-label="Custom end date"
                className="w-36 h-8 px-2 py-1 text-xs"
              />
            </div>
          )}

          <div className="relative inline-flex items-center">
            <select
              value={branchId}
              onChange={(e) => {
                setBranchId(e.target.value);
                setDepartmentId('all');
              }}
              aria-label="Branch filter"
              className="h-8 pl-3 pr-8 border border-border rounded-md text-xs font-medium bg-surface text-text cursor-pointer focus:outline-none focus:ring-2 focus:ring-ring focus:border-brand"
            >
              {isAdminUser && <option value="all">All Branches</option>}
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
            <ChevronDown className="w-3.5 h-3.5 text-text-muted pointer-events-none absolute right-2.5" aria-hidden="true" />
          </div>

          <div className="relative inline-flex items-center">
            <select
              value={departmentId}
              onChange={(e) => setDepartmentId(e.target.value)}
              aria-label="Department filter"
              className="h-8 pl-3 pr-8 border border-border rounded-md text-xs font-medium bg-surface text-text cursor-pointer focus:outline-none focus:ring-2 focus:ring-ring focus:border-brand"
            >
              <option value="all">All Departments</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
            <ChevronDown className="w-3.5 h-3.5 text-text-muted pointer-events-none absolute right-2.5" aria-hidden="true" />
          </div>

          <Button
            variant="outline"
            size="sm"
            leftIcon={<RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />}
            onClick={() => loadData(true)}
            disabled={refreshing}
            className="h-8 whitespace-nowrap"
          >
            Refresh
          </Button>

          {canViewAppointments && (
            <Link href="/appointments" className="shrink-0">
              <Button variant="outline" size="sm" leftIcon={<Calendar className="w-3.5 h-3.5" aria-hidden="true" />} className="h-8 whitespace-nowrap">
                Appointments
              </Button>
            </Link>
          )}
          {canRegisterPatient && (
            <Link href="/patients" className="shrink-0">
              <Button variant="primary" size="sm" leftIcon={<ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />} className="h-8 whitespace-nowrap">
                Patients
              </Button>
            </Link>
          )}
        </div>
      </div>

      {error && <ErrorState title="Dashboard data unavailable" message={error} onRetry={() => loadData(true)} />}

      {!(error && !data) && (
      <>
      {warnings.length > 0 && (
        <div className="rounded-xl border border-warning-border bg-warning-bg px-4 py-3 flex items-center justify-between gap-3 text-xs text-warning-text">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              Partial data warning: some dashboard metrics could not be loaded ({warnings.join(', ')}).
            </span>
          </div>
          <Button variant="outline" size="sm" onClick={() => loadData(true)}>
            Retry
          </Button>
        </div>
      )}

      <QuickActions />

      {isAdminUser && readiness && !readiness.allReady && (
        <div className="bg-surface border border-warning-border rounded-xl p-4 shadow-xs space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-text">
                Hospital Setup Checklist ({readiness.completed}/{readiness.total} ready)
              </h2>
              <p className="text-xs text-text-muted">
                Complete these setup items so Pharmacy, IPD Bed Board, Laboratory, Billing, and Appointments work smoothly.
              </p>
            </div>
            <Button
              size="sm"
              variant="secondary"
              disabled={seedingMasters}
              onClick={async () => {
                try {
                  setSeedingMasters(true);
                  await settingsApi.seedStarterMasters();
                  const fresh = await settingsApi.getSetupReadiness();
                  if (fresh?.data) setReadiness(fresh.data);
                } catch {
                  // non-fatal
                } finally {
                  setSeedingMasters(false);
                }
              }}
            >
              {seedingMasters ? 'Initializing...' : 'Initialize Starter Masters'}
            </Button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {readiness.items.map((item) => (
              <Link
                key={item.key}
                href={item.href}
                className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg border text-xs transition-colors ${
                  item.ready
                    ? 'bg-stable-bg/40 border-stable-border text-stable-text'
                    : 'bg-warning-bg/40 border-warning-border text-warning-text hover:bg-warning-bg/70'
                }`}
              >
                <span className="font-medium truncate">{item.label}</span>
                <span className="font-semibold shrink-0">{item.ready ? 'Ready' : item.actionLabel}</span>
              </Link>
            ))}
          </div>
        </div>
      )}

      {/* A. Hospital Overview (Administrators only) */}
      {isAdminUser && (
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
          <StatCard
            label="Active Branches"
            value={ho ? ho.activeBranches : null}
            subValue={ho ? `of ${ho.totalBranches} total` : undefined}
            icon={Building2}
            loading={loading}
            badge="Branches"
          />
          <StatCard
            label="Active Departments"
            value={ho ? ho.activeDepartments : null}
            subValue={ho ? `of ${ho.totalDepartments} total` : undefined}
            icon={Layers}
            loading={loading}
            badge="Units"
          />
          <StatCard
            label="Active Staff"
            value={ho ? ho.activeStaff : null}
            subValue={ho ? `of ${ho.totalStaff} total` : undefined}
            icon={Users}
            loading={loading}
            badge="Staff"
          />
          <StatCard
            label="Active Users"
            value={ho ? ho.activeUsers : null}
            subValue={ho ? `of ${ho.totalUsers} accounts` : undefined}
            icon={UserCheck}
            loading={loading}
            badge="Users"
          />
          <StatCard
            label="RBAC Roles"
            value={ho ? ho.activeRoles : null}
            subValue={enabledModules ? `${enabledModules.length} enabled modules` : undefined}
            icon={ShieldCheck}
            loading={loading}
            badge="Security"
          />
        </div>
      )}

      {/* B. Patient & Clinical Operations (strictly module-gated) */}
      {loading && !data && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <Skeleton className="lg:col-span-2 h-64 rounded-xl" />
          <Skeleton className="h-64 rounded-xl" />
        </div>
      )}
      {(po || co) && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 bg-surface border border-border rounded-xl p-5 shadow-xs space-y-5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-text flex items-center gap-2">
                <Activity className="w-4 h-4 text-brand" />
                Patient &amp; Clinical Operations
              </h2>
              <Badge variant="info" size="sm">
                {datePreset === 'today'
                  ? 'Today'
                  : datePreset === '7d'
                  ? '7 Days'
                  : datePreset === '30d'
                  ? '30 Days'
                  : customFrom && customTo
                  ? `${formatDateIN(customFrom)} – ${formatDateIN(customTo)}`
                  : 'Custom Range'}
              </Badge>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {po && (
                <>
                  <MiniMetric
                    label="Total Patients"
                    value={po.totalPatients}
                    sub={
                      datePreset === 'today'
                        ? `+${po.todayRegistrations} today`
                        : `+${po.newRegistrationsPeriod ?? po.todayRegistrations} in period`
                    }
                  />
                  {hasModule('scheduling') && (
                    <MiniMetric label="Appointments" value={po.appointmentsPeriod} sub={`${po.completedAppointments} completed`} />
                  )}
                </>
              )}
              {hasModule('opd') && co?.opdIntake !== null && (
                <MiniMetric label="OPD Encounters" value={co.opdIntake} sub={`${data?.onTimePercent ?? 0}% on time`} />
              )}
              {hasModule('ipd') && co?.activeAdmissions !== null && (
                <MiniMetric
                  label="Inpatient Census"
                  value={co.activeAdmissions}
                  sub={`${co.occupiedBeds ?? 0}/${co.totalBeds ?? 0} occ · ${co.availableBeds ?? 0} free${(co.cleaningBeds ?? 0) > 0 ? ` · ${co.cleaningBeds} clean` : ''} (${co.bedOccupancy ?? 0}%)`}
                />
              )}
              {hasModule('emergency') && co?.erVisits !== null && (
                <MiniMetric
                  label="Emergency Visits"
                  value={co.erVisits}
                  sub={
                    co.activeErCount !== null && co.activeErCount !== undefined
                      ? `Period intake · ${co.activeErCount} open in ER now`
                      : 'ER intake in period'
                  }
                />
              )}
              {hasModule('laboratory') && co?.pendingLabSamples !== null && (
                <MiniMetric label="Pending Lab" value={co.pendingLabSamples} sub={`${co.criticalLabAlerts ?? 0} critical`} />
              )}
              {hasModule('radiology') && co?.pendingRadiologyStudies !== null && (
                <MiniMetric label="Pending Radiology" value={co.pendingRadiologyStudies} sub="Imaging queue" />
              )}
              {hasModule('pharmacy') && co?.dispensesToday !== null && (
                <MiniMetric label="Pharmacy Dispenses" value={co.dispensesToday} sub="Prescriptions" />
              )}
            </div>

            <div className="border-t border-border pt-4">
              <div className="flex items-center justify-between text-xs text-text-muted mb-2.5">
                <span className="font-medium">Peak Load Hours (08:00 - 19:00)</span>
                <span className="font-mono font-medium">Average: {data?.averageVisitsPerHour ?? 0} visits/hr</span>
              </div>
              <div className="h-16 flex items-end gap-1.5 px-1">
                {(hourlyDistribution.length > 0 ? hourlyDistribution : new Array(12).fill(0)).map((h, i) => (
                  <div
                    key={i}
                    className="flex-1 bg-info-bg/50 hover:bg-brand/40 rounded-t-sm transition-colors"
                    style={{ height: `${Math.max(h, 4)}%` }}
                    title={`${i + 8}:00`}
                  />
                ))}
              </div>
            </div>
          </div>

          {/* Pending Actions */}
          <div className="bg-surface border border-border rounded-xl p-5 shadow-xs flex flex-col">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-bold text-text flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-warning-text" />
                Pending Admin Actions
              </h2>
              <Badge variant={pendingActions.length > 0 ? 'warning' : 'stable'} size="sm">
                {pendingActions.reduce((sum: number, act: any) => sum + Number(act?.count || 0), 0)}
              </Badge>
            </div>
            <div className="flex-1 space-y-2.5">
              {pendingActions.length === 0 ? (
                <div className="py-8 text-center text-xs text-text-muted">
                  No pending approvals or critical operational alerts.
                </div>
              ) : (
                pendingActions.map((act: any) => (
                  <Link
                    key={act.id}
                    href={act.href}
                    className="flex items-center justify-between p-2.5 rounded-lg border border-border hover:bg-surface-subtle transition-colors"
                  >
                    <span className="text-xs font-medium text-text">{act.title}</span>
                    <Badge variant={act.severity === 'critical' ? 'critical' : act.severity === 'warning' ? 'warning' : 'info'} size="sm">
                      {act.count}
                    </Badge>
                  </Link>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* C. Financial, Inventory & HR Overview (strictly module-gated) */}
      {(fo || io || hro) && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {fo && (
            <div className="bg-surface border border-border rounded-xl p-5 shadow-xs space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-sm font-bold text-text flex items-center gap-2">
                    <Wallet className="w-4 h-4 text-brand" /> Financial Overview
                  </h3>
                  <Badge variant="info" size="sm">
                    {datePreset === 'today'
                      ? 'Today'
                      : datePreset === '7d'
                      ? '7 Days'
                      : datePreset === '30d'
                      ? '30 Days'
                      : customFrom && customTo
                      ? `${formatDateIN(customFrom)} – ${formatDateIN(customTo)}`
                      : 'Custom Range'}
                  </Badge>
                </div>
                <Link href="/billing" className="text-xs text-brand hover:underline shrink-0">
                  View Billing
                </Link>
              </div>
              <div className="grid grid-cols-2 gap-3 text-xs">
                <MiniMetric label="Period Billed" value={fo.periodBilling} prefix="₹" isCurrency />
                <MiniMetric label="Period Collections" value={fo.collections} prefix="₹" isCurrency />
                <MiniMetric label="Period Outstanding" value={fo.outstanding} prefix="₹" isCurrency />
                <MiniMetric label="Period Pending Bills" value={fo.pendingBillsCount} sub={`${fo.refundCount} refunds`} />
              </div>
            </div>
          )}

          {io && (
            <div className="bg-surface border border-border rounded-xl p-5 shadow-xs space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-text flex items-center gap-2">
                  <Package className="w-4 h-4 text-brand" /> Pharmacy &amp; Inventory
                </h3>
                <Link href="/inventory" className="text-xs text-brand hover:underline">
                  View Stock
                </Link>
              </div>
              <div className="grid grid-cols-2 gap-3 text-xs">
                <MiniMetric label="Available Units" value={io.availableStock} />
                <MiniMetric label="Low Stock" value={io.lowStockCount} sub={`${io.outOfStockCount} out of stock`} />
                <MiniMetric label="Expiring (90d)" value={io.expiringBatchesCount} />
                <MiniMetric label="Pending POs / PRs" value={io.pendingPOs + io.pendingPRs} sub={`${io.pendingPRs} PRs`} />
              </div>
            </div>
          )}

          {hro && (
            <div className="bg-surface border border-border rounded-xl p-5 shadow-xs space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-text flex items-center gap-2">
                  <Users className="w-4 h-4 text-brand" /> HR &amp; Assets
                </h3>
                <Link href="/hr/employees" className="text-xs text-brand hover:underline">
                  View HR
                </Link>
              </div>
              <div className="grid grid-cols-2 gap-3 text-xs">
                <MiniMetric
                  label="HR Employee Profiles"
                  value={hro.activeEmployees}
                  sub={
                    typeof hro.activeUsers === 'number'
                      ? `${hro.activeUsers} user accounts`
                      : 'Active HR profiles'
                  }
                />
                <MiniMetric label="Present Today" value={hro.presentToday} />
                <MiniMetric label="Pending Leaves" value={hro.pendingLeaves} />
                <MiniMetric label="Active Assets" value={hro.activeAssets} />
              </div>
            </div>
          )}
        </div>
      )}

      {/* Department Performance Comparison */}
      {departmentComparison.length > 0 && (
        <div className="bg-surface border border-border rounded-xl shadow-xs overflow-hidden">
          <div className="p-4 border-b border-border flex items-center justify-between">
            <h2 className="text-sm font-bold text-text flex items-center gap-2">
              <Layers className="w-4 h-4 text-brand" />
              Department Performance Comparison
            </h2>
            <span className="text-[11px] text-text-muted">{departmentComparison.length} active departments</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-text-muted">
              <thead className="bg-surface-subtle border-b border-border uppercase font-semibold">
                <tr>
                  <th className="px-4 py-2.5">Department</th>
                  <th className="px-4 py-2.5">Type</th>
                  <th className="px-4 py-2.5">Encounters</th>
                  <th className="px-4 py-2.5">Waiting / Pending</th>
                  <th className="px-4 py-2.5">Completed</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Drill Down</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {departmentComparison.map((dept) => (
                  <tr key={dept.departmentId} className="hover:bg-surface-subtle/50">
                    <td className="px-4 py-2.5 font-semibold text-text">
                      {dept.departmentName} <span className="font-mono text-[11px] text-text-muted">({dept.code})</span>
                    </td>
                    <td className="px-4 py-2.5">{dept.type}</td>
                    <td className="px-4 py-2.5 font-mono text-text">{dept.workload}</td>
                    <td className="px-4 py-2.5 font-mono text-text">{dept.pendingTasks}</td>
                    <td className="px-4 py-2.5 font-mono text-text">{dept.completedTasks}</td>
                    <td className="px-4 py-2.5">
                      <Badge variant="stable" size="sm">{dept.status}</Badge>
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <Link href={dept.drilldownHref} className="text-brand hover:underline font-medium">
                        Open
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* D. Approved Modules & Recent Hospital Activity (Administrators only) */}
      {isAdminUser && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="bg-surface border border-border rounded-xl p-5 shadow-xs space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-text">Approved Organization Modules</h2>
              <Badge variant="stable" size="sm">
                {enabledModules?.length ?? 0} Enabled
                {catalogModules.length > 0 ? ` / ${catalogModules.length} Catalog` : ''}
              </Badge>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(enabledModules || []).map((mod) => {
                const meta = catalogModules.find((c) => c.id === mod);
                const label = meta?.name || (mod === 'foundation' ? 'Core Foundation (Always On)' : mod);
                return (
                  <Badge key={mod} variant={mod === 'foundation' ? 'neutral' : 'outline'} size="sm">
                    {label} · Enabled
                  </Badge>
                );
              })}
            </div>
            {catalogModules.some((c) => c.status === 'DEFERRED' || c.status === 'COMING_SOON') && (
              <div className="pt-2 border-t border-border space-y-1.5">
                <div className="text-[11px] font-semibold text-text-muted uppercase tracking-wider">
                  Deferred / Optional Capabilities
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {catalogModules
                    .filter((c) => c.status === 'DEFERRED' || c.status === 'COMING_SOON')
                    .map((c) => (
                      <Badge key={c.id} variant="warning" size="sm" title={c.statusReason || ''}>
                        {c.name} · {c.status === 'DEFERRED' ? 'Deferred' : 'Coming Soon'}
                      </Badge>
                    ))}
                </div>
              </div>
            )}
          </div>

          <div className="lg:col-span-2 bg-surface border border-border rounded-xl p-5 shadow-xs">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-bold text-text">Recent Hospital Activity</h2>
              <span className="text-[11px] text-text-muted">Latest 10 audit events</span>
            </div>
            <div className="divide-y divide-border">
              {recentAudit.length === 0 ? (
                <div className="py-8 text-center text-xs text-text-muted">No recent activity recorded.</div>
              ) : (
                recentAudit.map((item) => (
                  <div key={item.id} className="py-2.5 flex items-center justify-between gap-4 text-xs">
                    <div className="min-w-0">
                      <span className="font-semibold text-text">{item.action}</span>{' '}
                      <span className="text-text-muted">on {item.entity}</span>{' '}
                      {item.actorName && <span className="text-text-muted">by {item.actorName}</span>}
                    </div>
                    <span className="text-[11px] font-mono text-text-muted shrink-0">
                      {formatDateTimeIN(item.createdAt)}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
      </>
      )}
    </div>
  );
}

function StatCard({
  label,
  value,
  subValue,
  icon: Icon,
  loading,
  badge,
}: {
  label: string;
  value: number | null;
  subValue?: string;
  icon: any;
  loading: boolean;
  badge: string;
}) {
  return (
    <div className="bg-surface border border-border rounded-xl p-4 shadow-xs space-y-2">
      <div className="flex items-center justify-between">
        <div className="w-8 h-8 rounded-lg bg-info-bg text-info-text flex items-center justify-center">
          <Icon className="w-4 h-4" aria-hidden="true" />
        </div>
        <Badge variant="stable" size="sm">
          {badge}
        </Badge>
      </div>
      <div>
        <div className="text-[11px] font-medium text-text-muted">{label}</div>
        {loading ? (
          <>
            <Skeleton className="h-7 w-16 mt-1" />
            {subValue && <Skeleton className="h-3 w-20 mt-1.5" />}
          </>
        ) : (
          <>
            <div className="text-xl font-bold font-mono text-text mt-0.5 tabular-nums">
              {value === null ? '—' : <NumberCounter value={value} />}
            </div>
            {subValue && <div className="text-[11px] text-text-muted mt-0.5">{subValue}</div>}
          </>
        )}
      </div>
    </div>
  );
}

function MiniMetric({
  label,
  value,
  sub,
  prefix = '',
  isCurrency = false,
}: {
  label: string;
  value: number;
  sub?: string;
  prefix?: string;
  isCurrency?: boolean;
}) {
  return (
    <div className="p-3 bg-surface-subtle rounded-lg border border-border">
      <div className="text-[11px] text-text-muted font-medium">{label}</div>
      <div className="text-lg font-bold font-mono text-text mt-0.5 tabular-nums">
        {prefix}
        {typeof value === 'number'
          ? isCurrency
            ? value.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
            : value.toLocaleString('en-IN')
          : value}
      </div>
      {sub && <div className="text-[11px] text-text-muted mt-0.5">{sub}</div>}
    </div>
  );
}
