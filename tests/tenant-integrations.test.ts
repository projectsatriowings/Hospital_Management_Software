import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  encryptIntegrationSecrets,
  decryptIntegrationSecrets,
  maskSecretValue,
  listTenantIntegrations,
  saveTenantIntegrationConfig,
  testTenantIntegration,
} from '../apps/api/src/utils/tenantIntegrations';

describe('Per-Tenant Integration Config, Encryption & Health Checks', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = 'test-jwt-secret-key-at-least-32-characters-long';
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_USER;
    delete process.env.RAZORPAY_KEY_ID;
    delete process.env.RAZORPAY_KEY_SECRET;
    delete process.env.ABDM_CLIENT_ID;
    delete process.env.ABDM_CLIENT_SECRET;
    delete process.env.PACS_VIEWER_URL;
  });

  it('encrypts and decrypts credentials via AES-256-GCM and masks secrets', () => {
    const encoded = encryptIntegrationSecrets({ keyId: 'rzp_test_123456', keySecret: 'supersecret9876' });
    expect(encoded).not.toContain('supersecret9876');
    const decoded = decryptIntegrationSecrets(encoded);
    expect(decoded).toEqual({ keyId: 'rzp_test_123456', keySecret: 'supersecret9876' });
    expect(maskSecretValue('supersecret9876')).toBe('••••9876');
  });

  it('reports honest statuses (NOT_CONFIGURED, DEFERRED, ACTIVE, LOCAL_FALLBACK) with masked secrets', async () => {
    const prismaTenant = {
      hospitalSetting: { findMany: vi.fn().mockResolvedValue([]) },
      systemSetting: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const list = await listTenantIntegrations(prismaTenant, 'tenant-1', 'hosp-1');
    const byId = Object.fromEntries(list.map((i) => [i.id, i]));

    expect(byId.smtp.status).toBe('NOT_CONFIGURED');
    expect(byId.sms.status).toBe('NOT_CONFIGURED');
    expect(byId.razorpay.status).toBe('NOT_CONFIGURED');
    expect(byId.stripe.status).toBe('DEFERRED');
    expect(byId.payu.status).toBe('DEFERRED');
    expect(byId.pacs.status).toBe('DEFERRED');
    expect(byId.analyser.status).toBe('DEFERRED');
    expect(byId.abdm.status).toBe('DEFERRED');
    expect(byId.fhir.status).toBe('CONFIGURED');
    expect(byId.s3.status).toBe('LOCAL_FALLBACK');
    expect(byId.smtp.testable).toBe(false);
    expect(byId.abdm.testable).toBe(false);
  });

  it('saves encrypted config while preserving masked secrets and records health check timestamp', async () => {
    const store = new Map<string, string>();
    const prismaTenant = {
      hospitalSetting: {
        findMany: vi.fn().mockResolvedValue([]),
        upsert: vi.fn().mockResolvedValue({}),
      },
      systemSetting: {
        findMany: vi.fn().mockImplementation(async () =>
          Array.from(store.entries()).map(([key, value]) => ({ key, value }))
        ),
        findFirst: vi.fn().mockImplementation(async ({ where }: any) => {
          const val = store.get(where.key);
          return val ? { key: where.key, value: val } : null;
        }),
        upsert: vi.fn().mockImplementation(async ({ where, create, update }: any) => {
          const k = where.tenantId_key.key;
          const v = store.has(k) ? update.value : create.value;
          store.set(k, v);
          return { key: k, value: v };
        }),
        deleteMany: vi.fn().mockImplementation(async ({ where }: any) => {
          store.delete(where.key);
          return { count: 1 };
        }),
      },
    };

    await saveTenantIntegrationConfig(prismaTenant, 'tenant-1', 'razorpay', {
      keyId: 'rzp_test_abcdef',
      keySecret: 'secret_xyz_1234',
    });

    // Save again with masked secret placeholder -> must preserve original secret
    await saveTenantIntegrationConfig(prismaTenant, 'tenant-1', 'razorpay', {
      keyId: 'rzp_test_updated',
      keySecret: '••••1234',
    });

    const saved = decryptIntegrationSecrets(store.get('integration_config:razorpay')!);
    expect(saved.keyId).toBe('rzp_test_updated');
    expect(saved.keySecret).toBe('secret_xyz_1234');

    // Configured without a passing health check -> CONFIGURED, never ACTIVE
    const afterSave = await listTenantIntegrations(prismaTenant, 'tenant-1', 'hosp-1');
    const rzpAfterSave = afterSave.find((i) => i.id === 'razorpay');
    expect(rzpAfterSave?.status).toBe('CONFIGURED');
    expect(rzpAfterSave?.testable).toBe(true);

    // Test FHIR built-in integration -> ACTIVE with lastCheckedAt
    const fhirTest = await testTenantIntegration(prismaTenant, 'tenant-1', 'fhir', 'hosp-1');
    expect(fhirTest.status).toBe('ACTIVE');
    expect(fhirTest.lastCheckedAt).toBeTruthy();

    // Test unconfigured ABDM -> DEFERRED with lastCheckedAt
    const abdmTest = await testTenantIntegration(prismaTenant, 'tenant-1', 'abdm', 'hosp-1');
    expect(abdmTest.status).toBe('DEFERRED');
    expect(abdmTest.message).toMatch(/Deferred|Coming soon/i);
  });
});
