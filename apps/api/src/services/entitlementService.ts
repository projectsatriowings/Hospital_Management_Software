import { prisma } from '@enterprise-hms/database';
import { defaultResolver, resolvePresetModules } from '@enterprise-hms/modules';

interface CachedEntitlements {
  modules: string[];
  expiresAt: number;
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
        // Look for custom module configuration stored in system_configurations
        const config = await prisma.systemConfiguration.findFirst({
          where: {
            tenantId,
            configKey: 'enabled_modules',
          },
        });

        if (config && Array.isArray(config.configValue)) {
          requestedModules = config.configValue as string[];
        } else {
          // Default to hospital-standard preset if not explicitly configured
          const standard = resolvePresetModules('hospital-standard');
          requestedModules = standard.enabled;
        }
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
