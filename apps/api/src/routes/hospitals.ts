import { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { authenticateToken, requirePermission } from '../middleware/auth';
import { storageService } from '../services/storage';
import { AppError } from '../utils/errors';
import {
  orgNameSchema,
  personNameSchema,
  indianMobileSchema,
  emailSchema,
  pinCodeSchema,
  panSchema,
  freeTextSchema,
  sanitizeText,
  GSTIN_REGEX,
  IFSC_REGEX,
  BANK_ACCOUNT_REGEX,
  PERSON_NAME_REGEX,
} from '@enterprise-hms/types';

const uploadLegalDoc = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = ['application/pdf', 'image/jpeg', 'image/jpg', 'image/png'];
    if (allowed.includes(file.mimetype.toLowerCase())) {
      cb(null, true);
    } else {
      cb(new Error('Only PDF, JPG, and PNG files (max 10 MB) are allowed'));
    }
  },
});

const router = Router();

router.use(authenticateToken);

router.get('/', requirePermission('settings.update'), async (req: Request, res: Response) => {
  try {
    const hospitals = await req.prismaTenant.hospital.findMany({
      include: {
        branches: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    res.json({
      success: true,
      data: hospitals.map((h: any) => ({
        id: h.id,
        name: h.name,
        legalName: h.legalName,
        legalEntityName: h.legalEntityName || h.legalName,
        verificationStatus: h.verificationStatus || 'PENDING',
        code: h.code,
        city: h.city,
        state: h.state,
        isActive: h.isActive,
        branchCount: h.branches ? h.branches.length : 0,
      })),
    });
  } catch (error: any) {
    res.status(500).json({
      error: {
        code: 'HOSPITAL_FETCH_FAILED',
        message: error.message || 'Failed to retrieve hospitals',
      },
    });
  }
});

// GET /api/v1/hospitals/current — get current hospital's legal & profile details
router.get('/current', requirePermission('settings.update'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const hospitalId = req.hospitalId;
    const hospital: any = hospitalId
      ? await req.prismaTenant.hospital.findUnique({ where: { id: hospitalId } })
      : await req.prismaTenant.hospital.findFirst({ orderBy: { createdAt: 'asc' } });

    if (!hospital) {
      throw AppError.notFound('Hospital not found');
    }

    res.json({
      success: true,
      data: hospital,
    });
  } catch (err) {
    next(err);
  }
});

const UpdateHospitalLegalSchema = z
  .object({
    legalEntityName: orgNameSchema('Legal entity name'),
    registrationNumber: freeTextSchema(2, 80, 'Registration number'),
    gstNotApplicable: z.boolean().default(false),
    gstNotApplicableReason: z
      .string()
      .optional()
      .transform((v) => sanitizeText(v || '')),
    gstin: z
      .string()
      .optional()
      .transform((v) => (v ? v.trim().toUpperCase() : '')),
    pan: panSchema,
    drugLicenseNumber: z
      .string()
      .optional()
      .transform((v) => sanitizeText(v || '')),
    labRegistrationNumber: z
      .string()
      .optional()
      .transform((v) => sanitizeText(v || '')),
    nabhAccreditation: z
      .string()
      .optional()
      .transform((v) => sanitizeText(v || '')),
    establishedYear: z.preprocess(
      (v) => (v === '' || v === null || v === undefined ? undefined : Number(v)),
      z
        .number({ invalid_type_error: 'Established year must be a 4-digit year' })
        .int()
        .min(1800, 'Established year must be 1800 or later')
        .max(new Date().getFullYear(), 'Established year cannot be in the future')
        .optional()
    ),
    address: freeTextSchema(10, 300, 'Street address'),
    area: freeTextSchema(2, 120, 'Area / locality'),
    city: freeTextSchema(2, 80, 'City'),
    district: freeTextSchema(2, 80, 'District'),
    state: freeTextSchema(2, 80, 'State'),
    postalCode: pinCodeSchema('PIN code'),
    phone: indianMobileSchema('Official phone'),
    email: emailSchema('Official email'),
    authorizedPersonName: personNameSchema('Authorized person name'),
    authorizedPersonDesignation: freeTextSchema(2, 80, 'Designation'),
    authorizedPersonMobile: indianMobileSchema('Authorized person mobile'),
    authorizedPersonEmail: emailSchema('Authorized person email'),
    bankAccountHolder: z
      .string()
      .optional()
      .transform((v) => sanitizeText(v || '')),
    bankAccountNumber: z
      .string()
      .optional()
      .transform((v) => (v ? v.trim() : '')),
    bankIfsc: z
      .string()
      .optional()
      .transform((v) => (v ? v.trim().toUpperCase() : '')),
    registrationDocKey: z.string().optional().nullable(),
    gstDocKey: z.string().optional().nullable(),
  })
  .superRefine((val, ctx) => {
    if (val.gstNotApplicable) {
      if (!val.gstNotApplicableReason || val.gstNotApplicableReason.length < 5) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['gstNotApplicableReason'],
          message: 'Please provide a reason why GST is not applicable (min 5 characters)',
        });
      }
    } else if (!val.gstin || !GSTIN_REGEX.test(val.gstin)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['gstin'],
        message: 'GSTIN format is wrong (15 characters, e.g. 33AABCU9603R1ZM)',
      });
    }

    const hasAnyBank = Boolean(val.bankAccountHolder || val.bankAccountNumber || val.bankIfsc);
    if (hasAnyBank) {
      if (!val.bankAccountHolder || !PERSON_NAME_REGEX.test(val.bankAccountHolder)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['bankAccountHolder'],
          message: 'Account holder name is required (letters only, 2-80 chars)',
        });
      }
      if (!val.bankAccountNumber || !BANK_ACCOUNT_REGEX.test(val.bankAccountNumber)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['bankAccountNumber'],
          message: 'Account number must be 9-18 digits',
        });
      }
      if (!val.bankIfsc || !IFSC_REGEX.test(val.bankIfsc)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['bankIfsc'],
          message: 'IFSC format is wrong (11 characters, e.g. SBIN0001234)',
        });
      }
    }
  });

// PUT /api/v1/hospitals/current/legal — hospital admin updates legal details; key ID changes reset verificationStatus
router.put(
  '/current/legal',
  requirePermission('settings.update'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const input = UpdateHospitalLegalSchema.parse(req.body);
      const hospitalId = req.hospitalId;
      const existing: any = hospitalId
        ? await req.prismaTenant.hospital.findUnique({ where: { id: hospitalId } })
        : await req.prismaTenant.hospital.findFirst({ orderBy: { createdAt: 'asc' } });

      if (!existing) {
        throw AppError.notFound('Hospital not found');
      }

      const nextGstin = input.gstNotApplicable ? null : input.gstin || null;
      const keyRegChanged =
        (existing.gstin || null) !== nextGstin ||
        (existing.pan || null) !== input.pan ||
        (existing.registrationNumber || null) !== input.registrationNumber;

      const updated = await (req.prismaTenant.hospital as any).update({
        where: { id: existing.id },
        data: {
          legalName: input.legalEntityName,
          legalEntityName: input.legalEntityName,
          registrationNumber: input.registrationNumber,
          gstin: nextGstin,
          gstNotApplicable: input.gstNotApplicable,
          gstNotApplicableReason: input.gstNotApplicable ? input.gstNotApplicableReason || null : null,
          pan: input.pan,
          drugLicenseNumber: input.drugLicenseNumber || null,
          labRegistrationNumber: input.labRegistrationNumber || null,
          nabhAccreditation: input.nabhAccreditation || null,
          establishedYear: input.establishedYear || null,
          address: input.address,
          area: input.area,
          city: input.city,
          district: input.district,
          state: input.state,
          postalCode: input.postalCode,
          phone: input.phone,
          email: input.email,
          authorizedPersonName: input.authorizedPersonName,
          authorizedPersonDesignation: input.authorizedPersonDesignation,
          authorizedPersonMobile: input.authorizedPersonMobile,
          authorizedPersonEmail: input.authorizedPersonEmail,
          bankAccountHolder: input.bankAccountHolder || null,
          bankAccountNumber: input.bankAccountNumber || null,
          bankIfsc: input.bankIfsc || null,
          ...(input.registrationDocKey !== undefined ? { registrationDocKey: input.registrationDocKey || null } : {}),
          ...(input.gstDocKey !== undefined ? { gstDocKey: input.gstDocKey || null } : {}),
          verificationStatus:
            input.drugLicenseNumber && input.labRegistrationNumber ? 'PENDING' : 'PENDING',
          verificationNote:
            input.drugLicenseNumber && input.labRegistrationNumber
              ? 'Submitted for compliance verification'
              : 'Submitted with incomplete regulatory licence numbers — pending compliance verification',
          verifiedAt: null,
          verifiedById: null,
        },
      });

      res.json({
        success: true,
        data: updated,
        verificationReset: keyRegChanged,
      });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/v1/hospitals/current/upload-doc — hospital admin uploads registration or GST certificate
router.post(
  '/current/upload-doc',
  requirePermission('settings.update'),
  uploadLegalDoc.single('file'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.file) {
        throw AppError.badRequest('Document file is required (PDF, JPG, or PNG, max 10 MB)');
      }
      const meta = await storageService.uploadFile(
        req.tenantId!,
        req.file.originalname,
        req.file.mimetype,
        req.file.buffer
      );
      res.status(201).json({
        success: true,
        data: {
          fileKey: meta.key,
          fileName: req.file.originalname,
          mimeType: req.file.mimetype,
          sizeBytes: req.file.size,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
