import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { prisma } from '@enterprise-hms/database';
import {
  LoginInputSchema,
  RefreshTokenInputSchema,
  ChangePasswordInputSchema,
} from '@enterprise-hms/types';
import { defaultResolver, EDITION_PRESETS, getCanonicalCatalog } from '@enterprise-hms/modules';
import { authService } from '../services/authService';
import { entitlementService } from '../services/entitlementService';
import { resolveUserRolesAndPermissions } from '../utils/standardRoles';
import { authenticateToken, invalidateAuthCaches } from '../middleware/auth';
import { getOrSetTenantCache } from '../utils/tenantCache';
import { authRateLimiter } from '../middleware/rateLimit';
import { getTenantLicenseBlock } from '../utils/licenseQuota';
import { AppError } from '../utils/errors';
import { doctorAccessOf } from '../utils/doctorAccess';
import { sendEmail } from '../services/mailer';
import { getGuide, GuideEventSchema, saveGuide } from '../services/guideService';
import {
  createMfaChallenge,
  enableMfa,
  getMfaStatus,
  isMfaEnabled,
  readMfaChallenge,
  removeMfa,
  startMfaSetup,
  verifyMfaCode,
} from '../services/mfaService';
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

async function assertTenantCanAccess(tenant: any, isHospitalAdmin = false): Promise<{ subscriptionExpired: boolean }> {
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
  // An expired (past grace) or revoked licence stops sign-in for non-admin users; Hospital Admin can sign in with locked modules
  const licenseBlock = await getTenantLicenseBlock(tenant.id, tenant.code);
  if (licenseBlock) {
    if (licenseBlock.code === 'LICENSE_EXPIRED') {
      if (!isHospitalAdmin) {
        throw AppError.forbidden(
          "Your hospital's subscription has expired. Please consult management.",
          'SUBSCRIPTION_EXPIRED'
        );
      }
      return { subscriptionExpired: true };
    }
    throw licenseBlock;
  }
  return { subscriptionExpired: false };
}

function buildRolePermissions(user: any): { roles: string[]; permissions: string[] } {
  return resolveUserRolesAndPermissions(
    user.roles,
    isPlatformTenantCode(user.tenant?.code),
    doctorAccessOf(user.doctorRecord)
  );
}

const LOGIN_USER_INCLUDE = {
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
  doctorRecord: { select: { doctorType: true, accessAreas: true } },
} as const;

// Wrong codes are counted apart from wrong passwords, so a correct password never clears them.
const mfaLockKey = (email: string) => `mfa:${email}`;
const resetLockKey = (email: string) => `reset:${email}`;

function isAdminRoleList(roles: string[]): boolean {
  return (
    roles.includes('Hospital Admin') || roles.includes('System Administrator') || roles.includes('Super Admin')
  );
}

/** Opens the session once every login step has passed. */
async function completeLogin(
  req: Request,
  res: Response,
  user: any,
  access: { roles: string[]; permissions: string[]; subscriptionExpired: boolean }
) {
  const { roles, permissions, subscriptionExpired } = access;
  const accessToken = authService.generateAccessToken(
    {
      userId: user.id,
      tenantId: user.tenantId,
      email: user.email,
      roles,
      permissions,
      hospitalId: user.staffRecord?.branch?.hospitalId,
      branchId: user.staffRecord?.branchId,
      tokenVersion: (user as any).tokenVersion ?? 1,
    },
    { compactPermissions: true }
  );

  const refreshToken = authService.generateRefreshToken();
  const [, enabledModules] = await Promise.all([
    authService.createSession(user.id, refreshToken),
    entitlementService.getTenantModules(user.tenantId),
    prisma.user
      .update({
        where: { id: user.id },
        data: { lastLoginAt: new Date() },
      })
      .catch(() => {}),
    authService
      .logSecurityEvent(
        user.tenantId,
        'auth.login.success',
        user.id,
        req.ip,
        req.headers['user-agent'] as string
      )
      .catch(() => {}),
  ]);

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
        subscriptionExpired,
        mustChangePassword: user.mustChangePassword,
        doctorAccess: roles.every((r) => r === 'Doctor') ? doctorAccessOf(user.doctorRecord) : null,
      },
      enabledModules: subscriptionExpired ? [] : enabledModules,
    },
  });
}

const MfaCodeSchema = z.string().trim().min(6, 'Enter the 6-digit code').max(20);

async function assertMfaCode(req: Request, user: { id: string; email: string; tenantId: string }, code: string) {
  const lockKey = mfaLockKey(user.email);
  authService.checkAccountLockout(lockKey);
  if (!(await verifyMfaCode(user.id, code))) {
    await authService.logSecurityEvent(user.tenantId, 'auth.mfa.failed', user.id, req.ip, req.headers['user-agent'] as string);
    authService.recordFailedLogin(lockKey);
    authService.checkAccountLockout(lockKey);
    throw AppError.badRequest(
      'That code is wrong or was already used. Wait for the next code in your app and try again.',
      'MFA_CODE_INVALID'
    );
  }
  authService.resetFailedAttempts(lockKey);
}

async function assertOwnPassword(req: Request, password: string) {
  const user = await prisma.user.findUnique({
    where: { id: req.user!.userId },
    select: { id: true, email: true, tenantId: true, passwordHash: true },
  });
  if (!user) throw AppError.notFound('User not found');
  authService.checkAccountLockout(user.email);
  if (!(await authService.verifyPassword(password, user.passwordHash))) {
    authService.recordFailedLogin(user.email);
    throw AppError.badRequest('Password does not match');
  }
  authService.resetFailedAttempts(user.email);
  return user;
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
      include: LOGIN_USER_INCLUDE,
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

    const { roles, permissions } = buildRolePermissions(user);
    const { subscriptionExpired } = await assertTenantCanAccess(user.tenant, isAdminRoleList(roles));

    // Auto-upgrade legacy password hash to Argon2id if needed
    if (!user.passwordHash.startsWith('$argon2')) {
      const modernHash = await authService.hashPassword(password);
      await prisma.user.update({
        where: { id: user.id },
        data: { passwordHash: modernHash },
      }).catch(() => {});
    }

    if (await isMfaEnabled(user.id)) {
      authService.checkAccountLockout(mfaLockKey(user.email));
      return res.json({
        success: true,
        data: { mfaRequired: true, mfaToken: createMfaChallenge(user) },
      });
    }

    await completeLogin(req, res, user, { roles, permissions, subscriptionExpired });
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
    const { subscriptionExpired } = await assertTenantCanAccess(user.tenant);

    const { roles, permissions } = buildRolePermissions(user);

    const accessToken = authService.generateAccessToken(
      {
        userId: user.id,
        tenantId: user.tenantId,
        email: user.email,
        roles,
        permissions,
        hospitalId: user.staffRecord?.branch?.hospitalId,
        branchId: user.staffRecord?.branchId,
        tokenVersion: (user as any).tokenVersion ?? 1,
      },
      { compactPermissions: true }
    );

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
    const { data: user } = await getOrSetTenantCache({
      tenantId: req.tenantId!,
      namespace: 'auth:me',
      key: req.user!.userId,
      ttlSeconds: 60,
      loader: async () =>
        prisma.user.findUnique({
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
        }),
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
        doctorAccess: req.doctorAccess ?? null,
        mustChangePassword: Boolean(req.mustChangePassword),
      },
    });
  } catch (err) {
    next(err);
  }
});

// First-time guide: whether it should start for this login, and what it has shown
router.get('/guide', authenticateToken, async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user!.userId },
      select: { createdAt: true, mustChangePassword: true },
    });
    const owner = { tenantId: req.tenantId!, kind: 'user' as const, id: req.user!.userId };
    res.json({ success: true, data: await getGuide(owner, user || { createdAt: null }) });
  } catch (err) {
    next(err);
  }
});

router.post('/guide', authenticateToken, async (req, res, next) => {
  try {
    const event = GuideEventSchema.parse(req.body);
    const owner = { tenantId: req.tenantId!, kind: 'user' as const, id: req.user!.userId };
    res.json({ success: true, data: await saveGuide(owner, event) });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/auth/capabilities
router.get('/capabilities', authenticateToken, async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const { data: payload } = await getOrSetTenantCache({
      tenantId,
      namespace: 'auth:capabilities',
      key: userId,
      ttlSeconds: 60,
      loader: async () => {
        const enabledModules = await entitlementService.getTenantModules(tenantId);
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

        const canonicalCatalog = getCanonicalCatalog().map((m) => ({
          id: m.id,
          name: m.name,
          description: m.description,
          kind: m.kind,
          status: m.status || 'ENABLED',
          statusReason: m.statusReason,
          enabledForTenant: m.id === 'foundation' || enabledModules.includes(m.id),
        }));

        return {
          ...capabilities,
          catalogModules: canonicalCatalog,
          isPlatformTenant: platformTenant,
          editionId,
          editionName,
        };
      },
    });

    res.json({
      success: true,
      data: payload,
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
    if (newPassword === currentPassword) {
      throw AppError.badRequest('Choose a password different from the current one');
    }

    const modernHash = await authService.hashPassword(newPassword);

    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: modernHash, mustChangePassword: false, tokenVersion: { increment: 1 } },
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

// POST /api/v1/auth/mfa/verify — second login step: the code from the authenticator app
router.post('/mfa/verify', authRateLimiter, async (req, res, next) => {
  try {
    const { mfaToken, code } = z
      .object({ mfaToken: z.string().min(1), code: MfaCodeSchema })
      .parse(req.body);
    const challenge = readMfaChallenge(mfaToken);

    const user = await prisma.user.findUnique({
      where: { id: challenge.userId },
      include: LOGIN_USER_INCLUDE,
    });
    // A password change or sign-out-everywhere after the first step cancels it
    if (!user || !user.isActive || !user.tenant?.isActive || user.tokenVersion !== challenge.tokenVersion) {
      throw AppError.unauthorized('This login step has expired. Please sign in again.', 'MFA_CHALLENGE_EXPIRED');
    }

    await assertMfaCode(req, user, code);

    const { roles, permissions } = buildRolePermissions(user);
    const { subscriptionExpired } = await assertTenantCanAccess(user.tenant, isAdminRoleList(roles));
    await completeLogin(req, res, user, { roles, permissions, subscriptionExpired });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/auth/mfa — is two-step login on for the signed-in user
router.get('/mfa', authenticateToken, async (req, res, next) => {
  try {
    res.json({ success: true, data: await getMfaStatus(req.user!.userId) });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/auth/mfa/setup — new QR code to scan (login does not change until it is confirmed)
router.post('/mfa/setup', authRateLimiter, authenticateToken, async (req, res, next) => {
  try {
    const { password } = z.object({ password: z.string().min(1, 'Password is required') }).parse(req.body);
    const user = await assertOwnPassword(req, password);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data: await startMfaSetup(user.id, user.email) });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/auth/mfa/enable — confirm the first code, then ask for one at every login
router.post('/mfa/enable', authRateLimiter, authenticateToken, async (req, res, next) => {
  try {
    const { code } = z.object({ code: MfaCodeSchema }).parse(req.body);
    const userId = req.user!.userId;
    if (await isMfaEnabled(userId)) {
      throw AppError.conflict('Two-step login is already on.');
    }
    await assertMfaCode(req, { id: userId, email: req.user!.email, tenantId: req.tenantId! }, code);
    const recoveryCodes = await enableMfa(userId);
    await authService.logSecurityEvent(req.tenantId!, 'auth.mfa.enabled', userId, req.ip, req.headers['user-agent'] as string);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data: { recoveryCodes } });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/auth/mfa/disable — needs both the password and a code
router.post('/mfa/disable', authRateLimiter, authenticateToken, async (req, res, next) => {
  try {
    const { password, code } = z
      .object({ password: z.string().min(1, 'Password is required'), code: MfaCodeSchema })
      .parse(req.body);
    const user = await assertOwnPassword(req, password);
    await assertMfaCode(req, user, code);
    await removeMfa(user.id);
    await authService.logSecurityEvent(user.tenantId, 'auth.mfa.disabled', user.id, req.ip, req.headers['user-agent'] as string);
    res.json({ success: true, message: 'Two-step login is off.' });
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
        doctorRecord: { select: { doctorType: true, accessAreas: true } },
      },
    });

    if (!user || !user.isActive) {
      throw AppError.notFound(
        'Demo account is currently unavailable. Please contact the administrator or run database seed.',
        'DEMO_ACCOUNT_UNAVAILABLE'
      );
    }

    const { subscriptionExpired } = await assertTenantCanAccess(user.tenant, type === 'hospital_admin');

    const { roles, permissions } = buildRolePermissions(user);
    const isPlat = isPlatformTenantCode(user.tenant.code) && isPlatformAdminRole(roles);

    if (await isMfaEnabled(user.id)) {
      throw AppError.forbidden('This account uses two-step login. Sign in with its password and code.', 'MFA_REQUIRED');
    }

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

    const accessToken = authService.generateAccessToken(
      {
        userId: user.id,
        tenantId: user.tenantId,
        email: user.email,
        roles,
        permissions,
        hospitalId: user.staffRecord?.branch?.hospitalId,
        branchId: user.staffRecord?.branchId,
        tokenVersion: (user as any).tokenVersion ?? 1,
      },
      { compactPermissions: true }
    );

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
          subscriptionExpired,
          doctorAccess: roles.every((r) => r === 'Doctor') ? doctorAccessOf(user.doctorRecord) : null,
        },
        enabledModules: subscriptionExpired ? [] : enabledModules,
      },
    });
  } catch (err) {
    next(err);
  }
});

const ForgotPasswordSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address'),
});

const ResetPasswordSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address'),
  code: z.string().trim().min(6, 'Reset code must be 6 digits').max(12),
  newPassword: z.string().min(8, 'New password must be at least 8 characters'),
});

// POST /api/v1/auth/forgot-password (Self-service password reset request)
router.post('/forgot-password', authRateLimiter, async (req, res, next) => {
  try {
    const { email } = ForgotPasswordSchema.parse(req.body);
    const normalizedEmail = email.toLowerCase();
    const user = await prisma.user.findFirst({
      where: { email: normalizedEmail, isActive: true },
      select: { id: true, tenantId: true, email: true, firstName: true },
    });

    if (user) {
      const code = String(crypto.randomInt(100000, 1000000));
      const codeHash = crypto.createHash('sha256').update(code).digest('hex');
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
      const key = `pwd_reset_${user.id}`;
      const payload = JSON.stringify({ codeHash, expiresAt });

      const existing = await prisma.systemSetting.findFirst({
        where: { tenantId: user.tenantId, key },
      });
      if (existing) {
        await prisma.systemSetting.update({ where: { id: existing.id }, data: { value: payload } });
      } else {
        await prisma.systemSetting.create({ data: { tenantId: user.tenantId, key, value: payload } });
      }

      // Not awaited: the reply must take the same time whether or not the account exists
      void sendEmail(user.tenantId, {
        to: user.email,
        subject: 'Your HMS password reset code',
        text: `Hello ${user.firstName},\n\nYour password reset code is ${code}. It works for 15 minutes.\n\nIf you did not ask for this, ignore this email; your password has not changed.`,
        webhookPayload: { type: 'PASSWORD_RESET', to: user.email, firstName: user.firstName, code, expiresAt },
      })
        .then((sent) => {
          if (!sent) console.warn('[AUTH] Password reset email not sent: no email server is set up for this hospital.');
        })
        .catch((err) => console.error('[AUTH] Password reset email failed:', err?.message));

      await authService.logSecurityEvent(
        user.tenantId,
        'auth.password_reset.requested',
        user.id,
        req.ip,
        req.headers['user-agent'] as string
      );
    }

    res.json({
      success: true,
      message:
        'If an active account exists for that email, a 6-digit code is on its way (valid for 15 minutes). If nothing arrives, ask your hospital admin to reset your password.',
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/auth/reset-password (Verify reset code and update password)
router.post('/reset-password', authRateLimiter, async (req, res, next) => {
  try {
    const { email, code, newPassword } = ResetPasswordSchema.parse(req.body);
    const normalizedEmail = email.toLowerCase();
    authService.checkAccountLockout(resetLockKey(normalizedEmail));
    const user = await prisma.user.findFirst({
      where: { email: normalizedEmail, isActive: true },
      select: { id: true, tenantId: true, email: true },
    });

    if (!user) {
      throw AppError.badRequest('Invalid or expired password reset code');
    }

    const key = `pwd_reset_${user.id}`;
    const setting = await prisma.systemSetting.findFirst({
      where: { tenantId: user.tenantId, key },
    });
    if (!setting?.value) {
      throw AppError.badRequest('No active password reset request found. Please request a new code.');
    }

    let parsed: { codeHash?: string; expiresAt?: string } = {};
    try {
      parsed = JSON.parse(setting.value);
    } catch {
      throw AppError.badRequest('Invalid password reset token state');
    }

    if (!parsed.expiresAt || new Date(parsed.expiresAt).getTime() < Date.now()) {
      await prisma.systemSetting.delete({ where: { id: setting.id } });
      throw AppError.badRequest('Password reset code has expired. Please request a new one.');
    }

    const submittedHash = crypto.createHash('sha256').update(code.trim()).digest('hex');
    if (submittedHash !== parsed.codeHash) {
      authService.recordFailedLogin(resetLockKey(normalizedEmail));
      throw AppError.badRequest('Invalid password reset code');
    }

    const passwordHash = await authService.hashPassword(newPassword);
    await prisma.$transaction([
      prisma.user.update({
        where: { id: user.id },
        data: { passwordHash, mustChangePassword: false },
      }),
      prisma.systemSetting.delete({ where: { id: setting.id } }),
    ]);

    // Whoever was signed in with the old password is signed out
    await authService.revokeUserTokensPersistent(user.id);
    invalidateAuthCaches({ userId: user.id });
    authService.resetFailedAttempts(user.email);
    authService.resetFailedAttempts(resetLockKey(normalizedEmail));
    await authService.logSecurityEvent(
      user.tenantId,
      'auth.password_reset.completed',
      user.id,
      req.ip,
      req.headers['user-agent'] as string
    );

    res.json({
      success: true,
      message: 'Your password has been reset successfully. You can now sign in with your new password.',
    });
  } catch (err) {
    next(err);
  }
});

export default router;
