#!/usr/bin/env tsx
/**
 * Idempotent live data repair script V2 for Remaining 2 Locked Items (`qahms` / `QAHMS-01` ONLY).
 *
 * Fixes:
 * 1. Lab Critical 2 vs 1: Extracts first numeric token from CriticalResult.resultValue (avoiding "x10^3" -> "103" bug),
 *    acknowledges historical normal 4000-11000 / 150000-450000 rows, and restores false CRITICAL LabSample status -> TESTED.
 * 2. NEWS2 RecheckAlpha + Inpatient Alerts: Ensures every active inpatient whose latest assessment/vitals has NEWS2 >= 7
 *    has an active HIGH NEWS2 PatientAlert, and clears stale NEWS2 alerts where latest NEWS2 < 5.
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

function computeNews2(v: any): { score: number; risk: string } {
  if (!v) return { score: 0, risk: 'LOW' };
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
  const risk = score >= 7 ? 'HIGH' : score >= 5 ? 'MEDIUM' : 'LOW';
  return { score, risk };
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

function isFalseCriticalValue(val: any): boolean {
  const m = String(val || '').match(/([0-9]+(?:\.[0-9]+)?)/);
  if (!m) return false;
  const num = Number(m[1]);
  if (!Number.isFinite(num)) return false;
  return (num >= 150000 && num <= 450000) || (num >= 4000 && num <= 11000);
}

async function computeMetrics(db: any, tenantId: string) {
  const [pendingCriticals, recheckPatients] = await Promise.all([
    db.criticalResult.findMany({ where: { tenantId, status: 'PENDING' }, select: { id: true, resultValue: true } }),
    db.patient.findMany({
      where: { tenantId, firstName: { contains: 'Recheck', mode: 'insensitive' }, mergedIntoPatientId: null },
      include: { alerts: { where: { isActive: true, description: { contains: 'NEWS2', mode: 'insensitive' } } } },
    }),
  ]);

  const falsePendingCriticals = pendingCriticals.filter((c: any) => isFalseCriticalValue(c.resultValue)).length;
  const recheckWithAlert = recheckPatients.filter((p: any) => (p.alerts || []).length > 0).length;
  return {
    totalPendingCriticals: pendingCriticals.length,
    falsePendingCriticals,
    recheckCount: recheckPatients.length,
    recheckWithAlert,
  };
}

async function runRepairs(tx: any, tenantId: string, dryRun: boolean) {
  const actions: Record<string, number> = {
    labFalseCritAck: 0,
    news2AlertSync: 0,
  };

  const adminUser = await tx.user.findFirst({ where: { tenantId, isActive: true }, orderBy: { createdAt: 'asc' } });
  const actorUserId = adminUser?.id;

  // 1. Acknowledge any PENDING CriticalResult with normal unscaled 4000-11000 / 150000-450000 value
  const pending = await tx.criticalResult.findMany({
    where: { tenantId, status: 'PENDING' },
    include: { orderItem: { include: { labSample: true } } },
  });
  for (const cr of pending) {
    if (isFalseCriticalValue(cr.resultValue)) {
      actions.labFalseCritAck++;
      if (!dryRun) {
        await tx.criticalResult.update({ where: { id: cr.id }, data: { status: 'ACKNOWLEDGED' } });
        const sampleId = cr.orderItem?.labSample?.id;
        if (sampleId && cr.orderItem?.labSample?.status === 'CRITICAL') {
          const remainingCrit = await tx.labResult.count({
            where: { sampleId, flag: { in: ['CRITICAL', 'CRITICAL_LOW', 'CRITICAL_HIGH'] } },
          });
          if (remainingCrit === 0) {
            await tx.labSample.update({ where: { id: sampleId }, data: { status: 'TESTED' } });
          }
        }
      }
    }
  }

  // 2. Ensure RecheckAlpha & active admissions with latest NEWS2 >= 7 have active NEWS2 alert
  const patientsToCheck = await tx.patient.findMany({
    where: {
      tenantId,
      mergedIntoPatientId: null,
      OR: [
        { firstName: { contains: 'Recheck', mode: 'insensitive' } },
        { admissions: { some: { status: { in: ['ADMITTED', 'TRANSFERRED', 'DISCHARGE_PLANNED'] } } } },
      ],
    },
    include: {
      alerts: { where: { isActive: true, description: { contains: 'NEWS2', mode: 'insensitive' } } },
      admissions: {
        orderBy: { admissionDate: 'desc' },
        take: 1,
        include: { nursingAssessments: { orderBy: { createdAt: 'desc' }, take: 1 } },
      },
    },
  });

  for (const pat of patientsToCheck) {
    const latestAss = await tx.patientVitalsAssessment.findFirst({
      where: { tenantId, patientId: pat.id, submittedAt: { not: null } },
      orderBy: { submittedAt: 'desc' },
    });
    const latestVital = await tx.vitalRecord.findFirst({
      where: { encounter: { tenantId, patientId: pat.id } },
      orderBy: { recordedAt: 'desc' },
    });
    const latestNursing = pat.admissions?.[0]?.nursingAssessments?.[0];

    const candidates: Array<{ time: number; score: number }> = [];
    if (latestAss) candidates.push({ time: new Date(latestAss.submittedAt).getTime(), score: computeNews2(latestAss).score });
    if (latestVital) candidates.push({ time: new Date(latestVital.recordedAt).getTime(), score: computeNews2(latestVital).score });
    if (latestNursing && latestNursing.news2Score !== null) {
      candidates.push({ time: new Date(latestNursing.createdAt).getTime(), score: Number(latestNursing.news2Score) });
    }
    if (candidates.length === 0) continue;
    candidates.sort((a, b) => b.time - a.time);
    const latestScore = candidates[0].score;

    if (latestScore >= 7 && (pat.alerts || []).length === 0) {
      actions.news2AlertSync++;
      if (!dryRun && actorUserId) {
        await tx.patientAlert.create({
          data: {
            patientId: pat.id,
            alertType: 'CLINICAL',
            severity: 'HIGH',
            description: `HIGH NEWS2 (${latestScore}) — Immediate clinical review required`,
            isActive: true,
            recordedById: actorUserId,
          },
        });
      }
    } else if (latestScore < 5 && (pat.alerts || []).length > 0) {
      actions.news2AlertSync++;
      if (!dryRun) {
        await tx.patientAlert.updateMany({
          where: { patientId: pat.id, isActive: true, description: { contains: 'NEWS2', mode: 'insensitive' } },
          data: { isActive: false },
        });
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
          action: 'REPAIR_QAHMS_REM2_V2',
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
  console.log(`\n[repair-qahms-rem2-v2] Tenant verified: ${tenant.name} (id=${tenant.id}, code=${tenant.code})`);
  console.log(`[repair-qahms-rem2-v2] Mode: ${isApply ? 'APPLY (single transaction)' : 'DRY-RUN (read-only, no DB changes)'}\n`);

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
    { section: '1. NEWS2 Alert', metric: 'Recheck Patients w/ Active Alert', before: `${before.recheckWithAlert}/${before.recheckCount}`, after: `${after.recheckWithAlert}/${after.recheckCount}`, actions: actions.news2AlertSync },
    { section: '2. Lab Critical', metric: 'Pending Critical (Total / False)', before: `${before.totalPendingCriticals} / ${before.falsePendingCriticals}`, after: `${after.totalPendingCriticals} / ${after.falsePendingCriticals}`, actions: actions.labFalseCritAck },
  ];

  console.table(rows);
  const totalActions = Object.values(actions).reduce((s, v) => s + v, 0);
  console.log(`\n[repair-qahms-rem2-v2] Total planned/applied actions: ${totalActions}`);
  if (!isApply) {
    console.log('[repair-qahms-rem2-v2] Dry-run complete. Re-run with --apply to execute inside a single transaction.\n');
  } else {
    console.log('[repair-qahms-rem2-v2] Transaction committed. Re-run with --apply to confirm idempotency (0 actions).\n');
  }
}

main()
  .catch((err) => {
    console.error('[repair-qahms-rem2-v2] ERROR:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
