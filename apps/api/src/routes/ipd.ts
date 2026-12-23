import { Router } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { prisma, createTenantClient } from '@enterprise-hms/database';
import {
  authenticateToken,
  requireModule,
  requirePermission,
  requireAnyPermission,
} from '../middleware/auth';
import { AppError } from '../utils/errors';
import { buildPaginationMeta, parsePagination } from '../utils/pagination';
import { assertTenantOwnership } from '../utils/tenantOwnership';
import { evaluateBillsClearance, evaluateDischargeBlockers } from '../services/billingClearanceService';
import { chargeCaptureService } from '../services/chargeCaptureService';
import { enforceLicenseQuota } from '../utils/licenseQuota';
import { triggerNews2EscalationAlert, resolveNormalizedNews2Alerts } from '../services/news2AlertService';
import { calculateNews2, formatBloodGroup, findAllergyConflicts } from '@enterprise-hms/types';
import { invalidateAnalyticsCache } from '../services/analyticsService';
import { invalidateTenantCache } from '../utils/tenantCache';
import { DEFAULT_HOSPITAL_TIMEZONE, todayInTimeZone, zonedWallTimeToUtc } from '../utils/hospitalTime';
export { calculateNews2 };

const router = Router();

router.use(authenticateToken);
router.use(requireModule('ipd'));

function generateAdmissionNumber(): string {
  const now = new Date();
  const dateStr = now.toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomInt(1000, 10000);
  return `ADM-${dateStr}-${rand}`;
}

// =========================================================================
// VALIDATION SCHEMAS
// =========================================================================

const CreateWardSchema = z.object({
  name: z.string().min(1, 'Ward name is required'),
  code: z.string().min(1, 'Ward code is required'),
  wardType: z.enum(['GENERAL', 'ICU', 'PRIVATE', 'MATERNITY', 'PEDIATRIC']).default('GENERAL'),
  capacity: z.number().int().positive().default(20),
  floor: z.string().optional(),
  description: z.string().optional(),
  branchId: z.string().optional(),
  departmentId: z.string().optional(),
});

const CreateBedSchema = z.object({
  wardId: z.string().min(1, 'Ward ID is required'),
  roomId: z.string().optional(),
  bedNumber: z.string().min(1, 'Bed number is required'),
  bedType: z.enum(['REGULAR', 'ICU', 'OXYGEN', 'VENTILATOR', 'ISOLATION']).default('REGULAR'),
  status: z.enum(['AVAILABLE', 'OCCUPIED', 'RESERVED', 'CLEANING', 'MAINTENANCE']).default('AVAILABLE'),
});

const CreateAdmissionSchema = z.object({
  patientId: z.string().min(1, 'Patient ID is required'),
  encounterId: z.string().optional(),
  sourceEncounterId: z.string().optional(),
  admissionType: z.enum(['PLANNED', 'EMERGENCY', 'TRANSFER', 'DAY_CARE']).default('PLANNED'),
  admissionSource: z.enum(['OPD', 'EMERGENCY', 'DIRECT', 'TRANSFER']).default('OPD'),
  reason: z.string().optional(),
  departmentId: z.string().optional(),
  admittingDocId: z.string().optional(),
  attendingDocId: z.string().optional(),
  bedId: z.string().optional(),
  expectedDischargeDate: z.string().optional(),
  branchId: z.string().optional(),
  hospitalId: z.string().optional(),
});

const AllocateBedSchema = z.object({
  bedId: z.string().min(1, 'Bed ID is required'),
  reason: z.string().optional(),
});

const NursingAssessmentSchema = z.object({
  idempotencyKey: z.string().min(1).max(128).optional(),
  recordedAt: z.string().datetime().optional(),
  generalCondition: z.string().optional(),
  painScore: z.number().int().min(0).max(10).optional(),
  mobility: z.string().optional(),
  fallRisk: z.string().optional(),
  nutrition: z.string().optional(),
  skinCondition: z.string().optional(),
  mentalStatus: z.string().optional(),
  notes: z.string().optional(),
  vitals: z
    .object({
      respRate: z.number().min(4).max(80).optional(),
      spo2: z.number().min(30).max(100).optional(),
      spo2Scale: z.enum(['SCALE_1', 'SCALE_2']).optional(),
      onOxygen: z.boolean().optional(),
      bpSystolic: z.number().min(30).max(350).optional(),
      bpDiastolic: z.number().min(20).max(250).optional(),
      pulse: z.number().min(20).max(300).optional(),
      temperature: z.number().min(25).max(45).optional(),
      consciousness: z
        .preprocess(
          (val) => (val === 'CVPU' ? 'CONFUSION' : val),
          z.enum(['ALERT', 'CONFUSION', 'VOICE', 'PAIN', 'UNRESPONSIVE'])
        )
        .optional(),
    })
    .refine(
      (v) =>
        v.bpSystolic === undefined ||
        v.bpDiastolic === undefined ||
        v.bpSystolic > v.bpDiastolic,
      { message: 'Systolic blood pressure must be greater than diastolic blood pressure' }
    )
    .optional(),
});

const IntakeOutputSchema = z.object({
  type: z.enum(['INTAKE', 'OUTPUT']),
  category: z.string().min(1, 'Category is required (e.g. ORAL, IV, URINE, DRAIN)'),
  amount: z.number().positive('Amount must be positive'),
  unit: z.string().default('ml'),
  notes: z.string().optional(),
});

const NursingNoteSchema = z.object({
  observation: z.string().min(1, 'Observation (Situation/Background) is required'),
  intervention: z.string().optional(),
  response: z.string().optional(),
});

const DoctorRoundSchema = z.object({
  clinicalStatus: z.string().optional(),
  progressNote: z.string().min(1, 'Progress note is required'),
  assessment: z.string().optional(),
  plan: z.string().optional(),
  doctorId: z.string().optional(),
});

const MedicationOrderSchema = z.object({
  medicationName: z.string().min(1, 'Medication name is required'),
  dose: z.string().min(1, 'Dose is required'),
  route: z.string().default('ORAL'),
  frequency: z.string().default('TID'),
  instructions: z.string().optional(),
  doctorId: z.string().optional(),
  scheduledTimes: z.array(z.string()).optional(),
  overrideAllergyRationale: z.string().optional(),
});

function assertAdmissionActive(admission: any, action: string) {
  if (admission.status === 'DISCHARGED' || admission.status === 'CANCELLED') {
    throw AppError.badRequest(
      `Cannot ${action} for an admission with status "${admission.status}"`,
      'INVALID_STATUS_TRANSITION'
    );
  }
}

export function resolveScheduledTimes(frequency: string, customTimes?: string[], timeZone = DEFAULT_HOSPITAL_TIMEZONE): Date[] {
  const now = new Date();
  const todayStr = todayInTimeZone(timeZone, now);
  if (customTimes && customTimes.length > 0) {
    return customTimes.map((t) => {
      const parsed = new Date(t);
      if (!Number.isNaN(parsed.getTime())) return parsed;
      const [hh, mm] = t.split(':').map(Number);
      if (!Number.isNaN(hh)) {
        const hhmm = `${String(hh).padStart(2, '0')}:${String(Number.isNaN(mm) ? 0 : mm).padStart(2, '0')}`;
        return zonedWallTimeToUtc(todayStr, hhmm, timeZone);
      }
      return now;
    });
  }
  const freq = frequency.trim().toUpperCase();
  if (/\b(PRN|SOS|AS\s*NEEDED)\b/.test(freq)) {
    // On-demand PRN/SOS orders never pre-seed phantom overdue doses; they are logged on demand
    return [];
  }
  let hours: number[];
  // "1-0-1 (MORNING, NIGHT)" or "1-1-1-1": morning, afternoon, (evening,) night
  const pattern = freq.match(/^[\d.½¼¾]+(?:\s*-\s*[\d.½¼¾]+){2,3}(?=$|\s*\()/);
  if (/^STAT\b/.test(freq) || freq === 'ONCE') {
    return [now];
  } else if (pattern) {
    const doses = pattern[0].split('-').map((d) => d.trim() !== '0');
    const slotHours = doses.length === 4 ? [8, 13, 18, 22] : [9, 14, 21];
    hours = slotHours.filter((_, i) => doses[i]);
  } else if (/\b(WEEK|ALTERNATE)\b/.test(freq)) {
    hours = [9];
  } else if (/^EVERY 6 HOURS/.test(freq)) {
    hours = [0, 6, 12, 18];
  } else if (/^EVERY 8 HOURS/.test(freq)) {
    hours = [6, 14, 22];
  } else if (freq === 'OD' || freq === 'QD' || freq === 'DAILY') {
    hours = [9];
  } else if (freq === 'BD' || freq === 'BID') {
    hours = [9, 21];
  } else if (freq === 'QID') {
    hours = [8, 13, 18, 22];
  } else {
    hours = [9, 14, 21];
  }
  const cutoffMs = now.getTime() - 5 * 60_000;
  return hours
    .map((hr) => {
      const slot = zonedWallTimeToUtc(todayStr, `${String(hr).padStart(2, '0')}:00`, timeZone);
      return slot.getTime() < cutoffMs ? new Date(slot.getTime() + 86_400_000) : slot;
    })
    .sort((a, b) => a.getTime() - b.getTime());
}

const AdministerMarSchema = z.object({
  status: z.enum(['GIVEN', 'MISSED', 'DELAYED', 'WITHHELD']).default('GIVEN'),
  reason: z.string().trim().optional(),
  patientVerificationChecked: z.boolean().optional(),
  medicationVerificationChecked: z.boolean().optional(),
  doseVerificationChecked: z.boolean().optional(),
  routeVerificationChecked: z.boolean().optional(),
  timeVerificationChecked: z.boolean().optional(),
  allowFreshDose: z.boolean().optional(),
  overrideAllergyRationale: z.string().optional(),
  actualTime: z.string().optional(),
  administeredAt: z.string().optional(),
  notes: z.string().optional(),
}).superRefine((val, ctx) => {
  if (val.status === 'GIVEN') {
    const checks = [
      ['patientVerificationChecked', 'Right patient must be verified'],
      ['medicationVerificationChecked', 'Right medication must be verified'],
      ['doseVerificationChecked', 'Right dose must be verified'],
      ['routeVerificationChecked', 'Right route must be verified'],
      ['timeVerificationChecked', 'Right time must be verified'],
    ] as const;
    for (const [key, msg] of checks) {
      if (val[key] !== true) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: msg });
      }
    }
  } else if (!val.reason || val.reason.length < 3) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['reason'],
      message: `A clinical reason (at least 3 characters) is required when marking medication as ${val.status}`,
    });
  }
});

const TransferBedSchema = z.object({
  toBedId: z.string().min(1, 'Target bed ID is required'),
  toDepartmentId: z.string().optional(),
  reason: z.string().optional(),
});

const DischargeSummarySchema = z.object({
  finalDiagnosis: z.string().min(1, 'Final diagnosis is required'),
  hospitalCourse: z.string().min(1, 'Hospital course summary is required'),
  dischargeCondition: z.string().default('STABLE'),
  medications: z.string().optional(),
  followUpPlan: z.string().optional(),
});

// =========================================================================
// 1. WARDS, ROOMS & BED BOARD
// =========================================================================

// GET /api/v1/ipd/wards
router.get('/wards', requirePermission('ipd.wards.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const wards = await req.prismaTenant.ward.findMany({
      where: { tenantId },
      include: {
        rooms: true,
        beds: true,
        department: true,
      },
      orderBy: { name: 'asc' },
    });
    res.json({ success: true, data: wards });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/ipd/wards
router.post('/wards', requirePermission('ipd.wards.create'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    let branchId = req.branchId || (req.user as any)?.branchId;
    if (!branchId) {
      const b = await req.prismaTenant.branch.findFirst();
      branchId = b?.id;
    }

    const body = CreateWardSchema.parse(req.body);
    const ward = await req.prismaTenant.ward.create({
      data: {
        tenantId,
        branchId: body.branchId || branchId!,
        departmentId: body.departmentId,
        name: body.name,
        code: body.code,
        wardType: body.wardType,
        capacity: body.capacity,
        floor: body.floor,
        description: body.description,
      },
    });

    res.status(201).json({ success: true, data: ward });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/ipd/beds
router.get('/beds', requirePermission('ipd.beds.read'), async (req, res, next) => {
  try {
    const { wardId, status, bedType } = req.query;
    const where: any = {};
    if (wardId) where.wardId = String(wardId);
    if (status) where.status = String(status);
    if (bedType) where.bedType = String(bedType);

    const beds = await req.prismaTenant.bed.findMany({
      where,
      include: {
        ward: true,
        room: true,
        allocations: {
          where: { status: 'ACTIVE' },
          include: {
            admission: {
              include: {
                patient: { select: { id: true, mrn: true, firstName: true, lastName: true, gender: true, dateOfBirth: true } },
                attendingDoctor: { include: { user: true } },
              },
            },
          },
        },
      },
      orderBy: { bedNumber: 'asc' },
    });

    res.json({ success: true, data: beds });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/ipd/beds
// PATCH /api/v1/ipd/beds/:id/status (housekeeping / maintenance status from the bed board)
// OCCUPIED is set only by admission, transfer and discharge, never by hand.
const BedStatusSchema = z.object({
  status: z.enum(['AVAILABLE', 'CLEANING', 'MAINTENANCE', 'BLOCKED', 'RESERVED']),
});
router.patch(
  '/beds/:id/status',
  requireAnyPermission(['ipd.beds.create', 'ipd.nursing.create', 'ipd.admissions.edit', 'ipd.beds.allocate']),
  async (req, res, next) => {
    try {
      const { status } = BedStatusSchema.parse(req.body);
      const bed = await req.prismaTenant.bed.findFirst({
        where: { id: req.params.id, ward: { tenantId: req.tenantId! } },
        select: { id: true, status: true, bedNumber: true },
      });
      if (!bed) throw AppError.notFound('Bed not found');
      if (bed.status === 'OCCUPIED') {
        throw AppError.conflict(
          `Bed ${bed.bedNumber} is occupied. Discharge or transfer the patient first.`,
          'BED_OCCUPIED'
        );
      }
      const updated = await req.prismaTenant.bed.update({ where: { id: bed.id }, data: { status } });
      if (status === 'AVAILABLE') {
        await req.prismaTenant.housekeepingTask
          .updateMany({
            where: {
              tenantId: req.tenantId!,
              locationRef: bed.id,
              status: { in: ['REQUESTED', 'ASSIGNED', 'IN_PROGRESS'] },
            },
            data: { status: 'COMPLETED', completedTime: new Date() },
          })
          .catch(() => {});
      }
      invalidateAnalyticsCache(req.tenantId!);
      void invalidateTenantCache(req.tenantId!, 'dashboard:sidebar-badges');
      await req.prismaTenant.auditLog
        .create({
          data: {
            tenantId: req.tenantId!,
            userId: req.user!.userId,
            action: 'BED_STATUS_CHANGED',
            entity: 'Bed',
            entityId: bed.id,
            before: { status: bed.status },
            after: { status },
          },
        })
        .catch(() => undefined);
      res.json({ success: true, message: `Bed ${bed.bedNumber} is now ${status}`, data: updated });
    } catch (error) {
      next(error);
    }
  }
);

router.post('/beds', requirePermission('ipd.beds.create'), async (req, res, next) => {
  try {
    const body = CreateBedSchema.parse(req.body);

    // Enforce licensed maxBeds quota if configured on tenant's signed license
    const currentBeds = await req.prismaTenant.bed.count({
      where: { ward: { tenantId: req.tenantId! } },
    });
    await enforceLicenseQuota(req.tenantId!, 'beds', currentBeds);

    const bed = await req.prismaTenant.bed.create({
      data: {
        wardId: body.wardId,
        roomId: body.roomId,
        bedNumber: body.bedNumber,
        bedType: body.bedType,
        status: body.status,
      },
      include: { ward: true, room: true },
    });

    res.status(201).json({ success: true, data: bed });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/ipd/bed-board (Real-time graphical/matrix occupancy overview)
router.get('/bed-board', requirePermission('ipd.beds.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const reqBranchId = req.branchId || (req.query.branchId ? String(req.query.branchId) : undefined);
    const wardWhere: any = { tenantId };
    const admWhere: any = { tenantId };
    if (reqBranchId && reqBranchId !== 'all') {
      wardWhere.branchId = reqBranchId;
      admWhere.branchId = reqBranchId;
    }

    const [wards, activeAdmissionsCount, requestedAdmissionsCount] = await Promise.all([
      req.prismaTenant.ward.findMany({
        where: wardWhere,
        include: {
          beds: {
            orderBy: { bedNumber: 'asc' },
            include: {
              allocations: {
                where: { status: 'ACTIVE' },
                include: {
                  admission: {
                    include: {
                      patient: { select: { id: true, mrn: true, firstName: true, lastName: true, gender: true, bloodGroup: true } },
                      attendingDoctor: { include: { user: true } },
                    },
                  },
                },
              },
            },
          },
        },
        orderBy: { name: 'asc' },
      }),
      req.prismaTenant.admission.count({
        where: { ...admWhere, status: { in: ['ADMITTED', 'TRANSFERRED', 'DISCHARGE_PLANNED'] } },
      }),
      req.prismaTenant.admission.count({
        where: { ...admWhere, status: 'REQUESTED' },
      }),
    ]);

    // Attach latest NEWS2 early-warning score to each occupied bed's admission
    const admissionIds: string[] = [];
    for (const w of wards) {
      for (const b of w.beds) {
        for (const a of b.allocations || []) {
          if (a.admission?.id) admissionIds.push(a.admission.id);
        }
      }
    }
    if (admissionIds.length > 0) {
      const latestAssessments = await req.prismaTenant.nursingAssessment.findMany({
        where: { admissionId: { in: admissionIds }, news2Score: { not: null } },
        orderBy: { createdAt: 'desc' },
        select: { admissionId: true, news2Score: true, news2Risk: true, createdAt: true },
      });
      const latestByAdmission = new Map<string, any>();
      for (const la of latestAssessments) {
        if (!latestByAdmission.has(la.admissionId)) latestByAdmission.set(la.admissionId, la);
      }
      for (const w of wards) {
        for (const b of w.beds) {
          for (const a of b.allocations || []) {
            if (a.admission) {
              (a.admission as any).latestNews2 = latestByAdmission.get(a.admission.id) || null;
              if (a.admission.patient?.bloodGroup) {
                a.admission.patient.bloodGroup =
                  formatBloodGroup(a.admission.patient.bloodGroup) || a.admission.patient.bloodGroup;
              }
            }
          }
        }
      }
    }

    let totalBeds = 0;
    let occupiedBeds = 0;
    let availableBeds = 0;
    let cleaningBeds = 0;
    let maintenanceBeds = 0;
    let reservedBeds = 0;
    let blockedBeds = 0;
    let icuTotalBeds = 0;
    let icuOccupiedBeds = 0;
    let icuAvailableBeds = 0;

    for (const w of wards) {
      for (const b of w.beds) {
        totalBeds++;
        const isIcuBed = w.wardType === 'ICU' || b.bedType === 'ICU' || b.bedType === 'VENTILATOR';
        if (isIcuBed) icuTotalBeds++;
        if (b.status === 'OCCUPIED') {
          occupiedBeds++;
          if (isIcuBed) icuOccupiedBeds++;
        } else if (b.status === 'AVAILABLE') {
          availableBeds++;
          if (isIcuBed) icuAvailableBeds++;
        }
        else if (b.status === 'CLEANING') cleaningBeds++;
        else if (b.status === 'MAINTENANCE') maintenanceBeds++;
        else if (b.status === 'RESERVED') reservedBeds++;
        else if (b.status === 'BLOCKED') blockedBeds++;
      }
    }

    const operationalBeds = Math.max(0, totalBeds - blockedBeds - maintenanceBeds);
    const occupancyRatePercent = totalBeds > 0 ? parseFloat(((occupiedBeds / totalBeds) * 100).toFixed(1)) : 0;

    res.json({
      success: true,
      data: {
        wards,
        totalBeds,
        operationalBeds,
        occupiedBeds,
        availableBeds,
        cleaningBeds,
        maintenanceBeds,
        reservedBeds,
        blockedBeds,
        icuTotalBeds,
        icuOccupiedBeds,
        icuAvailableBeds,
        occupancyRate: occupancyRatePercent,
        activeAdmissionsCount,
        requestedAdmissionsCount,
        metrics: {
          totalBeds,
          operationalBeds,
          occupiedBeds,
          availableBeds,
          cleaningBeds,
          maintenanceBeds,
          reservedBeds,
          blockedBeds,
          icuTotalBeds,
          icuOccupiedBeds,
          icuAvailableBeds,
          activeAdmissionsCount,
          requestedAdmissionsCount,
          occupancyRatePercent,
        },
      },
    });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 2. ADMISSION LIFECYCLE (ADT)
// =========================================================================

// POST /api/v1/ipd/admissions (Request or create Inpatient Admission)
router.post('/admissions', requirePermission('ipd.admissions.create'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    let hospitalId = req.hospitalId || (req.user as any)?.hospitalId;
    let branchId = req.branchId || (req.user as any)?.branchId;

    const body = CreateAdmissionSchema.parse(req.body);

    await assertTenantOwnership(tenantId, {
      patientId: body.patientId,
      doctorId: body.attendingDocId || body.admittingDocId,
      departmentId: body.departmentId,
      bedId: body.bedId,
      hospitalId,
      branchId,
    });

    if (!hospitalId || !branchId) {
      const hospital = await req.prismaTenant.hospital.findFirst({ where: { tenantId } });
      if (!hospital) throw AppError.badRequest('No hospital found for your organization.');
      hospitalId = hospital.id;
      const branch = await req.prismaTenant.branch.findFirst({ where: { hospitalId } });
      if (!branch) throw AppError.badRequest('No branch found for your hospital.');
      branchId = branch.id;
    }

    let doctorId = body.attendingDocId || body.admittingDocId;
    if (!doctorId) {
      const doctor = await req.prismaTenant.doctor.findFirst({
        where: { isActive: true, branch: { hospitalId } },
      });
      if (!doctor) {
        throw AppError.badRequest('A valid attending or admitting doctor is required for admission.');
      }
      doctorId = doctor.id;
    }

    const docRecord = await req.prismaTenant.doctor.findFirst({ where: { id: doctorId } });
    let departmentId = body.departmentId || docRecord?.departmentId;
    if (!departmentId) {
      const dept = await req.prismaTenant.department.findFirst({ where: { branchId } });
      departmentId = dept?.id;
    }
    if (!departmentId) {
      const dept = await req.prismaTenant.department.create({
        data: { branchId: branchId!, name: 'General Medicine', code: 'GEN-MED' },
      });
      departmentId = dept.id;
    }

    // Duplicate admission guard for ER source encounter or already-active patient admission
    if (body.sourceEncounterId) {
      const existingLinked = await req.prismaTenant.admission.findFirst({
        where: { tenantId, sourceEncounterId: body.sourceEncounterId },
        select: { id: true, admissionNumber: true },
      });
      if (existingLinked) {
        throw AppError.conflict(
          `An admission (${existingLinked.admissionNumber}) is already linked to this ER encounter.`,
          'DUPLICATE_ADMISSION'
        );
      }
    }
    const activeForPatient = await req.prismaTenant.admission.findFirst({
      where: {
        tenantId,
        patientId: body.patientId,
        status: { in: ['REQUESTED', 'APPROVED', 'ADMITTED', 'TRANSFERRED', 'DISCHARGE_PLANNED'] },
      },
      select: { id: true, admissionNumber: true },
    });
    if (activeForPatient) {
      throw AppError.conflict(
        `Patient already has an active inpatient admission (${activeForPatient.admissionNumber}).`,
        'DUPLICATE_ADMISSION'
      );
    }

    let resolvedReason = body.reason;
    if (body.sourceEncounterId) {
      const srcEnc = await req.prismaTenant.encounter.findFirst({
        where: { id: body.sourceEncounterId, tenantId },
        include: { triageAssessment: true },
      });
      if (!srcEnc) {
        throw AppError.notFound('Source ER encounter not found');
      }
      if (!resolvedReason?.trim() && srcEnc.triageAssessment) {
        resolvedReason = `[ER ${srcEnc.triageAssessment.priority}] ${srcEnc.triageAssessment.chiefComplaint}`;
      }
    }

    // Resolve or create encounter
    let encounterId = body.encounterId;
    if (!encounterId) {
      const enc = await req.prismaTenant.encounter.create({
        data: {
          tenantId,
          hospitalId: hospitalId!,
          branchId: branchId!,
          departmentId,
          doctorId,
          patientId: body.patientId,
          type: 'IPD',
          status: 'IN_PROGRESS',
        },
      });
      encounterId = enc.id;
    }

    const admissionNumber = generateAdmissionNumber();

    const admission = await req.prismaTenant.$transaction(async (tx: any) => {
      if (body.bedId) {
        const targetBed = await tx.bed.findFirst({
          where: { id: body.bedId },
          include: { ward: true },
        });
        if (!targetBed) throw AppError.notFound('Selected bed not found');
        if (branchId && targetBed.ward?.branchId && targetBed.ward.branchId !== branchId) {
          throw AppError.forbidden('Bed belongs to a different hospital branch', 'CROSS_BRANCH_REFERENCE');
        }
        const claimed = await tx.bed.updateMany({
          where: { id: body.bedId, status: 'AVAILABLE' },
          data: { status: 'OCCUPIED' },
        });
        if (claimed.count === 0) {
          throw AppError.conflict(`Bed ${targetBed.bedNumber} is no longer available`, 'BED_CONFLICT');
        }
      }

      const created = await tx.admission.create({
        data: {
          tenantId,
          hospitalId: hospitalId!,
          branchId: branchId!,
          patientId: body.patientId,
          encounterId,
          sourceEncounterId: body.sourceEncounterId || null,
          admissionNumber,
          admissionType: body.sourceEncounterId ? 'EMERGENCY' : body.admissionType,
          admissionSource: body.sourceEncounterId ? 'EMERGENCY' : body.admissionSource,
          reason: resolvedReason || 'Inpatient therapeutic management and observation',
          departmentId,
          admittingDocId: body.admittingDocId || doctorId,
          attendingDocId: doctorId,
          status: body.bedId ? 'ADMITTED' : 'REQUESTED',
          expectedDischargeDate: body.expectedDischargeDate ? new Date(body.expectedDischargeDate) : undefined,
        },
        include: {
          patient: true,
          department: true,
          admittingDoctor: { include: { user: true } },
          attendingDoctor: { include: { user: true } },
          bedAllocations: {
            where: { status: 'ACTIVE' },
            include: { bed: { include: { ward: true } } },
          },
        },
      });

      let resultAdmission: any = created;
      if (body.bedId) {
        const allocation = await tx.bedAllocation.create({
          data: {
            admissionId: created.id,
            bedId: body.bedId,
            allocatedById: userId,
            status: 'ACTIVE',
          },
          include: { bed: { include: { ward: true } } },
        });
        resultAdmission = {
          ...created,
          bedAllocations: [allocation],
        };
      }

      if (body.sourceEncounterId) {
        await tx.encounter.updateMany({
          where: { id: body.sourceEncounterId, tenantId, status: { not: 'COMPLETED' } },
          data: { status: 'COMPLETED', endTime: new Date() },
        });
      }

      if (created.encounterId && created.attendingDocId) {
        const defaultDiet = await tx.dietType.findFirst({
          where: { tenantId, isActive: true },
          orderBy: { createdAt: 'asc' },
          select: { id: true },
        }).catch(() => null);
        if (defaultDiet) {
          await tx.dietOrder.create({
            data: {
              patientId: body.patientId,
              encounterId: created.encounterId,
              dietTypeId: defaultDiet.id,
              doctorId: created.attendingDocId,
              startDate: new Date(),
              status: 'ACTIVE',
            },
          }).catch(() => {});
        }
      }

      await tx.auditLog.create({
        data: {
          tenantId,
          userId,
          action: 'IPD_ADMISSION_CREATED',
          entity: 'Admission',
          entityId: created.id,
          after: {
            admissionNumber,
            patientId: body.patientId,
            bedId: body.bedId || null,
            status: created.status,
          },
        },
      });

      return resultAdmission;
    });

    if (body.bedId) {
      await syncAdmissionBedCharges(req.prismaTenant, admission.id, userId);
      await importOpdPrescriptionsToMar(req.prismaTenant, { tenantId, admission, userId }).catch(() => {});
    }

    invalidateAnalyticsCache(tenantId);

    res.status(201).json({
      success: true,
      message: `Inpatient admission record created with ${admissionNumber}`,
      data: admission,
    });
  } catch (error) {
    next(error);
  }
});

// Shared admission list select & serializer used across IPD Admissions, Overview, Rounds & ICU
export const ADMISSION_LIST_SELECT = {
  id: true,
  tenantId: true,
  hospitalId: true,
  branchId: true,
  patientId: true,
  encounterId: true,
  sourceEncounterId: true,
  departmentId: true,
  attendingDocId: true,
  admissionNumber: true,
  admissionType: true,
  admissionSource: true,
  admissionDate: true,
  expectedDischargeDate: true,
  actualDischargeDate: true,
  status: true,
  reason: true,
  patient: {
    select: {
      id: true,
      mrn: true,
      firstName: true,
      lastName: true,
      gender: true,
      mobile: true,
      bloodGroup: true,
      alerts: {
        where: { isActive: true },
        select: { id: true, alertType: true, description: true, severity: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
        take: 5,
      },
    },
  },
  department: { select: { id: true, name: true } },
  attendingDoctor: {
    select: {
      id: true,
      specialization: true,
      user: { select: { firstName: true, lastName: true } },
    },
  },
  bedAllocations: {
    where: { status: 'ACTIVE' },
    select: {
      id: true,
      bedId: true,
      status: true,
      bed: {
        select: {
          id: true,
          bedNumber: true,
          bedType: true,
          ward: { select: { id: true, name: true } },
          room: { select: { id: true, roomNumber: true } },
        },
      },
    },
  },
  nursingAssessments: {
    orderBy: { createdAt: 'desc' },
    take: 1,
    select: { id: true, news2Score: true, news2Risk: true, vitalSigns: true, createdAt: true },
  },
} as const;

export function serializeAdmission(adm: any) {
  if (!adm) return adm;
  const latest = adm.nursingAssessments?.[0] || null;
  let latestNews2: any = null;
  if (latest) {
    if (latest.news2Score !== null && latest.news2Score !== undefined) {
      latestNews2 = {
        news2Score: latest.news2Score,
        news2Risk: latest.news2Risk || 'LOW',
        createdAt: latest.createdAt,
      };
    } else if (latest.vitalSigns && typeof latest.vitalSigns === 'object') {
      const calc = calculateNews2(latest.vitalSigns as any);
      latestNews2 = {
        news2Score: calc.score,
        news2Risk: calc.risk,
        createdAt: latest.createdAt,
      };
    }
  }
  return {
    ...adm,
    latestNews2,
    patient: adm.patient
      ? {
          ...adm.patient,
          bloodGroup: formatBloodGroup(adm.patient.bloodGroup) || adm.patient.bloodGroup || null,
        }
      : adm.patient,
  };
}

// GET /api/v1/ipd/admissions (List active or historical admissions)
router.get('/admissions', requirePermission('ipd.admissions.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { status, patientId } = req.query;
    const where: any = { tenantId };
    const reqBranchId = req.branchId || (req.query.branchId ? String(req.query.branchId) : undefined);
    if (reqBranchId && reqBranchId !== 'all') where.branchId = reqBranchId;
    if (status) {
      const normalizedStatus = String(status).toUpperCase();
      if (normalizedStatus === 'ACTIVE') {
        where.status = { in: ['ADMITTED', 'REQUESTED', 'TRANSFERRED', 'DISCHARGE_PLANNED'] };
      } else if (normalizedStatus !== 'ALL') {
        where.status = normalizedStatus;
      }
    }
    if (patientId) where.patientId = String(patientId);

    const { page, limit, skip } = parsePagination(req.query, 50, 200);

    const [admissions, total] = await Promise.all([
      req.prismaTenant.admission.findMany({
        where,
        select: ADMISSION_LIST_SELECT,
        orderBy: { admissionDate: 'desc' },
        skip,
        take: limit,
      }),
      req.prismaTenant.admission.count({ where }),
    ]);

    res.json({
      success: true,
      data: admissions.map(serializeAdmission),
      pagination: buildPaginationMeta(page, limit, total),
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/ipd/admissions/:id (Detailed clinical chart bundle)
router.get('/admissions/:id', requirePermission('ipd.admissions.read'), async (req, res, next) => {
  try {
    const admission = await req.prismaTenant.admission.findFirst({
      where: { id: req.params.id },
      include: {
        patient: {
          include: {
            allergies: { where: { status: 'ACTIVE' } },
            alerts: { where: { isActive: true } },
          },
        },
        department: true,
        attendingDoctor: { include: { user: true } },
        admittingDoctor: { include: { user: true } },
        bedAllocations: {
          where: { status: 'ACTIVE' },
          include: { bed: { include: { ward: true, room: true } } },
        },
        nursingAssessments: { orderBy: { createdAt: 'desc' } },
        nursingNotes: { orderBy: { createdAt: 'desc' }, take: 10 },
        doctorRounds: { orderBy: { createdAt: 'desc' }, include: { doctor: { include: { user: true } } } },
        intakeOutputs: { orderBy: { recordedAt: 'desc' }, take: 20 },
        medicationOrders: {
          include: {
            administrations: { orderBy: { scheduledTime: 'desc' }, take: 10 },
          },
        },
        carePlans: { include: { items: true } },
        dischargePlan: true,
        dischargeSummary: true,
      },
    });

    if (!admission) throw AppError.notFound('Admission record not found');

    res.json({ success: true, data: admission });
  } catch (error) {
    next(error);
  }
});

export async function syncAdmissionBedCharges(prismaTenant: any, admissionId: string, userId: string) {
  try {
    const adm = await prismaTenant.admission.findFirst({
      where: { id: admissionId },
      include: {
        bedAllocations: { include: { bed: { include: { ward: true } } } },
      },
    });
    if (!adm || !adm.encounterId || !adm.bedAllocations?.length) return;
    const nowMs = Date.now();
    for (const alloc of adm.bedAllocations) {
      const startMs = new Date(alloc.startTime || adm.admissionDate || nowMs).getTime();
      const endMs = alloc.endTime ? new Date(alloc.endTime).getTime() : nowMs;
      const days = Math.max(1, Math.ceil(Math.max(1, endMs - startMs) / 86_400_000));
      const bedType = String(alloc.bed?.bedType || '').toUpperCase();
      const wardType = String(alloc.bed?.ward?.wardType || '').toUpperCase();
      const isIcu = bedType === 'ICU' || bedType === 'VENTILATOR' || wardType === 'ICU';
      const isPrivate = wardType === 'PRIVATE';
      const chargeCode = isIcu ? 'IPD-ICU-DAY' : isPrivate ? 'IPD-PRIVATE-BED-DAY' : 'IPD-BED-DAY';
      const unitPrice = isIcu ? 4500 : isPrivate ? 2500 : 1200;
      const bedLabel = `${alloc.bed?.ward?.name || 'Ward'} / ${alloc.bed?.bedNumber || 'Bed'}`;
      for (let d = 1; d <= days; d++) {
        await chargeCaptureService.postCharge({
          tenantId: adm.tenantId,
          hospitalId: adm.hospitalId,
          branchId: adm.branchId,
          patientId: adm.patientId,
          encounterId: adm.encounterId,
          chargeCode,
          description: `${isIcu ? 'ICU Bed' : 'Inpatient Bed'} Charge — ${bedLabel} (Day ${d})`,
          quantity: 1,
          unitPrice,
          sourceModule: 'IPD',
          sourceReferenceId: `ipd-bed:${alloc.id}:day:${d}`,
          createdById: userId,
        });
      }
    }
  } catch {
    // Non-fatal if billing module is disabled or charge capture skips
  }
}

// POST /api/v1/ipd/admissions/:id/allocate-bed
router.post('/admissions/:id/allocate-bed', requireAnyPermission(['ipd.admissions.edit', 'ipd.beds.allocate']), async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const body = AllocateBedSchema.parse(req.body);

    const admission = await req.prismaTenant.admission.findFirst({
      where: { id: req.params.id },
      include: { bedAllocations: { where: { status: 'ACTIVE' } } },
    });
    if (!admission) throw AppError.notFound('Admission not found');
    if (admission.status === 'DISCHARGED' || admission.status === 'CANCELLED') {
      throw AppError.badRequest(`Cannot allocate bed for ${admission.status} admission`);
    }

    const bed = await req.prismaTenant.bed.findFirst({
      where: { id: body.bedId },
      include: { ward: true },
    });
    if (!bed) throw AppError.notFound('Bed not found');
    if (admission.branchId && bed.ward?.branchId && bed.ward.branchId !== admission.branchId) {
      throw AppError.forbidden(
        'Bed belongs to a different hospital branch than this admission.',
        'CROSS_BRANCH_REFERENCE'
      );
    }
    if (bed.status !== 'AVAILABLE') {
      throw AppError.badRequest(`Bed ${bed.bedNumber} is currently ${bed.status}`);
    }

    const { allocation, updatedAdmission } = await req.prismaTenant.$transaction(async (tx: any) => {
      const claimedBed = await tx.bed.updateMany({
        where: { id: bed.id, status: 'AVAILABLE' },
        data: { status: 'OCCUPIED' },
      });
      if (claimedBed.count === 0) {
        throw AppError.conflict(`Bed ${bed.bedNumber} is no longer available`, 'BED_CONFLICT');
      }

      // Release any previous active bed
      for (const alloc of admission.bedAllocations) {
        await tx.bedAllocation.update({
          where: { id: alloc.id },
          data: { status: 'RELEASED', endTime: new Date(), releasedById: userId },
        });
        await tx.bed.update({
          where: { id: alloc.bedId },
          data: { status: 'AVAILABLE' },
        });
      }

      // Create new allocation
      const createdAlloc = await tx.bedAllocation.create({
        data: {
          admissionId: admission.id,
          bedId: bed.id,
          allocatedById: userId,
          status: 'ACTIVE',
          reason: body.reason,
        },
        include: { bed: { include: { ward: true } } },
      });

      await tx.housekeepingTask.updateMany({
        where: {
          tenantId: req.tenantId!,
          locationRef: bed.id,
          status: { in: ['REQUESTED', 'ASSIGNED', 'IN_PROGRESS'] },
        },
        data: { status: 'COMPLETED', completedTime: new Date() },
      });

      const updatedAdm = await tx.admission.update({
        where: { id: admission.id },
        data: { status: 'ADMITTED' },
        include: {
          patient: true,
          bedAllocations: { where: { status: 'ACTIVE' }, include: { bed: { include: { ward: true } } } },
        },
      });

      return { allocation: createdAlloc, updatedAdmission: updatedAdm };
    });

    await syncAdmissionBedCharges(req.prismaTenant, admission.id, userId);
    await importOpdPrescriptionsToMar(req.prismaTenant, {
      tenantId: req.tenantId!,
      admission: updatedAdmission,
      userId,
    }).catch(() => {});

    res.json({
      success: true,
      message: `Bed ${bed.bedNumber} in ${bed.ward.name} allocated to admission`,
      data: { admission: updatedAdmission, allocation },
    });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 3. NURSING ASSESSMENTS, VITALS & INTAKE/OUTPUT
// =========================================================================

// GET /api/v1/ipd/nursing-worklist
router.get('/nursing-worklist', requirePermission('ipd.nursing.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const admissions = await req.prismaTenant.admission.findMany({
      where: {
        tenantId,
        status: { in: ['ADMITTED', 'TRANSFERRED', 'DISCHARGE_PLANNED'] },
        ...(req.branchId ? { branchId: req.branchId } : {}),
      },
      include: {
        patient: {
          include: {
            alerts: { where: { isActive: true } },
            allergies: { where: { status: 'ACTIVE' } }
          }
        },
        bedAllocations: {
          where: { status: 'ACTIVE' },
          include: { bed: { include: { ward: true, room: true } } }
        },
        medicationOrders: {
          where: { status: 'ACTIVE' },
          include: {
            administrations: {
              where: { status: { in: ['SCHEDULED', 'DELAYED'] } },
              orderBy: { scheduledTime: 'asc' }
            }
          }
        },
        nursingNotes: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          include: { nurse: { select: { firstName: true, lastName: true } } }
        },
        nursingAssessments: {
          where: {
            OR: [{ news2Score: { not: null } }, { vitalSigns: { not: null } }],
          },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { id: true, news2Score: true, news2Risk: true, vitalSigns: true, createdAt: true },
        },
        inpatientOrders: {
          where: { status: { in: ['ORDERED', 'IN_PROGRESS'] } }
        }
      },
      orderBy: { admissionDate: 'desc' }
    });

    const enriched = admissions.map((adm: any) => {
      const latest = adm.nursingAssessments?.[0] || null;
      let latestNews2: any = null;
      if (latest) {
        if (latest.news2Score !== null && latest.news2Score !== undefined) {
          latestNews2 = { news2Score: latest.news2Score, news2Risk: latest.news2Risk || 'LOW', createdAt: latest.createdAt };
        } else if (latest.vitalSigns && typeof latest.vitalSigns === 'object') {
          const calc = calculateNews2(latest.vitalSigns as any);
          latestNews2 = { news2Score: calc.score, news2Risk: calc.risk, createdAt: latest.createdAt };
        }
      }
      return { ...adm, latestNews2 };
    });

    res.json({ success: true, data: enriched });
  } catch (error) {
    next(error);
  }
});

const recentNursingAssessmentCache = new Map<string, { assessmentId: string; expiresAt: number }>();
const inFlightNursingAssessments = new Map<string, Promise<{ assessment: any; news2: ReturnType<typeof calculateNews2> | null }>>();

function normalizeVitalsForDedupe(v: any): string {
  if (!v || typeof v !== 'object') return '{}';
  return JSON.stringify({
    respRate: v.respRate ?? null,
    spo2: v.spo2 ?? null,
    spo2Scale: v.spo2Scale ?? 'SCALE_1',
    onOxygen: Boolean(v.onOxygen),
    bpSystolic: v.bpSystolic ?? null,
    bpDiastolic: v.bpDiastolic ?? null,
    pulse: v.pulse ?? null,
    temperature: v.temperature ?? null,
    consciousness: v.consciousness ?? 'ALERT',
  });
}

// POST /api/v1/ipd/admissions/:id/nursing-assessments
router.post('/admissions/:id/nursing-assessments', requirePermission('ipd.nursing.create'), async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const body = NursingAssessmentSchema.parse(req.body);

    const admission = await req.prismaTenant.admission.findFirst({ where: { id: req.params.id } });
    if (!admission) throw AppError.notFound('Admission not found');

    const news2 = body.vitals ? calculateNews2(body.vitals) : null;
    const news2Payload = news2
      ? {
          score: news2.score,
          risk: news2.risk,
          redFlag: news2.redFlag,
          redFlagParameters: news2.redFlagParameters,
          escalationAlert: news2.escalationAlert,
          spo2Scale: news2.spo2Scale,
          components: news2.components,
        }
      : null;
    const now = Date.now();

    // Prune expired idempotency entries
    for (const [k, entry] of recentNursingAssessmentCache.entries()) {
      if (entry.expiresAt <= now) recentNursingAssessmentCache.delete(k);
    }

    const idempCacheKey = body.idempotencyKey ? `${admission.id}:${body.idempotencyKey}` : null;
    if (idempCacheKey) {
      const cached = recentNursingAssessmentCache.get(idempCacheKey);
      if (cached && cached.expiresAt > now) {
        const existing = await req.prismaTenant.nursingAssessment.findFirst({
          where: { id: cached.assessmentId, admissionId: admission.id },
          include: { nurse: { select: { firstName: true, lastName: true } } },
        });
        if (existing) {
          return res.status(200).json({
            success: true,
            deduplicated: true,
            data: { ...existing, news2: news2Payload },
          });
        }
      }
    }

    const dedupeFlightKey =
      idempCacheKey ??
      `${admission.id}:${userId}:${news2 ? news2.score : 'none'}:${normalizeVitalsForDedupe(body.vitals)}`;

    const inFlight = inFlightNursingAssessments.get(dedupeFlightKey);
    if (inFlight) {
      const result = await inFlight;
      return res.status(200).json({
        success: true,
        deduplicated: true,
        data: { ...result.assessment, news2: news2Payload },
      });
    }

    // DB-level deduplication for same admission + recent timestamp window + matching score & vitals
    const refMs = body.recordedAt ? new Date(body.recordedAt).getTime() : now;
    const windowStart = new Date(refMs - 60_000);
    const windowEnd = new Date(refMs + 60_000);
    const recentMatches = await req.prismaTenant.nursingAssessment.findMany({
      where: {
        admissionId: admission.id,
        news2Score: news2 ? news2.score : null,
        createdAt: { gte: windowStart, lte: windowEnd },
      },
      orderBy: { createdAt: 'desc' },
      take: 5,
      include: { nurse: { select: { firstName: true, lastName: true } } },
    });

    const targetVitalsKey = normalizeVitalsForDedupe(body.vitals);
    const dbDuplicate = recentMatches.find(
      (item: any) => normalizeVitalsForDedupe(item.vitalSigns) === targetVitalsKey
    );
    if (dbDuplicate) {
      if (news2 && (news2.score >= 7 || news2.redFlag)) {
        await triggerNews2EscalationAlert({
          prismaTenant: req.prismaTenant,
          tenantId: req.tenantId!,
          patientId: admission.patientId,
          userId,
          news2,
          source: 'IPD_NURSING',
          admissionId: admission.id,
        });
      } else if (news2) {
        await resolveNormalizedNews2Alerts({
          prismaTenant: req.prismaTenant,
          tenantId: req.tenantId!,
          patientId: admission.patientId,
        });
      }
      if (idempCacheKey) {
        recentNursingAssessmentCache.set(idempCacheKey, {
          assessmentId: dbDuplicate.id,
          expiresAt: now + 5 * 60_000,
        });
      }
      return res.status(200).json({
        success: true,
        deduplicated: true,
        data: { ...dbDuplicate, news2: news2Payload },
      });
    }

    const createPromise = (async () => {
      const derivedCondition =
        (news2?.risk === 'HIGH' || (news2 && (news2.score >= 7 || news2.redFlag))) &&
        (!body.generalCondition || body.generalCondition === 'STABLE')
          ? 'CRITICAL / HIGH RISK'
          : (news2?.risk === 'MEDIUM' || (news2 && news2.score >= 5)) &&
              (!body.generalCondition || body.generalCondition === 'STABLE')
            ? 'GUARDED / MEDIUM RISK'
            : body.generalCondition || 'Alert and oriented';
      const assessment = await req.prismaTenant.nursingAssessment.create({
        data: {
          admissionId: admission.id,
          nurseId: userId,
          vitalSigns: body.vitals ? (body.vitals as any) : undefined,
          news2Score: news2 ? news2.score : undefined,
          news2Risk: news2 ? news2.risk : undefined,
          generalCondition: derivedCondition,
          painScore: body.painScore ?? 0,
          mobility: body.mobility || 'Independent',
          fallRisk: body.fallRisk || 'LOW',
          nutrition: body.nutrition || 'Normal',
          skinCondition: body.skinCondition || 'Intact',
          mentalStatus: body.mentalStatus || 'Oriented x3',
          notes: body.notes,
        },
        include: { nurse: { select: { firstName: true, lastName: true } } },
      });
      if (news2 && (news2.score >= 7 || news2.redFlag)) {
        await triggerNews2EscalationAlert({
          prismaTenant: req.prismaTenant,
          tenantId: req.tenantId!,
          patientId: admission.patientId,
          userId,
          news2,
          source: 'IPD_NURSING',
          admissionId: admission.id,
        });
      } else if (news2) {
        await resolveNormalizedNews2Alerts({
          prismaTenant: req.prismaTenant,
          tenantId: req.tenantId!,
          patientId: admission.patientId,
        });
      }
      if (idempCacheKey) {
        recentNursingAssessmentCache.set(idempCacheKey, {
          assessmentId: assessment.id,
          expiresAt: Date.now() + 5 * 60_000,
        });
      }
      const nursingTariff = await req.prismaTenant.tariff
        .findFirst({
          where: {
            tenantId: admission.tenantId,
            isActive: true,
            chargeMaster: {
              tenantId: admission.tenantId,
              code: 'IPD-NURSING-OBS',
              isActive: true,
            },
          },
          orderBy: { effectiveFrom: 'desc' },
          select: { unitPrice: true },
        })
        .catch(() => null);
      const nursingUnitPrice =
        nursingTariff?.unitPrice != null ? Number(nursingTariff.unitPrice) : 350;
      const nursingDayKey = new Date().toISOString().slice(0, 10);
      await chargeCaptureService
        .postCharge({
          tenantId: admission.tenantId,
          hospitalId: admission.hospitalId,
          branchId: admission.branchId,
          patientId: admission.patientId,
          encounterId: admission.encounterId,
          chargeCode: 'IPD-NURSING-OBS',
          description: 'Inpatient Nursing Assessment & Monitoring',
          quantity: 1,
          unitPrice: nursingUnitPrice,
          sourceModule: 'IPD',
          sourceReferenceId: `ipd-nursing:${admission.id}:${nursingDayKey}`,
          createdById: userId,
        })
        .catch(() => {});
      return { assessment, news2 };
    })();

    inFlightNursingAssessments.set(dedupeFlightKey, createPromise);
    try {
      const { assessment } = await createPromise;
      invalidateAnalyticsCache(req.tenantId!);
      void invalidateTenantCache(req.tenantId!, 'dashboard:sidebar-badges');
      res.status(201).json({
        success: true,
        data: { ...assessment, news2: news2Payload },
      });
    } finally {
      inFlightNursingAssessments.delete(dedupeFlightKey);
    }
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/ipd/admissions/:id/nursing-assessments
router.get('/admissions/:id/nursing-assessments', requireAnyPermission(['ipd.nursing.read', 'ipd.nursing.create', 'ipd.admissions.read']), async (req, res, next) => {
  try {
    const assessments = await req.prismaTenant.nursingAssessment.findMany({
      where: { admissionId: req.params.id },
      include: { nurse: { select: { firstName: true, lastName: true } } },
      orderBy: { createdAt: 'desc' },
    });
    const enriched = assessments.map((a: any) => {
      if (a.vitalSigns && typeof a.vitalSigns === 'object') {
        const computed = calculateNews2(a.vitalSigns as any);
        return {
          ...a,
          news2Score: a.news2Score ?? computed.score,
          news2Risk: a.news2Risk || computed.risk,
          news2Components: a.news2Components || computed.components,
          escalationAlert: computed.escalationAlert,
        };
      }
      return a;
    });
    res.json({ success: true, data: enriched });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/ipd/admissions/:id/intake-output
router.post('/admissions/:id/intake-output', requirePermission('ipd.nursing.create'), async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const body = IntakeOutputSchema.parse(req.body);

    const admission = await req.prismaTenant.admission.findFirst({ where: { id: req.params.id } });
    if (!admission) throw AppError.notFound('Admission not found');

    const record = await req.prismaTenant.intakeOutputRecord.create({
      data: {
        admissionId: admission.id,
        recordedById: userId,
        type: body.type,
        category: body.category,
        amount: body.amount,
        unit: body.unit,
        notes: body.notes,
      },
    });

    res.status(201).json({ success: true, data: record });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/ipd/admissions/:id/intake-output
router.get('/admissions/:id/intake-output', requireAnyPermission(['ipd.nursing.read', 'ipd.nursing.create', 'ipd.admissions.read']), async (req, res, next) => {
  try {
    const records = await req.prismaTenant.intakeOutputRecord.findMany({
      where: { admissionId: req.params.id },
      orderBy: { recordedAt: 'asc' },
    });
    res.json({ success: true, data: records });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/ipd/admissions/:id/nursing-notes
router.post('/admissions/:id/nursing-notes', requirePermission('ipd.nursing.create'), async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const body = NursingNoteSchema.parse(req.body);

    const admission = await req.prismaTenant.admission.findFirst({ where: { id: req.params.id } });
    if (!admission) throw AppError.notFound('Admission not found');

    const note = await req.prismaTenant.nursingNote.create({
      data: {
        admissionId: admission.id,
        nurseId: userId,
        observation: body.observation,
        intervention: body.intervention,
        response: body.response,
      },
      include: { nurse: { select: { firstName: true, lastName: true } } },
    });

    res.status(201).json({ success: true, data: note });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 4. DOCTOR ROUNDS & CLINICAL CARE PLANS
// =========================================================================

// POST /api/v1/ipd/admissions/:id/rounds
router.post('/admissions/:id/rounds', requirePermission('ipd.rounds.create'), async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const body = DoctorRoundSchema.parse(req.body);

    const admission = await req.prismaTenant.admission.findFirst({ where: { id: req.params.id } });
    if (!admission) throw AppError.notFound('Admission not found');

    let doctorId = body.doctorId;
    if (!doctorId) {
      let doctor = await req.prismaTenant.doctor.findFirst({ where: { userId } });
      if (!doctor) doctor = await req.prismaTenant.doctor.findFirst({ where: { isActive: true } });
      doctorId = doctor?.id || admission.attendingDocId;
    }

    const round = await req.prismaTenant.doctorRound.create({
      data: {
        admissionId: admission.id,
        doctorId: doctorId!,
        clinicalStatus: body.clinicalStatus || 'STABLE',
        progressNote: body.progressNote,
        assessment: body.assessment,
        plan: body.plan,
      },
      include: { doctor: { include: { user: true } } },
    });

    res.status(201).json({ success: true, data: round });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/ipd/admissions/:id/rounds
router.get('/admissions/:id/rounds', requireAnyPermission(['ipd.rounds.read', 'ipd.rounds.create', 'ipd.admissions.read']), async (req, res, next) => {
  try {
    const rounds = await req.prismaTenant.doctorRound.findMany({
      where: { admissionId: req.params.id },
      include: { doctor: { include: { user: true } } },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ success: true, data: rounds });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 5. MEDICATION ORDERS & MAR (5-RIGHTS ADMINISTRATION CHECK)
// =========================================================================

// POST /api/v1/ipd/admissions/:id/medication-orders
router.post('/admissions/:id/medication-orders', requirePermission('ipd.medication.create'), async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const body = MedicationOrderSchema.parse(req.body);

    const admission = await req.prismaTenant.admission.findFirst({ where: { id: req.params.id } });
    if (!admission) throw AppError.notFound('Admission not found');
    assertAdmissionActive(admission, 'prescribe inpatient medications');
    if (admission.status === 'REQUESTED') {
      throw AppError.badRequest(
        'Allocate a bed and confirm inpatient admission (ADMITTED) before ordering MAR medications.',
        'ADMIT_BEFORE_MAR'
      );
    }

    const activeMedOrders = await req.prismaTenant.medicationOrder.findMany({
      where: { admissionId: admission.id, status: 'ACTIVE' },
      select: { id: true, medicationName: true, dose: true, frequency: true },
    });
    const medCore = (raw: string) =>
      String(raw || '')
        .toLowerCase()
        .replace(/\b\d+(\.\d+)?\s*(mg|mcg|g|gm|ml|iu|%)\b/gi, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
    const incomingCore = medCore(body.medicationName);
    const dupOrder = activeMedOrders.find((o: any) => {
      const existingCore = medCore(o.medicationName);
      return (
        existingCore &&
        incomingCore &&
        (existingCore === incomingCore || existingCore.includes(incomingCore) || incomingCore.includes(existingCore))
      );
    });
    const overrideDup = String((req.body as any)?.overrideDuplicateTherapyRationale || '').trim();
    if (dupOrder && overrideDup.length < 5) {
      throw AppError.badRequest(
        `Duplicate therapy warning: "${dupOrder.medicationName} (${dupOrder.dose} ${dupOrder.frequency})" is already active on MAR. Provide overrideDuplicateTherapyRationale (min 5 chars) to proceed.`,
        'DUPLICATE_THERAPY_WARNING'
      );
    }

    const activeAllergies = await req.prismaTenant.patientAllergy.findMany({
      where: { patientId: admission.patientId, status: 'ACTIVE' },
    });
    const medLower = body.medicationName.toLowerCase();
    const matchedAllergies = activeAllergies.filter((al: any) => {
      const allergen = (al.allergen || '').toLowerCase();
      return allergen && (medLower.includes(allergen) || allergen.includes(medLower));
    });
    if (matchedAllergies.length > 0 && (!body.overrideAllergyRationale || body.overrideAllergyRationale.trim().length < 5)) {
      throw AppError.badRequest(
        `Allergy alert: patient has active allergy to ${matchedAllergies.map((a: any) => a.allergen).join(', ')}. Provide overrideAllergyRationale to proceed.`,
        'ALLERGY_CONFLICT'
      );
    }

    let doctorId = body.doctorId;
    if (!doctorId) {
      let doctor = await req.prismaTenant.doctor.findFirst({ where: { userId } });
      if (!doctor) doctor = await req.prismaTenant.doctor.findFirst({ where: { isActive: true } });
      doctorId = doctor?.id || admission.attendingDocId;
    }

    const scheduledTimes = resolveScheduledTimes(body.frequency, body.scheduledTimes);
    const fullOrder = await req.prismaTenant.$transaction(async (tx: any) => {
      const medOrder = await tx.medicationOrder.create({
        data: {
          admissionId: admission.id,
          doctorId: doctorId!,
          medicationName: body.medicationName,
          dose: body.dose,
          route: body.route,
          frequency: body.frequency,
          instructions: body.instructions,
          status: 'ACTIVE',
        },
      });

      for (const scheduledTime of scheduledTimes) {
        await tx.medicationAdministration.create({
          data: {
            orderId: medOrder.id,
            nurseId: userId,
            scheduledTime,
            status: 'SCHEDULED',
          },
        });
      }

      if (admission.encounterId && doctorId) {
        await tx.prescription
          .create({
            data: {
              tenantId: req.tenantId!,
              encounterId: admission.encounterId,
              patientId: admission.patientId,
              doctorId,
              prescriptionNumber: `MAR-RX-${Date.now().toString(36).toUpperCase()}`,
              status: 'ACTIVE',
              notes: `IPD MAR Dispense Request (${admission.admissionNumber})`,
              items: {
                create: [
                  {
                    medicationName: body.medicationName,
                    dosage: body.dose,
                    route: body.route,
                    frequency: body.frequency,
                    duration: 'Inpatient MAR',
                    quantity: Math.max(1, scheduledTimes.length || 1),
                    instructions: body.instructions || 'Inpatient MAR order',
                  },
                ],
              },
            },
          })
          .catch(() => {});
      }

      if (matchedAllergies.length > 0) {
        await tx.auditLog.create({
          data: {
            tenantId: req.tenantId!,
            userId,
            action: 'IPD_ALLERGY_OVERRIDE',
            entity: 'MedicationOrder',
            entityId: medOrder.id,
            after: {
              medicationName: body.medicationName,
              allergens: matchedAllergies.map((a: any) => a.allergen),
              rationale: body.overrideAllergyRationale,
            },
          },
        });
      }

      return tx.medicationOrder.findFirst({
        where: { id: medOrder.id },
        include: { administrations: true, doctor: { include: { user: true } } },
      });
    });

    invalidateAnalyticsCache(req.tenantId!);
    void invalidateTenantCache(req.tenantId!, 'dashboard:sidebar-badges');

    res.status(201).json({ success: true, data: fullOrder });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/ipd/admissions/:id/opd-prescriptions-preview
router.get('/admissions/:id/opd-prescriptions-preview', requireAnyPermission(['ipd.medication.create', 'ipd.medication.read', 'ipd.admissions.edit']), async (req, res, next) => {
  try {
    const admission = await req.prismaTenant.admission.findFirst({
      where: { id: req.params.id },
      include: { medicationOrders: { where: { status: 'ACTIVE' } } },
    });
    if (!admission) throw AppError.notFound('Admission not found');

    const encounterFilter = admission.sourceEncounterId
      ? { OR: [{ encounterId: admission.sourceEncounterId }, { patientId: admission.patientId }] }
      : { patientId: admission.patientId };

    const signedPrescriptions = await req.prismaTenant.prescription.findMany({
      where: {
        ...encounterFilter,
        status: { in: ['SIGNED', 'DISPENSED', 'PARTIALLY_DISPENSED'] },
        createdAt: { gte: new Date(Date.now() - 14 * 86_400_000) },
      },
      include: {
        items: true,
        doctor: { include: { user: { select: { firstName: true, lastName: true } } } },
      },
      orderBy: { createdAt: 'desc' },
      take: 5,
    });

    const activeAllergies = await req.prismaTenant.patientAllergy.findMany({
      where: { patientId: admission.patientId, status: 'ACTIVE' },
    });

    const normCore = (raw: string) =>
      String(raw || '')
        .toLowerCase()
        .replace(/\b\d+(\.\d+)?\s*(mg|mcg|g|gm|ml|iu|%)\b/gi, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();

    const previewItems: any[] = [];
    for (const rx of signedPrescriptions) {
      const prescriberName = rx.doctor?.user
        ? `Dr. ${rx.doctor.user.firstName} ${rx.doctor.user.lastName}`.trim()
        : 'Prescribing Doctor';
      for (const item of rx.items || []) {
        const drugName = String(item.drugName || '').trim();
        if (!drugName) continue;
        const dose = String(item.dosage || 'As prescribed').trim();
        const frequency = String(item.frequency || 'OD').toUpperCase();
        const exactExists = (admission.medicationOrders || []).some(
          (o: any) =>
            String(o.medicationName || '').trim().toLowerCase() === drugName.toLowerCase() &&
            String(o.dose || '').trim().toLowerCase() === dose.toLowerCase() &&
            String(o.frequency || '').trim().toUpperCase() === frequency
        );
        const duplicateTherapy =
          !exactExists &&
          (admission.medicationOrders || []).find((o: any) => normCore(o.medicationName) === normCore(drugName));
        const allergyConflict = activeAllergies.find((al: any) => {
          const allergen = String(al.allergen || '').toLowerCase();
          return allergen && (drugName.toLowerCase().includes(allergen) || allergen.includes(drugName.toLowerCase()));
        });
        previewItems.push({
          prescriptionId: rx.id,
          prescriptionNumber: rx.prescriptionNumber || rx.id,
          prescriberName,
          drugName,
          dose,
          route: item.route || 'ORAL',
          frequency,
          duration: item.duration || null,
          instructions: item.instructions || null,
          exactExists,
          duplicateTherapyWith: duplicateTherapy
            ? `${duplicateTherapy.medicationName} (${duplicateTherapy.dose} ${duplicateTherapy.frequency})`
            : null,
          allergyConflict: allergyConflict ? allergyConflict.allergen : null,
          eligible: !exactExists && !allergyConflict,
        });
      }
    }

    res.json({ success: true, data: previewItems });
  } catch (error) {
    next(error);
  }
});

async function importOpdPrescriptionsToMar(
  db: any,
  opts: { tenantId: string; admission: any; userId: string }
): Promise<{ createdOrders: any[]; skippedAllergies: string[]; eligibilityReason: string }> {
  const { tenantId, admission, userId } = opts;
  const encounterFilter = admission.sourceEncounterId
    ? { OR: [{ encounterId: admission.sourceEncounterId }, { patientId: admission.patientId }] }
    : { patientId: admission.patientId };

  const signedPrescriptions = await db.prescription.findMany({
    where: {
      ...encounterFilter,
      status: { in: ['SIGNED', 'DISPENSED', 'PARTIALLY_DISPENSED'] },
      createdAt: { gte: new Date(Date.now() - 14 * 86_400_000) },
    },
    include: { items: true },
    orderBy: { createdAt: 'desc' },
    take: 5,
  });

  const activeAllergies = await db.patientAllergy.findMany({
    where: { patientId: admission.patientId, status: 'ACTIVE' },
    select: { allergen: true, severity: true, reaction: true, status: true },
  });

  const normMedSig = (name: any, dose: any, freq: any) =>
    `${String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '')}|${String(dose || '').toLowerCase().replace(/[^a-z0-9]/g, '')}|${String(freq || '').trim().toUpperCase()}`;

  const existingActiveOrders = await db.medicationOrder.findMany({
    where: { admissionId: admission.id, status: 'ACTIVE' },
    orderBy: { createdAt: 'asc' },
    select: { id: true, medicationName: true, dose: true, frequency: true },
  });

  const existingSignatures = new Set<string>();
  const duplicateOrderIds: string[] = [];
  for (const o of existingActiveOrders) {
    const s = normMedSig(o.medicationName, o.dose, o.frequency);
    if (existingSignatures.has(s)) {
      duplicateOrderIds.push(o.id);
    } else {
      existingSignatures.add(s);
    }
  }
  if (duplicateOrderIds.length > 0) {
    await db.medicationOrder.updateMany({
      where: { id: { in: duplicateOrderIds } },
      data: { status: 'DISCONTINUED' },
    });
    await db.auditLog.create({
      data: {
        tenantId,
        userId,
        action: 'MAR_DUPLICATE_AUTO_STOPPED',
        entity: 'Admission',
        entityId: admission.id,
        after: { discontinuedOrderIds: duplicateOrderIds },
      },
    }).catch(() => {});
  }

  const createdOrders: any[] = [];
  const skippedAllergies: string[] = [];

  for (const rx of signedPrescriptions) {
    for (const item of rx.items || []) {
      const baseName = String(item.medicationName || item.drugName || '').trim();
      if (!baseName) continue;
      const strength = String(item.strength || '').trim();
      const fullMedName =
        strength && !baseName.toLowerCase().includes(strength.toLowerCase())
          ? `${baseName} ${strength}`
          : baseName;
      const dose = String(item.dosage || strength || 'As prescribed').trim();
      const freq = String(item.frequency || 'OD').trim().toUpperCase();
      const sig = normMedSig(fullMedName, dose, freq);
      if (existingSignatures.has(sig)) continue;

      const conflicts = findAllergyConflicts([fullMedName], activeAllergies);
      if (conflicts.length > 0) {
        skippedAllergies.push(`${fullMedName} (allergy: ${conflicts[0].allergen})`);
        continue;
      }

      const scheduledTimes = resolveScheduledTimes(freq);
      const created = await db.$transaction(async (tx: any) => {
        const medOrder = await tx.medicationOrder.create({
          data: {
            admissionId: admission.id,
            doctorId: rx.doctorId || admission.attendingDocId,
            medicationName: fullMedName,
            dose,
            route: item.route || 'ORAL',
            frequency: freq,
            instructions: item.instructions || `Imported from OPD Rx (${rx.prescriptionNumber || rx.id})`,
            status: 'ACTIVE',
          },
        });
        for (const scheduledTime of scheduledTimes) {
          await tx.medicationAdministration.create({
            data: {
              orderId: medOrder.id,
              nurseId: userId,
              scheduledTime,
              status: 'SCHEDULED',
            },
          });
        }
        await tx.auditLog.create({
          data: {
            tenantId,
            userId,
            action: 'MAR_OPD_RX_IMPORTED',
            entity: 'MedicationOrder',
            entityId: medOrder.id,
            after: {
              admissionId: admission.id,
              prescriptionId: rx.id,
              medicationName: fullMedName,
              dose,
              frequency: freq,
            },
          },
        });
        return medOrder;
      });
      existingSignatures.add(sig);
      createdOrders.push(created);
    }
  }

  const eligibilityReason =
    createdOrders.length > 0
      ? `Imported ${createdOrders.length} signed/dispensed OPD medication(s) to IPD MAR.`
      : signedPrescriptions.length === 0
        ? 'No signed or dispensed OPD prescriptions found for this patient in the last 14 days.'
        : skippedAllergies.length > 0
          ? `Eligible OPD medications were skipped due to active allergy conflicts: ${skippedAllergies.join(', ')}.`
          : 'All items from recent signed/dispensed OPD prescriptions are already active on IPD MAR.';

  return { createdOrders, skippedAllergies, eligibilityReason };
}

// POST /api/v1/ipd/admissions/:id/import-opd-prescriptions
router.post('/admissions/:id/import-opd-prescriptions', requireAnyPermission(['ipd.medication.create', 'ipd.admissions.edit', 'ipd.nursing.administer']), async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const admission = await req.prismaTenant.admission.findFirst({
      where: { id: req.params.id },
      include: { medicationOrders: { where: { status: 'ACTIVE' } } },
    });
    if (!admission) throw AppError.notFound('Admission not found');
    assertAdmissionActive(admission, 'import outpatient prescriptions to MAR');
    if (admission.status === 'REQUESTED') {
      throw AppError.badRequest(
        'Allocate a bed and confirm inpatient admission (ADMITTED) before importing medications to MAR.',
        'ADMIT_BEFORE_MAR'
      );
    }

    const { createdOrders, skippedAllergies, eligibilityReason } = await importOpdPrescriptionsToMar(
      req.prismaTenant,
      { tenantId: req.tenantId!, admission, userId }
    );

    invalidateAnalyticsCache(req.tenantId!);
    void invalidateTenantCache(req.tenantId!, 'dashboard:sidebar-badges');

    res.status(201).json({
      success: true,
      message: eligibilityReason,
      data: { createdOrders, skippedAllergies, eligibilityReason },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/ipd/admissions/:id/medication-orders
router.get('/admissions/:id/medication-orders', requirePermission('ipd.medication.read'), async (req, res, next) => {
  try {
    const orders = await req.prismaTenant.medicationOrder.findMany({
      where: { admissionId: req.params.id },
      include: {
        administrations: {
          orderBy: { scheduledTime: 'asc' },
          include: { nurse: { select: { id: true, firstName: true, lastName: true } } },
        },
        doctor: { include: { user: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    res.json({ success: true, data: orders });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/ipd/admissions/:id/mar (Medication Administration Record)
router.get('/admissions/:id/mar', requirePermission('ipd.medication.read'), async (req, res, next) => {
  try {
    const admission = await req.prismaTenant.admission.findFirst({
      where: { id: req.params.id },
      include: {
        patient: true,
        medicationOrders: {
          orderBy: { createdAt: 'desc' },
          include: {
            administrations: {
              orderBy: { scheduledTime: 'asc' },
              include: { nurse: { select: { id: true, firstName: true, lastName: true } } },
            },
            doctor: { include: { user: true } },
          },
        },
      },
    });

    if (!admission) throw AppError.notFound('Admission not found');

    res.json({ success: true, data: admission.medicationOrders });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/ipd/mar/:administrationId/administer (5-Rights Check & Drug Execution)
router.post('/mar/:administrationId/administer', requirePermission('ipd.nursing.administer'), async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const body = AdministerMarSchema.parse(req.body);

    const requestedTimeRaw = body.actualTime || body.administeredAt;
    if (requestedTimeRaw) {
      const parsedTime = new Date(requestedTimeRaw);
      if (Number.isNaN(parsedTime.getTime()) || parsedTime.getTime() < Date.now() - 15 * 60 * 1000) {
        throw AppError.badRequest(
          'MAR doses cannot be backdated. Administration time is recorded using current server time.',
          'MAR_BACKDATE_FORBIDDEN'
        );
      }
      if (parsedTime.getTime() > Date.now() + 5 * 60 * 1000) {
        throw AppError.badRequest(
          'MAR doses cannot be recorded with a future time. Administration time is recorded using current server time.',
          'MAR_FUTURE_TIME_BLOCKED'
        );
      }
    }

    let adminRecord = await req.prismaTenant.medicationAdministration.findFirst({
      where: { id: req.params.administrationId },
      include: { order: { include: { admission: { include: { patient: true } } } } },
    });

    if (adminRecord) {
      assertAdmissionActive(adminRecord.order.admission, 'record medication administration');
    } else {
      // Support passing medicationOrderId: pick next pending SCHEDULED/DELAYED task in chronological order
      const medOrder = await req.prismaTenant.medicationOrder.findFirst({
        where: { id: req.params.administrationId },
        include: {
          admission: { include: { patient: true } },
          administrations: { orderBy: { scheduledTime: 'asc' } },
        },
      });

      if (medOrder) {
        assertAdmissionActive(medOrder.admission, 'record medication administration');
        if (medOrder.status === 'DISCONTINUED' || medOrder.status === 'CANCELLED') {
          throw AppError.conflict(`Medication order is ${medOrder.status} and cannot be administered`, 'ORDER_INACTIVE');
        }
        const pendingTask = medOrder.administrations.find(
          (a: any) => a.status === 'SCHEDULED' || a.status === 'DELAYED'
        );
        if (pendingTask) {
          adminRecord = { ...pendingTask, order: medOrder } as any;
        } else if (
          /\b(PRN|SOS|AS\s*NEEDED)\b/i.test(medOrder.frequency || '') ||
          medOrder.administrations.length === 0 ||
          body.allowFreshDose === true
        ) {
          // PRN/SOS, unseeded orders, or explicit fresh due-dose charting create an on-demand administration task
          adminRecord = await req.prismaTenant.medicationAdministration.create({
            data: {
              orderId: medOrder.id,
              nurseId: userId,
              scheduledTime: new Date(),
              status: 'SCHEDULED',
            },
            include: { order: { include: { admission: { include: { patient: true } } } } },
          });
        } else {
          throw AppError.conflict(
            'All scheduled doses for this medication order have already been recorded',
            'ALREADY_ADMINISTERED'
          );
        }
      }
    }

    if (!adminRecord) throw AppError.notFound('Medication administration task not found');

    // Prevent duplicate administration of already completed/finalized MAR entries
    if (['GIVEN', 'MISSED', 'WITHHELD'].includes(adminRecord.status)) {
      throw AppError.conflict(
        `Medication dose is already marked as ${adminRecord.status} and cannot be administered again`,
        'ALREADY_ADMINISTERED'
      );
    }

    const verifiedRights =
      body.status === 'GIVEN'
        ? {
            patientVerificationChecked: Boolean(body.patientVerificationChecked),
            medicationVerificationChecked: Boolean(body.medicationVerificationChecked),
            doseVerificationChecked: Boolean(body.doseVerificationChecked),
            routeVerificationChecked: Boolean(body.routeVerificationChecked),
            timeVerificationChecked: Boolean(body.timeVerificationChecked),
          }
        : null;

    let marAllergyWarning: string | null = null;
    if (body.status === 'GIVEN' && adminRecord.order?.admission?.patientId) {
      const activeAllergies = await req.prismaTenant.patientAllergy.findMany({
        where: { patientId: adminRecord.order.admission.patientId, status: 'ACTIVE' },
        select: { allergen: true, severity: true, reaction: true, status: true },
      });
      const conflicts = findAllergyConflicts([adminRecord.order.medicationName], activeAllergies);
      if (conflicts.length > 0) {
        marAllergyWarning = conflicts[0].warning;
        if (!body.overrideAllergyRationale || body.overrideAllergyRationale.trim().length < 5) {
          throw AppError.badRequest(
            `${conflicts[0].warning} Provide clinical override rationale (min 5 chars) to administer.`,
            'ALLERGY_CONFLICT_OVERRIDE_REQUIRED'
          );
        }
      }
    }

    const noteText =
      body.status === 'GIVEN'
        ? `[5-Rights Verified: Patient, Drug, Dose, Route, Time]${body.notes?.trim() ? ` ${body.notes.trim()}` : ''}`
        : `${body.status}: ${body.reason}${body.notes ? ` | ${body.notes}` : ''}`;

    const claim = await req.prismaTenant.medicationAdministration.updateMany({
      where: {
        id: adminRecord.id,
        status: { in: ['SCHEDULED', 'DELAYED'] },
      },
      data: {
        status: body.status,
        actualTime: ['GIVEN', 'MISSED', 'WITHHELD'].includes(body.status) ? new Date() : null,
        nurseId: userId,
        notes: noteText,
      },
    });
    if (claim.count === 0) {
      throw AppError.conflict('Medication administration task was already updated', 'ALREADY_ADMINISTERED');
    }

    const updated = await req.prismaTenant.medicationAdministration.findFirst({
      where: { id: adminRecord.id },
      include: { order: true, nurse: { select: { id: true, firstName: true, lastName: true } } },
    });

    await req.prismaTenant.auditLog.create({
      data: {
        tenantId: req.tenantId!,
        userId,
        action: 'MAR_ADMINISTRATION',
        entity: 'MedicationAdministration',
        entityId: adminRecord.id,
        after: {
          status: body.status,
          reason: body.reason || null,
          verifiedRights,
          allergyConflictWarning: marAllergyWarning,
          overrideAllergyRationale: body.overrideAllergyRationale?.trim() || null,
          verifiedAt: new Date().toISOString(),
        },
      },
    });

    if (body.status === 'GIVEN' && updated?.order?.admissionId) {
      const admForCharge = await req.prismaTenant.admission
        .findFirst({
          where: { id: updated.order.admissionId },
          select: { tenantId: true, hospitalId: true, branchId: true, patientId: true, encounterId: true },
        })
        .catch(() => null);
      if (admForCharge?.encounterId) {
        await chargeCaptureService
          .postCharge({
            tenantId: admForCharge.tenantId,
            hospitalId: admForCharge.hospitalId,
            branchId: admForCharge.branchId,
            patientId: admForCharge.patientId,
            encounterId: admForCharge.encounterId,
            chargeCode: 'IPD-MAR-DOSE',
            description: `Inpatient MAR Dose — ${updated.order?.medicationName || 'Medication'}`,
            quantity: 1,
            unitPrice: 150,
            sourceModule: 'IPD',
            sourceReferenceId: `ipd-mar:${adminRecord.id}`,
            createdById: userId,
          })
          .catch(() => {});
      }
    }

    if (updated?.orderId) {
      const remainingTasks = await req.prismaTenant.medicationAdministration.count({
        where: {
          orderId: updated.orderId,
          status: { in: ['SCHEDULED', 'PENDING'] },
        },
      });
      if (remainingTasks === 0 && (updated.order?.frequency === 'STAT' || updated.order?.status === 'ACTIVE')) {
        await req.prismaTenant.medicationOrder
          .updateMany({
            where: { id: updated.orderId, status: 'ACTIVE' },
            data: { status: 'COMPLETED' },
          })
          .catch(() => {});
      }
    }

    invalidateAnalyticsCache(req.tenantId!);
    void invalidateTenantCache(req.tenantId!, 'dashboard:sidebar-badges');

    res.status(201).json({
      success: true,
      message:
        body.status === 'GIVEN'
          ? 'Medication administered successfully with verified 5-Rights check'
          : `Medication administration recorded as ${body.status}`,
      data: updated,
    });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 6. BED TRANSFERS
// =========================================================================

// POST /api/v1/ipd/admissions/:id/transfer
router.post('/admissions/:id/transfer', requireAnyPermission(['ipd.admissions.edit', 'ipd.beds.allocate']), async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const body = TransferBedSchema.parse(req.body);

    const admission = await req.prismaTenant.admission.findFirst({
      where: { id: req.params.id },
      include: { bedAllocations: { where: { status: 'ACTIVE' } } },
    });
    if (!admission) throw AppError.notFound('Admission not found');
    if (admission.status === 'DISCHARGED' || admission.status === 'CANCELLED') {
      throw AppError.badRequest(`Cannot transfer a ${admission.status} admission`);
    }

    const targetBed = await req.prismaTenant.bed.findFirst({
      where: { id: body.toBedId },
      include: { ward: true },
    });
    if (!targetBed) throw AppError.notFound('Target bed not found');
    if (admission.branchId && targetBed.ward?.branchId && targetBed.ward.branchId !== admission.branchId) {
      throw AppError.forbidden(
        'Target bed belongs to a different hospital branch than this admission.',
        'CROSS_BRANCH_REFERENCE'
      );
    }
    if (targetBed.status !== 'AVAILABLE') {
      throw AppError.badRequest(`Target bed ${targetBed.bedNumber} is not available (${targetBed.status})`);
    }

    if (body.toDepartmentId) {
      await assertTenantOwnership(req.tenantId!, {
        branchId: admission.branchId || targetBed.ward.branchId,
        departmentId: body.toDepartmentId,
      });
    }

    const currentAlloc = admission.bedAllocations[0];
    const fromBedId = currentAlloc?.bedId;

    const { transfer, newAlloc } = await req.prismaTenant.$transaction(async (tx: any) => {
      const claimedBed = await tx.bed.updateMany({
        where: { id: targetBed.id, status: 'AVAILABLE' },
        data: { status: 'OCCUPIED' },
      });
      if (claimedBed.count === 0) {
        throw AppError.conflict(`Target bed ${targetBed.bedNumber} is no longer available`, 'BED_CONFLICT');
      }

      if (currentAlloc) {
        await tx.bedAllocation.update({
          where: { id: currentAlloc.id },
          data: { status: 'RELEASED', endTime: new Date(), releasedById: userId },
        });
        await tx.bed.update({
          where: { id: currentAlloc.bedId },
          data: { status: 'CLEANING' },
        });
      }

      const createdAlloc = await tx.bedAllocation.create({
        data: {
          admissionId: admission.id,
          bedId: targetBed.id,
          allocatedById: userId,
          status: 'ACTIVE',
          reason: body.reason || 'Ward transfer',
        },
      });

      if (body.toDepartmentId && body.toDepartmentId !== admission.departmentId) {
        await tx.admission.update({
          where: { id: admission.id },
          data: { departmentId: body.toDepartmentId },
        });
      }

      const createdTransfer = await tx.transfer.create({
        data: {
          admissionId: admission.id,
          fromBedId,
          toBedId: targetBed.id,
          requestedById: userId,
          approvedById: userId,
          status: 'COMPLETED',
          transferTime: new Date(),
          reason: body.reason,
        },
        include: { fromBed: true, toBed: true },
      });

      return { transfer: createdTransfer, newAlloc: createdAlloc };
    });

    res.json({
      success: true,
      message: `Patient transferred to Bed ${targetBed.bedNumber} (${targetBed.ward.name})`,
      data: { transfer, newAllocation: newAlloc },
    });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 7. DISCHARGE PLANNING, SUMMARY & FINAL CLEARANCE
// =========================================================================

// POST /api/v1/ipd/admissions/:id/discharge-summary
router.post('/admissions/:id/discharge-summary', requirePermission('ipd.admissions.edit'), async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const body = DischargeSummarySchema.parse(req.body);

    const admission = await req.prismaTenant.admission.findFirst({ where: { id: req.params.id } });
    if (!admission) throw AppError.notFound('Admission not found');
    assertAdmissionActive(admission, 'record discharge summary');

    const summary = await req.prismaTenant.dischargeSummary.upsert({
      where: { admissionId: admission.id },
      update: {
        tenantId: admission.tenantId,
        hospitalId: admission.hospitalId,
        patientId: admission.patientId,
        doctorId: admission.attendingDocId,
        finalDiagnosis: body.finalDiagnosis,
        hospitalCourse: body.hospitalCourse,
        dischargeCondition: body.dischargeCondition,
        medications: body.medications,
        followUpPlan: body.followUpPlan,
        completedById: userId,
      },
      create: {
        tenantId: admission.tenantId,
        hospitalId: admission.hospitalId,
        patientId: admission.patientId,
        doctorId: admission.attendingDocId,
        admissionId: admission.id,
        finalDiagnosis: body.finalDiagnosis,
        hospitalCourse: body.hospitalCourse,
        dischargeCondition: body.dischargeCondition,
        medications: body.medications,
        followUpPlan: body.followUpPlan,
        completedById: userId,
      },
    });

    await req.prismaTenant.admission.update({
      where: { id: admission.id },
      data: { status: 'DISCHARGE_PLANNED' },
    });

    res.status(201).json({
      success: true,
      message: 'Discharge summary signed and recorded',
      data: summary,
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/ipd/admissions/:id/discharge-summary
router.get('/admissions/:id/discharge-summary', requirePermission('ipd.admissions.read'), async (req, res, next) => {
  try {
    const summary = await req.prismaTenant.dischargeSummary.findFirst({
      where: { admissionId: req.params.id },
      include: { completedBy: { select: { firstName: true, lastName: true } } },
    });
    res.json({ success: true, data: summary });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/ipd/admissions/:id/billing-clearance
router.get('/admissions/:id/billing-clearance', requirePermission('ipd.admissions.read'), async (req, res, next) => {
  try {
    await syncAdmissionBedCharges(req.prismaTenant, req.params.id, req.user!.userId);
    const admission = await req.prismaTenant.admission.findFirst({
      where: { id: req.params.id },
      include: {
        encounter: { include: { bills: true } },
        medicationOrders: { where: { status: 'ACTIVE' }, include: { administrations: true } },
        dischargeSummary: true,
      },
    });

    if (!admission) throw AppError.notFound('Admission not found');

    const clearance = evaluateDischargeBlockers({
      bills: admission.encounter?.bills || [],
      medicationOrders: admission.medicationOrders || [],
      dischargeSummary: admission.dischargeSummary,
    });

    res.json({
      success: true,
      data: {
        admissionId: admission.id,
        ...clearance,
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/ipd/admissions/:id/discharge (Final discharge & Automated Housekeeping Trigger)
router.post('/admissions/:id/discharge', requirePermission('ipd.admissions.edit'), async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    await syncAdmissionBedCharges(req.prismaTenant, req.params.id, userId);
    const admission = await req.prismaTenant.admission.findFirst({
      where: { id: req.params.id },
      include: {
        bedAllocations: { where: { status: 'ACTIVE' }, include: { bed: { include: { ward: true } } } },
        encounter: { include: { bills: true } },
        medicationOrders: { where: { status: 'ACTIVE' }, include: { administrations: true } },
        dischargeSummary: true,
      },
    });

    if (!admission) throw AppError.notFound('Admission not found');
    assertAdmissionActive(admission, 'discharge patient');

    // Enforce billing clearance, pending MAR doses, and discharge summary strictly on the server
    const clearance = evaluateDischargeBlockers({
      bills: admission.encounter?.bills || [],
      medicationOrders: admission.medicationOrders || [],
      dischargeSummary: admission.dischargeSummary,
    });
    const overrideReason = String(req.body?.overridePolicyReason || req.body?.overrideReason || '').trim();
    const canOverride =
      (req.user?.permissions?.includes('*') || req.user?.permissions?.includes('ipd.admissions.edit')) &&
      overrideReason.length >= 5;
    if (!clearance.canDischarge && !canOverride) {
      return res.status(400).json({
        success: false,
        error: {
          code: clearance.blockers[0]?.code || 'DISCHARGE_BLOCKED',
          message: clearance.blockers.map((b) => b.message).join(' | '),
          blockers: clearance.blockers,
          outstandingBills: clearance.outstandingBills,
          pendingMarOrders: clearance.pendingMarOrders,
        },
      });
    }

    const now = new Date();
    const allocatedBeds = admission.bedAllocations;

    const discharged = await req.prismaTenant.$transaction(async (tx: any) => {
      // Atomically claim admission before releasing beds and creating housekeeping tasks
      const claimed = await tx.admission.updateMany({
        where: { id: admission.id, status: { notIn: ['DISCHARGED', 'CANCELLED'] } },
        data: { status: 'DISCHARGED', actualDischargeDate: now },
      });
      if (claimed.count === 0) {
        throw AppError.conflict('Patient is already discharged or cancelled', 'ALREADY_DISCHARGED');
      }

      // Release all active beds and set to CLEANING
      for (const alloc of allocatedBeds) {
        await tx.bedAllocation.update({
          where: { id: alloc.id },
          data: { status: 'RELEASED', endTime: now, releasedById: userId },
        });

        await tx.bed.update({
          where: { id: alloc.bedId },
          data: { status: 'CLEANING' },
        });

        const branchId = admission.branchId || alloc.bed?.ward?.branchId || req.branchId;
        if (!branchId) {
          throw AppError.badRequest('Cannot schedule terminal cleaning without an admission branch');
        }

        await tx.housekeepingTask.create({
          data: {
            tenantId: req.tenantId!,
            branchId,
            locationRef: alloc.bed.id,
            locationType: 'WARD',
            taskType: 'TERMINAL',
            priority: 'HIGH',
            status: 'REQUESTED',
            requestedTime: now,
          },
        });
      }

      // Close encounter if open
      if (admission.encounterId) {
        await tx.encounter.update({
          where: { id: admission.encounterId },
          data: { status: 'COMPLETED', endTime: now },
        });
      }

      // Mark admission DISCHARGED
      const updatedAdm = await tx.admission.update({
        where: { id: admission.id },
        data: {
          status: 'DISCHARGED',
          actualDischargeDate: now,
        },
        include: {
          patient: true,
          dischargeSummary: true,
        },
      });

      await tx.auditLog.create({
        data: {
          tenantId: req.tenantId!,
          userId: req.user!.userId,
          action: 'IPD_PATIENT_DISCHARGED',
          entity: 'Admission',
          entityId: admission.id,
          before: { status: admission.status },
          after: {
            status: 'DISCHARGED',
            actualDischargeDate: now.toISOString(),
            releasedBeds: allocatedBeds.map((a: any) => a.bed.bedNumber),
            dischargeCondition: req.body?.dischargeCondition || null,
          },
        },
      });

      return updatedAdm;
    });

    invalidateAnalyticsCache(req.tenantId!);
    void invalidateTenantCache(req.tenantId!, 'dashboard:sidebar-badges');
    res.json({
      success: true,
      message: 'Inpatient discharged successfully; bed scheduled for terminal cleaning',
      data: {
        admission: discharged,
        releasedBeds: allocatedBeds.map((a: any) => a.bed.bedNumber),
        housekeepingTriggered: true,
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/ipd/admissions/:id/cancel (Cancel REQUESTED / APPROVED admission with reason)
router.post('/admissions/:id/cancel', requirePermission('ipd.admissions.edit'), async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const reason = String(req.body?.reason || '').trim();
    if (reason.length < 3) {
      throw AppError.badRequest('Cancellation reason (minimum 3 characters) is required', 'CANCEL_REASON_REQUIRED');
    }

    const admission = await req.prismaTenant.admission.findFirst({
      where: { id: req.params.id },
      include: { bedAllocations: { where: { status: 'ACTIVE' } } },
    });
    if (!admission) throw AppError.notFound('Admission not found');
    if (!['REQUESTED', 'APPROVED'].includes(admission.status)) {
      throw AppError.badRequest(
        `Only REQUESTED or APPROVED admissions can be cancelled (current status: ${admission.status}).`,
        'INVALID_ADMISSION_CANCEL_STATE'
      );
    }
    if (admission.bedAllocations?.length > 0) {
      throw AppError.badRequest('Release active bed before cancelling admission');
    }

    const cancelled = await req.prismaTenant.$transaction(async (tx: any) => {
      const updated = await tx.admission.update({
        where: { id: admission.id },
        data: { status: 'CANCELLED' },
      });
      await tx.auditLog.create({
        data: {
          tenantId: req.tenantId!,
          userId,
          action: 'ADMISSION_CANCELLED',
          entity: 'Admission',
          entityId: admission.id,
          before: { status: admission.status },
          after: { status: 'CANCELLED', reason },
        },
      });
      return updated;
    });

    res.json({
      success: true,
      message: 'Admission request cancelled.',
      data: cancelled,
    });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 8. CLINICAL CARE PLANS
// =========================================================================

const CreateCarePlanSchema = z.object({
  problem: z.string().min(1, 'Problem statement is required'),
  goal: z.string().min(1, 'Care goal is required'),
  assignedToId: z.string().optional(),
  targetDate: z.string().optional(),
  items: z
    .array(
      z.object({
        intervention: z.string().min(1),
        frequency: z.string().min(1),
      })
    )
    .optional(),
});

// POST /api/v1/ipd/admissions/:id/care-plans
router.post(
  '/admissions/:id/care-plans',
  requireAnyPermission(['ipd.nursing.create', 'ipd.rounds.create', 'ipd.admissions.edit']),
  async (req, res, next) => {
    try {
      const body = CreateCarePlanSchema.parse(req.body);
      const admission = await req.prismaTenant.admission.findFirst({
        where: { id: req.params.id },
      });
      if (!admission) throw AppError.notFound('Admission not found');
      if (admission.status === 'DISCHARGED' || admission.status === 'CANCELLED') {
        throw AppError.badRequest(`Cannot create care plan for ${admission.status} admission`);
      }
      if (body.assignedToId) {
        const assignee = await req.prismaTenant.user.findFirst({
          where: { id: body.assignedToId },
          select: { id: true },
        });
        if (!assignee) {
          throw AppError.forbidden('Assigned user does not belong to this organization');
        }
      }

      const plan = await req.prismaTenant.carePlan.create({
        data: {
          admissionId: admission.id,
          problem: body.problem,
          goal: body.goal,
          assignedToId: body.assignedToId || req.user!.userId,
          targetDate: body.targetDate ? new Date(body.targetDate) : undefined,
          status: 'ACTIVE',
          items: body.items?.length
            ? {
                create: body.items.map((item) => ({
                  intervention: item.intervention,
                  frequency: item.frequency,
                  status: 'PENDING',
                })),
              }
            : undefined,
        },
        include: { items: true, assignedTo: { select: { id: true, firstName: true, lastName: true } } },
      });

      res.status(201).json({ success: true, data: plan });
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/ipd/admissions/:id/care-plans
router.get(
  '/admissions/:id/care-plans',
  requireAnyPermission(['ipd.nursing.read', 'ipd.admissions.read']),
  async (req, res, next) => {
    try {
      const admission = await req.prismaTenant.admission.findFirst({
        where: { id: req.params.id },
        select: { id: true },
      });
      if (!admission) throw AppError.notFound('Admission not found');

      const plans = await req.prismaTenant.carePlan.findMany({
        where: { admissionId: admission.id },
        include: {
          items: true,
          assignedTo: { select: { id: true, firstName: true, lastName: true } },
        },
        orderBy: { startDate: 'desc' },
      });

      res.json({ success: true, data: plans });
    } catch (error) {
      next(error);
    }
  }
);

const UpdateCarePlanItemSchema = z.object({
  status: z.enum(['PENDING', 'IN_PROGRESS', 'COMPLETED', 'SKIPPED']),
});

// PATCH /api/v1/ipd/care-plans/:planId/items/:itemId
router.patch(
  '/care-plans/:planId/items/:itemId',
  requireAnyPermission(['ipd.nursing.create', 'ipd.admissions.edit']),
  async (req, res, next) => {
    try {
      const body = UpdateCarePlanItemSchema.parse(req.body);
      const item = await req.prismaTenant.carePlanItem.findFirst({
        where: { id: req.params.itemId, carePlanId: req.params.planId },
      });
      if (!item) throw AppError.notFound('Care plan item not found');

      const updated = await req.prismaTenant.carePlanItem.update({
        where: { id: item.id },
        data: { status: body.status },
      });

      res.json({ success: true, data: updated });
    } catch (error) {
      next(error);
    }
  }
);

const DischargePlanSchema = z.object({
  expectedDate: z.string().optional(),
  readiness: z.string().optional(),
  instructions: z.string().optional(),
  status: z.enum(['PLANNED', 'READY', 'COMPLETED']).default('PLANNED'),
});

// GET /api/v1/ipd/admissions/:id/discharge-plan
router.get(
  '/admissions/:id/discharge-plan',
  requirePermission('ipd.admissions.read'),
  async (req, res, next) => {
    try {
      const admission = await req.prismaTenant.admission.findFirst({
        where: { id: req.params.id },
        include: { dischargePlan: { include: { plannedBy: { select: { firstName: true, lastName: true } } } } },
      });
      if (!admission) throw AppError.notFound('Admission not found');
      res.json({ success: true, data: admission.dischargePlan || null });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/ipd/admissions/:id/discharge-plan
router.post(
  '/admissions/:id/discharge-plan',
  requirePermission('ipd.admissions.edit'),
  async (req, res, next) => {
    try {
      const body = DischargePlanSchema.parse(req.body);
      const admission = await req.prismaTenant.admission.findFirst({
        where: { id: req.params.id },
      });
      if (!admission) throw AppError.notFound('Admission not found');
      if (admission.status === 'DISCHARGED' || admission.status === 'CANCELLED') {
        throw AppError.badRequest(`Cannot update discharge plan for ${admission.status} admission`);
      }

      const plan = await req.prismaTenant.dischargePlan.upsert({
        where: { admissionId: admission.id },
        update: {
          expectedDate: body.expectedDate ? new Date(body.expectedDate) : undefined,
          readiness: body.readiness,
          instructions: body.instructions,
          status: body.status,
          plannedById: req.user!.userId,
        },
        create: {
          admissionId: admission.id,
          expectedDate: body.expectedDate ? new Date(body.expectedDate) : null,
          readiness: body.readiness || null,
          instructions: body.instructions || null,
          status: body.status,
          plannedById: req.user!.userId,
        },
      });

      res.status(201).json({ success: true, data: plan });
    } catch (error) {
      next(error);
    }
  }
);

const NurseAssignmentSchema = z.object({
  nurseId: z.string().min(1, 'Nurse user ID is required'),
  wardId: z.string().optional(),
  shiftStart: z.string().min(1),
  shiftEnd: z.string().min(1),
});

// GET /api/v1/ipd/admissions/:id/nurse-assignments
router.get(
  '/admissions/:id/nurse-assignments',
  requireAnyPermission(['ipd.nursing.read', 'ipd.admissions.read']),
  async (req, res, next) => {
    try {
      const admission = await req.prismaTenant.admission.findFirst({
        where: { id: req.params.id },
        select: { id: true, patientId: true },
      });
      if (!admission) throw AppError.notFound('Admission not found');

      const assignments = await req.prismaTenant.nurseAssignment.findMany({
        where: { patientId: admission.patientId, status: 'ACTIVE' },
        include: { nurse: { select: { id: true, firstName: true, lastName: true, email: true } } },
        orderBy: { shiftStart: 'desc' },
      });

      res.json({ success: true, data: assignments });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/ipd/admissions/:id/nurse-assignments
router.post(
  '/admissions/:id/nurse-assignments',
  requirePermission('ipd.nursing.create'),
  async (req, res, next) => {
    try {
      const body = NurseAssignmentSchema.parse(req.body);
      const admission = await req.prismaTenant.admission.findFirst({
        where: { id: req.params.id },
        select: { id: true, patientId: true },
      });
      if (!admission) throw AppError.notFound('Admission not found');

      const nurse = await req.prismaTenant.user.findFirst({
        where: { id: body.nurseId },
        select: { id: true },
      });
      if (!nurse) throw AppError.badRequest('Nurse user not found in this organization', 'TENANT_VIOLATION');

      if (body.wardId) {
        await assertTenantOwnership(req.tenantId!, {
          wardId: body.wardId,
        });
      }

      const assignment = await req.prismaTenant.nurseAssignment.create({
        data: {
          nurseId: body.nurseId,
          patientId: admission.patientId,
          wardId: body.wardId || null,
          shiftStart: new Date(body.shiftStart),
          shiftEnd: new Date(body.shiftEnd),
          status: 'ACTIVE',
        },
        include: { nurse: { select: { id: true, firstName: true, lastName: true } } },
      });

      res.status(201).json({ success: true, data: assignment });
    } catch (error) {
      next(error);
    }
  }
);

export default router;
