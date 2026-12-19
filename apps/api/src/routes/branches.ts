import crypto from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '@enterprise-hms/database';
import { authenticateToken, invalidateAuthCaches, requirePermission } from '../middleware/auth';
import { AppError } from '../utils/errors';
import { enforceLicenseQuota } from '../utils/licenseQuota';
import { CACHE_TTL, getOrSetTenantCache, invalidateTenantCache } from '../utils/tenantCache';

const router = Router();
router.use(authenticateToken);

const CreateBranchSchema = z.object({
  name: z.string().min(2).max(120),
  code: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().trim().min(2).max(30).optional()
  ),
  address: z.string().max(500).optional(),
  contact: z.string().max(100).optional(),
  hospitalId: z.string().uuid().optional(),
});

const UpdateBranchSchema = z.object({
  name: z.string().min(2).max(120).optional(),
  address: z.string().max(500).optional(),
  contact: z.string().max(100).optional(),
  isActive: z.boolean().optional(),
});

// GET /api/v1/branches - Return all branches of the current tenant/hospital
router.get('/', async (req, res, next) => {
  try {
    const branches = await req.prismaTenant.branch.findMany({
      where: {
        isActive: true,
        ...(req.hospitalId ? { hospitalId: req.hospitalId } : {}),
        hospital: { tenantId: req.tenantId },
      },
      include: {
        hospital: {
          select: { id: true, name: true },
        },
      },
      orderBy: { name: 'asc' },
    });

    res.json({
      success: true,
      data: branches.map((b: any) => ({
        id: b.id,
        hospitalId: b.hospitalId,
        hospitalName: b.hospital?.name,
        name: b.name,
        code: b.code,
        address: b.address,
        contact: b.contact,
        isActive: b.isActive,
      })),
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/branches/allowed - Return branches allowed for current user
router.get('/allowed', async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const isSystemAdmin =
      req.user!.roles.includes('System Administrator') ||
      req.user!.roles.includes('Super Admin') ||
      req.user!.roles.includes('Hospital Admin') ||
      req.user!.permissions.includes('*');

    const { data: allowedBranches } = await getOrSetTenantCache({
      tenantId: req.tenantId!,
      namespace: 'masters:branches',
      key: `allowed:${userId}:${req.hospitalId || 'all'}:${isSystemAdmin ? 'admin' : 'user'}`,
      ttlSeconds: CACHE_TTL.MASTERS_SECONDS,
      loader: async () => {
        let branches: any[] = [];
        if (isSystemAdmin) {
          branches = await req.prismaTenant.branch.findMany({
            where: {
              isActive: true,
              ...(req.hospitalId ? { hospitalId: req.hospitalId } : {}),
              hospital: { tenantId: req.tenantId! },
            },
            include: { hospital: { select: { id: true, name: true } } },
            orderBy: { name: 'asc' },
          });
        } else {
          const [staffRecords, doctorRecords] = await Promise.all([
            req.prismaTenant.staff.findMany({
              where: { userId, isActive: true },
              include: {
                branch: {
                  include: { hospital: { select: { id: true, name: true } } },
                },
              },
            }),
            req.prismaTenant.doctor.findMany({
              where: { userId, isActive: true },
              include: {
                branch: {
                  include: { hospital: { select: { id: true, name: true } } },
                },
              },
            }),
          ]);

          const branchMap = new Map<string, any>();
          for (const s of staffRecords) {
            if (s.branch && s.branch.isActive) {
              branchMap.set(s.branch.id, s.branch);
            }
          }
          for (const d of doctorRecords) {
            if (d.branch && d.branch.isActive) {
              branchMap.set(d.branch.id, d.branch);
            }
          }
          branches = Array.from(branchMap.values());
        }

        const hospitalIds = Array.from(new Set(branches.map((b: any) => b.hospitalId).filter(Boolean)));
        const nameRows = hospitalIds.length
          ? await req.prismaTenant.hospitalSetting
              .findMany({
                where: { hospitalId: { in: hospitalIds }, key: 'hospital.displayName' },
                select: { hospitalId: true, value: true },
              })
              .catch(() => [])
          : [];
        const displayNames = new Map<string, string>(
          nameRows.filter((r: any) => r.value?.trim()).map((r: any) => [r.hospitalId, r.value.trim()])
        );

        return branches.map((b: any) => {
          const hospitalName = displayNames.get(b.hospitalId) || b.hospital?.name;
          return {
            id: b.id,
            hospitalId: b.hospitalId,
            hospitalName,
            name: b.name,
            code: b.code,
            displayName: `${hospitalName ? hospitalName + ' - ' : ''}${b.name}`,
          };
        });
      },
    });

    res.json({ success: true, data: allowedBranches });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/branches - Create branch within current tenant/hospital
router.post('/', requirePermission('settings.update'), async (req, res, next) => {
  try {
    const body = CreateBranchSchema.parse(req.body);
    if (req.hospitalId && body.hospitalId && body.hospitalId !== req.hospitalId) {
      return next(AppError.forbidden('Cannot create a branch in another hospital'));
    }
    const targetHospitalId = req.hospitalId || body.hospitalId;

    const hospital = targetHospitalId
      ? await req.prismaTenant.hospital.findFirst({
          where: { id: targetHospitalId, tenantId: req.tenantId! },
        })
      : await req.prismaTenant.hospital.findFirst({
          where: { tenantId: req.tenantId! },
          orderBy: { createdAt: 'asc' },
        });

    if (!hospital) {
      return next(AppError.notFound('Hospital not found for this organization'));
    }

    const activeBranchCount = await prisma.branch.count({
      where: { hospitalId: hospital.id, isActive: true },
    });
    await enforceLicenseQuota(req.tenantId!, 'branches', activeBranchCount);

    const rawCode = body.code?.trim();
    const prefix = body.name.replace(/[^A-Za-z0-9]/g, '').slice(0, 4).toUpperCase() || 'BR';
    const codeUpper = rawCode ? rawCode.toUpperCase() : `BR-${prefix}-${crypto.randomInt(100, 1000)}`;
    const existing = await prisma.branch.findFirst({
      where: {
        hospitalId: hospital.id,
        OR: [
          { code: codeUpper },
          { name: { equals: body.name.trim(), mode: 'insensitive' } },
        ],
      },
    });
    if (existing) {
      return next(AppError.conflict('A branch with this name or code already exists in this hospital'));
    }

    const created = await prisma.branch.create({
      data: {
        hospitalId: hospital.id,
        name: body.name.trim(),
        code: codeUpper,
        address: body.address?.trim() || null,
        contact: body.contact?.trim() || null,
        isActive: true,
      },
      include: { hospital: { select: { id: true, name: true } } },
    });

    await prisma.auditLog
      .create({
        data: {
          tenantId: req.tenantId!,
          userId: req.user?.userId,
          action: 'BRANCH_CREATED',
          entity: 'Branch',
          entityId: created.id,
          after: { name: created.name, code: created.code, hospitalId: hospital.id },
          ipAddress: req.ip,
          userAgent: req.headers['user-agent'] as string,
        },
      })
      .catch(() => {});

    await invalidateTenantCache(req.tenantId!, 'masters:branches');

    res.status(201).json({
      success: true,
      data: {
        id: created.id,
        hospitalId: created.hospitalId,
        hospitalName: created.hospital?.name,
        name: created.name,
        code: created.code,
        address: created.address,
        contact: created.contact,
        isActive: created.isActive,
      },
    });
  } catch (err) {
    next(err);
  }
});

// PUT /api/v1/branches/:id - Update branch within current tenant
router.put('/:id', requirePermission('settings.update'), async (req, res, next) => {
  try {
    const body = UpdateBranchSchema.parse(req.body);
    const existing = await prisma.branch.findFirst({
      where: {
        id: req.params.id,
        ...(req.hospitalId ? { hospitalId: req.hospitalId } : {}),
        hospital: { tenantId: req.tenantId! },
      },
    });
    if (!existing) {
      return next(AppError.notFound('Branch not found'));
    }

    if (body.isActive === true && !existing.isActive) {
      const activeBranchCount = await prisma.branch.count({
        where: { hospitalId: existing.hospitalId, isActive: true },
      });
      await enforceLicenseQuota(req.tenantId!, 'branches', activeBranchCount);
    }

    const updated = await prisma.branch.update({
      where: { id: req.params.id },
      data: {
        ...(body.name !== undefined ? { name: body.name.trim() } : {}),
        ...(body.address !== undefined ? { address: body.address.trim() } : {}),
        ...(body.contact !== undefined ? { contact: body.contact.trim() } : {}),
        ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
      },
      include: { hospital: { select: { id: true, name: true } } },
    });
    invalidateAuthCaches({ branchId: req.params.id });
    await invalidateTenantCache(req.tenantId!, 'masters:branches');

    await prisma.auditLog
      .create({
        data: {
          tenantId: req.tenantId!,
          userId: req.user?.userId,
          action: 'BRANCH_UPDATED',
          entity: 'Branch',
          entityId: updated.id,
          after: body,
          ipAddress: req.ip,
          userAgent: req.headers['user-agent'] as string,
        },
      })
      .catch(() => {});

    res.json({
      success: true,
      data: {
        id: updated.id,
        hospitalId: updated.hospitalId,
        hospitalName: updated.hospital?.name,
        name: updated.name,
        code: updated.code,
        address: updated.address,
        contact: updated.contact,
        isActive: updated.isActive,
      },
    });
  } catch (err) {
    next(err);
  }
});

export default router;
