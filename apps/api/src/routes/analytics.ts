import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '@enterprise-hms/database';
import { authenticateToken, requireModule, requirePermission, requireAnyPermission } from '../middleware/auth';
import { entitlementService } from '../services/entitlementService';
import { DayList, loadDoctorDay, orderSections } from '../services/doctorDay';
import { roundMoney } from '../utils/money';
import { AppError } from '../utils/errors';
import { resolveHospitalTimeZone, todayInTimeZone, zonedWallTimeToUtc } from '../utils/hospitalTime';
import { loadReconciledRevenueMetrics } from '../utils/revenueReconciliation';
import { cacheGet, cacheSet, getOrSetCache, tenantCacheKey } from '../services/cacheService';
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

function getTimeZoneDayStart(now: Date, timeZone: string): Date {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(now);
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value || 0);
    const localAsUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
    const offsetMs = localAsUtc - now.getTime();
    const midnightLocalAsUtc = Date.UTC(get('year'), get('month') - 1, get('day'), 0, 0, 0);
    return new Date(midnightLocalAsUtc - offsetMs);
  } catch {
    const d = new Date(now);
    d.setUTCHours(0, 0, 0, 0);
    return d;
  }
}

// GET /api/v1/analytics/dashboard/summary
// Fast single-roundtrip indexed COUNT/aggregate summary cached 45s per tenant/hospital/branch.
router.get('/dashboard/summary', requirePermission('dashboard.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const hospitalId = req.hospitalId || undefined;
    const branchId = req.branchId || undefined;
    const db = req.prismaTenant as any;

    const summary = await getOrSetCache(
      tenantCacheKey(tenantId, 'dashboard', 'summary', hospitalId, branchId),
      45,
      async () => {
        const tz = await resolveHospitalTimeZone(db, branchId);
        const dayStart = getTimeZoneDayStart(new Date(), tz);
        const todayStr = todayInTimeZone(tz);
        const dayEnd = new Date(zonedWallTimeToUtc(todayStr, '23:59', tz).getTime() + 59_999);
        const branchScope = branchId ? { branchId } : hospitalId ? { branch: { hospitalId } } : {};

        const [
          totalPatients,
          appointmentsToday,
          waitingQueue,
          activeAdmissions,
          pendingLabOrders,
          pendingRadiologyStudies,
          revenueMetrics,
        ] = await Promise.all([
          db.patient.count({
            where: {
              mergedIntoPatientId: null,
              OR: [{ registrationSource: null }, { registrationSource: { not: 'PHARMACY_WALK_IN' } }],
              ...(hospitalId ? { hospitalId } : {}),
            },
          }),
          db.appointment.count({
            where: {
              ...branchScope,
              appointmentDate: { gte: dayStart, lte: dayEnd },
              status: { notIn: ['CANCELLED'] },
            },
          }),
          db.queue.count({
            where: {
              ...branchScope,
              queueDate: new Date(`${todayStr}T00:00:00.000Z`),
              status: { in: ['WAITING', 'CALLED'] },
            },
          }),
          db.admission.count({
            where: {
              ...branchScope,
              status: { in: ['ADMITTED', 'TRANSFERRED', 'DISCHARGE_PLANNED'] },
            },
          }),
          db.investigationOrderItem.count({
            where: {
              category: 'LABORATORY',
              status: { in: ['ORDERED', 'SAMPLE_COLLECTED'] },
              order: {
                tenantId,
                ...(branchId || hospitalId ? { encounter: branchScope } : {}),
              },
            },
          }),
          db.radiologyStudy.count({
            where: {
              tenantId,
              status: { in: ['ORDERED', 'SCHEDULED', 'PERFORMED'] },
              ...(branchId || hospitalId ? { orderItem: { order: { encounter: branchScope } } } : {}),
            },
          }),
          loadReconciledRevenueMetrics(db, tenantId, {
            from: dayStart,
            to: dayEnd,
            hospitalId,
            branchId,
          }),
        ]);

        return {
          totalPatients,
          appointmentsToday,
          waitingQueue,
          activeAdmissions,
          pendingLabOrders,
          pendingRadiologyStudies,
          revenueToday: revenueMetrics.collectedRevenue,
          generatedAt: new Date().toISOString(),
        };
      }
    );

    res.json({ success: true, data: summary });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/analytics/my-day
// Role-aware "my work today" dashboard for every hospital login (doctor, nurse, reception,
// pharmacy, lab, radiology, billing). Only returns sections the user has both the module and
// the permission for; every number comes from the database.
router.get('/my-day', async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const perms = req.user?.permissions || [];
    const roles = req.user?.roles || [];
    const isAll = perms.includes('*') || roles.includes('Super Admin') || roles.includes('System Administrator');
    const can = (p: string) =>
      isAll || perms.includes(p) || perms.some((up) => up.endsWith('.*') && p.startsWith(up.slice(0, -1)));
    const db = req.prismaTenant as any;
    const hospitalId = req.hospitalId || undefined;
    const branchId = req.branchId || undefined;

    const accessKey = req.doctorAccess ? `:${[...req.doctorAccess].sort().join('+') || 'none'}` : '';
    const cacheKey = `my-day:${req.user!.userId}:${branchId || 'all'}:${roles.join(',')}${accessKey}`;
    if (process.env.NODE_ENV !== 'test' && req.query.fresh !== '1') {
      const cached = await cacheGet<any>(tenantCacheKey(tenantId, 'analytics', cacheKey));
      if (cached) {
        return res.json({ success: true, data: cached });
      }
    }

    const [modules, tz, doctor] = await Promise.all([
      entitlementService.getTenantModules(tenantId),
      resolveHospitalTimeZone(req, branchId),
      db.doctor
        .findFirst({ where: { userId: req.user!.userId, isActive: true }, select: { id: true, doctorType: true } })
        .catch(() => null),
    ]);
    const has = (m: string) => modules.includes(m);

    const today = todayInTimeZone(tz);
    const dayStart = zonedWallTimeToUtc(today, '00:00', tz);
    const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
    const queueDate = new Date(`${today}T00:00:00.000Z`);
    const todayRange = { gte: dayStart, lt: dayEnd };

    // A doctor login sees only their own patients
    const doctorId: string | undefined = doctor?.id;
    const branchWhere = branchId ? { branchId } : {};
    const mine = doctorId ? { doctorId } : branchWhere;

    const next7DaysEnd = new Date(dayStart.getTime() + 7 * 24 * 60 * 60 * 1000);
    const upcomingRange = { gte: dayStart, lt: next7DaysEnd };

    const showAppts = has('scheduling') && can('scheduling.appointments.read');
    const showEr = has('emergency') && can('emergency.board.view');
    const showQueue = has('scheduling') && can('scheduling.queue.read');
    const showOpd = has('opd') && can('opd.consultation.create');
    const showPatients = has('patients') && can('patients.create');
    // A doctor whose admin chose a doctor type gets cards for that work instead of hospital-wide counts
    const doctorAreas = doctorId && doctor.doctorType ? req.doctorAccess : null;
    const showIpd =
      has('ipd') && !doctorAreas && (can('ipd.nursing.read') || can('ipd.admissions.read'));
    const showPharmacy = has('pharmacy') && can('pharmacy.dispense');
    const showLab = has('laboratory') && (can('laboratory.samples.collect') || can('laboratory.results.enter'));
    const showRad = has('radiology') && (can('radiology.perform') || can('radiology.report.create') || can('radiology.worklist.read'));
    const showBilling = has('billing') && (can('billing.bills.read') || can('billing.payments.read'));

    const apptBase = { ...mine, startTime: todayRange };
    const queueBase = { ...mine, queueDate };

    const [
      apptData,
      erData,
      queueData,
      opdData,
      registeredPatients,
      ipdData,
      pharmacyData,
      labData,
      radData,
      billingData,
      doctorDay,
    ] = await Promise.all([
      showAppts
        ? Promise.all([
          db.appointment.count({ where: { ...apptBase, status: { notIn: ['CANCELLED'] } } }),
          db.appointment.count({ where: { ...apptBase, status: { in: ['SCHEDULED', 'CONFIRMED', 'ARRIVED'] } } }),
          db.appointment.count({ where: { ...apptBase, status: 'COMPLETED' } }),
          db.appointment.count({ where: { ...apptBase, status: { in: ['CANCELLED', 'NO_SHOW'] } } }),
          db.appointment.count({
            where: {
              ...mine,
              startTime: upcomingRange,
              status: { notIn: ['CANCELLED', 'NO_SHOW', 'COMPLETED'] },
            },
          }),
          db.appointment.count({
            where: {
              ...mine,
              status: { in: ['REQUESTED', 'PENDING', 'RESCHEDULE_REQUESTED'] },
            },
          }),
          db.appointment.findMany({
            where: {
              ...mine,
              OR: [
                {
                  startTime: { gte: new Date(Date.now() - 15 * 60_000), lte: upcomingRange.lt },
                  status: { notIn: ['CANCELLED', 'COMPLETED', 'NO_SHOW'] },
                },
                {
                  status: { in: ['REQUESTED', 'PENDING', 'RESCHEDULE_REQUESTED'] },
                },
              ],
            },
            orderBy: { startTime: 'asc' },
            take: 10,
            select: {
              id: true,
              startTime: true,
              status: true,
              patient: { select: { id: true, firstName: true, lastName: true, mrn: true } },
              doctor: { select: { user: { select: { firstName: true, lastName: true } } } },
            },
          }),
        ])
        : Promise.resolve(null),
      showEr
        ? Promise.all([
          db.encounter.count({
            where: {
              ...branchWhere,
              type: 'EMERGENCY',
              status: { in: ['OPEN', 'IN_PROGRESS'] },
              admission: { is: null },
              triageAssessment: { is: null },
            },
          }),
          db.encounter.count({
            where: {
              ...branchWhere,
              type: 'EMERGENCY',
              status: { in: ['OPEN', 'IN_PROGRESS'] },
              admission: { is: null },
            },
          }),
        ])
        : Promise.resolve(null),
      showQueue
        ? Promise.all([
          db.queue.count({ where: { ...queueBase, status: 'WAITING' } }),
          db.queue.count({ where: { ...queueBase, status: 'IN_CONSULTATION' } }),
          db.queue.count({ where: { ...queueBase, status: 'COMPLETED' } }),
        ])
        : Promise.resolve(null),
      showOpd
        ? Promise.all([
          db.encounter.count({
            where: {
              ...mine,
              type: 'OPD',
              status: { in: ['OPEN', 'IN_PROGRESS'] },
              startTime: { gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) },
            },
          }),
          db.encounter.count({ where: { ...mine, status: 'COMPLETED', updatedAt: todayRange } }),
          db.prescription.count({ where: { ...(doctorId ? { doctorId } : {}), createdAt: todayRange } }),
        ])
        : Promise.resolve(null),
      showPatients
        ? db.patient.count({
          where: {
            createdAt: todayRange,
            mergedIntoPatientId: null,
            OR: [{ registrationSource: null }, { registrationSource: { not: 'PHARMACY_WALK_IN' } }],
          },
        })
        : Promise.resolve(null),
      showIpd
        ? Promise.all([
          db.admission.count({ where: { ...branchWhere, status: { in: ['ADMITTED', 'TRANSFERRED', 'DISCHARGE_PLANNED'] } } }),
          db.admission.count({ where: { ...branchWhere, admissionDate: todayRange } }),
          db.bed
            .groupBy({
              by: ['status'],
              where: branchId
                ? { ward: { branchId } }
                : hospitalId
                  ? { ward: { branch: { hospitalId } } }
                  : {},
              _count: { _all: true },
            })
            .catch(() => []),
        ])
        : Promise.resolve(null),
      showPharmacy
        ? Promise.all([
          db.prescription.count({ where: { status: { in: ['ACTIVE', 'PENDING', 'PRESCRIBED'] } } }),
          db.pharmacyDispensing.count({ where: { createdAt: todayRange } }),
        ])
        : Promise.resolve(null),
      showLab
        ? Promise.all([
          Promise.all([
            db.labSample.count({ where: { status: 'PENDING' } }),
            db.investigationOrderItem.count({
              where: {
                category: 'LABORATORY',
                status: { in: ['ORDERED', 'PENDING'] },
                order: { tenantId },
              },
            }),
          ]).then(([samplesPending, ordersPending]) => Math.max(samplesPending, ordersPending)),
          db.labSample.count({ where: { status: { in: ['COLLECTED', 'RECEIVED', 'PROCESSING'] } } }),
          db.labResult.count({ where: { createdAt: todayRange } }).catch(() => 0),
        ])
        : Promise.resolve(null),
      showRad
        ? Promise.all([
          db.radiologyStudy.count({ where: { status: { in: ['ORDERED', 'SCHEDULED', 'ARRIVED', 'IN_PROGRESS'] } } }),
          db.radiologyStudy.count({ where: { status: { in: ['COMPLETED', 'REPORTED'] } } }),
        ])
        : Promise.resolve(null),
      showBilling
        ? Promise.all([
          loadReconciledRevenueMetrics(db, tenantId, {
            from: dayStart,
            to: dayEnd,
            ...(branchId ? { branchId } : {}),
          }),
          db.bill.count({
            where: {
              ...branchWhere,
              status: { in: ['INVOICED', 'FINALIZED', 'PARTIALLY_PAID'] },
              outstandingAmount: { gt: 0 },
            },
          }),
          db.bill.count({ where: { ...branchWhere, billDate: todayRange, status: { in: ['INVOICED', 'FINALIZED', 'PARTIALLY_PAID', 'PAID'] } } }),
        ]).then(([reconciledToday, unpaidCount, billsTodayCount]) => [
          { _sum: { amount: reconciledToday.collectedRevenue } },
          unpaidCount,
          billsTodayCount,
        ])
        : Promise.resolve(null),
      doctorAreas
        ? loadDoctorDay({
          db,
          userId: req.user!.userId,
          doctorId: doctorId!,
          doctorType: doctor.doctorType,
          branchId,
          dayStart,
          dayEnd,
          weekEnd: next7DaysEnd,
          show: {
            surgery: has('ot') && doctorAreas.includes('OT'),
            icu: has('icu') && doctorAreas.includes('ICU'),
            inpatients: has('ipd') && doctorAreas.includes('INPATIENT'),
          },
        })
        : Promise.resolve(null),
    ]);

    const sections: Array<{ id: string; title: string; href: string; items: Array<{ label: string; value: number; href?: string; tone?: string }> }> = [];
    let upcoming: any[] = [];
    let upcomingTotalCount = 0;

    if (apptData) {
      const [total, waiting, done, cancelled, upcoming7d, pendingRequests, next] = apptData;
      upcoming = next;
      upcomingTotalCount = upcoming7d;
      sections.push({
        id: 'appointments',
        title: doctorId ? 'My appointments' : 'Appointments',
        href: '/appointments',
        items: [
          { label: 'Booked today', value: total },
          { label: 'Yet to be seen today', value: waiting, tone: waiting > 0 ? 'warning' : undefined },
          { label: 'Booking requests', value: pendingRequests, href: '/appointments?status=REQUESTED', tone: pendingRequests > 0 ? 'warning' : undefined },
          { label: 'Upcoming (today–7d)', value: upcoming7d, tone: upcoming7d > 0 ? 'stable' : undefined },
          { label: 'Completed today', value: done, tone: 'stable' },
          { label: 'Cancelled / no-show', value: cancelled },
        ],
      });
    }
    if (erData) {
      const [erWaiting, erTotal] = erData;
      sections.push({
        id: 'emergency',
        title: 'Emergency (ER)',
        href: '/operations/emergency',
        items: [
          { label: 'Active in ER', value: erTotal, tone: erTotal > 0 ? 'warning' : undefined },
          { label: 'Awaiting triage', value: erWaiting, tone: erWaiting > 0 ? 'critical' : undefined },
        ],
      });
    }
    if (queueData) {
      const [waiting, inConsult, done] = queueData;
      sections.push({
        id: 'queue',
        title: doctorId ? 'My queue' : 'Patient queue',
        href: '/queue',
        items: [
          { label: 'Waiting', value: waiting, tone: waiting > 0 ? 'warning' : undefined },
          { label: 'In consultation', value: inConsult },
          { label: 'Seen today', value: done, tone: 'stable' },
        ],
      });
    }
    if (opdData) {
      const [open, closedToday, rxToday] = opdData;
      sections.push({
        id: 'opd',
        title: 'Consultations',
        href: '/opd',
        items: [
          { label: 'Open consultations', value: open, tone: open > 0 ? 'warning' : undefined },
          { label: 'Completed today', value: closedToday, tone: 'stable' },
          { label: 'Prescriptions today', value: rxToday },
        ],
      });
    }
    if (registeredPatients !== null) {
      sections.push({
        id: 'patients',
        title: 'Registrations',
        href: '/patients',
        items: [{ label: 'New patients today', value: registeredPatients }],
      });
    }
    if (ipdData) {
      const [admitted, admittedToday, bedStatusGroups] = ipdData;
      const bedCountByStatus = (status: string) =>
        (Array.isArray(bedStatusGroups)
          ? bedStatusGroups.find((g: any) => g.status === status)?._count?._all
          : status === 'AVAILABLE'
            ? Number(bedStatusGroups || 0)
            : 0) || 0;
      const freeBeds = bedCountByStatus('AVAILABLE');
      const occupiedBedsCount = bedCountByStatus('OCCUPIED');
      const cleaningBedsCount = bedCountByStatus('CLEANING');
      const totalBedsCount = Array.isArray(bedStatusGroups)
        ? bedStatusGroups.reduce((s: number, g: any) => s + (g._count?._all || 0), 0)
        : freeBeds;
      sections.push({
        id: 'ipd',
        title: 'Inpatients',
        href: '/ipd',
        items: [
          { label: 'Currently admitted', value: admitted },
          { label: 'Admitted today', value: admittedToday },
          {
            label: 'Free beds (ready)',
            value: freeBeds,
            tone: freeBeds === 0 ? 'critical' : 'stable',
          },
          {
            label: 'Beds (Occ / Clean / Total)',
            value: `${occupiedBedsCount} / ${cleaningBedsCount} / ${totalBedsCount}`,
          },
        ],
      });
    }
    if (pharmacyData) {
      const [pending, dispensedToday] = pharmacyData;
      sections.push({
        id: 'pharmacy',
        title: 'Pharmacy',
        href: '/pharmacy/prescriptions',
        items: [
          { label: 'Prescriptions to dispense', value: pending, tone: pending > 0 ? 'warning' : undefined },
          { label: 'Dispensed today', value: dispensedToday, tone: 'stable' },
        ],
      });
    }
    if (labData) {
      const [toCollect, inLab, resultsToday] = labData;
      sections.push({
        id: 'laboratory',
        title: 'Laboratory',
        href: '/laboratory/worklist',
        items: [
          { label: 'Samples to collect', value: toCollect, tone: toCollect > 0 ? 'warning' : undefined },
          { label: 'In processing', value: inLab },
          { label: 'Results today', value: resultsToday, tone: 'stable' },
        ],
      });
    }
    if (radData) {
      const [toPerform, toVerify] = radData;
      sections.push({
        id: 'radiology',
        title: 'Radiology',
        href: '/radiology/worklist',
        items: [
          { label: 'Studies to perform', value: toPerform, tone: toPerform > 0 ? 'warning' : undefined },
          { label: 'Reported — awaiting verification', value: toVerify, tone: toVerify > 0 ? 'info' : undefined },
        ],
      });
    }
    if (billingData) {
      const [collected, unpaid, billsToday] = billingData;
      sections.push({
        id: 'billing',
        title: 'Billing',
        href: '/billing',
        items: [
          { label: 'Collected today (₹)', value: roundMoney(collected?._sum?.amount || 0), tone: 'stable' },
          { label: 'Finalized bills today', value: billsToday },
          { label: 'Unpaid bills', value: unpaid, tone: unpaid > 0 ? 'warning' : undefined },
        ],
      });
    }

    const lists: DayList[] = doctorDay?.lists ?? [];
    const payload = {
      date: today,
      timeZone: tz,
      isDoctor: Boolean(doctorId),
      roles,
      sections: doctorDay ? orderSections([...sections, ...doctorDay.sections], doctor.doctorType) : sections,
      lists: doctorDay ? orderSections(lists, doctor.doctorType) : lists,
      upcomingTotalCount,
      upcomingAppointments: upcoming.map((a: any) => ({
        id: a.id,
        startTime: a.startTime,
        status: a.status,
        patientId: a.patient?.id,
        patientName: [a.patient?.firstName, a.patient?.lastName].filter(Boolean).join(' '),
        mrn: a.patient?.mrn,
        doctorName: a.doctor?.user ? `Dr. ${[a.doctor.user.firstName, a.doctor.user.lastName].filter(Boolean).join(' ')}` : undefined,
      })),
      lastUpdated: new Date().toISOString(),
    };

    if (process.env.NODE_ENV !== 'test') {
      await cacheSet(tenantCacheKey(tenantId, 'analytics', cacheKey), payload, 30);
    }

    res.json({
      success: true,
      data: payload,
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/analytics/dashboard (Live DB-backed Hospital Admin operational dashboard)
router.get(
  '/dashboard',
  requireAnyPermission(['analytics.view', 'dashboard.view', 'settings.update']),
  async (req, res, next) => {
    try {
      const tenantId = req.tenantId!;
      const userRoles = req.user?.roles || [];
      const userPerms = req.user?.permissions || [];
      const isAdminOrWildcard =
        userRoles.includes('Hospital Admin') ||
        userRoles.includes('System Administrator') ||
        userRoles.includes('Super Admin') ||
        userPerms.includes('*');
      const isAdminOrAnalytics = isAdminOrWildcard || userPerms.includes('analytics.view');

      const scopedHospitalId = req.hospitalId;

      // Parse & validate branchId ("all" only for admins within their hospital; specific branch validated against hospital)
      const rawBranchId = (req.query.branchId as string | undefined)?.trim();
      let scopedBranchId: string | undefined =
        rawBranchId && rawBranchId.toLowerCase() !== 'all' ? rawBranchId : req.branchId;
      if (rawBranchId && rawBranchId.toLowerCase() === 'all') {
        if (!isAdminOrWildcard) {
          return next(AppError.forbidden('All-branches dashboard scope requires administrator privileges'));
        }
        scopedBranchId = undefined;
      }

      const rawDeptId = (req.query.departmentId as string | undefined)?.trim();
      const hasDeptFilter = Boolean(rawDeptId && rawDeptId.toLowerCase() !== 'all');

      const dashCacheKey = `dashboard:${scopedHospitalId || 'all'}:${scopedBranchId || 'all'}:${hasDeptFilter ? rawDeptId : 'all'}:${String(req.query.from || '')}:${String(req.query.to || '')}:${isAdminOrAnalytics ? 'admin' : req.user!.userId}`;
      if (process.env.NODE_ENV !== 'test') {
        const cachedDash = await cacheGet<any>(tenantCacheKey(tenantId, 'analytics', dashCacheKey));
        if (cachedDash) {
          return res.json({ success: true, data: cachedDash });
        }
      }

      const [enabledModules, branchRow, deptRow, tzSetting] = await Promise.all([
        entitlementService.getTenantModules(tenantId),
        scopedBranchId
          ? prisma.branch.findFirst({
            where: {
              id: scopedBranchId,
              isActive: true,
              ...(scopedHospitalId ? { hospitalId: scopedHospitalId } : {}),
              hospital: { tenantId },
            },
            select: { id: true },
          })
          : Promise.resolve({ id: 'skip' }),
        hasDeptFilter
          ? prisma.department.findFirst({
            where: {
              id: rawDeptId,
              branch: {
                ...(scopedHospitalId ? { hospitalId: scopedHospitalId } : {}),
                hospital: { tenantId },
              },
            },
            select: { id: true },
          })
          : Promise.resolve(null),
        prisma.systemSetting
          .findFirst({ where: { tenantId, key: 'hospital_timezone' }, select: { value: true } })
          .catch(() => null),
      ]);

      if (scopedBranchId && !branchRow) {
        return next(AppError.forbidden('Invalid or unauthorized branchId for this hospital'));
      }
      if (hasDeptFilter && !deptRow) {
        return next(AppError.forbidden('Invalid or unauthorized departmentId for this hospital'));
      }
      const scopedDeptId = deptRow ? deptRow.id : undefined;

      const hasMod = (m: string) => enabledModules.includes(m);
      const hasPerm = (p: string) =>
        isAdminOrAnalytics ||
        userPerms.includes(p) ||
        userPerms.some((up) => up.endsWith('.*') && p.startsWith(up.slice(0, -1)));

      const timeZone = tzSetting?.value || 'Asia/Kolkata';

      const now = new Date();
      const todayStart = getTimeZoneDayStart(now, timeZone);
      const filter = parseAnalyticsFilter({
      ...(req.query as Record<string, unknown>),
      branchId:
        req.query.branchId === undefined && req.branchId
          ? req.branchId
          : req.query.branchId === 'all'
            ? undefined
            : req.query.branchId,
    });
      const rangeStart = filter.from || todayStart;
      const rangeEnd = filter.to || now;
      const dateRange = { gte: rangeStart, lte: rangeEnd };

      const hospitalBranchWhere = {
        ...(scopedHospitalId ? { hospitalId: scopedHospitalId } : {}),
        hospital: { tenantId },
      };

      const canSeePatients = hasMod('patients') && hasPerm('patients.read');
      const canSeeScheduling = hasMod('scheduling') && hasPerm('scheduling.appointments.read');
      const canSeeOpd = hasMod('opd') && hasPerm('opd.consultation.read');
      const canSeeIpd = hasMod('ipd') && hasPerm('ipd.admissions.read');
      const canSeeEr = hasMod('emergency') && hasPerm('emergency.board.view');
      const canSeeLab =
        hasMod('laboratory') &&
        (hasPerm('laboratory.worklist.read') || hasPerm('laboratory.results.read'));
      const canSeeRad = hasMod('radiology') && hasPerm('radiology.worklist.read');
      const canSeePharmacy = hasMod('pharmacy') && hasPerm('pharmacy.dispense');
      const canSeeBilling =
        hasMod('billing') && (hasPerm('billing.bills.read') || hasPerm('billing.payments.read'));
      const canSeeInventory =
        (hasMod('inventory') || hasMod('pharmacy')) && hasPerm('inventory.view');
      const canSeeHr =
        (hasMod('hr') || hasMod('assets')) &&
        (hasPerm('hr.employees.manage') || hasPerm('assets.manage'));
      const canSeeAudit = isAdminOrWildcard || hasPerm('audit.read');

      const warnings: string[] = [];
      const safeQuery = async <T>(section: string, promise: Promise<T>, fallback: T): Promise<T> => {
        try {
          return await promise;
        } catch {
          warnings.push(section);
          return fallback;
        }
      };

      const nearExpiryCutoff = new Date(now.getTime() + 90 * 86400_000);
      const in30Days = new Date(now.getTime() + 30 * 86400_000);
      const empScope: any = {
        tenantId,
        ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
        ...(scopedHospitalId || scopedBranchId
          ? {
            AND: [
              ...(scopedHospitalId
                ? [
                  {
                    OR: [
                      { department: { branch: { hospitalId: scopedHospitalId } } },
                      { user: { staffRecord: { branch: { hospitalId: scopedHospitalId } } } },
                      { user: { doctorRecord: { branch: { hospitalId: scopedHospitalId } } } },
                    ],
                  },
                ]
                : []),
              ...(scopedBranchId
                ? [
                  {
                    OR: [
                      { department: { branchId: scopedBranchId } },
                      { user: { staffRecord: { branchId: scopedBranchId } } },
                      { user: { doctorRecord: { branchId: scopedBranchId } } },
                    ],
                  },
                ]
                : []),
            ],
          }
          : {}),
      };

      const [
        hospital,
        branchRows,
        deptRows,
        staffGroups,
        userRows,
        activeRoles,
        recentAuditRaw,
        totalPatients,
        newPatientsPeriod,
        todayRegistrations,
        appointmentsPeriod,
        appointmentsToday,
        completedAppointments,
        cancelledAppointments,
        opdIntake,
        bedGroups,
        activeAdmissions,
        dischargesPeriod,
        erVisitsResult,
        pendingLabSamples,
        criticalLabAlerts,
        pendingRadiologyStudies,
        dispensesToday,
        todayEncounters,
        queueEntries,
        completedOrders,
        billingResult,
        inventoryResult,
        hrResult,
        pendingPrivacyRequests,
        activePrescriptionsCount,
        activeNews2Alerts,
        pendingBookingRequests,
      ] = await Promise.all([
        prisma.hospital.findFirst({
          where: { tenantId, ...(scopedHospitalId ? { id: scopedHospitalId } : {}) },
          select: { id: true, name: true, isActive: true, verificationStatus: true },
          orderBy: { createdAt: 'asc' },
        }),
        prisma.branch.findMany({ where: hospitalBranchWhere, select: { isActive: true } }),
        prisma.department.findMany({
          where: {
            branch: hospitalBranchWhere,
            ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
          },
          select: { id: true, name: true, code: true, type: true, isActive: true },
          orderBy: { name: 'asc' },
        }),
        prisma.staff.groupBy({
          by: ['isActive'],
          where: {
            branch: hospitalBranchWhere,
            ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
            ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
          },
          _count: { _all: true },
        }),
        scopedHospitalId
          ? prisma.user.findMany({
            where: {
              tenantId,
              OR: [
                { staffRecord: { branch: { hospitalId: scopedHospitalId } } },
                { doctorRecord: { branch: { hospitalId: scopedHospitalId } } },
              ],
            },
            select: { isActive: true },
          })
          : prisma.user.findMany({ where: { tenantId }, select: { isActive: true } }),
        req.prismaTenant.role.count({ where: { tenantId } }),
        canSeeAudit
          ? prisma.auditLog.findMany({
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
          })
          : Promise.resolve([]),
        canSeePatients
          ? prisma.patient.count({
            where: {
              tenantId,
              mergedIntoPatientId: null,
              OR: [{ registrationSource: null }, { registrationSource: { not: 'PHARMACY_WALK_IN' } }],
              ...(scopedHospitalId ? { hospitalId: scopedHospitalId } : {}),
              ...(scopedBranchId || scopedDeptId
                ? {
                    OR: [
                      {
                        appointments: {
                          some: {
                            ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
                            ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
                          },
                        },
                      },
                      {
                        encounters: {
                          some: {
                            ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
                            ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
                          },
                        },
                      },
                      {
                        admissions: {
                          some: {
                            ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
                            ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
                          },
                        },
                      },
                    ],
                  }
                : {}),
            },
          })
          : Promise.resolve(0),
        canSeePatients
          ? prisma.patient.count({
            where: {
              tenantId,
              mergedIntoPatientId: null,
              OR: [{ registrationSource: null }, { registrationSource: { not: 'PHARMACY_WALK_IN' } }],
              ...(scopedHospitalId ? { hospitalId: scopedHospitalId } : {}),
              createdAt: dateRange,
              ...(scopedBranchId || scopedDeptId
                ? {
                    OR: [
                      {
                        appointments: {
                          some: {
                            ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
                            ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
                          },
                        },
                      },
                      {
                        encounters: {
                          some: {
                            ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
                            ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
                          },
                        },
                      },
                      {
                        admissions: {
                          some: {
                            ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
                            ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
                          },
                        },
                      },
                    ],
                  }
                : {}),
            },
          })
          : Promise.resolve(0),
        canSeePatients
          ? prisma.patient.count({
            where: {
              tenantId,
              mergedIntoPatientId: null,
              OR: [{ registrationSource: null }, { registrationSource: { not: 'PHARMACY_WALK_IN' } }],
              ...(scopedHospitalId ? { hospitalId: scopedHospitalId } : {}),
              createdAt: { gte: todayStart },
              ...(scopedBranchId || scopedDeptId
                ? {
                    OR: [
                      {
                        appointments: {
                          some: {
                            ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
                            ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
                          },
                        },
                      },
                      {
                        encounters: {
                          some: {
                            ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
                            ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
                          },
                        },
                      },
                      {
                        admissions: {
                          some: {
                            ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
                            ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
                          },
                        },
                      },
                    ],
                  }
                : {}),
            },
          })
          : Promise.resolve(0),
        canSeeScheduling
          ? prisma.appointment.count({
            where: {
              tenantId,
              status: { not: 'CANCELLED' },
              appointmentDate: dateRange,
              ...(scopedHospitalId ? { branch: { hospitalId: scopedHospitalId } } : {}),
              ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
              ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
            },
          })
          : Promise.resolve(0),
        canSeeScheduling
          ? prisma.appointment.count({
            where: {
              tenantId,
              status: { not: 'CANCELLED' },
              appointmentDate: { gte: todayStart, lt: new Date(todayStart.getTime() + 24 * 60 * 60 * 1000) },
              ...(scopedHospitalId ? { branch: { hospitalId: scopedHospitalId } } : {}),
              ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
              ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
            },
          })
          : Promise.resolve(0),
        canSeeScheduling
          ? prisma.appointment.count({
            where: {
              tenantId,
              appointmentDate: dateRange,
              status: 'COMPLETED',
              ...(scopedHospitalId ? { branch: { hospitalId: scopedHospitalId } } : {}),
              ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
              ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
            },
          })
          : Promise.resolve(0),
        canSeeScheduling
          ? prisma.appointment.count({
            where: {
              tenantId,
              appointmentDate: dateRange,
              status: 'CANCELLED',
              ...(scopedHospitalId ? { branch: { hospitalId: scopedHospitalId } } : {}),
              ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
              ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
            },
          })
          : Promise.resolve(0),
        canSeeOpd
          ? prisma.encounter.count({
            where: {
              tenantId,
              type: 'OPD',
              createdAt: dateRange,
              ...(scopedHospitalId ? { hospitalId: scopedHospitalId } : {}),
              ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
              ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
            },
          })
          : Promise.resolve(0),
        canSeeIpd
          ? prisma.bed.groupBy({
            by: ['status'],
            where: {
              ward: {
                tenantId,
                ...(scopedHospitalId ? { branch: { hospitalId: scopedHospitalId } } : {}),
                ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
                ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
              },
            },
            _count: { _all: true },
          })
          : Promise.resolve([]),
        canSeeIpd
          ? prisma.admission.count({
            where: {
              tenantId,
              status: { in: ['ADMITTED', 'TRANSFERRED', 'DISCHARGE_PLANNED'] },
              ...(scopedHospitalId ? { hospitalId: scopedHospitalId } : {}),
              ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
              ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
            },
          })
          : Promise.resolve(0),
        canSeeIpd
          ? prisma.admission.count({
            where: {
              tenantId,
              status: 'DISCHARGED',
              actualDischargeDate: dateRange,
              ...(scopedHospitalId ? { hospitalId: scopedHospitalId } : {}),
              ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
              ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
            },
          })
          : Promise.resolve(0),
        canSeeEr
          ? Promise.all([
              prisma.encounter
                .count({
                  where: {
                    tenantId,
                    type: 'EMERGENCY',
                    createdAt: dateRange,
                    ...(scopedHospitalId ? { hospitalId: scopedHospitalId } : {}),
                    ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
                    ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
                  },
                })
                .catch(() => 0),
              prisma.encounter
                .count({
                  where: {
                    tenantId,
                    type: 'EMERGENCY',
                    status: { in: ['OPEN', 'IN_PROGRESS'] },
                    admission: { is: null },
                    ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
                  },
                })
                .catch(() => 0),
            ])
          : Promise.resolve([0, 0] as [number, number]),
        canSeeLab
          ? prisma.investigationOrderItem.count({
            where: {
              category: 'LABORATORY',
              status: { notIn: ['VERIFIED', 'CANCELLED'] },
              order: { tenantId },
            },
          })
          : Promise.resolve(0),
        canSeeLab
          ? prisma.criticalResult
            .count({
              where: {
                tenantId,
                status: 'PENDING',
              },
            })
            .catch(() => 0)
          : Promise.resolve(0),
        canSeeRad
          ? prisma.radiologyStudy.count({
            where: { tenantId, status: { in: ['SCHEDULED', 'IN_PROGRESS', 'COMPLETED'] } },
          })
          : Promise.resolve(null),
        canSeePharmacy
          ? prisma.pharmacyDispensing.count({ where: { tenantId, createdAt: dateRange } })
          : Promise.resolve(0),
        canSeeOpd || canSeeScheduling
          ? prisma.encounter.findMany({
            where: {
              tenantId,
              createdAt: dateRange,
              ...(scopedHospitalId ? { hospitalId: scopedHospitalId } : {}),
              ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
              ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
            },
            select: { createdAt: true },
          })
          : Promise.resolve([]),
        canSeeScheduling
          ? prisma.queue.findMany({
            where: {
              tenantId,
              queueDate: { gte: todayStart },
              status: 'COMPLETED',
              ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
              ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
            },
            select: { checkInTime: true, consultEndTime: true },
          })
          : Promise.resolve([]),
        canSeeLab || canSeeRad
          ? prisma.investigationOrder.findMany({
            where: { tenantId, status: { in: ['COMPLETED', 'RESULT_AVAILABLE'] } },
            take: 50,
            select: { createdAt: true, updatedAt: true },
          })
          : Promise.resolve([]),
        canSeeBilling
          ? Promise.all([
            loadReconciledRevenueMetrics(prisma, tenantId, {
              from: rangeStart,
              to: rangeEnd,
              ...(scopedHospitalId ? { hospitalId: scopedHospitalId } : {}),
              ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
              ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
            }),
            prisma.bill.aggregate({
              where: {
                tenantId,
                status: { not: 'CANCELLED' },
                billDate: { gte: todayStart },
                ...(scopedHospitalId ? { branch: { hospitalId: scopedHospitalId } } : {}),
                ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
              },
              _sum: { grossTotal: true },
            }),
            prisma.bill.count({
              where: {
                tenantId,
                status: { in: ['INVOICED', 'FINALIZED', 'PARTIALLY_PAID'] },
                outstandingAmount: { gt: 0 },
                billDate: dateRange,
                ...(scopedHospitalId ? { branch: { hospitalId: scopedHospitalId } } : {}),
                ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
                ...(scopedDeptId ? { encounter: { departmentId: scopedDeptId } } : {}),
              },
            }),
            prisma.refund
              .count({
                where: {
                  tenantId,
                  status: 'COMPLETED',
                  payment: {
                    bill: {
                      billDate: dateRange,
                      ...(scopedHospitalId ? { branch: { hospitalId: scopedHospitalId } } : {}),
                      ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
                      ...(scopedDeptId ? { encounter: { departmentId: scopedDeptId } } : {}),
                    },
                  },
                },
              })
              .catch(() => 0),
            hasMod('insurance') && hasPerm('insurance.claims.read')
              ? prisma.claim
                .count({ where: { tenantId, status: { in: ['SUBMITTED', 'UNDER_REVIEW'] } } })
                .catch(() => 0)
              : Promise.resolve(0),
          ])
          : Promise.resolve(null),
        canSeeInventory
          ? Promise.all([
            prisma.inventoryBatch
              .findMany({
                where: { tenantId },
                select: {
                  availableQty: true,
                  expiryDate: true,
                  product: { select: { reorderLevel: true } },
                },
              })
              .catch(() => []),
            hasMod('procurement') && hasPerm('procurement.create_po')
              ? prisma.purchaseOrder
                .count({ where: { tenantId, status: { in: ['DRAFT', 'ISSUED', 'APPROVED'] } } })
                .catch(() => 0)
              : Promise.resolve(0),
            hasMod('procurement') && hasPerm('procurement.create_po')
              ? prisma.purchaseRequest
                .count({ where: { tenantId, status: 'PENDING_APPROVAL' } })
                .catch(() => 0)
              : Promise.resolve(0),
          ])
          : Promise.resolve(null),
        canSeeHr
          ? Promise.all([
            hasMod('hr') && hasPerm('hr.employees.manage')
              ? safeQuery(
                'hr.employees',
                prisma.employee.count({ where: { ...empScope, status: 'ACTIVE' } }),
                0
              )
              : Promise.resolve(0),
            hasMod('hr') && hasPerm('hr.employees.manage')
              ? safeQuery(
                'hr.attendance',
                prisma.attendance.count({
                  where: { employee: empScope, date: { gte: todayStart }, status: 'PRESENT' },
                }),
                0
              )
              : Promise.resolve(0),
            hasMod('hr') && hasPerm('hr.employees.manage')
              ? safeQuery(
                'hr.leaves',
                prisma.leaveRequest.count({ where: { employee: empScope, status: 'PENDING' } }),
                0
              )
              : Promise.resolve(0),
            hasMod('assets') && hasPerm('assets.manage')
              ? safeQuery('assets.active', prisma.asset.count({ where: { tenantId, status: 'ACTIVE' } }), 0)
              : Promise.resolve(0),
            hasMod('hr') && hasPerm('hr.employees.manage')
              ? safeQuery(
                'hr.credentials',
                prisma.employeeCredential.count({
                  where: { employee: { tenantId }, expiryDate: { lte: in30Days, gte: now } },
                }),
                0
              )
              : Promise.resolve(0),
            hasMod('assets') && hasPerm('assets.manage')
              ? safeQuery(
                'assets.breakdowns',
                prisma.asset.count({
                  where: { tenantId, status: { in: ['MAINTENANCE', 'DOWN', 'BROKEN', 'OUT_OF_SERVICE'] } },
                }),
                0
              )
              : Promise.resolve(0),
          ])
          : Promise.resolve(null),
        hasPerm('privacy.requests.read')
          ? safeQuery(
            'privacy.requests',
            prisma.dataPrincipalRequest.count({
              where: { tenantId, status: { in: ['SUBMITTED', 'PENDING', 'IN_REVIEW'] } },
            }),
            0
          )
          : Promise.resolve(0),
        canSeePharmacy
          ? safeQuery(
            'pharmacy.prescriptions',
            prisma.prescription.count({
              where: { tenantId, status: { in: ['ACTIVE', 'PENDING', 'PRESCRIBED', 'PARTIALLY_DISPENSED'] } },
            }),
            0
          )
          : Promise.resolve(0),
        canSeeIpd || canSeeOpd || canSeeEr
          ? safeQuery(
            'clinical.news2Alerts',
            prisma.patientAlert.count({
              where: {
                isActive: true,
                description: { startsWith: 'NEWS2 ' },
                patient: { tenantId },
              },
            }),
            0
          )
          : Promise.resolve(0),
        canSeeScheduling
          ? safeQuery(
            'scheduling.pendingBookings',
            prisma.appointment.count({
              where: {
                tenantId,
                status: { in: ['REQUESTED', 'PENDING', 'RESCHEDULE_REQUESTED'] },
                ...(scopedHospitalId ? { branch: { hospitalId: scopedHospitalId } } : {}),
                ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
                ...(scopedDeptId ? { departmentId: scopedDeptId } : {}),
              },
            }),
            0
          )
          : Promise.resolve(0),
      ]);

      const [erVisits, activeErCount] = Array.isArray(erVisitsResult)
        ? erVisitsResult
        : [Number(erVisitsResult || 0), 0];
      const totalBranches = branchRows.length;
      const hospitalBranches = branchRows.filter((b) => b.isActive).length;
      const totalDepartments = deptRows.length;
      const clinicalUnits = deptRows.filter((d) => d.isActive).length;
      const totalStaff = staffGroups.reduce((s, g) => s + g._count._all, 0);
      const activePersonnel = staffGroups.find((g) => g.isActive)?._count._all || 0;
      const totalUsers = userRows.length;
      const activeUsers = userRows.filter((u) => u.isActive).length;
      const totalBeds = (bedGroups as Array<{ status: string; _count: { _all: number } }>).reduce(
        (s, g) => s + g._count._all,
        0
      );
      const occupiedBeds =
        (bedGroups as Array<{ status: string; _count: { _all: number } }>).find(
          (g) => g.status === 'OCCUPIED'
        )?._count._all || 0;
      const availableBedsCount =
        (bedGroups as Array<{ status: string; _count: { _all: number } }>).find(
          (g) => g.status === 'AVAILABLE'
        )?._count._all || 0;
      const cleaningBeds =
        (bedGroups as Array<{ status: string; _count: { _all: number } }>).find(
          (g) => g.status === 'CLEANING'
        )?._count._all || 0;
      const maintenanceBeds =
        (bedGroups as Array<{ status: string; _count: { _all: number } }>).find(
          (g) => g.status === 'MAINTENANCE'
        )?._count._all || 0;

      let financialOverview: any = null;
      if (billingResult) {
        const [reconciledPeriod, todayBillAgg, _pendingBillsRaw, refundCount, claimsCount] =
          billingResult;
        financialOverview = {
          todayBilling: roundMoney(Number(todayBillAgg._sum.grossTotal || 0)),
          periodBilling: reconciledPeriod.billedRevenue,
          collections: reconciledPeriod.collectedRevenue,
          outstanding: reconciledPeriod.outstandingBalance,
          byPaymentMethod: reconciledPeriod.byPaymentMethod,
          pendingBillsCount: reconciledPeriod.outstandingCount,
          refundCount,
          pendingClaimsCount: claimsCount,
        };
      }

      let inventoryOverview: any = null;
      if (inventoryResult) {
        const [allBatches, pendingPOs, pendingPRs] = inventoryResult;
        const availableStock = allBatches.reduce(
          (s: number, b: any) => s + Number(b.availableQty || 0),
          0
        );
        const stockByProduct = new Map<string, { qty: number; reorderLevel: number }>();
        for (const b of allBatches as any[]) {
          if (!b.productId) continue;
          const prev = stockByProduct.get(b.productId) || {
            qty: 0,
            reorderLevel: Number(b.product?.reorderLevel || 0),
          };
          prev.qty += Number(b.availableQty || 0);
          stockByProduct.set(b.productId, prev);
        }
        const lowStockCount = Array.from(stockByProduct.values()).filter(
          (p) => p.reorderLevel > 0 && p.qty <= p.reorderLevel
        ).length;
        const outOfStockCount = allBatches.filter(
          (b: any) => Number(b.availableQty || 0) <= 0
        ).length;
        const expiringBatchesCount = allBatches.filter(
          (b: any) => b.expiryDate && new Date(b.expiryDate) <= nearExpiryCutoff && b.availableQty > 0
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

      let hrOverview: any = null;
      let expiringCredentials = 0;
      let assetBreakdowns = 0;
      if (hrResult) {
        const [activeEmployees, presentToday, pendingLeaves, activeAssets, expCreds, brokenAssets] =
          hrResult;
        expiringCredentials = expCreds;
        assetBreakdowns = brokenAssets;
        hrOverview = {
          activeEmployees,
          activeStaff: activePersonnel,
          activeUsers,
          presentToday,
          pendingLeaves,
          activeAssets,
          expiringCredentials,
          assetBreakdowns,
        };
      }

      const canDeptComparison = isAdminOrAnalytics || hasPerm('departments.read');
      const depts = canDeptComparison
        ? deptRows
          .filter((d) => d.isActive && (!scopedDeptId || d.id === scopedDeptId))
          .slice(0, 25)
        : [];
      const deptIds = depts.map((d) => d.id);
      const auditUserIds = Array.from(
        new Set(recentAuditRaw.map((a: any) => a.userId).filter(Boolean))
      ) as string[];

      const [encGroups, queuePendingGroups, apptCompletedGroups, auditUsers] = await Promise.all([
        deptIds.length > 0
          ? safeQuery(
            'departments.encounters',
            prisma.encounter.groupBy({
              by: ['departmentId'],
              where: { tenantId, departmentId: { in: deptIds }, createdAt: dateRange },
              _count: { _all: true },
            }),
            []
          )
          : Promise.resolve([]),
        deptIds.length > 0
          ? safeQuery(
            'departments.queue',
            prisma.queue.groupBy({
              by: ['departmentId'],
              where: { tenantId, departmentId: { in: deptIds }, status: 'WAITING' },
              _count: { _all: true },
            }),
            []
          )
          : Promise.resolve([]),
        deptIds.length > 0
          ? safeQuery(
            'departments.completed',
            prisma.appointment.groupBy({
              by: ['departmentId'],
              where: { tenantId, departmentId: { in: deptIds }, appointmentDate: dateRange, status: 'COMPLETED' },
              _count: { _all: true },
            }),
            []
          )
          : Promise.resolve([]),
        auditUserIds.length > 0
          ? prisma.user.findMany({
            where: { id: { in: auditUserIds } },
            select: { id: true, firstName: true, lastName: true },
          })
          : Promise.resolve([]),
      ]);

      let departmentComparison: Array<{
        departmentId: string;
        departmentName: string;
        code: string;
        type: string;
        workload: number;
        pendingTasks: number;
        completedTasks: number;
        status: string;
        drilldownHref: string;
      }> = [];
      if (depts.length > 0) {
        const encMap = new Map(encGroups.map((g: any) => [g.departmentId, g._count._all]));
        const qMap = new Map(queuePendingGroups.map((g: any) => [g.departmentId, g._count._all]));
        const compMap = new Map(apptCompletedGroups.map((g: any) => [g.departmentId, g._count._all]));

        departmentComparison = depts.map((d) => {
          const deptType = (d.type || 'CLINICAL').toUpperCase();
          const drilldownHref =
            deptType === 'DIAGNOSTIC'
              ? '/laboratory'
              : deptType === 'ADMIN'
                ? '/hospitals'
                : '/opd';
          return {
            departmentId: d.id,
            departmentName: d.name,
            code: d.code,
            type: deptType,
            workload: Number(encMap.get(d.id) || 0),
            pendingTasks: Number(qMap.get(d.id) || 0),
            completedTasks: Number(compMap.get(d.id) || 0),
            status: 'ACTIVE',
            drilldownHref,
          };
        });
      }

      const availableBeds = availableBedsCount;
      const bedOccupancy = totalBeds > 0 ? Number(((occupiedBeds / totalBeds) * 100).toFixed(1)) : 0;

      // Consolidated Operational Alerts & Pending Actions for Hospital Admin
      const pendingActions: Array<{ id: string; title: string; count: number; href: string; severity: string }> = [];
      if (canSeeScheduling && pendingBookingRequests > 0) {
        pendingActions.push({ id: 'pending-bookings', title: 'New Booking Requests (Requested / Pending)', count: pendingBookingRequests, href: '/appointments?status=REQUESTED', severity: 'warning' });
      }
      if (activeNews2Alerts > 0) {
        pendingActions.push({ id: 'news2-critical', title: 'High / Red-Flag NEWS2 Clinical Alerts', count: activeNews2Alerts, href: '/ipd/nursing', severity: 'critical' });
      }
      if (criticalLabAlerts > 0) {
        pendingActions.push({ id: 'lab-critical', title: 'Unacknowledged Critical Lab Results', count: criticalLabAlerts, href: '/laboratory', severity: 'critical' });
      }
      if (canSeeIpd && totalBeds > 0 && bedOccupancy >= 90) {
        pendingActions.push({ id: 'bed-occupancy-high', title: `High Bed Occupancy (${bedOccupancy}%)`, count: 1, href: '/ipd/bed-board', severity: 'critical' });
      } else if (canSeeIpd && totalBeds > 0 && availableBeds <= 2) {
        pendingActions.push({ id: 'bed-shortage', title: 'Low Available Bed Capacity', count: 1, href: '/ipd/bed-board', severity: 'warning' });
      }
      if (canSeeEr && erVisits > 0) {
        pendingActions.push({ id: 'er-active', title: 'Emergency Visits in Period', count: erVisits, href: '/operations/emergency', severity: 'warning' });
      }
      if (canSeeLab && pendingLabSamples > 0) {
        pendingActions.push({ id: 'lab-pending', title: 'Unprocessed Lab Samples', count: pendingLabSamples, href: '/laboratory/worklist', severity: 'info' });
      }
      if (canSeeRad && pendingRadiologyStudies && pendingRadiologyStudies > 0) {
        pendingActions.push({ id: 'rad-pending', title: 'Pending Radiology Reports', count: pendingRadiologyStudies, href: '/radiology/worklist', severity: 'info' });
      }
      if (canSeePharmacy && activePrescriptionsCount > 0) {
        pendingActions.push({ id: 'pharmacy-pending', title: 'Active Prescriptions Pending Dispense', count: activePrescriptionsCount, href: '/pharmacy/prescriptions', severity: 'info' });
      }
      if (financialOverview?.pendingBillsCount > 0) {
        pendingActions.push({ id: 'pending-bills', title: 'Bills with Outstanding Balance', count: financialOverview.pendingBillsCount, href: '/billing/invoices', severity: 'warning' });
      }
      if (financialOverview?.pendingClaimsCount > 0) {
        pendingActions.push({ id: 'pending-claims', title: 'Pending Insurance Claims', count: financialOverview.pendingClaimsCount, href: '/billing/insurance', severity: 'info' });
      }
      if (inventoryOverview?.pendingPRs > 0) {
        pendingActions.push({ id: 'pending-prs', title: 'Purchase Requisitions Awaiting Approval', count: inventoryOverview.pendingPRs, href: '/approvals', severity: 'info' });
      }
      if (inventoryOverview?.lowStockCount > 0) {
        pendingActions.push({ id: 'low-stock', title: 'Low-Stock Inventory Batches', count: inventoryOverview.lowStockCount, href: '/inventory', severity: 'warning' });
      }
      if (hrOverview?.pendingLeaves > 0) {
        pendingActions.push({ id: 'pending-leaves', title: 'Employee Leave Requests Pending', count: hrOverview.pendingLeaves, href: '/approvals', severity: 'info' });
      }
      if (expiringCredentials > 0) {
        pendingActions.push({ id: 'expiring-creds', title: 'Expiring Employee Credentials (30d)', count: expiringCredentials, href: '/hr/employees', severity: 'warning' });
      }
      if (assetBreakdowns > 0) {
        pendingActions.push({ id: 'asset-breakdowns', title: 'Open Biomedical Asset Breakdowns', count: assetBreakdowns, href: '/finance/assets', severity: 'critical' });
      }
      if (pendingPrivacyRequests > 0) {
        pendingActions.push({ id: 'privacy-requests', title: 'Pending DPDP Privacy Requests', count: pendingPrivacyRequests, href: '/settings/privacy', severity: 'warning' });
      }
      const hourlyCounts = new Array(12).fill(0);
      const hourFmt = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hour12: false });
      todayEncounters.forEach((enc: any) => {
        const hour = Number(hourFmt.format(new Date(enc.createdAt))) % 24;
        if (hour >= 8 && hour <= 19) hourlyCounts[hour - 8]++;
      });
      const totalClinicHoursVisits = hourlyCounts.reduce((a, b) => a + b, 0);
      const averageVisitsPerHour = Number((totalClinicHoursVisits / 12).toFixed(1));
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

      const auditUserMap = new Map(
        auditUsers.map((u) => [u.id, `${u.firstName} ${u.lastName}`.trim()])
      );

      const dashboardPayload = {
        lastUpdated: now.toISOString(),
        timeZone,
        enabledModules,
        warnings,
        departmentComparison,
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
        patientOverview: canSeePatients
          ? {
            totalPatients,
            newRegistrationsPeriod: newPatientsPeriod,
            todayRegistrations,
            appointmentsPeriod: canSeeScheduling ? appointmentsPeriod : null,
            appointmentsToday: canSeeScheduling ? appointmentsToday : null,
            pendingBookingRequests: canSeeScheduling ? pendingBookingRequests : null,
            completedAppointments: canSeeScheduling ? completedAppointments : null,
            cancelledAppointments: canSeeScheduling ? cancelledAppointments : null,
            activeAdmissions: canSeeIpd ? activeAdmissions : null,
            dischargesPeriod: canSeeIpd ? dischargesPeriod : null,
            bedOccupancy: canSeeIpd ? bedOccupancy : null,
            occupiedBeds: canSeeIpd ? occupiedBeds : null,
            availableBeds: canSeeIpd ? availableBeds : null,
            cleaningBeds: canSeeIpd ? cleaningBeds : null,
            maintenanceBeds: canSeeIpd ? maintenanceBeds : null,
            totalBeds: canSeeIpd ? totalBeds : null,
          }
          : null,
        clinicalOperations: {
          opdIntake: canSeeOpd ? opdIntake : null,
          activeAdmissions: canSeeIpd ? activeAdmissions : null,
          bedOccupancy: canSeeIpd ? bedOccupancy : null,
          occupiedBeds: canSeeIpd ? occupiedBeds : null,
          availableBeds: canSeeIpd ? availableBeds : null,
          cleaningBeds: canSeeIpd ? cleaningBeds : null,
          maintenanceBeds: canSeeIpd ? maintenanceBeds : null,
          totalBeds: canSeeIpd ? totalBeds : null,
          erVisits: canSeeEr ? erVisits : null,
          activeErCount: canSeeEr ? activeErCount : null,
          pendingLabSamples: canSeeLab ? pendingLabSamples : null,
          criticalLabAlerts: canSeeLab ? criticalLabAlerts : null,
          activeNews2Alerts,
          pendingRadiologyStudies: canSeeRad ? pendingRadiologyStudies : null,
          dispensesToday: canSeePharmacy ? dispensesToday : null,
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
      };

      if (process.env.NODE_ENV !== 'test') {
        await cacheSet(tenantCacheKey(tenantId, 'analytics', dashCacheKey), dashboardPayload, 45);
      }

      res.json({
        success: true,
        data: dashboardPayload,
      });
    } catch (err) {
      next(err);
    }
  }
);

// Remaining analytics routes require the analytics module entitlement
router.use(requireModule('analytics'));

// Enforce hospital ownership of any ?branchId= query param across all analytics & export endpoints
router.use(async (req, _res, next) => {
  try {
    const rawBranch = (req.query.branchId as string | undefined)?.trim();
    if (rawBranch && rawBranch.toLowerCase() !== 'all' && rawBranch !== 'undefined') {
      const b = await req.prismaTenant.branch.findFirst({
        where: { id: rawBranch, isActive: true },
        select: { id: true },
      });
      if (!b) {
        return next(AppError.forbidden('Unauthorized branchId for analytics scope'));
      }
    }
    next();
  } catch (err) {
    next(err);
  }
});

function hasPermission(req: any, perm: string): boolean {
  const perms: string[] = req.user?.permissions || [];
  return perms.includes('*') || perms.includes(perm);
}

// GET /api/v1/analytics/kpis (Backward-compatible KPI summary + date/dept filter support)
router.get('/kpis', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const filter = parseAnalyticsFilter({
      ...(req.query as Record<string, unknown>),
      branchId:
        req.query.branchId === undefined && req.branchId
          ? req.branchId
          : req.query.branchId === 'all'
            ? undefined
            : req.query.branchId,
    });
    const dateWhere = filter.from || filter.to ? { ...(filter.from ? { gte: filter.from } : {}), ...(filter.to ? { lte: filter.to } : {}) } : undefined;

    const totalBeds = await req.prismaTenant.bed.count({
      where: {
        ward: {
          tenantId,
          ...(filter.branchId ? { branchId: filter.branchId } : {}),
          ...(filter.departmentId ? { departmentId: filter.departmentId } : {}),
        },
      },
    });
    const occupiedBeds = await req.prismaTenant.bed.count({
      where: {
        status: 'OCCUPIED',
        ward: {
          tenantId,
          ...(filter.branchId ? { branchId: filter.branchId } : {}),
          ...(filter.departmentId ? { departmentId: filter.departmentId } : {}),
        },
      },
    });
    const occupancyRate = totalBeds > 0 ? Number(((occupiedBeds / totalBeds) * 100).toFixed(1)) : 0;

    const activeAdmissions = await req.prismaTenant.admission.count({
      where: {
        tenantId,
        status: { in: ['ADMITTED', 'TRANSFERRED', 'DISCHARGE_PLANNED'] },
        ...(filter.branchId ? { branchId: filter.branchId } : {}),
        ...(filter.departmentId ? { departmentId: filter.departmentId } : {}),
      },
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
          infectionRateNote: 'Not Tracked',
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
    const filter = parseAnalyticsFilter({
      ...(req.query as Record<string, unknown>),
      branchId:
        req.query.branchId === undefined && req.branchId
          ? req.branchId
          : req.query.branchId === 'all'
            ? undefined
            : req.query.branchId,
    });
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
    if (process.env.NODE_ENV !== 'test') {
      const cached = await cacheGet<any>(tenantCacheKey(tenantId, 'analytics', cacheKey));
      if (cached) {
        return res.json({ success: true, data: cached, cached: true });
      }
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
        req.prismaTenant.admission.count({ where: { tenantId, status: { in: ['ADMITTED', 'TRANSFERRED', 'DISCHARGE_PLANNED'] } } }),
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

    if (process.env.NODE_ENV !== 'test') {
      await cacheSet(tenantCacheKey(tenantId, 'analytics', cacheKey), payload, 60);
    }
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
    const branchId = typeof req.query.branchId === 'string' && req.query.branchId.trim() ? req.query.branchId.trim() : undefined;
    const departmentId = typeof req.query.departmentId === 'string' && req.query.departmentId.trim() ? req.query.departmentId.trim() : undefined;
    const startDate = new Date();
    startDate.setUTCDate(startDate.getUTCDate() - days + 1);
    startDate.setUTCHours(0, 0, 0, 0);

    const branchFilter = branchId ? { branchId } : {};
    const deptFilter = departmentId ? { departmentId } : {};
    const billDeptFilter = departmentId ? { encounter: { departmentId } } : {};
    const tz = await resolveHospitalTimeZone(req.prismaTenant, branchId);
    const toTzDateStr = (d: Date) =>
      new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(d);

    const [encounters, bills, payments] = await Promise.all([
      req.prismaTenant.encounter.findMany({
        where: { tenantId, ...branchFilter, ...deptFilter, createdAt: { gte: startDate } },
        select: { createdAt: true },
      }),
      req.prismaTenant.bill.findMany({
        where: { tenantId, status: { not: 'CANCELLED' }, ...branchFilter, ...billDeptFilter, billDate: { gte: startDate } },
        select: { billDate: true, grossTotal: true },
      }),
      req.prismaTenant.payment.findMany({
        where: {
          tenantId,
          status: { in: ['SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED'] },
          paymentType: { notIn: ['ADVANCE', 'ADVANCE_APPLICATION'] },
          ...(branchId || departmentId ? { bill: { ...branchFilter, ...billDeptFilter } } : {}),
          paymentDate: { gte: startDate },
        },
        select: {
          paymentDate: true,
          amount: true,
          refunds: { select: { amount: true, status: true } },
        },
      }),
    ]);

    const dailyMap = new Map<
      string,
      { date: string; encounters: number; opdVisits: number; billed: number; revenue: number; collected: number }
    >();
    const todayTz = todayInTimeZone(tz);
    const [tY, tM, tD] = todayTz.split('-').map(Number);
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(Date.UTC(tY, tM - 1, tD - i));
      const iso = d.toISOString().split('T')[0];
      dailyMap.set(iso, { date: iso, encounters: 0, opdVisits: 0, billed: 0, revenue: 0, collected: 0 });
    }

    encounters.forEach((e: any) => {
      const iso = toTzDateStr(new Date(e.createdAt));
      const bucket = dailyMap.get(iso);
      if (bucket) {
        bucket.encounters++;
        bucket.opdVisits++;
      }
    });
    bills.forEach((b: any) => {
      const iso = toTzDateStr(new Date(b.billDate));
      const bucket = dailyMap.get(iso);
      if (bucket) {
        bucket.billed = roundMoney(bucket.billed + (b.grossTotal || 0));
        bucket.revenue = bucket.billed;
      }
    });
    payments.forEach((p: any) => {
      const iso = toTzDateStr(new Date(p.paymentDate));
      const bucket = dailyMap.get(iso);
      if (bucket) {
        const refunded = Array.isArray(p.refunds)
          ? p.refunds
            .filter((r: any) => !r.status || r.status === 'COMPLETED')
            .reduce((s: number, r: any) => s + Number(r.amount || 0), 0)
          : 0;
        const net = Math.max(0, roundMoney(Number(p.amount || 0) - refunded));
        bucket.collected = roundMoney(bucket.collected + net);
      }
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
      const filter = parseAnalyticsFilter({
      ...(req.query as Record<string, unknown>),
      branchId:
        req.query.branchId === undefined && req.branchId
          ? req.branchId
          : req.query.branchId === 'all'
            ? undefined
            : req.query.branchId,
    });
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

// Helper to read/write per-tenant cached analytics tab payloads cleanly
async function cachedAnalyticsTab<T>(
  tenantId: string,
  tabKey: string,
  query: Record<string, unknown>,
  loader: () => Promise<T>,
  ttlMs = 30_000
): Promise<T> {
  if (process.env.NODE_ENV === 'test' || query.fresh === '1') {
    return loader();
  }
  const cacheSubKey = `${tabKey}:${JSON.stringify({
    from: query.from || '',
    to: query.to || '',
    branchId: query.branchId || '',
    departmentId: query.departmentId || '',
    historyDays: query.historyDays || '',
    forecastDays: query.forecastDays || '',
  })}`;
  const hit = getCachedAnalytics<T>(tenantId, cacheSubKey);
  if (hit) return hit;
  const fresh = await loader();
  setCachedAnalytics(tenantId, cacheSubKey, fresh, ttlMs);
  return fresh;
}

// GET /api/v1/analytics/patients
router.get('/patients', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const filter = parseAnalyticsFilter({
      ...(req.query as Record<string, unknown>),
      branchId:
        req.query.branchId === undefined && req.branchId
          ? req.branchId
          : req.query.branchId === 'all'
            ? undefined
            : req.query.branchId,
    });
    const data = await cachedAnalyticsTab(req.tenantId!, 'patients', req.query as Record<string, unknown>, () =>
      getPatientAnalytics(req.prismaTenant, req.tenantId!, filter)
    );
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/analytics/opd
router.get('/opd', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const filter = parseAnalyticsFilter({
      ...(req.query as Record<string, unknown>),
      branchId:
        req.query.branchId === undefined && req.branchId
          ? req.branchId
          : req.query.branchId === 'all'
            ? undefined
            : req.query.branchId,
    });
    const data = await cachedAnalyticsTab(req.tenantId!, 'opd', req.query as Record<string, unknown>, () =>
      getOpdAnalytics(req.prismaTenant, req.tenantId!, filter)
    );
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/analytics/ipd
router.get('/ipd', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const filter = parseAnalyticsFilter({
      ...(req.query as Record<string, unknown>),
      branchId:
        req.query.branchId === undefined && req.branchId
          ? req.branchId
          : req.query.branchId === 'all'
            ? undefined
            : req.query.branchId,
    });
    const data = await cachedAnalyticsTab(req.tenantId!, 'ipd', req.query as Record<string, unknown>, () =>
      getIpdAnalytics(req.prismaTenant, req.tenantId!, filter)
    );
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/analytics/clinical-quality
router.get('/clinical-quality', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const filter = parseAnalyticsFilter({
      ...(req.query as Record<string, unknown>),
      branchId:
        req.query.branchId === undefined && req.branchId
          ? req.branchId
          : req.query.branchId === 'all'
            ? undefined
            : req.query.branchId,
    });
    const data = await cachedAnalyticsTab(req.tenantId!, 'clinical-quality', req.query as Record<string, unknown>, () =>
      getClinicalQualityAnalytics(req.prismaTenant, req.tenantId!, filter)
    );
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/analytics/diagnostics-detailed
router.get('/diagnostics-detailed', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const filter = parseAnalyticsFilter({
      ...(req.query as Record<string, unknown>),
      branchId:
        req.query.branchId === undefined && req.branchId
          ? req.branchId
          : req.query.branchId === 'all'
            ? undefined
            : req.query.branchId,
    });
    const data = await cachedAnalyticsTab(req.tenantId!, 'diagnostics-detailed', req.query as Record<string, unknown>, () =>
      getDiagnosticsDetailedAnalytics(req.prismaTenant, req.tenantId!, filter)
    );
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/analytics/specialized-departments
router.get('/specialized-departments', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const filter = parseAnalyticsFilter({
      ...(req.query as Record<string, unknown>),
      branchId:
        req.query.branchId === undefined && req.branchId
          ? req.branchId
          : req.query.branchId === 'all'
            ? undefined
            : req.query.branchId,
    });
    const includeDonorDetails = hasPermission(req, 'bloodbank.donors.read');
    const data = await cachedAnalyticsTab(
      req.tenantId!,
      `specialized-departments:${includeDonorDetails ? 'full' : 'redacted'}`,
      req.query as Record<string, unknown>,
      () => getSpecializedDepartmentsAnalytics(req.prismaTenant, req.tenantId!, filter, { includeDonorDetails })
    );
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/analytics/inventory-procurement
router.get('/inventory-procurement', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const filter = parseAnalyticsFilter({
      ...(req.query as Record<string, unknown>),
      branchId:
        req.query.branchId === undefined && req.branchId
          ? req.branchId
          : req.query.branchId === 'all'
            ? undefined
            : req.query.branchId,
    });
    const data = await cachedAnalyticsTab(req.tenantId!, 'inventory-procurement', req.query as Record<string, unknown>, () =>
      getInventoryProcurementAnalytics(req.prismaTenant, req.tenantId!, filter)
    );
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/analytics/hr-assets
router.get('/hr-assets', requirePermission('analytics.view'), async (req, res, next) => {
  try {
    const filter = parseAnalyticsFilter({
      ...(req.query as Record<string, unknown>),
      branchId:
        req.query.branchId === undefined && req.branchId
          ? req.branchId
          : req.query.branchId === 'all'
            ? undefined
            : req.query.branchId,
    });
    const includeSalaryDetails = hasPermission(req, 'hr.employees.manage') || hasPermission(req, 'finance.ledger.view');
    const data = await cachedAnalyticsTab(
      req.tenantId!,
      `hr-assets:${includeSalaryDetails ? 'full' : 'redacted'}`,
      req.query as Record<string, unknown>,
      () => getHrAssetsAnalytics(req.prismaTenant, req.tenantId!, filter, { includeSalaryDetails })
    );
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
    const data = await cachedAnalyticsTab(req.tenantId!, 'forecasts', req.query as Record<string, unknown>, () =>
      getPredictiveForecasts(req.prismaTenant, req.tenantId!, historyDays, forecastDays)
    );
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
    const filter = parseAnalyticsFilter({
      ...(req.query as Record<string, unknown>),
      branchId:
        req.query.branchId === undefined && req.branchId
          ? req.branchId
          : req.query.branchId === 'all'
            ? undefined
            : req.query.branchId,
    });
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
    const filter = parseAnalyticsFilter({
      ...(req.query as Record<string, unknown>),
      branchId:
        req.query.branchId === undefined && req.branchId
          ? req.branchId
          : req.query.branchId === 'all'
            ? undefined
            : req.query.branchId,
    });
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
    const filter = parseAnalyticsFilter({
      ...(req.query as Record<string, unknown>),
      branchId:
        req.query.branchId === undefined && req.branchId
          ? req.branchId
          : req.query.branchId === 'all'
            ? undefined
            : req.query.branchId,
    });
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
        const finData = await getFinancialAnalytics(req.prismaTenant, tenantId, filter, 'daily');
        summaryItems = [
          { label: 'Total Billed Revenue (INR)', value: finData.summary.billedRevenue.toFixed(2) },
          { label: 'Total Collected Revenue (INR)', value: finData.summary.collectedRevenue.toFixed(2) },
          { label: 'Net Collections (INR)', value: finData.summary.netCollections.toFixed(2) },
          { label: 'Outstanding Receivables (INR)', value: finData.summary.outstandingBalance.toFixed(2) },
        ];
        rows = [
          ['Total Billed Revenue', finData.summary.billedRevenue, 'Billing'],
          ['Total Collected Revenue', finData.summary.collectedRevenue, 'Collections'],
          ['Net Collections', finData.summary.netCollections, 'Collections'],
          ['Outstanding Receivables', finData.summary.outstandingBalance, 'AR'],
          ['Total Discounts', finData.summary.totalDiscounts, 'Adjustments'],
          ['Total Refunds', finData.summary.totalRefunded, 'Adjustments'],
          ...Object.entries(finData.byPaymentMethod || {}).map(([m, amt]) => [`Payment Method: ${m}`, Number(amt), 'Payment Method']),
        ];
        totalsLine = `Billed: INR ${finData.summary.billedRevenue.toFixed(2)} | Net Collected: INR ${finData.summary.netCollections.toFixed(2)}`;
      } else if (reportType === 'INVENTORY_SUMMARY' || reportType === 'PHARMACY_SUMMARY') {
        const invData = await getInventoryProcurementAnalytics(req.prismaTenant, tenantId, filter);
        summaryItems = [
          { label: 'Inventory Valuation (INR)', value: Number(invData.inventory.totalCostValuation || 0).toFixed(2) },
          { label: 'Low Stock SKUs', value: String(invData.inventory.lowStockCount || 0) },
          { label: 'Purchase Orders', value: String(invData.procurement.purchaseOrdersTotal || 0) },
        ];
        rows = [
          ['Inventory Cost Valuation', invData.inventory.totalCostValuation, 'Inventory'],
          ['Inventory Selling Valuation', invData.inventory.totalSellingValuation, 'Inventory'],
          ['Low Stock SKUs', invData.inventory.lowStockCount, 'Inventory'],
          ['Near Expiry Batches', invData.inventory.nearExpiryBatches, 'Inventory'],
          ['Purchase Orders Total', invData.procurement.purchaseOrdersTotal, 'Procurement'],
          ['Actual Receipt Expenditure (INR)', invData.procurement.actualReceiptExpenditure, 'Procurement'],
        ];
        totalsLine = `Inventory Valuation: INR ${Number(invData.inventory.totalCostValuation || 0).toFixed(2)}`;
      } else if (reportType === 'PATIENT_ANALYTICS') {
        const patData = await getPatientAnalytics(req.prismaTenant, tenantId, filter);
        summaryItems = [
          { label: 'Total Patients', value: String(patData.totalPatients) },
          { label: 'New Registrations', value: String(patData.newRegistrations) },
          { label: 'Returning Patients', value: String(patData.returningPatients) },
        ];
        rows = [
          ['Total Registered Patients', patData.totalPatients, 'Patients'],
          ['New Registrations', patData.newRegistrations, 'Patients'],
          ['Unique Visiting Patients', patData.uniqueVisitingPatients, 'Patients'],
          ['Returning Patients', patData.returningPatients, 'Patients'],
          ['Follow-up Completion (%)', patData.followUpCompletionRatePercent, 'Follow-ups'],
          ...Object.entries(patData.ageGroupDistribution || {}).map(([a, c]) => [`Age Group: ${a}`, Number(c), 'Demographics']),
        ];
        totalsLine = `Total Patients: ${patData.totalPatients} | New: ${patData.newRegistrations}`;
      } else if (reportType === 'OPD_ANALYTICS') {
        const opd = await getOpdAnalytics(req.prismaTenant, tenantId, filter);
        summaryItems = [
          { label: 'Total OPD Visits', value: String(opd.totalOpdVisits) },
          { label: 'Total Appointments', value: String(opd.totalAppointments) },
          { label: 'Avg Wait (min)', value: String(opd.averageWaitingTimeMinutes ?? 'N/A') },
        ];
        rows = [
          ['Total OPD Visits', opd.totalOpdVisits, 'OPD'],
          ['Total Appointments', opd.totalAppointments, 'Scheduling'],
          ['Completed Appointments', opd.completedAppointments, 'Scheduling'],
          ['Walk-in Visits', opd.walkInVisits, 'OPD'],
          ['Scheduled Visits', opd.scheduledVisits, 'OPD'],
          ['Appointment Utilization (%)', opd.appointmentUtilizationPercent, 'KPI'],
          ['Cancellation Rate (%)', opd.cancellationRatePercent, 'KPI'],
        ];
        totalsLine = `OPD Visits: ${opd.totalOpdVisits} | Utilization: ${opd.appointmentUtilizationPercent}%`;
      } else if (reportType === 'IPD_ANALYTICS') {
        const ipd = await getIpdAnalytics(req.prismaTenant, tenantId, filter);
        summaryItems = [
          { label: 'Active Admissions', value: String(ipd.currentAdmissions) },
          { label: 'Discharges', value: String(ipd.dischargesCount) },
          { label: 'Bed Occupancy', value: `${ipd.bedOccupancyPercent}%` },
        ];
        rows = [
          ['Active Admissions (Census)', ipd.currentAdmissions, 'IPD'],
          ['Discharges Count', ipd.dischargesCount, 'IPD'],
          ['Total Beds', ipd.totalBeds, 'Beds'],
          ['Occupied Beds', ipd.occupiedBeds, 'Beds'],
          ['Available Beds', ipd.availableBeds, 'Beds'],
          ['Bed Occupancy (%)', ipd.bedOccupancyPercent, 'KPI'],
          ['Average Length of Stay (Days)', ipd.averageLengthOfStayDays, 'KPI'],
        ];
        totalsLine = `Census: ${ipd.currentAdmissions} | Occupancy: ${ipd.bedOccupancyPercent}%`;
      } else if (reportType === 'CLINICAL_QUALITY') {
        const cq = await getClinicalQualityAnalytics(req.prismaTenant, tenantId, filter);
        summaryItems = [
          { label: 'Encounters', value: String(cq.encounterVolume) },
          { label: 'Emergency Workload', value: String(cq.emergencyWorkload) },
          { label: 'Discharge Summary (%)', value: `${cq.dischargeSummaryCompletionPercent}%` },
        ];
        rows = [
          ['Encounter Volume', cq.encounterVolume, 'Clinical'],
          ['Emergency Workload', cq.emergencyWorkload, 'Emergency'],
          ['ICU Flowsheet Entries', cq.icuFlowsheetEntries, 'ICU'],
          ['Surgery Volume', cq.surgeryVolume, 'OT'],
          ['MAR Administrations', cq.medicationAdministrations, 'Nursing'],
          ['Discharge Summary Completion (%)', cq.dischargeSummaryCompletionPercent, 'Quality'],
        ];
        totalsLine = `Encounters: ${cq.encounterVolume} | Surgeries: ${cq.surgeryVolume}`;
      } else if (reportType === 'DIAGNOSTICS_SUMMARY') {
        const diag = await getDiagnosticsDetailedAnalytics(req.prismaTenant, tenantId, filter);
        summaryItems = [
          { label: 'Total Lab Orders', value: String(diag.laboratory.totalOrderedTests) },
          { label: 'Critical Alerts', value: String(diag.laboratory.criticalResultsTotal) },
          { label: 'Radiology Studies', value: String(diag.radiology.totalStudies) },
        ];
        rows = [
          ['Lab Ordered Tests', diag.laboratory.totalOrderedTests, 'Laboratory'],
          ['Lab Total Samples', diag.laboratory.totalSamples, 'Laboratory'],
          ['Lab Pending Tests', diag.laboratory.pendingTests, 'Laboratory'],
          ['Lab Critical Results', diag.laboratory.criticalResultsTotal, 'Laboratory'],
          ['Lab Avg TAT (min)', diag.laboratory.averageTurnaroundMinutes, 'Laboratory'],
          ['Radiology Total Studies', diag.radiology.totalStudies, 'Radiology'],
          ['Radiology Completed', diag.radiology.completedStudies, 'Radiology'],
          ['Radiology Verified', diag.radiology.verifiedStudies, 'Radiology'],
        ];
        totalsLine = `Lab Tests: ${diag.laboratory.totalOrderedTests} | Rad Studies: ${diag.radiology.totalStudies}`;
      } else if (reportType === 'HR_ASSETS_SUMMARY') {
        const hrAssets = await getHrAssetsAnalytics(req.prismaTenant, tenantId, filter);
        const presentAttendance = hrAssets.hr.attendanceByStatus?.PRESENT || 0;
        const pendingLeaves = hrAssets.hr.leavesByStatus?.PENDING || 0;
        summaryItems = [
          { label: 'Total Employees', value: String(hrAssets.hr.totalEmployees) },
          { label: 'Total Assets', value: String(hrAssets.assets.totalAssets) },
          { label: 'Maintenance Tasks', value: String(hrAssets.assets.maintenanceTasksCount) },
        ];
        rows = [
          ['Total Active Employees', hrAssets.hr.totalEmployees, 'HR'],
          ['Present Attendance', presentAttendance, 'HR'],
          ['Pending Leaves', pendingLeaves, 'HR'],
          ['Total Assets', hrAssets.assets.totalAssets, 'Assets'],
          ['Total Acquisition Value (INR)', hrAssets.assets.totalAcquisitionValue, 'Assets'],
          ['Maintenance Tasks', hrAssets.assets.maintenanceTasksCount, 'CMMS'],
        ];
        totalsLine = `Employees: ${hrAssets.hr.totalEmployees} | Assets: ${hrAssets.assets.totalAssets}`;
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
