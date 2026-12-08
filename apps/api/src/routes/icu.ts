import { Router } from 'express';
import { z } from 'zod';
import { authenticateToken, requireModule, requireAnyPermission } from '../middleware/auth';
import { assertTenantOwnership } from '../utils/tenantOwnership';

const router = Router();

router.use(authenticateToken);
router.use(requireModule('icu'));

const CreateICUFlowsheetSchema = z.object({
  encounterId: z.string().min(1),
  vitalSigns: z
    .object({
      heartRate: z.number().optional(),
      bpSystolic: z.number().optional(),
      bpDiastolic: z.number().optional(),
      spo2: z.number().optional(),
      respRate: z.number().optional(),
      temperature: z.number().optional(),
      gcs: z.number().optional(),
      platelets: z.number().optional(),
      creatinine: z.number().optional(),
      bilirubin: z.number().optional(),
    })
    .optional(),
  ventilatorParams: z
    .object({
      mode: z.string().optional(),
      fio2: z.number().optional(),
      peep: z.number().optional(),
      peakPressure: z.number().optional(),
      tidalVolume: z.number().optional(),
    })
    .optional(),
  fluidBalance: z
    .object({
      enteralIntake: z.number().optional().default(0),
      ivIntake: z.number().optional().default(0),
      urineOutput: z.number().optional().default(0),
      drainOutput: z.number().optional().default(0),
    })
    .optional(),
  notes: z.string().optional(),
});

function computeSofaAndAlarms(
  vitals: z.infer<typeof CreateICUFlowsheetSchema>['vitalSigns'],
  vent: z.infer<typeof CreateICUFlowsheetSchema>['ventilatorParams']
) {
  const alarms: string[] = [];
  let sofa = 0;

  if (vitals) {
    if (vitals.spo2 !== undefined && vitals.spo2 < 90) {
      alarms.push(`CRITICAL HYPOXEMIA (SpO2 ${vitals.spo2}% < 90%)`);
      sofa += 2;
    }
    if (vitals.bpSystolic !== undefined && vitals.bpDiastolic !== undefined) {
      const map = (vitals.bpSystolic + 2 * vitals.bpDiastolic) / 3;
      if (map < 65) {
        alarms.push(`CRITICAL HYPOTENSION (MAP ${Math.round(map)} mmHg < 65)`);
        sofa += 2;
      } else if (map < 70) {
        sofa += 1;
      }
    }
    if (vitals.heartRate !== undefined && vitals.heartRate > 130) {
      alarms.push(`SEVERE TACHYCARDIA (HR ${vitals.heartRate} bpm > 130)`);
    }
    if (vitals.respRate !== undefined && vitals.respRate > 35) {
      alarms.push(`SEVERE TACHYPNEA (RR ${vitals.respRate}/min > 35)`);
    }
    if (vitals.gcs !== undefined) {
      if (vitals.gcs < 6) sofa += 4;
      else if (vitals.gcs <= 9) sofa += 3;
      else if (vitals.gcs <= 12) sofa += 2;
      else if (vitals.gcs <= 14) sofa += 1;
    }
    if (vitals.platelets !== undefined) {
      if (vitals.platelets < 20) sofa += 4;
      else if (vitals.platelets < 50) sofa += 3;
      else if (vitals.platelets < 100) sofa += 2;
      else if (vitals.platelets < 150) sofa += 1;
    }
    if (vitals.creatinine !== undefined) {
      if (vitals.creatinine >= 5.0) sofa += 4;
      else if (vitals.creatinine >= 3.5) sofa += 3;
      else if (vitals.creatinine >= 2.0) sofa += 2;
      else if (vitals.creatinine >= 1.2) sofa += 1;
    }
    if (vitals.bilirubin !== undefined) {
      if (vitals.bilirubin >= 12.0) sofa += 4;
      else if (vitals.bilirubin >= 6.0) sofa += 3;
      else if (vitals.bilirubin >= 2.0) sofa += 2;
      else if (vitals.bilirubin >= 1.2) sofa += 1;
    }
  }

  if (vent) {
    if (vent.peakPressure !== undefined && vent.peakPressure > 35) {
      alarms.push(`HIGH AIRWAY PRESSURE (${vent.peakPressure} cmH2O > 35)`);
    }
    if (vent.fio2 !== undefined && vent.fio2 > 0.8) {
      alarms.push(`HIGH FIO2 REQUIREMENT (${Math.round(vent.fio2 * 100)}% > 80%)`);
      sofa += 1;
    }
  }

  const riskCategory = sofa >= 12 ? 'CRITICAL' : sofa >= 8 ? 'HIGH' : sofa >= 4 ? 'MODERATE' : 'LOW';
  return { sofaScore: { score: sofa, riskCategory }, criticalAlarms: alarms };
}

// GET /api/v1/icu/flowsheets
router.get(
  '/flowsheets',
  requireAnyPermission(['icu.read', 'ipd.read', 'clinical.read']),
  async (req, res, next) => {
    try {
      const encounterId = req.query.encounterId as string | undefined;
      if (encounterId) {
        await assertTenantOwnership(req.tenantId!, { encounterId });
      }

      const flowsheets = await req.prismaTenant.iCUFlowsheet.findMany({
        where: encounterId ? { encounterId } : undefined,
        orderBy: { recordTime: 'desc' },
        take: 100,
      });

      res.json({ success: true, data: flowsheets });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/v1/icu/flowsheets
router.post(
  '/flowsheets',
  requireAnyPermission(['icu.create', 'ipd.create', 'ipd.nursing.create', 'clinical.create']),
  async (req, res, next) => {
    try {
      const data = CreateICUFlowsheetSchema.parse(req.body);
      await assertTenantOwnership(req.tenantId!, { encounterId: data.encounterId });

      const { sofaScore, criticalAlarms } = computeSofaAndAlarms(
        data.vitalSigns,
        data.ventilatorParams
      );

      const fb = data.fluidBalance || {
        enteralIntake: 0,
        ivIntake: 0,
        urineOutput: 0,
        drainOutput: 0,
      };
      const totalIntake = (fb.enteralIntake || 0) + (fb.ivIntake || 0);
      const totalOutput = (fb.urineOutput || 0) + (fb.drainOutput || 0);
      const computedFluidBalance = {
        ...fb,
        totalIntake,
        totalOutput,
        netBalance: totalIntake - totalOutput,
      };

      const flowsheet = await req.prismaTenant.iCUFlowsheet.create({
        data: {
          encounterId: data.encounterId,
          recordedById: req.user!.userId,
          vitalSigns: data.vitalSigns as any,
          ventilatorParams: data.ventilatorParams as any,
          fluidBalance: computedFluidBalance as any,
          notes: data.notes,
        },
      });

      res.status(201).json({
        success: true,
        data: {
          ...flowsheet,
          sofaScore,
          criticalAlarms,
          fluidBalance: computedFluidBalance,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
