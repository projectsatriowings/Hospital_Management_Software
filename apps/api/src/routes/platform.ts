import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '@enterprise-hms/database';
import { authenticateToken, requireAnyPermission } from '../middleware/auth';
import { getHospitalProfile } from '../utils/hospitalProfile';
import { entitlementService } from '../services/entitlementService';
import { resolveHospitalTimeZone, todayInTimeZone } from '../utils/hospitalTime';
import { AppError } from '../utils/errors';
import { authService } from '../services/authService';
import { storageService } from '../services/storage';
import { notificationService, NotificationPayload } from '../services/notifications';
import { csvImportService, ImportDomain } from '../services/csv-import';
import { pdfEngine, PdfTemplateType } from '../services/pdf-engine';
import { workerQueue, JobType } from '../services/worker';
import { getUnacknowledgedCriticalAlertsCount } from './laboratory';
import { invalidatePacsConfigCache } from './radiology';
import { CACHE_TTL, getOrSetTenantCache, invalidateTenantCache } from '../utils/tenantCache';
import {
  isSupportedIntegrationId,
  listTenantIntegrations,
  saveTenantIntegrationConfig,
  testTenantIntegration,
} from '../utils/tenantIntegrations';

const router = Router();
router.use(authenticateToken);

// ==========================================
// 1. FILE STORAGE ENDPOINTS
// ==========================================

const UploadUrlSchema = z.object({
  filename: z.string().min(1),
  mimeType: z.string().min(1),
  sizeBytes: z.number().int().positive(),
});

router.post(
  '/files/upload-url',
  requireAnyPermission(['patients.update', 'laboratory.results.enter', 'radiology.report.create', 'settings.update']),
  async (req, res, next) => {
    try {
      const { filename, mimeType, sizeBytes } = UploadUrlSchema.parse(req.body);
      const tenantId = req.tenantId!;

      const result = await storageService.generateUploadUrl(tenantId, filename, mimeType, sizeBytes);
      res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  });

router.post(
  '/files/upload',
  requireAnyPermission(['patients.update', 'laboratory.results.enter', 'radiology.report.create', 'settings.update']),
  async (req, res, next) => {
    try {
      const tenantId = req.tenantId!;
      const filename = (req.body.filename as string) || 'upload.bin';
      const mimeType = (req.body.mimeType as string) || 'application/pdf';
      const base64Content = req.body.content as string;

      if (!base64Content) {
        throw AppError.badRequest('File content (base64) is required');
      }

      const buffer = Buffer.from(base64Content, 'base64');
      const meta = await storageService.uploadFile(tenantId, filename, mimeType, buffer);

      await authService.logSecurityEvent(
        tenantId,
        'file.uploaded',
        req.user?.userId,
        req.ip,
        req.headers['user-agent'] as string,
        { key: meta.key, mimeType }
      );

      res.status(201).json({ success: true, data: meta });
    } catch (err: any) {
      if (err.code === 'VIRUS_DETECTED') {
        return res.status(422).json({
          error: {
            code: 'VIRUS_DETECTED',
            message: 'Antivirus scan rejected the file upload: Malicious signature detected',
            requestId: req.id,
          },
        });
      }
      next(err);
    }
  });

import multer from 'multer';

const upload = multer({
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB
  fileFilter: (req, file, cb) => {
    const allowed = ['application/pdf', 'image/jpeg', 'image/png', 'application/dicom', 'text/csv'];
    if (allowed.includes(file.mimetype.toLowerCase())) {
      cb(null, true);
    } else {
      cb(new Error(`Invalid file type: ${file.mimetype}. Allowed types: PDF, JPG, PNG`));
    }
  },
});

router.post(
  '/files/upload-multipart',
  requireAnyPermission(['patients.update', 'laboratory.results.enter', 'radiology.report.create', 'settings.update']),
  upload.single('file'),
  async (req: any, res, next) => {
    try {
      const tenantId = req.tenantId!;
      if (!req.file) {
        throw AppError.badRequest('No file provided in multipart upload');
      }

      // Verify buffer magic bytes / signature for PDF, JPG, PNG
      const buffer = req.file.buffer;
      let verifiedMime = req.file.mimetype;

      const isPdf = buffer.slice(0, 4).toString('hex') === '25504446'; // %PDF
      const isJpg = buffer.slice(0, 3).toString('hex') === 'ffd8ff';
      const isPng = buffer.slice(0, 8).toString('hex') === '89504e470d0a1a0a';

      if (isPdf) verifiedMime = 'application/pdf';
      else if (isJpg) verifiedMime = 'image/jpeg';
      else if (isPng) verifiedMime = 'image/png';
      else if (!['application/dicom', 'text/csv'].includes(req.file.mimetype)) {
        throw AppError.badRequest('File signature verification failed: File content does not match allowed types (PDF, JPG, PNG)');
      }

      const meta = await storageService.uploadFile(tenantId, req.file.originalname, verifiedMime, buffer);

      res.status(201).json({
        success: true,
        data: {
          ...meta,
          fileUrl: `/api/v1/platform/files/download/${encodeURIComponent(meta.key)}`,
        },
      });
    } catch (err: any) {
      next(err);
    }
  });

router.get(
  '/files/download-url',
  requireAnyPermission(['patients.read', 'laboratory.results.read', 'radiology.worklist.read', 'settings.update']),
  async (req, res, next) => {
    try {
      const key = req.query.key as string;
      if (!key) throw AppError.badRequest('Key query parameter is required');

      const tenantId = req.tenantId!;
      if (!key.startsWith(`tenants/${tenantId}/`)) {
        throw AppError.forbidden('Access denied: File does not belong to your organization');
      }
      const result = await storageService.generateDownloadUrl(key, tenantId);
      res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }
);

// GET /api/v1/platform/files/download/:key(*) - Secure view/download endpoint
router.get(
  '/files/download/:key(*)',
  requireAnyPermission(['patients.read', 'laboratory.results.read', 'radiology.worklist.read', 'settings.update']),
  async (req, res, next) => {
    try {
      let key: string;
      try {
        key = decodeURIComponent(req.params.key);
      } catch {
        throw AppError.badRequest('Malformed file key');
      }
      const tenantId = req.tenantId!;

      // Reject backslashes, null bytes, traversal segments, and cross-tenant keys
      if (
        !key ||
        key.includes('\0') ||
        key.includes('\\') ||
        key.split('/').some((seg) => seg === '..' || seg === '.') ||
        !key.startsWith(`tenants/${tenantId}/`)
      ) {
        await authService.logSecurityEvent(
          tenantId,
          'file.cross_tenant_denied',
          req.user?.userId,
          req.ip,
          req.headers['user-agent'] as string,
          { key }
        );
        throw AppError.forbidden('Access denied: File does not belong to your organization');
      }

      const file = storageService.getFile(key);
      if (!file) {
        throw AppError.notFound('File not found or has been removed');
      }

      await authService.logSecurityEvent(
        tenantId,
        'file.downloaded',
        req.user?.userId,
        req.ip,
        req.headers['user-agent'] as string,
        { key }
      );

      res.setHeader('Content-Type', file.meta.mimeType || 'application/octet-stream');
      res.setHeader('Content-Length', file.buffer.length);
      res.setHeader('Content-Disposition', `inline; filename="${file.meta.originalName}"`);
      res.send(file.buffer);
    } catch (err) {
      next(err);
    }
  }
);

// ==========================================
// 2. NOTIFICATIONS ENDPOINTS
// ==========================================

const SendNotificationSchema = z.object({
  recipientId: z.string().min(1),
  recipientContact: z.string().optional(),
  title: z.string().min(1),
  message: z.string().min(1),
  channel: z.enum(['IN_APP', 'EMAIL', 'SMS', 'WHATSAPP']),
  priority: z.enum(['LOW', 'NORMAL', 'HIGH', 'CRITICAL']).optional(),
  metadata: z.record(z.any()).optional(),
});

router.post(
  '/notifications/send',
  requireAnyPermission(['notifications.send', 'settings.update', 'scheduling.appointments.update']),
  async (req, res, next) => {
    try {
      const input = SendNotificationSchema.parse(req.body);
      const tenantId = req.tenantId!;

      // Validate recipient belongs to the same tenant
      const recipient = await prisma.user.findFirst({
        where: { id: input.recipientId, tenantId },
        select: { id: true, email: true },
      });
      if (!recipient) {
        throw AppError.forbidden('Recipient user does not belong to your organization.');
      }

      const payload: NotificationPayload = {
        tenantId,
        ...input,
        recipientContact:
          input.recipientContact || (input.channel === 'EMAIL' ? recipient.email || undefined : undefined),
      } as any;

      const result = await notificationService.dispatch(payload);
      res.status(201).json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }
);

router.get('/notifications', async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const requestedRecipient = req.query.recipientId as string | undefined;
    const canManageAll =
      req.user!.permissions?.includes('*') ||
      req.user!.permissions?.includes('settings.update') ||
      req.user!.permissions?.includes('notifications.manage');
    if (requestedRecipient && requestedRecipient !== req.user!.userId && !canManageAll) {
      throw AppError.forbidden('Cannot view another user’s private notifications.');
    }
    const recipientId = requestedRecipient || req.user!.userId;
    const unreadOnly = req.query.unreadOnly === 'true';

    const list = await notificationService.getInAppNotifications(tenantId, recipientId, unreadOnly);
    res.json({ success: true, data: list });
  } catch (err) {
    next(err);
  }
});

router.get('/notifications/unread-count', async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const requestedRecipient = req.query.recipientId as string | undefined;
    const canManageAll =
      req.user!.permissions?.includes('*') ||
      req.user!.permissions?.includes('settings.update') ||
      req.user!.permissions?.includes('notifications.manage');
    if (requestedRecipient && requestedRecipient !== req.user!.userId && !canManageAll) {
      throw AppError.forbidden('Cannot view another user’s notification count.');
    }
    const recipientId = requestedRecipient || req.user!.userId;

    const count = await notificationService.getUnreadCount(tenantId, recipientId);
    res.json({ success: true, data: { unreadCount: count } });
  } catch (err) {
    next(err);
  }
});

router.put('/notifications/:id/read', async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const notifId = req.params.id;
    const canManageAll =
      req.user!.permissions?.includes('*') ||
      req.user!.permissions?.includes('settings.update') ||
      req.user!.permissions?.includes('notifications.manage');

    const success = await notificationService.markAsRead(
      tenantId,
      notifId,
      canManageAll ? undefined : req.user!.userId
    );
    if (!success) {
      throw AppError.notFound('Notification not found or access denied');
    }

    res.json({ success: true, message: 'Notification marked as read' });
  } catch (err) {
    next(err);
  }
});

router.get(
  '/notifications/simulator-outbox',
  requireAnyPermission(['notifications.manage', 'settings.update']),
  async (req, res, next) => {
    try {
      const tenantId = req.tenantId!;
      const logs = await notificationService.getSimulatorOutbox(tenantId);
      res.json({ success: true, data: logs });
    } catch (err) {
      next(err);
    }
  }
);

// ==========================================
// 3. CSV IMPORT ENDPOINTS
// ==========================================

const CsvImportSchema = z.object({
  domain: z.enum(['patients', 'items', 'tariffs', 'staff']),
  csvContent: z.string().min(1),
  hospitalId: z.string().optional(),
});

router.post('/import/validate', requireAnyPermission(['settings.update', 'enterprise.modules.manage', 'enterprise.manage']), async (req, res, next) => {
  try {
    const { domain, csvContent } = CsvImportSchema.parse(req.body);
    const report = csvImportService.validateCsv(domain as ImportDomain, csvContent);
    res.json({ success: true, data: report });
  } catch (err) {
    next(err);
  }
});

router.post('/import/commit', requireAnyPermission(['settings.update', 'enterprise.modules.manage', 'enterprise.manage']), async (req, res, next) => {
  try {
    const { domain, csvContent, hospitalId } = CsvImportSchema.parse(req.body);
    const tenantId = req.tenantId!;

    let targetHospitalId = hospitalId;
    if (!targetHospitalId) {
      const hosp = await req.prismaTenant.hospital.findFirst({ where: { tenantId } });
      targetHospitalId = hosp?.id;
    }

    if (!targetHospitalId) {
      throw AppError.badRequest('Hospital ID required for CSV commit');
    }

    const report = csvImportService.validateCsv(domain as ImportDomain, csvContent);

    if (report.validRecords.length === 0) {
      throw AppError.badRequest('Cannot commit CSV: 0 valid records found in payload');
    }
    if (report.invalidRows > 0) {
      throw AppError.badRequest(
        `Cannot commit CSV with ${report.invalidRows} invalid row(s). Fix validation errors first.`
      );
    }

    const importedCount = await csvImportService.commitImport(
      req.prismaTenant,
      tenantId,
      targetHospitalId,
      domain as ImportDomain,
      report.validRecords
    );

    await req.prismaTenant.auditLog.create({
      data: {
        userId: req.user?.userId,
        action: 'CSV_IMPORT_COMMITTED',
        entity: 'CsvImport',
        entityId: domain,
        after: {
          domain,
          hospitalId: targetHospitalId,
          totalRows: report.totalRows,
          importedCount,
        },
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      },
    });

    res.json({
      success: true,
      message: `Successfully imported ${importedCount} ${domain} records`,
      data: {
        domain,
        totalRows: report.totalRows,
        importedCount,
        invalidCount: report.invalidRows,
        errors: report.errors,
      },
    });
  } catch (err) {
    next(err);
  }
});

// ==========================================
// 4. PDF ENGINE & PRINT TEMPLATES
// ==========================================

router.get('/print/templates', (req, res) => {
  res.json({
    success: true,
    data: [
      { id: 'invoice', name: 'Tax Invoice', category: 'financial', description: 'Itemized charges, GST, balance' },
      { id: 'receipt', name: 'Payment Receipt', category: 'financial', description: 'Cashier payment acknowledgment' },
      { id: 'prescription', name: 'Medical Prescription (Rx)', category: 'clinical', description: 'Doctor Rx with medication table' },
      { id: 'lab_report', name: 'Laboratory Investigation Report', category: 'diagnostic', description: 'Parameters with reference ranges' },
      { id: 'radiology_report', name: 'Radiology & Imaging Report', category: 'diagnostic', description: 'Modality, findings, impression' },
      { id: 'discharge_summary', name: 'Inpatient Discharge Summary', category: 'clinical', description: 'Hospital course, diagnosis, discharge Rx' },
      { id: 'wristband', name: 'Patient Identification Wristband', category: 'clinical', description: 'MRN, barcode, allergy flag' },
      { id: 'barcode_label', name: 'Specimen Barcode Label', category: 'diagnostic', description: 'Sample ID barcode for blood tubes' },
    ],
  });
});

const PrintGenerateSchema = z.object({
  template: z.enum([
    'invoice',
    'receipt',
    'prescription',
    'lab_report',
    'radiology_report',
    'discharge_summary',
    'wristband',
    'barcode_label',
  ]),
  hospitalName: z.string().optional(),
  hospitalAddress: z.string().optional(),
  data: z.record(z.any()),
  returnFormat: z.enum(['buffer', 'base64']).optional().default('base64'),
});

router.post(
  '/print/generate',
  requireAnyPermission([
    'billing.bills.read',
    'opd.consultation.read',
    'laboratory.results.read',
    'radiology.worklist.read',
    'ipd.admissions.read',
    'settings.update',
  ]),
  async (req, res, next) => {
    try {
      const input = PrintGenerateSchema.parse(req.body);

      if (input.template === 'radiology_report') {
        const enabled = await entitlementService.isModuleEnabled(req.tenantId!, 'radiology');
        if (!enabled) return next(AppError.moduleNotEnabled('radiology'));
      }
      if (input.template === 'lab_report') {
        const enabled = await entitlementService.isModuleEnabled(req.tenantId!, 'laboratory');
        if (!enabled) return next(AppError.moduleNotEnabled('laboratory'));
      }

      // Header always comes from the hospital's own profile, never from the browser.
      const profile = await getHospitalProfile(req);
      const pdfBuffer = await pdfEngine.generatePdf({
        template: input.template as PdfTemplateType,
        hospitalName: profile.name,
        hospitalAddress: [profile.address, profile.phone ? `Ph: ${profile.phone}` : '', profile.gstin ? `GSTIN: ${profile.gstin}` : '']
          .filter(Boolean)
          .join(' | '),
        data: input.data,
      });

      if (input.returnFormat === 'buffer' || req.query.download === 'true') {
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="${input.template}-${Date.now()}.pdf"`);
        return res.send(pdfBuffer);
      }

      res.json({
        success: true,
        data: {
          template: input.template,
          sizeBytes: pdfBuffer.length,
          base64: pdfBuffer.toString('base64'),
        },
      });
    } catch (err) {
      next(err);
    }
  });

// ==========================================
// 5. WORKER JOBS (BULLMQ + SIMULATOR)
// ==========================================

const EnqueueJobSchema = z.object({
  jobType: z.enum(['reminders', 'notifications', 'report_generation', 'outbox_relay', 'scheduled_exports']),
  payload: z.record(z.any()),
});

router.post(
  '/jobs/enqueue',
  requireAnyPermission(['settings.update', 'analytics.view']),
  async (req, res, next) => {
    try {
      const { jobType, payload } = EnqueueJobSchema.parse(req.body);
      const tenantId = req.tenantId!;

      const job = await workerQueue.enqueue(jobType as JobType, tenantId, payload);
      res.status(202).json({ success: true, data: job });
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  '/jobs/:id',
  requireAnyPermission(['settings.update', 'analytics.view']),
  async (req, res, next) => {
    try {
      const job = await workerQueue.getJobStatus(req.params.id);
      if (!job || !job.tenantId || job.tenantId !== req.tenantId) {
        throw AppError.notFound('Job not found');
      }

      res.json({ success: true, data: job });
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  '/jobs',
  requireAnyPermission(['settings.update', 'analytics.view']),
  async (req, res, next) => {
    try {
      const jobs = await workerQueue.listJobs(req.tenantId);
      res.json({ success: true, data: jobs, isSimulator: workerQueue.isSimulator() });
    } catch (err) {
      next(err);
    }
  }
);

// ==========================================
// 6. SIDEBAR LIVE BADGES (REAL API DATA)
// ==========================================

export async function invalidateSidebarBadgesCache(tenantId?: string): Promise<void> {
  if (tenantId) {
    await invalidateTenantCache(tenantId, 'dashboard:sidebar-badges');
  }
}

router.get('/sidebar-badges', async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const branchId = req.branchId || (req.user as any)?.branchId;
    // A doctor with a doctor type sees their own waiting patients, like the queue page they open
    const ownQueueUserId = req.doctorAccess ? req.user!.userId : null;

    const { data: payload } = await getOrSetTenantCache({
      tenantId,
      namespace: 'dashboard:sidebar-badges',
      key: `${branchId || 'all'}${ownQueueUserId ? `:doctor:${ownQueueUserId}` : ''}`,
      ttlSeconds: CACHE_TTL.SIDEBAR_BADGES_SECONDS,
      loader: async () => {
        const queuePromise = resolveHospitalTimeZone(req, branchId)
          .then((tz) => {
            const today = new Date(`${todayInTimeZone(tz)}T00:00:00.000Z`);
            const whereClause: any = {
              status: 'WAITING',
              queueDate: today,
            };
            if (branchId) whereClause.branchId = branchId;
            if (ownQueueUserId) whereClause.doctor = { userId: ownQueueUserId };
            return req.prismaTenant.queue.count({ where: whereClause });
          })
          .catch((err: any) => {
            console.error('Failed to count queue badge:', err.message);
            return null;
          });

        const labPromise = req.prismaTenant.investigationOrderItem
          .count({
            where: {
              category: 'LABORATORY',
              status: { in: ['ORDERED', 'SAMPLE_COLLECTED'] },
              order: {
                tenantId,
                ...(branchId ? { encounter: { branchId } } : {}),
              },
            },
          })
          .catch((err: any) => {
            console.error('Failed to count lab badge:', err.message);
            return null;
          });

        const emergencyPromise = req.prismaTenant.encounter
          .count({
            where: {
              tenantId,
              type: 'EMERGENCY',
              status: { in: ['OPEN', 'IN_PROGRESS', 'WAITING'] },
              admission: { is: null },
              ...(branchId ? { branchId } : {}),
            },
          })
          .catch((err: any) => {
            console.error('Failed to count emergency badge:', err.message);
            return null;
          });

        const criticalLedgerPromise = Promise.all([
          req.prismaTenant.criticalResult.findMany({
            where: { tenantId, status: 'PENDING' },
            include: {
              patient: { select: { id: true, firstName: true, lastName: true, mrn: true } },
              orderItem: { select: { testName: true, labSample: { select: { sampleId: true } } } },
            },
            orderBy: { createdAt: 'desc' },
            take: 15,
          }),
          req.prismaTenant.patientAlert.findMany({
            where: {
              isActive: true,
              description: { startsWith: 'NEWS2 ' },
              patient: { tenantId },
            },
            include: {
              patient: {
                select: {
                  id: true,
                  firstName: true,
                  lastName: true,
                  mrn: true,
                  admissions: {
                    where: { status: { in: ['ADMITTED', 'TRANSFERRED', 'DISCHARGE_PLANNED'] } },
                    select: { id: true },
                    take: 1,
                  },
                },
              },
            },
            orderBy: { createdAt: 'desc' },
            take: 15,
          }),
        ])
          .then(async ([critRows, rawNews2Rows]) => {
            // Reconcile any pre-existing stale NEWS2 alerts where the patient's latest assessment is already < 7
            let news2Rows = rawNews2Rows;
            if (rawNews2Rows.length > 0) {
              const patientIds: string[] = Array.from(
                new Set(rawNews2Rows.map((a: any) => String(a.patientId || '')).filter(Boolean))
              );
              const [latestNursingList, latestOpdVitalsList] = await Promise.all([
                req.prismaTenant.nursingAssessment
                  .findMany({
                    where: { admission: { tenantId, patientId: { in: patientIds } } },
                    select: { news2Score: true, news2Risk: true, createdAt: true, admission: { select: { patientId: true } } },
                    orderBy: { createdAt: 'desc' },
                  })
                  .catch(() => []),
                req.prismaTenant.patientVitalsAssessment
                  .findMany({
                    where: { tenantId, patientId: { in: patientIds }, news2Score: { not: null } },
                    select: { patientId: true, news2Score: true, news2Risk: true, createdAt: true },
                    orderBy: { createdAt: 'desc' },
                  })
                  .catch(() => []),
              ]);

              const latestByPatient = new Map<string, { score: number; risk: string | null; at: number }>();
              for (const n of latestNursingList as any[]) {
                const pid = n.admission?.patientId;
                if (!pid || n.news2Score === null || n.news2Score === undefined) continue;
                const at = new Date(n.createdAt).getTime();
                const prev = latestByPatient.get(pid);
                if (!prev || at > prev.at) {
                  latestByPatient.set(pid, { score: Number(n.news2Score), risk: n.news2Risk, at });
                }
              }
              for (const v of latestOpdVitalsList as any[]) {
                const pid = v.patientId;
                if (!pid || v.news2Score === null || v.news2Score === undefined) continue;
                const at = new Date(v.createdAt).getTime();
                const prev = latestByPatient.get(pid);
                if (!prev || at > prev.at) {
                  latestByPatient.set(pid, { score: Number(v.news2Score), risk: v.news2Risk, at });
                }
              }

              const stalePatientIds = patientIds.filter((pid) => {
                const latest = latestByPatient.get(pid);
                return latest && latest.score < 7 && String(latest.risk || '').toUpperCase() !== 'HIGH';
              });

              if (stalePatientIds.length > 0) {
                await req.prismaTenant.patientAlert
                  .updateMany({
                    where: {
                      patientId: { in: stalePatientIds },
                      isActive: true,
                      description: { contains: 'NEWS2', mode: 'insensitive' },
                    },
                    data: { isActive: false },
                  })
                  .catch(() => {});
                await Promise.all(
                  stalePatientIds.map((pid) =>
                    notificationService.resolveByPatientId(tenantId, pid, 'NEWS2').catch(() => 0)
                  )
                );
                const staleSet = new Set(stalePatientIds);
                news2Rows = rawNews2Rows.filter((a: any) => !staleSet.has(a.patientId));
              }
            }

            const items = [
              ...critRows.map((c: any) => ({
                id: c.id,
                sourceType: 'LAB_CRITICAL',
                sourceRecord: c.orderItem?.labSample?.sampleId || c.orderItem?.testName || 'Lab Result',
                patientId: c.patientId,
                patientName: c.patient ? `${c.patient.firstName} ${c.patient.lastName}`.trim() : 'Patient',
                patientMrn: c.patient?.mrn || 'N/A',
                severity: 'CRITICAL',
                title: `Critical Lab: ${c.orderItem?.testName || 'Result'} (${c.resultValue})`,
                createdAt: c.createdAt,
                deepLink: '/laboratory',
              })),
              ...news2Rows.map((a: any) => {
                const admId = a.patient?.admissions?.[0]?.id;
                return {
                  id: a.id,
                  sourceType: 'NEWS2',
                  sourceRecord: a.description?.split(':')[0] || 'NEWS2 Escalation',
                  patientId: a.patientId,
                  patientName: a.patient ? `${a.patient.firstName} ${a.patient.lastName}`.trim() : 'Patient',
                  patientMrn: a.patient?.mrn || 'N/A',
                  severity: a.severity || 'HIGH',
                  title: a.description,
                  createdAt: a.createdAt,
                  deepLink: admId ? `/ipd/chart/${admId}` : `/patients/${a.patientId}`,
                };
              }),
            ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
            const visibleItems = items.slice(0, 15);
            return { count: visibleItems.length, totalCount: items.length, items: visibleItems };
          })
          .catch(() => ({ count: 0, items: [] }));

        const [queueCount, labCount, emergencyCount, criticalLedger] = await Promise.all([
          queuePromise,
          labPromise,
          emergencyPromise,
          criticalLedgerPromise,
        ]);

        return {
          queue: queueCount,
          lab: labCount,
          emergency: emergencyCount,
          criticalAlerts: criticalLedger.count,
          alertItems: criticalLedger.items,
        };
      },
    });

    res.json({
      success: true,
      data: payload,
    });
  } catch (err) {
    next(err);
  }
});

// ==========================================
// 7. HOSPITAL AUDIT LOGS & INTEGRATIONS STATUS
// ==========================================

router.get('/audit-logs', requireAnyPermission(['audit.read', 'settings.update']), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { action, entity, search, limit, page, sortOrder } = req.query as Record<string, string>;
    const take = Math.min(200, Math.max(10, parseInt(limit || '50', 10) || 50));
    const pageNum = Math.max(1, parseInt(page || '1', 10) || 1);
    const skip = (pageNum - 1) * take;
    const orderDir = sortOrder?.toLowerCase() === 'asc' ? 'asc' : 'desc';

    const where: any = { tenantId };
    if (action) {
      const normalizedAction = action.trim().replace(/\s+/g, '_');
      where.OR = [
        ...(where.OR || []),
      ];
      where.AND = [
        ...(where.AND || []),
        {
          OR: [
            { action: { contains: action.trim(), mode: 'insensitive' } },
            { action: { contains: normalizedAction, mode: 'insensitive' } },
          ],
        },
      ];
    }
    if (entity) where.entity = { contains: entity.trim(), mode: 'insensitive' };

    const rawSearch = (search || '').trim();
    const normSearch = rawSearch.replace(/\s+/g, '_');

    let matchedLogs: any[];
    let totalCount: number;

    if (rawSearch) {
      // Include actor user matches AND JSON metadata matches (claimNumber, billNumber, sampleId, remarks)
      const matchingUsers = await req.prismaTenant.user.findMany({
        where: {
          tenantId,
          OR: [
            { firstName: { contains: rawSearch, mode: 'insensitive' } },
            { lastName: { contains: rawSearch, mode: 'insensitive' } },
            { email: { contains: rawSearch, mode: 'insensitive' } },
          ],
        },
        select: { id: true },
        take: 25,
      });
      const matchedUserIds = matchingUsers.map((u: any) => u.id);

      const candidateLogs = await req.prismaTenant.auditLog.findMany({
        where,
        orderBy: { createdAt: orderDir },
        take: 500,
      });

      const qLower = rawSearch.toLowerCase();
      const qNorm = normSearch.toLowerCase();
      const userIdSet = new Set(matchedUserIds);

      const filtered = candidateLogs.filter((l: any) => {
        const hay = [
          l.action,
          String(l.action || '').replace(/_/g, ' '),
          l.entity,
          l.entityId,
          l.after ? JSON.stringify(l.after) : '',
          l.before ? JSON.stringify(l.before) : '',
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return (
          hay.includes(qLower) ||
          hay.includes(qNorm) ||
          (l.userId && userIdSet.has(l.userId))
        );
      });

      totalCount = filtered.length;
      matchedLogs = filtered.slice(skip, skip + take);
    } else {
      const [logs, total] = await Promise.all([
        req.prismaTenant.auditLog.findMany({
          where,
          orderBy: { createdAt: orderDir },
          skip,
          take,
        }),
        req.prismaTenant.auditLog.count({ where }),
      ]);
      matchedLogs = logs;
      totalCount = total;
    }

    const userIds = Array.from(new Set(matchedLogs.map((l: any) => l.userId).filter(Boolean))) as string[];
    const users = userIds.length
      ? await req.prismaTenant.user.findMany({
        where: { tenantId, id: { in: userIds } },
        select: { id: true, firstName: true, lastName: true, email: true },
      })
      : [];
    const userMap = new Map(users.map((u: any) => [u.id, `${u.firstName} ${u.lastName}`.trim() || u.email]));

    const summarizeAfter = (after: any): string | null => {
      if (!after || typeof after !== 'object') return null;
      const parts: string[] = [];
      if (after.requiredPermission) parts.push(`Denied: missing ${String(after.requiredPermission)}`);
      else if (Array.isArray(after.requiredAnyPermission) && after.requiredAnyPermission.length > 0) {
        parts.push(`Denied: requires ${after.requiredAnyPermission.join(' or ')}`);
      }
      if (after.path) parts.push(`Route: ${String(after.path)}`);
      if (after.reason) parts.push(`Reason: ${String(after.reason)}`);
      if (after.errorMessage) parts.push(String(after.errorMessage));
      if (after.claimNumber) parts.push(String(after.claimNumber));
      if (after.billNumber) parts.push(`Bill ${after.billNumber}`);
      if (after.mrn) parts.push(`MRN ${after.mrn}`);
      if (after.status) parts.push(String(after.status).replace(/_/g, ' '));
      if (after.settledAmount != null) parts.push(`₹${Number(after.settledAmount).toFixed(2)}`);
      else if (after.approvedAmount != null) parts.push(`Approved ₹${Number(after.approvedAmount).toFixed(2)}`);
      return parts.length > 0 ? parts.join(' • ') : null;
    };

    res.json({
      success: true,
      data: matchedLogs.map((l: any) => ({
        id: l.id,
        action: l.action,
        entity: l.entity,
        entityId: l.entityId,
        actorName: l.userId ? userMap.get(l.userId) || 'Staff User' : 'System',
        ipAddress: l.ipAddress || null,
        details: summarizeAfter(l.after),
        createdAt: l.createdAt,
      })),
      pagination: {
        page: pageNum,
        limit: take,
        total: totalCount,
        totalPages: Math.max(1, Math.ceil(totalCount / take)),
      },
    });
  } catch (err) {
    next(err);
  }
});

router.get('/integration-channels', async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const hospitalId = req.hospitalId || (req.user as any)?.hospitalId;
    const { data: channels } = await getOrSetTenantCache({
      tenantId,
      namespace: 'platform:integration-channels',
      key: String(hospitalId || 'default'),
      ttlSeconds: 60,
      loader: async () => {
        const items = await listTenantIntegrations(req.prismaTenant, tenantId, hospitalId);
        const isReady = (id: string) => {
          const item = items.find((i: any) => i.id === id);
          return Boolean(item && (item.status === 'ACTIVE' || item.status === 'CONFIGURED'));
        };
        return {
          whatsapp: isReady('whatsapp'),
          sms: isReady('sms'),
          email: isReady('smtp'),
          payment: isReady('razorpay'),
          abha: isReady('abdm'),
          pacs: isReady('pacs'),
        };
      },
    });
    res.json({ success: true, data: channels });
  } catch (err) {
    next(err);
  }
});

router.get('/integrations', requireAnyPermission(['settings.update', 'audit.read']), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const hospitalId = req.hospitalId || (req.user as any)?.hospitalId;
    const integrations = await listTenantIntegrations(req.prismaTenant, tenantId, hospitalId);
    res.json({ success: true, data: integrations });
  } catch (err) {
    next(err);
  }
});

router.put('/integrations/:id', requireAnyPermission(['settings.update']), async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isSupportedIntegrationId(id)) {
      return next(AppError.badRequest(`Unsupported integration: ${id}`));
    }
    const tenantId = req.tenantId!;
    const hospitalId = req.hospitalId || (req.user as any)?.hospitalId;
    const configPayload = z.record(z.string(), z.string()).parse(req.body?.config ?? req.body ?? {});

    await saveTenantIntegrationConfig(req.prismaTenant, tenantId, id, configPayload, hospitalId);
    if (id === 'pacs') {
      invalidatePacsConfigCache(tenantId);
    }

    await prisma.auditLog
      .create({
        data: {
          tenantId,
          userId: req.user?.userId,
          action: 'INTEGRATION_CONFIG_UPDATED',
          entity: 'Integration',
          entityId: id,
          after: { integrationId: id, updatedKeys: Object.keys(configPayload) },
        },
      })
      .catch(() => { });

    const updated = await listTenantIntegrations(req.prismaTenant, tenantId, hospitalId);
    res.json({
      success: true,
      message: 'Integration settings saved securely.',
      data: updated.find((x) => x.id === id) || null,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/integrations/:id/test', requireAnyPermission(['settings.update']), async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isSupportedIntegrationId(id)) {
      return next(AppError.badRequest(`Unsupported integration: ${id}`));
    }
    const tenantId = req.tenantId!;
    const hospitalId = req.hospitalId || (req.user as any)?.hospitalId;
    const result = await testTenantIntegration(req.prismaTenant, tenantId, id, hospitalId);
    const updated = await listTenantIntegrations(req.prismaTenant, tenantId, hospitalId);
    res.json({
      success: true,
      data: {
        result,
        integration: updated.find((x) => x.id === id) || null,
      },
    });
  } catch (err) {
    next(err);
  }
});

export default router;
