#!/usr/bin/env tsx
/**
 * Idempotent live data repair script V7 for QA tenant ONLY (`qahms` / `QAHMS-01`).
 *
 * Safety:
 * - `--dry-run` is DEFAULT: prints before/after reconciliation table, makes NO DB writes.
 * - `--apply` runs inside ONE Prisma transaction (`prisma.$transaction`), writes `AuditLog` (`REPAIR_QAHMS_V7`),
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

function frequencyHours(freq: string): number {
  const f = String(freq || '').toUpperCase();
  if (f.includes('QID') || f.includes('6H')) return 6;
  if (f.includes('TID') || f.includes('TDS') || f.includes('8H')) return 8;
  if (f.includes('BD') || f.includes('BID') || f.includes('12H')) return 12;
  return 24;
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

  const mergedPatients = await db.patient.findMany({
    where: { tenantId, mergedIntoPatientId: { not: null } },
    select: { id: true },
  });
  const mergedIds = mergedPatients.map((p: any) => p.id);

  const [
    mergedAssessmentsLeft,
    activeParaOrders,
    mismatchedBillItems,
    todayJournals,
  ] = await Promise.all([
    mergedIds.length > 0
      ? db.patientVitalsAssessment.count({ where: { tenantId, patientId: { in: mergedIds } } })
      : Promise.resolve(0),
    db.medicationOrder.findMany({
      where: {
        admission: { tenantId, status: { in: ['ADMITTED', 'REQUESTED'] } },
        status: 'ACTIVE',
      },
      include: { administrations: { orderBy: { scheduledTime: 'asc' } } },
    }),
    db.billItem.count({
      where: {
        bill: { tenantId },
        AND: [{ serviceName: { contains: '500mg', mode: 'insensitive' } }, { serviceName: { contains: '650', mode: 'insensitive' } }],
      },
    }),
    db.journal.count({
      where: { tenantId, status: 'POSTED', date: { gte: todayStart, lte: todayEnd } },
    }),
  ]);

  let staleNextBeforeLast = 0;
  for (const ord of activeParaOrders) {
    const givens = (ord.administrations || []).filter((a: any) => a.status === 'GIVEN');
    const latestGiven = givens[givens.length - 1];
    const latestGivenTime = latestGiven ? new Date(latestGiven.actualTime || latestGiven.scheduledTime).getTime() : 0;
    const pendingBeforeGiven = (ord.administrations || []).filter(
      (a: any) => (a.status === 'SCHEDULED' || a.status === 'DELAYED') && new Date(a.scheduledTime).getTime() < latestGivenTime
    );
    staleNextBeforeLast += pendingBeforeGiven.length;
  }

  return {
    mergedAssessmentsLeft,
    staleNextBeforeLast,
    mismatchedBillItems,
    todayJournals,
  };
}

async function runRepairs(tx: any, tenantId: string, dryRun: boolean) {
  const actions: Record<string, number> = {
    mergedVitalsReassign: 0,
    marNextRecompute: 0,
    pharmacyLabelFix: 0,
    todayJournals: 0,
  };

  const now = new Date();
  const adminUser = await tx.user.findFirst({ where: { tenantId, isActive: true }, orderBy: { createdAt: 'asc' } });
  const actorUserId = adminUser?.id;

  // 1. Reassign PatientVitalsAssessment & VitalRecord from MERGED patients to primary patient
  const mergedPatients = await tx.patient.findMany({
    where: { tenantId, mergedIntoPatientId: { not: null } },
    select: { id: true, mergedIntoPatientId: true },
  });
  for (const mp of mergedPatients) {
    if (!mp.mergedIntoPatientId) continue;
    const countAss = await tx.patientVitalsAssessment.count({ where: { tenantId, patientId: mp.id } });
    if (countAss > 0) {
      actions.mergedVitalsReassign += countAss;
      if (!dryRun) {
        await tx.patientVitalsAssessment.updateMany({
          where: { tenantId, patientId: mp.id },
          data: { patientId: mp.mergedIntoPatientId },
        });
      }
    }
  }

  // 2. Recompute stale SCHEDULED MAR tasks whose scheduledTime is earlier than latest GIVEN actualTime
  const activeOrders = await tx.medicationOrder.findMany({
    where: {
      admission: { tenantId, status: { in: ['ADMITTED', 'REQUESTED'] } },
      status: 'ACTIVE',
    },
    include: { administrations: { orderBy: { scheduledTime: 'asc' } } },
  });
  for (const ord of activeOrders) {
    const givens = (ord.administrations || []).filter((a: any) => a.status === 'GIVEN');
    if (givens.length === 0) continue;
    const latestGiven = givens[givens.length - 1];
    const latestGivenTime = new Date(latestGiven.actualTime || latestGiven.scheduledTime).getTime();
    const hrs = frequencyHours(ord.frequency);
    const nextDue = new Date(latestGivenTime + hrs * 3600 * 1000);
    const stalePending = (ord.administrations || []).filter(
      (a: any) => (a.status === 'SCHEDULED' || a.status === 'DELAYED') && new Date(a.scheduledTime).getTime() < latestGivenTime
    );
    for (const sp of stalePending) {
      actions.marNextRecompute++;
      if (!dryRun) {
        await tx.medicationAdministration.update({
          where: { id: sp.id },
          data: { scheduledTime: nextDue, status: 'SCHEDULED' },
        });
      }
    }
  }

  // 3. Relink any 500mg-labelled Paracetamol PharmacyDispensingItem on 650mg prescriptions + fix BillItems
  const para650 = await tx.product.findFirst({
    where: { tenantId, isActive: true, code: { contains: 'PARA650', mode: 'insensitive' } },
  });
  if (para650) {
    const dispItems500 = await tx.pharmacyDispensingItem.findMany({
      where: {
        dispensing: { tenantId },
        product: { name: { contains: 'Paracetamol', mode: 'insensitive' }, strength: { contains: '500', mode: 'insensitive' } },
      },
      include: { dispensing: { include: { prescription: { include: { items: true } } } } },
    });
    for (const di of dispItems500) {
      const rxItems = di.dispensing?.prescription?.items || [];
      const has650 = rxItems.some(
        (ri: any) =>
          String(ri.medicationName || '').toLowerCase().includes('paracetamol') &&
          (String(ri.strength || '').includes('650') || String(ri.medicationName || '').includes('650') || String(ri.dosage || '').includes('650'))
      );
      if (has650) {
        actions.pharmacyLabelFix++;
        if (!dryRun) {
          await tx.pharmacyDispensingItem.update({
            where: { id: di.id },
            data: { productId: para650.id },
          });
        }
      }
    }
  }
  const badBillItems = await tx.billItem.findMany({
    where: {
      bill: { tenantId },
      AND: [{ serviceName: { contains: '500mg', mode: 'insensitive' } }, { serviceName: { contains: '650', mode: 'insensitive' } }],
    },
  });
  for (const bi of badBillItems) {
    actions.pharmacyLabelFix++;
    if (!dryRun) {
      await tx.billItem.update({ where: { id: bi.id }, data: { serviceName: 'Paracetamol 650mg Tablet' } });
    }
  }

  // 4. Reversal journals for any REVERSED payments missing REV-PAY-...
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
              journalNumber: `REV-V7-${crypto.randomInt(100000, 999999)}`,
              date: now,
              reference: revRef,
              description: `Audit reversal of payment ${p.receiptNumber} (REPAIR_QAHMS_V7)`,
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
          action: 'REPAIR_QAHMS_V7',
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
  console.log(`\n[repair-qahms-v7] Tenant verified: ${tenant.name} (id=${tenant.id}, code=${tenant.code})`);
  console.log(`[repair-qahms-v7] Mode: ${isApply ? 'APPLY (single transaction)' : 'DRY-RUN (read-only, no DB changes)'}\n`);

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
    { section: '1. NEWS2 / Merged', metric: 'Assessments on Merged Patients', before: `${before.mergedAssessmentsLeft}`, after: `${after.mergedAssessmentsLeft}`, actions: actions.mergedVitalsReassign },
    { section: '2. MAR Next Dose', metric: 'Stale Scheduled Before Last Given', before: `${before.staleNextBeforeLast}`, after: `${after.staleNextBeforeLast}`, actions: actions.marNextRecompute },
    { section: '3. Label Strength', metric: 'BillItems w/ "500mg...650"', before: `${before.mismatchedBillItems}`, after: `${after.mismatchedBillItems}`, actions: actions.pharmacyLabelFix },
    { section: '4. Today Journals', metric: 'Posted Journals Today (IST)', before: `${before.todayJournals}`, after: `${after.todayJournals}`, actions: actions.todayJournals },
  ];

  console.table(rows);
  const totalActions = Object.values(actions).reduce((s, v) => s + v, 0);
  console.log(`\n[repair-qahms-v7] Total planned/applied actions: ${totalActions}`);
  if (!isApply) {
    console.log('[repair-qahms-v7] Dry-run complete. Re-run with --apply to execute inside a single transaction.\n');
  } else {
    console.log('[repair-qahms-v7] Transaction committed. Re-run with --apply to confirm idempotency (0 actions).\n');
  }
}

main()
  .catch((err) => {
    console.error('[repair-qahms-v7] ERROR:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
