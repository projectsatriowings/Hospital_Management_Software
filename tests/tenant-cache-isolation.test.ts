import { describe, it, expect, beforeEach } from 'vitest';
import {
  buildTenantCacheKey,
  getOrSetTenantCache,
  invalidateTenantCache,
  clearAllMemoryTenantCache,
} from '../apps/api/src/utils/tenantCache';

describe('Tenant-Scoped Cache Isolation', () => {
  beforeEach(() => {
    clearAllMemoryTenantCache();
    process.env.ENABLE_TEST_CACHE = 'true';
  });

  it('requires non-empty tenantId in cache keys', () => {
    expect(() => buildTenantCacheKey('', 'masters:departments')).toThrow(/tenantId is required/i);
    expect(buildTenantCacheKey('tenant-a', 'masters:departments', 'all')).toBe(
      'hms:t:tenant-a:masters:departments:all'
    );
  });

  it('isolates cached entries between tenant A and tenant B', async () => {
    const resA = await getOrSetTenantCache({
      tenantId: 'tenant-a',
      namespace: 'masters:departments',
      key: 'all',
      ttlSeconds: 300,
      loader: async () => [{ id: 'dept-a', name: 'Cardiology A' }],
    });
    const resB = await getOrSetTenantCache({
      tenantId: 'tenant-b',
      namespace: 'masters:departments',
      key: 'all',
      ttlSeconds: 300,
      loader: async () => [{ id: 'dept-b', name: 'Neurology B' }],
    });

    expect(resA.hit).toBe(false);
    expect(resB.hit).toBe(false);
    expect(resA.data[0].id).toBe('dept-a');
    expect(resB.data[0].id).toBe('dept-b');

    const hitA = await getOrSetTenantCache({
      tenantId: 'tenant-a',
      namespace: 'masters:departments',
      key: 'all',
      ttlSeconds: 300,
      loader: async () => [{ id: 'wrong', name: 'Wrong' }],
    });
    expect(hitA.hit).toBe(true);
    expect(hitA.data[0].id).toBe('dept-a');
  });

  it('invalidating tenant A does not evict tenant B cache', async () => {
    await getOrSetTenantCache({
      tenantId: 'tenant-a',
      namespace: 'masters:departments',
      key: 'all',
      ttlSeconds: 300,
      loader: async () => [{ id: 'dept-a-1' }],
    });
    await getOrSetTenantCache({
      tenantId: 'tenant-b',
      namespace: 'masters:departments',
      key: 'all',
      ttlSeconds: 300,
      loader: async () => [{ id: 'dept-b-1' }],
    });

    await invalidateTenantCache('tenant-a', 'masters:departments');

    const afterA = await getOrSetTenantCache({
      tenantId: 'tenant-a',
      namespace: 'masters:departments',
      key: 'all',
      ttlSeconds: 300,
      loader: async () => [{ id: 'dept-a-2' }],
    });
    const afterB = await getOrSetTenantCache({
      tenantId: 'tenant-b',
      namespace: 'masters:departments',
      key: 'all',
      ttlSeconds: 300,
      loader: async () => [{ id: 'dept-b-2' }],
    });

    expect(afterA.hit).toBe(false);
    expect(afterA.data[0].id).toBe('dept-a-2');
    expect(afterB.hit).toBe(true);
    expect(afterB.data[0].id).toBe('dept-b-1');
  });
});
