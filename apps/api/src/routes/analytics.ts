import { Router } from 'express';
import { z } from 'zod';
import { authenticateToken, requireModule, requirePermission } from '../middleware/auth';
import { prisma } from '@enterprise-hms/database';
import { roundMoney } from '../utils/money';

const router = Router();

// Module gating: requireModule('analytics') and auth
router.use(authenticateToken);
router.use(requireModule('analytics'));

// GET /api/v1/analytics/kpis
router.get('/kpis', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;

    const totalBeds = await prisma.bed.count({ where: { ward: { tenantId } } });
    const occupiedBeds = await prisma.bed.count({
      where: { status: 'OCCUPIED', ward: { tenantId } },
    });
    const occupancyRate = totalBeds > 0 ? Number(((occupiedBeds / totalBeds) * 100).toFixed(1)) : 0;

    const activeAdmissions = await req.prismaTenant.admission.count({
      where: { status: 'ADMITTED' },
    });

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const [
      todayEncounters,
      opdVisits,
      emergencyVisits,
      pharmacyDispenses,
      activePersonnel,
      hospitalBranches,
      clinicalUnits,
      activeRoles,
    ] = await Promise.all([
      req.prismaTenant.encounter.count({ where: { createdAt: { gte: today } } }),
      req.prismaTenant.encounter.count({ where: { type: 'OPD', createdAt: { gte: today } } }),
      req.prismaTenant.encounter.count({ where: { type: 'EMERGENCY', createdAt: { gte: today } } }),
      req.prismaTenant.pharmacyDispensing.count({ where: { createdAt: { gte: today } } }),
      req.prismaTenant.staff.count({ where: { isActive: true, branch: { hospital: { tenantId } } } }),
      req.prismaTenant.branch.count({ where: { hospital: { tenantId }, isActive: true } }),
      req.prismaTenant.department.count({ where: { branch: { hospital: { tenantId } }, isActive: true } }),
      req.prismaTenant.role.count(),
    ]);

    // Financial KPIs (exclude cancelled bills)
    const activeBills = await req.prismaTenant.bill.findMany({
      where: { tenantId, status: { not: 'CANCELLED' } },
      select: { grossTotal: true, paidAmount: true },
    });

    const totalBilled = roundMoney(activeBills.reduce((s: number, b: any) => s + (b.grossTotal || 0), 0));
    const totalCollected = roundMoney(activeBills.reduce((s: number, b: any) => s + (b.paidAmount || 0), 0));
    const outstandingAr = roundMoney(
      activeBills.reduce((s: number, b: any) => s + Math.max(0, (b.grossTotal || 0) - (b.paidAmount || 0)), 0)
    );

    // Clinical Quality: ALOS calculation from real discharge rows
    const discharged = await req.prismaTenant.admission.findMany({
      where: { status: 'DISCHARGED', actualDischargeDate: { not: null } },
      take: 100,
      select: { admissionDate: true, actualDischargeDate: true },
    });

    let alosDays = 0;
    if (discharged.length > 0) {
      const totalStayDays = discharged.reduce((sum: number, adm: any) => {
        const days = Math.max(1, (new Date(adm.actualDischargeDate!).getTime() - new Date(adm.admissionDate).getTime()) / (1000 * 60 * 60 * 24));
        return sum + days;
      }, 0);
      alosDays = Number((totalStayDays / discharged.length).toFixed(1));
    }

    const totalAdmissionsCount = await req.prismaTenant.admission.count();
    const expiredCount = await req.prismaTenant.admission.count({
      where: {
        dischargeSummary: {
          dischargeCondition: 'EXPIRED',
        },
      },
    });
    const mortalityRatePercent = totalAdmissionsCount > 0 ? Number(((expiredCount / totalAdmissionsCount) * 100).toFixed(1)) : 0;

    const completedOrders = await req.prismaTenant.investigationOrder.findMany({
      where: { status: { in: ['COMPLETED', 'RESULT_AVAILABLE'] } },
      take: 50,
      select: { createdAt: true, updatedAt: true },
    });
    let diagnosticsTatMinutes = 0;
    if (completedOrders.length > 0) {
      const totalTat = completedOrders.reduce((acc: number, o: any) => {
        return acc + Math.max(0, (new Date(o.updatedAt).getTime() - new Date(o.createdAt).getTime()) / 60000);
      }, 0);
      diagnosticsTatMinutes = Math.round(totalTat / completedOrders.length);
    }

    res.json({
      success: true,
      data: {
        clinical: {
          activeCensus: activeAdmissions,
          totalBeds,
          occupiedBeds,
          occupancyRatePercent: occupancyRate,
          averageLengthOfStayDays: alosDays,
          todayEncounters,
          todayEmergencyVisits: emergencyVisits,
          mortalityRatePercent,
          infectionRatePercent: 0,
          diagnosticsTatMinutes,
        },
        operational: {
          activePersonnel,
          hospitalBranches,
          clinicalUnits,
          activeRoles,
          opdVisits,
          bedOccupancyRate: occupancyRate,
          pharmacyDispenses,
          diagnosticsTat: diagnosticsTatMinutes > 0 ? `${diagnosticsTatMinutes}m` : '0m',
        },
        financial: {
          totalBilled,
          totalCollected,
          outstandingAr,
          collectionRatioPercent: totalBilled > 0 ? Number(((totalCollected / totalBilled) * 100).toFixed(1)) : 0,
        },
      },
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/analytics/dashboard (Full dashboard dataset with real DB queries)
router.get('/dashboard', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const [
      activePersonnel,
      hospitalBranches,
      clinicalUnits,
      activeRoles,
      opdIntake,
      totalBeds,
      occupiedBeds,
      dispensesToday,
      activeAdmissions,
      recentAuditRaw,
      todayEncounters,
    ] = await Promise.all([
      req.prismaTenant.staff.count({ where: { isActive: true, branch: { hospital: { tenantId } } } }),
      req.prismaTenant.branch.count({ where: { hospital: { tenantId }, isActive: true } }),
      req.prismaTenant.department.count({ where: { branch: { hospital: { tenantId } }, isActive: true } }),
      req.prismaTenant.role.count(),
      req.prismaTenant.encounter.count({ where: { type: 'OPD', createdAt: { gte: today } } }),
      prisma.bed.count({ where: { ward: { tenantId } } }),
      prisma.bed.count({ where: { status: 'OCCUPIED', ward: { tenantId } } }),
      req.prismaTenant.pharmacyDispensing.count({ where: { createdAt: { gte: today } } }),
      req.prismaTenant.admission.count({ where: { status: 'ADMITTED' } }),
      req.prismaTenant.auditLog.findMany({
        take: 10,
        orderBy: { createdAt: 'desc' },
        select: { id: true, action: true, entity: true, entityId: true, createdAt: true },
      }),
      req.prismaTenant.encounter.findMany({
        where: { createdAt: { gte: today } },
        select: { createdAt: true },
      }),
    ]);

    const bedOccupancy = totalBeds > 0 ? Number(((occupiedBeds / totalBeds) * 100).toFixed(1)) : 0;

    const hourlyCounts = new Array(12).fill(0);
    todayEncounters.forEach((enc: any) => {
      const hour = new Date(enc.createdAt).getHours();
      if (hour >= 8 && hour <= 19) {
        hourlyCounts[hour - 8]++;
      }
    });

    const totalClinicHoursVisits = hourlyCounts.reduce((a, b) => a + b, 0);
    const averageVisitsPerHour = Math.round(totalClinicHoursVisits / 12);

    const maxHourly = Math.max(...hourlyCounts, 1);
    const hourlyPercentages = hourlyCounts.map((c) => Math.round((c / maxHourly) * 100));

    const queueEntries = await req.prismaTenant.queue.findMany({
      where: { queueDate: today, status: 'COMPLETED' },
      select: { checkInTime: true, consultEndTime: true },
    });

    let onTimePercent = 0;
    if (queueEntries.length > 0) {
      const onTimeCount = queueEntries.filter((q: any) => {
        const endTime = q.consultEndTime ? new Date(q.consultEndTime).getTime() : new Date().getTime();
        const startTime = q.checkInTime ? new Date(q.checkInTime).getTime() : endTime;
        const durationMin = (endTime - startTime) / 60000;
        return durationMin <= 30;
      }).length;
      onTimePercent = Number(((onTimeCount / queueEntries.length) * 100).toFixed(1));
    }

    const completedOrders = await req.prismaTenant.investigationOrder.findMany({
      where: { status: { in: ['COMPLETED', 'RESULT_AVAILABLE'] } },
      take: 20,
      select: { createdAt: true, updatedAt: true },
    });
    let tatMinutes = 0;
    if (completedOrders.length > 0) {
      const totalTat = completedOrders.reduce((acc: number, o: any) => {
        return acc + Math.max(0, (new Date(o.updatedAt).getTime() - new Date(o.createdAt).getTime()) / 60000);
      }, 0);
      tatMinutes = Math.round(totalTat / completedOrders.length);
    }

    res.json({
      success: true,
      data: {
        stats: {
          opdIntakeToday: opdIntake,
          pharmacyDispensesToday: dispensesToday,
          activeAdmissions,
          bedOccupancyRate: bedOccupancy,
        },
        metrics: {
          activePersonnel,
          hospitalBranches,
          clinicalUnits,
          activeRoles,
          opdIntake,
          bedOccupancy,
          diagnosticsTat: tatMinutes > 0 ? `${tatMinutes}m` : '0m',
          dispensesToday,
        },
        onTimePercent,
        averageVisitsPerHour,
        hourlyDistribution: hourlyPercentages,
        recentAudit: recentAuditRaw.map((a: any) => ({
          id: a.id,
          action: a.action,
          entity: a.entity,
          entityId: a.entityId,
          createdAt: a.createdAt.toISOString(),
        })),
      },
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/analytics/mis-pack
router.get('/mis-pack', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;

    const departments = await req.prismaTenant.department.findMany({
      where: { branch: { hospital: { tenantId } } },
      take: 10,
      select: { id: true, name: true, code: true },
    });

    const deptBreakdown = await Promise.all(
      departments.map(async (d: any) => {
        const count = await req.prismaTenant.encounter.count({
          where: { departmentId: d.id },
        });
        const revSum = await req.prismaTenant.billItem.aggregate({
          where: {
            bill: {
              tenantId,
              status: { not: 'CANCELLED' },
              encounter: { departmentId: d.id },
            },
          },
          _sum: { lineTotal: true },
        });
        return {
          department: d.name,
          patientCount: count,
          revenue: roundMoney(Number(revSum._sum.lineTotal || 0)),
        };
      })
    );

    const topMedsRaw = await req.prismaTenant.prescriptionItem.groupBy({
      by: ['medicationName'],
      where: { prescription: { tenantId } },
      _count: { id: true },
      orderBy: { _count: { id: 'desc' } },
      take: 5,
    });
    const topMedications = topMedsRaw.map((m: any) => ({
      name: m.medicationName,
      category: 'Prescription',
      count: m._count.id,
    }));

    const topLabRaw = await req.prismaTenant.investigationOrderItem.groupBy({
      by: ['testName', 'testCode'],
      where: { category: 'LABORATORY', order: { tenantId } },
      _count: { id: true },
      orderBy: { _count: { id: 'desc' } },
      take: 5,
    });
    const topLabTests = topLabRaw.map((l: any) => ({
      name: l.testName,
      code: l.testCode || l.testName.substring(0, 4).toUpperCase(),
      count: l._count.id,
    }));

    const queuesDone = await req.prismaTenant.queue.findMany({
      where: { status: { in: ['CALLED', 'IN_CONSULTATION', 'COMPLETED'] } },
      take: 50,
      select: { checkInTime: true, calledTime: true, consultStartTime: true },
    });
    let averageOpdWaitMinutes = 0;
    if (queuesDone.length > 0) {
      const waitSum = queuesDone.reduce((acc: number, q: any) => {
        const called = q.calledTime || q.consultStartTime;
        const wait = called ? (new Date(called).getTime() - new Date(q.checkInTime).getTime()) / 60000 : 0;
        return acc + Math.max(0, wait);
      }, 0);
      averageOpdWaitMinutes = Math.round(waitSum / queuesDone.length);
    }

    const bedTurns = await req.prismaTenant.bedAllocation.findMany({
      where: { endTime: { not: null } },
      take: 50,
      select: { startTime: true, endTime: true },
    });
    let bedTurnaroundMinutes = 0;
    if (bedTurns.length > 0) {
      const turnSum = bedTurns.reduce(
        (acc: number, b: any) => acc + Math.max(0, (new Date(b.endTime!).getTime() - new Date(b.startTime).getTime()) / 60000),
        0
      );
      bedTurnaroundMinutes = Math.round(turnSum / bedTurns.length);
    }

    const dispensings = await req.prismaTenant.pharmacyDispensing.findMany({
      where: { tenantId, prescriptionId: { not: null } },
      take: 50,
      include: { prescription: { select: { createdAt: true } } },
    });
    let pharmacyDispenseMinutes = 0;
    if (dispensings.length > 0) {
      const dispTatSum = dispensings.reduce((acc: number, d: any) => {
        if (!d.prescription?.createdAt) return acc;
        return acc + Math.max(0, (new Date(d.createdAt).getTime() - new Date(d.prescription.createdAt).getTime()) / 60000);
      }, 0);
      pharmacyDispenseMinutes = Math.round(dispTatSum / dispensings.length);
    }

    res.json({
      success: true,
      data: {
        reportPeriod: new Date().toISOString().substring(0, 7),
        generatedAt: new Date().toISOString(),
        departments: deptBreakdown,
        topMedications,
        topLabTests,
        hospitalTurnaround: {
          averageOpdWaitMinutes,
          averageErTriageMinutes: 0,
          bedTurnaroundMinutes,
          pharmacyDispenseMinutes,
        },
      },
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/analytics/trends (Real time-series aggregates from database)
router.get('/trends', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const days = Math.min(90, Math.max(1, parseInt((req.query.days as string) || '7', 10) || 7));
    const trendData: any[] = [];
    const now = new Date();

    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(d.getDate() - i);
      const startOfDay = new Date(d);
      startOfDay.setHours(0, 0, 0, 0);
      const endOfDay = new Date(d);
      endOfDay.setHours(23, 59, 59, 999);
      const dateStr = startOfDay.toISOString().split('T')[0];

      const [opdVisits, erAdmissions, inpatientAdmissions, billSum] = await Promise.all([
        req.prismaTenant.encounter.count({
          where: { type: 'OPD', createdAt: { gte: startOfDay, lte: endOfDay } },
        }),
        req.prismaTenant.encounter.count({
          where: { type: 'EMERGENCY', createdAt: { gte: startOfDay, lte: endOfDay } },
        }),
        req.prismaTenant.admission.count({
          where: { createdAt: { gte: startOfDay, lte: endOfDay } },
        }),
        req.prismaTenant.bill.aggregate({
          where: { tenantId, status: { not: 'CANCELLED' }, createdAt: { gte: startOfDay, lte: endOfDay } },
          _sum: { grossTotal: true },
        }),
      ]);

      trendData.push({
        date: dateStr,
        opdVisits,
        erAdmissions,
        inpatientAdmissions,
        revenue: roundMoney(Number(billSum._sum.grossTotal || 0)),
      });
    }

    res.json({ success: true, data: trendData });
  } catch (err) {
    next(err);
  }
});

// =========================================================================
// OPERATIONAL, BILLING, INVENTORY & PHARMACY REPORTS
// =========================================================================

// GET /api/v1/analytics/reports/billing-summary
router.get('/reports/billing-summary', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { from, to } = req.query;
    const dateFilter: any = {};
    if (from) dateFilter.gte = new Date(String(from));
    if (to) dateFilter.lte = new Date(String(to));
    const hasDate = Object.keys(dateFilter).length > 0;

    const [bills, payments, refunds] = await Promise.all([
      req.prismaTenant.bill.findMany({
        where: { tenantId, ...(hasDate ? { billDate: dateFilter } : {}) },
        select: { billType: true, status: true, grossTotal: true, paidAmount: true },
      }),
      req.prismaTenant.payment.findMany({
        where: {
          tenantId,
          status: { in: ['SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED'] },
          ...(hasDate ? { paymentDate: dateFilter } : {}),
        },
        select: { paymentMethod: true, paymentType: true, amount: true },
      }),
      req.prismaTenant.refund.findMany({
        where: { tenantId, status: 'COMPLETED', ...(hasDate ? { createdAt: dateFilter } : {}) },
        select: { amount: true, refundMethod: true },
      }),
    ]);

    const activeBills = bills.filter((b: any) => b.status !== 'CANCELLED');
    const byBillType: Record<string, { count: number; billed: number; collected: number; outstanding: number }> = {};
    const statusCounts: Record<string, number> = {};

    for (const b of bills) {
      statusCounts[b.status] = (statusCounts[b.status] || 0) + 1;
      if (b.status === 'CANCELLED') continue;
      if (!byBillType[b.billType]) {
        byBillType[b.billType] = { count: 0, billed: 0, collected: 0, outstanding: 0 };
      }
      const out = Math.max(0, roundMoney((b.grossTotal || 0) - (b.paidAmount || 0)));
      byBillType[b.billType].count += 1;
      byBillType[b.billType].billed = roundMoney(byBillType[b.billType].billed + (b.grossTotal || 0));
      byBillType[b.billType].collected = roundMoney(byBillType[b.billType].collected + (b.paidAmount || 0));
      byBillType[b.billType].outstanding = roundMoney(byBillType[b.billType].outstanding + out);
    }

    const byPaymentMethod: Record<string, number> = {};
    let totalCollected = 0;
    for (const p of payments) {
      if (p.paymentType === 'ADVANCE') continue;
      totalCollected = roundMoney(totalCollected + (p.amount || 0));
      byPaymentMethod[p.paymentMethod] = roundMoney((byPaymentMethod[p.paymentMethod] || 0) + (p.amount || 0));
    }

    const totalRefunded = roundMoney(refunds.reduce((s: number, r: any) => s + (r.amount || 0), 0));
    const totalBilled = roundMoney(activeBills.reduce((s: number, b: any) => s + (b.grossTotal || 0), 0));
    const totalOutstanding = roundMoney(
      activeBills.reduce((s: number, b: any) => s + Math.max(0, (b.grossTotal || 0) - (b.paidAmount || 0)), 0)
    );

    res.json({
      success: true,
      data: {
        totalBills: activeBills.length,
        cancelledBills: statusCounts['CANCELLED'] || 0,
        totalBilled,
        totalCollected,
        totalRefunded,
        netCollections: roundMoney(totalCollected - totalRefunded),
        totalOutstanding,
        statusCounts,
        byBillType,
        byPaymentMethod,
      },
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/analytics/reports/inventory-summary
router.get('/reports/inventory-summary', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const now = new Date();
    const ninetyDays = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000);

    const [products, batches, ledgers] = await Promise.all([
      req.prismaTenant.product.findMany({
        where: { tenantId, isActive: true },
        include: { batches: { where: { availableQty: { gt: 0 } } } },
      }),
      req.prismaTenant.inventoryBatch.findMany({
        where: { tenantId, availableQty: { gt: 0 } },
        include: { product: { select: { name: true, code: true } }, location: { select: { name: true } } },
      }),
      req.prismaTenant.inventoryLedger.findMany({
        where: { tenantId },
        select: { transactionType: true, quantity: true },
        orderBy: { createdAt: 'desc' },
        take: 500,
      }),
    ]);

    let totalUnits = 0;
    let totalCostValue = 0;
    let totalSellingValue = 0;
    let expiredCount = 0;
    let nearExpiryCount = 0;

    for (const b of batches) {
      totalUnits += b.availableQty;
      totalCostValue = roundMoney(totalCostValue + b.availableQty * (b.purchaseRate || 0));
      totalSellingValue = roundMoney(totalSellingValue + b.availableQty * (b.sellingRate || 0));
      const exp = new Date(b.expiryDate);
      if (exp <= now) expiredCount++;
      else if (exp <= ninetyDays) nearExpiryCount++;
    }

    const lowStockCount = products.filter((p: any) => {
      const qty = p.batches.reduce((s: number, b: any) => s + b.availableQty, 0);
      return qty <= p.reorderLevel;
    }).length;

    const movementsByType: Record<string, { count: number; netQuantity: number }> = {};
    for (const l of ledgers) {
      if (!movementsByType[l.transactionType]) {
        movementsByType[l.transactionType] = { count: 0, netQuantity: 0 };
      }
      movementsByType[l.transactionType].count += 1;
      movementsByType[l.transactionType].netQuantity += l.quantity;
    }

    res.json({
      success: true,
      data: {
        totalSkus: products.length,
        activeBatches: batches.length,
        totalUnits,
        totalCostValue,
        totalSellingValue,
        lowStockCount,
        expiredCount,
        nearExpiryCount,
        movementsByType,
      },
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/analytics/reports/pharmacy-summary
router.get('/reports/pharmacy-summary', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const dispensings = await req.prismaTenant.pharmacyDispensing.findMany({
      where: { tenantId },
      include: {
        items: { include: { product: { select: { name: true, code: true, requiresPrescription: true } } } },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });

    let totalValue = 0;
    let completedCount = 0;
    let returnedCount = 0;
    let controlledCount = 0;
    const productStats: Record<string, { name: string; code: string; units: number; revenue: number }> = {};

    for (const d of dispensings) {
      if (d.status === 'COMPLETED') completedCount++;
      else if (d.status === 'RETURNED' || d.status === 'PARTIAL') returnedCount++;
      totalValue = roundMoney(totalValue + (d.totalAmount || 0));

      let hasControlled = false;
      for (const it of d.items || []) {
        if (it.product?.requiresPrescription) hasControlled = true;
        const pid = it.productId;
        if (!productStats[pid]) {
          productStats[pid] = {
            name: it.product?.name || 'Product',
            code: it.product?.code || '',
            units: 0,
            revenue: 0,
          };
        }
        productStats[pid].units += it.quantity || 0;
        productStats[pid].revenue = roundMoney(productStats[pid].revenue + (it.totalPrice || 0));
      }
      if (hasControlled) controlledCount++;
    }

    const topDispensed = Object.values(productStats)
      .sort((a, b) => b.units - a.units)
      .slice(0, 10);

    res.json({
      success: true,
      data: {
        totalDispensings: dispensings.length,
        completedCount,
        returnedOrPartialCount: returnedCount,
        controlledSubstanceDispensings: controlledCount,
        totalDispensedValue: totalValue,
        topDispensed,
      },
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/analytics/reports/diagnostics-summary
router.get('/reports/diagnostics-summary', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const [labItems, samples, criticalPending, studies] = await Promise.all([
      req.prismaTenant.investigationOrderItem.findMany({
        where: { category: 'LABORATORY', order: { tenantId } },
        select: { status: true },
      }),
      req.prismaTenant.labSample.findMany({
        where: { tenantId },
        select: { status: true },
      }),
      req.prismaTenant.criticalResult.count({
        where: { tenantId, status: 'PENDING' },
      }),
      req.prismaTenant.radiologyStudy.findMany({
        where: { tenantId },
        select: { modality: true, status: true },
      }),
    ]);

    const labByStatus: Record<string, number> = {};
    for (const s of samples) labByStatus[s.status] = (labByStatus[s.status] || 0) + 1;

    const radByModality: Record<string, number> = {};
    const radByStatus: Record<string, number> = {};
    for (const st of studies) {
      radByModality[st.modality] = (radByModality[st.modality] || 0) + 1;
      radByStatus[st.status] = (radByStatus[st.status] || 0) + 1;
    }

    res.json({
      success: true,
      data: {
        laboratory: {
          totalOrderedTests: labItems.length,
          totalSamples: samples.length,
          verifiedReports: labByStatus['VERIFIED'] || 0,
          pendingCriticalAlerts: criticalPending,
          byStatus: labByStatus,
        },
        radiology: {
          totalStudies: studies.length,
          verifiedStudies: radByStatus['VERIFIED'] || 0,
          byModality: radByModality,
          byStatus: radByStatus,
        },
      },
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/analytics/export
router.post('/export', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const ExportSchema = z.object({
      reportType: z.enum([
        'MIS_PACK',
        'CENSUS_REPORT',
        'FINANCIAL_SUMMARY',
        'CLINICAL_QUALITY',
        'INVENTORY_SUMMARY',
        'PHARMACY_SUMMARY',
      ]),
      format: z.enum(['json', 'csv']).default('json'),
      async: z.boolean().default(false),
    });

    const { reportType, format, async: isAsync } = ExportSchema.parse(req.body);
    const tenantId = req.tenantId!;

    if (isAsync) {
      const { workerQueue } = await import('../services/worker');
      const job = await workerQueue.enqueue('report_generation', tenantId, {
        reportType,
        format,
        requestedBy: req.user!.userId,
      });

      return res.status(202).json({
        success: true,
        message: 'Report generation queued in background worker',
        data: job,
      });
    }

    const [census, totalBeds, occupied, billAgg, totalUnits] = await Promise.all([
      req.prismaTenant.admission.count({ where: { status: 'ADMITTED' } }),
      prisma.bed.count({ where: { ward: { tenantId } } }),
      prisma.bed.count({ where: { status: 'OCCUPIED', ward: { tenantId } } }),
      req.prismaTenant.bill.aggregate({
        where: { tenantId, status: { not: 'CANCELLED' } },
        _sum: { grossTotal: true, paidAmount: true },
      }),
      req.prismaTenant.inventoryBatch.aggregate({
        where: { tenantId, availableQty: { gt: 0 } },
        _sum: { availableQty: true },
      }),
    ]);

    const occupancyRateStr = totalBeds > 0 ? `${((occupied / totalBeds) * 100).toFixed(1)}%` : '0%';
    const totalRev = roundMoney(Number(billAgg._sum.grossTotal || 0));
    const totalCollected = roundMoney(Number(billAgg._sum.paidAmount || 0));
    const stockUnits = Number(totalUnits._sum.availableQty || 0);
    const nowIso = new Date().toISOString();

    if (format === 'csv') {
      const csv = [
        'Metric,Value,Date',
        `ReportType,${reportType},${nowIso}`,
        `TotalAdmissions,${census},${nowIso}`,
        `BedOccupancyRate,${occupancyRateStr},${nowIso}`,
        `TotalBilledINR,${totalRev.toFixed(2)},${nowIso}`,
        `TotalCollectedINR,${totalCollected.toFixed(2)},${nowIso}`,
        `InventoryStockUnits,${stockUnits},${nowIso}`,
      ].join('\n');
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="${reportType.toLowerCase()}-${Date.now()}.csv"`);
      return res.send(csv);
    }

    res.json({
      success: true,
      data: {
        reportType,
        format,
        timestamp: nowIso,
        exportedBy: req.user!.email,
        summary: {
          census,
          occupancyRate: occupancyRateStr,
          revenue: totalRev,
          collected: totalCollected,
          inventoryStockUnits: stockUnits,
        },
      },
    });
  } catch (err) {
    next(err);
  }
});

export default router;
