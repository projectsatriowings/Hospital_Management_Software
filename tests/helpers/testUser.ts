import { prisma } from '@enterprise-hms/database';

/**
 * Creates (or reuses) a real user row for a test token.
 * The auth middleware rejects tokens whose user no longer exists, so tests can't
 * sign tokens for made-up user IDs any more.
 */
export async function ensureTestUser(tenantId: string, email: string): Promise<string> {
  const user = await prisma.user.upsert({
    where: { email },
    update: { tenantId, isActive: true, tokenVersion: 1 },
    create: {
      tenantId,
      email,
      passwordHash: 'not-a-real-hash',
      firstName: 'Test',
      lastName: 'User',
    },
    select: { id: true, tokenVersion: true },
  });
  return user.id;
}
