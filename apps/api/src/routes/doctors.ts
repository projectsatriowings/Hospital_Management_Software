import { Router } from 'express';
import { z } from 'zod';
import { authenticateToken, requirePermission, requireAnyPermission } from '../middleware/auth';
import { AppError } from '../utils/errors';

const router = Router();
router.use(authenticateToken);

const CreateDoctorSchema = z.object({
  userId: z.string().uuid(),
  branchId: z.string().uuid().optional(),
  departmentId: z.string().uuid().optional(),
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
