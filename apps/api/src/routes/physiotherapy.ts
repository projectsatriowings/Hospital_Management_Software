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

const CreatePhysioPlanSchema = z.object({
  patientId: z.string().min(1),
  encounterId: z.string().optional(),
  therapistName: z.string().optional(),
  diagnosis: z.string().min(2),
  goals: z.string().min(2),
  plannedSessions: z.number().int().positive().default(6),
  initialAssessment: z.string().optional(),
});

// GET /api/v1/physiotherapy/plans
router.get('/plans', requireAnyPermission(['physiotherapy.read', 'opd.consultation.read']), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { patientId } = req.query;
    const settings = await req.prismaTenant.systemSetting.findMany({
      where: { tenantId, key: { startsWith: 'physio_plan_' } },
      orderBy: { updatedAt: 'desc' },
    });
    let plans = settings
      .map((s: any) => {
        try {
          return JSON.parse(s.value);
        } catch {
          return null;
        }
      })
      .filter(Boolean);

    if (req.hospitalId) {
      plans = plans.filter((p: any) => !p.hospitalId || p.hospitalId === req.hospitalId);
    }
    if (patientId && patientId !== 'undefined') {
      plans = plans.filter((p: any) => p.patientId === String(patientId));
    }
    res.json({ success: true, data: plans });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/physiotherapy/plans
router.post('/plans', requireAnyPermission(['physiotherapy.manage', 'opd.consultation.create']), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const body = CreatePhysioPlanSchema.parse(req.body);

    await assertTenantOwnership(tenantId, {
      patientId: body.patientId,
      encounterId: body.encounterId,
    });

    const id = `PHY-${Date.now()}-${crypto.randomInt(100, 1000)}`;
    const plan = {
      id,
      hospitalId: req.hospitalId || null,
      ...body,
      status: 'ACTIVE',
      sessions: [],
      createdById: userId,
      createdAt: new Date().toISOString(),
    };

    await req.prismaTenant.systemSetting.create({
      data: { tenantId, key: `physio_plan_${id}`, value: JSON.stringify(plan) },
    });
    await req.prismaTenant.auditLog.create({
      data: {
        tenantId,
        userId,
        action: 'PHYSIO_PLAN_CREATED',
        entity: 'PhysiotherapyPlan',
        entityId: id,
        after: plan,
      },
    });
    res.status(201).json({ success: true, data: plan });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/physiotherapy/plans/:id/sessions
router.post('/plans/:id/sessions', requireAnyPermission(['physiotherapy.manage', 'opd.consultation.create']), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const { interventions, progressNotes, functionalScore } = req.body;
    if (!interventions) throw AppError.badRequest('interventions are required');

    const key = `physio_plan_${req.params.id}`;
    const setting = await req.prismaTenant.systemSetting.findFirst({ where: { tenantId, key } });
    if (!setting) throw AppError.notFound('Physiotherapy plan not found');

    const plan = JSON.parse(setting.value);
    if (plan.status === 'DISCHARGED') {
      throw AppError.badRequest('Cannot log session on a discharged physiotherapy plan', 'PLAN_DISCHARGED');
    }

    const master = await req.prismaTenant.chargeMaster.findFirst({
      where: { code: 'PHYSIO-SESS', isActive: true },
    });
    const serverFee = master ? Number(master.basePrice) : 600;

    const sessionId = `PHYS-${Date.now()}-${crypto.randomInt(100, 1000)}`;
    let billingResult: any = null;
    if (req.hospitalId && req.branchId) {
      billingResult = await chargeCaptureService.postCharge({
        tenantId,
        hospitalId: req.hospitalId,
        branchId: req.branchId,
        patientId: plan.patientId,
        encounterId: plan.encounterId,
        chargeCode: 'PHYSIO-SESS',
        description: `Physiotherapy Session (${plan.diagnosis})`,
        quantity: 1,
        unitPrice: serverFee,
        sourceModule: 'OPD',
        sourceReferenceId: sessionId,
        createdById: userId,
      });
    }

    const sessionEntry = {
      id: sessionId,
      interventions,
      progressNotes: progressNotes || null,
      functionalScore: functionalScore ?? null,
      recordedById: userId,
      recordedAt: new Date().toISOString(),
      billingResult,
    };

    const updated = {
      ...plan,
      sessions: [...(plan.sessions || []), sessionEntry],
    };

    await req.prismaTenant.systemSetting.update({ where: { id: setting.id }, data: { value: JSON.stringify(updated) } });
    res.status(201).json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/physiotherapy/plans/:id/discharge
router.post('/plans/:id/discharge', requireAnyPermission(['physiotherapy.manage', 'opd.consultation.create']), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const { dischargeSummary } = req.body;

    const key = `physio_plan_${req.params.id}`;
    const setting = await req.prismaTenant.systemSetting.findFirst({ where: { tenantId, key } });
    if (!setting) throw AppError.notFound('Physiotherapy plan not found');

    const plan = JSON.parse(setting.value);
    const updated = {
      ...plan,
      status: 'DISCHARGED',
      dischargeSummary: dischargeSummary || 'Completed rehabilitation goals',
      dischargedAt: new Date().toISOString(),
      dischargedById: userId,
    };

    await req.prismaTenant.systemSetting.update({ where: { id: setting.id }, data: { value: JSON.stringify(updated) } });
    await req.prismaTenant.auditLog.create({
      data: {
        tenantId,
        userId,
        action: 'PHYSIO_PLAN_DISCHARGED',
        entity: 'PhysiotherapyPlan',
        entityId: plan.id,
        after: updated,
      },
    });
    res.json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
});

export default router;
