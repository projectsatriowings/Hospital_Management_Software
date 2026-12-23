import { Router } from 'express';
import { z } from 'zod';
import { authenticateToken, requireModule, requireAnyPermission, requireDoctorArea } from '../middleware/auth';
import { assertTenantOwnership } from '../utils/tenantOwnership';
import { calculateNews2 } from './ipd';

const router = Router();

router.use(authenticateToken);
router.use(requireModule('icu'));
router.use(requireDoctorArea('ICU'));

export const CreateICUFlowsheetSchema = z.object({
  encounterId: z.string().min(1),
  vitalSigns: z
    .object({
      heartRate: z.number().min(20).max(300).optional(),
      bpSystolic: z.number().min(40).max(300).optional(),
      bpDiastolic: z.number().min(20).max(200).optional(),
      spo2: z.number().min(40).max(100).optional(),
      respRate: z.number().min(4).max(80).optional(),
      temperature: z.number().min(25).max(45).optional(),
      gcs: z.number().int().min(3).max(15).optional(),
      platelets: z.number().min(0).max(2000).optional(),
      creatinine: z.number().min(0).max(30).optional(),
      bilirubin: z.number().min(0).max(50).optional(),
    })
    .refine(
      (v) =>
        v.bpSystolic === undefined ||
        v.bpDiastolic === undefined ||
        v.bpSystolic > v.bpDiastolic,
      { message: 'Systolic blood pressure must be greater than diastolic blood pressure' }
    )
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

export interface PreliminaryAcuityIndicator {
  score: number;
  riskCategory: 'LOW' | 'MODERATE' | 'HIGH' | 'CRITICAL';
  isValidatedSofa: false;
  assessedDomains: string[];
  missingDomains: string[];
  disclaimer: string;
}

/**
 * Computes a preliminary physiological acuity indicator and bedside threshold alarms.
 * NOTE: This is NOT a clinically validated SOFA score (lacks PaO2/FiO2, vasopressor
 * dosing, and 24-hour urine output) and must not be used for automated treatment decisions.
 */
export function computePreliminaryAcuityIndicator(
  vitals?: z.infer<typeof CreateICUFlowsheetSchema>['vitalSigns'],
  vent?: z.infer<typeof CreateICUFlowsheetSchema>['ventilatorParams']
): {
  preliminaryAcuityIndicator: PreliminaryAcuityIndicator;
  criticalAlarms: string[];
} {
  const alarms: string[] = [];
  let score = 0;
  const assessedDomains: string[] = [];
  const missingDomains: string[] = [];

  // 1. Respiration proxy (SpO2 / FiO2)
  if (vitals?.spo2 !== undefined || vent?.fio2 !== undefined) {
    assessedDomains.push('respirationProxy');
    if (vitals?.spo2 !== undefined && vitals.spo2 < 90) {
      alarms.push(`CRITICAL HYPOXEMIA (SpO2 ${vitals.spo2}% < 90%)`);
      score += 2;
    }
    if (vent?.fio2 !== undefined && vent.fio2 > 0.8) {
      alarms.push(`HIGH FIO2 REQUIREMENT (${Math.round(vent.fio2 * 100)}% > 80%)`);
      score += 1;
    }
  } else {
    missingDomains.push('respirationProxy');
  }

  // 2. Cardiovascular proxy (MAP)
  if (vitals?.bpSystolic !== undefined && vitals?.bpDiastolic !== undefined) {
    assessedDomains.push('cardiovascularProxy');
    const map = (vitals.bpSystolic + 2 * vitals.bpDiastolic) / 3;
    if (map < 65) {
      alarms.push(`CRITICAL HYPOTENSION (MAP ${Math.round(map)} mmHg < 65)`);
      score += 2;
    } else if (map < 70) {
      score += 1;
    }
  } else {
    missingDomains.push('cardiovascularProxy');
  }

  // Bedside rate/pressure alarms (do not add to organ-dysfunction score)
  if (vitals?.heartRate !== undefined && vitals.heartRate > 130) {
    alarms.push(`SEVERE TACHYCARDIA (HR ${vitals.heartRate} bpm > 130)`);
  }
  if (vitals?.respRate !== undefined && vitals.respRate > 35) {
    alarms.push(`SEVERE TACHYPNEA (RR ${vitals.respRate}/min > 35)`);
  }
  if (vent?.peakPressure !== undefined && vent.peakPressure > 35) {
    alarms.push(`HIGH AIRWAY PRESSURE (${vent.peakPressure} cmH2O > 35)`);
  }

  // 3. Neurological (GCS)
  if (vitals?.gcs !== undefined) {
    assessedDomains.push('neurological');
    if (vitals.gcs < 6) score += 4;
    else if (vitals.gcs <= 9) score += 3;
    else if (vitals.gcs <= 12) score += 2;
    else if (vitals.gcs <= 14) score += 1;
  } else {
    missingDomains.push('neurological');
  }

  // 4. Coagulation (Platelets)
  if (vitals?.platelets !== undefined) {
    assessedDomains.push('coagulation');
    if (vitals.platelets < 20) score += 4;
    else if (vitals.platelets < 50) score += 3;
    else if (vitals.platelets < 100) score += 2;
    else if (vitals.platelets < 150) score += 1;
  } else {
    missingDomains.push('coagulation');
  }

  // 5. Renal (Creatinine)
  if (vitals?.creatinine !== undefined) {
    assessedDomains.push('renal');
    if (vitals.creatinine >= 5.0) score += 4;
    else if (vitals.creatinine >= 3.5) score += 3;
    else if (vitals.creatinine >= 2.0) score += 2;
    else if (vitals.creatinine >= 1.2) score += 1;
  } else {
    missingDomains.push('renal');
  }

  // 6. Hepatic (Bilirubin)
  if (vitals?.bilirubin !== undefined) {
    assessedDomains.push('hepatic');
    if (vitals.bilirubin >= 12.0) score += 4;
    else if (vitals.bilirubin >= 6.0) score += 3;
    else if (vitals.bilirubin >= 2.0) score += 2;
    else if (vitals.bilirubin >= 1.2) score += 1;
  } else {
    missingDomains.push('hepatic');
  }

  const organCategory: PreliminaryAcuityIndicator['riskCategory'] =
    score >= 12 ? 'CRITICAL' : score >= 8 ? 'HIGH' : score >= 4 ? 'MODERATE' : 'LOW';

  // Bedside observations (HR, BP, SpO2, RR, temperature, GCS) alone can never reach the organ
  // score's upper bands, so the standard NEWS2 early-warning score is weighed in as well:
  // 10+ critical, 7-9 high, 5-6 (or any single parameter in the red) moderate.
  const news2 = calculateNews2({
    respRate: vitals?.respRate,
    spo2: vitals?.spo2,
    onOxygen: vent?.fio2 !== undefined ? vent.fio2 > 0.21 : undefined,
    bpSystolic: vitals?.bpSystolic,
    pulse: vitals?.heartRate,
    temperature: vitals?.temperature,
    consciousness: vitals?.gcs !== undefined ? (vitals.gcs >= 15 ? 'ALERT' : 'NOT_ALERT') : undefined,
  });
  const anyRed = Object.values(news2.components).some((c) => c === 3);
  const news2Category: PreliminaryAcuityIndicator['riskCategory'] =
    news2.score >= 10 ? 'CRITICAL' : news2.score >= 7 ? 'HIGH' : news2.score >= 5 || anyRed ? 'MODERATE' : 'LOW';
  const order = ['LOW', 'MODERATE', 'HIGH', 'CRITICAL'] as const;
  const riskCategory = order[Math.max(order.indexOf(organCategory), order.indexOf(news2Category))];
  if (news2Category === 'CRITICAL' || news2Category === 'HIGH') {
    alarms.push(`NEWS2 ${news2Category} RISK (Score ${news2.score})`);
  }

  return {
    preliminaryAcuityIndicator: {
      score,
      riskCategory,
      isValidatedSofa: false,
      assessedDomains,
      missingDomains,
      disclaimer:
        'Preliminary acuity indicator only — NOT a validated SOFA score (lacks PaO2/FiO2, vasopressor dosing, and urine output). Do not use for standalone clinical treatment decisions.',
    },
    criticalAlarms: alarms,
  };
}

// GET /api/v1/icu/flowsheets
router.get(
  '/flowsheets',
  requireAnyPermission(['icu.read', 'ipd.read', 'ipd.admissions.read', 'clinical.read']),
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

      const encIds = Array.from(new Set(flowsheets.map((f: any) => f.encounterId).filter(Boolean))) as string[];
      const encounters =
        encIds.length > 0
          ? await req.prismaTenant.encounter
              .findMany({
                where: { id: { in: encIds } },
                select: {
                  id: true,
                  patient: { select: { firstName: true, lastName: true, mrn: true } },
                },
              })
              .catch(() => [])
          : [];
      const encPatientMap = new Map<string, string>(
        encounters.map((e: any) => [
          e.id,
          e.patient
            ? `${[e.patient.firstName, e.patient.lastName].filter(Boolean).join(' ')}${e.patient.mrn ? ` (${e.patient.mrn})` : ''}`
            : 'Admitted Patient',
        ])
      );

      // Acuity and alarms are stored inside vitalSigns; surface them for the ICU board.
      const data = flowsheets.map((f: any) => {
        const vs = (f.vitalSigns || {}) as any;
        return {
          ...f,
          patientLabel: encPatientMap.get(f.encounterId) || 'Admitted Patient',
          preliminaryAcuityIndicator: vs.preliminaryAcuityIndicator?.riskCategory || 'LOW',
          acuityScore: vs.preliminaryAcuityIndicator?.score ?? null,
          criticalAlarms: Array.isArray(vs.criticalAlarms) ? vs.criticalAlarms : [],
        };
      });
      res.json({ success: true, data });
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

      const { preliminaryAcuityIndicator, criticalAlarms } = computePreliminaryAcuityIndicator(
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
          vitalSigns: {
            ...(data.vitalSigns || {}),
            preliminaryAcuityIndicator,
            criticalAlarms,
          } as any,
          ventilatorParams: data.ventilatorParams as any,
          fluidBalance: computedFluidBalance as any,
          notes: data.notes,
        },
      });

      await req.prismaTenant.auditLog.create({
        data: {
          tenantId: req.tenantId!,
          userId: req.user!.userId,
          action: 'ICU_FLOWSHEET_RECORDED',
          entity: 'ICUFlowsheet',
          entityId: flowsheet.id,
          after: {
            encounterId: data.encounterId,
            preliminaryAcuityIndicator,
            criticalAlarms,
          },
        },
      });

      res.status(201).json({
        success: true,
        data: {
          ...flowsheet,
          preliminaryAcuityIndicator,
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
