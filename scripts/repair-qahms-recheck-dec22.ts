/**
 * Idempotent QAHMS-only Data Repair Script (22 Dec 2026 Full Recheck)
 *
 * Safety rules:
 * - Verifies tenant is strictly `qahms` (`QAHMS-01`); aborts otherwise.
 * - --dry-run is DEFAULT (prints before/after table, changes nothing).
 * - --apply runs inside ONE transaction with an AuditLog entry.
 * - Safe to run twice (second run performs 0 changes). No hard deletes.
 *
 * Usage:
 *   npx tsx scripts/repair-qahms-recheck-dec22.ts          # dry-run
 *   npx tsx scripts/repair-qahms-recheck-dec22.ts --apply  # apply
 */
import 'dotenv/config';
import argon2 from 'argon2';
import { prisma } from '@enterprise-hms/database';

const APPLY = process.argv.includes('--apply');

type Row = {
  section: string;
  metric: string;
  before: string;
  after: string;
  actions: number;
};

async function main() {
  const tenant = await prisma.tenant.findFirst({
    where: {
      OR: [
        { code: { equals: 'QAHMS-01', mode: 'insensitive' } },
        { code: { equals: 'qahms', mode: 'insensitive' } },
        { name: { equals: 'qahms', mode: 'insensitive' } },
      ],
    },
    include: { hospitals: { include: { branches: true } } },
  });

  if (!tenant) {
    console.error('[repair-qahms-dec22] ABORT: qahms tenant not found.');
    process.exit(1);
  }
  const codeLower = String(tenant.code || '').toLowerCase();
  const nameLower = String(tenant.name || '').toLowerCase();
  if (!codeLower.includes('qahms') && !nameLower.includes('qahms')) {
    console.error(`[repair-qahms-dec22] ABORT: Safety check failed for tenant ${tenant.code} (${tenant.name}).`);
    process.exit(1);
  }

  console.log(`[repair-qahms-dec22] Tenant verified: ${tenant.name} (id=${tenant.id}, code=${tenant.code})`);
  console.log(`[repair-qahms-dec22] Mode: ${APPLY ? 'APPLY (single transaction)' : 'DRY-RUN (read-only, no DB changes)'}`);

  const actor = await prisma.user.findFirst({
    where: { tenantId: tenant.id, isActive: true },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });
  if (!actor) {
    console.error('[repair-qahms-dec22] ABORT: No active user in qahms for audit log.');
    process.exit(1);
  }

  const runLogic = async (tx: any) => {
    const rows: Row[] = [];
    const now = new Date();
    const otCutoff = new Date(now.getTime() - 2 * 60 * 60 * 1000);
    const istTodayStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
    const todayStartIst = new Date(`${istTodayStr}T00:00:00+05:30`);
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

    // 1. ISSUE 4: Paracetamol 500mg stock in Pharmacy location
    const para500 = await tx.product.findFirst({
      where: {
        tenantId: tenant.id,
        name: { contains: 'Paracetamol', mode: 'insensitive' },
        OR: [
          { name: { contains: '500', mode: 'insensitive' } },
          { strength: { contains: '500', mode: 'insensitive' } },
        ],
      },
      include: { batches: true },
    });
    const pharmacyLoc = await tx.inventoryLocation.findFirst({
      where: { tenantId: tenant.id, type: 'PHARMACY' },
      orderBy: { createdAt: 'asc' },
    });
    const existing500Stock = (para500?.batches || []).reduce(
      (s: number, b: any) => s + (Number(b.quantityAvailable) > 0 && new Date(b.expiryDate) > now ? Number(b.quantityAvailable) : 0),
      0
    );
    let para500Actions = 0;
    let para500After = existing500Stock;
    if (para500 && pharmacyLoc && existing500Stock === 0) {
      para500Actions = 1;
      para500After = 100;
      if (APPLY) {
        const expiry = new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000);
        const batch = await tx.inventoryBatch.create({
          data: {
            tenantId: tenant.id,
            productId: para500.id,
            locationId: pharmacyLoc.id,
            batchNumber: `QA500-${istTodayStr.replace(/-/g, '')}`,
            expiryDate: expiry,
            quantityReceived: 100,
            quantityAvailable: 100,
            unitCost: 1.0,
            sellingPrice: 1.5,
          },
        });
        await tx.inventoryLedger.create({
          data: {
            tenantId: tenant.id,
            productId: para500.id,
            batchId: batch.id,
            locationId: pharmacyLoc.id,
            transactionType: 'OPENING_STOCK',
            quantity: 100,
            quantityChange: 100,
            balanceAfter: 100,
            referenceType: 'REPAIR_QAHMS_DEC22',
            createdById: actor.id,
          },
        });
      }
    }
    rows.push({
      section: 'ISSUE 4 (Pharmacy 500mg)',
      metric: 'Paracetamol 500mg Active Stock',
      before: String(existing500Stock),
      after: String(para500After),
      actions: para500Actions,
    });

    // 2. ISSUE 9: Past Scheduled OT cases (> 2h past)
    const staleOtCount = await tx.surgerySchedule.count({
      where: {
        tenantId: tenant.id,
        status: 'SCHEDULED',
        scheduledStart: { lt: otCutoff },
      },
    });
    if (APPLY && staleOtCount > 0) {
      await tx.surgerySchedule.updateMany({
        where: {
          tenantId: tenant.id,
          status: 'SCHEDULED',
          scheduledStart: { lt: otCutoff },
        },
        data: { status: 'CANCELLED' },
      });
    }
    rows.push({
      section: 'ISSUE 9 (OT Past Cases)',
      metric: 'Past SCHEDULED OT Cases (>2h)',
      before: String(staleOtCount),
      after: '0',
      actions: staleOtCount,
    });

    // 3. ISSUE 10: Past-day stale active appointments
    const staleApptCount = await tx.appointment.count({
      where: {
        tenantId: tenant.id,
        status: { in: ['SCHEDULED', 'ARRIVED', 'IN_CONSULTATION'] },
        appointmentDate: { lt: todayStartIst },
      },
    });
    if (APPLY && staleApptCount > 0) {
      await tx.appointment.updateMany({
        where: {
          tenantId: tenant.id,
          status: { in: ['SCHEDULED', 'ARRIVED', 'IN_CONSULTATION'] },
          appointmentDate: { lt: todayStartIst },
        },
        data: { status: 'NO_SHOW' },
      });
    }
    rows.push({
      section: 'ISSUE 10 (Appointments)',
      metric: 'Past-Day Active Appointments',
      before: String(staleApptCount),
      after: '0',
      actions: staleApptCount,
    });

    // 4. ISSUE 16: Stale Rs.0 DRAFT bills older than 7 days
    const staleZeroDraftCount = await tx.bill.count({
      where: {
        tenantId: tenant.id,
        status: 'DRAFT',
        grossTotal: { lte: 0 },
        createdAt: { lt: sevenDaysAgo },
      },
    });
    if (APPLY && staleZeroDraftCount > 0) {
      await tx.bill.updateMany({
        where: {
          tenantId: tenant.id,
          status: 'DRAFT',
          grossTotal: { lte: 0 },
          createdAt: { lt: sevenDaysAgo },
        },
        data: { status: 'CANCELLED' },
      });
    }
    rows.push({
      section: 'ISSUE 16 (Billing Drafts)',
      metric: 'Stale Rs.0 DRAFT Bills (>7d)',
      before: String(staleZeroDraftCount),
      after: '0',
      actions: staleZeroDraftCount,
    });

    // 5. N9: Ensure Radiologist role + QA Radiologist user exist in qahms
    const radRoleExisting = await tx.role.findFirst({
      where: { tenantId: tenant.id, name: 'Radiologist' },
      select: { id: true },
    });
    const radUserExisting = await tx.user.findFirst({
      where: { tenantId: tenant.id, email: 'radiologist.qahms@atriowings.in' },
      select: { id: true },
    });
    let radActions = 0;
    if (!radRoleExisting) radActions++;
    if (!radUserExisting) radActions++;
    if (APPLY && radActions > 0) {
      let radRoleId = radRoleExisting?.id;
      if (!radRoleId) {
        const permKeys = [
          'patients.read',
          'radiology.worklist.read',
          'radiology.report.create',
          'radiology.report.verify',
          'dashboard.view',
        ];
        const perms = await tx.permission.findMany({
          where: { key: { in: permKeys } },
          select: { id: true },
        });
        const createdRole = await tx.role.create({
          data: {
            tenantId: tenant.id,
            name: 'Radiologist',
            description: 'Consultant Radiologist — diagnostic reporting and verification sign-off',
            isSystem: true,
            permissions: {
              create: perms.map((p: any) => ({ permissionId: p.id })),
            },
          },
        });
        radRoleId = createdRole.id;
      }
      if (!radUserExisting && radRoleId) {
        const pwHash = await argon2.hash('QaRadiology@2026!', {
          type: argon2.argon2id,
          memoryCost: 2 ** 16,
          timeCost: 3,
        });
        const createdUser = await tx.user.create({
          data: {
            tenantId: tenant.id,
            email: 'radiologist.qahms@atriowings.in',
            passwordHash: pwHash,
            firstName: 'QA',
            lastName: 'Radiologist',
            isActive: true,
            roles: {
              create: [{ roleId: radRoleId }],
            },
          },
        });
        const mainBranch = tenant.hospitals?.[0]?.branches?.[0];
        if (mainBranch) {
          await tx.staff.create({
            data: {
              tenantId: tenant.id,
              userId: createdUser.id,
              branchId: mainBranch.id,
              designation: 'Consultant Radiologist',
              isActive: true,
            },
          });
        }
      }
    }
    rows.push({
      section: 'N9 (Radiologist)',
      metric: 'QA Radiologist Role & User',
      before: radUserExisting ? 'Present' : 'Missing',
      after: 'Present',
      actions: radActions,
    });

    const totalActions = rows.reduce((s, r) => s + r.actions, 0);
    if (APPLY && totalActions > 0) {
      await tx.auditLog.create({
        data: {
          tenantId: tenant.id,
          userId: actor.id,
          action: 'QAHMS_DATA_REPAIR_DEC22',
          entity: 'Tenant',
          entityId: tenant.id,
          after: { totalActions, rows },
        },
      });
    }

    return rows;
  };

  const rows = APPLY
    ? await prisma.$transaction((tx) => runLogic(tx), { timeout: 30000 })
    : await runLogic(prisma);

  console.table(rows);
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('[repair-qahms-dec22] ERROR:', err);
  process.exit(1);
});
