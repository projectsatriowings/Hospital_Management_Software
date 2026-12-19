#!/usr/bin/env tsx
/**
 * Idempotent live data repair script V10 for QA tenant ONLY (`qahms` / `QAHMS-01`).
 *
 * Safety:
 * - `--dry-run` is DEFAULT: prints before/after reconciliation table, makes NO DB writes.
 * - `--apply` runs inside ONE Prisma transaction (`prisma.$transaction`), writes `AuditLog` (`REPAIR_QAHMS_V10`),
 *   performs ZERO hard deletes, and is idempotent (second `--apply` = 0 actions).
 * - Aborts immediately if tenant is not `qahms` / `QAHMS-01`.
 */
import 'dotenv/config';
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

function computeNews2FromVital(v: any): number {
  if (!v) return 0;
  let score = 0;
  const rr = Number(v.respiratoryRate);
  if (Number.isFinite(rr) && rr > 0) {
    if (rr <= 8 || rr >= 25) score += 3;
    else if (rr >= 21) score += 2;
    else if (rr <= 11) score += 1;
  }
  const spo2 = Number(v.spo2);
  if (Number.isFinite(spo2) && spo2 > 0) {
    if (spo2 <= 91) score += 3;
    else if (spo2 <= 93) score += 2;
    else if (spo2 <= 95) score += 1;
  }
  const sbp = Number(v.bpSystolic);
  if (Number.isFinite(sbp) && sbp > 0) {
    if (sbp <= 90 || sbp >= 220) score += 3;
    else if (sbp <= 100) score += 2;
    else if (sbp <= 110) score += 1;
  }
  const hr = Number(v.pulse ?? v.pulseRate ?? v.heartRate);
  if (Number.isFinite(hr) && hr > 0) {
    if (hr <= 40 || hr >= 131) score += 3;
    else if (hr >= 111) score += 2;
    else if (hr <= 50 || hr >= 91) score += 1;
  }
  const temp = Number(v.temperature);
  if (Number.isFinite(temp) && temp > 0) {
    if (temp <= 35.0) score += 3;
    else if (temp >= 39.1) score += 2;
    else if (temp <= 36.0 || temp >= 38.1) score += 1;
  }
  return score;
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
  const [
    activeHighAlerts,
    qaEncountersNoVitals,
    unackedCriticals,
    mismatched650Items,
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
        patient: {
          OR: [
            { firstName: { contains: 'DecEighteen', mode: 'insensitive' } },
            { firstName: { contains: 'Recheck', mode: 'insensitive' } },
          ],
        },
        vitals: { none: {} },
      },
    }),
    db.criticalResult.count({
      where: { tenantId, isAcknowledged: false },
    }),
    db.billItem.count({
      where: {
        bill: { tenantId },
        AND: [{ serviceName: { contains: '500', mode: 'insensitive' } }, { serviceName: { contains: '650', mode: 'insensitive' } }],
      },
    }),
  ]);

  return {
    activeHighAlerts,
    qaEncountersNoVitals,
    unackedCriticals,
    mismatched650Items,
  };
}

async function runRepairs(tx: any, tenantId: string, dryRun: boolean) {
  const actions: Record<string, number> = {
    news2AlertsCleared: 0,
    qaVitalsLinked: 0,
    falseCriticalAcked: 0,
    invoice650Fixed: 0,
  };

  const now = new Date();
  const adminUser = await tx.user.findFirst({ where: { tenantId, isActive: true }, orderBy: { createdAt: 'asc' } });
  const actorUserId = adminUser?.id;

  // 1. Clear stale active NEWS2/RED FLAG/HIGH alerts when latest vitals have NEWS2 < 7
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
    const latest = latestAss || latestEncVital;
    if (latest && computeNews2FromVital(latest) < 7) {
      actions.news2AlertsCleared++;
      if (!dryRun) {
        await tx.patientAlert.update({ where: { id: al.id }, data: { isActive: false } });
      }
    }
  }

  // 2. Link/seed vitals for DecEighteenHandover & RecheckAlpha encounters missing VitalRecord
  const qaEncNoVitals = await tx.encounter.findMany({
    where: {
      tenantId,
      patient: {
        OR: [
          { firstName: { contains: 'DecEighteen', mode: 'insensitive' } },
          { firstName: { contains: 'Recheck', mode: 'insensitive' } },
        ],
      },
      vitals: { none: {} },
    },
  });
  for (const enc of qaEncNoVitals) {
    actions.qaVitalsLinked++;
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

  // 3. Auto-acknowledge historical false-critical CriticalResult rows (normal Platelet 150-450 / WBC 4-11 x10^3/uL)
  const unacked = await tx.criticalResult.findMany({
    where: { tenantId, isAcknowledged: false },
  });
  for (const cr of unacked) {
    const param = String(cr.parameterName || '').toLowerCase();
    const num = Number(String(cr.resultValue || '').replace(/[^0-9.]/g, ''));
    const isFalsePlatelet = param.includes('platelet') && Number.isFinite(num) && num >= 150000 && num <= 450000;
    const isFalseWbc = param.includes('wbc') && Number.isFinite(num) && num >= 4000 && num <= 11000;
    if (isFalsePlatelet || isFalseWbc) {
      actions.falseCriticalAcked++;
      if (!dryRun && actorUserId) {
        await tx.criticalResult.update({
          where: { id: cr.id },
          data: {
            isAcknowledged: true,
            acknowledgedById: actorUserId,
            acknowledgedAt: now,
            actionTaken: 'Auto-resolved historical unit-scaling false critical (REPAIR_QAHMS_V10)',
          },
        });
      }
    }
  }

  // 4. Fix any BillItem containing both "500" and "650" -> "Paracetamol 650mg Tablet"
  const badItems = await tx.billItem.findMany({
    where: {
      bill: { tenantId },
      AND: [{ serviceName: { contains: '500', mode: 'insensitive' } }, { serviceName: { contains: '650', mode: 'insensitive' } }],
    },
  });
  for (const bi of badItems) {
    actions.invoice650Fixed++;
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
          action: 'REPAIR_QAHMS_V10',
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
  console.log(`\n[repair-qahms-v10] Tenant verified: ${tenant.name} (id=${tenant.id}, code=${tenant.code})`);
  console.log(`[repair-qahms-v10] Mode: ${isApply ? 'APPLY (single transaction)' : 'DRY-RUN (read-only, no DB changes)'}\n`);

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
    { section: '1. NEWS2 Alerts', metric: 'Active Stale Alerts (NEWS2 < 7)', before: `${before.activeHighAlerts}`, after: `${after.activeHighAlerts}`, actions: actions.news2AlertsCleared },
    { section: '1. QA Vitals', metric: 'DecEighteen/Recheck Encounters w/o Vitals', before: `${before.qaEncountersNoVitals}`, after: `${after.qaEncountersNoVitals}`, actions: actions.qaVitalsLinked },
    { section: '2. Lab Critical', metric: 'Unacknowledged CriticalResults', before: `${before.unackedCriticals}`, after: `${after.unackedCriticals}`, actions: actions.falseCriticalAcked },
    { section: '3. Invoice 650', metric: 'BillItems w/ "500...650"', before: `${before.mismatched650Items}`, after: `${after.mismatched650Items}`, actions: actions.invoice650Fixed },
  ];

  console.table(rows);
  const totalActions = Object.values(actions).reduce((s, v) => s + v, 0);
  console.log(`\n[repair-qahms-v10] Total planned/applied actions: ${totalActions}`);
  if (!isApply) {
    console.log('[repair-qahms-v10] Dry-run complete. Re-run with --apply to execute inside a single transaction.\n');
  } else {
    console.log('[repair-qahms-v10] Transaction committed. Re-run with --apply to confirm idempotency (0 actions).\n');
  }
}

main()
  .catch((err) => {
    console.error('[repair-qahms-v10] ERROR:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
