import { AppError } from '../utils/errors';
import { workerQueue } from './worker';
import {
  getExecutiveOverview,
  getFinancialAnalytics,
  getPatientAnalytics,
  getOpdAnalytics,
  getIpdAnalytics,
  getDiagnosticsDetailedAnalytics,
  getInventoryProcurementAnalytics,
  getHrAssetsAnalytics,
  parseAnalyticsFilter,
} from './analyticsService';
import { executeCustomReport, ReportCategory } from './reportBuilderService';

export function computeNextRunAt(frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY', from = new Date()): Date {
  const next = new Date(from);
  if (frequency === 'DAILY') next.setUTCDate(next.getUTCDate() + 1);
  else if (frequency === 'WEEKLY') next.setUTCDate(next.getUTCDate() + 7);
  else next.setUTCMonth(next.getUTCMonth() + 1);
  return next;
}

export async function validateAuthorizedRecipients(
  prismaTenant: any,
  tenantId: string,
  recipientUserIds: string[],
  recipientEmails: string[]
) {
  const verifiedEmails = new Set<string>();
  const verifiedUserIds: string[] = [];

  if (recipientUserIds.length > 0) {
    const users = await prismaTenant.user.findMany({
      where: { id: { in: recipientUserIds }, tenantId, isActive: true },
      select: { id: true, email: true },
    });
    if (users.length !== recipientUserIds.length) {
      throw AppError.badRequest('One or more recipientUserIds do not belong to active users in this tenant');
    }
    for (const u of users) {
      verifiedUserIds.push(u.id);
      if (u.email) verifiedEmails.add(u.email.toLowerCase());
    }
  }

  if (recipientEmails.length > 0) {
    const normalized = recipientEmails.map((e) => e.trim().toLowerCase());
    const matchingUsers = await prismaTenant.user.findMany({
      where: { tenantId, isActive: true, email: { in: normalized } },
      select: { id: true, email: true },
    });
    const activeEmailSet = new Set(matchingUsers.map((u: any) => u.email.toLowerCase()));
    for (const email of normalized) {
      if (!activeEmailSet.has(email)) {
        throw AppError.badRequest(
          `Recipient email "${email}" is not associated with an active authorized user in this tenant`
        );
      }
      verifiedEmails.add(email);
    }
  }

  if (verifiedUserIds.length === 0 && verifiedEmails.size === 0) {
    throw AppError.badRequest('At least one authorized tenant recipient is required');
  }

  return {
    recipientUserIds: verifiedUserIds,
    recipientEmails: Array.from(verifiedEmails),
  };
}

export async function executeScheduledReportNow(
  prismaTenant: any,
  tenantId: string,
  userId: string,
  schedule: any,
  attemptCount = 1
) {
  const startedAt = Date.now();
  const run = await prismaTenant.scheduledReportRun.create({
    data: {
      tenantId,
      scheduledReportId: schedule.id,
      status: 'RUNNING',
      attemptCount,
      deliveryStatus: 'NOT_CONFIGURED',
    },
  });

  try {
    let filters: Record<string, any> = {};
    try {
      filters = schedule.filtersJson ? JSON.parse(schedule.filtersJson) : {};
    } catch {
      filters = {};
    }
    const parsedFilter = parseAnalyticsFilter(filters);
    let rowCount = 0;

    if (schedule.reportType === 'CUSTOM_REPORT' && schedule.savedReportId) {
      const saved = await prismaTenant.savedReport.findFirst({
        where: { id: schedule.savedReportId, tenantId },
      });
      if (!saved) {
        throw AppError.notFound('Referenced saved report not found');
      }
      const res = await executeCustomReport(prismaTenant, tenantId, userId, {
        category: saved.category as ReportCategory,
        fields: saved.fields,
        filters,
        groupBy: saved.groupBy || undefined,
        sortBy: saved.sortBy || undefined,
        sortDir: (saved.sortDir as 'asc' | 'desc') || 'desc',
        limit: 500,
      });
      rowCount = res.rows.length;
    } else if (schedule.reportType === 'BILLING_SUMMARY') {
      const fin = await getFinancialAnalytics(prismaTenant, tenantId, parsedFilter);
      rowCount = Object.keys(fin.byBillType).length;
    } else if (schedule.reportType === 'PATIENT_ANALYTICS') {
      await getPatientAnalytics(prismaTenant, tenantId, parsedFilter);
      rowCount = 1;
    } else if (schedule.reportType === 'OPD_ANALYTICS') {
      const opd = await getOpdAnalytics(prismaTenant, tenantId, parsedFilter);
      rowCount = Object.keys(opd.byDepartment).length;
    } else if (schedule.reportType === 'IPD_ANALYTICS') {
      const ipd = await getIpdAnalytics(prismaTenant, tenantId, parsedFilter);
      rowCount = ipd.wardOccupancy.length;
    } else if (schedule.reportType === 'LAB_ANALYTICS' || schedule.reportType === 'RADIOLOGY_ANALYTICS') {
      await getDiagnosticsDetailedAnalytics(prismaTenant, tenantId, parsedFilter);
      rowCount = 1;
    } else if (schedule.reportType === 'INVENTORY_SUMMARY' || schedule.reportType === 'PROCUREMENT_SUMMARY') {
      const inv = await getInventoryProcurementAnalytics(prismaTenant, tenantId, parsedFilter);
      rowCount = inv.inventory.reorderRecommendations.length || 1;
    } else if (schedule.reportType === 'HR_SUMMARY') {
      await getHrAssetsAnalytics(prismaTenant, tenantId, parsedFilter, { includeSalaryDetails: false });
      rowCount = 1;
    } else {
      await getExecutiveOverview(prismaTenant, tenantId, parsedFilter, { includeWorkforceFinancials: false });
      rowCount = 1;
    }

    const job = await workerQueue.enqueue('scheduled_exports', tenantId, {
      scheduledReportId: schedule.id,
      reportType: schedule.reportType,
      format: schedule.format,
      recipients: schedule.recipientEmails,
      requestedBy: userId,
    });

    const durationMs = Date.now() - startedAt;
    const completedRun = await prismaTenant.scheduledReportRun.update({
      where: { id: run.id },
      data: {
        status: 'COMPLETED',
        jobId: job.id,
        deliveryStatus: 'NOT_CONFIGURED',
        rowCount,
        durationMs,
        completedAt: new Date(),
      },
    });

    await prismaTenant.scheduledReport.update({
      where: { id: schedule.id },
      data: {
        lastRunAt: new Date(),
        nextRunAt: computeNextRunAt(schedule.frequency as 'DAILY' | 'WEEKLY' | 'MONTHLY'),
      },
    });

    await prismaTenant.auditLog.create({
      data: {
        tenantId,
        userId,
        action: 'SCHEDULED_REPORT_EXECUTED',
        entity: 'ScheduledReport',
        entityId: schedule.id,
        after: { runId: run.id, status: 'COMPLETED', rowCount, deliveryStatus: 'NOT_CONFIGURED' },
      },
    });

    return completedRun;
  } catch (err: any) {
    const durationMs = Date.now() - startedAt;
    const failedRun = await prismaTenant.scheduledReportRun.update({
      where: { id: run.id },
      data: {
        status: 'FAILED',
        durationMs,
        errorMessage: err.message || 'Scheduled report execution failed',
        deliveryStatus: 'FAILED',
        completedAt: new Date(),
      },
    });
    return failedRun;
  }
}
