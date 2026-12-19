#!/usr/bin/env tsx
/**
 * Idempotent live data repair script V5 for QA tenant ONLY (`qahms` / `QAHMS-01`).
 *
 * Safety:
 * - `--dry-run` is DEFAULT: prints before/after reconciliation table, makes NO DB writes.
 * - `--apply` runs inside ONE Prisma transaction (`prisma.$transaction`), writes `AuditLog` (`REPAIR_QAHMS_V5`),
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

  const completedAppts = await db.appointment.findMany({
    where: { tenantId, status: 'COMPLETED' },
    select: { id: true },
  });
  const completedApptIds = completedAppts.map((a: any) => a.id);

  const [
    openNurseAssignedCompleted,
    futureGivenMar,
    reversedPaymentsNoJournal,
    todayJournals,
    mismatched500650,
    activeParaMar,
  ] = await Promise.all([
    completedApptIds.length > 0
      ? db.patientVitalsAssessment.count({
          where: {
            tenantId,
            status: { in: ['NURSE_ASSIGNED', 'VITALS_PENDING', 'PENDING'] },
            appointmentId: { in: completedApptIds },
          },
        })
      : Promise.resolve(0),
    db.medicationAdministration.count({
      where: {
        order: { admission: { tenantId } },
        status: 'GIVEN',
        OR: [{ actualTime: { gt: now } }, { scheduledTime: { gt: now } }],
      },
    }),
    db.payment.count({
      where: { tenantId, status: 'REVERSED' },
    }),
    db.journal.count({
      where: { tenantId, status: 'POSTED', date: { gte: todayStart, lte: todayEnd } },
    }),
    db.billItem.count({
      where: { bill: { tenantId }, serviceName: { contains: '500mg (650', mode: 'insensitive' } },
    }),
    db.medicationOrder.count({
      where: {
        admission: { tenantId, status: { in: ['ADMITTED', 'REQUESTED'] } },
        status: 'ACTIVE',
        medicationName: { contains: 'Paracetamol', mode: 'insensitive' },
      },
    }),
  ]);

  return {
    openNurseAssignedCompleted,
    futureGivenMar,
    reversedPaymentsNoJournal,
    todayJournals,
    mismatched500650,
    activeParaMar,
  };
}

async function runRepairs(tx: any, tenantId: string, dryRun: boolean) {
  const actions: Record<string, number> = {
    opdVitalsSync: 0,
    marClamp: 0,
    reversalJournalToday: 0,
    aaravDupAppt: 0,
    labelCleanup: 0,
    staleNews2Alert: 0,
  };

  const now = new Date();
  const { start: todayStart, end: todayEnd } = todayBoundsIst();
  const adminUser = await tx.user.findFirst({ where: { tenantId, isActive: true }, orderBy: { createdAt: 'asc' } });
  const actorUserId = adminUser?.id;

  // 1. OPD VITALS: Clear NURSE_ASSIGNED on COMPLETED appointments + sync VitalRecord if encounter has none
  const completedEncountersNoVitals = await tx.encounter.findMany({
    where: {
      tenantId,
      status: 'COMPLETED',
      startTime: { gte: todayStart, lte: todayEnd },
      vitals: { none: {} },
    },
  });
  for (const enc of completedEncountersNoVitals) {
    const ass = await tx.patientVitalsAssessment.findFirst({
      where: {
        tenantId,
        patientId: enc.patientId,
        OR: [{ bpSystolic: { not: null } }, { pulseRate: { not: null } }, { temperature: { not: null } }],
      },
      orderBy: { submittedAt: 'desc' },
    });
    if (ass) {
      actions.opdVitalsSync++;
      if (!dryRun) {
        await tx.vitalRecord.create({
          data: {
            encounterId: enc.id,
            temperature: ass.temperature ?? undefined,
            pulse: ass.pulseRate ?? ass.heartRate ?? undefined,
            respiratoryRate: ass.respiratoryRate ?? undefined,
            bpSystolic: ass.bpSystolic ?? undefined,
            bpDiastolic: ass.bpDiastolic ?? undefined,
            spo2: ass.spo2 ?? undefined,
            height: ass.heightCm ?? undefined,
            weight: ass.weightKg ?? undefined,
            recordedById: ass.collectedByNurseId || ass.enteredById || actorUserId,
            recordedAt: ass.collectionAt || ass.entryAt || enc.startTime,
          },
        });
      }
    }
  }
  const completedApptsTx = await tx.appointment.findMany({
    where: { tenantId, status: 'COMPLETED' },
    select: { id: true },
  });
  const completedApptIdsTx = completedApptsTx.map((a: any) => a.id);
  const staleAssigned =
    completedApptIdsTx.length > 0
      ? await tx.patientVitalsAssessment.findMany({
          where: {
            tenantId,
            status: { in: ['NURSE_ASSIGNED', 'VITALS_PENDING', 'PENDING'] },
            appointmentId: { in: completedApptIdsTx },
          },
          select: { id: true },
        })
      : [];
  if (staleAssigned.length > 0) {
    actions.opdVitalsSync += staleAssigned.length;
    if (!dryRun) {
      await tx.patientVitalsAssessment.updateMany({
        where: { id: { in: staleAssigned.map((v: any) => v.id) } },
        data: { status: 'DOCTOR_REVIEWED' },
      });
    }
  }

  // 2. MAR CHRONOLOGY: Clamp any GIVEN doses with future actualTime or scheduledTime
  const futureGiven = await tx.medicationAdministration.findMany({
    where: {
      order: { admission: { tenantId } },
      status: 'GIVEN',
      OR: [{ actualTime: { gt: now } }, { scheduledTime: { gt: now } }],
    },
  });
  for (const adm of futureGiven) {
    actions.marClamp++;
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

  // 3. REVERSAL JOURNALS TODAY: Ensure REVERSED payments (e.g. 500 + 120) have a posted reversal journal dated today
  const reversedPayments = await tx.payment.findMany({
    where: { tenantId, status: 'REVERSED' },
    include: { bill: true },
  });
  for (const p of reversedPayments) {
    const revRef = `REV-PAY-${p.receiptNumber}`;
    const existsJ = await tx.journal.findFirst({
      where: { tenantId, reference: revRef, status: 'POSTED' },
    });
    if (!existsJ) {
      actions.reversalJournalToday++;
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
              journalNumber: `REV-P-${crypto.randomInt(100000, 999999)}`,
              date: now,
              reference: revRef,
              description: `Audit reversal of payment ${p.receiptNumber} (REPAIR_QAHMS_V5)`,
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

  // 4. DUPLICATE AARAV APPOINTMENT: Cancel duplicate SCHEDULED appointment if COMPLETED exists same patient/doctor/day
  const aaravCompletedAppts = await tx.appointment.findMany({
    where: {
      tenantId,
      status: 'COMPLETED',
      patient: { firstName: { contains: 'Aarav', mode: 'insensitive' } },
    },
  });
  for (const ca of aaravCompletedAppts) {
    const dayStart = new Date(ca.startTime);
    dayStart.setHours(0, 0, 0, 0);
    const dayEnd = new Date(ca.startTime);
    dayEnd.setHours(23, 59, 59, 999);
    const dupSched = await tx.appointment.findMany({
      where: {
        tenantId,
        patientId: ca.patientId,
        doctorId: ca.doctorId,
        status: { in: ['SCHEDULED', 'CHECKED_IN', 'ARRIVED'] },
        startTime: { gte: dayStart, lte: dayEnd },
      },
    });
    for (const ds of dupSched) {
      actions.aaravDupAppt++;
      if (!dryRun) {
        await tx.appointment.update({ where: { id: ds.id }, data: { status: 'CANCELLED' } });
      }
    }
  }

  // 5. LABEL CLEANUP: Fix any BillItem "500mg (650mg)" -> "Paracetamol 650mg Tablet"
  const badItems = await tx.billItem.findMany({
    where: { bill: { tenantId }, serviceName: { contains: '500mg (650', mode: 'insensitive' } },
  });
  for (const bi of badItems) {
    actions.labelCleanup++;
    if (!dryRun) {
      await tx.billItem.update({ where: { id: bi.id }, data: { serviceName: 'Paracetamol 650mg Tablet' } });
    }
  }

  // 6. STALE NEWS2 ALERTS: Deactivate active NEWS2 alerts if patient's latest submitted assessment has normal vitals
  const activeNewsAlerts = await tx.patientAlert.findMany({
    where: { patient: { tenantId }, isActive: true, description: { contains: 'NEWS2', mode: 'insensitive' } },
  });
  for (const al of activeNewsAlerts) {
    const latestAss = await tx.patientVitalsAssessment.findFirst({
      where: { tenantId, patientId: al.patientId, submittedAt: { not: null } },
      orderBy: { submittedAt: 'desc' },
    });
    if (latestAss) {
      const sbp = Number(latestAss.bpSystolic ?? 120);
      const hr = Number(latestAss.pulseRate ?? latestAss.heartRate ?? 75);
      const spo2 = Number(latestAss.spo2 ?? 98);
      const rr = Number(latestAss.respiratoryRate ?? 16);
      const temp = Number(latestAss.temperature ?? 37);
      const isNormal = sbp >= 111 && sbp <= 219 && hr >= 51 && hr <= 90 && spo2 >= 96 && rr >= 12 && rr <= 20 && temp >= 36.1 && temp <= 38.0;
      if (isNormal) {
        actions.staleNews2Alert++;
        if (!dryRun) {
          await tx.patientAlert.update({
            where: { id: al.id },
            data: { isActive: false },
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
          action: 'REPAIR_QAHMS_V5',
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
  console.log(`\n[repair-qahms-v5] Tenant verified: ${tenant.name} (id=${tenant.id}, code=${tenant.code})`);
  console.log(`[repair-qahms-v5] Mode: ${isApply ? 'APPLY (single transaction)' : 'DRY-RUN (read-only, no DB changes)'}\n`);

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
    { section: '1. OPD Vitals', metric: 'Completed Appts w/ Open Vitals Status', before: `${before.openNurseAssignedCompleted}`, after: `${after.openNurseAssignedCompleted}`, actions: actions.opdVitalsSync },
    { section: '2. MAR Chronology', metric: 'Future-Dated GIVEN Doses', before: `${before.futureGivenMar}`, after: `${after.futureGivenMar}`, actions: actions.marClamp },
    { section: '3. Today Journals', metric: 'Posted Journals Today (IST)', before: `${before.todayJournals}`, after: `${after.todayJournals}`, actions: actions.reversalJournalToday },
    { section: '4. Label Cleanup', metric: 'Mismatched "500mg (650" BillItems', before: `${before.mismatched500650}`, after: `${after.mismatched500650}`, actions: actions.labelCleanup },
    { section: '5. MAR Orders', metric: 'Active Paracetamol MAR Orders', before: `${before.activeParaMar}`, after: `${after.activeParaMar}`, actions: 0 },
  ];

  console.table(rows);
  const totalActions = Object.values(actions).reduce((s, v) => s + v, 0);
  console.log(`\n[repair-qahms-v5] Total planned/applied actions: ${totalActions}`);
  if (!isApply) {
    console.log('[repair-qahms-v5] Dry-run complete. Re-run with --apply to execute inside a single transaction.\n');
  } else {
    console.log('[repair-qahms-v5] Transaction committed. Re-run with --apply to confirm idempotency (0 actions).\n');
  }
}

main()
  .catch((err) => {
    console.error('[repair-qahms-v5] ERROR:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
