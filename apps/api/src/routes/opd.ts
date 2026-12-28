import crypto from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import { authenticateToken, requireModule, requirePermission, requireAnyPermission } from '../middleware/auth';
import { entitlementService } from '../services/entitlementService';
import { AppError } from '../utils/errors';
import { parseDictatedPrescription, dictateWithVoiceRx, isVoiceAiConfigured, getVoiceAIProvider, VoiceRxResult } from '../services/voicePrescriptionService';
import { assertTenantOwnership } from '../utils/tenantOwnership';
import { chargeCaptureService } from '../services/chargeCaptureService';
import {
  findOrderIdempotencyReplay,
  recordOrderIdempotencyKey,
  assertRepeatAllowedOrReject,
} from '../utils/orderDeduplication';
import { defaultEventBus } from '@enterprise-hms/modules';
import { calculateNews2, formatBloodGroup, findAllergyConflicts } from '@enterprise-hms/types';
import { triggerNews2EscalationAlert, resolveNormalizedNews2Alerts } from '../services/news2AlertService';
import { invalidateAnalyticsCache } from '../services/analyticsService';
import { invalidateTenantCache } from '../utils/tenantCache';
import {
  OPEN_ADMISSION_STATUSES,
  claimSourceEncounter,
  lockForTransaction,
  withAdmissionNumber,
} from '../services/admissionService';
import multer from 'multer';

const router = Router();

async function assertOpenEncounter(req: any, encounterId: string) {
  const enc = await req.prismaTenant.encounter.findFirst({ where: { id: encounterId } });
  if (!enc) throw AppError.notFound('Encounter not found');
  if (enc.status === 'COMPLETED' || enc.status === 'CANCELLED') {
    throw AppError.badRequest(
      `Encounter is already ${enc.status} and cannot be modified`,
      'ENCOUNTER_CLOSED'
    );
  }
  return enc;
}

const StartEncounterSchema = z.object({
  patientId: z.string().min(1),
  doctorId: z.string().optional(),
  branchId: z.string().optional(),
  departmentId: z.string().optional(),
  hospitalId: z.string().optional(),
  appointmentId: z.string().optional(),
  triageOnly: z.boolean().optional(),
  type: z
    .enum(['OPD', 'FOLLOW_UP', 'EMERGENCY', 'CONSULTATION', 'IPD'])
    .default('OPD')
    .transform((val) => (val === 'CONSULTATION' ? 'OPD' : val)),
});

const RecordVitalsSchema = z
  .object({
    temperature: z.number().min(25).max(45).optional(), // °C physiological range (rejects °F like 98.6)
    pulse: z.number().int().min(20).max(300).optional(), // bpm
    respiratoryRate: z.number().int().min(4).max(80).optional(), // breaths/min
    bpSystolic: z.number().int().min(40).max(300).optional(), // mmHg
    bpDiastolic: z.number().int().min(20).max(200).optional(), // mmHg
    spo2: z.number().min(50).max(100).optional(), // %
    height: z.number().min(20).max(260).optional(), // cm
    weight: z.number().min(0.5).max(500).optional(), // kg
    onOxygen: z.boolean().optional(),
    spo2Scale: z.enum(['SCALE_1', 'SCALE_2']).optional(),
    consciousness: z
      .preprocess(
        (val) => (val === 'CVPU' ? 'CONFUSION' : val),
        z.enum(['ALERT', 'CONFUSION', 'VOICE', 'PAIN', 'UNRESPONSIVE'])
      )
      .optional(),
  })
  .refine(
    (data) => {
      if (data.bpSystolic !== undefined && data.bpDiastolic !== undefined) {
        return data.bpSystolic > data.bpDiastolic;
      }
      return true;
    },
    { message: 'Systolic blood pressure must be greater than diastolic blood pressure' }
  )
  .refine(
    (data) => {
      // Reject completely blank submissions so blank stays blank and is never saved as an empty record
      return Object.values(data).some((v) => v !== undefined && v !== null);
    },
    { message: 'At least one vital sign measurement must be provided' }
  );

const RecordSoapSchema = z
  .object({
    chiefComplaint: z.string().optional(),
    historyOfPresent: z.string().optional(),
    pastMedical: z.string().optional(),
    pastSurgical: z.string().optional(),
    examinationFindings: z.string().optional(),
    examinationSystem: z.string().default('GENERAL'),
    assessmentPlan: z.string().optional(),
    subjective: z.string().optional(),
    hpi: z.string().optional(),
    pastHistory: z.string().optional(),
    objective: z.string().optional(),
    assessment: z.string().optional(),
    plan: z.string().optional(),
  })
  .transform((val) => ({
    ...val,
    chiefComplaint: val.chiefComplaint ?? val.subjective,
    historyOfPresent:
      val.historyOfPresent ?? val.hpi ?? (val.chiefComplaint === undefined ? val.subjective : undefined),
    pastMedical: val.pastMedical ?? val.pastHistory,
    examinationFindings: val.examinationFindings ?? val.objective,
    assessmentPlan:
      val.assessmentPlan ||
      (val.assessment && val.plan ? `${val.assessment} | ${val.plan}` : val.assessment || val.plan),
  }));

function normalizeClinicalHistory(raw: any) {
  return Array.isArray(raw) ? raw[0] || null : raw || null;
}

const AddDiagnosisSchema = z.object({
  diagnosisCode: z.string().optional(), // ICD-10 code (e.g. J06.9, I10)
  description: z.string().min(1, 'Diagnosis description is required'),
  type: z.enum(['PRIMARY', 'SECONDARY', 'PROVISIONAL']).default('PRIMARY'),
  notes: z.string().optional(),
});

function calculatePrescriptionQuantity(
  frequency?: string,
  duration?: string,
  durationDays?: number,
  dosage?: string
): number | null {
  const f = String(frequency || '').trim().toUpperCase();
  // Bottles, tubes and injections are not counted per dose, and these timings are not daily
  if (/\b(ML|DROPS?|PUFFS?|UNITS?|LAYER)\b|\d(ML|IU)\b/i.test(String(dosage || ''))) return null;
  if (/WEEK|ALTERNATE|SOS|WHEN NEEDED/.test(f)) return null;
  let perDay = 0;
  const pattern = f.match(/^\d+(?:\s*-\s*\d+){2,3}(?=$|\s*\()/);
  if (pattern) {
    perDay = pattern[0].split('-').reduce((sum, part) => sum + (parseInt(part.trim(), 10) || 0), 0);
  } else if (/\b(QID|FOUR TIMES|4 TIMES)\b/.test(f)) {
    perDay = 4;
  } else if (/\b(TID|TDS|THRICE|3 TIMES)\b/.test(f)) {
    perDay = 3;
  } else if (/\b(BD|BID|TWICE|2 TIMES)\b/.test(f)) {
    perDay = 2;
  } else if (/\b(OD|QD|ONCE|DAILY|HS|QHS|STAT)\b/.test(f)) {
    perDay = 1;
  } else {
    const qhMatch = f.match(/^Q(\d+)H$/);
    if (qhMatch) {
      const h = parseInt(qhMatch[1], 10);
      if (h > 0 && h <= 24) perDay = Math.max(1, Math.round(24 / h));
    }
  }

  let days = durationDays && durationDays > 0 ? durationDays : 0;
  if (!days && duration) {
    const d = String(duration).trim().toLowerCase();
    const numMatch = d.match(/(\d+)/);
    const n = numMatch ? parseInt(numMatch[1], 10) : 0;
    if (n > 0) {
      if (/\bweek|wk/.test(d)) days = n * 7;
      else if (/\bmonth|mo/.test(d)) days = n * 30;
      else days = n;
    }
  }

  if (perDay > 0 && days > 0) {
    return Math.min(1000, Math.max(1, perDay * days));
  }
  return null;
}

const PrescriptionItemSchema = z
  .object({
    productId: z.string().optional(),
    medicationId: z.string().optional(),
    medicationName: z.string().trim().optional(),
    medicineName: z.string().trim().optional(),
    name: z.string().trim().optional(),
    genericName: z.string().trim().max(300).optional(), // only for the allergy check, not saved
    strength: z.string().trim().optional(),
    dosage: z.string().trim().min(1, 'Dosage is required'),
    route: z.string().trim().optional(),
    frequency: z.string().trim().min(1, 'Frequency is required'),
    duration: z.string().trim().optional(),
    durationDays: z.number().int().positive().optional(),
    quantity: z.number().int().positive().optional(),
    instructions: z.string().trim().optional(),
    timing: z.enum(['BEFORE_FOOD', 'AFTER_FOOD', 'WITH_FOOD']).optional(),
  })
  .transform((val) => ({
    ...val,
    medicationName: val.medicationName || val.medicineName || val.name || '',
    duration: val.duration || (val.durationDays ? `${val.durationDays} days` : ''),
  }))
  .refine((val) => val.medicationName.length >= 2, {
    message: 'Medication name is required (at least 2 characters)',
    path: ['medicationName'],
  })
  .refine((val) => val.duration.length >= 1, {
    message: 'Duration is required',
    path: ['duration'],
  });

const CreatePrescriptionSchema = z.object({
  notes: z.string().optional(),
  overrideAllergyAlerts: z.boolean().default(false),
  overrideDuplicateAlerts: z.boolean().default(false),
  overrideRationale: z.string().trim().optional(),
  items: z.array(PrescriptionItemSchema).min(1, 'At least one medication is required'),
});

const CreateInvestigationSchema = z.object({
  idempotencyKey: z.string().min(1).max(128).optional(),
  allowRepeat: z.boolean().optional(),
  repeatReason: z.string().max(300).optional(),
  priority: z.enum(['ROUTINE', 'URGENT', 'STAT']).default('ROUTINE'),
  notes: z.string().optional(),
  items: z
    .array(
      z.object({
        testName: z.string().min(1),
        testCode: z.string().optional(),
        category: z.enum(['LABORATORY', 'RADIOLOGY']).default('LABORATORY'),
      })
    )
    .min(1),
});

const CreateReferralSchema = z.object({
  referralType: z.enum(['INTERNAL', 'EXTERNAL']).default('INTERNAL'),
  toDepartmentId: z.string().optional(),
  toDoctorId: z.string().optional(),
  toExternalFacility: z.string().optional(),
  reason: z.string().min(1),
  notes: z.string().optional(),
});

const CreateCertificateSchema = z
  .object({
    certificateType: z.string().optional(),
    type: z.string().optional(),
    diagnosisSummary: z.string().optional(),
    diagnosis: z.string().optional(),
    restDaysRecommended: z.number().int().optional(),
    startDate: z.string().optional(),
    endDate: z.string().optional(),
    remarks: z.string().optional(),
  })
  .transform((val) => {
    const certType = val.type || val.certificateType || 'MEDICAL_LEAVE';
    const diag = val.diagnosis || val.diagnosisSummary || 'Clinical Consultation';
    return {
      ...val,
      certificateType: certType,
      type: certType,
      diagnosisSummary: diag,
    };
  });

// All routes require authentication and opd module entitlement
router.use(authenticateToken);
router.use(requireModule('opd'));

// GET /api/v1/opd/medicines?q= (medicine search for the prescription pad, with this hospital's pharmacy stock)
router.get('/medicines', requirePermission('opd.prescriptions.create'), async (req, res, next) => {
  try {
    const q = String(req.query.q || '').trim().slice(0, 80);
    const contains = { contains: q, mode: 'insensitive' as const };
    const products = await req.prismaTenant.product.findMany({
      where: {
        tenantId: req.tenantId!,
        isActive: true,
        ...(q ? { OR: [{ name: contains }, { generic: { is: { name: contains } } }] } : {}),
      },
      select: {
        id: true,
        name: true,
        dosageForm: true,
        strength: true,
        category: { select: { name: true } },
        generic: { select: { name: true } },
        batches: {
          where: {
            availableQty: { gt: 0 },
            expiryDate: { gt: new Date() },
            status: 'ACTIVE',
            location: {
              is: { type: 'PHARMACY', isActive: true, ...(req.hospitalId ? { hospitalId: req.hospitalId } : {}) },
            },
          },
          select: { availableQty: true },
        },
      },
      orderBy: { name: 'asc' },
      take: 200,
    });

    const lower = q.toLowerCase();
    const scopedSuffix = `-${req.tenantId!.slice(0, 6)}`; // starter lists store generics as "Paracetamol-1a2b3c"
    const medicines = products
      // Gloves, syringes and other stores items are not prescribed
      .filter(
        (p: any) =>
          p.dosageForm || p.generic || !/suppl|consumable|surgical|equipment|stationery|linen/i.test(p.category?.name || '')
      )
      .map((p: any) => {
        const generic = String(p.generic?.name || '');
        return {
          id: p.id,
          name: p.name,
          genericName: (generic.endsWith(scopedSuffix) ? generic.slice(0, -scopedSuffix.length) : generic) || null,
          strength: p.strength,
          dosageForm: p.dosageForm,
          stock: p.batches.reduce((sum: number, b: any) => sum + b.availableQty, 0),
        };
      });
    const rank = (m: any) => (m.name.toLowerCase().startsWith(lower) ? 0 : 1);
    medicines.sort((a: any, b: any) => Number(b.stock > 0) - Number(a.stock > 0) || rank(a) - rank(b));
    res.json({ success: true, data: medicines.slice(0, 30) });
  } catch (error) {
    next(error);
  }
});

// ==========================================
// ENCOUNTERS
// ==========================================

// GET /api/v1/opd/encounters
router.get('/encounters', requirePermission('opd.consultation.read'), async (req, res, next) => {
  try {
    const { patientId, doctorId, branchId, status, date } = req.query as Record<string, string>;
    const where: any = {};

    if (patientId) where.patientId = patientId;
    if (doctorId) where.doctorId = doctorId;
    if (branchId) where.branchId = branchId;
    if (status) where.status = status;

    if (date) {
      const targetDate = new Date(date);
      const startOfDay = new Date(targetDate);
      startOfDay.setUTCHours(0, 0, 0, 0);
      const endOfDay = new Date(targetDate);
      endOfDay.setUTCHours(23, 59, 59, 999);
      where.startTime = { gte: startOfDay, lte: endOfDay };
    }

    const encounters = await req.prismaTenant.encounter.findMany({
      where,
      include: {
        patient: true,
        doctor: { include: { user: true } },
        department: true,
        branch: true,
        diagnoses: true,
        vitals: { orderBy: { recordedAt: 'desc' }, take: 1 },
      },
      orderBy: { startTime: 'desc' },
      take: 100,
    });

    res.json({
      success: true,
      data: encounters,
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/opd/encounters (Start Consultation Encounter)
router.post('/encounters', requireAnyPermission(['opd.consultation.create', 'opd.vitals.create']), async (req, res, next) => {
  try {
    const validatedData = StartEncounterSchema.parse(req.body);

    await assertTenantOwnership(req.tenantId!, {
      patientId: validatedData.patientId,
      doctorId: validatedData.doctorId,
      branchId: validatedData.branchId,
      departmentId: validatedData.departmentId,
      appointmentId: validatedData.appointmentId,
    });

    const hospitalScope: any = req.hospitalId
      ? { branch: { hospitalId: req.hospitalId } }
      : { branch: { hospital: { tenantId: req.tenantId } } };

    // Validate doctorId explicitly (must belong to the caller's hospital)
    let doctorExists = validatedData.doctorId
      ? await req.prismaTenant.doctor.findFirst({
          where: { id: validatedData.doctorId, ...hospitalScope },
          include: { branch: { select: { hospitalId: true } } },
        })
      : await req.prismaTenant.doctor.findFirst({
          where: { isActive: true, ...hospitalScope },
          include: { branch: { select: { hospitalId: true } } },
        });

    if (!doctorExists) {
      throw AppError.forbidden(
        'Doctor not found in your hospital or organization.',
        'CROSS_TENANT_REFERENCE'
      );
    }

    const actualDoctorId = doctorExists.id;

    // Validate branchId explicitly (must belong to the caller's hospital)
    let actualBranchId = validatedData.branchId || req.branchId || doctorExists.branchId;
    if (actualBranchId) {
      await assertTenantOwnership(req.tenantId!, {
        branchId: actualBranchId,
        hospitalId: req.hospitalId,
      });
    }
    if (!actualBranchId) {
      const fallbackBranch = await req.prismaTenant.branch.findFirst({
        where: req.hospitalId
          ? { hospitalId: req.hospitalId }
          : { hospital: { tenantId: req.tenantId } },
      });
      if (fallbackBranch) actualBranchId = fallbackBranch.id;
    }
    if (!actualBranchId) {
      return res.status(422).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'No branches exist in your hospital.' } });
    }

    const hospitalId = validatedData.hospitalId || req.hospitalId || doctorExists.branch?.hospitalId || req.tenantId!;

    // Validate departmentId explicitly (must belong to the resolved branch)
    let actualDepartmentId = validatedData.departmentId;
    if (actualDepartmentId) {
      const deptExists = await req.prismaTenant.department.findFirst({
        where: { id: actualDepartmentId, branchId: actualBranchId },
      });
      if (!deptExists) actualDepartmentId = undefined;
    }
    if (!actualDepartmentId) actualDepartmentId = doctorExists.departmentId;
    if (!actualDepartmentId) {
      const fallbackDept = await req.prismaTenant.department.findFirst({
        where: { branchId: actualBranchId },
      });
      if (fallbackDept) actualDepartmentId = fallbackDept.id;
    }
    if (!actualDepartmentId) {
      return res.status(422).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'No departments exist in your branch.' } });
    }

    if (validatedData.appointmentId) {
      const existingEncounter = await req.prismaTenant.encounter.findFirst({
        where: {
          appointmentId: validatedData.appointmentId,
          status: { in: ['OPEN', 'IN_PROGRESS'] },
        },
        include: {
          patient: {
            include: {
              allergies: { where: { status: 'ACTIVE' } },
              alerts: { where: { isActive: true } },
            },
          },
          doctor: { include: { user: true } },
          department: true,
        },
        orderBy: { createdAt: 'desc' },
      });
      if (existingEncounter) {
        if (!validatedData.triageOnly) {
          await req.prismaTenant.appointment.update({
            where: { id: validatedData.appointmentId },
            data: { status: 'IN_CONSULTATION' },
          }).catch(() => {});
          await req.prismaTenant.queue.updateMany({
            where: {
              appointmentId: validatedData.appointmentId,
              status: { in: ['WAITING', 'CALLED', 'SKIPPED'] },
            },
            data: { status: 'IN_CONSULTATION', consultStartTime: new Date() },
          });
        }
        const patientBanner = {
          id: existingEncounter.patient.id,
          mrn: existingEncounter.patient.mrn,
          name: `${existingEncounter.patient.firstName} ${existingEncounter.patient.lastName}`,
          gender: existingEncounter.patient.gender,
          bloodGroup: formatBloodGroup(existingEncounter.patient.bloodGroup) || existingEncounter.patient.bloodGroup,
          mobile: existingEncounter.patient.mobile,
          allergies: existingEncounter.patient.allergies?.map((a: any) => a.allergen) || [],
          alerts: existingEncounter.patient.alerts?.map((a: any) => a.description || a.message || a.alertType) || [],
        };
        return res.status(200).json({
          success: true,
          reused: true,
          data: {
            ...existingEncounter,
            patientBanner,
          },
        });
      }
    }

    const encounter = await req.prismaTenant.encounter.create({
      data: {
        tenantId: req.tenantId!,
        hospitalId,
        branchId: actualBranchId,
        departmentId: actualDepartmentId,
        doctorId: actualDoctorId,
        patientId: validatedData.patientId,
        appointmentId: validatedData.appointmentId,
        type: validatedData.type,
        status: 'IN_PROGRESS',
        startTime: new Date(),
      },
      include: {
        patient: {
          include: {
            allergies: { where: { status: 'ACTIVE' } },
            alerts: { where: { isActive: true } },
          },
        },
        doctor: { include: { user: true } },
        department: true,
      },
    });

    // Sync nurse/paper vitals assessment into Encounter's VitalRecord if present
    if (validatedData.appointmentId) {
      try {
        const ass = await req.prismaTenant.patientVitalsAssessment.findFirst({
          where: { appointmentId: validatedData.appointmentId },
        });
        if (ass && (ass.bpSystolic || ass.bpDiastolic || ass.pulseRate || ass.temperature || ass.spo2 || ass.respiratoryRate || ass.heightCm || ass.weightKg)) {
          await req.prismaTenant.vitalRecord.create({
            data: {
              encounterId: encounter.id,
              temperature: ass.temperature ?? undefined,
              pulse: ass.pulseRate ?? ass.heartRate ?? undefined,
              respiratoryRate: ass.respiratoryRate ?? undefined,
              bpSystolic: ass.bpSystolic ?? undefined,
              bpDiastolic: ass.bpDiastolic ?? undefined,
              spo2: ass.spo2 ?? undefined,
              height: ass.heightCm ?? undefined,
              weight: ass.weightKg ?? undefined,
              recordedById: ass.collectedByNurseId || ass.enteredById || req.user!.userId,
              recordedAt: ass.collectionAt || ass.entryAt || new Date(),
            },
          });
        }
      } catch (syncErr) {
        console.error('[OPD] Failed to sync nurse vitals into encounter:', syncErr);
      }
    }

    // If an appointment was linked and not triage-only, update its status to IN_CONSULTATION
    if (validatedData.appointmentId && !validatedData.triageOnly) {
      await req.prismaTenant.appointment.update({
        where: { id: validatedData.appointmentId },
        data: { status: 'IN_CONSULTATION' },
      });

      // Update linked queue item if exists
      await req.prismaTenant.queue.updateMany({
        where: { appointmentId: validatedData.appointmentId },
        data: { status: 'IN_CONSULTATION', consultStartTime: new Date() },
      });
    }

    const patientBanner = {
      id: encounter.patient.id,
      mrn: encounter.patient.mrn,
      name: `${encounter.patient.firstName} ${encounter.patient.lastName}`,
      gender: encounter.patient.gender,
      bloodGroup: formatBloodGroup(encounter.patient.bloodGroup) || encounter.patient.bloodGroup,
      mobile: encounter.patient.mobile,
      allergies: encounter.patient.allergies?.map((a: any) => a.allergen) || [],
      alerts: encounter.patient.alerts?.map((a: any) => a.description || a.message || a.alertType) || [],
    };

    res.status(201).json({
      success: true,
      data: {
        ...encounter,
        patientBanner,
      },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/opd/encounters/:id (Full Consultation Workspace Bundle)
router.get('/encounters/:id', requirePermission('opd.consultation.read'), async (req, res, next) => {
  try {
    const encounter = await req.prismaTenant.encounter.findFirst({
      where: { id: req.params.id },
      include: {
        patient: {
          include: {
            allergies: true,
            alerts: true,
            identifiers: true,
            emergencyContacts: true,
          },
        },
        doctor: { include: { user: { select: { id: true, firstName: true, lastName: true, email: true } } } },
        department: true,
        branch: true,
      },
    });

    if (!encounter) throw AppError.notFound('Encounter not found');

    const [
      vitals,
      clinicalHistory,
      examinations,
      notes,
      diagnoses,
      prescriptions,
      investigations,
      referrals,
      certificates,
      followUps,
    ] = await Promise.all([
      req.prismaTenant.vitalRecord.findMany({ where: { encounterId: encounter.id }, orderBy: { recordedAt: 'desc' } }),
      req.prismaTenant.clinicalHistory.findMany({ where: { encounterId: encounter.id } }),
      req.prismaTenant.clinicalExamination.findMany({ where: { encounterId: encounter.id }, orderBy: { createdAt: 'desc' } }),
      req.prismaTenant.encounterNote.findMany({ where: { encounterId: encounter.id }, orderBy: { createdAt: 'desc' } }),
      req.prismaTenant.encounterDiagnosis.findMany({ where: { encounterId: encounter.id } }),
      req.prismaTenant.prescription.findMany({
        where: { encounterId: encounter.id },
        include: { items: true },
        orderBy: { createdAt: 'desc' },
      }),
      req.prismaTenant.investigationOrder.findMany({
        where: { encounterId: encounter.id },
        include: {
          items: {
            include: {
              labSample: {
                include: {
                  results: {
                    include: {
                      parameter: { select: { id: true, name: true, code: true, unit: true } },
                    },
                  },
                },
              },
              radiologyStudy: {
                include: {
                  report: {
                    include: {
                      reportedBy: { select: { firstName: true, lastName: true } },
                      verifiedBy: { select: { firstName: true, lastName: true } },
                    },
                  },
                },
              },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      req.prismaTenant.encounterReferral.findMany({
        where: { encounterId: encounter.id },
        include: { toDepartment: true, toDoctor: { include: { user: { select: { id: true, firstName: true, lastName: true } } } } },
      }),
      req.prismaTenant.medicalCertificate.findMany({ where: { encounterId: encounter.id } }),
      req.prismaTenant.followUp.findMany({ where: { encounterId: encounter.id } }),
    ]);

    Object.assign(encounter, {
      vitals,
      clinicalHistory,
      examinations,
      notes,
      diagnoses,
      prescriptions,
      investigations,
      referrals,
      certificates,
      followUps,
    });

    if (encounter.vitals && encounter.vitals.length === 0) {
      try {
        const ass =
          (encounter.appointmentId
            ? await req.prismaTenant.patientVitalsAssessment.findFirst({
                where: { appointmentId: encounter.appointmentId },
              })
            : null) ||
          (await req.prismaTenant.patientVitalsAssessment.findFirst({
            where: {
              patientId: encounter.patientId,
              status: { in: ['VITALS_COMPLETED', 'DOCTOR_REVIEWED'] },
            },
            orderBy: { submittedAt: 'desc' },
          }));
        if (ass && (ass.bpSystolic || ass.bpDiastolic || ass.pulseRate || ass.temperature || ass.spo2 || ass.respiratoryRate || ass.heightCm || ass.weightKg)) {
          const syncedVital = await req.prismaTenant.vitalRecord.create({
            data: {
              encounterId: encounter.id,
              temperature: ass.temperature ?? undefined,
              pulse: ass.pulseRate ?? ass.heartRate ?? undefined,
              respiratoryRate: ass.respiratoryRate ?? undefined,
              bpSystolic: ass.bpSystolic ?? undefined,
              bpDiastolic: ass.bpDiastolic ?? undefined,
              spo2: ass.spo2 ?? undefined,
              height: ass.heightCm ?? undefined,
              weight: ass.weightKg ?? undefined,
              recordedById: ass.collectedByNurseId || ass.enteredById || req.user!.userId,
              recordedAt: ass.collectionAt || ass.entryAt || new Date(),
            },
          });
          encounter.vitals = [syncedVital];
        }
      } catch (syncErr) {
        console.error('[OPD] Failed to sync nurse vitals on encounter fetch:', syncErr);
      }
    }

    const rawHistory = Array.isArray(encounter.clinicalHistory)
      ? encounter.clinicalHistory[0] || null
      : encounter.clinicalHistory;
    const resolvedClinicalHistory =
      rawHistory ||
      (await req.prismaTenant.clinicalHistory.findFirst({
        where: { encounterId: encounter.id },
      }));

    // Build patient banner object
    const p = encounter.patient;
    const now = new Date();
    let age: number | null = null;
    if (p.dateOfBirth) {
      const dob = new Date(p.dateOfBirth);
      if (!Number.isNaN(dob.getTime())) {
        age = now.getFullYear() - dob.getFullYear();
        const m = now.getMonth() - dob.getMonth();
        if (m < 0 || (m === 0 && now.getDate() < dob.getDate())) age--;
      }
    }

    const patientBanner = {
      patientId: p.id,
      mrn: p.mrn,
      name: `${p.firstName} ${p.lastName}`,
      age,
      gender: p.gender,
      mobile: p.mobile || null,
      bloodGroup: formatBloodGroup(p.bloodGroup, 'Unknown'),
      allergyStatus: p.allergyStatus || 'NOT_ASSESSED',
      allergies: p.allergies.filter((a: any) => a.status === 'ACTIVE').map((a: any) => a.allergen),
      alerts: p.alerts.filter((al: any) => al.isActive).map((al: any) => al.description),
    };

    const voiceConsentRecord = await req.prismaTenant.patientConsent.findFirst({
      where: {
        patientId: encounter.patientId,
        consentType: 'VOICE_AI_DICTATION',
        purposeCode: encounter.id,
      },
      orderBy: { createdAt: 'desc' },
    });
    const voiceConsent = {
      consented: voiceConsentRecord?.status === 'GRANTED',
      grantedAt: voiceConsentRecord?.status === 'GRANTED' ? voiceConsentRecord.grantedAt : null,
      withdrawnAt: voiceConsentRecord?.status === 'REVOKED' ? voiceConsentRecord.withdrawnAt : null,
      recordedById: voiceConsentRecord?.status === 'GRANTED' ? voiceConsentRecord.collectedById : null,
      recordedByName: voiceConsentRecord?.status === 'GRANTED' ? voiceConsentRecord.collectedByName : null,
      patientId: encounter.patientId,
      encounterId: encounter.id,
    };

    let latestVitalMeta: { onOxygen?: boolean; spo2Scale?: 'SCALE_1' | 'SCALE_2'; consciousness?: any } = {};
    if (encounter.vitals && encounter.vitals[0]) {
      const vitalAudit = await req.prismaTenant.auditLog.findFirst({
        where: {
          tenantId: req.tenantId!,
          entity: 'VitalRecord',
          entityId: encounter.vitals[0].id,
          action: 'OPD_VITALS_RECORDED',
        },
        orderBy: { createdAt: 'desc' },
        select: { after: true },
      });
      const afterMeta = (vitalAudit?.after as any) || {};
      latestVitalMeta = {
        onOxygen: Boolean(afterMeta.onOxygen),
        spo2Scale: afterMeta.spo2Scale === 'SCALE_2' ? 'SCALE_2' : 'SCALE_1',
        consciousness: afterMeta.consciousness || 'ALERT',
      };
      (encounter.vitals[0] as any).onOxygen = latestVitalMeta.onOxygen;
      (encounter.vitals[0] as any).spo2Scale = latestVitalMeta.spo2Scale;
      (encounter.vitals[0] as any).consciousness = latestVitalMeta.consciousness;
    }

    const latestVitalsNews2 =
      encounter.vitals && encounter.vitals[0]
        ? calculateNews2({
            respRate: encounter.vitals[0].respiratoryRate,
            spo2: encounter.vitals[0].spo2,
            spo2Scale: latestVitalMeta.spo2Scale || 'SCALE_1',
            onOxygen: Boolean(latestVitalMeta.onOxygen),
            bpSystolic: encounter.vitals[0].bpSystolic,
            pulse: encounter.vitals[0].pulse,
            temperature: encounter.vitals[0].temperature,
            consciousness: latestVitalMeta.consciousness || 'ALERT',
          })
        : null;

    const priorActiveInvestigations = await req.prismaTenant.investigationOrder
      .findMany({
        where: {
          patientId: encounter.patientId,
          encounterId: { not: encounter.id },
          createdAt: { gte: new Date(Date.now() - 7 * 86_400_000) },
          items: { some: { status: { not: 'CANCELLED' } } },
        },
        include: {
          items: {
            include: {
              labSample: {
                include: {
                  results: {
                    include: {
                      parameter: { select: { id: true, name: true, code: true, unit: true } },
                    },
                  },
                },
              },
              radiologyStudy: {
                include: {
                  report: {
                    include: {
                      verifiedBy: { select: { firstName: true, lastName: true } },
                      reportedBy: { select: { firstName: true, lastName: true } },
                    },
                  },
                },
              },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        take: 10,
      })
      .catch(() => []);

    const mergedInvestigations = [
      ...(encounter.investigations || []),
      ...priorActiveInvestigations.map((ord: any) => ({ ...ord, fromPriorEncounter: true })),
    ];

    res.json({
      success: true,
      data: {
        ...encounter,
        investigations: mergedInvestigations,
        clinicalHistory: resolvedClinicalHistory,
        patientBanner,
        voiceConsent,
        latestVitalsNews2,
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/opd/encounters/:id/vitals (Record Vitals — Doctor or Nurse)
router.post('/encounters/:id/vitals', requireAnyPermission(['opd.consultation.create', 'opd.vitals.create']), async (req, res, next) => {
  try {
    const data = RecordVitalsSchema.parse(req.body);
    const encounter = await assertOpenEncounter(req, req.params.id);

    let bmi: number | undefined;
    if (data.height && data.weight && data.height > 0) {
      const heightInMeters = data.height / 100;
      bmi = parseFloat((data.weight / (heightInMeters * heightInMeters)).toFixed(1));
    }

    const vitals = await req.prismaTenant.vitalRecord.create({
      data: {
        encounterId: req.params.id,
        temperature: data.temperature,
        pulse: data.pulse,
        respiratoryRate: data.respiratoryRate,
        bpSystolic: data.bpSystolic,
        bpDiastolic: data.bpDiastolic,
        spo2: data.spo2,
        height: data.height,
        weight: data.weight,
        bmi,
        recordedById: req.user!.userId,
      },
    });

    const hasNews2Params =
      data.respiratoryRate !== undefined ||
      data.spo2 !== undefined ||
      data.bpSystolic !== undefined ||
      data.pulse !== undefined ||
      data.temperature !== undefined ||
      data.consciousness !== undefined;

    const news2 = hasNews2Params
      ? calculateNews2({
          respRate: data.respiratoryRate,
          spo2: data.spo2,
          spo2Scale: data.spo2Scale,
          onOxygen: data.onOxygen,
          bpSystolic: data.bpSystolic,
          pulse: data.pulse,
          temperature: data.temperature,
          consciousness: data.consciousness || 'ALERT',
        })
      : null;

    await req.prismaTenant.auditLog.create({
      data: {
        tenantId: req.tenantId!,
        userId: req.user!.userId,
        action: 'OPD_VITALS_RECORDED',
        entity: 'VitalRecord',
        entityId: vitals.id,
        after: {
          encounterId: encounter.id,
          onOxygen: Boolean(data.onOxygen),
          spo2Scale: data.spo2Scale || 'SCALE_1',
          consciousness: data.consciousness || 'ALERT',
          news2Score: news2?.score ?? null,
          news2Risk: news2?.risk ?? null,
        },
      },
    });

    if (news2 && (news2.score >= 7 || news2.redFlag)) {
      await triggerNews2EscalationAlert({
        prismaTenant: req.prismaTenant,
        tenantId: req.tenantId!,
        patientId: encounter.patientId,
        userId: req.user!.userId,
        news2,
        source: 'OPD_VITALS',
        encounterId: encounter.id,
      });
    } else if (news2) {
      await resolveNormalizedNews2Alerts({
        prismaTenant: req.prismaTenant,
        tenantId: req.tenantId!,
        patientId: encounter.patientId,
      }).catch(() => {});
    }

    // Sync OPD vitals to PatientVitalsAssessment and any active IPD admission NursingAssessment so NEWS2 is single-source
    try {
      const vitalsAssPayload: any = {
        encounterId: encounter.id,
        status: 'DOCTOR_REVIEWED',
        entryMethod: 'DOCTOR_RECORDED',
        bpSystolic: data.bpSystolic ?? undefined,
        bpDiastolic: data.bpDiastolic ?? undefined,
        pulseRate: data.pulse ?? undefined,
        heartRate: data.pulse ?? undefined,
        temperature: data.temperature ?? undefined,
        temperatureUnit: 'C',
        spo2: data.spo2 ?? undefined,
        respiratoryRate: data.respiratoryRate ?? undefined,
        heightCm: data.height ?? undefined,
        weightKg: data.weight ?? undefined,
        enteredById: req.user!.userId,
        submittedById: req.user!.userId,
        entryAt: new Date(),
        submittedAt: new Date(),
        reviewedAt: new Date(),
        reviewedByDoctorId: req.user!.userId,
      };
      const existingAss = encounter.appointmentId
        ? await req.prismaTenant.patientVitalsAssessment.findFirst({ where: { appointmentId: encounter.appointmentId } })
        : await req.prismaTenant.patientVitalsAssessment.findFirst({ where: { encounterId: encounter.id } });
      if (existingAss) {
        await req.prismaTenant.patientVitalsAssessment.update({ where: { id: existingAss.id }, data: vitalsAssPayload });
      } else {
        await req.prismaTenant.patientVitalsAssessment.create({
          data: {
            tenantId: req.tenantId!,
            patientId: encounter.patientId,
            appointmentId: encounter.appointmentId || undefined,
            branchId: encounter.branchId,
            departmentId: encounter.departmentId,
            assignedDoctorId: encounter.doctorId || undefined,
            ...vitalsAssPayload,
          },
        });
      }

      const activeAdmission = await req.prismaTenant.admission.findFirst({
        where: {
          tenantId: req.tenantId!,
          patientId: encounter.patientId,
          status: { in: ['ADMITTED', 'TRANSFERRED', 'DISCHARGE_PLANNED'] },
        },
        orderBy: { admissionDate: 'desc' },
      });
      if (activeAdmission && news2) {
        await req.prismaTenant.nursingAssessment.create({
          data: {
            admissionId: activeAdmission.id,
            nurseId: req.user!.userId,
            vitalSigns: {
              bpSystolic: data.bpSystolic,
              bpDiastolic: data.bpDiastolic,
              pulse: data.pulse,
              temperature: data.temperature,
              spo2: data.spo2,
              respiratoryRate: data.respiratoryRate,
              consciousness: data.consciousness || 'ALERT',
              onOxygen: Boolean(data.onOxygen),
            },
            news2Score: news2.score,
            news2Risk: news2.risk,
            notes: 'Synced from OPD vitals recording',
          },
        });
      }
    } catch (syncErr) {
      console.error('[OPD] Failed to sync OPD vitals to assessment/IPD:', syncErr);
    }

    res.status(201).json({
      success: true,
      data: {
        ...vitals,
        news2,
        alertTriggered: Boolean(news2 && (news2.score >= 5 || news2.redFlag)),
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/opd/encounters/:id/soap (Record SOAP Consultation Notes)
router.post('/encounters/:id/soap', requirePermission('opd.consultation.create'), async (req, res, next) => {
  try {
    const data = RecordSoapSchema.parse(req.body);
    await assertOpenEncounter(req, req.params.id);

    const { clinicalHistory, examination, planNote } = await req.prismaTenant.$transaction(async (tx: any) => {
      const existingHistory = await tx.clinicalHistory.findFirst({
        where: { encounterId: req.params.id },
      });

      const historyData = {
        ...(data.chiefComplaint !== undefined ? { chiefComplaint: data.chiefComplaint } : {}),
        ...(data.historyOfPresent !== undefined ? { historyOfPresent: data.historyOfPresent } : {}),
        ...(data.pastMedical !== undefined ? { pastMedical: data.pastMedical } : {}),
        ...(data.pastSurgical !== undefined ? { pastSurgical: data.pastSurgical } : {}),
      };

      const savedHistory = existingHistory
        ? await tx.clinicalHistory.update({
            where: { id: existingHistory.id },
            data: historyData,
          })
        : await tx.clinicalHistory.create({
            data: {
              encounterId: req.params.id,
              chiefComplaint: data.chiefComplaint ?? null,
              historyOfPresent: data.historyOfPresent ?? null,
              pastMedical: data.pastMedical ?? null,
              pastSurgical: data.pastSurgical ?? null,
            },
          });

      // Record Examination if provided
      let savedExam = null;
      if (data.examinationFindings) {
        savedExam = await tx.clinicalExamination.create({
          data: {
            encounterId: req.params.id,
            system: data.examinationSystem || 'GENERAL',
            findings: data.examinationFindings,
          },
        });
      }

      // Record Assessment & Plan as EncounterNote if provided
      let savedPlanNote = null;
      if (data.assessmentPlan) {
        savedPlanNote = await tx.encounterNote.create({
          data: {
            encounterId: req.params.id,
            noteType: 'ASSESSMENT_PLAN',
            content: data.assessmentPlan,
            authorId: req.user!.userId,
          },
        });
      }

      return { clinicalHistory: savedHistory, examination: savedExam, planNote: savedPlanNote };
    });

    await req.prismaTenant.auditLog.create({
      data: {
        tenantId: req.tenantId!,
        userId: req.user!.userId,
        action: 'OPD_SOAP_RECORDED',
        entity: 'Encounter',
        entityId: req.params.id,
        after: {
          hasChiefComplaint: Boolean(data.chiefComplaint),
          hasHistoryOfPresent: Boolean(data.historyOfPresent),
          hasExaminationFindings: Boolean(data.examinationFindings),
          hasAssessmentPlan: Boolean(data.assessmentPlan),
        },
      },
    }).catch(() => {});

    res.json({
      success: true,
      data: {
        ...clinicalHistory,
        clinicalHistory,
        examination,
        planNote,
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/opd/encounters/:id/diagnoses (ICD-10 Diagnosis)
router.post('/encounters/:id/diagnoses', requirePermission('opd.consultation.create'), async (req, res, next) => {
  try {
    const data = AddDiagnosisSchema.parse(req.body);
    await assertOpenEncounter(req, req.params.id);

    const diagnosis = await req.prismaTenant.encounterDiagnosis.create({
      data: {
        encounterId: req.params.id,
        diagnosisCode: data.diagnosisCode,
        description: data.description,
        type: data.type,
        notes: data.notes,
      },
    });

    res.status(201).json({
      success: true,
      data: diagnosis,
    });
  } catch (error) {
    next(error);
  }
});

// Helper for drug-allergy interactions
function checkDrugAllergies(
  prescribedItems: Array<{ medicationName: string; genericName?: string }>,
  patientAllergies: Array<{ allergen: string; severity?: string | null; reaction?: string | null }>
) {
  return prescribedItems.flatMap((item) => {
    const byName = findAllergyConflicts([item], patientAllergies);
    if (!item.genericName) return byName;
    // A brand name alone ("Dolo") does not match an allergy recorded by its generic ("Paracetamol").
    const label = item.medicationName ? `${item.medicationName} (${item.genericName})` : item.genericName;
    const byGeneric = findAllergyConflicts([item.genericName], patientAllergies)
      .filter((c) => !byName.some((n) => n.allergen === c.allergen))
      .map((c) => ({
        ...c,
        medicationName: item.medicationName,
        warning: c.warning.replace(`"${item.genericName}".`, `"${label}".`),
      }));
    return [...byName, ...byGeneric];
  });
}

// POST /api/v1/opd/encounters/:id/voice-consent (Grant or revoke explicit Voice/AI consent per encounter)
const VoiceConsentSchema = z.object({
  granted: z.boolean(),
  reason: z.string().trim().max(300).optional(),
});

router.post(
  '/encounters/:id/voice-consent',
  requirePermission('opd.prescriptions.create'),
  async (req, res, next) => {
    try {
      const { granted, reason } = VoiceConsentSchema.parse(req.body);
      const encounter = await req.prismaTenant.encounter.findFirst({
        where: { id: req.params.id },
        select: { id: true, patientId: true, status: true },
      });
      if (!encounter) throw AppError.notFound('Encounter not found');

    if (encounter.vitals && encounter.vitals.length === 0) {
      try {
        const ass =
          (encounter.appointmentId
            ? await req.prismaTenant.patientVitalsAssessment.findFirst({
                where: { appointmentId: encounter.appointmentId },
              })
            : null) ||
          (await req.prismaTenant.patientVitalsAssessment.findFirst({
            where: {
              patientId: encounter.patientId,
              status: { in: ['VITALS_COMPLETED', 'DOCTOR_REVIEWED'] },
            },
            orderBy: { submittedAt: 'desc' },
          }));
        if (ass && (ass.bpSystolic || ass.bpDiastolic || ass.pulseRate || ass.temperature || ass.spo2 || ass.respiratoryRate || ass.heightCm || ass.weightKg)) {
          const syncedVital = await req.prismaTenant.vitalRecord.create({
            data: {
              encounterId: encounter.id,
              temperature: ass.temperature ?? undefined,
              pulse: ass.pulseRate ?? ass.heartRate ?? undefined,
              respiratoryRate: ass.respiratoryRate ?? undefined,
              bpSystolic: ass.bpSystolic ?? undefined,
              bpDiastolic: ass.bpDiastolic ?? undefined,
              spo2: ass.spo2 ?? undefined,
              height: ass.heightCm ?? undefined,
              weight: ass.weightKg ?? undefined,
              recordedById: ass.collectedByNurseId || ass.enteredById || req.user!.userId,
              recordedAt: ass.collectionAt || ass.entryAt || new Date(),
            },
          });
          encounter.vitals = [syncedVital];
        }
      } catch (syncErr) {
        console.error('[OPD] Failed to sync nurse vitals on encounter fetch:', syncErr);
      }
    }

      const actor = req.user?.userId
        ? await req.prismaTenant.user.findUnique({
            where: { id: req.user.userId },
            select: { firstName: true, lastName: true, email: true },
          })
        : null;
      const recordedByName = actor
        ? `${actor.firstName} ${actor.lastName}`.trim() || actor.email
        : req.user?.email || req.user?.userId || 'Clinician';
      const now = new Date();

      if (granted) {
        const created = await req.prismaTenant.patientConsent.create({
          data: {
            patientId: encounter.patientId,
            consentType: 'VOICE_AI_DICTATION',
            purposeCode: encounter.id,
            status: 'GRANTED',
            legalBasis: 'CONSENT',
            collectionMethod: 'CONSULTATION_UI',
            collectedById: req.user?.userId || null,
            collectedByName: recordedByName,
            grantedAt: now,
            notes: `Voice & AI prescription consent for encounter ${encounter.id}`,
          },
        });

        await req.prismaTenant.auditLog
          .create({
            data: {
              tenantId: req.tenantId,
              userId: req.user!.userId,
              action: 'OPD_VOICE_CONSENT_GRANTED',
              entity: 'PatientConsent',
              entityId: created.id,
              after: {
                patientId: encounter.patientId,
                encounterId: encounter.id,
                recordedById: req.user!.userId,
                recordedByName,
                grantedAt: created.grantedAt,
              },
            },
          })
          .catch(() => {});

        return res.status(201).json({
          success: true,
          data: {
            consented: true,
            grantedAt: created.grantedAt,
            withdrawnAt: null,
            recordedById: created.collectedById,
            recordedByName: created.collectedByName,
            patientId: encounter.patientId,
            encounterId: encounter.id,
          },
        });
      }

      const activeConsent = await req.prismaTenant.patientConsent.findFirst({
        where: {
          patientId: encounter.patientId,
          consentType: 'VOICE_AI_DICTATION',
          purposeCode: encounter.id,
          status: 'GRANTED',
        },
        orderBy: { createdAt: 'desc' },
      });

      if (activeConsent) {
        await req.prismaTenant.patientConsent.update({
          where: { id: activeConsent.id },
          data: {
            status: 'REVOKED',
            withdrawnAt: now,
            withdrawalReason: reason || 'Revoked during consultation',
          },
        });

        await req.prismaTenant.auditLog
          .create({
            data: {
              tenantId: req.tenantId,
              userId: req.user!.userId,
              action: 'OPD_VOICE_CONSENT_REVOKED',
              entity: 'PatientConsent',
              entityId: activeConsent.id,
              after: {
                patientId: encounter.patientId,
                encounterId: encounter.id,
                revokedById: req.user!.userId,
                revokedByName: recordedByName,
                withdrawnAt: now,
              },
            },
          })
          .catch(() => {});
      }

      return res.json({
        success: true,
        data: {
          consented: false,
          grantedAt: null,
          withdrawnAt: now,
          recordedById: null,
          recordedByName: null,
          patientId: encounter.patientId,
          encounterId: encounter.id,
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/opd/encounters/:id/prescriptions (E-Prescribing with automated Allergy & Interaction Checks)
const VoiceRxParseSchema = z.object({
  transcript: z.string().trim().min(3, 'Transcript is empty').max(5000, 'Transcript is too long'),
});

// POST /api/v1/opd/encounters/:id/prescriptions/voice-parse
// Converts a dictated or typed transcript into DRAFT prescription items using AI.
// Nothing is saved: the doctor reviews the items and signs through the normal route.
router.post(
  '/encounters/:id/prescriptions/voice-parse',
  requirePermission('opd.prescriptions.create'),
  async (req, res, next) => {
    try {
      const { transcript } = VoiceRxParseSchema.parse(req.body);

      const encounter = await req.prismaTenant.encounter.findFirst({
        where: { id: req.params.id },
        include: { patient: { include: { allergies: { where: { status: 'ACTIVE' } } } } },
      });
      if (!encounter) throw AppError.notFound('Encounter not found');

    if (encounter.vitals && encounter.vitals.length === 0) {
      try {
        const ass =
          (encounter.appointmentId
            ? await req.prismaTenant.patientVitalsAssessment.findFirst({
                where: { appointmentId: encounter.appointmentId },
              })
            : null) ||
          (await req.prismaTenant.patientVitalsAssessment.findFirst({
            where: {
              patientId: encounter.patientId,
              status: { in: ['VITALS_COMPLETED', 'DOCTOR_REVIEWED'] },
            },
            orderBy: { submittedAt: 'desc' },
          }));
        if (ass && (ass.bpSystolic || ass.bpDiastolic || ass.pulseRate || ass.temperature || ass.spo2 || ass.respiratoryRate || ass.heightCm || ass.weightKg)) {
          const syncedVital = await req.prismaTenant.vitalRecord.create({
            data: {
              encounterId: encounter.id,
              temperature: ass.temperature ?? undefined,
              pulse: ass.pulseRate ?? ass.heartRate ?? undefined,
              respiratoryRate: ass.respiratoryRate ?? undefined,
              bpSystolic: ass.bpSystolic ?? undefined,
              bpDiastolic: ass.bpDiastolic ?? undefined,
              spo2: ass.spo2 ?? undefined,
              height: ass.heightCm ?? undefined,
              weight: ass.weightKg ?? undefined,
              recordedById: ass.collectedByNurseId || ass.enteredById || req.user!.userId,
              recordedAt: ass.collectionAt || ass.entryAt || new Date(),
            },
          });
          encounter.vitals = [syncedVital];
        }
      } catch (syncErr) {
        console.error('[OPD] Failed to sync nurse vitals on encounter fetch:', syncErr);
      }
    }

    const rawHistory = Array.isArray(encounter.clinicalHistory)
      ? encounter.clinicalHistory[0] || null
      : encounter.clinicalHistory;
    const resolvedClinicalHistory =
      rawHistory ||
      (await req.prismaTenant.clinicalHistory.findFirst({
        where: { encounterId: encounter.id },
      }));
      if (encounter.status === 'COMPLETED' || encounter.status === 'CANCELLED') {
        throw AppError.badRequest(
          `Encounter is already ${encounter.status} and cannot be modified`,
          'ENCOUNTER_CLOSED'
        );
      }

      const activeConsent = await req.prismaTenant.patientConsent.findFirst({
        where: {
          patientId: encounter.patientId,
          consentType: 'VOICE_AI_DICTATION',
          purposeCode: encounter.id,
          status: 'GRANTED',
        },
        orderBy: { createdAt: 'desc' },
      });
      if (!activeConsent) {
        throw AppError.forbidden(
          'Explicit patient consent is required before using Voice/AI prescription features.',
          'VOICE_CONSENT_REQUIRED'
        );
      }

      const result = await parseDictatedPrescription(transcript);
      const conflicts = checkDrugAllergies(result.items, encounter.patient.allergies);

      // Audit the AI draft (transcript length only, not the text: it may hold PHI).
      await req.prismaTenant.auditLog
        .create({
          data: {
            tenantId: req.tenantId,
            userId: req.user!.userId,
            action: 'OPD_VOICE_RX_PARSED',
            entity: 'Encounter',
            entityId: encounter.id,
            after: {
              itemCount: result.items.length,
              transcriptChars: transcript.length,
              allergyConflicts: conflicts.length,
              model: result.model,
            },
          },
        })
        .catch(() => {});

      res.json({
        success: true,
        data: {
          items: result.items,
          notes: result.notes,
          allergyConflicts: conflicts,
          source: 'ai',
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

// In-memory multer (no disk writes — raw audio is never persisted in the API)
const voiceUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

// POST /api/v1/opd/encounters/:id/prescriptions/voice-to-rx
// Fast single-hop: upload audio -> VoiceRx (own Tamil + English service) -> allergy check -> draft Rx.
// With VOICE_AI_PROVIDER=nvidia|anthropic: upload audio -> LOCAL_STT_URL -> AI parse -> allergy check.
// Raw audio is NOT saved to disk; only transcript length/timing metadata is audited (DPDP Sec. 8(7)).
router.post(
  '/encounters/:id/prescriptions/voice-to-rx',
  requirePermission('opd.prescriptions.create'),
  voiceUpload.single('audio'),
  async (req, res, next) => {
    const t0 = Date.now();
    try {
      const encounter = await req.prismaTenant.encounter.findFirst({
        where: { id: req.params.id },
        include: { patient: { include: { allergies: { where: { status: 'ACTIVE' } } } } },
      });
      if (!encounter) throw AppError.notFound('Encounter not found');

    if (encounter.vitals && encounter.vitals.length === 0) {
      try {
        const ass =
          (encounter.appointmentId
            ? await req.prismaTenant.patientVitalsAssessment.findFirst({
                where: { appointmentId: encounter.appointmentId },
              })
            : null) ||
          (await req.prismaTenant.patientVitalsAssessment.findFirst({
            where: {
              patientId: encounter.patientId,
              status: { in: ['VITALS_COMPLETED', 'DOCTOR_REVIEWED'] },
            },
            orderBy: { submittedAt: 'desc' },
          }));
        if (ass && (ass.bpSystolic || ass.bpDiastolic || ass.pulseRate || ass.temperature || ass.spo2 || ass.respiratoryRate || ass.heightCm || ass.weightKg)) {
          const syncedVital = await req.prismaTenant.vitalRecord.create({
            data: {
              encounterId: encounter.id,
              temperature: ass.temperature ?? undefined,
              pulse: ass.pulseRate ?? ass.heartRate ?? undefined,
              respiratoryRate: ass.respiratoryRate ?? undefined,
              bpSystolic: ass.bpSystolic ?? undefined,
              bpDiastolic: ass.bpDiastolic ?? undefined,
              spo2: ass.spo2 ?? undefined,
              height: ass.heightCm ?? undefined,
              weight: ass.weightKg ?? undefined,
              recordedById: ass.collectedByNurseId || ass.enteredById || req.user!.userId,
              recordedAt: ass.collectionAt || ass.entryAt || new Date(),
            },
          });
          encounter.vitals = [syncedVital];
        }
      } catch (syncErr) {
        console.error('[OPD] Failed to sync nurse vitals on encounter fetch:', syncErr);
      }
    }
      if (encounter.status === 'COMPLETED' || encounter.status === 'CANCELLED') {
        throw AppError.badRequest(
          `Encounter is already ${encounter.status} and cannot be modified`,
          'ENCOUNTER_CLOSED'
        );
      }

      const activeConsent = await req.prismaTenant.patientConsent.findFirst({
        where: {
          patientId: encounter.patientId,
          consentType: 'VOICE_AI_DICTATION',
          purposeCode: encounter.id,
          status: 'GRANTED',
        },
        orderBy: { createdAt: 'desc' },
      });
      if (!activeConsent) {
        throw AppError.forbidden(
          'Explicit patient consent is required before using Voice/AI prescription features.',
          'VOICE_CONSENT_REQUIRED'
        );
      }

      const audioFile = req.file;
      if (!audioFile) {
        throw AppError.badRequest('No audio file provided. Use the "audio" form field.', 'VOICE_NO_AUDIO');
      }

      const allowedMime = ['audio/webm', 'audio/webm;codecs=opus', 'audio/mp4', 'audio/wav', 'audio/ogg', 'audio/m4a', 'audio/mpeg'];
      if (!allowedMime.includes(audioFile.mimetype)) {
        throw AppError.badRequest(`Unsupported audio format: ${audioFile.mimetype}`, 'VOICE_UNSUPPORTED_FORMAT');
      }

      const sttT0 = Date.now();
      let sttResult: { raw_text?: string; verified_text?: string; corrections?: any[]; alerts?: any[] } = {};
      let aiResult: VoiceRxResult | null = null;

      const useVoiceRx = getVoiceAIProvider() === 'voicerx';
      const sttUrl = process.env.LOCAL_STT_URL;
      if (useVoiceRx) {
        // One call gives both transcript and items. Errors go to the doctor as they are:
        // without a transcript there is nothing the basic parser could fall back to.
        const dictation = await dictateWithVoiceRx(audioFile.buffer);
        aiResult = dictation.result;
        sttResult = {
          raw_text: dictation.transcript,
          alerts: dictation.noisy
            ? [{ type: 'NOISE', message: 'Background noise was high. Check every medicine below.', severity: 'medium' }]
            : [],
        };
      } else if (sttUrl) {
        try {
          const formData = new FormData();
          const blob = new Blob([audioFile.buffer], { type: audioFile.mimetype });
          // Local STT service (omi-med-stt / FastAPI) requires the multipart field
          // to be named "file" — using "audio" returns 422 and yields no transcript.
          formData.append('file', blob, audioFile.originalname || 'audio.webm');

          const sttRes = await fetch(`${sttUrl.replace(/\/$/, '')}/api/transcribe`, {
            method: 'POST',
            body: formData as any,
          });
          if (!sttRes.ok) {
            throw new Error(`STT service returned ${sttRes.status}`);
          }
          const sttJson = await sttRes.json();
          sttResult = sttJson as { raw_text?: string; verified_text?: string; corrections?: any[]; alerts?: any[] };
        } catch (err) {
          // STT unavailable — proceed with empty text so frontend can still use manual entry
          sttResult = {};
        }
      }

      const sttMs = Date.now() - sttT0;
      const verifiedText = sttResult.verified_text || sttResult.raw_text || '';

      // Parallel: load allergies (already loaded above) + run AI parse if configured
      const parseT0 = Date.now();
      let aiFallback = false;

      if (useVoiceRx) {
        // already parsed above
      } else if (isVoiceAiConfigured() && verifiedText.trim()) {
        try {
          aiResult = await parseDictatedPrescription(verifiedText);
        } catch (err) {
          // AI failure -> frontend falls back to rxParser.ts with verified_text
          aiFallback = true;
        }
      } else {
        aiFallback = true;
      }

      const parseMs = Date.now() - parseT0;

      const conflicts = aiResult ? checkDrugAllergies(aiResult.items, encounter.patient.allergies) : [];

      // Audit log — transcript length and timing metadata ONLY (never transcript text or audio)
      await req.prismaTenant.auditLog
        .create({
          data: {
            tenantId: req.tenantId,
            userId: req.user!.userId,
            action: 'OPD_VOICE_RX_PARSED',
            entity: 'Encounter',
            entityId: encounter.id,
            after: {
              itemCount: aiResult?.items.length ?? 0,
              transcriptChars: verifiedText.length,
              sttMs,
              parseMs,
              totalMs: Date.now() - t0,
              model: aiResult?.model ?? null,
              provider: aiResult?.provider ?? null,
              aiFallback,
              allergyConflicts: conflicts.length,
            },
          },
        })
        .catch(() => {});

      const totalMs = Date.now() - t0;

      res.json({
        success: true,
        data: {
          raw_text: sttResult.raw_text ?? '',
          verified_text: verifiedText,
          corrections: sttResult.corrections ?? [],
          stt_alerts: sttResult.alerts ?? [],
          items: aiResult?.items ?? [],
          notes: aiResult?.notes ?? '',
          allergy_conflicts: conflicts,
          timing_ms: { stt: sttMs, parse: parseMs, total: totalMs },
          ai_fallback: aiFallback,
          source: aiResult ? 'ai' : 'stt_only',
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

router.post('/encounters/:id/prescriptions', requirePermission('opd.prescriptions.create'), async (req, res, next) => {
  try {
    const validatedData = CreatePrescriptionSchema.parse(req.body);

    const encounter = await req.prismaTenant.encounter.findFirst({
      where: { id: req.params.id },
      include: {
        patient: {
          include: {
            allergies: { where: { status: 'ACTIVE' } },
          },
        },
      },
    });

    if (!encounter) throw AppError.notFound('Encounter not found');

    if (encounter.vitals && encounter.vitals.length === 0) {
      try {
        const ass =
          (encounter.appointmentId
            ? await req.prismaTenant.patientVitalsAssessment.findFirst({
                where: { appointmentId: encounter.appointmentId },
              })
            : null) ||
          (await req.prismaTenant.patientVitalsAssessment.findFirst({
            where: {
              patientId: encounter.patientId,
              status: { in: ['VITALS_COMPLETED', 'DOCTOR_REVIEWED'] },
            },
            orderBy: { submittedAt: 'desc' },
          }));
        if (ass && (ass.bpSystolic || ass.bpDiastolic || ass.pulseRate || ass.temperature || ass.spo2 || ass.respiratoryRate || ass.heightCm || ass.weightKg)) {
          const syncedVital = await req.prismaTenant.vitalRecord.create({
            data: {
              encounterId: encounter.id,
              temperature: ass.temperature ?? undefined,
              pulse: ass.pulseRate ?? ass.heartRate ?? undefined,
              respiratoryRate: ass.respiratoryRate ?? undefined,
              bpSystolic: ass.bpSystolic ?? undefined,
              bpDiastolic: ass.bpDiastolic ?? undefined,
              spo2: ass.spo2 ?? undefined,
              height: ass.heightCm ?? undefined,
              weight: ass.weightKg ?? undefined,
              recordedById: ass.collectedByNurseId || ass.enteredById || req.user!.userId,
              recordedAt: ass.collectionAt || ass.entryAt || new Date(),
            },
          });
          encounter.vitals = [syncedVital];
        }
      } catch (syncErr) {
        console.error('[OPD] Failed to sync nurse vitals on encounter fetch:', syncErr);
      }
    }

    const rawHistory = Array.isArray(encounter.clinicalHistory)
      ? encounter.clinicalHistory[0] || null
      : encounter.clinicalHistory;
    const resolvedClinicalHistory =
      rawHistory ||
      (await req.prismaTenant.clinicalHistory.findFirst({
        where: { encounterId: encounter.id },
      }));
    if (encounter.status === 'COMPLETED' || encounter.status === 'CANCELLED') {
      throw AppError.badRequest(
        `Encounter is already ${encounter.status} and cannot be modified`,
        'ENCOUNTER_CLOSED'
      );
    }

    // Run Drug-Allergy Interaction Check
    const conflicts = checkDrugAllergies(validatedData.items, encounter.patient.allergies);

    // If conflicts exist and override flag not set, reject with conflict details!
    if (conflicts.length > 0 && !validatedData.overrideAllergyAlerts) {
      const conflictSummary = conflicts.map((c) => `${c.medicationName} conflicts with allergy to ${c.allergen}`).join('; ');
      return res.status(400).json({
        success: false,
        error: {
          code: 'DRUG_ALLERGY_CONFLICT',
          message: `Clinical drug-allergy conflict detected: ${conflictSummary}`,
          conflicts,
        },
      });
    }

    if (
      conflicts.length > 0 &&
      validatedData.overrideAllergyAlerts &&
      (!validatedData.overrideRationale || validatedData.overrideRationale.length < 5)
    ) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'OVERRIDE_RATIONALE_REQUIRED',
          message: 'A clinical benefit/risk rationale (at least 5 characters) is required to override a drug-allergy conflict.',
          conflicts,
        },
      });
    }

    // Run Medication Duplication Check (within payload + active recent prescriptions in last 7 days)
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const recentRx = await req.prismaTenant.prescription.findMany({
      where: {
        patientId: encounter.patientId,
        status: 'ACTIVE',
        createdAt: { gte: sevenDaysAgo },
      },
      include: { items: { select: { medicationName: true } } },
    });
    const existingMedNames = new Set(
      recentRx.flatMap((rx: any) =>
        (rx.items || []).map((i: any) => String(i.medicationName || '').trim().toLowerCase())
      )
    );
    const seenInPayload = new Set<string>();
    const duplicateMeds: Array<{ medicationName: string; source: 'SAME_PRESCRIPTION' | 'RECENT_ACTIVE_RX' }> = [];
    for (const item of validatedData.items) {
      const normalized = item.medicationName.trim().toLowerCase();
      if (seenInPayload.has(normalized)) {
        duplicateMeds.push({ medicationName: item.medicationName, source: 'SAME_PRESCRIPTION' });
      } else if (existingMedNames.has(normalized)) {
        duplicateMeds.push({ medicationName: item.medicationName, source: 'RECENT_ACTIVE_RX' });
      }
      seenInPayload.add(normalized);
    }

    if (duplicateMeds.length > 0 && !validatedData.overrideDuplicateAlerts) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'DUPLICATE_MEDICATION_CONFLICT',
          message: `Duplicate medication detected: ${duplicateMeds.map((d) => d.medicationName).join(', ')}`,
          duplicates: duplicateMeds,
        },
      });
    }

    if (
      duplicateMeds.length > 0 &&
      validatedData.overrideDuplicateAlerts &&
      (!validatedData.overrideRationale || validatedData.overrideRationale.length < 5)
    ) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'OVERRIDE_RATIONALE_REQUIRED',
          message: 'A clinical rationale (at least 5 characters) is required to override a duplicate medication warning.',
          duplicates: duplicateMeds,
        },
      });
    }

    const overrideNotes: string[] = [];
    if (conflicts.length > 0 && validatedData.overrideAllergyAlerts) {
      overrideNotes.push(`Allergy override rationale: ${validatedData.overrideRationale}`);
    }
    if (duplicateMeds.length > 0 && validatedData.overrideDuplicateAlerts) {
      overrideNotes.push(`Duplicate medication override rationale: ${validatedData.overrideRationale}`);
    }
    const prescriptionNotes =
      overrideNotes.length > 0
        ? [validatedData.notes, ...overrideNotes].filter(Boolean).join(' | ')
        : validatedData.notes;

    let resolvedDoctorId = encounter.doctorId;
    if (!resolvedDoctorId) {
      const doctorScope: any = req.hospitalId
        ? { branch: { hospitalId: req.hospitalId } }
        : { branch: { hospital: { tenantId: req.tenantId } } };
      const fallbackDoctor =
        (req.user?.userId
          ? await req.prismaTenant.doctor.findFirst({
              where: { userId: req.user.userId, isActive: true, ...doctorScope },
              select: { id: true },
            })
          : null) ||
        (await req.prismaTenant.doctor.findFirst({
          where: { isActive: true, ...doctorScope },
          select: { id: true },
        }));
      if (!fallbackDoctor) {
        throw AppError.badRequest(
          'No active doctor profile is linked to this encounter or hospital for signing prescriptions.',
          'DOCTOR_REQUIRED'
        );
      }
      resolvedDoctorId = fallbackDoctor.id;
    }

    const prescription = await req.prismaTenant.prescription.create({
      data: {
        tenantId: req.tenantId!,
        patientId: encounter.patientId,
        encounterId: encounter.id,
        doctorId: resolvedDoctorId,
        status: 'ACTIVE',
        notes: prescriptionNotes,
        items: {
          create: validatedData.items.map((item) => ({
            medicationName: item.medicationName,
            strength: item.strength || null,
            dosage: item.dosage,
            route: item.route || null,
            frequency: item.frequency,
            duration: item.duration,
            quantity:
              item.quantity ??
              calculatePrescriptionQuantity(item.frequency, item.duration, item.durationDays, item.dosage) ??
              null,
            instructions: item.instructions || null,
            timing: item.timing || null,
          })),
        },
      },
      include: {
        items: true,
      },
    });

    await req.prismaTenant.auditLog.create({
      data: {
        userId: req.user?.userId,
        action:
          conflicts.length > 0 && validatedData.overrideAllergyAlerts
            ? 'DRUG_ALLERGY_OVERRIDE'
            : 'PRESCRIPTION_CREATED',
        entity: 'Prescription',
        entityId: prescription.id,
        after: {
          encounterId: encounter.id,
          patientId: encounter.patientId,
          itemCount: prescription.items.length,
          ...(conflicts.length > 0 && validatedData.overrideAllergyAlerts
            ? {
                conflicts,
                overrideRationale: validatedData.overrideRationale,
              }
            : {}),
        },
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      },
    });

    res.status(201).json({
      success: true,
      data: prescription,
      allergyConflictsDetected: conflicts.length > 0,
      conflictsOverridden: conflicts.length > 0 && validatedData.overrideAllergyAlerts,
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/opd/encounters/:id/investigations (Order Lab / Radiology Tests)
router.post('/encounters/:id/investigations', requirePermission('opd.orders.create'), async (req, res, next) => {
  try {
    const validatedData = CreateInvestigationSchema.parse(req.body);
    const tenantId = req.tenantId!;

    if (validatedData.items.some((item) => item.category === 'RADIOLOGY')) {
      const radEnabled = await entitlementService.isModuleEnabled(tenantId, 'radiology');
      if (!radEnabled) {
        return next(AppError.moduleNotEnabled('radiology'));
      }
    }

    const encounter = await assertOpenEncounter(req, req.params.id);
    const idempotencyKey =
      validatedData.idempotencyKey ||
      (typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'].trim() : undefined);

    const { order, idempotentReplay } = await req.prismaTenant.$transaction(async (tx: any) => {
      const replayOrderId = await findOrderIdempotencyReplay(tx, {
        tenantId,
        action: 'OPD_ORDER_IDEMPOTENCY',
        idempotencyKey,
      });
      if (replayOrderId) {
        const existingOrder = await tx.investigationOrder.findFirst({
          where: { id: replayOrderId, tenantId },
          include: { items: true },
        });
        if (existingOrder) {
          return { order: existingOrder, idempotentReplay: true };
        }
      }

      const duplicateItem = await tx.investigationOrderItem.findFirst({
        where: {
          status: { in: ['ORDERED', 'SAMPLE_COLLECTED', 'SCHEDULED', 'IN_PROGRESS', 'VERIFIED', 'COMPLETED'] },
          OR: validatedData.items.map((t) => ({
            testName: { equals: t.testName, mode: 'insensitive' },
          })),
          order: {
            tenantId,
            patientId: encounter.patientId,
            status: { notIn: ['CANCELLED'] },
            createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
          },
        },
        select: { orderId: true, testName: true, status: true },
      });
      assertRepeatAllowedOrReject(
        validatedData.allowRepeat,
        validatedData.repeatReason,
        duplicateItem ? { orderId: duplicateItem.orderId, itemLabel: duplicateItem.testName } : null
      );

      const created = await tx.investigationOrder.create({
        data: {
          tenantId,
          patientId: encounter.patientId,
          encounterId: encounter.id,
          doctorId: encounter.doctorId,
          departmentId: encounter.departmentId,
          priority: validatedData.priority,
          status: 'ORDERED',
          notes: validatedData.notes,
          items: {
            create: validatedData.items.map((item) => ({
              testName: item.testName,
              testCode: item.testCode,
              category: item.category,
              status: 'ORDERED',
            })),
          },
        },
        include: { items: true },
      });

      // Automatically create RadiologyStudy worklist rows for any RADIOLOGY items ordered in OPD
      const radItems = (created.items || []).filter((it: any) => it.category === 'RADIOLOGY');
      for (const radItem of radItems) {
        const nameUpper = String(radItem.testName || '').toUpperCase();
        const modality = nameUpper.includes('MRI')
          ? 'MRI'
          : nameUpper.includes('CT')
            ? 'CT'
            : nameUpper.includes('USG') || nameUpper.includes('ULTRASOUND')
              ? 'ULTRASOUND'
              : nameUpper.includes('ECG')
                ? 'ECG'
                : 'XRAY';
        const studyNumber = `RAD-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomInt(1000, 10000)}`;
        await tx.radiologyStudy.create({
          data: {
            tenantId,
            patientId: encounter.patientId,
            orderItemId: radItem.id,
            studyNumber,
            modality,
            bodyPart: radItem.testName,
            priority: validatedData.priority || 'ROUTINE',
            status: 'ORDERED',
          },
        });
      }

      await recordOrderIdempotencyKey(tx, {
        tenantId,
        userId: req.user!.userId,
        action: 'OPD_ORDER_IDEMPOTENCY',
        idempotencyKey,
        orderId: created.id,
      });

      return { order: created, idempotentReplay: false };
    });

    res.status(idempotentReplay ? 200 : 201).json({
      success: true,
      data: order,
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/opd/encounters/:id/admission-advice (IPD Admission Advice)
router.post('/encounters/:id/admission-advice', requirePermission('opd.consultation.create'), async (req, res, next) => {
  try {
    const schema = z.object({
      wardType: z.string().min(1).default('General Ward'),
      priority: z.enum(['ROUTINE', 'URGENT', 'EMERGENCY']).default('ROUTINE'),
      reason: z.string().min(1),
      estimatedDays: z.number().int().min(1).max(365).optional(),
      notes: z.string().optional(),
    });
    const data = schema.parse(req.body);
    const encounter = await assertOpenEncounter(req, req.params.id);

    const summary = [
      `Ward: ${data.wardType}`,
      `Priority: ${data.priority}`,
      data.estimatedDays ? `Est. Stay: ${data.estimatedDays} day(s)` : null,
      `Reason: ${data.reason}`,
      data.notes ? `Notes: ${data.notes}` : null,
    ]
      .filter(Boolean)
      .join(' | ');

    const result = await withAdmissionNumber<any>((admissionNumber) =>
      req.prismaTenant.$transaction(async (tx: any) => {
        await lockForTransaction(tx, `${req.tenantId!}:admission:${encounter.patientId}`);
        const note = await tx.encounterNote.create({
          data: {
            encounterId: encounter.id,
            authorId: req.user!.userId,
            noteType: 'ADMISSION_ADVICE',
            content: summary,
          },
        });

        const activeAdmission = await tx.admission.findFirst({
          where: {
            tenantId: req.tenantId!,
            patientId: encounter.patientId,
            status: { in: OPEN_ADMISSION_STATUSES },
          },
          orderBy: { createdAt: 'desc' },
        });

        let admission = activeAdmission;
        let createdNewAdmission = false;
        if (!activeAdmission) {
          let doctorId = encounter.doctorId;
          if (!doctorId) {
            const doc = await tx.doctor.findFirst({ where: { userId: req.user!.userId }, select: { id: true } });
            const fallbackDoc = doc || (await tx.doctor.findFirst({ where: { isActive: true }, select: { id: true } }));
            doctorId = fallbackDoc?.id;
          }
          if (doctorId && encounter.hospitalId && encounter.branchId && encounter.departmentId) {
            await claimSourceEncounter(tx, {
              tenantId: req.tenantId!,
              userId: req.user!.userId,
              sourceEncounterId: encounter.id,
            });
            // The stay gets its own encounter, so its bill is separate from the OPD visit
            const ipdEncounter = await tx.encounter.create({
              data: {
                tenantId: req.tenantId!,
                hospitalId: encounter.hospitalId,
                branchId: encounter.branchId,
                departmentId: encounter.departmentId,
                doctorId,
                patientId: encounter.patientId,
                type: 'IPD',
                status: 'IN_PROGRESS',
              },
            });
            admission = await tx.admission.create({
              data: {
                tenantId: req.tenantId!,
                hospitalId: encounter.hospitalId,
                branchId: encounter.branchId,
                patientId: encounter.patientId,
                encounterId: ipdEncounter.id,
                sourceEncounterId: encounter.id,
                admissionNumber,
                admissionType: data.priority === 'EMERGENCY' ? 'EMERGENCY' : 'PLANNED',
                admissionSource: 'OPD',
                reason: data.reason,
                departmentId: encounter.departmentId,
                admittingDocId: doctorId,
                attendingDocId: doctorId,
                status: 'REQUESTED',
                expectedDischargeDate: data.estimatedDays
                  ? new Date(Date.now() + data.estimatedDays * 86_400_000)
                  : undefined,
              },
            });
            createdNewAdmission = true;
          }
        }

        return { note, admission, createdNewAdmission };
      }, { maxWait: 10_000, timeout: 30_000 })
    );

    res.status(201).json({
      success: true,
      data: result.note,
      admission: result.admission,
      createdNewAdmission: result.createdNewAdmission,
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/opd/encounters/:id/referrals (Referral)
router.post('/encounters/:id/referrals', requirePermission('opd.consultation.create'), async (req, res, next) => {
  try {
    const data = CreateReferralSchema.parse(req.body);

    const encounter = await assertOpenEncounter(req, req.params.id);
    if (data.toDepartmentId || data.toDoctorId) {
      await assertTenantOwnership(req.tenantId!, {
        departmentId: data.toDepartmentId,
        doctorId: data.toDoctorId,
      });
    }

    const referral = await req.prismaTenant.encounterReferral.create({
      data: {
        encounterId: encounter.id,
        referralType: data.referralType,
        toDepartmentId: data.toDepartmentId,
        toDoctorId: data.toDoctorId,
        toExternalFacility: data.toExternalFacility,
        reason: data.reason,
        notes: data.notes,
        status: 'PENDING',
      },
    });

    res.status(201).json({
      success: true,
      data: referral,
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/opd/encounters/:id/certificates (Medical Certificate)
router.post('/encounters/:id/certificates', requirePermission('opd.consultation.create'), async (req, res, next) => {
  try {
    const data = CreateCertificateSchema.parse(req.body);

    const encounter = await assertOpenEncounter(req, req.params.id);

    const cert = await req.prismaTenant.medicalCertificate.create({
      data: {
        tenantId: req.tenantId!,
        encounterId: encounter.id,
        patientId: encounter.patientId,
        doctorId: encounter.doctorId,
        certificateType: data.certificateType,
        diagnosisSummary: data.diagnosisSummary,
        restDaysRecommended: data.restDaysRecommended,
        startDate: data.startDate ? new Date(data.startDate) : undefined,
        endDate: data.endDate ? new Date(data.endDate) : undefined,
        remarks: data.remarks,
      },
    });

    res.status(201).json({
      success: true,
      data: {
        ...cert,
        type: cert.certificateType,
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/opd/encounters/:id/close (Encounter Close + ChargeCapture Hook)
router.post('/encounters/:id/close', requirePermission('opd.consultation.update'), async (req, res, next) => {
  try {
    const encounter = await req.prismaTenant.encounter.findFirst({
      where: { id: req.params.id },
      include: {
        patient: true,
        doctor: { include: { user: true } },
        appointment: true,
        vitals: { take: 1, select: { id: true } },
        diagnoses: { take: 1, select: { id: true } },
        prescriptions: { take: 1, select: { id: true } },
        investigations: { take: 1, select: { id: true } },
        notes: { take: 1, select: { id: true } },
        clinicalHistory: true,
      },
    });

    if (!encounter) throw AppError.notFound('Encounter not found');

    if (encounter.vitals && encounter.vitals.length === 0) {
      try {
        const ass =
          (encounter.appointmentId
            ? await req.prismaTenant.patientVitalsAssessment.findFirst({
                where: { appointmentId: encounter.appointmentId },
              })
            : null) ||
          (await req.prismaTenant.patientVitalsAssessment.findFirst({
            where: {
              patientId: encounter.patientId,
              status: { in: ['VITALS_COMPLETED', 'DOCTOR_REVIEWED'] },
            },
            orderBy: { submittedAt: 'desc' },
          }));
        if (ass && (ass.bpSystolic || ass.bpDiastolic || ass.pulseRate || ass.temperature || ass.spo2 || ass.respiratoryRate || ass.heightCm || ass.weightKg)) {
          const syncedVital = await req.prismaTenant.vitalRecord.create({
            data: {
              encounterId: encounter.id,
              temperature: ass.temperature ?? undefined,
              pulse: ass.pulseRate ?? ass.heartRate ?? undefined,
              respiratoryRate: ass.respiratoryRate ?? undefined,
              bpSystolic: ass.bpSystolic ?? undefined,
              bpDiastolic: ass.bpDiastolic ?? undefined,
              spo2: ass.spo2 ?? undefined,
              height: ass.heightCm ?? undefined,
              weight: ass.weightKg ?? undefined,
              recordedById: ass.collectedByNurseId || ass.enteredById || req.user!.userId,
              recordedAt: ass.collectionAt || ass.entryAt || new Date(),
            },
          });
          encounter.vitals = [syncedVital];
        }
      } catch (syncErr) {
        console.error('[OPD] Failed to sync nurse vitals on encounter fetch:', syncErr);
      }
    }

    const rawHistory = Array.isArray(encounter.clinicalHistory)
      ? encounter.clinicalHistory[0] || null
      : encounter.clinicalHistory;
    const resolvedClinicalHistory =
      rawHistory ||
      (await req.prismaTenant.clinicalHistory.findFirst({
        where: { encounterId: encounter.id },
      }));
    if (encounter.status === 'COMPLETED' || encounter.status === 'CANCELLED') {
      throw AppError.badRequest(
        `Encounter is already ${encounter.status} and cannot be closed again`,
        'ENCOUNTER_ALREADY_CLOSED'
      );
    }

    if (!encounter.vitals || encounter.vitals.length === 0) {
      const ass =
        (encounter.appointmentId
          ? await req.prismaTenant.patientVitalsAssessment
              .findFirst({ where: { appointmentId: encounter.appointmentId } })
              .catch(() => null)
          : null) ||
        (await req.prismaTenant.patientVitalsAssessment
          .findFirst({
            where: { patientId: encounter.patientId, status: { in: ['VITALS_COMPLETED', 'DOCTOR_REVIEWED'] } },
            orderBy: { submittedAt: 'desc' },
          })
          .catch(() => null));
      if (ass && (ass.bpSystolic || ass.bpDiastolic || ass.pulseRate || ass.temperature || ass.spo2 || ass.respiratoryRate)) {
        const syncedVital = await req.prismaTenant.vitalRecord.create({
          data: {
            encounterId: encounter.id,
            temperature: ass.temperature ?? undefined,
            pulse: ass.pulseRate ?? ass.heartRate ?? undefined,
            respiratoryRate: ass.respiratoryRate ?? undefined,
            bpSystolic: ass.bpSystolic ?? undefined,
            bpDiastolic: ass.bpDiastolic ?? undefined,
            spo2: ass.spo2 ?? undefined,
            height: ass.heightCm ?? undefined,
            weight: ass.weightKg ?? undefined,
            recordedById: ass.collectedByNurseId || ass.enteredById || req.user!.userId,
            recordedAt: ass.collectionAt || ass.entryAt || new Date(),
          },
        });
        encounter.vitals = [syncedVital];
      }
    }

    const hasVitals = Boolean(encounter.vitals && encounter.vitals.length > 0);
    const hasClinicalMinimum =
      hasVitals ||
      Boolean(resolvedClinicalHistory) ||
      (encounter.diagnoses && encounter.diagnoses.length > 0) ||
      (encounter.prescriptions && encounter.prescriptions.length > 0) ||
      (encounter.investigations && encounter.investigations.length > 0) ||
      (encounter.notes && encounter.notes.length > 0);
    const overrideReason = String(req.body?.overrideReason || '').trim();
    if ((!hasVitals || !hasClinicalMinimum) && overrideReason.length < 5) {
      throw AppError.badRequest(
        !hasVitals
          ? 'Record patient vitals (BP, Pulse, Temp, SpO2, RR) before completing the consultation, or provide an override reason (min 5 chars).'
          : 'Record at least one clinical entry (Vitals, SOAP Note, Diagnosis, or Prescription) before completing the consultation, or provide an override reason (min 5 chars).',
        !hasVitals ? 'VITALS_REQUIRED_BEFORE_CLOSE' : 'CLINICAL_MINIMUM_REQUIRED'
      );
    }

    const now = new Date();

    // 1. Atomically transition encounter to COMPLETED so concurrent close calls cannot duplicate charges
    const closeClaim = await req.prismaTenant.encounter.updateMany({
      where: {
        id: encounter.id,
        status: { notIn: ['COMPLETED', 'CANCELLED'] },
      },
      data: {
        status: 'COMPLETED',
        endTime: now,
      },
    });
    if (closeClaim.count === 0) {
      throw AppError.badRequest(
        'Encounter is already COMPLETED or CANCELLED and cannot be closed again',
        'ENCOUNTER_ALREADY_CLOSED'
      );
    }

    const closedEncounter = await req.prismaTenant.encounter.findFirst({
      where: { id: encounter.id },
    });

    // 2. Complete appointment & queue if linked (or any active queue entry for this encounter's patient/doctor)
    if (encounter.appointmentId) {
      await req.prismaTenant.appointment.update({
        where: { id: encounter.appointmentId },
        data: { status: 'COMPLETED' },
      });

      await req.prismaTenant.queue.updateMany({
        where: { appointmentId: encounter.appointmentId },
        data: { status: 'COMPLETED', consultEndTime: now },
      });

      await req.prismaTenant.patientVitalsAssessment
        .updateMany({
          where: {
            appointmentId: encounter.appointmentId,
            status: { in: ['PENDING', 'VITALS_PENDING', 'NURSE_ASSIGNED', 'VITALS_COMPLETED'] },
          },
          data: { status: 'DOCTOR_REVIEWED' },
        })
        .catch(() => {});
    } else {
      await req.prismaTenant.queue.updateMany({
        where: {
          patientId: encounter.patientId,
          ...(encounter.doctorId ? { doctorId: encounter.doctorId } : {}),
          status: 'IN_CONSULTATION',
        },
        data: { status: 'COMPLETED', consultEndTime: now },
      });
    }

    // 3. Capture OPD consultation charge into Billing (creates/updates patient Bill + BillItem)
    const [hospFeeSetting, docProfile] = await Promise.all([
      req.prismaTenant.hospitalSetting
        .findFirst({
          where: { key: 'billing.consultationFee' },
          orderBy: { updatedAt: 'desc' },
          select: { value: true },
        })
        .catch(() => null),
      encounter.doctorId
        ? req.prismaTenant.doctor
            .findFirst({ where: { id: encounter.doctorId }, select: { consultationFee: true } })
            .catch(() => null)
        : Promise.resolve(null),
    ]);
    const hospFee = Number(hospFeeSetting?.value ?? 0);
    const hasCustomDocFee =
      docProfile?.consultationFee !== null &&
      docProfile?.consultationFee !== undefined &&
      Number.isFinite(Number(docProfile.consultationFee)) &&
      Number(docProfile.consultationFee) > 0;
    const docFee = Number(docProfile?.consultationFee ?? 0);
    const configuredFee = hasCustomDocFee
      ? docFee
      : Number.isFinite(hospFee) && hospFee > 0
        ? hospFee
        : 150.0;
    const consultFeeAmount = Number.isFinite(configuredFee) && configuredFee > 0 ? configuredFee : 150.0;
    const doctorLabel = encounter.doctor?.user
      ? `Dr. ${encounter.doctor.user.firstName} ${encounter.doctor.user.lastName}`
      : 'Attending Physician';
    const chargeResult = await chargeCaptureService.postCharge({
      tenantId: req.tenantId!,
      hospitalId: encounter.hospitalId,
      branchId: encounter.branchId,
      patientId: encounter.patientId,
      encounterId: encounter.id,
      chargeCode: 'CONSULT-OPD',
      description: `Outpatient Consultation - ${doctorLabel}`,
      quantity: 1,
      unitPrice: consultFeeAmount,
      sourceModule: 'OPD',
      sourceReferenceId: encounter.id,
      createdById: req.user!.userId,
    });

    await req.prismaTenant.auditLog.create({
      data: {
        userId: req.user?.userId,
        action: 'OPD_CONSULTATION_COMPLETED',
        entity: 'Encounter',
        entityId: encounter.id,
        before: { status: encounter.status },
        after: { status: 'COMPLETED', ...(overrideReason ? { overrideReason } : {}) },
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      },
    });

    // 4. Emit encounter.closed event
    await defaultEventBus.publish({
      id: `evt-${Date.now()}`,
      name: 'encounter.closed',
      tenantId: req.tenantId!,
      timestamp: now.toISOString(),
      payload: {
        encounterId: encounter.id,
        patientId: encounter.patientId,
        closedAt: now.toISOString(),
        chargesCaptured: chargeResult.success,
      },
    });

    invalidateAnalyticsCache(req.tenantId!);
    void invalidateTenantCache(req.tenantId!, 'dashboard:sidebar-badges');

    res.json({
      success: true,
      message: 'Consultation encounter completed and charges captured',
      data: {
        ...closedEncounter,
        status: closedEncounter.status,
        chargeStatus: chargeResult.success ? 'CAPTURED' : 'FAILED',
        chargeAmount: consultFeeAmount,
        chargeCapture: chargeResult,
      },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/opd/encounters/:id/print (Printable Consultation Summary)
router.get('/encounters/:id/print', requirePermission('opd.consultation.read'), async (req, res, next) => {
  try {
    const encounter = await req.prismaTenant.encounter.findFirst({
      where: { id: req.params.id },
      include: {
        patient: {
          include: {
            allergies: { where: { status: 'ACTIVE' } },
          },
        },
        doctor: { include: { user: true } },
        department: true,
        branch: { include: { hospital: true } },
        vitals: { orderBy: { recordedAt: 'desc' }, take: 1 },
        clinicalHistory: true,
        examinations: { orderBy: { createdAt: 'desc' }, take: 3 },
        diagnoses: true,
        prescriptions: { orderBy: { createdAt: 'desc' }, include: { items: true } },
        investigations: { include: { items: true } },
        certificates: true,
        notes: { orderBy: { createdAt: 'desc' } },
      },
    });

    if (!encounter) throw AppError.notFound('Encounter not found');

    if (encounter.vitals && encounter.vitals.length === 0) {
      try {
        const ass =
          (encounter.appointmentId
            ? await req.prismaTenant.patientVitalsAssessment.findFirst({
                where: { appointmentId: encounter.appointmentId },
              })
            : null) ||
          (await req.prismaTenant.patientVitalsAssessment.findFirst({
            where: {
              patientId: encounter.patientId,
              status: { in: ['VITALS_COMPLETED', 'DOCTOR_REVIEWED'] },
            },
            orderBy: { submittedAt: 'desc' },
          }));
        if (ass && (ass.bpSystolic || ass.bpDiastolic || ass.pulseRate || ass.temperature || ass.spo2 || ass.respiratoryRate || ass.heightCm || ass.weightKg)) {
          const syncedVital = await req.prismaTenant.vitalRecord.create({
            data: {
              encounterId: encounter.id,
              temperature: ass.temperature ?? undefined,
              pulse: ass.pulseRate ?? ass.heartRate ?? undefined,
              respiratoryRate: ass.respiratoryRate ?? undefined,
              bpSystolic: ass.bpSystolic ?? undefined,
              bpDiastolic: ass.bpDiastolic ?? undefined,
              spo2: ass.spo2 ?? undefined,
              height: ass.heightCm ?? undefined,
              weight: ass.weightKg ?? undefined,
              recordedById: ass.collectedByNurseId || ass.enteredById || req.user!.userId,
              recordedAt: ass.collectionAt || ass.entryAt || new Date(),
            },
          });
          encounter.vitals = [syncedVital];
        }
      } catch (syncErr) {
        console.error('[OPD] Failed to sync nurse vitals on encounter fetch:', syncErr);
      }
    }

    const [resolvedClinicalHistoryRaw, followUps, hospFeeSetting, radStudies] = await Promise.all([
      Promise.resolve(
        Array.isArray(encounter.clinicalHistory)
          ? encounter.clinicalHistory[0] || null
          : encounter.clinicalHistory
      ).then((ch) =>
        ch ||
        req.prismaTenant.clinicalHistory.findFirst({
          where: { encounterId: encounter.id },
        })
      ),
      req.prismaTenant.followUp
        .findMany({
          where: { patientId: encounter.patientId, status: { not: 'CANCELLED' } },
          orderBy: { followUpDate: 'asc' },
          take: 5,
        })
        .catch(() => []),
      req.prismaTenant.hospitalSetting
        .findFirst({ where: { key: 'billing.consultationFee' } })
        .catch(() => null),
      req.prismaTenant.radiologyStudy
        .findMany({
          where: {
            OR: [
              { orderItem: { order: { encounterId: encounter.id } } },
              {
                patientId: encounter.patientId,
                createdAt: {
                  gte: new Date(new Date(encounter.startTime).setHours(0, 0, 0, 0)),
                  lte: new Date(new Date(encounter.startTime).setHours(23, 59, 59, 999)),
                },
              },
            ],
          },
          include: { orderItem: { select: { testName: true } } },
        })
        .catch(() => []),
    ]);
    const resolvedClinicalHistory = resolvedClinicalHistoryRaw;
    const baseInvestigations = encounter.investigations.flatMap((inv: any) => inv.items);
    const existingNames = new Set(
      baseInvestigations.map((i: any) => String(i.testName || i.name || '').toLowerCase())
    );
    const mergedInvestigations = [
      ...baseInvestigations,
      ...(radStudies || [])
        .filter((rs: any) => {
          const label = rs.orderItem?.testName || (rs.bodyPart ? `${rs.modality} ${rs.bodyPart}` : rs.modality) || 'Radiology Study';
          return !existingNames.has(String(label).toLowerCase());
        })
        .map((rs: any) => ({
          id: rs.id,
          testName: rs.orderItem?.testName || (rs.bodyPart ? `${rs.modality} ${rs.bodyPart}` : rs.modality) || 'Radiology Study',
          category: 'RADIOLOGY',
          status: rs.status,
        })),
    ];
    const configuredConsultFee = Number(
      (encounter.doctor as any)?.consultationFee ?? (hospFeeSetting as any)?.value ?? 150
    );
    const hospAny: any = encounter.branch?.hospital || {};

    res.json({
      success: true,
      printableReport: {
        status: encounter.status,
        clinic: {
          hospitalName: hospAny.legalEntityName || hospAny.legalName || hospAny.name || 'Hospital',
          branchName: encounter.branch?.name || '',
          department: encounter.department?.name || 'General OPD',
          gstin: hospAny.gstin || null,
          address: hospAny.address || encounter.branch?.address || null,
        },
        consultationFee: Number.isFinite(configuredConsultFee) && configuredConsultFee > 0 ? configuredConsultFee : 150,
        doctor: {
          name: (() => {
            const full = `${encounter.doctor?.user?.firstName || ''} ${encounter.doctor?.user?.lastName || ''}`.trim();
            return full ? `Dr. ${full}` : 'Attending Physician';
          })(),
          specialization: encounter.doctor?.specialization || null,
          licenseNumber: encounter.doctor?.licenseNumber || null,
        },
        patient: {
          mrn: encounter.patient.mrn,
          name: `${encounter.patient.firstName} ${encounter.patient.lastName}`,
          gender: encounter.patient.gender,
          dateOfBirth: encounter.patient.dateOfBirth,
          mobile: encounter.patient.mobile,
          bloodGroup: formatBloodGroup(encounter.patient.bloodGroup) || encounter.patient.bloodGroup,
          allergies: (encounter.patient.allergies || []).map((a: any) => a.allergen),
        },
        consultationDate: encounter.startTime,
        vitals: encounter.vitals[0] || null,
        clinicalHistory: resolvedClinicalHistory || null,
        examinations: encounter.examinations || [],
        diagnoses: encounter.diagnoses,
        prescriptions: encounter.prescriptions.flatMap((p: any) => p.items),
        investigations: mergedInvestigations,
        followUps,
        certificates: encounter.certificates || [],
        notes: encounter.notes || [],
      },
    });
  } catch (error) {
    next(error);
  }
});
// GET /api/v1/opd/encounters/:id/summary (Consultation Summary)
router.get('/encounters/:id/summary', requirePermission('opd.consultation.read'), async (req, res, next) => {
  try {
    const encounter = await req.prismaTenant.encounter.findFirst({
      where: { id: req.params.id },
      include: {
        patient: {
          include: {
            allergies: true,
            alerts: true,
          },
        },
        doctor: { include: { user: true } },
        department: true,
        branch: { include: { hospital: true } },
        vitals: { orderBy: { recordedAt: 'desc' }, take: 1 },
        clinicalHistory: true,
        examinations: true,
        diagnoses: true,
        prescriptions: { include: { items: true } },
        investigations: { include: { items: true } },
        certificates: true,
        notes: {
          where: { noteType: { in: ['AMENDMENT', 'ASSESSMENT_PLAN'] } },
          orderBy: { createdAt: 'desc' },
          include: { author: { select: { id: true, firstName: true, lastName: true } } },
        },
      },
    });

    if (!encounter) throw AppError.notFound('Encounter not found');

    if (encounter.vitals && encounter.vitals.length === 0) {
      try {
        const ass =
          (encounter.appointmentId
            ? await req.prismaTenant.patientVitalsAssessment.findFirst({
                where: { appointmentId: encounter.appointmentId },
              })
            : null) ||
          (await req.prismaTenant.patientVitalsAssessment.findFirst({
            where: {
              patientId: encounter.patientId,
              status: { in: ['VITALS_COMPLETED', 'DOCTOR_REVIEWED'] },
            },
            orderBy: { submittedAt: 'desc' },
          }));
        if (ass && (ass.bpSystolic || ass.bpDiastolic || ass.pulseRate || ass.temperature || ass.spo2 || ass.respiratoryRate || ass.heightCm || ass.weightKg)) {
          const syncedVital = await req.prismaTenant.vitalRecord.create({
            data: {
              encounterId: encounter.id,
              temperature: ass.temperature ?? undefined,
              pulse: ass.pulseRate ?? ass.heartRate ?? undefined,
              respiratoryRate: ass.respiratoryRate ?? undefined,
              bpSystolic: ass.bpSystolic ?? undefined,
              bpDiastolic: ass.bpDiastolic ?? undefined,
              spo2: ass.spo2 ?? undefined,
              height: ass.heightCm ?? undefined,
              weight: ass.weightKg ?? undefined,
              recordedById: ass.collectedByNurseId || ass.enteredById || req.user!.userId,
              recordedAt: ass.collectionAt || ass.entryAt || new Date(),
            },
          });
          encounter.vitals = [syncedVital];
        }
      } catch (syncErr) {
        console.error('[OPD] Failed to sync nurse vitals on encounter fetch:', syncErr);
      }
    }

    const rawHistory = Array.isArray(encounter.clinicalHistory)
      ? encounter.clinicalHistory[0] || null
      : encounter.clinicalHistory;
    const resolvedClinicalHistory =
      rawHistory ||
      (await req.prismaTenant.clinicalHistory.findFirst({
        where: { encounterId: encounter.id },
      }));

    const patientBanner = {
      id: encounter.patient.id,
      mrn: encounter.patient.mrn,
      name: `${encounter.patient.firstName} ${encounter.patient.lastName}`,
      gender: encounter.patient.gender,
      bloodGroup: formatBloodGroup(encounter.patient.bloodGroup) || encounter.patient.bloodGroup,
      mobile: encounter.patient.mobile,
      allergies: encounter.patient.allergies?.map((a: any) => a.allergen) || [],
      alerts: encounter.patient.alerts?.map((a: any) => a.description || a.message || a.alertType) || [],
    };

    const vitals = encounter.vitals[0] || null;

    res.json({
      success: true,
      data: {
        encounterId: encounter.id,
        status: encounter.status,
        patientBanner,
        doctor: {
          name: encounter.doctor?.user
            ? `Dr. ${encounter.doctor.user.firstName} ${encounter.doctor.user.lastName}`
            : 'Attending Physician',
          specialization: encounter.doctor?.specialization || null,
        },
        department: encounter.department.name,
        vitals,
        clinicalHistory: resolvedClinicalHistory || null,
        diagnoses: encounter.diagnoses,
        prescriptions: encounter.prescriptions.flatMap((p: any) => p.items),
        investigations: encounter.investigations.flatMap((inv: any) => inv.items),
        certificates: encounter.certificates || [],
        notes: encounter.notes || [],
      },
    });
  } catch (error) {
    next(error);
  }
});

const CreateFollowUpSchema = z.object({
  followUpDate: z.string().min(1),
  reason: z.string().optional(),
  instructions: z.string().optional(),
});

// POST /api/v1/opd/encounters/:id/follow-ups
router.post('/encounters/:id/follow-ups', requirePermission('opd.consultation.create'), async (req, res, next) => {
  try {
    const data = CreateFollowUpSchema.parse(req.body);
    const encounter = await req.prismaTenant.encounter.findFirst({
      where: { id: req.params.id },
    });
    if (!encounter) throw AppError.notFound('Encounter not found');

    if (encounter.vitals && encounter.vitals.length === 0) {
      try {
        const ass =
          (encounter.appointmentId
            ? await req.prismaTenant.patientVitalsAssessment.findFirst({
                where: { appointmentId: encounter.appointmentId },
              })
            : null) ||
          (await req.prismaTenant.patientVitalsAssessment.findFirst({
            where: {
              patientId: encounter.patientId,
              status: { in: ['VITALS_COMPLETED', 'DOCTOR_REVIEWED'] },
            },
            orderBy: { submittedAt: 'desc' },
          }));
        if (ass && (ass.bpSystolic || ass.bpDiastolic || ass.pulseRate || ass.temperature || ass.spo2 || ass.respiratoryRate || ass.heightCm || ass.weightKg)) {
          const syncedVital = await req.prismaTenant.vitalRecord.create({
            data: {
              encounterId: encounter.id,
              temperature: ass.temperature ?? undefined,
              pulse: ass.pulseRate ?? ass.heartRate ?? undefined,
              respiratoryRate: ass.respiratoryRate ?? undefined,
              bpSystolic: ass.bpSystolic ?? undefined,
              bpDiastolic: ass.bpDiastolic ?? undefined,
              spo2: ass.spo2 ?? undefined,
              height: ass.heightCm ?? undefined,
              weight: ass.weightKg ?? undefined,
              recordedById: ass.collectedByNurseId || ass.enteredById || req.user!.userId,
              recordedAt: ass.collectionAt || ass.entryAt || new Date(),
            },
          });
          encounter.vitals = [syncedVital];
        }
      } catch (syncErr) {
        console.error('[OPD] Failed to sync nurse vitals on encounter fetch:', syncErr);
      }
    }
    if (encounter.status === 'CANCELLED') {
      throw AppError.badRequest('Cannot schedule follow-up for a cancelled encounter', 'ENCOUNTER_CLOSED');
    }

    const followUpDateObj = new Date(data.followUpDate);
    const followUp = await req.prismaTenant.$transaction(async (tx: any) => {
      const createdFu = await tx.followUp.create({
        data: {
          encounterId: encounter.id,
          patientId: encounter.patientId,
          doctorId: encounter.doctorId,
          followUpDate: followUpDateObj,
          reason: data.reason,
          instructions: data.instructions,
          status: 'SCHEDULED',
        },
      });

      if (encounter.doctorId && encounter.branchId && encounter.departmentId) {
        const dateKey = followUpDateObj.toISOString().slice(0, 10);
        const startTime = new Date(`${dateKey}T04:30:00.000Z`); // 10:00 IST default follow-up slot
        const endTime = new Date(`${dateKey}T04:45:00.000Z`);
        const existingAppt = await tx.appointment.findFirst({
          where: {
            patientId: encounter.patientId,
            doctorId: encounter.doctorId,
            appointmentDate: new Date(`${dateKey}T00:00:00.000Z`),
            type: 'FOLLOW_UP',
            status: { notIn: ['CANCELLED', 'NO_SHOW'] },
          },
          select: { id: true },
        });
        if (!existingAppt) {
          await tx.appointment.create({
            data: {
              tenantId: req.tenantId!,
              branchId: encounter.branchId,
              patientId: encounter.patientId,
              doctorId: encounter.doctorId,
              departmentId: encounter.departmentId,
              appointmentDate: new Date(`${dateKey}T00:00:00.000Z`),
              startTime,
              endTime,
              type: 'FOLLOW_UP',
              status: 'SCHEDULED',
              notes: data.reason || data.instructions || 'Scheduled follow-up visit',
            },
          });
        }
      }

      return createdFu;
    });

    res.status(201).json({ success: true, data: followUp });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/opd/follow-ups
router.get('/follow-ups', requirePermission('opd.consultation.read'), async (req, res, next) => {
  try {
    const { patientId, doctorId } = req.query as Record<string, string>;
    if (patientId) await assertTenantOwnership(req.tenantId!, { patientId });
    if (doctorId) await assertTenantOwnership(req.tenantId!, { doctorId });

    const where: any = {};
    if (patientId) where.patientId = patientId;
    if (doctorId) where.doctorId = doctorId;

    const followUps = await req.prismaTenant.followUp.findMany({
      where,
      include: {
        patient: { select: { id: true, mrn: true, firstName: true, lastName: true } },
        doctor: { include: { user: { select: { firstName: true, lastName: true } } } },
      },
      orderBy: { followUpDate: 'asc' },
      take: 100,
    });

    res.json({ success: true, data: followUps });
  } catch (error) {
    next(error);
  }
});

const AmendmentSchema = z.object({
  section: z.enum(['SOAP', 'VITALS', 'DIAGNOSIS', 'PRESCRIPTION', 'GENERAL']).default('GENERAL'),
  reason: z.string().trim().min(5, 'Amendment reason must be at least 5 characters'),
  content: z.string().trim().min(3, 'Amendment content is required'),
});

// POST /api/v1/opd/encounters/:id/reopen (Reopen a completed encounter for authorized clinical corrections)
router.post('/encounters/:id/reopen', requirePermission('opd.consultation.update'), async (req, res, next) => {
  try {
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    const encounter = await req.prismaTenant.encounter.findFirst({
      where: { id: req.params.id },
      include: {
        patient: { select: { id: true, mrn: true, firstName: true, lastName: true } },
        doctor: { include: { user: true } },
        department: true,
      },
    });
    if (!encounter) throw AppError.notFound('Encounter not found');
    if (encounter.status !== 'COMPLETED') {
      throw AppError.badRequest(
        `Only COMPLETED encounters can be reopened (current status: ${encounter.status})`,
        'ENCOUNTER_NOT_COMPLETED'
      );
    }

    const reopenClaim = await req.prismaTenant.encounter.updateMany({
      where: { id: encounter.id, status: 'COMPLETED' },
      data: { status: 'IN_PROGRESS', endTime: null },
    });
    if (reopenClaim.count === 0) {
      throw AppError.conflict('Encounter was already reopened or modified');
    }

    if (encounter.appointmentId) {
      await req.prismaTenant.appointment
        .updateMany({
          where: { id: encounter.appointmentId, status: 'COMPLETED' },
          data: { status: 'IN_CONSULTATION' },
        })
        .catch(() => {});
      await req.prismaTenant.queue
        .updateMany({
          where: { appointmentId: encounter.appointmentId, status: 'COMPLETED' },
          data: { status: 'IN_CONSULTATION', consultEndTime: null },
        })
        .catch(() => {});
    }

    if (reason) {
      await req.prismaTenant.encounterNote
        .create({
          data: {
            encounterId: encounter.id,
            noteType: 'AMENDMENT',
            content: `[REOPEN] ${reason}`,
            authorId: req.user!.userId,
          },
        })
        .catch(() => {});
    }

    await req.prismaTenant.auditLog.create({
      data: {
        tenantId: req.tenantId!,
        userId: req.user?.userId,
        action: 'ENCOUNTER_REOPENED',
        entity: 'Encounter',
        entityId: encounter.id,
        before: { status: 'COMPLETED' },
        after: { status: 'IN_PROGRESS', reason: reason || null },
      },
    });

    const updated = await req.prismaTenant.encounter.findFirst({
      where: { id: encounter.id },
      include: {
        patient: true,
        doctor: { include: { user: true } },
        department: true,
      },
    });

    invalidateAnalyticsCache(req.tenantId!);
    void invalidateTenantCache(req.tenantId!, 'dashboard:sidebar-badges');

    res.json({
      success: true,
      message: 'Consultation encounter reopened for authorized clinical updates',
      data: updated,
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/opd/encounters/:id/amendments (Authorized post-closure clinical addendum)
router.post('/encounters/:id/amendments', requirePermission('opd.consultation.update'), async (req, res, next) => {
  try {
    const body = AmendmentSchema.parse(req.body);
    const encounter = await req.prismaTenant.encounter.findFirst({
      where: { id: req.params.id },
    });
    if (!encounter) throw AppError.notFound('Encounter not found');

    if (encounter.vitals && encounter.vitals.length === 0) {
      try {
        const ass =
          (encounter.appointmentId
            ? await req.prismaTenant.patientVitalsAssessment.findFirst({
                where: { appointmentId: encounter.appointmentId },
              })
            : null) ||
          (await req.prismaTenant.patientVitalsAssessment.findFirst({
            where: {
              patientId: encounter.patientId,
              status: { in: ['VITALS_COMPLETED', 'DOCTOR_REVIEWED'] },
            },
            orderBy: { submittedAt: 'desc' },
          }));
        if (ass && (ass.bpSystolic || ass.bpDiastolic || ass.pulseRate || ass.temperature || ass.spo2 || ass.respiratoryRate || ass.heightCm || ass.weightKg)) {
          const syncedVital = await req.prismaTenant.vitalRecord.create({
            data: {
              encounterId: encounter.id,
              temperature: ass.temperature ?? undefined,
              pulse: ass.pulseRate ?? ass.heartRate ?? undefined,
              respiratoryRate: ass.respiratoryRate ?? undefined,
              bpSystolic: ass.bpSystolic ?? undefined,
              bpDiastolic: ass.bpDiastolic ?? undefined,
              spo2: ass.spo2 ?? undefined,
              height: ass.heightCm ?? undefined,
              weight: ass.weightKg ?? undefined,
              recordedById: ass.collectedByNurseId || ass.enteredById || req.user!.userId,
              recordedAt: ass.collectionAt || ass.entryAt || new Date(),
            },
          });
          encounter.vitals = [syncedVital];
        }
      } catch (syncErr) {
        console.error('[OPD] Failed to sync nurse vitals on encounter fetch:', syncErr);
      }
    }

    const rawHistory = Array.isArray(encounter.clinicalHistory)
      ? encounter.clinicalHistory[0] || null
      : encounter.clinicalHistory;
    const resolvedClinicalHistory =
      rawHistory ||
      (await req.prismaTenant.clinicalHistory.findFirst({
        where: { encounterId: encounter.id },
      }));
    if (encounter.status !== 'COMPLETED') {
      throw AppError.badRequest(
        'Clinical amendments are only for COMPLETED encounters; edit the open encounter directly instead.',
        'ENCOUNTER_NOT_COMPLETED'
      );
    }

    const note = await req.prismaTenant.encounterNote.create({
      data: {
        encounterId: encounter.id,
        noteType: 'AMENDMENT',
        content: `[${body.section}] Reason: ${body.reason} — ${body.content}`,
        authorId: req.user!.userId,
      },
      include: {
        author: { select: { id: true, firstName: true, lastName: true } },
      },
    });

    await req.prismaTenant.auditLog.create({
      data: {
        tenantId: req.tenantId!,
        userId: req.user?.userId,
        action: 'ENCOUNTER_AMENDMENT',
        entity: 'EncounterNote',
        entityId: note.id,
        after: { encounterId: encounter.id, section: body.section, reason: body.reason },
      },
    });

    res.status(201).json({ success: true, data: note });
  } catch (error) {
    next(error);
  }
});

export default router;
