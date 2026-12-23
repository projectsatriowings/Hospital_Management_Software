import { Router } from 'express';
import crypto from 'crypto';
import multer from 'multer';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { authenticateToken, requireAnyPermission, requireModule } from '../middleware/auth';
import { storageService } from '../services/storage';
import { pdfService } from '../services/pdfService';
import { getHospitalProfile } from '../utils/hospitalProfile';
import { renderDischargeSummaryPdf } from './dischargeSummary';
import { AppError } from '../utils/errors';

const router = Router();

router.use(authenticateToken);
router.use(requireModule('patients'));

const ALLOWED_MIMES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/jpg',
  'image/png',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_MIMES.has(file.mimetype.toLowerCase())) {
      cb(null, true);
    } else {
      cb(new Error(`Unsupported file type: ${file.mimetype}. Allowed: PDF, JPG, PNG, DOC, DOCX`));
    }
  },
});

const DEFAULT_CATEGORIES = [
  {
    code: 'CLINICAL',
    name: 'Clinical Documents',
    description: 'Consultation notes, prescriptions, progress notes, certificates, and referrals',
    subTypes: ['Consultation Notes', 'Doctor Prescriptions', 'Clinical Progress Notes', 'Medical Certificates', 'Referral Letters'],
    sortOrder: 1,
  },
  {
    code: 'LABORATORY',
    name: 'Laboratory Documents',
    description: 'Blood, urine, biochemistry, hematology, microbiology, and other lab reports',
    subTypes: ['Blood Test Reports', 'Urine Test Reports', 'Biochemistry Reports', 'Hematology Reports', 'Microbiology Reports', 'Other Lab Reports'],
    sortOrder: 2,
  },
  {
    code: 'RADIOLOGY',
    name: 'Radiology & Imaging Documents',
    description: 'X-ray, CT, MRI, ultrasound, ECG, and other imaging reports',
    subTypes: ['X-ray Reports', 'CT Scan Reports', 'MRI Reports', 'Ultrasound Reports', 'ECG Reports', 'Other Imaging Reports'],
    sortOrder: 3,
  },
  {
    code: 'INPATIENT',
    name: 'Inpatient Documents',
    description: 'Admission forms, case sheets, nursing notes, consents, operation notes, ICU, and discharge summaries',
    subTypes: ['Admission Forms', 'Patient Case Sheets', 'Nursing Notes', 'Consent Forms', 'Operation Notes', 'ICU Records', 'Discharge Summaries'],
    sortOrder: 4,
  },
  {
    code: 'OUTPATIENT',
    name: 'Outpatient Documents',
    description: 'OPD consultation records, external prescriptions, previous reports, and follow-up documents',
    subTypes: ['OPD Consultation Records', 'External Prescriptions', 'Previous Medical Reports', 'Follow-up Documents'],
    sortOrder: 5,
  },
  {
    code: 'ADMINISTRATIVE',
    name: 'Administrative Documents',
    description: 'Insurance, identity, billing supporting, referral, and other supporting documents',
    subTypes: ['Insurance Documents', 'Patient Identity Documents', 'Billing Supporting Documents', 'Referral Documents', 'Other Supporting Documents'],
    sortOrder: 6,
  },
];

async function ensureDefaultCategories(prismaTenant: any, tenantId: string) {
  const existing = await prismaTenant.documentCategory.findMany({
    where: { tenantId },
    orderBy: { sortOrder: 'asc' },
  });
  if (existing.length > 0) return existing;

  await prismaTenant.documentCategory.createMany({
    data: DEFAULT_CATEGORIES.map((cat) => ({ tenantId, ...cat })),
    skipDuplicates: true,
  });

  return prismaTenant.documentCategory.findMany({
    where: { tenantId },
    orderBy: { sortOrder: 'asc' },
  });
}

// GET /api/v1/medical-documents/categories
router.get(
  '/categories',
  requireAnyPermission(['patients.read', 'patients.update']),
  async (req, res, next) => {
    try {
      const categories = await ensureDefaultCategories(req.prismaTenant, req.tenantId!);
      res.json({ success: true, data: categories });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/medical-documents/categories
router.post(
  '/categories',
  requireAnyPermission(['settings.update', 'patients.update']),
  async (req, res, next) => {
    try {
      const body = z
        .object({
          code: z.string().trim().min(2).max(30),
          name: z.string().trim().min(2),
          description: z.string().optional(),
          subTypes: z.array(z.string().trim().min(1)).default([]),
        })
        .parse(req.body);

      const created = await req.prismaTenant.documentCategory.create({
        data: {
          tenantId: req.tenantId!,
          code: body.code.toUpperCase(),
          name: body.name,
          description: body.description,
          subTypes: body.subTypes,
        },
      });
      res.status(201).json({ success: true, data: created });
    } catch (error) {
      next(error);
    }
  }
);

// PATCH /api/v1/medical-documents/categories/:id
router.patch(
  '/categories/:id',
  requireAnyPermission(['settings.update', 'patients.update']),
  async (req, res, next) => {
    try {
      const body = z
        .object({
          name: z.string().trim().min(2).optional(),
          description: z.string().optional(),
          subTypes: z.array(z.string().trim().min(1)).optional(),
          isActive: z.boolean().optional(),
        })
        .parse(req.body);

      const updated = await req.prismaTenant.documentCategory.update({
        where: { id: req.params.id },
        data: body,
      });
      res.json({ success: true, data: updated });
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/medical-documents
router.get(
  '/',
  requireAnyPermission(['patients.read', 'opd.consultation.read', 'ipd.admissions.read', 'laboratory.results.read', 'radiology.worklist.read']),
  async (req, res, next) => {
    try {
      const tenantId = req.tenantId!;
      await ensureDefaultCategories(req.prismaTenant, tenantId);

      const search = String(req.query.search || '').trim().toLowerCase();
      const patientId = String(req.query.patientId || '').trim();
      const categoryId = String(req.query.categoryId || '').trim();
      const documentType = String(req.query.documentType || '').trim();
      const admissionId = String(req.query.admissionId || '').trim();
      const visitId = String(req.query.visitId || '').trim();
      const status = String(req.query.status || 'ACTIVE').trim();
      const parseDocFilterDate = (rawVal: unknown, endOfDay: boolean): Date | null => {
        if (!rawVal) return null;
        const s = String(rawVal).trim();
        if (!s) return null;
        const ddmmyyyy = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
        const iso = ddmmyyyy
          ? `${ddmmyyyy[3]}-${ddmmyyyy[2].padStart(2, '0')}-${ddmmyyyy[1].padStart(2, '0')}`
          : /^\d{4}-\d{2}-\d{2}$/.test(s)
          ? s
          : null;
        if (iso) {
          const parsed = new Date(`${iso}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}+05:30`);
          return Number.isNaN(parsed.getTime()) ? null : parsed;
        }
        const fallback = new Date(s);
        if (Number.isNaN(fallback.getTime())) return null;
        if (endOfDay) fallback.setHours(23, 59, 59, 999);
        return fallback;
      };
      const fromDate = parseDocFilterDate(req.query.fromDate, false);
      const toDate = parseDocFilterDate(req.query.toDate, true);
      const dateRangeWhere =
        fromDate || toDate
          ? {
              ...(fromDate ? { gte: fromDate } : {}),
              ...(toDate ? { lte: toDate } : {}),
            }
          : undefined;
      const page = Math.max(1, Number(req.query.page || 1));
      const limit = Math.min(100, Math.max(1, Number(req.query.limit || 25)));

      const where: any = {
        tenantId,
        ...(patientId ? { patientId } : {}),
        ...(categoryId ? { categoryId } : {}),
        ...(documentType ? { documentType } : {}),
        ...(admissionId ? { admissionId } : {}),
        ...(visitId ? { visitId } : {}),
        ...(status && status !== 'ALL' ? { status } : {}),
        ...(dateRangeWhere ? { documentDate: dateRangeWhere } : {}),
      };

      const [docs, labReports, radReports, dsReports, rxReports] = await Promise.all([
        req.prismaTenant.medicalDocument.findMany({
          where,
          include: {
            category: { select: { id: true, code: true, name: true } },
            versions: { orderBy: { versionNumber: 'desc' }, take: 1 },
          },
          orderBy: { createdAt: 'desc' },
          take: 300,
        }),
        req.prismaTenant.labSample.findMany({
          where: {
            tenantId,
            status: 'VERIFIED',
            ...(patientId ? { patientId } : {}),
            ...(dateRangeWhere ? { updatedAt: dateRangeWhere } : {}),
          },
          include: {
            patient: { select: { id: true, mrn: true, firstName: true, lastName: true } },
            orderItem: { select: { testName: true } },
          },
          orderBy: { updatedAt: 'desc' },
          take: 100,
        }),
        req.prismaTenant.radiologyStudy.findMany({
          where: {
            tenantId,
            status: 'VERIFIED',
            ...(patientId ? { patientId } : {}),
            ...(dateRangeWhere ? { updatedAt: dateRangeWhere } : {}),
          },
          include: {
            patient: { select: { id: true, mrn: true, firstName: true, lastName: true } },
            orderItem: { select: { testName: true } },
            images: { select: { mimeType: true, fileName: true }, orderBy: { createdAt: 'asc' }, take: 1 },
          },
          orderBy: { updatedAt: 'desc' },
          take: 100,
        }),
        req.prismaTenant.dischargeSummary.findMany({
          where: {
            tenantId,
            status: { in: ['COMPLETED', 'AMENDED'] },
            ...(patientId ? { patientId } : {}),
            ...(dateRangeWhere ? { updatedAt: dateRangeWhere } : {}),
          },
          include: {
            admission: {
              select: {
                id: true,
                admissionNumber: true,
                patient: { select: { id: true, mrn: true, firstName: true, lastName: true } },
              },
            },
          },
          orderBy: { updatedAt: 'desc' },
          take: 100,
        }),
        req.prismaTenant.prescription.findMany({
          where: {
            tenantId,
            status: { not: 'CANCELLED' },
            ...(patientId ? { patientId } : {}),
            ...(dateRangeWhere ? { createdAt: dateRangeWhere } : {}),
          },
          include: {
            patient: { select: { id: true, mrn: true, firstName: true, lastName: true } },
            doctor: { include: { user: { select: { firstName: true, lastName: true } } } },
            items: { select: { medicationName: true } },
          },
          orderBy: { createdAt: 'desc' },
          take: 100,
        }),
      ]);

      const categories = await ensureDefaultCategories(req.prismaTenant, tenantId);
      const catByCode = new Map(categories.map((c: any) => [c.code, c]));

      const patientIds = Array.from(new Set(docs.map((d: any) => d.patientId))) as string[];
      const patients = patientIds.length
        ? await req.prismaTenant.patient.findMany({
            where: { id: { in: patientIds } },
            select: { id: true, mrn: true, firstName: true, lastName: true },
          })
        : [];
      const patientMap = new Map(patients.map((p: any) => [p.id, p]));

      const manualRows = docs.map((d: any) => ({
        ...d,
        patient: patientMap.get(d.patientId) || null,
        currentVersion: d.versions?.[0]?.versionNumber || 1,
        isIntegrated: false,
      }));

      const integratedRows = [
        ...labReports.map((l: any) => ({
          id: `lab-${l.id}`,
          documentCode: l.sampleId || `LAB-${l.id.slice(0, 8)}`,
          patientId: l.patientId,
          patient: l.patient,
          documentName: l.orderItem?.testName || 'Verified Lab Report',
          categoryId: (catByCode.get('LABORATORY') as any)?.id || '',
          category: catByCode.get('LABORATORY') || { code: 'LABORATORY', name: 'Laboratory Documents' },
          documentType: 'Lab Report',
          documentDate: l.updatedAt,
          createdAt: l.updatedAt,
          uploadedByName: 'Laboratory System',
          status: 'ACTIVE',
          mimeType: 'application/pdf',
          fileName: `LabReport-${l.sampleId || l.id}.pdf`,
          currentVersion: 1,
          sourceModule: 'LAB',
          isIntegrated: true,
        })),
        ...radReports.map((r: any) => {
          const firstImg = Array.isArray(r.images) && r.images.length > 0 ? r.images[0] : null;
          return {
            id: `rad-${r.id}`,
            documentCode: r.studyNumber || `RAD-${r.id.slice(0, 8)}`,
            patientId: r.patientId,
            patient: r.patient,
            documentName: r.orderItem?.testName || `${r.modality || 'Radiology'} Report`,
            categoryId: (catByCode.get('RADIOLOGY') as any)?.id || '',
            category: catByCode.get('RADIOLOGY') || { code: 'RADIOLOGY', name: 'Radiology & Imaging Documents' },
            documentType: `${r.modality || 'Imaging'} Report`,
            documentDate: r.updatedAt,
            createdAt: r.updatedAt,
            uploadedByName: 'Radiology System',
            status: 'ACTIVE',
            mimeType: firstImg?.mimeType || 'application/pdf',
            fileName: firstImg?.fileName || `Radiology-${r.studyNumber || r.id}.pdf`,
            currentVersion: 1,
            sourceModule: 'RADIOLOGY',
            isIntegrated: true,
          };
        }),
        ...dsReports.map((ds: any) => ({
          id: `ds-${ds.id}`,
          documentCode: ds.admission?.admissionNumber || `DS-${ds.id.slice(0, 8)}`,
          patientId: ds.patientId || ds.admission?.patient?.id,
          patient: ds.admission?.patient || null,
          admissionId: ds.admissionId,
          documentName: `Discharge Summary (${ds.dischargeType || 'NORMAL'})`,
          categoryId: (catByCode.get('INPATIENT') as any)?.id || '',
          category: catByCode.get('INPATIENT') || { code: 'INPATIENT', name: 'Inpatient Documents' },
          documentType: 'Discharge Summaries',
          documentDate: ds.approvedAt || ds.updatedAt,
          createdAt: ds.approvedAt || ds.updatedAt,
          uploadedByName: ds.doctorSignature || 'Treating Doctor',
          status: 'ACTIVE',
          mimeType: 'application/pdf',
          fileName: `Discharge-Summary-${ds.admission?.admissionNumber || ds.id}.pdf`,
          currentVersion: 1,
          sourceModule: 'DISCHARGE',
          isIntegrated: true,
        })),
        ...rxReports.map((rx: any) => ({
          id: `rx-${rx.id}`,
          documentCode: `RX-${rx.id.slice(0, 8).toUpperCase()}`,
          patientId: rx.patientId,
          patient: rx.patient || null,
          documentName: `Prescription (${(rx.items || []).slice(0, 2).map((i: any) => i.medicationName).join(', ') || 'Medications'})`,
          categoryId: (catByCode.get('PHARMACY') as any)?.id || (catByCode.get('CLINICAL') as any)?.id || '',
          category: catByCode.get('PHARMACY') || { code: 'PHARMACY', name: 'Prescriptions & Pharmacy' },
          documentType: 'Prescriptions',
          documentDate: rx.createdAt,
          createdAt: rx.createdAt,
          uploadedByName: rx.doctor?.user ? `Dr. ${rx.doctor.user.firstName} ${rx.doctor.user.lastName}` : 'Prescribing Doctor',
          status: 'ACTIVE',
          mimeType: 'application/pdf',
          fileName: `Prescription-${rx.id.slice(0, 8)}.pdf`,
          currentVersion: 1,
          sourceModule: 'PHARMACY',
          isIntegrated: true,
        })),
      ];

      const allRows = [...manualRows, ...integratedRows].sort(
        (a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );

      const enriched = allRows.filter((d: any) => {
        if (categoryId && d.categoryId !== categoryId) return false;
        if (documentType && d.documentType !== documentType) return false;
        if (status && status !== 'ALL' && d.status !== status) return false;
        if (search) {
          const pName = `${d.patient?.firstName || ''} ${d.patient?.lastName || ''}`.toLowerCase();
          const mrn = (d.patient?.mrn || '').toLowerCase();
          const docName = (d.documentName || '').toLowerCase();
          const docCode = (d.documentCode || '').toLowerCase();
          if (!pName.includes(search) && !mrn.includes(search) && !docName.includes(search) && !docCode.includes(search)) {
            return false;
          }
        }
        if (fromDate && new Date(d.documentDate) < fromDate) return false;
        if (toDate && new Date(d.documentDate) > toDate) return false;
        return true;
      });

      const summary = {
        totalDocuments: allRows.length,
        patientDocuments: manualRows.length,
        labReports: labReports.length + manualRows.filter((d: any) => d.category?.code === 'LABORATORY').length,
        imagingReports: radReports.length + manualRows.filter((d: any) => d.category?.code === 'RADIOLOGY').length,
        prescriptions: rxReports.length + manualRows.filter((d: any) => d.documentType?.toLowerCase().includes('prescription')).length,
        dischargeDocuments: dsReports.length + manualRows.filter((d: any) => d.documentType?.toLowerCase().includes('discharge')).length,
        recentUploads: allRows.filter((d: any) => Date.now() - new Date(d.createdAt).getTime() < 7 * 86400000).length,
      };

      const start = (page - 1) * limit;
      const items = enriched.slice(start, start + limit);

      res.json({
        success: true,
        data: {
          summary,
          items,
          pagination: { page, limit, total: enriched.length },
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/medical-documents/upload
router.post(
  '/upload',
  requireAnyPermission(['patients.update', 'patients.create', 'opd.consultation.create', 'ipd.admissions.edit', 'ipd.nursing.create']),
  upload.single('file'),
  async (req: any, res, next) => {
    try {
      const tenantId = req.tenantId!;
      const userId = req.user!.userId;
      if (!req.file) throw AppError.badRequest('File attachment is required');

      const body = z
        .object({
          patientId: z.string().min(1, 'Patient is required'),
          categoryId: z.string().min(1, 'Document category is required'),
          documentName: z.string().trim().min(1, 'Document name is required'),
          documentType: z.string().trim().min(1, 'Document type is required'),
          documentDate: z.string().optional(),
          admissionId: z.string().optional(),
          visitId: z.string().optional(),
          description: z.string().optional(),
        })
        .parse(req.body);

      const patient = await req.prismaTenant.patient.findFirst({
        where: { id: body.patientId, tenantId },
      });
      if (!patient) throw AppError.notFound('Patient not found');

      // Duplicate check
      const duplicate = await req.prismaTenant.medicalDocument.findFirst({
        where: {
          tenantId,
          patientId: patient.id,
          fileName: req.file.originalname,
          fileSize: req.file.size,
          status: 'ACTIVE',
        },
      });
      if (duplicate) {
        throw AppError.conflict('A document with the same filename and size already exists for this patient');
      }

      const meta = await storageService.uploadFile(tenantId, req.file.originalname, req.file.mimetype, req.file.buffer);
      const docCode = `DOC-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomInt(1000, 10000)}`;

      const doc = await req.prismaTenant.medicalDocument.create({
        data: {
          documentCode: docCode,
          tenantId,
          hospitalId: patient.hospitalId,
          patientId: patient.id,
          admissionId: body.admissionId || null,
          visitId: body.visitId || null,
          categoryId: body.categoryId,
          documentName: body.documentName,
          documentType: body.documentType,
          documentDate: body.documentDate ? new Date(body.documentDate) : new Date(),
          storagePath: meta.key,
          fileName: req.file.originalname,
          mimeType: req.file.mimetype,
          fileSize: req.file.size,
          uploadedById: userId,
          uploadedByName: req.user!.email,
          description: body.description || null,
          sourceModule: 'MANUAL',
        },
      });

      await req.prismaTenant.documentVersion.create({
        data: {
          documentId: doc.id,
          versionNumber: 1,
          storagePath: meta.key,
          fileName: req.file.originalname,
          mimeType: req.file.mimetype,
          fileSize: req.file.size,
          uploadedById: userId,
          uploadedByName: req.user!.email,
          changeNotes: 'Initial upload',
        },
      });

      await req.prismaTenant.documentAuditLog.create({
        data: {
          documentId: doc.id,
          tenantId,
          action: 'UPLOADED',
          actorId: userId,
          actorName: req.user!.email,
          details: `Uploaded ${req.file.originalname} (${req.file.size} bytes)`,
        },
      });

      res.status(201).json({ success: true, data: doc });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/medical-documents/:id/versions (Replace file while preserving history)
router.post(
  '/:id/versions',
  requireAnyPermission(['patients.update', 'opd.consultation.create', 'ipd.admissions.edit']),
  upload.single('file'),
  async (req: any, res, next) => {
    try {
      const tenantId = req.tenantId!;
      const userId = req.user!.userId;
      if (!req.file) throw AppError.badRequest('Replacement file is required');

      const doc = await req.prismaTenant.medicalDocument.findFirst({
        where: { id: req.params.id, tenantId },
        include: { versions: { orderBy: { versionNumber: 'desc' }, take: 1 } },
      });
      if (!doc) throw AppError.notFound('Document not found');

      const nextVersion = (doc.versions?.[0]?.versionNumber || 1) + 1;
      const meta = await storageService.uploadFile(tenantId, req.file.originalname, req.file.mimetype, req.file.buffer);

      await req.prismaTenant.documentVersion.create({
        data: {
          documentId: doc.id,
          versionNumber: nextVersion,
          storagePath: meta.key,
          fileName: req.file.originalname,
          mimeType: req.file.mimetype,
          fileSize: req.file.size,
          uploadedById: userId,
          uploadedByName: req.user!.email,
          changeNotes: req.body?.changeNotes || `Replaced with version ${nextVersion}`,
        },
      });

      const updated = await req.prismaTenant.medicalDocument.update({
        where: { id: doc.id },
        data: {
          storagePath: meta.key,
          fileName: req.file.originalname,
          mimeType: req.file.mimetype,
          fileSize: req.file.size,
        },
      });

      await req.prismaTenant.documentAuditLog.create({
        data: {
          documentId: doc.id,
          tenantId,
          action: 'VERSION_ADDED',
          actorId: userId,
          actorName: req.user!.email,
          details: `Uploaded version ${nextVersion}: ${req.file.originalname}`,
        },
      });

      res.status(201).json({ success: true, data: updated });
    } catch (error) {
      next(error);
    }
  }
);

// PATCH /api/v1/medical-documents/:id (Edit metadata or archive)
router.patch(
  '/:id',
  requireAnyPermission(['patients.update', 'opd.consultation.create', 'ipd.admissions.edit']),
  async (req, res, next) => {
    try {
      const tenantId = req.tenantId!;
      const rawId = req.params.id;

      if (rawId.startsWith('ds-') || rawId.startsWith('rad-') || rawId.startsWith('lab-')) {
        throw AppError.badRequest('System-generated clinical reports cannot be edited here');
      }

      const doc = await req.prismaTenant.medicalDocument.findFirst({
        where: { id: rawId, tenantId },
      });
      if (!doc) throw AppError.notFound('Document not found');

      const body = z
        .object({
          documentName: z.string().trim().min(1).optional(),
          documentType: z.string().trim().min(1).optional(),
          categoryId: z.string().optional(),
          documentDate: z.string().optional(),
          description: z.string().optional(),
          status: z.enum(['ACTIVE', 'ARCHIVED']).optional(),
        })
        .parse(req.body);

      const updated = await req.prismaTenant.medicalDocument.update({
        where: { id: doc.id },
        data: {
          ...body,
          documentDate: body.documentDate ? new Date(body.documentDate) : undefined,
        },
      });

      await req.prismaTenant.documentAuditLog.create({
        data: {
          documentId: doc.id,
          tenantId,
          action: body.status === 'ARCHIVED' ? 'ARCHIVED' : 'UPDATED',
          actorId: req.user!.userId,
          actorName: req.user!.email,
          details: body.status === 'ARCHIVED' ? 'Document archived' : 'Metadata updated',
        },
      });

      res.json({ success: true, data: updated });
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/medical-documents/:id/history
router.get(
  '/:id/history',
  requireAnyPermission(['patients.read', 'opd.consultation.read', 'ipd.admissions.read']),
  async (req, res, next) => {
    try {
      const doc = await req.prismaTenant.medicalDocument.findFirst({
        where: { id: req.params.id, tenantId: req.tenantId! },
        include: {
          versions: { orderBy: { versionNumber: 'desc' } },
          auditLogs: { orderBy: { createdAt: 'desc' }, take: 50 },
        },
      });
      if (!doc) throw AppError.notFound('Document not found');
      res.json({ success: true, data: { versions: doc.versions, auditLogs: doc.auditLogs } });
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/medical-documents/:id/file
router.get(
  '/:id/file',
  requireAnyPermission(['patients.read', 'opd.consultation.read', 'ipd.admissions.read', 'laboratory.results.read', 'radiology.worklist.read']),
  async (req, res, next) => {
    try {
      const tenantId = req.tenantId!;
      const rawId = req.params.id;
      const mode = String(req.query.download || '') === '1' ? 'DOWNLOADED' : 'PREVIEWED';

      // Handle integrated Lab Report PDF
      if (rawId.startsWith('lab-')) {
        const sampleId = rawId.slice(4);
        const sample = await req.prismaTenant.labSample.findFirst({
          where: { id: sampleId, tenantId },
          include: {
            specimenType: true,
            results: {
              include: {
                parameter: { select: { name: true } },
                verifiedBy: { select: { firstName: true, lastName: true } },
              },
              orderBy: { createdAt: 'asc' },
            },
            collectedBy: { select: { firstName: true, lastName: true } },
            orderItem: {
              include: {
                order: {
                  include: {
                    patient: true,
                    doctor: { include: { user: true } },
                  },
                },
              },
            },
          },
        });
        if (!sample) throw AppError.notFound('Lab report not found');
        const hospital = await req.prismaTenant.hospital.findFirst({ where: { tenantId } });
        const profile = await getHospitalProfile(req).catch(() => null);
        const verifiedResult = (sample.results || []).find((r: any) => (r as any).verifiedBy);
        const pdfBuffer = await pdfService.generateLabReportPdf(
          { ...sample, verifiedBy: (verifiedResult as any)?.verifiedBy },
          profile
            ? { ...(hospital || {}), name: profile.name, timezone: profile.timezone || hospital?.timezone }
            : hospital
        );
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader(
          'Content-Disposition',
          `${mode === 'DOWNLOADED' ? 'attachment' : 'inline'}; filename="LabReport-${sample.sampleId || sample.id}.pdf"`
        );
        return res.send(pdfBuffer);
      }

      // Handle integrated Discharge Summary PDF
      if (rawId.startsWith('ds-')) {
        const dsId = rawId.slice(3);
        const summary = await req.prismaTenant.dischargeSummary.findFirst({
          where: {
            id: dsId,
            OR: [{ tenantId }, { admission: { tenantId } }],
          },
          include: {
            admission: {
              include: {
                patient: true,
                department: true,
                attendingDoctor: { include: { user: { select: { firstName: true, lastName: true } } } },
                bedAllocations: { orderBy: { startTime: 'desc' }, take: 1, include: { bed: { include: { ward: true } } } },
                encounter: {
                  select: {
                    bills: {
                      where: { status: { not: 'CANCELLED' } },
                      select: { billNumber: true, grossTotal: true, paidAmount: true, outstandingAmount: true, status: true },
                    },
                  },
                },
              },
            },
            medicationItems: true,
            instructions: true,
            followUp: true,
          },
        });
        if (!summary) throw AppError.notFound('Discharge summary not found');
        const hospital = summary.hospitalId
          ? await req.prismaTenant.hospital.findUnique({ where: { id: summary.hospitalId } })
          : await req.prismaTenant.hospital.findFirst({ where: { tenantId } });
        renderDischargeSummaryPdf(res, summary, hospital, mode !== 'DOWNLOADED');
        return;
      }

      // Handle integrated Radiology Study image or fallback Radiology Report PDF
      if (rawId.startsWith('rad-')) {
        const studyId = rawId.slice(4);
        const img = await req.prismaTenant.radiologyImage.findFirst({
          where: { studyId, tenantId },
          orderBy: { createdAt: 'asc' },
        });
        if (img) {
          const localFile = storageService.getFile(img.fileKey);
          if (localFile) {
            res.setHeader('Content-Type', img.mimeType || 'image/jpeg');
            res.setHeader(
              'Content-Disposition',
              `${mode === 'DOWNLOADED' ? 'attachment' : 'inline'}; filename="${encodeURIComponent(img.fileName)}"`
            );
            return res.send(localFile.buffer);
          }
        }
        const study = await req.prismaTenant.radiologyStudy.findFirst({
          where: { id: studyId, tenantId },
          include: {
            patient: true,
            orderItem: true,
            report: { include: { verifiedBy: { select: { firstName: true, lastName: true } } } },
          },
        });
        if (!study) throw AppError.notFound('Radiology study not found');
        const hospital = await req.prismaTenant.hospital.findFirst({ where: { tenantId } });
        const pdfDoc = new PDFDocument({ size: 'A4', margin: 40 });
        const bufs: Buffer[] = [];
        pdfDoc.on('data', (c) => bufs.push(c));
        const pdfBuf: Buffer = await new Promise((resolve, reject) => {
          pdfDoc.on('end', () => resolve(Buffer.concat(bufs)));
          pdfDoc.on('error', reject);
          pdfDoc.fontSize(15).font('Helvetica-Bold').text(hospital?.name || 'Enterprise HMS');
          pdfDoc.fontSize(10).font('Helvetica').text('DEPARTMENT OF RADIOLOGY & IMAGING');
          pdfDoc.moveDown(0.7);
          pdfDoc.fontSize(12).font('Helvetica-Bold').text(`Radiology Report — ${study.studyNumber || study.id}`);
          pdfDoc.moveDown(0.4);
          pdfDoc.fontSize(9.5).font('Helvetica');
          pdfDoc.text(`Patient: ${study.patient?.firstName || ''} ${study.patient?.lastName || ''} (MRN: ${study.patient?.mrn || '-'})`);
          pdfDoc.text(`Modality: ${study.modality || '-'}  |  Study: ${study.orderItem?.testName || 'Imaging Study'}`);
          pdfDoc.moveDown(0.6);
          if (study.report?.findings) {
            pdfDoc.font('Helvetica-Bold').text('Findings');
            pdfDoc.font('Helvetica').text(study.report.findings);
            pdfDoc.moveDown(0.4);
          }
          if (study.report?.impression) {
            pdfDoc.font('Helvetica-Bold').text('Impression');
            pdfDoc.font('Helvetica').text(study.report.impression);
            pdfDoc.moveDown(0.4);
          }
          if (study.report?.recommendation) {
            pdfDoc.font('Helvetica-Bold').text('Recommendation');
            pdfDoc.font('Helvetica').text(study.report.recommendation);
          }
          if (!study.report?.findings && !study.report?.impression) {
            pdfDoc.text('Radiology report verified. No narrative findings attached.');
          }
          pdfDoc.end();
        });
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader(
          'Content-Disposition',
          `${mode === 'DOWNLOADED' ? 'attachment' : 'inline'}; filename="Radiology-${study.studyNumber || study.id}.pdf"`
        );
        return res.send(pdfBuf);
      }

      const doc = await req.prismaTenant.medicalDocument.findFirst({
        where: { id: rawId, tenantId },
      });
      if (!doc) throw AppError.notFound('Document not found');

      await req.prismaTenant.documentAuditLog.create({
        data: {
          documentId: doc.id,
          tenantId,
          action: mode,
          actorId: req.user!.userId,
          actorName: req.user!.email,
        },
      });

      const localFile = storageService.getFile(doc.storagePath);
      if (localFile) {
        res.setHeader('Content-Type', doc.mimeType || localFile.meta.mimeType || 'application/octet-stream');
        res.setHeader(
          'Content-Disposition',
          `${mode === 'DOWNLOADED' ? 'attachment' : 'inline'}; filename="${encodeURIComponent(doc.fileName)}"`
        );
        return res.send(localFile.buffer);
      }

      const { downloadUrl } = await storageService.generateDownloadUrl(doc.storagePath, tenantId);
      if (downloadUrl && (downloadUrl.startsWith('http://') || downloadUrl.startsWith('https://'))) {
        try {
          const upstream = await fetch(downloadUrl);
          if (upstream.ok) {
            const buf = Buffer.from(await upstream.arrayBuffer());
            res.setHeader('Content-Type', doc.mimeType || upstream.headers.get('content-type') || 'application/octet-stream');
            res.setHeader(
              'Content-Disposition',
              `${mode === 'DOWNLOADED' ? 'attachment' : 'inline'}; filename="${encodeURIComponent(doc.fileName)}"`
            );
            return res.send(buf);
          }
        } catch {
          // fallback to redirect below
        }
        return res.redirect(downloadUrl);
      }

      throw AppError.notFound('Document file not found');
    } catch (error) {
      next(error);
    }
  }
);

export default router;
