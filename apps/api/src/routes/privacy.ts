import { Router } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { prisma } from '@enterprise-hms/database';
import { authenticateToken, requireAnyPermission } from '../middleware/auth';
import { AppError } from '../utils/errors';
import {
  calculateAgeFromDob,
  maskAadhaar,
  sanitizeText,
  personNameSchema,
  emailSchema,
  indianMobileSchema,
  pinCodeSchema,
  formatBloodGroup,
} from '@enterprise-hms/types';
import { ensureDefaultRetentionPolicies, runRetentionSweep } from '../services/retentionService';
import { entitlementService } from '../services/entitlementService';
import { getDpdpWebhookStatus, saveDpdpWebhookConfig, sendDpdpWebhookTestPing } from '../services/notificationDeliveryService';

const router = Router();
router.use(authenticateToken);

const DEFAULT_DATA_CATEGORIES = [
  'Patient identity & demographics (name, DOB, gender, mobile, address)',
  'Clinical records (vitals, diagnoses, allergies, prescriptions, lab & radiology reports)',
  'Emergency contact & guardian details (for minors or incapacitated Data Principals)',
  'Billing, payment & insurance claim records',
];

const DEFAULT_PURPOSES = [
  {
    code: 'HEALTHCARE_DELIVERY',
    name: 'Clinical Care & Treatment',
    description:
      'Providing outpatient, inpatient, emergency, diagnostic, and pharmacy care. When a doctor dictates a prescription, the text (never the audio) is processed by an AI service (Anthropic) only to draft it for the doctor to review.',
    legalBasis: 'MEDICAL_EMERGENCY',
    isMandatoryForCare: true,
  },
  {
    code: 'BILLING_INSURANCE',
    name: 'Billing & Statutory Accounting',
    description: 'Generating invoices, receipts, GST records, and insurance claims.',
    legalBasis: 'LEGAL_OBLIGATION',
    isMandatoryForCare: true,
  },
  {
    code: 'TELEMEDICINE',
    name: 'Teleconsultation',
    description: 'Conducting remote video consultations with your explicit consent.',
    legalBasis: 'CONSENT',
    isMandatoryForCare: false,
  },
  {
    code: 'PATIENT_FEEDBACK',
    name: 'Quality Feedback & Service Improvement',
    description: 'Collecting optional post-visit satisfaction ratings (never required for care).',
    legalBasis: 'CONSENT',
    isMandatoryForCare: false,
  },
];

async function getConfiguredRequestSlaDays(tenantId: string): Promise<number> {
  const setting = await prisma.systemSetting.findUnique({
    where: { tenantId_key: { tenantId, key: 'dpdp.request_sla_days' } },
  });
  const parsed = Number(setting?.value);
  return Number.isFinite(parsed) && parsed >= 1 && parsed <= 365 ? parsed : 90;
}

// ==========================================
// 1. PRIVACY NOTICE & PROCESSING PURPOSES
// ==========================================

router.get('/notice', async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    let notice = await req.prismaTenant.privacyNotice.findFirst({
      where: { isActive: true, archivedAt: null },
      orderBy: { publishedAt: 'desc' },
    });

    if (!notice) {
      const hospital = await req.prismaTenant.hospital.findFirst({
        where: { tenantId },
        select: { id: true, name: true, email: true, phone: true },
      });
      notice = await req.prismaTenant.privacyNotice.create({
        data: {
          hospitalId: hospital?.id || null,
          version: '1.0',
          title: `${hospital?.name || 'Hospital'} Patient Privacy Notice (DPDP Act 2023)`,
          summary:
            'We collect and process only the personal and clinical data required to deliver safe medical care, fulfill statutory obligations, and support optional services you explicitly consent to.',
          dataCategories: DEFAULT_DATA_CATEGORIES,
          purposes: DEFAULT_PURPOSES,
          sharingRecipients: [
            'Treating clinicians, nursing, diagnostic & pharmacy staff',
            'Atriowings (Data Processor hosting the HMS)',
            'Authorized insurers / TPAs (only when you opt for insurance billing)',
          ],
          privacyOfficerName: 'Hospital Privacy Officer',
          privacyOfficerEmail: hospital?.email || 'privacy@hospital.org',
          grievanceOfficerName: 'Grievance Redressal Officer',
          grievanceOfficerEmail: hospital?.email || 'grievance@hospital.org',
          grievanceOfficerPhone: hospital?.phone || null,
          isActive: true,
          createdById: req.user?.userId || null,
        },
      });
    }

    let purposes = await req.prismaTenant.dataProcessingPurpose.findMany({
      where: { isActive: true },
      orderBy: { createdAt: 'asc' },
    });
    if (purposes.length === 0) {
      for (const p of DEFAULT_PURPOSES) {
        await req.prismaTenant.dataProcessingPurpose.upsert({
          where: { tenantId_code: { tenantId, code: p.code } },
          update: {},
          create: { ...p, tenantId },
        });
      }
      purposes = await req.prismaTenant.dataProcessingPurpose.findMany({
        where: { isActive: true },
        orderBy: { createdAt: 'asc' },
      });
    }

    res.json({ success: true, data: { notice, purposes } });
  } catch (err) {
    next(err);
  }
});

router.get(
  '/notices',
  requireAnyPermission(['privacy.notice.manage', 'settings.update']),
  async (req, res, next) => {
    try {
      const notices = await req.prismaTenant.privacyNotice.findMany({
        orderBy: { publishedAt: 'desc' },
      });
      res.json({ success: true, data: notices });
    } catch (err) {
      next(err);
    }
  }
);

const PublishNoticeSchema = z.object({
  version: z.string().trim().min(1),
  title: z.string().trim().min(3),
  summary: z.string().trim().min(10),
  dataCategories: z.array(z.string().trim().min(1)).min(1),
  purposes: z.array(z.any()).min(1),
  sharingRecipients: z.array(z.string().trim().min(1)).min(1),
  privacyOfficerName: personNameSchema('Privacy officer name'),
  privacyOfficerEmail: emailSchema('Privacy officer email'),
  grievanceOfficerName: personNameSchema('Grievance officer name'),
  grievanceOfficerEmail: emailSchema('Grievance officer email'),
  grievanceOfficerPhone: z.string().optional(),
});

router.put(
  '/notice',
  requireAnyPermission(['privacy.notice.manage', 'settings.update']),
  async (req, res, next) => {
    try {
      const input = PublishNoticeSchema.parse(req.body);
      const existingVersion = await req.prismaTenant.privacyNotice.findFirst({
        where: { version: input.version },
      });
      if (existingVersion) {
        throw AppError.conflict(
          `Privacy notice version "${input.version}" already exists. Publish a new version number to preserve version history.`
        );
      }

      const created = await prisma.$transaction(async (tx) => {
        await tx.privacyNotice.updateMany({
          where: { tenantId: req.tenantId!, isActive: true },
          data: { isActive: false },
        });
        const notice = await tx.privacyNotice.create({
          data: {
            tenantId: req.tenantId!,
            hospitalId: req.hospitalId || null,
            ...input,
            isActive: true,
            publishedAt: new Date(),
            createdById: req.user?.userId || null,
          },
        });
        await tx.auditLog.create({
          data: {
            tenantId: req.tenantId!,
            userId: req.user?.userId,
            action: 'PRIVACY_NOTICE_PUBLISHED',
            entity: 'PrivacyNotice',
            entityId: notice.id,
            after: { version: notice.version, title: notice.title },
          },
        });
        return notice;
      });

      res.json({ success: true, data: created });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/notices/:id/archive',
  requireAnyPermission(['privacy.notice.manage', 'settings.update']),
  async (req, res, next) => {
    try {
      const notice = await req.prismaTenant.privacyNotice.findFirst({
        where: { id: req.params.id },
      });
      if (!notice) throw AppError.notFound('Privacy notice not found');

      const updated = await req.prismaTenant.privacyNotice.update({
        where: { id: notice.id },
        data: {
          isActive: false,
          archivedAt: new Date(),
          archivedById: req.user?.userId || null,
        },
      });

      await req.prismaTenant.auditLog.create({
        data: {
          userId: req.user?.userId,
          action: 'PRIVACY_NOTICE_ARCHIVED',
          entity: 'PrivacyNotice',
          entityId: updated.id,
          after: { version: updated.version, archivedAt: updated.archivedAt },
        },
      });

      res.json({ success: true, data: updated });
    } catch (err) {
      next(err);
    }
  }
);

// ==========================================
// 2. CONSENT MANAGEMENT & GUARDIAN VERIFICATION (SEC 6 & 9)
// ==========================================

const RecordConsentSchema = z.object({
  patientId: z.string().min(1),
  purposeCode: z.string().trim().min(1),
  consentType: z.string().trim().optional(),
  noticeVersion: z.string().trim().min(1),
  legalBasis: z.enum(['CONSENT', 'MEDICAL_EMERGENCY', 'LEGAL_OBLIGATION', 'LEGITIMATE_USE']).default('CONSENT'),
  collectionMethod: z.enum(['PORTAL', 'RECEPTION', 'GUARDIAN_VERIFIED']).default('RECEPTION'),
  guardianName: z.string().optional(),
  guardianRelation: z.string().optional(),
  guardianIdType: z.string().optional(),
  guardianIdLast4: z.string().regex(/^\d{4}$/).optional(),
  guardianVerificationMethod: z.enum(['IN_PERSON_ID', 'OTP_VERIFIED', 'LEGAL_ORDER']).optional(),
  guardianEvidenceRef: z.string().optional(),
  notes: z.string().optional(),
});

router.post(
  '/consents',
  requireAnyPermission(['privacy.consent.manage', 'patients.update']),
  async (req, res, next) => {
    try {
      const input = RecordConsentSchema.parse(req.body);
      const patient = await req.prismaTenant.patient.findFirst({
        where: { id: input.patientId },
        select: { id: true, dateOfBirth: true },
      });
      if (!patient) throw AppError.notFound('Patient not found');

      // Prevent silent replacement of an existing active consent for the same purpose
      const existingActive = await req.prismaTenant.patientConsent.findFirst({
        where: {
          patientId: patient.id,
          purposeCode: input.purposeCode,
          status: 'GRANTED',
        },
      });
      if (existingActive) {
        throw AppError.conflict(
          `Active consent already exists for purpose "${input.purposeCode}". Withdraw the existing consent before recording a new one.`
        );
      }

      const age = calculateAgeFromDob(patient.dateOfBirth);
      const isMinor = age !== null && age < 18;
      let guardianVerified = false;
      let guardianVerificationStatus = 'NOT_REQUIRED';
      let guardianVerifiedAt: Date | null = null;
      let guardianVerifiedById: string | null = null;

      if (isMinor && input.legalBasis === 'CONSENT') {
        if (!input.guardianName?.trim() || !input.guardianRelation?.trim()) {
          throw AppError.badRequest(
            'Guardian name and relationship are required for minors under 18.',
            'GUARDIAN_CONSENT_REQUIRED'
          );
        }
        // Never trust client-submitted guardianVerified=true; require staff verification evidence
        const hasVerificationEvidence = Boolean(
          input.guardianVerificationMethod &&
            input.guardianIdType?.trim() &&
            input.guardianIdLast4 &&
            input.guardianEvidenceRef?.trim()
        );
        if (!hasVerificationEvidence) {
          throw AppError.badRequest(
            'Guardian verification evidence (guardianVerificationMethod, guardianIdType, guardianIdLast4, guardianEvidenceRef) is required for minor consent.',
            'GUARDIAN_CONSENT_REQUIRED'
          );
        }
        guardianVerified = true;
        guardianVerificationStatus = 'VERIFIED';
        guardianVerifiedAt = new Date();
        guardianVerifiedById = req.user?.userId || null;
      }

      const consent = await req.prismaTenant.patientConsent.create({
        data: {
          patientId: patient.id,
          consentType: input.consentType || input.purposeCode,
          purposeCode: input.purposeCode,
          noticeVersion: input.noticeVersion,
          legalBasis: input.legalBasis,
          collectionMethod: input.collectionMethod,
          collectedById: req.user?.userId || null,
          collectedByName: req.user?.email || null,
          status: 'GRANTED',
          guardianVerified,
          guardianName: input.guardianName ? sanitizeText(input.guardianName) : null,
          guardianRelation: input.guardianRelation ? sanitizeText(input.guardianRelation) : null,
          guardianIdType: input.guardianIdType ? sanitizeText(input.guardianIdType) : null,
          guardianIdLast4: input.guardianIdLast4 || null,
          guardianVerificationMethod: input.guardianVerificationMethod || null,
          guardianVerificationStatus,
          guardianVerifiedAt,
          guardianVerifiedById,
          guardianEvidenceRef: input.guardianEvidenceRef ? sanitizeText(input.guardianEvidenceRef) : null,
          notes: input.notes ? sanitizeText(input.notes) : null,
        },
      });

      await req.prismaTenant.auditLog.create({
        data: {
          userId: req.user?.userId,
          action: 'DPDP_CONSENT_GRANTED',
          entity: 'PatientConsent',
          entityId: consent.id,
          after: {
            patientId: patient.id,
            purposeCode: input.purposeCode,
            noticeVersion: input.noticeVersion,
            legalBasis: input.legalBasis,
            guardianVerificationStatus,
          },
        },
      });

      res.status(201).json({ success: true, data: consent });
    } catch (err) {
      next(err);
    }
  }
);

const VerifyGuardianSchema = z.object({
  guardianName: personNameSchema('Guardian name'),
  guardianRelation: z.string().trim().min(2),
  guardianIdType: z.string().trim().min(2),
  guardianIdLast4: z.string().regex(/^\d{4}$/, 'Last 4 digits of guardian ID required'),
  guardianVerificationMethod: z.enum(['IN_PERSON_ID', 'OTP_VERIFIED', 'LEGAL_ORDER']),
  guardianEvidenceRef: z.string().trim().min(3),
  status: z.enum(['VERIFIED', 'REJECTED']).default('VERIFIED'),
});

router.post(
  '/consents/:id/verify-guardian',
  requireAnyPermission(['privacy.consent.manage', 'patients.update']),
  async (req, res, next) => {
    try {
      const input = VerifyGuardianSchema.parse(req.body);
      const existing = await req.prismaTenant.patientConsent.findFirst({
        where: { id: req.params.id },
      });
      if (!existing) throw AppError.notFound('Consent record not found');

      const now = new Date();
      const updated = await req.prismaTenant.patientConsent.update({
        where: { id: existing.id },
        data: {
          guardianVerified: input.status === 'VERIFIED',
          guardianName: sanitizeText(input.guardianName),
          guardianRelation: sanitizeText(input.guardianRelation),
          guardianIdType: sanitizeText(input.guardianIdType),
          guardianIdLast4: input.guardianIdLast4,
          guardianVerificationMethod: input.guardianVerificationMethod,
          guardianVerificationStatus: input.status,
          guardianVerifiedAt: existing.guardianVerifiedAt || now,
          reverifiedAt: existing.guardianVerifiedAt ? now : null,
          guardianVerifiedById: req.user?.userId || null,
          guardianEvidenceRef: sanitizeText(input.guardianEvidenceRef),
        },
      });

      await req.prismaTenant.auditLog.create({
        data: {
          userId: req.user?.userId,
          action: 'DPDP_GUARDIAN_VERIFICATION_RECORDED',
          entity: 'PatientConsent',
          entityId: updated.id,
          after: {
            status: input.status,
            method: input.guardianVerificationMethod,
            verifiedById: req.user?.userId,
          },
        },
      });

      res.json({ success: true, data: updated });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/consents/:id/withdraw',
  requireAnyPermission(['privacy.consent.manage', 'patients.update']),
  async (req, res, next) => {
    try {
      const existing = await req.prismaTenant.patientConsent.findFirst({
        where: { id: req.params.id },
      });
      if (!existing) throw AppError.notFound('Consent record not found');

      if (existing.status === 'REVOKED') {
        throw AppError.badRequest('Consent has already been withdrawn.');
      }

      const reason = sanitizeText(req.body?.reason || 'Withdrawn by Data Principal');
      const updated = await req.prismaTenant.patientConsent.update({
        where: { id: existing.id },
        data: {
          status: 'REVOKED',
          withdrawnAt: new Date(),
          withdrawalReason: reason,
        },
      });

      await req.prismaTenant.auditLog.create({
        data: {
          userId: req.user?.userId,
          action: 'DPDP_CONSENT_WITHDRAWN',
          entity: 'PatientConsent',
          entityId: updated.id,
          after: { patientId: existing.patientId, purposeCode: existing.purposeCode, reason },
        },
      });

      res.json({ success: true, data: updated });
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  '/patients/:patientId/consents',
  requireAnyPermission(['privacy.consent.manage', 'patients.read']),
  async (req, res, next) => {
    try {
      const consents = await req.prismaTenant.patientConsent.findMany({
        where: { patientId: req.params.patientId },
        orderBy: { createdAt: 'desc' },
      });
      res.json({ success: true, data: consents });
    } catch (err) {
      next(err);
    }
  }
);

// ==========================================
// 3. COMPREHENSIVE PATIENT DATA EXPORT (SEC 11)
// ==========================================

async function buildComprehensivePatientExport(tenantId: string, patientId: string) {
  const patient: any = await prisma.patient.findFirst({
    where: { id: patientId, tenantId },
    include: {
      identifiers: true,
      emergencyContacts: true,
      allergies: true,
      alerts: true,
      appointments: true,
      encounters: {
        include: {
          notes: true,
          vitals: true,
          diagnoses: true,
          examinations: true,
        },
      },
      prescriptions: {
        include: { items: true },
      },
      investigationOrders: {
        include: { items: true },
      },
      labSamples: true,
      criticalResults: true,
      radiologyStudies: true,
      admissions: true,
      certificates: true,
      documents: {
        select: {
          id: true,
          title: true,
          documentType: true,
          mimeType: true,
          uploadedAt: true,
          deletedAt: true,
        },
      },
      dispensings: true,
      bills: true,
      payments: true,
      patientInsurances: true,
      telemedicineSessions: {
        select: {
          id: true,
          startedAt: true,
          endedAt: true,
          status: true,
          consentGiven: true,
          createdAt: true,
        },
      },
      feedbacks: true,
      consents: true,
    },
  });
  if (!patient) return null;

  const privacyRequests = await prisma.dataPrincipalRequest.findMany({
    where: { tenantId, patientId },
    select: {
      requestNumber: true,
      requestType: true,
      status: true,
      createdAt: true,
      resolvedAt: true,
    },
  });

  const enabledModules = await entitlementService.getTenantModules(tenantId);
  const hasLab = enabledModules.includes('laboratory');
  const hasRad = enabledModules.includes('radiology');

  const filteredInvestigationOrders = (patient.investigationOrders || []).map((order: any) => ({
    ...order,
    items: (order.items || []).filter((item: any) => {
      if (item.category === 'RADIOLOGY' && !hasRad) return false;
      if (item.category === 'LABORATORY' && !hasLab) return false;
      return true;
    }),
  }));

  const payload = {
    exportedAt: new Date().toISOString(),
    personalInformation: {
      mrn: patient.mrn,
      firstName: patient.firstName,
      middleName: patient.middleName,
      lastName: patient.lastName,
      dateOfBirth: patient.dateOfBirth,
      gender: patient.gender,
      bloodGroup: formatBloodGroup(patient.bloodGroup) || patient.bloodGroup,
      maritalStatus: patient.maritalStatus,
      mobile: patient.mobile,
      alternatePhone: patient.alternatePhone,
      email: patient.email,
      address: patient.address,
      city: patient.city,
      state: patient.state,
      country: patient.country,
      postalCode: patient.postalCode,
      preferredLanguage: patient.preferredLanguage,
      abhaNumber: patient.abhaNumber,
      abhaAddress: patient.abhaAddress,
      aadhaarMasked: patient.aadhaarNumber ? maskAadhaar(patient.aadhaarNumber) : null,
      insuranceProvider: patient.insuranceProvider,
      insurancePolicyNumber: patient.insurancePolicyNumber,
      guardianName: patient.guardianName,
      guardianRelation: patient.guardianRelation,
      guardianMobile: patient.guardianMobile,
    },
    identifiers: patient.identifiers,
    emergencyContacts: patient.emergencyContacts,
    allergies: patient.allergies,
    alerts: patient.alerts,
    appointments: patient.appointments,
    encounters: patient.encounters,
    prescriptions: patient.prescriptions,
    investigationOrders: filteredInvestigationOrders,
    labSamples: hasLab ? patient.labSamples : [],
    criticalResults: hasLab ? patient.criticalResults : [],
    radiologyStudies: hasRad ? patient.radiologyStudies : [],
    admissions: patient.admissions,
    certificates: patient.certificates,
    documents: patient.documents,
    dispensings: patient.dispensings,
    bills: patient.bills,
    payments: patient.payments,
    patientInsurances: patient.patientInsurances,
    telemedicineSessions: patient.telemedicineSessions,
    feedbacks: patient.feedbacks,
    consents: patient.consents,
    privacyRequests,
  };

  return payload;
}

router.get(
  '/patients/:patientId/export',
  requireAnyPermission(['privacy.export', 'patients.read']),
  async (req, res, next) => {
    try {
      const payload = await buildComprehensivePatientExport(req.tenantId!, req.params.patientId);
      if (!payload) throw AppError.notFound('Patient not found');

      await req.prismaTenant.auditLog.create({
        data: {
          userId: req.user?.userId,
          action: 'DATA_PRINCIPAL_ACCESS_EXPORT',
          entity: 'Patient',
          entityId: req.params.patientId,
          after: { categoriesCount: Object.keys(payload).length },
        },
      });

      res.json({ success: true, data: payload });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/patients/:patientId/exports',
  requireAnyPermission(['privacy.export', 'patients.read']),
  async (req, res, next) => {
    try {
      const payload = await buildComprehensivePatientExport(req.tenantId!, req.params.patientId);
      if (!payload) throw AppError.notFound('Patient not found');

      const rawToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
      const categoriesIncluded = Object.keys(payload).filter((k) => k !== 'exportedAt');

      const job = await req.prismaTenant.dataExportJob.create({
        data: {
          hospitalId: req.hospitalId || null,
          patientId: req.params.patientId,
          requestId: typeof req.body?.requestId === 'string' ? req.body.requestId : null,
          requestedById: req.user?.userId || null,
          tokenHash,
          format: 'JSON',
          status: 'GENERATED',
          categoriesIncluded,
          exportPayload: payload as any,
          expiresAt,
        },
      });

      await req.prismaTenant.auditLog.create({
        data: {
          userId: req.user?.userId,
          action: 'DATA_PRINCIPAL_EXPORT_JOB_CREATED',
          entity: 'DataExportJob',
          entityId: job.id,
          after: { patientId: req.params.patientId, expiresAt, categoriesIncluded },
        },
      });

      res.status(201).json({
        success: true,
        data: {
          exportId: job.id,
          downloadToken: rawToken,
          expiresAt: job.expiresAt,
          categoriesIncluded,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  '/exports/:exportId/download',
  requireAnyPermission(['privacy.export', 'patients.read']),
  async (req, res, next) => {
    try {
      const token = String(req.query.token || '').trim();
      if (!token) throw AppError.badRequest('Export download token is required.');

      const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
      const job = await req.prismaTenant.dataExportJob.findFirst({
        where: { id: req.params.exportId, tokenHash },
      });
      if (!job) throw AppError.notFound('Export job not found or invalid token');

      if (job.expiresAt.getTime() < Date.now()) {
        await req.prismaTenant.dataExportJob.update({
          where: { id: job.id },
          data: { status: 'EXPIRED' },
        });
        throw AppError.forbidden('Export download link has expired.', 'EXPORT_LINK_EXPIRED');
      }

      const now = new Date();
      await req.prismaTenant.dataExportJob.update({
        where: { id: job.id },
        data: {
          status: 'DELIVERED',
          accessedAt: job.accessedAt || now,
          deliveredAt: job.deliveredAt || now,
          accessCount: { increment: 1 },
        },
      });

      await req.prismaTenant.auditLog.create({
        data: {
          userId: req.user?.userId,
          action: 'DATA_PRINCIPAL_EXPORT_DELIVERED',
          entity: 'DataExportJob',
          entityId: job.id,
          after: { accessCount: job.accessCount + 1 },
        },
      });

      // Revalidate module entitlements at download time so revoked modules are never exposed from stale export jobs
      const enabledModules = await entitlementService.getTenantModules(req.tenantId!);
      const hasLab = enabledModules.includes('laboratory');
      const hasRad = enabledModules.includes('radiology');
      const rawPayload = (job.exportPayload || {}) as Record<string, any>;
      const sanitizedPayload = {
        ...rawPayload,
        labSamples: hasLab ? rawPayload.labSamples || [] : [],
        criticalResults: hasLab ? rawPayload.criticalResults || [] : [],
        radiologyStudies: hasRad ? rawPayload.radiologyStudies || [] : [],
        investigationOrders: Array.isArray(rawPayload.investigationOrders)
          ? rawPayload.investigationOrders.map((order: any) => ({
              ...order,
              items: (order.items || []).filter((item: any) => {
                if (item.category === 'RADIOLOGY' && !hasRad) return false;
                if (item.category === 'LABORATORY' && !hasLab) return false;
                return true;
              }),
            }))
          : rawPayload.investigationOrders,
      };

      res.json({ success: true, data: sanitizedPayload });
    } catch (err) {
      next(err);
    }
  }
);

// ==========================================
// 4. DATA PRINCIPAL REQUESTS, CORRECTION & ERASURE (SEC 11-14, RULE 14)
// ==========================================

const CreateRequestSchema = z.object({
  patientId: z.string().optional(),
  requestType: z.enum(['ACCESS', 'CORRECTION', 'ERASURE', 'GRIEVANCE', 'WITHDRAWAL', 'NOMINATION']),
  requesterName: personNameSchema('Requester name'),
  requesterContact: z.string().trim().min(3),
  requesterRelation: z.enum(['SELF', 'GUARDIAN', 'AUTHORIZED_REP', 'NOMINEE']).default('SELF'),
  description: z.string().trim().min(5, 'Please describe your request (at least 5 characters)'),
});

router.post('/requests', async (req, res, next) => {
  try {
    const input = CreateRequestSchema.parse(req.body);
    if (input.patientId) {
      const p = await req.prismaTenant.patient.findFirst({ where: { id: input.patientId } });
      if (!p) throw AppError.notFound('Patient not found');
    }

    const slaDays = await getConfiguredRequestSlaDays(req.tenantId!);
    const requestNumber = `DPR-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomInt(1000, 10000)}`;
    const now = new Date();
    const dueAt = new Date(now.getTime() + slaDays * 24 * 60 * 60 * 1000);

    const created = await req.prismaTenant.dataPrincipalRequest.create({
      data: {
        hospitalId: req.hospitalId || null,
        patientId: input.patientId || null,
        requestNumber,
        requestType: input.requestType,
        requesterName: input.requesterName,
        requesterContact: sanitizeText(input.requesterContact),
        requesterRelation: input.requesterRelation,
        identityVerified: false,
        description: sanitizeText(input.description),
        status: 'SUBMITTED',
        slaDays,
        dueAt,
        statusHistory: [{ status: 'SUBMITTED', at: now.toISOString(), byId: req.user?.userId || null }],
      },
    });

    await req.prismaTenant.auditLog.create({
      data: {
        userId: req.user?.userId,
        action: 'DATA_PRINCIPAL_REQUEST_SUBMITTED',
        entity: 'DataPrincipalRequest',
        entityId: created.id,
        after: { requestNumber, requestType: input.requestType, slaDays, dueAt },
      },
    });

    res.status(201).json({ success: true, data: created });
  } catch (err) {
    next(err);
  }
});

router.get(
  '/requests',
  requireAnyPermission(['privacy.requests.read', 'settings.update']),
  async (req, res, next) => {
    try {
      const status = req.query.status as string | undefined;
      const requests = await req.prismaTenant.dataPrincipalRequest.findMany({
        where: status ? { status } : {},
        orderBy: { createdAt: 'desc' },
      });
      res.json({ success: true, data: requests });
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  '/requests/:id',
  requireAnyPermission(['privacy.requests.read', 'settings.update']),
  async (req, res, next) => {
    try {
      const dpr = await req.prismaTenant.dataPrincipalRequest.findFirst({
        where: { id: req.params.id },
      });
      if (!dpr) throw AppError.notFound('Data Principal request not found');
      res.json({ success: true, data: dpr });
    } catch (err) {
      next(err);
    }
  }
);

const VerifyIdentitySchema = z.object({
  method: z.enum(['IN_PERSON_ID', 'OTP_VERIFIED', 'AUTHORIZED_DOCUMENT']),
  evidenceRef: z.string().trim().min(3),
});

router.post(
  '/requests/:id/verify-identity',
  requireAnyPermission(['privacy.requests.resolve', 'settings.update']),
  async (req, res, next) => {
    try {
      const input = VerifyIdentitySchema.parse(req.body);
      const dpr = await req.prismaTenant.dataPrincipalRequest.findFirst({
        where: { id: req.params.id },
      });
      if (!dpr) throw AppError.notFound('Data Principal request not found');

      const now = new Date();
      const history = Array.isArray(dpr.statusHistory) ? [...(dpr.statusHistory as any[])] : [];
      history.push({
        status: 'IN_REVIEW',
        event: 'IDENTITY_VERIFIED',
        at: now.toISOString(),
        byId: req.user?.userId || null,
        method: input.method,
      });

      const updated = await req.prismaTenant.dataPrincipalRequest.update({
        where: { id: dpr.id },
        data: {
          identityVerified: true,
          identityVerificationMethod: input.method,
          identityVerifiedById: req.user?.userId || null,
          identityVerifiedAt: now,
          identityEvidenceRef: sanitizeText(input.evidenceRef),
          status: dpr.status === 'SUBMITTED' ? 'IN_REVIEW' : dpr.status,
          statusHistory: history,
        },
      });

      await req.prismaTenant.auditLog.create({
        data: {
          userId: req.user?.userId,
          action: 'DATA_PRINCIPAL_IDENTITY_VERIFIED',
          entity: 'DataPrincipalRequest',
          entityId: dpr.id,
          after: { method: input.method },
        },
      });

      res.json({ success: true, data: updated });
    } catch (err) {
      next(err);
    }
  }
);

router.put(
  '/requests/:id/assign',
  requireAnyPermission(['privacy.requests.resolve', 'settings.update']),
  async (req, res, next) => {
    try {
      const assignedToId = String(req.body?.assignedToId || '').trim();
      if (!assignedToId) throw AppError.badRequest('assignedToId is required');

      const dpr = await req.prismaTenant.dataPrincipalRequest.findFirst({
        where: { id: req.params.id },
      });
      if (!dpr) throw AppError.notFound('Data Principal request not found');

      const updated = await req.prismaTenant.dataPrincipalRequest.update({
        where: { id: dpr.id },
        data: { assignedToId, status: dpr.status === 'SUBMITTED' ? 'IN_REVIEW' : dpr.status },
      });
      res.json({ success: true, data: updated });
    } catch (err) {
      next(err);
    }
  }
);

const ResolveRequestSchema = z.object({
  identityVerified: z.boolean().optional(),
  action: z.enum(['CORRECTION', 'ERASURE', 'COMPLETE', 'ESCALATE', 'REJECT']),
  resolutionNotes: z.string().trim().min(5),
  correctionFields: z
    .object({
      firstName: personNameSchema('First name').optional(),
      middleName: z.string().trim().max(80).optional(),
      lastName: personNameSchema('Last name').optional(),
      mobile: indianMobileSchema('Mobile').optional(),
      alternatePhone: indianMobileSchema('Alternate phone').optional(),
      email: emailSchema('Email').optional(),
      address: z.string().trim().max(250).optional(),
      city: z.string().trim().max(80).optional(),
      state: z.string().trim().max(80).optional(),
      country: z.string().trim().max(80).optional(),
      postalCode: pinCodeSchema('Postal code').optional(),
      gender: z.enum(['MALE', 'FEMALE', 'OTHER']).optional(),
      bloodGroup: z.string().trim().max(20).optional(),
      maritalStatus: z.string().trim().max(30).optional(),
      preferredLanguage: z.string().trim().max(40).optional(),
    })
    .optional(),
});

router.put(
  '/requests/:id/resolve',
  requireAnyPermission([
    'privacy.requests.resolve',
    'privacy.correction.approve',
    'privacy.erasure.approve',
    'settings.update',
  ]),
  async (req, res, next) => {
    try {
      const input = ResolveRequestSchema.parse(req.body);
      const dpr = await req.prismaTenant.dataPrincipalRequest.findFirst({
        where: { id: req.params.id },
      });
      if (!dpr) throw AppError.notFound('Data Principal request not found');

      const isVerified = Boolean(dpr.identityVerified || input.identityVerified);
      if (!isVerified && input.action !== 'ESCALATE' && input.action !== 'REJECT') {
        throw AppError.badRequest(
          'Data Principal identity must be verified before fulfilling access, correction, or erasure requests.'
        );
      }

      let nextStatus = 'COMPLETED';
      let retentionHoldReason: string | null = null;
      let resultSummary: Record<string, unknown> = { action: input.action };

      if (input.action === 'CORRECTION') {
        if (!dpr.patientId || !input.correctionFields || Object.keys(input.correctionFields).length === 0) {
          throw AppError.badRequest('Patient association and at least one correction field are required.');
        }
        const diff = await prisma.$transaction(async (tx) => {
          const existingPatient = await tx.patient.findFirst({
            where: { id: dpr.patientId!, tenantId: req.tenantId! },
          });
          if (!existingPatient) throw AppError.notFound('Linked patient not found');

          const updateData: Record<string, unknown> = {};
          const changedFields: Record<string, { before: unknown; after: unknown }> = {};
          for (const [k, v] of Object.entries(input.correctionFields!)) {
            if (v !== undefined) {
              const sanitized = typeof v === 'string' && k !== 'email' ? sanitizeText(v) : v;
              updateData[k] = sanitized;
              changedFields[k] = {
                before: (existingPatient as any)[k] ?? null,
                after: sanitized,
              };
            }
          }

          await tx.patient.update({
            where: { id: existingPatient.id },
            data: updateData,
          });
          return changedFields;
        });
        resultSummary = { action: 'CORRECTION', updatedFields: Object.keys(diff), diff };
      } else if (input.action === 'ERASURE') {
        if (!dpr.patientId) {
          throw AppError.badRequest('Patient association is required for erasure evaluation.');
        }

        const erasureResult = await prisma.$transaction(async (tx) => {
          const policies = await tx.dataRetentionPolicy.findMany({
            where: { tenantId: req.tenantId!, isActive: true },
          });
          const clinicalPolicy = policies.find((p) => p.category === 'CLINICAL_RECORDS');
          const billingPolicy = policies.find((p) => p.category === 'BILLING_PAYMENTS' || p.category === 'BILLING_ACCOUNTING');
          const demoPolicy = policies.find((p) => p.category === 'PATIENT_DEMOGRAPHICS');

          const [encounterCount, billCount, admissionCount] = await Promise.all([
            tx.encounter.count({ where: { tenantId: req.tenantId!, patientId: dpr.patientId! } }),
            tx.bill.count({ where: { tenantId: req.tenantId!, patientId: dpr.patientId! } }),
            tx.admission.count({ where: { tenantId: req.tenantId!, patientId: dpr.patientId! } }),
          ]);

          // Always withdraw optional non-statutory consents
          const revokedConsents = await tx.patientConsent.updateMany({
            where: {
              tenantId: req.tenantId!,
              patientId: dpr.patientId!,
              legalBasis: 'CONSENT',
              status: 'GRANTED',
            },
            data: {
              status: 'REVOKED',
              withdrawnAt: new Date(),
              withdrawalReason: 'Revoked pursuant to Data Principal erasure request',
            },
          });

          const hasClinicalHold =
            Boolean(clinicalPolicy?.legalHold) ||
            Boolean(billingPolicy?.legalHold) ||
            Boolean(demoPolicy?.legalHold) ||
            encounterCount > 0 ||
            billCount > 0 ||
            admissionCount > 0;

          if (hasClinicalHold) {
            // Selective erasure: clear optional non-statutory identifiers while retaining core medical/billing records
            await tx.patient.update({
              where: { id: dpr.patientId! },
              data: {
                email: null,
                alternatePhone: null,
                aadhaarNumber: null,
                photoUrl: null,
              },
            });

            return {
              status: revokedConsents.count > 0 ? 'PARTIALLY_COMPLETED' : 'REJECTED_RETENTION',
              holdReason:
                clinicalPolicy?.statutoryReference ||
                'Active clinical/billing records are retained under statutory medical & tax retention obligations (DPDP Sec. 12(3) & 8(7)); optional non-statutory contact fields and consent-based processing were cleared.',
              summary: {
                optionalConsentsRevoked: revokedConsents.count,
                optionalIdentifiersCleared: ['email', 'alternatePhone', 'aadhaarNumber', 'photoUrl'],
                retainedCategories: { encounterCount, billCount, admissionCount },
              },
            };
          }

          // Genuine irreversible anonymisation when no statutory/clinical/billing hold applies
          await tx.emergencyContact.deleteMany({ where: { patientId: dpr.patientId! } });
          await tx.patientIdentifier.deleteMany({ where: { patientId: dpr.patientId! } });
          await tx.patient.update({
            where: { id: dpr.patientId! },
            data: {
              firstName: 'ANONYMIZED',
              middleName: null,
              lastName: 'DATA_PRINCIPAL',
              mobile: '0000000000',
              alternatePhone: null,
              email: null,
              address: null,
              city: null,
              state: null,
              postalCode: null,
              aadhaarNumber: null,
              abhaNumber: null,
              abhaAddress: null,
              photoUrl: null,
              guardianName: null,
              guardianMobile: null,
              status: 'ANONYMIZED',
            },
          });

          return {
            status: 'COMPLETED',
            holdReason: null,
            summary: {
              anonymized: true,
              optionalConsentsRevoked: revokedConsents.count,
            },
          };
        });

        nextStatus = erasureResult.status;
        retentionHoldReason = erasureResult.holdReason;
        resultSummary = erasureResult.summary;
      } else if (input.action === 'ESCALATE') {
        nextStatus = 'ESCALATED';
      } else if (input.action === 'REJECT') {
        nextStatus = 'REJECTED';
      }

      const now = new Date();
      const history = Array.isArray(dpr.statusHistory) ? [...(dpr.statusHistory as any[])] : [];
      history.push({
        status: nextStatus,
        at: now.toISOString(),
        byId: req.user?.userId || null,
        notes: sanitizeText(input.resolutionNotes),
      });

      const updated = await req.prismaTenant.dataPrincipalRequest.update({
        where: { id: dpr.id },
        data: {
          identityVerified: isVerified,
          status: nextStatus,
          retentionHoldReason,
          resolutionNotes: sanitizeText(input.resolutionNotes),
          statusHistory: history,
          resultSummary: resultSummary as any,
          resolvedAt: nextStatus === 'ESCALATED' ? null : now,
          handledById: req.user?.userId || null,
        },
      });

      await req.prismaTenant.auditLog.create({
        data: {
          userId: req.user?.userId,
          action: `DATA_PRINCIPAL_REQUEST_${nextStatus}`,
          entity: 'DataPrincipalRequest',
          entityId: dpr.id,
          after: { requestType: dpr.requestType, status: nextStatus, retentionHoldReason },
        },
      });

      res.json({ success: true, data: updated });
    } catch (err) {
      next(err);
    }
  }
);

// ==========================================
// 5. RETENTION POLICIES, EXECUTION, AUDIT, DPA & INCIDENTS
// ==========================================

router.get(
  '/retention-policies',
  requireAnyPermission(['privacy.retention.manage', 'settings.update']),
  async (req, res, next) => {
    try {
      const policies = await ensureDefaultRetentionPolicies(req.tenantId!);
      res.json({ success: true, data: policies });
    } catch (err) {
      next(err);
    }
  }
);

const UpdateRetentionSchema = z.object({
  category: z.string().min(1),
  purpose: z.string().min(3),
  retentionDays: z.coerce.number().int().min(1).max(36500),
  legalBasis: z.string().min(2),
  statutoryReference: z.string().optional(),
  autoAnonymize: z.boolean().default(false),
  legalHold: z.boolean().default(false),
});

router.put(
  '/retention-policies',
  requireAnyPermission(['privacy.retention.manage', 'settings.update']),
  async (req, res, next) => {
    try {
      const input = UpdateRetentionSchema.parse(req.body);
      const tenantId = req.tenantId!;
      const policy = await req.prismaTenant.dataRetentionPolicy.upsert({
        where: { tenantId_category: { tenantId, category: input.category } },
        update: input,
        create: { ...input, tenantId },
      });
      await req.prismaTenant.auditLog.create({
        data: {
          userId: req.user?.userId,
          action: 'RETENTION_POLICY_UPDATED',
          entity: 'DataRetentionPolicy',
          entityId: policy.id,
          after: input,
        },
      });
      res.json({ success: true, data: policy });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/retention-policies/execute',
  requireAnyPermission(['privacy.retention.manage', 'settings.update']),
  async (req, res, next) => {
    try {
      const dryRun = req.body?.dryRun !== false;
      const category = typeof req.body?.category === 'string' ? req.body.category : undefined;
      await ensureDefaultRetentionPolicies(req.tenantId!);
      const logs = await runRetentionSweep(req.tenantId!, {
        category,
        dryRun,
        executedById: req.user?.userId || null,
      });

      await req.prismaTenant.auditLog.create({
        data: {
          userId: req.user?.userId,
          action: dryRun ? 'RETENTION_SWEEP_DRY_RUN' : 'RETENTION_SWEEP_EXECUTED',
          entity: 'RetentionExecutionLog',
          entityId: logs[0]?.id || req.tenantId!,
          after: { dryRun, category: category || 'ALL', policyCount: logs.length },
        },
      });

      res.json({ success: true, data: logs });
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  '/retention-executions',
  requireAnyPermission(['privacy.retention.manage', 'settings.update']),
  async (req, res, next) => {
    try {
      const logs = await req.prismaTenant.retentionExecutionLog.findMany({
        orderBy: { executedAt: 'desc' },
        take: 100,
      });
      res.json({ success: true, data: logs });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/retention-executions/:id/retry',
  requireAnyPermission(['privacy.retention.manage', 'settings.update']),
  async (req, res, next) => {
    try {
      const existing = await req.prismaTenant.retentionExecutionLog.findFirst({
        where: { id: req.params.id },
      });
      if (!existing) throw AppError.notFound('Retention execution log not found');

      const logs = await runRetentionSweep(req.tenantId!, {
        category: existing.category,
        dryRun: existing.mode === 'DRY_RUN',
        executedById: req.user?.userId || null,
      });
      if (logs[0]) {
        await req.prismaTenant.retentionExecutionLog.update({
          where: { id: logs[0].id },
          data: { retryCount: existing.retryCount + 1 },
        });
      }
      res.json({ success: true, data: logs[0] || null });
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  '/audit',
  requireAnyPermission(['privacy.audit.read', 'settings.update']),
  async (req, res, next) => {
    try {
      const logs = await req.prismaTenant.auditLog.findMany({
        where: {
          OR: [
            { entity: { in: ['PrivacyNotice', 'PatientConsent', 'DataPrincipalRequest', 'DataExportJob', 'DataRetentionPolicy', 'RetentionExecutionLog'] } },
            { action: { startsWith: 'DPDP_' } },
            { action: { startsWith: 'DATA_PRINCIPAL_' } },
            { action: { startsWith: 'PRIVACY_NOTICE_' } },
            { action: { startsWith: 'RETENTION_' } },
            // Staff account security events (who reset a password or switched an account on/off)
            { action: { in: ['USER_PASSWORD_RESET', 'USER_ACTIVATED', 'USER_DEACTIVATED'] } },
          ],
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
      res.json({ success: true, data: logs });
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  '/dpa',
  requireAnyPermission(['privacy.dpa.manage', 'settings.update']),
  async (req, res, next) => {
    try {
      const dpa = await req.prismaTenant.dataProcessingAgreement.findFirst({
        orderBy: { createdAt: 'desc' },
      });
      res.json({ success: true, data: dpa });
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  '/incidents',
  requireAnyPermission(['privacy.incidents.read', 'settings.update']),
  async (req, res, next) => {
    try {
      const incidents = await prisma.securityIncident.findMany({
        where: { tenantId: req.tenantId! },
        include: { notifications: true },
        orderBy: { detectedAt: 'desc' },
      });
      res.json({ success: true, data: incidents });
    } catch (err) {
      next(err);
    }
  }
);

const CreateIncidentSchema = z.object({
  title: z.string().trim().min(3, 'Title is required').max(200),
  description: z.string().trim().min(5, 'Description is required').max(2000),
  severity: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).default('MEDIUM'),
});

router.post(
  '/incidents',
  requireAnyPermission(['privacy.incidents.read', 'privacy.notice.manage', 'settings.update']),
  async (req, res, next) => {
    try {
      const tenantId = req.tenantId!;
      const body = CreateIncidentSchema.parse(req.body);
      const incidentNumber = `INC-${Date.now().toString().slice(-6)}-${crypto.randomInt(10, 99)}`;

      const incident = await prisma.securityIncident.create({
        data: {
          tenantId,
          incidentNumber,
          title: sanitizeText(body.title),
          description: sanitizeText(body.description),
          severity: body.severity,
          status: 'OPEN',
          detectedAt: new Date(),
          dpbNotificationDueAt: new Date(Date.now() + 72 * 60 * 60 * 1000),
          affectedDataCategories: [],
        },
        include: { notifications: true },
      });

      await req.prismaTenant.auditLog.create({
        data: {
          tenantId,
          userId: req.user!.userId,
          action: 'DPDP_INCIDENT_LOGGED',
          entity: 'SecurityIncident',
          entityId: incident.id,
          after: { incidentNumber, severity: incident.severity, status: incident.status },
        },
      });

      res.status(201).json({ success: true, data: incident });
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  '/webhook-status',
  requireAnyPermission(['privacy.dpa.manage', 'privacy.incidents.read', 'settings.update']),
  async (req, res, next) => {
    try {
      const status = await getDpdpWebhookStatus(req.tenantId!);
      res.json({ success: true, data: status });
    } catch (err) {
      next(err);
    }
  }
);

router.put(
  '/webhook-config',
  requireAnyPermission(['privacy.dpa.manage', 'settings.update']),
  async (req, res, next) => {
    try {
      const webhookUrl = String(req.body?.webhookUrl || '').trim();
      const secret = req.body?.secret !== undefined ? String(req.body.secret) : undefined;
      if (webhookUrl && !/^https?:\/\//i.test(webhookUrl)) {
        throw AppError.badRequest('Webhook URL must start with http:// or https://');
      }
      const saved = await saveDpdpWebhookConfig(req.tenantId!, { webhookUrl, secret });
      const status = await getDpdpWebhookStatus(req.tenantId!);
      res.json({ success: true, data: { ...saved, ...status } });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/webhook-test-ping',
  requireAnyPermission(['privacy.dpa.manage', 'settings.update']),
  async (req, res, next) => {
    try {
      const entry = await sendDpdpWebhookTestPing(req.tenantId!, req.user!.userId);
      await req.prismaTenant.auditLog.create({
        data: {
          tenantId: req.tenantId!,
          userId: req.user!.userId,
          action: 'DPDP_WEBHOOK_TEST_PING',
          entity: 'SystemSetting',
          entityId: 'dpdp_webhook_delivery_log',
          after: entry as any,
        },
      });
      res.json({ success: entry.status === 'SENT', data: entry });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/dpa/accept',
  requireAnyPermission(['privacy.dpa.manage', 'settings.update']),
  async (req, res, next) => {
    try {
      const body = z
        .object({
          dpaVersion: z.string().trim().min(1).default('1.0'),
          agreementReference: z.string().trim().optional(),
          acceptedByName: z.string().trim().optional(),
        })
        .parse(req.body || {});

      const tenantId = req.tenantId!;
      const existing = await prisma.dataProcessingAgreement.findFirst({
        where: { tenantId },
        orderBy: { createdAt: 'desc' },
      });

      const now = new Date();
      const ref =
        body.agreementReference ||
        existing?.agreementReference ||
        `DPA-${tenantId.slice(0, 6).toUpperCase()}-${now.toISOString().slice(0, 10).replace(/-/g, '')}`;

      const dpa = existing
        ? await prisma.dataProcessingAgreement.update({
            where: { id: existing.id },
            data: {
              status: 'ACTIVE',
              dpaVersion: body.dpaVersion,
              signedAt: now,
              agreementReference: ref,
              subprocessorsApproved: true,
            },
          })
        : await prisma.dataProcessingAgreement.create({
            data: {
              tenantId,
              dpaVersion: body.dpaVersion,
              status: 'ACTIVE',
              signedAt: now,
              agreementReference: ref,
              permittedPurposes:
                'Hospital HMS hosting, clinical workflow processing, backups, and security monitoring strictly on Hospital Data Fiduciary instructions.',
              subprocessorsApproved: true,
            },
          });

      await req.prismaTenant.auditLog.create({
        data: {
          tenantId,
          userId: req.user!.userId,
          action: 'DPDP_DPA_ACCEPTED',
          entity: 'DataProcessingAgreement',
          entityId: dpa.id,
          after: {
            status: dpa.status,
            dpaVersion: dpa.dpaVersion,
            agreementReference: dpa.agreementReference,
            acceptedByName: body.acceptedByName || null,
          },
        },
      });

      res.json({ success: true, data: dpa });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
