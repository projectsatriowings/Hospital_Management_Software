import { Router } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { prisma } from '@enterprise-hms/database';
import { enforceLicenseQuota } from '../utils/licenseQuota';
import { getCacheBackendStatus, invalidateTenantCache } from '../services/cacheService';
import { getBuildInfo, checkRedisStatus } from '../utils/buildInfo';
import { getSystemHealthSnapshot } from '../utils/systemHealth';
import { workerQueue } from '../services/worker';
import {
  dispatchIncidentNotification,
  retryIncidentNotification,
  getDpdpWebhookStatus,
  sendDpdpWebhookTestPing,
  saveDpdpWebhookConfig,
} from '../services/notificationDeliveryService';
import {
  ModuleResolver,
  MODULE_CATALOG,
  COMPANION_MODULES,
  EDITION_PRESETS,
  getCanonicalCatalog,
  generateEd25519KeyPair,
  issueLicense,
  verifyLicense,
  SignedLicense,
  LicensePayload,
} from '@enterprise-hms/modules';
import { entitlementService } from '../services/entitlementService';
import { SUBSCRIPTION_PLANS, getSubscriptionPlan } from '../config/subscriptionPlans';
import {
  personNameSchema,
  orgNameSchema,
  indianMobileSchema,
  emailSchema,
  pinCodeSchema,
  freeTextSchema,
  sanitizeText,
} from '@enterprise-hms/types';
import { authenticateToken, clearEntitlementsCache, invalidateAuthCaches } from '../middleware/auth';
import { invalidateLicenseCache } from '../utils/licenseQuota';
import { requirePlatformTenant, PLATFORM_TENANT_CODE } from '../utils/platformTenant';
import { authService } from '../services/authService';
import { AppError } from '../utils/errors';
import { STANDARD_ROLE_NAMES, standardRolePermissionIds } from '../utils/standardRoles';
import { seedHospitalStarterMasters } from '../utils/starterMasters';
import { CLINIC_DOCTOR_ROLES, CLINIC_FRONT_DESK_ROLES } from '../utils/clinicRoles';
import { ensureDoctorProfile } from '../utils/doctorProfile';
import { messageWebhookUrl } from '../utils/messageTargets';

const router = Router();
const resolver = new ModuleResolver();

const CANONICAL_STATUS_BY_ID = new Map(
  getCanonicalCatalog().map((m) => [m.id, m.status || 'ENABLED'])
);

/**
 * Single authoritative active-module resolver across Platform Overview,
 * Hospitals, and Module Management so all screens display identical module counts.
 */
function resolveTenantActiveModules(rawModuleIds: string[]): string[] {
  const activeInputs = rawModuleIds.filter((id) => {
    const status = CANONICAL_STATUS_BY_ID.get(id);
    return status !== undefined && status !== 'DEFERRED' && status !== 'COMING_SOON';
  });
  const resolved = resolver.resolveDependencies(activeInputs);
  return Array.from(new Set(['foundation', ...resolved.enabled])).filter((id) => {
    const status = CANONICAL_STATUS_BY_ID.get(id);
    return status !== undefined && status !== 'DEFERRED' && status !== 'COMING_SOON';
  });
}

type TenantWithEntitlements = { id: string; entitlements?: Array<{ moduleId: string; enabled: boolean }> };

/**
 * The modules each customer can really use. A customer whose module rows are missing gets the same
 * list the hospital app falls back to, so this screen never shows "1 module" for a working hospital.
 */
async function loadEnabledModules(tenants: TenantWithEntitlements[]): Promise<Map<string, string[]>> {
  const withoutRows = tenants.filter((t) => !t.entitlements?.length).map((t) => t.id);
  const fallback = await entitlementService.getModulesWithoutRows(withoutRows);
  return new Map(
    tenants.map((t) => [
      t.id,
      fallback.get(t.id) ?? (t.entitlements || []).filter((e) => e.enabled).map((e) => e.moduleId),
    ])
  );
}

router.use(authenticateToken);
router.use(requirePlatformTenant);

// ==========================================
// HELPERS
// ==========================================

function hasConfiguredPlatformKeys(): boolean {
  return Boolean(
    process.env.PLATFORM_LICENSE_PRIVATE_KEY?.trim() &&
      process.env.PLATFORM_LICENSE_PUBLIC_KEY?.trim()
  );
}

function getPlatformSigningKeys(): { privateKey: string; publicKey: string } {
  const envPriv = process.env.PLATFORM_LICENSE_PRIVATE_KEY?.replace(/\\n/g, '\n');
  const envPub = process.env.PLATFORM_LICENSE_PUBLIC_KEY?.replace(/\\n/g, '\n');
  if (envPriv && envPub) {
    return { privateKey: envPriv, publicKey: envPub };
  }
  if (process.env.NODE_ENV === 'production') {
    // A throwaway key would produce a license nobody can verify against the platform key.
    throw AppError.internal(
      'License signing keys are not configured. Set PLATFORM_LICENSE_PRIVATE_KEY and PLATFORM_LICENSE_PUBLIC_KEY.',
      'LICENSE_KEYS_NOT_CONFIGURED'
    );
  }
  return generateEd25519KeyPair();
}

function evaluateTenantLicense(licenseJson?: string | null) {
  if (!licenseJson) {
    return {
      status: 'MISSING' as const,
      isValid: false,
      isExpired: false,
      inGracePeriod: false,
      isReadOnly: false,
      daysRemaining: null as number | null,
      graceDaysRemaining: null as number | null,
      expiresAt: null as string | null,
      issuedAt: null as string | null,
      gracePeriodDays: 14,
      limits: null as any,
      modules: [] as string[],
      revoked: false,
      verificationError: null as string | null,
    };
  }
  try {
    const parsed = JSON.parse(licenseJson) as SignedLicense & { revoked?: boolean; revokedReason?: string };
    if (parsed.revoked) {
      return {
        status: 'REVOKED' as const,
        isValid: false,
        isExpired: true,
        inGracePeriod: false,
        isReadOnly: true,
        daysRemaining: 0,
        graceDaysRemaining: null as number | null,
        expiresAt: parsed.payload?.expiresAt || null,
        issuedAt: parsed.payload?.issuedAt || null,
        gracePeriodDays: parsed.payload?.gracePeriodDays ?? 14,
        limits: parsed.payload?.limits || null,
        modules: parsed.payload?.modules || [],
        revoked: true,
        revokedReason: parsed.revokedReason || null,
        verificationError: null as string | null,
      };
    }
    const v = verifyLicense(parsed);
    let status: 'VALID' | 'EXPIRING_SOON' | 'GRACE_PERIOD' | 'EXPIRED' | 'INVALID' = 'VALID';
    if (!v.isValid) {
      if (v.inGracePeriod) status = 'GRACE_PERIOD';
      else if (v.isExpired) status = 'EXPIRED';
      else status = 'INVALID';
    } else if (v.daysRemaining <= 30) {
      status = 'EXPIRING_SOON';
    }
    const expMs = parsed.payload?.expiresAt ? new Date(parsed.payload.expiresAt).getTime() : NaN;
    const computedDaysRemaining =
      Number.isFinite(expMs) && expMs > Date.now()
        ? Math.max(1, Math.ceil((expMs - Date.now()) / (24 * 60 * 60 * 1000)))
        : 0;
    const resolvedDaysRemaining =
      typeof v.daysRemaining === 'number' && v.daysRemaining > 0
        ? v.daysRemaining
        : v.isExpired
        ? 0
        : computedDaysRemaining;

    return {
      status,
      isValid: v.isValid,
      isExpired: v.isExpired,
      inGracePeriod: v.inGracePeriod,
      isReadOnly: v.isReadOnly,
      daysRemaining: resolvedDaysRemaining,
      graceDaysRemaining: (v as any).graceDaysRemaining ?? null,
      expiresAt: parsed.payload?.expiresAt || null,
      issuedAt: parsed.payload?.issuedAt || null,
      gracePeriodDays: parsed.payload?.gracePeriodDays ?? 14,
      limits: parsed.payload?.limits || null,
      modules: parsed.payload?.modules || [],
      revoked: false,
      verificationError: v.error || null,
      // Legacy-format license: nested limits were not signed. Re-issue it.
      needsReissue: Boolean(v.legacySignature),
    };
  } catch {
    return {
      status: 'INVALID' as const,
      isValid: false,
      isExpired: false,
      inGracePeriod: false,
      isReadOnly: true,
      daysRemaining: 0,
      graceDaysRemaining: null as number | null,
      expiresAt: null,
      issuedAt: null,
      gracePeriodDays: 14,
      limits: null,
      modules: [],
      revoked: false,
      verificationError: 'INVALID_JSON',
    };
  }
}

async function recordPlatformAudit(
  platformTenantId: string,
  userId: string | undefined,
  action: string,
  entity: string,
  entityId: string,
  after?: Record<string, any>,
  before?: Record<string, any>,
  ipAddress?: string,
  userAgent?: string
) {
  await prisma.auditLog.create({
    data: {
      tenantId: platformTenantId,
      userId: userId || null,
      action,
      entity,
      entityId,
      before: before ?? undefined,
      after: after ?? undefined,
      ipAddress: ipAddress || null,
      userAgent: userAgent || null,
    },
  });
}

// ==========================================
// 1. PLATFORM OVERVIEW
// ==========================================

router.get('/overview', async (req, res, next) => {
  try {
    const platformTenantId = req.tenantId!;
    const orgTypeFilter = (req.query.organizationType as string | undefined)?.trim();
    const statusFilter = (req.query.status as string | undefined)?.trim();

    const tenantWhere: any = { code: { not: PLATFORM_TENANT_CODE } };
    if (orgTypeFilter && orgTypeFilter !== 'ALL') {
      tenantWhere.organizationType = orgTypeFilter;
    }
    if (statusFilter && statusFilter !== 'ALL') {
      tenantWhere.status = statusFilter;
    }

    const [
      totalCustomers,
      byOrgType,
      byStatus,
      recentTenants,
      branchesCount,
      totalUsers,
      activeUsers,
      entitlementGroups,
      licenseSettings,
      recentLogs,
    ] = await Promise.all([
      prisma.tenant.count({ where: tenantWhere }),
      prisma.tenant.groupBy({
        by: ['organizationType'],
        where: tenantWhere,
        _count: { _all: true },
      }),
      prisma.tenant.groupBy({
        by: ['status', 'isActive'],
        where: tenantWhere,
        _count: { _all: true },
      }),
      prisma.tenant.findMany({
        where: tenantWhere,
        select: {
          id: true,
          name: true,
          code: true,
          organizationType: true,
          status: true,
          isActive: true,
          createdAt: true,
          hospitals: { take: 1, select: { name: true, city: true } },
          entitlements: { select: { moduleId: true, enabled: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: 5,
      }),
      prisma.branch.count({
        where: { hospital: { tenant: { code: { not: PLATFORM_TENANT_CODE } } } },
      }),
      prisma.user.count({
        where: { tenant: { code: { not: PLATFORM_TENANT_CODE } } },
      }),
      prisma.user.count({
        where: { isActive: true, tenant: { code: { not: PLATFORM_TENANT_CODE } } },
      }),
      prisma.tenantEntitlement.groupBy({
        by: ['moduleId'],
        where: { enabled: true, tenant: tenantWhere },
        _count: { _all: true },
      }),
      prisma.systemSetting.findMany({
        where: {
          key: 'license_signed_json',
          tenant: tenantWhere,
        },
        select: { tenantId: true, value: true },
      }),
      prisma.auditLog.findMany({
        where: { tenantId: platformTenantId },
        orderBy: { createdAt: 'desc' },
        take: 10,
      }),
    ]);

    const licenseMap = new Map(licenseSettings.map((s) => [s.tenantId, s.value]));

    let totalHospitals = 0;
    let totalClinics = 0;
    let totalDiagnosticCentres = 0;
    for (const row of byOrgType as any[]) {
      const ot = row.organizationType || 'HOSPITAL';
      if (ot === 'CLINIC') totalClinics += row._count._all;
      else if (ot === 'DIAGNOSTIC_CENTRE') totalDiagnosticCentres += row._count._all;
      else totalHospitals += row._count._all;
    }

    let activeCustomers = 0;
    let suspendedCustomers = 0;
    let inactiveCustomers = 0;
    for (const row of byStatus as any[]) {
      const st = row.status || (row.isActive ? 'ACTIVE' : 'INACTIVE');
      if (st === 'SUSPENDED') suspendedCustomers += row._count._all;
      else if (st === 'INACTIVE' || !row.isActive) inactiveCustomers += row._count._all;
      else activeCustomers += row._count._all;
    }

    let licensesExpiringSoon = 0;
    for (const s of licenseSettings) {
      const lic = evaluateTenantLicense(s.value);
      if (lic.status === 'EXPIRING_SOON' || lic.status === 'GRACE_PERIOD') {
        licensesExpiringSoon++;
      }
    }

    const canonicalCatalog = getCanonicalCatalog();
    const catalogById = new Map(canonicalCatalog.map((m) => [m.id, m]));
    let enabledModulesAcrossCustomers = 0;
    const moduleAdoption = (entitlementGroups as any[])
      .map((g) => {
        enabledModulesAcrossCustomers += g._count._all;
        return {
          moduleId: g.moduleId,
          name: catalogById.get(g.moduleId)?.name || MODULE_CATALOG[g.moduleId]?.name || g.moduleId,
          enabledCount: g._count._all,
        };
      })
      .sort((a, b) => b.enabledCount - a.enabledCount);

    const recentModules = await loadEnabledModules(recentTenants);
    const recentlyOnboarded = recentTenants.map((t: any) => {
      const lic = evaluateTenantLicense(licenseMap.get(t.id));
      const activeModules = resolveTenantActiveModules(recentModules.get(t.id) || []);
      return {
        tenantId: t.id,
        name: t.name,
        code: t.code,
        organizationType: t.organizationType || 'HOSPITAL',
        status: t.status || (t.isActive ? 'ACTIVE' : 'INACTIVE'),
        hospitalName: t.hospitals?.[0]?.name || t.name,
        city: t.hospitals?.[0]?.city || null,
        enabledModulesCount: activeModules.length,
        licenseStatus: lic.status,
        createdAt: t.createdAt,
      };
    });

    const inScopeCatalogModules = canonicalCatalog.filter((m: any) => m.status !== 'DEFERRED').length;
    const deferredCatalogModules = canonicalCatalog.filter((m: any) => m.status === 'DEFERRED').length;
    const productionCustomers = await prisma.tenant.count({
      where: {
        ...tenantWhere,
        NOT: {
          OR: [
            { code: { contains: 'QA', mode: 'insensitive' } },
            { code: { contains: 'TEST', mode: 'insensitive' } },
            { code: { contains: 'DEMO', mode: 'insensitive' } },
            { name: { contains: 'QA ', mode: 'insensitive' } },
            { name: { contains: 'Test', mode: 'insensitive' } },
            { name: { contains: 'Smoke', mode: 'insensitive' } },
            { name: { contains: 'Verify', mode: 'insensitive' } },
            { name: { contains: 'Recheck', mode: 'insensitive' } },
            { name: { contains: 'Handover', mode: 'insensitive' } },
          ],
        },
      },
    });
    let licensedActiveCustomers = 0;
    let missingLicenseCount = 0;
    let expiredLicenseCount = 0;
    for (const s of licenseSettings) {
      const lic = evaluateTenantLicense(s.value);
      if (lic.status === 'VALID' || lic.status === 'EXPIRING_SOON' || lic.status === 'GRACE_PERIOD') {
        licensedActiveCustomers++;
      } else if (lic.status === 'EXPIRED') {
        expiredLicenseCount++;
      } else if (lic.status === 'MISSING') {
        missingLicenseCount++;
      }
    }

    res.json({
      success: true,
      data: {
        lastUpdated: new Date().toISOString(),
        totalCustomers,
        productionCustomers,
        totalHospitals,
        totalClinics,
        totalDiagnosticCentres,
        activeCustomers,
        licensedActiveCustomers,
        missingLicenseCount,
        expiredLicenseCount,
        suspendedCustomers,
        inactiveCustomers,
        totalBranches: branchesCount,
        totalRegisteredUsers: totalUsers,
        activeUsers,
        totalCatalogModules: canonicalCatalog.length,
        activeCatalogModules: inScopeCatalogModules,
        companionCatalogModules: deferredCatalogModules,
        enabledModulesAcrossCustomers,
        licensesExpiringSoon,
        moduleAdoption,
        recentlyOnboarded,
        recentActivity: recentLogs,
      },
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/platform-admin/health — Real database, Redis, queue, disk, uptime & background job health
router.get('/health', async (_req, res, next) => {
  try {
    const snapshot = await getSystemHealthSnapshot();

    res.json({
      success: true,
      data: {
        checkedAt: snapshot.checkedAt,
        status: snapshot.status,
        build: snapshot.build,
        uptime: snapshot.uptime,
        database: {
          status: snapshot.database.operational,
          operational: snapshot.database.operational,
          connected: snapshot.database.status === 'connected',
          latencyMs: snapshot.database.latencyMs,
          slowQueriesLast15m: snapshot.database.slowQueriesLast15m,
          slowQueryAlert: snapshot.database.slowQueryAlert,
        },
        redis: {
          configured: snapshot.redis.configured,
          status: snapshot.redis.status,
          rawStatus: snapshot.redis.rawStatus,
        },
        cache: snapshot.cache,
        queue: snapshot.queue,
        disk: snapshot.disk,
        storage: snapshot.storage,
        redisConfigured: snapshot.redis.configured,
        storageProvider: snapshot.storage.provider,
        failedScheduledReports24h: snapshot.queue.failedScheduledReports24h,
        failedIntegrations24h: snapshot.queue.failedIntegrations24h,
      },
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/platform-admin/health/test-job — Enqueue & verify a live background worker job
router.post('/health/test-job', async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const job = await workerQueue.enqueue('report_generation', tenantId, {
      reportType: 'QUEUE_HEALTH_PROBE',
      initiatedBy: (req.user as any)?.email || 'platform-admin',
      requestedAt: new Date().toISOString(),
    });

    let latest = await workerQueue.getJobStatus(job.id);
    const deadline = Date.now() + 3000;
    while (latest && (latest.status === 'waiting' || latest.status === 'active') && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 150));
      latest = await workerQueue.getJobStatus(job.id);
    }

    const metrics = await workerQueue.getMetrics();
    res.json({
      success: true,
      data: {
        job: latest || job,
        metrics,
        isSimulator: workerQueue.isSimulator(),
      },
    });
  } catch (err) {
    next(err);
  }
});

// ==========================================
// 2. MODULE CATALOG & PRESETS
// ==========================================

router.get('/modules', async (_req, res) => {
  res.json({
    success: true,
    data: {
      modules: getCanonicalCatalog(),
      presets: Object.values(EDITION_PRESETS),
    },
  });
});

// ==========================================
// 3. CUSTOMERS LIST & DETAILS
// ==========================================

router.get('/customers', async (req, res, next) => {
  try {
    const search = ((req.query.search as string) || '').trim();
    const searchLower = search.toLowerCase();
    const orgTypeFilter = (req.query.organizationType as string) || '';
    const statusFilter = (req.query.status as string) || '';
    const licenseFilter = (req.query.licenseStatus as string) || '';
    const excludeTest = String(req.query.excludeTest || '').toLowerCase() === 'true' || req.query.excludeTest === '1';
    const compact = String(req.query.compact || '').toLowerCase() === 'true' || req.query.compact === '1';
    const page = Math.max(1, parseInt((req.query.page as string) || '1', 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt((req.query.limit as string) || '20', 10) || 20));

    const whereClause: any = { code: { not: PLATFORM_TENANT_CODE } };
    if (excludeTest) {
      whereClause.AND = [
        ...(whereClause.AND || []),
        {
          NOT: {
            OR: [
              { code: { contains: 'QA', mode: 'insensitive' } },
              { code: { contains: 'TEST', mode: 'insensitive' } },
              { code: { contains: 'DEMO', mode: 'insensitive' } },
              { name: { contains: 'QA ', mode: 'insensitive' } },
              { name: { contains: 'Test', mode: 'insensitive' } },
              { name: { contains: 'Smoke', mode: 'insensitive' } },
              { name: { contains: 'Verify', mode: 'insensitive' } },
              { name: { contains: 'Recheck', mode: 'insensitive' } },
              { name: { contains: 'Handover', mode: 'insensitive' } },
            ],
          },
        },
      ];
    }
    if (orgTypeFilter) whereClause.organizationType = orgTypeFilter;
    if (statusFilter) whereClause.status = statusFilter;
    if (search) {
      whereClause.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { code: { contains: search, mode: 'insensitive' } },
        { contactEmail: { contains: search, mode: 'insensitive' } },
        { hospitals: { some: { name: { contains: search, mode: 'insensitive' } } } },
        { hospitals: { some: { city: { contains: search, mode: 'insensitive' } } } },
        {
          hospitals: {
            some: {
              branches: {
                some: {
                  OR: [
                    { code: { contains: search, mode: 'insensitive' } },
                    { name: { contains: search, mode: 'insensitive' } },
                    { address: { contains: search, mode: 'insensitive' } },
                  ],
                },
              },
            },
          },
        },
      ];
    }

    const [totalCount, tenants] = await Promise.all([
      licenseFilter ? Promise.resolve(0) : prisma.tenant.count({ where: whereClause }),
      compact && !licenseFilter
        ? prisma.tenant.findMany({
            where: whereClause,
            select: {
              id: true,
              code: true,
              name: true,
              organizationType: true,
              status: true,
              isActive: true,
              createdAt: true,
              updatedAt: true,
              hospitals: { take: 1, select: { id: true, name: true, city: true } },
              entitlements: { select: { moduleId: true, enabled: true } },
            },
            orderBy: { createdAt: 'desc' },
            take: limit,
            skip: (page - 1) * limit,
          })
        : prisma.tenant.findMany({
            where: whereClause,
            include: {
              hospitals: {
                include: {
                  branches: { select: { id: true, name: true, code: true, isActive: true } },
                },
              },
              entitlements: { select: { moduleId: true, enabled: true } },
              roles: {
                where: { name: 'Hospital Admin' },
                include: {
                  users: {
                    include: { user: { select: { id: true, email: true, firstName: true, lastName: true, isActive: true } } },
                  },
                },
              },
              systemSettings: {
                where: { key: 'license_signed_json' },
                select: { value: true },
              },
              _count: { select: { users: true } },
            },
            orderBy: { createdAt: 'desc' },
            ...(licenseFilter ? {} : { take: limit, skip: (page - 1) * limit }),
          }),
    ]);

    const modulesByTenant = await loadEnabledModules(tenants as TenantWithEntitlements[]);
    let mapped = tenants.map((t: any) => {
      const hospital = t.hospitals?.[0] || null;
      const adminUser = t.roles?.[0]?.users?.[0]?.user || null;
      const lic = compact ? null : evaluateTenantLicense(t.systemSettings?.[0]?.value);
      const accountStatus = t.status || (t.isActive ? 'ACTIVE' : 'INACTIVE');
      const orgType = t.organizationType || 'HOSPITAL';

      return {
        tenantId: t.id,
        tenantCode: t.code,
        organizationName: t.name,
        organizationType: orgType,
        status: accountStatus,
        isActive: t.isActive,
        contactPerson: t.contactPerson || hospital?.authorizedPersonName || null,
        contactEmail: t.contactEmail || hospital?.email || adminUser?.email || null,
        contactPhone: t.contactPhone || hospital?.phone || null,
        brandColor: t.brandColor || null,
        suspendedAt: t.suspendedAt || null,
        suspendedReason: t.suspendedReason || null,
        hospitalId: hospital?.id || null,
        hospitalName: hospital?.name || t.name,
        city: hospital?.city || null,
        state: hospital?.state || null,
        country: hospital?.country || 'India',
        currency: hospital?.currency || 'INR',
        timezone: hospital?.timezone || 'Asia/Kolkata',
        verificationStatus: hospital?.verificationStatus || 'PENDING',
        branchCount: hospital?.branches?.length || 0,
        branches: hospital?.branches || [],
        enabledModules: resolveTenantActiveModules(modulesByTenant.get(t.id) || []),
        adminUser,
        userCount: t._count?.users ?? 0,
        license: lic,
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
      };
    });

    if (licenseFilter) {
      mapped = mapped.filter((c) => c.license?.status === licenseFilter);
      const total = mapped.length;
      const paged = mapped.slice((page - 1) * limit, page * limit);
      return res.json({
        success: true,
        data: paged,
        meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
      });
    }
    void searchLower;

    res.json({
      success: true,
      data: mapped,
      meta: { page, limit, total: totalCount, totalPages: Math.ceil(totalCount / limit) },
    });
  } catch (err) {
    next(err);
  }
});

router.get('/customers/:tenantId', async (req, res, next) => {
  try {
    const { tenantId } = req.params;
    const tenant: any = await prisma.tenant.findUnique({
      where: { id: tenantId },
      include: {
        hospitals: {
          include: {
            branches: {
              include: {
                departments: { select: { id: true, name: true, code: true, type: true, isActive: true } },
              },
            },
          },
        },
        entitlements: { select: { moduleId: true, enabled: true } },
        users: {
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            isActive: true,
            lastLoginAt: true,
            createdAt: true,
            roles: { include: { role: { select: { name: true } } } },
          },
        },
        systemSettings: {
          where: { key: { in: ['license_signed_json', 'license_public_key'] } },
        },
      },
    });

    if (!tenant || tenant.code === PLATFORM_TENANT_CODE) {
      throw AppError.notFound('Customer tenant not found');
    }

    const licenseSetting = tenant.systemSettings.find((s: any) => s.key === 'license_signed_json');
    const lic = evaluateTenantLicense(licenseSetting?.value);
    const [enabledModules, bedCount, recentAudit] = await Promise.all([
      loadEnabledModules([tenant]).then((m) => m.get(tenant.id) || []),
      prisma.bed.count({ where: { ward: { tenantId } } }),
      prisma.auditLog.findMany({
        where: {
          OR: [
            { entityId: tenantId },
            { tenantId: req.tenantId!, entity: 'CustomerTenant', entityId: tenantId },
          ],
        },
        orderBy: { createdAt: 'desc' },
        take: 15,
      }),
    ]);

    res.json({
      success: true,
      data: {
        tenantId: tenant.id,
        tenantCode: tenant.code,
        organizationName: tenant.name,
        organizationType: tenant.organizationType || 'HOSPITAL',
        status: tenant.status || (tenant.isActive ? 'ACTIVE' : 'INACTIVE'),
        isActive: tenant.isActive,
        contactPerson: tenant.contactPerson,
        contactEmail: tenant.contactEmail,
        contactPhone: tenant.contactPhone,
        brandColor: tenant.brandColor,
        suspendedAt: tenant.suspendedAt,
        suspendedReason: tenant.suspendedReason,
        createdAt: tenant.createdAt,
        updatedAt: tenant.updatedAt,
        hospitals: tenant.hospitals,
        enabledModules,
        users: tenant.users.map((u: any) => ({
          id: u.id,
          email: u.email,
          firstName: u.firstName,
          lastName: u.lastName,
          isActive: u.isActive,
          lastLoginAt: u.lastLoginAt,
          roles: u.roles.map((r: any) => r.role.name),
        })),
        usage: {
          userCount: tenant.users.length,
          hospitalCount: tenant.hospitals.length,
          branchCount: tenant.hospitals.reduce((acc: number, h: any) => acc + h.branches.length, 0),
          bedCount,
        },
        license: lic,
        recentAudit,
      },
    });
  } catch (err) {
    next(err);
  }
});

// ==========================================
// 4. COMPLETE ONBOARDING WIZARD ENDPOINT
// ==========================================

const BranchDepartmentInputSchema = z.object({
  name: freeTextSchema(2, 80, 'Department name'),
  code: z
    .string()
    .trim()
    .min(2)
    .max(16)
    .regex(/^[A-Za-z0-9_-]+$/, 'Department code must be alphanumeric/hyphens')
    .transform((v) => v.toUpperCase()),
  type: z.enum(['CLINICAL', 'DIAGNOSTIC', 'EMERGENCY', 'PHARMACY', 'ADMIN']).optional().default('CLINICAL'),
});

const BranchUpdateSchema = z.object({
  name: freeTextSchema(2, 100, 'Branch name').optional(),
  code: z
    .string()
    .trim()
    .min(2)
    .max(20)
    .regex(/^[A-Za-z0-9_-]+$/, 'Branch code must be alphanumeric/hyphens')
    .transform((v) => v.toUpperCase())
    .optional(),
  address: z.string().trim().min(5, 'Address must be at least 5 characters').max(300).transform((v) => sanitizeText(v)).optional(),
  contact: z.string().trim().max(50).transform((v) => sanitizeText(v)).optional(),
  isActive: z.boolean().optional(),
});

const BranchInputSchema = z.object({
  name: freeTextSchema(2, 100, 'Branch name'),
  code: z
    .string()
    .trim()
    .min(2)
    .max(20)
    .regex(/^[A-Za-z0-9_-]+$/, 'Branch code must be alphanumeric/hyphens')
    .transform((v) => v.toUpperCase()),
  address: z.string().optional().transform((v) => (v ? sanitizeText(v) : undefined)),
  city: z.string().optional().transform((v) => (v ? sanitizeText(v) : undefined)),
  phone: z.string().optional().transform((v) => (v ? sanitizeText(v) : undefined)),
  isActive: z.boolean().optional().default(true),
  departments: z.array(BranchDepartmentInputSchema).optional(),
});

const OnboardCustomerSchema = z
  .object({
    // Step 1: Organization
    organizationName: orgNameSchema('Organization name'),
    organizationType: z.enum(['HOSPITAL', 'CLINIC', 'DIAGNOSTIC_CENTRE']).default('HOSPITAL'),
    customerCode: z
      .string()
      .trim()
      .min(3, 'Customer code must be at least 3 characters')
      .max(30, 'Customer code must be at most 30 characters')
      .regex(/^[A-Za-z0-9-]+$/, 'Customer code may only contain letters, numbers, and hyphens')
      .transform((v) => v.toUpperCase()),
    contactPerson: personNameSchema('Contact person'),
    contactEmail: emailSchema('Contact email'),
    contactPhone: indianMobileSchema('Contact phone'),
    address: freeTextSchema(10, 300, 'Address'),
    country: freeTextSchema(2, 80, 'Country').default('India'),
    state: freeTextSchema(2, 80, 'State'),
    city: freeTextSchema(2, 80, 'City'),
    postalCode: pinCodeSchema('PIN code').optional().or(z.literal('')),
    timezone: z.string().trim().min(2).default('Asia/Kolkata'),
    currency: z.string().trim().min(3).max(5).default('INR'),
    brandColor: z.string().trim().optional().default('#0284c7'),

    // Step 2: Hospital & Branches
    hospitalName: orgNameSchema('Hospital name'),
    branches: z.array(BranchInputSchema).min(1, 'At least one branch is required'),
    departments: z
      .array(
        z.object({
          name: freeTextSchema(2, 80, 'Department name'),
          code: z.string().trim().min(2).max(16).transform((v) => v.toUpperCase()),
          type: z.enum(['CLINICAL', 'DIAGNOSTIC', 'EMERGENCY', 'ADMINISTRATIVE']).default('CLINICAL'),
        })
      )
      .optional(),

    // Step 3: Modules & Plan
    subscriptionPlan: z.enum(['STANDARD', 'PREMIUM', 'CUSTOM']).default('STANDARD'),
    presetId: z.string().trim().optional(),
    modules: z.array(z.string().trim()).min(1, 'Select at least one module'),

    // Step 4: First Hospital Admin
    adminFirstName: personNameSchema('Admin first name'),
    adminLastName: personNameSchema('Admin last name'),
    adminEmail: emailSchema('Admin email'),
    adminPassword: z.string().min(8, 'Admin password must be at least 8 characters'),
    // Small clinic: the admin is the doctor, and one front-desk person does every other job
    adminIsDoctor: z.boolean().default(false),
    frontDesk: z
      .object({
        firstName: personNameSchema('Front desk first name'),
        lastName: personNameSchema('Front desk last name'),
        email: emailSchema('Front desk email'),
        password: z.string().min(8, 'Front desk password must be at least 8 characters'),
      })
      .optional(),

    // Step 5: License & Activation
    licenseStartDate: z.string().optional(),
    licenseExpiryDate: z.string(),
    gracePeriodDays: z.coerce.number().int().min(0).max(90).default(14),
    maxUsers: z.coerce.number().int().min(1).max(100000).default(100),
    maxBeds: z.coerce.number().int().min(0).max(50000).default(200),
    maxHospitals: z.coerce.number().int().min(1).max(100).default(1),
    maxBranches: z.coerce.number().int().min(1).max(1000).optional(),
    storageGb: z.coerce.number().int().min(1).max(10000).optional(),
    customPrice: z.coerce.number().min(0).optional(),
    activateImmediately: z.boolean().default(true),
  })
  .superRefine((val, ctx) => {
    if (val.subscriptionPlan === 'STANDARD' && val.branches.length > 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['branches'],
        message: 'STANDARD plan is strictly single-branch (Main Branch only). Upgrade to PREMIUM or CUSTOM for additional branches.',
      });
    }
    if (val.maxBranches !== undefined && val.branches.length > val.maxBranches) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['maxBranches'],
        message: `Max branches (${val.maxBranches}) cannot be less than the ${val.branches.length} branch(es) configured in Step 2 (including the main branch)`,
      });
    }
    if ((val.adminIsDoctor || val.frontDesk) && val.organizationType !== 'CLINIC') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['organizationType'],
        message: 'The small clinic setup is only for the organization type Clinic',
      });
    }
    if (val.frontDesk && val.frontDesk.email === val.adminEmail) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['frontDesk', 'email'],
        message: 'The doctor and the front desk need different email addresses',
      });
    }
    if (val.frontDesk && val.maxUsers < 2) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['maxUsers'],
        message: 'Max users must be at least 2 for the doctor and the front desk',
      });
    }
    const start = val.licenseStartDate ? new Date(val.licenseStartDate) : new Date();
    const exp = new Date(val.licenseExpiryDate);
    if (Number.isNaN(exp.getTime())) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['licenseExpiryDate'],
        message: 'Valid license expiry date is required',
      });
    } else if (exp.getTime() <= start.getTime()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['licenseExpiryDate'],
        message: 'License expiry date must be after start date',
      });
    }
    if (val.customerCode === PLATFORM_TENANT_CODE) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['customerCode'],
        message: 'Customer code cannot match the platform tenant code',
      });
    }
  });

router.get('/subscription-plans', async (_req, res, next) => {
  try {
    const platformTenant = await prisma.tenant.findUnique({ where: { code: PLATFORM_TENANT_CODE } });
    const setting = platformTenant
      ? await prisma.systemSetting.findUnique({
          where: { tenantId_key: { tenantId: platformTenant.id, key: 'platform_subscription_plans_config' } },
        })
      : null;
    const saved = setting?.value ? JSON.parse(setting.value) : {};
    const plans = (['STANDARD', 'PREMIUM', 'CUSTOM'] as const).map((id) => ({
      ...SUBSCRIPTION_PLANS[id],
      ...(saved?.plans?.[id] || {}),
      defaultLimits: {
        ...SUBSCRIPTION_PLANS[id].defaultLimits,
        ...(saved?.plans?.[id]?.defaultLimits || {}),
      },
    }));
    const catalog = getCanonicalCatalog();
    const savedModulePricing = saved?.modulePricing || {};
    const modulePricing = catalog.map((m: any) => ({
      moduleId: m.id,
      name: m.name,
      category: m.category || 'General',
      description: savedModulePricing[m.id]?.description ?? m.description ?? '',
      monthlyPrice: m.id === 'foundation' ? 0 : Number(savedModulePricing[m.id]?.monthlyPrice ?? saved?.modulePrices?.[m.id] ?? 0),
      yearlyPrice: m.id === 'foundation' ? 0 : Number(savedModulePricing[m.id]?.yearlyPrice ?? 0),
      setupFee: m.id === 'foundation' ? 0 : Number(savedModulePricing[m.id]?.setupFee ?? 0),
      isActive: m.id === 'foundation' ? true : (savedModulePricing[m.id]?.isActive ?? true),
    }));
    res.json({
      success: true,
      data: {
        plans,
        modulePrices: saved?.modulePrices || {},
        modulePricing,
        pricingHistory: Array.isArray(saved?.pricingHistory) ? saved.pricingHistory : [],
        catalog,
      },
    });
  } catch (error) {
    next(error);
  }
});

const saveSubscriptionPlansHandler = async (req: any, res: any, next: any) => {
  try {
    const platformTenant = await prisma.tenant.findUnique({ where: { code: PLATFORM_TENANT_CODE } });
    if (!platformTenant) {
      throw AppError.notFound('Platform tenant not found');
    }
    const existing = await prisma.systemSetting.findUnique({
      where: { tenantId_key: { tenantId: platformTenant.id, key: 'platform_subscription_plans_config' } },
    });
    const prev = existing?.value ? JSON.parse(existing.value) : {};
    const { plans, modulePrices, modulePricing, historyNote } = req.body || {};
    const historyEntry = {
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      updatedBy: req.user?.email || 'Super Admin',
      note: historyNote || 'Updated plans & module pricing configuration',
    };
    const pricingHistory = [historyEntry, ...(Array.isArray(prev.pricingHistory) ? prev.pricingHistory : [])].slice(0, 50);
    const value = {
      plans: plans ?? prev.plans ?? {},
      modulePrices: modulePrices ?? prev.modulePrices ?? {},
      modulePricing: modulePricing ?? prev.modulePricing ?? {},
      pricingHistory,
    };
    const serializedValue = JSON.stringify(value);
    await prisma.systemSetting.upsert({
      where: { tenantId_key: { tenantId: platformTenant.id, key: 'platform_subscription_plans_config' } },
      update: { value: serializedValue },
      create: { tenantId: platformTenant.id, key: 'platform_subscription_plans_config', value: serializedValue },
    });
    res.json({ success: true, data: value });
  } catch (error) {
    next(error);
  }
};

router.put('/subscription-plans', saveSubscriptionPlansHandler);
router.post('/subscription-plans', saveSubscriptionPlansHandler);

router.post('/customers/onboard', async (req, res, next) => {
  try {
    const input = OnboardCustomerSchema.parse(req.body);

    // Check duplicate customer code & admin email
    const [existingTenant, existingUser] = await Promise.all([
      prisma.tenant.findUnique({ where: { code: input.customerCode } }),
      prisma.user.findFirst({
        where: { email: { in: [input.adminEmail, ...(input.frontDesk ? [input.frontDesk.email] : [])] } },
        select: { email: true },
      }),
    ]);

    if (existingTenant) {
      throw AppError.conflict(`Customer code "${input.customerCode}" is already registered`);
    }
    if (existingUser) {
      throw AppError.conflict(`User email "${existingUser.email}" is already registered`);
    }

    // Resolve modules + dependencies
    const resolved = resolver.resolveDependencies(input.modules);
    const enabledSet = new Set<string>(['foundation', ...resolved.enabled]);
    const allModules = resolver.getAllModules();

    // Role permissions come from the standard role definitions, never from another
    // customer's tenant: the Hospital Admin gets the administrative set only.
    const rolePermMap = new Map<string, string[]>();
    for (const roleName of STANDARD_ROLE_NAMES) {
      rolePermMap.set(roleName, await standardRolePermissionIds(prisma, roleName));
    }

    const passwordHash = await authService.hashPassword(input.adminPassword);
    const frontDeskPasswordHash = input.frontDesk ? await authService.hashPassword(input.frontDesk.password) : '';
    const keys = getPlatformSigningKeys();

    const issuedAt = input.licenseStartDate
      ? new Date(input.licenseStartDate).toISOString()
      : new Date().toISOString();
    const expiresAt = new Date(input.licenseExpiryDate).toISOString();

    const planCfg = getSubscriptionPlan(input.subscriptionPlan);
    const resolvedMaxBranches =
      input.subscriptionPlan === 'STANDARD'
        ? 1
        : (input.maxBranches ?? Math.max(planCfg.defaultLimits.maxBranches, input.branches.length));

    const licensePayload: LicensePayload = {
      clientId: input.customerCode,
      clientName: input.organizationName,
      tier: input.subscriptionPlan.toLowerCase(),
      modules: Array.from(enabledSet),
      limits: {
        maxUsers: input.maxUsers,
        maxBeds: input.maxBeds,
        maxHospitals: input.maxHospitals,
        maxBranches: resolvedMaxBranches,
        storageGb: input.storageGb ?? planCfg.defaultLimits.storageGb,
        customPrice: input.customPrice ?? planCfg.pricePerMonth,
      } as any,
      issuedAt,
      expiresAt,
      gracePeriodDays: input.gracePeriodDays,
    };

    const signedLicense = issueLicense(licensePayload, keys.privateKey, keys.publicKey);
    const departmentsToCreate =
      input.departments && input.departments.length > 0
        ? input.departments
        : [
            { name: 'General Medicine', code: 'GEN', type: 'CLINICAL' as const },
            { name: 'Emergency Department', code: 'ER', type: 'EMERGENCY' as const },
          ];

    const standardRoleNames = STANDARD_ROLE_NAMES;

    const created = await prisma.$transaction(async (tx) => {
      const tenant = await (tx.tenant as any).create({
        data: {
          name: input.organizationName,
          code: input.customerCode,
          isActive: input.activateImmediately,
          status: input.activateImmediately ? 'ACTIVE' : 'INACTIVE',
          organizationType: input.organizationType,
          contactPerson: input.contactPerson,
          contactEmail: input.contactEmail,
          contactPhone: input.contactPhone,
          brandColor: input.brandColor,
        },
      });

      const hospital = await (tx.hospital as any).create({
        data: {
          tenantId: tenant.id,
          name: input.hospitalName,
          legalName: input.organizationName,
          legalEntityName: input.organizationName,
          email: input.contactEmail,
          phone: input.contactPhone,
          address: input.address,
          city: input.city,
          state: input.state,
          country: input.country,
          postalCode: input.postalCode || null,
          timezone: input.timezone,
          currency: input.currency,
          isActive: input.activateImmediately,
        },
      });

      const createdBranches: any[] = [];
      for (const b of input.branches) {
        const branch = await tx.branch.create({
          data: {
            hospitalId: hospital.id,
            name: b.name,
            code: b.code,
            address: b.address || `${input.address}, ${b.city || input.city}`,
            isActive: true,
          },
        });
        createdBranches.push(branch);
      }

      const primaryBranch = createdBranches[0];
      let primaryDept: any = null;
      let primaryClinicalDept: any = null;
      for (const d of departmentsToCreate) {
        const dept = await tx.department.create({
          data: {
            branchId: primaryBranch.id,
            name: d.name,
            code: d.code,
            type: d.type,
          },
        });
        if (!primaryDept) primaryDept = dept;
        if (!primaryClinicalDept && d.type === 'CLINICAL') primaryClinicalDept = dept;
      }

      await tx.hospitalSetting.createMany({
        data: [
          { hospitalId: hospital.id, key: 'hospital.displayName', value: input.hospitalName },
          { hospitalId: hospital.id, key: 'hospital.brandColor', value: input.brandColor || '#0284c7' },
          { hospitalId: hospital.id, key: 'hospital.phone', value: input.contactPhone },
          { hospitalId: hospital.id, key: 'hospital.email', value: input.contactEmail },
          { hospitalId: hospital.id, key: 'hospital.address', value: input.address },
        ],
      });

      await tx.tenantEntitlement.createMany({
        data: allModules.map((m) => ({
          tenantId: tenant.id,
          moduleId: m.id,
          enabled: enabledSet.has(m.id),
        })),
      });

      const roleIds = new Map<string, string>();
      for (const roleName of standardRoleNames) {
        const role = await tx.role.create({
          data: {
            tenantId: tenant.id,
            name: roleName,
            isSystem: true,
          },
        });
        roleIds.set(roleName, role.id);
        const permIds = rolePermMap.get(roleName) || [];
        if (permIds.length > 0) {
          await tx.rolePermission.createMany({
            data: permIds.map((permissionId) => ({ roleId: role.id, permissionId })),
            skipDuplicates: true,
          });
        }
      }

      const adminUser = await tx.user.create({
        data: {
          tenantId: tenant.id,
          email: input.adminEmail,
          passwordHash,
          firstName: input.adminFirstName,
          lastName: input.adminLastName,
          isActive: input.activateImmediately,
        },
      });

      const adminRoles = input.adminIsDoctor ? CLINIC_DOCTOR_ROLES : (['Hospital Admin'] as const);
      await tx.userRole.createMany({
        data: adminRoles.map((name) => ({ userId: adminUser.id, roleId: roleIds.get(name)! })),
      });

      await tx.staff.create({
        data: {
          userId: adminUser.id,
          branchId: primaryBranch.id,
          departmentId: primaryDept.id,
          designation: input.adminIsDoctor ? 'Doctor' : 'Hospital Admin',
        },
      });

      if (input.adminIsDoctor) {
        await ensureDoctorProfile(tx, adminUser.id, {
          branchId: primaryBranch.id,
          departmentId: (primaryClinicalDept || primaryDept).id,
          doctorType: 'CLINIC',
          accessAreas: enabledSet.has('telemedicine') ? ['TELEMEDICINE'] : [],
        });
      }

      let frontDeskUser: { id: string; email: string } | null = null;
      if (input.frontDesk) {
        frontDeskUser = await tx.user.create({
          data: {
            tenantId: tenant.id,
            email: input.frontDesk.email,
            passwordHash: frontDeskPasswordHash,
            firstName: input.frontDesk.firstName,
            lastName: input.frontDesk.lastName,
            isActive: input.activateImmediately,
          },
          select: { id: true, email: true },
        });
        const userId = frontDeskUser.id;
        await tx.userRole.createMany({
          data: CLINIC_FRONT_DESK_ROLES.map((name) => ({ userId, roleId: roleIds.get(name)! })),
        });
        await tx.staff.create({
          data: {
            userId,
            branchId: primaryBranch.id,
            departmentId: primaryDept.id,
            designation: 'Front Desk',
          },
        });
      }

      await tx.systemSetting.createMany({
        data: [
          { tenantId: tenant.id, key: 'license_signed_json', value: JSON.stringify(signedLicense) },
          { tenantId: tenant.id, key: 'license_public_key', value: keys.publicKey },
          { tenantId: tenant.id, key: 'license_private_key', value: keys.privateKey },
        ],
      });

      await seedHospitalStarterMasters(tx, {
        tenantId: tenant.id,
        hospitalId: hospital.id,
        branchId: primaryBranch.id,
        enabledModules: enabledSet,
        maxBeds: input.maxBeds,
      });

      await tx.dataProcessingAgreement.create({
        data: {
          tenantId: tenant.id,
          dpaVersion: '1.0',
          status: 'DRAFT',
          permittedPurposes:
            'Hospital HMS hosting, clinical workflow processing, backups, and security monitoring strictly on Hospital Data Fiduciary instructions.',
          subprocessorsApproved: true,
        },
      });

      return { tenant, hospital, branches: createdBranches, adminUser, frontDeskUser };
    }, { maxWait: 15000, timeout: 60000 });

    await recordPlatformAudit(
      req.tenantId!,
      req.user?.userId,
      'PLATFORM_ONBOARD_CUSTOMER',
      'CustomerTenant',
      created.tenant.id,
      {
        customerCode: created.tenant.code,
        organizationName: created.tenant.name,
        organizationType: input.organizationType,
        enabledModules: Array.from(enabledSet),
        adminEmail: created.adminUser.email,
        ...(input.adminIsDoctor ? { adminIsDoctor: true } : {}),
        ...(created.frontDeskUser ? { frontDeskEmail: created.frontDeskUser.email } : {}),
        expiresAt,
      },
      undefined,
      req.ip,
      req.headers['user-agent'] as string
    );

    clearEntitlementsCache(created.tenant.id);

    res.status(201).json({
      success: true,
      data: {
        tenantId: created.tenant.id,
        tenantCode: created.tenant.code,
        organizationName: created.tenant.name,
        organizationType: input.organizationType,
        status: created.tenant.status,
        hospitalId: created.hospital.id,
        hospitalName: created.hospital.name,
        branches: created.branches.map((b: any) => ({ id: b.id, name: b.name, code: b.code })),
        enabledModules: Array.from(enabledSet),
        autoEnabledDependencies: resolved.autoEnabled,
        adminUser: {
          id: created.adminUser.id,
          email: created.adminUser.email,
          firstName: created.adminUser.firstName,
          lastName: created.adminUser.lastName,
        },
        frontDeskUser: created.frontDeskUser,
        license: {
          status: evaluateTenantLicense(JSON.stringify(signedLicense)).status,
          issuedAt,
          expiresAt,
          gracePeriodDays: input.gracePeriodDays,
          limits: licensePayload.limits,
        },
      },
    });
  } catch (err: any) {
    if (err instanceof AppError || err instanceof z.ZodError) {
      return next(err);
    }
    const failureRefId = `PROV-${Date.now().toString(36).toUpperCase()}-${crypto.randomInt(100, 999)}`;
    console.error(`[ONBOARD_FAILURE] ref=${failureRefId}`, {
      code: err?.code,
      message: err?.message,
      meta: err?.meta,
      customerCode: req.body?.customerCode,
      adminEmail: req.body?.adminEmail,
    });

    if (req.tenantId) {
      recordPlatformAudit(
        req.tenantId,
        req.user?.userId,
        'PLATFORM_ONBOARD_FAILED',
        'CustomerTenant',
        failureRefId,
        {
          failureRefId,
          customerCode: req.body?.customerCode,
          organizationName: req.body?.organizationName,
          adminEmail: req.body?.adminEmail,
          errorCode: err?.code || 'INTERNAL_ERROR',
          errorMessage: err?.message || 'Provisioning transaction failed',
        },
        undefined,
        req.ip,
        req.headers['user-agent'] as string
      ).catch(() => {});
    }

    if (err?.code === 'P2002') {
      const target = Array.isArray(err?.meta?.target) ? err.meta.target.join(', ') : String(err?.meta?.target || 'record');
      return next(
        AppError.conflict(
          `Duplicate record conflict on ${target} (Ref: ${failureRefId}). Check Hospitals & Clinics to see if the customer was already created.`
        )
      );
    }

    return next(
      new AppError(
        500,
        `Provisioning failed (Ref: ${failureRefId}). Your data was rolled back safely — check Hospitals & Clinics before retrying.`,
        'PROVISIONING_FAILED',
        [
          {
            field: 'referenceId',
            message: `Reference ID: ${failureRefId} (Retry-safe: check Hospitals & Clinics before retrying)`,
          },
        ]
      )
    );
  }
});

// ==========================================
// 5. CUSTOMER UPDATE & LIFECYCLE
// ==========================================

const UpdateCustomerSchema = z.object({
  organizationName: orgNameSchema('Organization name').optional(),
  organizationType: z.enum(['HOSPITAL', 'CLINIC', 'DIAGNOSTIC_CENTRE']).optional(),
  contactPerson: personNameSchema('Contact person').optional(),
  contactEmail: emailSchema('Contact email').optional(),
  contactPhone: indianMobileSchema('Contact phone').optional(),
  brandColor: z.string().trim().optional(),
  hospitalName: orgNameSchema('Hospital name').optional(),
  city: freeTextSchema(2, 80, 'City').optional(),
  state: freeTextSchema(2, 80, 'State').optional(),
  timezone: z.string().trim().optional(),
  currency: z.string().trim().optional(),
});

router.put('/customers/:tenantId', async (req, res, next) => {
  try {
    const { tenantId } = req.params;
    const input = UpdateCustomerSchema.parse(req.body);

    const existing = await prisma.tenant.findUnique({
      where: { id: tenantId },
      include: { hospitals: true },
    });
    if (!existing || existing.code === PLATFORM_TENANT_CODE) {
      throw AppError.notFound('Customer tenant not found');
    }

    const updated = await prisma.$transaction(async (tx) => {
      const tenant = await (tx.tenant as any).update({
        where: { id: tenantId },
        data: {
          ...(input.organizationName ? { name: input.organizationName } : {}),
          ...(input.organizationType ? { organizationType: input.organizationType } : {}),
          ...(input.contactPerson ? { contactPerson: input.contactPerson } : {}),
          ...(input.contactEmail ? { contactEmail: input.contactEmail } : {}),
          ...(input.contactPhone ? { contactPhone: input.contactPhone } : {}),
          ...(input.brandColor ? { brandColor: input.brandColor } : {}),
        },
      });

      if (existing.hospitals[0]) {
        await tx.hospital.update({
          where: { id: existing.hospitals[0].id },
          data: {
            ...(input.hospitalName ? { name: input.hospitalName } : {}),
            ...(input.city ? { city: input.city } : {}),
            ...(input.state ? { state: input.state } : {}),
            ...(input.timezone ? { timezone: input.timezone } : {}),
            ...(input.currency ? { currency: input.currency } : {}),
            ...(input.contactEmail ? { email: input.contactEmail } : {}),
            ...(input.contactPhone ? { phone: input.contactPhone } : {}),
          },
        });
      }

      return tenant;
    });

    await recordPlatformAudit(
      req.tenantId!,
      req.user?.userId,
      'PLATFORM_UPDATE_CUSTOMER',
      'CustomerTenant',
      tenantId,
      input,
      { name: existing.name },
      req.ip,
      req.headers['user-agent'] as string
    );

    res.json({ success: true, data: updated });
  } catch (err) {
    next(err);
  }
});

async function transitionCustomerStatus(
  tenantId: string,
  targetStatus: 'ACTIVE' | 'SUSPENDED' | 'INACTIVE',
  reason: string | undefined,
  actorUserId: string | undefined,
  platformTenantId: string,
  ip?: string,
  ua?: string
) {
  const existing: any = await prisma.tenant.findUnique({ where: { id: tenantId } });
  if (!existing || existing.code === PLATFORM_TENANT_CODE) {
    throw AppError.notFound('Customer tenant not found');
  }

  const isActive = targetStatus === 'ACTIVE';
  const updated = await prisma.$transaction(async (tx) => {
    const t = await (tx.tenant as any).update({
      where: { id: tenantId },
      data: {
        status: targetStatus,
        isActive,
        suspendedAt: targetStatus === 'SUSPENDED' ? new Date() : null,
        suspendedReason: targetStatus === 'SUSPENDED' ? reason || 'Suspended by Atriowings Platform Admin' : null,
      },
    });

    if (!isActive) {
      await tx.session.deleteMany({
        where: { user: { tenantId } },
      });
    }
    return t;
  });

  invalidateAuthCaches({ tenantId });

  await recordPlatformAudit(
    platformTenantId,
    actorUserId,
    `PLATFORM_CUSTOMER_${targetStatus}`,
    'CustomerTenant',
    tenantId,
    { status: targetStatus, reason: reason || null },
    { status: existing.status || (existing.isActive ? 'ACTIVE' : 'INACTIVE') },
    ip,
    ua
  );

  return updated;
}

router.post('/customers/:tenantId/activate', async (req, res, next) => {
  try {
    const updated = await transitionCustomerStatus(
      req.params.tenantId,
      'ACTIVE',
      undefined,
      req.user?.userId,
      req.tenantId!,
      req.ip,
      req.headers['user-agent'] as string
    );
    res.json({ success: true, data: updated });
  } catch (err) {
    next(err);
  }
});

router.post('/customers/:tenantId/suspend', async (req, res, next) => {
  try {
    const reason = sanitizeText(req.body?.reason || '');
    const updated = await transitionCustomerStatus(
      req.params.tenantId,
      'SUSPENDED',
      reason || 'Suspended by Platform Admin',
      req.user?.userId,
      req.tenantId!,
      req.ip,
      req.headers['user-agent'] as string
    );
    res.json({ success: true, data: updated });
  } catch (err) {
    next(err);
  }
});

router.post('/customers/:tenantId/deactivate', async (req, res, next) => {
  try {
    const reason = sanitizeText(req.body?.reason || '');
    const updated = await transitionCustomerStatus(
      req.params.tenantId,
      'INACTIVE',
      reason || 'Deactivated by Platform Admin',
      req.user?.userId,
      req.tenantId!,
      req.ip,
      req.headers['user-agent'] as string
    );
    res.json({ success: true, data: updated });
  } catch (err) {
    next(err);
  }
});

router.post('/customers/:tenantId/users/:userId/reset-password', async (req, res, next) => {
  try {
    const { tenantId, userId } = req.params;
    const { password, resetMfa } = z
      .object({
        password: z.string().min(8, 'Password must be at least 8 characters').max(128),
        // For an admin who also lost the phone used for two-step login
        resetMfa: z.boolean().default(false),
      })
      .parse(req.body);

    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { id: true, code: true },
    });
    if (!tenant || tenant.code === PLATFORM_TENANT_CODE) {
      throw AppError.notFound('Customer tenant not found');
    }

    const existing = await prisma.user.findFirst({
      where: { id: userId, tenantId },
      select: { id: true, email: true, firstName: true, lastName: true },
    });
    if (!existing) {
      throw AppError.notFound('User not found in this hospital organization');
    }

    const passwordHash = await authService.hashPassword(password);
    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: existing.id },
        data: { passwordHash },
      });
      await tx.session.deleteMany({ where: { userId: existing.id } });
      if (resetMfa) await tx.userMfa.deleteMany({ where: { userId: existing.id } });
      await tx.auditLog.create({
        data: {
          tenantId,
          userId: req.user?.userId || null,
          action: 'PLATFORM_RESET_USER_PASSWORD',
          entity: 'User',
          entityId: existing.id,
          after: { targetEmail: existing.email, resetByPlatformAdmin: true, mfaReset: resetMfa },
          ipAddress: req.ip || null,
          userAgent: (req.headers['user-agent'] as string) || null,
        },
      });
    });

    await authService.revokeUserTokensPersistent(existing.id);

    res.json({
      success: true,
      message: `Password reset for ${existing.email}. Active sessions were signed out.`,
    });
  } catch (err) {
    next(err);
  }
});

// ==========================================
// 6. CUSTOMER MODULES & LICENSE MANAGEMENT
// ==========================================

const UpdateModulesSchema = z.object({
  modules: z.array(z.string().trim()).min(1, 'At least one module is required'),
});

router.put('/customers/:tenantId/modules', async (req, res, next) => {
  try {
    const { tenantId } = req.params;
    const { modules } = UpdateModulesSchema.parse(req.body);

    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant || tenant.code === PLATFORM_TENANT_CODE) {
      throw AppError.notFound('Customer tenant not found');
    }

    const beforeEntitlements = await prisma.tenantEntitlement.findMany({
      where: { tenantId, enabled: true },
      select: { moduleId: true },
    });

    const resolved = resolver.resolveDependencies(modules);
    const enabledSet = new Set<string>(['foundation', ...resolved.enabled]);
    const allModules = resolver.getAllModules();

    await prisma.$transaction(async (tx) => {
      for (const m of allModules) {
        await tx.tenantEntitlement.upsert({
          where: { tenantId_moduleId: { tenantId, moduleId: m.id } },
          update: { enabled: enabledSet.has(m.id) },
          create: { tenantId, moduleId: m.id, enabled: enabledSet.has(m.id) },
        });
      }

      // Sync signed license payload if tenant already has a license
      const existingLicSetting = await tx.systemSetting.findFirst({
        where: { tenantId, key: 'license_signed_json' },
      });
      if (existingLicSetting?.value) {
        try {
          const parsed = JSON.parse(existingLicSetting.value) as SignedLicense & {
            revoked?: boolean;
            revokedReason?: string;
          };
          const privSetting = await tx.systemSetting.findFirst({
            where: { tenantId, key: 'license_private_key' },
          });
          const keys = hasConfiguredPlatformKeys()
            ? getPlatformSigningKeys()
            : privSetting?.value
            ? { privateKey: privSetting.value, publicKey: parsed.publicKey }
            : getPlatformSigningKeys();

          const updatedPayload: LicensePayload = {
            ...parsed.payload,
            modules: Array.from(enabledSet),
          };
          const reSigned = issueLicense(updatedPayload, keys.privateKey, keys.publicKey);
          const updatedLicObj = parsed.revoked
            ? {
                ...reSigned,
                revoked: true,
                ...(parsed.revokedReason ? { revokedReason: parsed.revokedReason } : {}),
              }
            : reSigned;
          await tx.systemSetting.update({
            where: { id: existingLicSetting.id },
            data: { value: JSON.stringify(updatedLicObj) },
          });
        } catch {
          // If license JSON was corrupt, leave entitlement update intact
        }
      }
    });

    clearEntitlementsCache(tenantId);
    entitlementService.invalidateCache(tenantId);
    invalidateLicenseCache(tenantId);
    void invalidateTenantCache(tenantId);

    await recordPlatformAudit(
      req.tenantId!,
      req.user?.userId,
      'PLATFORM_MODULES_UPDATED',
      'CustomerTenant',
      tenantId,
      { enabledModules: Array.from(enabledSet), autoEnabled: resolved.autoEnabled },
      { enabledModules: beforeEntitlements.map((e) => e.moduleId) },
      req.ip,
      req.headers['user-agent'] as string
    );

    res.json({
      success: true,
      data: {
        tenantId,
        enabledModules: Array.from(enabledSet),
        autoEnabled: resolved.autoEnabled,
      },
    });
  } catch (err) {
    next(err);
  }
});

const UpdateLicenseSchema = z.object({
  expiresAt: z.string().optional(),
  gracePeriodDays: z.coerce.number().int().min(0).max(90).default(14),
  maxUsers: z.coerce.number().int().min(1).max(100000).default(100),
  maxBeds: z.coerce.number().int().min(0).max(50000).default(200),
  maxHospitals: z.coerce.number().int().min(1).max(100).default(1),
  maxBranches: z.coerce.number().int().min(1).max(1000).optional(),
  revoke: z.boolean().optional().default(false),
  revokeReason: z.string().optional(),
});

router.put('/customers/:tenantId/license', async (req, res, next) => {
  try {
    const { tenantId } = req.params;
    const input = UpdateLicenseSchema.parse(req.body);

    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      include: { entitlements: { select: { moduleId: true, enabled: true } } },
    });
    if (!tenant || tenant.code === PLATFORM_TENANT_CODE) {
      throw AppError.notFound('Customer tenant not found');
    }

    if (!input.revoke && !input.expiresAt) {
      throw AppError.badRequest('License expiry date is required');
    }

    const licensedModules = (await loadEnabledModules([tenant])).get(tenant.id) || [];

    const expDate = input.expiresAt ? new Date(input.expiresAt) : new Date();
    if (Number.isNaN(expDate.getTime())) {
      throw AppError.badRequest('Invalid license expiry date');
    }

    const useEnvPlatformKeys = hasConfiguredPlatformKeys();
    const existingPriv = useEnvPlatformKeys
      ? null
      : await prisma.systemSetting.findFirst({
          where: { tenantId, key: 'license_private_key' },
        });
    const existingPub = useEnvPlatformKeys
      ? null
      : await prisma.systemSetting.findFirst({
          where: { tenantId, key: 'license_public_key' },
        });
    const keys =
      existingPriv?.value && existingPub?.value
        ? { privateKey: existingPriv.value, publicKey: existingPub.value }
        : getPlatformSigningKeys();

    let payload: LicensePayload;
    let storedValue: string;

    const existingLicSetting = await prisma.systemSetting.findFirst({
      where: { tenantId, key: 'license_signed_json' },
    });
    let existingParsed: (SignedLicense & { revoked?: boolean; revokedReason?: string }) | null = null;
    if (existingLicSetting?.value) {
      try {
        existingParsed = JSON.parse(existingLicSetting.value);
      } catch {
        existingParsed = null;
      }
    }
    const existingMaxBranches =
      existingParsed?.payload?.limits?.maxBranches ?? existingParsed?.payload?.limits?.branches;
    const resolvedMaxBranches = input.maxBranches ?? existingMaxBranches;

    if (input.revoke) {
      const revokeReason = sanitizeText(input.revokeReason || 'Revoked by Platform Admin');
      if (existingParsed?.payload && existingParsed.signature) {
        payload = existingParsed.payload;
        storedValue = JSON.stringify({
          ...existingParsed,
          revoked: true,
          revokedReason: revokeReason,
        });
      } else {
        payload = {
          clientId: tenant.code,
          clientName: tenant.name,
          modules: licensedModules,
          limits: {
            maxUsers: input.maxUsers,
            maxBeds: input.maxBeds,
            maxHospitals: input.maxHospitals,
            ...(resolvedMaxBranches !== undefined ? { maxBranches: resolvedMaxBranches } : {}),
          },
          issuedAt: new Date().toISOString(),
          expiresAt: expDate.toISOString(),
          gracePeriodDays: input.gracePeriodDays,
        };
        const signed = issueLicense(payload, keys.privateKey, keys.publicKey);
        storedValue = JSON.stringify({ ...signed, revoked: true, revokedReason: revokeReason });
      }
    } else {
      payload = {
        clientId: tenant.code,
        clientName: tenant.name,
        modules: licensedModules,
        limits: {
          maxUsers: input.maxUsers,
          maxBeds: input.maxBeds,
          maxHospitals: input.maxHospitals,
          ...(resolvedMaxBranches !== undefined ? { maxBranches: resolvedMaxBranches } : {}),
        },
        issuedAt: new Date().toISOString(),
        expiresAt: expDate.toISOString(),
        gracePeriodDays: input.gracePeriodDays,
      };
      const signed = issueLicense(payload, keys.privateKey, keys.publicKey);
      storedValue = JSON.stringify(signed);
    }

    await prisma.$transaction(async (tx) => {
      const settingsToSave: Array<[string, string]> = [
        ['license_signed_json', storedValue],
        ['license_public_key', keys.publicKey],
      ];
      if (!useEnvPlatformKeys) {
        settingsToSave.push(['license_private_key', keys.privateKey]);
      }
      for (const [k, v] of settingsToSave) {
        const existing = await tx.systemSetting.findFirst({ where: { tenantId, key: k } });
        if (existing) {
          await tx.systemSetting.update({ where: { id: existing.id }, data: { value: v } });
        } else {
          await tx.systemSetting.create({ data: { tenantId, key: k, value: v } });
        }
      }
    });

    await recordPlatformAudit(
      req.tenantId!,
      req.user?.userId,
      input.revoke ? 'PLATFORM_LICENSE_REVOKED' : 'PLATFORM_LICENSE_RENEWED',
      'CustomerTenant',
      tenantId,
      { expiresAt: payload.expiresAt, gracePeriodDays: input.gracePeriodDays, limits: payload.limits, revoked: input.revoke },
      undefined,
      req.ip,
      req.headers['user-agent'] as string
    );

    invalidateLicenseCache(tenantId);
    res.json({
      success: true,
      data: evaluateTenantLicense(storedValue),
    });
  } catch (err) {
    next(err);
  }
});

// ==========================================
// 7. LICENSES, BRANCHES, PLATFORM USERS, ACTIVITY, SETTINGS
// ==========================================

router.get('/licenses', async (req, res, next) => {
  try {
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : '';
    const excludeTest = String(req.query.excludeTest || '').toLowerCase() === 'true' || req.query.excludeTest === '1';

    const where: any = { code: { not: PLATFORM_TENANT_CODE } };
    if (excludeTest) {
      where.NOT = {
        OR: [
          { code: { contains: 'QA', mode: 'insensitive' } },
          { code: { contains: 'TEST', mode: 'insensitive' } },
          { code: { contains: 'DEMO', mode: 'insensitive' } },
          { name: { contains: 'QA ', mode: 'insensitive' } },
          { name: { contains: 'Test', mode: 'insensitive' } },
          { name: { contains: 'Smoke', mode: 'insensitive' } },
          { name: { contains: 'Verify', mode: 'insensitive' } },
          { name: { contains: 'Recheck', mode: 'insensitive' } },
          { name: { contains: 'Handover', mode: 'insensitive' } },
        ],
      };
    }

    const tenants = await prisma.tenant.findMany({
      where,
      include: {
        systemSettings: { where: { key: 'license_signed_json' }, select: { value: true } },
        entitlements: { select: { moduleId: true, enabled: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    const modulesByTenant = await loadEnabledModules(tenants);
    const allRows = tenants.map((t: any) => ({
      tenantId: t.id,
      tenantCode: t.code,
      organizationName: t.name,
      organizationType: t.organizationType || 'HOSPITAL',
      accountStatus: t.status || (t.isActive ? 'ACTIVE' : 'INACTIVE'),
      enabledModulesCount: (modulesByTenant.get(t.id) || []).length,
      ...evaluateTenantLicense(t.systemSettings?.[0]?.value),
    }));

    const summary = {
      total: allRows.length,
      valid: allRows.filter((r) => r.status === 'VALID').length,
      expiringSoon: allRows.filter((r) => r.status === 'EXPIRING_SOON').length,
      gracePeriod: allRows.filter((r) => r.status === 'GRACE_PERIOD').length,
      expired: allRows.filter((r) => r.status === 'EXPIRED').length,
      revoked: allRows.filter((r) => r.status === 'REVOKED').length,
      invalid: allRows.filter((r) => r.status === 'INVALID').length,
      missing: allRows.filter((r) => r.status === 'MISSING').length,
    };

    const data = allRows.filter((row) => {
      if (statusFilter && row.status !== statusFilter) return false;
      if (search) {
        const hay = `${row.organizationName} ${row.tenantCode}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    res.json({ success: true, data, summary });
  } catch (err) {
    next(err);
  }
});

router.get('/branches', async (req, res, next) => {
  try {
    const tenantId = (req.query.tenantId as string | undefined)?.trim();
    const search = (req.query.search as string | undefined)?.trim();
    const page = Math.max(1, parseInt((req.query.page as string) || '1', 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt((req.query.limit as string) || '50', 10) || 50));
    const skip = (page - 1) * limit;

    const where: any = {
      hospital: {
        tenant: {
          code: { not: PLATFORM_TENANT_CODE },
          ...(tenantId ? { id: tenantId } : {}),
        },
      },
      ...(search
        ? {
            OR: [
              { code: { contains: search, mode: 'insensitive' } },
              { name: { contains: search, mode: 'insensitive' } },
              { address: { contains: search, mode: 'insensitive' } },
              { hospital: { name: { contains: search, mode: 'insensitive' } } },
              { hospital: { city: { contains: search, mode: 'insensitive' } } },
              { hospital: { tenant: { name: { contains: search, mode: 'insensitive' } } } },
              { hospital: { tenant: { code: { contains: search, mode: 'insensitive' } } } },
            ],
          }
        : {}),
    };

    const [branches, total] = await Promise.all([
      prisma.branch.findMany({
        where,
        include: {
          hospital: {
            select: {
              id: true,
              name: true,
              tenantId: true,
              tenant: { select: { name: true, code: true } },
            },
          },
          _count: { select: { departments: true, staff: true, doctors: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      prisma.branch.count({ where }),
    ]);

    res.json({
      success: true,
      data: branches,
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (err) {
    next(err);
  }
});

router.post('/customers/:tenantId/branches', async (req, res, next) => {
  try {
    const { tenantId } = req.params;
    const input = BranchInputSchema.parse(req.body);

    const hospital = await prisma.hospital.findFirst({ where: { tenantId } });
    if (!hospital) {
      throw AppError.notFound('Hospital not found for this customer');
    }

    const existingCode = await prisma.branch.findFirst({
      where: { hospitalId: hospital.id, code: input.code },
      select: { id: true },
    });
    if (existingCode) {
      throw AppError.conflict(`Branch code "${input.code}" already exists for this organization`);
    }

    if (input.isActive !== false) {
      const activeBranchCount = await prisma.branch.count({
        where: { hospitalId: hospital.id, isActive: true },
      });
      await enforceLicenseQuota(tenantId, 'branches', activeBranchCount);
    }

    const branchAddress =
      input.address && input.city && !input.address.toUpperCase().includes(input.city.toUpperCase())
        ? `${input.address}, ${input.city}`
        : input.address || input.city || hospital.address;

    const branch = await prisma.$transaction(async (tx) => {
      const createdBranch = await tx.branch.create({
        data: {
          hospitalId: hospital.id,
          name: input.name,
          code: input.code,
          address: branchAddress,
          contact: input.phone || hospital.phone || null,
          isActive: input.isActive ?? true,
        },
      });

      if (input.departments && input.departments.length > 0) {
        await tx.department.createMany({
          data: input.departments.map((d) => ({
            branchId: createdBranch.id,
            name: d.name,
            code: d.code,
            type: d.type,
            isActive: true,
          })),
        });
      }

      return createdBranch;
    });

    await recordPlatformAudit(
      req.tenantId!,
      req.user?.userId,
      'PLATFORM_BRANCH_CREATED',
      'Branch',
      branch.id,
      {
        tenantId,
        hospitalId: hospital.id,
        name: branch.name,
        code: branch.code,
        isActive: branch.isActive,
        departmentsCount: input.departments?.length ?? 0,
      },
      undefined,
      req.ip,
      req.headers['user-agent'] as string
    );

    res.status(201).json({ success: true, data: branch });
  } catch (err) {
    next(err);
  }
});

router.put('/customers/:tenantId/branches/:branchId', async (req, res, next) => {
  try {
    const { tenantId, branchId } = req.params;
    const input = BranchUpdateSchema.parse(req.body);

    const existing = await prisma.branch.findFirst({
      where: {
        id: branchId,
        hospital: { tenantId },
      },
    });
    if (!existing) {
      throw AppError.notFound('Branch not found for this customer');
    }

    if (input.isActive === true && !existing.isActive) {
      const activeBranchCount = await prisma.branch.count({
        where: { hospitalId: existing.hospitalId, isActive: true },
      });
      await enforceLicenseQuota(tenantId, 'branches', activeBranchCount);
    }

    if (input.code && input.code !== existing.code) {
      const duplicate = await prisma.branch.findFirst({
        where: {
          hospitalId: existing.hospitalId,
          code: input.code,
          id: { not: existing.id },
        },
        select: { id: true },
      });
      if (duplicate) {
        throw AppError.conflict(`Branch code "${input.code}" already exists for this organization`);
      }
    }

    const updated = await prisma.branch.update({
      where: { id: existing.id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.code !== undefined ? { code: input.code } : {}),
        ...(input.address !== undefined ? { address: input.address } : {}),
        ...(input.contact !== undefined ? { contact: input.contact || null } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      },
    });

    await recordPlatformAudit(
      req.tenantId!,
      req.user?.userId,
      'PLATFORM_BRANCH_UPDATED',
      'Branch',
      updated.id,
      {
        tenantId,
        hospitalId: existing.hospitalId,
        name: updated.name,
        code: updated.code,
        isActive: updated.isActive,
      },
      undefined,
      req.ip,
      req.headers['user-agent'] as string
    );

    res.json({ success: true, data: updated });
  } catch (err) {
    next(err);
  }
});

router.get('/activity', async (req, res, next) => {
  try {
    const page = Math.max(1, parseInt((req.query.page as string) || '1', 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt((req.query.limit as string) || '30', 10) || 30));
    const action = ((req.query.action as string) || '').trim();
    const entityFilter = ((req.query.entity as string) || (req.query.type as string) || '').trim();

    const where: any = { tenantId: req.tenantId! };
    if (action) {
      where.OR = [
        { action: { contains: action, mode: 'insensitive' } },
        { entity: { contains: action, mode: 'insensitive' } },
      ];
    }
    if (entityFilter) {
      where.entity = { contains: entityFilter, mode: 'insensitive' };
    }

    const [total, logs] = await Promise.all([
      prisma.auditLog.count({ where }),
      prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    const userIds = Array.from(new Set(logs.map((l) => l.userId).filter((x): x is string => Boolean(x))));
    const users = userIds.length
      ? await prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, email: true, firstName: true, lastName: true },
        })
      : [];
    const userMap = new Map(users.map((u) => [u.id, u]));

    res.json({
      success: true,
      data: logs.map((l) => ({
        ...l,
        user: l.userId ? userMap.get(l.userId) || null : null,
      })),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    });
  } catch (err) {
    next(err);
  }
});

// ==========================================
// 8. DPDP COMPLIANCE: PRIVACY OVERVIEW, INCIDENTS (RULE 7), SUBPROCESSORS, DPA
// ==========================================

router.get('/privacy/overview', async (_req, res, next) => {
  try {
    const now = new Date();
    const [
      consentCount,
      withdrawnCount,
      openRequestsCount,
      openIncidentsCount,
      overdueIncidentsCount,
      activeDpaCount,
      totalCustomersCount,
      subprocessorsCount,
      webhookStatus,
    ] = await Promise.all([
      prisma.patientConsent.count({ where: { status: 'GRANTED' } }),
      prisma.patientConsent.count({ where: { status: 'REVOKED' } }),
      prisma.dataPrincipalRequest.count({ where: { status: { in: ['SUBMITTED', 'IN_REVIEW', 'ESCALATED'] } } }),
      prisma.securityIncident.count({ where: { status: { notIn: ['REMEDIATED', 'CLOSED'] } } }),
      prisma.securityIncident.count({
        where: { status: { notIn: ['REMEDIATED', 'CLOSED'] }, dpbNotificationDueAt: { lt: now } },
      }),
      prisma.dataProcessingAgreement.count({ where: { status: { in: ['ACTIVE', 'EXECUTED'] } } }),
      prisma.tenant.count({ where: { code: { not: PLATFORM_TENANT_CODE } } }),
      prisma.subprocessor.count({ where: { isActive: true } }),
      getDpdpWebhookStatus(),
    ]);

    res.json({
      success: true,
      data: {
        consentCount,
        withdrawnCount,
        openRequestsCount,
        openIncidentsCount,
        overdueIncidentsCount,
        activeDpaCount,
        totalCustomersCount,
        pendingDpaCount: Math.max(0, totalCustomersCount - activeDpaCount),
        subprocessorsCount,
        webhookStatus,
        deliveryChannels: {
          webhookConfigured: Boolean((process.env.DPDP_INCIDENT_WEBHOOK_URL || process.env.DPDP_WEBHOOK_URL)?.trim()),
          emailConfigured: Boolean(messageWebhookUrl('EMAIL')),
          smsConfigured: Boolean(messageWebhookUrl('SMS')),
        },
      },
    });
  } catch (err) {
    next(err);
  }
});

router.get('/privacy/webhook-status', async (_req, res, next) => {
  try {
    const status = await getDpdpWebhookStatus();
    res.json({ success: true, data: status });
  } catch (err) {
    next(err);
  }
});

router.post('/privacy/webhook-test-ping', async (req, res, next) => {
  try {
    const entry = await sendDpdpWebhookTestPing(req.tenantId!, req.user?.userId);
    res.json({ success: entry.status === 'SENT', data: entry });
  } catch (err) {
    next(err);
  }
});

router.put('/privacy/webhook-config', async (req, res, next) => {
  try {
    const body = z
      .object({
        webhookUrl: z.string().trim(),
        secret: z.string().optional(),
      })
      .parse(req.body);

    if (body.webhookUrl) {
      let parsed: URL;
      try {
        parsed = new URL(body.webhookUrl);
      } catch {
        return next(AppError.badRequest('Invalid DPDP webhook URL'));
      }
      if (!['http:', 'https:'].includes(parsed.protocol)) {
        return next(AppError.badRequest('DPDP webhook URL must use http:// or https://'));
      }
    }

    await saveDpdpWebhookConfig(req.tenantId!, body);

    await prisma.auditLog
      .create({
        data: {
          tenantId: req.tenantId!,
          userId: req.user?.userId,
          action: 'DPDP_WEBHOOK_CONFIG_UPDATED',
          entity: 'SystemSetting',
          entityId: 'dpdp_webhook_config',
          after: {
            configured: Boolean(body.webhookUrl),
            secretUpdated: body.secret !== undefined,
          },
        },
      })
      .catch(() => {});

    const status = await getDpdpWebhookStatus();
    res.json({ success: true, data: status });
  } catch (err) {
    next(err);
  }
});

router.get('/privacy/incidents', async (_req, res, next) => {
  try {
    const incidents = await prisma.securityIncident.findMany({
      include: { notifications: { orderBy: { createdAt: 'desc' } } },
      orderBy: { detectedAt: 'desc' },
    });
    res.json({ success: true, data: incidents });
  } catch (err) {
    next(err);
  }
});

const CreateIncidentSchema = z.object({
  tenantId: z.string().optional().nullable(),
  hospitalId: z.string().optional().nullable(),
  category: z.string().trim().min(2).default('UNAUTHORIZED_ACCESS'),
  title: z.string().trim().min(5),
  description: z.string().trim().min(10),
  severity: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).default('HIGH'),
  affectedIndividualsCount: z.coerce.number().int().min(0).default(0),
  affectedDataCategories: z.array(z.string().trim().min(1)).default(['Personal Data']),
  riskAssessment: z.string().optional(),
  investigationNotes: z.string().optional(),
  containmentActions: z.string().optional(),
  notificationSlaHours: z.coerce.number().int().min(1).max(720).optional(),
});

router.post('/privacy/incidents', async (req, res, next) => {
  try {
    const input = CreateIncidentSchema.parse(req.body);
    let slaHours = input.notificationSlaHours;
    if (!slaHours) {
      const setting = await prisma.systemSetting.findUnique({
        where: { tenantId_key: { tenantId: req.tenantId!, key: 'dpdp.breach_notification_hours' } },
      });
      const parsed = Number(setting?.value);
      slaHours = Number.isFinite(parsed) && parsed >= 1 && parsed <= 720 ? parsed : 72;
    }

    const incidentNumber = `INC-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomInt(1000, 10000)}`;
    const detectedAt = new Date();
    const dpbNotificationDueAt = new Date(detectedAt.getTime() + slaHours * 60 * 60 * 1000);

    const incident = await prisma.securityIncident.create({
      data: {
        tenantId: input.tenantId || null,
        hospitalId: input.hospitalId || null,
        incidentNumber,
        category: sanitizeText(input.category),
        title: sanitizeText(input.title),
        description: sanitizeText(input.description),
        severity: input.severity,
        status: 'DETECTED',
        affectedIndividualsCount: input.affectedIndividualsCount,
        affectedDataCategories: input.affectedDataCategories,
        riskAssessment: input.riskAssessment ? sanitizeText(input.riskAssessment) : null,
        investigationNotes: input.investigationNotes ? sanitizeText(input.investigationNotes) : null,
        detectedAt,
        notificationSlaHours: slaHours,
        dpbNotificationDueAt,
        containmentActions: input.containmentActions ? sanitizeText(input.containmentActions) : null,
        reportedById: req.user?.userId || null,
      },
      include: { notifications: true },
    });

    await recordPlatformAudit(
      req.tenantId!,
      req.user?.userId,
      'DPDP_SECURITY_INCIDENT_CREATED',
      'SecurityIncident',
      incident.id,
      { incidentNumber, severity: input.severity, slaHours, affectedTenantId: input.tenantId || 'PLATFORM' },
      undefined,
      req.ip,
      req.headers['user-agent'] as string
    );

    res.status(201).json({ success: true, data: incident });
  } catch (err) {
    next(err);
  }
});

const UpdateIncidentSchema = z.object({
  status: z.enum(['DETECTED', 'INVESTIGATING', 'CONTAINED', 'NOTIFIED', 'REMEDIATED', 'CLOSED']).optional(),
  riskAssessment: z.string().optional(),
  investigationNotes: z.string().optional(),
  containmentActions: z.string().optional(),
  remediationNotes: z.string().optional(),
});

const BulkUpdateIncidentsSchema = z.object({
  ids: z.array(z.string().min(1)).min(1),
  status: z.enum(['INVESTIGATING', 'CONTAINED', 'NOTIFIED', 'REMEDIATED', 'CLOSED']),
  remediationNotes: z.string().optional(),
});

router.put('/privacy/incidents/bulk-status', async (req, res, next) => {
  try {
    const input = BulkUpdateIncidentsSchema.parse(req.body);
    const result = await prisma.securityIncident.updateMany({
      where: { id: { in: input.ids } },
      data: {
        status: input.status,
        ...(input.remediationNotes !== undefined
          ? { remediationNotes: sanitizeText(input.remediationNotes) }
          : {}),
      },
    });

    await recordPlatformAudit(
      req.tenantId!,
      req.user?.userId,
      'DPDP_SECURITY_INCIDENT_BULK_UPDATED',
      'SecurityIncident',
      input.ids.join(',').slice(0, 120),
      { count: result.count, status: input.status },
      undefined,
      req.ip,
      req.headers['user-agent'] as string
    );

    res.json({ success: true, data: { updatedCount: result.count, status: input.status } });
  } catch (err) {
    next(err);
  }
});

router.put('/privacy/incidents/:id', async (req, res, next) => {
  try {
    const input = UpdateIncidentSchema.parse(req.body);
    const existing = await prisma.securityIncident.findUnique({ where: { id: req.params.id } });
    if (!existing) throw AppError.notFound('Security incident not found');

    const updated = await prisma.securityIncident.update({
      where: { id: existing.id },
      data: {
        ...(input.status ? { status: input.status } : {}),
        ...(input.riskAssessment !== undefined ? { riskAssessment: sanitizeText(input.riskAssessment) } : {}),
        ...(input.investigationNotes !== undefined ? { investigationNotes: sanitizeText(input.investigationNotes) } : {}),
        ...(input.containmentActions !== undefined ? { containmentActions: sanitizeText(input.containmentActions) } : {}),
        ...(input.remediationNotes !== undefined ? { remediationNotes: sanitizeText(input.remediationNotes) } : {}),
      },
      include: { notifications: { orderBy: { createdAt: 'desc' } } },
    });

    await recordPlatformAudit(
      req.tenantId!,
      req.user?.userId,
      'DPDP_SECURITY_INCIDENT_UPDATED',
      'SecurityIncident',
      existing.id,
      input,
      undefined,
      req.ip,
      req.headers['user-agent'] as string
    );

    res.json({ success: true, data: updated });
  } catch (err) {
    next(err);
  }
});

const DispatchIncidentNotificationSchema = z.object({
  recipientCategory: z.enum(['HOSPITAL', 'DPB', 'DATA_PRINCIPALS']),
  recipientTarget: z.string().trim().min(3),
  deliveryChannel: z.enum(['EMAIL', 'WEBHOOK', 'SMS']).default('WEBHOOK'),
});

router.post('/privacy/incidents/:id/notify', async (req, res, next) => {
  try {
    const input = DispatchIncidentNotificationSchema.parse(req.body);
    const existing = await prisma.securityIncident.findUnique({ where: { id: req.params.id } });
    if (!existing) throw AppError.notFound('Security incident not found');

    const delivery = await dispatchIncidentNotification({
      incidentId: existing.id,
      recipientCategory: input.recipientCategory,
      recipientTarget: sanitizeText(input.recipientTarget),
      deliveryChannel: input.deliveryChannel,
    });

    await recordPlatformAudit(
      req.tenantId!,
      req.user?.userId,
      'DPDP_INCIDENT_NOTIFICATION_ATTEMPTED',
      'IncidentNotification',
      delivery.id,
      {
        incidentId: existing.id,
        recipientCategory: input.recipientCategory,
        deliveryStatus: delivery.deliveryStatus,
      },
      undefined,
      req.ip,
      req.headers['user-agent'] as string
    );

    res.status(201).json({ success: true, data: delivery });
  } catch (err) {
    next(err);
  }
});

router.post('/privacy/incidents/notifications/:notifId/retry', async (req, res, next) => {
  try {
    const delivery = await retryIncidentNotification(req.params.notifId);
    res.json({ success: true, data: delivery });
  } catch (err) {
    next(err);
  }
});

router.get('/privacy/subprocessors', async (_req, res, next) => {
  try {
    const list = await prisma.subprocessor.findMany({ orderBy: { name: 'asc' } });
    res.json({ success: true, data: list });
  } catch (err) {
    next(err);
  }
});

const UpsertSubprocessorSchema = z.object({
  name: z.string().trim().min(2),
  category: z.enum(['CLOUD_HOSTING', 'DATABASE', 'SPEECH', 'OCR', 'MESSAGING', 'PAYMENTS', 'VIDEO']),
  purpose: z.string().trim().min(3),
  dataShared: z.string().trim().min(3),
  processingLocation: z.string().trim().min(2),
  contactDetails: z.string().optional(),
  contractStatus: z.string().default('ACTIVE'),
  agreementReference: z.string().optional(),
  approvalStatus: z.enum(['PENDING', 'APPROVED', 'REJECTED']).default('APPROVED'),
  securityAssessmentStatus: z.enum(['PENDING', 'REVIEWED', 'FAILED']).default('REVIEWED'),
  dpaStatus: z.enum(['ACTIVE', 'PENDING', 'NOT_APPLICABLE']).default('ACTIVE'),
  retentionPractice: z.string().trim().min(3),
  transferSafeguards: z.string().trim().min(3),
  reviewDate: z.string().optional(),
  expiryDate: z.string().optional(),
});

router.post('/privacy/subprocessors', async (req, res, next) => {
  try {
    const input = UpsertSubprocessorSchema.parse(req.body);
    const data = {
      name: input.name,
      category: input.category,
      purpose: input.purpose,
      dataShared: input.dataShared,
      processingLocation: input.processingLocation,
      contactDetails: input.contactDetails ? sanitizeText(input.contactDetails) : null,
      contractStatus: input.contractStatus,
      agreementReference: input.agreementReference ? sanitizeText(input.agreementReference) : null,
      approvalStatus: input.approvalStatus,
      securityAssessmentStatus: input.securityAssessmentStatus,
      dpaStatus: input.dpaStatus,
      retentionPractice: input.retentionPractice,
      transferSafeguards: input.transferSafeguards,
      reviewDate: input.reviewDate ? new Date(input.reviewDate) : null,
      expiryDate: input.expiryDate ? new Date(input.expiryDate) : null,
    };
    const sp = await prisma.subprocessor.upsert({
      where: { name: input.name },
      update: data,
      create: data,
    });
    res.status(201).json({ success: true, data: sp });
  } catch (err) {
    next(err);
  }
});

router.get('/privacy/dpa', async (_req, res, next) => {
  try {
    const tenants = await prisma.tenant.findMany({
      where: { code: { not: PLATFORM_TENANT_CODE } },
      select: { id: true, name: true, code: true },
      orderBy: { createdAt: 'desc' },
    });
    const dpas = await prisma.dataProcessingAgreement.findMany({ orderBy: { createdAt: 'desc' } });
    const dpaMap = new Map(dpas.map((d) => [d.tenantId, d]));
    res.json({
      success: true,
      data: tenants.map((t) => ({
        tenantId: t.id,
        organizationName: t.name,
        tenantCode: t.code,
        dpa: dpaMap.get(t.id) || null,
      })),
    });
  } catch (err) {
    next(err);
  }
});

const UpsertDpaSchema = z.object({
  dpaVersion: z.string().trim().default('1.0'),
  status: z.enum(['DRAFT', 'IN_REVIEW', 'APPROVED', 'EXECUTED', 'ACTIVE', 'EXPIRED', 'TERMINATED']),
  agreementReference: z.string().optional(),
  evidenceReference: z.string().optional(),
  signedByHospitalName: z.string().optional(),
  signedByAtriowingsName: z.string().optional(),
  permittedPurposes: z.string().trim().min(10),
  subprocessorsApproved: z.boolean().default(true),
  notes: z.string().optional(),
});

router.put('/privacy/dpa/:tenantId', async (req, res, next) => {
  try {
    const { tenantId } = req.params;
    const input = UpsertDpaSchema.parse(req.body);

    if (input.status === 'EXECUTED' || input.status === 'ACTIVE') {
      const hasEvidence = Boolean(
        input.signedByHospitalName?.trim() &&
          input.signedByAtriowingsName?.trim() &&
          input.agreementReference?.trim() &&
          input.evidenceReference?.trim()
      );
      if (!hasEvidence) {
        throw AppError.badRequest(
          'Execution evidence (signedByHospitalName, signedByAtriowingsName, agreementReference, evidenceReference) is required before marking a DPA as EXECUTED or ACTIVE.',
          'DPA_EVIDENCE_REQUIRED'
        );
      }
    }

    const now = new Date();
    const existing = await prisma.dataProcessingAgreement.findFirst({ where: { tenantId } });
    const payload = {
      dpaVersion: input.dpaVersion,
      status: input.status,
      agreementReference: input.agreementReference ? sanitizeText(input.agreementReference) : null,
      evidenceReference: input.evidenceReference ? sanitizeText(input.evidenceReference) : null,
      signedByHospitalName: input.signedByHospitalName ? sanitizeText(input.signedByHospitalName) : null,
      signedByAtriowingsName: input.signedByAtriowingsName ? sanitizeText(input.signedByAtriowingsName) : null,
      permittedPurposes: sanitizeText(input.permittedPurposes),
      subprocessorsApproved: input.subprocessorsApproved,
      notes: input.notes ? sanitizeText(input.notes) : null,
      approvedById:
        input.status === 'APPROVED' || input.status === 'EXECUTED' || input.status === 'ACTIVE'
          ? existing?.approvedById || req.user?.userId || null
          : existing?.approvedById || null,
      approvedAt:
        input.status === 'APPROVED' || input.status === 'EXECUTED' || input.status === 'ACTIVE'
          ? existing?.approvedAt || now
          : existing?.approvedAt || null,
      signedAt:
        input.status === 'EXECUTED' || input.status === 'ACTIVE' ? existing?.signedAt || now : null,
    };

    const dpa = existing
      ? await prisma.dataProcessingAgreement.update({
          where: { id: existing.id },
          data: payload,
        })
      : await prisma.dataProcessingAgreement.create({
          data: {
            tenantId,
            ...payload,
          },
        });

    await recordPlatformAudit(
      req.tenantId!,
      req.user?.userId,
      'DPDP_DPA_UPDATED',
      'DataProcessingAgreement',
      dpa.id,
      { tenantId, status: input.status, dpaVersion: input.dpaVersion, agreementReference: input.agreementReference },
      undefined,
      req.ip,
      req.headers['user-agent'] as string
    );

    res.json({ success: true, data: dpa });
  } catch (err) {
    next(err);
  }
});

export default router;
