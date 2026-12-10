#!/usr/bin/env tsx
/**
 * Re-signs every stored tenant license with the platform key using the current
 * (v2, deep canonical) signature format.
 *
 * Why: legacy (v1) signatures did not cover nested fields such as `limits`, and
 * licenses were often signed with a throwaway key. After this runs, every license
 * verifies against PLATFORM_LICENSE_PUBLIC_KEY.
 *
 * Usage:
 *   PLATFORM_LICENSE_PRIVATE_KEY=... PLATFORM_LICENSE_PUBLIC_KEY=... npx tsx scripts/resign-licenses.ts           # dry run
 *   PLATFORM_LICENSE_PRIVATE_KEY=... PLATFORM_LICENSE_PUBLIC_KEY=... npx tsx scripts/resign-licenses.ts --apply   # write
 *
 * Review the payloads in the dry run first: a legacy license's limits were never
 * signed, so check they match what each customer actually bought.
 */
import 'dotenv/config';
import { prisma } from '@enterprise-hms/database';
import { issueLicense, verifyLicense, SignedLicense, CURRENT_LICENSE_SIG_VERSION } from '@enterprise-hms/modules';

async function main() {
  const apply = process.argv.includes('--apply');
  const privateKey = process.env.PLATFORM_LICENSE_PRIVATE_KEY?.replace(/\\n/g, '\n');
  const publicKey = process.env.PLATFORM_LICENSE_PUBLIC_KEY?.replace(/\\n/g, '\n');
  if (!privateKey || !publicKey) {
    throw new Error('Set PLATFORM_LICENSE_PRIVATE_KEY and PLATFORM_LICENSE_PUBLIC_KEY first.');
  }

  const rows = await prisma.systemSetting.findMany({ where: { key: 'license_signed_json' } });
  let changed = 0;

  for (const row of rows) {
    let parsed: SignedLicense & { revoked?: boolean; [k: string]: unknown };
    try {
      parsed = JSON.parse(row.value);
    } catch {
      console.warn(`tenant ${row.tenantId}: unreadable license JSON, skipped`);
      continue;
    }
    if (!parsed?.payload) {
      console.warn(`tenant ${row.tenantId}: no payload, skipped`);
      continue;
    }

    const alreadyCurrent =
      (parsed.sigVersion ?? 1) >= CURRENT_LICENSE_SIG_VERSION &&
      verifyLicense(parsed, publicKey).error !== 'INVALID_SIGNATURE';
    if (alreadyCurrent) continue;

    const reSigned = issueLicense(parsed.payload, privateKey, publicKey);
    // Keep extra bookkeeping fields (revoked, revokedReason, ...) as they were.
    const next = { ...parsed, ...reSigned };
    changed++;
    console.log(
      `${apply ? 'RE-SIGN' : 'would re-sign'} tenant ${row.tenantId} (${parsed.payload.clientName}) ` +
        `limits=${JSON.stringify(parsed.payload.limits)} expires=${parsed.payload.expiresAt}`
    );
    if (apply) {
      await prisma.systemSetting.update({ where: { id: row.id }, data: { value: JSON.stringify(next) } });
    }
  }

  console.log(`${rows.length} licenses checked, ${changed} ${apply ? 're-signed' : 'need re-signing (dry run)'}.`);
  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
