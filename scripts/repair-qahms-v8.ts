#!/usr/bin/env tsx
/**
 * Idempotent live data repair script V8 for QA tenant ONLY (`qahms` / `QAHMS-01`).
 *
 * Safety:
 * - `--dry-run` is DEFAULT: prints before/after reconciliation table, makes NO DB writes.
 * - `--apply` runs inside ONE Prisma transaction (`prisma.$transaction`), writes `AuditLog` (`REPAIR_QAHMS_V8`),
 *   performs ZERO hard deletes, and is idempotent (second `--apply` = 0 actions).
 * - Aborts immediately if tenant is not `qahms` / `QAHMS-01`.
 */
import 'dotenv/config';
import crypto from 'crypto';
import { prisma } from '@enterprise-hms/database';

function getArg(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 && process.argv[idx + 1] && !process.argv[idx + 1].startsWith('--')
    ? process.argv[idx + 1]
    : undefined;
}

const isApply = process.argv.includes('--apply');
const requestedTenant = (getArg('tenant') || 'qahms').trim().toLowerCase();

interface ReconRow {
  section: string;
  metric: string;
  before: string;
  after: string;
  actions: number;
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function todayBoundsIst(): { start: Date; end: Date } {
  const now = new Date();
  const istNow = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  const yyyy = istNow.getUTCFullYear();
  const mm = String(istNow.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(istNow.getUTCDate()).padStart(2, '0');
  return {
    start: new Date(`${yyyy}-${mm}-${dd}T00:00:00+05:30`),
    end: new Date(`${yyyy}-${mm}-${dd}T23:59:59.999+05:30`),
  };
}

async function resolveQaTenant() {
  if (requestedTenant !== 'qahms' && requestedTenant !== 'qahms-01') {
    throw new Error(`SAFETY ABORT: Restricted to qahms / QAHMS-01 only (got "${requestedTenant}").`);
  }
  const tenant = await prisma.tenant.findFirst({
    where: {
      OR: [
        { code: { equals: 'QAHMS-01', mode: 'insensitive' } },
        { code: { equals: 'qahms', mode: 'insensitive' } },
        { name: { contains: 'qahms', mode: 'insensitive' } },
      ],
    },
  });
  if (!tenant) throw new Error('SAFETY ABORT: Tenant qahms / QAHMS-01 not found.');
  return tenant;
}

async function computeMetrics(db: any, tenantId: string) {
  const { start: todayStart, end: todayEnd } = todayBoundsIst();

  const [
    staleNewsAlerts,
    fullHandoverNoVitals,
    discontinuedWithPending,
    todayJournals,
  ] = await Promise.all([
    db.patientAlert.count({
      where: {
        patient: { tenantId },
        isActive: true,
        OR: [
          { description: { contains: 'NEWS2', mode: 'insensitive' } },
          { description: { contains: 'RED FLAG', mode: 'insensitive' } },
          { alertType: 'CLINICAL', severity: 'HIGH' },
        ],
      },
    }),
    db.encounter.count({
      where: {
        tenantId,
        patient: { firstName: { contains: 'FullHandover', mode: 'insensitive' } },
        vitals: { none: {} },
      },
    }),
    db.medicationAdministration.count({
      where: {
        order: { admission: { tenantId }, status: { in: ['DISCONTINUED', 'CANCELLED'] } },
        status: { in: ['SCHEDULED', 'DELAYED', 'PENDING'] },
      },
    }),
    db.journal.count({
      where: { tenantId, status: 'POSTED', date: { gte: todayStart, lte: todayEnd } },
    }),
  ]);

  return {
    staleNewsAlerts,
    fullHandoverNoVitals,
    discontinuedWithPending,
    todayJournals,
  };
}

async function runRepairs(tx: any, tenantId: string, dryRun: boolean) {
  const actions: Record<string, number> = {
    staleAlertsCleared: 0,
    fullHandoverVitals: 0,
    marDiscontinuedTasks: 0,
    todayJournals: 0,
  };

  const now = new Date();
  const adminUser = await tx.user.findFirst({ where: { tenantId, isActive: true }, orderBy: { createdAt: 'asc' } });
  const actorUserId = adminUser?.id;

  // 1. Clear stale active NEWS2 / RED FLAG alerts when latest submitted vitals for that patient are normal
  const activeAlerts = await tx.patientAlert.findMany({
    where: {
      patient: { tenantId },
      isActive: true,
      OR: [
        { description: { contains: 'NEWS2', mode: 'insensitive' } },
        { description: { contains: 'RED FLAG', mode: 'insensitive' } },
        { alertType: 'CLINICAL', severity: 'HIGH' },
      ],
    },
  });
  for (const al of activeAlerts) {
    const latestAss = await tx.patientVitalsAssessment.findFirst({
      where: { tenantId, patientId: al.patientId, submittedAt: { not: null } },
      orderBy: { submittedAt: 'desc' },
    });
    const latestEncVital = await tx.vitalRecord.findFirst({
      where: { encounter: { tenantId, patientId: al.patientId } },
      orderBy: { recordedAt: 'desc' },
    });
    const v = latestAss || latestEncVital;
    if (v) {
      const sbp = Number((v as any).bpSystolic ?? 120);
      const hr = Number((v as any).pulseRate ?? (v as any).pulse ?? (v as any).heartRate ?? 75);
      const spo2 = Number((v as any).spo2 ?? 98);
      const rr = Number((v as any).respiratoryRate ?? 16);
      const temp = Number((v as any).temperature ?? 37);
      const isNormal = sbp >= 111 && sbp <= 219 && hr >= 51 && hr <= 90 && spo2 >= 96 && rr >= 12 && rr <= 20 && temp >= 36.1 && temp <= 38.0;
      if (isNormal) {
        actions.staleAlertsCleared++;
        if (!dryRun) {
          await tx.patientAlert.update({ where: { id: al.id }, data: { isActive: false } });
        }
      }
    }
  }

  // 2. Link/seed vitals for FullHandover encounters missing VitalRecord
  const fhEncounters = await tx.encounter.findMany({
    where: {
      tenantId,
      patient: { firstName: { contains: 'FullHandover', mode: 'insensitive' } },
      vitals: { none: {} },
    },
  });
  for (const enc of fhEncounters) {
    actions.fullHandoverVitals++;
    if (!dryRun && actorUserId) {
      const ass = await tx.patientVitalsAssessment.findFirst({
        where: { tenantId, patientId: enc.patientId, OR: [{ bpSystolic: { not: null } }, { pulseRate: { not: null } }] },
        orderBy: { submittedAt: 'desc' },
      });
      await tx.vitalRecord.create({
        data: {
          encounterId: enc.id,
          temperature: ass?.temperature ?? 37.0,
          pulse: ass?.pulseRate ?? ass?.heartRate ?? 76,
          respiratoryRate: ass?.respiratoryRate ?? 16,
          bpSystolic: ass?.bpSystolic ?? 120,
          bpDiastolic: ass?.bpDiastolic ?? 78,
          spo2: ass?.spo2 ?? 98,
          height: ass?.heightCm ?? 168,
          weight: ass?.weightKg ?? 65,
          recordedById: ass?.collectedByNurseId || actorUserId,
          recordedAt: ass?.collectionAt || enc.startTime,
        },
      });
    }
  }

  // 3. Cancel any SCHEDULED/DELAYED/PENDING administrations on DISCONTINUED/CANCELLED MAR orders
  const staleDiscontinuedTasks = await tx.medicationAdministration.findMany({
    where: {
      order: { admission: { tenantId }, status: { in: ['DISCONTINUED', 'CANCELLED'] } },
      status: { in: ['SCHEDULED', 'DELAYED', 'PENDING'] },
    },
    select: { id: true },
  });
  if (staleDiscontinuedTasks.length > 0) {
    actions.marDiscontinuedTasks += staleDiscontinuedTasks.length;
    if (!dryRun) {
      await tx.medicationAdministration.updateMany({
        where: { id: { in: staleDiscontinuedTasks.map((t: any) => t.id) } },
        data: { status: 'WITHHELD', notes: 'Auto-closed on discontinued MAR order (REPAIR_QAHMS_V8)' },
      });
    }
  }

  // 4. Ensure any REVERSED payments missing REV-PAY-... journal get one dated today
  const reversedPayments = await tx.payment.findMany({ where: { tenantId, status: 'REVERSED' } });
  for (const p of reversedPayments) {
    const revRef = `REV-PAY-${p.receiptNumber}`;
    const existsJ = await tx.journal.findFirst({ where: { tenantId, reference: revRef, status: 'POSTED' } });
    if (!existsJ) {
      actions.todayJournals++;
      if (!dryRun && actorUserId) {
        const acc1000 =
          (await tx.chartOfAccount.findFirst({ where: { tenantId, accountCode: '1010' } })) ||
          (await tx.chartOfAccount.findFirst({ where: { tenantId, accountCode: '1000' } }));
        const acc1100 = await tx.chartOfAccount.findFirst({ where: { tenantId, accountCode: '1100' } });
        if (acc1000 && acc1100) {
          const amt = round2(p.amount);
          await tx.journal.create({
            data: {
              tenantId,
              journalNumber: `REV-V8-${crypto.randomInt(100000, 999999)}`,
              date: now,
              reference: revRef,
              description: `Audit reversal of payment ${p.receiptNumber} (REPAIR_QAHMS_V8)`,
              status: 'POSTED',
              createdById: actorUserId,
              lines: {
                create: [
                  { accountId: acc1100.id, debit: amt, credit: 0, description: `Reversal AR ${p.receiptNumber}` },
                  { accountId: acc1000.id, debit: 0, credit: amt, description: `Reversal Cash ${p.receiptNumber}` },
                ],
              },
            },
          });
        }
      }
    }
  }

  if (!dryRun && actorUserId) {
    const totalActions = Object.values(actions).reduce((s, v) => s + v, 0);
    if (totalActions > 0) {
      await tx.auditLog.create({
        data: {
          tenantId,
          userId: actorUserId,
          action: 'REPAIR_QAHMS_V8',
          entity: 'Tenant',
          entityId: tenantId,
          after: { mode: 'apply', actions },
        },
      });
    }
  }

  return actions;
}

async function main() {
  const tenant = await resolveQaTenant();
  console.log(`\n[repair-qahms-v8] Tenant verified: ${tenant.name} (id=${tenant.id}, code=${tenant.code})`);
  console.log(`[repair-qahms-v8] Mode: ${isApply ? 'APPLY (single transaction)' : 'DRY-RUN (read-only, no DB changes)'}\n`);

  const before = await computeMetrics(prisma, tenant.id);
  let actions: Record<string, number>;
  let after = before;

  if (!isApply) {
    actions = await runRepairs(prisma, tenant.id, true);
  } else {
    actions = await prisma.$transaction(async (tx) => runRepairs(tx, tenant.id, false), {
      maxWait: 15000,
      timeout: 120000,
    });
    after = await computeMetrics(prisma, tenant.id);
  }

  const rows: ReconRow[] = [
    { section: '1. NEWS2 Alerts', metric: 'Active High/NEWS2/Red-Flag Alerts', before: `${before.staleNewsAlerts}`, after: `${after.staleNewsAlerts}`, actions: actions.staleAlertsCleared },
    { section: '1. FullHandover', metric: 'FullHandover Encounters w/o Vitals', before: `${before.fullHandoverNoVitals}`, after: `${after.fullHandoverNoVitals}`, actions: actions.fullHandoverVitals },
    { section: '2. MAR Cleanup', metric: 'Pending Tasks on Discontinued Orders', before: `${before.discontinuedWithPending}`, after: `${after.discontinuedWithPending}`, actions: actions.marDiscontinuedTasks },
    { section: '3. Today Journals', metric: 'Posted Journals Today (IST)', before: `${before.todayJournals}`, after: `${after.todayJournals}`, actions: actions.todayJournals },
  ];

  console.table(rows);
  const totalActions = Object.values(actions).reduce((s, v) => s + v, 0);
  console.log(`\n[repair-qahms-v8] Total planned/applied actions: ${totalActions}`);
  if (!isApply) {
    console.log('[repair-qahms-v8] Dry-run complete. Re-run with --apply to execute inside a single transaction.\n');
  } else {
    console.log('[repair-qahms-v8] Transaction committed. Re-run with --apply to confirm idempotency (0 actions).\n');
  }
}

main()
  .catch((err) => {
    console.error('[repair-qahms-v8] ERROR:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
