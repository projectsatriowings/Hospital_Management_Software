import { Request, Response, NextFunction } from 'express';
import { prisma, createTenantClient } from '@enterprise-hms/database';
import { AuthTokenPayload } from '@enterprise-hms/types';
import { verifyLicense, SignedLicense } from '@enterprise-hms/modules';
import { authService } from '../services/authService';
import { entitlementService } from '../services/entitlementService';
import { isPlatformTenantCode } from '../utils/platformTenant';
import { AppError } from '../utils/errors';
import { getCookieValue, isTrustedOrigin } from '../utils/sessionCookies';

declare global {
  namespace Express {
    interface Request {
      user?: AuthTokenPayload;
      tenantId?: string;
      hospitalId?: string;
      branchId?: string;
      prismaTenant?: any;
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

    // Enforce tenant active/suspended lifecycle on every authenticated request
    const tenant: any = await prisma.tenant.findUnique({
      where: { id: payload.tenantId },
      select: { id: true, code: true, isActive: true, status: true },
    });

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

    // Enforce active user status, persistent tokenVersion, and reconstruct trusted hospital/branch scope from DB
    const userRecord = await prisma.user.findUnique({
      where: { id: payload.userId },
      select: {
        isActive: true,
        tenantId: true,
        tokenVersion: true,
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
            branch: { select: { hospitalId: true, isActive: true } },
          },
        },
      },
    });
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
    if (userRecord.tokenVersion !== (payload.tokenVersion ?? 1)) {
      return next(AppError.unauthorized('Session has been revoked. Please sign in again.', 'TOKEN_REVOKED'));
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

    // Backend license enforcement for customer tenants on write operations
    const isWriteMethod = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase());
    const isExemptPath =
      req.originalUrl.startsWith('/api/v1/auth') ||
      req.originalUrl.startsWith('/api/v1/licensing');

    if (!isPlatformTenantCode(tenant.code) && isWriteMethod && !isExemptPath) {
      const licSetting = await prisma.systemSetting.findFirst({
        where: { tenantId: tenant.id, key: 'license_signed_json' },
        select: { value: true },
      });
      if (licSetting?.value) {
        try {
          const parsed = JSON.parse(licSetting.value) as SignedLicense & { revoked?: boolean };
          if (parsed.revoked) {
            return next(
              AppError.forbidden(
                'Organization license has been revoked. System is in read-only mode.',
                'LICENSE_REVOKED'
              )
            );
          }
          const check = verifyLicense(parsed);
          if (check.isReadOnly) {
            return next(
              AppError.forbidden(
                'Organization license has expired past its grace period. System is in read-only mode.',
                'LICENSE_EXPIRED_READ_ONLY'
              )
            );
          }
        } catch {
          return next(
            AppError.forbidden('Invalid organization license configuration.', 'LICENSE_INVALID')
          );
        }
      }
    }

    req.user = payload;
    req.tenantId = payload.tenantId;
    req.hospitalId = trustedHospitalId;
    req.branchId = trustedBranchId;

    // Attach tenant- and hospital-scoped Prisma client
    req.prismaTenant = createTenantClient(payload.tenantId, prisma, trustedHospitalId);

    // Support dynamic branch switcher via x-branch-id header ("all" allowed for admins within their hospital)
    const requestedBranchId = (req.headers['x-branch-id'] as string)?.trim();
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
        // Security check: Validate that the requested branch belongs to the user's tenant & hospital
        const branch = await req.prismaTenant.branch.findFirst({
          where: { id: requestedBranchId, isActive: true },
          include: { hospital: true },
        });

        if (!branch) {
          return next(AppError.forbidden(`Invalid branch ID or branch is inactive: "${requestedBranchId}"`));
        }

        if (branch.hospital.tenantId !== payload.tenantId) {
          return next(
            AppError.forbidden('Unauthorized branch access. Branch belongs to another organization.')
          );
        }

        if (trustedHospitalId && branch.hospitalId !== trustedHospitalId) {
          return next(
            AppError.forbidden('Unauthorized branch access. Branch belongs to another hospital.')
          );
        }

        if (!isSystemAdmin) {
          // Normal users must be assigned to this branch
          const staff = await req.prismaTenant.staff.findFirst({
            where: { userId: payload.userId, branchId: requestedBranchId, isActive: true },
          });
          const doctor = await req.prismaTenant.doctor.findFirst({
            where: { userId: payload.userId, branchId: requestedBranchId, isActive: true },
          });

          if (!staff && !doctor) {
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

    // Fall back to live DB role permissions in case the user's role was updated after token issuance
    if (!hasPermission && req.user.userId) {
      const [category, ...rest] = permissionCode.split('.');
      const action = rest.join('.');
      if (category && action) {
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

        if (dbMatch) {
          hasPermission = true;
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
        AppError.forbidden(`Missing required permission: "${permissionCode}"`)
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
        AppError.forbidden(`Missing required permission: one of "${permissionCodes.join(', ')}"`)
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
    const tenantId = req.tenantId || (req.headers['x-tenant-id'] as string);

    if (!tenantId) {
      // If tenantId is not yet resolved, require auth
      return next(AppError.unauthorized('Tenant context required to evaluate module access'));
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
