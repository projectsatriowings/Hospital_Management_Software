import { Router } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { authenticateToken, requireModule, requirePermission } from '../middleware/auth';
import { AppError } from '../utils/errors';
import { buildPaginationMeta, parsePagination } from '../utils/pagination';
import { chargeCaptureService } from '../services/chargeCaptureService';
import { calculateNews2 } from '@enterprise-hms/types';
import { triggerNews2EscalationAlert, resolveNormalizedNews2Alerts } from '../services/news2AlertService';
import { autoCloseStaleErVisits } from '../services/staleCleanupService';

const router = Router();

// Authentication and Module Enforcement
router.use(authenticateToken);
router.use(requireModule('emergency'));

// Zod Schemas
const FastRegisterSchema = z.object({
  patientId: z.string().uuid().optional(),
  firstName: z.string().default('Unknown'),
  lastName: z.string().optional().default(''),
  gender: z.enum(['MALE', 'FEMALE', 'OTHER', 'UNKNOWN']).default('UNKNOWN'),
  estimatedAge: z.number().int().min(0).max(120).optional(),
  mobile: z.string().trim().optional(),
  arrivalMode: z.enum(['AMBULANCE', 'WALK_IN', 'WHEELCHAIR']).default('AMBULANCE'),
  priority: z.enum(['RED', 'ORANGE', 'YELLOW', 'GREEN', 'BLUE']).optional(),
  broughtBy: z.string().optional(),
  chiefComplaint: z.string().min(1, 'Chief complaint is required'),
  isMlc: z.boolean().default(false),
  policeStation: z.string().optional(),
  branchId: z.string().optional(),
});

const TriageSchema = z.object({
  encounterId: z.string().optional(),
  patientId: z.string().optional(),
  arrivalMode: z.enum(['AMBULANCE', 'WALK_IN', 'WHEELCHAIR']).default('WALK_IN'),
  priority: z.enum(['RED', 'ORANGE', 'YELLOW', 'GREEN', 'BLUE']), // ESI Levels 1 to 5
  chiefComplaint: z.string().min(1, 'Chief complaint is required'),
  consciousness: z.enum(['ALERT', 'VERBAL', 'PAIN', 'UNRESPONSIVE']).default('ALERT'),
  painScore: z.number().int().min(0).max(10).optional(),
  vitals: z
    .object({
      systolic: z.number().min(30).max(350).optional(),
      diastolic: z.number().min(20).max(250).optional(),
      heartRate: z.number().min(20).max(300).optional(),
      temperature: z.number().min(25).max(45).optional(),
      oxygenSaturation: z.number().min(30).max(100).optional(),
      respiratoryRate: z.number().min(4).max(80).optional(),
    })
    .refine(
      (v) =>
        v.systolic === undefined ||
        v.diastolic === undefined ||
        v.systolic > v.diastolic,
      { message: 'Systolic blood pressure must be greater than diastolic blood pressure' }
    )
    .optional(),
  isMlc: z.boolean().default(false),
  policeStation: z.string().optional(),
  officerName: z.string().optional(),
  notes: z.string().optional(),
});

const ResuscitationSchema = z.object({
  startTime: z.string().min(1),
  endTime: z.string().optional(),
  eventDescription: z.string().min(1, 'Event description is required'),
  interventions: z.string().min(1, 'Interventions performed is required'), // e.g., CPR, Epinephrine, Defibrillation
  outcome: z.enum(['ROSC_ACHIEVED', 'STABILIZED', 'ADMITTED_ICU', 'DECEASED', 'OTHER']).default('STABILIZED'),
});

const DispositionSchema = z.object({
  disposition: z.enum(['ADMIT', 'DISCHARGE', 'TRANSFER', 'LAMA', 'DECEASED']),
  notes: z.string().optional(),
  transferHospital: z.string().optional(),
  admissionWard: z.string().optional(),
  timeOfDeath: z.string().optional(),
});

// Helper to generate emergency MRN
function generateEmergencyMrn(): string {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomInt(1000, 10000);
  return `ER-${dateStr}-${rand}`;
}

// POST /api/v1/emergency/fast-register (Fast trauma walk-in intake)
router.post('/fast-register', requirePermission('emergency.triage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const hospitalId = req.hospitalId || (req.user as any)?.hospitalId;
    let branchId = req.branchId || (req.user as any)?.branchId;

    if (!hospitalId) {
      throw AppError.badRequest('Hospital context is required. You do not have a hospital assigned. Please contact the system administrator to assign a hospital to your account.');
    }

    if (!branchId) {
      const branch = await req.prismaTenant.branch.findFirst({
        where: { hospitalId, isActive: true },
      });
      if (branch) branchId = branch.id;
    }

    const body = FastRegisterSchema.parse(req.body);

    // 1. Link existing patient if patientId provided (no duplicate MRN), else create fast-track patient
    let patient: any = null;
    if (body.patientId) {
      patient = await req.prismaTenant.patient.findFirst({
        where: { id: body.patientId, tenantId },
      });
      if (!patient) {
        throw AppError.notFound('Selected patient not found in this hospital');
      }
      const existingActiveEr = await req.prismaTenant.encounter.findFirst({
        where: {
          tenantId,
          patientId: patient.id,
          type: 'EMERGENCY',
          status: { in: ['OPEN', 'IN_PROGRESS', 'WAITING'] },
          admission: { is: null },
        },
        select: { id: true, status: true, startTime: true },
      });
      if (existingActiveEr) {
        throw AppError.conflict(
          `Patient ${patient.firstName} ${patient.lastName} (${patient.mrn}) already has an active Emergency encounter (${existingActiveEr.status}). Continue on the existing ER card instead of creating a duplicate.`,
          'DUPLICATE_ACTIVE_ER'
        );
      }
    } else {
      const mrn = generateEmergencyMrn();
      const hasEstimatedAge = body.estimatedAge !== undefined && Number.isFinite(body.estimatedAge);
      const approxDob = hasEstimatedAge
        ? new Date(Date.UTC(new Date().getFullYear() - body.estimatedAge!, 0, 1))
        : null;
      const cleanMobile = body.mobile && body.mobile.replace(/\D/g, '').length >= 10
        ? body.mobile.replace(/\D/g, '').slice(-10)
        : null;

      if (cleanMobile) {
        const activeByMobile = await req.prismaTenant.encounter.findFirst({
          where: {
            tenantId,
            type: 'EMERGENCY',
            status: { in: ['OPEN', 'IN_PROGRESS', 'WAITING'] },
            admission: { is: null },
            patient: { mobile: cleanMobile },
          },
          include: { patient: { select: { firstName: true, lastName: true, mrn: true } } },
        });
        if (activeByMobile) {
          throw AppError.conflict(
            `Patient ${activeByMobile.patient?.firstName || ''} ${activeByMobile.patient?.lastName || ''} (${activeByMobile.patient?.mrn || ''}) already has an active Emergency encounter. Search and link the existing patient or continue on the active ER card.`,
            'DUPLICATE_ACTIVE_ER'
          );
        }
      }

      patient = await req.prismaTenant.patient.create({
        data: {
          tenantId,
          hospitalId,
          mrn,
          firstName: body.firstName?.trim() || 'Unknown',
          lastName: body.lastName.trim(),
          gender: body.gender || 'UNKNOWN',
          dateOfBirth: approxDob,
          isApproximateDob: true,
          mobile: cleanMobile,
          registrationSource: 'EMERGENCY_FAST_TRACK',
          status: 'ACTIVE',
        },
      });
    }

    // 2. Find or create ER Department
    let erDept = await req.prismaTenant.department.findFirst({
      where: { branchId, code: 'ER' },
    });
    if (!erDept) {
      erDept = await req.prismaTenant.department.create({
        data: {
          branchId,
          name: 'Emergency Department',
          code: 'ER',
          type: 'EMERGENCY',
          isActive: true,
        },
      });
    }

    // 3. Assign only a real clinical Doctor (never convert an Admin/Nurse into an ER doctor)
    const doctor = await req.prismaTenant.doctor.findFirst({
      where: {
        isActive: true,
        user: {
          isActive: true,
          roles: { some: { role: { name: 'Doctor' } } },
        },
      },
    });

    // 4. Create Emergency Encounter
    const encounter = await req.prismaTenant.encounter.create({
      data: {
        tenantId,
        hospitalId,
        branchId,
        departmentId: erDept.id,
        doctorId: doctor ? doctor.id : null,
        patientId: patient.id,
        type: 'EMERGENCY',
        status: body.priority ? 'IN_PROGRESS' : 'OPEN',
      },
    });

    if (body.priority) {
      await req.prismaTenant.triageAssessment.create({
        data: {
          encounterId: encounter.id,
          arrivalMode: body.arrivalMode,
          priority: body.priority,
          chiefComplaint: body.chiefComplaint,
          consciousness: 'ALERT',
          triageNurseId: userId,
        },
      });
    } else if (body.chiefComplaint?.trim()) {
      await req.prismaTenant.encounterNote.create({
        data: {
          encounterId: encounter.id,
          authorId: userId,
          noteType: 'CHIEF_COMPLAINT',
          content: body.chiefComplaint.trim(),
        },
      });
    }

    // If MLC, create clinical alert
    if (body.isMlc) {
      await req.prismaTenant.patientAlert.create({
        data: {
          patientId: patient.id,
          alertType: 'ADMINISTRATIVE',
          description: `MEDICO-LEGAL CASE (MLC) - Police Station: ${body.policeStation || 'Pending notification'}`,
          severity: 'HIGH',
          recordedById: userId,
          isActive: true,
        },
      });
    }

    res.status(201).json({
      success: true,
      message: 'Emergency fast-track registration complete',
      data: {
        patient: {
          id: patient.id,
          mrn: patient.mrn,
          firstName: patient.firstName,
          lastName: patient.lastName,
          gender: patient.gender,
        },
        encounter: {
          id: encounter.id,
          status: encounter.status,
          type: encounter.type,
          startTime: encounter.startTime,
        },
        isMlc: body.isMlc,
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/emergency/triage (Perform ESI Triage Assessment)
router.post('/triage', requirePermission('emergency.triage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const hospitalId = req.hospitalId || (req.user as any)?.hospitalId || '';
    const branchId = req.branchId || (req.user as any)?.branchId || '';

    const body = TriageSchema.parse(req.body);

    let encounterId = body.encounterId;

    if (!encounterId) {
      if (!body.patientId) {
        throw AppError.badRequest('Either encounterId or patientId is required to record triage');
      }

      // Find active ER encounter or create one
      let encounter = await req.prismaTenant.encounter.findFirst({
        where: {
          tenantId,
          patientId: body.patientId,
          type: 'EMERGENCY',
          status: { in: ['OPEN', 'IN_PROGRESS'] },
        },
      });

      if (!encounter) {
        let erDept = await req.prismaTenant.department.findFirst({
          where: { branchId, code: 'ER' },
        });
        if (!erDept) {
          erDept = await req.prismaTenant.department.create({
            data: {
              branchId,
              name: 'Emergency Department',
              code: 'ER',
              type: 'EMERGENCY',
            },
          });
        }

        const doctor = await req.prismaTenant.doctor.findFirst({
          where: {
            isActive: true,
            user: {
              isActive: true,
              roles: { some: { role: { name: 'Doctor' } } },
            },
          },
        });

        encounter = await req.prismaTenant.encounter.create({
          data: {
            tenantId,
            hospitalId,
            branchId,
            departmentId: erDept.id,
            doctorId: doctor ? doctor.id : null,
            patientId: body.patientId,
            type: 'EMERGENCY',
            status: 'IN_PROGRESS',
          },
        });
      }
      encounterId = encounter.id;
    }

    const currentEncounter = await req.prismaTenant.encounter.findFirst({
      where: { tenantId, id: encounterId },
      include: {
        patient: {
          include: {
            allergies: { where: { status: 'ACTIVE' } },
            alerts: { where: { isActive: true } },
          },
        },
      },
    });

    if (!currentEncounter) {
      throw AppError.notFound('Encounter not found');
    }

    // Upsert Triage Assessment & mark encounter IN_PROGRESS
    const triage = await req.prismaTenant.triageAssessment.upsert({
      where: { encounterId },
      update: {
        arrivalMode: body.arrivalMode,
        priority: body.priority,
        chiefComplaint: body.chiefComplaint,
        consciousness: body.consciousness,
        painScore: body.painScore ?? null,
        triageNurseId: userId,
      },
      create: {
        encounterId,
        arrivalMode: body.arrivalMode,
        priority: body.priority,
        chiefComplaint: body.chiefComplaint,
        consciousness: body.consciousness,
        painScore: body.painScore ?? null,
        triageNurseId: userId,
      },
    });

    if (currentEncounter.status === 'OPEN') {
      await req.prismaTenant.encounter.update({
        where: { id: encounterId },
        data: { status: 'IN_PROGRESS' },
      });
    }

    // Record Vitals if provided
    let vitalsRecord: any = null;
    if (body.vitals) {
      const created = await req.prismaTenant.vitalRecord.create({
        data: {
          encounterId,
          bpSystolic: body.vitals.systolic ? Math.round(body.vitals.systolic) : undefined,
          bpDiastolic: body.vitals.diastolic ? Math.round(body.vitals.diastolic) : undefined,
          pulse: body.vitals.heartRate ? Math.round(body.vitals.heartRate) : undefined,
          temperature: body.vitals.temperature,
          respiratoryRate: body.vitals.respiratoryRate ? Math.round(body.vitals.respiratoryRate) : undefined,
          spo2: body.vitals.oxygenSaturation,
          recordedById: userId,
        },
      });

      vitalsRecord = {
        ...created,
        bloodPressure: created.bpSystolic && created.bpDiastolic ? `${created.bpSystolic}/${created.bpDiastolic}` : null,
        pulseRate: created.pulse,
        oxygenSaturation: created.spo2,
      };

      const triageNews2 = calculateNews2({
        respRate: created.respiratoryRate ?? undefined,
        spo2: created.spo2 ?? undefined,
        bpSystolic: created.bpSystolic ?? undefined,
        pulse: created.pulse ?? undefined,
        temperature: created.temperature ?? undefined,
      });
      if (triageNews2.score >= 5 || triageNews2.redFlag) {
        await triggerNews2EscalationAlert({
          prismaTenant: req.prismaTenant,
          tenantId,
          patientId: currentEncounter.patientId,
          userId,
          news2: triageNews2,
          source: 'OPD_VITALS',
          encounterId,
        });
      } else {
        await resolveNormalizedNews2Alerts({
          prismaTenant: req.prismaTenant,
          tenantId,
          patientId: currentEncounter.patientId,
        });
      }
      (vitalsRecord as any).news2 = triageNews2;
    }

    // MLC Alert
    if (body.isMlc) {
      await req.prismaTenant.patientAlert.create({
        data: {
          patientId: currentEncounter.patientId,
          alertType: 'ADMINISTRATIVE',
          description: `MEDICO-LEGAL CASE (MLC) - ${body.policeStation || 'Police Notification Pending'}`,
          severity: 'HIGH',
          recordedById: userId,
        },
      });
    }

    // Trigger Charge Capture Port (Loose coupling with billing)
    const charge = await chargeCaptureService.postCharge({
      tenantId,
      hospitalId,
      branchId,
      patientId: currentEncounter.patientId,
      encounterId,
      chargeCode: 'ER-TRIAGE-LEVEL-' + body.priority,
      description: `Emergency Triage Level ${body.priority} Assessment`,
      quantity: 1,
      unitPrice: body.priority === 'RED' ? 250 : body.priority === 'ORANGE' ? 175 : 100,
      sourceModule: 'EMERGENCY',
      sourceReferenceId: triage.id,
      createdById: userId,
    });

    res.status(201).json({
      success: true,
      message: 'Emergency triage documented successfully',
      data: {
        encounterId,
        triageAssessment: triage,
        vitals: vitalsRecord,
        patientBanner: {
          mrn: currentEncounter.patient.mrn,
          name: `${currentEncounter.patient.firstName} ${currentEncounter.patient.lastName}`,
          gender: currentEncounter.patient.gender,
          allergies: currentEncounter.patient.allergies.map((a: any) => a.allergen),
          alerts: currentEncounter.patient.alerts.map((a: any) => a.description),
        },
        charge,
        receiptMode: charge.receiptMode,
        isBilled: charge.isBilled,
      },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/emergency/board (Emergency Tracking Board)
router.get('/board', requirePermission('emergency.board.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const now = new Date();
    const { page, limit, skip } = parsePagination(req.query, 50, 100);

    const branchId = req.branchId || (req.query.branchId ? String(req.query.branchId) : undefined);
    const where: any = {
      tenantId,
      type: 'EMERGENCY',
      status: { in: ['OPEN', 'IN_PROGRESS'] },
      // Once the patient is admitted to a ward the visit belongs to IPD, not the ER board
      admission: { is: null },
      ...(branchId && branchId !== 'all' ? { branchId } : {}),
    };

    await autoCloseStaleErVisits(req.prismaTenant, req.tenantId).catch(() => {});
    const [encounters, allBoardMeta] = await Promise.all([
      req.prismaTenant.encounter.findMany({
        where,
        include: {
          patient: {
            select: {
              id: true,
              mrn: true,
              firstName: true,
              lastName: true,
              gender: true,
              dateOfBirth: true,
              allergies: { where: { status: 'ACTIVE' }, select: { allergen: true } },
              alerts: { where: { isActive: true }, select: { description: true, severity: true } },
            },
          },
          triageAssessment: true,
          notes: { where: { noteType: 'CHIEF_COMPLAINT' }, orderBy: { createdAt: 'desc' }, take: 1, select: { content: true } },
          vitals: { orderBy: { recordedAt: 'desc' }, take: 1 },
          doctor: { include: { user: { select: { firstName: true, lastName: true } } } },
        },
        orderBy: { startTime: 'asc' },
        skip,
        take: limit,
      }),
      req.prismaTenant.encounter.findMany({
        where,
        select: {
          id: true,
          startTime: true,
          triageAssessment: { select: { priority: true } },
        },
      }),
    ]);
    const total = allBoardMeta.length;

    // Priority rank mapping: RED is highest urgency
    const priorityWeight: Record<string, number> = {
      RED: 1,
      ORANGE: 2,
      YELLOW: 3,
      GREEN: 4,
      BLUE: 5,
    };

    // Board columns: Waiting (not triaged) -> Triaged -> In Treatment -> Awaiting Admission.
    // Treatment start and an "admit" disposition are recorded as audit events on the encounter.
    const stageEvents = encounters.length
      ? await req.prismaTenant.auditLog.findMany({
          where: {
            entity: 'Encounter',
            entityId: { in: encounters.map((e: any) => e.id) },
            action: { in: ['ER_TREATMENT_STARTED', 'ER_DISPOSITION_RECORDED'] },
          },
          select: { entityId: true, action: true, after: true },
        })
      : [];
    const startedIds = new Set(
      stageEvents.filter((e: any) => e.action === 'ER_TREATMENT_STARTED').map((e: any) => e.entityId)
    );
    const admitIds = new Set(
      stageEvents
        .filter((e: any) => e.action === 'ER_DISPOSITION_RECORDED' && (e.after as any)?.disposition === 'ADMIT')
        .map((e: any) => e.entityId)
    );
    const stageOf = (enc: any) =>
      admitIds.has(enc.id)
        ? 'AWAITING_ADMISSION'
        : startedIds.has(enc.id)
        ? 'IN_TREATMENT'
        : enc.triageAssessment
        ? 'TRIAGED'
        : 'WAITING';

    const board = encounters
      .map((enc: any) => {
        const triage = enc.triageAssessment;
        const priority = triage?.priority || 'YELLOW';
        const waitMinutes = Math.floor((now.getTime() - new Date(enc.startTime).getTime()) / (1000 * 60));
        const latestVitals = enc.vitals[0] || null;
        const thresholdByPriority: Record<string, number> = {
          RED: 5,
          ORANGE: 10,
          YELLOW: 30,
          GREEN: 60,
          BLUE: 120,
        };
        const waitThresholdMinutes = thresholdByPriority[priority] ?? 30;
        const waitBreached = waitMinutes > waitThresholdMinutes;
        const escalationLevel =
          waitMinutes >= waitThresholdMinutes * 2 || (priority === 'RED' && waitBreached)
            ? 'CRITICAL'
            : waitBreached
              ? 'BREACHED'
              : waitMinutes >= Math.floor(waitThresholdMinutes * 0.75)
                ? 'WARNING'
                : 'NORMAL';

        return {
          encounterId: enc.id,
          patient: enc.patient,
          priority,
          priorityRank: priorityWeight[priority] || 99,
          chiefComplaint: triage?.chiefComplaint || enc.notes?.[0]?.content || 'Pending assessment',
          consciousness: triage?.consciousness || 'ALERT',
          painScore: triage?.painScore ?? null,
          arrivalMode: triage?.arrivalMode || 'WALK_IN',
          arrivalTime: enc.startTime,
          elapsedMinutes: waitMinutes,
          waitThresholdMinutes,
          waitBreached,
          escalationLevel,
          attendingDoctor: enc.doctor?.user ? `Dr. ${enc.doctor.user.firstName} ${enc.doctor.user.lastName}` : null,
          latestVitals,
          status: enc.status,
          stage: stageOf(enc),
        };
      })
      .sort((a: any, b: any) => a.priorityRank - b.priorityRank || b.elapsedMinutes - a.elapsedMinutes);

    const boardThresholdByPriority: Record<string, number> = {
      RED: 5,
      ORANGE: 10,
      YELLOW: 30,
      GREEN: 60,
      BLUE: 120,
    };

    const allStageEvents = allBoardMeta.length
      ? await req.prismaTenant.auditLog.findMany({
          where: {
            entity: 'Encounter',
            entityId: { in: allBoardMeta.map((e: any) => e.id) },
            action: { in: ['ER_TREATMENT_STARTED', 'ER_DISPOSITION_RECORDED'] },
          },
          select: { entityId: true, action: true, after: true },
        })
      : [];
    const allStartedIds = new Set(
      allStageEvents.filter((e: any) => e.action === 'ER_TREATMENT_STARTED').map((e: any) => e.entityId)
    );
    const allAdmitIds = new Set(
      allStageEvents
        .filter((e: any) => e.action === 'ER_DISPOSITION_RECORDED' && (e.after as any)?.disposition === 'ADMIT')
        .map((e: any) => e.entityId)
    );

    const summaryCounts = {
      total,
      waiting: 0,
      triaged: 0,
      inTreatment: 0,
      awaitingAdmission: 0,
      breachedCount: 0,
      red: 0,
      orange: 0,
      yellow: 0,
      green: 0,
      blue: 0,
    };
    for (const em of allBoardMeta as any[]) {
      const stage = allAdmitIds.has(em.id)
        ? 'AWAITING_ADMISSION'
        : allStartedIds.has(em.id)
        ? 'IN_TREATMENT'
        : em.triageAssessment
        ? 'TRIAGED'
        : 'WAITING';
      if (stage === 'WAITING') summaryCounts.waiting += 1;
      else if (stage === 'TRIAGED') summaryCounts.triaged += 1;
      else if (stage === 'IN_TREATMENT') summaryCounts.inTreatment += 1;
      else if (stage === 'AWAITING_ADMISSION') summaryCounts.awaitingAdmission += 1;

      const pri = em.triageAssessment?.priority;
      if (pri === 'RED') summaryCounts.red += 1;
      else if (pri === 'ORANGE') summaryCounts.orange += 1;
      else if (pri === 'YELLOW') summaryCounts.yellow += 1;
      else if (pri === 'GREEN') summaryCounts.green += 1;
      else if (pri === 'BLUE') summaryCounts.blue += 1;

      const thresh = boardThresholdByPriority[pri || 'YELLOW'] ?? 30;
      const waitMins = Math.floor((now.getTime() - new Date(em.startTime).getTime()) / (1000 * 60));
      if (waitMins > thresh) summaryCounts.breachedCount += 1;
    }

    res.json({
      success: true,
      data: {
        patients: board,
        counts: summaryCounts,
        pagination: buildPaginationMeta(page, limit, total),
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/emergency/encounters/:id/start-treatment (Triaged -> In Treatment on the board)
router.post('/encounters/:id/start-treatment', requirePermission('emergency.triage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const encounter = await req.prismaTenant.encounter.findFirst({
      where: { tenantId, id: req.params.id, type: 'EMERGENCY' },
      include: { triageAssessment: true },
    });
    if (!encounter) throw AppError.notFound('Emergency encounter not found');
    if (encounter.status === 'COMPLETED' || encounter.status === 'CANCELLED') {
      throw AppError.badRequest('This emergency visit is already closed', 'ENCOUNTER_CLOSED');
    }
    if (!encounter.triageAssessment) {
      throw AppError.badRequest('Triage the patient before starting treatment', 'TRIAGE_REQUIRED');
    }

    // The doctor who starts treatment becomes the attending ER doctor
    const doctor = await req.prismaTenant.doctor.findFirst({ where: { userId } });
    const updated = await req.prismaTenant.$transaction(async (tx: any) => {
      const enc = await tx.encounter.update({
        where: { id: encounter.id },
        data: { status: 'IN_PROGRESS', ...(doctor ? { doctorId: doctor.id } : {}) },
      });
      await tx.auditLog.create({
        data: {
          tenantId,
          userId,
          action: 'ER_TREATMENT_STARTED',
          entity: 'Encounter',
          entityId: encounter.id,
          after: { doctorId: doctor?.id || null },
        },
      });
      return enc;
    });

    res.json({ success: true, message: 'Treatment started', data: { encounterId: updated.id, stage: 'IN_TREATMENT' } });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/emergency/encounters/:id/resuscitation (Document Resuscitation Event)
router.post('/encounters/:id/resuscitation', requirePermission('emergency.triage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const encounterId = req.params.id;

    const body = ResuscitationSchema.parse(req.body);

    const encounter = await req.prismaTenant.encounter.findFirst({
      where: { tenantId, id: encounterId },
    });
    if (!encounter) throw AppError.notFound('Encounter not found');

    const event = await req.prismaTenant.emergencyResuscitationEvent.create({
      data: {
        encounterId,
        startTime: new Date(body.startTime),
        endTime: body.endTime ? new Date(body.endTime) : null,
        eventDescription: body.eventDescription,
        interventions: body.interventions,
        outcome: body.outcome,
        recordedById: userId,
      },
    });

    res.status(201).json({
      success: true,
      message: 'Resuscitation event logged',
      data: event,
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/emergency/encounters/:id/disposition (Record ER Patient Disposition)
router.post('/encounters/:id/disposition', requirePermission('emergency.triage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const encounterId = req.params.id;

    const body = DispositionSchema.parse(req.body);

    const encounter = await req.prismaTenant.encounter.findFirst({
      where: { tenantId, id: encounterId },
    });
    if (!encounter) throw AppError.notFound('Encounter not found');
    if (encounter.status === 'COMPLETED' || encounter.status === 'CANCELLED') {
      throw AppError.badRequest(
        `Cannot record disposition for an encounter with status "${encounter.status}"`,
        'ENCOUNTER_CLOSED'
      );
    }

    const isAdmit = body.disposition === 'ADMIT';
    const updated = await req.prismaTenant.$transaction(async (tx: any) => {
      const enc = await tx.encounter.update({
        where: { id: encounterId },
        data: {
          status: isAdmit ? 'IN_PROGRESS' : 'COMPLETED',
          ...(isAdmit ? {} : { endTime: new Date() }),
        },
      });
      await tx.auditLog.create({
        data: {
          tenantId,
          userId: req.user!.userId,
          action: 'ER_DISPOSITION_RECORDED',
          entity: 'Encounter',
          entityId: encounterId,
          after: {
            disposition: body.disposition,
            notes: body.notes || null,
          },
        },
      });
      return enc;
    });

    res.json({
      success: true,
      message: `Emergency disposition recorded: ${body.disposition}`,
      data: {
        encounterId: updated.id,
        disposition: body.disposition,
        status: updated.status,
        endTime: updated.endTime,
        notes: body.notes || null,
      },
    });
  } catch (error) {
    next(error);
  }
});

export default router;
