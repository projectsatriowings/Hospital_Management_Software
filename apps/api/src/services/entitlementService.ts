import { prisma } from '@enterprise-hms/database';
import { defaultResolver, resolvePresetModules, verifyLicense, SignedLicense } from '@enterprise-hms/modules';

interface CachedEntitlements {
  modules: string[];
  expiresAt: number;
}

/**
 * The modules a hospital bought, read from its signed license. An expired license still says what
 * was bought (blocking its use is done elsewhere); a wrong signature is never trusted.
 */
function modulesFromLicense(value?: string | null): string[] | null {
  if (!value) return null;
  try {
    const license = JSON.parse(value) as SignedLicense;
    const check = verifyLicense(license);
    if (!check.isValid && !check.isExpired) return null;
    const modules = license.payload?.modules;
    return Array.isArray(modules) && modules.length > 0 ? modules : null;
  } catch {
    return null;
  }
}

export class EntitlementService {
  private cache = new Map<string, CachedEntitlements>();
  private cacheTtlMs = 60000; // 1 minute TTL

  async getTenantModules(tenantId: string): Promise<string[]> {
    const cached = this.cache.get(tenantId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.modules;
    }

    try {
      let requestedModules: string[] = [];

      // Entitlement rows set by the platform admin are authoritative once any exist, including
      // rows that switch modules off: a tenant with every module disabled must not fall back
      // to a preset.
      const entitlements = await prisma.tenantEntitlement.findMany({
        where: { tenantId },
        select: { moduleId: true, enabled: true },
      });

      if (entitlements.length > 0) {
        requestedModules = entitlements.filter((e: any) => e.enabled).map((e: any) => e.moduleId);
      } else {
        requestedModules = (await this.getModulesWithoutRows([tenantId])).get(tenantId)!;
      }

      const { enabled } = defaultResolver.resolveDependencies(requestedModules);

      this.cache.set(tenantId, {
        modules: enabled,
        expiresAt: Date.now() + this.cacheTtlMs,
      });

      return enabled;
    } catch (err) {
      // Fail closed: a database error must not unlock modules the hospital never bought.
      // The error surfaces as a 500 instead of silently granting hospital-standard.
      throw err;
    }
  }

  /**
   * Modules for tenants that have no entitlement rows at all (never saved, or the rows were
   * deleted): the saved module list, else the modules on the signed license, else hospital-standard.
   * The platform admin screens use this too, so they show what the hospital can really open.
   */
  async getModulesWithoutRows(tenantIds: string[]): Promise<Map<string, string[]>> {
    const result = new Map<string, string[]>();
    if (tenantIds.length === 0) return result;

    const configs = await prisma.systemConfiguration.findMany({
      where: { tenantId: { in: tenantIds }, configKey: 'enabled_modules' },
      select: { tenantId: true, configValue: true },
    });
    for (const config of configs) {
      if (Array.isArray(config.configValue) && !result.has(config.tenantId)) {
        result.set(config.tenantId, config.configValue as string[]);
      }
    }

    const withoutConfig = tenantIds.filter((id) => !result.has(id));
    if (withoutConfig.length > 0) {
      const licenses = await prisma.systemSetting.findMany({
        where: { tenantId: { in: withoutConfig }, key: 'license_signed_json' },
        select: { tenantId: true, value: true },
      });
      const licenseByTenant = new Map(licenses.map((l) => [l.tenantId, l.value]));
      for (const id of withoutConfig) {
        result.set(
          id,
          modulesFromLicense(licenseByTenant.get(id)) ?? resolvePresetModules('hospital-standard').enabled
        );
      }
    }
    return result;
  }

  async setTenantModules(tenantId: string, modules: string[]): Promise<string[]> {
    const { enabled } = defaultResolver.resolveDependencies(modules);

    await prisma.systemConfiguration.upsert({
      where: {
        tenantId_hospitalId_branchId_configKey: {
          tenantId,
          hospitalId: '',
          branchId: '',
          configKey: 'enabled_modules',
        },
      },
      update: {
        configValue: enabled,
      },
      create: {
        tenantId,
        hospitalId: '',
        branchId: '',
        configKey: 'enabled_modules',
        configValue: enabled,
      },
    });

    this.cache.set(tenantId, {
      modules: enabled,
      expiresAt: Date.now() + this.cacheTtlMs,
    });

    return enabled;
  }

  async isModuleEnabled(tenantId: string, moduleId: string): Promise<boolean> {
    if (moduleId === 'foundation') return true;
    const modules = await this.getTenantModules(tenantId);
    return modules.includes(moduleId);
  }

  invalidateCache(tenantId?: string) {
    if (tenantId) {
      this.cache.delete(tenantId);
    } else {
      this.cache.clear();
    }
  }
}

export const entitlementService = new EntitlementService();
