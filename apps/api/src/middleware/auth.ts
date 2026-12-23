import { Request, Response, NextFunction } from 'express';
import { prisma, createTenantClient } from '@enterprise-hms/database';
import { AuthTokenPayload } from '@enterprise-hms/types';
import { authService } from '../services/authService';
import { entitlementService } from '../services/entitlementService';
import { isPlatformTenantCode } from '../utils/platformTenant';
import { resolveUserRolesAndPermissions, RoleWithPermissionsLike } from '../utils/standardRoles';
import { doctorAccessOf, doctorMayUse, DoctorArea } from '../utils/doctorAccess';
import { AppError } from '../utils/errors';
import {
  getTenantLicenseBlock,
  getCachedLicenseBlockIfFresh,
  evaluateLicenseBlockFromValue,
  setCachedLicenseBlock,
} from '../utils/licenseQuota';
import { getCookieValue, isTrustedOrigin } from '../utils/sessionCookies';

const AUTH_CACHE_TTL_MS = 60_000;
const permissionCache = new Map<string, { roles: RoleWithPermissionsLike[]; expiresAt: number }>();
const tenantAuthCache = new Map<
  string,
  { tenant: { id: string; code: string; isActive: boolean; status: string } | null; expiresAt: number }
>();
const userAuthCache = new Map<
  string,
  {
    user: {
      isActive: boolean;
      tenantId: string;
      tokenVersion: number;
      mustChangePassword: boolean;
      staffRecord: { branchId: string; isActive: boolean; branch: { hospitalId: string; isActive: boolean } } | null;
      doctorRecord: {
        branchId: string;
        isActive: boolean;
        doctorType: string | null;
        accessAreas: string[];
        branch: { hospitalId: string; isActive: boolean };
      } | null;
    } | null;
    expiresAt: number;
  }
>();
const branchAuthCache = new Map<
  string,
  { branch: { id: string; name: string; hospitalId: string; hospital: { tenantId: string } } | null; expiresAt: number }
>();

export function invalidateAuthCaches(opts?: { tenantId?: string; userId?: string; branchId?: string }) {
  if (!opts) {
    tenantAuthCache.clear();
    userAuthCache.clear();
    branchAuthCache.clear();
    permissionCache.clear();
    return;
  }
  if (opts.tenantId) tenantAuthCache.delete(opts.tenantId);
  if (opts.userId) {
    userAuthCache.delete(opts.userId);
    permissionCache.delete(opts.userId);
  }
  if (opts.branchId) branchAuthCache.delete(opts.branchId);
}

async function fetchUserRoles(userId: string, useCache: boolean): Promise<RoleWithPermissionsLike[]> {
  if (useCache) {
    const cached = permissionCache.get(userId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.roles;
    }
  }

  const userRoles = await prisma.userRole.findMany({
    where: { userId },
    include: {
      role: {
        include: {
          permissions: { include: { permission: true } },
        },
      },
    },
  });

  if (useCache) {
    permissionCache.set(userId, { roles: userRoles, expiresAt: Date.now() + AUTH_CACHE_TTL_MS });
  }
  return userRoles;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthTokenPayload;
      tenantId?: string;
      hospitalId?: string;
      branchId?: string;
      prismaTenant?: any;
      /** Work areas this doctor is limited to; null or missing = not a restricted doctor. */
      doctorAccess?: string[] | null;
      /** Signed in with a temporary password; only the auth routes work until it is changed. */
      mustChangePassword?: boolean;
    }
  }
}

export async function authenticateToken(req: Request, res: Response, next: NextFunction) {
  const authHeader = req.headers['authorization'];
  let token = authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  let authenticatedViaCookie = false;

  if (!token) {
    token = getCookieValue(req.headers.cookie, 'hms_access_token');
    if (token) {
      authenticatedViaCookie = true;
    }
  }

  if (!token) {
    return next(AppError.unauthorized('Authentication token missing.'));
  }

  // Strict CSRF guard for cookie-authenticated state-changing requests
  const isStateChanging = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase());
  if (authenticatedViaCookie && isStateChanging) {
    const requestedWith = req.headers['x-requested-with'];
    const origin = req.headers.origin as string | undefined;
    const referer = req.headers.referer as string | undefined;
    const sourceOrigin = origin || referer;

    if (requestedWith !== 'XMLHttpRequest') {
      return next(AppError.forbidden('Missing required CSRF header for cookie-authenticated request.', 'CSRF_FAILED'));
    }
    if (sourceOrigin && !isTrustedOrigin(sourceOrigin)) {
      return next(AppError.forbidden('Untrusted origin for cookie-authenticated request.', 'CSRF_FAILED'));
    }
    if (!sourceOrigin && process.env.NODE_ENV === 'production') {
      return next(AppError.forbidden('Origin header required for cookie-authenticated request.', 'CSRF_FAILED'));
    }
  }

  try {
    const payload = authService.verifyAccessToken(token);

    if (authService.isTokenRevoked(payload.userId, (payload as any).issuedAtMs)) {
      return next(AppError.unauthorized('Session has been revoked. Please sign in again.', 'TOKEN_REVOKED'));
    }

    const isTestEnv = process.env.NODE_ENV === 'test';
    const now = Date.now();
    const needPermissionsLookup = !payload.permissions || payload.permissions.length === 0;
    const needLicenseCheck =
      !req.originalUrl.startsWith('/api/v1/auth') && !req.originalUrl.startsWith('/api/v1/licensing');
    const requestedBranchId = (req.headers['x-branch-id'] as string)?.trim();
    const needBranchLookup = Boolean(requestedBranchId && requestedBranchId.toLowerCase() !== 'all');

    const cachedTenantEntry = !isTestEnv ? tenantAuthCache.get(payload.tenantId) : undefined;
    const cachedUserEntry = !isTestEnv ? userAuthCache.get(payload.userId) : undefined;
    const cachedLicense = needLicenseCheck ? getCachedLicenseBlockIfFresh(payload.tenantId) : { hit: true, error: null };
    const cachedBranchEntry =
      needBranchLookup && !isTestEnv ? branchAuthCache.get(requestedBranchId!) : undefined;

    const tenantValid = Boolean(cachedTenantEntry && cachedTenantEntry.expiresAt > now);
    const userValid = Boolean(cachedUserEntry && cachedUserEntry.expiresAt > now);
    const branchValid = Boolean(cachedBranchEntry && cachedBranchEntry.expiresAt > now);

    const [fetchedTenant, fetchedUser, fetchedLicSetting, fetchedBranch, fetchedUserRoles] = await Promise.all([
      tenantValid
        ? Promise.resolve(cachedTenantEntry!.tenant)
        : prisma.tenant.findUnique({
            where: { id: payload.tenantId },
            select: { id: true, code: true, isActive: true, status: true },
          }),
      userValid
        ? Promise.resolve(cachedUserEntry!.user)
        : prisma.user.findUnique({
            where: { id: payload.userId },
            select: {
              isActive: true,
              tenantId: true,
              tokenVersion: true,
              mustChangePassword: true,
              staffRecord: {
                select: {
                  branchId: true,
                  isActive: true,
                  branch: { select: { hospitalId: true, isActive: true } },
                },
              },
              doctorRecord: {
                select: {
                  branchId: true,
                  isActive: true,
                  doctorType: true,
                  accessAreas: true,
                  branch: { select: { hospitalId: true, isActive: true } },
                },
              },
            },
          }),
      needLicenseCheck && !cachedLicense.hit
        ? prisma.systemSetting.findFirst({
            where: { tenantId: payload.tenantId, key: 'license_signed_json' },
            select: { value: true },
          })
        : Promise.resolve(undefined),
      needBranchLookup && !branchValid
        ? prisma.branch.findFirst({
            where: { id: requestedBranchId!, isActive: true },
            select: { id: true, name: true, hospitalId: true, hospital: { select: { tenantId: true } } },
          })
        : Promise.resolve(undefined),
      needPermissionsLookup ? fetchUserRoles(payload.userId, !isTestEnv) : Promise.resolve(undefined),
    ]);

    const tenant: any = fetchedTenant;
    if (!isTestEnv && !tenantValid && tenant) {
      tenantAuthCache.set(payload.tenantId, { tenant, expiresAt: now + AUTH_CACHE_TTL_MS });
    }

    if (!tenant) {
      return next(AppError.unauthorized('Organization account not found.'));
    }
    if (tenant.status === 'SUSPENDED') {
      return next(
        AppError.forbidden(
          'Organization account is suspended. Please contact Atriowings support.',
          'TENANT_SUSPENDED'
        )
      );
    }
    if (!tenant.isActive || tenant.status === 'INACTIVE') {
      return next(
        AppError.forbidden(
          'Organization account is inactive. Please contact Atriowings support.',
          'TENANT_INACTIVE'
        )
      );
    }

    const userRecord = fetchedUser;
    if (!isTestEnv && !userValid && userRecord) {
      userAuthCache.set(payload.userId, { user: userRecord, expiresAt: now + AUTH_CACHE_TTL_MS });
    }

    if (!userRecord) {
      // User was deleted after the token was issued.
      return next(AppError.unauthorized('User account no longer exists.'));
    }
    if (!userRecord.isActive) {
      return next(AppError.unauthorized('User account has been deactivated.'));
    }
    if (userRecord.tenantId !== payload.tenantId) {
      return next(AppError.unauthorized('Tenant mismatch on session token.'));
    }
    // A token without tokenVersion counts as version 1 (the column default), so it
    // stops working as soon as the user's sessions are revoked once.
    if ((userRecord.tokenVersion ?? 1) !== (payload.tokenVersion ?? 1)) {
      return next(AppError.unauthorized('Session has been revoked. Please sign in again.', 'TOKEN_REVOKED'));
    }
    req.mustChangePassword = userRecord.mustChangePassword;
    if (userRecord.mustChangePassword && !req.originalUrl.startsWith('/api/v1/auth/')) {
      return next(
        AppError.forbidden('Choose your own password before you continue.', 'PASSWORD_CHANGE_REQUIRED')
      );
    }

    const trustedHospitalId = isPlatformTenantCode(tenant.code)
      ? undefined
      : userRecord?.staffRecord?.branch?.hospitalId ||
        userRecord?.doctorRecord?.branch?.hospitalId ||
        payload.hospitalId;
    const trustedBranchId =
      userRecord?.staffRecord?.branchId ||
      userRecord?.doctorRecord?.branchId ||
      payload.branchId;

    // A revoked licence, or one expired past its grace period, blocks the whole tenant
    // (the same rule as sign-in), so sessions opened before expiry stop working too.
    // Licence status stays readable so the app can explain why.
    if (needLicenseCheck && !isPlatformTenantCode(tenant.code)) {
      let licenseErr: AppError | null = null;
      if (cachedLicense.hit) {
        licenseErr = cachedLicense.error;
      } else {
        const rawVal = fetchedLicSetting?.value;
        const block = evaluateLicenseBlockFromValue(rawVal);
        setCachedLicenseBlock(tenant.id, rawVal);
        if (block) licenseErr = AppError.forbidden(block.message, block.code);
      }

      if (licenseErr) {
        if (licenseErr.code === 'LICENSE_EXPIRED') {
          const roles = payload.roles || [];
          const isAdmin =
            roles.includes('Hospital Admin') ||
            roles.includes('System Administrator') ||
            roles.includes('Super Admin');
          if (!isAdmin) {
            return next(
              AppError.forbidden(
                "Your hospital's subscription has expired. Please consult management.",
                'SUBSCRIPTION_EXPIRED'
              )
            );
          }
          (req as any).subscriptionExpired = true;
        } else {
          return next(licenseErr);
        }
      }
    }

    const doctorAccess = doctorAccessOf(userRecord.doctorRecord);
    const isOnlyDoctor = payload.roles.length > 0 && payload.roles.every((r) => r === 'Doctor');
    req.doctorAccess = isOnlyDoctor ? doctorAccess : null;

    if (needPermissionsLookup && fetchedUserRoles) {
      payload.permissions = resolveUserRolesAndPermissions(
        fetchedUserRoles,
        isPlatformTenantCode(tenant.code),
        doctorAccess
      ).permissions;
    } else if (req.doctorAccess) {
      // A token that carries its own permission list may be older than the admin's last change
      payload.permissions = (payload.permissions || []).filter((p) => doctorMayUse(req.doctorAccess, p));
    }

    req.user = payload;
    (req as any).isPlatformTenant = isPlatformTenantCode(tenant.code);
    req.tenantId = payload.tenantId;
    req.hospitalId = trustedHospitalId;
    req.branchId = trustedBranchId;

    // Attach tenant- and hospital-scoped Prisma client
    req.prismaTenant = createTenantClient(payload.tenantId, prisma, trustedHospitalId);

    // Support dynamic branch switcher via x-branch-id header ("all" allowed for admins within their hospital)
    if (requestedBranchId) {
      const isSystemAdmin =
        payload.roles.includes('System Administrator') ||
        payload.roles.includes('Super Admin') ||
        payload.roles.includes('Hospital Admin') ||
        payload.permissions.includes('*');

      if (requestedBranchId.toLowerCase() === 'all') {
        if (!isSystemAdmin) {
          return next(
            AppError.forbidden('All-branches view is restricted to Hospital and System Administrators.')
          );
        }
        req.branchId = undefined;
      } else {
        const branch = branchValid ? cachedBranchEntry!.branch : fetchedBranch;
        if (!isTestEnv && !branchValid && branch) {
          branchAuthCache.set(requestedBranchId, { branch, expiresAt: now + AUTH_CACHE_TTL_MS });
        }

        if (!branch || branch.hospital.tenantId !== payload.tenantId) {
          if (branch && branch.hospital.tenantId !== payload.tenantId) {
            return next(
              AppError.forbidden('Unauthorized branch access. Branch belongs to another organization.')
            );
          }
          return next(AppError.forbidden(`Invalid branch ID or branch is inactive: "${requestedBranchId}"`));
        }

        if (trustedHospitalId && branch.hospitalId !== trustedHospitalId) {
          return next(
            AppError.forbidden('Unauthorized branch access. Branch belongs to another hospital.')
          );
        }

        if (!isSystemAdmin) {
          // Normal users must be assigned to this branch (Staff.userId and Doctor.userId are @unique)
          const hasAssignedStaff =
            userRecord.staffRecord?.isActive && userRecord.staffRecord.branchId === requestedBranchId;
          const hasAssignedDoctor =
            userRecord.doctorRecord?.isActive && userRecord.doctorRecord.branchId === requestedBranchId;

          if (!hasAssignedStaff && !hasAssignedDoctor) {
            return next(
              AppError.forbidden(`Unauthorized branch access. You are not assigned to branch "${branch.name}".`)
            );
          }
        }

        req.branchId = branch.id;
        req.hospitalId = branch.hospitalId;
      }
    }

    next();
  } catch (err) {
    next(err);
  }
}

const PERMISSION_LABELS: Record<string, string> = {
  'scheduling.appointments.create': 'book or confirm appointments',
  'scheduling.appointments.update': 'modify or cancel appointments',
  'scheduling.queue.manage': 'manage the OPD queue or check in patients',
  'scheduling.schedules.manage': 'manage doctor schedules',
  'ipd.rounds.create': 'document doctor round notes',
  'ipd.nursing.create': 'record nursing assessments or intake/output',
  'ipd.nursing.administer': 'administer MAR medications',
  'ipd.medication.create': 'prescribe inpatient medications',
  'ipd.admissions.create': 'admit inpatients',
  'ipd.admissions.edit': 'save discharge summaries or finalize discharge',
  'opd.consultation.create': 'conduct OPD consultations',
  'opd.prescriptions.create': 'sign OPD prescriptions',
  'pharmacy.dispense': 'dispense prescriptions',
  'billing.payments.create': 'record payments',
  'ot.notes.create': 'record operative notes',
};

export function formatPermissionDeniedMessage(permissionCodes: string | string[]): string {
  const codes = Array.isArray(permissionCodes) ? permissionCodes : [permissionCodes];
  const primary = codes[0] || '';
  const mapped = PERMISSION_LABELS[primary];
  if (mapped) {
    return `You do not have permission to ${mapped}. Please contact your Hospital Administrator.`;
  }
  const parts = primary.split('.').filter(Boolean);
  const actionWord = parts.length >= 2 ? parts[parts.length - 1].replace(/_/g, ' ') : 'perform this action';
  const domainWord = parts.length >= 2 ? parts.slice(0, -1).join(' ').replace(/_/g, ' ') : '';
  const phrase = domainWord ? `${actionWord} in ${domainWord}` : actionWord;
  return `You do not have permission to ${phrase}. Please contact your Hospital Administrator.`;
}

const permFallbackCache = new Map<string, { allowed: boolean; expiresAt: number }>();

export function requirePermission(permissionCode: string) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      return next(AppError.unauthorized());
    }

    const permissions = req.user.permissions || [];
    const roles = req.user.roles || [];
    let hasPermission =
      roles.includes('System Administrator') ||
      roles.includes('Super Admin') ||
      permissions.includes('*') ||
      permissions.includes('superadmin') ||
      permissions.includes(permissionCode) ||
      permissions.some((p) => {
        if (p.endsWith('.*')) {
          const prefix = p.slice(0, -2);
          return permissionCode.startsWith(prefix + '.');
        }
        return false;
      });

    // Fall back to live DB role permissions (memoized 30s) in case the user's role was updated after token issuance
    // (never for an area the admin switched off for this doctor: the shared Doctor role still lists it)
    if (!hasPermission && req.user.userId && doctorMayUse(req.doctorAccess, permissionCode)) {
      const [category, ...rest] = permissionCode.split('.');
      const action = rest.join('.');
      if (category && action) {
        const cacheKey = `${req.user.userId}:${category}:${action}`;
        const cached = permFallbackCache.get(cacheKey);
        if (cached && cached.expiresAt > Date.now()) {
          hasPermission = cached.allowed;
        } else {
          const dbMatch = await prisma.userRole
            .findFirst({
              where: {
                userId: req.user.userId,
                role: {
                  permissions: {
                    some: {
                      permission: { category, action },
                    },
                  },
                },
              },
              select: { userId: true },
            })
            .catch(() => null);

          hasPermission = Boolean(dbMatch);
          if (permFallbackCache.size > 5000) permFallbackCache.clear();
          permFallbackCache.set(cacheKey, { allowed: hasPermission, expiresAt: Date.now() + 30_000 });
        }
      }
    }

    if (!hasPermission) {
      authService
        .logSecurityEvent(
          req.tenantId || 'SYSTEM',
          'auth.permission_denied',
          req.user.userId,
          req.ip,
          req.headers['user-agent'] as string,
          { requiredPermission: permissionCode, path: req.originalUrl, requestId: (req as any).id }
        )
        .catch(() => {});
      return next(
        AppError.forbidden(formatPermissionDeniedMessage(permissionCode))
      );
    }

    next();
  };
}

export function requireAnyPermission(permissionCodes: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      return next(AppError.unauthorized());
    }

    const permissions = req.user.permissions || [];
    const roles = req.user.roles || [];
    const isAdmin =
      roles.includes('System Administrator') ||
      roles.includes('Super Admin') ||
      permissions.includes('*') ||
      permissions.includes('superadmin');

    if (isAdmin) {
      return next();
    }

    const hasAny = permissionCodes.some((code) =>
      permissions.includes(code) ||
      permissions.some((p) => p.endsWith('.*') && code.startsWith(p.slice(0, -1)))
    );

    if (!hasAny) {
      authService
        .logSecurityEvent(
          req.tenantId || 'SYSTEM',
          'auth.permission_denied',
          req.user.userId,
          req.ip,
          req.headers['user-agent'] as string,
          { requiredAnyPermission: permissionCodes, path: req.originalUrl, requestId: (req as any).id }
        )
        .catch(() => {});
      return next(
        AppError.forbidden(formatPermissionDeniedMessage(permissionCodes))
      );
    }

    next();
  };
}

/**
 * Blocks doctors whose admin did not give them this work area. Use it where the page's permission
 * is shared with another area (the ICU screen also accepts the inpatient read permission).
 */
export function requireDoctorArea(area: DoctorArea) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.doctorAccess && !req.doctorAccess.includes(area)) {
      return next(
        AppError.forbidden('Your hospital administrator has not enabled this area for your login.', 'DOCTOR_AREA_NOT_ENABLED')
      );
    }
    next();
  };
}

export function requireRole(roleName: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      return next(AppError.unauthorized());
    }

    const roles = req.user.roles || [];
    const hasRole =
      roles.includes('Super Admin') ||
      roles.includes('System Administrator') ||
      roles.includes(roleName);

    if (!hasRole) {
      return next(AppError.forbidden(`Missing required role: "${roleName}"`));
    }

    next();
  };
}

export function requireModule(moduleId: string) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if ((req as any).subscriptionExpired) {
      return next(
        AppError.forbidden(
          'Subscription expired. All modules are locked until the subscription is renewed.',
          'SUBSCRIPTION_EXPIRED'
        )
      );
    }

    const tenantId = req.tenantId || (req.headers['x-tenant-id'] as string);

    if (!tenantId) {
      // If tenantId is not yet resolved, require auth
      return next(AppError.unauthorized('Tenant context required to evaluate module access'));
    }

    // The Atriowings platform tenant runs the company portal only. Its staff never use a
    // hospital's clinical, billing or operations modules.
    if ((req as any).isPlatformTenant) {
      return next(
        AppError.forbidden(
          'Platform accounts cannot open hospital modules. Use the platform portal.',
          'PLATFORM_ACCOUNT_NO_HOSPITAL_ACCESS'
        )
      );
    }

    try {
      const isEnabled = await entitlementService.isModuleEnabled(tenantId, moduleId);
      if (!isEnabled) {
        // Return 404 MODULE_NOT_ENABLED so module existence is not leaked
        return next(AppError.moduleNotEnabled(moduleId));
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function clearEntitlementsCache(tenantId?: string) {
  entitlementService.invalidateCache(tenantId);
}
