import { Router } from 'express';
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
import { getDischargeClearance } from '../services/billingClearanceService';
import { chargeCaptureService } from '../services/chargeCaptureService';
import { findTariffPrice } from '../services/tariffPriceService';
import {
  DischargeBlockedError,
  finalizeAdmissionDischarge,
  maySignAsDoctor,
  mayOverrideDischarge,
} from '../services/dischargeFinalizeService';
import {
  OPEN_ADMISSION_STATUSES,
  assertNoOpenAdmission,
  claimSourceEncounter,
  lockForTransaction,
  lockAdmissionBeds,
  withAdmissionNumber,
} from '../services/admissionService';
import {
  claimBed,
  getBedDailyRates,
  reportBillingFailure,
  saveBedDailyRate,
  syncAdmissionBedCharges,
  vacateBeds,
} from '../services/ipdBedService';
import { getMedicationSupply, MedicationSupply, supplyProblem } from '../services/medicationSupplyService';
import { createPharmacyRequest, pharmacyRequestsOf } from '../services/pharmacyRequestService';
import { notificationService } from '../services/notifications';
import { enforceLicenseQuota } from '../utils/licenseQuota';
import { triggerNews2EscalationAlert, resolveNormalizedNews2Alerts } from '../services/news2AlertService';
import { calculateNews2, formatBloodGroup, findAllergyConflicts } from '@enterprise-hms/types';
import { invalidateAnalyticsCache } from '../services/analyticsService';
import { invalidateTenantCache } from '../utils/tenantCache';
import { DEFAULT_HOSPITAL_TIMEZONE, todayInTimeZone, zonedWallTimeToUtc } from '../utils/hospitalTime';
export { calculateNews2, syncAdmissionBedCharges };

const router = Router();

router.use(authenticateToken);
router.use(requireModule('ipd'));

// Admission changes touch many tables; the database is remote, so allow more than Prisma's default 5 seconds
const TX_OPTIONS = { maxWait: 10_000, timeout: 30_000 };

// =========================================================================
// VALIDATION SCHEMAS
// =========================================================================

const CreateWardSchema = z.object({
  name: z.string().min(1, 'Ward name is required'),
  code: z.string().optional(),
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
  bedNumber: z.string().optional(),
  bedType: z.enum(['REGULAR', 'ICU', 'OXYGEN', 'VENTILATOR', 'ISOLATION']).default('REGULAR'),
  // OCCUPIED is set only by admission and transfer; a bed created as occupied could never be freed
  status: z.enum(['AVAILABLE', 'RESERVED', 'CLEANING', 'MAINTENANCE']).default('AVAILABLE'),
  dailyRate: z.number().min(0).max(1_000_000).optional(),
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

/** The doctor named on the entry: the one given, else the signed-in doctor, else the attending doctor. */
async function resolveTreatingDoctor(req: any, givenDoctorId: string | undefined, admission: any): Promise<string> {
  if (givenDoctorId) {
    await assertTenantOwnership(req.tenantId!, { doctorId: givenDoctorId });
    return givenDoctorId;
  }
  const own = await req.prismaTenant.doctor.findFirst({
    where: { userId: req.user!.userId },
    select: { id: true },
  });
  return own?.id || admission.attendingDocId;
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
  // Giving a dose the pharmacy has not dispensed (ward or emergency stock)
  emergencyOverrideReason: z.string().trim().optional(),
  emergencyAuthorizedByDoctorId: z.string().optional(),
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
    await assertTenantOwnership(tenantId, {
      branchId: body.branchId || branchId,
      departmentId: body.departmentId,
    });
    const targetBranchId = body.branchId || branchId!;
    let wardCode = (body.code || '').trim().toUpperCase();
    if (!wardCode) {
      const words = body.name.trim().toUpperCase().replace(/[^A-Z0-9\s]/g, '').split(/\s+/).filter(Boolean);
      const base =
        words.length >= 2
          ? words.map((w) => w[0]).join('').slice(0, 4)
          : (words[0] || 'WARD').slice(0, 4);
      const existingWards = await req.prismaTenant.ward.findMany({
        where: { branchId: targetBranchId },
        select: { code: true },
      });
      const taken = new Set(existingWards.map((w: any) => String(w.code || '').toUpperCase()));
      wardCode = `${base}-01`;
      let seq = 1;
      while (taken.has(wardCode)) {
        seq++;
        wardCode = `${base}-${String(seq).padStart(2, '0')}`;
      }
    }

    const ward = await req.prismaTenant.ward.create({
      data: {
        tenantId,
        branchId: targetBranchId,
        departmentId: body.departmentId,
        name: body.name,
        code: wardCode,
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

    const rates = await getBedDailyRates(
      req.prismaTenant,
      req.tenantId!,
      beds.map((b: any) => b.id)
    );
    res.json({ success: true, data: beds.map((b: any) => ({ ...b, dailyRate: rates.get(b.id) ?? null })) });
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
      const updated = await req.prismaTenant.$transaction(async (tx: any) => {
        // Not while a patient is being given this bed at the same moment
        const changed = await tx.bed.updateMany({
          where: { id: bed.id, status: bed.status },
          data: { status },
        });
        if (changed.count === 0) {
          throw AppError.conflict(`Bed ${bed.bedNumber} was just changed. Refresh and try again.`, 'BED_CONFLICT');
        }
        // Marking a bed ready certifies that its cleaning is done
        const cleaned =
          status === 'AVAILABLE'
            ? await tx.housekeepingTask.updateMany({
                where: {
                  tenantId: req.tenantId!,
                  locationRef: bed.id,
                  status: { in: ['REQUESTED', 'ASSIGNED', 'IN_PROGRESS'] },
                },
                data: { status: 'COMPLETED', completedTime: new Date() },
              })
            : { count: 0 };
        await tx.auditLog.create({
          data: {
            tenantId: req.tenantId!,
            userId: req.user!.userId,
            action: 'BED_STATUS_CHANGED',
            entity: 'Bed',
            entityId: bed.id,
            before: { status: bed.status },
            after: { status, cleaningTasksCompleted: cleaned.count },
          },
        });
        return { ...bed, status };
      }, TX_OPTIONS);
      invalidateAnalyticsCache(req.tenantId!);
      void invalidateTenantCache(req.tenantId!, 'dashboard:sidebar-badges');
      res.json({ success: true, message: `Bed ${bed.bedNumber} is now ${status}`, data: updated });
    } catch (error) {
      next(error);
    }
  }
);

router.post('/beds', requirePermission('ipd.beds.create'), async (req, res, next) => {
  try {
    const body = CreateBedSchema.parse(req.body);
    await assertTenantOwnership(req.tenantId!, { wardId: body.wardId });
    if (body.roomId) {
      const room = await req.prismaTenant.room.findFirst({
        where: { id: body.roomId, wardId: body.wardId },
        select: { id: true },
      });
      if (!room) throw AppError.badRequest('Room does not belong to the selected ward', 'ROOM_WARD_MISMATCH');
    }

    // Enforce licensed maxBeds quota if configured on tenant's signed license
    const currentBeds = await req.prismaTenant.bed.count({
      where: { ward: { tenantId: req.tenantId! } },
    });
    await enforceLicenseQuota(req.tenantId!, 'beds', currentBeds);

    const bed = await req.prismaTenant.$transaction(async (tx: any) => {
      let resolvedBedNumber = (body.bedNumber || '').trim();
      if (!resolvedBedNumber) {
        const ward = await tx.ward.findFirst({
          where: { id: body.wardId },
          select: { code: true, beds: { select: { bedNumber: true } } },
        });
        const prefix = String(ward?.code || 'BED').trim().toUpperCase();
        const taken = new Set((ward?.beds || []).map((b: any) => String(b.bedNumber || '').toUpperCase()));
        let seq = (ward?.beds?.length || 0) + 1;
        resolvedBedNumber = `${prefix}-${String(seq).padStart(2, '0')}`;
        while (taken.has(resolvedBedNumber.toUpperCase())) {
          seq++;
          resolvedBedNumber = `${prefix}-${String(seq).padStart(2, '0')}`;
        }
      }
      const created = await tx.bed.create({
        data: {
          wardId: body.wardId,
          roomId: body.roomId,
          bedNumber: resolvedBedNumber,
          bedType: body.bedType,
          status: body.status,
        },
        include: { ward: true, room: true },
      });
      if (body.dailyRate) await saveBedDailyRate(tx, req.tenantId!, created.id, body.dailyRate);
      return created;
    }, TX_OPTIONS);

    res.status(201).json({ success: true, data: { ...bed, dailyRate: body.dailyRate || null } });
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

    // The OPD or ER visit this admission comes from must be this patient's own visit
    const sourceEncounter = body.sourceEncounterId
      ? await req.prismaTenant.encounter.findFirst({
          where: { id: body.sourceEncounterId, tenantId },
          include: { triageAssessment: true },
        })
      : null;
    if (body.sourceEncounterId) {
      if (!sourceEncounter) throw AppError.notFound('Source encounter not found');
      if (sourceEncounter.patientId !== body.patientId) {
        throw AppError.badRequest('The source visit belongs to another patient', 'ENCOUNTER_PATIENT_MISMATCH');
      }
    }
    const fromEmergency = sourceEncounter?.type === 'EMERGENCY';

    if (body.encounterId) {
      const given = await req.prismaTenant.encounter.findFirst({
        where: { id: body.encounterId, tenantId },
        select: { patientId: true, status: true },
      });
      if (!given) throw AppError.notFound('Encounter not found');
      if (given.patientId !== body.patientId) {
        throw AppError.badRequest('The encounter belongs to another patient', 'ENCOUNTER_PATIENT_MISMATCH');
      }
      if (given.status === 'COMPLETED' || given.status === 'CANCELLED') {
        throw AppError.badRequest(`Cannot admit on an encounter that is ${given.status}`, 'ENCOUNTER_CLOSED');
      }
    }

    let doctorId = body.attendingDocId || body.admittingDocId || sourceEncounter?.doctorId;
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

    let resolvedReason = body.reason;
    if (!resolvedReason?.trim() && sourceEncounter?.triageAssessment) {
      resolvedReason = `[ER ${sourceEncounter.triageAssessment.priority}] ${sourceEncounter.triageAssessment.chiefComplaint}`;
    }

    // Everything below is one transaction: a failed admission leaves no encounter and no taken bed behind
    const admission = await withAdmissionNumber<any>((admissionNumber) =>
      req.prismaTenant.$transaction(async (tx: any) => {
        await assertNoOpenAdmission(tx, tenantId, body.patientId);
        if (body.sourceEncounterId) {
          await claimSourceEncounter(tx, { tenantId, userId, sourceEncounterId: body.sourceEncounterId });
        }

        let encounterId = body.encounterId;
        if (!encounterId) {
          const enc = await tx.encounter.create({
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

        if (body.bedId) {
          const targetBed = await tx.bed.findFirst({
            where: { id: body.bedId },
            include: { ward: true },
          });
          if (!targetBed) throw AppError.notFound('Selected bed not found');
          if (branchId && targetBed.ward?.branchId && targetBed.ward.branchId !== branchId) {
            throw AppError.forbidden('Bed belongs to a different hospital branch', 'CROSS_BRANCH_REFERENCE');
          }
          await claimBed(tx, targetBed);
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
            admissionType: fromEmergency ? 'EMERGENCY' : body.admissionType,
            admissionSource: fromEmergency ? 'EMERGENCY' : body.admissionSource,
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

        // An OPD visit is closed by the doctor, which also bills the consultation
        let closedSourceEncounter = false;
        if (fromEmergency) {
          const closed = await tx.encounter.updateMany({
            where: { id: body.sourceEncounterId, tenantId, status: { notIn: ['COMPLETED', 'CANCELLED'] } },
            data: { status: 'COMPLETED', endTime: new Date() },
          });
          closedSourceEncounter = closed.count > 0;
        }

        if (created.encounterId && created.attendingDocId) {
          const defaultDiet = await tx.dietType.findFirst({
            where: { tenantId, isActive: true },
            orderBy: { name: 'asc' },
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
            });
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
              encounterId,
              sourceEncounterId: body.sourceEncounterId || null,
              closedSourceEncounter,
              bedId: body.bedId || null,
              status: created.status,
            },
          },
        });

        return resultAdmission;
      }, TX_OPTIONS)
    );

    const billingSync = body.bedId
      ? await syncAdmissionBedCharges(req.prismaTenant, admission.id, userId)
      : undefined;
    if (body.bedId) await importOpdPrescriptionsOnAdmission(req.prismaTenant, { tenantId, admission, userId });

    invalidateAnalyticsCache(tenantId);

    res.status(201).json({
      success: true,
      message: `Inpatient admission record created with ${admission.admissionNumber}`,
      data: admission,
      billingSync,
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

/**
 * Moves an admitted (or waiting) patient into a bed. Shared by first allocation and transfer:
 * the previous bed goes to cleaning, and the new one can never be taken twice.
 */
async function moveAdmissionToBed(
  tx: any,
  opts: { tenantId: string; userId: string; admissionId: string; bedId: string; reason?: string; at: Date }
) {
  await lockAdmissionBeds(tx, opts.tenantId, opts.admissionId);
  const admission = await tx.admission.findFirst({
    where: { id: opts.admissionId, tenantId: opts.tenantId },
    include: { bedAllocations: { where: { status: 'ACTIVE' }, include: { bed: { include: { ward: true } } } } },
  });
  if (!admission) throw AppError.notFound('Admission not found');
  assertAdmissionActive(admission, 'assign a bed');

  const bed = await tx.bed.findFirst({ where: { id: opts.bedId }, include: { ward: true } });
  if (!bed) throw AppError.notFound('Bed not found');
  if (admission.branchId && bed.ward?.branchId && bed.ward.branchId !== admission.branchId) {
    throw AppError.forbidden(
      'Bed belongs to a different hospital branch than this admission.',
      'CROSS_BRANCH_REFERENCE'
    );
  }
  if (admission.bedAllocations.some((a: any) => a.bedId === bed.id)) {
    throw AppError.badRequest(`Patient is already in Bed ${bed.bedNumber}`, 'SAME_BED');
  }
  if (bed.status !== 'AVAILABLE') {
    throw AppError.badRequest(`Bed ${bed.bedNumber} is not available (${bed.status})`, 'BED_NOT_AVAILABLE');
  }

  await claimBed(tx, bed);
  await vacateBeds(tx, {
    tenantId: opts.tenantId,
    userId: opts.userId,
    branchId: admission.branchId,
    allocations: admission.bedAllocations,
    at: opts.at,
  });
  const allocation = await tx.bedAllocation.create({
    data: {
      admissionId: admission.id,
      bedId: bed.id,
      allocatedById: opts.userId,
      status: 'ACTIVE',
      startTime: opts.at,
      reason: opts.reason,
    },
    include: { bed: { include: { ward: true } } },
  });
  return { admission, bed, allocation, fromBedId: admission.bedAllocations[0]?.bedId as string | undefined };
}

// POST /api/v1/ipd/admissions/:id/allocate-bed
router.post('/admissions/:id/allocate-bed', requireAnyPermission(['ipd.admissions.edit', 'ipd.beds.allocate']), async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const body = AllocateBedSchema.parse(req.body);

    const { bed, allocation, updatedAdmission } = await req.prismaTenant.$transaction(async (tx: any) => {
      const moved = await moveAdmissionToBed(tx, {
        tenantId: req.tenantId!,
        userId,
        admissionId: req.params.id,
        bedId: body.bedId,
        reason: body.reason,
        at: new Date(),
      });

      const waiting = ['REQUESTED', 'APPROVED'].includes(moved.admission.status);
      const updatedAdm = await tx.admission.update({
        where: { id: moved.admission.id },
        // A patient already in the ward keeps the current status (for example DISCHARGE_PLANNED)
        data: waiting ? { status: 'ADMITTED' } : {},
        include: {
          patient: true,
          bedAllocations: { where: { status: 'ACTIVE' }, include: { bed: { include: { ward: true } } } },
        },
      });
      await tx.auditLog.create({
        data: {
          tenantId: req.tenantId!,
          userId,
          action: 'BED_ALLOCATED',
          entity: 'Admission',
          entityId: moved.admission.id,
          before: { status: moved.admission.status, bedId: moved.fromBedId || null },
          after: { status: updatedAdm.status, bedId: moved.bed.id, bedNumber: moved.bed.bedNumber },
        },
      });

      return { bed: moved.bed, allocation: moved.allocation, updatedAdmission: updatedAdm };
    }, TX_OPTIONS);

    const billingSync = await syncAdmissionBedCharges(req.prismaTenant, updatedAdmission.id, userId);
    await importOpdPrescriptionsOnAdmission(req.prismaTenant, {
      tenantId: req.tenantId!,
      admission: updatedAdmission,
      userId,
    });
    invalidateAnalyticsCache(req.tenantId!);
    void invalidateTenantCache(req.tenantId!, 'dashboard:sidebar-badges');

    res.json({
      success: true,
      message: `Bed ${bed.bedNumber} in ${bed.ward.name} allocated to admission`,
      data: { admission: updatedAdmission, allocation },
      billingSync,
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
    assertAdmissionActive(admission, 'record a nursing assessment');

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
      const nursingTariff = await findTariffPrice(req.prismaTenant, admission.tenantId, {
        codes: ['IPD-NURSING-OBS'],
      }).catch(() => null);
      const nursingUnitPrice = nursingTariff?.price ?? 350;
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
        .catch((err: any) =>
          reportBillingFailure(req.prismaTenant, {
            tenantId: admission.tenantId,
            userId,
            entity: 'NursingAssessment',
            entityId: assessment.id,
            what: 'Nursing charge',
            err,
          })
        );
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
    assertAdmissionActive(admission, 'record intake or output');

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
    assertAdmissionActive(admission, 'record a nursing note');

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
    assertAdmissionActive(admission, 'record a doctor round');

    const doctorId = await resolveTreatingDoctor(req, body.doctorId, admission);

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

    const doctorId = await resolveTreatingDoctor(req, body.doctorId, admission);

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

      await createPharmacyRequest(tx, {
        tenantId: req.tenantId!,
        admission,
        order: medOrder,
        doses: Math.max(1, scheduledTimes.length),
      });

      await tx.auditLog.create({
        data: {
          tenantId: req.tenantId!,
          userId,
          action: 'IPD_MEDICATION_ORDERED',
          entity: 'MedicationOrder',
          entityId: medOrder.id,
          after: {
            admissionId: admission.id,
            medicationName: body.medicationName,
            dose: body.dose,
            route: body.route,
            frequency: body.frequency,
            scheduledDoses: scheduledTimes.length,
            ...(dupOrder ? { duplicateOf: dupOrder.id, overrideDuplicateTherapyRationale: overrideDup } : {}),
          },
        },
      });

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
        include: {
          administrations: { orderBy: { scheduledTime: 'asc' } },
          doctor: { include: { user: true } },
        },
      });
    }, TX_OPTIONS);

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
        id: { notIn: await inpatientPrescriptionIds(req.prismaTenant, admission.patientId) },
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
        const drugName = String(item.medicationName || '').trim();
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

/** Pharmacy requests raised from the MAR itself; they are not OPD prescriptions to import. */
async function inpatientPrescriptionIds(db: any, patientId: string): Promise<string[]> {
  const orders = await db.medicationOrder.findMany({ where: { admission: { patientId } }, select: { id: true } });
  const requests = await db.prescription.findMany({
    where: { patientId, ...pharmacyRequestsOf(orders.map((o: any) => o.id)) },
    select: { id: true },
  });
  return requests.map((rx: any) => rx.id);
}

/** Import on admission must not undo the admission, but a failure is kept for follow-up. */
async function importOpdPrescriptionsOnAdmission(
  db: any,
  opts: { tenantId: string; admission: any; userId: string }
): Promise<void> {
  try {
    await importOpdPrescriptionsToMar(db, opts);
  } catch (err: any) {
    console.error('[IPD] OPD medicines were not copied to MAR:', err);
    await db.auditLog
      .create({
        data: {
          tenantId: opts.tenantId,
          userId: opts.userId,
          action: 'MAR_OPD_RX_IMPORT_FAILED',
          entity: 'Admission',
          entityId: opts.admission.id,
          after: { error: String(err?.message || err).slice(0, 500) },
        },
      })
      .catch(() => undefined);
  }
}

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
      id: { notIn: await inpatientPrescriptionIds(db, admission.patientId) },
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
      }, TX_OPTIONS);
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

/** Adds what the pharmacy has dispensed; dispensing and giving a dose stay separate facts. */
async function withSupply(req: any, orders: any[]) {
  const supply = await getMedicationSupply(req.prismaTenant, req.tenantId!, orders);
  return orders.map((o) => ({
    ...o,
    dispensing: supply.get(o.id) || null,
    nextDosesDue: areNextDosesDue(o, o.administrations, supply.get(o.id)!),
  }));
}

const countDoses = (doses: any[], statuses: string[]) => doses.filter((d) => statuses.includes(d.status)).length;
const WAITING_DOSES = ['SCHEDULED', 'DELAYED', 'PENDING'];

/** Orders older than pharmacy requests, and hospitals without the pharmacy module, have no limit. */
const comesFromPharmacy = (supply: MedicationSupply) => !['NOT_LINKED', 'PHARMACY_DISABLED'].includes(supply.status);

/** Whether an order is running out of doses, so the next ones can be asked for. */
function areNextDosesDue(order: any, doses: any[], supply: MedicationSupply): boolean {
  const frequency = order.frequency.trim();
  if (!['ACTIVE', 'COMPLETED'].includes(order.status) || ONE_TIME_FREQUENCY.test(frequency)) return false;
  if (PRN_FREQUENCY.test(frequency)) {
    return comesFromPharmacy(supply) && supply.requestedDoses <= countDoses(doses, ['GIVEN']);
  }
  return countDoses(doses, WAITING_DOSES) < resolveScheduledTimes(frequency).length;
}

const StopMedicationSchema = z.object({
  reason: z.string().trim().min(3, 'A reason (at least 3 characters) is required to stop a medicine'),
});

// POST /api/v1/ipd/medication-orders/:orderId/discontinue (Doctor stops an inpatient medicine)
router.post('/medication-orders/:orderId/discontinue', requirePermission('ipd.medication.create'), async (req, res, next) => {
  try {
    const { reason } = StopMedicationSchema.parse(req.body);
    const order = await req.prismaTenant.medicationOrder.findFirst({
      where: { id: req.params.orderId },
      include: { admission: true },
    });
    if (!order) throw AppError.notFound('Medication order not found');
    assertAdmissionActive(order.admission, 'stop a medicine');

    const result = await req.prismaTenant.$transaction(async (tx: any) => {
      const stopped = await tx.medicationOrder.updateMany({
        where: { id: order.id, status: 'ACTIVE' },
        data: { status: 'DISCONTINUED' },
      });
      if (stopped.count === 0) {
        throw AppError.conflict(`Medication order is already ${order.status}`, 'ORDER_INACTIVE');
      }
      const cancelledDoses = await tx.medicationAdministration.updateMany({
        where: { orderId: order.id, status: { in: ['SCHEDULED', 'DELAYED'] } },
        data: { status: 'CANCELLED', notes: `Order stopped: ${reason}` },
      });
      // Nothing more may be dispensed for it; stock already handed over is returned from the pharmacy screen
      const closedRequests = await tx.prescription.updateMany({
        where: {
          tenantId: req.tenantId!,
          ...pharmacyRequestsOf([order.id]),
          status: { in: ['ACTIVE', 'PARTIALLY_DISPENSED'] },
        },
        data: { status: 'CANCELLED' },
      });
      await tx.auditLog.create({
        data: {
          tenantId: req.tenantId!,
          userId: req.user!.userId,
          action: 'IPD_MEDICATION_STOPPED',
          entity: 'MedicationOrder',
          entityId: order.id,
          before: { status: order.status },
          after: {
            status: 'DISCONTINUED',
            reason,
            cancelledDoses: cancelledDoses.count,
            pharmacyRequestClosed: closedRequests.count > 0,
          },
        },
      });
      return tx.medicationOrder.findFirst({ where: { id: order.id }, include: { administrations: true } });
    }, TX_OPTIONS);

    invalidateAnalyticsCache(req.tenantId!);
    void invalidateTenantCache(req.tenantId!, 'dashboard:sidebar-badges');
    res.json({ success: true, message: `${order.medicationName} stopped`, data: result });
  } catch (error) {
    next(error);
  }
});

/** When the doses after `last` are due: each daily time moves on until it is past the last one. */
function nextDoseTimes(frequency: string, last: Date | null): Date[] {
  const times = resolveScheduledTimes(frequency);
  if (!last) return times;
  const everyDays = /\bWEEK\b/i.test(frequency) ? 7 : /\bALTERNATE\b/i.test(frequency) ? 2 : 1;
  const after = last.getTime() + (everyDays - 1) * 86_400_000;
  return times
    .map((slot) => {
      let due = slot.getTime();
      while (due <= after) due += 86_400_000;
      return new Date(due);
    })
    .sort((a, b) => a.getTime() - b.getTime());
}

const NextDosesSchema = z.object({
  /** Only for as-needed medicines; the others follow the ordered frequency */
  doses: z.number().int().min(1).max(20).optional(),
});

// POST /api/v1/ipd/medication-orders/:orderId/next-doses (Continue an order: next doses on MAR, and the
// pharmacy is asked for the ones it has not dispensed or been asked for yet)
router.post('/medication-orders/:orderId/next-doses', requireAnyPermission(['ipd.medication.create', 'ipd.nursing.administer']), async (req, res, next) => {
  try {
    const body = NextDosesSchema.parse(req.body || {});
    const order = await req.prismaTenant.medicationOrder.findFirst({
      where: { id: req.params.orderId },
      include: { admission: true },
    });
    if (!order) throw AppError.notFound('Medication order not found');
    assertAdmissionActive(order.admission, 'request the next doses');
    if (ONE_TIME_FREQUENCY.test(order.frequency.trim())) {
      throw AppError.conflict('This medicine is given only once. The doctor must order it again.', 'ONE_TIME_MEDICINE');
    }
    const asNeeded = PRN_FREQUENCY.test(order.frequency);

    const result = await req.prismaTenant.$transaction(async (tx: any) => {
      await lockForTransaction(tx, `${req.tenantId!}:mar:${order.id}`);
      // Also stops a doctor's "stop medicine" from being undone here
      const open = await tx.medicationOrder.updateMany({
        where: { id: order.id, status: { in: ['ACTIVE', 'COMPLETED'] } },
        data: { status: 'ACTIVE' },
      });
      if (open.count === 0) throw AppError.conflict('This medicine was stopped', 'ORDER_INACTIVE');

      const [supply, doses] = await Promise.all([
        getMedicationSupply(tx, req.tenantId!, [order]).then((s) => s.get(order.id)!),
        tx.medicationAdministration.findMany({
          where: { orderId: order.id },
          select: { status: true, scheduledTime: true },
        }),
      ]);
      if (!areNextDosesDue({ ...order, status: 'ACTIVE' }, doses, supply)) {
        throw AppError.conflict(
          asNeeded
            ? 'This medicine still has doses that are dispensed or requested from the pharmacy.'
            : 'The next doses are already on the chart. Give those first.',
          'NEXT_DOSES_ALREADY_ADDED'
        );
      }
      const given = countDoses(doses, ['GIVEN']);
      const waiting = countDoses(doses, WAITING_DOSES);
      const lastDose = doses.reduce(
        (last: Date | null, d: any) => (!last || d.scheduledTime > last ? d.scheduledTime : last),
        null
      );
      const times = asNeeded ? [] : nextDoseTimes(order.frequency, lastDose);
      const newDoses = asNeeded ? body.doses || 1 : times.length;
      for (const scheduledTime of times) {
        await tx.medicationAdministration.create({
          data: { orderId: order.id, nurseId: req.user!.userId, scheduledTime, status: 'SCHEDULED' },
        });
      }
      // Units left from a missed dose, or from a longer OPD course, are used first
      const fromPharmacyNow = comesFromPharmacy(supply)
        ? Math.max(0, Math.min(newDoses, given + waiting + newDoses - supply.requestedDoses))
        : 0;
      if (fromPharmacyNow > 0) {
        await createPharmacyRequest(tx, {
          tenantId: req.tenantId!,
          admission: order.admission,
          order,
          doses: fromPharmacyNow,
        });
      }
      await tx.auditLog.create({
        data: {
          tenantId: req.tenantId!,
          userId: req.user!.userId,
          action: 'IPD_NEXT_DOSES_REQUESTED',
          entity: 'MedicationOrder',
          entityId: order.id,
          before: { status: order.status },
          after: { status: 'ACTIVE', scheduledDoses: times.length, requestedFromPharmacy: fromPharmacyNow },
        },
      });
      return { scheduledDoses: times.length, requestedFromPharmacy: fromPharmacyNow };
    }, TX_OPTIONS);

    invalidateAnalyticsCache(req.tenantId!);
    void invalidateTenantCache(req.tenantId!, 'dashboard:sidebar-badges');
    res.status(201).json({
      success: true,
      message:
        result.requestedFromPharmacy > 0
          ? `${result.requestedFromPharmacy} dose(s) of ${order.medicationName} requested from the pharmacy`
          : `Next doses of ${order.medicationName} added to the chart`,
      data: result,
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

    res.json({ success: true, data: await withSupply(req, orders) });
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

    res.json({ success: true, data: await withSupply(req, admission.medicationOrders) });
  } catch (error) {
    next(error);
  }
});

const PRN_FREQUENCY = /\b(PRN|SOS|AS\s*NEEDED)\b/i;
const ONE_TIME_FREQUENCY = /^(STAT\b|ONCE$)/i;

/** Who allowed a dose the pharmacy has not dispensed: a prescriber, or the doctor the nurse names. */
async function resolveAuthorisingDoctor(req: any, namedDoctorId?: string): Promise<string | null> {
  if (namedDoctorId) {
    const named = await req.prismaTenant.doctor.findFirst({
      where: { id: namedDoctorId, isActive: true },
      select: { id: true },
    });
    if (!named) throw AppError.badRequest('Authorising doctor not found', 'EMERGENCY_AUTHORISATION_REQUIRED');
    return named.id;
  }
  const permissions: string[] = req.user?.permissions || [];
  if (permissions.includes('*') || permissions.includes('ipd.medication.create')) {
    const own = await req.prismaTenant.doctor.findFirst({
      where: { userId: req.user!.userId },
      select: { id: true },
    });
    return own?.id || null;
  }
  throw AppError.forbidden(
    'Name the doctor who authorised this emergency dose.',
    'EMERGENCY_AUTHORISATION_REQUIRED'
  );
}

async function postMarAdministrationFee(req: any, order: any, administrationId: string) {
  const adm = order.admission;
  try {
    const fee = await findTariffPrice(req.prismaTenant, req.tenantId!, { codes: ['IPD-MAR-DOSE'] });
    if (!fee || !adm?.encounterId) return undefined;
    await chargeCaptureService.postCharge({
      tenantId: adm.tenantId,
      hospitalId: adm.hospitalId,
      branchId: adm.branchId,
      patientId: adm.patientId,
      encounterId: adm.encounterId,
      chargeCode: 'IPD-MAR-DOSE',
      description: `Nursing administration fee — ${order.medicationName}`,
      quantity: 1,
      unitPrice: fee.price,
      sourceModule: 'IPD',
      sourceReferenceId: `ipd-mar:${administrationId}`,
      createdById: req.user!.userId,
    });
    return undefined;
  } catch (err: any) {
    return reportBillingFailure(req.prismaTenant, {
      tenantId: req.tenantId!,
      userId: req.user!.userId,
      entity: 'MedicationAdministration',
      entityId: administrationId,
      what: 'Nursing administration fee',
      err,
    });
  }
}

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

    const assertOrderActive = (o: any) => {
      if (o.status === 'DISCONTINUED' || o.status === 'CANCELLED') {
        throw AppError.conflict(`Medication order is ${o.status} and cannot be administered`, 'ORDER_INACTIVE');
      }
    };
    const withOrder = { order: { include: { admission: { include: { patient: true } } } } };
    let adminRecord: any = await req.prismaTenant.medicationAdministration.findFirst({
      where: { id: req.params.administrationId },
      include: withOrder,
    });
    let order = adminRecord?.order;

    if (!adminRecord) {
      // Support passing medicationOrderId: pick next pending SCHEDULED/DELAYED task in chronological order
      const medOrder = await req.prismaTenant.medicationOrder.findFirst({
        where: { id: req.params.administrationId },
        include: {
          admission: { include: { patient: true } },
          administrations: { orderBy: { scheduledTime: 'asc' } },
        },
      });
      if (!medOrder) throw AppError.notFound('Medication administration task not found');
      order = medOrder;
      assertOrderActive(order);
      adminRecord = medOrder.administrations.find((a: any) => a.status === 'SCHEDULED' || a.status === 'DELAYED') || null;
      // PRN/SOS, unseeded orders, or explicit fresh due-dose charting get an on-demand task below
      const mayAddDose =
        PRN_FREQUENCY.test(medOrder.frequency || '') ||
        medOrder.administrations.length === 0 ||
        body.allowFreshDose === true;
      if (!adminRecord && !mayAddDose) {
        throw AppError.conflict(
          'All scheduled doses for this medication order have already been recorded',
          'ALREADY_ADMINISTERED'
        );
      }
    }
    assertAdmissionActive(order.admission, 'record medication administration');
    assertOrderActive(order);

    // Prevent duplicate administration of already completed/finalized MAR entries
    if (adminRecord && !['SCHEDULED', 'DELAYED'].includes(adminRecord.status)) {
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
    if (body.status === 'GIVEN') {
      const activeAllergies = await req.prismaTenant.patientAllergy.findMany({
        where: { patientId: order.admission.patientId, status: 'ACTIVE' },
        select: { allergen: true, severity: true, reaction: true, status: true },
      });
      const conflicts = findAllergyConflicts([order.medicationName], activeAllergies);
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

    const { updated, emergencyOverride } = await req.prismaTenant.$transaction(async (tx: any) => {
      // One dose at a time per order, so the dispensed quantity cannot be used twice
      await lockForTransaction(tx, `${req.tenantId!}:mar:${order.id}`);

      let supply;
      let override: { reason: string; doctorId: string | null; problem: string } | null = null;
      if (body.status === 'GIVEN') {
        supply = (await getMedicationSupply(tx, req.tenantId!, [order])).get(order.id);
        const dosesGiven = await tx.medicationAdministration.count({
          where: { orderId: order.id, status: 'GIVEN' },
        });
        const problem = supplyProblem(supply, dosesGiven, !adminRecord);
        if (problem) {
          const reason = body.emergencyOverrideReason || '';
          if (reason.length < 5) {
            throw AppError.conflict(
              `${problem.message} In an emergency, enter a reason and the authorising doctor.`,
              problem.code
            );
          }
          override = {
            reason,
            problem: problem.code,
            doctorId: await resolveAuthorisingDoctor(req, body.emergencyAuthorizedByDoctorId),
          };
        }
      }

      const doseId =
        adminRecord?.id ||
        (
          await tx.medicationAdministration.create({
            data: { orderId: order.id, nurseId: userId, scheduledTime: new Date(), status: 'SCHEDULED' },
          })
        ).id;
      const claim = await tx.medicationAdministration.updateMany({
        where: { id: doseId, status: { in: ['SCHEDULED', 'DELAYED'] } },
        data: {
          status: body.status,
          actualTime: ['GIVEN', 'MISSED', 'WITHHELD'].includes(body.status) ? new Date() : null,
          nurseId: userId,
          notes: override ? `${noteText} [Emergency, not dispensed by pharmacy: ${override.reason}]` : noteText,
        },
      });
      if (claim.count === 0) {
        throw AppError.conflict('Medication administration task was already updated', 'ALREADY_ADMINISTERED');
      }

      await tx.auditLog.create({
        data: {
          tenantId: req.tenantId!,
          userId,
          action: 'MAR_ADMINISTRATION',
          entity: 'MedicationAdministration',
          entityId: doseId,
          after: {
            orderId: order.id,
            status: body.status,
            reason: body.reason || null,
            verifiedRights,
            allergyConflictWarning: marAllergyWarning,
            overrideAllergyRationale: body.overrideAllergyRationale?.trim() || null,
            dispensing: supply ? { status: supply.status, quantity: supply.dispensedQuantity } : null,
            emergencyOverride: override,
            verifiedAt: new Date().toISOString(),
          },
        },
      });

      // The order is finished when no dose is left; a delayed dose is still to be given
      const remainingDoses = await tx.medicationAdministration.count({
        where: { orderId: order.id, status: { in: ['SCHEDULED', 'DELAYED', 'PENDING'] } },
      });
      if (remainingDoses === 0 && !PRN_FREQUENCY.test(order.frequency || '')) {
        await tx.medicationOrder.updateMany({
          where: { id: order.id, status: 'ACTIVE' },
          data: { status: 'COMPLETED' },
        });
      }

      return {
        emergencyOverride: override,
        updated: await tx.medicationAdministration.findFirst({
          where: { id: doseId },
          include: { order: true, nurse: { select: { id: true, firstName: true, lastName: true } } },
        }),
      };
    }, TX_OPTIONS);

    // The medicine itself is billed when the pharmacy dispenses it. Giving the dose adds only the
    // hospital's nursing fee, and only when a tariff for that fee is set up.
    let billingSync;
    if (body.status === 'GIVEN') {
      billingSync = await postMarAdministrationFee(req, order, updated.id);
    }
    if (emergencyOverride?.doctorId) {
      const doctor = await req.prismaTenant.doctor.findFirst({
        where: { id: emergencyOverride.doctorId },
        select: { userId: true },
      });
      if (doctor?.userId && doctor.userId !== userId) {
        void notificationService.dispatch({
          tenantId: req.tenantId!,
          recipientId: doctor.userId,
          channel: 'IN_APP',
          title: 'Emergency dose given on your authorisation',
          message: `${order.medicationName} was given before pharmacy dispensing. Reason: ${emergencyOverride.reason}`,
          priority: 'HIGH',
          metadata: { link: `/ipd/chart/${order.admissionId}` },
        });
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
      ...(billingSync ? { billingSync } : {}),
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

    const { transfer, newAlloc, targetBed } = await req.prismaTenant.$transaction(async (tx: any) => {
      const at = new Date();
      const moved = await moveAdmissionToBed(tx, {
        tenantId: req.tenantId!,
        userId,
        admissionId: req.params.id,
        bedId: body.toBedId,
        reason: body.reason || 'Ward transfer',
        at,
      });
      if (!moved.fromBedId) {
        throw AppError.badRequest(
          'This patient has no bed yet. Allocate a bed first.',
          'NO_CURRENT_BED'
        );
      }

      if (body.toDepartmentId && body.toDepartmentId !== moved.admission.departmentId) {
        await assertTenantOwnership(req.tenantId!, {
          branchId: moved.admission.branchId,
          departmentId: body.toDepartmentId,
        });
        await tx.admission.update({
          where: { id: moved.admission.id },
          data: { departmentId: body.toDepartmentId },
        });
      }

      const createdTransfer = await tx.transfer.create({
        data: {
          admissionId: moved.admission.id,
          fromBedId: moved.fromBedId,
          toBedId: moved.bed.id,
          requestedById: userId,
          approvedById: userId,
          status: 'COMPLETED',
          transferTime: at,
          reason: body.reason,
        },
        include: { fromBed: true, toBed: true },
      });
      await tx.auditLog.create({
        data: {
          tenantId: req.tenantId!,
          userId,
          action: 'BED_TRANSFERRED',
          entity: 'Admission',
          entityId: moved.admission.id,
          before: { bedId: moved.fromBedId, departmentId: moved.admission.departmentId },
          after: {
            bedId: moved.bed.id,
            bedNumber: moved.bed.bedNumber,
            departmentId: body.toDepartmentId || moved.admission.departmentId,
            transferId: createdTransfer.id,
            reason: body.reason || null,
          },
        },
      });

      return { transfer: createdTransfer, newAlloc: moved.allocation, targetBed: moved.bed };
    }, TX_OPTIONS);

    const billingSync = await syncAdmissionBedCharges(req.prismaTenant, req.params.id, userId);
    invalidateAnalyticsCache(req.tenantId!);
    void invalidateTenantCache(req.tenantId!, 'dashboard:sidebar-badges');

    res.json({
      success: true,
      message: `Patient transferred to Bed ${targetBed.bedNumber} (${targetBed.ward.name})`,
      data: { transfer, newAllocation: newAlloc },
      billingSync,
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

    const existingSummary = await req.prismaTenant.dischargeSummary.findFirst({
      where: { admissionId: admission.id },
      select: { isLocked: true, status: true },
    });
    if (existingSummary?.isLocked || ['COMPLETED', 'AMENDED'].includes(existingSummary?.status || '')) {
      throw AppError.conflict(
        'Finalized discharge summary is locked. Use the amendment workflow for corrections.',
        'DISCHARGE_SUMMARY_LOCKED'
      );
    }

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
        // Changed text needs a fresh approval
        status: 'DRAFT',
        updatedById: userId,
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

    await req.prismaTenant.admission.updateMany({
      where: { id: admission.id, status: { in: ['ADMITTED', 'TRANSFERRED'] } },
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
    const { admission, clearance } = await getDischargeClearance(req.prismaTenant, {
      tenantId: req.tenantId!,
      admissionId: req.params.id,
      userId: req.user!.userId,
      canApproveSummary: await maySignAsDoctor(req),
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
    const result = await finalizeAdmissionDischarge({
      prismaTenant: req.prismaTenant,
      tenantId: req.tenantId!,
      userId: req.user!.userId,
      admissionId: req.params.id,
      fallbackBranchId: req.branchId && req.branchId !== 'all' ? req.branchId : undefined,
      canApproveSummary: await maySignAsDoctor(req),
      overridePolicyReason: String(req.body?.overridePolicyReason || req.body?.overrideReason || ''),
      overrideAuthorized: mayOverrideDischarge(req),
    });
    if (result.alreadyDischarged) {
      throw AppError.conflict('Patient is already discharged or cancelled', 'ALREADY_DISCHARGED');
    }

    invalidateAnalyticsCache(req.tenantId!);
    void invalidateTenantCache(req.tenantId!, 'dashboard:sidebar-badges');
    res.json({
      success: true,
      message: 'Inpatient discharged successfully; bed scheduled for terminal cleaning',
      data: {
        admission: result.admission,
        releasedBeds: result.releasedBeds,
        housekeepingTriggered: result.housekeepingTriggered,
      },
    });
  } catch (error) {
    if (error instanceof DischargeBlockedError) {
      return res.status(400).json({
        success: false,
        error: {
          code: error.code,
          message: error.message,
          blockers: error.clearance.blockers,
          outstandingBills: error.clearance.outstandingBills,
          pendingMarOrders: error.clearance.pendingMarOrders,
        },
      });
    }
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
      await lockAdmissionBeds(tx, req.tenantId!, admission.id);
      const claimed = await tx.admission.updateMany({
        where: {
          id: admission.id,
          status: { in: ['REQUESTED', 'APPROVED'] },
          bedAllocations: { none: { status: 'ACTIVE' } },
        },
        data: { status: 'CANCELLED' },
      });
      if (claimed.count === 0) {
        throw AppError.conflict('This admission was just changed. Refresh and try again.', 'ADMISSION_CHANGED');
      }
      // Close the inpatient encounter opened for this request (older OPD advice reused the OPD visit)
      await tx.encounter.updateMany({
        where: { id: admission.encounterId, type: 'IPD', status: { notIn: ['COMPLETED', 'CANCELLED'] } },
        data: { status: 'CANCELLED', endTime: new Date() },
      });
      // The ER visit was closed by this admission, so the patient goes back to the ER board
      let reopenedErVisit = false;
      if (admission.sourceEncounterId) {
        const created = await tx.auditLog.findFirst({
          where: { tenantId: req.tenantId!, entity: 'Admission', entityId: admission.id, action: 'IPD_ADMISSION_CREATED' },
          select: { after: true },
        });
        if ((created?.after as any)?.closedSourceEncounter) {
          const reopened = await tx.encounter.updateMany({
            where: { id: admission.sourceEncounterId, type: 'EMERGENCY', status: 'COMPLETED' },
            data: { status: 'IN_PROGRESS', endTime: null },
          });
          reopenedErVisit = reopened.count > 0;
        }
      }
      const updated = await tx.admission.findFirst({ where: { id: admission.id } });
      await tx.auditLog.create({
        data: {
          tenantId: req.tenantId!,
          userId,
          action: 'ADMISSION_CANCELLED',
          entity: 'Admission',
          entityId: admission.id,
          before: { status: admission.status },
          after: { status: 'CANCELLED', reason, reopenedErVisit },
        },
      });
      return updated;
    }, TX_OPTIONS);
    invalidateAnalyticsCache(req.tenantId!);
    void invalidateTenantCache(req.tenantId!, 'dashboard:sidebar-badges');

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
        select: { id: true, patientId: true, admissionDate: true, actualDischargeDate: true },
      });
      if (!admission) throw AppError.notFound('Admission not found');

      const assignments = await req.prismaTenant.nurseAssignment.findMany({
        // The table has no admission column: leave out shifts from the patient's other stays
        where: {
          patientId: admission.patientId,
          status: 'ACTIVE',
          shiftEnd: { gte: admission.admissionDate },
          ...(admission.actualDischargeDate ? { shiftStart: { lte: admission.actualDischargeDate } } : {}),
        },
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
        select: { id: true, patientId: true, status: true },
      });
      if (!admission) throw AppError.notFound('Admission not found');
      assertAdmissionActive(admission, 'assign a nurse');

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
