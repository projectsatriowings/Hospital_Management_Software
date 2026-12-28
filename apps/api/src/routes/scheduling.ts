import { Router } from 'express';
import { autoAssignNurseForAppointment } from './vitalsAssessments';
import { z } from 'zod';
import { prisma, createTenantClient } from '@enterprise-hms/database';
import { authenticateToken, requireModule, requirePermission } from '../middleware/auth';
import { AppError } from '../utils/errors';
import { assertTenantOwnership } from '../utils/tenantOwnership';
import { resolveHospitalTimeZone, zonedWallTimeToUtc, todayInTimeZone } from '../utils/hospitalTime';
import { invalidateAnalyticsCache } from '../services/analyticsService';
import { invalidateTenantCache } from '../utils/tenantCache';
import { notificationService } from '../services/notifications';

const router = Router();

// All routes require authentication and scheduling module entitlement
// (must stay above every route — handlers use req.prismaTenant from auth)
router.use(authenticateToken);
router.use(requireModule('scheduling'));

// Token prefix is customizable per hospital (Settings → Hospital Settings)
async function getTokenPrefix(req: any): Promise<string> {
  try {
    const hospitalId = req.hospitalId;
    if (hospitalId) {
      const setting = await req.prismaTenant.hospitalSetting.findFirst({
        where: { hospitalId, key: 'queue.tokenPrefix' },
      });
      if (setting?.value) return setting.value;
    }
  } catch {
    // fall through to default
  }
  return 'T-';
}


// Queue tokens belong to the hospital's calendar day (stored as that date at 00:00Z)
async function hospitalQueueDate(req: any, branchId?: string): Promise<Date> {
  const tz = await resolveHospitalTimeZone(req, branchId);
  return new Date(`${todayInTimeZone(tz)}T00:00:00.000Z`);
}

// GET /api/v1/scheduling/doctors (List active doctors with department and branch)
router.get('/doctors', async (req, res, next) => {
  try {
    // Scope to the caller's hospital (Doctor is not tenant-auto-scoped)
    const doctorWhere: any = { isActive: true };
    if (req.hospitalId) doctorWhere.branch = { hospitalId: req.hospitalId };
    else if (req.tenantId) doctorWhere.branch = { hospital: { tenantId: req.tenantId } };
    const doctors = await req.prismaTenant.doctor.findMany({
      where: doctorWhere,
      include: {
        user: { select: { id: true, firstName: true, lastName: true, email: true } },
        department: { select: { id: true, name: true, code: true } },
        branch: { select: { id: true, name: true, code: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    res.json({
      success: true,
      data: doctors.map((d: any) => ({
        id: d.id,
        userId: d.userId,
        name: d.user ? `Dr. ${d.user.firstName} ${d.user.lastName}` : 'Physician',
        specialization: d.specialization,
        departmentId: d.departmentId,
        departmentName: d.department?.name,
        branchId: d.branchId,
        branchName: d.branch?.name,
      })),
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/scheduling/departments (List active clinical departments)
router.get('/departments', async (req, res, next) => {
  try {
    // Scope to the caller's hospital (Department is not tenant-auto-scoped)
    const deptWhere: any = { isActive: true };
    if (req.hospitalId) deptWhere.branch = { hospitalId: req.hospitalId };
    else if (req.tenantId) deptWhere.branch = { hospital: { tenantId: req.tenantId } };
    const depts = await req.prismaTenant.department.findMany({
      where: deptWhere,
      select: { id: true, name: true, code: true, branchId: true },
      orderBy: { name: 'asc' },
    });
    res.json({ success: true, data: depts });
  } catch (err) {
    next(err);
  }
});

const CreateScheduleSchema = z.object({
  branchId: z.string().optional(), // taken from the doctor's branch
  doctorId: z.string().min(1),
  departmentId: z.string().optional(),
  dayOfWeek: z.number().int().min(0).max(6), // 0 = Sunday
  startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Format must be HH:MM'),
  endTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Format must be HH:MM'),
  slotDuration: z.number().int().min(5).max(120).optional(),
  slotDurationMinutes: z.number().int().min(5).max(120).optional(),
  maxOverbooking: z.number().int().min(0).max(10).optional(),
  overbookingLimit: z.number().int().min(0).max(10).optional(),
  maxPatientsPerSlot: z.number().int().optional(),
  isActive: z.boolean().default(true),
}).transform(val => ({
  ...val,
  slotDuration: val.slotDuration || val.slotDurationMinutes || 15,
  slotDurationMinutes: val.slotDurationMinutes || val.slotDuration || 15,
  maxOverbooking: val.maxOverbooking !== undefined ? val.maxOverbooking : (val.overbookingLimit !== undefined ? val.overbookingLimit : 0),
  overbookingLimit: val.overbookingLimit !== undefined ? val.overbookingLimit : (val.maxOverbooking !== undefined ? val.maxOverbooking : 0),
}));

const BookAppointmentSchema = z.object({
  patientId: z.string().min(1),
  doctorId: z.string().optional(),
  branchId: z.string().optional(),
  departmentId: z.string().optional(),
  appointmentDate: z.string().optional(),
  scheduledDate: z.string().optional(),
  startTime: z.string(),
  endTime: z.string(),
  type: z.string().optional().default('NEW'),
  reason: z.string().optional(),
  notes: z.string().optional(),
}).transform((val) => {
  const dateStr = val.appointmentDate || val.scheduledDate || new Date().toISOString().slice(0, 10);
  let start = val.startTime;
  let end = val.endTime;
  if (!start.includes('T') && !start.includes('Z')) {
    start = `${dateStr.slice(0, 10)}T${start.length === 5 ? start + ':00.000Z' : '09:00:00.000Z'}`;
  }
  if (!end.includes('T') && !end.includes('Z')) {
    end = `${dateStr.slice(0, 10)}T${end.length === 5 ? end + ':00.000Z' : '09:30:00.000Z'}`;
  }
  let apptType: any = val.type;
  if (!['NEW', 'FOLLOW_UP', 'PROCEDURE', 'WALK_IN', 'VIDEO'].includes(apptType)) {
    apptType = 'NEW';
  }
  return {
    ...val,
    appointmentDate: dateStr,
    startTime: start,
    endTime: end,
    type: apptType as 'NEW' | 'FOLLOW_UP' | 'PROCEDURE' | 'WALK_IN' | 'VIDEO',
  };
}).superRefine((val, ctx) => {
  const startMs = new Date(val.startTime).getTime();
  const endMs = new Date(val.endTime).getTime();
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['startTime'],
      message: 'Valid appointment start and end time are required',
    });
    return;
  }
  if (endMs < startMs) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['endTime'],
      message: 'End time must be on or after start time',
    });
  }
  if (val.type !== 'WALK_IN' && startMs < Date.now() - 5 * 60 * 1000) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['startTime'],
      message: 'Appointment date/time cannot be in the past',
    });
  }
});

const RescheduleSchema = z
  .object({
    newDate: z.string().datetime().or(z.string().regex(/^\d{4}-\d{2}-\d{2}/)),
    newStartTime: z.string().datetime(),
    newEndTime: z.string().datetime(),
    reason: z.string().optional(),
  })
  .superRefine((val, ctx) => {
    const startMs = new Date(val.newStartTime).getTime();
    const endMs = new Date(val.newEndTime).getTime();
    if (endMs < startMs) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['newEndTime'],
        message: 'End time must be on or after start time',
      });
    }
    if (startMs < Date.now() - 5 * 60 * 1000) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['newStartTime'],
        message: 'Rescheduled time cannot be in the past',
      });
    }
  });

const CancelSchema = z.object({
  reason: z.string().min(1, 'Cancellation reason is required'),
});

const UpdateQueueStatusSchema = z.object({
  status: z.enum(['WAITING', 'CALLED', 'IN_CONSULTATION', 'COMPLETED', 'SKIPPED', 'NO_SHOW']),
});

// ==========================================
// DOCTOR SCHEDULES & SLOTS
// ==========================================

// Default OPD hours used to offer slots for doctors with no schedule yet, so a newly
// onboarded hospital can book from day one. Configurable per hospital in settings.
async function getDefaultOpdHours(req: any) {
  const defaults = {
    startTime: '09:00',
    endTime: '17:00',
    slotDuration: 15,
    maxOverbooking: 0,
    breakStart: '13:00',
    breakEnd: '14:00',
    leaveDates: [] as string[],
  };
  try {
    if (!req.hospitalId) return defaults;
    const rows = await req.prismaTenant.hospitalSetting.findMany({
      where: {
        hospitalId: req.hospitalId,
        key: {
          in: [
            'opd.startTime',
            'opd.endTime',
            'opd.slotMinutes',
            'opd.maxOverbooking',
            'opd.breakStart',
            'opd.breakEnd',
            'opd.leaveDates',
          ],
        },
      },
    });
    const get = (k: string) => rows.find((r: any) => r.key === k)?.value;
    const hm = /^([01]\d|2[0-3]):[0-5]\d$/;
    const slot = Number(get('opd.slotMinutes'));
    const overbook = Number(get('opd.maxOverbooking'));
    const leaveRaw = get('opd.leaveDates') || '';
    const leaveDates = leaveRaw
      .split(',')
      .map((s: string) => s.trim())
      .filter((s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s));
    return {
      ...defaults,
      startTime: hm.test(get('opd.startTime') || '') ? get('opd.startTime') : defaults.startTime,
      endTime: hm.test(get('opd.endTime') || '') ? get('opd.endTime') : defaults.endTime,
      slotDuration: Number.isInteger(slot) && slot >= 5 && slot <= 120 ? slot : defaults.slotDuration,
      maxOverbooking: Number.isInteger(overbook) && overbook >= 0 && overbook <= 10 ? overbook : defaults.maxOverbooking,
      breakStart: hm.test(get('opd.breakStart') || '') ? get('opd.breakStart') : defaults.breakStart,
      breakEnd: hm.test(get('opd.breakEnd') || '') ? get('opd.breakEnd') : defaults.breakEnd,
      leaveDates,
    };
  } catch {
    return defaults;
  }
}

async function findScopedDoctor(req: any, doctorId: string) {
  const doctor = await req.prismaTenant.doctor.findFirst({
    where: { id: doctorId, ...(req.hospitalId ? { branch: { hospitalId: req.hospitalId } } : {}) },
    select: { id: true, userId: true, branchId: true, departmentId: true, isActive: true },
  });
  if (!doctor) throw AppError.notFound('Doctor not found');
  return doctor;
}

// GET /api/v1/scheduling/schedules
router.get('/schedules', requirePermission('scheduling.schedules.read'), async (req, res, next) => {
  try {
    const { branchId, doctorId } = req.query as Record<string, string>;
    const where: any = { isActive: true };
    if (branchId) where.branchId = branchId;
    if (doctorId) where.doctorId = doctorId;
    if (req.hospitalId) where.branch = { hospitalId: req.hospitalId };

    const schedules = await req.prismaTenant.doctorSchedule.findMany({
      where,
      include: {
        doctor: { include: { user: { select: { firstName: true, lastName: true } } } },
        branch: { select: { id: true, name: true } },
      },
      orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }],
    });

    res.json({
      success: true,
      data: schedules,
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/scheduling/schedules
router.post('/schedules', requirePermission('scheduling.schedules.manage'), async (req, res, next) => {
  try {
    const validatedData = CreateScheduleSchema.parse(req.body);
    const { doctorId, dayOfWeek, startTime, endTime, slotDuration, maxOverbooking, isActive } = validatedData;

    if (endTime <= startTime) {
      throw AppError.badRequest('Session end time must be after its start time');
    }
    const doctor = await findScopedDoctor(req, doctorId);
    const branchId = doctor.branchId;

    // Sessions on the same day must not overlap (a morning and an evening session are fine)
    const sameDay = await req.prismaTenant.doctorSchedule.findMany({
      where: { doctorId, branchId, dayOfWeek, isActive: true },
    });
    const clash = sameDay.find((s: any) => s.startTime < endTime && startTime < s.endTime);
    if (clash) {
      throw AppError.conflict(`Overlaps the existing ${clash.startTime}-${clash.endTime} session on this day`);
    }

    const schedule = await req.prismaTenant.doctorSchedule.create({
      data: {
        tenantId: req.tenantId!,
        branchId,
        doctorId,
        dayOfWeek,
        startTime,
        endTime,
        slotDuration,
        maxOverbooking,
        isActive: isActive !== undefined ? isActive : true,
      },
      include: {
        doctor: { include: { user: { select: { firstName: true, lastName: true } } } },
        branch: { select: { id: true, name: true } },
      },
    });

    res.status(201).json({
      success: true,
      data: {
        ...schedule,
        slotDurationMinutes: schedule.slotDuration,
        overbookingLimit: schedule.maxOverbooking,
      },
    });
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/scheduling/schedules/:id (soft delete: existing appointments are kept)
router.delete('/schedules/:id', requirePermission('scheduling.schedules.manage'), async (req, res, next) => {
  try {
    const existing = await req.prismaTenant.doctorSchedule.findFirst({
      where: { id: req.params.id, ...(req.hospitalId ? { branch: { hospitalId: req.hospitalId } } : {}) },
    });
    if (!existing) throw AppError.notFound('Schedule not found');
    await req.prismaTenant.doctorSchedule.update({ where: { id: existing.id }, data: { isActive: false } });
    res.json({ success: true, data: { id: existing.id, deleted: true } });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/scheduling/slots (Slot generator, in the hospital's timezone)
router.get('/slots', requirePermission('scheduling.appointments.read'), async (req, res, next) => {
  try {
    const { doctorId, date } = req.query as Record<string, string>;
    if (!doctorId || !date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw AppError.badRequest('doctorId and date (YYYY-MM-DD) are required');
    }

    const doctor = await findScopedDoctor(req, doctorId);
    const timeZone = await resolveHospitalTimeZone(req, doctor.branchId);
    const dayOfWeek = new Date(`${date}T00:00:00.000Z`).getUTCDay();

    let sessions = await req.prismaTenant.doctorSchedule.findMany({
      where: { doctorId, branchId: doctor.branchId, dayOfWeek, isActive: true },
      orderBy: { startTime: 'asc' },
    });

    const defaultOpd = await getDefaultOpdHours(req);
    if (defaultOpd.leaveDates.includes(date)) {
      return res.json({
        success: true,
        data: [],
        message: 'OPD is closed on this scheduled leave / holiday date',
        timeZone,
      });
    }

    // A doctor with sessions on other days is off today; one with no schedule at all
    // gets the hospital's default OPD hours.
    let usingDefaultHours = false;
    if (sessions.length === 0) {
      const anySchedule = await req.prismaTenant.doctorSchedule.count({
        where: { doctorId, isActive: true },
      });
      if (anySchedule > 0) {
        return res.json({
          success: true,
          data: [],
          message: 'The doctor is not available on this day',
          timeZone,
        });
      }
      sessions = [{ ...defaultOpd, dayOfWeek }];
      usingDefaultHours = true;
    }

    const dayStart = zonedWallTimeToUtc(date, '00:00', timeZone);
    const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);

    // Block slots if the doctor has an APPROVED leave covering this date
    let blockedLeaveType: string | null = null;
    const doctorEmp = doctor.userId
      ? await req.prismaTenant.employee.findFirst({
          where: { tenantId: req.tenantId!, userId: doctor.userId },
          select: { id: true },
        })
      : null;
    if (doctorEmp) {
      const approvedLeave = await req.prismaTenant.leaveRequest.findFirst({
        where: {
          employeeId: doctorEmp.id,
          status: 'APPROVED',
          startDate: { lte: dayEnd },
          endDate: { gte: dayStart },
        },
        select: { id: true, leaveType: true },
      });
      if (approvedLeave) {
        if (
          approvedLeave.leaveType !== 'HALF_DAY_MORNING' &&
          approvedLeave.leaveType !== 'HALF_DAY_AFTERNOON'
        ) {
          return res.json({
            success: true,
            data: [],
            message: 'Doctor is on approved leave on this date',
            timeZone,
          });
        }
        blockedLeaveType = approvedLeave.leaveType;
      }
    }

    const existingAppointments = await req.prismaTenant.appointment.findMany({
      where: {
        doctorId,
        startTime: { gte: dayStart, lt: dayEnd },
        status: { notIn: ['CANCELLED', 'NO_SHOW', 'REJECTED'] },
      },
      select: { id: true, startTime: true, endTime: true },
    });

    const nowMs = Date.now();
    const slots: Array<{
      startTime: string;
      endTime: string;
      status: 'AVAILABLE' | 'BOOKED' | 'OVERBOOKING_AVAILABLE';
      bookedCount: number;
      isAvailable?: boolean;
      isPast?: boolean;
    }> = [];

    const afternoonCutoffMs = zonedWallTimeToUtc(date, '13:00', timeZone).getTime();
    const breakStartMs =
      defaultOpd.breakStart && defaultOpd.breakEnd && defaultOpd.breakEnd > defaultOpd.breakStart
        ? zonedWallTimeToUtc(date, defaultOpd.breakStart, timeZone).getTime()
        : null;
    const breakEndMs =
      defaultOpd.breakStart && defaultOpd.breakEnd && defaultOpd.breakEnd > defaultOpd.breakStart
        ? zonedWallTimeToUtc(date, defaultOpd.breakEnd, timeZone).getTime()
        : null;
    for (const session of sessions) {
      const slotDurationMs = session.slotDuration * 60 * 1000;
      const sessionEnd = zonedWallTimeToUtc(date, session.endTime, timeZone).getTime();
      let current = zonedWallTimeToUtc(date, session.startTime, timeZone).getTime();

      while (current + slotDurationMs <= sessionEnd) {
        const slotEndMs = current + slotDurationMs;
        if (
          (blockedLeaveType === 'HALF_DAY_MORNING' && current < afternoonCutoffMs) ||
          (blockedLeaveType === 'HALF_DAY_AFTERNOON' && current >= afternoonCutoffMs)
        ) {
          current += slotDurationMs;
          continue;
        }
        if (breakStartMs !== null && breakEndMs !== null && Math.max(current, breakStartMs) < Math.min(slotEndMs, breakEndMs)) {
          current = slotEndMs;
          continue;
        }
        const bookedCount = existingAppointments.filter((a: any) => {
          const aStart = new Date(a.startTime).getTime();
          const aEnd = new Date(a.endTime).getTime();
          return Math.max(current, aStart) < Math.min(slotEndMs, aEnd);
        }).length;

        let status: 'AVAILABLE' | 'BOOKED' | 'OVERBOOKING_AVAILABLE' = 'AVAILABLE';
        if (bookedCount >= 1 + session.maxOverbooking) status = 'BOOKED';
        else if (bookedCount > 0) status = 'OVERBOOKING_AVAILABLE';

        const todayIst = todayInTimeZone(timeZone);
        const isPast = date < todayIst ? true : date > todayIst ? false : current <= nowMs;
        slots.push({
          startTime: new Date(current).toISOString(),
          endTime: new Date(slotEndMs).toISOString(),
          status,
          bookedCount,
          isPast,
          isAvailable: !isPast && status !== 'BOOKED',
        });
        current = slotEndMs;
      }
    }

    res.json({
      success: true,
      data: slots,
      timeZone,
      usingDefaultHours,
      schedule: sessions.map((s: any) => ({
        dayOfWeek: s.dayOfWeek,
        startTime: s.startTime,
        endTime: s.endTime,
        slotDuration: s.slotDuration,
        maxOverbooking: s.maxOverbooking,
      })),
    });
  } catch (error) {
    next(error);
  }
});

// ==========================================
// APPOINTMENTS
// ==========================================

// GET /api/v1/scheduling/appointments
// GET /api/v1/scheduling/doctor-leaves (Read-only doctor leave calendar for Receptionist/Scheduling)
router.get('/doctor-leaves', requirePermission('scheduling.appointments.read'), async (req, res, next) => {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const doctors = await req.prismaTenant.doctor.findMany({
      where: { isActive: true },
      select: {
        id: true,
        userId: true,
        branchId: true,
        user: { select: { firstName: true, lastName: true } },
      },
    });
    const docUserIds = doctors.map((d: any) => d.userId).filter(Boolean);
    const employees = docUserIds.length > 0
      ? await req.prismaTenant.employee.findMany({
          where: { tenantId: req.tenantId!, userId: { in: docUserIds } },
          select: { id: true, userId: true },
        })
      : [];
    const empIds = employees.map((e: any) => e.id);
    if (empIds.length === 0) {
      return res.json({ success: true, data: [] });
    }
    const leaves = await req.prismaTenant.leaveRequest.findMany({
      where: {
        employeeId: { in: empIds },
        status: { in: ['APPROVED', 'PENDING'] },
        endDate: { gte: today },
      },
      orderBy: { startDate: 'asc' },
    });
    const docByUserId = new Map<string, any>(doctors.map((d: any) => [d.userId, d]));
    const docByEmp = new Map<string, any>(
      employees.map((e: any): [string, any] => [e.id, docByUserId.get(e.userId)]).filter(([, d]: [string, any]) => Boolean(d))
    );
    const data = leaves.map((l: any) => {
      const doc = docByEmp.get(l.employeeId);
      return {
        id: l.id,
        doctorId: doc?.id || null,
        doctorName: doc ? `Dr. ${doc.user.firstName} ${doc.user.lastName}` : 'Doctor',
        branchId: doc?.branchId || null,
        leaveType: l.leaveType,
        startDate: l.startDate,
        endDate: l.endDate,
        status: l.status,
      };
    });
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
});

router.get('/appointments', requirePermission('scheduling.appointments.read'), async (req, res, next) => {
  try {
    // Auto-escalate past-day stale SCHEDULED, ARRIVED, and IN_CONSULTATION appointments in parallel
    const tz = await resolveHospitalTimeZone(req).catch(() => 'Asia/Kolkata');
    const todayStartUtc = zonedWallTimeToUtc(todayInTimeZone(tz), '00:00:00', tz);
    const pastScheduledCutoff = new Date(Date.now() - 30 * 60_000);
    await Promise.all([
      req.prismaTenant.appointment
        .updateMany({
          where: {
            tenantId: req.tenantId!,
            status: { in: ['SCHEDULED', 'ARRIVED', 'IN_CONSULTATION'] },
            appointmentDate: { lt: todayStartUtc },
          },
          data: { status: 'NO_SHOW' },
        })
        .catch(() => {}),
      req.prismaTenant.appointment
        .updateMany({
          where: {
            tenantId: req.tenantId!,
            status: 'SCHEDULED',
            endTime: { lt: pastScheduledCutoff },
          },
          data: { status: 'NO_SHOW' },
        })
        .catch(() => {}),
    ]);

    const { doctorId, patientId, branchId, date, status, type, search, q } = req.query as Record<string, string>;
    const where: any = {};

    if (doctorId && doctorId !== 'undefined') where.doctorId = doctorId;
    if (patientId && patientId !== 'undefined') where.patientId = patientId;
    if (branchId && branchId !== 'undefined') where.branchId = branchId;
    if (status && status !== 'undefined') where.status = status;
    if (type && type !== 'undefined') where.type = type;
    const rawSearch = (search || q || '').trim();
    if (rawSearch) {
      where.OR = [
        { reason: { contains: rawSearch, mode: 'insensitive' } },
        { notes: { contains: rawSearch, mode: 'insensitive' } },
        { patient: { firstName: { contains: rawSearch, mode: 'insensitive' } } },
        { patient: { lastName: { contains: rawSearch, mode: 'insensitive' } } },
        { patient: { mrn: { contains: rawSearch, mode: 'insensitive' } } },
        { patient: { mobile: { contains: rawSearch, mode: 'insensitive' } } },
        { doctor: { user: { firstName: { contains: rawSearch, mode: 'insensitive' } } } },
        { doctor: { user: { lastName: { contains: rawSearch, mode: 'insensitive' } } } },
      ];
    }

    // Role names are stored with spaces ("Hospital Admin")
    const userRoles = (req.user?.roles || []).map((r: string) => r.toUpperCase().replace(/\s+/g, '_'));
    const isDoctorOnly =
      userRoles.includes('DOCTOR') &&
      !userRoles.includes('HOSPITAL_ADMIN') &&
      !userRoles.includes('SYSTEM_ADMINISTRATOR') &&
      !userRoles.includes('SUPER_ADMIN') &&
      !userRoles.includes('RECEPTIONIST');
    if (isDoctorOnly && req.user?.userId) {
      const ownDoctor = await req.prismaTenant.doctor.findFirst({
        where: { userId: req.user.userId, isActive: true },
        select: { id: true },
      });
      if (!ownDoctor) {
        return res.json({ success: true, data: [] });
      }
      where.doctorId = ownDoctor.id;
      if (!where.status) {
        where.status = { notIn: ['REQUESTED', 'REJECTED'] };
      }
    }

    if (date && date !== 'undefined') {
      const trimmed = String(date).trim();
      const inMatch = /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/.exec(trimmed);
      let isoDay = trimmed;
      if (inMatch) {
        const dNum = Number(inMatch[1]);
        const mNum = Number(inMatch[2]);
        const yNum = Number(inMatch[3]);
        const probe = new Date(Date.UTC(yNum, mNum - 1, dNum));
        if (probe.getUTCFullYear() !== yNum || probe.getUTCMonth() !== mNum - 1 || probe.getUTCDate() !== dNum) {
          throw AppError.badRequest('Invalid calendar date filter. Expected DD/MM/YYYY or YYYY-MM-DD.');
        }
        isoDay = `${inMatch[3]}-${String(mNum).padStart(2, '0')}-${String(dNum).padStart(2, '0')}`;
      } else if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
        const [yNum, mNum, dNum] = trimmed.split('-').map(Number);
        const probe = new Date(Date.UTC(yNum, mNum - 1, dNum));
        if (probe.getUTCFullYear() !== yNum || probe.getUTCMonth() !== mNum - 1 || probe.getUTCDate() !== dNum) {
          throw AppError.badRequest('Invalid calendar date filter.');
        }
      } else {
        const parsed = new Date(trimmed);
        if (Number.isNaN(parsed.getTime())) {
          throw AppError.badRequest('Invalid appointment date filter. Expected DD/MM/YYYY or YYYY-MM-DD.');
        }
        isoDay = parsed.toISOString().slice(0, 10);
      }
      const startOfDay = new Date(`${isoDay}T00:00:00.000+05:30`);
      const endOfDay = new Date(`${isoDay}T23:59:59.999+05:30`);
      where.appointmentDate = { gte: startOfDay, lte: endOfDay };
    }

    const pageNum = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
    const limitNum = Math.min(50, Math.max(1, parseInt(String(req.query.limit || '30'), 10) || 30));
    const skip = (pageNum - 1) * limitNum;

    const [appointments, total] = await Promise.all([
      req.prismaTenant.appointment.findMany({
        where,
        select: {
          id: true,
          patientId: true,
          doctorId: true,
          departmentId: true,
          branchId: true,
          appointmentDate: true,
          startTime: true,
          endTime: true,
          type: true,
          status: true,
          notes: true,
          patient: { select: { id: true, mrn: true, firstName: true, lastName: true, mobile: true, gender: true } },
          doctor: {
            select: {
              id: true,
              specialization: true,
              user: { select: { firstName: true, lastName: true } },
            },
          },
          department: { select: { id: true, name: true, code: true } },
          branch: { select: { id: true, name: true, code: true } },
          queues: { select: { id: true, queueNumber: true, status: true }, take: 1 },
          telemedicineSession: { select: { id: true, status: true } },
        },
        orderBy: [{ appointmentDate: 'desc' }, { startTime: 'asc' }],
        skip,
        take: limitNum,
      }),
      req.prismaTenant.appointment.count({ where }),
    ]);

    res.json({
      success: true,
      data: appointments,
      meta: {
        page: pageNum,
        limit: limitNum,
        total,
        totalPages: Math.max(1, Math.ceil(total / limitNum)),
      },
    });
  } catch (error) {
    next(error);
  }
});

// Checks a proposed slot against the doctor's sessions for that day and the slot's capacity.
// A doctor with sessions on some days is off on the others, and bookings must fall inside a
// session. Walk-ins may be squeezed in outside sessions, but never into a full slot.
export async function assertSlotBookable(
  req: any,
  opts: {
    doctorId: string;
    branchId: string;
    dateKey: string;
    slotStart: Date;
    slotEnd: Date;
    isWalkIn?: boolean;
    excludeAppointmentId?: string;
  }
): Promise<{ overlappingCount: number }> {
  const { doctorId, branchId, dateKey, slotStart, slotEnd, isWalkIn, excludeAppointmentId } = opts;
  const dayOfWeek = new Date(`${dateKey}T00:00:00.000Z`).getUTCDay();
  const daySessions = await req.prismaTenant.doctorSchedule.findMany({
    where: { doctorId, branchId, dayOfWeek, isActive: true },
  });
  const tz = await resolveHospitalTimeZone(req, branchId);
  const schedule = daySessions.find(
    (s: any) =>
      zonedWallTimeToUtc(dateKey, s.startTime, tz).getTime() <= slotStart.getTime() &&
      slotEnd.getTime() <= zonedWallTimeToUtc(dateKey, s.endTime, tz).getTime()
  );

  if (!schedule && !isWalkIn) {
    if (daySessions.length === 0) {
      const anySchedule = await req.prismaTenant.doctorSchedule.count({
        where: { doctorId, isActive: true },
      });
      if (anySchedule > 0) {
        throw AppError.badRequest('The doctor is not available on this day');
      }
    } else {
      const hours = daySessions
        .map((s: any) => `${s.startTime}-${s.endTime}`)
        .sort()
        .join(', ');
      throw AppError.badRequest(`That time is outside the doctor's OPD hours (${hours})`);
    }
  }

  const maxOverbooking = schedule ? schedule.maxOverbooking : 0;
  const overlappingCount = await req.prismaTenant.appointment.count({
    where: {
      ...(excludeAppointmentId ? { id: { not: excludeAppointmentId } } : {}),
      doctorId,
      status: { notIn: ['CANCELLED', 'NO_SHOW'] },
      startTime: { lt: slotEnd },
      endTime: { gt: slotStart },
    },
  });
  if (overlappingCount >= 1 + maxOverbooking) {
    throw AppError.conflict(
      maxOverbooking === 0
        ? 'This slot is already booked for this doctor. Please choose another slot.'
        : `Time slot is completely full (maximum overbooking limit of ${maxOverbooking} exceeded)`
    );
  }
  return { overlappingCount };
}

// POST /api/v1/scheduling/appointments (Book appointment with overbooking rule check)
router.post('/appointments', requirePermission('scheduling.appointments.create'), async (req, res, next) => {
  try {
    // Bare "HH:MM" times are wall-clock times at the hospital, not UTC
    const body = { ...(req.body || {}) };
    const hm = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (hm.test(body.startTime || '') || hm.test(body.endTime || '')) {
      const tz = await resolveHospitalTimeZone(req, body.branchId);
      const dateStr = String(body.appointmentDate || body.scheduledDate || '').slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        if (hm.test(body.startTime)) body.startTime = zonedWallTimeToUtc(dateStr, body.startTime, tz).toISOString();
        if (hm.test(body.endTime)) body.endTime = zonedWallTimeToUtc(dateStr, body.endTime, tz).toISOString();
      }
    }
    const validatedData = BookAppointmentSchema.parse(body);

    await assertTenantOwnership(req.tenantId!, {
      patientId: validatedData.patientId,
      branchId: validatedData.branchId,
      doctorId: validatedData.doctorId,
      departmentId: validatedData.departmentId,
    });

    const hospitalBranchScope: any = req.hospitalId
      ? { hospitalId: req.hospitalId }
      : { hospital: { tenantId: req.tenantId } };

    // Resolve branchId
    let branchId = validatedData.branchId || req.branchId;
    if (!branchId) {
      const dbBranch = await req.prismaTenant.branch.findFirst({
        where: { isActive: true, ...hospitalBranchScope },
        select: { id: true },
      });
      branchId = dbBranch?.id;
    }

    // Resolve doctorId
    let doctorId = validatedData.doctorId;
    if (!doctorId) {
      const dbDoc = await req.prismaTenant.doctor.findFirst({
        where: branchId ? { branchId, isActive: true } : { isActive: true, branch: hospitalBranchScope },
        select: { id: true, branchId: true, departmentId: true },
      });
      if (dbDoc) {
        doctorId = dbDoc.id;
        if (!branchId) branchId = dbDoc.branchId;
      }
    }

    // Resolve departmentId
    let departmentId = validatedData.departmentId;
    if (!departmentId) {
      const dbDept = await req.prismaTenant.department.findFirst({
        where: branchId ? { branchId, isActive: true } : { isActive: true, branch: hospitalBranchScope },
        select: { id: true },
      }) || await req.prismaTenant.department.findFirst({
        where: { isActive: true, branch: hospitalBranchScope },
        select: { id: true },
      });
      departmentId = dbDept?.id;
    }

    if (!doctorId || !branchId || !departmentId) {
      throw AppError.badRequest('A valid doctor, branch, and department are required to schedule an appointment');
    }

    const doctorRow = await req.prismaTenant.doctor.findFirst({
      where: { id: doctorId, ...(req.hospitalId ? { branch: { hospitalId: req.hospitalId } } : {}) },
      select: { isActive: true },
    });
    if (!doctorRow) throw AppError.badRequest('Doctor not found in this hospital');
    if (!doctorRow.isActive) throw AppError.badRequest('This doctor is inactive and cannot take appointments');

    const slotStart = new Date(validatedData.startTime);
    const slotEnd = new Date(validatedData.endTime);

    const [breakTz, defaultOpd] = await Promise.all([
      resolveHospitalTimeZone(req, branchId),
      getDefaultOpdHours(req),
    ]);
    const todayIso = todayInTimeZone(breakTz);
    const todayStartMs = zonedWallTimeToUtc(todayIso, '00:00', breakTz).getTime();
    if (
      (validatedData.type === 'WALK_IN' && slotStart.getTime() < todayStartMs) ||
      (validatedData.type !== 'WALK_IN' && slotStart.getTime() < Date.now() - 15 * 60_000)
    ) {
      throw AppError.badRequest(
        'Cannot book an appointment in the past',
        'PAST_APPOINTMENT_NOT_ALLOWED'
      );
    }
    if (defaultOpd.breakStart && defaultOpd.breakEnd && defaultOpd.breakEnd > defaultOpd.breakStart) {
      const apptDay = String(validatedData.appointmentDate || validatedData.startTime).slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(apptDay)) {
        const breakStartMs = zonedWallTimeToUtc(apptDay, defaultOpd.breakStart, breakTz).getTime();
        const breakEndMs = zonedWallTimeToUtc(apptDay, defaultOpd.breakEnd, breakTz).getTime();
        if (Math.max(slotStart.getTime(), breakStartMs) < Math.min(slotEnd.getTime(), breakEndMs)) {
          throw AppError.badRequest(
            `Cannot book appointment during hospital lunch/break hours (${defaultOpd.breakStart}–${defaultOpd.breakEnd})`,
            'APPOINTMENT_DURING_BREAK'
          );
        }
      }
    }

    // The same patient cannot hold two overlapping appointments with the same doctor
    const duplicate = await req.prismaTenant.appointment.findFirst({
      where: {
        patientId: validatedData.patientId,
        doctorId,
        status: { notIn: ['CANCELLED', 'NO_SHOW', 'COMPLETED'] },
        startTime: { lt: slotEnd },
        endTime: { gt: slotStart },
      },
      select: { id: true },
    });
    if (duplicate) {
      throw AppError.conflict('This patient already has an appointment with this doctor at that time');
    }

    const expectedDateKey = validatedData.appointmentDate.slice(0, 10);
    const tz = await resolveHospitalTimeZone(req, branchId);
    const startIstDateKey = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(slotStart);
    if (startIstDateKey !== expectedDateKey) {
      throw AppError.badRequest(
        `Appointment slot date (${startIstDateKey}) does not match selected appointment date (${expectedDateKey}).`,
        'APPOINTMENT_DATE_MISMATCH'
      );
    }

    const { overlappingCount } = await assertSlotBookable(req, {
      doctorId,
      branchId,
      dateKey: expectedDateKey,
      slotStart,
      slotEnd,
      isWalkIn: validatedData.type === 'WALK_IN',
    });

    const appointment = await req.prismaTenant.appointment.create({
      data: {
        tenantId: req.tenantId!,
        patientId: validatedData.patientId,
        doctorId,
        branchId,
        departmentId,
        appointmentDate: new Date(validatedData.appointmentDate),
        startTime: slotStart,
        endTime: slotEnd,
        type: validatedData.type,
        status: 'SCHEDULED',
        reason: validatedData.reason,
        notes: validatedData.notes,
      },
      include: {
        patient: true,
        doctor: { include: { user: true } },
        department: true,
        branch: true,
      },
    });

    const whenIst = new Date(appointment.startTime).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
    const doctorLabel = appointment.doctor?.user
      ? `Dr. ${appointment.doctor.user.firstName} ${appointment.doctor.user.lastName}`
      : 'Doctor';
    void notificationService.dispatch({
      tenantId: req.tenantId!,
      recipientId: appointment.patientId,
      channel: 'IN_APP',
      title: 'Appointment Scheduled',
      message: `Your ${appointment.type} appointment with ${doctorLabel} is scheduled for ${whenIst} IST.`,
      deepLink: '/portal',
      metadata: { link: '/portal', appointmentId: appointment.id },
    });
    if (appointment.doctor?.userId) {
      void notificationService.dispatch({
        tenantId: req.tenantId!,
        recipientId: appointment.doctor.userId,
        channel: 'IN_APP',
        title: 'New Appointment Booked',
        message: `${appointment.patient?.firstName || 'Patient'} ${appointment.patient?.lastName || ''} booked for ${whenIst} IST.`,
        deepLink: '/appointments',
        metadata: { link: '/appointments', appointmentId: appointment.id },
      });
    }
    if (appointment.patient?.email) {
      void notificationService.dispatch({
        tenantId: req.tenantId!,
        recipientId: appointment.patientId,
        recipientContact: appointment.patient.email,
        channel: 'EMAIL',
        title: `Appointment Confirmation — ${doctorLabel}`,
        message: `Hello ${appointment.patient.firstName || 'Patient'},\n\nYour ${appointment.type} appointment with ${doctorLabel} is scheduled for ${whenIst} IST.\n\nThank you.`,
        metadata: { appointmentId: appointment.id },
      });
    }

    res.status(201).json({
      success: true,
      data: appointment,
      isOverbooked: overlappingCount > 0,
    });
  } catch (error) {
    next(error);
  }
});

// PUT & POST /api/v1/scheduling/appointments/:id/reschedule
const handleReschedule = async (req: any, res: any, next: any) => {
  try {
    const { newDate, newStartTime, newEndTime, reason } = RescheduleSchema.parse(req.body);

    const existing = await req.prismaTenant.appointment.findFirst({
      where: { id: req.params.id },
      include: { doctor: { include: { user: true } }, department: true },
    });
    if (!existing) throw AppError.notFound('Appointment not found');
    if (['COMPLETED', 'CANCELLED', 'IN_CONSULTATION'].includes(existing.status)) {
      throw AppError.badRequest(`A ${existing.status.toLowerCase().replace('_', ' ')} appointment cannot be rescheduled`);
    }

    const slotStart = new Date(newStartTime);
    const slotEnd = new Date(newEndTime);
    if (Number.isNaN(slotStart.getTime()) || Number.isNaN(slotEnd.getTime()) || slotEnd <= slotStart) {
      throw AppError.badRequest('Rescheduled end time must be after start time');
    }
    if (slotStart.getTime() < Date.now() - 5 * 60_000) {
      throw AppError.badRequest(
        'Cannot reschedule an appointment into the past',
        'PAST_APPOINTMENT_NOT_ALLOWED'
      );
    }

    // Prevent same patient from holding two overlapping appointments with this doctor
    const duplicate = await req.prismaTenant.appointment.findFirst({
      where: {
        id: { not: existing.id },
        patientId: existing.patientId,
        doctorId: existing.doctorId,
        status: { notIn: ['CANCELLED', 'NO_SHOW', 'COMPLETED'] },
        startTime: { lt: slotEnd },
        endTime: { gt: slotStart },
      },
      select: { id: true },
    });
    if (duplicate) {
      throw AppError.conflict('This patient already has an appointment with this doctor at that time');
    }

    // The new slot must be inside the doctor's hours and not already taken
    const dateKey = String(newDate).slice(0, 10);
    await assertSlotBookable(req, {
      doctorId: existing.doctorId,
      branchId: existing.branchId,
      dateKey,
      slotStart,
      slotEnd,
      isWalkIn: existing.type === 'WALK_IN',
      excludeAppointmentId: existing.id,
    });

    const tokenPrefix = buildDoctorDeptTokenPrefix(
      existing.department?.name,
      existing.doctor?.user?.firstName,
      existing.doctor?.user?.lastName
    );
    const queueDate = new Date(dateKey);
    const tzResched = await resolveHospitalTimeZone(req, existing.branchId);
    const isFutureResched = dateKey > todayInTimeZone(tzResched);

    const updated = await req.prismaTenant.$transaction(async (tx: any) => {
      const appt = await tx.appointment.update({
        where: { id: req.params.id },
        data: {
          appointmentDate: queueDate,
          startTime: slotStart,
          endTime: slotEnd,
          status: 'RESCHEDULED',
          notes: reason ? `Rescheduled: ${reason}. ${existing.notes || ''}` : existing.notes,
        },
        include: {
          patient: true,
          doctor: { include: { user: true } },
          department: true,
        },
      });

      let queueEntry = await tx.queue.findFirst({
        where: { appointmentId: appt.id, queueDate },
      });

      if (!queueEntry && !isFutureResched) {
        const existingQueue = await tx.queue.findMany({
          where: {
            branchId: appt.branchId,
            doctorId: appt.doctorId,
            queueDate,
          },
          select: { queueNumber: true },
        });
        const existingTokens = new Set(existingQueue.map((q: any) => q.queueNumber));
        let nextNum = 1;
        let tokenNumber = `${tokenPrefix}${String(nextNum).padStart(3, '0')}`;
        while (existingTokens.has(tokenNumber)) {
          nextNum++;
          tokenNumber = `${tokenPrefix}${String(nextNum).padStart(3, '0')}`;
        }

        queueEntry = await tx.queue.create({
          data: {
            tenantId: req.tenantId!,
            branchId: appt.branchId,
            departmentId: appt.departmentId,
            doctorId: appt.doctorId,
            patientId: appt.patientId,
            appointmentId: appt.id,
            queueNumber: tokenNumber,
            queueDate,
            priority: (appt as any).priority || 'REGULAR',
            status: 'WAITING',
          },
        });
      }

      await tx.auditLog.create({
        data: {
          tenantId: req.tenantId!,
          userId: req.user?.userId || null,
          action: 'APPOINTMENT_RESCHEDULED',
          entity: 'Appointment',
          entityId: appt.id,
          before: { startTime: existing.startTime, endTime: existing.endTime, status: existing.status },
          after: { startTime: slotStart, endTime: slotEnd, status: 'RESCHEDULED', reason: reason || null },
        },
      });

      return { ...appt, queue: queueEntry };
    });

    invalidateAnalyticsCache(req.tenantId!);
    invalidateTenantCache(req.tenantId!, 'dashboard:sidebar-badges');

    res.json({
      success: true,
      data: updated,
    });
  } catch (error) {
    next(error);
  }
};
router.put('/appointments/:id/reschedule', requirePermission('scheduling.appointments.update'), handleReschedule);
router.post('/appointments/:id/reschedule', requirePermission('scheduling.appointments.update'), handleReschedule);

// PUT & POST /api/v1/scheduling/appointments/:id/cancel
const handleCancel = async (req: any, res: any, next: any) => {
  try {
    const { reason } = CancelSchema.parse(req.body);

    const existing = await req.prismaTenant.appointment.findFirst({
      where: { id: req.params.id },
      include: { doctor: { include: { user: true } }, department: true },
    });
    if (!existing) throw AppError.notFound('Appointment not found');
    if (['COMPLETED', 'CANCELLED'].includes(existing.status)) {
      throw AppError.badRequest(`This appointment is already ${existing.status.toLowerCase()}`);
    }

    const updated = await req.prismaTenant.appointment.update({
      where: { id: req.params.id },
      data: {
        status: 'CANCELLED',
        notes: `Cancelled: ${reason}. ${existing.notes || ''}`,
      },
    });

    await req.prismaTenant.auditLog.create({
      data: {
        tenantId: req.tenantId!,
        userId: req.user?.userId || null,
        action: 'APPOINTMENT_CANCELLED',
        entity: 'Appointment',
        entityId: updated.id,
        before: { status: existing.status },
        after: { status: 'CANCELLED', reason },
      },
    }).catch(() => {});

    invalidateAnalyticsCache(req.tenantId!);
    invalidateTenantCache(req.tenantId!, 'dashboard:sidebar-badges');

    res.json({
      success: true,
      data: updated,
    });
  } catch (error) {
    next(error);
  }
};
router.put('/appointments/:id/cancel', requirePermission('scheduling.appointments.update'), handleCancel);
router.post('/appointments/:id/cancel', requirePermission('scheduling.appointments.update'), handleCancel);

// POST /api/v1/scheduling/appointments/:id/check-in (Check-in patient to OPD Queue)
function buildDoctorDeptTokenPrefix(deptName?: string | null, firstName?: string | null, lastName?: string | null): string {
  const dept = String(deptName || 'G').replace(/[^A-Za-z]/g, '').slice(0, 1).toUpperCase() || 'G';
  const doc = String(firstName || lastName || 'DR').replace(/[^A-Za-z]/g, '').slice(0, 2).toUpperCase().padEnd(2, 'X');
  return `${dept}${doc}-`;
}

// GET /api/v1/scheduling/appointments/:id/availability
router.get('/appointments/:id/availability', requirePermission('scheduling.appointments.read'), async (req, res, next) => {
  try {
    const appointment = await req.prismaTenant.appointment.findFirst({
      where: { id: req.params.id },
      include: { doctor: { include: { user: true } } },
    });
    if (!appointment) throw AppError.notFound('Appointment not found');

    const dateStr = new Date(appointment.appointmentDate).toISOString().slice(0, 10);
    const dayOfWeek = new Date(`${dateStr}T00:00:00.000Z`).getUTCDay();
    const sessions = await req.prismaTenant.doctorSchedule.findMany({
      where: { doctorId: appointment.doctorId, branchId: appointment.branchId, dayOfWeek, isActive: true },
      orderBy: { startTime: 'asc' },
    });

    const emp = appointment.doctor?.userId
      ? await prisma.employee.findFirst({
          where: { tenantId: req.tenantId!, userId: appointment.doctor.userId },
          select: { id: true },
        })
      : null;

    let availabilityStatus: 'AVAILABLE' | 'ON_APPROVED_LEAVE' | 'OUTSIDE_WORKING_HOURS' | 'SLOT_ALREADY_BOOKED' = 'AVAILABLE';
    let reason = 'Doctor and slot are available';

    if (emp) {
      const approvedLeave = await prisma.leaveRequest.findFirst({
        where: {
          employeeId: emp.id,
          status: { in: ['APPROVED', 'AMENDMENT_PENDING', 'CANCELLATION_REQUESTED'] },
          startDate: { lte: appointment.endTime },
          endDate: { gte: appointment.startTime },
        },
      });
      if (approvedLeave) {
        availabilityStatus = 'ON_APPROVED_LEAVE';
        reason = `Doctor is on approved ${approvedLeave.leaveType} leave`;
      }
    }

    if (availabilityStatus === 'AVAILABLE' && sessions.length === 0) {
      availabilityStatus = 'OUTSIDE_WORKING_HOURS';
      reason = 'Doctor has no working schedule on this day';
    }

    if (availabilityStatus === 'AVAILABLE') {
      const conflict = await req.prismaTenant.appointment.findFirst({
        where: {
          id: { not: appointment.id },
          doctorId: appointment.doctorId,
          status: { in: ['CONFIRMED', 'RESCHEDULED', 'ARRIVED', 'CHECKED_IN', 'WAITING', 'IN_CONSULTATION'] },
          startTime: { lt: appointment.endTime },
          endTime: { gt: appointment.startTime },
        },
      });
      if (conflict) {
        availabilityStatus = 'SLOT_ALREADY_BOOKED';
        reason = 'Another confirmed appointment already occupies this time slot';
      }
    }

    res.json({
      success: true,
      data: {
        appointmentId: appointment.id,
        doctorId: appointment.doctorId,
        doctorName: appointment.doctor?.user
          ? `Dr. ${appointment.doctor.user.firstName} ${appointment.doctor.user.lastName}`
          : 'Doctor',
        date: dateStr,
        availabilityStatus,
        reason,
        sessions,
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/scheduling/appointments/:id/confirm
router.post('/appointments/:id/confirm', requirePermission('scheduling.appointments.update'), async (req, res, next) => {
  try {
    const appointment = await req.prismaTenant.appointment.findFirst({
      where: { id: req.params.id },
      include: { doctor: { include: { user: true } }, patient: true, branch: true, department: true },
    });
    if (!appointment) throw AppError.notFound('Appointment not found');
    if (appointment.status === 'CONFIRMED') {
      const existingQueue = await req.prismaTenant.queue.findFirst({
        where: { appointmentId: appointment.id },
      });
      return res.json({ success: true, data: { appointment, queue: existingQueue } });
    }
    if (!['REQUESTED', 'SCHEDULED', 'RESCHEDULE_REQUESTED', 'RESCHEDULED'].includes(appointment.status)) {
      throw AppError.badRequest(`Cannot confirm appointment with status ${appointment.status}`);
    }

    const apptDocEmp = appointment.doctor?.userId
      ? await req.prismaTenant.employee.findFirst({
          where: { tenantId: req.tenantId!, userId: appointment.doctor.userId },
          select: { id: true },
        })
      : null;
    if (apptDocEmp) {
      const approvedLeave = await req.prismaTenant.leaveRequest.findFirst({
        where: {
          employeeId: apptDocEmp.id,
          status: 'APPROVED',
          startDate: { lte: appointment.endTime },
          endDate: { gte: appointment.startTime },
        },
        select: { id: true },
      });
      if (approvedLeave) {
        throw AppError.conflict('Doctor is on approved leave during this appointment time', 'DOCTOR_ON_LEAVE');
      }
    }

    const tz = await resolveHospitalTimeZone(req, appointment.branchId);
    const todayStr = todayInTimeZone(tz);
    const apptDateStr = new Date(appointment.appointmentDate).toLocaleDateString('en-CA', { timeZone: tz });
    const isFutureAppt = apptDateStr > todayStr;

    await assertSlotBookable(req, {
      doctorId: appointment.doctorId,
      branchId: appointment.branchId,
      dateKey: apptDateStr,
      slotStart: new Date(appointment.startTime),
      slotEnd: new Date(appointment.endTime),
      isWalkIn: appointment.type === 'WALK_IN',
      excludeAppointmentId: appointment.id,
    });

    const tokenPrefix = buildDoctorDeptTokenPrefix(
      appointment.department?.name,
      appointment.doctor?.user?.firstName,
      appointment.doctor?.user?.lastName
    );
    const queueDate = await hospitalQueueDate(req, appointment.branchId);

    const result = await req.prismaTenant.$transaction(async (tx: any) => {
      const claim = await tx.appointment.updateMany({
        where: {
          id: appointment.id,
          status: { in: ['REQUESTED', 'SCHEDULED', 'RESCHEDULE_REQUESTED', 'RESCHEDULED'] },
        },
        data: { status: 'CONFIRMED' },
      });
      if (claim.count === 0) {
        throw AppError.conflict('Appointment was already updated by another request');
      }
      const updatedAppt = await tx.appointment.findFirst({
        where: { id: appointment.id },
        include: { patient: true, doctor: { include: { user: true } }, branch: true, department: true },
      });

      let queueEntry = await tx.queue.findFirst({
        where: { appointmentId: appointment.id },
      });

      if (!queueEntry && !isFutureAppt) {
        const existingQueue = await tx.queue.findMany({
          where: {
            branchId: appointment.branchId,
            doctorId: appointment.doctorId,
            queueDate,
          },
          select: { queueNumber: true },
        });
        const existingTokens = new Set(existingQueue.map((q: any) => q.queueNumber));
        let nextNum = 1;
        let tokenNumber = `${tokenPrefix}${String(nextNum).padStart(3, '0')}`;
        while (existingTokens.has(tokenNumber)) {
          nextNum++;
          tokenNumber = `${tokenPrefix}${String(nextNum).padStart(3, '0')}`;
        }

        queueEntry = await tx.queue.create({
          data: {
            tenantId: req.tenantId!,
            branchId: appointment.branchId,
            departmentId: appointment.departmentId,
            doctorId: appointment.doctorId,
            patientId: appointment.patientId,
            appointmentId: appointment.id,
            queueNumber: tokenNumber,
            queueDate,
            priority: (appointment as any).priority || 'REGULAR',
            status: 'WAITING',
          },
        });
      }

      try {
        await tx.auditLog.create({
          data: {
            tenantId: req.tenantId!,
            userId: req.user?.userId || null,
            action: 'APPOINTMENT_CONFIRMED',
            entity: 'Appointment',
            entityId: appointment.id,
            before: { status: appointment.status },
            after: { status: 'CONFIRMED', tokenNumber: queueEntry?.queueNumber || null },
          },
        });
      } catch {
        // Do not fail confirmation if audit log write fails
      }

      return { appointment: updatedAppt, queue: queueEntry };
    });

    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/scheduling/appointments/:id/reject
router.post('/appointments/:id/reject', requirePermission('scheduling.appointments.update'), async (req, res, next) => {
  try {
    const reason = String(req.body?.reason || '').trim();
    if (!reason) {
      throw AppError.badRequest('Rejection reason is required');
    }

    const appointment = await req.prismaTenant.appointment.findFirst({
      where: { id: req.params.id },
    });
    if (!appointment) throw AppError.notFound('Appointment not found');
    if (!['REQUESTED', 'SCHEDULED', 'RESCHEDULE_REQUESTED'].includes(appointment.status)) {
      throw AppError.badRequest(`Cannot reject appointment with status ${appointment.status}`);
    }

    const updated = await req.prismaTenant.$transaction(async (tx: any) => {
      const rec = await tx.appointment.update({
        where: { id: appointment.id },
        data: {
          status: 'REJECTED',
          notes: appointment.notes ? `${appointment.notes} | Rejected: ${reason}` : `Rejected: ${reason}`,
        },
      });
      await tx.auditLog.create({
        data: {
          tenantId: req.tenantId!,
          userId: req.user?.userId || null,
          action: 'APPOINTMENT_REJECTED',
          entity: 'Appointment',
          entityId: appointment.id,
          before: { status: appointment.status },
          after: { status: 'REJECTED', reason },
        },
      });
      return rec;
    });

    res.json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
});

router.post('/appointments/:id/check-in', requirePermission('scheduling.queue.manage'), async (req, res, next) => {
  try {
    const appointment = await req.prismaTenant.appointment.findFirst({
      where: { id: req.params.id },
      include: { patient: true, doctor: { include: { user: true } }, branch: true, department: true },
    });

    if (!appointment) throw AppError.notFound('Appointment not found');
    if (appointment.status === 'CANCELLED' || appointment.status === 'COMPLETED') {
      throw AppError.badRequest(`Cannot check in an appointment with status ${appointment.status}`);
    }
    if (appointment.status === 'ARRIVED') {
      throw AppError.conflict('Patient is already checked in for this appointment');
    }

    const tz = await resolveHospitalTimeZone(req, appointment.branchId);
    const todayStr = todayInTimeZone(tz);
    const apptDateStr = new Date(appointment.appointmentDate).toLocaleDateString('en-CA', { timeZone: tz });
    if (apptDateStr > todayStr) {
      const [ay, am, ad] = apptDateStr.split('-');
      const [ty, tm, td] = todayStr.split('-');
      throw AppError.badRequest(
        `Cannot check in before the appointment date (${ad}/${am}/${ay}). Today is ${td}/${tm}/${ty}. Same-day early check-in is allowed on ${ad}/${am}/${ay}.`,
        'FUTURE_CHECKIN_BLOCKED'
      );
    }

    const existingForAppt = await req.prismaTenant.queue.findFirst({
      where: { appointmentId: appointment.id },
    });
    if (existingForAppt) {
      const [updatedAppt, updatedQueue] = await req.prismaTenant.$transaction([
        req.prismaTenant.appointment.update({
          where: { id: appointment.id },
          data: { status: 'ARRIVED' },
          select: { id: true, status: true, patientId: true, doctorId: true, branchId: true, departmentId: true },
        }),
        req.prismaTenant.queue.update({
          where: { id: existingForAppt.id },
          data: { checkInTime: new Date() },
          include: { patient: true, doctor: { include: { user: true } }, department: true },
        }),
      ]);
      return res.json({
        success: true,
        message: `Patient checked in with token ${updatedQueue.queueNumber}`,
        data: {
          ...updatedQueue,
          appointment: updatedAppt,
          queue: updatedQueue,
        },
      });
    }

    const today = await hospitalQueueDate(req, appointment.branchId);
    const tokenPrefix = buildDoctorDeptTokenPrefix(
      appointment.department?.name,
      appointment.doctor?.user?.firstName,
      appointment.doctor?.user?.lastName
    );

    const { created: queueEntry, updatedAppointment } = await req.prismaTenant.$transaction(async (tx: any) => {
      // Compute next token number for this doctor and branch today
      const existingQueue = await tx.queue.findMany({
        where: {
          branchId: appointment.branchId,
          doctorId: appointment.doctorId,
          queueDate: today,
        },
        select: { queueNumber: true },
      });

      const existingTokens = new Set(existingQueue.map((q: any) => q.queueNumber));
      let nextNum = 1;
      let tokenNumber = `${tokenPrefix}${String(nextNum).padStart(3, '0')}`;
      while (existingTokens.has(tokenNumber)) {
        nextNum++;
        tokenNumber = `${tokenPrefix}${String(nextNum).padStart(3, '0')}`;
      }

      const created = await tx.queue.create({
        data: {
          tenantId: req.tenantId!,
          branchId: appointment.branchId,
          departmentId: appointment.departmentId,
          doctorId: appointment.doctorId,
          patientId: appointment.patientId,
          appointmentId: appointment.id,
          queueNumber: tokenNumber,
          queueDate: today,
          priority: req.body?.priority || (appointment as any).priority || 'REGULAR',
          status: 'WAITING',
          checkInTime: new Date(),
        },
        include: {
          patient: true,
          doctor: { include: { user: true } },
          department: true,
        },
      });

      const updatedAppointment = await tx.appointment.update({
        where: { id: appointment.id },
        data: { status: 'ARRIVED' },
        select: { id: true, status: true, patientId: true, doctorId: true, branchId: true, departmentId: true },
      });

      return { created, updatedAppointment };
    });

    try {
      await autoAssignNurseForAppointment(
        req.prismaTenant,
        req.user!.tenantId,
        {
          id: appointment.id,
          patientId: appointment.patientId,
          doctorId: appointment.doctorId,
          branchId: appointment.branchId,
          departmentId: appointment.departmentId,
        },
        req.user!.userId
      );
    } catch (autoAssignErr) {
      console.error('[Check-In] Auto nurse assignment skipped:', autoAssignErr);
    }

    invalidateAnalyticsCache(req.tenantId!);
    void invalidateTenantCache(req.tenantId!, 'dashboard:sidebar-badges');

    res.status(200).json({
      success: true,
      message: `Patient checked in with token ${queueEntry.queueNumber}`,
      data: {
        ...queueEntry,
        appointment: updatedAppointment,
        queue: queueEntry,
      },
    });
  } catch (error) {
    next(error);
  }
});

// ==========================================
// OPD QUEUE & DISPLAY BOARD
// ==========================================

// POST /api/v1/scheduling/queue (Check-in / token issuance)
router.post('/queue', requirePermission('scheduling.queue.manage'), async (req, res, next) => {
  try {
    const { patientId, branchId, departmentId, doctorId, appointmentId, priority } = req.body;

    if (!patientId || !branchId || !departmentId || !doctorId) {
      throw AppError.badRequest('patientId, branchId, departmentId, and doctorId are required');
    }

    await assertTenantOwnership(req.tenantId!, { patientId, branchId, doctorId, departmentId });
    const tz = await resolveHospitalTimeZone(req, branchId);
    const todayKey = todayInTimeZone(tz);
    const today = new Date(`${todayKey}T00:00:00.000Z`);

    if (appointmentId) {
      const appt = await req.prismaTenant.appointment.findFirst({
        where: { id: appointmentId },
        select: { id: true, appointmentDate: true, status: true },
      });
      if (!appt) {
        throw AppError.notFound('Appointment not found');
      }
      if (appt.status === 'CANCELLED' || appt.status === 'NO_SHOW') {
        throw AppError.badRequest(`Cannot check in an appointment with status ${appt.status}`);
      }
      const apptDateKey = new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date(appt.appointmentDate));
      if (apptDateKey > todayKey) {
        const [y, m, d] = apptDateKey.split('-');
        throw AppError.badRequest(
          `Cannot check in before the scheduled appointment date (${d}/${m}/${y}). Same-day early check-in is allowed.`,
          'FUTURE_CHECKIN_NOT_ALLOWED'
        );
      }
    }

    const alreadyQueued = await req.prismaTenant.queue.findFirst({
      where: {
        patientId,
        doctorId,
        queueDate: today,
        status: { in: ['WAITING', 'CALLED', 'IN_CONSULTATION'] },
      },
      select: { queueNumber: true },
    });
    if (alreadyQueued) {
      throw AppError.conflict(`Patient is already in today's queue with token ${alreadyQueued.queueNumber}`);
    }

    const existingQueue = await req.prismaTenant.queue.findMany({
      where: {
        branchId,
        doctorId,
        queueDate: today,
      },
      select: { queueNumber: true },
    });

    const existingTokens = new Set(existingQueue.map((q: any) => q.queueNumber));
    const tokenPrefix = await getTokenPrefix(req);
    let nextNum = 1;
    let tokenNumber = `${tokenPrefix}${String(nextNum).padStart(3, '0')}`;
    while (existingTokens.has(tokenNumber)) {
      nextNum++;
      tokenNumber = `${tokenPrefix}${String(nextNum).padStart(3, '0')}`;
    }

    const queueEntry = await req.prismaTenant.queue.create({
      data: {
        tenantId: req.tenantId!,
        branchId,
        departmentId,
        doctorId,
        patientId,
        appointmentId: appointmentId || undefined,
        queueNumber: tokenNumber,
        queueDate: today,
        priority: priority || 'REGULAR',
        status: 'WAITING',
        checkInTime: new Date(),
      },
      include: {
        patient: true,
        doctor: { include: { user: true } },
        department: true,
      },
    });

    if (appointmentId) {
      await req.prismaTenant.appointment.update({
        where: { id: appointmentId },
        data: { status: 'ARRIVED' },
      }).catch(() => {});
    }

    invalidateAnalyticsCache(req.tenantId!);
    invalidateTenantCache(req.tenantId!, 'dashboard:sidebar-badges');

    res.status(201).json({
      success: true,
      message: `Patient checked in with token ${tokenNumber}`,
      data: {
        ...queueEntry,
        tokenNumber,
      },
    });
  } catch (error) {
    next(error);
  }
});

export function normalizeQueueDate(dateStr?: string): Date {
  if (!dateStr || dateStr === 'undefined' || dateStr.trim() === '') {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  }
  const ymdMatch = dateStr.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (ymdMatch) {
    const year = Number(ymdMatch[1]);
    const month = Number(ymdMatch[2]) - 1;
    const day = Number(ymdMatch[3]);
    const utcDate = new Date(Date.UTC(year, month, day));
    if (
      utcDate.getUTCFullYear() !== year ||
      utcDate.getUTCMonth() !== month ||
      utcDate.getUTCDate() !== day
    ) {
      throw AppError.badRequest('Invalid queue date');
    }
    return utcDate;
  }
  const parsed = new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) {
    throw AppError.badRequest('Invalid date format. Expected YYYY-MM-DD');
  }
  return new Date(Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate()));
}

const QUEUE_PRIORITY_RANK: Record<string, number> = {
  EMERGENCY: 4,
  URGENT: 3,
  PRIORITY: 2,
  REGULAR: 1,
};

function sortWaitingItems(items: any[]): any[] {
  return [...items].sort((a, b) => {
    const rankDiff = (QUEUE_PRIORITY_RANK[String(b.priority || '').toUpperCase()] || 0) -
      (QUEUE_PRIORITY_RANK[String(a.priority || '').toUpperCase()] || 0);
    if (rankDiff !== 0) return rankDiff;
    return new Date(a.checkInTime || 0).getTime() - new Date(b.checkInTime || 0).getTime();
  });
}

function buildDisplayBoardFromItems(items: any[]) {
  const callingAll = items
    .filter((c: any) => c.status === 'CALLED' || c.status === 'IN_CONSULTATION')
    .sort((a: any, b: any) => {
      const aTime = a.calledTime ? new Date(a.calledTime).getTime() : a.consultStartTime ? new Date(a.consultStartTime).getTime() : 0;
      const bTime = b.calledTime ? new Date(b.calledTime).getTime() : b.consultStartTime ? new Date(b.consultStartTime).getTime() : 0;
      return bTime - aTime;
    });
  const calling = callingAll.slice(0, 5);

  const waitingAll = sortWaitingItems(items.filter((w: any) => w.status === 'WAITING'));
  const waiting = waitingAll.slice(0, 10);

  const completed = items
    .filter((cmp: any) => cmp.status === 'COMPLETED')
    .sort((a: any, b: any) => {
      const aTime = a.consultEndTime ? new Date(a.consultEndTime).getTime() : 0;
      const bTime = b.consultEndTime ? new Date(b.consultEndTime).getTime() : 0;
      return bTime - aTime;
    })
    .slice(0, 5);

  return {
    waitingCount: waitingAll.length,
    calledCount: callingAll.length,
    nowCalling: calling.map((c: any) => ({
      token: c.queueNumber,
      patientName: c.patient ? `${c.patient.firstName} ${c.patient.lastName?.slice(0, 1) || ''}.` : 'Patient',
      doctorName: c.doctor?.user ? `Dr. ${c.doctor.user.firstName} ${c.doctor.user.lastName}` : 'Doctor',
      room: c.department?.name || 'OPD',
      status: c.status,
      calledAt: c.calledTime,
    })),
    nextTokens: waiting.map((w: any) => ({
      token: w.queueNumber,
      priority: w.priority,
    })),
    recentlyCompleted: completed.map((cmp: any) => cmp.queueNumber),
  };
}

// GET /api/v1/scheduling/queue
router.get('/queue', requirePermission('scheduling.queue.read'), async (req, res, next) => {
  try {
    const { branchId, doctorId, status, date } = req.query as Record<string, string>;
    const startOfDay =
      date && date !== 'undefined' && date.trim() !== ''
        ? normalizeQueueDate(date)
        : await hospitalQueueDate(req, branchId);
    const endOfDay = new Date(startOfDay);
    endOfDay.setUTCHours(23, 59, 59, 999);

    const baseWhere: any = {
      queueDate: { gte: startOfDay, lte: endOfDay },
    };
    const effectiveBranchId =
      branchId && branchId !== 'undefined' && branchId !== 'all'
        ? branchId
        : req.branchId && req.branchId !== 'all'
        ? req.branchId
        : undefined;
    if (effectiveBranchId) baseWhere.branchId = effectiveBranchId;
    if (doctorId && doctorId !== 'undefined') baseWhere.doctorId = doctorId;

    const where: any = { ...baseWhere };
    if (status && status !== 'undefined') where.status = status;

    await req.prismaTenant.queue
      .updateMany({
        where: {
          ...baseWhere,
          status: 'IN_CONSULTATION',
          appointment: { status: 'COMPLETED' },
        },
        data: { status: 'COMPLETED', consultEndTime: new Date() },
      })
      .catch(() => {});

    const staleCalledCutoff = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await req.prismaTenant.queue
      .updateMany({
        where: {
          ...baseWhere,
          status: 'CALLED',
          calledTime: { lt: staleCalledCutoff },
        },
        data: { status: 'NO_SHOW' },
      })
      .catch(() => {});

    const queueInclude = {
      patient: true,
      doctor: { include: { user: true } },
      department: true,
    };

    const [queueItems, boardSourceItems] = await Promise.all([
      req.prismaTenant.queue.findMany({
        where,
        include: queueInclude,
        orderBy: [{ priority: 'desc' }, { checkInTime: 'asc' }],
      }),
      status && status !== 'undefined'
        ? req.prismaTenant.queue.findMany({
            where: baseWhere,
            include: queueInclude,
            orderBy: [{ priority: 'desc' }, { checkInTime: 'asc' }],
          })
        : Promise.resolve(null),
    ]);

    const displayBoard = buildDisplayBoardFromItems(boardSourceItems ?? queueItems);

    res.json({
      success: true,
      data: queueItems,
      displayBoard,
    });
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/scheduling/queue/:id/status
router.put('/queue/:id/status', requirePermission('scheduling.queue.manage'), async (req, res, next) => {
  try {
    const { status } = UpdateQueueStatusSchema.parse(req.body);

    const existing = await req.prismaTenant.queue.findFirst({
      where: { id: req.params.id },
    });
    if (!existing) throw AppError.notFound('Queue entry not found');

    const ALLOWED_QUEUE_TRANSITIONS: Record<string, string[]> = {
      WAITING: ['CALLED', 'IN_CONSULTATION', 'SKIPPED', 'CANCELLED', 'NO_SHOW'],
      CALLED: ['IN_CONSULTATION', 'COMPLETED', 'SKIPPED', 'CANCELLED', 'NO_SHOW', 'WAITING'],
      SKIPPED: ['WAITING', 'CALLED', 'IN_CONSULTATION', 'CANCELLED', 'NO_SHOW'],
      IN_CONSULTATION: ['COMPLETED', 'CANCELLED'],
      COMPLETED: [],
      CANCELLED: [],
      NO_SHOW: [],
    };

    if (
      existing.status !== status &&
      !ALLOWED_QUEUE_TRANSITIONS[existing.status]?.includes(status)
    ) {
      throw AppError.badRequest(
        `Invalid queue status transition from ${existing.status} to ${status}`
      );
    }

    const updateData: any = { status };
    const now = new Date();

    if (status === 'CALLED') {
      updateData.calledTime = now;
    } else if (status === 'IN_CONSULTATION') {
      updateData.consultStartTime = now;
      if (!existing.calledTime) {
        updateData.calledTime = now;
      }
    } else if (status === 'COMPLETED') {
      updateData.consultEndTime = now;
    }

    const updated = await req.prismaTenant.$transaction(async (tx: any) => {
      const q = await tx.queue.update({
        where: { id: req.params.id },
        data: updateData,
        include: {
          patient: true,
          doctor: { include: { user: true } },
        },
      });

      if (existing.appointmentId && ['IN_CONSULTATION', 'COMPLETED', 'CANCELLED', 'NO_SHOW'].includes(status)) {
        await tx.appointment.update({
          where: { id: existing.appointmentId },
          data: { status },
        });
        await tx.auditLog.create({
          data: {
            tenantId: req.tenantId!,
            userId: req.user?.userId || null,
            action: `APPOINTMENT_${status}`,
            entity: 'Appointment',
            entityId: existing.appointmentId,
            before: { queueStatus: existing.status },
            after: { status },
          },
        });
      }

      if (status === 'COMPLETED') {
        const encWhere: any = existing.appointmentId
          ? { tenantId: req.tenantId!, appointmentId: existing.appointmentId, status: { in: ['OPEN', 'IN_PROGRESS'] } }
          : {
              tenantId: req.tenantId!,
              patientId: existing.patientId,
              doctorId: existing.doctorId,
              type: 'OPD',
              status: { in: ['OPEN', 'IN_PROGRESS'] },
              createdAt: { gte: existing.queueDate || new Date(now.getTime() - 24 * 60 * 60 * 1000) },
            };
        await tx.encounter.updateMany({
          where: encWhere,
          data: { status: 'COMPLETED', endTime: now },
        });
      }

      return q;
    });

    invalidateAnalyticsCache(req.tenantId!);
    invalidateTenantCache(req.tenantId!, 'dashboard:sidebar-badges');

    res.json({
      success: true,
      data: updated,
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/scheduling/queue/display (Live waiting room display board feed)
router.get('/queue/display', async (req, res, next) => {
  try {
    const { branchId } = req.query as Record<string, string>;
    const effectiveBranchId =
      branchId && branchId !== 'undefined' && branchId !== 'all'
        ? branchId
        : req.branchId && req.branchId !== 'all'
        ? req.branchId
        : undefined;

    const startOfDay = await hospitalQueueDate(req, effectiveBranchId);
    const endOfDay = new Date(startOfDay);
    endOfDay.setUTCHours(23, 59, 59, 999);

    const where: any = { queueDate: { gte: startOfDay, lte: endOfDay } };
    if (effectiveBranchId) where.branchId = effectiveBranchId;

    const [callingRaw, waitingRaw, completed, totalWaiting, totalCalled, branchRecord] = await Promise.all([
      req.prismaTenant.queue.findMany({
        where: { ...where, status: { in: ['CALLED', 'IN_CONSULTATION'] } },
        include: {
          patient: { select: { firstName: true, lastName: true } },
          doctor: { include: { user: { select: { firstName: true, lastName: true } } } },
          department: { select: { name: true } },
        },
        orderBy: [{ calledTime: 'desc' }, { consultStartTime: 'desc' }],
        take: 50,
      }),
      req.prismaTenant.queue.findMany({
        where: { ...where, status: 'WAITING' },
        select: {
          id: true,
          queueNumber: true,
          priority: true,
          checkInTime: true,
        },
        orderBy: [{ checkInTime: 'asc' }],
        take: 50,
      }),
      req.prismaTenant.queue.findMany({
        where: { ...where, status: 'COMPLETED' },
        select: {
          id: true,
          queueNumber: true,
          consultEndTime: true,
        },
        orderBy: { consultEndTime: 'desc' },
        take: 5,
      }),
      req.prismaTenant.queue.count({ where: { ...where, status: 'WAITING' } }),
      req.prismaTenant.queue.count({ where: { ...where, status: { in: ['CALLED', 'IN_CONSULTATION'] } } }),
      effectiveBranchId
        ? req.prismaTenant.branch
            .findFirst({ where: { id: effectiveBranchId }, select: { id: true, name: true, code: true } })
            .catch(() => null)
        : Promise.resolve(null),
    ]);

    const calling = callingRaw
      .sort((a: any, b: any) => {
        const aTime = a.calledTime ? new Date(a.calledTime).getTime() : a.consultStartTime ? new Date(a.consultStartTime).getTime() : 0;
        const bTime = b.calledTime ? new Date(b.calledTime).getTime() : b.consultStartTime ? new Date(b.consultStartTime).getTime() : 0;
        return bTime - aTime;
      })
      .slice(0, 5);
    const waiting = sortWaitingItems(waitingRaw).slice(0, 10);

    const boardData = {
      branchName: branchRecord?.name || null,
      waitingCount: totalWaiting,
      calledCount: totalCalled,
      nowCalling: calling.map((c: any) => ({
        token: c.queueNumber,
        patientName: c.patient
          ? `${c.patient.firstName || ''} ${c.patient.lastName ? c.patient.lastName.slice(0, 1) + '.' : ''}`.trim()
          : 'Patient',
        doctorName: c.doctor?.user
          ? `Dr. ${c.doctor.user.firstName} ${c.doctor.user.lastName}`
          : 'Consulting Doctor',
        room: c.department?.name || 'OPD',
        status: c.status,
        calledAt: c.calledTime,
      })),
      nextTokens: waiting.map((w: any) => ({
        token: w.queueNumber,
        priority: w.priority,
      })),
      recentlyCompleted: completed.map((cmp: any) => cmp.queueNumber),
    };

    res.json({
      success: true,
      timestamp: new Date().toISOString(),
      data: { displayBoard: boardData },
      displayBoard: boardData,
    });
  } catch (error) {
    next(error);
  }
});

export default router;
