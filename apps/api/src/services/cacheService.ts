import Redis from 'ioredis';

const memoryCache = new Map<string, { value: string; expiresAt: number }>();
let redisClient: Redis | null = null;
let redisInitDone = false;

function getRedisClient(): Redis | null {
  if (redisInitDone) return redisClient;
  redisInitDone = true;

  const url = process.env.REDIS_URL;
  if (!url) return null;

  try {
    redisClient = new Redis(url, {
      maxRetriesPerRequest: 1,
      connectTimeout: 2000,
      lazyConnect: true,
    });
    redisClient.on('error', () => {
      // Fallback to in-memory cache transparently on transient Redis errors
    });
    redisClient.connect().catch(() => {});
  } catch {
    redisClient = null;
  }
  return redisClient;
}

/**
 * Build a strictly tenant-scoped cache key so cached entries can never leak across tenants.
 */
export function tenantCacheKey(tenantId: string, ...parts: Array<string | number | undefined>): string {
  const suffix = parts.map((p) => (p === undefined || p === '' ? 'all' : String(p))).join(':');
  return `hms:t:${tenantId}:${suffix}`;
}

export async function cacheGet<T>(key: string): Promise<T | null> {
  const redis = getRedisClient();
  if (redis && redis.status === 'ready') {
    try {
      const raw = await redis.get(key);
      if (raw !== null) return JSON.parse(raw) as T;
      return null;
    } catch {
      // fall through to memory cache
    }
  }

  const entry = memoryCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    memoryCache.delete(key);
    return null;
  }
  return JSON.parse(entry.value) as T;
}

export async function cacheSet<T>(key: string, value: T, ttlSeconds: number): Promise<void> {
  const serialized = JSON.stringify(value);
  const redis = getRedisClient();
  if (redis && redis.status === 'ready') {
    try {
      await redis.set(key, serialized, 'EX', Math.max(1, Math.floor(ttlSeconds)));
      return;
    } catch {
      // fall through to memory cache
    }
  }

  memoryCache.set(key, {
    value: serialized,
    expiresAt: Date.now() + Math.max(1, ttlSeconds) * 1000,
  });
}

export async function getOrSetCache<T>(
  key: string,
  ttlSeconds: number,
  loader: () => Promise<T>
): Promise<T> {
  // Bypass cache in test mode so mutations in tests are always immediately visible
  if (process.env.NODE_ENV === 'test') {
    return loader();
  }
  const hit = await cacheGet<T>(key);
  if (hit !== null) return hit;

  const fresh = await loader();
  await cacheSet(key, fresh, ttlSeconds);
  return fresh;
}

export async function invalidateTenantCache(tenantId: string, prefix?: string): Promise<void> {
  const pattern = prefix ? `hms:t:${tenantId}:${prefix}*` : `hms:t:${tenantId}:*`;
  const memPrefix = prefix ? `hms:t:${tenantId}:${prefix}` : `hms:t:${tenantId}:`;

  for (const k of memoryCache.keys()) {
    if (k.startsWith(memPrefix)) {
      memoryCache.delete(k);
    }
  }

  const redis = getRedisClient();
  if (redis && redis.status === 'ready') {
    try {
      let cursor = '0';
      do {
        const [nextCursor, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
        cursor = nextCursor;
        if (keys.length > 0) {
          await redis.del(...keys);
        }
      } while (cursor !== '0');
    } catch {
      // ignore transient Redis errors
    }
  }
}

export function getCacheBackendStatus(): { backend: 'redis' | 'memory'; configured: boolean; connected: boolean } {
  const configured = Boolean(process.env.REDIS_URL);
  const redis = getRedisClient();
  const connected = Boolean(redis && redis.status === 'ready');
  return {
    backend: connected ? 'redis' : 'memory',
    configured,
    connected,
  };
}
