import { Router } from 'express';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import multer from 'multer';
import { z } from 'zod';
import { storageService } from '../services/storage';
import { authenticateToken, requireModule, requirePermission, requireAnyPermission } from '../middleware/auth';
import { publicReportRateLimiter } from '../middleware/rateLimit';
import { getJwtSecret } from '../services/authService';
import { getCookieValue } from '../utils/sessionCookies';
import { AppError } from '../utils/errors';
import { getHospitalProfile } from '../utils/hospitalProfile';
import { assertTenantOwnership } from '../utils/tenantOwnership';
import { chargeCaptureService } from '../services/chargeCaptureService';
import { resolveOrderEncounter } from '../services/admissionService';
import { pdfService } from '../services/pdfService';
import { notificationService } from '../services/notifications';
import { invalidateAnalyticsCache } from '../services/analyticsService';
import { invalidateTenantCache } from '../utils/tenantCache';
import { roundMoney } from '../utils/money';
import { lockForTransaction } from '../services/admissionService';
import {
  findOrderIdempotencyReplay,
  recordOrderIdempotencyKey,
  assertRepeatAllowedOrReject,
  appendRepeatReasonNote,
} from '../utils/orderDeduplication';

const router = Router();

export function signPublicReportToken(sampleId: string, tenantId: string, expiresIn = '7d'): string {
  return jwt.sign(
    { type: 'LAB_PUBLIC_REPORT', sampleId, tenantId },
    getJwtSecret(),
    { expiresIn: expiresIn as jwt.SignOptions['expiresIn'], issuer: 'enterprise-hms' }
  );
}

function maskMrn(mrn?: string | null): string {
  if (!mrn) return '***';
  if (mrn.length <= 4) return '***';
  return `***${mrn.slice(-4)}`;
}

// PUBLIC: patient lab report by signed expiring token. Only VERIFIED (validated)
// reports are shown; anything else returns ready:false. Registered before
// authentication so patients can open the signed link without an account.
router.get('/report/public/:sampleId', publicReportRateLimiter, async (req, res, next) => {
  try {
    const rawToken = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    let resolvedTenantId: string | undefined;

    if (rawToken) {
      let decoded: { type?: string; sampleId?: string; tenantId?: string };
      try {
        decoded = jwt.verify(rawToken, getJwtSecret(), { issuer: 'enterprise-hms' }) as any;
      } catch {
        throw AppError.unauthorized('Invalid or expired report access token');
      }

      if (
        decoded.type !== 'LAB_PUBLIC_REPORT' ||
        decoded.sampleId !== req.params.sampleId ||
        !decoded.tenantId
      ) {
        throw AppError.forbidden('Report token does not match the requested sample');
      }
      resolvedTenantId = decoded.tenantId;
    } else {
      const authHeader = req.headers.authorization;
      const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const cookieJwt = getCookieValue(req.headers.cookie, 'hms_access_token');
      const staffJwt = bearer || cookieJwt;
      if (!staffJwt) {
        throw AppError.unauthorized('A valid signed report access token is required');
      }
      try {
        const staffDecoded = jwt.verify(staffJwt, getJwtSecret()) as {
          tenantId?: string;
          roles?: string[];
          permissions?: string[];
        };
        const perms = Array.isArray(staffDecoded.permissions) ? staffDecoded.permissions : [];
        const roles = Array.isArray(staffDecoded.roles) ? staffDecoded.roles : [];
        const allowed =
          roles.length > 0 ||
          perms.includes('*') ||
          perms.includes('laboratory.results.read') ||
          perms.includes('laboratory.worklist.read') ||
          perms.includes('patients.read') ||
          perms.includes('opd.consultation.read') ||
          perms.includes('ipd.admissions.read');
        if (!staffDecoded.tenantId || !allowed) {
          throw AppError.forbidden('Insufficient permissions to view this laboratory report');
        }
        resolvedTenantId = staffDecoded.tenantId;
      } catch (err) {
        if (err instanceof AppError) throw err;
        throw AppError.unauthorized('A valid signed report access token is required');
      }
    }

    const { prisma } = await import('@enterprise-hms/database');
    const sample = await prisma.labSample.findFirst({
      where: {
        OR: [{ sampleId: req.params.sampleId }, { id: req.params.sampleId }],
        tenantId: resolvedTenantId,
      },
      include: {
        patient: { select: { firstName: true, mrn: true, gender: true } },
        orderItem: { include: { order: { select: { encounter: { select: { branchId: true } } } } } },
        results: {
          include: { parameter: { select: { name: true, code: true } } },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    if (!sample) throw AppError.notFound('Report not found');

    const revoked = await prisma.systemSetting.findFirst({
      where: { tenantId: resolvedTenantId, key: `revoked_lab_report_${sample.id}` },
    });
    if (revoked?.value === 'true') {
      throw AppError.forbidden('This public report link has been revoked');
    }

    if (sample.status !== 'VERIFIED') {
      return res.json({ success: true, data: { ready: false, status: sample.status, sampleId: sample.sampleId } });
    }
    let hospitalName = 'Hospital';
    try {
      const branchId = (sample.orderItem as any)?.order?.encounter?.branchId;
      const branch = branchId
        ? await prisma.branch.findFirst({ where: { id: branchId }, select: { hospitalId: true } })
        : null;
      const setting = branch
        ? await prisma.hospitalSetting.findFirst({
            where: { hospitalId: branch.hospitalId, key: 'hospital.displayName' },
          })
        : null;
      if (setting?.value) hospitalName = setting.value;
    } catch {
      // keep default
    }
    let uploadedReport: { sampleId: string; fileName: string; mimeType: string; fileUrl: string } | null = null;
    try {
      const uploadedSetting = await prisma.systemSetting.findFirst({
        where: { tenantId: resolvedTenantId, key: `lab_report_file_${sample.id}` },
      });
      if (uploadedSetting) {
        const info = JSON.parse(uploadedSetting.value);
        uploadedReport = {
          sampleId: sample.id,
          fileName: info.fileName,
          mimeType: info.mimeType,
          fileUrl: `/api/v1/laboratory/samples/${encodeURIComponent(sample.id)}/report-file`,
        };
      }
    } catch {
      // ignore
    }

    res.json({
      success: true,
      data: {
        ready: true,
        hospitalName,
        sampleId: sample.sampleId,
        collectionTime: sample.collectionTime,
        verifiedAt: sample.updatedAt,
        testName: (sample.orderItem as any)?.testName || 'Laboratory Test',
        uploadedReport,
        patient: {
          firstName: sample.patient?.firstName,
          mrnMasked: maskMrn(sample.patient?.mrn),
          gender: sample.patient?.gender,
        },
        results: sample.results.map((r: any) => ({
          parameter: r.parameter?.name || (r.notes ? String(r.notes).split(':')[0] : 'Parameter'),
          value: r.value,
          unit: r.unit || '',
          referenceRange: r.referenceRange || '',
          flag: r.flag || 'NORMAL',
        })),
      },
    });
  } catch (error) {
    next(error);
  }
});

// Authentication and Module Enforcement
router.use(authenticateToken);
router.use(requireModule('laboratory'));

// Validation Schemas
const LabTestItemSchema = z.object({
  testCode: z.string().optional(),
  testName: z.string().min(1, 'Test name is required'),
  price: z.number().min(0).optional(),
  sampleType: z.string().optional().default('Blood'),
  specimenType: z.string().optional().default('Blood'),
});

const CreateOrderSchema = z.object({
  patientId: z.string().min(1),
  encounterId: z.string().optional(),
  doctorId: z.string().optional(),
  tests: z.array(LabTestItemSchema).optional(),
  items: z.array(LabTestItemSchema).optional(),
  priority: z.enum(['ROUTINE', 'URGENT', 'STAT']).default('ROUTINE'),
  clinicalNotes: z.string().optional(),
  idempotencyKey: z.string().min(4).max(160).optional(),
  allowRepeat: z.boolean().optional(),
  repeatReason: z.string().trim().max(300).optional(),
});

const CollectSampleSchema = z.object({
  orderItemId: z.string().min(1),
  specimenType: z.string().optional(),
  specimenTypeName: z.string().optional(),
  container: z.string().optional(),
  collectionNotes: z.string().optional(),
  notes: z.string().optional(),
});

const EnterResultsSchema = z.object({
  results: z.array(
    z.object({
      parameter: z.string().optional(),
      parameterName: z.string().optional(),
      numericValue: z.number().optional(),
      value: z.any().optional(),
      unit: z.string().optional().default(''),
      referenceRange: z.string().optional().default(''),
      isCritical: z.boolean().optional().default(false),
      criticalMessage: z.string().optional(),
      flag: z.string().optional().default('NORMAL'),
      notes: z.string().optional(),
    })
  ).min(1),
});

const AcknowledgeCriticalSchema = z.object({
  method: z.string().optional().default('PHONE'),
  actionTaken: z.string().optional(),
  notes: z.string().optional(),
});

function generateSampleId(attempt = 0): string {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  if (attempt === 0) {
    const rand = crypto.randomInt(1000, 10000);
    return `LAB-${dateStr}-${rand}`;
  }
  const hexSuffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `LAB-${dateStr}-${hexSuffix}`;
}

export async function getUnacknowledgedCriticalAlertsCount(tenantId?: string, client?: any): Promise<number> {
  const db = client || (await import('@enterprise-hms/database')).prisma;
  const [labCriticalCount, news2AlertCount] = await Promise.all([
    db.criticalResult.count({
      where: {
        ...(tenantId ? { tenantId } : {}),
        status: 'PENDING',
      },
    }),
    db.patientAlert
      .count({
        where: {
          isActive: true,
          description: { startsWith: 'NEWS2 ' },
          ...(tenantId ? { patient: { tenantId } } : {}),
        },
      })
      .catch(() => 0),
  ]);
  return labCriticalCount + news2AlertCount;
}

// =========================================================================
// 0. TEST CATALOG (DiagnosticCategory -> DiagnosticService -> Parameter -> Range)
// =========================================================================

const CatalogRangeSchema = z.object({
  gender: z.string().optional(),
  minAge: z.number().optional(),
  maxAge: z.number().optional(),
  minRange: z.number().optional(),
  maxRange: z.number().optional(),
  criticalLow: z.number().optional(),
  criticalHigh: z.number().optional(),
  normalText: z.string().optional(),
});

const CatalogParameterSchema = z.object({
  name: z.string().min(1),
  code: z.string().optional(),
  unit: z.string().optional(),
  resultType: z.string().optional().default('NUMERIC'),
  ranges: z.array(CatalogRangeSchema).optional().default([]),
});

const CatalogServiceSchema = z.object({
  name: z.string().min(1),
  code: z.string().optional(),
  categoryId: z.string().min(1),
  price: z.number().min(0).optional(),
  turnaroundTime: z.number().int().positive().optional(),
  resultType: z.string().optional().default('NUMERIC'),
  instructions: z.string().optional(),
  parameters: z.array(CatalogParameterSchema).optional().default([]),
});

const CATALOG_SERVICE_INCLUDE = {
  category: true,
  panels: {
    include: { parameter: { include: { ranges: true } } },
    orderBy: { displayOrder: 'asc' as const },
  },
};

// GET /api/v1/laboratory/catalog/categories
router.get('/catalog/categories', requirePermission('laboratory.catalog.read'), async (req, res, next) => {
  try {
    const categories = await req.prismaTenant.diagnosticCategory.findMany({
      where: { tenantId: req.tenantId!, type: 'LABORATORY', status: 'ACTIVE' },
      orderBy: { name: 'asc' },
    });
    res.json({ success: true, data: categories });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/laboratory/catalog/categories
router.post('/catalog/categories', requirePermission('laboratory.catalog.manage'), async (req, res, next) => {
  try {
    const body = z.object({
      name: z.string().min(1),
      description: z.string().optional(),
    }).parse(req.body);
    const category = await req.prismaTenant.diagnosticCategory.create({
      data: { tenantId: req.tenantId!, name: body.name, description: body.description, type: 'LABORATORY' },
    });
    res.status(201).json({ success: true, data: category });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/laboratory/catalog/services
router.get('/catalog/services', requirePermission('laboratory.catalog.read'), async (req, res, next) => {
  try {
    const services = await req.prismaTenant.diagnosticService.findMany({
      where: {
        tenantId: req.tenantId!,
        status: 'ACTIVE',
        category: { type: 'LABORATORY' },
      },
      include: CATALOG_SERVICE_INCLUDE,
      orderBy: { name: 'asc' },
    });
    res.json({ success: true, data: services });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/laboratory/catalog/services/:id
router.get('/catalog/services/:id', requirePermission('laboratory.catalog.read'), async (req, res, next) => {
  try {
    const service = await req.prismaTenant.diagnosticService.findFirst({
      where: { id: req.params.id, tenantId: req.tenantId! },
      include: CATALOG_SERVICE_INCLUDE,
    });
    if (!service) throw AppError.notFound('Catalog service not found');
    res.json({ success: true, data: service });
  } catch (error) {
    next(error);
  }
});

async function upsertCatalogParameters(tx: any, tenantId: string, serviceId: string, parameters: any[]) {
  await tx.diagnosticPanel.deleteMany({ where: { serviceId } });
  let order = 0;
  for (const p of parameters) {
    const pPrefix = (p.name || 'PRM').replace(/[^A-Za-z0-9]/g, '').slice(0, 4).toUpperCase() || 'PRM';
    const paramCode = p.code?.trim()
      ? p.code.trim().toUpperCase()
      : `${pPrefix}-${crypto.randomInt(1000, 10000)}`;
    let param = await tx.diagnosticParameter.findFirst({ where: { tenantId, code: paramCode } });
    if (!param) {
      param = await tx.diagnosticParameter.create({
        data: { tenantId, name: p.name, code: paramCode, unit: p.unit, resultType: p.resultType || 'NUMERIC' },
      });
    } else {
      param = await tx.diagnosticParameter.update({
        where: { id: param.id },
        data: { name: p.name, unit: p.unit, resultType: p.resultType || param.resultType },
      });
      await tx.diagnosticParameterRange.deleteMany({ where: { parameterId: param.id } });
    }
    for (const r of p.ranges || []) {
      await tx.diagnosticParameterRange.create({
        data: {
          parameterId: param.id,
          gender: r.gender,
          minAge: r.minAge,
          maxAge: r.maxAge,
          minRange: r.minRange,
          maxRange: r.maxRange,
          criticalLow: r.criticalLow,
          criticalHigh: r.criticalHigh,
          normalText: r.normalText,
        },
      });
    }
    await tx.diagnosticPanel.create({ data: { serviceId, parameterId: param.id, displayOrder: order++ } });
  }
}

// POST /api/v1/laboratory/catalog/services
router.post('/catalog/services', requirePermission('laboratory.catalog.manage'), async (req, res, next) => {
  try {
    const body = CatalogServiceSchema.parse(req.body);
    const tenantId = req.tenantId!;
    const svcPrefix = body.name.replace(/[^A-Za-z0-9]/g, '').slice(0, 4).toUpperCase() || 'LAB';
    const serviceCode = body.code?.trim()
      ? body.code.trim().toUpperCase()
      : `LAB-${svcPrefix}-${crypto.randomInt(100, 1000)}`;
    const existing = await req.prismaTenant.diagnosticService.findFirst({
      where: { tenantId, code: serviceCode, status: 'ACTIVE' },
    });
    if (existing) throw AppError.badRequest('A catalog service with this code already exists');

    const category = await req.prismaTenant.diagnosticCategory.findFirst({
      where: { id: body.categoryId, tenantId },
      select: { id: true },
    });
    if (!category) throw AppError.notFound('Diagnostic category not found');

    const service = await req.prismaTenant.$transaction(async (tx: any) => {
      const svc = await tx.diagnosticService.create({
        data: {
          tenantId,
          categoryId: body.categoryId,
          name: body.name,
          code: serviceCode,
          price: body.price,
          turnaroundTime: body.turnaroundTime,
          resultType: body.resultType,
          instructions: body.instructions,
        },
      });
      await upsertCatalogParameters(tx, tenantId, svc.id, body.parameters);
      return tx.diagnosticService.findFirst({ where: { id: svc.id }, include: CATALOG_SERVICE_INCLUDE });
    });
    res.status(201).json({ success: true, data: service });
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/laboratory/catalog/services/:id
router.put('/catalog/services/:id', requirePermission('laboratory.catalog.manage'), async (req, res, next) => {
  try {
    const body = CatalogServiceSchema.partial().parse(req.body);
    const tenantId = req.tenantId!;
    const existing = await req.prismaTenant.diagnosticService.findFirst({
      where: { id: req.params.id, tenantId },
    });
    if (!existing) throw AppError.notFound('Catalog service not found');

    if (body.categoryId) {
      const cat = await req.prismaTenant.diagnosticCategory.findFirst({
        where: { id: body.categoryId, tenantId },
        select: { id: true },
      });
      if (!cat) throw AppError.notFound('Diagnostic category not found');
    }

    const service = await req.prismaTenant.$transaction(async (tx: any) => {
      await tx.diagnosticService.update({
        where: { id: existing.id },
        data: {
          name: body.name ?? existing.name,
          code: body.code ?? existing.code,
          categoryId: body.categoryId ?? existing.categoryId,
          price: body.price ?? existing.price,
          turnaroundTime: body.turnaroundTime ?? existing.turnaroundTime,
          resultType: body.resultType ?? existing.resultType,
          instructions: body.instructions ?? existing.instructions,
        },
      });
      if (body.parameters) {
        await upsertCatalogParameters(tx, tenantId, existing.id, body.parameters);
      }
      return tx.diagnosticService.findFirst({ where: { id: existing.id }, include: CATALOG_SERVICE_INCLUDE });
    });
    res.json({ success: true, data: service });
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/laboratory/catalog/services/:id (soft delete)
router.delete('/catalog/services/:id', requirePermission('laboratory.catalog.manage'), async (req, res, next) => {
  try {
    const existing = await req.prismaTenant.diagnosticService.findFirst({
      where: { id: req.params.id, tenantId: req.tenantId! },
    });
    if (!existing) throw AppError.notFound('Catalog service not found');
    await req.prismaTenant.diagnosticService.update({
      where: { id: existing.id },
      data: { status: 'INACTIVE' },
    });
    res.json({ success: true, data: { id: existing.id, status: 'INACTIVE' } });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 1. LAB ORDERS & WORKLIST
// =========================================================================

// GET /api/v1/laboratory/stats — canonical tab, hub KPI, and critical alert counts
router.get(
  '/stats',
  requireAnyPermission([
    'laboratory.worklist.read',
    'laboratory.samples.read',
    'laboratory.results.read',
    'laboratory.results.enter',
    'laboratory.validate',
  ]),
  async (req, res, next) => {
    try {
      const tenantId = req.tenantId!;
      const base = { category: 'LABORATORY', status: { not: 'CANCELLED' }, order: { tenantId } };
      const [
        allCount,
        toCollectCount,
        inProcessCount,
        toValidateCount,
        completedCount,
        criticalSampleCount,
        criticalAlertsPending,
        totalSamples,
      ] = await Promise.all([
        req.prismaTenant.investigationOrderItem.count({ where: base }),
        req.prismaTenant.investigationOrderItem.count({ where: { ...base, status: 'ORDERED' } }),
        req.prismaTenant.investigationOrderItem.count({
          where: {
            ...base,
            status: 'SAMPLE_COLLECTED',
            OR: [
              { labSample: { is: null } },
              { labSample: { is: { status: { notIn: ['TESTED', 'CRITICAL', 'VERIFIED'] } } } },
            ],
          },
        }),
        req.prismaTenant.investigationOrderItem.count({
          where: {
            ...base,
            status: { not: 'VERIFIED' },
            labSample: { is: { status: { in: ['TESTED', 'CRITICAL'] } } },
          },
        }),
        req.prismaTenant.investigationOrderItem.count({
          where: {
            ...base,
            OR: [{ status: 'VERIFIED' }, { labSample: { is: { status: 'VERIFIED' } } }],
          },
        }),
        req.prismaTenant.investigationOrderItem.count({
          where: {
            ...base,
            OR: [
              { labSample: { is: { status: 'CRITICAL' } } },
              { criticalResults: { some: { status: 'PENDING' } } },
            ],
          },
        }),
        req.prismaTenant.criticalResult.count({ where: { tenantId, status: 'PENDING' } }),
        req.prismaTenant.labSample.count({ where: { tenantId } }),
      ]);

      const pendingTotal = toCollectCount + inProcessCount + toValidateCount;
      res.json({
        success: true,
        data: {
          all: allCount,
          toCollect: toCollectCount,
          inProcess: inProcessCount,
          toValidate: toValidateCount,
          pending: pendingTotal,
          completed: completedCount,
          critical: criticalSampleCount,
          criticalAlertsPending,
          totalSamples,
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/laboratory/worklist
router.get('/worklist', requirePermission('laboratory.worklist.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { status, search, priority, page = '1', limit = '10' } = req.query;

    const pageNum = Math.max(1, parseInt(String(page), 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(String(limit), 10) || 20));
    const skip = (pageNum - 1) * limitNum;

    const whereClause: any = {
      category: 'LABORATORY',
      status: { not: 'CANCELLED' },
      order: { tenantId },
    };

    if (status) {
      if (status === 'TO_COLLECT') {
        whereClause.status = 'ORDERED';
      } else if (status === 'IN_PROCESS') {
        whereClause.status = 'SAMPLE_COLLECTED';
        whereClause.OR = [
          { labSample: { is: null } },
          { labSample: { is: { status: { notIn: ['TESTED', 'CRITICAL', 'VERIFIED'] } } } },
        ];
      } else if (status === 'TO_VALIDATE') {
        whereClause.status = { not: 'VERIFIED' };
        whereClause.labSample = { is: { status: { in: ['TESTED', 'CRITICAL'] } } };
      } else if (status === 'COMPLETED') {
        whereClause.OR = [{ status: 'VERIFIED' }, { labSample: { is: { status: 'VERIFIED' } } }];
      } else if (status === 'CRITICAL') {
        whereClause.OR = [
          { labSample: { is: { status: 'CRITICAL' } } },
          { criticalResults: { some: { status: 'PENDING' } } },
        ];
      } else {
        whereClause.status = String(status);
      }
    }

    if (priority) {
      whereClause.order.priority = String(priority);
    }

    if (search) {
      const q = String(search).trim();
      const tokens = q.split(/\s+/).filter(Boolean);
      const tokenFilter = (term: string) => ({
        OR: [
          { testName: { contains: term, mode: 'insensitive' } },
          { testCode: { contains: term, mode: 'insensitive' } },
          { labSample: { is: { sampleId: { contains: term, mode: 'insensitive' } } } },
          { order: { patient: { firstName: { contains: term, mode: 'insensitive' } } } },
          { order: { patient: { lastName: { contains: term, mode: 'insensitive' } } } },
          { order: { patient: { mrn: { contains: term, mode: 'insensitive' } } } },
          { order: { patient: { mobile: { contains: term, mode: 'insensitive' } } } },
        ],
      });
      if (tokens.length > 0) {
        whereClause.AND = [...(Array.isArray(whereClause.AND) ? whereClause.AND : []), ...tokens.map(tokenFilter)];
      }
    }

    const includePanels = !['TO_COLLECT', 'COMPLETED'].includes(String(status || ''));
    const [items, total] = await Promise.all([
      req.prismaTenant.investigationOrderItem.findMany({
        where: whereClause,
        include: {
          order: {
            include: {
              patient: { select: { id: true, mrn: true, firstName: true, lastName: true, gender: true, dateOfBirth: true } },
              doctor: { include: { user: { select: { firstName: true, lastName: true } } } },
            },
          },
          ...(includePanels
            ? {
                service: {
                  include: {
                    panels: {
                      include: {
                        parameter: {
                          include: { ranges: true },
                        },
                      },
                      orderBy: { displayOrder: 'asc' },
                    },
                  },
                },
              }
            : {}),
          labSample: {
            include: {
              specimenType: true,
              collectedBy: { select: { firstName: true, lastName: true } },
              results: {
                include: {
                  parameter: { select: { id: true, name: true, code: true, unit: true } },
                  enteredBy: { select: { firstName: true, lastName: true } },
                  verifiedBy: { select: { firstName: true, lastName: true } },
                },
              },
            },
          },
        },
        orderBy: { orderedAt: 'desc' },
        skip,
        take: limitNum,
      }),
      req.prismaTenant.investigationOrderItem.count({ where: whereClause }),
    ]);

    const orderItemIds = items.map((item: any) => item.id).filter(Boolean);
    const criticalResults =
      orderItemIds.length > 0
        ? await req.prismaTenant.criticalResult
            .findMany({
              where: { tenantId, orderItemId: { in: orderItemIds } },
              select: {
                id: true,
                orderItemId: true,
                status: true,
                resultValue: true,
                createdAt: true,
                acknowledgments: {
                  select: {
                    id: true,
                    createdAt: true,
                    method: true,
                    notes: true,
                    acknowledgedBy: { select: { firstName: true, lastName: true } },
                  },
                  orderBy: { createdAt: 'desc' },
                  take: 1,
                },
              },
              orderBy: { createdAt: 'desc' },
            })
            .catch(() => [])
        : [];
    const criticalByOrderItem = new Map<string, any[]>();
    for (const cr of criticalResults) {
      const list = criticalByOrderItem.get(cr.orderItemId) || [];
      list.push(cr);
      criticalByOrderItem.set(cr.orderItemId, list);
    }

    const mappedItems = items.map((item: any) => ({
      ...item,
      criticalResults: criticalByOrderItem.get(item.id) || [],
      sample: item.labSample
        ? {
            ...item.labSample,
            barcode: item.labSample.sampleId,
            sampleNumber: item.labSample.sampleId,
            results: (item.labSample.results || []).map((r: any) => ({
              ...r,
              parameterName:
                r.parameter?.name ||
                (typeof r.notes === 'string' && r.notes.includes(':') ? r.notes.split(':')[0].trim() : null) ||
                item.testName ||
                'Analyte',
            })),
          }
        : null,
    }));

    res.json({
      success: true,
      data: mappedItems,
      meta: {
        total,
        page: pageNum,
        limit: limitNum,
        totalPages: Math.ceil(total / limitNum),
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/laboratory/orders (Place Diagnostic Lab Order + Charge Capture)
router.post('/orders', requirePermission('laboratory.orders.create'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    let hospitalId = req.hospitalId || (req.user as any)?.hospitalId;
    let branchId = req.branchId || (req.user as any)?.branchId;

    const body = CreateOrderSchema.parse(req.body);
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

    const testList = body.items || body.tests || [];
    if (testList.length === 0) {
      throw AppError.badRequest('At least one laboratory test must be ordered');
    }

    const idempotencyKey =
      body.idempotencyKey ||
      (typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'].trim() : undefined);

    const { order, charge, idempotentReplay } = await req.prismaTenant.$transaction(async (tx: any) => {
      if (idempotencyKey && typeof tx.$executeRaw === 'function') {
        await lockForTransaction(tx, `${tenantId}:order-idemp:${idempotencyKey}`);
      }
      const replayOrderId = await findOrderIdempotencyReplay(tx, {
        tenantId,
        action: 'LAB_ORDER_IDEMPOTENCY',
        idempotencyKey,
      });
      if (replayOrderId) {
        const existingOrder = await tx.investigationOrder.findFirst({
          where: { id: replayOrderId, tenantId },
          include: { items: true, patient: true },
        });
        if (existingOrder) {
          const existingBillItem = await tx.billItem.findFirst({
            where: { sourceModule: 'LAB', sourceRefId: existingOrder.id, bill: { tenantId } },
            select: { id: true, billId: true, lineTotal: true },
          });
          return {
            order: existingOrder,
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
          data: { branchId: branchId!, name: 'Pathology & Diagnostics', code: 'PATH-01' },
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
            type: 'CONSULTATION',
            status: 'OPEN',
          },
        });
        encounterId = enc.id;
      }

      const duplicateItem = await tx.investigationOrderItem.findFirst({
        where: {
          category: 'LABORATORY',
          status: { in: ['ORDERED', 'SAMPLE_COLLECTED'] },
          OR: testList.map((t) => ({ testName: { equals: t.testName, mode: 'insensitive' } })),
          order: {
            tenantId,
            patientId: body.patientId,
            status: { notIn: ['CANCELLED', 'COMPLETED'] },
            createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
          },
        },
        select: { orderId: true, testName: true },
      });
      assertRepeatAllowedOrReject(
        body.allowRepeat,
        body.repeatReason,
        duplicateItem ? { orderId: duplicateItem.orderId, itemLabel: duplicateItem.testName } : null
      );

      // Resolve catalog services & pricing
      let totalOrderPrice = 0;
      const itemsCreateData: any[] = [];
      for (const t of testList) {
        const svc = await tx.diagnosticService.findFirst({
          where: {
            tenantId,
            status: 'ACTIVE',
            OR: [
              ...(t.testCode ? [{ code: { equals: t.testCode, mode: 'insensitive' as const } }] : []),
              { name: { equals: t.testName, mode: 'insensitive' } },
            ],
          },
          select: { id: true, price: true },
        });
        const itemPrice = roundMoney(svc?.price ?? t.price ?? 50);
        totalOrderPrice = roundMoney(totalOrderPrice + itemPrice);
        itemsCreateData.push({
          category: 'LABORATORY',
          testName: t.testName,
          ...(t.testCode ? { testCode: t.testCode } : {}),
          ...(svc?.id ? { serviceId: svc.id } : {}),
          status: 'ORDERED',
        });
      }

      const createdOrder = await tx.investigationOrder.create({
        data: {
          tenantId,
          patientId: body.patientId,
          encounterId: encounterId!,
          doctorId: doctorId || null,
          departmentId: departmentId!,
          priority: body.priority,
          status: 'ORDERED',
          notes: appendRepeatReasonNote(
            body.clinicalNotes || body.priority,
            body.allowRepeat,
            body.repeatReason
          ),
          items: {
            create: itemsCreateData,
          },
        },
        include: {
          items: true,
          patient: true,
        },
      });

      let chargeResult: any = null;
      if (totalOrderPrice > 0) {
        chargeResult = await chargeCaptureService.postCharge(
          {
            tenantId,
            hospitalId: hospitalId!,
            branchId: branchId!,
            patientId: body.patientId,
            encounterId: encounterId!,
            chargeCode: 'LAB-INVESTIGATION',
            description: `Lab Order: ${testList.map((t) => t.testName).join(', ').slice(0, 120)}`,
            quantity: 1,
            unitPrice: totalOrderPrice,
            sourceModule: 'LAB',
            sourceReferenceId: createdOrder.id,
            createdById: userId,
          },
          tx
        );
      }

      await recordOrderIdempotencyKey(tx, {
        tenantId,
        userId,
        action: 'LAB_ORDER_IDEMPOTENCY',
        idempotencyKey,
        orderId: createdOrder.id,
      });

      return { order: createdOrder, charge: chargeResult, idempotentReplay: false };
    });

    res.status(idempotentReplay ? 200 : 201).json({
      success: true,
      message: idempotentReplay
        ? 'Duplicate request detected; returning existing laboratory order'
        : 'Laboratory investigation order created successfully',
      data: {
        ...order,
        charge,
        idempotentReplay,
      },
    });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 2. SAMPLE ACCESSIONING & SPECIMEN COLLECTION
// =========================================================================

// POST /api/v1/laboratory/samples/collect
router.post('/samples/collect', requirePermission('laboratory.samples.collect'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const body = CollectSampleSchema.parse(req.body);

    const sample = await req.prismaTenant.$transaction(async (tx: any) => {
      const orderItem = await tx.investigationOrderItem.findFirst({
        where: { id: body.orderItemId, order: { tenantId } },
        include: { order: true, labSample: true },
      });

      if (!orderItem) {
        throw AppError.notFound('Investigation order item not found');
      }

      if (orderItem.category !== 'LABORATORY') {
        throw AppError.badRequest(
          `Order item belongs to category "${orderItem.category}", not LABORATORY`,
          'INVALID_ORDER_CATEGORY'
        );
      }

      if (orderItem.labSample) {
        if (orderItem.labSample.status !== 'REJECTED') {
          throw AppError.conflict(
            `Sample already collected or order item is in status "${orderItem.status}"`,
            'SAMPLE_ALREADY_COLLECTED'
          );
        }
        // Preserve rejected sample history in AuditLog before replacing for recollection
        await tx.auditLog.create({
          data: {
            tenantId,
            userId,
            action: 'LAB_SAMPLE_RECOLLECTION_STARTED',
            entity: 'LabSample',
            entityId: orderItem.labSample.id,
            before: {
              previousSampleId: orderItem.labSample.sampleId,
              previousStatus: orderItem.labSample.status,
              orderItemId: orderItem.id,
            },
          },
        });
        await tx.labResult.deleteMany({ where: { sampleId: orderItem.labSample.id } });
        await tx.labSample.delete({ where: { id: orderItem.labSample.id } });
      } else if (orderItem.status !== 'ORDERED') {
        throw AppError.conflict(
          `Sample already collected or order item is in status "${orderItem.status}"`,
          'SAMPLE_ALREADY_COLLECTED'
        );
      }

      const specimenName = body.specimenType || body.specimenTypeName || 'Whole Blood';

      let specimenType = await tx.specimenType.findFirst({
        where: { tenantId, name: { equals: specimenName, mode: 'insensitive' } },
      });

      if (!specimenType) {
        const randTag = crypto.randomBytes(2).toString('hex').toUpperCase();
        const code = `SPEC-${specimenName.replace(/[^A-Za-z0-9]/g, '').slice(0, 10).toUpperCase()}-${randTag}`;
        try {
          specimenType = await tx.specimenType.create({
            data: {
              tenantId,
              code,
              name: specimenName,
              status: 'ACTIVE',
            },
          });
        } catch (err: any) {
          if (err?.code === 'P2002') {
            specimenType = await tx.specimenType.findFirst({
              where: { tenantId, name: { equals: specimenName, mode: 'insensitive' } },
            });
          }
          if (!specimenType) throw err;
        }
      }

      let sampleNumber = generateSampleId(0);
      let createdSample: any = null;
      for (let attempt = 0; attempt < 4; attempt++) {
        sampleNumber = generateSampleId(attempt);
        try {
          createdSample = await tx.labSample.create({
            data: {
              tenantId,
              sampleId: sampleNumber,
              orderItemId: orderItem.id,
              patientId: orderItem.order.patientId,
              specimenTypeId: specimenType.id,
              collectedById: userId,
              collectionTime: new Date(),
              notes: body.collectionNotes || body.notes,
              status: 'COLLECTED',
            },
            include: {
              specimenType: true,
            },
          });
          break;
        } catch (err: any) {
          if (err?.code === 'P2002' && attempt < 3) continue;
          throw err;
        }
      }

      await tx.investigationOrderItem.update({
        where: { id: orderItem.id },
        data: { status: 'SAMPLE_COLLECTED' },
      });

      if (orderItem.order.status === 'ORDERED') {
        await tx.investigationOrder.update({
          where: { id: orderItem.orderId },
          data: { status: 'SAMPLE_COLLECTED' },
        });
      }

      return { createdSample, sampleNumber };
    });

    invalidateAnalyticsCache(tenantId);
    void invalidateTenantCache(tenantId, 'dashboard:sidebar-badges');

    res.status(201).json({
      success: true,
      message: 'Specimen collected and barcode accessioned successfully',
      data: {
        ...sample.createdSample,
        sampleNumber: sample.sampleNumber,
        barcode: sample.sampleNumber,
        status: 'COLLECTED',
      },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/laboratory/samples
router.get('/samples', requirePermission('laboratory.samples.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { status } = req.query;
    const where: any = { tenantId };
    if (status) where.status = String(status);

    const samples = await req.prismaTenant.labSample.findMany({
      where,
      include: {
        specimenType: true,
        patient: { select: { id: true, mrn: true, firstName: true, lastName: true, mobile: true } },
        orderItem: {
          include: {
            order: {
              include: {
                patient: { select: { id: true, mrn: true, firstName: true, lastName: true, mobile: true } },
              },
            },
          },
        },
        results: true,
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });

    const mappedSamples = samples.map((s: any) => ({
      ...s,
      barcode: s.sampleId,
      sampleNumber: s.sampleId,
    }));

    res.json({ success: true, data: mappedSamples });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 3. RESULT ENTRY, REFERENCE RANGES & PERSISTENT CRITICAL VALUES
// =========================================================================

// POST /api/v1/laboratory/samples/:id/results
router.post('/samples/:id/results', requirePermission('laboratory.results.enter'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const body = EnterResultsSchema.parse(req.body);

    const outcome = await req.prismaTenant.$transaction(async (tx: any) => {
      const sample = await tx.labSample.findFirst({
        where: { id: req.params.id, tenantId },
        include: {
          orderItem: { include: { order: true } },
          patient: { select: { gender: true, dateOfBirth: true } },
        },
      });

      if (!sample) {
        throw AppError.notFound('Lab sample not found');
      }

      if (sample.status === 'VERIFIED' || sample.status === 'CANCELLED' || sample.status === 'REJECTED') {
        throw AppError.badRequest(
          `Cannot enter results for sample in status "${sample.status}"`,
          'INVALID_STATUS_TRANSITION'
        );
      }

      let hasCritical = false;
      const createdResults: any[] = [];

      // Replace prior unverified results for this sample so re-saving/re-submitting never duplicates rows
      await tx.labResult.deleteMany({
        where: { sampleId: sample.id, status: { not: 'VERIFIED' } },
      });
      await tx.criticalResult.deleteMany({
        where: { tenantId, orderItemId: sample.orderItemId, status: 'PENDING' },
      });

      for (const r of body.results) {
        const paramName = r.parameter || r.parameterName || 'Analyte';
        const valStr = r.numericValue !== undefined ? String(r.numericValue) : String(r.value ?? '');

        if (!valStr.trim()) {
          throw AppError.badRequest(`Result value for "${paramName}" cannot be empty`);
        }

        let catalogParam: any = null;
        let computedFlag: string | null = null;
        let computedRangeText = '';
        let normalizedToCatalogUnit = false;
        let normalizedNumeric: number | null = null;
        try {
          catalogParam = await tx.diagnosticParameter.findFirst({
            where: {
              tenantId,
              OR: [
                { code: { equals: paramName, mode: 'insensitive' } },
                { name: { equals: paramName, mode: 'insensitive' } },
              ],
            },
            include: { ranges: true },
          });
        } catch {
          catalogParam = null;
        }
        if (
          catalogParam?.resultType === 'NUMERIC' &&
          valStr.trim() !== '' &&
          !/^-?\d+(\.\d+)?$/.test(valStr.trim())
        ) {
          throw AppError.badRequest(
            `Parameter "${paramName}" is numeric and cannot contain letters`,
            'INVALID_NUMERIC_RESULT'
          );
        }
        if (catalogParam && catalogParam.ranges && catalogParam.ranges.length > 0) {
          const patientGender = String(sample.patient?.gender || '').toUpperCase();
          const range =
            catalogParam.ranges.find((x: any) => String(x.gender || '').toUpperCase() === patientGender) ||
            catalogParam.ranges.find((x: any) => !x.gender || ['ALL', 'ANY'].includes(String(x.gender).toUpperCase())) ||
            catalogParam.ranges[0];
          const rawNumeric = parseFloat(valStr);
          const isThousandsUnit = (u?: string | null) =>
            Boolean(u && /10\^3|x10\^3|10\^9|k\/u?l|thousand/i.test(u));
          const isPerUlUnit = (u?: string | null) =>
            Boolean(u && (/^\/u?l$/i.test(u.trim()) || /cells\/u?l/i.test(u)));
          const minNormal = range?.normalMin ?? range?.minRange;
          const maxNormal = range?.normalMax ?? range?.maxRange;
          let numeric = rawNumeric;
          // Canonical unit/scale normalization (e.g. Platelet 250000 /uL === 250 x10^3/uL; WBC 7500 /uL === 7.5 x10^3/uL)
          if (!Number.isNaN(rawNumeric) && range) {
            const catIsK = isThousandsUnit(catalogParam.unit);
            const inIsPerUl = isPerUlUnit(r.unit);
            const scaleMismatchHigh =
              catIsK && maxNormal != null && maxNormal <= 1000 && rawNumeric >= 1000;
            if ((catIsK && inIsPerUl) || scaleMismatchHigh) {
              numeric = rawNumeric / 1000;
              normalizedToCatalogUnit = true;
              normalizedNumeric = numeric;
            } else if (isPerUlUnit(catalogParam.unit) && isThousandsUnit(r.unit)) {
              numeric = rawNumeric * 1000;
              normalizedToCatalogUnit = true;
              normalizedNumeric = numeric;
            }
          }
          if (range && !Number.isNaN(numeric)) {
            if (minNormal != null && maxNormal != null) {
              computedRangeText = `${minNormal} - ${maxNormal}`;
            }
            if (range.criticalLow != null && numeric <= range.criticalLow) computedFlag = 'CRITICAL_LOW';
            else if (range.criticalHigh != null && numeric >= range.criticalHigh) computedFlag = 'CRITICAL_HIGH';
            else if (minNormal != null && numeric < minNormal) computedFlag = 'LOW';
            else if (maxNormal != null && numeric > maxNormal) computedFlag = 'HIGH';
            else computedFlag = 'NORMAL';
          }
        }

        // Fallback: if catalog range wasn't matched, parse the supplied referenceRange (e.g. "13 - 17", "13.0–17.0", "< 200", "> 40")
        const refTextForCalc = r.referenceRange || computedRangeText;
        if (!computedFlag && refTextForCalc) {
          const numeric = parseFloat(valStr);
          if (!Number.isNaN(numeric)) {
            const bandMatch = refTextForCalc.match(/(-?\d+(?:\.\d+)?)\s*(?:-|–|—|to)\s*(-?\d+(?:\.\d+)?)/i);
            if (bandMatch) {
              const minV = parseFloat(bandMatch[1]);
              const maxV = parseFloat(bandMatch[2]);
              if (numeric < minV) computedFlag = 'LOW';
              else if (numeric > maxV) computedFlag = 'HIGH';
              else computedFlag = 'NORMAL';
            } else {
              const ltMatch = refTextForCalc.match(/^(?:<|<=)\s*(-?\d+(?:\.\d+)?)/);
              const gtMatch = refTextForCalc.match(/^(?:>|>=)\s*(-?\d+(?:\.\d+)?)/);
              if (ltMatch && numeric > parseFloat(ltMatch[1])) computedFlag = 'HIGH';
              else if (gtMatch && numeric < parseFloat(gtMatch[1])) computedFlag = 'LOW';
              else if (ltMatch || gtMatch) computedFlag = 'NORMAL';
            }
          }
        }

        const explicitCritical = Boolean(
          r.isCritical ||
            r.flag === 'CRITICAL' ||
            r.flag === 'CRITICAL_LOW' ||
            r.flag === 'CRITICAL_HIGH'
        );
        const isPanic = explicitCritical || Boolean(computedFlag && computedFlag.startsWith('CRITICAL'));
        if (isPanic) hasCritical = true;

        const flagValue =
          explicitCritical && (!computedFlag || !computedFlag.startsWith('CRITICAL'))
            ? r.flag === 'CRITICAL_LOW' || r.flag === 'CRITICAL_HIGH'
              ? r.flag
              : 'CRITICAL'
            : computedFlag || (isPanic ? 'CRITICAL' : r.flag || 'NORMAL');

        const existingResult = catalogParam
          ? await tx.labResult.findFirst({
              where: { sampleId: sample.id, parameterId: catalogParam.id },
            })
          : await tx.labResult.findFirst({
              where: {
                sampleId: sample.id,
                parameterId: null,
                notes: { startsWith: `${paramName}:` },
              },
            });

        const storedValue =
          normalizedToCatalogUnit && normalizedNumeric !== null && !Number.isNaN(normalizedNumeric)
            ? String(Number(normalizedNumeric.toFixed(3)))
            : valStr;
        const storedUnit =
          normalizedToCatalogUnit && catalogParam?.unit
            ? catalogParam.unit
            : r.unit || (catalogParam ? catalogParam.unit || '' : '');
        const resultData = {
          sampleId: sample.id,
          parameterId: catalogParam ? catalogParam.id : undefined,
          value: storedValue,
          unit: storedUnit,
          referenceRange: r.referenceRange || computedRangeText,
          flag: flagValue,
          status: 'SUBMITTED',
          enteredById: userId,
          notes: `${paramName}: ${r.criticalMessage || r.notes || ''}`,
        };

        const result = existingResult
          ? await tx.labResult.update({
              where: { id: existingResult.id },
              data: resultData,
            })
          : await tx.labResult.create({
              data: resultData,
            });

        if (isPanic) {
          const alertText =
            r.criticalMessage || `${paramName}: ${valStr} ${r.unit || ''} (${flagValue})`.trim();
          await tx.criticalResult.create({
            data: {
              tenantId,
              patientId: sample.orderItem.order.patientId,
              orderItemId: sample.orderItemId,
              resultValue: alertText,
              status: 'PENDING',
            },
          });
        }

        createdResults.push({
          ...result,
          parameterName: paramName,
          parameter: paramName,
          isCritical: isPanic,
          flag: flagValue,
        });
      }

      const updatedSample = await tx.labSample.update({
        where: { id: sample.id },
        data: {
          status: hasCritical ? 'CRITICAL' : 'TESTED',
        },
        include: { results: true },
      });

      return { hasCritical, createdResults, updatedSample };
    });

    res.status(201).json({
      success: true,
      message: 'Laboratory results entered successfully',
      data: {
        criticalTriggered: outcome.hasCritical,
        results: outcome.createdResults,
        sample: outcome.updatedSample,
      },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/laboratory/critical-results (Tenant-isolated, DB-persisted)
router.get(
  '/critical-results',
  requireAnyPermission(['laboratory.results.enter', 'laboratory.results.read', 'laboratory.validate']),
  async (req, res, next) => {
    try {
      const tenantId = req.tenantId!;
      const rawRows = await req.prismaTenant.criticalResult.findMany({
        where: { tenantId, status: 'PENDING' },
        include: {
          patient: { select: { id: true, mrn: true, firstName: true, lastName: true } },
          orderItem: {
            include: {
              labSample: { select: { id: true, sampleId: true } },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      });
      const falseCriticalIds: string[] = [];
      const falseSampleIds: string[] = [];
      for (const cr of rawRows) {
        const rv = String(cr.resultValue || '');
        const firstNumMatch = rv.match(/([0-9]+(?:\.[0-9]+)?)/);
        const firstNum = firstNumMatch ? Number(firstNumMatch[1]) : NaN;
        const isFalsePlt = Number.isFinite(firstNum) && firstNum >= 150000 && firstNum <= 450000;
        const isFalseWbc = Number.isFinite(firstNum) && firstNum >= 4000 && firstNum <= 11000;
        if (isFalsePlt || isFalseWbc) {
          falseCriticalIds.push(cr.id);
          if (cr.orderItem?.labSample?.id) falseSampleIds.push(cr.orderItem.labSample.id);
        }
      }
      if (falseCriticalIds.length > 0) {
        await req.prismaTenant.criticalResult
          .updateMany({
            where: { id: { in: falseCriticalIds } },
            data: { status: 'ACKNOWLEDGED', acknowledgedAt: new Date() },
          })
          .catch(() => {});
        if (falseSampleIds.length > 0) {
          await req.prismaTenant.labSample
            .updateMany({
              where: { id: { in: falseSampleIds }, status: 'CRITICAL' },
              data: { status: 'TESTED' },
            })
            .catch(() => {});
        }
      }
      const rows = rawRows.filter((c: any) => !falseCriticalIds.includes(c.id));
      const [criticalSamples] = await Promise.all([
        req.prismaTenant.labSample.findMany({
          where: { tenantId, status: 'CRITICAL' },
          include: {
            patient: { select: { id: true, mrn: true, firstName: true, lastName: true } },
            orderItem: true,
            results: {
              where: { flag: { in: ['CRITICAL', 'CRITICAL_LOW', 'CRITICAL_HIGH'] } },
              take: 3,
            },
          },
          orderBy: { createdAt: 'desc' },
        }),
      ]);

      const coveredOrderItemIds = new Set(rows.map((r: any) => r.orderItemId).filter(Boolean));
      const mapped = rows.map((row: any) => ({
        id: row.id,
        tenantId: row.tenantId,
        patientId: row.patientId,
        patient: row.patient,
        orderItemId: row.orderItemId,
        sampleId: row.orderItem?.labSample?.id || null,
        sampleBarcode: row.orderItem?.labSample?.sampleId || null,
        resultValue: row.resultValue,
        criticalMessage: row.resultValue,
        status: 'UNACKNOWLEDGED',
        rawStatus: row.status,
        createdAt: row.createdAt,
      }));

      for (const s of criticalSamples) {
        if (s.orderItemId && coveredOrderItemIds.has(s.orderItemId)) continue;
        const firstCrit = s.results?.[0];
        const summaryText = firstCrit
          ? `${s.orderItem?.testName || 'Lab Result'}: ${firstCrit.value} ${firstCrit.unit || ''} (${firstCrit.flag})`.trim()
          : `${s.orderItem?.testName || 'Lab Investigation'} flagged CRITICAL`;
        mapped.push({
          id: `sample-${s.id}`,
          tenantId,
          patientId: s.patientId,
          patient: s.patient,
          orderItemId: s.orderItemId,
          sampleId: s.id,
          sampleBarcode: s.sampleId,
          resultValue: summaryText,
          criticalMessage: summaryText,
          status: 'UNACKNOWLEDGED',
          rawStatus: 'PENDING',
          createdAt: s.updatedAt || s.createdAt,
        });
      }

      res.json({ success: true, data: mapped });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/laboratory/critical-results/:id/acknowledge
router.post('/critical-results/:id/acknowledge', requireAnyPermission(['laboratory.results.enter', 'laboratory.validate']), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const body = AcknowledgeCriticalSchema.parse(req.body);

    const updated = await req.prismaTenant.$transaction(async (tx: any) => {
      let alert = await tx.criticalResult.findFirst({
        where: { id: req.params.id, tenantId },
      });
      if (!alert) {
        const fallbackSample = await tx.labSample.findFirst({
          where: { id: req.params.id, tenantId },
          include: {
            results: { where: { flag: { in: ['CRITICAL', 'CRITICAL_LOW', 'CRITICAL_HIGH'] } }, take: 3 },
          },
        });
        if (fallbackSample) {
          alert = await tx.criticalResult.findFirst({
            where: { tenantId, orderItemId: fallbackSample.orderItemId },
          });
          if (!alert) {
            const valSummary =
              (fallbackSample.results || [])
                .map((r: any) => `${r.notes?.split(':')[0] || 'Param'}: ${r.value}${r.unit ? ` ${r.unit}` : ''}`)
                .join('; ') || 'Critical lab value';
            alert = await tx.criticalResult.create({
              data: {
                tenantId,
                patientId: fallbackSample.patientId,
                orderItemId: fallbackSample.orderItemId,
                resultValue: valSummary,
                status: 'PENDING',
              },
            });
          }
        }
      }
      if (!alert) {
        throw AppError.notFound('Critical result alert not found');
      }
      if (alert.status === 'ACKNOWLEDGED') {
        throw AppError.badRequest('Critical result is already acknowledged', 'ALREADY_ACKNOWLEDGED');
      }

      const ackNotes = body.actionTaken || body.notes || 'Acknowledged by clinical staff';
      const ack = await tx.criticalResultAcknowledgment.create({
        data: {
          criticalResultId: alert.id,
          acknowledgedById: userId,
          method: body.method,
          notes: ackNotes,
        },
      });

      const updatedAlert = await tx.criticalResult.update({
        where: { id: alert.id },
        data: { status: 'ACKNOWLEDGED' },
      });

      await tx.auditLog.create({
        data: {
          tenantId,
          userId,
          action: 'CRITICAL_LAB_ALERT_ACKNOWLEDGED',
          entity: 'CriticalResult',
          entityId: alert.id,
          before: { status: alert.status },
          after: {
            status: 'ACKNOWLEDGED',
            acknowledgedById: userId,
            acknowledgedAt: (ack.createdAt || ack.acknowledgedAt)?.toISOString?.() || new Date().toISOString(),
            method: body.method,
            notes: ackNotes,
          },
        },
      });

      return {
        ...updatedAlert,
        status: 'ACKNOWLEDGED',
        actionTaken: ackNotes,
        acknowledgment: ack,
      };
    });

    void invalidateTenantCache(tenantId, 'dashboard:sidebar-badges');
    invalidateAnalyticsCache(tenantId);
    void notificationService.supersedeByDeepLink(tenantId, '/laboratory');

    res.json({
      success: true,
      message: 'Critical panic alert acknowledged',
      data: updated,
    });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 4. PATHOLOGIST VALIDATION & PDF REPORT GENERATION
// =========================================================================

// POST /api/v1/laboratory/samples/:id/validate
router.post('/samples/:id/validate', requirePermission('laboratory.validate'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;

    const txResult = await req.prismaTenant.$transaction(async (tx: any) => {
      const sample = await tx.labSample.findFirst({
        where: { id: req.params.id, tenantId },
        include: {
          orderItem: { include: { order: { include: { items: true } } } },
          results: { include: { parameter: { select: { id: true, name: true, code: true } } } },
        },
      });

      if (!sample) {
        throw AppError.notFound('Lab sample not found');
      }

      if (sample.status === 'VERIFIED') {
        return { sample, alreadyVerified: true };
      }

      if (sample.status === 'CANCELLED' || sample.status === 'REJECTED') {
        throw AppError.badRequest(
          `Cannot validate sample in status "${sample.status}"`,
          'INVALID_STATUS_TRANSITION'
        );
      }

      if (!sample.results || sample.results.length === 0) {
        throw AppError.badRequest(
          'Cannot validate sample before laboratory results are entered',
          'NO_RESULTS_TO_VALIDATE'
        );
      }

      if (sample.orderItem?.serviceId) {
        const expectedPanels = await tx.diagnosticPanel
          .findMany({
            where: { serviceId: sample.orderItem.serviceId },
            include: { parameter: { select: { name: true, code: true } } },
          })
          .catch(() => []);
        if (expectedPanels.length > 1) {
          const enteredIds = new Set(
            sample.results.map((r: any) => r.parameterId).filter(Boolean)
          );
          const enteredNames = new Set(
            sample.results.flatMap((r: any) => {
              const noteName = typeof r.notes === 'string' && r.notes.includes(':') ? r.notes.split(':')[0] : '';
              return [r.parameterName, r.parameter?.name, r.parameter?.code, noteName]
                .map((v) => String(v || '').trim().toLowerCase())
                .filter(Boolean);
            })
          );
          const missingParams = expectedPanels.filter(
            (panel: any) =>
              !enteredIds.has(panel.parameterId) &&
              !enteredNames.has(String(panel.parameter?.name || '').trim().toLowerCase()) &&
              !enteredNames.has(String(panel.parameter?.code || '').trim().toLowerCase())
          );
          const partialReason = String(req.body?.partialReason || '').trim();
          if (missingParams.length > 0 && partialReason.length < 5) {
            throw AppError.badRequest(
              `Panel validation requires all parameters (${missingParams.map((m: any) => m.parameter?.name).filter(Boolean).join(', ')} missing) or an explicit partialReason (min 5 chars).`,
              'PARTIAL_PANEL_REASON_REQUIRED'
            );
          }
        }
      }

      const pendingCriticalCount = await tx.criticalResult.count({
        where: { orderItemId: sample.orderItemId, status: 'PENDING' },
      });
      if (pendingCriticalCount > 0) {
        throw AppError.badRequest(
          'All critical/panic results must be acknowledged before sample validation',
          'CRITICAL_ACK_REQUIRED'
        );
      }

      const [verifiedSample] = await Promise.all([
        tx.labSample.update({
          where: { id: sample.id },
          data: { status: 'VERIFIED' },
          include: { results: true },
        }),
        tx.labResult.updateMany({
          where: { sampleId: sample.id },
          data: {
            status: 'VERIFIED',
            verifiedById: userId,
          },
        }),
        tx.investigationOrderItem.update({
          where: { id: sample.orderItemId },
          data: { status: 'VERIFIED' },
        }),
        ...(sample.orderItem?.order?.items
          ?.filter((it: any) => it.id !== sample.orderItemId)
          .every((it: any) => it.status === 'VERIFIED')
          ? [
              tx.investigationOrder.update({
                where: { id: sample.orderItem.orderId },
                data: { status: 'RESULT_AVAILABLE' },
              }),
            ]
          : []),
      ]);

      await tx.auditLog.create({
        data: {
          tenantId,
          userId,
          action: 'LAB_SAMPLE_VALIDATED',
          entity: 'LabSample',
          entityId: sample.id,
          before: { status: sample.status },
          after: {
            status: 'VERIFIED',
            sampleId: sample.sampleId,
            orderItemId: sample.orderItemId,
            verifiedById: userId,
          },
        },
      });

      return { sample: verifiedSample, alreadyVerified: false };
    });

    const updatedSample = txResult.sample;
    invalidateAnalyticsCache(tenantId);
    void invalidateTenantCache(tenantId, 'dashboard:sidebar-badges');
    if (txResult.alreadyVerified) {
      const publicReportToken = signPublicReportToken(updatedSample.sampleId, tenantId);
      return res.json({
        success: true,
        alreadyVerified: true,
        message: 'Laboratory investigation was already validated and authorized',
        data: updatedSample,
        publicReportToken,
      });
    }

    // Dispatch notification asynchronously so validation responds immediately
    void (async () => {
      try {
        const ordDoc = await req.prismaTenant.labSample.findFirst({
          where: { id: updatedSample.id },
          select: {
            orderItem: {
              select: {
                testName: true,
                order: {
                  select: {
                    doctor: { select: { userId: true } },
                    patient: { select: { id: true, firstName: true, email: true } },
                  },
                },
              },
            },
          },
        });
        const targetUserId = ordDoc?.orderItem?.order?.doctor?.userId || userId;
        const testLabel = ordDoc?.orderItem?.testName || 'Lab investigation';
        await notificationService.dispatch({
          tenantId,
          recipientId: targetUserId,
          channel: 'IN_APP',
          title: 'Lab Report Verified',
          message: `${testLabel} (${updatedSample.sampleId}) is verified and ready.`,
          priority: 'NORMAL',
          metadata: { link: '/laboratory/worklist', sampleId: updatedSample.id },
        });
        const pat = ordDoc?.orderItem?.order?.patient;
        if (pat?.id) {
          await notificationService.dispatch({
            tenantId,
            recipientId: pat.id,
            channel: 'IN_APP',
            title: 'Lab Report Ready',
            message: `Your ${testLabel} report (${updatedSample.sampleId}) is verified and available on the Patient Portal.`,
            deepLink: '/portal',
            metadata: { link: '/portal', sampleId: updatedSample.id },
          });
          if (pat.email) {
            await notificationService.dispatch({
              tenantId,
              recipientId: pat.id,
              recipientContact: pat.email,
              channel: 'EMAIL',
              title: `Lab Report Ready — ${testLabel}`,
              message: `Hello ${pat.firstName || 'Patient'},\n\nYour laboratory report for ${testLabel} (${updatedSample.sampleId}) is verified and ready to view on the Patient Portal.\n\nThank you.`,
              metadata: { sampleId: updatedSample.id },
            });
          }
        }
      } catch {
        // Non-blocking notification
      }
    })();

    const publicReportToken = signPublicReportToken(updatedSample.sampleId, tenantId);
    res.json({
      success: true,
      message: 'Laboratory investigation technically validated and authorized by Pathologist',
      data: {
        ...updatedSample,
        status: 'VERIFIED',
        publicReportToken,
        publicReportUrl: `/report/${encodeURIComponent(updatedSample.sampleId)}?token=${encodeURIComponent(publicReportToken)}`,
      },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/laboratory/samples/:id/public-link
router.get('/samples/:id/public-link', requirePermission('laboratory.results.read'), async (req, res, next) => {
  try {
    const sample = await req.prismaTenant.labSample.findFirst({
      where: { id: req.params.id, tenantId: req.tenantId! },
    });
    if (!sample) throw AppError.notFound('Lab sample not found');
    const token = signPublicReportToken(sample.sampleId, req.tenantId!);
    res.json({
      success: true,
      data: {
        sampleId: sample.sampleId,
        token,
        url: `/report/${encodeURIComponent(sample.sampleId)}?token=${encodeURIComponent(token)}`,
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/laboratory/samples/:id/revoke-public-link
router.post('/samples/:id/revoke-public-link', requirePermission('laboratory.validate'), async (req, res, next) => {
  try {
    const sample = await req.prismaTenant.labSample.findFirst({
      where: { id: req.params.id, tenantId: req.tenantId! },
    });
    if (!sample) throw AppError.notFound('Lab sample not found');
    const key = `revoked_lab_report_${sample.id}`;
    const existing = await req.prismaTenant.systemSetting.findFirst({
      where: { tenantId: req.tenantId!, key },
    });
    if (existing) {
      await req.prismaTenant.systemSetting.update({ where: { id: existing.id }, data: { value: 'true' } });
    } else {
      await req.prismaTenant.systemSetting.create({
        data: { tenantId: req.tenantId!, key, value: 'true' },
      });
    }
    res.json({ success: true, message: 'Public report link revoked' });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/laboratory/samples/:id/report-pdf (Download PDF Lab Report)
router.get('/samples/:id/report-pdf', requirePermission('laboratory.results.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const sample = await req.prismaTenant.labSample.findFirst({
      where: { id: req.params.id, tenantId },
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

    if (!sample) {
      throw AppError.notFound('Lab sample not found');
    }

    if (sample.status !== 'VERIFIED') {
      throw AppError.badRequest(
        'Laboratory report PDF can only be downloaded after Pathologist verification (status VERIFIED).',
        'REPORT_NOT_VERIFIED'
      );
    }

    const hospital = await req.prismaTenant.hospital.findFirst({ where: { tenantId } });

    const profile = await getHospitalProfile(req).catch(() => null);
    const verifiedResult = (sample.results || []).find((r: any) => (r as any).verifiedBy);
    const pdfBuffer = await pdfService.generateLabReportPdf(
      { ...sample, verifiedBy: (verifiedResult as any)?.verifiedBy },
      profile
        ? { ...(hospital || {}), name: profile.name, timezone: profile.timezone || hospital?.timezone }
        : hospital
    );

    const uploadedSetting = await req.prismaTenant.systemSetting.findFirst({
      where: { tenantId: req.tenantId!, key: `lab_report_file_${sample.id}` },
    });
    if (uploadedSetting) {
      const info = JSON.parse(uploadedSetting.value);
      const localFile = storageService.getFile(info.fileKey);
      if (localFile) {
        res.setHeader('Content-Type', info.mimeType || 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(info.fileName)}"`);
        return res.send(localFile.buffer);
      }
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="LabReport-${sample.sampleId || sample.id}.pdf"`);
    res.send(pdfBuffer);
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/laboratory/samples/:id/review (Doctor clinical review acknowledgement)
router.post(
  '/samples/:id/review',
  requireAnyPermission(['opd.consultation.create', 'ipd.rounds.create', 'laboratory.validate']),
  async (req, res, next) => {
    try {
      const sample = await req.prismaTenant.labSample.findFirst({
        where: { id: req.params.id },
      });
      if (!sample) throw AppError.notFound('Lab sample not found');
      if (sample.status !== 'VERIFIED') {
        throw AppError.badRequest(
          'Only VERIFIED laboratory results can be clinically reviewed',
          'INVALID_STATUS_TRANSITION'
        );
      }

      const log = await req.prismaTenant.auditLog.create({
        data: {
          tenantId: req.tenantId!,
          userId: req.user?.userId,
          action: 'LAB_RESULT_REVIEWED',
          entity: 'LabSample',
          entityId: sample.id,
          after: {
            sampleId: sample.sampleId,
            reviewedById: req.user?.userId,
            notes: req.body?.notes || null,
          },
        },
      });

      res.json({
        success: true,
        data: { sampleId: sample.id, reviewedAt: log.createdAt, reviewedById: req.user?.userId },
      });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/laboratory/samples/:id/reject (Reject Specimen & Allow Recollection)
router.post('/samples/:id/reject', requirePermission('laboratory.samples.collect'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const { reason } = req.body;
    if (!reason || String(reason).trim().length < 3) {
      throw AppError.badRequest('Specimen rejection reason is required');
    }

    const sample = await req.prismaTenant.labSample.findFirst({
      where: { id: req.params.id, tenantId },
    });
    if (!sample) throw AppError.notFound('Lab sample not found');
    if (sample.status === 'VERIFIED') {
      throw AppError.badRequest('Cannot reject an already verified sample', 'INVALID_STATUS_TRANSITION');
    }

    const updated = await req.prismaTenant.$transaction(async (tx: any) => {
      const s = await tx.labSample.update({
        where: { id: sample.id },
        data: { status: 'REJECTED' },
      });
      await tx.investigationOrderItem.update({
        where: { id: sample.orderItemId },
        data: { status: 'ORDERED' },
      });
      await tx.auditLog.create({
        data: {
          tenantId,
          userId,
          action: 'LAB_SAMPLE_REJECTED',
          entity: 'LabSample',
          entityId: sample.id,
          before: { status: sample.status },
          after: { status: 'REJECTED', reason },
        },
      });
      return s;
    });

    res.json({ success: true, message: 'Sample rejected and queued for recollection', data: updated });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/laboratory/samples/:id/results/:resultId/amend (Amend Result with Immutable Audit History)
router.patch('/samples/:id/results/:resultId/amend', requirePermission('laboratory.validate'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const { value, flag, reason } = req.body;
    if (!value || !reason || String(reason).trim().length < 3) {
      throw AppError.badRequest('Amended value and reason are required');
    }

    const result = await req.prismaTenant.labResult.findFirst({
      where: { id: req.params.resultId, sampleId: req.params.id, sample: { tenantId } },
    });
    if (!result) throw AppError.notFound('Lab result not found');

    const updated = await req.prismaTenant.$transaction(async (tx: any) => {
      const r = await tx.labResult.update({
        where: { id: result.id },
        data: {
          value: String(value),
          ...(flag ? { flag: String(flag) } : {}),
        },
      });
      await tx.auditLog.create({
        data: {
          tenantId,
          userId,
          action: 'LAB_RESULT_AMENDED',
          entity: 'LabResult',
          entityId: result.id,
          before: { value: result.value, flag: result.flag },
          after: { value: r.value, flag: r.flag, reason },
        },
      });
      return r;
    });

    res.json({ success: true, message: 'Lab result amended with audit history', data: updated });
  } catch (error) {
    next(error);
  }
});

// GET & POST /api/v1/laboratory/qc-records (Laboratory Quality Control Runs)
router.get('/qc-records', requirePermission('laboratory.results.enter'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const settings = await req.prismaTenant.systemSetting.findMany({
      where: { tenantId, key: { startsWith: 'lab_qc_' } },
      orderBy: { updatedAt: 'desc' },
    });
    res.json({ success: true, data: settings.map((s: any) => JSON.parse(s.value)) });
  } catch (error) {
    next(error);
  }
});

router.post('/qc-records', requirePermission('laboratory.results.enter'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const { analyzerId, testName, controlLevel, expectedRange, measuredValue, status = 'PASS' } = req.body;
    if (!testName || !measuredValue || !['PASS', 'FAIL'].includes(String(status))) {
      throw AppError.badRequest('testName, measuredValue, and status (PASS|FAIL) are required');
    }

    const id = `QC-${Date.now()}-${crypto.randomInt(100, 1000)}`;
    const record = {
      id,
      analyzerId: analyzerId || 'DEFAULT',
      testName,
      controlLevel: controlLevel || 'NORMAL',
      expectedRange: expectedRange || null,
      measuredValue: String(measuredValue),
      status,
      recordedById: userId,
      recordedAt: new Date().toISOString(),
    };

    await req.prismaTenant.systemSetting.create({
      data: { tenantId, key: `lab_qc_${id}`, value: JSON.stringify(record) },
    });
    res.status(201).json({ success: true, data: record });
  } catch (error) {
    next(error);
  }
});

const reportUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = ['application/pdf', 'image/jpeg', 'image/jpg', 'image/png', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'];
    if (allowed.includes(file.mimetype.toLowerCase())) cb(null, true);
    else cb(new Error(`Unsupported file type: ${file.mimetype}`));
  },
});

// POST /api/v1/laboratory/samples/:id/upload-report
router.post('/samples/:id/upload-report', requirePermission('laboratory.results.enter'), reportUpload.single('file'), async (req: any, res, next) => {
  try {
    const tenantId = req.tenantId!;
    if (!req.file) throw AppError.badRequest('Report file is required');

    const sample = await req.prismaTenant.labSample.findFirst({
      where: { id: req.params.id, tenantId },
      include: { orderItem: true },
    });
    if (!sample) throw AppError.notFound('Lab sample not found');

    const meta = await storageService.uploadFile(tenantId, req.file.originalname, req.file.mimetype, req.file.buffer);
    const key = `lab_report_file_${sample.id}`;
    const value = JSON.stringify({
      fileKey: meta.key,
      fileName: req.file.originalname,
      mimeType: req.file.mimetype,
      fileSize: req.file.size,
      notes: req.body?.notes || '',
      uploadedById: req.user!.userId,
      uploadedAt: new Date().toISOString(),
    });

    await req.prismaTenant.systemSetting.upsert({
      where: { tenantId_key: { tenantId, key } },
      update: { value },
      create: { tenantId, key, value },
    });

    await req.prismaTenant.labSample.update({
      where: { id: sample.id },
      data: {
        status: 'VERIFIED',
        notes: req.body?.notes || sample.notes,
      },
    });

    if (sample.orderItemId) {
      await req.prismaTenant.investigationOrderItem.update({
        where: { id: sample.orderItemId },
        data: { status: 'COMPLETED' },
      });
    }

    res.status(201).json({
      success: true,
      data: {
        sampleId: sample.id,
        fileName: req.file.originalname,
        mimeType: req.file.mimetype,
        status: 'VERIFIED',
      },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/laboratory/samples/:id/report-file
router.get('/samples/:id/report-file', requirePermission('laboratory.worklist.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const setting = await req.prismaTenant.systemSetting.findFirst({
      where: { tenantId, key: `lab_report_file_${req.params.id}` },
    });
    if (!setting) throw AppError.notFound('Lab report file not found');
    const info = JSON.parse(setting.value);
    const localFile = storageService.getFile(info.fileKey);
    if (localFile) {
      res.setHeader('Content-Type', info.mimeType || 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(info.fileName)}"`);
      return res.send(localFile.buffer);
    }
    const { downloadUrl } = await storageService.generateDownloadUrl(info.fileKey, tenantId);
    if (downloadUrl && (downloadUrl.startsWith('http://') || downloadUrl.startsWith('https://'))) {
      return res.redirect(downloadUrl);
    }
    throw AppError.notFound('Lab report file not found');
  } catch (error) {
    next(error);
  }
});

export default router;
