import { Router } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { authenticateToken, requireModule, requireAnyPermission } from '../middleware/auth';
import { AppError } from '../utils/errors';
import { assertTenantOwnership } from '../utils/tenantOwnership';
import { chargeCaptureService } from '../services/chargeCaptureService';

const router = Router();
router.use(authenticateToken);
router.use(requireModule('opd'));

const CreateDialysisSessionSchema = z.object({
  patientId: z.string().min(1),
  encounterId: z.string().optional(),
  machineCode: z.string().min(1),
  stationName: z.string().default('Station 1'),
  dialysisType: z.enum(['HEMODIALYSIS', 'PERITONEAL', 'CRRT', 'SLED']).default('HEMODIALYSIS'),
  dryWeightKg: z.number().positive().optional(),
  prescribedDurationMin: z.number().int().positive().default(240),
  scheduledAt: z.string().optional(),
  preTreatmentVitals: z.record(z.any()).optional(),
  notes: z.string().optional(),
});

// GET /api/v1/dialysis/sessions
router.get('/sessions', requireAnyPermission(['dialysis.read', 'opd.consultation.read']), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { patientId, status } = req.query;
    const settings = await req.prismaTenant.systemSetting.findMany({
      where: { tenantId, key: { startsWith: 'dialysis_sess_' } },
      orderBy: { updatedAt: 'desc' },
    });
    let sessions = settings
      .map((s: any) => {
        try {
          return JSON.parse(s.value);
        } catch {
          return null;
        }
      })
      .filter(Boolean);

    if (req.hospitalId) {
      sessions = sessions.filter((s: any) => !s.hospitalId || s.hospitalId === req.hospitalId);
    }
    if (patientId && patientId !== 'undefined') {
      sessions = sessions.filter((s: any) => s.patientId === String(patientId));
    }
    if (status && status !== 'undefined') {
      sessions = sessions.filter((s: any) => s.status === String(status));
    }
    res.json({ success: true, data: sessions });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/dialysis/sessions
router.post('/sessions', requireAnyPermission(['dialysis.manage', 'opd.consultation.create']), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const body = CreateDialysisSessionSchema.parse(req.body);

    await assertTenantOwnership(tenantId, {
      patientId: body.patientId,
      encounterId: body.encounterId,
    });

    const id = `DIA-${Date.now()}-${crypto.randomInt(100, 1000)}`;
    const session = {
      id,
      hospitalId: req.hospitalId || null,
      ...body,
      status: 'SCHEDULED',
      scheduledAt: body.scheduledAt || new Date().toISOString(),
      createdById: userId,
      createdAt: new Date().toISOString(),
    };

    await req.prismaTenant.systemSetting.create({
      data: { tenantId, key: `dialysis_sess_${id}`, value: JSON.stringify(session) },
    });
    await req.prismaTenant.auditLog.create({
      data: {
        tenantId,
        userId,
        action: 'DIALYSIS_SESSION_CREATED',
        entity: 'DialysisSession',
        entityId: id,
        after: session,
      },
    });

    res.status(201).json({ success: true, data: session });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/dialysis/sessions/:id/start
router.post('/sessions/:id/start', requireAnyPermission(['dialysis.manage', 'opd.consultation.create']), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const key = `dialysis_sess_${req.params.id}`;
    const setting = await req.prismaTenant.systemSetting.findFirst({ where: { tenantId, key } });
    if (!setting) throw AppError.notFound('Dialysis session not found');

    const session = JSON.parse(setting.value);
    if (session.status !== 'SCHEDULED') {
      throw AppError.badRequest(`Cannot start session with status ${session.status}`, 'INVALID_STATUS_TRANSITION');
    }

    const updated = {
      ...session,
      status: 'IN_PROGRESS',
      startedAt: new Date().toISOString(),
      operatorId: req.user!.userId,
      preTreatmentVitals: req.body?.preTreatmentVitals || session.preTreatmentVitals || null,
    };
    await req.prismaTenant.systemSetting.update({ where: { id: setting.id }, data: { value: JSON.stringify(updated) } });
    res.json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/dialysis/sessions/:id/complete
router.post('/sessions/:id/complete', requireAnyPermission(['dialysis.manage', 'opd.consultation.create']), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const key = `dialysis_sess_${req.params.id}`;
    const setting = await req.prismaTenant.systemSetting.findFirst({ where: { tenantId, key } });
    if (!setting) throw AppError.notFound('Dialysis session not found');

    const session = JSON.parse(setting.value);
    if (!['IN_PROGRESS', 'SCHEDULED'].includes(session.status)) {
      throw AppError.badRequest(`Cannot complete session with status ${session.status}`, 'INVALID_STATUS_TRANSITION');
    }

    const { postTreatmentVitals, actualDurationMin, ultrafiltrationMl, complications } = req.body || {};

    // Server-controlled tariff lookup (never trust client fee/billable overrides)
    const chargeCode = `DIA-${session.dialysisType}`;
    const master = await req.prismaTenant.chargeMaster.findFirst({
      where: { code: chargeCode, isActive: true },
    });
    const serverFee = master ? Number(master.basePrice) : 2500;

    let billingResult: any = null;
    if (req.hospitalId && req.branchId) {
      billingResult = await chargeCaptureService.postCharge({
        tenantId,
        hospitalId: req.hospitalId,
        branchId: req.branchId,
        patientId: session.patientId,
        encounterId: session.encounterId,
        chargeCode,
        description: `${session.dialysisType} Session (${session.machineCode})`,
        quantity: 1,
        unitPrice: serverFee,
        sourceModule: 'OPD',
        sourceReferenceId: session.id,
        createdById: userId,
      });
    }

    const updated = {
      ...session,
      status: 'COMPLETED',
      completedAt: new Date().toISOString(),
      postTreatmentVitals: postTreatmentVitals || null,
      actualDurationMin: actualDurationMin ?? session.prescribedDurationMin,
      ultrafiltrationMl: ultrafiltrationMl ?? null,
      complications: complications || null,
      billingResult,
    };

    await req.prismaTenant.systemSetting.update({ where: { id: setting.id }, data: { value: JSON.stringify(updated) } });
    await req.prismaTenant.auditLog.create({
      data: {
        tenantId,
        userId,
        action: 'DIALYSIS_SESSION_COMPLETED',
        entity: 'DialysisSession',
        entityId: session.id,
        after: updated,
      },
    });

    res.json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/dialysis/sessions/:id/interrupt
router.post('/sessions/:id/interrupt', requireAnyPermission(['dialysis.manage', 'opd.consultation.create']), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const { reason } = req.body;
    if (!reason || String(reason).trim().length < 3) {
      throw AppError.badRequest('Interruption reason / adverse event is required');
    }

    const key = `dialysis_sess_${req.params.id}`;
    const setting = await req.prismaTenant.systemSetting.findFirst({ where: { tenantId, key } });
    if (!setting) throw AppError.notFound('Dialysis session not found');

    const session = JSON.parse(setting.value);
    const updated = {
      ...session,
      status: 'INTERRUPTED',
      interruptedAt: new Date().toISOString(),
      complications: reason,
    };
    await req.prismaTenant.systemSetting.update({ where: { id: setting.id }, data: { value: JSON.stringify(updated) } });
    await req.prismaTenant.auditLog.create({
      data: {
        tenantId,
        userId,
        action: 'DIALYSIS_SESSION_INTERRUPTED',
        entity: 'DialysisSession',
        entityId: session.id,
        after: updated,
      },
    });
    res.json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
});

export default router;
