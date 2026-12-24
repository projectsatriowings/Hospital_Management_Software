import { prisma } from '@enterprise-hms/database';
import { verifyLicense, SignedLicense } from '@enterprise-hms/modules';
import { AppError } from '../utils/errors';
import { isPlatformTenantCode } from './platformTenant';

export type LicenseQuotaResource = 'users' | 'beds' | 'hospitals' | 'branches';

const LICENSE_BLOCK_TTL_MS = 15_000;
const licenseBlockCache = new Map<
  string,
  { rawValue: string | null; block: { message: string; code: string } | null; expiresAt: number }
>();

export function invalidateLicenseCache(tenantId?: string) {
  if (tenantId) {
    licenseBlockCache.delete(tenantId);
  } else {
    licenseBlockCache.clear();
  }
}

export function evaluateLicenseBlockFromValue(
  rawValue: string | null | undefined
): { message: string; code: string } | null {
  if (!rawValue) return null;

  let parsed: SignedLicense & { revoked?: boolean };
  try {
    parsed = JSON.parse(rawValue);
  } catch {
    return { message: 'Invalid organization license configuration.', code: 'LICENSE_INVALID' };
  }
  if (parsed.revoked) {
    return {
      message: 'Your organization licence has been revoked. Please contact Atriowings support.',
      code: 'LICENSE_REVOKED',
    };
  }
  if (verifyLicense(parsed).isReadOnly) {
    return {
      message: 'Your organization licence has expired. Please contact Atriowings to renew it.',
      code: 'LICENSE_EXPIRED',
    };
  }
  return null;
}

export function setCachedLicenseBlock(tenantId: string, rawValue: string | null | undefined) {
  if (process.env.NODE_ENV === 'test') return null;
  const block = evaluateLicenseBlockFromValue(rawValue);
  licenseBlockCache.set(tenantId, {
    rawValue: rawValue ?? null,
    block,
    expiresAt: Date.now() + LICENSE_BLOCK_TTL_MS,
  });
  return block ? AppError.forbidden(block.message, block.code) : null;
}

export function getCachedLicenseBlockIfFresh(tenantId: string): { hit: boolean; error: AppError | null } {
  if (process.env.NODE_ENV === 'test') return { hit: false, error: null };
  const entry = licenseBlockCache.get(tenantId);
  if (!entry || entry.expiresAt <= Date.now()) {
    if (entry) licenseBlockCache.delete(tenantId);
    return { hit: false, error: null };
  }
  return {
    hit: true,
    error: entry.block ? AppError.forbidden(entry.block.message, entry.block.code) : null,
  };
}

/**
 * Enforces signed license quota limits (maxUsers, maxBeds, maxHospitals, maxBranches) for a tenant.
 * No-ops if the tenant has no signed license installed; rejects if the license is
 * tampered/invalid or if currentCount >= configured limit.
 */
export async function enforceLicenseQuota(
  tenantId: string,
  resource: LicenseQuotaResource,
  currentCount: number
): Promise<void> {
  const licSetting = await prisma.systemSetting.findFirst({
    where: { tenantId, key: 'license_signed_json' },
    select: { value: true },
  });

  if (!licSetting?.value) return;

  let parsed: SignedLicense & { revoked?: boolean };
  try {
    parsed = JSON.parse(licSetting.value);
  } catch {
    throw AppError.forbidden('Invalid organization license configuration.', 'LICENSE_INVALID');
  }

  if (parsed.revoked) {
    throw AppError.forbidden(
      'Organization license has been revoked. System is in read-only mode.',
      'LICENSE_REVOKED'
    );
  }

  const check = verifyLicense(parsed);
  if (!check.isValid && !check.inGracePeriod) {
    throw AppError.forbidden(
      check.isExpired
        ? 'Organization license has expired past its grace period. System is in read-only mode.'
        : 'Invalid organization license signature.',
      check.isExpired ? 'LICENSE_EXPIRED_READ_ONLY' : 'LICENSE_INVALID'
    );
  }

  const limits = parsed.payload?.limits;
  if (!limits) return;

  if (resource === 'users') {
    const maxUsers = limits.maxUsers ?? limits.users;
    if (typeof maxUsers === 'number' && maxUsers >= 1 && currentCount >= maxUsers) {
      throw AppError.forbidden(
        `Licensed user limit reached (${currentCount}/${maxUsers} users). Upgrade your license to add more staff.`,
        'USER_LIMIT_EXCEEDED'
      );
    }
  } else if (resource === 'beds') {
    const maxBeds = limits.maxBeds ?? limits.beds;
    if (typeof maxBeds === 'number' && maxBeds >= 0 && currentCount >= maxBeds) {
      throw AppError.forbidden(
        `Licensed bed limit reached (${currentCount}/${maxBeds} beds). Upgrade your license to add more beds.`,
        'BED_LIMIT_EXCEEDED'
      );
    }
  } else if (resource === 'hospitals') {
    const maxHospitals = limits.maxHospitals ?? limits.hospitals;
    if (typeof maxHospitals === 'number' && maxHospitals >= 1 && currentCount >= maxHospitals) {
      throw AppError.forbidden(
        `Licensed hospital limit reached (${currentCount}/${maxHospitals} hospitals). Upgrade your license to add more hospitals.`,
        'HOSPITAL_LIMIT_EXCEEDED'
      );
    }
  } else if (resource === 'branches') {
    const tierUpper = String(parsed.payload?.tier || '').toUpperCase();
    if (tierUpper === 'STANDARD' && currentCount >= 1) {
      throw AppError.forbidden(
        'STANDARD plan is strictly single-branch (Main Branch only). Upgrade to PREMIUM or CUSTOM to add branches.',
        'BRANCH_LIMIT_EXCEEDED'
      );
    }
    const maxBranches = limits.maxBranches ?? limits.branches;
    if (typeof maxBranches === 'number' && maxBranches >= 1 && currentCount >= maxBranches) {
      throw AppError.forbidden(
        `Licensed branch limit reached (${currentCount}/${maxBranches} branches, including the main branch). Upgrade your license to add more branches.`,
        'BRANCH_LIMIT_EXCEEDED'
      );
    }
  }
}

/**
 * Returns why a customer tenant may not use the system because of its licence, or null.
 * A revoked licence, or one expired past its grace period, stops sign-in and all API use
 * (platform tenants and tenants without a signed licence are not affected). During the
 * grace period the tenant keeps working and sees a renewal warning.
 */
export async function getTenantLicenseBlock(
  tenantId: string,
  tenantCode?: string | null
): Promise<AppError | null> {
  if (isPlatformTenantCode(tenantCode)) return null;
  const cached = getCachedLicenseBlockIfFresh(tenantId);
  if (cached.hit) return cached.error;

  const licSetting = await prisma.systemSetting.findFirst({
    where: { tenantId, key: 'license_signed_json' },
    select: { value: true },
  });
  const block = evaluateLicenseBlockFromValue(licSetting?.value);
  if (process.env.NODE_ENV !== 'test') {
    licenseBlockCache.set(tenantId, {
      rawValue: licSetting?.value ?? null,
      block,
      expiresAt: Date.now() + LICENSE_BLOCK_TTL_MS,
    });
  }
  return block ? AppError.forbidden(block.message, block.code) : null;
}
