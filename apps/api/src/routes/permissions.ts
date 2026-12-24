import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '@enterprise-hms/database';
import { authenticateToken, requirePermission, requireAnyPermission } from '../middleware/auth';
import { requirePlatformTenant } from '../utils/platformTenant';
import { getOrSetCache, invalidateTenantCache, tenantCacheKey } from '../services/cacheService';
import { AppError } from '../utils/errors';

const router = Router();
router.use(authenticateToken);

// Permissions are a global catalog (no tenantId), so the base client is used.

const CreatePermissionSchema = z.object({
  category: z.string().min(1),
  action: z.string().min(1),
  description: z.string().optional(),
});

function mapPermission(p: any) {
  return {
    id: p.id,
    category: p.category,
    action: p.action,
    code: `${p.category}.${p.action}`,
    description: p.description,
    roleCount: p._count?.roles,
    createdAt: p.createdAt,
  };
}

// GET /api/v1/permissions - List the global permission catalog
router.get(
  '/',
  requireAnyPermission(['roles.create', 'roles.update', 'roles.assign', 'permissions.read']),
  async (req, res, next) => {
    try {
      const category = req.query.category as string | undefined;

      const data = await getOrSetCache(
        tenantCacheKey('global', 'permissions', category || 'all'),
        3600,
        async () => {
          const permissions = await prisma.permission.findMany({
            where: { ...(category ? { category } : {}) },
            include: { _count: { select: { roles: true } } },
            orderBy: [{ category: 'asc' }, { action: 'asc' }],
          });
          return permissions.map(mapPermission);
        }
      );

      res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  });

// GET /api/v1/permissions/categories - Distinct categories in the catalog
router.get(
  '/categories',
  requireAnyPermission(['roles.create', 'roles.update', 'roles.assign', 'permissions.read']),
  async (req, res, next) => {
    try {
      const data = await getOrSetCache(
        tenantCacheKey('global', 'permissions', 'categories'),
        3600,
        async () => {
          const rows = await prisma.permission.findMany({
            select: { category: true },
            distinct: ['category'],
            orderBy: { category: 'asc' },
          });
          return rows.map((r) => r.category);
        }
      );

      res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  });

// POST /api/v1/permissions (Platform Admin only — global catalog)
router.post('/', requirePlatformTenant, requirePermission('permissions.create'), async (req, res, next) => {
  try {
    const body = CreatePermissionSchema.parse(req.body);

    const existing = await prisma.permission.findFirst({
      where: { category: body.category, action: body.action },
    });
    if (existing) {
      return next(AppError.conflict('This permission already exists'));
    }

    const permission = await prisma.permission.create({
      data: { category: body.category, action: body.action, description: body.description },
      include: { _count: { select: { roles: true } } },
    });
    await invalidateTenantCache('global', 'permissions');

    res.status(201).json({ success: true, data: mapPermission(permission) });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/v1/permissions/:id (Platform Admin only — global catalog)
router.delete('/:id', requirePlatformTenant, requirePermission('permissions.delete'), async (req, res, next) => {
  try {
    const existing = await prisma.permission.findUnique({
      where: { id: req.params.id },
    });
    if (!existing) {
      return next(AppError.notFound('Permission not found'));
    }

    await prisma.rolePermission.deleteMany({ where: { permissionId: req.params.id } });
    await prisma.permission.delete({ where: { id: req.params.id } });
    await invalidateTenantCache('global', 'permissions');

    res.json({ success: true, data: { id: req.params.id, deleted: true } });
  } catch (err) {
    next(err);
  }
});

export default router;
