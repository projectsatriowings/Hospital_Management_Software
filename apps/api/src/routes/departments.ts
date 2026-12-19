import crypto from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '@enterprise-hms/database';
import { authenticateToken, requirePermission, requireAnyPermission } from '../middleware/auth';
import { AppError } from '../utils/errors';
import { CACHE_TTL, getOrSetTenantCache, invalidateTenantCache } from '../utils/tenantCache';

const router = Router();
router.use(authenticateToken);

const CreateDepartmentSchema = z.object({
  name: z.string().min(1),
  code: z.string().optional(),
  type: z.string().optional(),
  description: z.string().optional(),
  branchId: z.string().uuid().optional(),
});

const UpdateDepartmentSchema = CreateDepartmentSchema.partial().extend({
  isActive: z.boolean().optional(),
});

const departmentInclude = {
  branch: { select: { id: true, name: true, hospitalId: true } },
  _count: {
    select: {
      staff: { where: { isActive: true } },
      doctors: { where: { isActive: true } },
    },
  },
};

function mapDepartment(d: any) {
  return {
    id: d.id,
    branchId: d.branchId,
    branchName: d.branch?.name,
    name: d.name,
    code: d.code,
    type: d.type,
    description: d.description,
    isActive: d.isActive,
    staffCount: d._count?.staff,
    doctorCount: d._count?.doctors,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
  };
}

// GET /api/v1/departments - List departments (branch-scoped by default)
router.get(
  '/',
  requireAnyPermission([
    'departments.read',
    'departments.create',
    'departments.update',
    'scheduling.appointments.read',
    'opd.consultation.read',
    'ipd.admissions.read',
    'dashboard.view',
    'analytics.view',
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
    const includeInactive = req.query.includeInactive === 'true';
    const tenantId = req.tenantId!;
    const cacheKey = `${req.hospitalId || 'all'}:${branchId || 'all'}:${includeInactive}`;

    const { data: mapped } = await getOrSetTenantCache({
      tenantId,
      namespace: 'masters:departments',
      key: cacheKey,
      ttlSeconds: CACHE_TTL.MASTERS_SECONDS,
      loader: async () => {
        const departments = await req.prismaTenant.department.findMany({
          where: {
            ...(branchId ? { branchId } : {}),
            ...(req.hospitalId ? { branch: { hospitalId: req.hospitalId } } : {}),
            ...(includeInactive ? {} : { isActive: true }),
          },
          include: departmentInclude,
          orderBy: { name: 'asc' },
        });
        return departments.map(mapDepartment);
      },
    });

    res.json({ success: true, data: mapped });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/departments/:id
router.get(
  '/:id',
  requireAnyPermission([
    'departments.read',
    'departments.create',
    'departments.update',
    'scheduling.appointments.read',
    'opd.consultation.read',
    'ipd.admissions.read',
    'dashboard.view',
    'analytics.view',
  ]),
  async (req, res, next) => {
    try {
      const department = await req.prismaTenant.department.findUnique({
        where: { id: req.params.id },
        include: departmentInclude,
      });

      if (!department || (req.hospitalId && department.branch?.hospitalId !== req.hospitalId)) {
        return next(AppError.notFound('Department not found'));
      }

    res.json({ success: true, data: mapDepartment(department) });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/departments
router.post('/', requirePermission('departments.create'), async (req, res, next) => {
  try {
    const body = CreateDepartmentSchema.parse(req.body);
    const branchId = body.branchId || req.branchId;

    if (!branchId) {
      return next(AppError.badRequest('branchId is required'));
    }

    const branch = await req.prismaTenant.branch.findFirst({
      where: {
        id: branchId,
        isActive: true,
        ...(req.hospitalId ? { hospitalId: req.hospitalId } : {}),
      },
    });
    if (!branch) {
      return next(AppError.badRequest('Invalid or inactive branch for this hospital'));
    }

    const trimmedName = body.name.trim();
    const deptPrefix = trimmedName.replace(/[^A-Za-z0-9]/g, '').slice(0, 4).toUpperCase() || 'DEPT';
    const deptCode = body.code?.trim()
      ? body.code.trim().toUpperCase()
      : `${deptPrefix}-${crypto.randomInt(100, 1000)}`;

    // One department per name (and per code) in a branch: "General Medicine" twice would split
    // doctors, schedules and reports between two copies.
    const clash = await req.prismaTenant.department.findFirst({
      where: {
        branchId,
        OR: [
          { name: { equals: trimmedName, mode: 'insensitive' } },
          { code: { equals: deptCode, mode: 'insensitive' } },
        ],
      },
      select: { name: true, code: true, isActive: true },
    });
    if (clash) {
      const what = clash.name.toLowerCase() === trimmedName.toLowerCase() ? `"${clash.name}"` : `code ${clash.code}`;
      return next(
        AppError.conflict(
          `This branch already has a department with ${what}${clash.isActive ? '' : ' (disabled: enable it instead)'}`
        )
      );
    }

    const department = await req.prismaTenant.department.create({
      data: {
        name: trimmedName,
        code: deptCode,
        type: body.type,
        description: body.description,
        branchId,
      },
      include: departmentInclude,
    });

    await prisma.auditLog
      .create({
        data: {
          tenantId: req.tenantId!,
          userId: req.user?.userId,
          action: 'DEPARTMENT_CREATED',
          entity: 'Department',
          entityId: department.id,
          after: { name: department.name, code: department.code, branchId },
          ipAddress: req.ip,
          userAgent: req.headers['user-agent'] as string,
        },
      })
      .catch(() => {});

    await invalidateTenantCache(req.tenantId!, 'masters:departments');
    res.status(201).json({ success: true, data: mapDepartment(department) });
  } catch (err) {
    next(err);
  }
});

// PUT /api/v1/departments/:id
router.put('/:id', requirePermission('departments.update'), async (req, res, next) => {
  try {
    const body = UpdateDepartmentSchema.parse(req.body);

    const existing = await req.prismaTenant.department.findUnique({
      where: { id: req.params.id },
      include: { branch: { select: { hospitalId: true } } },
    });
    if (!existing || (req.hospitalId && existing.branch?.hospitalId !== req.hospitalId)) {
      return next(AppError.notFound('Department not found'));
    }

    const { branchId: _ignoredBranchId, ...data } = body;
    const department = await req.prismaTenant.department.update({
      where: { id: req.params.id },
      data,
      include: departmentInclude,
    });

    await prisma.auditLog
      .create({
        data: {
          tenantId: req.tenantId!,
          userId: req.user?.userId,
          action: 'DEPARTMENT_UPDATED',
          entity: 'Department',
          entityId: department.id,
          after: data,
          ipAddress: req.ip,
          userAgent: req.headers['user-agent'] as string,
        },
      })
      .catch(() => {});

    res.json({ success: true, data: mapDepartment(department) });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/v1/departments/:id - Soft delete
router.delete('/:id', requirePermission('departments.delete'), async (req, res, next) => {
  try {
    const existing = await req.prismaTenant.department.findUnique({
      where: { id: req.params.id },
      include: { branch: { select: { hospitalId: true } } },
    });
    if (!existing || (req.hospitalId && existing.branch?.hospitalId !== req.hospitalId)) {
      return next(AppError.notFound('Department not found'));
    }

    await req.prismaTenant.department.update({
      where: { id: req.params.id },
      data: { isActive: false },
    });

    await prisma.auditLog
      .create({
        data: {
          tenantId: req.tenantId!,
          userId: req.user?.userId,
          action: 'DEPARTMENT_DEACTIVATED',
          entity: 'Department',
          entityId: req.params.id,
          after: { isActive: false },
          ipAddress: req.ip,
          userAgent: req.headers['user-agent'] as string,
        },
      })
      .catch(() => {});

    await invalidateTenantCache(req.tenantId!, 'masters:departments');
    res.json({ success: true, data: { id: req.params.id, isActive: false } });
  } catch (err) {
    next(err);
  }
});

export default router;
