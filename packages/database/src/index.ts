import { PrismaClient } from '@prisma/client';

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    transactionOptions: {
      maxWait: 10_000,
      timeout: 25_000,
    },
    log:
      process.env.NODE_ENV === 'development'
        ? [
            { level: 'query', emit: 'stdout' },
            { level: 'warn', emit: 'stdout' },
            { level: 'error', emit: 'event' },
          ]
        : [{ level: 'error', emit: 'event' }],
  });

if (!globalForPrisma.prisma) {
  (prisma as any).$on('error', (e: { message?: string }) => {
    const msg = e?.message ?? '';
    // Neon serverless Postgres closes idle pooled sockets; Prisma reconnects transparently.
    if (msg.includes('kind: Closed')) return;
    console.error('prisma:error', msg);
  });
}

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma;

export * from '@prisma/client';
export * from './tenancy';
