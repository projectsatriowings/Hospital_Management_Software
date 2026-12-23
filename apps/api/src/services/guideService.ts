import { prisma } from '@enterprise-hms/database';
import { z } from 'zod';

/** Accounts made before the guide existed already know the software: it never starts by itself for them. */
export const GUIDE_RELEASED_AT = new Date('2026-12-23T00:00:00+05:30');

export const GUIDE_KEY_PREFIX = 'guide_seen_';

export const GuideEventSchema = z.discriminatedUnion('event', [
  z.object({ event: z.enum(['start', 'finish', 'skip']) }),
  z.object({ event: z.literal('seen'), page: z.string().max(80).regex(/^\/[\w\-/[\]#]*$/) }),
]);
export type GuideEvent = z.infer<typeof GuideEventSchema>;

type Progress = { status: 'started' | 'finished' | 'skipped'; seen: string[] };
export type GuideStatus = Progress['status'] | 'new' | 'wait' | 'off';

export interface GuideOwner {
  tenantId: string;
  kind: 'user' | 'patient';
  id: string;
}

const MAX_PAGES = 200;

const where = (owner: GuideOwner) => ({
  tenantId_key: { tenantId: owner.tenantId, key: `${GUIDE_KEY_PREFIX}${owner.kind}_${owner.id}` },
});

function read(value: string | undefined): Progress | null {
  if (value === undefined) return null;
  try {
    const saved = JSON.parse(value);
    if (['started', 'finished', 'skipped'].includes(saved?.status) && Array.isArray(saved.seen)) return saved;
  } catch {
    // An unreadable row still means the guide was shown
  }
  return { status: 'skipped', seen: [] };
}

export async function getGuide(
  owner: GuideOwner,
  account: { createdAt: Date | null | undefined; mustChangePassword?: boolean }
): Promise<{ status: GuideStatus; seen: string[] }> {
  const row = await prisma.systemSetting.findUnique({ where: where(owner) });
  const progress = read(row?.value);
  if (progress) return progress;
  if (!account.createdAt || account.createdAt < GUIDE_RELEASED_AT) return { status: 'off', seen: [] };
  return { status: account.mustChangePassword ? 'wait' : 'new', seen: [] };
}

/** `first` is true only for the one request that starts the guide of this account. */
export async function saveGuide(owner: GuideOwner, event: GuideEvent): Promise<{ first: boolean }> {
  const { tenantId, key } = where(owner).tenantId_key;
  if (event.event === 'start') {
    // The unique key makes this safe when two tabs or devices start together
    const { count } = await prisma.systemSetting.createMany({
      data: [{ tenantId, key, value: JSON.stringify({ status: 'started', seen: [] }) }],
      skipDuplicates: true,
    });
    return { first: count === 1 };
  }

  await prisma.$transaction(async (tx) => {
    // Lock the row: page and finish events can arrive together
    const rows = await tx.$queryRaw<Array<{ value: string }>>`
      SELECT "value" FROM "system_settings" WHERE "tenantId" = ${tenantId} AND "key" = ${key} FOR UPDATE`;
    const progress = read(rows[0]?.value);
    if (!progress) return;
    if (event.event === 'seen') {
      if (progress.seen.includes(event.page) || progress.seen.length >= MAX_PAGES) return;
      progress.seen.push(event.page);
    } else {
      progress.status = event.event === 'skip' ? 'skipped' : 'finished';
    }
    await tx.systemSetting.update({ where: where(owner), data: { value: JSON.stringify(progress) } });
  });
  return { first: false };
}
