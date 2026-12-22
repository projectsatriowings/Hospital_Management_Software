import { Router } from 'express';
import { z } from 'zod';
import { authenticateToken, requireModule, requirePermission, requireAnyPermission } from '../middleware/auth';
import { AppError } from '../utils/errors';
import { parseIstToUtcDate, formatIstTimeRange } from '../utils/otTime';
import { chargeCaptureService } from '../services/chargeCaptureService';
import { autoCloseStaleOtSchedules } from '../services/staleCleanupService';

const router = Router();

router.use(authenticateToken);
router.use(requireModule('ot'));

// Schemas
const CreateTheatreSchema = z.object({
  name: z.string().min(1, 'Name is required'),
  code: z.string().min(1, 'Code is required'),
  type: z.enum(['MAJOR', 'MINOR', 'ENDOSCOPY', 'CARDIAC']).default('MAJOR'),
  branchId: z.string().optional(),
});

const CreateSurgeryRequestSchema = z.object({
  patientId: z.string().min(1, 'Patient ID is required'),
  encounterId: z.string().optional(),
  procedureName: z.string().trim().min(1, 'Procedure name is required'),
  diagnosis: z.string().optional(),
  priority: z.enum(['ROUTINE', 'URGENT', 'EMERGENCY']).default('ROUTINE'),
  preferredDate: z.string().optional(),
  requestedById: z.string().optional(),
});

const CreateSurgeryScheduleSchema = z
  .object({
    requestId: z.string().optional(),
    patientId: z.string().optional(),
    procedureName: z.string().optional(),
    diagnosis: z.string().optional(),
    priority: z.enum(['ROUTINE', 'URGENT', 'EMERGENCY']).optional().default('ROUTINE'),
    otId: z.string().min(1, 'Operating theatre ID is required'),
    surgeonUserId: z.string().optional(),
    anaesthetistUserId: z.string().optional(),
    anaesthesiaType: z.string().optional(),
    procedureFee: z.number().min(0).optional(),
    scheduledStart: z.string().min(1, 'Scheduled start time is required'),
    scheduledEnd: z.string().min(1, 'Scheduled end time is required'),
  })
  .refine((d) => Boolean(d.requestId || (d.patientId && d.procedureName?.trim())), {
    message: 'Either a pending surgery request or a patient and procedure name are required',
  });

const AddTeamMemberSchema = z.object({
  userId: z.string().min(1, 'User ID is required'),
  role: z.enum(['SURGEON', 'ASST_SURGEON', 'ANESTHETIST', 'SCRUB_NURSE', 'CIRCULATING_NURSE']),
});

const WhoSafetyChecklistSchema = z.object({
  // Sign In (Before induction of anaesthesia)
  patientIdentityConfirmed: z.boolean(),
  surgicalSiteMarked: z.boolean(),
  anaesthesiaMachineCheckComplete: z.boolean(),
  pulseOximeterFunctioning: z.boolean(),
  knownAllergiesReviewed: z.boolean(),
  difficultAirwayAssessed: z.boolean(),
  bloodLossRiskAssessed: z.boolean(), // > 500ml anticipated

  // Time Out (Before skin incision)
  teamIntroduced: z.boolean(),
  verbalConfirmationPatientSiteProcedure: z.boolean(),
  anticipatedCriticalEventsReviewed: z.boolean(),
  antibioticProphylaxisGiven: z.boolean(), // within 60 minutes
  essentialImagingDisplayed: z.boolean(),

  // Sign Out (Before patient leaves operating room)
  procedureNameRecorded: z.boolean(),
  instrumentNeedleSpongeCountComplete: z.boolean(),
  specimenLabeledCorrectly: z.boolean(),
  equipmentIssuesIdentified: z.boolean(),
  keyConcernsForRecoveryReviewed: z.boolean(),

  notes: z.string().optional(),
});

const CreateProcedureNoteSchema = z.object({
  authorId: z.string().optional(),
  preOpDiagnosis: z.string().trim().min(1, 'Pre-op diagnosis is required'),
  postOpDiagnosis: z.string().trim().min(1, 'Post-op diagnosis is required'),
  findings: z.string().trim().min(1, 'Findings are required'),
  procedureDetails: z.string().trim().min(1, 'Procedure details are required'),
  complications: z.string().optional(),
  bloodLoss: z.number().int().min(0).optional(),
});

const CreateImplantRecordSchema = z
  .object({
    patientId: z.string().optional(),
    implantName: z.string().optional(),
    itemName: z.string().optional(),
    manufacturer: z.string().optional(),
    serialNumber: z.string().optional(),
    lotNumber: z.string().optional(),
    quantity: z.number().int().positive().optional(),
    cost: z.number().min(0).optional(),
  })
  .refine((d) => Boolean((d.implantName || d.itemName || '').trim()), {
    message: 'Implant name is required',
    path: ['implantName'],
  });

const AnaesthesiaRecordSchema = z.object({
  anaesthesiaType: z.enum(['GENERAL', 'SPINAL', 'EPIDURAL', 'REGIONAL', 'LOCAL', 'SEDATION']),
  asaGrade: z.enum(['ASA I', 'ASA II', 'ASA III', 'ASA IV', 'ASA V', 'ASA E']).default('ASA I'),
  airwayManagement: z.string().optional(),
  agentsUsed: z.string().min(1, 'Anaesthetic agents / drugs used are required'),
  inductionTime: z.string().optional(),
  extubationTime: z.string().optional(),
  intraOpVitalsNotes: z.string().optional(),
  recoveryStatus: z.enum(['STABLE_PACU', 'ICU_TRANSFER', 'WARD_READY', 'DELAYED_RECOVERY']).default('STABLE_PACU'),
  complications: z.string().optional(),
});

// =========================================================================
// 1. OPERATING THEATRES
// =========================================================================

// GET /api/v1/ot/theatres
router.get('/theatres', requirePermission('ot.theatres.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    await autoCloseStaleOtSchedules(req.prismaTenant, tenantId).catch(() => {});
    const now = new Date();
    const theatres = await req.prismaTenant.operatingTheatre.findMany({
      where: { tenantId },
      include: {
        branch: { select: { id: true, name: true } },
        schedules: {
          where: {
            OR: [
              { status: { in: ['PREPARING', 'IN_PROGRESS'] } },
              { status: 'SCHEDULED', scheduledStart: { gte: now } },
            ],
          },
          include: {
            request: {
              include: { patient: true },
            },
            team: {
              include: { user: { select: { id: true, firstName: true, lastName: true } } },
            },
          },
          orderBy: { scheduledStart: 'asc' },
        },
      },
      orderBy: { name: 'asc' },
    });

    res.json({ success: true, data: theatres });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/ot/theatres
router.post('/theatres', requirePermission('ot.theatres.create'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const data = CreateTheatreSchema.parse(req.body);

    let branchId = data.branchId;
    if (!branchId) {
      const b = await req.prismaTenant.branch.findFirst();
      branchId = b?.id;
    }
    if (!branchId) {
      throw AppError.badRequest('Hospital branch is required to create an operating theatre');
    }

    const theatre = await req.prismaTenant.operatingTheatre.create({
      data: {
        tenantId,
        branchId,
        name: data.name,
        code: data.code.toUpperCase(),
        type: data.type,
        status: 'AVAILABLE',
      },
    });

    res.status(201).json({ success: true, data: theatre });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/ot/theatres/:id/status
router.patch('/theatres/:id/status', requirePermission('ot.theatres.update'), async (req, res, next) => {
  try {
    const { status } = req.body;
    if (!['AVAILABLE', 'IN_USE', 'MAINTENANCE'].includes(status)) {
      throw AppError.badRequest('Invalid status. Must be AVAILABLE, IN_USE, or MAINTENANCE');
    }

    const theatre = await req.prismaTenant.operatingTheatre.update({
      where: { id: req.params.id },
      data: { status },
    });

    res.json({ success: true, data: theatre });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 2. SURGERY REQUESTS
// =========================================================================

// GET /api/v1/ot/requests
router.get('/requests', requirePermission('ot.requests.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { status, priority, patientId } = req.query;
    const where: any = { tenantId };
    if (status) where.status = String(status);
    if (priority) where.priority = String(priority);
    if (patientId) where.patientId = String(patientId);

    const requests = await req.prismaTenant.surgeryRequest.findMany({
      where,
      include: {
        patient: true,
        encounter: true,
        requestedBy: {
          include: { user: { select: { id: true, firstName: true, lastName: true, email: true } } },
        },
        schedules: {
          include: {
            ot: true,
            team: {
              include: { user: { select: { id: true, firstName: true, lastName: true } } },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    res.json({ success: true, data: requests });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/ot/requests
router.post('/requests', requirePermission('ot.requests.create'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const data = CreateSurgeryRequestSchema.parse(req.body);

    let requestedById = data.requestedById;
    if (!requestedById) {
      const doc = await req.prismaTenant.doctor.findFirst({
        where: { userId: req.user!.userId },
      });
      if (doc) requestedById = doc.id;
      else {
        const anyDoc = await req.prismaTenant.doctor.findFirst();
        requestedById = anyDoc?.id;
      }
    }
    if (!requestedById) {
      throw AppError.badRequest('A registered doctor is required to place a surgery request');
    }

    let encounterId = data.encounterId;
    if (!encounterId) {
      const existingEncounter = await req.prismaTenant.encounter.findFirst({
        where: { patientId: data.patientId, status: { in: ['WAITING', 'IN_PROGRESS', 'CHECKED_IN'] } },
        orderBy: { createdAt: 'desc' },
      });
      if (existingEncounter) {
        encounterId = existingEncounter.id;
      } else {
        const [hosp, branch, dept] = await Promise.all([
          req.prismaTenant.hospital.findFirst({ where: { isActive: true }, select: { id: true } }),
          req.prismaTenant.branch.findFirst({ where: { isActive: true }, select: { id: true } }),
          req.prismaTenant.department.findFirst({ where: { isActive: true }, select: { id: true } }),
        ]);
        if (!hosp || !branch || !dept) {
          throw AppError.badRequest('Hospital, branch, and department are required to create a surgery request');
        }
        const createdEncounter = await req.prismaTenant.encounter.create({
          data: {
            tenantId,
            hospitalId: hosp.id,
            branchId: branch.id,
            departmentId: dept.id,
            patientId: data.patientId,
            type: 'IPD',
            status: 'IN_PROGRESS',
          },
        });
        encounterId = createdEncounter.id;
      }
    }

    const request = await req.prismaTenant.surgeryRequest.create({
      data: {
        tenantId,
        patientId: data.patientId,
        encounterId,
        requestedById,
        procedureName: data.procedureName,
        diagnosis: data.diagnosis?.trim() || undefined,
        priority: data.priority,
        preferredDate: data.preferredDate ? new Date(data.preferredDate) : null,
        status: 'REQUESTED',
      },
      include: {
        patient: true,
        requestedBy: {
          include: { user: { select: { id: true, firstName: true, lastName: true } } },
        },
      },
    });

    res.status(201).json({ success: true, data: request });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 3. SURGERY SCHEDULING (WITH CONFLICT DETECTION)
// =========================================================================

// GET /api/v1/ot/doctors (Active doctors for Surgeon / Anaesthetist dropdowns regardless of scheduling module)
router.get('/doctors', requirePermission('ot.schedules.read'), async (req, res, next) => {
  try {
    const [docs, doctorUsers] = await Promise.all([
      req.prismaTenant.doctor.findMany({
        where: { isActive: true },
        include: {
          user: { select: { id: true, firstName: true, lastName: true } },
          department: { select: { id: true, name: true } },
        },
        orderBy: { createdAt: 'asc' },
      }),
      req.prismaTenant.user
        .findMany({
          where: {
            isActive: true,
            userRoles: { some: { role: { name: { equals: 'Doctor', mode: 'insensitive' } } } },
          },
          select: { id: true, firstName: true, lastName: true },
          orderBy: { firstName: 'asc' },
        })
        .catch(() => []),
    ]);
    const seenUserIds = new Set(docs.map((d: any) => d.userId).filter(Boolean));
    const normalized = [
      ...docs.map((d: any) => ({
        id: d.id,
        userId: d.userId,
        firstName: d.user?.firstName || '',
        lastName: d.user?.lastName || '',
        name: `${d.user?.firstName || ''} ${d.user?.lastName || ''}`.trim() || 'Doctor',
        specialization: d.specialization || '',
        departmentName: d.department?.name || '',
      })),
      ...doctorUsers
        .filter((u: any) => !seenUserIds.has(u.id))
        .map((u: any) => ({
          id: u.id,
          userId: u.id,
          firstName: u.firstName || '',
          lastName: u.lastName || '',
          name: `${u.firstName || ''} ${u.lastName || ''}`.trim() || 'Doctor',
          specialization: '',
          departmentName: '',
        })),
    ];
    res.json({ success: true, data: normalized });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/ot/schedules
router.get('/schedules', requirePermission('ot.schedules.read'), async (req, res, next) => {
  try {
    const { otId, date, status } = req.query;
    const where: any = {};
    if (otId) where.otId = String(otId);
    if (status) where.status = String(status);
    if (date) {
      const rawDate = String(date).trim();
      const istDay = /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
        ? rawDate
        : new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Asia/Kolkata',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
          }).format(new Date(rawDate));
      const dayStart = new Date(`${istDay}T00:00:00.000+05:30`);
      const dayEnd = new Date(`${istDay}T23:59:59.999+05:30`);
      if (!Number.isNaN(dayStart.getTime()) && !Number.isNaN(dayEnd.getTime())) {
        where.scheduledStart = { gte: dayStart, lte: dayEnd };
      }
    }

    await autoCloseStaleOtSchedules(req.prismaTenant, req.tenantId).catch(() => {});
    const schedules = await req.prismaTenant.surgerySchedule.findMany({
      where,
      include: {
        ot: true,
        request: {
          include: {
            patient: true,
            requestedBy: {
              include: { user: { select: { id: true, firstName: true, lastName: true } } },
            },
          },
        },
        team: {
          include: { user: { select: { id: true, firstName: true, lastName: true } } },
        },
        notes: {
          orderBy: { createdAt: 'desc' },
          include: { author: { include: { user: { select: { id: true, firstName: true, lastName: true } } } } },
        },
        implants: true,
      },
      orderBy: { scheduledStart: 'asc' },
    });

    const anaesthesiaKeys = schedules.map((s: any) => `ot_anaesthesia_${s.id}`);
    const checklistKeys = schedules.map((s: any) => `ot_who_checklist_${s.id}`);
    const settingRows = schedules.length
      ? await req.prismaTenant.systemSetting.findMany({
          where: { tenantId: req.tenantId!, key: { in: [...anaesthesiaKeys, ...checklistKeys] } },
        })
      : [];
    const anaesthesiaMap = new Map<string, any>();
    const checklistMap = new Map<string, any>();
    for (const st of settingRows as any[]) {
      try {
        const parsed = JSON.parse(st.value);
        if (st.key.startsWith('ot_anaesthesia_')) {
          anaesthesiaMap.set(st.key.replace('ot_anaesthesia_', ''), parsed);
        } else if (st.key.startsWith('ot_who_checklist_')) {
          checklistMap.set(st.key.replace('ot_who_checklist_', ''), parsed);
        }
      } catch {
        // ignore parse failure
      }
    }

    res.json({
      success: true,
      data: schedules.map((s: any) => ({
        ...s,
        anaesthesiaRecord: anaesthesiaMap.get(s.id) || null,
        whoChecklist: checklistMap.get(s.id) || null,
      })),
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/ot/schedules
router.post('/schedules', requirePermission('ot.schedules.create'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const data = CreateSurgeryScheduleSchema.parse(req.body);
    const start = parseIstToUtcDate(data.scheduledStart);
    const end = parseIstToUtcDate(data.scheduledEnd);

    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      throw AppError.badRequest('Invalid scheduled start or end date/time');
    }
    if (start.getTime() < Date.now() - 5 * 60_000) {
      throw AppError.badRequest('Surgery cannot be scheduled in the past', 'PAST_SCHEDULE_NOT_ALLOWED');
    }
    if (end <= start) {
      throw AppError.badRequest('Scheduled end time must be after start time');
    }

    const theatre = await req.prismaTenant.operatingTheatre.findFirst({
      where: { id: data.otId },
      select: { id: true, name: true, branchId: true },
    });
    if (!theatre) {
      throw AppError.notFound('Operating Theatre not found');
    }

    // 1. CONFLICT DETECTION: Check if OT is already booked for this overlapping timeframe
    const otConflict = await req.prismaTenant.surgerySchedule.findFirst({
      where: {
        otId: data.otId,
        status: { in: ['SCHEDULED', 'PREPARING', 'IN_PROGRESS'] },
        AND: [
          { scheduledStart: { lt: end } },
          { scheduledEnd: { gt: start } },
        ],
      },
      include: {
        request: true,
        ot: true,
      },
    });

    if (otConflict) {
      throw AppError.conflict(
        `OT Conflict Detected: ${otConflict.ot.name} is already booked for "${otConflict.request.procedureName}" (${formatIstTimeRange(otConflict.scheduledStart, otConflict.scheduledEnd)}).`
      );
    }

    // 2. SURGEON CONFLICT DETECTION: Check if the assigned surgeon has an overlapping booking
    if (data.surgeonUserId) {
      const surgeonConflict = await req.prismaTenant.surgerySchedule.findFirst({
        where: {
          status: { in: ['SCHEDULED', 'PREPARING', 'IN_PROGRESS'] },
          team: {
            some: {
              userId: data.surgeonUserId,
              role: 'SURGEON',
            },
          },
          AND: [
            { scheduledStart: { lt: end } },
            { scheduledEnd: { gt: start } },
          ],
        },
        include: {
          request: true,
          ot: true,
        },
      });
      if (surgeonConflict) {
        throw AppError.conflict(
          `Surgeon Conflict Detected: The selected surgeon is already scheduled in ${surgeonConflict.ot.name} for "${surgeonConflict.request.procedureName}" (${formatIstTimeRange(surgeonConflict.scheduledStart, surgeonConflict.scheduledEnd)}).`
        );
      }
    }

    const teamCreate: Array<{ userId: string; role: string }> = [];
    if (data.surgeonUserId) teamCreate.push({ userId: data.surgeonUserId, role: 'SURGEON' });
    if (data.anaesthetistUserId) teamCreate.push({ userId: data.anaesthetistUserId, role: 'ANESTHETIST' });

    const schedule = await req.prismaTenant.$transaction(async (tx: any) => {
      // Resolve or create SurgeryRequest when scheduling directly with patient + procedure
      let targetRequestId = data.requestId;
      if (!targetRequestId && data.patientId && data.procedureName) {
        let activeEncounter = await tx.encounter.findFirst({
          where: {
            tenantId,
            patientId: data.patientId,
            status: { in: ['OPEN', 'IN_PROGRESS'] },
          },
          orderBy: { createdAt: 'desc' },
        });
        if (!activeEncounter) {
          const preferredBranchId = theatre.branchId || req.branchId;
          const [hosp, branch, dept] = await Promise.all([
            tx.hospital.findFirst({ where: { tenantId }, select: { id: true } }),
            preferredBranchId
              ? tx.branch.findFirst({ where: { id: preferredBranchId, isActive: true }, select: { id: true } })
              : tx.branch.findFirst({ where: { isActive: true }, select: { id: true } }),
            preferredBranchId
              ? tx.department.findFirst({ where: { branchId: preferredBranchId, isActive: true }, select: { id: true } })
              : tx.department.findFirst({ where: { isActive: true }, select: { id: true } }),
          ]);
          const fallbackDept = dept || (await tx.department.findFirst({ where: { isActive: true }, select: { id: true } }));
          if (!hosp || !branch || !fallbackDept) {
            throw AppError.badRequest('Hospital, branch, and department are required to schedule surgery');
          }
          activeEncounter = await tx.encounter.create({
            data: {
              tenantId,
              hospitalId: hosp.id,
              branchId: branch.id,
              departmentId: fallbackDept.id,
              patientId: data.patientId,
              type: 'IPD',
              status: 'IN_PROGRESS',
            },
          });
        }

        let doctor = data.surgeonUserId
          ? await tx.doctor.findFirst({ where: { userId: data.surgeonUserId } })
          : null;
        if (!doctor) {
          doctor = await tx.doctor.findFirst({ where: { isActive: true } });
        }
        if (!doctor) {
          throw AppError.badRequest('At least one active doctor profile is required to create a surgery request');
        }

        const createdReq = await tx.surgeryRequest.create({
          data: {
            tenantId,
            patientId: data.patientId,
            encounterId: activeEncounter.id,
            requestedById: doctor.id,
            procedureName: data.procedureName.trim(),
            diagnosis: data.diagnosis?.trim() || undefined,
            priority: data.priority || 'ROUTINE',
            preferredDate: start,
            status: 'SCHEDULED',
          },
        });
        targetRequestId = createdReq.id;
      }

      if (!targetRequestId) {
        throw AppError.badRequest('Surgery request ID is required');
      }

      const createdSchedule = await tx.surgerySchedule.create({
        data: {
          requestId: targetRequestId,
          otId: data.otId,
          scheduledStart: start,
          scheduledEnd: end,
          status: 'SCHEDULED',
          ...(teamCreate.length > 0 ? { team: { create: teamCreate } } : {}),
        },
        include: {
          ot: true,
          request: {
            include: { patient: true },
          },
          team: {
            include: { user: { select: { id: true, firstName: true, lastName: true } } },
          },
        },
      });

      await tx.surgeryRequest.update({
        where: { id: targetRequestId },
        data: { status: 'SCHEDULED' },
      });

      let anaesthesiaRecord: any = null;
      if (data.anaesthesiaType) {
        anaesthesiaRecord = {
          anaesthesiaType: data.anaesthesiaType,
          recordedAt: new Date().toISOString(),
        };
        await tx.systemSetting.upsert({
          where: { tenantId_key: { tenantId, key: `ot_anaesthesia_${createdSchedule.id}` } },
          create: {
            tenantId,
            key: `ot_anaesthesia_${createdSchedule.id}`,
            value: JSON.stringify(anaesthesiaRecord),
          },
          update: {
            value: JSON.stringify(anaesthesiaRecord),
          },
        });
      }

      return { ...createdSchedule, anaesthesiaRecord };
    });

    res.status(201).json({ success: true, data: schedule, message: 'Surgery scheduled successfully' });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/ot/schedules/:id/status
router.patch('/schedules/:id/status', requirePermission('ot.schedules.update'), async (req, res, next) => {
  try {
    const { status } = req.body;
    const validStatuses = ['SCHEDULED', 'PREPARING', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'];
    if (!validStatuses.includes(status)) {
      throw AppError.badRequest(`Invalid status. Must be one of: ${validStatuses.join(', ')}`);
    }

    const current = await req.prismaTenant.surgerySchedule.findUnique({
      where: { id: req.params.id },
      include: { ot: true, request: true, team: true },
    });
    if (!current) {
      throw AppError.notFound('Surgery schedule not found');
    }

    const ALLOWED_SURGERY_TRANSITIONS: Record<string, string[]> = {
      SCHEDULED: ['PREPARING', 'IN_PROGRESS', 'CANCELLED'],
      PREPARING: ['IN_PROGRESS', 'CANCELLED'],
      IN_PROGRESS: ['COMPLETED', 'CANCELLED'],
      COMPLETED: [],
      CANCELLED: [],
    };
    if (
      current.status !== status &&
      !ALLOWED_SURGERY_TRANSITIONS[current.status]?.includes(status)
    ) {
      throw AppError.badRequest(
        `Invalid surgery status transition from ${current.status} to ${status}`,
        'INVALID_STATUS_TRANSITION'
      );
    }

    if (status === 'IN_PROGRESS' && current.scheduledStart && req.body?.allowEarlyStart !== true) {
      const scheduledMs = new Date(current.scheduledStart).getTime();
      const leadWindowMs = 30 * 60 * 1000;
      if (Number.isFinite(scheduledMs) && scheduledMs > Date.now() + leadWindowMs) {
        const whenStr = new Date(current.scheduledStart).toLocaleString('en-IN', {
          timeZone: 'Asia/Kolkata',
          dateStyle: 'medium',
          timeStyle: 'short',
        });
        throw AppError.badRequest(
          `Cannot start a surgery scheduled in the future (${whenStr} IST). Surgeries can only be started within 30 minutes of their scheduled start time.`,
          'FUTURE_SURGERY_NOT_DUE'
        );
      }
    }

    if ((status === 'PREPARING' || status === 'IN_PROGRESS') && req.body?.allowUnassignedTeam !== true) {
      const rolesInTeam = new Set((current.team || []).map((m: any) => String(m.role || '').toUpperCase()));
      if (!rolesInTeam.has('SURGEON') || !rolesInTeam.has('ANESTHETIST')) {
        throw AppError.badRequest(
          'Both a Lead Surgeon and an Anaesthetist must be assigned to the OT team before starting or preparing surgery.',
          'SURGICAL_TEAM_REQUIRED'
        );
      }
    }
    if (false && (!current.team || current.team.length === 0)) {
      throw AppError.badRequest(
        'Assign at least one surgical team member (Surgeon) before starting surgery',
        'SURGICAL_TEAM_REQUIRED'
      );
    }

    if (status === 'IN_PROGRESS' || status === 'COMPLETED') {
      const checklistSetting = await req.prismaTenant.systemSetting.findFirst({
        where: { tenantId: req.tenantId!, key: `ot_who_checklist_${current.id}` },
      });
      if (!checklistSetting) {
        throw AppError.badRequest(
          'WHO Surgical Safety Checklist must be completed and verified before starting or completing surgery',
          'WHO_CHECKLIST_REQUIRED'
        );
      }
      const parsedChecklist = JSON.parse(checklistSetting.value);
      if (!parsedChecklist.allPassed) {
        throw AppError.badRequest(
          'All mandatory WHO Surgical Safety Checklist items must pass before proceeding',
          'WHO_CHECKLIST_INCOMPLETE'
        );
      }
    }

    const updated = await req.prismaTenant.$transaction(async (tx: any) => {
      const claimed = await tx.surgerySchedule.updateMany({
        where: { id: current.id, status: current.status },
        data: {
          status,
          ...(status === 'IN_PROGRESS' && !current.actualStart ? { actualStart: new Date() } : {}),
          ...(status === 'COMPLETED' ? { actualEnd: new Date() } : {}),
        },
      });
      if (claimed.count === 0) {
        throw AppError.conflict('Surgery schedule status was updated concurrently');
      }

      if (status === 'IN_PROGRESS' && !current.actualStart) {
        await tx.operatingTheatre.update({
          where: { id: current.otId },
          data: { status: 'IN_USE' },
        });
      } else if (status === 'COMPLETED') {
        await tx.operatingTheatre.update({
          where: { id: current.otId },
          data: { status: 'AVAILABLE' },
        });

        await tx.housekeepingTask.create({
          data: {
            tenantId: req.tenantId!,
            branchId: current.ot.branchId,
            locationRef: current.ot.id,
            locationType: 'OT',
            taskType: 'TERMINAL',
            priority: 'HIGH',
            status: 'REQUESTED',
          },
        });

        await tx.sterilizationCycle
          .create({
            data: {
              tenantId: req.tenantId!,
              cycleNumber: `CSSD-OT-${current.id.slice(0, 8).toUpperCase()}`,
              autoclaveId: current.ot.name || 'OT-AUTOCLAVE-01',
              cycleType: 'STEAM_134C',
              startTime: new Date(),
              operatorId: req.user!.userId,
              status: 'IN_PROGRESS',
              notes: `Auto-queued instrument reprocessing for OT surgery (${current.request?.procedureName || current.id})`,
            },
          })
          .catch(() => {});

        // Post idempotent OT procedure charge on surgery completion
        if (current.request?.patientId) {
          const branch = await tx.branch.findUnique({
            where: { id: current.ot.branchId },
            select: { hospitalId: true },
          });
          if (branch?.hospitalId) {
            await chargeCaptureService.postCharge(
              {
                tenantId: req.tenantId!,
                hospitalId: branch.hospitalId,
                branchId: current.ot.branchId,
                patientId: current.request.patientId,
                encounterId: current.request.encounterId,
                chargeCode: 'OT-PROCEDURE',
                description: `OT Procedure: ${current.request.procedureName}`,
                quantity: 1,
                unitPrice: 5000,
                sourceModule: 'IPD',
                sourceReferenceId: current.id,
                createdById: req.user!.userId,
              },
              tx
            );
          }
        }
      } else if (status === 'CANCELLED') {
        await tx.operatingTheatre.update({
          where: { id: current.otId },
          data: { status: 'AVAILABLE' },
        });
      }

      await tx.auditLog.create({
        data: {
          tenantId: req.tenantId!,
          userId: req.user?.userId || null,
          action: status === 'CANCELLED' ? 'OT_SCHEDULE_CANCELLED' : 'OT_SCHEDULE_STATUS_UPDATED',
          entity: 'SurgerySchedule',
          entityId: current.id,
          before: { status: current.status, otId: current.otId },
          after: { status, reason: req.body?.reason || null },
        },
      });

      return tx.surgerySchedule.findUnique({
        where: { id: req.params.id },
        include: {
          ot: true,
          request: { include: { patient: true } },
        },
      });
    });

    res.json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/ot/schedules/:id/reschedule
router.patch('/schedules/:id/reschedule', requirePermission('ot.schedules.update'), async (req, res, next) => {
  try {
    const RescheduleOtSchema = z.object({
      scheduledStart: z.string().min(1),
      scheduledEnd: z.string().min(1),
      otId: z.string().min(1).optional(),
      reason: z.string().trim().min(3, 'Reschedule reason is required').optional(),
    });
    const body = RescheduleOtSchema.parse(req.body);
    const start = parseIstToUtcDate(body.scheduledStart);
    const end = parseIstToUtcDate(body.scheduledEnd);

    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      throw AppError.badRequest('Invalid scheduled start or end date/time');
    }
    if (start.getTime() < Date.now() - 5 * 60_000) {
      throw AppError.badRequest('Surgery cannot be rescheduled to a past date/time', 'PAST_SCHEDULE_NOT_ALLOWED');
    }
    if (end <= start) {
      throw AppError.badRequest('Scheduled end time must be after start time');
    }

    const current = await req.prismaTenant.surgerySchedule.findUnique({
      where: { id: req.params.id },
      include: { ot: true, request: true, team: true },
    });
    if (!current) throw AppError.notFound('Surgery schedule not found');
    if (current.status !== 'SCHEDULED') {
      throw AppError.badRequest(`Only SCHEDULED surgeries can be rescheduled (current: ${current.status})`);
    }

    const targetOtId = body.otId || current.otId;
    const otConflict = await req.prismaTenant.surgerySchedule.findFirst({
      where: {
        id: { not: current.id },
        otId: targetOtId,
        status: { in: ['SCHEDULED', 'PREPARING', 'IN_PROGRESS'] },
        AND: [{ scheduledStart: { lt: end } }, { scheduledEnd: { gt: start } }],
      },
      include: { ot: true, request: true },
    });
    if (otConflict) {
      throw AppError.conflict(
        `OT Conflict Detected: ${otConflict.ot.name} is already booked (${formatIstTimeRange(otConflict.scheduledStart, otConflict.scheduledEnd)}).`
      );
    }

    const surgeon = (current.team || []).find((m: any) => m.role === 'SURGEON');
    if (surgeon?.userId) {
      const surgeonConflict = await req.prismaTenant.surgerySchedule.findFirst({
        where: {
          id: { not: current.id },
          status: { in: ['SCHEDULED', 'PREPARING', 'IN_PROGRESS'] },
          team: { some: { userId: surgeon.userId, role: 'SURGEON' } },
          AND: [{ scheduledStart: { lt: end } }, { scheduledEnd: { gt: start } }],
        },
        include: { ot: true, request: true },
      });
      if (surgeonConflict) {
        throw AppError.conflict(
          `Surgeon Conflict Detected in ${surgeonConflict.ot.name} (${formatIstTimeRange(surgeonConflict.scheduledStart, surgeonConflict.scheduledEnd)}).`
        );
      }
    }

    const updated = await req.prismaTenant.$transaction(async (tx: any) => {
      const sched = await tx.surgerySchedule.update({
        where: { id: current.id },
        data: { otId: targetOtId, scheduledStart: start, scheduledEnd: end },
        include: { ot: true, request: { include: { patient: true } } },
      });
      await tx.auditLog.create({
        data: {
          tenantId: req.tenantId!,
          userId: req.user?.userId || null,
          action: 'OT_SCHEDULE_RESCHEDULED',
          entity: 'SurgerySchedule',
          entityId: current.id,
          before: { otId: current.otId, scheduledStart: current.scheduledStart, scheduledEnd: current.scheduledEnd },
          after: { otId: targetOtId, scheduledStart: start, scheduledEnd: end, reason: body.reason || null },
        },
      });
      return sched;
    });

    res.json({ success: true, data: updated, message: 'Surgery rescheduled successfully' });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 4. SURGICAL TEAM
// =========================================================================

// POST /api/v1/ot/schedules/:id/team
router.post('/schedules/:id/team', requirePermission('ot.schedules.update'), async (req, res, next) => {
  try {
    const data = AddTeamMemberSchema.parse(req.body);
    const member = await req.prismaTenant.surgicalTeam.create({
      data: {
        scheduleId: req.params.id,
        userId: data.userId,
        role: data.role,
      },
      include: {
        user: { select: { id: true, firstName: true, lastName: true, email: true } },
      },
    });

    res.status(201).json({ success: true, data: member });
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/ot/schedules/:id/team/:memberId
router.delete('/schedules/:id/team/:memberId', requirePermission('ot.schedules.update'), async (req, res, next) => {
  try {
    await req.prismaTenant.surgicalTeam.delete({
      where: { id: req.params.memberId },
    });
    res.json({ success: true, message: 'Team member removed' });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 5. WHO SURGICAL SAFETY CHECKLIST
// =========================================================================

// POST /api/v1/ot/schedules/:id/who-checklist
router.post('/schedules/:id/who-checklist', requirePermission('ot.schedules.update'), async (req, res, next) => {
  try {
    const schedule = await req.prismaTenant.surgerySchedule.findFirst({
      where: { id: req.params.id },
      include: { team: { select: { id: true } } },
    });
    if (!schedule) throw AppError.notFound('Surgery schedule not found');
    if (!schedule.team || schedule.team.length === 0) {
      throw AppError.badRequest(
        'Assign at least one surgical team member before completing the WHO Safety Checklist.',
        'OT_TEAM_REQUIRED_FOR_CHECKLIST'
      );
    }

    const checklist = WhoSafetyChecklistSchema.parse(req.body);
    const allPassed = Object.entries(checklist)
      .filter(([k]) => k !== 'notes')
      .every(([k, v]) => (k === 'equipmentIssuesIdentified' ? v === false : v === true));

    const record = {
      scheduleId: schedule.id,
      checklist,
      allPassed,
      verifiedAt: new Date().toISOString(),
      verifiedById: req.user!.userId,
      verifiedBy: req.user!.email || req.user!.userId,
    };

    const key = `ot_who_checklist_${schedule.id}`;
    const existing = await req.prismaTenant.systemSetting.findFirst({
      where: { tenantId: req.tenantId!, key },
    });
    if (existing) {
      await req.prismaTenant.systemSetting.update({
        where: { id: existing.id },
        data: { value: JSON.stringify(record) },
      });
    } else {
      await req.prismaTenant.systemSetting.create({
        data: { tenantId: req.tenantId!, key, value: JSON.stringify(record) },
      });
    }

    await req.prismaTenant.auditLog.create({
      data: {
        tenantId: req.tenantId!,
        userId: req.user!.userId,
        action: 'OT_WHO_CHECKLIST_RECORDED',
        entity: 'SurgerySchedule',
        entityId: schedule.id,
        after: record,
      },
    });

    res.json({
      success: true,
      data: record,
      message: allPassed
        ? 'WHO Surgical Safety Checklist complete and verified'
        : 'WHO Surgical Safety Checklist recorded with items pending',
    });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 6. PROCEDURE NOTE & IMPLANTS
// =========================================================================

// POST /api/v1/ot/schedules/:id/notes
router.post('/schedules/:id/notes', requirePermission('ot.notes.create'), async (req, res, next) => {
  try {
    const data = CreateProcedureNoteSchema.parse(req.body);
    let authorId = data.authorId;
    if (!authorId) {
      const doc = await req.prismaTenant.doctor.findFirst({
        where: { userId: req.user!.userId },
      });
      if (doc) authorId = doc.id;
      else {
        const anyDoc = await req.prismaTenant.doctor.findFirst();
        authorId = anyDoc?.id;
      }
    }
    if (!authorId) {
      throw AppError.badRequest('Doctor identity required for procedure note');
    }

    const schedule = await req.prismaTenant.surgerySchedule.findUnique({
      where: { id: req.params.id },
      select: { id: true },
    });
    if (!schedule) {
      throw AppError.notFound('Surgery schedule not found');
    }

    const existingNote = await req.prismaTenant.oTProcedureNote.findFirst({
      where: { scheduleId: req.params.id },
      orderBy: { createdAt: 'desc' },
    });

    const noteData = {
      authorId,
      preOpDiagnosis: data.preOpDiagnosis,
      postOpDiagnosis: data.postOpDiagnosis,
      findings: data.findings,
      procedureDetails: data.procedureDetails,
      complications: data.complications,
      bloodLoss: data.bloodLoss || 0,
    };

    const note = existingNote
      ? await req.prismaTenant.oTProcedureNote.update({
          where: { id: existingNote.id },
          data: noteData,
          include: {
            author: { include: { user: { select: { id: true, firstName: true, lastName: true } } } },
          },
        })
      : await req.prismaTenant.oTProcedureNote.create({
          data: {
            scheduleId: req.params.id,
            ...noteData,
          },
          include: {
            author: { include: { user: { select: { id: true, firstName: true, lastName: true } } } },
          },
        });

    await req.prismaTenant.auditLog.create({
      data: {
        tenantId: req.tenantId!,
        userId: req.user!.userId,
        action: existingNote ? 'OT_PROCEDURE_NOTE_UPDATED' : 'OT_PROCEDURE_NOTE_CREATED',
        entity: 'OTProcedureNote',
        entityId: note.id,
        after: {
          scheduleId: req.params.id,
          authorId,
          preOpDiagnosis: data.preOpDiagnosis,
          postOpDiagnosis: data.postOpDiagnosis,
        },
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      },
    });

    res.status(existingNote ? 200 : 201).json({ success: true, data: note });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/ot/schedules/:id/implants
router.post('/schedules/:id/implants', requirePermission('ot.implants.create'), async (req, res, next) => {
  try {
    const data = CreateImplantRecordSchema.parse(req.body);
    const schedule = await req.prismaTenant.surgerySchedule.findFirst({
      where: { id: req.params.id },
      include: { request: { select: { patientId: true } } },
    });
    if (!schedule) {
      throw AppError.notFound('Surgery schedule not found');
    }
    const resolvedPatientId = data.patientId || schedule.request?.patientId;
    if (!resolvedPatientId) {
      throw AppError.badRequest('Patient ID is required for implant record');
    }
    const resolvedImplantName = (data.implantName || data.itemName || '').trim();
    const implant = await req.prismaTenant.implantRecord.create({
      data: {
        scheduleId: req.params.id,
        patientId: resolvedPatientId,
        implantName: resolvedImplantName,
        manufacturer: data.manufacturer || undefined,
        serialNumber: data.serialNumber || undefined,
        lotNumber: data.lotNumber || undefined,
      },
      include: {
        patient: true,
      },
    });

    await req.prismaTenant.auditLog.create({
      data: {
        userId: req.user?.userId,
        action: 'OT_IMPLANT_RECORDED',
        entity: 'ImplantRecord',
        entityId: implant.id,
        after: {
          scheduleId: req.params.id,
          patientId: resolvedPatientId,
          implantName: resolvedImplantName,
          quantity: data.quantity ?? 1,
          cost: data.cost ?? 0,
        },
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      },
    });

    res.status(201).json({
      success: true,
      data: {
        ...implant,
        quantity: data.quantity ?? 1,
        cost: data.cost ?? 0,
      },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/ot/schedules/:id/anaesthesia
router.get('/schedules/:id/anaesthesia', requirePermission('ot.schedules.read'), async (req, res, next) => {
  try {
    const setting = await req.prismaTenant.systemSetting.findFirst({
      where: { tenantId: req.tenantId!, key: `ot_anaesthesia_${req.params.id}` },
    });
    res.json({ success: true, data: setting ? JSON.parse(setting.value) : null });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/ot/schedules/:id/anaesthesia
router.post('/schedules/:id/anaesthesia', requireAnyPermission(['ot.notes.create', 'ot.schedules.update']), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const data = AnaesthesiaRecordSchema.parse(req.body);
    const schedule = await req.prismaTenant.surgerySchedule.findFirst({
      where: { id: req.params.id },
      include: { request: { select: { patientId: true } } },
    });
    if (!schedule) {
      throw AppError.notFound('Surgery schedule not found');
    }

    const record = {
      scheduleId: schedule.id,
      patientId: schedule.request?.patientId || null,
      ...data,
      recordedById: req.user?.userId || null,
      recordedAt: new Date().toISOString(),
    };
    const key = `ot_anaesthesia_${schedule.id}`;
    const existing = await req.prismaTenant.systemSetting.findFirst({
      where: { tenantId, key },
    });
    if (existing) {
      await req.prismaTenant.systemSetting.update({
        where: { id: existing.id },
        data: { value: JSON.stringify(record) },
      });
    } else {
      await req.prismaTenant.systemSetting.create({
        data: { tenantId, key, value: JSON.stringify(record) },
      });
    }

    await req.prismaTenant.auditLog.create({
      data: {
        tenantId,
        userId: req.user?.userId,
        action: 'OT_ANAESTHESIA_RECORDED',
        entity: 'SurgerySchedule',
        entityId: schedule.id,
        after: record,
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      },
    });

    res.status(201).json({ success: true, data: record });
  } catch (error) {
    next(error);
  }
});

export default router;
