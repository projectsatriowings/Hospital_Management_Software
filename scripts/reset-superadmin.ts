#!/usr/bin/env tsx
/**
 * Creates or repairs the platform super admin login (development / staging).
 *
 *   npm run reset:superadmin -- --password "<new password>" [--email you@example.com]
 *
 * Email defaults to DEMO_PLATFORM_ADMIN_EMAIL, then the seed's default. The password must be given
 * (or set in DEMO_PLATFORM_ADMIN_PASSWORD). Refuses to run with NODE_ENV=production unless --force.
 */
import 'dotenv/config';
import crypto from 'crypto';
import { prisma } from '@enterprise-hms/database';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function hashPassword(password: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString('hex');
    crypto.scrypt(password, salt, 64, (err, key) => (err ? reject(err) : resolve(`${salt}:${key.toString('hex')}`)));
  });
}

async function main() {
  if (process.env.NODE_ENV === 'production' && !process.argv.includes('--force')) {
    throw new Error('Refusing to reset the super admin in production without --force');
  }
  const email = (arg('email') || process.env.DEMO_PLATFORM_ADMIN_EMAIL || 'platform-admin@atriowings.demo')
    .trim()
    .toLowerCase();
  const password = arg('password') || process.env.DEMO_PLATFORM_ADMIN_PASSWORD;
  if (!password || password.length < 8) {
    throw new Error('Give a password of at least 8 characters: --password "<new password>"');
  }

  const code = (process.env.PLATFORM_TENANT_CODE || 'ATRIOWINGS-PLATFORM').trim();
  const tenant = await prisma.tenant.upsert({
    where: { code },
    update: { isActive: true },
    create: { code, name: 'Atriowings Platform', isActive: true } as any,
  });
  const role = await prisma.role.upsert({
    where: { tenantId_name: { tenantId: tenant.id, name: 'Platform Super Admin' } },
    update: {},
    create: { tenantId: tenant.id, name: 'Platform Super Admin', description: 'Full platform access' } as any,
  });

  const passwordHash = await hashPassword(password);
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing && existing.tenantId !== tenant.id) {
    throw new Error(`${email} belongs to a hospital, not the platform. Use a different --email.`);
  }
  const user = existing
    ? await prisma.user.update({ where: { id: existing.id }, data: { passwordHash, isActive: true } })
    : await prisma.user.create({
        data: { tenantId: tenant.id, email, passwordHash, firstName: 'Platform', lastName: 'Admin', isActive: true },
      });
  await prisma.userRole.upsert({
    where: { userId_roleId: { userId: user.id, roleId: role.id } },
    update: {},
    create: { userId: user.id, roleId: role.id },
  });

  console.log(`Super admin ready: ${email} (platform tenant ${code}). Sign in with the password you just set.`);
}

main()
  .catch((err) => {
    console.error(err.message || err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
