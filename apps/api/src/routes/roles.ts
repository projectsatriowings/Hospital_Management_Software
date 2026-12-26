import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '@enterprise-hms/database';
import { MODULE_CATALOG } from '@enterprise-hms/modules';
import { authenticateToken, invalidateAuthCaches, requirePermission, requireAnyPermission } from '../middleware/auth';
import { authService } from '../services/authService';
import { entitlementService } from '../services/entitlementService';
import { isPlatformTenant } from '../utils/platformTenant';
import { ROLE_TEMPLATES } from '../utils/hospitalPermissions';
import { AppError } from '../utils/errors';
import { DOCTOR_ROLE_NAME, ensureDoctorProfile, deactivateDoctorProfile } from '../utils/doctorProfile';
import { isBuiltInSystemRole } from '../utils/standardRoles';
import { mayHoldSeveralRoles } from '../utils/clinicRoles';
import { getOrSetCache, invalidateTenantCache, tenantCacheKey } from '../services/cacheService';

const ROLE_READ_PERMISSIONS = ['roles.assign', 'roles.create', 'roles.update', 'staff.create', 'staff.update'];
const PROTECTED_PLATFORM_ROLES = new Set(['Platform Super Admin', 'System Administrator', 'Super Admin']);

const router = Router();
router.use(authenticateToken);

const CreateRoleSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  permissionIds: z.array(z.string().uuid()).optional(),
});

const UpdateRoleSchema = CreateRoleSchema.partial();

const AssignRoleSchema = z.object({
  userId: z.string().uuid(),
});

const roleInclude = {
  permissions: {
    include: {
      permission: { select: { id: true, category: true, action: true, description: true } },
    },
  },
  _count: { select: { users: true } },
};

function mapRole(r: any) {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    isSystem: Boolean(r.isSystem || isBuiltInSystemRole(r.name)),
    userCount: r._count?.users,
    permissions: (r.permissions || []).map((rp: any) => ({
      id: rp.permission?.id,
      category: rp.permission?.category,
      action: rp.permission?.action,
      code: rp.permission ? `${rp.permission.category}.${rp.permission.action}` : undefined,
      description: rp.permission?.description,
    })),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

async function validatePermissionIds(req: any, permissionIds: string[]) {
  if (!permissionIds.length) return;
  const found = await prisma.permission.findMany({
    where: { id: { in: permissionIds } },
    select: { id: true, category: true },
  });
  if (found.length !== new Set(permissionIds).size) {
    throw AppError.badRequest('One or more permissionIds are invalid');
  }
  const isPlat = await isPlatformTenant(req.tenantId!);
  if (!isPlat) {
    const enabledModules = await entitlementService.getTenantModules(req.tenantId!);
    for (const p of found) {
      if (p.category in MODULE_CATALOG && !enabledModules.includes(p.category)) {
        throw AppError.moduleNotEnabled(p.category);
      }
    }
  }
}

async function recordRoleAudit(req: any, action: string, entityId: string, details: Record<string, any>) {
  await prisma.auditLog
    .create({
      data: {
        tenantId: req.tenantId!,
        userId: req.user?.userId,
        action,
        entity: 'Role',
        entityId,
        after: details,
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'] as string,
      },
    })
    .catch(() => {});
}

// GET /api/v1/roles - List roles with permissions
router.get('/', requireAnyPermission(ROLE_READ_PERMISSIONS), async (req, res, next) => {
  try {
    const data = await getOrSetCache(
      tenantCacheKey(req.tenantId!, 'roles', 'list'),
      900,
      async () => {
        const roles = await req.prismaTenant.role.findMany({
          include: roleInclude,
          orderBy: { name: 'asc' },
        });
        return roles.map(mapRole);
      }
    );

    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/roles/templates - Reusable hospital role templates filtered to enabled modules
router.get('/templates', requireAnyPermission(ROLE_READ_PERMISSIONS), async (req, res, next) => {
  try {
    const enabledModules = await entitlementService.getTenantModules(req.tenantId!);
    const templates = ROLE_TEMPLATES.map((tpl) => {
      const allowedPerms = tpl.permissions.filter((p) => {
        const cat = p.split('.')[0];
        if (cat in MODULE_CATALOG) {
          return enabledModules.includes(cat);
        }
        return true;
      });
      return { ...tpl, permissions: allowedPerms };
    });
    res.json({ success: true, data: templates });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/roles/from-template - Create a hospital role from a reusable template
router.post('/from-template', requirePermission('roles.create'), async (req, res, next) => {
  try {
    const { templateKey, name } = z
      .object({ templateKey: z.string().min(1), name: z.string().min(1).optional() })
      .parse(req.body);
    const tpl = ROLE_TEMPLATES.find((t) => t.key === templateKey);
    if (!tpl) {
      return next(AppError.notFound('Role template not found'));
    }

    const roleName = (name || tpl.name).trim();
    const existing = await req.prismaTenant.role.findFirst({ where: { name: roleName } });
    if (existing) {
      return next(AppError.conflict(`A role named "${roleName}" already exists`));
    }

    const enabledModules = await entitlementService.getTenantModules(req.tenantId!);
    const allowedCodes = tpl.permissions.filter((p) => {
      const cat = p.split('.')[0];
      return !(cat in MODULE_CATALOG) || enabledModules.includes(cat);
    });

    const allPerms = await prisma.permission.findMany({ select: { id: true, category: true, action: true } });
    const permIds = allPerms
      .filter((p) => allowedCodes.includes(`${p.category}.${p.action}`))
      .map((p) => p.id);

    const role = await req.prismaTenant.role.create({
      data: { name: roleName, description: tpl.description },
    });
    if (permIds.length > 0) {
      await req.prismaTenant.rolePermission.createMany({
        data: permIds.map((permissionId) => ({ roleId: role.id, permissionId })),
      });
    }

    const created = await req.prismaTenant.role.findUnique({
      where: { id: role.id },
      include: roleInclude,
    });
    await recordRoleAudit(req, 'ROLE_CREATED_FROM_TEMPLATE', role.id, {
      templateKey,
      name: roleName,
      permissionCount: permIds.length,
    });
    await invalidateTenantCache(req.tenantId!, 'roles');

    res.status(201).json({ success: true, data: mapRole(created) });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/roles/:id
router.get('/:id', requireAnyPermission(ROLE_READ_PERMISSIONS), async (req, res, next) => {
  try {
    const role = await req.prismaTenant.role.findUnique({
      where: { id: req.params.id },
      include: roleInclude,
    });

    if (!role) {
      return next(AppError.notFound('Role not found'));
    }

    res.json({ success: true, data: mapRole(role) });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/roles
router.post('/', requirePermission('roles.create'), async (req, res, next) => {
  try {
    const body = CreateRoleSchema.parse(req.body);

    const existing = await req.prismaTenant.role.findFirst({
      where: { name: body.name },
    });
    if (existing) {
      return next(AppError.conflict('A role with this name already exists'));
    }

    if (body.permissionIds?.length) {
      await validatePermissionIds(req, body.permissionIds);
    }

    const role = await req.prismaTenant.role.create({
      data: { name: body.name, description: body.description },
    });

    if (body.permissionIds?.length) {
      await req.prismaTenant.rolePermission.createMany({
        data: [...new Set(body.permissionIds)].map((permissionId) => ({
          roleId: role.id,
          permissionId,
        })),
      });
    }

    const created = await req.prismaTenant.role.findUnique({
      where: { id: role.id },
      include: roleInclude,
    });

    await recordRoleAudit(req, 'ROLE_CREATED', role.id, {
      name: role.name,
      permissionCount: body.permissionIds?.length || 0,
    });
    await invalidateTenantCache(req.tenantId!, 'roles');

    res.status(201).json({ success: true, data: mapRole(created) });
  } catch (err) {
    next(err);
  }
});

// PUT /api/v1/roles/:id
router.put('/:id', requirePermission('roles.update'), async (req, res, next) => {
  try {
    const body = UpdateRoleSchema.parse(req.body);

    const existing = await req.prismaTenant.role.findUnique({
      where: { id: req.params.id },
    });
    if (!existing) {
      return next(AppError.notFound('Role not found'));
    }

    const isPlat = await isPlatformTenant(req.tenantId!);
    if (!isPlat && PROTECTED_PLATFORM_ROLES.has(existing.name)) {
      return next(AppError.forbidden('Platform-level roles cannot be modified by hospital administrators'));
    }

    const isSystemRole = Boolean(existing.isSystem || isBuiltInSystemRole(existing.name));

    if (!isPlat && isSystemRole) {
      return next(AppError.forbidden('System roles are read-only and cannot be modified. Clone the role to customize it.'));
    }

    if (isSystemRole && body.name && body.name !== existing.name) {
      return next(AppError.forbidden('System roles cannot be renamed'));
    }

    if (!isPlat && body.name && PROTECTED_PLATFORM_ROLES.has(body.name)) {
      return next(AppError.forbidden('Cannot use a reserved platform role name'));
    }

    if (body.name && body.name !== existing.name) {
      const clash = await req.prismaTenant.role.findFirst({ where: { name: body.name } });
      if (clash) {
        return next(AppError.conflict('A role with this name already exists'));
      }
    }

    if (body.permissionIds) {
      await validatePermissionIds(req, body.permissionIds);
    }

    await req.prismaTenant.role.update({
      where: { id: req.params.id },
      data: {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
      },
    });

    if (body.permissionIds) {
      await req.prismaTenant.rolePermission.deleteMany({
        where: { roleId: req.params.id },
      });
      if (body.permissionIds.length) {
        await req.prismaTenant.rolePermission.createMany({
          data: [...new Set(body.permissionIds)].map((permissionId) => ({
            roleId: req.params.id,
            permissionId,
          })),
        });
      }
      // Invalidate active refresh sessions for users holding this role so permission updates apply on refresh
      const assignedUsers = await req.prismaTenant.userRole.findMany({
        where: { roleId: req.params.id },
        select: { userId: true },
      });
      if (assignedUsers.length > 0) {
        for (const u of assignedUsers) {
          invalidateAuthCaches({ userId: u.userId });
          await authService.revokeUserTokensPersistent(u.userId);
        }
      }
    }

    const updated = await req.prismaTenant.role.findUnique({
      where: { id: req.params.id },
      include: roleInclude,
    });

    await recordRoleAudit(req, 'ROLE_UPDATED', req.params.id, {
      name: updated?.name,
      permissionCount: body.permissionIds?.length,
    });
    await invalidateTenantCache(req.tenantId!, 'roles');

    res.json({ success: true, data: mapRole(updated) });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/v1/roles/:id
router.delete('/:id', requirePermission('roles.delete'), async (req, res, next) => {
  try {
    const existing = await req.prismaTenant.role.findUnique({
      where: { id: req.params.id },
      include: { _count: { select: { users: true } } },
    });
    if (!existing) {
      return next(AppError.notFound('Role not found'));
    }
    if (existing.isSystem || isBuiltInSystemRole(existing.name)) {
      return next(AppError.forbidden('System roles cannot be deleted'));
    }
    if (existing._count.users > 0) {
      return next(AppError.conflict('Role is assigned to users and cannot be deleted'));
    }

    await req.prismaTenant.rolePermission.deleteMany({ where: { roleId: req.params.id } });
    await req.prismaTenant.role.delete({ where: { id: req.params.id } });

    await recordRoleAudit(req, 'ROLE_DELETED', req.params.id, { name: existing.name });
    await invalidateTenantCache(req.tenantId!, 'roles');

    res.json({ success: true, data: { id: req.params.id, deleted: true } });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/roles/:id/assign - Assign role to a user
router.post('/:id/assign', requirePermission('roles.assign'), async (req, res, next) => {
  try {
    const body = AssignRoleSchema.parse(req.body);

    const role = await req.prismaTenant.role.findUnique({ where: { id: req.params.id } });
    if (!role) {
      return next(AppError.notFound('Role not found'));
    }

    const isPlat = await isPlatformTenant(req.tenantId!);
    if (!isPlat && PROTECTED_PLATFORM_ROLES.has(role.name)) {
      return next(AppError.forbidden('Platform-level roles cannot be assigned in a hospital tenant'));
    }

    const user = await req.prismaTenant.user.findFirst({ where: { id: body.userId } });
    if (!user) {
      return next(AppError.badRequest('User not found'));
    }

    const existingAssignments = await req.prismaTenant.userRole.findMany({
      where: { userId: body.userId },
      select: { roleId: true },
    });
    if (existingAssignments.some((a: any) => a.roleId === req.params.id)) {
      return next(AppError.conflict('User already has this role'));
    }
    if (existingAssignments.length > 0 && !(await mayHoldSeveralRoles(req.tenantId!))) {
      return next(AppError.conflict('A user can only have one role. Unassign the existing role before assigning another.'));
    }

    if (role.name === DOCTOR_ROLE_NAME) {
      // Validate first so a missing branch does not leave a role without a doctor profile
      await ensureDoctorProfile(req.prismaTenant, body.userId, {}, req.branchId);
    }

    await req.prismaTenant.userRole.create({
      data: { userId: body.userId, roleId: req.params.id },
    });

    invalidateAuthCaches({ userId: body.userId });
    await authService.revokeUserTokensPersistent(body.userId);
    await recordRoleAudit(req, 'ROLE_ASSIGNED', req.params.id, {
      userId: body.userId,
      roleName: role.name,
    });
    await invalidateTenantCache(req.tenantId!, 'roles');

    res.status(201).json({
      success: true,
      data: { userId: body.userId, roleId: req.params.id, assigned: true },
    });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/v1/roles/:id/assign/:userId - Remove role from a user
router.delete(
  '/:id/assign/:userId',
  requirePermission('roles.assign'),
  async (req, res, next) => {
    try {
      const role = await req.prismaTenant.role.findUnique({ where: { id: req.params.id } });
      if (!role) {
        return next(AppError.notFound('Role not found'));
      }

      await prisma.$transaction(async (tx) => {
        if (role.name === 'Hospital Admin') {
          const otherActiveAdmins = await tx.userRole.count({
            where: {
              roleId: role.id,
              userId: { not: req.params.userId },
              user: { isActive: true },
            },
          });
          if (otherActiveAdmins === 0) {
            throw AppError.conflict('Cannot remove the last active Hospital Admin from the organization');
          }
        }

        await tx.userRole.deleteMany({
          where: { userId: req.params.userId, roleId: req.params.id },
        });

        if (role.name === DOCTOR_ROLE_NAME) {
          await deactivateDoctorProfile(tx, req.params.userId);
        }

        await tx.session.deleteMany({ where: { userId: req.params.userId } });
      });
      invalidateAuthCaches({ userId: req.params.userId });
      await authService.revokeUserTokensPersistent(req.params.userId);
      await recordRoleAudit(req, 'ROLE_REVOKED', req.params.id, {
        userId: req.params.userId,
        roleName: role.name,
      });
      await invalidateTenantCache(req.tenantId!, 'roles');

      res.json({
        success: true,
        data: { userId: req.params.userId, roleId: req.params.id, assigned: false },
      });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
