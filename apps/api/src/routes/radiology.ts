import { Router } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { authenticateToken, requireModule, requirePermission, requireAnyPermission } from '../middleware/auth';
import { validateSafeExternalUrl } from '../utils/urlSafety';
import { AppError } from '../utils/errors';
import { buildPaginationMeta, parsePagination } from '../utils/pagination';
import { assertTenantOwnership } from '../utils/tenantOwnership';
import { chargeCaptureService } from '../services/chargeCaptureService';
import { resolveOrderEncounter } from '../services/admissionService';
import { storageService } from '../services/storage';
import { roundMoney } from '../utils/money';
import { notificationService } from '../services/notifications';
import { invalidateAnalyticsCache } from '../services/analyticsService';
import { invalidateTenantCache } from '../utils/tenantCache';
import { lockForTransaction } from '../services/admissionService';
import {
  findOrderIdempotencyReplay,
  recordOrderIdempotencyKey,
  assertRepeatAllowedOrReject,
  appendRepeatReasonNote,
} from '../utils/orderDeduplication';
import { decryptIntegrationSecrets } from '../utils/tenantIntegrations';
import multer from 'multer';

const imageUpload = multer({
  limits: { fileSize: 25 * 1024 * 1024 }, // 25MB per image
  fileFilter: (req, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'application/pdf', 'application/dicom'];
    if (allowed.includes(file.mimetype.toLowerCase())) {
      cb(null, true);
    } else {
      cb(new Error(`Invalid file type: ${file.mimetype}. Allowed types: JPG, PNG, PDF, DICOM`));
    }
  },
});

const router = Router();

// Authentication and Module Enforcement
router.use(authenticateToken);
router.use(requireModule('radiology'));

// Validation Schemas
const CreateRadiologyOrderSchema = z.object({
  patientId: z.string().min(1),
  encounterId: z.string().optional(),
  doctorId: z.string().optional(),
  modality: z.string().optional().default('X-RAY'),
  bodyPart: z.string().optional().default('Chest'),
  priority: z.enum(['ROUTINE', 'URGENT', 'STAT']).default('ROUTINE'),
  clinicalIndication: z.string().optional(),
  clinicalNotes: z.string().optional(),
  scheduledTime: z.string().optional(),
  price: z.number().min(0).optional(),
  idempotencyKey: z.string().min(4).max(160).optional(),
  allowRepeat: z.boolean().optional(),
  repeatReason: z.string().trim().max(300).optional(),
  items: z.array(
    z.object({
      testName: z.string().min(1),
      testCode: z.string().optional(),
      modality: z.string().optional().default('X-RAY'),
      price: z.number().min(0).optional(),
    })
  ).optional(),
});

const ScheduleStudySchema = z.object({
  scheduledTime: z.string().or(z.date()),
  notes: z.string().optional(),
});

const EnterReportSchema = z.object({
  indication: z.string().optional(),
  clinicalIndication: z.string().optional(),
  technique: z.string().optional(),
  findings: z.string().min(1, 'Findings are required'),
  impression: z.string().min(1, 'Impression is required'),
  recommendations: z.string().optional(),
});

function generateStudyNumber(): string {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomInt(1000, 10000);
  return `RAD-${dateStr}-${rand}`;
}

const PACS_CACHE_TTL_MS = 30_000;
const pacsConfigCache = new Map<string, { data: { baseUrl: string | null; isReachable: boolean }; expiresAt: number }>();

export function invalidatePacsConfigCache(tenantId?: string) {
  if (tenantId) pacsConfigCache.delete(tenantId);
  else pacsConfigCache.clear();
}

async function getPacsConfig(prismaTenant: any, tenantId: string): Promise<{ baseUrl: string | null; isReachable: boolean }> {
  const cached = pacsConfigCache.get(tenantId);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.data;
  }
  try {
    const [encSetting, directSetting, hospSetting] = await Promise.all([
      prismaTenant.systemSetting.findFirst({ where: { tenantId, key: 'integration_config:pacs' } }),
      prismaTenant.systemSetting.findFirst({ where: { tenantId, key: 'PACS_VIEWER_URL' } }),
      prismaTenant.hospitalSetting.findFirst({ where: { hospital: { tenantId }, key: 'PACS_VIEWER_URL' } }).catch(() => null),
    ]);
    const decryptedViewer = encSetting?.value ? decryptIntegrationSecrets(encSetting.value).viewerUrl : '';
    const baseUrl =
      (decryptedViewer && decryptedViewer.trim()) ||
      directSetting?.value ||
      hospSetting?.value ||
      process.env.PACS_VIEWER_URL ||
      null;

    let isReachable = false;
    let safeBaseUrl: string | null = null;
    if (baseUrl) {
      try {
        const url = await validateSafeExternalUrl(baseUrl);
        safeBaseUrl = url.toString();
        const controller = new AbortController();
        const id = setTimeout(() => controller.abort(), 1200);
        try {
          const res = await fetch(url.origin, {
            method: 'HEAD',
            signal: controller.signal,
            redirect: 'error',
          });
          if (res.status < 500) isReachable = true;
        } catch {
          isReachable = false;
        } finally {
          clearTimeout(id);
        }
      } catch {
        safeBaseUrl = null;
        isReachable = false;
      }
    }
    const result = { baseUrl: safeBaseUrl, isReachable };
    pacsConfigCache.set(tenantId, { data: result, expiresAt: Date.now() + PACS_CACHE_TTL_MS });
    return result;
  } catch {
    return { baseUrl: null, isReachable: false };
  }
}

// =========================================================================
// 1. WORKLIST & ORDERS
// =========================================================================

// GET /api/v1/radiology/worklist
router.get('/worklist', requirePermission('radiology.worklist.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { modality, status } = req.query;

    const where: any = { tenantId, ...(status ? {} : { status: { not: 'CANCELLED' } }) };
    if (modality && modality !== 'ALL') where.modality = String(modality);
    if (status) where.status = String(status);

    const { page, limit, skip } = parsePagination(req.query, 50, 100);

    const [studies, total, pacs] = await Promise.all([
      req.prismaTenant.radiologyStudy.findMany({
        where,
        select: {
          id: true,
          tenantId: true,
          patientId: true,
          orderItemId: true,
          studyNumber: true,
          modality: true,
          bodyPart: true,
          priority: true,
          pacsReference: true,
          status: true,
          scheduledTime: true,
          performedTime: true,
          notes: true,
          createdAt: true,
          patient: { select: { id: true, mrn: true, firstName: true, lastName: true, gender: true, dateOfBirth: true } },
          orderItem: {
            select: {
              id: true,
              testName: true,
              testCode: true,
              orderedAt: true,
              status: true,
              order: {
                select: {
                  id: true,
                  priority: true,
                  notes: true,
                  createdAt: true,
                  patient: { select: { id: true, mrn: true, firstName: true, lastName: true } },
                  doctor: { select: { id: true, user: { select: { firstName: true, lastName: true } } } },
                },
              },
            },
          },
          report: {
            select: {
              id: true,
              status: true,
              clinicalIndication: true,
              technique: true,
              findings: true,
              impression: true,
              recommendations: true,
              reportedById: true,
              verifiedById: true,
              createdAt: true,
              updatedAt: true,
              reportedBy: { select: { firstName: true, lastName: true } },
              verifiedBy: { select: { firstName: true, lastName: true } },
            },
          },
          images: { select: { id: true, fileName: true, mimeType: true, fileKey: true, fileSize: true, createdAt: true }, orderBy: { createdAt: 'asc' } },
          technician: { select: { firstName: true, lastName: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      req.prismaTenant.radiologyStudy.count({ where }),
      getPacsConfig(req.prismaTenant, tenantId),
    ]);

    const formatIst = (value: Date | string | null | undefined): string | null => {
      if (!value) return null;
      const d = new Date(value);
      if (Number.isNaN(d.getTime())) return null;
      return `${d.toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
      })} IST`;
    };

    const enriched = studies.map((s: any) => {
      let attachmentUrl = null;
      if (s.pacsReference && (s.pacsReference.endsWith('.jpg') || s.pacsReference.endsWith('.png'))) {
        attachmentUrl = s.pacsReference;
      }

      const orderedAt = s.orderItem?.orderedAt || s.orderItem?.order?.createdAt || s.createdAt;
      const resolvedPatient = s.patient || s.orderItem?.order?.patient || null;
      const resolvedPriority = s.priority || s.orderItem?.order?.priority || 'ROUTINE';

      return {
        ...s,
        patient: resolvedPatient,
        priority: resolvedPriority,
        orderedAt,
        orderedAtIST: formatIst(orderedAt),
        report: s.report
          ? {
              ...s.report,
              reportedAt: s.report.createdAt,
              verifiedAt: s.report.status === 'VERIFIED' ? s.report.updatedAt : null,
              reportedByName: s.report.reportedBy
                ? `${s.report.reportedBy.firstName} ${s.report.reportedBy.lastName}`.trim()
                : null,
              reportedByRole: s.report.reportedBy ? 'Lab Technician / Reporter' : null,
              verifiedByName: s.report.verifiedBy
                ? `${s.report.verifiedBy.firstName} ${s.report.verifiedBy.lastName}`.trim()
                : null,
              verifiedByRole: s.report.verifiedBy ? 'Doctor / Verifier' : null,
            }
          : null,
        images: (s.images || []).map((img: any) => ({
          ...img,
          fileUrl: `/api/v1/platform/files/download/${encodeURIComponent(img.fileKey)}`,
        })),
        pacsUrl: pacs.isReachable && pacs.baseUrl ? `${pacs.baseUrl}?studyInstanceUIDs=${s.pacsReference || s.studyNumber || s.id}` : null,
        attachmentUrl,
      };
    });

    res.json({
      success: true,
      data: enriched,
      pacsConfigured: !!pacs.baseUrl,
      pagination: buildPaginationMeta(page, limit, total),
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/radiology/orders (Place Imaging Order + Schedule Study + Charge Capture)
router.post('/orders', requirePermission('radiology.orders.create'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    let hospitalId = req.hospitalId || (req.user as any)?.hospitalId;
    let branchId = req.branchId || (req.user as any)?.branchId;

    const body = CreateRadiologyOrderSchema.parse(req.body);
    await assertTenantOwnership(tenantId, {
      patientId: body.patientId,
      doctorId: body.doctorId,
      encounterId: body.encounterId,
      hospitalId,
      branchId,
    });

    if (!hospitalId || !branchId) {
      const hospital = await req.prismaTenant.hospital.findFirst({ where: { tenantId } });
      if (!hospital) throw AppError.badRequest('No hospital found for your organization.');
      hospitalId = hospital.id;
      const branch = await req.prismaTenant.branch.findFirst({ where: { hospitalId } });
      if (!branch) throw AppError.badRequest('No branch found for your hospital.');
      branchId = branch.id;
    }

    const itemList = body.items && body.items.length > 0
      ? body.items
      : [
          {
            testName: `${body.modality} ${body.bodyPart}`,
            testCode: `RAD-${Date.now()}`,
            modality: body.modality,
            price: body.price,
          },
        ];

    const scheduledAt = body.scheduledTime ? new Date(body.scheduledTime) : null;
    if (scheduledAt && Number.isNaN(scheduledAt.getTime())) {
      throw AppError.badRequest('Invalid scheduledTime');
    }

    const idempotencyKey =
      body.idempotencyKey ||
      (typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'].trim() : undefined);

    const { order, studies, charge, idempotentReplay } = await req.prismaTenant.$transaction(async (tx: any) => {
      if (idempotencyKey && typeof tx.$executeRaw === 'function') {
        await lockForTransaction(tx, `${tenantId}:order-idemp:${idempotencyKey}`);
      }
      const replayOrderId = await findOrderIdempotencyReplay(tx, {
        tenantId,
        action: 'RADIOLOGY_ORDER_IDEMPOTENCY',
        idempotencyKey,
      });
      if (replayOrderId) {
        const existingOrder = await tx.investigationOrder.findFirst({
          where: { id: replayOrderId, tenantId },
          include: { items: true, patient: true },
        });
        if (existingOrder) {
          const existingStudies = await tx.radiologyStudy.findMany({
            where: { tenantId, orderItem: { orderId: existingOrder.id } },
          });
          const existingBillItem = await tx.billItem.findFirst({
            where: { sourceModule: 'RADIOLOGY', sourceRefId: existingOrder.id, bill: { tenantId } },
            select: { id: true, billId: true, lineTotal: true },
          });
          return {
            order: existingOrder,
            studies: existingStudies,
            charge: existingBillItem
              ? {
                  success: true,
                  receiptMode: 'INVOICE',
                  billId: existingBillItem.billId,
                  billItemId: existingBillItem.id,
                  amount: existingBillItem.lineTotal,
                  isBilled: true,
                  deduplicated: true,
                }
              : null,
            idempotentReplay: true,
          };
        }
      }
      let doctorId: string | null = body.doctorId || null;
      if (!doctorId) {
        const doctor = await tx.doctor.findFirst({
          where: {
            isActive: true,
            user: {
              isActive: true,
              roles: { some: { role: { name: 'Doctor' } } },
            },
          },
        });
        doctorId = doctor?.id || null;
      }

      const docRecord = doctorId ? await tx.doctor.findFirst({ where: { id: doctorId } }) : null;
      let departmentId = docRecord?.departmentId;
      if (!departmentId) {
        const dept = await tx.department.findFirst({ where: { branchId } });
        departmentId = dept?.id;
      }
      if (!departmentId) {
        const dept = await tx.department.create({
          data: { branchId: branchId!, name: 'Radiology & Imaging', code: 'RAD-01' },
        });
        departmentId = dept.id;
      }

      let encounterId = await resolveOrderEncounter(tx, {
        tenantId,
        patientId: body.patientId,
        requestedEncounterId: body.encounterId,
      });
      if (!encounterId) {
        const enc = await tx.encounter.create({
          data: {
            tenantId,
            hospitalId: hospitalId!,
            branchId: branchId!,
            departmentId: departmentId!,
            doctorId: doctorId || null,
            patientId: body.patientId,
            type: 'OPD',
            status: 'IN_PROGRESS',
            startTime: new Date(),
          },
        });
        encounterId = enc.id;
      }

      const targetModality = itemList[0]?.modality || body.modality || 'X-RAY';
      const targetBodyPart = body.bodyPart || 'Diagnostic Field';
      const targetTestName = itemList[0]?.testName;
      const duplicateStudy = await tx.radiologyStudy.findFirst({
        where: {
          tenantId,
          patientId: body.patientId,
          status: { in: ['SCHEDULED', 'IN_PROGRESS'] },
          OR: [
            {
              modality: { equals: targetModality, mode: 'insensitive' },
              bodyPart: { equals: targetBodyPart, mode: 'insensitive' },
            },
            ...(targetTestName
              ? [{ orderItem: { is: { testName: { equals: targetTestName, mode: 'insensitive' as const } } } }]
              : []),
          ],
          orderItem: {
            order: {
              tenantId,
              patientId: body.patientId,
              status: { notIn: ['CANCELLED', 'COMPLETED'] },
              createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
            },
          },
        },
        select: {
          orderItem: { select: { orderId: true, testName: true } },
        },
      });
      assertRepeatAllowedOrReject(
        body.allowRepeat,
        body.repeatReason,
        duplicateStudy?.orderItem
          ? {
              orderId: duplicateStudy.orderItem.orderId,
              itemLabel: duplicateStudy.orderItem.testName || `${targetModality} ${targetBodyPart}`,
            }
          : null
      );

      const createdOrder = await tx.investigationOrder.create({
        data: {
          tenantId,
          patientId: body.patientId,
          encounterId,
          doctorId: doctorId || null,
          departmentId,
          priority: body.priority,
          status: 'ORDERED',
          notes: appendRepeatReasonNote(
            body.clinicalNotes || body.clinicalIndication || 'Radiology diagnostic evaluation',
            body.allowRepeat,
            body.repeatReason
          ),
          items: {
            create: itemList.map((item) => ({
              category: 'RADIOLOGY',
              testName: item.testName,
              testCode: item.testCode,
              status: 'SCHEDULED',
            })),
          },
        },
        include: {
          items: true,
          patient: true,
        },
      });

      const createdStudies: any[] = [];
      let totalOrderPrice = 0;

      for (let i = 0; i < createdOrder.items.length; i++) {
        const orderItem = createdOrder.items[i];
        const itemConfig = itemList[i];
        const studyNumber = generateStudyNumber();
        const catalogPrice =
          itemConfig?.price === undefined
            ? (
                await tx.diagnosticService.findFirst({
                  where: { tenantId, status: 'ACTIVE', name: { equals: orderItem.testName, mode: 'insensitive' } },
                  select: { price: true },
                })
              )?.price
            : undefined;
        totalOrderPrice = roundMoney(totalOrderPrice + (itemConfig?.price ?? catalogPrice ?? 120));

        const st = await tx.radiologyStudy.create({
          data: {
            tenantId,
            orderItemId: orderItem.id,
            patientId: body.patientId,
            studyNumber,
            modality: itemConfig?.modality || body.modality || 'X-RAY',
            bodyPart: body.bodyPart || 'Diagnostic Field',
            priority: body.priority,
            scheduledTime: scheduledAt || new Date(),
            status: 'SCHEDULED',
            pacsReference: null,
          },
        });
        createdStudies.push(st);
      }

      let chargeResult: any = null;
      if (totalOrderPrice > 0) {
        chargeResult = await chargeCaptureService.postCharge(
          {
            tenantId,
            hospitalId: hospitalId!,
            branchId: branchId!,
            patientId: body.patientId,
            encounterId: encounterId!,
            chargeCode: 'RAD-IMAGING',
            description: `Radiology: ${itemList.map((i) => i.testName).join(', ').slice(0, 120)}`,
            quantity: 1,
            unitPrice: totalOrderPrice,
            sourceModule: 'RADIOLOGY',
            sourceReferenceId: createdOrder.id,
            createdById: userId,
          },
          tx
        );
      }

      await recordOrderIdempotencyKey(tx, {
        tenantId,
        userId,
        action: 'RADIOLOGY_ORDER_IDEMPOTENCY',
        idempotencyKey,
        orderId: createdOrder.id,
      });

      return { order: createdOrder, studies: createdStudies, charge: chargeResult, idempotentReplay: false };
    });

    res.status(idempotentReplay ? 200 : 201).json({
      success: true,
      message: idempotentReplay
        ? 'Duplicate request detected; returning existing radiology order'
        : 'Radiology imaging order placed and study scheduled',
      data: {
        ...order,
        studies,
        charge,
        idempotentReplay,
      },
    });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 2. STUDY SCHEDULING, ACQUISITION & EXECUTION
// =========================================================================

// PATCH /api/v1/radiology/studies/:id/schedule
router.patch('/studies/:id/schedule', requirePermission('radiology.perform'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const body = ScheduleStudySchema.parse(req.body);
    const scheduledDate = new Date(body.scheduledTime);
    if (Number.isNaN(scheduledDate.getTime())) {
      throw AppError.badRequest('Invalid scheduledTime date');
    }

    const study = await req.prismaTenant.radiologyStudy.findFirst({
      where: { id: req.params.id, tenantId },
    });
    if (!study) throw AppError.notFound('Radiology study not found');
    if (study.status === 'VERIFIED' || study.status === 'CANCELLED') {
      throw AppError.badRequest(
        `Cannot reschedule study in status "${study.status}"`,
        'INVALID_STATUS_TRANSITION'
      );
    }

    const updated = await req.prismaTenant.radiologyStudy.update({
      where: { id: study.id },
      data: {
        scheduledTime: scheduledDate,
        ...(body.notes ? { notes: body.notes } : {}),
      },
    });

    res.json({ success: true, message: 'Radiology study scheduled', data: updated });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/radiology/studies/:id/perform
router.post('/studies/:id/perform', requirePermission('radiology.perform'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const study = await req.prismaTenant.radiologyStudy.findFirst({
      where: { id: req.params.id, tenantId },
    });

    if (!study) {
      throw AppError.notFound('Radiology study not found');
    }

    if (study.status !== 'SCHEDULED' && study.status !== 'ARRIVED') {
      throw AppError.badRequest(
        `Cannot perform study in status "${study.status}"`,
        'INVALID_STATUS_TRANSITION'
      );
    }

    const updatedStudy = await req.prismaTenant.radiologyStudy.update({
      where: { id: study.id },
      data: {
        status: 'IN_PROGRESS',
        technicianId: userId,
        performedTime: new Date(),
      },
    });

    res.json({
      success: true,
      message: 'Study acquisition in progress / completed by radiographer',
      data: updatedStudy,
    });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 3. RADIOLOGIST DIAGNOSTIC REPORTING & VERIFICATION
// =========================================================================

// POST /api/v1/radiology/studies/:id/report
router.post('/studies/:id/report', requirePermission('radiology.report.create'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const body = EnterReportSchema.parse(req.body);
    const indication = body.indication || body.clinicalIndication || 'Clinical indication provided';

    const result = await req.prismaTenant.$transaction(async (tx: any) => {
      const study = await tx.radiologyStudy.findFirst({
        where: { id: req.params.id, tenantId },
        include: { report: true, images: { select: { id: true } } },
      });

      if (!study) {
        throw AppError.notFound('Radiology study not found');
      }

      if (study.status === 'VERIFIED' || study.status === 'CANCELLED') {
        throw AppError.badRequest(
          `Cannot modify diagnostic report for study in status "${study.status}"`,
          'INVALID_STATUS_TRANSITION'
        );
      }

      const hasImages =
        (study.images?.length || 0) > 0 ||
        Boolean((study as any).attachmentUrl) ||
        req.body?.noImageAttestation === true;
      if (!hasImages) {
        throw AppError.badRequest(
          'At least one imaging file (or explicit clinician attestation) is required before submitting a radiology report.',
          'IMAGES_OR_ATTESTATION_REQUIRED'
        );
      }

      let report;
      if (study.report) {
        report = await tx.radiologyReport.update({
          where: { id: study.report.id },
          data: {
            clinicalIndication: indication,
            technique: body.technique,
            findings: body.findings,
            impression: body.impression,
            recommendations: body.recommendations,
            reportedById: userId,
            status: 'SUBMITTED',
          },
        });
      } else {
        report = await tx.radiologyReport.create({
          data: {
            studyId: study.id,
            reportedById: userId,
            clinicalIndication: indication,
            technique: body.technique,
            findings: body.findings,
            impression: body.impression,
            recommendations: body.recommendations,
            status: 'SUBMITTED',
          },
        });
      }

      const updatedStudy = await tx.radiologyStudy.update({
        where: { id: study.id },
        data: { status: 'REPORTED' },
        include: { report: true, orderItem: { include: { order: true } } },
      });

      await tx.investigationOrderItem.update({
        where: { id: study.orderItemId },
        data: { status: 'REPORTED' },
      });

      await tx.auditLog.create({
        data: {
          tenantId,
          userId,
          action: 'RADIOLOGY_REPORT_SUBMITTED',
          entity: 'RadiologyReport',
          entityId: report.id,
          after: {
            studyId: study.id,
            studyNumber: study.studyNumber,
            reportedById: userId,
            imageCount: study.images?.length || 0,
          },
        },
      });

      return { updatedStudy, report };
    });

    res.json({
      success: true,
      message: 'Radiologist diagnostic report submitted successfully',
      data: {
        ...result.updatedStudy,
        report: result.report
          ? { ...result.report, reportedAt: result.report.createdAt }
          : result.report,
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/radiology/studies/:id/verify
router.post('/studies/:id/verify', requirePermission('radiology.report.verify'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const callerRoles: string[] = Array.isArray((req.user as any)?.roles) ? (req.user as any).roles : [];
    const isRadiologistOrAdmin = callerRoles.some((r) =>
      ['Lab Technician', 'Radiologist', 'Doctor', 'Hospital Admin', 'Super Admin', 'System Administrator'].includes(r)
    );
    if (callerRoles.length > 0 && !isRadiologistOrAdmin) {
      throw AppError.forbidden(
        'Only a Doctor, Lab Technician, or Admin may verify and sign off radiology reports.',
        'RADIOLOGIST_SIGN_OFF_REQUIRED'
      );
    }

    const updatedStudy = await req.prismaTenant.$transaction(async (tx: any) => {
      const study = await tx.radiologyStudy.findFirst({
        where: { id: req.params.id, tenantId },
        include: {
          report: true,
          images: { select: { id: true } },
          orderItem: { include: { order: { include: { items: true } } } },
        },
      });

      if (!study) {
        throw AppError.notFound('Radiology study not found');
      }

      if (study.status === 'VERIFIED') {
        throw AppError.badRequest('Radiology study is already verified', 'INVALID_STATUS_TRANSITION');
      }
      if (study.status === 'CANCELLED') {
        throw AppError.badRequest('Cannot verify a cancelled radiology study', 'INVALID_STATUS_TRANSITION');
      }
      if (!study.report || study.status !== 'REPORTED') {
        throw AppError.badRequest(
          'Cannot verify radiology study before a diagnostic report is submitted',
          'REPORT_REQUIRED'
        );
      }
      const hasImages =
        (study.images?.length || 0) > 0 ||
        Boolean((study as any).attachmentUrl) ||
        req.body?.noImageAttestation === true;
      if (!hasImages) {
        throw AppError.badRequest(
          'Cannot verify radiology report without at least one uploaded image or clinician attestation.',
          'IMAGES_OR_ATTESTATION_REQUIRED'
        );
      }
      if (study.report.reportedById && study.report.reportedById === userId) {
        throw AppError.forbidden(
          'Reporter cannot verify their own radiology report; independent radiologist sign-off is required.',
          'SELF_VERIFICATION_FORBIDDEN'
        );
      }

      await tx.radiologyReport.update({
        where: { id: study.report.id },
        data: {
          verifiedById: userId,
          status: 'VERIFIED',
        },
      });

      const verifiedStudy = await tx.radiologyStudy.update({
        where: { id: study.id },
        data: { status: 'VERIFIED' },
        include: { report: true },
      });

      await tx.investigationOrderItem.update({
        where: { id: study.orderItemId },
        data: { status: 'VERIFIED' },
      });

      const siblingItems = study.orderItem?.order?.items || [];
      const allOthersVerified = siblingItems
        .filter((it: any) => it.id !== study.orderItemId)
        .every((it: any) => it.status === 'VERIFIED');
      if (allOthersVerified && study.orderItem?.orderId) {
        await tx.investigationOrder.update({
          where: { id: study.orderItem.orderId },
          data: { status: 'RESULT_AVAILABLE' },
        });
      }

      await tx.auditLog.create({
        data: {
          tenantId,
          userId,
          action: 'RADIOLOGY_REPORT_VERIFIED',
          entity: 'RadiologyReport',
          entityId: study.report.id,
          before: { status: 'REPORTED', reportedById: study.report.reportedById },
          after: {
            studyId: study.id,
            studyNumber: study.studyNumber,
            status: 'VERIFIED',
            verifiedById: userId,
          },
        },
      });

      return verifiedStudy;
    });

    // Notify ordering doctor / requester in-app
    try {
      const ordDoc = await req.prismaTenant.radiologyStudy.findFirst({
        where: { id: updatedStudy.id },
        select: { orderItem: { select: { testName: true, order: { select: { doctor: { select: { userId: true } } } } } } },
      });
      const targetUserId = ordDoc?.orderItem?.order?.doctor?.userId || userId;
      void notificationService.dispatch({
        tenantId: req.tenantId!,
        recipientId: targetUserId,
        channel: 'IN_APP',
        title: 'Radiology Report Verified',
        message: `${ordDoc?.orderItem?.testName || 'Radiology study'} (${updatedStudy.studyNumber}) has been verified.`,
        priority: 'NORMAL',
        metadata: { link: '/radiology/worklist', studyId: updatedStudy.id },
      });
    } catch {
      // Non-blocking notification
    }

    invalidateAnalyticsCache(req.tenantId!);
    void invalidateTenantCache(req.tenantId!, 'dashboard:sidebar-badges');

    res.json({
      success: true,
      message: 'Radiology diagnostic report verified and signed off',
      data: {
        ...updatedStudy,
        status: 'VERIFIED',
      },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// STUDY IMAGES (PACS-lite: upload & view scan images without a full PACS)
// ============================================================================

// POST /api/v1/radiology/studies/:id/images (multipart file upload)
router.post('/studies/:id/images', requirePermission('radiology.perform'), imageUpload.single('file'), async (req: any, res, next) => {
  try {
    const study = await req.prismaTenant.radiologyStudy.findFirst({
      where: { id: req.params.id, tenantId: req.tenantId! },
    });
    if (!study) throw AppError.notFound('Radiology study not found');
    if (!req.file) throw AppError.badRequest('No image file provided');

    const meta = await storageService.uploadFile(req.tenantId!, req.file.originalname, req.file.mimetype, req.file.buffer);
    const image = await req.prismaTenant.radiologyImage.create({
      data: {
        tenantId: req.tenantId!,
        studyId: study.id,
        fileKey: meta.key,
        fileName: req.file.originalname,
        mimeType: req.file.mimetype,
        fileSize: req.file.size,
        uploadedById: req.user!.userId,
      },
    });
    res.status(201).json({
      success: true,
      data: { ...image, fileUrl: `/api/v1/platform/files/download/${encodeURIComponent(meta.key)}` },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/radiology/studies/:id/images
router.get('/studies/:id/images', requirePermission('radiology.worklist.read'), async (req, res, next) => {
  try {
    const study = await req.prismaTenant.radiologyStudy.findFirst({
      where: { id: req.params.id, tenantId: req.tenantId! },
    });
    if (!study) throw AppError.notFound('Radiology study not found');
    const images = await req.prismaTenant.radiologyImage.findMany({
      where: { studyId: study.id, tenantId: req.tenantId! },
      orderBy: { createdAt: 'asc' },
      include: { uploadedBy: { select: { firstName: true, lastName: true } } },
    });
    res.json({
      success: true,
      data: images.map((img: any) => ({
        ...img,
        fileUrl: `/api/v1/platform/files/download/${encodeURIComponent(img.fileKey)}`,
      })),
    });
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/radiology/studies/:id/images/:imageId
router.delete('/studies/:id/images/:imageId', requirePermission('radiology.perform'), async (req, res, next) => {
  try {
    const image = await req.prismaTenant.radiologyImage.findFirst({
      where: { id: req.params.imageId, studyId: req.params.id, tenantId: req.tenantId! },
    });
    if (!image) throw AppError.notFound('Image not found');
    await req.prismaTenant.radiologyImage.delete({ where: { id: image.id } });
    res.json({ success: true, data: { id: image.id, deleted: true } });
  } catch (error) {
    next(error);
  }
});

router.get('/studies/:id/pacs-url', requirePermission('radiology.worklist.read'), async (req, res, next) => {
  try {
    const study = await req.prismaTenant.radiologyStudy.findFirst({
      where: { id: req.params.id, tenantId: req.tenantId! },
    });

    if (!study) {
      throw AppError.notFound('Radiology study not found');
    }

    const pacs = await getPacsConfig(req.prismaTenant, req.tenantId!);
    const pacsUrl = pacs.isReachable && pacs.baseUrl ? `${pacs.baseUrl}?studyInstanceUIDs=${study.pacsReference || study.studyNumber || study.id}` : null;

    let attachmentUrl = null;
    if (study.pacsReference && (study.pacsReference.endsWith('.jpg') || study.pacsReference.endsWith('.png'))) {
      attachmentUrl = study.pacsReference;
    }

    res.json({
      success: true,
      data: {
        studyId: study.id,
        pacsReference: study.pacsReference,
        pacsUrl,
        attachmentUrl,
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/radiology/studies/:id/review (Doctor clinical review acknowledgement)
router.post(
  '/studies/:id/review',
  requireAnyPermission(['opd.consultation.create', 'ipd.rounds.create', 'radiology.report.verify']),
  async (req, res, next) => {
    try {
      const study = await req.prismaTenant.radiologyStudy.findFirst({
        where: { id: req.params.id, tenantId: req.tenantId! },
      });
      if (!study) throw AppError.notFound('Radiology study not found');
      if (study.status !== 'VERIFIED') {
        throw AppError.badRequest(
          'Only VERIFIED radiology reports can be clinically reviewed',
          'INVALID_STATUS_TRANSITION'
        );
      }

      const log = await req.prismaTenant.auditLog.create({
        data: {
          tenantId: req.tenantId!,
          userId: req.user?.userId,
          action: 'RADIOLOGY_REPORT_REVIEWED',
          entity: 'RadiologyStudy',
          entityId: study.id,
          after: {
            studyNumber: study.studyNumber,
            reviewedById: req.user?.userId,
            notes: req.body?.notes || null,
          },
        },
      });

      res.json({
        success: true,
        data: { studyId: study.id, reviewedAt: log.createdAt, reviewedById: req.user?.userId },
      });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/radiology/studies/:id/report/amend (Amend Verified Report Preserving Prior Version in AuditLog)
router.post('/studies/:id/report/amend', requirePermission('radiology.report.verify'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const { findings, impression, reason } = req.body;
    if (!findings || !impression || !reason || String(reason).trim().length < 3) {
      throw AppError.badRequest('findings, impression, and amendment reason are required');
    }

    const study = await req.prismaTenant.radiologyStudy.findFirst({
      where: { id: req.params.id, tenantId },
      include: { report: true },
    });
    if (!study) throw AppError.notFound('Radiology study not found');
    if (!study.report) throw AppError.badRequest('No radiology report exists to amend');

    const updatedReport = await req.prismaTenant.$transaction(async (tx: any) => {
      const rep = await tx.radiologyReport.update({
        where: { id: study.report.id },
        data: { findings: String(findings), impression: String(impression) },
      });
      await tx.auditLog.create({
        data: {
          tenantId,
          userId,
          action: 'RADIOLOGY_REPORT_AMENDED',
          entity: 'RadiologyReport',
          entityId: rep.id,
          before: { findings: study.report.findings, impression: study.report.impression },
          after: { findings: rep.findings, impression: rep.impression, reason },
        },
      });
      return rep;
    });

    res.json({ success: true, message: 'Radiology report amended with audit history', data: updatedReport });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/radiology/stats (Persisted Radiology Operational Metrics)
router.get('/stats', requirePermission('radiology.worklist.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const studies = await req.prismaTenant.radiologyStudy.findMany({
      where: { tenantId, status: { not: 'CANCELLED' } },
      select: { status: true },
    });
    const counts = {
      total: studies.length,
      ordered: studies.filter((s: any) => s.status === 'ORDERED').length,
      scheduled: studies.filter((s: any) => s.status === 'SCHEDULED').length,
      inProgress: studies.filter((s: any) => ['IN_PROGRESS', 'PERFORMED', 'COMPLETED'].includes(s.status)).length,
      reported: studies.filter((s: any) => s.status === 'REPORTED').length,
      verified: studies.filter((s: any) => s.status === 'VERIFIED').length,
    };
    res.json({ success: true, data: counts });
  } catch (error) {
    next(error);
  }
});

export default router;
