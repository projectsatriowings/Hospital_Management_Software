import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '@enterprise-hms/database';
import { authenticateToken, requirePermission, requireAnyPermission } from '../middleware/auth';
import { invalidateTenantCache } from '../utils/tenantCache';
import { AppError } from '../utils/errors';

const router = Router();
router.use(authenticateToken);

const CreateDoctorSchema = z.object({
  userId: z.string().uuid(),
  branchId: z.string().uuid().optional(),
  departmentId: z.string().uuid({ message: 'Department is required for a doctor' }),
  staffId: z.string().uuid().optional(),
  specialization: z.string().optional(),
  licenseNumber: z.string().optional(),
});

const UpdateDoctorSchema = z.object({
  departmentId: z.string().uuid().nullable().optional(),
  specialization: z.string().optional(),
  licenseNumber: z.string().optional(),
  isActive: z.boolean().optional(),
});

const doctorInclude = {
  user: { select: { id: true, firstName: true, lastName: true, email: true, isActive: true } },
  branch: { select: { id: true, name: true, hospitalId: true } },
  department: { select: { id: true, name: true, code: true } },
};

function mapDoctor(d: any) {
  return {
    id: d.id,
    userId: d.userId,
    name: d.user ? `${d.user.firstName} ${d.user.lastName}`.trim() : undefined,
    email: d.user?.email,
    branchId: d.branchId,
    branchName: d.branch?.name,
    departmentId: d.departmentId,
    departmentName: d.department?.name,
    specialization: d.specialization,
    licenseNumber: d.licenseNumber,
    isActive: d.isActive,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
  };
}

// GET /api/v1/doctors - List doctors (branch-scoped by default)
router.get(
  '/',
  requireAnyPermission([
    'doctors.read',
    'doctors.create',
    'doctors.update',
    'scheduling.appointments.read',
    'opd.consultation.read',
    'ipd.admissions.read',
  ]),
  async (req, res, next) => {
  try {
    let branchId = (req.query.branchId as string) || req.branchId;
    // Prevent cross-hospital probing via ?branchId=
    if (branchId && req.hospitalId && branchId !== req.branchId) {
      const b = await req.prismaTenant.branch.findFirst({
        where: { id: branchId },
        select: { hospitalId: true },
      });
      if (!b || b.hospitalId !== req.hospitalId) branchId = req.branchId;
    }
    const departmentId = req.query.departmentId as string | undefined;
    const search = (req.query.search as string | undefined)?.trim();
    const includeInactive = req.query.includeInactive === 'true';

    const doctors = await req.prismaTenant.doctor.findMany({
      where: {
        ...(branchId ? { branchId } : {}),
        ...(departmentId ? { departmentId } : {}),
        ...(includeInactive ? {} : { isActive: true }),
        ...(search
          ? {
              user: {
                OR: [
                  { firstName: { contains: search, mode: 'insensitive' } },
                  { lastName: { contains: search, mode: 'insensitive' } },
                  { email: { contains: search, mode: 'insensitive' } },
                ],
              },
            }
          : {}),
      },
      include: doctorInclude,
      orderBy: { createdAt: 'desc' },
    });

    res.json({ success: true, data: doctors.map(mapDoctor) });
  } catch (err) {
    next(err);
  }
});

async function resolveLoggedInDoctor(req: any) {
  const userId = req.user?.userId;
  if (!userId) throw AppError.unauthorized('Authentication required');
  const doctor = await req.prismaTenant.doctor.findFirst({
    where: { userId, isActive: true },
    include: {
      user: { select: { firstName: true, lastName: true, email: true } },
      branch: { select: { id: true, name: true } },
      department: { select: { id: true, name: true } },
    },
  });
  if (!doctor) {
    throw AppError.forbidden('Only registered doctors can manage their own schedule and leaves');
  }
  return doctor;
}

// GET /api/v1/doctors/me/schedule
router.get('/me/schedule', async (req, res, next) => {
  try {
    const doctor = await resolveLoggedInDoctor(req);
    const schedules = await req.prismaTenant.doctorSchedule.findMany({
      where: { doctorId: doctor.id, isActive: true },
      orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }],
    });
    res.json({ success: true, data: { doctor, schedules } });
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/doctors/me/schedule
router.put('/me/schedule', async (req, res, next) => {
  try {
    const doctor = await resolveLoggedInDoctor(req);
    const days = Array.isArray(req.body?.days) ? req.body.days : [];
    const slotDuration = Math.min(120, Math.max(5, Number(req.body?.slotDuration || 15)));

    const rowsToCreate: Array<{
      tenantId: string;
      branchId: string;
      doctorId: string;
      dayOfWeek: number;
      startTime: string;
      endTime: string;
      slotDuration: number;
      isActive: boolean;
    }> = [];

    for (const d of days) {
      const dayOfWeek = Number(d.dayOfWeek);
      if (Number.isNaN(dayOfWeek) || dayOfWeek < 0 || dayOfWeek > 6) {
        throw AppError.badRequest('Invalid dayOfWeek (must be 0-6)');
      }
      if (!d.enabled) continue;

      if (d.morningEnabled) {
        if (!d.morningStart || !d.morningEnd || d.morningEnd <= d.morningStart) {
          throw AppError.badRequest(`Invalid morning session times for day ${dayOfWeek}`);
        }
        rowsToCreate.push({
          tenantId: req.tenantId!,
          branchId: doctor.branchId,
          doctorId: doctor.id,
          dayOfWeek,
          startTime: d.morningStart,
          endTime: d.morningEnd,
          slotDuration,
          isActive: true,
        });
      }

      if (d.afternoonEnabled) {
        if (!d.afternoonStart || !d.afternoonEnd || d.afternoonEnd <= d.afternoonStart) {
          throw AppError.badRequest(`Invalid afternoon session times for day ${dayOfWeek}`);
        }
        if (d.morningEnabled && d.afternoonStart < d.morningEnd) {
          throw AppError.badRequest(`Morning and afternoon sessions overlap on day ${dayOfWeek}`);
        }
        rowsToCreate.push({
          tenantId: req.tenantId!,
          branchId: doctor.branchId,
          doctorId: doctor.id,
          dayOfWeek,
          startTime: d.afternoonStart,
          endTime: d.afternoonEnd,
          slotDuration,
          isActive: true,
        });
      }
    }

    const saved = await req.prismaTenant.$transaction(async (tx: any) => {
      await tx.doctorSchedule.deleteMany({
        where: { tenantId: req.tenantId!, doctorId: doctor.id, branchId: doctor.branchId },
      });
      if (rowsToCreate.length > 0) {
        await tx.doctorSchedule.createMany({ data: rowsToCreate });
      }
      return tx.doctorSchedule.findMany({
        where: { tenantId: req.tenantId!, doctorId: doctor.id, isActive: true },
        orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }],
      });
    });

    res.json({ success: true, data: saved });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/doctors/me/leaves
router.get('/me/leaves', async (req, res, next) => {
  try {
    const doctor = await resolveLoggedInDoctor(req);
    const emp = await req.prismaTenant.employee.findFirst({
      where: { tenantId: req.tenantId!, userId: doctor.userId },
      select: { id: true },
    });
    if (!emp) {
      return res.json({ success: true, data: [] });
    }
    const { from, to } = req.query as Record<string, string>;
    const where: any = { employeeId: emp.id };
    if (from || to) {
      where.startDate = {};
      if (from) where.startDate.gte = new Date(`${from}T00:00:00.000Z`);
      if (to) where.startDate.lte = new Date(`${to}T23:59:59.999Z`);
    }
    const leaves = await req.prismaTenant.leaveRequest.findMany({
      where,
      orderBy: { startDate: 'desc' },
    });
    res.json({ success: true, data: leaves });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/doctors/me/leaves
router.post('/me/leaves', async (req, res, next) => {
  try {
    const doctor = await resolveLoggedInDoctor(req);
    let emp = await req.prismaTenant.employee.findFirst({
      where: { tenantId: req.tenantId!, userId: doctor.userId },
      select: { id: true },
    });
    if (!emp) {
      emp = await req.prismaTenant.employee.create({
        data: {
          tenantId: req.tenantId!,
          userId: doctor.userId,
          employeeCode: `DOC-${doctor.id.slice(0, 8).toUpperCase()}`,
          departmentId: doctor.departmentId || null,
          designation: 'Doctor',
          employmentType: 'FULL_TIME',
          status: 'ACTIVE',
          joiningDate: new Date(),
        },
        select: { id: true },
      });
    }
    const employeeId = emp.id;
    const fromDate = String(req.body?.fromDate || req.body?.date || '').trim();
    const toDate = String(req.body?.toDate || fromDate).trim();
    const leaveType = String(req.body?.leaveType || 'FULL_DAY').toUpperCase();
    const reason = String(req.body?.reason || '').trim();

    if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(toDate)) {
      throw AppError.badRequest('Valid From Date and To Date (YYYY-MM-DD) are required');
    }
    if (toDate < fromDate) {
      throw AppError.badRequest('To Date must be greater than or equal to From Date');
    }
    if (!['FULL_DAY', 'HALF_DAY_MORNING', 'HALF_DAY_AFTERNOON'].includes(leaveType)) {
      throw AppError.badRequest('leaveType must be FULL_DAY, HALF_DAY_MORNING, or HALF_DAY_AFTERNOON');
    }
    if ((leaveType === 'HALF_DAY_MORNING' || leaveType === 'HALF_DAY_AFTERNOON') && fromDate !== toDate) {
      throw AppError.badRequest('Half-Day Leave is allowed for a single date only (From Date and To Date must match)');
    }
    if (!reason) {
      throw AppError.badRequest('Leave reason is required');
    }

    const startDate = new Date(`${fromDate}T00:00:00.000Z`);
    const endDate = new Date(`${toDate}T23:59:59.999Z`);

    const existing = await req.prismaTenant.leaveRequest.findMany({
      where: {
        employeeId,
        status: { in: ['PENDING', 'APPROVED'] },
        startDate: { lte: endDate },
        endDate: { gte: startDate },
      },
    });

    const hasConflict = existing.some(
      (l: any) =>
        l.leaveType === 'FULL_DAY' ||
        leaveType === 'FULL_DAY' ||
        l.leaveType === leaveType
    );
    if (hasConflict) {
      throw AppError.conflict('A leave request already exists for this date/session', 'LEAVE_DUPLICATE');
    }

    const created = await req.prismaTenant.leaveRequest.create({
      data: {
        employeeId,
        leaveType,
        startDate,
        endDate,
        status: 'PENDING',
        reason,
      },
    });

    res.status(201).json({ success: true, data: created });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/doctors/me/leaves/:id (Edit PENDING leave)
router.patch('/me/leaves/:id', async (req, res, next) => {
  try {
    const doctor = await resolveLoggedInDoctor(req);
    const emp = await prisma.employee.findFirst({
      where: { tenantId: req.tenantId!, userId: doctor.userId },
      select: { id: true },
    });
    if (!emp) throw AppError.notFound('Leave record not found');

    const existing = await prisma.leaveRequest.findFirst({
      where: { id: req.params.id, employeeId: emp.id },
    });
    if (!existing) throw AppError.notFound('Leave request not found');
    if (existing.status !== 'PENDING') {
      throw AppError.badRequest('Only PENDING leave requests can be edited directly');
    }

    const fromDate = String(req.body?.fromDate || existing.startDate.toISOString().slice(0, 10)).trim();
    const toDate = String(req.body?.toDate || existing.endDate.toISOString().slice(0, 10)).trim();
    const leaveType = String(req.body?.leaveType || existing.leaveType).toUpperCase();
    const reason = String(req.body?.reason ?? existing.reason ?? '').trim();

    if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(toDate) || toDate < fromDate) {
      throw AppError.badRequest('Valid From Date and To Date (To >= From) are required');
    }
    if (!['FULL_DAY', 'HALF_DAY_MORNING', 'HALF_DAY_AFTERNOON'].includes(leaveType)) {
      throw AppError.badRequest('Invalid leaveType');
    }
    if ((leaveType === 'HALF_DAY_MORNING' || leaveType === 'HALF_DAY_AFTERNOON') && fromDate !== toDate) {
      throw AppError.badRequest('Half-Day Leave is allowed for a single date only');
    }
    if (!reason) throw AppError.badRequest('Leave reason is required');

    const startDate = new Date(`${fromDate}T00:00:00.000Z`);
    const endDate = new Date(`${toDate}T23:59:59.999Z`);
    const overlap = await prisma.leaveRequest.findFirst({
      where: {
        id: { not: existing.id },
        employeeId: emp.id,
        status: { in: ['PENDING', 'APPROVED', 'AMENDMENT_PENDING', 'CANCELLATION_REQUESTED'] },
        startDate: { lte: endDate },
        endDate: { gte: startDate },
      },
    });
    if (overlap) {
      throw AppError.conflict('Overlapping leave request already exists', 'LEAVE_OVERLAP');
    }

    const updated = await prisma.leaveRequest.update({
      where: { id: existing.id },
      data: { leaveType, startDate, endDate, reason },
    });

    try {
      await prisma.auditLog.create({
        data: {
          tenantId: req.tenantId!,
          userId: req.user?.userId || null,
          action: 'LEAVE_EDITED',
          entity: 'LeaveRequest',
          entityId: existing.id,
          before: { startDate: existing.startDate, endDate: existing.endDate, leaveType: existing.leaveType, reason: existing.reason },
          after: { startDate, endDate, leaveType, reason },
        },
      });
    } catch {}

    res.json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/doctors/me/leaves/:id/amend (Request amendment to APPROVED leave)
router.post('/me/leaves/:id/amend', async (req, res, next) => {
  try {
    const doctor = await resolveLoggedInDoctor(req);
    const emp = await prisma.employee.findFirst({
      where: { tenantId: req.tenantId!, userId: doctor.userId },
      select: { id: true },
    });
    if (!emp) throw AppError.notFound('Leave record not found');

    const existing = await prisma.leaveRequest.findFirst({
      where: { id: req.params.id, employeeId: emp.id },
    });
    if (!existing) throw AppError.notFound('Leave request not found');
    if (existing.status !== 'APPROVED') {
      throw AppError.badRequest('Only APPROVED leave requests can be amended');
    }

    const newFromDate = String(req.body?.fromDate || '').trim();
    const newToDate = String(req.body?.toDate || '').trim();
    const newLeaveType = String(req.body?.leaveType || 'FULL_DAY').toUpperCase();
    const newReason = String(req.body?.reason || '').trim();
    const amendmentReason = String(req.body?.amendmentReason || '').trim();

    if (!/^\d{4}-\d{2}-\d{2}$/.test(newFromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(newToDate) || newToDate < newFromDate) {
      throw AppError.badRequest('Valid new From Date and To Date are required');
    }
    if (!amendmentReason) throw AppError.badRequest('Amendment reason is required');

    const updated = await prisma.leaveRequest.update({
      where: { id: existing.id },
      data: { status: 'AMENDMENT_PENDING' },
    });

    try {
      await prisma.auditLog.create({
        data: {
          tenantId: req.tenantId!,
          userId: req.user?.userId || null,
          action: 'LEAVE_AMENDMENT_REQUESTED',
          entity: 'LeaveRequest',
          entityId: existing.id,
          before: { startDate: existing.startDate, endDate: existing.endDate, leaveType: existing.leaveType, reason: existing.reason, status: existing.status },
          after: { newFromDate, newToDate, newLeaveType, newReason, amendmentReason, status: 'AMENDMENT_PENDING' },
        },
      });
    } catch {}

    res.json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/doctors/me/leaves/:id/cancel (Cancel PENDING or request cancellation of APPROVED leave)
router.post('/me/leaves/:id/cancel', async (req, res, next) => {
  try {
    const doctor = await resolveLoggedInDoctor(req);
    const emp = await prisma.employee.findFirst({
      where: { tenantId: req.tenantId!, userId: doctor.userId },
      select: { id: true },
    });
    if (!emp) throw AppError.notFound('Leave record not found');

    const existing = await prisma.leaveRequest.findFirst({
      where: { id: req.params.id, employeeId: emp.id },
    });
    if (!existing) throw AppError.notFound('Leave request not found');

    const reason = String(req.body?.reason || '').trim();
    if (existing.status === 'PENDING') {
      const updated = await prisma.leaveRequest.update({
        where: { id: existing.id },
        data: { status: 'CANCELLED' },
      });
      try {
        await prisma.auditLog.create({
          data: {
            tenantId: req.tenantId!,
            userId: req.user?.userId || null,
            action: 'LEAVE_CANCELLED',
            entity: 'LeaveRequest',
            entityId: existing.id,
            before: { status: 'PENDING' },
            after: { status: 'CANCELLED', reason: reason || 'Cancelled by doctor' },
          },
        });
      } catch {}
      return res.json({ success: true, data: updated });
    }

    if (existing.status === 'APPROVED') {
      if (!reason) throw AppError.badRequest('Cancellation reason is required for approved leave');
      const updated = await prisma.leaveRequest.update({
        where: { id: existing.id },
        data: { status: 'CANCELLATION_REQUESTED' },
      });
      try {
        await prisma.auditLog.create({
          data: {
            tenantId: req.tenantId!,
            userId: req.user?.userId || null,
            action: 'LEAVE_CANCELLATION_REQUESTED',
            entity: 'LeaveRequest',
            entityId: existing.id,
            before: { status: 'APPROVED' },
            after: { status: 'CANCELLATION_REQUESTED', reason },
          },
        });
      } catch {}
      return res.json({ success: true, data: updated });
    }

    throw AppError.badRequest(`Cannot cancel leave with status ${existing.status}`);
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/doctors/me/leaves/:id/history
router.get('/me/leaves/:id/history', async (req, res, next) => {
  try {
    await resolveLoggedInDoctor(req);
    const logs = await prisma.auditLog.findMany({
      where: { tenantId: req.tenantId!, entity: 'LeaveRequest', entityId: req.params.id },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ success: true, data: logs });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/doctors/:id
router.get(
  '/:id',
  requireAnyPermission([
    'doctors.read',
    'doctors.create',
    'doctors.update',
    'scheduling.appointments.read',
    'opd.consultation.read',
    'ipd.admissions.read',
  ]),
  async (req, res, next) => {
    try {
      const doctor = await req.prismaTenant.doctor.findUnique({
        where: { id: req.params.id },
        include: doctorInclude,
      });

      if (!doctor || (req.hospitalId && doctor.branch?.hospitalId !== req.hospitalId)) {
        return next(AppError.notFound('Doctor not found'));
      }

    res.json({ success: true, data: mapDoctor(doctor) });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/doctors
router.post('/', requirePermission('doctors.create'), async (req, res, next) => {
  try {
    const body = CreateDoctorSchema.parse(req.body);
    const branchId = body.branchId || req.branchId;

    if (!branchId) {
      return next(AppError.badRequest('branchId is required'));
    }

    const user = await req.prismaTenant.user.findFirst({ where: { id: body.userId } });
    if (!user) {
      return next(AppError.badRequest('User not found'));
    }

    const existingDoctor = await req.prismaTenant.doctor.findFirst({
      where: { userId: body.userId },
    });
    if (existingDoctor) {
      return next(AppError.conflict('This user already has a doctor record'));
    }

    const branch = await req.prismaTenant.branch.findFirst({
      where: { id: branchId, isActive: true },
    });
    if (!branch) {
      return next(AppError.badRequest('Invalid or inactive branch'));
    }

    if (body.departmentId) {
      const department = await req.prismaTenant.department.findFirst({
        where: { id: body.departmentId },
      });
      if (!department) {
        return next(AppError.badRequest('Department not found'));
      }
    }

    const doctor = await req.prismaTenant.doctor.create({
      data: {
        userId: body.userId,
        branchId,
        departmentId: body.departmentId,
        staffId: body.staffId,
        specialization: body.specialization,
        licenseNumber: body.licenseNumber,
      },
      include: doctorInclude,
    });
    if (req.tenantId) {
      await invalidateTenantCache(req.tenantId, 'masters:departments');
    }

    res.status(201).json({ success: true, data: mapDoctor(doctor) });
  } catch (err) {
    next(err);
  }
});

// PUT /api/v1/doctors/:id
router.put('/:id', requirePermission('doctors.update'), async (req, res, next) => {
  try {
    const body = UpdateDoctorSchema.parse(req.body);

    const existing = await req.prismaTenant.doctor.findUnique({
      where: { id: req.params.id },
    });
    if (!existing) {
      return next(AppError.notFound('Doctor not found'));
    }

    const doctor = await req.prismaTenant.doctor.update({
      where: { id: req.params.id },
      data: body,
      include: doctorInclude,
    });

    res.json({ success: true, data: mapDoctor(doctor) });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/v1/doctors/:id - Soft delete
router.delete('/:id', requirePermission('doctors.delete'), async (req, res, next) => {
  try {
    const existing = await req.prismaTenant.doctor.findUnique({
      where: { id: req.params.id },
    });
    if (!existing) {
      return next(AppError.notFound('Doctor not found'));
    }

    await req.prismaTenant.doctor.update({
      where: { id: req.params.id },
      data: { isActive: false },
    });

    res.json({ success: true, data: { id: req.params.id, isActive: false } });
  } catch (err) {
    next(err);
  }
});

export default router;
