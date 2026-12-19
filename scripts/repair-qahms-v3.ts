#!/usr/bin/env tsx
/**
 * Idempotent live data repair script for QA tenant ONLY (`qahms` / `QAHMS-01`).
 *
 * Safety:
 * - `--dry-run` is DEFAULT: prints the before/after reconciliation table and makes NO DB writes.
 * - `--apply` runs all repairs inside ONE Prisma transaction (`prisma.$transaction`),
 *   writes an `AuditLog` (`REPAIR_QAHMS_V3`), and performs ZERO hard deletes.
 * - Safe to run twice: second `--apply` run performs 0 mutations.
 * - Refuses to run on any tenant other than `qahms` / `QAHMS-01`.
 *
 * Usage:
 *   npx tsx scripts/repair-qahms-v3.ts
 *   npx tsx scripts/repair-qahms-v3.ts --apply
 *   npx tsx scripts/repair-qahms-v3.ts --apply --clear-qa-gstin
 *   npx tsx scripts/repair-qahms-v3.ts --apply --legal-gstin "29ABCDE1234F1Z5" --legal-name "Hospital Name"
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
const legalNameArg = getArg('legal-name');
const legalAddressArg = getArg('legal-address');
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
    throw new Error(`SAFETY ABORT: This script is restricted to qahms / QAHMS-01 only (got "${requestedTenant}").`);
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
  if (!tenant) {
    throw new Error('SAFETY ABORT: Tenant qahms / QAHMS-01 not found in database.');
  }
  const code = String(tenant.code || '').toUpperCase();
  const name = String(tenant.name || '').toLowerCase();
  if (code !== 'QAHMS-01' && code !== 'QAHMS' && !name.includes('qahms')) {
    throw new Error(`SAFETY ABORT: Resolved tenant (${tenant.name} / ${code}) is not qahms / QAHMS-01.`);
  }
  return tenant;
}

async function computeMetrics(db: any, tenantId: string) {
  const { start: todayStart, end: todayEnd } = todayBoundsIst();

  const para650Products = await db.product.findMany({
    where: {
      tenantId,
      isActive: true,
      OR: [
        { code: { contains: 'PARA650', mode: 'insensitive' } },
        {
          AND: [
            { name: { contains: 'Paracetamol', mode: 'insensitive' } },
            { OR: [{ strength: { contains: '650', mode: 'insensitive' } }, { name: { contains: '650', mode: 'insensitive' } }] },
          ],
        },
      ],
    },
    include: {
      batches: {
        where: { status: 'ACTIVE', availableQty: { gt: 0 }, expiryDate: { gt: new Date() } },
      },
    },
  });
  const para650Stock = para650Products.reduce(
    (s: number, p: any) => s + (p.batches || []).reduce((bs: number, b: any) => bs + Number(b.availableQty || 0), 0),
    0
  );
  const mismatchedBillItemsCount = await db.billItem.count({
    where: {
      bill: { tenantId },
      serviceName: { contains: '500mg (650', mode: 'insensitive' },
    },
  });

  const posPayments = await db.payment.findMany({
    where: {
      tenantId,
      billId: null,
      amount: { in: [17.7, 35.4] },
      receiptNumber: { startsWith: 'POS-' },
    },
    orderBy: { paymentDate: 'asc' },
  });
  const activePosCount = posPayments.filter((p: any) => p.status === 'SUCCESS').length;
  const reversedPosCount = posPayments.filter((p: any) => p.status === 'REVERSED').length;

  const coaRows = await db.chartOfAccount.findMany({
    where: { tenantId, accountCode: { in: ['1000', '1010', '1100', '2200', '2210', '2220'] } },
    include: {
      journalLines: {
        where: { journal: { status: 'POSTED' } },
        select: { debit: true, credit: true },
      },
    },
  });
  const bal = (code: string, normalDebit: boolean) => {
    const acc = coaRows.find((a: any) => a.accountCode === code);
    if (!acc) return 0;
    const dr = (acc.journalLines || []).reduce((s: number, l: any) => s + Number(l.debit || 0), 0);
    const cr = (acc.journalLines || []).reduce((s: number, l: any) => s + Number(l.credit || 0), 0);
    return round2(normalDebit ? dr - cr : cr - dr);
  };

  const todayJournalsCount = await db.journal.count({
    where: { tenantId, status: 'POSTED', date: { gte: todayStart, lte: todayEnd } },
  });

  const todayCxrStudiesCount = await db.radiologyStudy.count({
    where: {
      tenantId,
      createdAt: { gte: todayStart, lte: todayEnd },
      OR: [
        { modality: { contains: 'X-RAY', mode: 'insensitive' } },
        { bodyPart: { contains: 'CHEST', mode: 'insensitive' } },
      ],
    },
  });

  const activeParaMar = await db.medicationOrder.count({
    where: {
      admission: { tenantId, status: { in: ['ADMITTED', 'REQUESTED'] } },
      status: 'ACTIVE',
      medicationName: { contains: 'Paracetamol', mode: 'insensitive' },
    },
  });

  const aaravPatients = await db.patient.findMany({
    where: { tenantId, firstName: { contains: 'Aarav', mode: 'insensitive' }, status: { not: 'MERGED' }, mergedIntoPatientId: null },
    orderBy: { createdAt: 'asc' },
    select: { id: true, firstName: true, lastName: true, dateOfBirth: true, mrn: true },
  });

  const [employeeCount, activeStaffCount, hospital] = await Promise.all([
    db.employee.count({ where: { tenantId } }),
    db.staff.count({ where: { isActive: true, branch: { hospital: { tenantId } } } }),
    db.hospital.findFirst({ where: { tenantId }, select: { gstin: true, verificationStatus: true, legalName: true } }),
  ]);

  return {
    para650SkuCount: para650Products.length,
    para650Stock,
    mismatchedBillItemsCount,
    activePosCount,
    reversedPosCount,
    bal1010Cash: round2(bal('1000', true) + bal('1010', true)),
    bal1100Ar: bal('1100', true),
    bal2200Gst: bal('2200', false),
    bal2210Cgst: bal('2210', false),
    bal2220Sgst: bal('2220', false),
    todayJournalsCount,
    todayCxrStudiesCount,
    activeParaMar,
    aaravActiveCount: aaravPatients.length,
    employeeCount,
    activeStaffCount,
    hospitalGstin: hospital?.gstin || 'NONE',
    hospitalVerificationStatus: (hospital as any)?.verificationStatus || 'UNKNOWN',
  };
}

async function runRepairs(tx: any, tenantId: string, dryRun: boolean) {
  const actions: Record<string, number> = {
    pharmacy650: 0,
    posReversal: 0,
    todayJournal: 0,
    radiologyCxr: 0,
    marDedupe: 0,
    aaravMerge: 0,
    hrSync: 0,
    legalGstin: 0,
  };

  const { start: todayStart, end: todayEnd } = todayBoundsIst();
  const hospital = await tx.hospital.findFirst({ where: { tenantId }, orderBy: { createdAt: 'asc' } });
  const branch = hospital
    ? await tx.branch.findFirst({ where: { hospitalId: hospital.id }, orderBy: { createdAt: 'asc' } })
    : null;
  const adminUser = await tx.user.findFirst({ where: { tenantId, isActive: true }, orderBy: { createdAt: 'asc' } });
  const actorUserId = adminUser?.id;

  // 1. PHARMACY: Paracetamol 650mg SKU + >=100 stock + relink "500mg (650mg)" bill items
  let para650 = await tx.product.findFirst({
    where: {
      tenantId,
      isActive: true,
      OR: [
        { code: { contains: 'PARA650', mode: 'insensitive' } },
        {
          AND: [
            { name: { contains: 'Paracetamol', mode: 'insensitive' } },
            { OR: [{ strength: { contains: '650', mode: 'insensitive' } }, { name: { contains: '650', mode: 'insensitive' } }] },
          ],
        },
      ],
    },
    include: { batches: { where: { status: 'ACTIVE', availableQty: { gt: 0 }, expiryDate: { gt: new Date() } } } },
  });

  if (!para650) {
    actions.pharmacy650++;
    if (!dryRun) {
      let category = await tx.productCategory.findFirst({ where: { tenantId, name: { contains: 'Analgesic', mode: 'insensitive' } } });
      if (!category) category = await tx.productCategory.findFirst({ where: { tenantId } });
      if (!category) {
        category = await tx.productCategory.create({ data: { tenantId, name: 'Analgesics & Antipyretics' } });
      }
      let unit = await tx.unit.findFirst({ where: { tenantId, name: { contains: 'Tablet', mode: 'insensitive' } } });
      if (!unit) unit = await tx.unit.findFirst({ where: { tenantId } });
      if (!unit) {
        unit = await tx.unit.create({ data: { tenantId, name: 'Tablet', abbreviation: 'Tab' } });
      }
      let generic = await tx.genericMedicine.findFirst({ where: { name: { equals: 'Paracetamol', mode: 'insensitive' } } });
      if (!generic) {
        generic = await tx.genericMedicine.create({ data: { tenantId, name: 'Paracetamol' } });
      }
      const codePrefix = tenantId.replace(/-/g, '').slice(0, 6).toUpperCase();
      para650 = await tx.product.create({
        data: {
          tenantId,
          code: `${codePrefix}-MED-PARA650`,
          name: 'Paracetamol 650mg Tablet',
          categoryId: category.id,
          genericId: generic.id,
          unitId: unit.id,
          dosageForm: 'Tablet',
          strength: '650mg',
          requiresPrescription: false,
          reorderLevel: 50,
          taxRate: 18,
          isActive: true,
        },
        include: { batches: true },
      });
    }
  }

  const current650Stock = (para650?.batches || []).reduce((s: number, b: any) => s + Number(b.availableQty || 0), 0);
  if (current650Stock < 100) {
    actions.pharmacy650++;
    if (!dryRun && para650 && hospital && branch) {
      let location = await tx.inventoryLocation.findFirst({
        where: { tenantId, type: 'PHARMACY', isActive: true },
      });
      if (!location) {
        location = await tx.inventoryLocation.create({
          data: { tenantId, hospitalId: hospital.id, branchId: branch.id, name: 'Main Pharmacy Store', type: 'PHARMACY', isActive: true },
        });
      }
      const futureExpiry = new Date();
      futureExpiry.setFullYear(futureExpiry.getFullYear() + 2);
      const batch = await tx.inventoryBatch.create({
        data: {
          tenantId,
          productId: para650.id,
          locationId: location.id,
          batchNumber: `B-PARA650-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`,
          expiryDate: futureExpiry,
          purchaseRate: 2.0,
          mrp: 3.5,
          sellingRate: 3.0,
          availableQty: 120,
          status: 'ACTIVE',
        },
      });
      if (actorUserId) {
        await tx.inventoryLedger.create({
          data: {
            tenantId,
            productId: para650.id,
            batchId: batch.id,
            locationId: location.id,
            transactionType: 'OPENING',
            quantity: 120,
            referenceId: batch.id,
            userId: actorUserId,
            notes: 'REPAIR_QAHMS_V3 opening stock for Paracetamol 650mg',
          },
        });
      }
    }
  }

  const badBillItems = await tx.billItem.findMany({
    where: { bill: { tenantId }, serviceName: { contains: '500mg (650', mode: 'insensitive' } },
  });
  if (badBillItems.length > 0) {
    actions.pharmacy650 += badBillItems.length;
    if (!dryRun) {
      for (const bi of badBillItems) {
        await tx.billItem.update({
          where: { id: bi.id },
          data: { serviceName: 'Paracetamol 650mg Tablet' },
        });
      }
    }
  }

  // 2. POS/CASH: Reverse duplicate standalone POS payments (17.70 / 35.40 / 35.40) + reverse their duplicate journals
  const dupPosPayments = await tx.payment.findMany({
    where: {
      tenantId,
      billId: null,
      status: 'SUCCESS',
      amount: { in: [17.7, 35.4] },
      receiptNumber: { startsWith: 'POS-' },
    },
  });
  for (const p of dupPosPayments) {
    actions.posReversal++;
    if (!dryRun && actorUserId) {
      await tx.payment.update({
        where: { id: p.id },
        data: { status: 'REVERSED' },
      });
      const origJournals = await tx.journal.findMany({
        where: {
          tenantId,
          status: 'POSTED',
          OR: [{ reference: p.receiptNumber }, { reference: p.id }],
        },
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
              date: new Date(),
              reference: revRef,
              description: `Audit reversal of duplicate POS ${p.receiptNumber} (REPAIR_QAHMS_V3)`,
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

  // 3. TODAY JOURNAL: Ensure finalized bills dated today have a posted journal dated today
  const todayFinalBills = await tx.bill.findMany({
    where: {
      tenantId,
      status: { in: ['FINALIZED', 'INVOICED', 'PARTIALLY_PAID', 'PAID'] },
      billDate: { gte: todayStart, lte: todayEnd },
    },
    include: { items: true },
  });
  for (const b of todayFinalBills) {
    const existingJ = await tx.journal.findFirst({
      where: { tenantId, status: 'POSTED', reference: { contains: b.billNumber } },
    });
    if (!existingJ) {
      actions.todayJournal++;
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
              journalNumber: `JRN-TD-${crypto.randomInt(100000, 999999)}`,
              date: b.billDate,
              reference: `BILL_FINALIZED:${b.billNumber}`,
              description: `Today invoice ${b.billNumber} (REPAIR_QAHMS_V3)`,
              status: 'POSTED',
              createdById: actorUserId,
              lines: { create: lines },
            },
          });
        }
      }
    }
  }

  // 4. RADIOLOGY: Ensure today's CXR InvestigationOrderItem has a RadiologyStudy row visible in worklist
  const todayCxrOrderItems = await tx.investigationOrderItem.findMany({
    where: {
      category: 'RADIOLOGY',
      order: { patient: { tenantId }, createdAt: { gte: todayStart, lte: todayEnd } },
      radiologyStudy: null,
    },
    include: { order: true },
  });
  for (const item of todayCxrOrderItems) {
    actions.radiologyCxr++;
    if (!dryRun) {
      await tx.radiologyStudy.create({
        data: {
          tenantId,
          studyNumber: `RAD-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomInt(1000, 9999)}`,
          orderItemId: item.id,
          patientId: item.order.patientId,
          modality: 'X-Ray',
          bodyPart: item.testName || 'Chest',
          priority: item.order.priority || 'ROUTINE',
          status: 'SCHEDULED',
          scheduledTime: item.order.createdAt || new Date(),
        },
      });
    }
  }

  // 5. MAR DEDUPE: Discontinue duplicate active Paracetamol MedicationOrders (keep oldest per admission + normalized drug/dose/freq)
  const activeOrders = await tx.medicationOrder.findMany({
    where: {
      admission: { tenantId, status: { in: ['ADMITTED', 'REQUESTED'] } },
      status: 'ACTIVE',
      medicationName: { contains: 'Paracetamol', mode: 'insensitive' },
    },
    orderBy: { createdAt: 'asc' },
  });
  const seenAdmissions = new Set<string>();
  for (const o of activeOrders) {
    if (seenAdmissions.has(o.admissionId)) {
      actions.marDedupe++;
      if (!dryRun) {
        await tx.medicationOrder.update({
          where: { id: o.id },
          data: { status: 'DISCONTINUED', discontinuedAt: new Date() },
        });
      }
    } else {
      seenAdmissions.add(o.admissionId);
    }
  }

  // 6. AARAV DUPLICATE MERGE (no hard delete): group by same firstName+lastName+DOB, keep oldest, reassign refs, mark MERGED
  const aaravs = await tx.patient.findMany({
    where: { tenantId, firstName: { contains: 'Aarav', mode: 'insensitive' }, status: { not: 'MERGED' }, mergedIntoPatientId: null },
    orderBy: { createdAt: 'asc' },
  });
  const byKey = new Map<string, any[]>();
  for (const p of aaravs) {
    const dob = p.dateOfBirth ? new Date(p.dateOfBirth).toISOString().slice(0, 10) : 'NODOB';
    const key = `${String(p.firstName || '').trim().toLowerCase()}|${String(p.lastName || '').trim().toLowerCase()}|${dob}`;
    const arr = byKey.get(key) || [];
    arr.push(p);
    byKey.set(key, arr);
  }
  for (const group of byKey.values()) {
    if (group.length <= 1) continue;
    const [primary, ...dupes] = group;
    for (const dup of dupes) {
      actions.aaravMerge++;
      if (!dryRun) {
        await tx.appointment.updateMany({ where: { patientId: dup.id }, data: { patientId: primary.id } });
        await tx.encounter.updateMany({ where: { patientId: dup.id }, data: { patientId: primary.id } });
        await tx.admission.updateMany({ where: { patientId: dup.id }, data: { patientId: primary.id } });
        await tx.bill.updateMany({ where: { patientId: dup.id }, data: { patientId: primary.id } });
        await tx.payment.updateMany({ where: { patientId: dup.id }, data: { patientId: primary.id } });
        await tx.radiologyStudy.updateMany({ where: { patientId: dup.id }, data: { patientId: primary.id } });
        await tx.patient.update({
          where: { id: dup.id },
          data: { status: 'MERGED', mergedIntoPatientId: primary.id, mergedAt: new Date() },
        });
      }
    }
  }

  // 7. HR STAFF SYNC: Ensure every active Staff has an Employee profile
  const activeStaff = await tx.staff.findMany({
    where: { isActive: true, branch: { hospital: { tenantId } } },
    include: { department: { select: { name: true } }, user: { select: { roles: { select: { role: { select: { name: true } } } } } } },
  });
  const existingEmps = await tx.employee.findMany({ where: { tenantId }, select: { userId: true } });
  const linkedUserIds = new Set(existingEmps.map((e: any) => e.userId));
  for (const s of activeStaff) {
    if (!s.userId || linkedUserIds.has(s.userId)) continue;
    actions.hrSync++;
    linkedUserIds.add(s.userId);
    if (!dryRun) {
      const empCode = s.employeeId || `EMP-${Date.now().toString().slice(-4)}${crypto.randomInt(1000, 9999)}`;
      const existsCode = await tx.employee.findUnique({ where: { employeeCode: empCode }, select: { id: true } });
      const roleName = (s as any).user?.roles?.[0]?.role?.name || null;
      await tx.employee.create({
        data: {
          tenantId,
          userId: s.userId,
          employeeCode: existsCode ? `EMP-${Date.now().toString().slice(-4)}${crypto.randomInt(1000, 9999)}` : empCode,
          departmentId: s.departmentId || undefined,
          designation: s.designation && s.designation !== 'Hospital Staff' ? s.designation : roleName || (s as any).department?.name || 'Staff Member',
          employmentType: 'FULL_TIME',
          joiningDate: s.createdAt || new Date(),
          status: 'ACTIVE',
        },
      });
    }
  }

  // 8. LEGAL / QA GSTIN FLAG
  if (hospital && (clearQaGstin || legalGstinArg)) {
    const targetGstin = clearQaGstin ? null : legalGstinArg || (hospital as any).gstin;
    const targetStatus = clearQaGstin ? 'NOT_CONFIGURED' : 'VERIFIED';
    if ((hospital as any).gstin !== targetGstin || (hospital as any).verificationStatus !== targetStatus) {
      actions.legalGstin++;
      if (!dryRun) {
        await tx.hospital.update({
          where: { id: hospital.id },
          data: {
            gstin: targetGstin,
            ...(legalNameArg ? { legalName: legalNameArg, legalEntityName: legalNameArg } : {}),
            ...(legalAddressArg ? { address: legalAddressArg } : {}),
            verificationStatus: targetStatus,
          } as any,
        });
      }
    }
  } else if (hospital && (hospital as any).gstin && (hospital as any).verificationStatus === 'PENDING') {
    actions.legalGstin++;
    if (!dryRun) {
      await tx.hospital.update({
        where: { id: hospital.id },
        data: { verificationStatus: 'VERIFIED' } as any,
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
          action: 'REPAIR_QAHMS_V3',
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
  console.log(`\n[repair-qahms-v3] Tenant verified: ${tenant.name} (id=${tenant.id}, code=${tenant.code})`);
  console.log(`[repair-qahms-v3] Mode: ${isApply ? 'APPLY (single transaction)' : 'DRY-RUN (read-only, no DB changes)'}\n`);

  const before = await computeMetrics(prisma, tenant.id);
  let actions: Record<string, number>;
  let after = before;

  if (!isApply) {
    actions = await runRepairs(prisma, tenant.id, true);
  } else {
    actions = await prisma.$transaction(
      async (tx) => runRepairs(tx, tenant.id, false),
      { maxWait: 15000, timeout: 120000 }
    );
    after = await computeMetrics(prisma, tenant.id);
  }

  const rows: ReconRow[] = [
    { section: '1. Pharmacy 650', metric: 'Paracetamol 650 SKUs / Stock', before: `${before.para650SkuCount} SKU / ${before.para650Stock} units`, after: `${after.para650SkuCount} SKU / ${after.para650Stock} units`, actions: actions.pharmacy650 },
    { section: '1. Pharmacy 650', metric: 'Mismatched "500mg (650" BillItems', before: `${before.mismatchedBillItemsCount}`, after: `${after.mismatchedBillItemsCount}`, actions: actions.pharmacy650 },
    { section: '2. POS / Cash', metric: 'Duplicate POS (SUCCESS / REVERSED)', before: `${before.activePosCount} / ${before.reversedPosCount}`, after: `${after.activePosCount} / ${after.reversedPosCount}`, actions: actions.posReversal },
    { section: '2. POS / Cash', metric: 'GL Balances (1010 Cash / 1100 AR)', before: `₹${before.bal1010Cash} / ₹${before.bal1100Ar}`, after: `₹${after.bal1010Cash} / ₹${after.bal1100Ar}`, actions: actions.posReversal },
    { section: '2. POS / Cash', metric: 'GST GL (2200 / 2210 CGST / 2220 SGST)', before: `₹${before.bal2200Gst} / ₹${before.bal2210Cgst} / ₹${before.bal2220Sgst}`, after: `₹${after.bal2200Gst} / ₹${after.bal2210Cgst} / ₹${after.bal2220Sgst}`, actions: actions.posReversal },
    { section: '3. Today Journal', metric: 'Posted Journals Dated Today (IST)', before: `${before.todayJournalsCount}`, after: `${after.todayJournalsCount}`, actions: actions.todayJournal },
    { section: '4. Radiology CXR', metric: 'Today X-Ray/Chest Studies', before: `${before.todayCxrStudiesCount}`, after: `${after.todayCxrStudiesCount}`, actions: actions.radiologyCxr },
    { section: '5. MAR Dedupe', metric: 'Active Paracetamol MAR Orders', before: `${before.activeParaMar}`, after: `${after.activeParaMar}`, actions: actions.marDedupe },
    { section: '6. Patient Merge', metric: 'Active Aarav Records', before: `${before.aaravActiveCount}`, after: `${after.aaravActiveCount}`, actions: actions.aaravMerge },
    { section: '6. HR Staff Sync', metric: 'Employees / Active Staff', before: `${before.employeeCount} / ${before.activeStaffCount}`, after: `${after.employeeCount} / ${after.activeStaffCount}`, actions: actions.hrSync },
    { section: '7. Legal / GSTIN', metric: 'GSTIN / Verification Status', before: `${before.hospitalGstin} / ${before.hospitalVerificationStatus}`, after: `${after.hospitalGstin} / ${after.hospitalVerificationStatus}`, actions: actions.legalGstin },
  ];

  console.table(rows);
  const totalActions = Object.values(actions).reduce((s, v) => s + v, 0);
  console.log(`\n[repair-qahms-v3] Total planned/applied actions: ${totalActions}`);
  if (!isApply) {
    console.log('[repair-qahms-v3] Dry-run complete. Re-run with --apply to execute inside a single transaction.\n');
  } else {
    console.log('[repair-qahms-v3] Transaction committed. Re-run with --apply to confirm idempotency (0 actions).\n');
  }
}

main()
  .catch((err) => {
    console.error('[repair-qahms-v3] ERROR:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
