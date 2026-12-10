import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '@enterprise-hms/database';
import { authenticateToken, requireModule, requirePermission, requireAnyPermission } from '../middleware/auth';
import { entitlementService } from '../services/entitlementService';
import { roundMoney } from '../utils/money';
import { AppError } from '../utils/errors';
import {
  parseAnalyticsFilter,
  getCachedAnalytics,
  setCachedAnalytics,
  getExecutiveOverview,
  getFinancialAnalytics,
  getPatientAnalytics,
  getOpdAnalytics,
  getIpdAnalytics,
  getClinicalQualityAnalytics,
  getDiagnosticsDetailedAnalytics,
  getSpecializedDepartmentsAnalytics,
  getInventoryProcurementAnalytics,
  getHrAssetsAnalytics,
  getPredictiveForecasts,
} from '../services/analyticsService';
import {
  REPORT_FIELD_REGISTRY,
  ReportCategory,
  validateReportFields,
  executeCustomReport,
} from '../services/reportBuilderService';
import {
  ExportDataset,
  generateCsvBuffer,
  generateXlsxBuffer,
  generatePdfBuffer,
} from '../services/reportExportService';
import {
  computeNextRunAt,
  validateAuthorizedRecipients,
  executeScheduledReportNow,
} from '../services/scheduledReportService';

const router = Router();

// Auth applies to all analytics routes; /dashboard is foundation-level (module-gated internally)
router.use(authenticateToken);

// GET /api/v1/analytics/dashboard (Live DB-backed Hospital Admin operational dashboard)
router.get(
  '/dashboard',
  requireAnyPermission([
    'analytics.view',
    'settings.update',
    'patients.read',
    'opd.consultation.read',
    'billing.bills.read',
  ]),
  async (req, res, next) => {
    try {
      const tenantId = req.tenantId!;
      const enabledModules = await entitlementService.getTenantModules(tenantId);
      const hasMod = (m: string) => enabledModules.includes(m);

      // Parse & validate branchId ("all" or specific branch owned by tenant)
      const rawBranchId = (req.query.branchId as string | undefined)?.trim();
      let scopedBranchId: string | undefined =
        rawBranchId && rawBranchId.toLowerCase() !== 'all' ? rawBranchId : req.branchId;
      if (rawBranchId && rawBranchId.toLowerCase() === 'all') {
        scopedBranchId = undefined;
      } else if (scopedBranchId) {
        const b = await prisma.branch.findFirst({
          where: { id: scopedBranchId, hospital: { tenantId } },
          select: { id: true },
        });
        if (!b) {
          return next(AppError.forbidden('Invalid branchId for this organization'));
        }
      }

      const rawDeptId = (req.query.departmentId as string | undefined)?.trim();
      let scopedDeptId: string | undefined;
      if (rawDeptId && rawDeptId.toLowerCase() !== 'all') {
        const d = await prisma.department.findFirst({
          where: { id: rawDeptId, branch: { hospital: { tenantId } } },
          select: { id: true },
        });
        if (!d) {
          return next(AppError.forbidden('Invalid departmentId for this organization'));
        }
        scopedDeptId = d.id;
      }

      // Determine hospital timezone (default Asia/Kolkata) & date range
      const tzSetting = await prisma.systemSetting
        .findFirst({ where: { tenantId, key: 'hospital_timezone' }, select: { value: true } })
        .catch(() => null);
      const timeZone = tzSetting?.value || 'Asia/Kolkata';

      const now = new Date();
      const localDateStr = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(now);
      const todayStart = new Date(`${localDateStr}T00:00:00.000+05:30`);
      const filter = parseAnalyticsFilter(req.query as Record<string, unknown>);
      const rangeStart = filter.from || todayStart;
      const rangeEnd = filter.to || now;
      const dateRange = { gte: rangeStart, lte: rangeEnd };

      const [
        hospital,
        totalBranches,
        hospitalBranches,
        totalDepartments,
        clinicalUnits,
        totalStaff,
        activePersonnel,
        totalUsers,
        activeUsers,
        activeRoles,
        recentAuditRaw,
      ] = await Promise.all([
        prisma.hospital.findFirst({
          where: { tenantId },
          select: { id: true, name: true, isActive: true, verificationStatus: true },
          orderBy: { createdAt: 'asc' },
        }),
        prisma.branch.count({ where: { hospital: { tenantId } } }),
        prisma.branch.count({ where: { hospital: { tenantId }, isActive: true } }),
        prisma.department.count({
          where: {
            branch: { hospital: { tenantId } },
            ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
          },
        }),
        prisma.department.count({
          where: {
            branch: { hospital: { tenantId } },
            isActive: true,
            ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
          },
        }),
        prisma.staff.count({
          where: {
            branch: { hospital: { tenantId } },
            ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
            ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
          },
        }),
        prisma.staff.count({
          where: {
            isActive: true,
            branch: { hospital: { tenantId } },
            ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
            ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
          },
        }),
        prisma.user.count({ where: { tenantId } }),
        prisma.user.count({ where: { tenantId, isActive: true } }),
        req.prismaTenant.role.count({ where: { tenantId } }),
        prisma.auditLog.findMany({
          where: { tenantId },
          take: 10,
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            userId: true,
            action: true,
            entity: true,
            entityId: true,
            createdAt: true,
          },
        }),
      ]);

      // Patient & Scheduling overview
      const [
        totalPatients,
        newPatientsPeriod,
        todayRegistrations,
        appointmentsPeriod,
        appointmentsToday,
        completedAppointments,
        cancelledAppointments,
      ] = await Promise.all([
        hasMod('patients') ? prisma.patient.count({ where: { tenantId } }) : Promise.resolve(0),
        hasMod('patients')
          ? prisma.patient.count({ where: { tenantId, createdAt: dateRange } })
          : Promise.resolve(0),
        hasMod('patients')
          ? prisma.patient.count({ where: { tenantId, createdAt: { gte: todayStart } } })
          : Promise.resolve(0),
        hasMod('scheduling')
          ? prisma.appointment.count({
              where: {
                tenantId,
                appointmentDate: dateRange,
                ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
                ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
              },
            })
          : Promise.resolve(0),
        hasMod('scheduling')
          ? prisma.appointment.count({
              where: {
                tenantId,
                appointmentDate: { gte: todayStart },
                ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
                ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
              },
            })
          : Promise.resolve(0),
        hasMod('scheduling')
          ? prisma.appointment.count({
              where: {
                tenantId,
                appointmentDate: dateRange,
                status: 'COMPLETED',
                ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
                ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
              },
            })
          : Promise.resolve(0),
        hasMod('scheduling')
          ? prisma.appointment.count({
              where: {
                tenantId,
                appointmentDate: dateRange,
                status: 'CANCELLED',
                ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
                ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
              },
            })
          : Promise.resolve(0),
      ]);

      // Clinical operations (strictly module-gated)
      const [
        opdIntake,
        totalBeds,
        occupiedBeds,
        activeAdmissions,
        dischargesPeriod,
        erVisits,
        pendingLabSamples,
        criticalLabAlerts,
        pendingRadiologyStudies,
        dispensesToday,
        todayEncounters,
        queueEntries,
        completedOrders,
      ] = await Promise.all([
        hasMod('opd')
          ? prisma.encounter.count({
              where: {
                tenantId,
                type: 'OPD',
                createdAt: dateRange,
                ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
              },
            })
          : Promise.resolve(0),
        hasMod('ipd')
          ? prisma.bed.count({
              where: { ward: { tenantId, ...(scopedBranchId ? { branchId: scopedBranchId } : {}) } },
            })
          : Promise.resolve(0),
        hasMod('ipd')
          ? prisma.bed.count({
              where: {
                status: 'OCCUPIED',
                ward: { tenantId, ...(scopedBranchId ? { branchId: scopedBranchId } : {}) },
              },
            })
          : Promise.resolve(0),
        hasMod('ipd')
          ? prisma.admission.count({
              where: {
                tenantId,
                status: 'ADMITTED',
                ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
                ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
              },
            })
          : Promise.resolve(0),
        hasMod('ipd')
          ? prisma.admission.count({
              where: {
                tenantId,
                status: 'DISCHARGED',
                actualDischargeDate: dateRange,
                ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
              },
            })
          : Promise.resolve(0),
        hasMod('emergency')
          ? prisma.encounter.count({ where: { tenantId, type: 'EMERGENCY', createdAt: dateRange } }).catch(() => 0)
          : Promise.resolve(0),
        hasMod('laboratory')
          ? prisma.labSample.count({
              where: { tenantId, status: { in: ['COLLECTED', 'RECEIVED', 'PROCESSING'] } },
            })
          : Promise.resolve(0),
        hasMod('laboratory')
          ? prisma.labResult.count({
              where: {
                sample: { tenantId },
                flag: { in: ['CRITICAL_LOW', 'CRITICAL_HIGH'] },
              },
            }).catch(() => 0)
          : Promise.resolve(0),
        hasMod('radiology')
          ? prisma.radiologyStudy.count({
              where: { tenantId, status: { in: ['SCHEDULED', 'IN_PROGRESS', 'COMPLETED'] } },
            })
          : Promise.resolve(null),
        hasMod('pharmacy')
          ? prisma.pharmacyDispensing.count({ where: { tenantId, createdAt: dateRange } })
          : Promise.resolve(0),
        hasMod('opd') || hasMod('scheduling')
          ? prisma.encounter.findMany({
              where: { tenantId, createdAt: dateRange },
              select: { createdAt: true },
            })
          : Promise.resolve([]),
        hasMod('scheduling')
          ? prisma.queue.findMany({
              where: { tenantId, queueDate: { gte: todayStart }, status: 'COMPLETED' },
              select: { checkInTime: true, consultEndTime: true },
            })
          : Promise.resolve([]),
        hasMod('laboratory') || hasMod('radiology')
          ? prisma.investigationOrder.findMany({
              where: { tenantId, status: { in: ['COMPLETED', 'RESULT_AVAILABLE'] } },
              take: 50,
              select: { createdAt: true, updatedAt: true },
            })
          : Promise.resolve([]),
      ]);

      // Financial overview (only if billing enabled)
      let financialOverview: any = null;
      if (hasMod('billing')) {
        const [billAgg, todayBillAgg, paymentAgg, pendingBillsCount, refundCount, claimsCount] =
          await Promise.all([
            prisma.bill.aggregate({
              where: {
                tenantId,
                status: { not: 'CANCELLED' },
                billDate: dateRange,
                ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
              },
              _sum: { grossTotal: true, paidAmount: true, outstandingAmount: true },
            }),
            prisma.bill.aggregate({
              where: {
                tenantId,
                status: { not: 'CANCELLED' },
                billDate: { gte: todayStart },
                ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
              },
              _sum: { grossTotal: true },
            }),
            prisma.payment.aggregate({
              where: { tenantId, paymentDate: dateRange, status: 'SUCCESS' },
              _sum: { amount: true },
            }),
            prisma.bill.count({
              where: {
                tenantId,
                status: { in: ['DRAFT', 'INVOICED', 'FINALIZED', 'PARTIALLY_PAID'] },
                outstandingAmount: { gt: 0 },
              },
            }),
            prisma.refund.count({ where: { tenantId, createdAt: dateRange } }).catch(() => 0),
            hasMod('insurance')
              ? prisma.claim.count({ where: { tenantId, status: { in: ['SUBMITTED', 'UNDER_REVIEW'] } } }).catch(() => 0)
              : Promise.resolve(0),
          ]);
        financialOverview = {
          todayBilling: roundMoney(Number(todayBillAgg._sum.grossTotal || 0)),
          periodBilling: roundMoney(Number(billAgg._sum.grossTotal || 0)),
          collections: roundMoney(Number(paymentAgg._sum.amount || 0)),
          outstanding: roundMoney(Number(billAgg._sum.outstandingAmount || 0)),
          pendingBillsCount,
          refundCount,
          pendingClaimsCount: claimsCount,
        };
      }

      // Pharmacy & Inventory overview
      let inventoryOverview: any = null;
      if (hasMod('inventory') || hasMod('pharmacy')) {
        const in30Days = new Date(now.getTime() + 30 * 86400_000);
        const [allBatches, pendingPOs, pendingPRs] = await Promise.all([
          prisma.inventoryBatch.findMany({
            where: { tenantId },
            select: { availableQty: true, expiryDate: true, product: { select: { reorderLevel: true } } },
          }).catch(() => []),
          hasMod('procurement')
            ? prisma.purchaseOrder.count({ where: { tenantId, status: { in: ['DRAFT', 'ISSUED', 'APPROVED'] } } }).catch(() => 0)
            : Promise.resolve(0),
          hasMod('procurement')
            ? prisma.purchaseRequest.count({ where: { tenantId, status: 'PENDING_APPROVAL' } }).catch(() => 0)
            : Promise.resolve(0),
        ]);
        const availableStock = allBatches.reduce((s: number, b: any) => s + Number(b.availableQty || 0), 0);
        const lowStockCount = allBatches.filter(
          (b: any) => b.availableQty > 0 && b.product?.reorderLevel && b.availableQty <= b.product.reorderLevel
        ).length;
        const outOfStockCount = allBatches.filter((b: any) => Number(b.availableQty || 0) <= 0).length;
        const expiringBatchesCount = allBatches.filter(
          (b: any) => b.expiryDate && new Date(b.expiryDate) <= in30Days && b.availableQty > 0
        ).length;
        inventoryOverview = {
          availableStock,
          lowStockCount,
          outOfStockCount,
          expiringBatchesCount,
          pendingPOs,
          pendingPRs,
        };
      }

      // HR & Admin overview
      let hrOverview: any = null;
      if (hasMod('hr') || hasMod('assets')) {
        const [activeEmployees, presentToday, pendingLeaves, activeAssets] = await Promise.all([
          hasMod('hr') ? prisma.employee.count({ where: { tenantId, status: 'ACTIVE' } }).catch(() => 0) : Promise.resolve(0),
          hasMod('hr')
            ? prisma.attendance.count({ where: { employee: { tenantId }, date: { gte: todayStart }, status: 'PRESENT' } }).catch(() => 0)
            : Promise.resolve(0),
          hasMod('hr')
            ? prisma.leaveRequest.count({ where: { employee: { tenantId }, status: 'PENDING' } }).catch(() => 0)
            : Promise.resolve(0),
          hasMod('assets')
            ? prisma.asset.count({ where: { tenantId, status: 'ACTIVE' } }).catch(() => 0)
            : Promise.resolve(0),
        ]);
        hrOverview = { activeEmployees, presentToday, pendingLeaves, activeAssets };
      }

      // Consolidated Pending Actions for Hospital Admin
      const pendingActions: Array<{ id: string; title: string; count: number; href: string; severity: string }> = [];
      if (criticalLabAlerts > 0) {
        pendingActions.push({ id: 'lab-critical', title: 'Unacknowledged Critical Lab Results', count: criticalLabAlerts, href: '/laboratory', severity: 'critical' });
      }
      if (financialOverview?.pendingBillsCount > 0) {
        pendingActions.push({ id: 'pending-bills', title: 'Bills with Outstanding Balance', count: financialOverview.pendingBillsCount, href: '/billing/invoices', severity: 'warning' });
      }
      if (inventoryOverview?.pendingPRs > 0) {
        pendingActions.push({ id: 'pending-prs', title: 'Purchase Requisitions Awaiting Approval', count: inventoryOverview.pendingPRs, href: '/operations/procurement', severity: 'info' });
      }
      if (inventoryOverview?.lowStockCount > 0) {
        pendingActions.push({ id: 'low-stock', title: 'Low-Stock Inventory Batches', count: inventoryOverview.lowStockCount, href: '/inventory', severity: 'warning' });
      }
      if (hrOverview?.pendingLeaves > 0) {
        pendingActions.push({ id: 'pending-leaves', title: 'Employee Leave Requests Pending', count: hrOverview.pendingLeaves, href: '/hr/employees', severity: 'info' });
      }

      const bedOccupancy = totalBeds > 0 ? Number(((occupiedBeds / totalBeds) * 100).toFixed(1)) : 0;
      const hourlyCounts = new Array(12).fill(0);
      const hourFmt = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hour12: false });
      todayEncounters.forEach((enc: any) => {
        const hour = Number(hourFmt.format(new Date(enc.createdAt))) % 24;
        if (hour >= 8 && hour <= 19) hourlyCounts[hour - 8]++;
      });
      const totalClinicHoursVisits = hourlyCounts.reduce((a, b) => a + b, 0);
      const averageVisitsPerHour = Math.round(totalClinicHoursVisits / 12);
      const maxHourly = Math.max(...hourlyCounts, 1);
      const hourlyPercentages = hourlyCounts.map((c) => Math.round((c / maxHourly) * 100));

      let onTimePercent = 0;
      if (queueEntries.length > 0) {
        const onTimeCount = queueEntries.filter((q: any) => {
          const endTime = q.consultEndTime ? new Date(q.consultEndTime).getTime() : Date.now();
          const startTime = q.checkInTime ? new Date(q.checkInTime).getTime() : endTime;
          return (endTime - startTime) / 60000 <= 30;
        }).length;
        onTimePercent = Number(((onTimeCount / queueEntries.length) * 100).toFixed(1));
      }

      let tatMinutes = 0;
      if (completedOrders.length > 0) {
        const totalTat = completedOrders.reduce((acc: number, o: any) => {
          return acc + Math.max(0, (new Date(o.updatedAt).getTime() - new Date(o.createdAt).getTime()) / 60000);
        }, 0);
        tatMinutes = Math.round(totalTat / completedOrders.length);
      }

      const auditUserIds = Array.from(
        new Set(recentAuditRaw.map((a: any) => a.userId).filter(Boolean))
      ) as string[];
      const auditUsers =
        auditUserIds.length > 0
          ? await prisma.user.findMany({
              where: { id: { in: auditUserIds } },
              select: { id: true, firstName: true, lastName: true },
            })
          : [];
      const auditUserMap = new Map(
        auditUsers.map((u) => [u.id, `${u.firstName} ${u.lastName}`.trim()])
      );

      res.json({
        success: true,
        data: {
          lastUpdated: now.toISOString(),
          timeZone,
          enabledModules,
          hospitalOverview: {
            hospitalName: hospital?.name || 'Hospital',
            status: hospital?.isActive ? 'ACTIVE' : 'INACTIVE',
            verificationStatus: hospital?.verificationStatus || 'PENDING',
            totalBranches,
            activeBranches: hospitalBranches,
            totalDepartments,
            activeDepartments: clinicalUnits,
            totalStaff,
            activeStaff: activePersonnel,
            totalUsers,
            activeUsers,
            activeRoles,
          },
          patientOverview: hasMod('patients')
            ? {
                totalPatients,
                newRegistrationsPeriod: newPatientsPeriod,
                todayRegistrations,
                appointmentsPeriod,
                appointmentsToday,
                completedAppointments,
                cancelledAppointments,
                activeAdmissions,
                dischargesPeriod,
                bedOccupancy,
              }
            : null,
          clinicalOperations: {
            opdIntake: hasMod('opd') ? opdIntake : null,
            activeAdmissions: hasMod('ipd') ? activeAdmissions : null,
            bedOccupancy: hasMod('ipd') ? bedOccupancy : null,
            erVisits: hasMod('emergency') ? erVisits : null,
            pendingLabSamples: hasMod('laboratory') ? pendingLabSamples : null,
            criticalLabAlerts: hasMod('laboratory') ? criticalLabAlerts : null,
            pendingRadiologyStudies,
            dispensesToday: hasMod('pharmacy') ? dispensesToday : null,
          },
          financialOverview,
          inventoryOverview,
          hrOverview,
          pendingActions,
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
            actorName: (a.userId && auditUserMap.get(a.userId)) || 'System',
            createdAt: a.createdAt.toISOString(),
          })),
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

// Remaining analytics routes require the analytics module entitlement
router.use(requireModule('analytics'));

function hasPermission(req: any, perm: string): boolean {
  const perms: string[] = req.user?.permissions || [];
  return perms.includes('*') || perms.includes(perm);
}

// GET /api/v1/analytics/kpis (Backward-compatible KPI summary + date/dept filter support)
router.get('/kpis', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const filter = parseAnalyticsFilter(req.query as Record<string, unknown>);
    const dateWhere = filter.from || filter.to ? { ...(filter.from ? { gte: filter.from } : {}), ...(filter.to ? { lte: filter.to } : {}) } : undefined;

    const totalBeds = await req.prismaTenant.bed.count({ where: { ward: { tenantId } } });
    const occupiedBeds = await req.prismaTenant.bed.count({
      where: { status: 'OCCUPIED', ward: { tenantId } },
    });
    const occupancyRate = totalBeds > 0 ? Number(((occupiedBeds / totalBeds) * 100).toFixed(1)) : 0;

    const activeAdmissions = await req.prismaTenant.admission.count({
      where: { tenantId, status: 'ADMITTED' },
    });

    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);

    const [
      todayEncounters,
      opdVisits,
      emergencyVisits,
      pharmacyDispenses,
      activePersonnel,
      hospitalBranches,
      clinicalUnits,
      activeRoles,
      billAgg,
      discharged,
      totalAdmissionsCount,
      expiredCount,
      completedOrders,
    ] = await Promise.all([
      req.prismaTenant.encounter.count({ where: { tenantId, createdAt: dateWhere || { gte: today } } }),
      req.prismaTenant.encounter.count({ where: { tenantId, type: 'OPD', createdAt: dateWhere || { gte: today } } }),
      req.prismaTenant.encounter.count({ where: { tenantId, type: 'EMERGENCY', createdAt: dateWhere || { gte: today } } }),
      req.prismaTenant.pharmacyDispensing.count({ where: { tenantId, createdAt: dateWhere || { gte: today } } }),
      req.prismaTenant.staff.count({ where: { isActive: true, branch: { hospital: { tenantId } } } }),
      req.prismaTenant.branch.count({ where: { hospital: { tenantId }, isActive: true } }),
      req.prismaTenant.department.count({ where: { branch: { hospital: { tenantId } }, isActive: true } }),
      req.prismaTenant.role.count({ where: { tenantId } }),
      req.prismaTenant.bill.aggregate({
        where: { tenantId, status: { not: 'CANCELLED' }, ...(dateWhere ? { billDate: dateWhere } : {}) },
        _sum: { grossTotal: true, paidAmount: true },
      }),
      req.prismaTenant.admission.findMany({
        where: { tenantId, status: 'DISCHARGED', actualDischargeDate: { not: null } },
        select: { admissionDate: true, actualDischargeDate: true },
      }),
      req.prismaTenant.admission.count({ where: { tenantId } }),
      req.prismaTenant.admission.count({
        where: { tenantId, dischargeSummary: { dischargeCondition: 'EXPIRED' } },
      }),
      req.prismaTenant.investigationOrder.findMany({
        where: { tenantId, status: { in: ['COMPLETED', 'RESULT_AVAILABLE'] } },
        select: { createdAt: true, updatedAt: true },
      }),
    ]);

    const totalBilled = roundMoney(Number(billAgg._sum.grossTotal || 0));
    const totalCollected = roundMoney(Number(billAgg._sum.paidAmount || 0));
    const outstandingAr = roundMoney(Math.max(0, totalBilled - totalCollected));

    let alosDays = 0;
    if (discharged.length > 0) {
      const totalStayDays = discharged.reduce((sum: number, adm: any) => {
        const days = Math.max(
          1,
          (new Date(adm.actualDischargeDate!).getTime() - new Date(adm.admissionDate).getTime()) / (1000 * 60 * 60 * 24)
        );
        return sum + days;
      }, 0);
      alosDays = Number((totalStayDays / discharged.length).toFixed(1));
    }

    const mortalityRatePercent =
      totalAdmissionsCount > 0 ? Number(((expiredCount / totalAdmissionsCount) * 100).toFixed(1)) : 0;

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
          infectionRatePercent: null,
          infectionRateNote: 'NOT_TRACKED',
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

// GET /api/v1/analytics/executive (Full Executive Management Dashboard)
router.get('/executive', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const filter = parseAnalyticsFilter(req.query as Record<string, unknown>);
    const includeWorkforceFinancials =
      hasPermission(req, 'hr.employees.manage') || hasPermission(req, 'finance.ledger.view');
    const data = await getExecutiveOverview(req.prismaTenant, tenantId, filter, { includeWorkforceFinancials });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

// Legacy /dashboard handler removed (registered before requireModule('analytics') above)

// GET /api/v1/analytics/mis-pack (Eliminated N+1 department queries)
router.get('/mis-pack', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const cacheKey = 'mis-pack';
    const cached = getCachedAnalytics<any>(tenantId, cacheKey);
    if (cached) {
      return res.json({ success: true, data: cached, cached: true });
    }

    const [departments, allEncountersForDept, billItemsWithDept, topMedsRaw, topLabsRaw, doctorRaw, encCount, activeAdmissions, bedsTotal, bedsOccupied, queueWaitRows] =
      await Promise.all([
        req.prismaTenant.department.findMany({
          where: { branch: { hospital: { tenantId } } },
          take: 15,
          select: { id: true, name: true, code: true },
        }),
        req.prismaTenant.encounter.findMany({
          where: { tenantId },
          select: { departmentId: true },
        }),
        req.prismaTenant.billItem.findMany({
          where: { bill: { tenantId, status: { not: 'CANCELLED' } } },
          select: { lineTotal: true, bill: { select: { encounter: { select: { departmentId: true } } } } },
        }),
        req.prismaTenant.prescriptionItem.groupBy({
          by: ['medicationName'],
          where: { prescription: { tenantId } },
          _count: { id: true },
          orderBy: { _count: { id: 'desc' } },
          take: 10,
        }),
        req.prismaTenant.investigationOrderItem.findMany({
          where: { category: 'LABORATORY', order: { tenantId } },
          take: 100,
          select: { service: { select: { name: true } } },
        }),
        req.prismaTenant.doctor.findMany({
          where: { branch: { hospital: { tenantId } } },
          take: 10,
          select: {
            id: true,
            specialization: true,
            user: { select: { firstName: true, lastName: true } },
            _count: { select: { Encounter: true } },
          },
        }),
        req.prismaTenant.encounter.count({ where: { tenantId } }),
        req.prismaTenant.admission.count({ where: { tenantId, status: 'ADMITTED' } }),
        req.prismaTenant.bed.count({ where: { ward: { tenantId } } }),
        req.prismaTenant.bed.count({ where: { status: 'OCCUPIED', ward: { tenantId } } }),
        req.prismaTenant.queue.findMany({
          where: { tenantId },
          take: 100,
          select: { checkInTime: true, consultStartTime: true },
        }),
      ]);

    const encCountMap = new Map<string, number>();
    for (const e of allEncountersForDept) {
      if (e.departmentId) encCountMap.set(e.departmentId, (encCountMap.get(e.departmentId) || 0) + 1);
    }
    const deptRevMap = new Map<string, number>();
    for (const bi of billItemsWithDept) {
      const did = bi.bill?.encounter?.departmentId;
      if (did) deptRevMap.set(did, roundMoney((deptRevMap.get(did) || 0) + (bi.lineTotal || 0)));
    }

    const deptBreakdown = departments.map((d: any) => ({
      department: d.name,
      patientCount: encCountMap.get(d.id) || 0,
      revenue: deptRevMap.get(d.id) || 0,
    }));

    const topMedications = topMedsRaw.map((m: any) => ({
      medication: m.medicationName,
      prescribedCount: m._count.id,
    }));

    const doctorProductivity = doctorRaw.map((d: any) => ({
      doctorName: `Dr. ${d.user.firstName} ${d.user.lastName}`,
      specialty: d.specialization,
      encountersCount: d._count.Encounter,
    }));

    const labCounts = new Map<string, number>();
    for (const item of topLabsRaw) {
      const name = item.service?.name || 'Lab Test';
      labCounts.set(name, (labCounts.get(name) || 0) + 1);
    }
    const topLabTests = Array.from(labCounts.entries())
      .map(([testName, count]) => ({ testName, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);

    const validWaits = queueWaitRows.filter((q: any) => q.checkInTime && q.consultStartTime);
    const averageOpdWaitMinutes =
      validWaits.length > 0
        ? Number(
            (
              validWaits.reduce(
                (s: number, q: any) =>
                  s + Math.max(0, (new Date(q.consultStartTime).getTime() - new Date(q.checkInTime).getTime()) / 60000),
                0
              ) / validWaits.length
            ).toFixed(1)
          )
        : 0;

    const occupancyRate = bedsTotal > 0 ? Number(((bedsOccupied / bedsTotal) * 100).toFixed(1)) : 0;
    const payload = {
      generatedAt: new Date().toISOString(),
      summaryMetrics: {
        totalEncounters: encCount,
        activeAdmissions,
        bedOccupancyRate: occupancyRate,
      },
      departments: deptBreakdown,
      departmentBreakdown: deptBreakdown,
      topMedications,
      topLabTests,
      doctorProductivity,
      hospitalTurnaround: {
        averageOpdWaitMinutes,
      },
    };

    setCachedAnalytics(tenantId, cacheKey, payload);
    res.json({ success: true, data: payload });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/analytics/trends
router.get('/trends', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const days = Math.min(Math.max(Number(req.query.days) || 7, 1), 90);
    const startDate = new Date();
    startDate.setUTCDate(startDate.getUTCDate() - days + 1);
    startDate.setUTCHours(0, 0, 0, 0);

    const [encounters, bills, payments] = await Promise.all([
      req.prismaTenant.encounter.findMany({ where: { tenantId, createdAt: { gte: startDate } }, select: { createdAt: true } }),
      req.prismaTenant.bill.findMany({
        where: { tenantId, status: { not: 'CANCELLED' }, billDate: { gte: startDate } },
        select: { billDate: true, grossTotal: true },
      }),
      req.prismaTenant.payment.findMany({
        where: { tenantId, status: 'SUCCESS', paymentDate: { gte: startDate } },
        select: { paymentDate: true, amount: true },
      }),
    ]);

    const dailyMap = new Map<
      string,
      { date: string; encounters: number; opdVisits: number; billed: number; revenue: number; collected: number }
    >();
    for (let i = 0; i < days; i++) {
      const d = new Date(startDate);
      d.setUTCDate(d.getUTCDate() + i);
      const iso = d.toISOString().split('T')[0];
      dailyMap.set(iso, { date: iso, encounters: 0, opdVisits: 0, billed: 0, revenue: 0, collected: 0 });
    }

    encounters.forEach((e: any) => {
      const iso = new Date(e.createdAt).toISOString().split('T')[0];
      const bucket = dailyMap.get(iso);
      if (bucket) {
        bucket.encounters++;
        bucket.opdVisits++;
      }
    });
    bills.forEach((b: any) => {
      const iso = new Date(b.billDate).toISOString().split('T')[0];
      const bucket = dailyMap.get(iso);
      if (bucket) {
        bucket.billed = roundMoney(bucket.billed + (b.grossTotal || 0));
        bucket.revenue = bucket.billed;
      }
    });
    payments.forEach((p: any) => {
      const iso = new Date(p.paymentDate).toISOString().split('T')[0];
      const bucket = dailyMap.get(iso);
      if (bucket) bucket.collected = roundMoney(bucket.collected + (p.amount || 0));
    });

    res.json({ success: true, data: Array.from(dailyMap.values()) });
  } catch (err) {
    next(err);
  }
});

// =========================================================================
// DOMAIN ANALYTICS ENDPOINTS (Financial, Patient, OPD, IPD, Clinical, Labs, Rad, Specialized, Inv, HR, Forecasts)
// =========================================================================

// GET /api/v1/analytics/financial
router.get(
  '/financial',
  requireAnyPermission(['analytics.view', 'finance.ledger.view']),
  async (req, res, next) => {
    try {
      const filter = parseAnalyticsFilter(req.query as Record<string, unknown>);
      const granRaw = String(req.query.granularity || 'daily');
      const granularity = ['daily', 'weekly', 'monthly', 'quarterly', 'annual'].includes(granRaw)
        ? (granRaw as 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'annual')
        : 'daily';
      const data = await getFinancialAnalytics(req.prismaTenant, req.tenantId!, filter, granularity);
      res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }
);

// GET /api/v1/analytics/patients
router.get('/patients', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const filter = parseAnalyticsFilter(req.query as Record<string, unknown>);
    const data = await getPatientAnalytics(req.prismaTenant, req.tenantId!, filter);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/analytics/opd
router.get('/opd', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const filter = parseAnalyticsFilter(req.query as Record<string, unknown>);
    const data = await getOpdAnalytics(req.prismaTenant, req.tenantId!, filter);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/analytics/ipd
router.get('/ipd', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const filter = parseAnalyticsFilter(req.query as Record<string, unknown>);
    const data = await getIpdAnalytics(req.prismaTenant, req.tenantId!, filter);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/analytics/clinical-quality
router.get('/clinical-quality', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const filter = parseAnalyticsFilter(req.query as Record<string, unknown>);
    const data = await getClinicalQualityAnalytics(req.prismaTenant, req.tenantId!, filter);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/analytics/diagnostics-detailed
router.get('/diagnostics-detailed', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const filter = parseAnalyticsFilter(req.query as Record<string, unknown>);
    const data = await getDiagnosticsDetailedAnalytics(req.prismaTenant, req.tenantId!, filter);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/analytics/specialized-departments
router.get('/specialized-departments', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const filter = parseAnalyticsFilter(req.query as Record<string, unknown>);
    const includeDonorDetails = hasPermission(req, 'bloodbank.donors.read');
    const data = await getSpecializedDepartmentsAnalytics(req.prismaTenant, req.tenantId!, filter, {
      includeDonorDetails,
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/analytics/inventory-procurement
router.get('/inventory-procurement', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const filter = parseAnalyticsFilter(req.query as Record<string, unknown>);
    const data = await getInventoryProcurementAnalytics(req.prismaTenant, req.tenantId!, filter);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/analytics/hr-assets
router.get('/hr-assets', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const filter = parseAnalyticsFilter(req.query as Record<string, unknown>);
    const includeSalaryDetails = hasPermission(req, 'hr.employees.manage') || hasPermission(req, 'finance.ledger.view');
    const data = await getHrAssetsAnalytics(req.prismaTenant, req.tenantId!, filter, { includeSalaryDetails });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/analytics/forecasts
router.get('/forecasts', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const historyDays = Number(req.query.historyDays) || 14;
    const forecastDays = Number(req.query.forecastDays) || 7;
    const data = await getPredictiveForecasts(req.prismaTenant, req.tenantId!, historyDays, forecastDays);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

// =========================================================================
// EXISTING REPORT SUMMARY ENDPOINTS (Preserved & Reconciled)
// =========================================================================

// GET /api/v1/analytics/reports/billing-summary
router.get('/reports/billing-summary', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const filter = parseAnalyticsFilter(req.query as Record<string, unknown>);
    const fin = await getFinancialAnalytics(req.prismaTenant, req.tenantId!, filter, 'daily');
    res.json({
      success: true,
      data: {
        totalBills: fin.summary.totalBills,
        cancelledBills: fin.summary.cancelledBillsCount,
        totalBilled: fin.summary.billedRevenue,
        totalCollected: fin.summary.collectedRevenue,
        totalRefunded: fin.summary.totalRefunded,
        netCollections: fin.summary.netCollections,
        totalOutstanding: fin.summary.outstandingBalance,
        byBillType: fin.byBillType,
        byPaymentMethod: fin.byPaymentMethod,
        ageing: fin.ageing,
      },
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/analytics/reports/inventory-summary
router.get('/reports/inventory-summary', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const filter = parseAnalyticsFilter(req.query as Record<string, unknown>);
    const invProc = await getInventoryProcurementAnalytics(req.prismaTenant, req.tenantId!, filter);
    res.json({
      success: true,
      data: {
        totalSkus: invProc.inventory.totalSkus,
        activeBatches: invProc.inventory.activeBatches,
        totalCostValue: invProc.inventory.totalCostValuation,
        totalSellingValue: invProc.inventory.totalSellingValuation,
        lowStockCount: invProc.inventory.lowStockCount,
        expiredCount: invProc.inventory.expiredBatches,
        nearExpiryCount: invProc.inventory.nearExpiryBatches,
        movementsByType: invProc.inventory.movementsByType,
        byCategory: invProc.inventory.byCategory,
        byLocation: invProc.inventory.byLocation,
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
    const filter = parseAnalyticsFilter(req.query as Record<string, unknown>);
    const [data, enabledModules] = await Promise.all([
      getDiagnosticsDetailedAnalytics(req.prismaTenant, req.tenantId!, filter),
      entitlementService.getTenantModules(req.tenantId!),
    ]);
    res.json({
      success: true,
      data: {
        laboratory: enabledModules.includes('laboratory')
          ? {
              totalOrderedTests: data.laboratory.totalOrderedTests,
              totalSamples: data.laboratory.totalSamples,
              verifiedReports: data.laboratory.byStatus['VERIFIED'] || 0,
              pendingCriticalAlerts: data.laboratory.criticalResultsPending,
              byStatus: data.laboratory.byStatus,
            }
          : null,
        radiology: enabledModules.includes('radiology')
          ? {
              totalStudies: data.radiology.totalStudies,
              verifiedStudies: data.radiology.verifiedStudies,
              byModality: data.radiology.byModality,
              byStatus: data.radiology.byStatus,
            }
          : null,
      },
    });
  } catch (err) {
    next(err);
  }
});

// =========================================================================
// CUSTOM REPORT BUILDER (Allowlisted Registry — Zero Raw SQL)
// =========================================================================

// GET /api/v1/analytics/custom-reports/registry
router.get('/custom-reports/registry', requirePermission('analytics.view'), (_req, res) => {
  res.json({ success: true, data: REPORT_FIELD_REGISTRY });
});

// GET /api/v1/analytics/custom-reports
router.get('/custom-reports', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const reports = await req.prismaTenant.savedReport.findMany({
      where: {
        tenantId: req.tenantId!,
        OR: [{ createdById: req.user!.userId }, { isShared: true }],
      },
      orderBy: { updatedAt: 'desc' },
    });
    res.json({ success: true, data: reports });
  } catch (err) {
    next(err);
  }
});

const CustomReportSchema = z.object({
  name: z.string().min(2).max(120),
  description: z.string().max(300).optional(),
  category: z.enum([
    'BILLING',
    'PATIENTS',
    'OPD',
    'IPD',
    'LABORATORY',
    'RADIOLOGY',
    'INVENTORY',
    'PROCUREMENT',
    'HR',
    'ASSETS',
  ]),
  fields: z.array(z.string().min(1)).min(1),
  filters: z
    .object({
      from: z.string().optional(),
      to: z.string().optional(),
      status: z.string().optional(),
      branchId: z.string().optional(),
      departmentId: z.string().optional(),
    })
    .optional(),
  groupBy: z.string().optional(),
  sortBy: z.string().optional(),
  sortDir: z.enum(['asc', 'desc']).default('desc'),
  isShared: z.boolean().default(false),
});

// POST /api/v1/analytics/custom-reports
router.post('/custom-reports', requirePermission('analytics.custom_reports.manage'), async (req, res, next) => {
  try {
    const body = CustomReportSchema.parse(req.body);
    validateReportFields(body.category as ReportCategory, body.fields, body.groupBy, body.sortBy);

    const created = await req.prismaTenant.savedReport.create({
      data: {
        tenantId: req.tenantId!,
        name: body.name,
        description: body.description,
        category: body.category,
        fields: body.fields,
        filtersJson: JSON.stringify(body.filters || {}),
        groupBy: body.groupBy,
        sortBy: body.sortBy,
        sortDir: body.sortDir,
        createdById: req.user!.userId,
        isShared: body.isShared,
      },
    });
    res.status(201).json({ success: true, data: created });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/analytics/custom-reports/run (Ad-hoc allowlisted run)
router.post('/custom-reports/run', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const RunSchema = CustomReportSchema.omit({ name: true, description: true, isShared: true }).extend({
      page: z.number().int().min(1).default(1),
      limit: z.number().int().min(1).max(500).default(50),
    });
    const body = RunSchema.parse(req.body);
    if (body.category === 'HR' && !hasPermission(req, 'hr.employees.manage') && !hasPermission(req, 'finance.ledger.view')) {
      throw AppError.forbidden('HR custom reports require hr.employees.manage or finance.ledger.view');
    }
    const result = await executeCustomReport(req.prismaTenant, req.tenantId!, req.user!.userId, {
      category: body.category as ReportCategory,
      fields: body.fields,
      filters: body.filters,
      groupBy: body.groupBy,
      sortBy: body.sortBy,
      sortDir: body.sortDir,
      page: body.page,
      limit: body.limit,
    });
    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/analytics/custom-reports/:id/run
router.post('/custom-reports/:id/run', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const saved = await req.prismaTenant.savedReport.findFirst({
      where: {
        id: req.params.id,
        tenantId: req.tenantId!,
        OR: [{ createdById: req.user!.userId }, { isShared: true }],
      },
    });
    if (!saved) throw AppError.notFound('Saved report not found');
    if (saved.category === 'HR' && !hasPermission(req, 'hr.employees.manage') && !hasPermission(req, 'finance.ledger.view')) {
      throw AppError.forbidden('HR custom reports require hr.employees.manage or finance.ledger.view');
    }

    let filters: Record<string, any> = {};
    try {
      filters = saved.filtersJson ? JSON.parse(saved.filtersJson) : {};
    } catch {
      filters = {};
    }
    const page = Number(req.body?.page || 1);
    const limit = Number(req.body?.limit || 50);

    const result = await executeCustomReport(req.prismaTenant, req.tenantId!, req.user!.userId, {
      category: saved.category as ReportCategory,
      fields: saved.fields,
      filters,
      groupBy: saved.groupBy || undefined,
      sortBy: saved.sortBy || undefined,
      sortDir: (saved.sortDir as 'asc' | 'desc') || 'desc',
      page,
      limit,
    });
    res.json({ success: true, data: { report: saved, ...result } });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/v1/analytics/custom-reports/:id
router.delete('/custom-reports/:id', requirePermission('analytics.custom_reports.manage'), async (req, res, next) => {
  try {
    const existing = await req.prismaTenant.savedReport.findFirst({
      where: { id: req.params.id, tenantId: req.tenantId!, createdById: req.user!.userId },
    });
    if (!existing) throw AppError.notFound('Saved report not found');
    await req.prismaTenant.savedReport.delete({ where: { id: existing.id } });
    res.json({ success: true, message: 'Saved report deleted' });
  } catch (err) {
    next(err);
  }
});

// =========================================================================
// SCHEDULED REPORTS
// =========================================================================

// GET /api/v1/analytics/schedules
router.get('/schedules', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const schedules = await req.prismaTenant.scheduledReport.findMany({
      where: { tenantId: req.tenantId! },
      include: { runs: { orderBy: { startedAt: 'desc' }, take: 5 } },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ success: true, data: schedules });
  } catch (err) {
    next(err);
  }
});

const CreateScheduleSchema = z.object({
  name: z.string().min(2).max(120),
  reportType: z.enum([
    'EXECUTIVE_SUMMARY',
    'BILLING_SUMMARY',
    'PATIENT_ANALYTICS',
    'OPD_ANALYTICS',
    'IPD_ANALYTICS',
    'LAB_ANALYTICS',
    'RADIOLOGY_ANALYTICS',
    'INVENTORY_SUMMARY',
    'PROCUREMENT_SUMMARY',
    'HR_SUMMARY',
    'CUSTOM_REPORT',
  ]),
  savedReportId: z.string().uuid().optional(),
  frequency: z.enum(['DAILY', 'WEEKLY', 'MONTHLY']),
  format: z.enum(['pdf', 'csv', 'xlsx', 'json']).default('pdf'),
  recipientUserIds: z.array(z.string().uuid()).default([]),
  recipientEmails: z.array(z.string().email()).default([]),
  filters: z.record(z.unknown()).optional(),
  maxRetries: z.number().int().min(1).max(5).default(3),
});

// POST /api/v1/analytics/schedules
router.post('/schedules', requirePermission('analytics.schedules.manage'), async (req, res, next) => {
  try {
    const body = CreateScheduleSchema.parse(req.body);
    const tenantId = req.tenantId!;

    if (body.reportType === 'CUSTOM_REPORT') {
      if (!body.savedReportId) throw AppError.badRequest('savedReportId is required for CUSTOM_REPORT schedule');
      const saved = await req.prismaTenant.savedReport.findFirst({ where: { id: body.savedReportId, tenantId } });
      if (!saved) throw AppError.notFound('Saved report not found in tenant');
    }

    const recipients = await validateAuthorizedRecipients(
      req.prismaTenant,
      tenantId,
      body.recipientUserIds,
      body.recipientEmails
    );

    const schedule = await req.prismaTenant.scheduledReport.create({
      data: {
        tenantId,
        name: body.name,
        reportType: body.reportType,
        savedReportId: body.savedReportId,
        frequency: body.frequency,
        format: body.format,
        recipientUserIds: recipients.recipientUserIds,
        recipientEmails: recipients.recipientEmails,
        filtersJson: JSON.stringify(body.filters || {}),
        maxRetries: body.maxRetries,
        nextRunAt: computeNextRunAt(body.frequency),
        createdById: req.user!.userId,
      },
    });
    res.status(201).json({ success: true, data: schedule });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/analytics/schedules/:id/run
router.post('/schedules/:id/run', requirePermission('analytics.schedules.manage'), async (req, res, next) => {
  try {
    const schedule = await req.prismaTenant.scheduledReport.findFirst({
      where: { id: req.params.id, tenantId: req.tenantId! },
    });
    if (!schedule) throw AppError.notFound('Scheduled report not found');
    const run = await executeScheduledReportNow(req.prismaTenant, req.tenantId!, req.user!.userId, schedule, 1);
    res.json({ success: true, data: run });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/analytics/schedules/runs/:runId/retry
router.post('/schedules/runs/:runId/retry', requirePermission('analytics.schedules.manage'), async (req, res, next) => {
  try {
    const prevRun = await req.prismaTenant.scheduledReportRun.findFirst({
      where: { id: req.params.runId, tenantId: req.tenantId! },
      include: { scheduledReport: true },
    });
    if (!prevRun) throw AppError.notFound('Scheduled report run not found');
    if (prevRun.attemptCount >= prevRun.scheduledReport.maxRetries) {
      throw AppError.badRequest(`Max retries (${prevRun.scheduledReport.maxRetries}) reached for this scheduled report`);
    }
    const nextRun = await executeScheduledReportNow(
      req.prismaTenant,
      req.tenantId!,
      req.user!.userId,
      prevRun.scheduledReport,
      prevRun.attemptCount + 1
    );
    res.json({ success: true, data: nextRun });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/v1/analytics/schedules/:id
router.delete('/schedules/:id', requirePermission('analytics.schedules.manage'), async (req, res, next) => {
  try {
    const existing = await req.prismaTenant.scheduledReport.findFirst({
      where: { id: req.params.id, tenantId: req.tenantId! },
    });
    if (!existing) throw AppError.notFound('Scheduled report not found');
    await req.prismaTenant.scheduledReport.delete({ where: { id: existing.id } });
    res.json({ success: true, message: 'Scheduled report deleted' });
  } catch (err) {
    next(err);
  }
});

// =========================================================================
// UNIFIED REPORT EXPORT (PDF, CSV, XLSX, JSON + Async Worker)
// =========================================================================

// POST /api/v1/analytics/export
router.post(
  '/export',
  requireAnyPermission(['analytics.export', 'analytics.view']),
  async (req, res, next) => {
    try {
      const ExportSchema = z.object({
        reportType: z.enum([
          'MIS_PACK',
          'CENSUS_REPORT',
          'FINANCIAL_SUMMARY',
          'CLINICAL_QUALITY',
          'INVENTORY_SUMMARY',
          'PHARMACY_SUMMARY',
          'EXECUTIVE_SUMMARY',
          'PATIENT_ANALYTICS',
          'OPD_ANALYTICS',
          'IPD_ANALYTICS',
          'DIAGNOSTICS_SUMMARY',
          'HR_ASSETS_SUMMARY',
        ]),
        format: z.enum(['json', 'csv', 'xlsx', 'pdf']).default('json'),
        async: z.boolean().default(false),
        from: z.string().optional(),
        to: z.string().optional(),
        departmentId: z.string().optional(),
        branchId: z.string().optional(),
      });

      const { reportType, format, async: isAsync, from, to, departmentId, branchId } = ExportSchema.parse(req.body);
      const tenantId = req.tenantId!;
      const filter = parseAnalyticsFilter({ from, to, departmentId, branchId });

      if (reportType === 'HR_ASSETS_SUMMARY' && !hasPermission(req, 'hr.employees.manage') && !hasPermission(req, 'finance.ledger.view')) {
        throw AppError.forbidden('Exporting HR financial details requires hr.employees.manage or finance.ledger.view');
      }

      if (isAsync) {
        const { workerQueue } = await import('../services/worker');
        const job = await workerQueue.enqueue('report_generation', tenantId, {
          reportType,
          format,
          from,
          to,
          requestedBy: req.user!.userId,
        });

        return res.status(202).json({
          success: true,
          message: 'Report generation queued in background worker',
          data: job,
        });
      }

      const [hospital, execData] = await Promise.all([
        req.prismaTenant.hospital.findFirst({ where: { tenantId }, select: { name: true, address: true } }),
        getExecutiveOverview(req.prismaTenant, tenantId, filter, {
          includeWorkforceFinancials: hasPermission(req, 'hr.employees.manage') || hasPermission(req, 'finance.ledger.view'),
        }),
      ]);

      const dateRangeStr = `${from || 'Start'} to ${to || 'Present'}`;
      let columns: string[] = ['Metric', 'Value', 'Category'];
      let rows: Array<Array<string | number>> = [];
      let summaryItems: Array<{ label: string; value: string }> = [];
      let totalsLine = '';

      if (reportType === 'FINANCIAL_SUMMARY') {
        summaryItems = [
          { label: 'Total Billed Revenue (INR)', value: execData.financialOverview.totalBilledRevenue.toFixed(2) },
          { label: 'Total Collected Revenue (INR)', value: execData.financialOverview.totalCollectedRevenue.toFixed(2) },
          { label: 'Net Collections (INR)', value: execData.financialOverview.netCollections.toFixed(2) },
          { label: 'Outstanding Receivables (INR)', value: execData.financialOverview.outstandingReceivables.toFixed(2) },
        ];
        rows = [
          ['Total Billed Revenue', execData.financialOverview.totalBilledRevenue, 'Billing'],
          ['Total Collected Revenue', execData.financialOverview.totalCollectedRevenue, 'Collections'],
          ['Net Collections', execData.financialOverview.netCollections, 'Collections'],
          ['Outstanding Receivables', execData.financialOverview.outstandingReceivables, 'AR'],
        ];
        totalsLine = `Billed: INR ${execData.financialOverview.totalBilledRevenue.toFixed(2)} | Net Collected: INR ${execData.financialOverview.netCollections.toFixed(2)}`;
      } else if (reportType === 'INVENTORY_SUMMARY' || reportType === 'PHARMACY_SUMMARY') {
        summaryItems = [
          { label: 'Inventory Valuation (INR)', value: execData.inventoryOverview.currentInventoryValuation.toFixed(2) },
          { label: 'Low Stock SKUs', value: String(execData.inventoryOverview.lowStockItems) },
        ];
        rows = [
          ['Inventory Cost Valuation', execData.inventoryOverview.currentInventoryValuation, 'Inventory'],
          ['Low Stock SKUs', execData.inventoryOverview.lowStockItems, 'Inventory'],
        ];
        totalsLine = `Inventory Valuation: INR ${execData.inventoryOverview.currentInventoryValuation.toFixed(2)}`;
      } else {
        summaryItems = [
          { label: 'Active Admissions (Census)', value: String(execData.hospitalOverview.currentAdmissions) },
          { label: 'Bed Occupancy Rate', value: `${execData.hospitalOverview.occupancyRatePercent}%` },
          { label: 'Total Billed Revenue (INR)', value: execData.financialOverview.totalBilledRevenue.toFixed(2) },
          { label: 'Total Collected Revenue (INR)', value: execData.financialOverview.totalCollectedRevenue.toFixed(2) },
          { label: 'Net Collections (INR)', value: execData.financialOverview.netCollections.toFixed(2) },
          { label: 'Inventory Valuation (INR)', value: execData.inventoryOverview.currentInventoryValuation.toFixed(2) },
        ];
        rows = [
          ['ReportType', reportType, 'Metadata'],
          ['Total Registered Patients', execData.hospitalOverview.totalRegisteredPatients, 'Hospital'],
          ['New Registrations', execData.hospitalOverview.newPatientRegistrations, 'Hospital'],
          ['Active Admissions', execData.hospitalOverview.currentAdmissions, 'IPD'],
          ['Bed Occupancy (%)', execData.hospitalOverview.occupancyRatePercent, 'IPD'],
          ['Total Billed Revenue', execData.financialOverview.totalBilledRevenue, 'Financial'],
          ['Total Collected Revenue', execData.financialOverview.totalCollectedRevenue, 'Financial'],
          ['Net Collections', execData.financialOverview.netCollections, 'Financial'],
          ['Outstanding Receivables', execData.financialOverview.outstandingReceivables, 'Financial'],
          ['Inventory Cost Valuation', execData.inventoryOverview.currentInventoryValuation, 'Inventory'],
          ['Low Stock SKUs', execData.inventoryOverview.lowStockItems, 'Inventory'],
        ];
        totalsLine = `Billed: INR ${execData.financialOverview.totalBilledRevenue.toFixed(2)} | Collected: INR ${execData.financialOverview.totalCollectedRevenue.toFixed(2)}`;
      }

      const dataset: ExportDataset = {
        reportTitle: `Enterprise HMS — ${reportType.replace(/_/g, ' ')}`,
        hospitalName: hospital?.name || 'Enterprise HMS Hospital',
        hospitalAddress: hospital?.address || '',
        dateRange: dateRangeStr,
        appliedFilters: [departmentId ? `Dept=${departmentId}` : null, branchId ? `Branch=${branchId}` : null]
          .filter(Boolean)
          .join(', '),
        generatedBy: req.user!.email,
        summaryItems,
        columns,
        rows,
        totalsLine,
      };

      await req.prismaTenant.auditLog.create({
        data: {
          tenantId,
          userId: req.user!.userId,
          action: 'ANALYTICS_REPORT_EXPORTED',
          entity: 'AnalyticsExport',
          entityId: reportType,
          after: { reportType, format },
        },
      });

      if (format === 'csv') {
        const csvBuf = generateCsvBuffer(dataset);
        res.setHeader('Content-Type', 'text/csv');
        res.setHeader('Content-Disposition', `attachment; filename="${reportType.toLowerCase()}-${Date.now()}.csv"`);
        return res.send(csvBuf);
      }

      if (format === 'xlsx') {
        const xlsxBuf = generateXlsxBuffer(dataset);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${reportType.toLowerCase()}-${Date.now()}.xlsx"`);
        return res.send(xlsxBuf);
      }

      if (format === 'pdf') {
        const pdfBuf = await generatePdfBuffer(dataset);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${reportType.toLowerCase()}-${Date.now()}.pdf"`);
        return res.send(pdfBuf);
      }

      res.json({
        success: true,
        data: {
          reportType,
          format,
          timestamp: new Date().toISOString(),
          exportedBy: req.user!.email,
          summary: {
            census: execData.hospitalOverview.currentAdmissions,
            occupancyRate: `${execData.hospitalOverview.occupancyRatePercent}%`,
            revenue: execData.financialOverview.totalBilledRevenue,
            collected: execData.financialOverview.totalCollectedRevenue,
            netCollections: execData.financialOverview.netCollections,
            inventoryValuation: execData.inventoryOverview.currentInventoryValuation,
          },
          executive: execData,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
