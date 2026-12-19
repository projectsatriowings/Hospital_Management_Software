#!/usr/bin/env tsx
/**
 * Idempotent live data repair script for Remaining 2 Locked Items (`qahms` / `QAHMS-01` ONLY).
 *
 * Safety:
 * - `--dry-run` is DEFAULT: prints before/after reconciliation table, makes NO DB writes.
 * - `--apply` runs inside ONE Prisma transaction (`prisma.$transaction`), writes `AuditLog` (`REPAIR_QAHMS_REMAINING2`),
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

async function computeMetrics(db: any, tenantId: string) {
  const [unackedCriticals, unscaledLabResults, activeAdmissions] = await Promise.all([
    db.criticalResult.count({ where: { tenantId, status: { not: 'ACKNOWLEDGED' } } }),
    db.labResult.count({
      where: {
        sample: { tenantId },
        OR: [
          { value: { in: ['7500', '250000', '7500.0', '250000.0'] } },
          { isCritical: true, value: { in: ['7500', '250000'] } },
        ],
      },
    }),
    db.admission.findMany({
      where: { tenantId, status: { in: ['ADMITTED', 'TRANSFERRED', 'DISCHARGE_PLANNED'] } },
      include: {
        patient: {
          include: {
            alerts: { where: { isActive: true, description: { contains: 'NEWS2', mode: 'insensitive' } } },
          },
        },
        nursingAssessments: { orderBy: { createdAt: 'desc' }, take: 1 },
      },
    }),
  ]);

  const highNewsMissingAlert = activeAdmissions.filter((adm: any) => {
    const latestN = adm.nursingAssessments?.[0];
    return latestN && Number(latestN.news2Score || 0) >= 7 && (adm.patient?.alerts || []).length === 0;
  }).length;

  return { unackedCriticals, unscaledLabResults, highNewsMissingAlert };
}

async function runRepairs(tx: any, tenantId: string, dryRun: boolean) {
  const actions: Record<string, number> = {
    news2SyncAndAlerts: 0,
    labScaleAndCritical: 0,
  };

  const adminUser = await tx.user.findFirst({ where: { tenantId, isActive: true }, orderBy: { createdAt: 'asc' } });
  const actorUserId = adminUser?.id;

  // 1. NEWS2 ONE SOURCE: Sync latest OPD VitalRecord -> NursingAssessment for active admissions + ensure NEWS2>=7 alerts
  const activeAdmissions = await tx.admission.findMany({
    where: { tenantId, status: { in: ['ADMITTED', 'TRANSFERRED', 'DISCHARGE_PLANNED'] } },
    include: {
      patient: {
        include: { alerts: { where: { isActive: true, description: { contains: 'NEWS2', mode: 'insensitive' } } } },
      },
      nursingAssessments: { orderBy: { createdAt: 'desc' }, take: 1 },
    },
  });

  for (const adm of activeAdmissions) {
    const latestOpdVital = await tx.vitalRecord.findFirst({
      where: { encounter: { tenantId, patientId: adm.patientId } },
      orderBy: { recordedAt: 'desc' },
    });
    const latestNursing = adm.nursingAssessments?.[0];
    if (latestOpdVital) {
      const opdNews = computeNews2(latestOpdVital);
      const opdTime = new Date(latestOpdVital.recordedAt).getTime();
      const nursTime = latestNursing ? new Date(latestNursing.createdAt).getTime() : 0;
      if (!latestNursing || (opdTime > nursTime && Number(latestNursing.news2Score ?? -1) !== opdNews.score)) {
        actions.news2SyncAndAlerts++;
        if (!dryRun && actorUserId) {
          await tx.nursingAssessment.create({
            data: {
              admissionId: adm.id,
              nurseId: actorUserId,
              assessmentType: 'VITALS_SYNC',
              vitalSigns: {
                bpSystolic: latestOpdVital.bpSystolic,
                bpDiastolic: latestOpdVital.bpDiastolic,
                pulse: latestOpdVital.pulse,
                temperature: latestOpdVital.temperature,
                spo2: latestOpdVital.spo2,
                respiratoryRate: latestOpdVital.respiratoryRate,
              },
              news2Score: opdNews.score,
              news2Risk: opdNews.risk,
              notes: 'Synced from latest OPD VitalRecord (REPAIR_QAHMS_REMAINING2)',
            },
          });
        }
      }
      const effectiveScore = !latestNursing || opdTime > nursTime ? opdNews.score : Number(latestNursing.news2Score ?? 0);
      if (effectiveScore >= 7 && (adm.patient?.alerts || []).length === 0) {
        actions.news2SyncAndAlerts++;
        if (!dryRun && actorUserId) {
          await tx.patientAlert.create({
            data: {
              patientId: adm.patientId,
              alertType: 'CLINICAL',
              severity: 'HIGH',
              description: `HIGH NEWS2 (${effectiveScore}) — Immediate clinical review required`,
              isActive: true,
              recordedById: actorUserId,
            },
          });
        }
      } else if (effectiveScore < 5 && (adm.patient?.alerts || []).length > 0) {
        actions.news2SyncAndAlerts++;
        if (!dryRun) {
          await tx.patientAlert.updateMany({
            where: { patientId: adm.patientId, isActive: true, description: { contains: 'NEWS2', mode: 'insensitive' } },
            data: { isActive: false },
          });
        }
      }
    } else if (latestNursing && Number(latestNursing.news2Score ?? 0) >= 7 && (adm.patient?.alerts || []).length === 0) {
      actions.news2SyncAndAlerts++;
      if (!dryRun && actorUserId) {
        await tx.patientAlert.create({
          data: {
            patientId: adm.patientId,
            alertType: 'CLINICAL',
            severity: 'HIGH',
            description: `HIGH NEWS2 (${latestNursing.news2Score}) — Immediate clinical review required`,
            isActive: true,
            recordedById: actorUserId,
          },
        });
      }
    }
  }

  // 2. LAB CRITICAL ONE COUNT + UNITS: Scale 7500 -> 7.5 and 250000 -> 250 + resolve false-critical CriticalResult rows
  const unscaledResults = await tx.labResult.findMany({
    where: {
      sample: { tenantId },
      value: { in: ['7500', '250000', '7500.0', '250000.0'] },
    },
  });
  for (const lr of unscaledResults) {
    actions.labScaleAndCritical++;
    if (!dryRun) {
      const n = Number(lr.value);
      const nextVal = n >= 150000 ? String(Number((n / 1000).toFixed(1))) : String(Number((n / 1000).toFixed(2)));
      await tx.labResult.update({
        where: { id: lr.id },
        data: { value: nextVal, flag: 'NORMAL', isCritical: false },
      });
    }
  }

  const unacked = await tx.criticalResult.findMany({
    where: { tenantId, status: { not: 'ACKNOWLEDGED' } },
  });
  for (const cr of unacked) {
    const num = Number(String(cr.resultValue || '').replace(/[^0-9.]/g, ''));
    const isFalsePlatelet = Number.isFinite(num) && num >= 150000 && num <= 450000;
    const isFalseWbc = Number.isFinite(num) && num >= 4000 && num <= 11000;
    if (isFalsePlatelet || isFalseWbc) {
      actions.labScaleAndCritical++;
      if (!dryRun) {
        await tx.criticalResult.update({
          where: { id: cr.id },
          data: { status: 'ACKNOWLEDGED' },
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
          action: 'REPAIR_QAHMS_REMAINING2',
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
  console.log(`\n[repair-qahms-remaining2] Tenant verified: ${tenant.name} (id=${tenant.id}, code=${tenant.code})`);
  console.log(`[repair-qahms-remaining2] Mode: ${isApply ? 'APPLY (single transaction)' : 'DRY-RUN (read-only, no DB changes)'}\n`);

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
    { section: '1. NEWS2 Sync', metric: 'NEWS2>=7 Admissions Missing Alert', before: `${before.highNewsMissingAlert}`, after: `${after.highNewsMissingAlert}`, actions: actions.news2SyncAndAlerts },
    { section: '2. Lab Units', metric: 'Unscaled 7500/250000 LabResults', before: `${before.unscaledLabResults}`, after: `${after.unscaledLabResults}`, actions: actions.labScaleAndCritical },
    { section: '2. Lab Critical', metric: 'Unacknowledged CriticalResults', before: `${before.unackedCriticals}`, after: `${after.unackedCriticals}`, actions: actions.labScaleAndCritical },
  ];

  console.table(rows);
  const totalActions = Object.values(actions).reduce((s, v) => s + v, 0);
  console.log(`\n[repair-qahms-remaining2] Total planned/applied actions: ${totalActions}`);
  if (!isApply) {
    console.log('[repair-qahms-remaining2] Dry-run complete. Re-run with --apply to execute inside a single transaction.\n');
  } else {
    console.log('[repair-qahms-remaining2] Transaction committed. Re-run with --apply to confirm idempotency (0 actions).\n');
  }
}

main()
  .catch((err) => {
    console.error('[repair-qahms-remaining2] ERROR:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
