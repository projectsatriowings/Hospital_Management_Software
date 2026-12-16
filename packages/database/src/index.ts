import { PrismaClient } from '@prisma/client';

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

function getPooledDatabaseUrl(): string | undefined {
  const raw = process.env.DATABASE_URL;
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw);
    if (parsed.hostname.includes('-pooler.') && !parsed.searchParams.has('pgbouncer')) {
      parsed.searchParams.set('pgbouncer', 'true');
      return parsed.toString();
    }
  } catch {
    // Fall back to raw DATABASE_URL if not a standard URL
  }
  return raw;
}

const resolvedDbUrl = getPooledDatabaseUrl();

const SLOW_QUERY_THRESHOLD_MS = Number(process.env.SLOW_QUERY_THRESHOLD_MS || 200);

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
    const duration = e?.duration ?? 0;
    if (
      process.env.NODE_ENV !== 'test' &&
      (duration >= SLOW_QUERY_THRESHOLD_MS || process.env.LOG_ALL_QUERIES === 'true')
    ) {
      const sql = (e?.query || '').replace(/\s+/g, ' ').slice(0, 180);
      console.warn(`[SLOW-QUERY] ${duration}ms ${sql}`);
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
