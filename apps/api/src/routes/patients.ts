import { Router } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { prisma, createTenantClient } from '@enterprise-hms/database';
import { authenticateToken, requireModule, requirePermission, requireAnyPermission } from '../middleware/auth';
import { entitlementService } from '../services/entitlementService';
import { AppError } from '../utils/errors';
import { parsePagination } from '../utils/pagination';
import { assertTenantOwnership } from '../utils/tenantOwnership';
import { invalidateSidebarBadgesCache } from './platform';
import { invalidateAnalyticsCache } from '../services/analyticsService';
import {
  personNameSchema,
  indianMobileSchema,
  optionalEmailSchema,
  pinCodeSchema,
  freeTextSchema,
  sanitizeText,
  calculateAgeFromDob,
  isFutureDate,
  maskAadhaar,
  BLOOD_GROUPS,
  formatBloodGroup,
  AADHAAR_REGEX,
  PERSON_NAME_REGEX,
  INDIAN_MOBILE_REGEX,
  normalizeIndianMobile,
} from '@enterprise-hms/types';

const router = Router();

const PatientBaseFieldsSchema = z.object({
  hospitalId: z.string().optional(),
  mrn: z.string().optional(),
  firstName: personNameSchema('First name'),
  middleName: z
    .string()
    .optional()
    .nullable()
    .transform((v) => (v ? sanitizeText(v) : undefined)),
  lastName: personNameSchema('Last name'),
  dateOfBirth: z
    .string()
    .optional()
    .refine((v) => !v || !Number.isNaN(new Date(v).getTime()), {
      message: 'Enter a valid date of birth',
    })
    .refine((v) => !v || !isFutureDate(v), {
      message: 'Date of birth cannot be in the future',
    }),
  age: z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? undefined : Number(v)),
    z
      .number({ invalid_type_error: 'Age must be a whole number' })
      .int('Age must be a whole number')
      .min(0, 'Age must be between 0 and 120')
      .max(120, 'Age must be 120 or under (confirm DOB if > 120)')
      .optional()
  ),
  gender: z.string().trim().min(1, 'Gender is required'),
  bloodGroup: z.preprocess(
    (v) => {
      if (v === '' || v === null || v === undefined) return undefined;
      return formatBloodGroup(v) || v;
    },
    z.enum(BLOOD_GROUPS).optional().nullable()
  ),
  maritalStatus: z.string().optional(),
  mobile: indianMobileSchema('Mobile number'),
  alternatePhone: z
    .string()
    .optional()
    .nullable()
    .transform((v) => (v ? normalizeIndianMobile(v) : ''))
    .refine((v) => !v || INDIAN_MOBILE_REGEX.test(v), {
      message: 'Alternate phone must be 10 digits starting with 6-9',
    }),
  email: optionalEmailSchema('Email'),
  address: freeTextSchema(10, 300, 'Street address'),
  city: freeTextSchema(2, 80, 'City'),
  state: z
    .string()
    .optional()
    .transform((v) => (v ? sanitizeText(v) : undefined)),
  country: z.string().optional(),
  postalCode: pinCodeSchema('PIN code'),
  preferredLanguage: z.string().optional(),
  registrationSource: z.string().optional(),
  photoUrl: z.string().optional(),
  abhaNumber: z.string().optional(),
  abhaAddress: z.string().optional(),
  aadhaarNumber: z
    .string()
    .optional()
    .nullable()
    .transform((v) => (v ? v.replace(/\s+/g, '') : ''))
    .refine((v) => !v || AADHAAR_REGEX.test(v), {
      message: 'Aadhaar must be exactly 12 digits',
    })
    .refine((v) => !v || !/^(\d)\1{11}$/.test(v), {
      message: 'Aadhaar cannot be 12 repeated identical digits',
    }),
  insuranceProvider: z
    .string()
    .optional()
    .nullable()
    .transform((v) => (v ? sanitizeText(v) : '')),
  insurancePolicyNumber: z
    .string()
    .optional()
    .nullable()
    .transform((v) => (v ? sanitizeText(v) : '')),
  emergencyContact: z
    .object({
      name: personNameSchema('Emergency contact name'),
      relationship: freeTextSchema(2, 50, 'Emergency contact relation'),
      phone: indianMobileSchema('Emergency contact mobile'),
    })
    .optional(),
  emergencyContactName: z.string().optional(),
  emergencyContactPhone: z.string().optional(),
  emergencyRelationship: z.string().optional(),
  guardianName: z
    .string()
    .optional()
    .nullable()
    .transform((v) => (v ? sanitizeText(v) : '')),
  guardianRelation: z
    .string()
    .optional()
    .nullable()
    .transform((v) => (v ? sanitizeText(v) : '')),
  guardianMobile: z
    .string()
    .optional()
    .nullable()
    .transform((v) => (v ? normalizeIndianMobile(v) : '')),
  hasKnownAllergies: z.boolean({
    required_error: 'Please specify whether the patient has known allergies (Yes or No)',
  }),
  allergyDetails: z
    .string()
    .optional()
    .nullable()
    .transform((v) => (v ? sanitizeText(v) : '')),
  confirmDuplicate: z.boolean().optional().default(false),
  nationalId: z
    .object({
      type: z.string().min(1),
      value: z.string().min(1),
      issuedBy: z.string().optional(),
    })
    .optional(),
});

// DPDP Act 2023: consent the patient (or guardian) gave at the registration desk, per purpose.
const RegistrationConsentSchema = z
  .object({
    treatment: z.literal(true, {
      errorMap: () => ({ message: 'Patient consent for treatment and health records is required' }),
    }),
    billing: z.boolean().optional().default(false),
    feedback: z.boolean().optional().default(false),
  })
  .optional();

const CreatePatientSchema = PatientBaseFieldsSchema.extend({
  dpdpConsent: RegistrationConsentSchema,
}).superRefine((val, ctx) => {
  if (!val.dateOfBirth && val.age === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['dateOfBirth'],
      message: 'Date of birth (or age) is required',
    });
  }

  // Emergency contact mandatory (either nested object or flat fields)
  const ecName = val.emergencyContact?.name || sanitizeText(val.emergencyContactName || '');
  const ecPhone = val.emergencyContact?.phone || normalizeIndianMobile(val.emergencyContactPhone || '');
  const ecRel = val.emergencyContact?.relationship || sanitizeText(val.emergencyRelationship || '');
  if (!ecName || !PERSON_NAME_REGEX.test(ecName)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['emergencyContactName'],
      message: 'Emergency contact name is required (letters only, 2-80 chars)',
    });
  }
  if (!ecPhone || !INDIAN_MOBILE_REGEX.test(ecPhone)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['emergencyContactPhone'],
      message: 'Emergency contact mobile must be 10 digits starting with 6-9',
    });
  }
  if (!ecRel || ecRel.length < 2) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['emergencyRelationship'],
      message: 'Emergency contact relation is required',
    });
  }

  // Age check for minor (< 18) -> Guardian mandatory
  const computedAge = val.dateOfBirth ? calculateAgeFromDob(val.dateOfBirth) : val.age ?? null;
  if (computedAge !== null && computedAge < 18) {
    if (!val.guardianName || !PERSON_NAME_REGEX.test(val.guardianName)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['guardianName'],
        message: 'Guardian name is mandatory for patients under 18 (letters only)',
      });
    }
    if (!val.guardianRelation || val.guardianRelation.length < 2) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['guardianRelation'],
        message: 'Guardian relation is mandatory for patients under 18',
      });
    }
    if (!val.guardianMobile || !INDIAN_MOBILE_REGEX.test(val.guardianMobile)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['guardianMobile'],
        message: 'Guardian mobile must be 10 digits starting with 6-9',
      });
    }
  }

  if (val.hasKnownAllergies && (!val.allergyDetails || val.allergyDetails.length < 2)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['allergyDetails'],
      message: 'Please enter allergy details when Known Allergies is Yes',
    });
  }

  if (val.insuranceProvider && (!val.insurancePolicyNumber || val.insurancePolicyNumber.length < 3)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['insurancePolicyNumber'],
      message: 'Policy number is mandatory when insurance provider is entered',
    });
  }
});

const EmergencyContactItemSchema = z.object({
  id: z.string().min(1).optional(),
  name: personNameSchema('Emergency contact name'),
  relationship: freeTextSchema(2, 50, 'Emergency contact relation'),
  phone: indianMobileSchema('Emergency contact mobile'),
});

const PatientIdentifierItemSchema = z.object({
  id: z.string().min(1).optional(),
  type: freeTextSchema(2, 50, 'Identifier type'),
  value: freeTextSchema(2, 100, 'Identifier value'),
  issuedBy: z
    .string()
    .optional()
    .nullable()
    .transform((v) => (v ? sanitizeText(v) : undefined)),
});

const UpdatePatientSchema = PatientBaseFieldsSchema.partial().extend({
  status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
  emergencyContacts: z.array(EmergencyContactItemSchema).optional(),
  removeEmergencyContactIds: z.array(z.string().min(1)).optional(),
  identifiers: z.array(PatientIdentifierItemSchema).optional(),
  removeIdentifierIds: z.array(z.string().min(1)).optional(),
});

const CreateAllergySchema = z.object({
  allergen: z.string().min(1, 'Allergen name is required'),
  reaction: z.string().optional(),
  severity: z.enum(['MILD', 'MODERATE', 'SEVERE']).default('MODERATE'),
  notes: z.string().optional(),
});

const CreateAlertSchema = z.object({
  alertType: z.enum(['CLINICAL', 'ADMINISTRATIVE']).default('CLINICAL'),
  description: z.string().min(1, 'Description is required'),
  severity: z.enum(['HIGH', 'MEDIUM', 'LOW']).default('HIGH'),
});

const CreateDocumentSchema = z.object({
  title: z.string().min(1, 'Document title is required'),
  documentType: z.string().default('MEDICAL_RECORD'),
  fileUrl: z.string().min(1, 'File URL is required'),
  fileSize: z.number().optional(),
  mimeType: z.string().optional(),
});

const CreateConsentSchema = z.object({
  consentType: z.string().default('GENERAL_TREATMENT'),
  notes: z.string().optional(),
  witnessName: z.string().optional(),
  expiresAt: z.string().datetime().optional(),
});

const MergePatientSchema = z.object({
  sourcePatientId: z.string().min(1),
  targetPatientId: z.string().min(1),
  reason: z.string().min(1),
});

// All routes require authentication and patients module entitlement
router.use(authenticateToken);
router.use(requireModule('patients'));

// GET /api/v1/patients/duplicates (duplicate detection by name + DOB + mobile)
router.get('/duplicates', requirePermission('patients.read'), async (req, res, next) => {
  try {
    const { firstName, lastName, mobile, dateOfBirth, mrn } = req.query as Record<string, string>;

    if (!firstName && !lastName && !mobile && !mrn) {
      return res.json({ success: true, data: [], hasDuplicates: false });
    }

    const conditions: any[] = [];
    if (mrn && mrn.trim()) {
      conditions.push({ mrn: { equals: mrn.trim(), mode: 'insensitive' } });
    }
    if (mobile) {
      conditions.push({ mobile });
    }
    if (firstName && lastName) {
      const nameMatch: any = {
        firstName: { contains: firstName, mode: 'insensitive' },
        lastName: { contains: lastName, mode: 'insensitive' },
      };
      if (dateOfBirth) {
        nameMatch.dateOfBirth = new Date(dateOfBirth);
      }
      conditions.push(nameMatch);
    }

    const duplicates = await req.prismaTenant.patient.findMany({
      where: {
        OR: conditions,
        mergedIntoPatientId: null,
      },
      select: {
        id: true,
        mrn: true,
        firstName: true,
        lastName: true,
        dateOfBirth: true,
        gender: true,
        mobile: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    res.json({
      success: true,
      hasDuplicates: duplicates.length > 0,
      data: duplicates,
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/patients (Master Patient Index with search, filter, pagination)
router.get('/', requirePermission('patients.read'), async (req, res, next) => {
  try {
    const { page, limit, skip } = parsePagination(req.query, 20, 100);
    const rawQ = (req.query.q as string)?.trim() || '';
    const q = rawQ.replace(/[%_\\]/g, '').trim();
    const gender = req.query.gender as string;
    const status = req.query.status as string;

    if (rawQ && !q) {
      return res.json({
        success: true,
        data: [],
        meta: { total: 0, page, limit, totalPages: 0 },
      });
    }

    const where: any = {
      mergedIntoPatientId: null,
      ...(req.query.includeWalkIns !== 'true'
        ? { OR: [{ registrationSource: null }, { registrationSource: { not: 'PHARMACY_WALK_IN' } }] }
        : {}),
    };

    if (q) {
      const tokens = q.split(/\s+/).filter(Boolean);
      const tokenMatches = (term: string) => ({
        OR: [
          { mrn: { contains: term, mode: 'insensitive' as const } },
          { firstName: { contains: term, mode: 'insensitive' as const } },
          { lastName: { contains: term, mode: 'insensitive' as const } },
          { mobile: { contains: term, mode: 'insensitive' as const } },
          { email: { contains: term, mode: 'insensitive' as const } },
          { abhaNumber: { contains: term, mode: 'insensitive' as const } },
        ],
      });
      if (tokens.length > 1) {
        where.AND = tokens.map(tokenMatches);
      } else {
        where.OR = tokenMatches(q).OR;
      }
    }

    if (gender) {
      where.gender = gender;
    }
    if (status) {
      where.status = status;
    }

    const [rawPatients, total] = await Promise.all([
      req.prismaTenant.patient.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          tenantId: true,
          hospitalId: true,
          mrn: true,
          firstName: true,
          middleName: true,
          lastName: true,
          dateOfBirth: true,
          gender: true,
          bloodGroup: true,
          allergyStatus: true,
          mobile: true,
          email: true,
          city: true,
          status: true,
          registrationDate: true,
          createdAt: true,
          allergies: { where: { status: 'ACTIVE' }, select: { id: true, allergen: true, severity: true } },
          alerts: { where: { isActive: true }, select: { id: true, alertType: true, severity: true, description: true } },
        },
      }),
      req.prismaTenant.patient.count({ where }),
    ]);

    let patients = rawPatients;
    if (q && page === 1) {
      const qLower = q.toLowerCase();
      const qDigits = q.replace(/\D/g, '');
      patients = [...rawPatients].sort((a: any, b: any) => {
        const aExact =
          a.mrn?.toLowerCase() === qLower || (qDigits.length >= 6 && a.mobile === qDigits) ? 0 : 1;
        const bExact =
          b.mrn?.toLowerCase() === qLower || (qDigits.length >= 6 && b.mobile === qDigits) ? 0 : 1;
        return aExact - bExact;
      });
    }

    const normalizedPatients = patients.map((p: any) => ({
      ...p,
      bloodGroup: formatBloodGroup(p.bloodGroup) || p.bloodGroup,
    }));

    res.json({
      success: true,
      data: normalizedPatients,
      meta: {
        page,
        limit,
        total,
        requestId: req.id,
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/patients (Registration - Quick or Full)
router.post('/', requirePermission('patients.create'), async (req, res, next) => {
  try {
    const validatedData = CreatePatientSchema.parse(req.body);

    // MRN is unique across the platform. Auto-generated ones use a 6-digit random suffix and are
    // retried on collision below; a 4-digit suffix collided often enough to fail registrations.
    const generateMrn = () =>
      `MRN-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomInt(100000, 1000000)}`;
    let mrn = validatedData.mrn || generateMrn();

    const {
      emergencyContact: inputContact,
      emergencyContactName,
      emergencyContactPhone,
      emergencyRelationship,
      nationalId,
      hospitalId: inputHospitalId,
      age,
      dateOfBirth,
      aadhaarNumber,
      hasKnownAllergies,
      allergyDetails,
      confirmDuplicate,
      dpdpConsent,
      ...patientFields
    } = validatedData;

    // Validate explicit hospitalId belongs to tenant; resolve default only when omitted
    let hospitalId = inputHospitalId;
    if (hospitalId && hospitalId !== 'default-hospital') {
      await assertTenantOwnership(req.tenantId!, { hospitalId });
    } else {
      hospitalId = req.hospitalId;
    }
    if (!hospitalId || hospitalId === 'default-hospital') {
      const defaultHosp = await req.prismaTenant.hospital.findFirst({
        where: { tenantId: req.tenantId },
        select: { id: true },
      });
      if (!defaultHosp) {
        throw AppError.badRequest('No hospital found for your organization.');
      }
      hospitalId = defaultHosp.id;
    }

    const isApproximateDob = !dateOfBirth && age !== undefined;
    const resolvedDob = dateOfBirth
      ? new Date(dateOfBirth)
      : new Date(Date.UTC(new Date().getFullYear() - (age || 0), 0, 1));

    // Duplicate guard: same mobile + dateOfBirth in this hospital
    if (!confirmDuplicate) {
      const dayStart = new Date(resolvedDob);
      dayStart.setUTCHours(0, 0, 0, 0);
      const dayEnd = new Date(resolvedDob);
      dayEnd.setUTCHours(23, 59, 59, 999);

      const existingDup = await req.prismaTenant.patient.findFirst({
        where: {
          hospitalId,
          mobile: validatedData.mobile,
          dateOfBirth: { gte: dayStart, lte: dayEnd },
          mergedIntoPatientId: null,
        },
        select: { id: true, mrn: true, firstName: true, lastName: true, mobile: true, dateOfBirth: true },
      });

      if (existingDup) {
        throw new AppError(
          409,
          'DUPLICATE_PATIENT',
          `A patient (${existingDup.firstName} ${existingDup.lastName}, MRN ${existingDup.mrn}) with the same mobile and date of birth already exists.`,
          [{ field: 'mobile', message: JSON.stringify(existingDup), code: 'DUPLICATE_PATIENT' }]
        );
      }
    }

    const emergencyContact =
      inputContact ||
      (emergencyContactName && emergencyContactPhone
        ? {
            name: sanitizeText(emergencyContactName),
            phone: normalizeIndianMobile(emergencyContactPhone),
            relationship: sanitizeText(emergencyRelationship || 'FAMILY'),
          }
        : undefined);

    const maskedAadhaar = aadhaarNumber ? maskAadhaar(aadhaarNumber) : null;

    const createPatient = () => (req.prismaTenant.patient as any).create({
      data: {
        ...patientFields,
        email: patientFields.email || null,
        bloodGroup: patientFields.bloodGroup || null,
        alternatePhone: patientFields.alternatePhone || null,
        insuranceProvider: patientFields.insuranceProvider || null,
        insurancePolicyNumber: patientFields.insurancePolicyNumber || null,
        guardianName: patientFields.guardianName || null,
        guardianRelation: patientFields.guardianRelation || null,
        guardianMobile: patientFields.guardianMobile || null,
        aadhaarNumber: maskedAadhaar,
        isApproximateDob,
        allergyStatus: hasKnownAllergies ? 'HAS_ALLERGIES' : 'NKDA_CONFIRMED',
        hospitalId,
        mrn,
        dateOfBirth: resolvedDob,
        emergencyContacts: emergencyContact
          ? {
              create: [emergencyContact],
            }
          : undefined,
        allergies:
          hasKnownAllergies && allergyDetails
            ? {
                create: allergyDetails
                  .split(/[,;\n]+/)
                  .map((a) => a.trim())
                  .filter(Boolean)
                  .map((allergen) => ({
                    allergen,
                    severity: 'MODERATE',
                    status: 'ACTIVE',
                    recordedById: req.user!.userId,
                  })),
              }
            : undefined,
        identifiers: nationalId
          ? {
              create: [nationalId],
            }
          : undefined,
      },
      include: {
        emergencyContacts: true,
        identifiers: true,
        allergies: true,
        alerts: true,
      },
    });

    let patient: any;
    for (let attempt = 0; ; attempt++) {
      try {
        patient = await createPatient();
        break;
      } catch (err: any) {
        const mrnClash = err?.code === 'P2002' && String(err?.meta?.target || '').includes('mrn');
        if (!mrnClash) throw err;
        if (validatedData.mrn) throw AppError.conflict(`MRN "${validatedData.mrn}" is already in use`);
        if (attempt >= 4) throw err;
        mrn = generateMrn();
      }
    }

    // Auto-link PatientInsurance policy when registered with insurance details
    if (patient.insuranceProvider && patient.insurancePolicyNumber) {
      try {
        let provider = await req.prismaTenant.insuranceProvider.findFirst({
          where: {
            tenantId: req.tenantId!,
            name: { contains: patient.insuranceProvider, mode: 'insensitive' },
          },
        });
        if (!provider) {
          const codeSlug = patient.insuranceProvider
            .toUpperCase()
            .replace(/[^A-Z0-9]/g, '')
            .slice(0, 8) || 'INS';
          provider = await req.prismaTenant.insuranceProvider.create({
            data: {
              tenantId: req.tenantId!,
              name: patient.insuranceProvider,
              code: `${req.tenantId!.slice(0, 6)}:${codeSlug}-${crypto.randomInt(100, 999)}`,
              isActive: true,
            },
          });
        }
        const validFrom = new Date();
        const validTo = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
        await req.prismaTenant.patientInsurance.create({
          data: {
            patientId: patient.id,
            providerId: provider.id,
            policyNumber: patient.insurancePolicyNumber,
            validFrom,
            validTo,
            isActive: true,
          },
        });
      } catch {
        // Non-blocking: patient record already created
      }
    }

    // Record the DPDP consents captured at registration against the current privacy notice.
    if (dpdpConsent) {
      const notice = await req.prismaTenant.privacyNotice
        .findFirst({ where: { isActive: true, archivedAt: null }, orderBy: { publishedAt: 'desc' }, select: { version: true } })
        .catch(() => null);
      const noticeVersion = notice?.version || '1.0';
      const regAge = calculateAgeFromDob(patient.dateOfBirth);
      const isMinor = regAge !== null && regAge < 18;
      const purposes = [
        'HEALTHCARE_DELIVERY',
        ...(dpdpConsent.billing ? ['BILLING_INSURANCE'] : []),
        ...(dpdpConsent.feedback ? ['PATIENT_FEEDBACK'] : []),
      ];
      await req.prismaTenant.patientConsent
        .createMany({
          data: purposes.map((purposeCode) => ({
            tenantId: req.tenantId!,
            patientId: patient.id,
            consentType: purposeCode,
            purposeCode,
            noticeVersion,
            legalBasis: 'CONSENT',
            collectionMethod: 'RECEPTION',
            collectedById: req.user?.userId || null,
            collectedByName: req.user?.email || null,
            status: 'GRANTED',
            guardianVerified: false,
            guardianName: isMinor ? patient.guardianName || null : null,
            guardianRelation: isMinor ? patient.guardianRelation || null : null,
            // A minor's guardian is verified later by the privacy officer (Privacy & DPDP screen)
            guardianVerificationStatus: isMinor ? 'PENDING' : 'NOT_REQUIRED',
          })),
        })
        .catch((err: any) => console.error('Registration consent not recorded:', err?.message));
      await req.prismaTenant.auditLog
        .create({
          data: {
            userId: req.user?.userId,
            action: 'DPDP_CONSENT_GRANTED',
            entity: 'Patient',
            entityId: patient.id,
            after: { purposes, noticeVersion, collectionMethod: 'RECEPTION', minor: isMinor },
          },
        })
        .catch(() => undefined);
    }

    invalidateAnalyticsCache(req.tenantId!);
    invalidateSidebarBadgesCache(req.tenantId!);

    res.status(201).json({
      success: true,
      data: {
        ...patient,
        emergencyContactName: patient.emergencyContacts?.[0]?.name,
        emergencyContactPhone: patient.emergencyContacts?.[0]?.phone,
        emergencyRelationship: patient.emergencyContacts?.[0]?.relationship,
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/patients/merge (Merge duplicate patients)
router.post('/merge', requirePermission('patients.merge'), async (req, res, next) => {
  try {
    const { sourcePatientId, targetPatientId, reason } = MergePatientSchema.parse(req.body);

    if (sourcePatientId === targetPatientId) {
      throw AppError.badRequest('Source and target patient cannot be the same');
    }

    const [source, target] = await Promise.all([
      req.prismaTenant.patient.findFirst({ where: { id: sourcePatientId } }),
      req.prismaTenant.patient.findFirst({ where: { id: targetPatientId } }),
    ]);

    if (!source) throw AppError.notFound(`Source patient "${sourcePatientId}" not found`);
    if (!target) throw AppError.notFound(`Target patient "${targetPatientId}" not found`);
    if (source.mergedIntoPatientId) throw AppError.badRequest('Source patient is already merged');
    if (target.mergedIntoPatientId) throw AppError.badRequest('Target patient is already merged into another record');

    const updatedSource = await req.prismaTenant.$transaction(async (tx: any) => {
      await Promise.all([
        tx.encounter.updateMany({ where: { patientId: source.id }, data: { patientId: target.id } }),
        tx.appointment.updateMany({ where: { patientId: source.id }, data: { patientId: target.id } }),
        tx.prescription.updateMany({ where: { patientId: source.id }, data: { patientId: target.id } }),
        tx.admission.updateMany({ where: { patientId: source.id }, data: { patientId: target.id } }),
        tx.patientAllergy.updateMany({ where: { patientId: source.id }, data: { patientId: target.id } }),
        tx.patientAlert.updateMany({ where: { patientId: source.id }, data: { patientId: target.id } }),
        tx.patientDocument.updateMany({ where: { patientId: source.id }, data: { patientId: target.id } }),
        tx.queue.updateMany({ where: { patientId: source.id }, data: { patientId: target.id } }),
        tx.followUp.updateMany({ where: { patientId: source.id }, data: { patientId: target.id } }),
        tx.patientConsent.updateMany({ where: { patientId: source.id }, data: { patientId: target.id } }),
        tx.emergencyContact.updateMany({ where: { patientId: source.id }, data: { patientId: target.id } }),
        tx.patientIdentifier.updateMany({ where: { patientId: source.id }, data: { patientId: target.id } }),
        tx.bill.updateMany({ where: { patientId: source.id }, data: { patientId: target.id } }),
        tx.payment.updateMany({ where: { patientId: source.id }, data: { patientId: target.id } }),
        tx.investigationOrder.updateMany({ where: { patientId: source.id }, data: { patientId: target.id } }),
        tx.labSample.updateMany({ where: { patientId: source.id }, data: { patientId: target.id } }),
        tx.radiologyStudy.updateMany({ where: { patientId: source.id }, data: { patientId: target.id } }),
        tx.bloodIssue.updateMany({ where: { patientId: source.id }, data: { patientId: target.id } }),
        tx.surgeryRequest.updateMany({ where: { patientId: source.id }, data: { patientId: target.id } }),
        tx.medicalCertificate.updateMany({ where: { patientId: source.id }, data: { patientId: target.id } }),
      ]);

      const merged = await tx.patient.update({
        where: { id: source.id },
        data: {
          mergedIntoPatientId: target.id,
          mergedAt: new Date(),
          status: 'MERGED',
        },
      });

      await tx.auditLog.create({
        data: {
          tenantId: req.tenantId!,
          userId: req.user?.userId,
          action: 'PATIENT_MERGE',
          entity: 'Patient',
          entityId: target.id,
          after: {
            sourcePatientId: source.id,
            sourceMrn: source.mrn,
            targetPatientId: target.id,
            targetMrn: target.mrn,
            reason,
          },
        },
      });

      return merged;
    });

    invalidateAnalyticsCache(req.tenantId!);
    invalidateSidebarBadgesCache(req.tenantId!);

    res.json({
      success: true,
      message: `Patient ${source.mrn} successfully merged into ${target.mrn}`,
      data: {
        sourcePatientId: source.id,
        targetPatientId: target.id,
        source: updatedSource,
        target,
      },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/patients/:id
router.get('/:id', requirePermission('patients.read'), async (req, res, next) => {
  try {
    const patient = await req.prismaTenant.patient.findFirst({
      where: { id: req.params.id },
      include: {
        encounters: {
          orderBy: { startTime: 'desc' },
          take: 20,
          include: {
            doctor: { include: { user: true } },
            diagnoses: true,
            prescriptions: {
              orderBy: { createdAt: 'desc' },
              include: { items: true },
            },
          },
        },
        appointments: {
          orderBy: { appointmentDate: 'desc' },
          take: 20,
          include: {
            doctor: { include: { user: true } },
          },
        },
        allergies: true,
        alerts: true,
        emergencyContacts: true,
        identifiers: true,
        documents: {
          where: { deletedAt: null },
          include: {
            uploadedBy: {
              select: { id: true, firstName: true, lastName: true },
            },
          },
          orderBy: { uploadedAt: 'desc' },
        },
        consents: true,
      },
    });

    if (!patient) {
      throw AppError.notFound(`Patient "${req.params.id}" not found`);
    }

    res.json({
      success: true,
      data: {
        ...patient,
        bloodGroup: formatBloodGroup(patient.bloodGroup) || patient.bloodGroup,
      },
    });
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/patients/:id
router.put('/:id', requirePermission('patients.update'), async (req, res, next) => {
  try {
    const validatedData = UpdatePatientSchema.parse(req.body);

    const existing = await req.prismaTenant.patient.findFirst({
      where: { id: req.params.id },
      include: {
        emergencyContacts: true,
        identifiers: true,
      },
    });
    if (!existing) throw AppError.notFound(`Patient "${req.params.id}" not found`);

    const {
      emergencyContact,
      emergencyContactName,
      emergencyContactPhone,
      emergencyRelationship,
      emergencyContacts,
      removeEmergencyContactIds,
      nationalId,
      identifiers,
      removeIdentifierIds,
      age,
      hasKnownAllergies,
      allergyDetails,
      confirmDuplicate,
      aadhaarNumber,
      ...fields
    } = validatedData;

    const updated = await req.prismaTenant.$transaction(async (tx: any) => {
      // 1. Remove specified emergency contacts (after verifying patient/tenant ownership)
      if (removeEmergencyContactIds && removeEmergencyContactIds.length > 0) {
        for (const contactId of removeEmergencyContactIds) {
          const ownedContact = await tx.emergencyContact.findFirst({
            where: { id: contactId, patientId: existing.id },
          });
          if (!ownedContact) {
            throw AppError.notFound(`Emergency contact "${contactId}" not found for this patient`);
          }
          await tx.emergencyContact.delete({ where: { id: contactId } });
        }
      }

      // 2. Remove specified identifiers (after verifying patient/tenant ownership)
      if (removeIdentifierIds && removeIdentifierIds.length > 0) {
        for (const identId of removeIdentifierIds) {
          const ownedIdent = await tx.patientIdentifier.findFirst({
            where: { id: identId, patientId: existing.id },
          });
          if (!ownedIdent) {
            throw AppError.notFound(`Patient identifier "${identId}" not found for this patient`);
          }
          await tx.patientIdentifier.delete({ where: { id: identId } });
        }
      }

      // 3. Add/update emergency contacts only when explicitly provided
      const contactItems =
        emergencyContacts !== undefined
          ? emergencyContacts
          : emergencyContact
          ? [emergencyContact]
          : emergencyContactName || emergencyContactPhone
          ? [
              {
                name: sanitizeText(emergencyContactName || ''),
                phone: normalizeIndianMobile(emergencyContactPhone || ''),
                relationship: sanitizeText(emergencyRelationship || 'FAMILY'),
              },
            ]
          : undefined;

      if (contactItems !== undefined) {
        const seenContactKeys = new Set<string>();
        for (const item of contactItems) {
          const cleanName = sanitizeText(item.name);
          const cleanPhone = normalizeIndianMobile(item.phone);
          const cleanRel = sanitizeText(item.relationship);
          const contactKey = `${cleanName.toLowerCase()}::${cleanPhone}`;

          if (seenContactKeys.has(contactKey)) {
            throw AppError.conflict(
              `Duplicate emergency contact "${cleanName}" (${cleanPhone}) in request`,
              'DUPLICATE_EMERGENCY_CONTACT'
            );
          }
          seenContactKeys.add(contactKey);

          if ((item as any).id) {
            const contactId = (item as any).id as string;
            const ownedContact = await tx.emergencyContact.findFirst({
              where: { id: contactId, patientId: existing.id },
            });
            if (!ownedContact) {
              throw AppError.notFound(`Emergency contact "${contactId}" not found for this patient`);
            }
            const dupContact = await tx.emergencyContact.findFirst({
              where: {
                patientId: existing.id,
                phone: cleanPhone,
                name: { equals: cleanName, mode: 'insensitive' },
                id: { not: contactId },
              },
            });
            if (dupContact) {
              throw AppError.conflict(
                `Emergency contact "${cleanName}" (${cleanPhone}) already exists for this patient`,
                'DUPLICATE_EMERGENCY_CONTACT'
              );
            }
            await tx.emergencyContact.update({
              where: { id: contactId },
              data: { name: cleanName, relationship: cleanRel, phone: cleanPhone },
            });
          } else {
            const dupContact = await tx.emergencyContact.findFirst({
              where: {
                patientId: existing.id,
                phone: cleanPhone,
                name: { equals: cleanName, mode: 'insensitive' },
              },
            });
            if (dupContact) {
              throw AppError.conflict(
                `Emergency contact "${cleanName}" (${cleanPhone}) already exists for this patient`,
                'DUPLICATE_EMERGENCY_CONTACT'
              );
            }
            await tx.emergencyContact.create({
              data: {
                patientId: existing.id,
                name: cleanName,
                relationship: cleanRel,
                phone: cleanPhone,
              },
            });
          }
        }
      }

      // 4. Add/update patient identifiers only when explicitly provided
      const identifierItems =
        identifiers !== undefined ? identifiers : nationalId ? [nationalId] : undefined;

      if (identifierItems !== undefined) {
        const seenIdentKeys = new Set<string>();
        for (const item of identifierItems) {
          const cleanType = sanitizeText(item.type);
          const cleanValue = sanitizeText(item.value);
          const cleanIssuedBy = item.issuedBy ? sanitizeText(item.issuedBy) : null;
          const identKey = `${cleanType.toLowerCase()}::${cleanValue.toLowerCase()}`;

          if (seenIdentKeys.has(identKey)) {
            throw AppError.conflict(
              `Duplicate identifier "${cleanType}: ${cleanValue}" in request`,
              'DUPLICATE_IDENTIFIER'
            );
          }
          seenIdentKeys.add(identKey);

          if ((item as any).id) {
            const identId = (item as any).id as string;
            const ownedIdent = await tx.patientIdentifier.findFirst({
              where: { id: identId, patientId: existing.id },
            });
            if (!ownedIdent) {
              throw AppError.notFound(`Patient identifier "${identId}" not found for this patient`);
            }
            const dupIdent = await tx.patientIdentifier.findFirst({
              where: {
                type: cleanType,
                value: cleanValue,
                id: { not: identId },
              },
            });
            if (dupIdent) {
              throw AppError.conflict(
                `Identifier "${cleanType}: ${cleanValue}" is already assigned`,
                'DUPLICATE_IDENTIFIER'
              );
            }
            await tx.patientIdentifier.update({
              where: { id: identId },
              data: { type: cleanType, value: cleanValue, issuedBy: cleanIssuedBy },
            });
          } else {
            const dupIdent = await tx.patientIdentifier.findFirst({
              where: { type: cleanType, value: cleanValue },
            });
            if (dupIdent) {
              throw AppError.conflict(
                `Identifier "${cleanType}: ${cleanValue}" is already assigned`,
                'DUPLICATE_IDENTIFIER'
              );
            }
            await tx.patientIdentifier.create({
              data: {
                patientId: existing.id,
                type: cleanType,
                value: cleanValue,
                issuedBy: cleanIssuedBy,
              },
            });
          }
        }
      }

      // 5. Update parent patient record
      const updatedPatient = await tx.patient.update({
        where: { id: existing.id },
        data: {
          ...fields,
          dateOfBirth: fields.dateOfBirth ? new Date(fields.dateOfBirth) : undefined,
          ...(aadhaarNumber ? { aadhaarNumber: maskAadhaar(aadhaarNumber) } : {}),
        },
        include: {
          emergencyContacts: true,
          identifiers: true,
          allergies: true,
          alerts: true,
        },
      });

      // 6. Preserve audit logging
      await tx.auditLog.create({
        data: {
          tenantId: req.tenantId!,
          userId: req.user?.userId,
          action: 'PATIENT_UPDATE',
          entity: 'Patient',
          entityId: existing.id,
          before: {
            firstName: existing.firstName,
            lastName: existing.lastName,
            mobile: existing.mobile,
            status: existing.status,
            emergencyContactsCount: existing.emergencyContacts?.length || 0,
            identifiersCount: existing.identifiers?.length || 0,
          },
          after: {
            firstName: updatedPatient.firstName,
            lastName: updatedPatient.lastName,
            mobile: updatedPatient.mobile,
            status: updatedPatient.status,
            emergencyContactsCount: updatedPatient.emergencyContacts?.length || 0,
            identifiersCount: updatedPatient.identifiers?.length || 0,
          },
        },
      });

      return updatedPatient;
    });

    res.json({
      success: true,
      data: {
        ...updated,
        emergencyContactName: updated.emergencyContacts?.[0]?.name,
        emergencyContactPhone: updated.emergencyContacts?.[0]?.phone,
        emergencyRelationship: updated.emergencyContacts?.[0]?.relationship,
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/patients/:id/allergies
router.post('/:id/allergies', requirePermission('patients.update'), async (req, res, next) => {
  try {
    const { allergen, reaction, severity, notes } = CreateAllergySchema.parse(req.body);

    const allergy = await req.prismaTenant.$transaction(async (prisma: any) => {
      const newAllergy = await prisma.patientAllergy.create({
        data: {
          patientId: req.params.id,
          allergen,
          reaction,
          severity,
          notes,
          status: 'ACTIVE',
          recordedById: req.user!.userId,
        },
      });

      await prisma.patient.update({
        where: { id: req.params.id },
        data: { allergyStatus: 'HAS_ALLERGIES' },
      });

      return newAllergy;
    });

    invalidateAnalyticsCache(req.tenantId!);
    invalidateSidebarBadgesCache(req.tenantId!);

    res.status(201).json({
      success: true,
      data: allergy,
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/patients/:id/alerts
router.post('/:id/alerts', requirePermission('patients.update'), async (req, res, next) => {
  try {
    const { alertType, description, severity } = CreateAlertSchema.parse(req.body);

    const alert = await req.prismaTenant.patientAlert.create({
      data: {
        patientId: req.params.id,
        alertType,
        description,
        severity,
        isActive: true,
        recordedById: req.user!.userId,
      },
    });

    invalidateAnalyticsCache(req.tenantId!);
    invalidateSidebarBadgesCache(req.tenantId!);

    res.status(201).json({
      success: true,
      data: alert,
    });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/patients/:id/alerts/:alertId/resolve (Acknowledge / resolve patient safety alert)
router.patch(
  '/:id/alerts/:alertId/resolve',
  requireAnyPermission([
    'patients.update',
    'ipd.nursing.create',
    'ipd.rounds.create',
    'opd.consultation.create',
    'opd.vitals.create',
  ]),
  async (req, res, next) => {
  try {
    const existing = await req.prismaTenant.patientAlert.findFirst({
      where: { id: req.params.alertId, patientId: req.params.id },
    });
    if (!existing) throw AppError.notFound('Patient alert not found');

    const updated = await req.prismaTenant.patientAlert.update({
      where: { id: existing.id },
      data: { isActive: false },
    });

    await req.prismaTenant.auditLog.create({
      data: {
        tenantId: req.tenantId!,
        userId: req.user?.userId,
        action: 'PATIENT_ALERT_RESOLVED',
        entity: 'PatientAlert',
        entityId: existing.id,
        before: { isActive: existing.isActive },
        after: { isActive: false, resolutionNote: req.body?.resolutionNote || null },
      },
    });

    invalidateSidebarBadgesCache(req.tenantId!);

    res.json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/patients/:id/clinical-record (Complete longitudinal clinical record across OPD & IPD)
router.get('/:id/clinical-record', requirePermission('patients.read'), async (req, res, next) => {
  try {
    const patient = await req.prismaTenant.patient.findFirst({
      where: { id: req.params.id },
      include: {
        allergies: { orderBy: { recordedAt: 'desc' } },
        alerts: { orderBy: { createdAt: 'desc' } },
        consents: { orderBy: { grantedAt: 'desc' } },
        documents: { where: { deletedAt: null }, orderBy: { uploadedAt: 'desc' } },
        FollowUp: { orderBy: { followUpDate: 'desc' } },
        encounters: {
          orderBy: { startTime: 'desc' },
          include: {
            doctor: { include: { user: { select: { id: true, firstName: true, lastName: true } } } },
            department: { select: { id: true, name: true, code: true } },
            clinicalHistory: true,
            examinations: { orderBy: { createdAt: 'desc' } },
            vitals: {
              orderBy: { recordedAt: 'desc' },
              include: { recordedBy: { select: { id: true, firstName: true, lastName: true } } },
            },
            diagnoses: { orderBy: { createdAt: 'desc' } },
            notes: {
              orderBy: { createdAt: 'desc' },
              include: { author: { select: { id: true, firstName: true, lastName: true } } },
            },
            prescriptions: {
              orderBy: { createdAt: 'desc' },
              include: { items: true },
            },
            investigations: {
              orderBy: { createdAt: 'desc' },
              include: {
                items: {
                  include: {
                    labSample: { include: { results: true } },
                    radiologyStudy: { include: { report: true } },
                  },
                },
              },
            },
            referrals: {
              include: {
                toDepartment: { select: { id: true, name: true } },
                toDoctor: { include: { user: { select: { firstName: true, lastName: true } } } },
              },
            },
            admission: {
              include: {
                dischargeSummary: true,
                carePlans: { include: { items: true } },
              },
            },
          },
        },
      },
    });

    if (!patient) throw AppError.notFound('Patient not found');

    const enabledModules = await entitlementService.getTenantModules(req.tenantId!);
    const perms = req.user?.permissions || [];
    const canViewLab = perms.includes('*') || perms.includes('laboratory.results.read') || perms.includes('opd.consultation.read');
    const canViewRad = perms.includes('*') || perms.includes('radiology.worklist.read') || perms.includes('opd.consultation.read');
    const hasLab = enabledModules.includes('laboratory') && canViewLab;
    const hasRad = enabledModules.includes('radiology') && canViewRad;
    if ((!hasLab || !hasRad) && Array.isArray((patient as any).encounters)) {
      for (const enc of (patient as any).encounters) {
        for (const order of enc.investigations || []) {
          for (const item of order.items || []) {
            if (!hasLab) item.labSample = null;
            if (!hasRad) item.radiologyStudy = null;
          }
        }
      }
    }

    res.json({ success: true, data: patient });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/patients/:id/documents
router.post('/:id/documents', requirePermission('patients.update'), async (req, res, next) => {
  try {
    const { title, documentType, fileUrl, fileSize, mimeType } = CreateDocumentSchema.parse(req.body);

    const doc = await req.prismaTenant.patientDocument.create({
      data: {
        tenantId: req.tenantId!,
        patientId: req.params.id,
        title,
        documentType,
        fileUrl,
        fileSize,
        mimeType,
        uploadedById: req.user!.userId,
      },
    });

    invalidateAnalyticsCache(req.tenantId!);
    invalidateSidebarBadgesCache(req.tenantId!);

    res.status(201).json({
      success: true,
      data: doc,
    });
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/patients/:id/documents/:documentId
router.delete('/:id/documents/:documentId', requirePermission('patients.update'), async (req, res, next) => {
  try {
    const { id: patientId, documentId } = req.params;
    const userId = req.user!.userId;
    const tenantId = req.tenantId!;

    const document = await req.prismaTenant.patientDocument.findFirst({
      where: {
        id: documentId,
        patientId,
        deletedAt: null,
      },
    });

    if (!document) {
      throw AppError.notFound('Document not found or already deleted');
    }

    // Soft delete
    const updated = await req.prismaTenant.patientDocument.update({
      where: { id: documentId },
      data: {
        deletedAt: new Date(),
        deletedById: userId,
      },
    });

    // Write audit entry
    await req.prismaTenant.auditLog.create({
      data: {
        tenantId,
        userId,
        action: 'PATIENT_DOCUMENT_DELETE',
        entity: 'PatientDocument',
        entityId: documentId,
        before: {
          title: document.title,
          fileUrl: document.fileUrl,
          documentType: document.documentType,
          patientId,
        },
        after: {
          deletedAt: updated.deletedAt,
          deletedById: userId,
        },
      },
    });

    res.json({
      success: true,
      message: 'Document removed successfully',
      data: { id: documentId },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/patients/:id/consents
router.post('/:id/consents', requirePermission('patients.update'), async (req, res, next) => {
  try {
    const { consentType, notes, witnessName, expiresAt } = CreateConsentSchema.parse(req.body);

    const consent = await req.prismaTenant.patientConsent.create({
      data: {
        tenantId: req.tenantId!,
        patientId: req.params.id,
        consentType,
        notes,
        witnessName,
        expiresAt: expiresAt ? new Date(expiresAt) : undefined,
      },
    });

    invalidateAnalyticsCache(req.tenantId!);
    invalidateSidebarBadgesCache(req.tenantId!);

    res.status(201).json({
      success: true,
      data: consent,
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/patients/:id/emr
// Electronic Medical Record summary: medical history, diagnoses, lab and imaging reports,
// medicines dispensed, procedures, discharge summaries and follow-ups, in one place.
// Each part appears only when its module is on and the user may see it. Every view is audited.
router.get('/:id/emr', requirePermission('patients.read'), async (req, res, next) => {
  try {
    const db = req.prismaTenant as any;
    const patient = await db.patient.findFirst({ where: { id: req.params.id }, select: { id: true } });
    if (!patient) throw AppError.notFound('Patient not found');
    const patientId = patient.id;

    const perms = req.user?.permissions || [];
    const roles = req.user?.roles || [];
    const all = perms.includes('*') || roles.includes('Super Admin') || roles.includes('System Administrator');
    const can = (...ps: string[]) => all || ps.some((p) => perms.includes(p));
    const modules = await entitlementService.getTenantModules(req.tenantId!);
    const has = (m: string) => modules.includes(m);
    const safe = <T>(p: Promise<T>, fallback: T) => p.catch(() => fallback);

    const canClinical = can('opd.consultation.read', 'opd.consultation.create', 'ipd.admissions.read');

    const [histories, diagnoses, labSamples, studies, dispensings, prescriptions, surgeries, procedures, discharges, followUps] =
      await Promise.all([
        canClinical && has('opd')
          ? safe(
              db.clinicalHistory.findMany({
                where: { encounter: { patientId } },
                orderBy: { updatedAt: 'desc' },
                take: 50,
                include: { encounter: { select: { id: true, startTime: true } } },
              }),
              []
            )
          : [],
        canClinical
          ? safe(
              db.encounterDiagnosis.findMany({
                where: { encounter: { patientId } },
                orderBy: { createdAt: 'desc' },
                take: 100,
                include: {
                  encounter: { select: { id: true, startTime: true, doctor: { select: { user: { select: { firstName: true, lastName: true } } } } } },
                },
              }),
              []
            )
          : [],
        has('laboratory') && can('laboratory.results.read', 'laboratory.worklist.read', 'opd.consultation.read')
          ? safe(
              db.labSample.findMany({
                where: { patientId },
                orderBy: { createdAt: 'desc' },
                take: 50,
                include: {
                  orderItem: { select: { testName: true, orderedAt: true } },
                  results: {
                    where: { status: { in: ['VERIFIED', 'REPORTED'] } },
                    include: { parameter: { select: { name: true } } },
                  },
                },
              }),
              []
            )
          : [],
        has('radiology') && can('radiology.worklist.read', 'opd.consultation.read')
          ? safe(
              db.radiologyStudy.findMany({
                where: { patientId },
                orderBy: { createdAt: 'desc' },
                take: 50,
                include: {
                  orderItem: { select: { testName: true } },
                  report: { select: { findings: true, impression: true, recommendations: true, status: true, createdAt: true } },
                },
              }),
              []
            )
          : [],
        has('pharmacy') && can('pharmacy.dispense', 'opd.consultation.read', 'ipd.medication.read')
          ? safe(
              db.pharmacyDispensing.findMany({
                where: { patientId },
                orderBy: { createdAt: 'desc' },
                take: 50,
                include: { items: { include: { product: { select: { name: true, strength: true } } } } },
              }),
              []
            )
          : [],
        has('opd') && can('opd.prescriptions.read', 'opd.consultation.read', 'pharmacy.dispense', 'ipd.medication.read')
          ? safe(
              db.prescription.findMany({
                where: { patientId },
                orderBy: { createdAt: 'desc' },
                take: 50,
                include: {
                  doctor: { select: { user: { select: { firstName: true, lastName: true } } } },
                  items: true,
                },
              }),
              []
            )
          : [],
        has('ot') && can('ot.requests.read', 'ot.schedules.read', 'opd.consultation.read')
          ? safe(
              db.surgeryRequest.findMany({
                where: { patientId },
                orderBy: { createdAt: 'desc' },
                take: 30,
                include: {
                  schedules: {
                    select: {
                      scheduledStart: true,
                      actualEnd: true,
                      status: true,
                      notes: {
                        orderBy: { createdAt: 'desc' },
                        take: 1,
                        select: { preOpDiagnosis: true, postOpDiagnosis: true },
                      },
                    },
                  },
                },
              }),
              []
            )
          : [],
        has('ipd') && canClinical
          ? safe(
              db.clinicalProcedure.findMany({
                where: { admission: { patientId } },
                orderBy: { performedAt: 'desc' },
                take: 30,
              }),
              []
            )
          : [],
        has('ipd') && canClinical
          ? safe(
              db.dischargeSummary.findMany({
                where: { admission: { patientId } },
                orderBy: { createdAt: 'desc' },
                include: { admission: { select: { admissionNumber: true, admissionDate: true, actualDischargeDate: true } } },
              }),
              []
            )
          : [],
        canClinical
          ? safe(
              db.followUp.findMany({
                where: { patientId },
                orderBy: { followUpDate: 'desc' },
                take: 30,
                include: { doctor: { select: { user: { select: { firstName: true, lastName: true } } } } },
              }),
              []
            )
          : [],
      ]);

    // Latest non-empty value per history field across consultations
    const historyFields = ['pastMedical', 'pastSurgical', 'familyHistory', 'socialHistory', 'medicationHistory'] as const;
    const medicalHistory: Record<string, { text: string; recordedAt: string } | null> = {};
    for (const f of historyFields) {
      const h = (histories as any[]).find((x) => (x[f] || '').trim());
      medicalHistory[f] = h ? { text: h[f], recordedAt: h.updatedAt } : null;
    }

    const docName = (d: any) =>
      d?.user ? `Dr. ${[d.user.firstName, d.user.lastName].filter(Boolean).join(' ')}` : undefined;

    // DPDP / EMR access log: who opened this record and when
    await db.auditLog
      .create({
        data: {
          tenantId: req.tenantId!,
          userId: req.user!.userId,
          action: 'DPDP_RECORD_ACCESSED',
          entity: 'Patient',
          entityId: patientId,
        },
      })
      .catch(() => undefined);

    res.json({
      success: true,
      data: {
        medicalHistory,
        complaints: (histories as any[])
          .filter((h) => (h.chiefComplaint || '').trim())
          .slice(0, 10)
          .map((h) => ({ date: h.encounter?.startTime || h.updatedAt, chiefComplaint: h.chiefComplaint, encounterId: h.encounterId })),
        diagnoses: (diagnoses as any[]).map((d) => ({
          id: d.id,
          date: d.encounter?.startTime || d.createdAt,
          code: d.diagnosisCode,
          description: d.description,
          type: d.type,
          doctor: docName(d.encounter?.doctor),
          encounterId: d.encounterId,
        })),
        labReports: (labSamples as any[]).map((s) => ({
          id: s.id,
          sampleId: s.sampleId,
          testName: s.orderItem?.testName,
          date: s.collectionTime || s.orderItem?.orderedAt || s.createdAt,
          status: s.status,
          results: (s.results || []).map((r: any) => ({
            name: r.parameter?.name || 'Result',
            value: r.value,
            unit: r.unit,
            referenceRange: r.referenceRange,
            flag: r.flag,
          })),
        })),
        imagingReports: (studies as any[]).map((st) => ({
          id: st.id,
          studyNumber: st.studyNumber,
          testName: st.orderItem?.testName,
          modality: st.modality,
          bodyPart: st.bodyPart,
          date: st.performedTime || st.scheduledTime || st.createdAt,
          status: st.status,
          impression: st.report?.impression || null,
          findings: st.report?.findings || null,
        })),
        medicinesDispensed: (dispensings as any[]).map((d) => ({
          id: d.id,
          date: d.createdAt,
          status: d.status,
          items: (d.items || []).map((i: any) => ({
            // "Paracetamol 500mg" already carries its strength: add it only when the name lacks it
            name:
              i.product?.strength &&
              !String(i.product?.name || '').toLowerCase().includes(String(i.product.strength).toLowerCase())
                ? `${i.product?.name || ''} ${i.product.strength}`.trim()
                : i.product?.name || '',
            quantity: i.quantity,
          })),
        })),
        prescriptions: (prescriptions as any[]).map((rx) => ({
          id: rx.id,
          prescriptionNumber: rx.prescriptionNumber || null,
          encounterId: rx.encounterId,
          date: rx.createdAt,
          status: rx.status,
          doctor: docName(rx.doctor),
          items: (rx.items || []).map((it: any) => ({
            id: it.id,
            medicationName: it.medicationName,
            strength: it.strength || null,
            dosage: it.dosage,
            route: it.route || null,
            frequency: it.frequency,
            duration: it.duration,
            quantity: it.quantity ?? null,
          })),
        })),
        procedures: [
          ...(surgeries as any[]).map((s) => {
            const latestNote = s.schedules?.[0]?.notes?.[0];
            const diagParts = [
              s.diagnosis ? `Request: ${s.diagnosis}` : null,
              latestNote?.preOpDiagnosis ? `Pre-op: ${latestNote.preOpDiagnosis}` : null,
              latestNote?.postOpDiagnosis ? `Post-op: ${latestNote.postOpDiagnosis}` : null,
            ].filter(Boolean);
            return {
              id: s.id,
              kind: 'SURGERY',
              name: s.procedureName,
              date: s.schedules?.[0]?.actualEnd || s.schedules?.[0]?.scheduledStart || s.createdAt,
              status: s.schedules?.[0]?.status || s.status,
              notes: diagParts.length > 0 ? diagParts.join(' · ') : null,
            };
          }),
          ...(procedures as any[]).map((p) => ({
            id: p.id,
            kind: 'PROCEDURE',
            name: p.procedureName,
            date: p.performedAt,
            status: p.status,
            notes: p.outcome || p.notes || null,
          })),
        ].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()),
        dischargeSummaries: (discharges as any[]).map((d) => ({
          id: d.id,
          admissionNumber: d.admission?.admissionNumber,
          admittedOn: d.admission?.admissionDate,
          dischargedOn: d.admission?.actualDischargeDate || d.createdAt,
          finalDiagnosis: d.finalDiagnosis,
          hospitalCourse: d.hospitalCourse,
          dischargeCondition: d.dischargeCondition,
          medications: d.medications,
          followUpPlan: d.followUpPlan,
        })),
        followUps: (followUps as any[]).map((f) => ({
          id: f.id,
          date: f.followUpDate,
          reason: f.reason,
          instructions: f.instructions,
          status: f.status,
          doctor: docName(f.doctor),
        })),
        visible: {
          history: canClinical && has('opd'),
          lab: has('laboratory') && can('laboratory.results.read', 'laboratory.worklist.read', 'opd.consultation.read'),
          imaging: has('radiology') && can('radiology.worklist.read', 'opd.consultation.read'),
          pharmacy: has('pharmacy') && can('pharmacy.dispense', 'opd.consultation.read', 'ipd.medication.read'),
          procedures: (has('ot') || has('ipd')) && canClinical,
          discharge: has('ipd') && canClinical,
          followUps: canClinical,
        },
      },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/patients/:id/active-encounter
// The patient's current care episode: the open admission first, else today's open visit.
// Ward services (diet, blood issue, OT, ambulance) attach to it instead of creating new visits.
router.get('/:id/active-encounter', requirePermission('patients.read'), async (req, res, next) => {
  try {
    const patient = await req.prismaTenant.patient.findFirst({ where: { id: req.params.id }, select: { id: true } });
    if (!patient) throw AppError.notFound('Patient not found');

    const admission = await req.prismaTenant.admission.findFirst({
      where: { patientId: patient.id, status: { in: ['ADMITTED', 'TRANSFERRED', 'DISCHARGE_PLANNED'] } },
      orderBy: { admissionDate: 'desc' },
      select: { id: true, encounterId: true, admissionNumber: true },
    } as any).catch(() => null);
    if (admission?.encounterId) {
      return res.json({
        success: true,
        data: { encounterId: admission.encounterId, admissionId: admission.id, source: 'ADMISSION' },
      });
    }

    const visit = await req.prismaTenant.encounter.findFirst({
      where: { patientId: patient.id, status: { in: ['OPEN', 'IN_PROGRESS'] } },
      orderBy: { startTime: 'desc' },
      select: { id: true, type: true },
    });
    if (visit) {
      return res.json({ success: true, data: { encounterId: visit.id, source: 'VISIT', type: visit.type } });
    }

    throw AppError.notFound(
      'This patient has no current admission or open visit. Admit the patient or start a consultation first.',
      'NO_ACTIVE_ENCOUNTER'
    );
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/patients/:id/timeline
router.get('/:id/timeline', requirePermission('patients.read'), async (req, res, next) => {
  try {
    const patientId = req.params.id;
    const tenantId = req.tenantId!;

    const [patientRow, encounters, appointments, admissions, dispensings, bills] = await Promise.all([
      req.prismaTenant.patient.findFirst({
        where: { id: patientId, tenantId },
        select: { id: true, mrn: true, createdAt: true, registrationSource: true },
      }),
      req.prismaTenant.encounter.findMany({
        where: { patientId, tenantId },
        orderBy: { startTime: 'desc' },
        include: {
          doctor: { include: { user: true } },
          diagnoses: true,
          prescriptions: { include: { items: true } },
          investigations: {
            include: {
              items: {
                include: {
                  labSample: { select: { sampleId: true, status: true } },
                  radiologyStudy: { select: { studyNumber: true, modality: true, status: true } },
                },
              },
            },
          },
          vitals: { orderBy: { recordedAt: 'desc' } },
        },
        take: 30,
      }),
      req.prismaTenant.appointment.findMany({
        where: { patientId, tenantId },
        orderBy: { appointmentDate: 'desc' },
        include: {
          doctor: { include: { user: true } },
          department: true,
        },
        take: 30,
      }),
      req.prismaTenant.admission.findMany({
        where: { patientId, tenantId },
        orderBy: { admissionDate: 'desc' },
        include: {
          bedAllocations: { include: { bed: { include: { ward: true } } } },
          nursingAssessments: { orderBy: { createdAt: 'desc' }, take: 5 },
          doctorRounds: { orderBy: { roundDate: 'desc' }, take: 5 },
          medicationOrders: {
            include: {
              administrations: {
                where: { status: { in: ['GIVEN', 'MISSED', 'WITHHELD'] } },
                orderBy: { actualTime: 'desc' },
                take: 3,
              },
            },
            take: 10,
          },
        },
        take: 15,
      }).catch(() => []),
      req.prismaTenant.pharmacyDispensing.findMany({
        where: { patientId, tenantId },
        orderBy: { createdAt: 'desc' },
        include: { items: { include: { product: { select: { name: true } } } } },
        take: 20,
      }).catch(() => []),
      req.prismaTenant.bill.findMany({
        where: { patientId, tenantId, status: { not: 'CANCELLED' } },
        orderBy: { createdAt: 'desc' },
        include: { payments: true },
        take: 20,
      }).catch(() => []),
    ]);

    const fmtLabel = (raw?: string | null) =>
      String(raw || '')
        .replace(/_/g, ' ')
        .toLowerCase()
        .replace(/\b\w/g, (c) => c.toUpperCase());

    const events: any[] = [];

    if (patientRow) {
      events.push({
        type: 'REGISTRATION',
        id: `reg-${patientRow.id}`,
        date: patientRow.createdAt,
        title: `Patient Registered (${patientRow.mrn})`,
        status: 'ACTIVE',
      });
    }

    const timelinePerms = req.user?.permissions || [];
    const canTimelineLab =
      timelinePerms.includes('*') ||
      timelinePerms.includes('laboratory.results.read') ||
      timelinePerms.includes('opd.consultation.read');
    const canTimelineRad =
      timelinePerms.includes('*') ||
      timelinePerms.includes('radiology.worklist.read') ||
      timelinePerms.includes('opd.consultation.read');

    for (const e of encounters) {
      const docName = e.doctor?.user ? `Dr. ${e.doctor.user.firstName} ${e.doctor.user.lastName}` : 'Clinical Team';
      events.push({
        type: 'ENCOUNTER',
        id: e.id,
        date: e.startTime,
        title: `${fmtLabel(e.type)} Consultation with ${docName}`,
        status: fmtLabel(e.status),
        details: {
          diagnoses: (e.diagnoses || []).map((d: any) => d.description),
          prescriptionsCount: (e.prescriptions || []).length,
          vitals: e.vitals?.[0] || null,
        },
      });
      for (const ord of e.investigations || []) {
        for (const item of ord.items || []) {
          const isRad = item.category === 'RADIOLOGY' || item.radiologyStudy;
          if (isRad && !canTimelineRad) continue;
          if (!isRad && !canTimelineLab) continue;
          events.push({
            type: isRad ? 'RADIOLOGY' : 'LAB',
            id: `inv-${item.id}`,
            date: ord.createdAt || e.startTime,
            title: `${isRad ? 'Radiology' : 'Lab'}: ${item.testName} (${fmtLabel(item.radiologyStudy?.status || item.labSample?.status || item.status)})`,
            status: fmtLabel(item.radiologyStudy?.status || item.labSample?.status || item.status),
          });
        }
      }
      for (const rx of e.prescriptions || []) {
        events.push({
          type: 'PRESCRIPTION',
          id: `rx-${rx.id}`,
          date: rx.createdAt || e.startTime,
          title: `Prescription ${rx.prescriptionNumber || ''} (${(rx.items || []).map((it: any) => it.medicationName).filter(Boolean).join(', ') || 'Medications'})`.trim(),
          status: fmtLabel(rx.status),
        });
      }
    }

    for (const a of appointments) {
      const docName = a.doctor?.user ? `Dr. ${a.doctor.user.firstName} ${a.doctor.user.lastName}` : 'Doctor';
      events.push({
        type: 'APPOINTMENT',
        id: a.id,
        date: a.appointmentDate,
        title: `${fmtLabel(a.type)} Appointment with ${docName}${a.department?.name ? ` (${a.department.name})` : ''}`,
        status: fmtLabel(a.status),
        details: { reason: a.reason, type: a.type },
      });
    }

    for (const adm of admissions) {
      const bed = adm.bedAllocations?.[0]?.bed;
      events.push({
        type: 'ADMISSION',
        id: `adm-${adm.id}`,
        date: adm.admissionDate,
        title: `IPD Admission ${adm.admissionNumber}${bed ? ` — ${bed.bedNumber} (${bed.ward?.name || 'Ward'})` : ''}`,
        status: fmtLabel(adm.status),
      });
      if (adm.actualDischargeDate) {
        events.push({
          type: 'DISCHARGE',
          id: `dis-${adm.id}`,
          date: adm.actualDischargeDate,
          title: `Discharged from Inpatient Care (${adm.admissionNumber})`,
          status: 'Discharged',
        });
      }
      for (const na of adm.nursingAssessments || []) {
        const vs = (na.vitalSigns || {}) as any;
        events.push({
          type: 'VITALS',
          id: `na-${na.id}`,
          date: na.createdAt,
          title: `Nursing Assessment${na.news2Score != null ? ` — NEWS2 ${na.news2Score} (${fmtLabel(na.news2Risk || 'LOW')})` : ''}`,
          status: fmtLabel(na.news2Risk || 'Recorded'),
          details: {
            vitals: {
              bpSystolic: vs.bpSystolic,
              bpDiastolic: vs.bpDiastolic,
              pulse: vs.heartRate ?? vs.pulse,
              temperature: vs.temperature,
              spo2: vs.spo2,
              respiratoryRate: vs.respRate ?? vs.respiratoryRate,
              news2Score: na.news2Score,
              news2Risk: na.news2Risk,
            },
          },
        });
      }
      for (const r of adm.doctorRounds || []) {
        events.push({
          type: 'ROUND',
          id: `rnd-${r.id}`,
          date: r.roundDate || r.createdAt,
          title: `Doctor Round: ${r.clinicalNotes ? String(r.clinicalNotes).slice(0, 80) : 'Progress review'}`,
          status: 'Completed',
        });
      }
      for (const mo of adm.medicationOrders || []) {
        for (const ad of mo.administrations || []) {
          events.push({
            type: 'MAR',
            id: `mar-${ad.id}`,
            date: ad.actualTime || ad.scheduledTime,
            title: `MAR ${fmtLabel(ad.status)}: ${mo.medicationName} (${mo.dose})`,
            status: fmtLabel(ad.status),
          });
        }
      }
    }

    for (const d of dispensings) {
      events.push({
        type: 'PHARMACY',
        id: `disp-${d.id}`,
        date: d.createdAt,
        title: `Pharmacy Dispensed: ${(d.items || []).map((it: any) => `${it.product?.name || 'Item'} x${it.quantity}`).join(', ') || 'Medications'}`,
        status: fmtLabel(d.status),
      });
    }

    for (const b of bills) {
      events.push({
        type: 'BILLING',
        id: `bill-${b.id}`,
        date: b.billDate || b.createdAt,
        title: `${fmtLabel(b.billType)} Invoice ${b.billNumber} — Rs. ${Number(b.grossTotal || 0).toFixed(2)}`,
        status: fmtLabel(b.status),
      });
      for (const p of b.payments || []) {
        events.push({
          type: 'PAYMENT',
          id: `pay-${p.id}`,
          date: p.paymentDate || p.createdAt,
          title: `Payment Receipt ${p.receiptNumber || ''} — Rs. ${Number(p.amount || 0).toFixed(2)} (${fmtLabel(p.paymentMode)})`.trim(),
          status: 'Paid',
        });
      }
    }

    events.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

    res.json({
      success: true,
      data: events,
    });
  } catch (error) {
    next(error);
  }
});

// Confirm NKDA
router.post('/:id/nkda', requirePermission('patients.update'), async (req, res, next) => {
  try {
    const patient = await req.prismaTenant.$transaction(async (tx: any) => {
      const activeAllergies = await tx.patientAllergy.count({
        where: { patientId: req.params.id, status: 'ACTIVE' },
      });
      if (activeAllergies > 0) {
        throw AppError.badRequest(
          'Cannot confirm NKDA while patient has active recorded allergies. Deactivate existing allergies first.',
          'ACTIVE_ALLERGIES_EXIST'
        );
      }

      const updated = await tx.patient.update({
        where: { id: req.params.id },
        data: { allergyStatus: 'NKDA_CONFIRMED' },
      });

      await tx.patientAlert.create({
        data: {
          patientId: req.params.id,
          alertType: 'CLINICAL',
          description: 'Clinician confirmed No Known Drug Allergies (NKDA).',
          severity: 'LOW',
          recordedById: req.user!.userId,
        },
      });

      return updated;
    });

    res.json({ success: true, data: patient });
  } catch (error) {
    next(error);
  }
});

export default router;
