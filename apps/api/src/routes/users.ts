import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma } from '@enterprise-hms/database';
import { authenticateToken, requireAnyPermission, requirePermission } from '../middleware/auth';
import { authService } from '../services/authService';
import { isPlatformTenant } from '../utils/platformTenant';
import { AppError } from '../utils/errors';

const router = Router();

router.use(authenticateToken);

const USER_ADMIN_PERMISSIONS = ['roles.assign', 'roles.create', 'roles.update', 'staff.create', 'staff.update'];
const PROTECTED_PLATFORM_ROLES = new Set(['Platform Super Admin', 'System Administrator', 'Super Admin']);

const CreateUserSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  firstName: z.string().min(1).max(100),
  lastName: z.string().min(1).max(100),
  roleIds: z.array(z.string().uuid()).optional(),
  branchId: z.string().uuid().optional(),
  departmentId: z.string().uuid().optional(),
  designation: z.string().optional(),
});

const UpdateUserSchema = z.object({
  firstName: z.string().min(1).max(100).optional(),
  lastName: z.string().min(1).max(100).optional(),
  isActive: z.boolean().optional(),
  roleIds: z.array(z.string().uuid()).optional(),
});

function mapUser(u: any) {
  return {
    id: u.id,
    firstName: u.firstName,
    lastName: u.lastName,
    email: u.email,
    mobile: u.mobile,
    isActive: u.isActive,
    lastLoginAt: u.lastLoginAt,
    branchId: u.staffRecord?.branchId,
    branchName: u.staffRecord?.branch?.name,
    roles: u.roles ? u.roles.map((r: any) => r.role?.name || 'STAFF') : [],
    roleIds: u.roles ? u.roles.map((r: any) => r.roleId) : [],
  };
}

router.get('/', requireAnyPermission(USER_ADMIN_PERMISSIONS), async (req: Request, res: Response) => {
  try {
    const branchId = req.query.branchId as string | undefined;
    const users = await req.prismaTenant.user.findMany({
      where: {
        ...(branchId ? { staffRecord: { branchId } } : {}),
      },
      include: {
        roles: {
          include: {
            role: true,
          },
        },
        staffRecord: {
          include: {
            branch: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    res.json({
      success: true,
      data: users.map(mapUser),
    });
  } catch (error: any) {
    res.status(500).json({
      error: {
        code: 'USER_FETCH_FAILED',
        message: error.message || 'Failed to retrieve tenant users',
      },
    });
  }
});

// POST /api/v1/users — Create user in current tenant
router.post('/', requirePermission('staff.create'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = CreateUserSchema.parse(req.body);
    const emailLower = body.email.trim().toLowerCase();

    const existing = await prisma.user.findUnique({ where: { email: emailLower } });
    if (existing) {
      throw AppError.conflict('A user with this email already exists');
    }

    const isPlat = await isPlatformTenant(req.tenantId!);
    if (body.roleIds?.length) {
      const roles = await req.prismaTenant.role.findMany({
        where: { id: { in: body.roleIds } },
        select: { id: true, name: true },
      });
      if (roles.length !== new Set(body.roleIds).size) {
        throw AppError.badRequest('One or more roleIds are invalid');
      }
      if (!isPlat && roles.some((r: any) => PROTECTED_PLATFORM_ROLES.has(r.name))) {
        throw AppError.forbidden('Platform-level roles cannot be assigned in a hospital tenant');
      }
    }

    if (body.branchId) {
      const branch = await req.prismaTenant.branch.findFirst({
        where: { id: body.branchId, hospital: { tenantId: req.tenantId! } },
      });
      if (!branch) {
        throw AppError.badRequest('Invalid branchId for this organization');
      }
    }

    const passwordHash = await authService.hashPassword(body.password);
    const created = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          tenantId: req.tenantId!,
          email: emailLower,
          passwordHash,
          firstName: body.firstName.trim(),
          lastName: body.lastName.trim(),
          isActive: true,
        },
      });

      if (body.roleIds?.length) {
        await tx.userRole.createMany({
          data: [...new Set(body.roleIds)].map((roleId) => ({ userId: user.id, roleId })),
        });
      }

      if (body.branchId) {
        await tx.staff.create({
          data: {
            userId: user.id,
            branchId: body.branchId,
            departmentId: body.departmentId || null,
            designation: body.designation || null,
            isActive: true,
          },
        });
      }

      return tx.user.findUnique({
        where: { id: user.id },
        include: {
          roles: { include: { role: true } },
          staffRecord: { include: { branch: { select: { id: true, name: true } } } },
        },
      });
    });

    await prisma.auditLog
      .create({
        data: {
          tenantId: req.tenantId!,
          userId: req.user?.userId,
          action: 'USER_CREATED',
          entity: 'User',
          entityId: created!.id,
          after: { email: emailLower, roleIds: body.roleIds || [], branchId: body.branchId },
          ipAddress: req.ip,
          userAgent: req.headers['user-agent'] as string,
        },
      })
      .catch(() => {});

    res.status(201).json({ success: true, data: mapUser(created) });
  } catch (err) {
    next(err);
  }
});

// PUT /api/v1/users/:id — Update user profile, status, or roles
router.put('/:id', requirePermission('staff.update'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = UpdateUserSchema.parse(req.body);
    const targetUser = await req.prismaTenant.user.findUnique({
      where: { id: req.params.id },
      include: { roles: { include: { role: true } } },
    });
    if (!targetUser) {
      throw AppError.notFound('User not found');
    }

    if (body.isActive === false && req.params.id === req.user?.userId) {
      throw AppError.badRequest('You cannot deactivate your own active account');
    }

    const isPlat = await isPlatformTenant(req.tenantId!);
    if (body.roleIds) {
      const roles = await req.prismaTenant.role.findMany({
        where: { id: { in: body.roleIds } },
        select: { id: true, name: true },
      });
      if (roles.length !== new Set(body.roleIds).size) {
        throw AppError.badRequest('One or more roleIds are invalid');
      }
      if (!isPlat && roles.some((r: any) => PROTECTED_PLATFORM_ROLES.has(r.name))) {
        throw AppError.forbidden('Platform-level roles cannot be assigned in a hospital tenant');
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: req.params.id },
        data: {
          ...(body.firstName !== undefined ? { firstName: body.firstName.trim() } : {}),
          ...(body.lastName !== undefined ? { lastName: body.lastName.trim() } : {}),
          ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
        },
      });

      if (body.roleIds !== undefined) {
        await tx.userRole.deleteMany({ where: { userId: req.params.id } });
        if (body.roleIds.length > 0) {
          await tx.userRole.createMany({
            data: [...new Set(body.roleIds)].map((roleId) => ({ userId: req.params.id, roleId })),
          });
        }
      }

      if (body.isActive === false || body.roleIds !== undefined) {
        await tx.session.deleteMany({ where: { userId: req.params.id } });
      }

      return tx.user.findUnique({
        where: { id: req.params.id },
        include: {
          roles: { include: { role: true } },
          staffRecord: { include: { branch: { select: { id: true, name: true } } } },
        },
      });
    });

    await prisma.auditLog
      .create({
        data: {
          tenantId: req.tenantId!,
          userId: req.user?.userId,
          action: body.isActive === false ? 'USER_DEACTIVATED' : 'USER_UPDATED',
          entity: 'User',
          entityId: req.params.id,
          after: { isActive: body.isActive, roleIds: body.roleIds },
          ipAddress: req.ip,
          userAgent: req.headers['user-agent'] as string,
        },
      })
      .catch(() => {});

    res.json({ success: true, data: mapUser(updated) });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/v1/users/:id/status — Activate or deactivate a user
router.patch('/:id/status', requirePermission('staff.update'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { isActive } = z.object({ isActive: z.boolean() }).parse(req.body);
    if (!isActive && req.params.id === req.user?.userId) {
      throw AppError.badRequest('You cannot deactivate your own active account');
    }

    const existing = await req.prismaTenant.user.findUnique({ where: { id: req.params.id } });
    if (!existing) {
      throw AppError.notFound('User not found');
    }

    const updated = await prisma.user.update({
      where: { id: req.params.id },
      data: { isActive },
      include: {
        roles: { include: { role: true } },
        staffRecord: { include: { branch: { select: { id: true, name: true } } } },
      },
    });

    if (!isActive) {
      await prisma.session.deleteMany({ where: { userId: req.params.id } });
    }

    await prisma.auditLog
      .create({
        data: {
          tenantId: req.tenantId!,
          userId: req.user?.userId,
          action: isActive ? 'USER_ACTIVATED' : 'USER_DEACTIVATED',
          entity: 'User',
          entityId: req.params.id,
          after: { isActive },
          ipAddress: req.ip,
          userAgent: req.headers['user-agent'] as string,
        },
      })
      .catch(() => {});

    res.json({ success: true, data: mapUser(updated) });
  } catch (err) {
    next(err);
  }
});

export default router;
