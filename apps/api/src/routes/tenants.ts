import { Router } from 'express';
import { prisma } from '@enterprise-hms/database';
import { authenticateToken } from '../middleware/auth';
import { requirePlatformTenant } from '../utils/platformTenant';

const router = Router();

router.use(authenticateToken);
router.use(requirePlatformTenant);

router.get('/', async (req, res, next) => {
  try {
    const tenants = await prisma.tenant.findMany({
      select: {
        id: true,
        name: true,
        code: true,
        status: true,
        isActive: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    await prisma.auditLog.create({
      data: {
        tenantId: req.tenantId!,
        userId: req.user?.userId || null,
        action: 'PLATFORM_TENANTS_LISTED',
        entity: 'Tenant',
        entityId: req.tenantId!,
        after: { count: tenants.length },
      },
    });

    res.json({ success: true, data: tenants });
  } catch (err) {
    next(err);
  }
});

export default router;
