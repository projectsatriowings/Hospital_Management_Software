import { Router } from 'express';
import { prisma } from '@enterprise-hms/database';
import {
  LoginInputSchema,
  RefreshTokenInputSchema,
  ChangePasswordInputSchema,
} from '@enterprise-hms/types';
import { defaultResolver, EDITION_PRESETS } from '@enterprise-hms/modules';
import { authService } from '../services/authService';
import { entitlementService } from '../services/entitlementService';
import { HOSPITAL_ADMIN_PERMISSIONS } from '../utils/hospitalPermissions';
import { standardRolePermissionKeys } from '../utils/standardRoles';
import { authenticateToken, invalidateAuthCaches } from '../middleware/auth';
import { authRateLimiter } from '../middleware/rateLimit';
import { getTenantLicenseBlock } from '../utils/licenseQuota';
import { AppError } from '../utils/errors';
import {
  isPlatformTenant,
  isPlatformTenantCode,
  isPlatformAdminRole,
  PLATFORM_TENANT_CODE,
} from '../utils/platformTenant';
import {
  setSessionCookies,
  clearSessionCookies,
  getCookieValue,
  resolveAuthTransportMode,
  isTrustedOrigin,
} from '../utils/sessionCookies';

const router = Router();

async function assertTenantCanAccess(tenant: any) {
  if (!tenant) {
    throw AppError.unauthorized('Organization account not found');
  }
  if (tenant.status === 'SUSPENDED') {
    throw AppError.forbidden(
      'Organization account is suspended. Please contact Atriowings support.',
      'TENANT_SUSPENDED'
    );
  }
  if (!tenant.isActive || tenant.status === 'INACTIVE') {
    throw AppError.forbidden(
      'Organization account is inactive. Please contact Atriowings support.',
      'TENANT_INACTIVE'
    );
  }
  // An expired (past grace) or revoked licence stops sign-in for the whole tenant
  const licenseBlock = await getTenantLicenseBlock(tenant.id, tenant.code);
  if (licenseBlock) throw licenseBlock;
}

function buildRolePermissions(user: any): { roles: string[]; permissions: string[] } {
  const roles: string[] = [];
  const permissionsSet = new Set<string>();
  const isPlatTenant = isPlatformTenantCode(user.tenant?.code);

  for (const ur of user.roles) {
    roles.push(ur.role.name);
    if (
      ur.role.name === 'System Administrator' ||
      ur.role.name === 'Super Admin' ||
      (isPlatTenant && ur.role.name === 'Platform Super Admin')
    ) {
      permissionsSet.add('*');
    } else if (ur.role.name === 'Hospital Admin') {
      // The Hospital Admin role is administrative only. Its stored permission rows are
      // ignored, so older tenants seeded with every permission do not get clinical write access
      // (prescribing, dispensing, result entry). Clinical work goes through clinical roles.
      for (const perm of HOSPITAL_ADMIN_PERMISSIONS) {
        permissionsSet.add(perm);
      }
      continue;
    }
    // Standard roles always get their built-in permissions (even if the tenant's stored
    // role rows are out of date); extra permissions granted in the Roles screen still apply.
    for (const perm of standardRolePermissionKeys(ur.role.name) || []) {
      permissionsSet.add(perm);
    }
    for (const rp of ur.role.permissions) {
      permissionsSet.add(`${rp.permission.category}.${rp.permission.action}`);
    }
  }
  return {
    roles,
    permissions: permissionsSet.has('*') ? ['*'] : Array.from(permissionsSet),
  };
}

// Demo login signs in without a password, so it must be switched on explicitly
// (never by default) and can never run in production.
export function isDemoLoginEnabled(): boolean {
  if (process.env.NODE_ENV === 'production') return false;
  return process.env.ENABLE_DEMO_LOGIN === 'true';
}

// POST /api/v1/auth/login
router.post('/login', authRateLimiter, async (req, res, next) => {
  try {
    const { email, password } = LoginInputSchema.parse(req.body);

    authService.checkAccountLockout(email);

    const user = await prisma.user.findUnique({
      where: { email },
      include: {
        tenant: true,
        roles: {
          include: {
            role: {
              include: {
                permissions: {
                  include: {
                    permission: true,
                  },
                },
              },
            },
          },
        },
        staffRecord: {
          include: {
            branch: true,
          },
        },
      },
    });

    if (!user || !user.isActive || !user.tenant?.isActive) {
      authService.recordFailedLogin(email);
      await authService.logSecurityEvent(
        user?.tenantId || 'system',
        'auth.login.failed',
        user?.id,
        req.ip,
        req.headers['user-agent'] as string,
        { reason: 'User not found, inactive, or tenant deactivated', email }
      );
      throw AppError.unauthorized('Invalid email or password');
    }

    const isPasswordValid = await authService.verifyPassword(password, user.passwordHash);
    if (!isPasswordValid) {
      authService.recordFailedLogin(email);
      await authService.logSecurityEvent(
        user.tenantId,
        'auth.login.failed',
        user.id,
        req.ip,
        req.headers['user-agent'] as string,
        { reason: 'Invalid password', email }
      );
      throw AppError.unauthorized('Invalid email or password');
    }

    // Reset failed attempts upon successful login
    authService.resetFailedAttempts(email);

    await assertTenantCanAccess(user.tenant);

    // Auto-upgrade legacy password hash to Argon2id if needed
    if (!user.passwordHash.startsWith('$argon2')) {
      const modernHash = await authService.hashPassword(password);
      await prisma.user.update({
        where: { id: user.id },
        data: { passwordHash: modernHash },
      }).catch(() => {});
    }

    const { roles, permissions } = buildRolePermissions(user);

    // Generate tokens
    const accessToken = authService.generateAccessToken({
      userId: user.id,
      tenantId: user.tenantId,
      email: user.email,
      roles,
      permissions,
      hospitalId: user.staffRecord?.branch?.hospitalId,
      branchId: user.staffRecord?.branchId,
      tokenVersion: (user as any).tokenVersion ?? 1,
    });

    const refreshToken = authService.generateRefreshToken();
    await authService.createSession(user.id, refreshToken);

    await prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    const enabledModules = await entitlementService.getTenantModules(user.tenantId);

    await authService.logSecurityEvent(
      user.tenantId,
      'auth.login.success',
      user.id,
      req.ip,
      req.headers['user-agent'] as string
    );

    setSessionCookies(res, accessToken, refreshToken);
    const transportMode = resolveAuthTransportMode(req);

    res.json({
      success: true,
      data: {
        ...(transportMode === 'machine' ? { accessToken, refreshToken } : {}),
        expiresIn: 900, // 15 minutes in seconds
        user: {
          id: user.id,
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
          tenantId: user.tenantId,
          tenantName: user.tenant.name,
          tenantCode: user.tenant.code,
          organizationType: (user.tenant as any).organizationType || 'HOSPITAL',
          isPlatformTenant: isPlatformTenantCode(user.tenant.code) && isPlatformAdminRole(roles),
          roles,
          permissions,
          hospitalId: user.staffRecord?.branch?.hospitalId,
          branchId: user.staffRecord?.branchId,
        },
        enabledModules,
      },
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/auth/refresh
router.post('/refresh', authRateLimiter, async (req, res, next) => {
  try {
    const cookieRefresh = getCookieValue(req.headers.cookie, 'hms_refresh_token');
    if (cookieRefresh) {
      const requestedWith = req.headers['x-requested-with'];
      const origin = req.headers.origin as string | undefined;
      const referer = req.headers.referer as string | undefined;
      const sourceOrigin = origin || referer;

      if (requestedWith !== 'XMLHttpRequest') {
        clearSessionCookies(res);
        throw AppError.forbidden('Missing required CSRF header for session refresh.', 'CSRF_FAILED');
      }
      if (sourceOrigin && !isTrustedOrigin(sourceOrigin)) {
        clearSessionCookies(res);
        throw AppError.forbidden('Untrusted origin for session refresh.', 'CSRF_FAILED');
      }
      if (!sourceOrigin && process.env.NODE_ENV === 'production') {
        clearSessionCookies(res);
        throw AppError.forbidden('Origin header required for session refresh.', 'CSRF_FAILED');
      }
    }
    const rawRefresh = req.body?.refreshToken || cookieRefresh;
    const { refreshToken } = RefreshTokenInputSchema.parse({ refreshToken: rawRefresh });

    const { user, newRefreshToken } = await authService.verifyAndRotateSession(refreshToken);

    if (!user.isActive) {
      clearSessionCookies(res);
      throw AppError.unauthorized('User account is inactive');
    }
    await assertTenantCanAccess(user.tenant);

    const { roles, permissions } = buildRolePermissions(user);

    const accessToken = authService.generateAccessToken({
      userId: user.id,
      tenantId: user.tenantId,
      email: user.email,
      roles,
      permissions,
      hospitalId: user.staffRecord?.branch?.hospitalId,
      branchId: user.staffRecord?.branchId,
      tokenVersion: (user as any).tokenVersion ?? 1,
    });

    await authService.logSecurityEvent(
      user.tenantId,
      'auth.refresh.success',
      user.id,
      req.ip,
      req.headers['user-agent'] as string
    );

    setSessionCookies(res, accessToken, newRefreshToken);
    const transportMode = resolveAuthTransportMode(req);

    res.json({
      success: true,
      data: {
        ...(transportMode === 'machine' ? { accessToken, refreshToken: newRefreshToken } : {}),
        expiresIn: 900,
      },
    });
  } catch (err) {
    clearSessionCookies(res);
    next(err);
  }
});

// POST /api/v1/auth/logout
router.post('/logout', async (req, res, next) => {
  try {
    const hasCookieSession =
      Boolean(getCookieValue(req.headers.cookie, 'hms_refresh_token')) ||
      Boolean(getCookieValue(req.headers.cookie, 'hms_access_token'));
    if (hasCookieSession && !req.headers['authorization']?.startsWith('Bearer ')) {
      const requestedWith = req.headers['x-requested-with'];
      const sourceOrigin = (req.headers.origin as string | undefined) || (req.headers.referer as string | undefined);
      if (requestedWith !== 'XMLHttpRequest') {
        throw AppError.forbidden('Missing required CSRF header for logout.', 'CSRF_FAILED');
      }
      if (sourceOrigin && !isTrustedOrigin(sourceOrigin)) {
        throw AppError.forbidden('Untrusted origin for logout.', 'CSRF_FAILED');
      }
    }
    const refreshToken = req.body?.refreshToken || getCookieValue(req.headers.cookie, 'hms_refresh_token');

    if (refreshToken) {
      await authService.revokeSession(refreshToken);
    }

    const accessToken =
      (req.headers['authorization']?.startsWith('Bearer ')
        ? req.headers['authorization'].slice(7)
        : null) || getCookieValue(req.headers.cookie, 'hms_access_token');
    if (accessToken) {
      try {
        const payload = authService.verifyAccessToken(accessToken);
        await authService.logSecurityEvent(
          payload.tenantId,
          'auth.logout',
          payload.userId,
          req.ip,
          req.headers['user-agent'] as string
        );
      } catch {
        // expired/invalid token on logout is fine
      }
    }

    clearSessionCookies(res);

    res.json({
      success: true,
      message: 'Logged out successfully',
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/auth/me
router.get('/me', authenticateToken, async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user!.userId },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        tenantId: true,
        tenant: {
          select: { name: true, code: true, organizationType: true },
        },
        staffRecord: {
          select: {
            branchId: true,
            branch: { select: { hospitalId: true } },
          },
        },
        doctorRecord: {
          select: {
            branchId: true,
            branch: { select: { hospitalId: true } },
          },
        },
      },
    });

    if (!user) {
      throw AppError.notFound('User not found');
    }

    res.json({
      success: true,
      data: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        tenantId: user.tenantId,
        tenantName: user.tenant.name,
        tenantCode: user.tenant.code,
        organizationType: (user.tenant as any).organizationType || 'HOSPITAL',
        isPlatformTenant:
          isPlatformTenantCode(user.tenant.code) && isPlatformAdminRole(req.user!.roles),
        roles: req.user!.roles,
        permissions: req.user!.permissions,
        hospitalId: user.staffRecord?.branch?.hospitalId || user.doctorRecord?.branch?.hospitalId,
        branchId: user.staffRecord?.branchId || user.doctorRecord?.branchId,
      },
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/auth/capabilities
router.get('/capabilities', authenticateToken, async (req, res, next) => {
  try {
    const enabledModules = await entitlementService.getTenantModules(req.tenantId!);
    const capabilities = defaultResolver.getCapabilities(
      enabledModules,
      req.user!.permissions
    );
    const platformTenant =
      Boolean((req as any).isPlatformTenant) && isPlatformAdminRole(req.user!.roles);

    let editionId = 'custom';
    let editionName = platformTenant ? 'Platform Provider' : 'Custom Edition';
    if (!platformTenant) {
      const enabledSet = new Set(enabledModules);
      for (const preset of Object.values(EDITION_PRESETS)) {
        const resolved = defaultResolver.resolveDependencies(preset.modules).enabled;
        if (
          resolved.length === enabledSet.size &&
          resolved.every((m) => enabledSet.has(m))
        ) {
          editionId = preset.id;
          editionName = preset.name;
          break;
        }
      }
    } else {
      editionId = 'platform-provider';
    }

    res.json({
      success: true,
      data: {
        ...capabilities,
        isPlatformTenant: platformTenant,
        editionId,
        editionName,
      },
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/auth/change-password
router.post('/change-password', authenticateToken, async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = ChangePasswordInputSchema.parse(req.body);

    const user = await prisma.user.findUnique({
      where: { id: req.user!.userId },
    });

    if (!user) {
      throw AppError.notFound('User not found');
    }

    const isValid = await authService.verifyPassword(currentPassword, user.passwordHash);
    if (!isValid) {
      throw AppError.badRequest('Current password does not match');
    }

    const modernHash = await authService.hashPassword(newPassword);

    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: modernHash, tokenVersion: { increment: 1 } },
    });
    await prisma.session.deleteMany({ where: { userId: user.id } }).catch(() => {});
    authService.revokeUserTokens(user.id);
    invalidateAuthCaches({ userId: user.id });

    await authService.logSecurityEvent(
      user.tenantId,
      'auth.password.changed',
      user.id,
      req.ip,
      req.headers['user-agent'] as string
    );

    res.json({
      success: true,
      message: 'Password changed successfully',
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/auth/demo-accounts
router.get('/demo-accounts', async (req, res, next) => {
  try {
    if (process.env.NODE_ENV === 'production' || process.env.DEMO_MODE !== 'true') {
      res.status(404).json({ success: false, error: 'Not Found' });
      return;
    }

    const demoAccounts = [
      { role: 'Hospital Admin', email: 'admin@demo.com', description: 'Full access to hospital settings and modules' },
    ];

    res.json({ success: true, data: demoAccounts });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/auth/demo-status (environment-gated demo availability)
router.get('/demo-status', async (_req, res, next) => {
  try {
    if (!isDemoLoginEnabled()) {
      return res.json({
        success: true,
        data: { enabled: false, options: [] },
      });
    }

    const platformEmail =
      process.env.DEMO_PLATFORM_ADMIN_EMAIL || 'platform-admin@atriowings.demo';
    const hospitalEmail = process.env.DEMO_HOSPITAL_ADMIN_EMAIL || 'admin@demo.com';

    const [platformUser, hospitalUser] = await Promise.all([
      prisma.user.findUnique({
        where: { email: platformEmail },
        include: { tenant: { select: { code: true, isActive: true, status: true } } },
      }),
      prisma.user.findUnique({
        where: { email: hospitalEmail },
        include: { tenant: { select: { code: true, isActive: true, status: true } } },
      }),
    ]);

    res.json({
      success: true,
      data: {
        enabled: true,
        options: [
          {
            type: 'platform_admin',
            label: 'Atriowings Super Admin Demo',
            description:
              'Access the Atriowings company dashboard to manage multiple hospitals, clinics, customer accounts, and module configurations.',
            available: Boolean(
              platformUser?.isActive &&
                platformUser.tenant?.isActive &&
                isPlatformTenantCode(platformUser.tenant?.code)
            ),
          },
          {
            type: 'hospital_admin',
            label: 'Hospital Admin Demo',
            description:
              "Explore a sample hospital's dashboard and hospital management operations.",
            available: Boolean(
              hospitalUser?.isActive &&
                hospitalUser.tenant?.isActive &&
                !isPlatformTenantCode(hospitalUser.tenant?.code)
            ),
          },
        ],
      },
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/auth/demo-login (authenticates a genuine demo account via real JWT + session)
router.post('/demo-login', authRateLimiter, async (req, res, next) => {
  try {
    if (!isDemoLoginEnabled()) {
      throw AppError.forbidden(
        'Demo login is disabled in this environment.',
        'DEMO_DISABLED'
      );
    }

    const type = req.body?.type;
    if (type !== 'platform_admin' && type !== 'hospital_admin') {
      throw AppError.badRequest('Invalid demo login type');
    }

    const targetEmail =
      type === 'platform_admin'
        ? process.env.DEMO_PLATFORM_ADMIN_EMAIL || 'platform-admin@atriowings.demo'
        : process.env.DEMO_HOSPITAL_ADMIN_EMAIL || 'admin@demo.com';

    const user = await prisma.user.findUnique({
      where: { email: targetEmail },
      include: {
        tenant: true,
        roles: {
          include: {
            role: {
              include: {
                permissions: { include: { permission: true } },
              },
            },
          },
        },
        staffRecord: { include: { branch: true } },
      },
    });

    if (!user || !user.isActive) {
      throw AppError.notFound(
        'Demo account is currently unavailable. Please contact the administrator or run database seed.',
        'DEMO_ACCOUNT_UNAVAILABLE'
      );
    }

    await assertTenantCanAccess(user.tenant);

    const { roles, permissions } = buildRolePermissions(user);
    const isPlat = isPlatformTenantCode(user.tenant.code) && isPlatformAdminRole(roles);

    if (type === 'platform_admin' && !isPlat) {
      throw AppError.forbidden(
        'Platform Super Admin demo account is not configured for the platform tenant.',
        'DEMO_ACCOUNT_MISCONFIGURED'
      );
    }
    if (type === 'hospital_admin' && isPlatformTenantCode(user.tenant.code)) {
      throw AppError.forbidden(
        'Hospital Admin demo account must belong to a customer hospital tenant.',
        'DEMO_ACCOUNT_MISCONFIGURED'
      );
    }

    const accessToken = authService.generateAccessToken({
      userId: user.id,
      tenantId: user.tenantId,
      email: user.email,
      roles,
      permissions,
      hospitalId: user.staffRecord?.branch?.hospitalId,
      branchId: user.staffRecord?.branchId,
      tokenVersion: (user as any).tokenVersion ?? 1,
    });

    const refreshToken = authService.generateRefreshToken();
    await authService.createSession(user.id, refreshToken);
    await prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    const enabledModules = await entitlementService.getTenantModules(user.tenantId);

    await authService.logSecurityEvent(
      user.tenantId,
      'auth.demo_login.success',
      user.id,
      req.ip,
      req.headers['user-agent'] as string,
      { demoType: type }
    );

    setSessionCookies(res, accessToken, refreshToken);
    const transportMode = resolveAuthTransportMode(req);

    res.json({
      success: true,
      data: {
        ...(transportMode === 'machine' ? { accessToken, refreshToken } : {}),
        expiresIn: 900,
        user: {
          id: user.id,
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
          tenantId: user.tenantId,
          tenantName: user.tenant.name,
          tenantCode: user.tenant.code,
          organizationType: (user.tenant as any).organizationType || 'HOSPITAL',
          isPlatformTenant: isPlat,
          roles,
          permissions,
          hospitalId: user.staffRecord?.branch?.hospitalId,
          branchId: user.staffRecord?.branchId,
        },
        enabledModules,
      },
    });
  } catch (err) {
    next(err);
  }
});

export default router;
