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
        select: { id: true },
      });
      if (!recipient) {
        throw AppError.forbidden('Recipient user does not belong to your organization.');
      }

      const payload: NotificationPayload = {
        tenantId,
        ...input,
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

    const importedCount = await csvImportService.commitImport(
      req.prismaTenant,
      tenantId,
      targetHospitalId,
      domain as ImportDomain,
      report.validRecords
    );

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

const sidebarBadgesCache = new Map<string, { data: any; expiresAt: number }>();
const SIDEBAR_BADGES_TTL_MS = 2_000;

export function invalidateSidebarBadgesCache(tenantId?: string) {
  if (!tenantId) {
    sidebarBadgesCache.clear();
    return;
  }
  for (const key of sidebarBadgesCache.keys()) {
    if (key.startsWith(`${tenantId}:`)) sidebarBadgesCache.delete(key);
  }
}

router.get('/sidebar-badges', async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const branchId = req.branchId || (req.user as any)?.branchId;
    const cacheKey = `${tenantId}:${branchId || 'all'}`;

    if (process.env.NODE_ENV !== 'test') {
      const cached = sidebarBadgesCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        return res.json({ success: true, data: cached.data });
      }
    }

    const queuePromise = resolveHospitalTimeZone(req, branchId)
      .then((tz) => {
        const today = new Date(`${todayInTimeZone(tz)}T00:00:00.000Z`);
        const whereClause: any = {
          status: { in: ['WAITING', 'CALLED'] },
          queueDate: today,
        };
        if (branchId) whereClause.branchId = branchId;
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
          order: {
            tenantId,
            status: 'ORDERED',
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
          status: { in: ['OPEN', 'IN_PROGRESS'] },
          admission: { is: null },
          ...(branchId ? { branchId } : {}),
        },
      })
      .catch((err: any) => {
        console.error('Failed to count emergency badge:', err.message);
        return null;
      });

    const criticalPromise = getUnacknowledgedCriticalAlertsCount(tenantId, req.prismaTenant).catch(
      (err: any) => {
        console.error('Failed to count critical alerts badge:', err.message);
        return 0;
      }
    );

    const [queueCount, labCount, emergencyCount, criticalAlertsCount] = await Promise.all([
      queuePromise,
      labPromise,
      emergencyPromise,
      criticalPromise,
    ]);

    const payload = {
      queue: queueCount,
      lab: labCount,
      emergency: emergencyCount,
      criticalAlerts: criticalAlertsCount,
    };

    if (process.env.NODE_ENV !== 'test') {
      sidebarBadgesCache.set(cacheKey, { data: payload, expiresAt: Date.now() + SIDEBAR_BADGES_TTL_MS });
    }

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
    const { action, entity, search, limit } = req.query as Record<string, string>;
    const take = Math.min(200, Math.max(10, parseInt(limit || '100', 10) || 100));

    const where: any = { tenantId };
    if (action) where.action = { contains: action, mode: 'insensitive' };
    if (entity) where.entity = { contains: entity, mode: 'insensitive' };
    if (search) {
      where.OR = [
        { action: { contains: search, mode: 'insensitive' } },
        { entity: { contains: search, mode: 'insensitive' } },
        { entityId: { contains: search, mode: 'insensitive' } },
      ];
    }

    const logs = await req.prismaTenant.auditLog.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take,
    });

    const userIds = Array.from(new Set(logs.map((l: any) => l.userId).filter(Boolean))) as string[];
    const users = userIds.length
      ? await req.prismaTenant.user.findMany({
          where: { tenantId, id: { in: userIds } },
          select: { id: true, firstName: true, lastName: true, email: true },
        })
      : [];
    const userMap = new Map(users.map((u: any) => [u.id, `${u.firstName} ${u.lastName}`.trim() || u.email]));

    res.json({
      success: true,
      data: logs.map((l: any) => ({
        id: l.id,
        action: l.action,
        entity: l.entity,
        entityId: l.entityId,
        actorName: l.userId ? userMap.get(l.userId) || 'Staff User' : 'System',
        ipAddress: l.ipAddress || null,
        createdAt: l.createdAt,
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.get('/integrations', requireAnyPermission(['settings.update', 'audit.read']), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const hospitalId = req.hospitalId || (req.user as any)?.hospitalId;

    const [hospSettings, sysSettings] = await Promise.all([
      hospitalId
        ? req.prismaTenant.hospitalSetting.findMany({ where: { hospitalId } })
        : Promise.resolve([]),
      req.prismaTenant.systemSetting.findMany({ where: { tenantId } }),
    ]);

    const settingMap = new Map<string, string>();
    for (const s of sysSettings) settingMap.set(s.key, s.value);
    for (const s of hospSettings) settingMap.set(s.key, s.value);

    const pacsUrl = settingMap.get('PACS_VIEWER_URL') || process.env.PACS_VIEWER_URL || '';
    const smtpConfigured = Boolean(process.env.SMTP_HOST && process.env.SMTP_USER);
    const smsConfigured = Boolean(process.env.TWILIO_ACCOUNT_SID || process.env.SMS_API_KEY);
    const razorpayConfigured = Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);
    const abdmConfigured = Boolean(process.env.ABDM_CLIENT_ID && process.env.ABDM_CLIENT_SECRET);
    const s3Configured = Boolean(process.env.S3_BUCKET && (process.env.AWS_ACCESS_KEY_ID || process.env.S3_ENDPOINT));

    const integrations = [
      {
        id: 'pacs',
        name: 'PACS / DICOM Viewer',
        category: 'Diagnostics',
        status: pacsUrl ? 'CONFIGURED' : 'NOT_CONFIGURED',
        endpoint: pacsUrl ? 'Configured' : null,
        notes: pacsUrl ? 'PACS viewer URL is set for radiology studies.' : 'Set PACS_VIEWER_URL in Hospital Settings to launch external DICOM viewers.',
      },
      {
        id: 'razorpay',
        name: 'Payment Gateway (Razorpay)',
        category: 'Billing & Payments',
        status: razorpayConfigured ? 'CONFIGURED' : 'NOT_CONFIGURED',
        endpoint: razorpayConfigured ? 'API Key + Webhook Secret Configured' : null,
        notes: razorpayConfigured ? 'Online payment links and webhook verification active.' : 'Configure RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in server environment.',
      },
      {
        id: 'smtp',
        name: 'Email (SMTP)',
        category: 'Notifications',
        status: smtpConfigured ? 'CONFIGURED' : 'NOT_CONFIGURED',
        endpoint: smtpConfigured ? process.env.SMTP_HOST || 'SMTP Configured' : null,
        notes: smtpConfigured ? 'Outbound transactional email delivery enabled.' : 'Configure SMTP_HOST, SMTP_USER, and SMTP_PASS for password reset & report emails.',
      },
      {
        id: 'sms',
        name: 'SMS & WhatsApp Gateway',
        category: 'Notifications',
        status: smsConfigured ? 'CONFIGURED' : 'NOT_CONFIGURED',
        endpoint: null,
        notes: smsConfigured ? 'Appointment reminders and OTP delivery active.' : 'Configure SMS/WhatsApp provider credentials in server environment.',
      },
      {
        id: 'abdm',
        name: 'ABDM / ABHA Health ID',
        category: 'National Health Stack',
        status: abdmConfigured ? 'CONFIGURED' : 'DEFERRED',
        endpoint: null,
        notes: abdmConfigured ? 'ABHA verification and health record exchange enabled.' : 'ABDM sandbox/production client credentials pending.',
      },
      {
        id: 'fhir',
        name: 'FHIR R4 DiagnosticReport API',
        category: 'Interoperability',
        status: 'ACTIVE',
        endpoint: '/api/v1/fhir/DiagnosticReport',
        notes: 'Verified lab & radiology reports exposed via authenticated FHIR R4 endpoint.',
      },
      {
        id: 's3',
        name: 'Object Storage (S3)',
        category: 'Storage',
        status: s3Configured ? 'CONFIGURED' : 'LOCAL_FALLBACK',
        endpoint: s3Configured ? process.env.S3_BUCKET || 'S3 Bucket' : 'Local Disk Storage',
        notes: s3Configured ? 'Encrypted S3 object storage active.' : 'Using local disk storage; configure S3_BUCKET for cloud object storage.',
      },
    ];

    res.json({ success: true, data: integrations });
  } catch (err) {
    next(err);
  }
});

export default router;
