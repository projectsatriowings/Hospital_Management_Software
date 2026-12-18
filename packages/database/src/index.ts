import { PrismaClient } from '@prisma/client';

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

function getPooledDatabaseUrl(): string | undefined {
  const raw = process.env.DATABASE_URL;
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw);
    let changed = false;
    if (parsed.hostname.includes('-pooler.') && !parsed.searchParams.has('pgbouncer')) {
      parsed.searchParams.set('pgbouncer', 'true');
      changed = true;
    }
    if (!parsed.searchParams.has('connect_timeout')) {
      parsed.searchParams.set('connect_timeout', '10');
      changed = true;
    }
    if (!parsed.searchParams.has('pool_timeout')) {
      parsed.searchParams.set('pool_timeout', '15');
      changed = true;
    }
    if (!parsed.searchParams.has('connection_limit')) {
      parsed.searchParams.set('connection_limit', process.env.DB_CONNECTION_LIMIT || '20');
      changed = true;
    }
    return changed ? parsed.toString() : raw;
  } catch {
    // Fall back to raw DATABASE_URL if not a standard URL
  }
  return raw;
}

const resolvedDbUrl = getPooledDatabaseUrl();

const SLOW_QUERY_THRESHOLD_MS = Number(process.env.SLOW_QUERY_THRESHOLD_MS || 500);
const SLOW_QUERY_WINDOW_MS = 15 * 60_000;
const recentSlowDbQueries: number[] = [];

export function getDbSlowQueryStats(): { count15m: number; thresholdMs: number } {
  const now = Date.now();
  while (recentSlowDbQueries.length > 0 && now - recentSlowDbQueries[0] > SLOW_QUERY_WINDOW_MS) {
    recentSlowDbQueries.shift();
  }
  return { count15m: recentSlowDbQueries.length, thresholdMs: SLOW_QUERY_THRESHOLD_MS };
}

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    ...(resolvedDbUrl ? { datasources: { db: { url: resolvedDbUrl } } } : {}),
    transactionOptions: {
      maxWait: 10_000,
      timeout: 25_000,
    },
    log:
      process.env.NODE_ENV === 'development'
        ? [
            { level: 'query', emit: 'event' },
            { level: 'warn', emit: 'stdout' },
            { level: 'error', emit: 'event' },
          ]
        : [
            { level: 'query', emit: 'event' },
            { level: 'error', emit: 'event' },
          ],
  });

if (!globalForPrisma.prisma) {
  (prisma as any).$on('query', (e: { duration?: number; query?: string }) => {
    const duration = Number(e?.duration || 0);
    if (duration >= SLOW_QUERY_THRESHOLD_MS) {
      const now = Date.now();
      recentSlowDbQueries.push(now);
      while (recentSlowDbQueries.length > 0 && now - recentSlowDbQueries[0] > SLOW_QUERY_WINDOW_MS) {
        recentSlowDbQueries.shift();
      }
    }
    if (
      process.env.NODE_ENV !== 'test' &&
      (duration >= SLOW_QUERY_THRESHOLD_MS || process.env.LOG_ALL_QUERIES === 'true')
    ) {
      const compactQuery = String(e?.query || '').replace(/\s+/g, ' ').slice(0, 180);
      console.warn(`[DB-SLOW-QUERY] ${duration}ms | ${compactQuery}`);
    }
  });
  (prisma as any).$on('error', (e: { message?: string }) => {
    const msg = e?.message ?? '';
    // Neon serverless Postgres closes idle pooled sockets; Prisma reconnects transparently.
    if (
      msg.includes('kind: Closed') ||
      msg.includes('Server has closed the connection') ||
      msg.includes('ConnectionReset') ||
      msg.includes('ECONNRESET')
    ) {
      return;
    }
    console.error('prisma:error', msg);
  });
  globalForPrisma.prisma = prisma;
}

export * from '@prisma/client';
export * from './tenancy';
