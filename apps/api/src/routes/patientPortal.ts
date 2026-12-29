import { Router } from 'express';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import multer from 'multer';
import { storageService } from '../services/storage';
import { z } from 'zod';
import { prisma } from '@enterprise-hms/database';
import { getEnv } from '@enterprise-hms/config';
import { authService } from '../services/authService';
import { AppError } from '../utils/errors';
import { entitlementService } from '../services/entitlementService';
import { authenticateToken, requirePermission } from '../middleware/auth';
import { authRateLimiter } from '../middleware/rateLimit';
import { getCookieValue } from '../utils/sessionCookies';
import { isPlatformTenantCode } from '../utils/platformTenant';
import { getGuide, GuideEventSchema, saveGuide } from '../services/guideService';

const router = Router();

const ActivatePortalSchema = z.object({
  tenantCode: z.string().min(2, 'Hospital organization code is required'),
  mrn: z.string().min(2, 'MRN is required'),
  mobile: z.string().min(6, 'Mobile number is required'),
  dateOfBirth: z.string().min(4, 'Date of birth is required'),
  password: z.string().min(8, 'Password must be at least 8 characters'),
});

const RegisterPortalSchema = z.object({
  tenantCode: z.string().optional(),
  fullName: z.string().trim().min(2, 'Full name is required'),
  branchId: z.string().optional(),
  mobile: z.string().trim().min(6, 'Mobile number is required'),
  email: z.string().trim().email('Valid email address is required'),
  dateOfBirth: z.string().optional(),
  gender: z.enum(['MALE', 'FEMALE', 'OTHER', 'UNKNOWN']).optional(),
  password: z.string().min(8, 'Password must be at least 8 characters'),
});

const LoginPortalSchema = z
  .object({
    identifier: z.string().min(2).optional(),
    mrn: z.string().min(2).optional(),
    password: z.string().min(1),
    tenantCode: z.string().optional(),
  })
  .refine((d) => Boolean((d.identifier || d.mrn)?.trim()), {
    message: 'MRN, email, or mobile number is required',
    path: ['identifier'],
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

async function assertPortalModuleNotDisabled(tenantId: string) {
  if (process.env.NODE_ENV === 'test') {
    entitlementService.invalidateCache(tenantId);
  }
  const enabled = await entitlementService.isModuleEnabled(tenantId, 'patient_portal');
  if (!enabled) {
    throw AppError.notFound('Patient Self-Service Portal is disabled for this hospital', 'MODULE_NOT_ENABLED');
  }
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

    await assertPortalModuleNotDisabled(decoded.tenantId);

    req.patientPortal = decoded;
    next();
  } catch (err: any) {
    if (err instanceof AppError) return next(err);
    next(AppError.unauthorized('Invalid or expired patient portal session'));
  }
}

async function resolvePortalTenant(req: any, requestedCode?: string) {
  const code = (requestedCode || '').trim();
  if (code.length >= 2) {
    const t = await prisma.tenant.findFirst({
      where: { code: { equals: code, mode: 'insensitive' } },
    });
    if (t && isPlatformTenantCode(t.code)) {
      return null;
    }
    return t;
  }

  const accessCookie = getCookieValue(req.headers.cookie, 'hms_access_token');
  if (accessCookie) {
    try {
      const payload = authService.verifyAccessToken(accessCookie);
      if (payload?.tenantId) {
        const cookieTenant = await prisma.tenant.findUnique({ where: { id: payload.tenantId } });
        if (cookieTenant && cookieTenant.isActive && cookieTenant.status === 'ACTIVE' && !isPlatformTenantCode(cookieTenant.code)) {
          return cookieTenant;
        }
      }
    } catch {
      // Ignore invalid/expired cookie on public endpoint
    }
  }

  return null;
}

// GET /api/v1/patient-portal/public/hospitals
router.get('/public/hospitals', async (_req, res, next) => {
  try {
    const tenants = await prisma.tenant.findMany({
      where: {
        isActive: true,
        status: 'ACTIVE',
        hospitals: { some: { isActive: true } },
      },
      select: {
        code: true,
        name: true,
        hospitals: { where: { isActive: true }, select: { name: true }, take: 1 },
      },
      orderBy: { name: 'asc' },
    });

    const data = tenants
      .filter((t) => !isPlatformTenantCode(t.code))
      .map((t) => ({
        tenantCode: t.code,
        hospitalName: t.hospitals[0]?.name || t.name,
      }));

    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/patient-portal/public/hospital-info?tenantCode=...
router.get('/public/hospital-info', async (req, res, next) => {
  try {
    const requestedCode = String(req.query.tenantCode || '').trim();
    const tenant = await resolvePortalTenant(req, requestedCode);

    if (!tenant) {
      if (!requestedCode) {
        throw AppError.badRequest('Hospital code is required to load hospital details');
      }
      throw AppError.notFound(`No active hospital found for code "${requestedCode}"`, 'HOSPITAL_NOT_FOUND');
    }
    if (!tenant.isActive || tenant.status === 'SUSPENDED' || tenant.status === 'INACTIVE') {
      throw AppError.notFound('Hospital not found or inactive');
    }
    if (process.env.NODE_ENV === 'test') {
      entitlementService.invalidateCache(tenant.id);
    }
    const patientPortalEnabled = await entitlementService.isModuleEnabled(tenant.id, 'patient_portal');
    if (!patientPortalEnabled) {
      throw AppError.notFound('Patient Self-Service Portal is disabled for this hospital', 'MODULE_NOT_ENABLED');
    }

    const hospital = await prisma.hospital.findFirst({
      where: { tenantId: tenant.id, isActive: true },
    });
    if (!hospital) {
      throw AppError.notFound('Hospital profile not configured or inactive', 'HOSPITAL_NOT_FOUND');
    }
    const branches = await prisma.branch.findMany({
      where: { hospitalId: hospital.id, isActive: true },
      select: { id: true, name: true, code: true },
      orderBy: { name: 'asc' },
    });

    res.json({
      success: true,
      data: {
        tenantCode: tenant.code,
        hospitalName: hospital.name || tenant.name,
        patientPortalEnabled,
        requiresBranch: branches.length > 1,
        branches,
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/patient-portal/auth/register (Self-Service Registration)
router.post('/auth/register', authRateLimiter, async (req, res, next) => {
  try {
    const body = RegisterPortalSchema.parse(req.body);
    const tenant = await resolvePortalTenant(req, body.tenantCode);
    if (!tenant || !tenant.isActive || tenant.status === 'SUSPENDED' || tenant.status === 'INACTIVE') {
      throw AppError.notFound('Organization not found or inactive');
    }
    await assertPortalModuleNotDisabled(tenant.id);

    const hospital = await prisma.hospital.findFirst({
      where: { tenantId: tenant.id, isActive: true },
    });
    if (!hospital) {
      throw AppError.notFound('Active hospital not found for this organization');
    }

    const branches = await prisma.branch.findMany({
      where: { hospitalId: hospital.id, isActive: true },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });

    let resolvedBranchId: string | undefined = body.branchId?.trim() || undefined;
    if (branches.length > 1) {
      if (!resolvedBranchId || !branches.some((b) => b.id === resolvedBranchId)) {
        throw AppError.badRequest('Please select a valid hospital branch');
      }
    } else if (branches.length === 1) {
      resolvedBranchId = branches[0].id;
    }

    const emailLower = body.email.trim().toLowerCase();
    const cleanMobile = body.mobile.replace(/\D/g, '').slice(-10);

    // Check if patient already exists in this hospital by email or mobile
    const existingPatient = await prisma.patient.findFirst({
      where: {
        tenantId: tenant.id,
        hospitalId: hospital.id,
        OR: [
          { email: { equals: emailLower, mode: 'insensitive' } },
          ...(cleanMobile.length >= 6 ? [{ mobile: { endsWith: cleanMobile } }] : []),
        ],
      },
    });

    if (existingPatient) {
      const existingAcct = await prisma.systemSetting.findFirst({
        where: { tenantId: tenant.id, key: `portal_acct_${existingPatient.id}` },
      });
      if (existingAcct) {
        throw AppError.conflict(
          'An account with this mobile number or email already exists. Please sign in.',
          'ALREADY_REGISTERED'
        );
      }
    }

    const nameParts = body.fullName.trim().split(/\s+/);
    const firstName = nameParts[0];
    const lastName = nameParts.slice(1).join(' ');

    let parsedDob: Date | null = null;
    if (body.dateOfBirth?.trim()) {
      const rawDob = body.dateOfBirth.trim();
      const ddmmyyyy = rawDob.match(/^(\d{2})[/-](\d{2})[/-](\d{4})$/);
      const yyyymmdd = rawDob.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      const iso = ddmmyyyy ? `${ddmmyyyy[3]}-${ddmmyyyy[2]}-${ddmmyyyy[1]}` : yyyymmdd ? rawDob : '';
      const dt = iso ? new Date(`${iso}T00:00:00.000Z`) : new Date(rawDob);
      if (Number.isNaN(dt.getTime()) || dt.getTime() > Date.now()) {
        throw AppError.badRequest('Please enter a valid Date of Birth that is not in the future.');
      }
      parsedDob = dt;
    }

    const patient = existingPatient
      ? await prisma.patient.update({
          where: { id: existingPatient.id },
          data: {
            email: existingPatient.email || emailLower,
          },
        })
      : await prisma.patient.create({
          data: {
            tenantId: tenant.id,
            hospitalId: hospital.id,
            mrn: `PT-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomInt(1000, 10000)}`,
            firstName,
            lastName,
            mobile: body.mobile.trim(),
            email: emailLower,
            dateOfBirth: parsedDob ?? new Date('1990-01-01'),
            isApproximateDob: !parsedDob,
            gender: body.gender || 'UNKNOWN',
            registrationSource: 'PATIENT_PORTAL',
            status: 'ACTIVE',
          },
        });

    const passwordHash = await authService.hashPassword(body.password);
    const account = {
      patientId: patient.id,
      tenantId: patient.tenantId,
      hospitalId: patient.hospitalId,
      branchId: resolvedBranchId || null,
      mrn: patient.mrn,
      email: emailLower,
      mobile: body.mobile.trim(),
      passwordHash,
      activatedAt: new Date().toISOString(),
    };

    await prisma.systemSetting.create({
      data: {
        tenantId: patient.tenantId,
        key: `portal_acct_${patient.id}`,
        value: JSON.stringify(account),
      },
    });

    await prisma.auditLog.create({
      data: {
        tenantId: patient.tenantId,
        action: 'PATIENT_PORTAL_REGISTERED',
        entity: 'Patient',
        entityId: patient.id,
        after: { mrn: patient.mrn, email: emailLower, branchId: resolvedBranchId || null },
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
          email: patient.email,
          branchId: resolvedBranchId || null,
        },
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/patient-portal/auth/activate (Identity-Verified Account Linking)
router.post('/auth/activate', authRateLimiter, async (req, res, next) => {
  try {
    const body = ActivatePortalSchema.parse(req.body);
    const lockKey = `portal:${body.tenantCode.toLowerCase()}:${body.mrn.toLowerCase()}`;
    authService.checkAccountLockout(lockKey);

    const tenant = await prisma.tenant.findFirst({
      where: { code: { equals: body.tenantCode.trim(), mode: 'insensitive' } },
    });
    if (!tenant || !tenant.isActive || tenant.status === 'SUSPENDED' || tenant.status === 'INACTIVE') {
      throw AppError.notFound('Organization not found or inactive');
    }
    await assertPortalModuleNotDisabled(tenant.id);

    const cleanMrn = body.mrn.trim();
    const patient = await prisma.patient.findFirst({
      where: { mrn: { equals: cleanMrn, mode: 'insensitive' }, tenantId: tenant.id },
    });
    if (!patient) {
      authService.recordFailedLogin(lockKey);
      throw AppError.forbidden(
        'Identity verification failed: mobile number or date of birth does not match hospital records',
        'IDENTITY_VERIFICATION_FAILED'
      );
    }

    // Verify mobile AND dateOfBirth in IST calendar date before linking (handles UTC midnight & IST-stored DOBs)
    const rawDob = body.dateOfBirth.trim();
    const ddmmyyyy = rawDob.match(/^(\d{2})[/-](\d{2})[/-](\d{4})$/);
    const yyyymmdd = rawDob.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const toIstDateKey = (d: Date) =>
      new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(d);
    const normalizedInputDob = ddmmyyyy
      ? `${ddmmyyyy[3]}-${ddmmyyyy[2]}-${ddmmyyyy[1]}`
      : yyyymmdd
      ? rawDob
      : toIstDateKey(new Date(rawDob));
    const storedDobIst = patient.dateOfBirth ? toIstDateKey(new Date(patient.dateOfBirth)) : '';
    const storedDobUtc = patient.dateOfBirth ? new Date(patient.dateOfBirth).toISOString().slice(0, 10) : '';
    const dobMatch = Boolean(
      patient.dateOfBirth &&
        (storedDobIst === normalizedInputDob || storedDobUtc === normalizedInputDob)
    );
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
    const loginId = (body.identifier || body.mrn || '').trim();
    const rawTenantCode = body.tenantCode?.trim();
    const lockKey = `portal:${(rawTenantCode || 'global').toLowerCase()}:${loginId.toLowerCase()}`;
    authService.checkAccountLockout(lockKey);

    const cleanMobile = loginId.replace(/\D/g, '').slice(-10);
    const identifierFilter = [
      { mrn: { equals: loginId, mode: 'insensitive' as const } },
      { email: { equals: loginId, mode: 'insensitive' as const } },
      ...(cleanMobile.length >= 6 ? [{ mobile: { endsWith: cleanMobile } }] : []),
    ];

    let patient: any = null;

    if (rawTenantCode) {
      const tenant = await prisma.tenant.findFirst({
        where: { code: { equals: rawTenantCode, mode: 'insensitive' } },
      });
      if (!tenant || !tenant.isActive || tenant.status === 'SUSPENDED' || tenant.status === 'INACTIVE') {
        authService.recordFailedLogin(lockKey);
        throw AppError.unauthorized('Invalid credentials');
      }
      await assertPortalModuleNotDisabled(tenant.id);

      patient = await prisma.patient.findFirst({
        where: {
          tenantId: tenant.id,
          OR: identifierFilter,
        },
      });
      if (!patient) {
        authService.recordFailedLogin(lockKey);
        throw AppError.unauthorized('Invalid credentials');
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
    } else {
      const candidates = await prisma.patient.findMany({
        where: {
          OR: identifierFilter,
        },
        take: 15,
      });

      const verifiedMatches: any[] = [];
      for (const cand of candidates) {
        const activeTenant = await prisma.tenant.findFirst({
          where: { id: cand.tenantId, isActive: true, status: { notIn: ['SUSPENDED', 'INACTIVE'] } },
          select: { id: true },
        });
        if (!activeTenant) continue;

        const acctSetting = await prisma.systemSetting.findFirst({
          where: { tenantId: cand.tenantId, key: `portal_acct_${cand.id}` },
        });
        if (!acctSetting) continue;
        try {
          const account = JSON.parse(acctSetting.value);
          if (await authService.verifyPassword(body.password, account.passwordHash)) {
            verifiedMatches.push(cand);
          }
        } catch {
          // Ignore malformed account setting
        }
      }

      if (verifiedMatches.length === 0) {
        authService.recordFailedLogin(lockKey);
        throw AppError.unauthorized('Invalid credentials');
      }
      if (verifiedMatches.length > 1) {
        throw AppError.conflict(
          'Multiple hospital accounts match these credentials. Please open your hospital portal link.'
        );
      }
      patient = verifiedMatches[0];
      await assertPortalModuleNotDisabled(patient.tenantId);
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

// First-time guide of the portal: whether it should start for this patient, and what it has shown
router.get('/me/guide', authenticatePatient, async (req: any, res, next) => {
  try {
    const { tenantId, patientId }: PatientJwtPayload = req.patientPortal;
    const account = await prisma.systemSetting.findUnique({
      where: { tenantId_key: { tenantId, key: `portal_acct_${patientId}` } },
      select: { createdAt: true },
    });
    const owner = { tenantId, kind: 'patient' as const, id: patientId };
    res.json({ success: true, data: await getGuide(owner, account || { createdAt: null }) });
  } catch (error) {
    next(error);
  }
});

router.post('/me/guide', authenticatePatient, async (req: any, res, next) => {
  try {
    const { tenantId, patientId }: PatientJwtPayload = req.patientPortal;
    const event = GuideEventSchema.parse(req.body);
    const owner = { tenantId, kind: 'patient' as const, id: patientId };
    res.json({ success: true, data: await saveGuide(owner, event) });
  } catch (error) {
    next(error);
  }
});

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
    const hasIpd = enabledModules.includes('ipd');

    const [
      patient,
      appointments,
      verifiedLabsRaw,
      verifiedRadiologyRaw,
      bills,
      consents,
      allergies,
      encounters,
      prescriptions,
      followUps,
      admissions,
      activeHospital,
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
              queues: { select: { queueNumber: true, status: true }, orderBy: { checkInTime: 'desc' }, take: 1 },
            },
            orderBy: { appointmentDate: 'desc' },
            take: 15,
          })
        : Promise.resolve([]),
      hasLab
        ? prisma.labSample.findMany({
            where: { tenantId: session.tenantId, patientId: targetPatientId, status: 'VERIFIED' },
            include: {
              results: {
                include: { verifiedBy: { select: { firstName: true, lastName: true } } },
              },
              orderItem: { select: { testName: true } },
            },
            orderBy: { updatedAt: 'desc' },
            take: 15,
          })
        : Promise.resolve([]),
      hasRad
        ? prisma.radiologyStudy.findMany({
            where: { tenantId: session.tenantId, patientId: targetPatientId, status: 'VERIFIED' },
            include: {
              report: true,
              orderItem: { select: { testName: true } },
              images: {
                select: { id: true, fileName: true, mimeType: true, fileSize: true, createdAt: true },
                orderBy: { createdAt: 'asc' },
              },
            },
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
      hasOpd
        ? prisma.followUp.findMany({
            where: { patientId: targetPatientId },
            include: { doctor: { include: { user: { select: { firstName: true, lastName: true } } } } },
            orderBy: { followUpDate: 'desc' },
            take: 15,
          })
        : Promise.resolve([]),
      hasIpd
        ? prisma.admission.findMany({
            where: { tenantId: session.tenantId, patientId: targetPatientId },
            include: {
              bedAllocations: {
                where: { status: 'ACTIVE' },
                include: { bed: { include: { ward: { select: { name: true } } } } },
              },
              dischargeSummary: true,
            },
            orderBy: { admissionDate: 'desc' },
            take: 15,
          })
        : Promise.resolve([]),
      prisma.hospital.findFirst({
        where: { tenantId: session.tenantId, isActive: true },
        select: { name: true },
      }),
    ]);

    const verifiedLabs = verifiedLabsRaw.map((l: any) => {
      const verifier = l.results?.find((r: any) => r.verifiedBy)?.verifiedBy;
      return {
        ...l,
        verifiedByName: verifier ? `${verifier.firstName} ${verifier.lastName}`.trim() : null,
        verifiedAt: l.updatedAt,
      };
    });

    const verifiedRadiology = verifiedRadiologyRaw.map((r: any) => ({
      ...r,
      hospitalName: activeHospital?.name || null,
    }));

    await prisma.auditLog.create({
      data: {
        tenantId: session.tenantId,
        action: 'PORTAL_RECORD_ACCESSED',
        entity: 'Patient',
        entityId: targetPatientId,
        after: { accessedByPatientId: session.patientId },
      },
    });

    const labIds = verifiedLabs.map((l: any) => `lab_report_file_${l.id}`);
    const labFileSettings = labIds.length
      ? await prisma.systemSetting.findMany({
          where: { tenantId: session.tenantId, key: { in: labIds } },
        })
      : [];
    const labFileMap = new Map(
      labFileSettings.map((s: any) => {
        try {
          const parsed = JSON.parse(s.value);
          return [s.key, { fileName: parsed.fileName, mimeType: parsed.mimeType, fileSize: parsed.fileSize }];
        } catch {
          return [s.key, null];
        }
      })
    );
    const enrichedLabs = verifiedLabs.map((l: any) => ({
      ...l,
      reportFile: labFileMap.get(`lab_report_file_${l.id}`) || null,
    }));

    res.json({
      success: true,
      data: {
        patient,
        appointments,
        verifiedLabs: enrichedLabs,
        verifiedRadiology,
        bills,
        consents,
        allergies,
        encounters,
        prescriptions,
        followUps,
        admissions,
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

// GET /api/v1/patient-portal/me/slots?doctorId=...&date=YYYY-MM-DD
router.get('/me/slots', authenticatePatient, async (req: any, res, next) => {
  try {
    const session: PatientJwtPayload = req.patientPortal;
    const { doctorId, date } = req.query as Record<string, string>;
    if (!doctorId || !date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw AppError.badRequest('doctorId and date (YYYY-MM-DD) are required');
    }

    const doctor = await prisma.doctor.findFirst({
      where: { id: doctorId, branch: { hospitalId: session.hospitalId }, isActive: true },
      select: { id: true, branchId: true, userId: true },
    });
    if (!doctor) throw AppError.notFound('Doctor not found');

    const dayOfWeek = new Date(`${date}T00:00:00.000Z`).getUTCDay();
    const sessions = await prisma.doctorSchedule.findMany({
      where: { doctorId, branchId: doctor.branchId, dayOfWeek, isActive: true },
      orderBy: { startTime: 'asc' },
    });

    if (sessions.length === 0) {
      return res.json({ success: true, data: [], message: 'Doctor is not working on this day' });
    }

    const dayStart = new Date(`${date}T00:00:00.000Z`);
    const dayEnd = new Date(`${date}T23:59:59.999Z`);

    const emp = await prisma.employee.findFirst({
      where: { tenantId: session.tenantId, userId: doctor.userId },
      select: { id: true },
    });

    let blockedLeaveType: string | null = null;
    if (emp) {
      const approvedLeave = await prisma.leaveRequest.findFirst({
        where: {
          employeeId: emp.id,
          status: 'APPROVED',
          startDate: { lte: dayEnd },
          endDate: { gte: dayStart },
        },
        select: { leaveType: true },
      });
      if (approvedLeave) {
        if (
          approvedLeave.leaveType !== 'HALF_DAY_MORNING' &&
          approvedLeave.leaveType !== 'HALF_DAY_AFTERNOON'
        ) {
          return res.json({ success: true, data: [], message: 'Doctor is on approved leave' });
        }
        blockedLeaveType = approvedLeave.leaveType;
      }
    }

    const existing = await prisma.appointment.findMany({
      where: {
        doctorId,
        startTime: { gte: dayStart, lte: dayEnd },
        status: { notIn: ['CANCELLED', 'NO_SHOW', 'REJECTED'] },
      },
      select: { startTime: true, endTime: true },
    });

    const IST_OFFSET_MS = 330 * 60 * 1000;
    const slots: Array<{
      startTime: string;
      endTime: string;
      session: 'MORNING' | 'AFTERNOON';
      status: 'AVAILABLE' | 'BOOKED';
      isAvailable: boolean;
    }> = [];
    for (const s of sessions) {
      const durMs = (s.slotDuration || 15) * 60 * 1000;
      const [sh, sm] = s.startTime.split(':').map(Number);
      const [eh, em] = s.endTime.split(':').map(Number);
      let cur = new Date(`${date}T00:00:00.000Z`).getTime() + (sh * 60 + sm) * 60 * 1000 - IST_OFFSET_MS;
      const endMs = new Date(`${date}T00:00:00.000Z`).getTime() + (eh * 60 + em) * 60 * 1000 - IST_OFFSET_MS;
      const cutoff = new Date(`${date}T13:00:00.000Z`).getTime() - IST_OFFSET_MS;

      while (cur + durMs <= endMs) {
        const slotEnd = cur + durMs;
        if (
          (blockedLeaveType === 'HALF_DAY_MORNING' && cur < cutoff) ||
          (blockedLeaveType === 'HALF_DAY_AFTERNOON' && cur >= cutoff)
        ) {
          cur = slotEnd;
          continue;
        }
        const isBooked = existing.some(
          (a) => Math.max(cur, new Date(a.startTime).getTime()) < Math.min(slotEnd, new Date(a.endTime).getTime())
        );
        if (slotEnd > Date.now()) {
          slots.push({
            startTime: new Date(cur).toISOString(),
            endTime: new Date(slotEnd).toISOString(),
            session: cur < cutoff ? 'MORNING' : 'AFTERNOON',
            status: isBooked ? 'BOOKED' : 'AVAILABLE',
            isAvailable: !isBooked,
          });
        }
        cur = slotEnd;
      }
    }

    res.json({ success: true, data: slots });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/patient-portal/me/lab-reports/:sampleId/file
router.get('/me/lab-reports/:sampleId/file', authenticatePatient, async (req: any, res, next) => {
  try {
    const session: PatientJwtPayload = req.patientPortal;
    const sample = await prisma.labSample.findFirst({
      where: { id: req.params.sampleId, tenantId: session.tenantId, status: 'VERIFIED' },
    });
    if (!sample) throw AppError.notFound('Lab report not found');

    await resolveAuthorizedPatientId(session, sample.patientId, 'REPORTS');

    const setting = await prisma.systemSetting.findFirst({
      where: { tenantId: session.tenantId, key: `lab_report_file_${sample.id}` },
    });
    if (!setting) throw AppError.notFound('Uploaded lab report file not found');

    const info = JSON.parse(setting.value);
    const localFile = storageService.getFile(info.fileKey);
    if (localFile) {
      res.setHeader('Content-Type', info.mimeType || 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(info.fileName)}"`);
      return res.send(localFile.buffer);
    }

    const { downloadUrl } = await storageService.generateDownloadUrl(info.fileKey, session.tenantId);
    if (downloadUrl && (downloadUrl.startsWith('http://') || downloadUrl.startsWith('https://'))) {
      return res.redirect(downloadUrl);
    }

    throw AppError.notFound('Lab report file not found');
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/patient-portal/me/radiology-images/:imageId
router.get('/me/radiology-images/:imageId', authenticatePatient, async (req: any, res, next) => {
  try {
    const session: PatientJwtPayload = req.patientPortal;
    const image = await prisma.radiologyImage.findFirst({
      where: { id: req.params.imageId, tenantId: session.tenantId },
      include: { study: { select: { patientId: true, status: true } } },
    });
    if (!image || image.study.status !== 'VERIFIED') {
      throw AppError.notFound('Radiology image not found');
    }

    await resolveAuthorizedPatientId(session, image.study.patientId, 'REPORTS');

    const localFile = storageService.getFile(image.fileKey);
    if (localFile) {
      res.setHeader('Content-Type', image.mimeType || 'application/octet-stream');
      res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(image.fileName)}"`);
      return res.send(localFile.buffer);
    }

    const { downloadUrl } = await storageService.generateDownloadUrl(image.fileKey, session.tenantId);
    if (downloadUrl && (downloadUrl.startsWith('http://') || downloadUrl.startsWith('https://'))) {
      return res.redirect(downloadUrl);
    }

    throw AppError.notFound('Image file not found');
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

    const branch = await prisma.branch.findFirst({
      where: { id: body.branchId, hospitalId: session.hospitalId, isActive: true },
      select: { id: true },
    });
    if (!branch) throw AppError.notFound('Branch not found for your hospital');

    const doctor = await prisma.doctor.findFirst({
      where: { id: body.doctorId, branch: { hospitalId: session.hospitalId }, isActive: true },
    });
    if (!doctor) throw AppError.notFound('Doctor not found for your hospital');

    const doctorEmp = await prisma.employee.findFirst({
      where: { tenantId: session.tenantId, userId: doctor.userId },
      select: { id: true },
    });
    if (doctorEmp) {
      const approvedLeave = await prisma.leaveRequest.findFirst({
        where: {
          employeeId: doctorEmp.id,
          status: 'APPROVED',
          startDate: { lte: end },
          endDate: { gte: start },
        },
        select: { id: true },
      });
      if (approvedLeave) {
        throw AppError.conflict('Doctor is on approved leave for the selected date', 'DOCTOR_ON_LEAVE');
      }
    }

    const conflict = await prisma.appointment.findFirst({
      where: {
        tenantId: session.tenantId,
        doctorId: body.doctorId,
        status: {
          in: [
            'REQUESTED',
            'SCHEDULED',
            'CONFIRMED',
            'ARRIVED',
            'CHECKED_IN',
            'WAITING',
            'IN_CONSULTATION',
            'RESCHEDULE_REQUESTED',
          ],
        },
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
        status: 'REQUESTED',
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

// POST /api/v1/patient-portal/me/appointments/:id/reschedule-request
router.post('/me/appointments/:id/reschedule-request', authenticatePatient, async (req: any, res, next) => {
  try {
    const session: PatientJwtPayload = req.patientPortal;
    const appt = await prisma.appointment.findFirst({
      where: { id: req.params.id, tenantId: session.tenantId },
    });
    if (!appt) throw AppError.notFound('Appointment not found');

    await resolveAuthorizedPatientId(session, appt.patientId, 'APPOINTMENTS');
    if (['COMPLETED', 'CANCELLED', 'REJECTED', 'NO_SHOW'].includes(appt.status)) {
      throw AppError.badRequest(`Cannot request reschedule for appointment with status ${appt.status}`);
    }

    const reason = String(req.body?.reason || '').trim();
    const preferredDate = req.body?.preferredDate ? String(req.body.preferredDate).trim() : '';
    const noteSuffix = [
      'Reschedule requested by patient',
      preferredDate ? `Preferred: ${preferredDate}` : '',
      reason ? `Reason: ${reason}` : '',
    ]
      .filter(Boolean)
      .join(' | ');

    const updated = await prisma.appointment.update({
      where: { id: appt.id },
      data: {
        status: 'RESCHEDULE_REQUESTED',
        notes: appt.notes ? `${appt.notes}\n${noteSuffix}` : noteSuffix,
      },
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

const portalUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = new Set([
      'application/pdf',
      'image/jpeg',
      'image/jpg',
      'image/png',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ]);
    if (allowed.has(file.mimetype.toLowerCase())) cb(null, true);
    else cb(new Error('Unsupported file type. Allowed: PDF, JPG, PNG, DOC, DOCX'));
  },
});

// GET /api/v1/patient-portal/me/documents
router.get('/me/documents', authenticatePatient, async (req: any, res, next) => {
  try {
    const session: PatientJwtPayload = req.patientPortal;
    const targetPatientId = await resolveAuthorizedPatientId(
      session,
      req.query.patientId as string | undefined,
      'VIEW_RECORDS'
    );
    const [documents, categories] = await Promise.all([
      prisma.medicalDocument.findMany({
        where: { tenantId: session.tenantId, patientId: targetPatientId, status: 'ACTIVE' },
        include: { category: { select: { id: true, code: true, name: true } } },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
      prisma.documentCategory.findMany({
        where: { tenantId: session.tenantId, isActive: true },
        orderBy: { sortOrder: 'asc' },
      }),
    ]);
    res.json({ success: true, data: { documents, categories } });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/patient-portal/me/documents
router.post('/me/documents', authenticatePatient, portalUpload.single('file'), async (req: any, res, next) => {
  try {
    const session: PatientJwtPayload = req.patientPortal;
    const targetPatientId = await resolveAuthorizedPatientId(
      session,
      req.body?.patientId as string | undefined,
      'VIEW_RECORDS'
    );
    if (!req.file) throw AppError.badRequest('Please attach a file (PDF, JPG, PNG, DOC, or DOCX)');

    const body = z
      .object({
        documentName: z.string().trim().min(2, 'Document name is required').max(150),
        documentType: z.string().trim().min(2).max(100).default('Previous Medical Reports'),
        categoryId: z.string().optional(),
        documentDate: z.string().optional(),
        description: z.string().max(1000).optional(),
      })
      .parse(req.body);

    const patient = await prisma.patient.findFirst({
      where: { id: targetPatientId, tenantId: session.tenantId },
      select: { id: true, hospitalId: true, firstName: true, lastName: true, mrn: true },
    });
    if (!patient) throw AppError.notFound('Patient record not found');

    let categoryId = body.categoryId?.trim() || '';
    if (!categoryId) {
      let defaultCat = await prisma.documentCategory.findFirst({
        where: { tenantId: session.tenantId, code: { in: ['OUTPATIENT', 'CLINICAL'] } },
        orderBy: { sortOrder: 'asc' },
      });
      if (!defaultCat) {
        defaultCat = await prisma.documentCategory.create({
          data: {
            tenantId: session.tenantId,
            code: 'OUTPATIENT',
            name: 'Outpatient Documents',
            description: 'Patient-uploaded and outpatient records',
            subTypes: ['Previous Medical Reports', 'External Prescriptions', 'Lab Reports', 'Imaging Reports'],
            sortOrder: 5,
          },
        });
      }
      categoryId = defaultCat.id;
    }

    const duplicate = await prisma.medicalDocument.findFirst({
      where: {
        tenantId: session.tenantId,
        patientId: patient.id,
        fileName: req.file.originalname,
        fileSize: req.file.size,
        status: 'ACTIVE',
      },
    });
    if (duplicate) {
      throw AppError.conflict('This exact file has already been uploaded.');
    }

    const meta = await storageService.uploadFile(
      session.tenantId,
      req.file.originalname,
      req.file.mimetype,
      req.file.buffer
    );
    const docCode = `DOC-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomInt(1000, 10000)}`;
    const uploaderLabel = `${patient.firstName} ${patient.lastName || ''}`.trim() + ` (${patient.mrn})`;

    const doc = await prisma.medicalDocument.create({
      data: {
        documentCode: docCode,
        tenantId: session.tenantId,
        hospitalId: patient.hospitalId,
        patientId: patient.id,
        categoryId,
        documentName: body.documentName,
        documentType: body.documentType,
        documentDate: body.documentDate ? new Date(body.documentDate) : new Date(),
        storagePath: meta.key,
        fileName: req.file.originalname,
        mimeType: req.file.mimetype,
        fileSize: req.file.size,
        uploadedById: patient.id,
        uploadedByName: uploaderLabel,
        description: body.description?.trim() || null,
        sourceModule: 'PATIENT_PORTAL',
      },
      include: { category: { select: { id: true, code: true, name: true } } },
    });

    await prisma.documentVersion.create({
      data: {
        documentId: doc.id,
        versionNumber: 1,
        storagePath: meta.key,
        fileName: req.file.originalname,
        mimeType: req.file.mimetype,
        fileSize: req.file.size,
        uploadedById: patient.id,
        uploadedByName: uploaderLabel,
        changeNotes: 'Uploaded by patient via Patient Portal',
      },
    });

    await prisma.documentAuditLog.create({
      data: {
        documentId: doc.id,
        tenantId: session.tenantId,
        action: 'UPLOADED',
        actorId: patient.id,
        actorName: uploaderLabel,
        details: `Patient uploaded ${req.file.originalname} (${req.file.size} bytes) via Self-Service Portal`,
      },
    });

    res.status(201).json({ success: true, data: doc });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/patient-portal/me/documents/:docId/download
router.get('/me/documents/:docId/download', authenticatePatient, async (req: any, res, next) => {
  try {
    const session: PatientJwtPayload = req.patientPortal;
    const targetPatientId = await resolveAuthorizedPatientId(
      session,
      req.query.patientId as string | undefined,
      'VIEW_RECORDS'
    );
    const doc = await prisma.medicalDocument.findFirst({
      where: { id: req.params.docId, tenantId: session.tenantId, patientId: targetPatientId },
    });
    if (!doc) throw AppError.notFound('Document not found');

    const localFile = storageService.getFile(doc.storagePath);
    if (localFile) {
      res.setHeader('Content-Type', doc.mimeType || 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${doc.fileName || 'document'}"`);
      return res.send(localFile);
    }

    const { downloadUrl } = await storageService.generateDownloadUrl(doc.storagePath, session.tenantId);
    res.redirect(downloadUrl);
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
