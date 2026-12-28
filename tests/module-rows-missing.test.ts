import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * A hospital's module rows can be missing (never saved, or removed by a database clean-up).
 * It must then get the modules on its signed license, not a fixed list without Operation Theatre.
 */
const db = vi.hoisted(() => ({
  rows: [] as Array<{ tenantId: string; moduleId: string; enabled: boolean }>,
  configs: [] as Array<{ tenantId: string; configValue: unknown }>,
  licenses: [] as Array<{ tenantId: string; value: string }>,
}));

vi.mock('@enterprise-hms/database', () => {
  const inTenants = (where: any) => (r: { tenantId: string }) => where.tenantId.in.includes(r.tenantId);
  return {
    prisma: {
      tenantEntitlement: { findMany: async ({ where }: any) => db.rows.filter((r) => r.tenantId === where.tenantId) },
      systemConfiguration: { findMany: async ({ where }: any) => db.configs.filter(inTenants(where)) },
      systemSetting: { findMany: async ({ where }: any) => db.licenses.filter(inTenants(where)) },
    },
  };
});

import { EntitlementService } from '../apps/api/src/services/entitlementService';
import { generateEd25519KeyPair, issueLicense } from '../packages/modules/src/licensing';

const keys = generateEd25519KeyPair();
const DAY = 86400000;

function license(modules: string[], expiresAt = new Date(Date.now() + 300 * DAY)) {
  return issueLicense(
    {
      clientId: 'H1',
      clientName: 'Hospital One',
      modules,
      limits: { maxUsers: 10 },
      issuedAt: new Date(Date.now() - 400 * DAY).toISOString(),
      expiresAt: expiresAt.toISOString(),
      gracePeriodDays: 14,
    },
    keys.privateKey,
    keys.publicKey
  );
}

const BOUGHT = ['foundation', 'patients', 'ipd', 'ot'];

describe('Modules of a hospital whose module rows are missing', () => {
  let service: EntitlementService;

  beforeEach(() => {
    vi.stubEnv('PLATFORM_LICENSE_PUBLIC_KEY', keys.publicKey);
    db.rows = [];
    db.configs = [];
    db.licenses = [];
    service = new EntitlementService();
  });

  it('uses the modules on the signed license', async () => {
    db.licenses = [{ tenantId: 'h1', value: JSON.stringify(license(BOUGHT)) }];
    expect((await service.getTenantModules('h1')).sort()).toEqual([...BOUGHT].sort());
    expect(await service.isModuleEnabled('h1', 'ot')).toBe(true);
    expect(await service.isModuleEnabled('h1', 'icu')).toBe(false);
  });

  it('still knows what was bought after the license expires', async () => {
    db.licenses = [{ tenantId: 'h1', value: JSON.stringify(license(BOUGHT, new Date(Date.now() - 90 * DAY))) }];
    expect(await service.isModuleEnabled('h1', 'ot')).toBe(true);
  });

  it('does not trust a changed license', async () => {
    const changed = license(['foundation', 'patients']);
    changed.payload.modules = BOUGHT;
    db.licenses = [{ tenantId: 'h1', value: JSON.stringify(changed) }];
    expect(await service.isModuleEnabled('h1', 'ot')).toBe(false);
  });

  it('falls back to the standard hospital modules when there is no usable license', async () => {
    db.licenses = [{ tenantId: 'h2', value: 'not json' }];
    for (const id of ['h1', 'h2']) {
      const modules = await service.getTenantModules(id);
      expect(modules).toContain('ipd');
      expect(modules).not.toContain('ot');
    }
  });

  it('keeps saved rows in charge, including modules switched off', async () => {
    db.rows = [
      { tenantId: 'h1', moduleId: 'patients', enabled: true },
      { tenantId: 'h1', moduleId: 'ot', enabled: false },
    ];
    db.licenses = [{ tenantId: 'h1', value: JSON.stringify(license(BOUGHT)) }];
    expect(await service.isModuleEnabled('h1', 'patients')).toBe(true);
    expect(await service.isModuleEnabled('h1', 'ot')).toBe(false);
  });

  it('answers for many hospitals at once, and a saved module list comes before the license', async () => {
    db.configs = [{ tenantId: 'h1', configValue: ['patients'] }];
    db.licenses = [
      { tenantId: 'h1', value: JSON.stringify(license(BOUGHT)) },
      { tenantId: 'h2', value: JSON.stringify(license(BOUGHT)) },
    ];
    const result = await service.getModulesWithoutRows(['h1', 'h2', 'h3']);
    expect(result.get('h1')).toEqual(['patients']);
    expect(result.get('h2')).toEqual(BOUGHT);
    expect(result.get('h3')).toContain('ipd');
    expect(await service.getModulesWithoutRows([])).toEqual(new Map());
  });
});
