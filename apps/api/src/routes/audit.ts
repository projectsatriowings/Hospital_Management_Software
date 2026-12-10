import { Router } from 'express';
import { z } from 'zod';
import { authenticateToken, requirePermission, requireAnyPermission } from '../middleware/auth';
import { AppError } from '../utils/errors';

const router = Router();
router.use(authenticateToken);

const CreateAuditLogSchema = z.object({
  action: z.string().min(1),
  entity: z.string().min(1),
  entityId: z.string().min(1),
  before: z.record(z.string(), z.any()).optional(),
  after: z.record(z.string(), z.any()).optional(),
});

const REDACT_KEYS = /(password|passwordhash|secret|token|apikey|privatekey|aadhaar|authorization)/i;

function redactAuditPayload(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map((item) => redactAuditPayload(item, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = REDACT_KEYS.test(k) ? '[REDACTED]' : redactAuditPayload(v, depth + 1);
    }
    return out;
  }
  return value;
}

function mapAuditLog(log: any) {
  return {
    id: log.id,
    userId: log.userId,
    action: log.action,
    entity: log.entity,
    entityId: log.entityId,
    before: redactAuditPayload(log.before),
    after: redactAuditPayload(log.after),
    ipAddress: log.ipAddress,
    userAgent: log.userAgent,
    createdAt: log.createdAt,
  };
}

// GET /api/v1/audit - Paginated audit trail for the current tenant
router.get('/', requireAnyPermission(['privacy.audit.read', 'audit.read', 'settings.update']), async (req, res, next) => {
  try {
    const page = Math.max(1, parseInt((req.query.page as string) || '1', 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt((req.query.limit as string) || '50', 10) || 50));

    const where: any = {};
    if (req.query.entity) where.entity = req.query.entity as string;
    if (req.query.entityId) where.entityId = req.query.entityId as string;
    if (req.query.userId) where.userId = req.query.userId as string;
    if (req.query.action) where.action = req.query.action as string;

    const [total, logs] = await Promise.all([
      req.prismaTenant.auditLog.count({ where }),
      req.prismaTenant.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    res.json({
      success: true,
      data: logs.map(mapAuditLog),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/audit/:id
router.get('/:id', requireAnyPermission(['privacy.audit.read', 'audit.read', 'settings.update']), async (req, res, next) => {
  try {
    const log = await req.prismaTenant.auditLog.findUnique({
      where: { id: req.params.id },
    });

    if (!log) {
      return next(AppError.notFound('Audit log entry not found'));
    }

    res.json({ success: true, data: mapAuditLog(log) });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/audit - Record a manual audit event
router.post('/', requirePermission('audit.create'), async (req, res, next) => {
  try {
    const body = CreateAuditLogSchema.parse(req.body);

    const log = await req.prismaTenant.auditLog.create({
      data: {
        userId: req.user?.userId,
        action: body.action,
        entity: body.entity,
        entityId: body.entityId,
        before: body.before,
        after: body.after,
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      },
    });

    res.status(201).json({ success: true, data: mapAuditLog(log) });
  } catch (err) {
    next(err);
  }
});

export default router;
