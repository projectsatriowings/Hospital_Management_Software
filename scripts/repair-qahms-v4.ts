#!/usr/bin/env tsx
/**
 * Idempotent live data repair script V4 for QA tenant ONLY (`qahms` / `QAHMS-01`).
 *
 * Safety:
 * - `--dry-run` is DEFAULT: prints the before/after reconciliation table and makes NO DB writes.
 * - `--apply` runs all repairs inside ONE Prisma transaction (`prisma.$transaction`),
 *   writes an `AuditLog` (`REPAIR_QAHMS_V4`), and performs ZERO hard deletes.
 * - Safe to run twice: second `--apply` run performs 0 mutations.
 * - Refuses to run on any tenant other than `qahms` / `QAHMS-01`.
 *
 * Usage:
 *   npx tsx scripts/repair-qahms-v4.ts
 *   npx tsx scripts/repair-qahms-v4.ts --apply
 *   npx tsx scripts/repair-qahms-v4.ts --apply --clear-qa-gstin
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
const clearQaGstin = process.argv.includes('--clear-qa-gstin');
const legalGstinArg = getArg('legal-gstin');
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
  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const istNow = new Date(now.getTime() + istOffsetMs);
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
  const code = String(tenant.code || '').toUpperCase();
  const name = String(tenant.name || '').toLowerCase();
  if (code !== 'QAHMS-01' && code !== 'QAHMS' && !name.includes('qahms')) {
    throw new Error(`SAFETY ABORT: Resolved tenant (${tenant.name} / ${code}) is not qahms / QAHMS-01.`);
  }
  return tenant;
}

async function computeMetrics(db: any, tenantId: string) {
  const { start: todayStart, end: todayEnd } = todayBoundsIst();
  const now = new Date();
  const staleCutoff = new Date(now.getTime() - 36 * 3600 * 1000);

  const [
    todayCxrStudies,
    todayConsultItems150,
    activeParaMar,
    futureGivenMar,
    dupPosSuccess,
    dupPosReversed,
    todayJournals,
    zeroStockPara500,
    activeAmoxSkus,
    staleVitalsCount,
    hospital,
  ] = await Promise.all([
    db.radiologyStudy.count({
      where: {
        tenantId,
        createdAt: { gte: todayStart, lte: todayEnd },
        OR: [{ modality: { contains: 'X-Ray', mode: 'insensitive' } }, { bodyPart: { contains: 'Chest', mode: 'insensitive' } }],
      },
    }),
    db.billItem.count({
      where: {
        bill: { tenantId, billDate: { gte: todayStart, lte: todayEnd } },
        serviceName: { contains: 'Consultation', mode: 'insensitive' },
        unitPrice: 150,
      },
    }),
    db.medicationOrder.count({
      where: {
        admission: { tenantId, status: { in: ['ADMITTED', 'REQUESTED'] } },
        status: 'ACTIVE',
        medicationName: { contains: 'Paracetamol', mode: 'insensitive' },
      },
    }),
    db.medicationAdministration.count({
      where: {
        order: { admission: { tenantId } },
        status: 'GIVEN',
        administeredTime: { gt: now },
      },
    }),
    db.payment.count({
      where: { tenantId, billId: null, status: 'SUCCESS', amount: { in: [17.7, 35.4] } },
    }),
    db.payment.count({
      where: { tenantId, billId: null, status: 'REVERSED', amount: { in: [17.7, 35.4] } },
    }),
    db.journal.count({
      where: { tenantId, status: 'POSTED', date: { gte: todayStart, lte: todayEnd } },
    }),
    db.product.count({
      where: {
        tenantId,
        isActive: true,
        name: { contains: 'Paracetamol', mode: 'insensitive' },
        strength: { contains: '500', mode: 'insensitive' },
        batches: { none: { status: 'ACTIVE', availableQty: { gt: 0 } } },
      },
    }),
    db.product.count({
      where: { tenantId, isActive: true, name: { contains: 'Amoxicillin', mode: 'insensitive' } },
    }),
    db.patientVitalsAssessment.count({
      where: {
        tenantId,
        status: { in: ['PENDING', 'VITALS_PENDING'] },
        createdAt: { lt: staleCutoff },
      },
    }),
    db.hospital.findFirst({ where: { tenantId }, select: { gstin: true, verificationStatus: true } }),
  ]);

  return {
    todayCxrStudies,
    todayConsultItems150,
    activeParaMar,
    futureGivenMar,
    dupPosSuccess,
    dupPosReversed,
    todayJournals,
    zeroStockPara500,
    activeAmoxSkus,
    staleVitalsCount,
    hospitalGstin: hospital?.gstin || 'NONE',
    hospitalVerificationStatus: (hospital as any)?.verificationStatus || 'UNKNOWN',
  };
}

async function runRepairs(tx: any, tenantId: string, dryRun: boolean) {
  const actions: Record<string, number> = {
    radiologyToday: 0,
    consultFee: 0,
    marCleanup: 0,
    posJournal: 0,
    skuCleanup: 0,
    staleVitals: 0,
    legalGstin: 0,
  };

  const now = new Date();
  const { start: todayStart, end: todayEnd } = todayBoundsIst();
  const staleCutoff = new Date(now.getTime() - 36 * 3600 * 1000);
  const hospital = await tx.hospital.findFirst({ where: { tenantId }, orderBy: { createdAt: 'asc' } });
  const adminUser = await tx.user.findFirst({ where: { tenantId, isActive: true }, orderBy: { createdAt: 'asc' } });
  const actorUserId = adminUser?.id;

  // 1. RADIOLOGY TODAY: Ensure today has a CXR InvestigationOrder + RadiologyStudy
  const todayCxrCount = await tx.radiologyStudy.count({
    where: {
      tenantId,
      createdAt: { gte: todayStart, lte: todayEnd },
      OR: [{ modality: { contains: 'X-Ray', mode: 'insensitive' } }, { bodyPart: { contains: 'Chest', mode: 'insensitive' } }],
    },
  });
  if (todayCxrCount === 0) {
    const targetEnc =
      (await tx.encounter.findFirst({
        where: { tenantId, startTime: { gte: todayStart, lte: todayEnd } },
        orderBy: { startTime: 'desc' },
      })) ||
      (await tx.encounter.findFirst({ where: { tenantId }, orderBy: { startTime: 'desc' } }));

    if (targetEnc) {
      actions.radiologyToday++;
      if (!dryRun) {
        const order = await tx.investigationOrder.create({
          data: {
            tenantId,
            patientId: targetEnc.patientId,
            encounterId: targetEnc.id,
            doctorId: targetEnc.doctorId || undefined,
            departmentId: targetEnc.departmentId,
            priority: 'ROUTINE',
            status: 'ORDERED',
            notes: 'REPAIR_QAHMS_V4 today Chest X-Ray link',
          },
        });
        const item = await tx.investigationOrderItem.create({
          data: {
            orderId: order.id,
            category: 'RADIOLOGY',
            testName: 'Chest X-Ray PA',
            testCode: 'RAD-CXR-PA',
            status: 'ORDERED',
          },
        });
        await tx.radiologyStudy.create({
          data: {
            tenantId,
            studyNumber: `RAD-${now.toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomInt(1000, 9999)}`,
            orderItemId: item.id,
            patientId: targetEnc.patientId,
            modality: 'X-Ray',
            bodyPart: 'Chest',
            priority: 'ROUTINE',
            status: 'SCHEDULED',
            scheduledTime: now,
          },
        });
      }
    }
  }

  // 2. CONSULTATION FEE: Align today's ₹150 consultation BillItems to configured hospital fee (e.g. ₹500)
  const feeSetting = await tx.hospitalSetting.findFirst({
    where: { key: 'billing.consultationFee' },
    orderBy: { updatedAt: 'desc' },
  });
  const targetFee = Number(feeSetting?.value || 500);
  if (Number.isFinite(targetFee) && targetFee > 150) {
    const wrongFeeItems = await tx.billItem.findMany({
      where: {
        bill: { tenantId, billDate: { gte: todayStart, lte: todayEnd } },
        serviceName: { contains: 'Consultation', mode: 'insensitive' },
        unitPrice: 150,
      },
      include: { bill: { include: { items: true } } },
    });
    for (const bi of wrongFeeItems) {
      actions.consultFee++;
      if (!dryRun) {
        const diff = round2((targetFee - 150) * (bi.quantity || 1));
        await tx.billItem.update({
          where: { id: bi.id },
          data: { unitPrice: targetFee, lineTotal: round2(targetFee * (bi.quantity || 1)) },
        });
        const newSub = round2(Number(bi.bill.subTotal || 0) + diff);
        const newGross = round2(Number(bi.bill.grossTotal || 0) + diff);
        const newPayable = round2(Number(bi.bill.patientPayable || 0) + diff);
        const newOut = round2(Math.max(0, newGross - Number(bi.bill.paidAmount || 0)));
        await tx.bill.update({
          where: { id: bi.billId },
          data: { subTotal: newSub, grossTotal: newGross, patientPayable: newPayable, outstandingAmount: newOut },
        });
      }
    }
  }

  // 3. MAR CLEANUP: Discontinue duplicate active Paracetamol orders + clamp future-dated GIVEN times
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
      actions.marCleanup++;
      if (!dryRun) {
        await tx.medicationOrder.update({ where: { id: o.id }, data: { status: 'DISCONTINUED' } });
      }
    } else {
      seenAdm.add(o.admissionId);
    }
  }
  const futureAdmins = await tx.medicationAdministration.findMany({
    where: {
      order: { admission: { tenantId } },
      status: 'GIVEN',
      administeredTime: { gt: now },
    },
  });
  for (const adm of futureAdmins) {
    actions.marCleanup++;
    if (!dryRun) {
      await tx.medicationAdministration.update({
        where: { id: adm.id },
        data: { administeredTime: now },
      });
    }
  }

  // 4. POS & TODAY JOURNAL: Reverse duplicate standalone POS (17.70 / 35.40) + ensure today finalized bills journal today
  const dupPos = await tx.payment.findMany({
    where: { tenantId, billId: null, status: 'SUCCESS', amount: { in: [17.7, 35.4] } },
  });
  for (const p of dupPos) {
    actions.posJournal++;
    if (!dryRun && actorUserId) {
      await tx.payment.update({ where: { id: p.id }, data: { status: 'REVERSED' } });
      const origJournals = await tx.journal.findMany({
        where: { tenantId, status: 'POSTED', OR: [{ reference: p.receiptNumber }, { reference: p.id }] },
        include: { lines: true },
      });
      for (const j of origJournals) {
        const revRef = `REV-${j.journalNumber}`;
        const existsRev = await tx.journal.findFirst({ where: { tenantId, reference: revRef } });
        if (!existsRev) {
          await tx.journal.create({
            data: {
              tenantId,
              journalNumber: `REV-${crypto.randomInt(100000, 999999)}`,
              date: now,
              reference: revRef,
              description: `Audit reversal of duplicate POS ${p.receiptNumber} (REPAIR_QAHMS_V4)`,
              status: 'POSTED',
              createdById: actorUserId,
              lines: {
                create: j.lines.map((l: any) => ({
                  accountId: l.accountId,
                  debit: Number(l.credit || 0),
                  credit: Number(l.debit || 0),
                  description: `Reversal: ${l.description || p.receiptNumber}`,
                })),
              },
            },
          });
        }
      }
    }
  }

  const todayFinalBills = await tx.bill.findMany({
    where: {
      tenantId,
      status: { in: ['FINALIZED', 'INVOICED', 'PARTIALLY_PAID', 'PAID'] },
      billDate: { gte: todayStart, lte: todayEnd },
    },
  });
  for (const b of todayFinalBills) {
    const existsJ = await tx.journal.findFirst({
      where: { tenantId, status: 'POSTED', reference: { contains: b.billNumber } },
    });
    if (!existsJ) {
      actions.posJournal++;
      if (!dryRun && actorUserId) {
        const acc1100 = await tx.chartOfAccount.findFirst({ where: { tenantId, accountCode: '1100' } });
        const acc4000 = await tx.chartOfAccount.findFirst({ where: { tenantId, accountCode: '4000' } });
        const acc2210 = await tx.chartOfAccount.findFirst({ where: { tenantId, accountCode: '2210' } });
        const acc2220 = await tx.chartOfAccount.findFirst({ where: { tenantId, accountCode: '2220' } });
        if (acc1100 && acc4000) {
          const gross = round2(b.grossTotal);
          const tax = round2(b.totalTax);
          const net = round2(gross - tax);
          const cgst = round2(tax / 2);
          const sgst = round2(tax - cgst);
          const lines: any[] = [
            { accountId: acc1100.id, debit: gross, credit: 0, description: `Receivable ${b.billNumber}` },
            { accountId: acc4000.id, debit: 0, credit: net, description: `Revenue ${b.billNumber}` },
          ];
          if (cgst > 0 && acc2210) lines.push({ accountId: acc2210.id, debit: 0, credit: cgst, description: `CGST ${b.billNumber}` });
          if (sgst > 0 && acc2220) lines.push({ accountId: acc2220.id, debit: 0, credit: sgst, description: `SGST ${b.billNumber}` });
          await tx.journal.create({
            data: {
              tenantId,
              journalNumber: `JRN-V4-${crypto.randomInt(100000, 999999)}`,
              date: b.billDate,
              reference: `BILL_FINALIZED:${b.billNumber}`,
              description: `Today invoice ${b.billNumber} (REPAIR_QAHMS_V4)`,
              status: 'POSTED',
              createdById: actorUserId,
              lines: { create: lines },
            },
          });
        }
      }
    }
  }

  // 5. SKU CLEANUP: Deactivate 0-stock Paracetamol 500mg + dedupe Amoxicillin SKUs
  const zeroPara500 = await tx.product.findMany({
    where: {
      tenantId,
      isActive: true,
      name: { contains: 'Paracetamol', mode: 'insensitive' },
      strength: { contains: '500', mode: 'insensitive' },
      batches: { none: { status: 'ACTIVE', availableQty: { gt: 0 } } },
    },
  });
  for (const p of zeroPara500) {
    actions.skuCleanup++;
    if (!dryRun) {
      await tx.product.update({ where: { id: p.id }, data: { isActive: false } });
    }
  }
  const amoxSkus = await tx.product.findMany({
    where: { tenantId, isActive: true, name: { contains: 'Amoxicillin', mode: 'insensitive' } },
    include: { batches: { where: { status: 'ACTIVE', availableQty: { gt: 0 } } } },
    orderBy: { createdAt: 'asc' },
  });
  if (amoxSkus.length > 1) {
    const sorted = [...amoxSkus].sort((a: any, b: any) => (b.batches?.length || 0) - (a.batches?.length || 0));
    for (const dup of sorted.slice(1)) {
      actions.skuCleanup++;
      if (!dryRun) {
        await tx.product.update({ where: { id: dup.id }, data: { isActive: false } });
      }
    }
  }

  // 6. STALE VITALS QUEUE: Expire/cancel old pending vitals >36h
  const staleVitals = await tx.patientVitalsAssessment.findMany({
    where: { tenantId, status: { in: ['PENDING', 'VITALS_PENDING'] }, createdAt: { lt: staleCutoff } },
    select: { id: true },
  });
  if (staleVitals.length > 0) {
    actions.staleVitals += staleVitals.length;
    if (!dryRun) {
      await tx.patientVitalsAssessment.updateMany({
        where: { id: { in: staleVitals.map((v: any) => v.id) } },
        data: { status: 'CANCELLED' },
      });
    }
  }

  // 7. LEGAL / QA GSTIN
  if (hospital && (clearQaGstin || legalGstinArg)) {
    const targetGstin = clearQaGstin ? null : legalGstinArg || (hospital as any).gstin;
    const targetStatus = clearQaGstin ? 'NOT_CONFIGURED' : 'VERIFIED';
    if ((hospital as any).gstin !== targetGstin || (hospital as any).verificationStatus !== targetStatus) {
      actions.legalGstin++;
      if (!dryRun) {
        await tx.hospital.update({
          where: { id: hospital.id },
          data: { gstin: targetGstin, verificationStatus: targetStatus } as any,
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
          action: 'REPAIR_QAHMS_V4',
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
  console.log(`\n[repair-qahms-v4] Tenant verified: ${tenant.name} (id=${tenant.id}, code=${tenant.code})`);
  console.log(`[repair-qahms-v4] Mode: ${isApply ? 'APPLY (single transaction)' : 'DRY-RUN (read-only, no DB changes)'}\n`);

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
    { section: '1. Radiology Today', metric: 'Today CXR Studies', before: `${before.todayCxrStudies}`, after: `${after.todayCxrStudies}`, actions: actions.radiologyToday },
    { section: '2. Consult Fee', metric: 'Today ₹150 Consult BillItems', before: `${before.todayConsultItems150}`, after: `${after.todayConsultItems150}`, actions: actions.consultFee },
    { section: '3. MAR Cleanup', metric: 'Active Paracetamol Orders', before: `${before.activeParaMar}`, after: `${after.activeParaMar}`, actions: actions.marCleanup },
    { section: '3. MAR Cleanup', metric: 'Future-Dated GIVEN Doses', before: `${before.futureGivenMar}`, after: `${after.futureGivenMar}`, actions: actions.marCleanup },
    { section: '4. POS / Journal', metric: 'Dup POS (SUCCESS / REVERSED)', before: `${before.dupPosSuccess} / ${before.dupPosReversed}`, after: `${after.dupPosSuccess} / ${after.dupPosReversed}`, actions: actions.posJournal },
    { section: '4. POS / Journal', metric: 'Posted Journals Today (IST)', before: `${before.todayJournals}`, after: `${after.todayJournals}`, actions: actions.posJournal },
    { section: '5. SKU Cleanup', metric: 'Zero-Stock Para 500mg SKUs', before: `${before.zeroStockPara500}`, after: `${after.zeroStockPara500}`, actions: actions.skuCleanup },
    { section: '5. SKU Cleanup', metric: 'Active Amoxicillin SKUs', before: `${before.activeAmoxSkus}`, after: `${after.activeAmoxSkus}`, actions: actions.skuCleanup },
    { section: '6. Vitals Queue', metric: 'Stale Pending Vitals (>36h)', before: `${before.staleVitalsCount}`, after: `${after.staleVitalsCount}`, actions: actions.staleVitals },
    { section: '7. Legal / GSTIN', metric: 'GSTIN / Verification Status', before: `${before.hospitalGstin} / ${before.hospitalVerificationStatus}`, after: `${after.hospitalGstin} / ${after.hospitalVerificationStatus}`, actions: actions.legalGstin },
  ];

  console.table(rows);
  const totalActions = Object.values(actions).reduce((s, v) => s + v, 0);
  console.log(`\n[repair-qahms-v4] Total planned/applied actions: ${totalActions}`);
  if (!isApply) {
    console.log('[repair-qahms-v4] Dry-run complete. Re-run with --apply to execute inside a single transaction.\n');
  } else {
    console.log('[repair-qahms-v4] Transaction committed. Re-run with --apply to confirm idempotency (0 actions).\n');
  }
}

main()
  .catch((err) => {
    console.error('[repair-qahms-v4] ERROR:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
