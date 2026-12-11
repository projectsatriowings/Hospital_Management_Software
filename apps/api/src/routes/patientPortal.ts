import { Router } from 'express';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { prisma } from '@enterprise-hms/database';
import { getEnv } from '@enterprise-hms/config';
import { authService } from '../services/authService';
import { AppError } from '../utils/errors';
import { entitlementService } from '../services/entitlementService';
import { authenticateToken, requirePermission } from '../middleware/auth';
import { authRateLimiter } from '../middleware/rateLimit';

const router = Router();

const ActivatePortalSchema = z.object({
  tenantCode: z.string().min(2, 'Hospital organization code is required'),
  mrn: z.string().min(2, 'MRN is required'),
  mobile: z.string().min(6, 'Mobile number is required'),
  dateOfBirth: z.string().min(4, 'Date of birth is required'),
  password: z.string().min(8, 'Password must be at least 8 characters'),
});

const LoginPortalSchema = z.object({
  mrn: z.string().min(2),
  password: z.string().min(1),
  tenantCode: z.string().min(2, 'Hospital organization code is required'),
});

const PortalAppointmentSchema = z.object({
  doctorId: z.string().min(1),
  branchId: z.string().min(1),
  departmentId: z.string().min(1),
  appointmentDate: z.string().min(4),
  startTime: z.string().min(4),
  endTime: z.string().min(4),
  reason: z.string().optional(),
});

interface PatientJwtPayload {
  type: 'PATIENT_PORTAL';
  patientId: string;
  tenantId: string;
  hospitalId: string;
  mrn: string;
}

function signPatientToken(payload: PatientJwtPayload): string {
  const secret = getEnv().JWT_SECRET;
  return jwt.sign(payload, secret, { expiresIn: '24h' });
}

async function authenticatePatient(req: any, _res: any, next: any) {
  try {
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (!token) throw AppError.unauthorized('Patient portal authentication required');

    const decoded = jwt.verify(token, getEnv().JWT_SECRET) as PatientJwtPayload;
    if (decoded.type !== 'PATIENT_PORTAL' || !decoded.patientId || !decoded.tenantId) {
      throw AppError.unauthorized('Invalid patient portal token');
    }

    const tenant = await prisma.tenant.findUnique({
      where: { id: decoded.tenantId },
      select: { isActive: true, status: true },
    });
    if (!tenant || !tenant.isActive || tenant.status === 'SUSPENDED' || tenant.status === 'INACTIVE') {
      throw AppError.forbidden('Hospital organization is inactive or suspended');
    }

    req.patientPortal = decoded;
    next();
  } catch (err: any) {
    if (err instanceof AppError) return next(err);
    next(AppError.unauthorized('Invalid or expired patient portal session'));
  }
}

// POST /api/v1/patient-portal/auth/activate (Identity-Verified Account Linking)
router.post('/auth/activate', authRateLimiter, async (req, res, next) => {
  try {
    const body = ActivatePortalSchema.parse(req.body);
    const lockKey = `portal:${body.tenantCode.toLowerCase()}:${body.mrn.toLowerCase()}`;
    authService.checkAccountLockout(lockKey);

    const tenant = await prisma.tenant.findFirst({ where: { code: body.tenantCode } });
    if (!tenant || !tenant.isActive || tenant.status === 'SUSPENDED' || tenant.status === 'INACTIVE') {
      throw AppError.notFound('Organization not found or inactive');
    }

    const patient = await prisma.patient.findFirst({
      where: { mrn: body.mrn, tenantId: tenant.id },
    });
    if (!patient) {
      authService.recordFailedLogin(lockKey);
      throw AppError.forbidden(
        'Identity verification failed: mobile number or date of birth does not match hospital records',
        'IDENTITY_VERIFICATION_FAILED'
      );
    }

    // Verify mobile AND dateOfBirth before linking (possession of MRN/ID alone is insufficient)
    const dobMatch =
      new Date(patient.dateOfBirth).toISOString().slice(0, 10) ===
      new Date(body.dateOfBirth).toISOString().slice(0, 10);
    const cleanInputMob = body.mobile.replace(/\D/g, '').slice(-10);
    const cleanPatMob = (patient.mobile || '').replace(/\D/g, '').slice(-10);

    if (!dobMatch || !cleanInputMob || cleanInputMob !== cleanPatMob) {
      authService.recordFailedLogin(lockKey);
      throw AppError.forbidden(
        'Identity verification failed: mobile number or date of birth does not match hospital records',
        'IDENTITY_VERIFICATION_FAILED'
      );
    }
    authService.resetFailedAttempts(lockKey);

    const acctKey = `portal_acct_${patient.id}`;
    const existingAcct = await prisma.systemSetting.findFirst({
      where: { tenantId: patient.tenantId, key: acctKey },
    });
    if (existingAcct) {
      throw AppError.conflict('Patient portal account is already activated for this MRN', 'ALREADY_LINKED');
    }

    const passwordHash = await authService.hashPassword(body.password);
    const account = {
      patientId: patient.id,
      tenantId: patient.tenantId,
      hospitalId: patient.hospitalId,
      mrn: patient.mrn,
      passwordHash,
      activatedAt: new Date().toISOString(),
    };

    await prisma.systemSetting.create({
      data: {
        tenantId: patient.tenantId,
        key: acctKey,
        value: JSON.stringify(account),
      },
    });

    await prisma.auditLog.create({
      data: {
        tenantId: patient.tenantId,
        action: 'PATIENT_PORTAL_ACTIVATED',
        entity: 'Patient',
        entityId: patient.id,
        after: { mrn: patient.mrn },
      },
    });

    const token = signPatientToken({
      type: 'PATIENT_PORTAL',
      patientId: patient.id,
      tenantId: patient.tenantId,
      hospitalId: patient.hospitalId,
      mrn: patient.mrn,
    });

    res.status(201).json({
      success: true,
      data: {
        token,
        patient: {
          id: patient.id,
          mrn: patient.mrn,
          firstName: patient.firstName,
          lastName: patient.lastName,
        },
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/patient-portal/auth/login
router.post('/auth/login', authRateLimiter, async (req, res, next) => {
  try {
    const body = LoginPortalSchema.parse(req.body);
    const lockKey = `portal:${body.tenantCode.toLowerCase()}:${body.mrn.toLowerCase()}`;
    authService.checkAccountLockout(lockKey);

    const tenant = await prisma.tenant.findFirst({ where: { code: body.tenantCode } });
    if (!tenant || !tenant.isActive || tenant.status === 'SUSPENDED' || tenant.status === 'INACTIVE') {
      authService.recordFailedLogin(lockKey);
      throw AppError.unauthorized('Invalid credentials');
    }

    const patient = await prisma.patient.findFirst({
      where: { mrn: body.mrn, tenantId: tenant.id },
    });
    if (!patient) {
      authService.recordFailedLogin(lockKey);
      throw AppError.unauthorized('Invalid MRN or password');
    }

    const acctSetting = await prisma.systemSetting.findFirst({
      where: { tenantId: patient.tenantId, key: `portal_acct_${patient.id}` },
    });
    if (!acctSetting) {
      authService.recordFailedLogin(lockKey);
      throw AppError.unauthorized('Invalid MRN or password');
    }

    const account = JSON.parse(acctSetting.value);
    const valid = await authService.verifyPassword(body.password, account.passwordHash);
    if (!valid) {
      authService.recordFailedLogin(lockKey);
      throw AppError.unauthorized('Invalid MRN or password');
    }
    authService.resetFailedAttempts(lockKey);

    const token = signPatientToken({
      type: 'PATIENT_PORTAL',
      patientId: patient.id,
      tenantId: patient.tenantId,
      hospitalId: patient.hospitalId,
      mrn: patient.mrn,
    });

    res.json({
      success: true,
      data: {
        token,
        patient: {
          id: patient.id,
          mrn: patient.mrn,
          firstName: patient.firstName,
          lastName: patient.lastName,
        },
      },
    });
  } catch (error) {
    next(error);
  }
});

// Helper to resolve authorized target patientId (self OR active non-expired guardian link)
async function resolveAuthorizedPatientId(
  session: PatientJwtPayload,
  requestedPatientId?: string,
  requiredScope?: string
): Promise<string> {
  if (!requestedPatientId || requestedPatientId === session.patientId) {
    return session.patientId;
  }

  const guardianLinks = await prisma.systemSetting.findMany({
    where: { tenantId: session.tenantId, key: { startsWith: 'portal_guardian_' } },
  });

  const now = Date.now();
  const validLink = guardianLinks
    .map((s) => {
      try {
        return JSON.parse(s.value);
      } catch {
        return null;
      }
    })
    .find(
      (g: any) =>
        g &&
        g.guardianPatientId === session.patientId &&
        g.dependentPatientId === requestedPatientId &&
        g.status === 'ACTIVE' &&
        (!g.expiresAt || new Date(g.expiresAt).getTime() > now) &&
        (!requiredScope || (Array.isArray(g.scopes) && g.scopes.includes(requiredScope)))
    );

  if (!validLink) {
    throw AppError.forbidden('You are not authorized to access this patient record', 'PORTAL_ACCESS_DENIED');
  }
  return requestedPatientId;
}

// GET /api/v1/patient-portal/me/dashboard (Authenticated Patient Dashboard — Verified Results Only)
router.get('/me/dashboard', authenticatePatient, async (req: any, res, next) => {
  try {
    const session: PatientJwtPayload = req.patientPortal;
    const targetPatientId = await resolveAuthorizedPatientId(
      session,
      req.query.patientId as string | undefined,
      'VIEW_RECORDS'
    );

    const enabledModules = await entitlementService.getTenantModules(session.tenantId);
    const hasScheduling = enabledModules.includes('scheduling');
    const hasLab = enabledModules.includes('laboratory');
    const hasRad = enabledModules.includes('radiology');
    const hasBilling = enabledModules.includes('billing');

    const hasOpd = enabledModules.includes('opd');

    const [
      patient,
      appointments,
      verifiedLabs,
      verifiedRadiology,
      bills,
      consents,
      allergies,
      encounters,
      prescriptions,
    ] = await Promise.all([
      prisma.patient.findFirst({
        where: { id: targetPatientId, tenantId: session.tenantId },
        select: {
          id: true,
          mrn: true,
          firstName: true,
          lastName: true,
          dateOfBirth: true,
          gender: true,
          bloodGroup: true,
          mobile: true,
          email: true,
          address: true,
          city: true,
          state: true,
          postalCode: true,
          emergencyContacts: {
            select: { id: true, name: true, relationship: true, phone: true },
          },
        },
      }),
      hasScheduling
        ? prisma.appointment.findMany({
            where: { tenantId: session.tenantId, patientId: targetPatientId },
            include: {
              doctor: { include: { user: { select: { firstName: true, lastName: true } } } },
              department: { select: { name: true } },
              branch: { select: { name: true } },
            },
            orderBy: { appointmentDate: 'desc' },
            take: 15,
          })
        : Promise.resolve([]),
      hasLab
        ? prisma.labSample.findMany({
            where: { tenantId: session.tenantId, patientId: targetPatientId, status: 'VERIFIED' },
            include: { results: true, orderItem: { select: { testName: true } } },
            orderBy: { updatedAt: 'desc' },
            take: 15,
          })
        : Promise.resolve([]),
      hasRad
        ? prisma.radiologyStudy.findMany({
            where: { tenantId: session.tenantId, patientId: targetPatientId, status: 'VERIFIED' },
            include: { report: true, orderItem: { select: { testName: true } } },
            orderBy: { updatedAt: 'desc' },
            take: 15,
          })
        : Promise.resolve([]),
      hasBilling
        ? prisma.bill.findMany({
            where: { tenantId: session.tenantId, patientId: targetPatientId, status: { not: 'CANCELLED' } },
            select: { id: true, billNumber: true, billDate: true, grossTotal: true, paidAmount: true, outstandingAmount: true, status: true },
            orderBy: { billDate: 'desc' },
            take: 15,
          })
        : Promise.resolve([]),
      prisma.patientConsent.findMany({
        where: { tenantId: session.tenantId, patientId: targetPatientId },
        orderBy: { grantedAt: 'desc' },
      }),
      prisma.patientAllergy.findMany({
        where: { patientId: targetPatientId },
        select: { id: true, allergen: true, reaction: true, severity: true, recordedAt: true },
        orderBy: { recordedAt: 'desc' },
      }),
      hasOpd
        ? prisma.encounter.findMany({
            where: { tenantId: session.tenantId, patientId: targetPatientId },
            include: {
              doctor: { include: { user: { select: { firstName: true, lastName: true } } } },
              department: { select: { name: true } },
              diagnoses: { select: { id: true, diagnosisCode: true, description: true, type: true } },
              vitals: {
                orderBy: { recordedAt: 'desc' },
                take: 1,
                select: {
                  bpSystolic: true,
                  bpDiastolic: true,
                  pulse: true,
                  temperature: true,
                  spo2: true,
                  recordedAt: true,
                },
              },
              clinicalHistory: {
                select: {
                  id: true,
                  chiefComplaint: true,
                  pastMedical: true,
                  familyHistory: true,
                },
              },
            },
            orderBy: { startTime: 'desc' },
            take: 15,
          })
        : Promise.resolve([]),
      hasOpd
        ? prisma.prescription.findMany({
            where: { tenantId: session.tenantId, patientId: targetPatientId },
            include: {
              doctor: { include: { user: { select: { firstName: true, lastName: true } } } },
              items: {
                select: {
                  id: true,
                  medicationName: true,
                  dosage: true,
                  frequency: true,
                  duration: true,
                  instructions: true,
                },
              },
            },
            orderBy: { createdAt: 'desc' },
            take: 15,
          })
        : Promise.resolve([]),
    ]);

    await prisma.auditLog.create({
      data: {
        tenantId: session.tenantId,
        action: 'PORTAL_RECORD_ACCESSED',
        entity: 'Patient',
        entityId: targetPatientId,
        after: { accessedByPatientId: session.patientId },
      },
    });

    res.json({
      success: true,
      data: {
        patient,
        appointments,
        verifiedLabs,
        verifiedRadiology,
        bills,
        consents,
        allergies,
        encounters,
        prescriptions,
      },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/patient-portal/me/booking-options (Branches, Departments & Doctors for Self-Service Booking)
router.get('/me/booking-options', authenticatePatient, async (req: any, res, next) => {
  try {
    const session: PatientJwtPayload = req.patientPortal;
    const [branches, departments, doctors] = await Promise.all([
      prisma.branch.findMany({
        where: { hospitalId: session.hospitalId, isActive: true },
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      }),
      prisma.department.findMany({
        where: { branch: { hospitalId: session.hospitalId }, isActive: true },
        select: { id: true, name: true, branchId: true },
        orderBy: { name: 'asc' },
      }),
      prisma.doctor.findMany({
        where: { branch: { hospitalId: session.hospitalId }, isActive: true },
        include: {
          user: { select: { firstName: true, lastName: true } },
          department: { select: { id: true, name: true } },
        },
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    res.json({
      success: true,
      data: {
        branches,
        departments,
        doctors: doctors.map((d) => ({
          id: d.id,
          name: `Dr. ${d.user.firstName} ${d.user.lastName}`,
          specialization: d.specialization,
          branchId: d.branchId,
          departmentId: d.departmentId,
          departmentName: d.department?.name || null,
        })),
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/patient-portal/me/appointments (Self-Service Booking Reusing Appointment Conflict Checks)
router.post('/me/appointments', authenticatePatient, async (req: any, res, next) => {
  try {
    const session: PatientJwtPayload = req.patientPortal;
    const body = PortalAppointmentSchema.parse(req.body);
    const targetPatientId = await resolveAuthorizedPatientId(
      session,
      req.body.patientId as string | undefined,
      'APPOINTMENTS'
    );

    const start = new Date(body.startTime);
    const end = new Date(body.endTime);
    if (start.getTime() < Date.now() - 60000 || end.getTime() <= start.getTime()) {
      throw AppError.badRequest('Appointment slot must be in the future with valid start/end times');
    }

    const doctor = await prisma.doctor.findFirst({
      where: { id: body.doctorId, branch: { hospital: { tenantId: session.tenantId } } },
    });
    if (!doctor) throw AppError.notFound('Doctor not found');

    const conflict = await prisma.appointment.findFirst({
      where: {
        tenantId: session.tenantId,
        doctorId: body.doctorId,
        status: { in: ['SCHEDULED', 'CHECKED_IN', 'IN_CONSULTATION'] },
        startTime: { lt: end },
        endTime: { gt: start },
      },
    });
    if (conflict) {
      throw AppError.conflict('Selected appointment slot is already booked', 'SLOT_CONFLICT');
    }

    const appt = await prisma.appointment.create({
      data: {
        tenantId: session.tenantId,
        branchId: body.branchId,
        departmentId: body.departmentId,
        doctorId: body.doctorId,
        patientId: targetPatientId,
        appointmentDate: new Date(body.appointmentDate),
        startTime: start,
        endTime: end,
        type: 'NEW',
        status: 'SCHEDULED',
        reason: body.reason || 'Self-service portal booking',
      },
    });

    res.status(201).json({ success: true, data: appt });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/patient-portal/me/appointments/:id/cancel
router.post('/me/appointments/:id/cancel', authenticatePatient, async (req: any, res, next) => {
  try {
    const session: PatientJwtPayload = req.patientPortal;
    const appt = await prisma.appointment.findFirst({
      where: { id: req.params.id, tenantId: session.tenantId },
    });
    if (!appt) throw AppError.notFound('Appointment not found');

    await resolveAuthorizedPatientId(session, appt.patientId, 'APPOINTMENTS');
    if (['COMPLETED', 'CANCELLED'].includes(appt.status)) {
      throw AppError.badRequest(`Cannot cancel appointment with status ${appt.status}`);
    }

    const updated = await prisma.appointment.update({
      where: { id: appt.id },
      data: { status: 'CANCELLED' },
    });
    res.json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/patient-portal/me/consents/withdraw (DPDP Consent Withdrawal Without Deleting Records)
router.post('/me/consents/withdraw', authenticatePatient, async (req: any, res, next) => {
  try {
    const session: PatientJwtPayload = req.patientPortal;
    const { consentId, reason } = req.body;
    if (!consentId) throw AppError.badRequest('consentId is required');

    const consent = await prisma.patientConsent.findFirst({
      where: { id: consentId, tenantId: session.tenantId, patientId: session.patientId },
    });
    if (!consent) throw AppError.notFound('Consent record not found');

    const updated = await prisma.patientConsent.update({
      where: { id: consent.id },
      data: { status: 'WITHDRAWN', withdrawnAt: new Date() },
    });

    await prisma.auditLog.create({
      data: {
        tenantId: session.tenantId,
        action: 'PATIENT_CONSENT_WITHDRAWN',
        entity: 'PatientConsent',
        entityId: consent.id,
        after: { reason: reason || 'Patient portal withdrawal' },
      },
    });

    res.json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/patient-portal/me/support-requests (Controlled Enquiry / Record Correction Request)
router.post('/me/support-requests', authenticatePatient, async (req: any, res, next) => {
  try {
    const session: PatientJwtPayload = req.patientPortal;
    const { category = 'GENERAL', subject, description } = req.body;
    if (!subject || !description) throw AppError.badRequest('subject and description are required');

    const id = `SUP-${Date.now()}-${crypto.randomInt(100, 1000)}`;
    const ticket = {
      id,
      patientId: session.patientId,
      category,
      subject,
      description,
      status: 'OPEN',
      createdAt: new Date().toISOString(),
    };
    await prisma.systemSetting.create({
      data: { tenantId: session.tenantId, key: `portal_support_${id}`, value: JSON.stringify(ticket) },
    });
    res.status(201).json({ success: true, data: ticket });
  } catch (error) {
    next(error);
  }
});

// Staff-authorized Guardian / Dependent Linking & Revocation
router.post('/guardians/link', authenticateToken, requirePermission('patients.update'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const { guardianPatientId, dependentPatientId, relationship, scopes = ['VIEW_RECORDS'], expiresAt } = req.body;

    if (!guardianPatientId || !dependentPatientId || !relationship || guardianPatientId === dependentPatientId) {
      throw AppError.badRequest('Valid distinct guardianPatientId, dependentPatientId, and relationship are required');
    }

    const [guardian, dependent] = await Promise.all([
      req.prismaTenant.patient.findFirst({ where: { id: guardianPatientId, tenantId } }),
      req.prismaTenant.patient.findFirst({ where: { id: dependentPatientId, tenantId } }),
    ]);
    if (!guardian || !dependent) throw AppError.notFound('Guardian or dependent patient not found');

    const id = `GRD-${Date.now()}-${crypto.randomInt(100, 1000)}`;
    const link = {
      id,
      guardianPatientId,
      dependentPatientId,
      relationship,
      scopes,
      expiresAt: expiresAt || null,
      status: 'ACTIVE',
      authorizedById: userId,
      createdAt: new Date().toISOString(),
    };

    await req.prismaTenant.systemSetting.create({
      data: { tenantId, key: `portal_guardian_${id}`, value: JSON.stringify(link) },
    });
    await req.prismaTenant.auditLog.create({
      data: {
        tenantId,
        userId,
        action: 'GUARDIAN_LINKED',
        entity: 'Patient',
        entityId: dependentPatientId,
        after: link,
      },
    });

    res.status(201).json({ success: true, data: link });
  } catch (error) {
    next(error);
  }
});

router.patch('/guardians/:id/revoke', authenticateToken, requirePermission('patients.update'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const key = `portal_guardian_${req.params.id}`;
    const setting = await req.prismaTenant.systemSetting.findFirst({ where: { tenantId, key } });
    if (!setting) throw AppError.notFound('Guardian link not found');

    const existing = JSON.parse(setting.value);
    const updated = { ...existing, status: 'REVOKED', revokedAt: new Date().toISOString(), revokedById: userId };
    await req.prismaTenant.systemSetting.update({ where: { id: setting.id }, data: { value: JSON.stringify(updated) } });
    await req.prismaTenant.auditLog.create({
      data: {
        tenantId,
        userId,
        action: 'GUARDIAN_REVOKED',
        entity: 'Patient',
        entityId: existing.dependentPatientId,
        after: updated,
      },
    });
    res.json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
});

export default router;
