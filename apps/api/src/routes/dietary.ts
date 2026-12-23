import { Router } from 'express';
import { z } from 'zod';
import { authenticateToken, requireModule, requirePermission } from '../middleware/auth';
import { AppError } from '../utils/errors';
import { assertTenantOwnership } from '../utils/tenantOwnership';

const router = Router();

router.use(authenticateToken);
router.use(requireModule('dietary'));

const DEFAULT_DIET_TYPES = [
  { code: 'REGULAR', name: 'Regular Hospital Diet', description: 'Standard balanced nutritious diet without clinical restrictions.' },
  { code: 'DIABETIC', name: 'Diabetic / Low Glycemic', description: 'Controlled carbohydrate and sugar intake for glycemic management.' },
  { code: 'LOW_SODIUM', name: 'Low Sodium / Cardiac', description: 'Restricted salt intake (< 2g/day) for hypertension and heart failure.' },
  { code: 'RENAL', name: 'Renal Diet', description: 'Restricted protein, potassium, and phosphorus for kidney disease.' },
  { code: 'LIQUID', name: 'Clear / Full Liquid', description: 'Fluids and smooth liquids for post-op or GI recovery.' },
  { code: 'SOFT', name: 'Soft / Pureed', description: 'Easily masticated and digested foods for dysphagia or post-procedure.' },
  { code: 'NPO', name: 'NPO (Nil Per Os)', description: 'Strictly nothing by mouth in anticipation of surgery or procedure.' },
];

const CreateDietTypeSchema = z.object({
  code: z.string().min(1, 'Code is required'),
  name: z.string().min(1, 'Name is required'),
  description: z.string().optional(),
});

const CreateDietOrderSchema = z.object({
  patientId: z.string().min(1, 'Patient ID is required'),
  encounterId: z.string().min(1, 'Encounter ID is required'),
  dietTypeId: z.string().min(1, 'Diet Type ID is required'),
  doctorId: z.string().optional(),
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  restrictions: z.string().optional(),
});

// GET /api/v1/dietary/diet-types
router.get('/diet-types', requirePermission('dietary.orders.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    let types = await req.prismaTenant.dietType.findMany({
      where: { tenantId },
      orderBy: { name: 'asc' },
    });

    // Auto-seed defaults for this tenant if empty (DietType.code is globally unique, so suffix with tenant prefix if taken)
    if (types.length === 0) {
      const tenantSuffix = tenantId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase();
      for (const d of DEFAULT_DIET_TYPES) {
        const scopedCode = `${d.code}_${tenantSuffix}`;
        const existing = await req.prismaTenant.dietType.findFirst({
          where: { tenantId, OR: [{ code: d.code }, { code: scopedCode }] },
        });
        if (!existing) {
          await req.prismaTenant.dietType.create({
            data: {
              tenantId,
              code: scopedCode,
              name: d.name,
              description: d.description,
              isActive: true,
            },
          }).catch(() => null);
        }
      }
      types = await req.prismaTenant.dietType.findMany({
        where: { tenantId },
        orderBy: { name: 'asc' },
      });
    }

    res.json({ success: true, data: types });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/dietary/diet-types
router.post('/diet-types', requirePermission('dietary.orders.create'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const data = CreateDietTypeSchema.parse(req.body);

    const type = await req.prismaTenant.dietType.create({
      data: {
        tenantId,
        code: data.code.toUpperCase(),
        name: data.name,
        description: data.description,
        isActive: true,
      },
    });

    res.status(201).json({ success: true, data: type });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/dietary/orders
router.get('/orders', requirePermission('dietary.orders.read'), async (req, res, next) => {
  try {
    const { patientId, encounterId, status, dietTypeId } = req.query;
    const where: any = {};
    if (patientId) where.patientId = String(patientId);
    if (encounterId) where.encounterId = String(encounterId);
    if (status) where.status = String(status);
    if (dietTypeId) where.dietTypeId = String(dietTypeId);

    const orders = await req.prismaTenant.dietOrder.findMany({
      where,
      include: {
        patient: true,
        dietType: true,
        doctor: {
          include: { user: { select: { id: true, firstName: true, lastName: true } } },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    res.json({ success: true, data: orders });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/dietary/orders
router.post('/orders', requirePermission('dietary.orders.create'), async (req, res, next) => {
  try {
    const data = CreateDietOrderSchema.parse(req.body);
    await assertTenantOwnership(req.tenantId!, {
      patientId: data.patientId,
      encounterId: data.encounterId,
      doctorId: data.doctorId,
    });

    const activeAdmission = await req.prismaTenant.admission.findFirst({
      where: {
        tenantId: req.tenantId!,
        patientId: data.patientId,
        status: { in: ['ADMITTED', 'TRANSFERRED', 'DISCHARGE_PLANNED'] },
      },
      select: { id: true },
    });
    if (!activeAdmission) {
      throw AppError.badRequest(
        'Diet orders can only be placed for actively admitted inpatients.',
        'DIET_REQUIRES_ADMISSION'
      );
    }

    let doctorId = data.doctorId;
    if (!doctorId) {
      const doc = await req.prismaTenant.doctor.findFirst({
        where: { userId: req.user!.userId },
      });
      doctorId = doc?.id;
    }
    if (!doctorId) {
      // A ward nurse orders the diet on behalf of the patient's treating doctor for this stay
      const enc = await req.prismaTenant.encounter.findFirst({
        where: { id: data.encounterId, patientId: data.patientId },
        select: { doctorId: true },
      });
      doctorId = enc?.doctorId || undefined;
    }
    if (!doctorId) {
      throw AppError.badRequest('Doctor identity required for clinical diet order');
    }

    // Discontinue any prior ACTIVE diet order for this encounter
    await req.prismaTenant.dietOrder.updateMany({
      where: { encounterId: data.encounterId, status: 'ACTIVE' },
      data: { status: 'DISCONTINUED', endDate: new Date() },
    });

    const order = await req.prismaTenant.dietOrder.create({
      data: {
        patientId: data.patientId,
        encounterId: data.encounterId,
        dietTypeId: data.dietTypeId,
        doctorId,
        startDate: data.startDate ? new Date(data.startDate) : new Date(),
        endDate: data.endDate ? new Date(data.endDate) : null,
        restrictions: data.restrictions,
        status: 'ACTIVE',
      },
      include: {
        patient: true,
        dietType: true,
        doctor: {
          include: { user: { select: { id: true, firstName: true, lastName: true } } },
        },
      },
    });

    res.status(201).json({ success: true, data: order, message: 'Diet order placed successfully' });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/dietary/orders/:id/status
router.patch('/orders/:id/status', requirePermission('dietary.orders.update'), async (req, res, next) => {
  try {
    const { status } = req.body;
    if (!['ACTIVE', 'DISCONTINUED'].includes(status)) {
      throw AppError.badRequest('Status must be ACTIVE or DISCONTINUED');
    }

    const order = await req.prismaTenant.dietOrder.update({
      where: { id: req.params.id },
      data: {
        status,
        endDate: status === 'DISCONTINUED' ? new Date() : undefined,
      },
      include: {
        patient: true,
        dietType: true,
      },
    });

    res.json({ success: true, data: order });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/dietary/kitchen-worklist
router.get('/kitchen-worklist', requirePermission('dietary.orders.read'), async (req, res, next) => {
  try {
    // Find all active admissions with their bed info and active diet order
    const tenantId = req.tenantId!;
    const admissions = await req.prismaTenant.admission.findMany({
      where: { tenantId, status: { in: ['ADMITTED', 'TRANSFERRED', 'DISCHARGE_PLANNED'] } },
      include: {
        patient: true,
        bedAllocations: {
          where: { status: 'ACTIVE' },
          include: { bed: { include: { ward: true, room: true } } },
        },
        encounter: {
          include: {
            dietOrders: {
              where: { status: 'ACTIVE' },
              include: { dietType: true },
              orderBy: { createdAt: 'desc' },
              take: 1,
            },
          },
        },
      },
    });

    const patientIds = admissions.map((a: any) => a.patientId).filter(Boolean);
    const patientDietOrders =
      patientIds.length > 0
        ? await req.prismaTenant.dietOrder
            .findMany({
              where: {
                tenantId,
                status: 'ACTIVE',
                encounter: { patientId: { in: patientIds } },
              },
              include: {
                dietType: true,
                encounter: { select: { patientId: true } },
              },
              orderBy: { createdAt: 'desc' },
            })
            .catch(() => [])
        : [];
    const latestOrderByPatient = new Map<string, any>();
    for (const o of patientDietOrders as any[]) {
      const pid = o.encounter?.patientId;
      if (pid && !latestOrderByPatient.has(pid)) {
        latestOrderByPatient.set(pid, o);
      }
    }

    const worklist = admissions.map((adm: any) => {
      const activeOrder = adm.encounter?.dietOrders?.[0] || latestOrderByPatient.get(adm.patientId);
      const activeBed = adm.bedAllocations?.[0]?.bed;
      const dietCode = String(activeOrder?.dietType?.code || 'REGULAR');
      const dietName = activeOrder?.dietType?.name || 'Regular Hospital Diet (Default)';
      const isDefault = !activeOrder;
      return {
        admissionId: adm.id,
        admissionNumber: adm.admissionNumber,
        patientId: adm.patient.id,
        patientName: `${adm.patient.firstName} ${adm.patient.lastName}`,
        gender: adm.patient.gender,
        bedNumber: activeBed?.bedNumber || 'Unallocated',
        wardName: activeBed?.ward?.name || 'General',
        dietType: dietName,
        dietCode,
        isDefaultDiet: isDefault,
        isNpo: dietCode.toUpperCase().startsWith('NPO'),
        restrictions: activeOrder?.restrictions || 'None',
        orderedDate: activeOrder?.startDate || adm.admissionDate,
      };
    });

    // Summary counts by therapeutic diet (exclude regular/default hospital diet)
    const summary: Record<string, number> = {};
    for (const item of worklist) {
      if (
        item.isDefaultDiet ||
        item.dietCode.toUpperCase().startsWith('REGULAR') ||
        String(item.dietType).toLowerCase().includes('regular')
      ) {
        continue;
      }
      summary[item.dietType] = (summary[item.dietType] || 0) + 1;
    }

    res.json({
      success: true,
      data: {
        worklist,
        totalMeals: worklist.length,
        summary,
      },
    });
  } catch (error) {
    next(error);
  }
});

export default router;
