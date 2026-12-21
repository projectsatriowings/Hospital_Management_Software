import { AppError } from '../utils/errors';
import { roundMoney } from '../utils/money';
import {
  loadReconciledRevenueMetrics,
  reconcileRevenueMetrics,
} from '../utils/revenueReconciliation';
import { invalidateTenantCache } from './cacheService';

export interface AnalyticsFilter {
  from?: Date;
  to?: Date;
  prevFrom?: Date;
  prevTo?: Date;
  departmentId?: string;
  branchId?: string;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const ANALYTICS_CACHE_TTL_MS = 15_000;
const analyticsCache = new Map<string, CacheEntry<any>>();

export function invalidateAnalyticsCache(tenantId: string) {
  for (const key of analyticsCache.keys()) {
    if (key.startsWith(`${tenantId}:`)) {
      analyticsCache.delete(key);
    }
  }
  void invalidateTenantCache(tenantId, 'analytics');
  void invalidateTenantCache(tenantId, 'dashboard');
}

export function getCachedAnalytics<T>(tenantId: string, key: string): T | null {
  const fullKey = `${tenantId}:${key}`;
  const entry = analyticsCache.get(fullKey);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    analyticsCache.delete(fullKey);
    return null;
  }
  return entry.value as T;
}

export function setCachedAnalytics<T>(tenantId: string, key: string, value: T, ttlMs = ANALYTICS_CACHE_TTL_MS) {
  analyticsCache.set(`${tenantId}:${key}`, {
    value,
    expiresAt: Date.now() + ttlMs,
  });
}

function toIstDateKey(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

function getIstHour(d: Date): number {
  const hourStr = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    hour12: false,
  }).format(d);
  const h = Number(hourStr);
  return Number.isFinite(h) && h >= 0 && h < 24 ? h : d.getUTCHours();
}

function parseOptionalDate(raw: unknown, label: string, endOfDay = false): Date | undefined {
  if (raw === undefined || raw === null || raw === '' || raw === 'undefined') return undefined;
  const str = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    const istIso = endOfDay ? `${str}T23:59:59.999+05:30` : `${str}T00:00:00.000+05:30`;
    const parsedIst = new Date(istIso);
    if (Number.isNaN(parsedIst.getTime())) {
      throw AppError.badRequest(`Invalid ${label} date parameter`);
    }
    return parsedIst;
  }
  const parsed = new Date(str);
  if (Number.isNaN(parsed.getTime())) {
    throw AppError.badRequest(`Invalid ${label} date parameter`);
  }
  return parsed;
}

export function parseAnalyticsFilter(query: Record<string, unknown>): AnalyticsFilter {
  const from = parseOptionalDate(query.from, 'from', false);
  const to = parseOptionalDate(query.to, 'to', true);
  if (from && to && from.getTime() > to.getTime()) {
    throw AppError.badRequest('"from" date cannot be after "to" date');
  }

  let prevFrom: Date | undefined;
  let prevTo: Date | undefined;
  if (from && to) {
    const spanMs = Math.max(1, to.getTime() - from.getTime());
    prevTo = new Date(from.getTime() - 1);
    prevFrom = new Date(prevTo.getTime() - spanMs);
  } else {
    // Default previous 30d vs current 30d comparison window when no range is specified
    const now = new Date();
    const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
    prevTo = new Date(now.getTime() - thirtyDaysMs);
    prevFrom = new Date(now.getTime() - 2 * thirtyDaysMs);
  }

  const departmentId =
    query.departmentId && query.departmentId !== 'undefined' ? String(query.departmentId) : undefined;
  const branchId =
    query.branchId && query.branchId !== 'undefined' ? String(query.branchId) : undefined;

  return { from, to, prevFrom, prevTo, departmentId, branchId };
}

function buildDateWhere(from?: Date, to?: Date): Record<string, Date> | undefined {
  if (!from && !to) return undefined;
  const w: Record<string, Date> = {};
  if (from) w.gte = from;
  if (to) w.lte = to;
  return w;
}

function pctDelta(current: number, previous: number): number | null {
  if (previous === 0) return current > 0 ? 100 : 0;
  return Number((((current - previous) / previous) * 100).toFixed(1));
}

function utcDayStart(date = new Date()): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

export const ANALYTICS_EXTENSION_POINTS = {
  futureIntegrations: [
    {
      source: 'patient_portal',
      status: 'ACTIVE',
      metrics: ['portal_registrations', 'online_appointment_bookings', 'portal_document_downloads'],
    },
    {
      source: 'abha_abdm',
      status: 'DEFERRED_STAGE_8',
      metrics: ['abha_linked_patients', 'health_record_pushes', 'consent_artefact_metrics'],
    },
    {
      source: 'external_claims_and_teleconsult',
      status: 'DEFERRED_STAGE_8',
      metrics: ['nhcx_claim_turnaround', 'external_teleconsult_completion_rate'],
    },
  ],
};

// ============================================================================
// 1. EXECUTIVE OVERVIEW DASHBOARD
// ============================================================================
export async function getExecutiveOverview(
  prismaTenant: any,
  tenantId: string,
  filter: AnalyticsFilter,
  options: { includeWorkforceFinancials?: boolean } = {}
) {
  const todayStart = new Date(`${toIstDateKey(new Date())}T00:00:00.000+05:30`);
  const dateWhere = buildDateWhere(filter.from, filter.to);
  const prevWhere = buildDateWhere(filter.prevFrom, filter.prevTo);
  const branchFilter = filter.branchId ? { branchId: filter.branchId } : {};
  const deptFilter = filter.departmentId ? { departmentId: filter.departmentId } : {};
  const patientScopeFilter =
    filter.departmentId || filter.branchId
      ? {
          OR: [
            { appointments: { some: { ...branchFilter, ...deptFilter } } },
            { encounters: { some: { ...branchFilter, ...deptFilter } } },
            { admissions: { some: { ...branchFilter, ...deptFilter } } },
          ],
        }
      : {};
  const billDeptFilter = filter.departmentId ? { encounter: { departmentId: filter.departmentId } } : {};

  const [
    totalPatients,
    newPatients,
    prevNewPatients,
    todayAppointments,
    completedConsultations,
    activeAdmissions,
    discharges,
    emergencyVisits,
    totalBeds,
    occupiedBeds,
    execRevenue,
    claimsPendingAgg,
    pendingTasksCount,
    batches,
    lowStockProducts,
    pendingPRs,
    pendingPOs,
    activeEmployees,
    attendanceToday,
    leavesApproved,
    payslipAgg,
    queueRows,
    dischargedAdmissions,
    completedOrders,
    deptEncounters,
  ] = await Promise.all([
    prismaTenant.patient.count({
      where: {
        tenantId,
        mergedIntoPatientId: null,
        OR: [{ registrationSource: null }, { registrationSource: { not: 'PHARMACY_WALK_IN' } }],
        ...patientScopeFilter,
      },
    }),
    prismaTenant.patient.count({
      where: {
        tenantId,
        mergedIntoPatientId: null,
        OR: [{ registrationSource: null }, { registrationSource: { not: 'PHARMACY_WALK_IN' } }],
        ...patientScopeFilter,
        ...(dateWhere ? { createdAt: dateWhere } : { createdAt: { gte: todayStart } }),
      },
    }),
    prismaTenant.patient.count({
      where: {
        tenantId,
        mergedIntoPatientId: null,
        OR: [{ registrationSource: null }, { registrationSource: { not: 'PHARMACY_WALK_IN' } }],
        ...patientScopeFilter,
        ...(prevWhere ? { createdAt: prevWhere } : {}),
      },
    }),
    prismaTenant.appointment.count({
      where: {
        tenantId,
        status: { not: 'CANCELLED' },
        ...branchFilter,
        ...deptFilter,
        appointmentDate: dateWhere || { gte: todayStart },
      },
    }),
    prismaTenant.encounter.count({
      where: {
        tenantId,
        status: 'COMPLETED',
        ...branchFilter,
        ...deptFilter,
        ...(dateWhere ? { createdAt: dateWhere } : {}),
      },
    }),
    prismaTenant.admission.count({
      where: { tenantId, status: { in: ['ADMITTED', 'TRANSFERRED', 'DISCHARGE_PLANNED'] }, ...branchFilter, ...deptFilter },
    }),
    prismaTenant.admission.count({
      where: {
        tenantId,
        status: 'DISCHARGED',
        ...branchFilter,
        ...deptFilter,
        ...(dateWhere ? { actualDischargeDate: dateWhere } : {}),
      },
    }),
    prismaTenant.encounter.count({
      where: {
        tenantId,
        type: 'EMERGENCY',
        ...branchFilter,
        ...deptFilter,
        ...(dateWhere ? { createdAt: dateWhere } : { createdAt: { gte: todayStart } }),
      },
    }),
    prismaTenant.bed.count({
      where: {
        ward: {
          tenantId,
          ...(filter.branchId ? { branchId: filter.branchId } : {}),
          ...(filter.departmentId ? { departmentId: filter.departmentId } : {}),
        },
      },
    }),
    prismaTenant.bed.count({
      where: {
        status: 'OCCUPIED',
        ward: {
          tenantId,
          ...(filter.branchId ? { branchId: filter.branchId } : {}),
          ...(filter.departmentId ? { departmentId: filter.departmentId } : {}),
        },
      },
    }),
    loadReconciledRevenueMetrics(prismaTenant, tenantId, {
      from: filter.from,
      to: filter.to,
      branchId: filter.branchId,
      departmentId: filter.departmentId,
    }),
    prismaTenant.claim.aggregate({
      where: { tenantId, status: { in: ['SUBMITTED', 'UNDER_REVIEW', 'APPROVED'] } },
      _sum: { claimedAmount: true, approvedAmount: true },
    }),
    prismaTenant.housekeepingTask.count({ where: { tenantId, status: { in: ['PENDING', 'IN_PROGRESS'] } } }),
    prismaTenant.inventoryBatch.findMany({
      where: { tenantId, availableQty: { gt: 0 } },
      select: { availableQty: true, purchaseRate: true, sellingRate: true, expiryDate: true, status: true },
    }),
    prismaTenant.product.findMany({
      where: { tenantId, isActive: true },
      select: { reorderLevel: true, batches: { where: { availableQty: { gt: 0 } }, select: { availableQty: true } } },
    }),
    prismaTenant.purchaseRequest.count({ where: { tenantId, status: 'PENDING_APPROVAL' } }),
    prismaTenant.purchaseOrder.count({ where: { tenantId, status: { in: ['ISSUED', 'PARTIALLY_RECEIVED'] } } }),
    Promise.all([
      prismaTenant.employee.count({ where: { tenantId, status: 'ACTIVE', ...deptFilter } }),
      prismaTenant.user.count({
        where: { tenantId, isActive: true, roles: { none: { role: { name: 'PATIENT' } } } },
      }),
    ]).then(([empCount, staffUsersCount]) =>
      filter.departmentId ? empCount : Math.max(empCount, staffUsersCount)
    ),
    Promise.all([
      prismaTenant.attendance.count({
        where: { employee: { tenantId }, date: dateWhere || { gte: todayStart }, status: 'PRESENT' },
      }),
      prismaTenant.doctor.count({
        where: { isActive: true, branch: { hospital: { tenantId } } },
      }),
      prismaTenant.leaveRequest.count({
        where: {
          employee: { tenantId },
          status: 'APPROVED',
          startDate: { lte: todayStart },
          endDate: { gte: todayStart },
        },
      }),
    ]).then(([attCount, docCount, approvedLeaveToday]) =>
      Math.max(attCount, Math.max(0, docCount - approvedLeaveToday))
    ),
    prismaTenant.leaveRequest.count({
      where: { employee: { tenantId }, status: 'APPROVED', ...(dateWhere ? { startDate: dateWhere } : {}) },
    }),
    options.includeWorkforceFinancials
      ? prismaTenant.payslip.aggregate({
          where: { employee: { tenantId }, ...(dateWhere ? { createdAt: dateWhere } : {}) },
          _sum: { netPay: true },
        })
      : Promise.resolve({ _sum: { netPay: 0 } }),
    prismaTenant.queue.findMany({
      where: {
        tenantId,
        ...branchFilter,
        ...deptFilter,
        ...deptFilter,
        ...(dateWhere ? { queueDate: dateWhere } : {}),
      },
      select: { checkInTime: true, consultStartTime: true },
    }),
    prismaTenant.admission.findMany({
      where: {
        tenantId,
        status: 'DISCHARGED',
        actualDischargeDate: { not: null },
        ...branchFilter,
        ...deptFilter,
        ...(dateWhere ? { actualDischargeDate: dateWhere } : {}),
      },
      select: { admissionDate: true, actualDischargeDate: true },
    }),
    prismaTenant.investigationOrder.findMany({
      where: {
        tenantId,
        status: { in: ['COMPLETED', 'RESULT_AVAILABLE'] },
        ...(dateWhere ? { createdAt: dateWhere } : {}),
      },
      select: { createdAt: true, updatedAt: true },
    }),
    prismaTenant.encounter.findMany({
      where: {
        tenantId,
        ...branchFilter,
        ...deptFilter,
        ...(dateWhere ? { createdAt: dateWhere } : {}),
      },
      select: { departmentId: true },
    }),
  ]);

  const totalBilled = execRevenue.billedRevenue;
  const totalCollected = execRevenue.collectedRevenue;
  const totalDiscounts = execRevenue.totalDiscounts;
  const totalRefunds = execRevenue.totalRefunded;
  const netCollections = execRevenue.netCollections;
  const outstandingReceivables = execRevenue.outstandingBalance;
  const advanceBalances = execRevenue.advancePaymentsTotal;
  const insuranceReceivables = roundMoney(
    Number(claimsPendingAgg._sum.approvedAmount || claimsPendingAgg._sum.claimedAmount || 0)
  );

  const occupancyRatePercent = totalBeds > 0 ? Number(((occupiedBeds / totalBeds) * 100).toFixed(1)) : 0;

  const validQueueRows = queueRows.filter((q: any) => q.checkInTime && q.consultStartTime);
  let avgWaitingTimeMinutes: number | null = null;
  if (validQueueRows.length > 0) {
    const totalWait = validQueueRows.reduce((sum: number, q: any) => {
      const diff = (new Date(q.consultStartTime).getTime() - new Date(q.checkInTime).getTime()) / 60000;
      return sum + Math.max(0, diff);
    }, 0);
    avgWaitingTimeMinutes = Number((totalWait / validQueueRows.length).toFixed(1));
  }

  let averageLengthOfStayDays = 0;
  if (dischargedAdmissions.length > 0) {
    const totalDays = dischargedAdmissions.reduce((sum: number, a: any) => {
      const days = Math.max(
        1,
        (new Date(a.actualDischargeDate).getTime() - new Date(a.admissionDate).getTime()) / (1000 * 60 * 60 * 24)
      );
      return sum + days;
    }, 0);
    averageLengthOfStayDays = Number((totalDays / dischargedAdmissions.length).toFixed(1));
  }

  let diagnosticsTatMinutes = 0;
  if (completedOrders.length > 0) {
    const totalTat = completedOrders.reduce((sum: number, o: any) => {
      return sum + Math.max(0, (new Date(o.updatedAt).getTime() - new Date(o.createdAt).getTime()) / 60000);
    }, 0);
    diagnosticsTatMinutes = Math.round(totalTat / completedOrders.length);
  }

  const now = new Date();
  const ninetyDays = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000);
  let inventoryValuation = 0;
  let expiringBatches = 0;
  let expiredBatches = 0;
  for (const b of batches) {
    inventoryValuation = roundMoney(inventoryValuation + b.availableQty * (b.purchaseRate || b.sellingRate || 0));
    const exp = new Date(b.expiryDate);
    if (exp <= now || b.status === 'EXPIRED') expiredBatches++;
    else if (exp <= ninetyDays) expiringBatches++;
  }
  const lowStockItems = lowStockProducts.filter((p: any) => {
    const qty = p.batches.reduce((s: number, b: any) => s + b.availableQty, 0);
    return qty <= p.reorderLevel;
  }).length;

  const deptCounts = new Map<string, number>();
  for (const e of deptEncounters) {
    if (e.departmentId) deptCounts.set(e.departmentId, (deptCounts.get(e.departmentId) || 0) + 1);
  }
  const deptIds = Array.from(deptCounts.keys());
  const deptNames = deptIds.length
    ? await prismaTenant.department.findMany({
        where: { id: { in: deptIds } },
        select: { id: true, name: true },
      })
    : [];
  const deptMap = new Map(deptNames.map((d: any) => [d.id, d.name]));

  return {
    hospitalOverview: {
      totalRegisteredPatients: totalPatients,
      newPatientRegistrations: newPatients,
      newRegistrationsDeltaPercent: pctDelta(newPatients, prevNewPatients),
      appointmentsCount: todayAppointments,
      completedConsultations,
      currentAdmissions: activeAdmissions,
      totalBeds,
      occupiedBeds,
      occupancyRatePercent,
      discharges,
      emergencyVisits,
      departmentActivity: deptIds.map((departmentId) => ({
        departmentId,
        departmentName: deptMap.get(departmentId) || 'Unassigned',
        encounterCount: deptCounts.get(departmentId) || 0,
      })),
    },
    financialOverview: {
      totalBilledRevenue: totalBilled,
      totalCollectedRevenue: totalCollected,
      netCollections,
      outstandingReceivables,
      refunds: totalRefunds,
      discounts: totalDiscounts,
      advanceBalances,
      insuranceReceivables,
      collectionRatioPercent: totalBilled > 0 ? Number(((totalCollected / totalBilled) * 100).toFixed(1)) : 0,
    },
    operationalOverview: {
      averageWaitingTimeMinutes: avgWaitingTimeMinutes,
      averageLengthOfStayDays,
      bedUtilizationPercent: occupancyRatePercent,
      diagnosticsTatMinutes,
      pendingOperationalTasks: pendingTasksCount,
      diagnosticWorkload: completedOrders.length,
    },
    inventoryOverview: {
      currentInventoryValuation: inventoryValuation,
      lowStockItems,
      expiringBatches,
      expiredStockBatches: expiredBatches,
      pendingProcurementCount: pendingPRs + pendingPOs,
    },
    workforceOverview: {
      activeEmployees,
      attendancePresentCount: attendanceToday,
      approvedLeavesCount: leavesApproved,
      payrollExpenditure: options.includeWorkforceFinancials
        ? roundMoney(Number(payslipAgg._sum.netPay || 0))
        : null,
      payrollAccessRestricted: !options.includeWorkforceFinancials,
    },
    definitions: {
      totalBilledRevenue: 'Sum of grossTotal for non-cancelled bills in period',
      totalCollectedRevenue: 'Sum of paidAmount across non-cancelled bills (distinct from billed revenue)',
      netCollections: 'totalCollectedRevenue minus completed refunds',
      averageWaitingTimeMinutes: 'Mean (consultStartTime - checkInTime) for queue entries with both timestamps',
      averageLengthOfStayDays: 'Mean max(1, actualDischargeDate - admissionDate) for discharged admissions',
      infectionRatePercent: 'Not Tracked (HAI surveillance not enabled)',
    },
    extensionPoints: ANALYTICS_EXTENSION_POINTS,
  };
}

// ============================================================================
// 2. FINANCIAL ANALYTICS (Reconciles with Billing & GL)
// ============================================================================
export async function getFinancialAnalytics(
  prismaTenant: any,
  tenantId: string,
  filter: AnalyticsFilter,
  granularity: 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'annual' = 'daily'
) {
  const dateWhere = buildDateWhere(filter.from, filter.to);
  const branchFilter = filter.branchId ? { branchId: filter.branchId } : {};
  const billDeptFilter = filter.departmentId ? { encounter: { departmentId: filter.departmentId } } : {};

  const [bills, payments, refunds, claimSettlements, creditNoteSettings, claims, glLines] = await Promise.all([
    prismaTenant.bill.findMany({
      where: {
        tenantId,
        ...(dateWhere ? { billDate: dateWhere } : {}),
        ...branchFilter,
        ...billDeptFilter,
      },
      select: {
        id: true,
        billNumber: true,
        billType: true,
        status: true,
        billDate: true,
        grossTotal: true,
        paidAmount: true,
        totalDiscount: true,
        patientId: true,
        encounter: {
          select: {
            departmentId: true,
            department: { select: { name: true } },
            doctorId: true,
            doctor: { select: { user: { select: { firstName: true, lastName: true } } } },
          },
        },
        items: { select: { sourceModule: true, lineTotal: true } },
      },
    }),
    prismaTenant.payment.findMany({
      where: {
        tenantId,
        status: { in: ['SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED'] },
        ...(filter.branchId || filter.departmentId || dateWhere
          ? {
              bill: {
                status: { not: 'CANCELLED' },
                ...branchFilter,
                ...billDeptFilter,
                ...(dateWhere ? { billDate: dateWhere } : {}),
              },
            }
          : {}),
      },
      select: {
        id: true,
        billId: true,
        paymentMethod: true,
        paymentType: true,
        status: true,
        amount: true,
        paymentDate: true,
        refunds: { select: { amount: true, status: true } },
      },
    }),
    prismaTenant.refund.findMany({
      where: {
        tenantId,
        status: 'COMPLETED',
        ...(filter.branchId || filter.departmentId || dateWhere
          ? {
              payment: {
                bill: {
                  ...branchFilter,
                  ...billDeptFilter,
                  ...(dateWhere ? { billDate: dateWhere } : {}),
                },
              },
            }
          : {}),
      },
      select: { amount: true, refundMethod: true, status: true, createdAt: true },
    }),
    prismaTenant.claimSettlement
      .findMany({
        where: {
          claim: {
            tenantId,
            ...(filter.branchId || filter.departmentId || dateWhere
              ? {
                  bill: {
                    ...branchFilter,
                    ...billDeptFilter,
                    ...(dateWhere ? { billDate: dateWhere } : {}),
                  },
                }
              : {}),
          },
        },
        select: { amount: true },
      })
      .catch(() => []),
    prismaTenant.systemSetting.findMany({
      where: {
        tenantId,
        key: { startsWith: 'credit_note_' },
        ...(dateWhere ? { createdAt: dateWhere } : {}),
      },
      select: { value: true, createdAt: true },
    }),
    prismaTenant.claim.findMany({
      where: { tenantId, ...(dateWhere ? { submissionDate: dateWhere } : {}) },
      select: { status: true, claimedAmount: true, approvedAmount: true },
    }),
    prismaTenant.journalLine.findMany({
      where: {
        journal: {
          is: {
            tenantId,
            status: 'POSTED',
            ...(dateWhere ? { date: dateWhere } : {}),
          },
        },
      },
      select: {
        debit: true,
        credit: true,
        account: { select: { accountType: true, accountName: true } },
      },
    }),
  ]);

  const activeBills = bills.filter((b: any) =>
    ['INVOICED', 'FINALIZED', 'PARTIALLY_PAID', 'PAID'].includes(b.status)
  );
  const cancelledBills = bills.filter((b: any) => b.status === 'CANCELLED');

  const reconciled = reconcileRevenueMetrics({
    bills: activeBills,
    payments,
    refunds,
    claimSettlements,
  });
  const billedRevenue = reconciled.billedRevenue;
  const collectedFromBills = reconciled.collectedRevenue;
  const totalDiscounts = reconciled.totalDiscounts;
  const totalRefunded = reconciled.totalRefunded;
  const totalAdvances = reconciled.advancePaymentsTotal;
  const totalCollectedPayments = roundMoney(
    Object.entries(reconciled.byPaymentMethod)
      .filter(([method]) => method !== 'INSURANCE')
      .reduce((s, [, amt]) => s + amt, 0)
  );
  const byPaymentMethod = { ...reconciled.byPaymentMethod };
  if (byPaymentMethod['INSURANCE'] > 0) {
    byPaymentMethod['INSURANCE'] = roundMoney(byPaymentMethod['INSURANCE']);
  }

  const byBillType: Record<string, { count: number; billed: number; collected: number; outstanding: number }> = {};
  const byDepartment: Record<string, { department: string; billed: number; collected: number }> = {};
  const byDoctor: Record<string, { doctorName: string; billed: number; count: number }> = {};
  const byService: Record<string, number> = {};
  const ageing = { current_0_30: 0, days_31_60: 0, days_61_90: 0, over_90: 0 };
  const periodBuckets: Record<string, { period: string; billed: number; collected: number }> = {};
  const nowMs = Date.now();

  const bucketKey = (d: Date): string => {
    const iso = toIstDateKey(d);
    if (granularity === 'daily') return iso;
    if (granularity === 'monthly') return iso.slice(0, 7);
    if (granularity === 'annual') return iso.slice(0, 4);
    if (granularity === 'quarterly') {
      const m = Number(iso.slice(5, 7));
      const q = Math.floor((m - 1) / 3) + 1;
      return `${iso.slice(0, 4)}-Q${q}`;
    }
    const [y, m, dayNum] = iso.split('-').map(Number);
    const copy = new Date(Date.UTC(y, m - 1, dayNum));
    const day = copy.getUTCDay() || 7;
    copy.setUTCDate(copy.getUTCDate() - day + 1);
    return copy.toISOString().slice(0, 10);
  };

  let partiallyPaidCount = reconciled.partiallyPaidCount;
  let outstandingCount = reconciled.outstandingCount;
  const totalOutstanding = reconciled.outstandingBalance;

  for (const b of activeBills) {
    const gross = Math.max(0, b.grossTotal || 0);
    const paid = Math.min(gross, Math.max(0, b.paidAmount || 0));
    const out = Math.max(0, roundMoney(gross - paid));

    if (!byBillType[b.billType]) {
      byBillType[b.billType] = { count: 0, billed: 0, collected: 0, outstanding: 0 };
    }
    byBillType[b.billType].count += 1;
    byBillType[b.billType].billed = roundMoney(byBillType[b.billType].billed + gross);
    byBillType[b.billType].collected = roundMoney(byBillType[b.billType].collected + paid);
    byBillType[b.billType].outstanding = roundMoney(byBillType[b.billType].outstanding + out);

    if (out > 0) {
      const ageDays = Math.floor((nowMs - new Date(b.billDate).getTime()) / (1000 * 60 * 60 * 24));
      if (ageDays <= 30) ageing.current_0_30 = roundMoney(ageing.current_0_30 + out);
      else if (ageDays <= 60) ageing.days_31_60 = roundMoney(ageing.days_31_60 + out);
      else if (ageDays <= 90) ageing.days_61_90 = roundMoney(ageing.days_61_90 + out);
      else ageing.over_90 = roundMoney(ageing.over_90 + out);
    }

    const pKey = bucketKey(new Date(b.billDate));
    if (!periodBuckets[pKey]) periodBuckets[pKey] = { period: pKey, billed: 0, collected: 0 };
    periodBuckets[pKey].billed = roundMoney(periodBuckets[pKey].billed + gross);
    periodBuckets[pKey].collected = roundMoney(periodBuckets[pKey].collected + paid);

    if (b.encounter?.departmentId) {
      const did = b.encounter.departmentId;
      if (!byDepartment[did]) {
        byDepartment[did] = { department: b.encounter.department?.name || 'Unknown', billed: 0, collected: 0 };
      }
      byDepartment[did].billed = roundMoney(byDepartment[did].billed + gross);
      byDepartment[did].collected = roundMoney(byDepartment[did].collected + paid);
    }

    if (b.encounter?.doctorId) {
      const docId = b.encounter.doctorId;
      const u = b.encounter.doctor?.user;
      const docName = u ? `Dr. ${u.firstName} ${u.lastName}`.trim() : 'Doctor';
      if (!byDoctor[docId]) byDoctor[docId] = { doctorName: docName, billed: 0, count: 0 };
      byDoctor[docId].billed = roundMoney(byDoctor[docId].billed + gross);
      byDoctor[docId].count += 1;
    }

    for (const item of b.items || []) {
      const mod = item.sourceModule || 'GENERAL';
      byService[mod] = roundMoney((byService[mod] || 0) + (item.lineTotal || 0));
    }
  }

  let creditNoteTotal = 0;
  let creditNoteCount = 0;
  for (const cn of creditNoteSettings) {
    try {
      const parsed = JSON.parse(cn.value);
      creditNoteCount++;
      creditNoteTotal = roundMoney(creditNoteTotal + Number(parsed.amount || 0));
    } catch {
      // ignore malformed setting
    }
  }

  let glRevenue = 0;
  let glExpense = 0;
  for (const line of glLines) {
    if (line.account?.accountType === 'REVENUE') {
      glRevenue = roundMoney(glRevenue + (line.credit || 0) - (line.debit || 0));
    } else if (line.account?.accountType === 'EXPENSE') {
      glExpense = roundMoney(glExpense + (line.debit || 0) - (line.credit || 0));
    }
  }

  const insuranceReceivables = roundMoney(
    claims
      .filter((c: any) => ['SUBMITTED', 'UNDER_REVIEW', 'APPROVED'].includes(c.status))
      .reduce((s: number, c: any) => s + Number(c.approvedAmount ?? c.claimedAmount ?? 0), 0)
  );

  return {
    summary: {
      totalBills: activeBills.length,
      cancelledBillsCount: cancelledBills.length,
      billedRevenue,
      collectedRevenue: collectedFromBills,
      paymentReceiptsTotal: totalCollectedPayments,
      overpaidCreditTotal: reconciled.overpaidCreditTotal,
      netCollections: reconciled.netCollections,
      outstandingBalance: totalOutstanding,
      outstandingCount,
      partiallyPaidCount,
      totalDiscounts,
      totalRefunded,
      creditNoteCount,
      creditNoteTotal,
      advancePaymentsTotal: totalAdvances,
      insuranceReceivables,
    },
    revenueTrends: Object.values(periodBuckets).sort((a, b) => a.period.localeCompare(b.period)),
    byBillType,
    byDepartment: Object.values(byDepartment),
    byDoctor: Object.values(byDoctor),
    byService,
    byPaymentMethod,
    ageing,
    generalLedger: {
      postedRevenue: glRevenue,
      postedExpense: glExpense,
      netOperatingSurplus: glLines.length > 0 ? roundMoney(glRevenue - glExpense) : null,
      hasPostedExpenses: glExpense > 0,
      note: glExpense === 0 ? 'No posted EXPENSE journal lines in selected range; net surplus omitted/incomplete' : undefined,
    },
  };
}

// ============================================================================
// 3. PATIENT, OPD & IPD ANALYTICS
// ============================================================================
export async function getPatientAnalytics(prismaTenant: any, tenantId: string, filter: AnalyticsFilter) {
  const dateWhere = buildDateWhere(filter.from, filter.to);
  const branchFilter = filter.branchId ? { branchId: filter.branchId } : {};
  const deptFilter = filter.departmentId ? { departmentId: filter.departmentId } : {};
  const patientScopeFilter =
    filter.departmentId || filter.branchId
      ? {
          OR: [
            { appointments: { some: { ...branchFilter, ...deptFilter } } },
            { encounters: { some: { ...branchFilter, ...deptFilter } } },
            { admissions: { some: { ...branchFilter, ...deptFilter } } },
          ],
        }
      : {};
  const [patients, encounters, followUps, queueRows] = await Promise.all([
    prismaTenant.patient.findMany({
      where: {
        tenantId,
        mergedIntoPatientId: null,
        OR: [{ registrationSource: null }, { registrationSource: { not: 'PHARMACY_WALK_IN' } }],
        ...patientScopeFilter,
      },
      select: { id: true, dateOfBirth: true, gender: true, createdAt: true },
    }),
    prismaTenant.encounter.findMany({
      where: {
        tenantId,
        ...branchFilter,
        ...deptFilter,
        ...(dateWhere ? { createdAt: dateWhere } : {}),
      },
      select: { patientId: true, departmentId: true, createdAt: true },
    }),
    prismaTenant.followUp.findMany({
      where: {
        encounter: { tenantId, ...branchFilter, ...deptFilter },
        ...(dateWhere ? { createdAt: dateWhere } : {}),
      },
      select: { status: true },
    }),
    prismaTenant.queue.findMany({
      where: {
        tenantId,
        ...branchFilter,
        ...deptFilter,
        ...(dateWhere ? { queueDate: dateWhere } : {}),
      },
      select: { checkInTime: true, consultStartTime: true },
    }),
  ]);

  const ageGroups = { '0-12': 0, '13-18': 0, '19-35': 0, '36-60': 0, '60+': 0, unknown: 0 };
  const nowYear = new Date().getUTCFullYear();
  let newRegistrations = 0;

  for (const p of patients) {
    if (!filter.from || (new Date(p.createdAt) >= filter.from && (!filter.to || new Date(p.createdAt) <= filter.to))) {
      newRegistrations++;
    }
    if (!p.dateOfBirth) {
      ageGroups.unknown++;
    } else {
      const age = nowYear - new Date(p.dateOfBirth).getUTCFullYear();
      if (age <= 12) ageGroups['0-12']++;
      else if (age <= 18) ageGroups['13-18']++;
      else if (age <= 35) ageGroups['19-35']++;
      else if (age <= 60) ageGroups['36-60']++;
      else ageGroups['60+']++;
    }
  }

  const visitCounts = new Map<string, number>();
  for (const e of encounters) {
    visitCounts.set(e.patientId, (visitCounts.get(e.patientId) || 0) + 1);
  }
  const returningPatients = Array.from(visitCounts.values()).filter((c) => c > 1).length;
  const singleVisitPatients = Array.from(visitCounts.values()).filter((c) => c === 1).length;

  const followUpCompleted = followUps.filter((f: any) => f.status === 'COMPLETED').length;
  const followUpCompletionRate =
    followUps.length > 0 ? Number(((followUpCompleted / followUps.length) * 100).toFixed(1)) : 0;

  const validPatQueue = queueRows.filter((q: any) => q.checkInTime && q.consultStartTime);
  let avgWaitingTimeMinutes: number | null = null;
  if (validPatQueue.length > 0) {
    const totalWait = validPatQueue.reduce((s: number, q: any) => {
      return s + Math.max(0, (new Date(q.consultStartTime).getTime() - new Date(q.checkInTime).getTime()) / 60000);
    }, 0);
    avgWaitingTimeMinutes = Number((totalWait / validPatQueue.length).toFixed(1));
  }

  return {
    totalPatients: patients.length,
    newRegistrations: filter.from ? newRegistrations : patients.length,
    uniqueVisitingPatients: visitCounts.size,
    singleVisitPatients,
    returningPatients,
    ageGroupDistribution: ageGroups,
    followUpsTotal: followUps.length,
    followUpsCompleted: followUpCompleted,
    followUpCompletionRatePercent: followUpCompletionRate,
    averageWaitingTimeMinutes: avgWaitingTimeMinutes,
  };
}

export async function getOpdAnalytics(prismaTenant: any, tenantId: string, filter: AnalyticsFilter) {
  const dateWhere = buildDateWhere(filter.from, filter.to);
  const branchFilter = filter.branchId ? { branchId: filter.branchId } : {};
  const deptFilter = filter.departmentId ? { departmentId: filter.departmentId } : {};

  const [appointments, queueEntries, encounters] = await Promise.all([
    prismaTenant.appointment.findMany({
      where: { tenantId, ...branchFilter, ...deptFilter, ...(dateWhere ? { appointmentDate: dateWhere } : {}) },
      select: { status: true, type: true, appointmentDate: true, departmentId: true, doctorId: true },
    }),
    prismaTenant.queue.findMany({
      where: { tenantId, ...branchFilter, ...deptFilter, ...(dateWhere ? { queueDate: dateWhere } : {}) },
      select: { appointmentId: true, status: true, checkInTime: true, consultStartTime: true, consultEndTime: true },
    }),
    prismaTenant.encounter.findMany({
      where: { tenantId, type: 'OPD', ...branchFilter, ...deptFilter, ...(dateWhere ? { createdAt: dateWhere } : {}) },
      select: {
        id: true,
        createdAt: true,
        department: { select: { name: true } },
        doctor: { select: { user: { select: { firstName: true, lastName: true } } } },
      },
    }),
  ]);

  const totalAppointments = appointments.length;
  const cancelledCount = appointments.filter((a: any) => a.status === 'CANCELLED').length;
  const noShowCount = appointments.filter((a: any) => a.status === 'NO_SHOW').length;
  const completedAppts = appointments.filter((a: any) => a.status === 'COMPLETED').length;

  const walkIns = queueEntries.filter((q: any) => !q.appointmentId).length;
  const scheduledCheckIns = queueEntries.filter((q: any) => Boolean(q.appointmentId)).length;

  const withWait = queueEntries.filter((q: any) => q.checkInTime && q.consultStartTime);
  const avgWaitMinutes =
    withWait.length > 0
      ? Number(
          (
            withWait.reduce(
              (s: number, q: any) =>
                s + Math.max(0, (new Date(q.consultStartTime).getTime() - new Date(q.checkInTime).getTime()) / 60000),
              0
            ) / withWait.length
          ).toFixed(1)
        )
      : null;

  const withConsult = queueEntries.filter((q: any) => q.consultStartTime && q.consultEndTime);
  const avgConsultMinutes =
    withConsult.length > 0
      ? Number(
          (
            withConsult.reduce(
              (s: number, q: any) =>
                s + Math.max(0, (new Date(q.consultEndTime).getTime() - new Date(q.consultStartTime).getTime()) / 60000),
              0
            ) / withConsult.length
          ).toFixed(1)
        )
      : null;

  const peakHours = new Array(24).fill(0);
  const byDepartment: Record<string, number> = {};
  const byDoctor: Record<string, number> = {};
  for (const e of encounters) {
    peakHours[getIstHour(new Date(e.createdAt))]++;
    const deptName = e.department?.name || 'General';
    byDepartment[deptName] = (byDepartment[deptName] || 0) + 1;
    const docName = e.doctor?.user ? `Dr. ${e.doctor.user.firstName} ${e.doctor.user.lastName}` : 'Unassigned';
    byDoctor[docName] = (byDoctor[docName] || 0) + 1;
  }

  return {
    totalOpdVisits: encounters.length,
    totalAppointments,
    completedAppointments: completedAppts,
    appointmentUtilizationPercent:
      totalAppointments > 0 ? Number(((completedAppts / totalAppointments) * 100).toFixed(1)) : 0,
    cancellationRatePercent: totalAppointments > 0 ? Number(((cancelledCount / totalAppointments) * 100).toFixed(1)) : 0,
    noShowRatePercent: totalAppointments > 0 ? Number(((noShowCount / totalAppointments) * 100).toFixed(1)) : 0,
    walkInVisits: walkIns,
    scheduledVisits: scheduledCheckIns,
    averageWaitingTimeMinutes: avgWaitMinutes,
    averageConsultationDurationMinutes: avgConsultMinutes,
    byDepartment,
    byDoctor,
    peakHourDistribution: peakHours.map((count, hour) => ({ hour, count })),
  };
}

export async function getIpdAnalytics(prismaTenant: any, tenantId: string, filter: AnalyticsFilter) {
  const dateWhere = buildDateWhere(filter.from, filter.to);
  const branchFilter = filter.branchId ? { branchId: filter.branchId } : {};
  const deptFilter = filter.departmentId ? { departmentId: filter.departmentId } : {};

  const [beds, currentAdmissionsCount, dischargedAdmissions, allAdmissionsForReadmission] = await Promise.all([
    prismaTenant.bed.findMany({
      where: {
        ward: {
          tenantId,
          ...(filter.branchId ? { branchId: filter.branchId } : {}),
          ...(filter.departmentId ? { departmentId: filter.departmentId } : {}),
        },
      },
      select: { status: true, ward: { select: { id: true, name: true, wardType: true } } },
    }),
    prismaTenant.admission.count({
      where: {
        tenantId,
        status: { in: ['ADMITTED', 'TRANSFERRED', 'DISCHARGE_PLANNED'] },
        ...branchFilter,
        ...deptFilter,
      },
    }),
    prismaTenant.admission.findMany({
      where: {
        tenantId,
        status: 'DISCHARGED',
        actualDischargeDate: dateWhere || { not: null },
        ...branchFilter,
        ...deptFilter,
      },
      select: {
        id: true,
        patientId: true,
        admissionDate: true,
        actualDischargeDate: true,
      },
    }),
    prismaTenant.admission.findMany({
      where: { tenantId, status: 'DISCHARGED', actualDischargeDate: { not: null } },
      select: { patientId: true, admissionDate: true, actualDischargeDate: true },
      orderBy: { admissionDate: 'asc' },
    }),
  ]);

  const totalBeds = beds.length;
  const occupiedBeds = beds.filter((b: any) => b.status === 'OCCUPIED').length;
  const availableBeds = beds.filter((b: any) => b.status === 'AVAILABLE').length;
  const wardMap: Record<string, { wardName: string; type: string; total: number; occupied: number; available: number }> = {};

  for (const b of beds) {
    const wid = b.ward?.id || 'unknown';
    if (!wardMap[wid]) {
      wardMap[wid] = {
        wardName: b.ward?.name || 'Ward',
        type: b.ward?.wardType || 'GENERAL',
        total: 0,
        occupied: 0,
        available: 0,
      };
    }
    wardMap[wid].total++;
    if (b.status === 'OCCUPIED') wardMap[wid].occupied++;
    if (b.status === 'AVAILABLE') wardMap[wid].available++;
  }

  const icuBeds = beds.filter((b: any) => b.ward?.wardType === 'ICU');
  const icuOccupied = icuBeds.filter((b: any) => b.status === 'OCCUPIED').length;

  // Distinct admission records prevent double-counting transfers
  const currentAdmissions = currentAdmissionsCount;
  const discharged = dischargedAdmissions.filter((a: any) => a.actualDischargeDate);
  const alosDays =
    discharged.length > 0
      ? Number(
          (
            discharged.reduce(
              (s: number, a: any) =>
                s + Math.max(1, (new Date(a.actualDischargeDate).getTime() - new Date(a.admissionDate).getTime()) / 86400000),
              0
            ) / discharged.length
          ).toFixed(1)
        )
      : 0;

  // 30-day readmissions per patient
  const byPatient = new Map<string, Array<{ admissionDate: Date; actualDischargeDate: Date }>>();
  for (const a of allAdmissionsForReadmission) {
    const list = byPatient.get(a.patientId) || [];
    list.push({ admissionDate: new Date(a.admissionDate), actualDischargeDate: new Date(a.actualDischargeDate) });
    byPatient.set(a.patientId, list);
  }
  let readmissions30d = 0;
  for (const list of byPatient.values()) {
    for (let i = 1; i < list.length; i++) {
      const gapDays = (list[i].admissionDate.getTime() - list[i - 1].actualDischargeDate.getTime()) / 86400000;
      if (gapDays >= 0 && gapDays <= 30) readmissions30d++;
    }
  }

  return {
    currentAdmissions,
    dischargesCount: discharged.length,
    totalBeds,
    availableBeds,
    occupiedBeds,
    bedOccupancyPercent: totalBeds > 0 ? Number(((occupiedBeds / totalBeds) * 100).toFixed(1)) : 0,
    icuOccupancyPercent: icuBeds.length > 0 ? Number(((icuOccupied / icuBeds.length) * 100).toFixed(1)) : 0,
    averageLengthOfStayDays: alosDays,
    readmissionsWithin30Days: readmissions30d,
    readmissionRatePercent:
      allAdmissionsForReadmission.length > 0
        ? Number(((readmissions30d / allAdmissionsForReadmission.length) * 100).toFixed(1))
        : 0,
    wardOccupancy: Object.values(wardMap).map((w) => ({
      ...w,
      occupancyPercent: w.total > 0 ? Number(((w.occupied / w.total) * 100).toFixed(1)) : 0,
    })),
  };
}

// ============================================================================
// 4. CLINICAL, DIAGNOSTICS & SPECIALIZED DEPTS
// ============================================================================
export async function getClinicalQualityAnalytics(prismaTenant: any, tenantId: string, filter: AnalyticsFilter) {
  const dateWhere = buildDateWhere(filter.from, filter.to);
  const [
    encountersCount,
    emergencyCount,
    icuFlowsheetsCount,
    surgeriesCount,
    marCount,
    dischargedCount,
    dischargeSummariesCount,
    criticalAcks,
  ] = await Promise.all([
    prismaTenant.encounter.count({ where: { tenantId, ...(dateWhere ? { createdAt: dateWhere } : {}) } }),
    prismaTenant.encounter.count({ where: { tenantId, type: 'EMERGENCY', ...(dateWhere ? { createdAt: dateWhere } : {}) } }),
    prismaTenant.iCUFlowsheet.count({ where: { encounter: { tenantId }, ...(dateWhere ? { recordedAt: dateWhere } : {}) } }),
    prismaTenant.surgerySchedule.count({ where: { request: { tenantId }, ...(dateWhere ? { scheduledStart: dateWhere } : {}) } }),
    prismaTenant.medicationAdministration.count({ where: { order: { admission: { tenantId } }, status: 'GIVEN', ...(dateWhere ? { actualTime: dateWhere } : {}) } }),
    prismaTenant.admission.count({ where: { tenantId, status: 'DISCHARGED', ...(dateWhere ? { actualDischargeDate: dateWhere } : {}) } }),
    prismaTenant.dischargeSummary.count({ where: { admission: { tenantId }, ...(dateWhere ? { createdAt: dateWhere } : {}) } }),
    prismaTenant.criticalResult.findMany({
      where: { tenantId, status: 'ACKNOWLEDGED', ...(dateWhere ? { createdAt: dateWhere } : {}) },
      select: { createdAt: true, acknowledgments: { select: { createdAt: true }, take: 1 } },
    }),
  ]);

  let avgCriticalAckMinutes: number | null = null;
  const ackDurations: number[] = [];
  for (const cr of criticalAcks) {
    if (cr.acknowledgments?.[0]?.createdAt) {
      ackDurations.push(
        Math.max(0, (new Date(cr.acknowledgments[0].createdAt).getTime() - new Date(cr.createdAt).getTime()) / 60000)
      );
    }
  }
  if (ackDurations.length > 0) {
    avgCriticalAckMinutes = Number((ackDurations.reduce((a, b) => a + b, 0) / ackDurations.length).toFixed(1));
  }

  return {
    encounterVolume: encountersCount,
    emergencyWorkload: emergencyCount,
    icuFlowsheetEntries: icuFlowsheetsCount,
    surgeryVolume: surgeriesCount,
    medicationAdministrations: marCount,
    dischargeSummaryCompletionPercent:
      dischargedCount > 0 ? Number(((dischargeSummariesCount / dischargedCount) * 100).toFixed(1)) : 0,
    criticalResultAckAverageMinutes: avgCriticalAckMinutes,
    clinicalDisclaimer:
      'Operational volume and turnaround indicators only; not a validated clinical outcome or risk score.',
  };
}

export async function getDiagnosticsDetailedAnalytics(prismaTenant: any, tenantId: string, filter: AnalyticsFilter) {
  const dateWhere = buildDateWhere(filter.from, filter.to);
  const [labItems, samples, qcSettings, criticalResults, studies, radAmendments] = await Promise.all([
    prismaTenant.investigationOrderItem.findMany({
      where: { category: 'LABORATORY', order: { tenantId, ...(dateWhere ? { createdAt: dateWhere } : {}) } },
      select: { status: true, service: { select: { category: { select: { name: true } } } } },
    }),
    prismaTenant.labSample.findMany({
      where: { tenantId, ...(dateWhere ? { createdAt: dateWhere } : {}) },
      select: { status: true, createdAt: true, updatedAt: true, collectionTime: true },
    }),
    prismaTenant.systemSetting.findMany({
      where: { tenantId, key: { startsWith: 'lab_qc_' } },
      select: { value: true },
    }),
    prismaTenant.criticalResult.findMany({
      where: { tenantId, ...(dateWhere ? { createdAt: dateWhere } : {}) },
      select: { status: true },
    }),
    prismaTenant.radiologyStudy.findMany({
      where: { tenantId, ...(dateWhere ? { createdAt: dateWhere } : {}) },
      select: { modality: true, status: true, createdAt: true, updatedAt: true },
    }),
    prismaTenant.auditLog.count({
      where: { tenantId, action: 'RADIOLOGY_REPORT_AMENDED', ...(dateWhere ? { createdAt: dateWhere } : {}) },
    }),
  ]);

  const byCategory: Record<string, number> = {};
  for (const i of labItems) {
    const cat = i.service?.category?.name || 'General Lab';
    byCategory[cat] = (byCategory[cat] || 0) + 1;
  }

  const labByStatus: Record<string, number> = {};
  const tatMins: number[] = [];
  for (const s of samples) {
    labByStatus[s.status] = (labByStatus[s.status] || 0) + 1;
    if (s.status === 'COMPLETED' || s.status === 'VERIFIED') {
      tatMins.push(Math.max(0, (new Date(s.updatedAt).getTime() - new Date(s.createdAt).getTime()) / 60000));
    }
  }

  let qcPassed = 0;
  let qcFailed = 0;
  for (const q of qcSettings) {
    try {
      const parsed = JSON.parse(q.value);
      if (parsed.status === 'PASS' || parsed.passed === true) qcPassed++;
      else qcFailed++;
    } catch {
      // ignore
    }
  }

  const radByModality: Record<string, number> = {};
  const radByStatus: Record<string, number> = {};
  for (const st of studies) {
    radByModality[st.modality] = (radByModality[st.modality] || 0) + 1;
    radByStatus[st.status] = (radByStatus[st.status] || 0) + 1;
  }

  return {
    laboratory: {
      totalOrderedTests: labItems.length,
      byCategory,
      totalSamples: samples.length,
      byStatus: labByStatus,
      rejectedSamples: labByStatus['REJECTED'] || 0,
      pendingTests:
        (labByStatus['PENDING'] || 0) +
        (labByStatus['PENDING_COLLECTION'] || 0) +
        (labByStatus['RECEIVED'] || 0) +
        (labByStatus['COLLECTED'] || 0) +
        (labByStatus['PROCESSING'] || 0),
      averageTurnaroundMinutes:
        tatMins.length > 0 ? Math.round(tatMins.reduce((a, b) => a + b, 0) / tatMins.length) : 0,
      criticalResultsTotal: criticalResults.length,
      criticalResultsPending: criticalResults.filter((c: any) => c.status === 'PENDING').length,
      qcPassCount: qcPassed,
      qcFailCount: qcFailed,
    },
    radiology: {
      totalStudies: studies.length,
      byModality: radByModality,
      byStatus: radByStatus,
      completedStudies: radByStatus['COMPLETED'] || 0,
      verifiedStudies: radByStatus['VERIFIED'] || 0,
      pendingReports: (radByStatus['SCHEDULED'] || 0) + (radByStatus['IN_PROGRESS'] || 0) + (radByStatus['PERFORMED'] || 0),
      amendmentCount: radAmendments,
      machineUtilizationNote: 'Machine-level utilization timestamps are not tracked in schema',
    },
  };
}

export async function getSpecializedDepartmentsAnalytics(
  prismaTenant: any,
  tenantId: string,
  filter: AnalyticsFilter,
  options: { includeDonorDetails?: boolean } = {}
) {
  const dateWhere = buildDateWhere(filter.from, filter.to);
  const now = new Date();
  const thirtyDays = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

  const [bloodComponents, bloodIssues, bloodDonations, cssdCycles] = await Promise.all([
    prismaTenant.bloodComponent.findMany({
      where: { donation: { donor: { tenantId } } },
      select: { bloodGroup: true, componentType: true, status: true, expiryDate: true },
    }),
    prismaTenant.bloodIssue.count({
      where: { encounter: { tenantId }, ...(dateWhere ? { issuedAt: dateWhere } : {}) },
    }),
    prismaTenant.bloodDonation.count({
      where: { donor: { tenantId }, ...(dateWhere ? { donationDate: dateWhere } : {}) },
    }),
    prismaTenant.sterilizationCycle.findMany({
      where: { tenantId, ...(dateWhere ? { createdAt: dateWhere } : {}) },
      select: { result: true, method: true },
    }),
  ]);

  const byBloodGroup: Record<string, number> = {};
  const bbByStatus: Record<string, number> = {};
  let expiringComponents = 0;
  for (const c of bloodComponents) {
    bbByStatus[c.status] = (bbByStatus[c.status] || 0) + 1;
    if (c.status === 'AVAILABLE') {
      byBloodGroup[c.bloodGroup] = (byBloodGroup[c.bloodGroup] || 0) + 1;
      if (new Date(c.expiryDate) <= thirtyDays) expiringComponents++;
    }
  }

  const cssdByStatus: Record<string, number> = {};
  for (const cy of cssdCycles) {
    cssdByStatus[cy.result] = (cssdByStatus[cy.result] || 0) + 1;
  }

  return {
    bloodBank: {
      totalComponents: bloodComponents.length,
      availableByBloodGroup: byBloodGroup,
      byStatus: bbByStatus,
      expiringWithin30Days: expiringComponents,
      quarantinedComponents: bbByStatus['QUARANTINED'] || 0,
      discardedComponents: bbByStatus['DISCARDED'] || 0,
      recalledComponents: bbByStatus['RECALLED'] || 0,
      issuesCount: bloodIssues,
      donationsCount: bloodDonations,
      donorDetailsVisible: Boolean(options.includeDonorDetails),
      donorPiiRestricted: !options.includeDonorDetails,
    },
    cssd: {
      totalCycles: cssdCycles.length,
      passedOrReleasedCycles: (cssdByStatus['PASSED'] || 0) + (cssdByStatus['RELEASED'] || 0),
      failedCycles: cssdByStatus['FAILED'] || 0,
      quarantinedCycles: cssdByStatus['QUARANTINED'] || 0,
      byStatus: cssdByStatus,
    },
  };
}

// ============================================================================
// 5. INVENTORY, PROCUREMENT, HR & ASSETS ANALYTICS
// ============================================================================
export async function getInventoryProcurementAnalytics(prismaTenant: any, tenantId: string, filter: AnalyticsFilter) {
  const dateWhere = buildDateWhere(filter.from, filter.to);
  const now = new Date();
  const ninetyDays = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000);

  const [products, batches, ledgers, purchaseRequests, purchaseOrders, goodsReceipts] = await Promise.all([
    prismaTenant.product.findMany({
      where: { tenantId, isActive: true },
      select: {
        id: true,
        name: true,
        reorderLevel: true,
        category: { select: { name: true } },
        batches: { where: { availableQty: { gt: 0 } }, select: { availableQty: true } },
      },
    }),
    prismaTenant.inventoryBatch.findMany({
      where: { tenantId, availableQty: { gt: 0 } },
      select: {
        availableQty: true,
        purchaseRate: true,
        sellingRate: true,
        expiryDate: true,
        status: true,
        location: { select: { name: true } },
        product: { select: { category: { select: { name: true } } } },
      },
    }),
    prismaTenant.inventoryLedger.findMany({
      where: { tenantId, ...(dateWhere ? { createdAt: dateWhere } : {}) },
      select: { transactionType: true, quantity: true },
    }),
    prismaTenant.purchaseRequest.findMany({
      where: { tenantId, ...(dateWhere ? { createdAt: dateWhere } : {}) },
      select: { status: true },
    }),
    prismaTenant.purchaseOrder.findMany({
      where: { tenantId, ...(dateWhere ? { createdAt: dateWhere } : {}) },
      select: { status: true, totalAmount: true, supplier: { select: { name: true } } },
    }),
    prismaTenant.goodsReceipt.findMany({
      where: { tenantId, ...(dateWhere ? { receivedAt: dateWhere } : {}) },
      select: { totalAmount: true, supplier: { select: { name: true } } },
    }),
  ]);

  let totalCostValue = 0;
  let totalSellingValue = 0;
  let expiredCount = 0;
  let nearExpiryCount = 0;
  let quarantinedCount = 0;
  const byCategory: Record<string, number> = {};
  const byLocation: Record<string, number> = {};

  for (const b of batches) {
    const val = roundMoney(b.availableQty * (b.purchaseRate || 0));
    totalCostValue = roundMoney(totalCostValue + val);
    totalSellingValue = roundMoney(totalSellingValue + b.availableQty * (b.sellingRate || 0));
    const cat = b.product?.category?.name || 'Uncategorized';
    const loc = b.location?.name || 'Main Store';
    byCategory[cat] = roundMoney((byCategory[cat] || 0) + val);
    byLocation[loc] = roundMoney((byLocation[loc] || 0) + val);

    if (b.status === 'QUARANTINED') quarantinedCount++;
    else if (new Date(b.expiryDate) <= now || b.status === 'EXPIRED') expiredCount++;
    else if (new Date(b.expiryDate) <= ninetyDays) nearExpiryCount++;
  }

  const reorderRecommendations = products
    .map((p: any) => {
      const currentQty = p.batches.reduce((s: number, b: any) => s + b.availableQty, 0);
      return { productId: p.id, name: p.name, currentQty, reorderLevel: p.reorderLevel };
    })
    .filter((p: any) => p.currentQty <= p.reorderLevel);

  const movementsByType: Record<string, { count: number; netQuantity: number }> = {};
  for (const l of ledgers) {
    if (!movementsByType[l.transactionType]) movementsByType[l.transactionType] = { count: 0, netQuantity: 0 };
    movementsByType[l.transactionType].count++;
    movementsByType[l.transactionType].netQuantity += l.quantity;
  }

  const prByStatus: Record<string, number> = {};
  for (const pr of purchaseRequests) prByStatus[pr.status] = (prByStatus[pr.status] || 0) + 1;

  const poByStatus: Record<string, number> = {};
  for (const po of purchaseOrders) poByStatus[po.status] = (poByStatus[po.status] || 0) + 1;

  // Actual procurement expenditure comes from GoodsReceipt (not PO creation)
  const receiptExpenditure = roundMoney(goodsReceipts.reduce((s: number, g: any) => s + (g.totalAmount || 0), 0));
  const bySupplier: Record<string, number> = {};
  for (const g of goodsReceipts) {
    const sname = g.supplier?.name || 'Supplier';
    bySupplier[sname] = roundMoney((bySupplier[sname] || 0) + (g.totalAmount || 0));
  }

  return {
    inventory: {
      totalSkus: products.length,
      activeBatches: batches.length,
      totalCostValuation: totalCostValue,
      totalSellingValuation: totalSellingValue,
      byCategory,
      byLocation,
      expiredBatches: expiredCount,
      nearExpiryBatches: nearExpiryCount,
      quarantinedBatches: quarantinedCount,
      lowStockCount: reorderRecommendations.length,
      reorderRecommendations: reorderRecommendations.slice(0, 25),
      movementsByType,
    },
    procurement: {
      purchaseRequestsTotal: purchaseRequests.length,
      purchaseRequestsByStatus: prByStatus,
      purchaseOrdersTotal: purchaseOrders.length,
      purchaseOrdersByStatus: poByStatus,
      pendingGoodsReceipts: (poByStatus['ISSUED'] || 0) + (poByStatus['PARTIALLY_RECEIVED'] || 0),
      goodsReceiptsCount: goodsReceipts.length,
      actualReceiptExpenditure: receiptExpenditure,
      bySupplier,
    },
  };
}

export async function getHrAssetsAnalytics(
  prismaTenant: any,
  tenantId: string,
  filter: AnalyticsFilter,
  options: { includeSalaryDetails?: boolean } = {}
) {
  const dateWhere = buildDateWhere(filter.from, filter.to);
  const [employees, activeStaffUsersCount, attendances, leaves, payslips, assets, maintenanceTasks] = await Promise.all([
    prismaTenant.employee.findMany({
      where: { tenantId },
      select: { status: true, designation: true, department: { select: { name: true } } },
    }),
    prismaTenant.user.count({
      where: { tenantId, isActive: true, roles: { none: { role: { name: 'PATIENT' } } } },
    }),
    prismaTenant.attendance.findMany({
      where: { employee: { tenantId }, ...(dateWhere ? { date: dateWhere } : {}) },
      select: { status: true, overtimeHours: true },
    }),
    prismaTenant.leaveRequest.findMany({
      where: { employee: { tenantId }, ...(dateWhere ? { startDate: dateWhere } : {}) },
      select: { status: true, leaveType: true },
    }),
    options.includeSalaryDetails
      ? prismaTenant.payslip.aggregate({
          where: { employee: { tenantId }, ...(dateWhere ? { createdAt: dateWhere } : {}) },
          _sum: { basicPay: true, totalAllowances: true, netPay: true, totalDeductions: true },
          _count: { id: true },
        })
      : Promise.resolve({ _sum: { basicPay: null, totalAllowances: null, netPay: null, totalDeductions: null }, _count: { id: 0 } }),
    prismaTenant.asset.findMany({
      where: { tenantId },
      select: { category: true, status: true, purchaseCost: true },
    }),
    prismaTenant.maintenanceTask.findMany({
      where: { tenantId, ...(dateWhere ? { createdAt: dateWhere } : {}) },
      select: { priority: true, status: true },
    }),
  ]);

  const byDepartment: Record<string, number> = {};
  const byDesignation: Record<string, number> = {};
  let activeCount = 0;
  for (const e of employees) {
    if (e.status === 'ACTIVE') activeCount++;
    const dName = e.department?.name || 'General';
    byDepartment[dName] = (byDepartment[dName] || 0) + 1;
    const des = e.designation || 'Staff';
    byDesignation[des] = (byDesignation[des] || 0) + 1;
  }

  const attendanceByStatus: Record<string, number> = {};
  let totalOvertimeHours = 0;
  for (const a of attendances) {
    attendanceByStatus[a.status] = (attendanceByStatus[a.status] || 0) + 1;
    totalOvertimeHours += Number(a.overtimeHours || 0);
  }

  const leavesByStatus: Record<string, number> = {};
  for (const l of leaves) leavesByStatus[l.status] = (leavesByStatus[l.status] || 0) + 1;

  const assetsByCategory: Record<string, number> = {};
  const assetsByStatus: Record<string, number> = {};
  let totalAcquisitionValue = 0;
  for (const a of assets) {
    assetsByCategory[a.category] = (assetsByCategory[a.category] || 0) + 1;
    assetsByStatus[a.status] = (assetsByStatus[a.status] || 0) + 1;
    totalAcquisitionValue = roundMoney(totalAcquisitionValue + Number(a.purchaseCost || 0));
  }

  const maintenanceByStatus: Record<string, number> = {};
  for (const m of maintenanceTasks) maintenanceByStatus[m.status] = (maintenanceByStatus[m.status] || 0) + 1;

  return {
    hr: {
      totalEmployees: Math.max(employees.length, activeStaffUsersCount),
      activeEmployees: Math.max(activeCount, activeStaffUsersCount),
      reconciledStaffUsers: activeStaffUsersCount,
      hrEmployeeRecords: employees.length,
      byDepartment,
      byDesignation,
      attendanceByStatus,
      totalOvertimeHours: Number(totalOvertimeHours.toFixed(1)),
      leavesByStatus,
      payroll: options.includeSalaryDetails
        ? {
            payslipCount: payslips._count.id,
            totalGrossSalary: roundMoney(
              Number(payslips._sum.basicPay || 0) + Number(payslips._sum.totalAllowances || 0)
            ),
            totalNetSalary: roundMoney(Number(payslips._sum.netPay || 0)),
            totalDeductions: roundMoney(Number(payslips._sum.totalDeductions || 0)),
          }
        : { restricted: true, message: 'Payroll totals require hr.employees.manage or finance.ledger.view permission' },
    },
    assets: {
      totalAssets: assets.length,
      byCategory: assetsByCategory,
      byStatus: assetsByStatus,
      totalAcquisitionValue,
      maintenanceTasksCount: maintenanceTasks.length,
      maintenanceByStatus,
      depreciationNote: 'Depreciation not computed (no active depreciation schedule in schema)',
    },
  };
}

// ============================================================================
// 6. HISTORICAL TREND FORECASTING (Descriptive / Estimate Only)
// ============================================================================
export async function getPredictiveForecasts(prismaTenant: any, tenantId: string, historyDays = 14, forecastDays = 7) {
  const safeHist = Math.min(Math.max(historyDays, 7), 90);
  const safeForecast = Math.min(Math.max(forecastDays, 1), 14);
  const start = new Date();
  start.setUTCDate(start.getUTCDate() - safeHist);
  start.setUTCHours(0, 0, 0, 0);

  const [encounters, admissions] = await Promise.all([
    prismaTenant.encounter.findMany({
      where: { tenantId, createdAt: { gte: start } },
      select: { createdAt: true },
    }),
    prismaTenant.admission.findMany({
      where: { tenantId, admissionDate: { gte: start } },
      select: { admissionDate: true },
    }),
  ]);

  const encDaily = new Map<string, number>();
  const admDaily = new Map<string, number>();
  for (const e of encounters) {
    const k = toIstDateKey(new Date(e.createdAt));
    encDaily.set(k, (encDaily.get(k) || 0) + 1);
  }
  for (const a of admissions) {
    const k = toIstDateKey(new Date(a.admissionDate));
    admDaily.set(k, (admDaily.get(k) || 0) + 1);
  }

  const activeEncDays = encDaily.size;
  const activeAdmDays = admDaily.size;
  const sufficientData = activeEncDays >= 3 || activeAdmDays >= 3;

  const avgEnc = encounters.length / safeHist;
  const avgAdm = admissions.length / safeHist;

  const forecasts: Array<{ date: string; estimatedEncounters: number; estimatedAdmissions: number; isForecast: true }> = [];
  for (let i = 1; i <= safeForecast; i++) {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + i);
    forecasts.push({
      date: d.toISOString().slice(0, 10),
      estimatedEncounters: sufficientData ? Math.round(avgEnc) : 0,
      estimatedAdmissions: sufficientData ? Math.round(avgAdm) : 0,
      isForecast: true,
    });
  }

  return {
    sufficientHistoricalData: sufficientData,
    method: 'Trailing daily moving average (non-clinical operational estimate)',
    limitations: sufficientData
      ? 'Estimates assume stable weekday/weekend demand and exclude seasonal shocks.'
      : 'Insufficient historical data (< 3 active days). Returning 0 estimates rather than fabricated projections.',
    forecasts,
  };
}
