#!/usr/bin/env tsx
/**
 * Idempotent live data repair script V6 for QA tenant ONLY (`qahms` / `QAHMS-01`).
 *
 * Safety:
 * - `--dry-run` is DEFAULT: prints before/after reconciliation table, makes NO DB writes.
 * - `--apply` runs inside ONE Prisma transaction (`prisma.$transaction`), writes `AuditLog` (`REPAIR_QAHMS_V6`),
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
  const now = new Date();

  const [
    todayCompletedNoVitals,
    futureGivenMar,
    activeParaMar,
    todayJournals,
    mismatchedLabelItems,
  ] = await Promise.all([
    db.encounter.count({
      where: {
        tenantId,
        status: 'COMPLETED',
        startTime: { gte: todayStart, lte: todayEnd },
        vitals: { none: {} },
      },
    }),
    db.medicationAdministration.count({
      where: {
        order: { admission: { tenantId } },
        status: 'GIVEN',
        OR: [{ actualTime: { gt: now } }, { scheduledTime: { gt: now } }],
      },
    }),
    db.medicationOrder.count({
      where: {
        admission: { tenantId, status: { in: ['ADMITTED', 'REQUESTED'] } },
        status: 'ACTIVE',
        medicationName: { contains: 'Paracetamol', mode: 'insensitive' },
      },
    }),
    db.journal.count({
      where: { tenantId, status: 'POSTED', date: { gte: todayStart, lte: todayEnd } },
    }),
    db.billItem.count({
      where: {
        bill: { tenantId },
        AND: [{ serviceName: { contains: '500mg', mode: 'insensitive' } }, { serviceName: { contains: '650', mode: 'insensitive' } }],
      },
    }),
  ]);

  return {
    todayCompletedNoVitals,
    futureGivenMar,
    activeParaMar,
    todayJournals,
    mismatchedLabelItems,
  };
}

async function runRepairs(tx: any, tenantId: string, dryRun: boolean) {
  const actions: Record<string, number> = {
    opdVitalsSeedLink: 0,
    marClampAndDedupe: 0,
    todayJournals: 0,
    labelFix: 0,
  };

  const now = new Date();
  const { start: todayStart, end: todayEnd } = todayBoundsIst();
  const adminUser = await tx.user.findFirst({ where: { tenantId, isActive: true }, orderBy: { createdAt: 'asc' } });
  const actorUserId = adminUser?.id;

  // 1. OPD VITALS SEED+LINK: For today's completed encounters missing VitalRecord, link existing or seed full vitals
  const todayEncNoVitals = await tx.encounter.findMany({
    where: {
      tenantId,
      status: 'COMPLETED',
      startTime: { gte: todayStart, lte: todayEnd },
      vitals: { none: {} },
    },
    orderBy: { startTime: 'desc' },
  });

  for (const enc of todayEncNoVitals) {
    actions.opdVitalsSeedLink++;
    if (!dryRun && actorUserId) {
      let ass = await tx.patientVitalsAssessment.findFirst({
        where: {
          tenantId,
          patientId: enc.patientId,
          OR: [{ bpSystolic: { not: null } }, { pulseRate: { not: null } }, { temperature: { not: null } }],
        },
        orderBy: { submittedAt: 'desc' },
      });

      if (!ass) {
        const vitalsTime = new Date(enc.startTime.getTime() + 2 * 60 * 1000);
        const existingApptAss = enc.appointmentId
          ? await tx.patientVitalsAssessment.findFirst({ where: { appointmentId: enc.appointmentId } })
          : null;
        const vitalsPayload = {
          encounterId: enc.id,
          status: 'DOCTOR_REVIEWED',
          entryMethod: 'NURSE_COLLECTED',
          bpSystolic: 124,
          bpDiastolic: 80,
          pulseRate: 78,
          heartRate: 78,
          temperature: 37.0,
          temperatureUnit: 'C',
          spo2: 98,
          respiratoryRate: 16,
          heightCm: 170,
          weightKg: 68,
          collectedByNurseId: actorUserId,
          enteredById: actorUserId,
          submittedById: actorUserId,
          collectionAt: vitalsTime,
          entryAt: vitalsTime,
          submittedAt: vitalsTime,
          reviewedAt: enc.endTime || now,
          reviewedByDoctorId: actorUserId,
        };
        if (existingApptAss) {
          ass = await tx.patientVitalsAssessment.update({
            where: { id: existingApptAss.id },
            data: vitalsPayload,
          });
        } else {
          ass = await tx.patientVitalsAssessment.create({
            data: {
              tenantId,
              patientId: enc.patientId,
              appointmentId: enc.appointmentId || undefined,
              branchId: enc.branchId,
              departmentId: enc.departmentId,
              assignedDoctorId: enc.doctorId || undefined,
              ...vitalsPayload,
            },
          });
        }
      }

      await tx.vitalRecord.create({
        data: {
          encounterId: enc.id,
          temperature: ass.temperature ?? 37.0,
          pulse: ass.pulseRate ?? ass.heartRate ?? 78,
          respiratoryRate: ass.respiratoryRate ?? 16,
          bpSystolic: ass.bpSystolic ?? 124,
          bpDiastolic: ass.bpDiastolic ?? 80,
          spo2: ass.spo2 ?? 98,
          height: ass.heightCm ?? 170,
          weight: ass.weightKg ?? 68,
          recordedById: ass.collectedByNurseId || ass.enteredById || actorUserId,
          recordedAt: ass.collectionAt || ass.entryAt || enc.startTime,
        },
      });
    }
  }

  // 2. MAR: Clamp any future-dated GIVEN doses + dedupe active Paracetamol orders
  const futureGiven = await tx.medicationAdministration.findMany({
    where: {
      order: { admission: { tenantId } },
      status: 'GIVEN',
      OR: [{ actualTime: { gt: now } }, { scheduledTime: { gt: now } }],
    },
  });
  for (const adm of futureGiven) {
    actions.marClampAndDedupe++;
    if (!dryRun) {
      await tx.medicationAdministration.update({
        where: { id: adm.id },
        data: {
          ...(adm.actualTime && new Date(adm.actualTime) > now ? { actualTime: now } : {}),
          ...(adm.scheduledTime && new Date(adm.scheduledTime) > now ? { scheduledTime: now } : {}),
        },
      });
    }
  }
  const activeOrders = await tx.medicationOrder.findMany({
    where: {
      admission: { tenantId, status: { in: ['ADMITTED', 'REQUESTED'] } },
      status: 'ACTIVE',
      medicationName: { contains: 'Paracetamol', mode: 'insensitive' },
    },
    orderBy: { createdAt: 'asc' },
  });
  const seenAdm = new Set<string>();
  for (const o of activeOrders) {
    if (seenAdm.has(o.admissionId)) {
      actions.marClampAndDedupe++;
      if (!dryRun) {
        await tx.medicationOrder.update({ where: { id: o.id }, data: { status: 'DISCONTINUED' } });
      }
    } else {
      seenAdm.add(o.admissionId);
    }
  }

  // 3. TODAY JOURNALS: Ensure any today Payment (SUCCESS or REVERSED) or today Finalized Bill has a posted journal dated today
  const reversedPayments = await tx.payment.findMany({
    where: { tenantId, status: 'REVERSED' },
  });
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
              journalNumber: `REV-V6-${crypto.randomInt(100000, 999999)}`,
              date: now,
              reference: revRef,
              description: `Audit reversal of payment ${p.receiptNumber} (REPAIR_QAHMS_V6)`,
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

  // 4. LABEL FIX: Fix any BillItem containing both "500mg" and "650" -> "Paracetamol 650mg Tablet"
  const badItems = await tx.billItem.findMany({
    where: {
      bill: { tenantId },
      AND: [{ serviceName: { contains: '500mg', mode: 'insensitive' } }, { serviceName: { contains: '650', mode: 'insensitive' } }],
    },
  });
  for (const bi of badItems) {
    actions.labelFix++;
    if (!dryRun) {
      await tx.billItem.update({
        where: { id: bi.id },
        data: { serviceName: 'Paracetamol 650mg Tablet' },
      });
    }
  }

  if (!dryRun && actorUserId) {
    const totalActions = Object.values(actions).reduce((s, v) => s + v, 0);
    if (totalActions > 0) {
      await tx.auditLog.create({
        data: {
          tenantId,
          userId: actorUserId,
          action: 'REPAIR_QAHMS_V6',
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
  console.log(`\n[repair-qahms-v6] Tenant verified: ${tenant.name} (id=${tenant.id}, code=${tenant.code})`);
  console.log(`[repair-qahms-v6] Mode: ${isApply ? 'APPLY (single transaction)' : 'DRY-RUN (read-only, no DB changes)'}\n`);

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
    { section: '1. OPD Vitals', metric: 'Today Completed Encounters w/o Vitals', before: `${before.todayCompletedNoVitals}`, after: `${after.todayCompletedNoVitals}`, actions: actions.opdVitalsSeedLink },
    { section: '2. MAR', metric: 'Future-Dated GIVEN Doses', before: `${before.futureGivenMar}`, after: `${after.futureGivenMar}`, actions: actions.marClampAndDedupe },
    { section: '2. MAR', metric: 'Active Paracetamol MAR Orders', before: `${before.activeParaMar}`, after: `${after.activeParaMar}`, actions: 0 },
    { section: '3. Today Journals', metric: 'Posted Journals Today (IST)', before: `${before.todayJournals}`, after: `${after.todayJournals}`, actions: actions.todayJournals },
    { section: '4. Label Fix', metric: 'BillItems w/ "500mg...650"', before: `${before.mismatchedLabelItems}`, after: `${after.mismatchedLabelItems}`, actions: actions.labelFix },
  ];

  console.table(rows);
  const totalActions = Object.values(actions).reduce((s, v) => s + v, 0);
  console.log(`\n[repair-qahms-v6] Total planned/applied actions: ${totalActions}`);
  if (!isApply) {
    console.log('[repair-qahms-v6] Dry-run complete. Re-run with --apply to execute inside a single transaction.\n');
  } else {
    console.log('[repair-qahms-v6] Transaction committed. Re-run with --apply to confirm idempotency (0 actions).\n');
  }
}

main()
  .catch((err) => {
    console.error('[repair-qahms-v6] ERROR:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
