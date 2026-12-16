import { getRateLimitRedisClient } from '../middleware/rateLimit';

export const CACHE_TTL = {
  MASTERS_SECONDS: 900, // 15 minutes (within 5-60 min target)
  DASHBOARD_COUNTS_SECONDS: 45, // 45 seconds (within 30-60s target)
  SIDEBAR_BADGES_SECONDS: 30, // 30 seconds
} as const;

interface MemoryEntry {
  value: string;
  expiresAt: number;
}

const memoryFallback = new Map<string, MemoryEntry>();

/**
 * Builds a strict tenant-prefixed cache key. Throws if tenantId is missing
 * to prevent accidental cross-tenant cache leakage.
 */
export function buildTenantCacheKey(tenantId: string, namespace: string, subKey = 'default'): string {
  const cleanTenant = tenantId?.trim();
  if (!cleanTenant) {
    throw new Error('tenantId is required for tenant-scoped cache keys');
  }
  const cleanNs = namespace.trim().replace(/[^a-zA-Z0-9:_-]/g, '_');
  const cleanSub = subKey.trim().replace(/\s+/g, '_');
  return `hms:t:${cleanTenant}:${cleanNs}:${cleanSub}`;
}

export async function getOrSetTenantCache<T>(opts: {
  tenantId: string;
  namespace: string;
  key?: string;
  ttlSeconds: number;
  loader: () => Promise<T>;
}): Promise<{ data: T; hit: boolean }> {
  const fullKey = buildTenantCacheKey(opts.tenantId, opts.namespace, opts.key || 'default');
  if (process.env.NODE_ENV === 'test' && process.env.ENABLE_TEST_CACHE !== 'true') {
    return { data: await opts.loader(), hit: false };
  }

  const redis = getRateLimitRedisClient();
  if (redis && redis.status === 'ready') {
    try {
      const raw = await redis.get(fullKey);
      if (raw !== null) {
        return { data: JSON.parse(raw) as T, hit: true };
      }
    } catch {
      // Fall through to memory / loader
    }
  } else {
    const mem = memoryFallback.get(fullKey);
    if (mem && mem.expiresAt > Date.now()) {
      return { data: JSON.parse(mem.value) as T, hit: true };
    }
  }

  const data = await opts.loader();
  const serialized = JSON.stringify(data);

  if (redis && redis.status === 'ready') {
    try {
      await redis.set(fullKey, serialized, 'EX', Math.max(1, Math.trunc(opts.ttlSeconds)));
    } catch {
      // Non-fatal
    }
  } else {
    memoryFallback.set(fullKey, {
      value: serialized,
      expiresAt: Date.now() + Math.max(1, opts.ttlSeconds) * 1000,
    });
  }

  return { data, hit: false };
}

export async function invalidateTenantCache(tenantId: string, namespace?: string): Promise<void> {
  const prefix = namespace
    ? `hms:t:${tenantId.trim()}:${namespace.trim().replace(/[^a-zA-Z0-9:_-]/g, '_')}:`
    : `hms:t:${tenantId.trim()}:`;

  for (const k of memoryFallback.keys()) {
    if (k.startsWith(prefix)) {
      memoryFallback.delete(k);
    }
  }

  const redis = getRateLimitRedisClient();
  if (redis && redis.status === 'ready') {
    try {
      let cursor = '0';
      do {
        const [nextCursor, keys] = await redis.scan(cursor, 'MATCH', `${prefix}*`, 'COUNT', 100);
        cursor = nextCursor;
        if (keys.length > 0) {
          await redis.del(...keys);
        }
      } while (cursor !== '0');
    } catch {
      // Non-fatal
    }
  }
}

export function clearAllMemoryTenantCache(): void {
  memoryFallback.clear();
}
