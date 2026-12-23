import { Router } from 'express';
import { z } from 'zod';
import crypto from 'crypto';
import { prisma } from '@enterprise-hms/database';
import { authenticateToken, requireModule, requirePermission, requireAnyPermission } from '../middleware/auth';
import { authRateLimiter, videoCallRateLimiter } from '../middleware/rateLimit';
import { entitlementService } from '../services/entitlementService';
import { CLEARED_SIGNALS, syncVideoCall, videoFields, VideoCallSyncSchema } from '../services/videoCall';
import { AppError } from '../utils/errors';
import { assertSlotBookable } from './scheduling';

const router = Router();
const JOIN_TOKEN_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const STALE_TELEMED_IN_PROGRESS_MS = 4 * 60 * 60 * 1000;
const STALE_TELEMED_SCHEDULED_MS = 2 * 60 * 60 * 1000;

export function computeTelemedJoinExpiresAt(s: { createdAt: Date | string; appointment?: { endTime?: Date | string | null } | null }): Date {
  if (s.appointment?.endTime) {
    return new Date(new Date(s.appointment.endTime).getTime() + 24 * 60 * 60 * 1000);
  }
  return new Date(new Date(s.createdAt).getTime() + JOIN_TOKEN_MAX_AGE_MS);
}

export async function autoCloseStaleTelemedicineSessions(db: any, tenantId?: string) {
  const now = new Date();
  const staleInProgressCutoff = new Date(now.getTime() - STALE_TELEMED_IN_PROGRESS_MS);
  const staleScheduledCutoff = new Date(now.getTime() - STALE_TELEMED_SCHEDULED_MS);
  const tenantFilter = tenantId ? { tenantId } : {};

  const [staleInProgress, staleScheduled] = await Promise.all([
    db.telemedicineSession.findMany({
      where: { ...tenantFilter, status: 'IN_PROGRESS', startedAt: { lt: staleInProgressCutoff } },
      select: { id: true, appointmentId: true, encounterId: true, startedAt: true },
      take: 50,
    }),
    db.telemedicineSession.findMany({
      where: {
        ...tenantFilter,
        status: 'SCHEDULED',
        appointment: { endTime: { lt: staleScheduledCutoff } },
      },
      select: { id: true, appointmentId: true },
      take: 50,
    }),
  ]);

  for (const s of staleInProgress) {
    const durationSeconds = s.startedAt ? Math.max(0, Math.floor((now.getTime() - new Date(s.startedAt).getTime()) / 1000)) : null;
    await db.telemedicineSession.updateMany({
      where: { id: s.id, status: 'IN_PROGRESS' },
      data: { status: 'COMPLETED', endedAt: now, durationSeconds, ...CLEARED_SIGNALS },
    });
    if (s.encounterId) {
      await db.encounter.updateMany({
        where: { id: s.encounterId, status: 'IN_PROGRESS' },
        data: { status: 'COMPLETED', endTime: now },
      });
    }
    await db.appointment.updateMany({
      where: { id: s.appointmentId, status: { in: ['SCHEDULED', 'CHECKED_IN', 'IN_CONSULTATION'] } },
      data: { status: 'COMPLETED' },
    });
  }

  for (const s of staleScheduled) {
    await db.telemedicineSession.updateMany({
      where: { id: s.id, status: 'SCHEDULED' },
      data: { status: 'NO_SHOW', ...CLEARED_SIGNALS },
    });
    await db.appointment.updateMany({
      where: { id: s.appointmentId, status: 'SCHEDULED' },
      data: { status: 'NO_SHOW' },
    });
  }

  return { closedInProgress: staleInProgress.length, closedScheduled: staleScheduled.length };
}

async function validatePublicJoinSession(token: string) {
  if (!token || token.length < 16) {
    throw AppError.notFound('Consultation link not found');
  }
  const session = await prisma.telemedicineSession.findUnique({
    where: { joinToken: token },
    include: {
      ...sessionInclude,
      tenant: { select: { id: true, isActive: true, status: true } },
    },
  });
  if (!session) {
    throw AppError.notFound('Consultation link not found');
  }
  if (!session.tenant?.isActive || session.tenant?.status === 'SUSPENDED') {
    throw AppError.forbidden('Organization account is inactive or suspended');
  }
  const enabled = await entitlementService.isModuleEnabled(session.tenantId, 'scheduling');
  if (!enabled) {
    throw AppError.moduleNotEnabled('scheduling');
  }
  const expiresAt = computeTelemedJoinExpiresAt(session);
  if (Date.now() > expiresAt.getTime()) {
    throw AppError.badRequest('Consultation link has expired', 'TELEMEDICINE_TOKEN_EXPIRED');
  }
  return session;
}

// The patient may enter after giving consent, from 15 minutes before the slot or once the doctor has started.
function assertPatientMayEnter(session: any) {
  if (['CANCELLED', 'COMPLETED', 'NO_SHOW'].includes(session.status)) {
    throw AppError.badRequest('This consultation is no longer active');
  }
  if (!session.consentGiven) {
    throw AppError.badRequest('Patient consent is required before joining the consultation');
  }
  if (session.status !== 'IN_PROGRESS' && session.appointment?.startTime) {
    const openAtMs = new Date(session.appointment.startTime).getTime() - 15 * 60 * 1000;
    if (Date.now() < openAtMs) {
      throw AppError.badRequest('Video room opens 15 minutes before the scheduled appointment time');
    }
  }
}

const RescheduleSessionSchema = z.object({
  appointmentDate: z.string().min(4),
  startTime: z.string().min(4),
  endTime: z.string().min(4),
});

const CreateSessionSchema = z.object({
  appointmentId: z.string().uuid(),
  notes: z.string().optional(),
});

const sessionInclude = {
  appointment: {
    select: {
      id: true,
      appointmentDate: true,
      startTime: true,
      endTime: true,
      type: true,
      status: true,
      reason: true,
    },
  },
  patient: { select: { id: true, firstName: true, lastName: true, mrn: true } },
  doctor: {
    select: {
      id: true,
      specialization: true,
      user: { select: { firstName: true, lastName: true, email: true } },
    },
  },
};

function mapSession(s: any) {
  const joinExpiresAt = computeTelemedJoinExpiresAt(s);
  return {
    id: s.id,
    appointmentId: s.appointmentId,
    encounterId: s.encounterId,
    patientId: s.patientId,
    patientName: s.patient ? `${s.patient.firstName} ${s.patient.lastName}`.trim() : undefined,
    patientMrn: s.patient?.mrn,
    doctorId: s.doctorId,
    doctorName: s.doctor?.user
      ? `${s.doctor.user.firstName} ${s.doctor.user.lastName}`.trim()
      : undefined,
    specialization: s.doctor?.specialization,
    status: s.status,
    consentGiven: s.consentGiven,
    consentAt: s.consentAt,
    patientJoinedAt: s.patientJoinedAt,
    doctorJoinedAt: s.doctorJoinedAt,
    startedAt: s.startedAt,
    endedAt: s.endedAt,
    durationSeconds: s.durationSeconds,
    notes: s.notes,
    appointment: s.appointment,
    ...videoFields(s.roomName),
    joinPath: `/telemedicine/join/${s.joinToken}`,
    joinExpiresAt: joinExpiresAt.toISOString(),
    isExpired: Date.now() > joinExpiresAt.getTime(),
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
  };
}

// ---------------------------------------------------------------------------
// Public patient routes (no login — the unguessable joinToken is the key).
// Registered BEFORE authenticateToken on purpose.
// ---------------------------------------------------------------------------

// GET /api/v1/telemedicine/join/:token - Patient join page data
router.get('/join/:token', authRateLimiter, async (req, res, next) => {
  try {
    const session = await validatePublicJoinSession(req.params.token);
    if (session.status === 'CANCELLED' || session.status === 'NO_SHOW') {
      return next(AppError.badRequest('This consultation was cancelled'));
    }

    res.json({
      success: true,
      data: {
        status: session.status,
        consentGiven: session.consentGiven,
        patientFirstName: session.patient?.firstName,
        doctorName: session.doctor?.user
          ? `${session.doctor.user.firstName} ${session.doctor.user.lastName}`.trim()
          : undefined,
        specialization: session.doctor?.specialization,
        appointmentDate: session.appointment?.appointmentDate,
        startTime: session.appointment?.startTime,
        ...videoFields(session.roomName),
      },
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/telemedicine/join/:token/consent - Patient records consent
router.post('/join/:token/consent', authRateLimiter, async (req, res, next) => {
  try {
    const session = await validatePublicJoinSession(req.params.token);
    if (session.status === 'CANCELLED' || session.status === 'COMPLETED' || session.status === 'NO_SHOW') {
      return next(AppError.badRequest('This consultation is no longer active'));
    }

    const consentAt = new Date();
    const recordingConsent = Boolean(req.body?.recordingConsent);
    const updated = await prisma.telemedicineSession.update({
      where: { id: session.id },
      data: {
        consentGiven: true,
        consentAt,
        status: session.status === 'SCHEDULED' ? 'WAITING' : session.status,
      },
    });

    await prisma.auditLog
      .create({
        data: {
          tenantId: session.tenantId,
          action: 'TELEMEDICINE_CONSENT_RECORDED',
          entity: 'TelemedicineSession',
          entityId: session.id,
          after: {
            consentGiven: true,
            recordingConsent,
            consentAt: consentAt.toISOString(),
            appointmentId: session.appointmentId,
            patientId: session.patientId,
          },
        },
      })
      .catch(() => {});

    res.json({ success: true, data: { status: updated.status, consentGiven: true, recordingConsent } });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/telemedicine/join/:token/joined - Patient entered the video room
router.post('/join/:token/joined', authRateLimiter, async (req, res, next) => {
  try {
    const session = await validatePublicJoinSession(req.params.token);
    assertPatientMayEnter(session);

    const updated = await prisma.telemedicineSession.update({
      where: { id: session.id },
      data: { patientJoinedAt: new Date() },
    });

    res.json({ success: true, data: { status: updated.status, patientJoinedAt: updated.patientJoinedAt } });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/telemedicine/join/:token/call - Patient's call screen checks in
router.post('/join/:token/call', videoCallRateLimiter, async (req, res, next) => {
  try {
    const body = VideoCallSyncSchema.parse(req.body);
    const session = await validatePublicJoinSession(req.params.token);
    // A closed session is reported by the sync itself, so the screen can say the consult ended
    if (!['CANCELLED', 'COMPLETED', 'NO_SHOW'].includes(session.status)) assertPatientMayEnter(session);
    res.json({ success: true, data: await syncVideoCall(prisma, session, 'patient', body) });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// Authenticated staff routes
// ---------------------------------------------------------------------------
router.use(authenticateToken);
router.use(requireModule('telemedicine'));
// ---------------------------------------------------------------------------

// POST /api/v1/telemedicine - Create a teleconsult session for an appointment
router.post('/', requirePermission('telemedicine.create'), async (req, res, next) => {
  try {
    const body = CreateSessionSchema.parse(req.body);

    const appointment = await req.prismaTenant.appointment.findFirst({
      where: { id: body.appointmentId },
    });
    if (!appointment) {
      return next(AppError.badRequest('Appointment not found'));
    }
    if (appointment.type !== 'VIDEO') {
      return next(AppError.badRequest('Video sessions can only be created for Video Consultation appointments'));
    }
    if (appointment.status === 'CANCELLED' || appointment.status === 'COMPLETED' || appointment.status === 'NO_SHOW') {
      return next(AppError.badRequest('Cannot create a teleconsult for a cancelled/completed appointment'));
    }

    const existing = await req.prismaTenant.telemedicineSession.findFirst({
      where: { appointmentId: body.appointmentId },
    });
    if (existing) {
      return next(AppError.conflict('A telemedicine session already exists for this appointment'));
    }

    const session = await req.prismaTenant.telemedicineSession.create({
      data: {
        appointmentId: appointment.id,
        patientId: appointment.patientId,
        doctorId: appointment.doctorId,
        roomName: `hms-${crypto.randomUUID()}`,
        joinToken: crypto.randomBytes(24).toString('hex'),
        notes: body.notes,
      },
      include: sessionInclude,
    });

    await req.prismaTenant.auditLog.create({
      data: {
        tenantId: req.tenantId!,
        userId: req.user!.userId,
        action: 'TELEMEDICINE_SESSION_CREATED',
        entity: 'TelemedicineSession',
        entityId: session.id,
        after: { appointmentId: appointment.id, patientId: appointment.patientId, doctorId: appointment.doctorId },
      },
    });

    res.status(201).json({ success: true, data: mapSession(session) });
  } catch (err: any) {
    if (err?.code === 'P2002') {
      return next(AppError.conflict('A telemedicine session already exists for this appointment'));
    }
    next(err);
  }
});

// GET /api/v1/telemedicine - List sessions
router.get('/', requireAnyPermission(['telemedicine.consult', 'telemedicine.create', 'telemedicine.update', 'telemedicine.read']), async (req, res, next) => {
  try {
    await autoCloseStaleTelemedicineSessions(req.prismaTenant, req.tenantId).catch(() => {});
    const where: any = {};
    if (req.query.status) where.status = req.query.status as string;
    if (req.query.doctorId) where.doctorId = req.query.doctorId as string;
    if (req.query.patientId) where.patientId = req.query.patientId as string;

    const sessions = await req.prismaTenant.telemedicineSession.findMany({
      where,
      include: sessionInclude,
      orderBy: { createdAt: 'desc' },
      take: 100,
    });

    res.json({ success: true, data: sessions.map(mapSession) });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/telemedicine/:id
router.get('/:id', requireAnyPermission(['telemedicine.consult', 'telemedicine.create', 'telemedicine.update', 'telemedicine.read']), async (req, res, next) => {
  try {
    const session = await req.prismaTenant.telemedicineSession.findUnique({
      where: { id: req.params.id },
      include: sessionInclude,
    });

    if (!session) {
      return next(AppError.notFound('Telemedicine session not found'));
    }

    res.json({ success: true, data: mapSession(session) });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/telemedicine/:id/start - Doctor starts the consult.
// Creates the clinical Encounter (type TELECONSULT) so prescriptions,
// vitals, diagnoses etc. work exactly like a normal OPD visit.
router.post('/:id/start', requirePermission('telemedicine.consult'), async (req, res, next) => {
  try {
    const session = await req.prismaTenant.telemedicineSession.findUnique({
      where: { id: req.params.id },
    });
    if (!session) {
      return next(AppError.notFound('Telemedicine session not found'));
    }
    if (session.status === 'COMPLETED' || session.status === 'CANCELLED') {
      return next(AppError.badRequest('This session is already closed'));
    }
    if (!session.consentGiven) {
      return next(AppError.badRequest('Patient consent is required before starting the consult'));
    }

    const appointment = await req.prismaTenant.appointment.findFirst({
      where: { id: session.appointmentId },
      include: { branch: { select: { id: true, hospitalId: true } } },
    });
    if (!appointment) {
      return next(AppError.badRequest('Linked appointment not found'));
    }

    let encounterId = session.encounterId;
    if (!encounterId) {
      const existingEncounter = await req.prismaTenant.encounter.findFirst({
        where: { appointmentId: appointment.id },
      });
      if (existingEncounter) {
        encounterId = existingEncounter.id;
      } else {
        const encounter = await req.prismaTenant.encounter.create({
          data: {
            hospitalId: appointment.branch?.hospitalId || req.hospitalId || req.tenantId!,
            branchId: appointment.branchId,
            departmentId: appointment.departmentId,
            doctorId: appointment.doctorId,
            patientId: appointment.patientId,
            appointmentId: appointment.id,
            type: 'TELECONSULT',
            status: 'IN_PROGRESS',
            startTime: new Date(),
          },
        });
        encounterId = encounter.id;
      }
    }

    await req.prismaTenant.appointment.update({
      where: { id: appointment.id },
      data: { status: 'IN_CONSULTATION' },
    });

    const updated = await req.prismaTenant.telemedicineSession.update({
      where: { id: session.id },
      data: {
        status: 'IN_PROGRESS',
        doctorJoinedAt: new Date(),
        startedAt: session.startedAt || new Date(),
        encounterId,
      },
      include: sessionInclude,
    });

    await req.prismaTenant.auditLog.create({
      data: {
        tenantId: req.tenantId!,
        userId: req.user!.userId,
        action: 'TELEMEDICINE_SESSION_STARTED',
        entity: 'TelemedicineSession',
        entityId: updated.id,
        after: { status: 'IN_PROGRESS', encounterId, appointmentId: appointment.id },
      },
    });

    res.json({ success: true, data: mapSession(updated) });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/telemedicine/:id/call - Doctor's call screen checks in
router.post('/:id/call', requirePermission('telemedicine.consult'), async (req, res, next) => {
  try {
    const body = VideoCallSyncSchema.parse(req.body);
    const session = await req.prismaTenant.telemedicineSession.findUnique({
      where: { id: req.params.id },
      select: { id: true, status: true, doctorSignal: true, patientSignal: true },
    });
    if (!session) {
      return next(AppError.notFound('Telemedicine session not found'));
    }
    if (session.status === 'SCHEDULED' || session.status === 'WAITING') {
      return next(AppError.badRequest('Start the consult before opening the video'));
    }
    res.json({ success: true, data: await syncVideoCall(req.prismaTenant, session, 'doctor', body) });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/telemedicine/:id/end - Doctor ends the consult
router.post('/:id/end', requirePermission('telemedicine.consult'), async (req, res, next) => {
  try {
    const session = await req.prismaTenant.telemedicineSession.findUnique({
      where: { id: req.params.id },
    });
    if (!session) {
      return next(AppError.notFound('Telemedicine session not found'));
    }
    if (session.status !== 'IN_PROGRESS') {
      return next(AppError.badRequest('Only an in-progress session can be ended'));
    }

    const endedAt = new Date();
    const durationSeconds = session.startedAt
      ? Math.max(0, Math.floor((endedAt.getTime() - session.startedAt.getTime()) / 1000))
      : null;

    if (session.encounterId) {
      await req.prismaTenant.encounter.update({
        where: { id: session.encounterId },
        data: { status: 'COMPLETED', endTime: endedAt },
      });
    }

    await req.prismaTenant.appointment.update({
      where: { id: session.appointmentId },
      data: { status: 'COMPLETED' },
    });

    const updated = await req.prismaTenant.telemedicineSession.update({
      where: { id: session.id },
      data: { status: 'COMPLETED', endedAt, durationSeconds, ...CLEARED_SIGNALS },
      include: sessionInclude,
    });

    await req.prismaTenant.auditLog.create({
      data: {
        tenantId: req.tenantId!,
        userId: req.user!.userId,
        action: 'TELEMEDICINE_SESSION_COMPLETED',
        entity: 'TelemedicineSession',
        entityId: updated.id,
        after: { status: 'COMPLETED', durationSeconds, encounterId: session.encounterId },
      },
    });

    res.json({ success: true, data: mapSession(updated) });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/telemedicine/:id/cancel
router.post('/:id/cancel', requirePermission('telemedicine.update'), async (req, res, next) => {
  try {
    const session = await req.prismaTenant.telemedicineSession.findUnique({
      where: { id: req.params.id },
    });
    if (!session) {
      return next(AppError.notFound('Telemedicine session not found'));
    }
    if (session.status === 'COMPLETED') {
      return next(AppError.badRequest('A completed session cannot be cancelled'));
    }

    const updated = await req.prismaTenant.$transaction(async (tx: any) => {
      if (session.appointmentId) {
        await tx.appointment.update({
          where: { id: session.appointmentId },
          data: { status: 'CANCELLED' },
        }).catch(() => {});
      }
      return tx.telemedicineSession.update({
        where: { id: session.id },
        data: { status: 'CANCELLED', ...CLEARED_SIGNALS },
        include: sessionInclude,
      });
    });

    res.json({ success: true, data: mapSession(updated) });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/telemedicine/:id/reschedule
router.post('/:id/reschedule', requirePermission('telemedicine.update'), async (req, res, next) => {
  try {
    const parsed = RescheduleSessionSchema.parse(req.body);
    const session = await req.prismaTenant.telemedicineSession.findUnique({
      where: { id: req.params.id },
    });
    if (!session) {
      return next(AppError.notFound('Telemedicine session not found'));
    }
    if (session.status === 'COMPLETED' || session.status === 'IN_PROGRESS') {
      return next(AppError.badRequest('An in-progress or completed session cannot be rescheduled'));
    }

    const start = new Date(parsed.startTime);
    const end = new Date(parsed.endTime);
    const apptDate = new Date(parsed.appointmentDate);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || Number.isNaN(apptDate.getTime()) || end <= start) {
      return next(AppError.badRequest('Valid appointmentDate, startTime, and endTime are required'));
    }
    if (end.getTime() <= Date.now()) {
      return next(AppError.badRequest('Choose a time that has not passed yet'));
    }

    // Same doctor-hours and double-booking rules as a normal appointment
    const appointment = await req.prismaTenant.appointment.findFirst({
      where: { id: session.appointmentId },
      select: { id: true, doctorId: true, branchId: true },
    });
    if (!appointment) {
      return next(AppError.badRequest('Linked appointment not found'));
    }
    await assertSlotBookable(req, {
      doctorId: appointment.doctorId,
      branchId: appointment.branchId,
      dateKey: apptDate.toISOString().slice(0, 10),
      slotStart: start,
      slotEnd: end,
      excludeAppointmentId: appointment.id,
    });

    await req.prismaTenant.appointment.update({
      where: { id: session.appointmentId },
      data: {
        appointmentDate: apptDate,
        startTime: start,
        endTime: end,
        status: 'SCHEDULED',
      },
    });

    const updated = await req.prismaTenant.telemedicineSession.update({
      where: { id: session.id },
      data: { status: session.consentGiven ? 'WAITING' : 'SCHEDULED' },
      include: sessionInclude,
    });

    res.json({ success: true, data: mapSession(updated) });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/telemedicine/:id/no-show
router.post('/:id/no-show', requirePermission('telemedicine.update'), async (req, res, next) => {
  try {
    const session = await req.prismaTenant.telemedicineSession.findUnique({
      where: { id: req.params.id },
    });
    if (!session) {
      return next(AppError.notFound('Telemedicine session not found'));
    }
    if (session.status === 'COMPLETED' || session.status === 'IN_PROGRESS') {
      return next(AppError.badRequest('This session cannot be marked as no-show'));
    }

    await req.prismaTenant.appointment.update({
      where: { id: session.appointmentId },
      data: { status: 'NO_SHOW' },
    });

    const updated = await req.prismaTenant.telemedicineSession.update({
      where: { id: session.id },
      data: { status: 'NO_SHOW', ...CLEARED_SIGNALS },
      include: sessionInclude,
    });

    res.json({ success: true, data: mapSession(updated) });
  } catch (err) {
    next(err);
  }
});

export default router;
