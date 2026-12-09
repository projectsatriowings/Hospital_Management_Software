import { Router } from 'express';
import { z } from 'zod';
import { authenticateToken, requirePermission, requireAnyPermission } from '../middleware/auth';
import { AppError } from '../utils/errors';

const router = Router();
router.use(authenticateToken);

const CreateStaffSchema = z.object({
  userId: z.string().uuid(),
  branchId: z.string().uuid().optional(),
  departmentId: z.string().uuid().optional(),
  employeeId: z.string().optional(),
  designation: z.string().optional(),
});

const UpdateStaffSchema = z.object({
  departmentId: z.string().uuid().nullable().optional(),
  employeeId: z.string().optional(),
  designation: z.string().optional(),
  isActive: z.boolean().optional(),
});

const staffInclude = {
  user: { select: { id: true, firstName: true, lastName: true, email: true, isActive: true } },
  branch: { select: { id: true, name: true, hospitalId: true } },
  department: { select: { id: true, name: true, code: true } },
};

function mapStaff(s: any) {
  return {
    id: s.id,
    userId: s.userId,
    name: s.user ? `${s.user.firstName} ${s.user.lastName}`.trim() : undefined,
    email: s.user?.email,
    branchId: s.branchId,
    branchName: s.branch?.name,
    departmentId: s.departmentId,
    departmentName: s.department?.name,
    employeeId: s.employeeId,
    designation: s.designation,
    isActive: s.isActive,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
  };
}

// GET /api/v1/staff - List staff (branch-scoped by default)
router.get(
  '/',
  requireAnyPermission(['staff.read', 'staff.create', 'staff.update']),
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

    const staff = await req.prismaTenant.staff.findMany({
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
      include: staffInclude,
      orderBy: { createdAt: 'desc' },
    });

    res.json({ success: true, data: staff.map(mapStaff) });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/staff/:id
router.get(
  '/:id',
  requireAnyPermission(['staff.read', 'staff.create', 'staff.update']),
  async (req, res, next) => {
    try {
      const staff = await req.prismaTenant.staff.findUnique({
        where: { id: req.params.id },
        include: staffInclude,
      });

      if (!staff || (req.hospitalId && staff.branch?.hospitalId !== req.hospitalId)) {
        return next(AppError.notFound('Staff record not found'));
      }

    res.json({ success: true, data: mapStaff(staff) });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/staff
router.post('/', requirePermission('staff.create'), async (req, res, next) => {
  try {
    const body = CreateStaffSchema.parse(req.body);
    const branchId = body.branchId || req.branchId;

    if (!branchId) {
      return next(AppError.badRequest('branchId is required'));
    }

    const user = await req.prismaTenant.user.findFirst({ where: { id: body.userId } });
    if (!user) {
      return next(AppError.badRequest('User not found'));
    }

    const existingStaff = await req.prismaTenant.staff.findFirst({
      where: { userId: body.userId },
    });
    if (existingStaff) {
      return next(AppError.conflict('This user already has a staff record'));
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

    const staff = await req.prismaTenant.staff.create({
      data: {
        userId: body.userId,
        branchId,
        departmentId: body.departmentId,
        employeeId: body.employeeId,
        designation: body.designation,
      },
      include: staffInclude,
    });

    res.status(201).json({ success: true, data: mapStaff(staff) });
  } catch (err) {
    next(err);
  }
});

// PUT /api/v1/staff/:id
router.put('/:id', requirePermission('staff.update'), async (req, res, next) => {
  try {
    const body = UpdateStaffSchema.parse(req.body);

    const existing = await req.prismaTenant.staff.findUnique({
      where: { id: req.params.id },
    });
    if (!existing) {
      return next(AppError.notFound('Staff record not found'));
    }

    const staff = await req.prismaTenant.staff.update({
      where: { id: req.params.id },
      data: body,
      include: staffInclude,
    });

    res.json({ success: true, data: mapStaff(staff) });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/v1/staff/:id - Soft delete
router.delete('/:id', requirePermission('staff.delete'), async (req, res, next) => {
  try {
    const existing = await req.prismaTenant.staff.findUnique({
      where: { id: req.params.id },
    });
    if (!existing) {
      return next(AppError.notFound('Staff record not found'));
    }

    await req.prismaTenant.staff.update({
      where: { id: req.params.id },
      data: { isActive: false },
    });

    res.json({ success: true, data: { id: req.params.id, isActive: false } });
  } catch (err) {
    next(err);
  }
});

export default router;
