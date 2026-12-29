import { Router } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { prisma } from '@enterprise-hms/database';
import { authenticateToken, requireAnyPermission, requireModule, requirePermission } from '../middleware/auth';
import { AppError } from '../utils/errors';
import { getHospitalProfile } from '../utils/hospitalProfile';
import { assertTenantOwnership } from '../utils/tenantOwnership';
import { moneySchema, quantitySchema } from '@enterprise-hms/types';
import { pdfService } from '../services/pdfService';
import { roundMoney, calculateLineTotal, computeBillTotals, toPaise, fromPaise } from '../utils/money';
import { loadReconciledRevenueMetrics } from '../utils/revenueReconciliation';
import {
  DISCOUNT_APPROVAL_THRESHOLD_PERCENT,
  applyBillDiscount,
  measureBillDiscount,
  requestDiscountApproval,
} from '../utils/billDiscount';
import { tryAutoPostJournal, invalidateReconcileCache } from '../services/glPostingService';
import { getAdmissionBillingClearance } from '../services/billingClearanceService';
import { getOrSetCache, invalidateTenantCache, tenantCacheKey } from '../services/cacheService';
import { invalidateAnalyticsCache } from '../services/analyticsService';
import { invalidateTenantCache as invalidateTenantNs } from '../utils/tenantCache';
import { buildPaginationMeta, parsePagination } from '../utils/pagination';
import { notificationService } from '../services/notifications';
import {
  getPaymentGateway,
  getRazorpayKeyId,
  verifyWebhookSignature,
} from '../services/integrations/payments';

const router = Router();

// ---------------------------------------------------------------------------
// Razorpay webhook (public — Razorpay calls this; signature-verified).
// Registered BEFORE authenticateToken on purpose. Raw body is provided by
// the express.raw parser mounted for this path in index.ts.
// ---------------------------------------------------------------------------
router.post('/payments/webhook', async (req, res) => {
  try {
    const secret = process.env.PAYMENT_WEBHOOK_SECRET;
    if (!secret) {
      return res.status(503).json({
        success: false,
        error: { code: 'WEBHOOK_NOT_CONFIGURED', message: 'PAYMENT_WEBHOOK_SECRET is not set' },
      });
    }

    const signature = (req.headers['x-razorpay-signature'] as string) || '';
    const rawBody: Buffer = Buffer.isBuffer(req.body)
      ? req.body
      : Buffer.from(JSON.stringify(req.body || {}));

    if (!verifyWebhookSignature(rawBody, signature, secret)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_SIGNATURE', message: 'Webhook signature verification failed' },
      });
    }

    const event = JSON.parse(rawBody.toString('utf8'));
    const paymentEntity = event?.payload?.payment?.entity;
    const eventId =
      (req.headers['x-razorpay-event-id'] as string) ||
      (paymentEntity?.order_id ? `${event.event}:${paymentEntity.id || ''}:${paymentEntity.order_id}` : null);

    if (eventId && paymentEntity?.order_id) {
      const pendingForReplay = await prisma.payment.findFirst({
        where: { transactionRef: { in: [paymentEntity.order_id, paymentEntity.id || ''] } },
        select: { tenantId: true },
      });
      if (pendingForReplay) {
        const replayKey = `webhook_evt_${eventId}`;
        const existingEvt = await prisma.systemSetting.findFirst({
          where: { tenantId: pendingForReplay.tenantId, key: replayKey },
        });
        if (existingEvt) {
          return res.json({ success: true, deduplicated: true });
        }
        await prisma.systemSetting.create({
          data: {
            tenantId: pendingForReplay.tenantId,
            key: replayKey,
            value: JSON.stringify({ event: event.event, processedAt: new Date().toISOString() }),
          },
        });
      }
    }

    if (event.event === 'payment.failed' && paymentEntity?.order_id) {
      await prisma.payment.updateMany({
        where: { transactionRef: paymentEntity.order_id, status: 'PENDING' },
        data: { status: 'FAILED' },
      });
    } else if (
      (event.event === 'payment.captured' || event.event === 'order.paid') &&
      paymentEntity?.order_id
    ) {
      await prisma.$transaction(async (tx) => {
        const pending = await tx.payment.findFirst({
          where: { transactionRef: paymentEntity.order_id, status: 'PENDING' },
        });

        if (!pending) return;

        const claimed = await tx.payment.updateMany({
          where: { id: pending.id, status: 'PENDING' },
          data: { status: 'SUCCESS', transactionRef: paymentEntity.id },
        });
        if (claimed.count === 0) return;

        if (typeof paymentEntity.amount === 'number') {
          const expectedPaise = Math.round(pending.amount * 100);
          if (Math.abs(paymentEntity.amount - expectedPaise) > 100) {
            return;
          }
        }

        if (pending.billId) {
          const bill = await tx.bill.findUnique({ where: { id: pending.billId } });
          if (bill && bill.status !== 'CANCELLED') {
            const newPaidAmount = roundMoney(bill.paidAmount + pending.amount);
            const newBalance = Math.max(0, roundMoney(bill.grossTotal - newPaidAmount));
            const billUpd = await tx.bill.updateMany({
              where: { id: bill.id, paidAmount: bill.paidAmount },
              data: {
                paidAmount: newPaidAmount,
                outstandingAmount: newBalance,
                status: newBalance <= 0.009 ? 'PAID' : 'PARTIALLY_PAID',
                patientPayable: Math.max(
                  0,
                  roundMoney(bill.grossTotal - newPaidAmount - (bill.payerExpected || 0))
                ),
              },
            });
            if (billUpd.count === 0) {
              throw AppError.conflict('Bill was updated concurrently during webhook settlement');
            }
            await tryAutoPostJournal(tx, {
              tenantId: pending.tenantId,
              userId: pending.receivedById,
              eventType: 'PAYMENT_RECEIVED',
              sourceModule: 'BILLING',
              sourceRefId: pending.id,
              amount: pending.amount,
              description: `Online Payment Receipt (${pending.receiptNumber})`,
            });
          }
        }
      });
    }

    res.json({ success: true });
  } catch (err) {
    console.error('[Billing Webhook] Error:', err);
    res.status(500).json({ success: false });
  }
});

// Authentication and Module Enforcement
router.use(authenticateToken);
router.use(requireModule('billing'));
router.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.on('finish', () => {
      if (res.statusCode < 400 && req.tenantId) {
        invalidateAnalyticsCache(req.tenantId);
        void invalidateTenantCache(req.tenantId, 'analytics');
        void invalidateTenantCache(req.tenantId, 'dashboard');
        void invalidateTenantNs(req.tenantId, 'dashboard:sidebar-badges');
      }
    });
  }
  next();
});

// Validation Schemas
const CreateBillSchema = z.object({
  patientId: z.string().min(1),
  encounterId: z.string().optional(),
  billType: z.enum(['OPD', 'IPD', 'EMERGENCY', 'PHARMACY']).default('OPD'),
  tariffId: z.string().optional(),
  items: z.array(
    z.object({
      chargeMasterId: z.string().optional(),
      serviceName: z.string().optional(),
      description: z.string().optional(),
      serviceCode: z.string().optional(),
      category: z.string().optional(),
      quantity: quantitySchema(1, 'Quantity').default(1),
      unitPrice: moneySchema('Unit price').optional(),
      rate: moneySchema('Rate').optional(),
      discountAmount: moneySchema('Discount').default(0),
      taxAmount: moneySchema('Tax').default(0),
      sourceModule: z.string().optional(),
      sourceRefId: z.string().optional(),
    })
  ).optional(),
});

const AddBillItemSchema = z.object({
  chargeMasterId: z.string().optional(),
  serviceName: z.string().optional(),
  description: z.string().optional(),
  quantity: quantitySchema(1, 'Quantity').default(1),
  unitPrice: moneySchema('Unit price').optional(),
  rate: moneySchema('Rate').optional(),
  discountAmount: moneySchema('Discount').default(0),
  taxAmount: moneySchema('Tax').default(0),
  sourceModule: z.string().optional(),
  sourceRefId: z.string().optional(),
});

const ProcessPaymentSchema = z.object({
  amount: moneySchema('Payment amount').refine((v) => v > 0, {
    message: 'Payment amount must be greater than 0',
  }),
  paymentMethod: z.string().optional(),
  paymentMode: z.string().optional(),
  transactionRef: z.string().optional(),
  referenceNumber: z.string().optional(),
});

const RefundPaymentSchema = z.object({
  amount: moneySchema('Refund amount').refine((v) => v > 0, {
    message: 'Refund amount must be greater than 0',
  }),
  refundMethod: z.enum(['CASH', 'CARD', 'UPI', 'BANK_TRANSFER', 'ORIGINAL_METHOD']).default('CASH'),
  reason: z.string().min(3, 'Refund reason is required'),
  transactionRef: z.string().optional(),
});

const CreateAdvanceSchema = z.object({
  patientId: z.string().min(1, 'Patient ID is required'),
  amount: moneySchema('Advance amount').refine((v) => v > 0, {
    message: 'Advance amount must be greater than 0',
  }),
  paymentMethod: z.enum(['CASH', 'CARD', 'UPI', 'BANK_TRANSFER']).default('CASH'),
  transactionRef: z.string().optional(),
});

const ApplyAdvanceSchema = z.object({
  amount: moneySchema('Amount').refine((v) => v > 0, {
    message: 'Amount must be greater than 0',
  }).optional(),
});

const ReverseBillItemSchema = z.object({
  reason: z.string().min(3, 'Reversal reason is required'),
});

const CreditNoteSchema = z.object({
  amount: moneySchema('Credit note amount').refine((v) => v > 0, {
    message: 'Credit note amount must be greater than 0',
  }),
  reason: z.string().min(3, 'Credit note reason is required'),
  category: z.string().default('BILLING_ADJUSTMENT'),
});

const ApplyDiscountSchema = z.object({
  discountType: z.enum(['FIXED', 'PERCENTAGE']),
  value: z.number().positive('Discount value must be greater than 0'),
  category: z.string().min(2, 'Discount category is required'),
  reason: z.string().min(3, 'Discount reason is required'),
  approvedBy: z.string().optional(),
});

const AllocatePaymentSchema = z.object({
  patientId: z.string().min(1, 'Patient ID is required'),
  amount: moneySchema('Total payment amount').refine((v) => v > 0, {
    message: 'Payment amount must be greater than 0',
  }),
  paymentMethod: z.enum(['CASH', 'CARD', 'UPI', 'BANK_TRANSFER', 'CHEQUE', 'ADVANCE']),
  transactionRef: z.string().optional(),
  allocations: z
    .array(
      z.object({
        billId: z.string().min(1),
        amount: moneySchema('Allocation amount').refine((v) => v > 0, {
          message: 'Allocation amount must be greater than 0',
        }),
      })
    )
    .min(1, 'At least one bill allocation is required'),
});

const PackageSchema = z.object({
  code: z.string().min(2, 'Package code is required'),
  name: z.string().min(2, 'Package name is required'),
  category: z.string().default('PACKAGE'),
  packagePrice: moneySchema('Package price').refine((v) => v >= 0),
  inclusions: z.array(z.string()).default([]),
  exclusions: z.array(z.string()).default([]),
  validFrom: z.string().optional(),
  validTo: z.string().optional(),
  isActive: z.boolean().default(true),
});

function generateBillNumber(prefix: string = 'BL'): string {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomInt(1000, 10000);
  return `${prefix}-${dateStr}-${rand}`;
}

function generateReceiptNumber(): string {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomInt(1000, 10000);
  return `RCPT-${dateStr}-${rand}`;
}

async function generateUniqueReceiptNumber(): Promise<string> {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  for (let i = 0; i < 15; i++) {
    const candidate = `RCPT-${dateStr}-${crypto.randomInt(1000, 10000)}`;
    const existing = await prisma.payment.findFirst({
      where: { receiptNumber: candidate },
      select: { id: true },
    });
    if (!existing) return candidate;
  }
  return `RCPT-${dateStr}-${crypto.randomInt(10000, 100000)}`;
}

async function getOrCreateDefaultChargeMaster(client: any, tenantId: string, code: string, name: string, category: string) {
  const scopedCode = `${tenantId.slice(0, 8)}:${code}`;
  let charge = await client.chargeMaster.findFirst({
    where: { tenantId, code: { in: [code, scopedCode] } },
  });
  if (charge) return charge;
  charge = await client.chargeMaster.findFirst({ where: { tenantId } });
  if (charge) return charge;

  const globalMatch = await prisma.chargeMaster.findFirst({
    where: { code },
    select: { id: true, tenantId: true },
  });
  const targetCode = globalMatch && globalMatch.tenantId !== tenantId ? scopedCode : code;
  return client.chargeMaster.create({
    data: { tenantId, code: targetCode, name, category, taxRate: 0 },
  });
}

const withOutstanding = (bill: any) => ({
  ...bill,
  outstandingAmount: roundMoney(Math.max(0, (bill.grossTotal || 0) - (bill.paidAmount || 0))),
});

// =========================================================================
// 1. TARIFFS & CHARGE MASTER
// =========================================================================

// GET /api/v1/billing/tariffs
router.get('/tariffs', requirePermission('billing.tariffs.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { category } = req.query;

    const tariffs = await getOrSetCache<any[]>(
      tenantCacheKey(tenantId, 'tariffs', 'active'),
      900,
      () =>
        req.prismaTenant.tariff.findMany({
          where: { tenantId, isActive: true },
          include: {
            items: {
              include: { chargeMaster: true },
            },
          },
          orderBy: { createdAt: 'desc' },
        })
    );

    let result = tariffs;
    if (category) {
      result = tariffs.filter((t: any) =>
        t.items.some((i: any) => i.chargeMaster?.category === String(category))
      );
    }

    res.json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/billing/tariffs (Create Tariff)
router.post('/tariffs', requirePermission('billing.tariffs.manage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    let hospitalId = req.hospitalId || (req.user as any)?.hospitalId;
    if (!hospitalId) {
      const h = await req.prismaTenant.hospital.findFirst({ where: { tenantId } });
      if (h) hospitalId = h.id;
    }
    if (!hospitalId) {
      throw AppError.badRequest('Hospital context is required. You do not have a hospital assigned. Please contact the system administrator to assign a hospital to your account.');
    }

    const TariffBodySchema = z.object({
      name: z.string().min(1, 'Tariff name is required'),
      code: z.string().optional(),
      category: z.string().default('CONSULTATION'),
      rate: moneySchema('Tariff rate').default(100),
      taxPercent: z.number().min(0).max(100).default(0),
      tariffType: z.string().default('GENERAL'),
    });
    const parsed = TariffBodySchema.parse(req.body);

    // Codes are unique across all hospitals, so a code another hospital already uses is stored
    // with this hospital's prefix
    const tenantPrefix = `${tenantId.slice(0, 8).toUpperCase()}:`;
    const chargeCode = `CHG-${parsed.code || Date.now()}`;
    const tariffCode = parsed.code || `TAR-${Date.now()}`;
    const [existingCharge, ownTariff, otherCharge, otherTariff] = await Promise.all([
      req.prismaTenant.chargeMaster.findFirst({
        where: { tenantId, code: { in: [chargeCode, `${tenantPrefix}${chargeCode}`] } },
      }),
      req.prismaTenant.tariff.findFirst({
        where: { tenantId, code: { in: [tariffCode, `${tenantPrefix}${tariffCode}`] } },
        select: { id: true },
      }),
      prisma.chargeMaster.findFirst({ where: { code: chargeCode, tenantId: { not: tenantId } }, select: { id: true } }),
      prisma.tariff.findFirst({ where: { code: tariffCode, tenantId: { not: tenantId } }, select: { id: true } }),
    ]);
    if (ownTariff) {
      throw AppError.conflict(`Tariff code ${tariffCode} is already in use`, 'TARIFF_CODE_IN_USE');
    }
    const charge = existingCharge
      ? await req.prismaTenant.chargeMaster.update({
          where: { id: existingCharge.id },
          data: { name: parsed.name, category: parsed.category, taxRate: parsed.taxPercent },
        })
      : await req.prismaTenant.chargeMaster.create({
          data: {
            tenantId,
            code: otherCharge ? `${tenantPrefix}${chargeCode}` : chargeCode,
            name: parsed.name,
            category: parsed.category,
            taxRate: parsed.taxPercent,
          },
        });

    const tariff = await req.prismaTenant.tariff.create({
      data: {
        tenantId,
        hospitalId,
        name: parsed.name,
        code: otherTariff ? `${tenantPrefix}${tariffCode}` : tariffCode,
        tariffType: parsed.tariffType,
        validFrom: new Date(),
        items: {
          create: [
            {
              chargeMasterId: charge.id,
              price: roundMoney(parsed.rate),
              discount: 0,
            },
          ],
        },
      },
      include: {
        items: {
          include: { chargeMaster: true },
        },
      },
    });

    res.status(201).json({ success: true, data: tariff });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/billing/charges
router.get('/charges', requirePermission('billing.tariffs.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const charges = await req.prismaTenant.chargeMaster.findMany({
      where: { tenantId, isActive: true },
      orderBy: { category: 'asc' },
    });

    res.json({ success: true, data: charges });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 2. INVOICES & BILLS
// =========================================================================

// GET /api/v1/billing/summary — canonical revenue summary shared with Reports & Dashboard
router.get(
  '/summary',
  requireAnyPermission(['billing.bills.read', 'billing.payments.read', 'billing.cashier']),
  async (req, res, next) => {
    try {
      const tenantId = req.tenantId!;
      const { from, to, branchId } = req.query as Record<string, string>;
      const parseBound = (val?: string, endOfDay = false): Date | undefined => {
        if (!val || val === 'undefined' || val === 'null') return undefined;
        const trimmed = val.trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
          const ist = new Date(endOfDay ? `${trimmed}T23:59:59.999+05:30` : `${trimmed}T00:00:00.000+05:30`);
          if (!Number.isNaN(ist.getTime())) return ist;
        }
        const d = new Date(trimmed);
        if (Number.isNaN(d.getTime())) return undefined;
        return d;
      };
      const resolvedBranchId = branchId && branchId !== 'all' ? branchId : req.branchId || undefined;
      const fromBound = parseBound(from, false);
      const toBound = parseBound(to, true);
      const summary = await loadReconciledRevenueMetrics(req.prismaTenant, tenantId, {
        from: fromBound,
        to: toBound,
        hospitalId: req.hospitalId || undefined,
        branchId: resolvedBranchId,
      });
      res.json({
        success: true,
        data: {
          ...summary,
          scope: {
            from: fromBound ? fromBound.toISOString() : null,
            to: toBound ? toBound.toISOString() : null,
            branchId: resolvedBranchId || null,
            label: fromBound || toBound ? 'DATE_RANGE' : 'ALL_TIME',
          },
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/billing/bills
router.get('/bills', requirePermission('billing.bills.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { patientId, status, billType, from, to, search, q, page = '1', limit = '50' } = req.query;

    const where: any = { tenantId };
    const real = (v: any) => v && v !== 'undefined' && v !== 'null';
    if (real(patientId)) where.patientId = String(patientId);
    if (real(status)) {
      const s = String(status).toUpperCase();
      where.status = s === 'FINALIZED' || s === 'INVOICED' ? { in: ['INVOICED', 'FINALIZED'] } : s;
    }
    if (real(billType)) where.billType = String(billType);
    if (real(from) || real(to)) {
      where.billDate = {};
      if (real(from)) {
        const fromStr = String(from);
        where.billDate.gte = new Date(fromStr.includes('T') ? fromStr : `${fromStr}T00:00:00.000Z`);
      }
      if (real(to)) {
        const toStr = String(to);
        where.billDate.lte = new Date(toStr.includes('T') ? toStr : `${toStr}T23:59:59.999Z`);
      }
    }
    const rawSearch = String((real(search) ? search : real(q) ? q : '') || '').trim();
    if (rawSearch) {
      const numericQuery = Number(rawSearch.replace(/[,₹\s]/g, ''));
      const isNumeric = Number.isFinite(numericQuery) && rawSearch.replace(/[,₹.\s]/g, '').length > 0 && /^\d+(\.\d+)?$/.test(rawSearch.replace(/[,₹\s]/g, ''));
      where.OR = [
        { billNumber: { contains: rawSearch, mode: 'insensitive' } },
        { patient: { firstName: { contains: rawSearch, mode: 'insensitive' } } },
        { patient: { lastName: { contains: rawSearch, mode: 'insensitive' } } },
        { patient: { mrn: { contains: rawSearch, mode: 'insensitive' } } },
        ...(isNumeric
          ? [
              { grossTotal: { gte: numericQuery - 0.01, lte: numericQuery + 0.01 } },
              { outstandingAmount: { gte: numericQuery - 0.01, lte: numericQuery + 0.01 } },
              { paidAmount: { gte: numericQuery - 0.01, lte: numericQuery + 0.01 } },
              { items: { some: { totalPrice: { gte: numericQuery - 0.01, lte: numericQuery + 0.01 } } } },
            ]
          : []),
      ];
    }

    const { page: pageNum, limit: take, skip } = parsePagination(req.query, 20, 200);

    const [bills, total] = await Promise.all([
      req.prismaTenant.bill.findMany({
        where,
        include: {
          patient: {
            select: { id: true, mrn: true, firstName: true, lastName: true, gender: true, mobile: true },
          },
          items: true,
          payments: true,
        },
        orderBy: { createdAt: 'desc' },
        take,
        skip,
      }),
      req.prismaTenant.bill.count({ where }),
    ]);

    res.json({
      success: true,
      data: bills.map(withOutstanding),
      pagination: buildPaginationMeta(pageNum, take, total),
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/billing/bills/:id (Bill Detail)
router.get('/bills/:id', requirePermission('billing.bills.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const bill = await req.prismaTenant.bill.findFirst({
      where: { tenantId, id: req.params.id },
      include: {
        patient: true,
        items: {
          include: { chargeMaster: true },
        },
        payments: {
          include: {
            receivedBy: { select: { firstName: true, lastName: true, email: true } },
            refunds: true,
          },
        },
        claims: {
          include: { provider: true, tpa: true },
        },
        hospital: { select: { name: true } },
      },
    });

    if (!bill) {
      throw AppError.notFound('Bill invoice not found');
    }

    res.json({ success: true, data: withOutstanding(bill) });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/billing/bills (Create Bill)
router.post('/bills', requirePermission('billing.bills.create'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    let hospitalId = req.hospitalId || (req.user as any)?.hospitalId;
    let branchId = req.branchId || (req.user as any)?.branchId;

    if (!hospitalId || !branchId) {
      const hospital = await req.prismaTenant.hospital.findFirst({ where: { tenantId } });
      if (hospital) {
        hospitalId = hospital.id;
        const branch = await req.prismaTenant.branch.findFirst({ where: { hospitalId } });
        if (branch) branchId = branch.id;
      }
    }

    const body = CreateBillSchema.parse(req.body);
    await assertTenantOwnership(tenantId, {
      patientId: body.patientId,
      encounterId: body.encounterId,
      hospitalId,
      branchId,
    });

    if (body.tariffId) {
      const tariff = await req.prismaTenant.tariff.findFirst({
        where: { id: body.tariffId, tenantId },
        select: { id: true },
      });
      if (!tariff) throw AppError.notFound('Tariff not found in your organization');
    }

    const defaultCharge = await getOrCreateDefaultChargeMaster(
      req.prismaTenant,
      tenantId,
      'GEN-CONSULT',
      'General Consultation',
      'CONSULTATION'
    );

    const itemsToCreate: any[] = [];
    for (const i of body.items || []) {
      let chargeMasterId = defaultCharge.id;
      let defaultTaxRate = 0;
      if (i.chargeMasterId) {
        const cm = await req.prismaTenant.chargeMaster.findFirst({
          where: { id: i.chargeMasterId, tenantId },
          select: { id: true, taxRate: true },
        });
        if (!cm) throw AppError.notFound('ChargeMaster item not found in your organization');
        chargeMasterId = cm.id;
        defaultTaxRate = Number(cm.taxRate || 0);
      }

      const price = roundMoney(i.unitPrice ?? i.rate ?? 0);
      const discount = roundMoney(i.discountAmount || 0);
      const taxableBase = Math.max(0, roundMoney(price * i.quantity - discount));
      const tax =
        i.taxAmount !== undefined
          ? roundMoney(i.taxAmount)
          : defaultTaxRate > 0
          ? roundMoney((taxableBase * defaultTaxRate) / 100)
          : 0;
      const lineTotal = calculateLineTotal(i.quantity, price, discount, tax);

      itemsToCreate.push({
        chargeMasterId,
        serviceName: i.serviceName || i.description || 'Medical Service',
        quantity: i.quantity,
        unitPrice: price,
        discountAmount: discount,
        taxAmount: tax,
        lineTotal,
        sourceModule: i.sourceModule || i.category || 'OPD',
        sourceRefId: i.sourceRefId,
      });
    }

    const totals = computeBillTotals(itemsToCreate, 0, 0);

    let creatorId = req.user?.userId;
    if (!creatorId) {
      const u = await req.prismaTenant.user.findFirst({ where: { tenantId } });
      creatorId = u?.id;
    }

    const billNumber = generateBillNumber('BL');
    const bill = await req.prismaTenant.bill.create({
      data: {
        tenantId,
        billNumber,
        billType: body.billType,
        status: 'DRAFT',
        subTotal: totals.subTotal,
        totalDiscount: totals.totalDiscount,
        totalTax: totals.totalTax,
        grossTotal: totals.grossTotal,
        paidAmount: 0,
        outstandingAmount: totals.grossTotal,
        patientPayable: totals.grossTotal,
        patient: { connect: { id: body.patientId } },
        hospital: { connect: { id: hospitalId! } },
        branch: { connect: { id: branchId! } },
        createdBy: { connect: { id: creatorId! } },
        ...(body.encounterId ? { encounter: { connect: { id: body.encounterId } } } : {}),
        ...(body.tariffId ? { tariff: { connect: { id: body.tariffId } } } : {}),
        items: {
          create: itemsToCreate,
        },
      },
      include: {
        items: true,
        patient: true,
      },
    });

    res.status(201).json({
      success: true,
      message: 'Bill invoice created successfully',
      data: {
        ...bill,
        totalAmount: bill.grossTotal,
        balanceAmount: bill.outstandingAmount,
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/billing/bills/:id/items (Add Item to Bill)
router.post('/bills/:id/items', requirePermission('billing.bills.edit'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const body = AddBillItemSchema.parse(req.body);

    const updatedBill = await req.prismaTenant.$transaction(async (tx: any) => {
      const bill = await tx.bill.findFirst({
        where: { tenantId, id: req.params.id },
        include: { items: true },
      });

      if (!bill) {
        throw AppError.notFound('Bill invoice not found');
      }

      if (bill.status !== 'DRAFT') {
        throw AppError.badRequest(
          `Cannot modify bill with status ${bill.status}; finalized/invoiced bills are immutable. Create a new draft bill or credit note.`,
          'INVOICE_IMMUTABLE'
        );
      }

      let chargeMasterId = body.chargeMasterId;
      if (chargeMasterId) {
        const cm = await tx.chargeMaster.findFirst({
          where: { id: chargeMasterId, tenantId },
          select: { id: true },
        });
        if (!cm) throw AppError.notFound('ChargeMaster item not found in your organization');
      } else {
        const defaultCharge = await getOrCreateDefaultChargeMaster(
          tx,
          tenantId,
          'MISC-001',
          'Miscellaneous Clinical Service',
          'MISC'
        );
        chargeMasterId = defaultCharge.id;
      }

      const price = roundMoney(body.unitPrice ?? body.rate ?? 0);
      const discount = roundMoney(body.discountAmount || 0);
      const tax = roundMoney(body.taxAmount || 0);
      const lineTotal = calculateLineTotal(body.quantity, price, discount, tax);
      const targetModule = body.sourceModule || 'OPD';
      const targetServiceName = (body.serviceName || body.description || 'Clinical Service').trim();

      if (body.sourceRefId) {
        const dupByRef = bill.items.find(
          (it: any) => it.sourceModule === targetModule && it.sourceRefId === body.sourceRefId
        );
        if (dupByRef) {
          throw AppError.conflict('Charge item with this source reference already exists on this bill', 'DUPLICATE_BILL_ITEM');
        }
      }

      const dupByName = bill.items.find(
        (it: any) =>
          String(it.serviceName || '').trim().toLowerCase() === targetServiceName.toLowerCase() &&
          it.sourceModule === targetModule
      );
      if (
        dupByName &&
        (!(req.body as any)?.allowDuplicate ||
          String((req.body as any)?.duplicateReason || '').trim().length < 5)
      ) {
        throw AppError.conflict(
          `Duplicate charge "${targetServiceName}" already exists on this draft bill. Provide allowDuplicate=true and duplicateReason (min 5 chars) to add again.`,
          'DUPLICATE_BILL_ITEM'
        );
      }

      const newItem = await tx.billItem.create({
        data: {
          billId: bill.id,
          chargeMasterId,
          serviceName: targetServiceName,
          quantity: body.quantity,
          unitPrice: price,
          discountAmount: discount,
          taxAmount: tax,
          lineTotal,
          sourceModule: body.sourceModule || 'OPD',
          sourceRefId: body.sourceRefId,
        },
      });

      const itemDiscountSum = roundMoney(
        bill.items.reduce((s: number, it: any) => s + (it.discountAmount || 0), 0)
      );
      const extraBillDiscount = Math.max(0, roundMoney((bill.totalDiscount || 0) - itemDiscountSum));
      const allItems = [...bill.items, newItem];
      const itemTotals = computeBillTotals(allItems, bill.paidAmount || 0, bill.payerExpected || 0);
      const totalDiscount = roundMoney(itemTotals.totalDiscount + extraBillDiscount);
      const grossTotal = Math.max(0, roundMoney(itemTotals.subTotal - totalDiscount + itemTotals.totalTax));
      const outstandingAmount = Math.max(0, roundMoney(grossTotal - (bill.paidAmount || 0)));
      const totals = {
        ...itemTotals,
        totalDiscount,
        grossTotal,
        outstandingAmount,
        patientPayable: Math.max(0, roundMoney(outstandingAmount - (bill.payerExpected || 0))),
      };

      return tx.bill.update({
        where: { id: bill.id },
        data: {
          subTotal: totals.subTotal,
          totalDiscount: totals.totalDiscount,
          totalTax: totals.totalTax,
          grossTotal: totals.grossTotal,
          outstandingAmount: totals.outstandingAmount,
          patientPayable: totals.patientPayable,
        },
        include: { items: true, patient: true },
      });
    });

    res.json({
      success: true,
      message: 'Item added to bill',
      data: {
        ...updatedBill,
        totalAmount: updatedBill.grossTotal,
        balanceAmount: updatedBill.outstandingAmount,
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/billing/bills/:id/finalize
router.post('/bills/:id/finalize', requirePermission('billing.bills.finalize'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;

    const updatedBill = await req.prismaTenant.$transaction(async (tx: any) => {
      const bill = await tx.bill.findFirst({
        where: { tenantId, id: req.params.id },
        include: { items: true },
      });

      if (!bill) {
        throw AppError.notFound('Bill invoice not found');
      }

      if (bill.status === 'CANCELLED') {
        throw AppError.badRequest('Cannot finalize a cancelled bill', 'INVALID_STATUS_TRANSITION');
      }

      if (bill.items.length === 0) {
        throw AppError.badRequest('Cannot finalize a bill with 0 items');
      }

      const itemTotals = computeBillTotals(bill.items, bill.paidAmount || 0, bill.payerExpected || 0);
      const effectiveDiscount = Math.max(itemTotals.totalDiscount, roundMoney(bill.totalDiscount || 0));
      const effectiveGross = Math.max(0, roundMoney(itemTotals.subTotal - effectiveDiscount + itemTotals.totalTax));
      const effectiveOutstanding = Math.max(0, roundMoney(effectiveGross - (bill.paidAmount || 0)));
      const effectivePatientPayable = Math.max(0, roundMoney(effectiveOutstanding - (bill.payerExpected || 0)));
      const totals = {
        ...itemTotals,
        totalDiscount: effectiveDiscount,
        grossTotal: effectiveGross,
        outstandingAmount: effectiveOutstanding,
        patientPayable: effectivePatientPayable,
      };
      const invoiceNumber = bill.billNumber.startsWith('INV-')
        ? bill.billNumber
        : generateBillNumber('INV');

      const nextStatus =
        totals.outstandingAmount <= 0.009
          ? 'PAID'
          : (bill.paidAmount || 0) > 0
          ? 'PARTIALLY_PAID'
          : 'INVOICED';

      const finalizedBill = await tx.bill.update({
        where: { id: bill.id },
        data: {
          billNumber: invoiceNumber,
          status: nextStatus,
          subTotal: totals.subTotal,
          totalDiscount: totals.totalDiscount,
          totalTax: totals.totalTax,
          grossTotal: totals.grossTotal,
          outstandingAmount: totals.outstandingAmount,
          patientPayable: totals.patientPayable,
        },
        include: { items: true, patient: true },
      });

      await tryAutoPostJournal(tx, {
        tenantId,
        userId: req.user!.userId,
        eventType: 'BILL_FINALIZED',
        sourceModule: 'BILLING',
        sourceRefId: finalizedBill.id,
        amount: finalizedBill.grossTotal,
        taxAmount: Number((finalizedBill as any).totalTax ?? (finalizedBill as any).taxAmount ?? 0),
        description: `Finalized Invoice ${invoiceNumber}`,
      });

      return finalizedBill;
    });

    invalidateAnalyticsCache(tenantId);
    invalidateReconcileCache(tenantId);
    void invalidateTenantNs(tenantId, 'dashboard:sidebar-badges');

    if (updatedBill.outstandingAmount > 0 && updatedBill.patient?.id) {
      const dueStr = Number(updatedBill.outstandingAmount).toFixed(2);
      void notificationService.dispatch({
        tenantId,
        recipientId: updatedBill.patient.id,
        channel: 'IN_APP',
        title: `Invoice ${updatedBill.billNumber} Finalized`,
        message: `Invoice ${updatedBill.billNumber} has an outstanding balance of Rs. ${dueStr}.`,
        deepLink: '/portal',
        metadata: { link: '/portal', billId: updatedBill.id },
      });
      if (updatedBill.patient.email) {
        void notificationService.dispatch({
          tenantId,
          recipientId: updatedBill.patient.id,
          recipientContact: updatedBill.patient.email,
          channel: 'EMAIL',
          title: `Hospital Invoice ${updatedBill.billNumber} — Balance Rs. ${dueStr}`,
          message: `Hello ${updatedBill.patient.firstName || 'Patient'},\n\nInvoice ${updatedBill.billNumber} has been finalized with an outstanding balance of Rs. ${dueStr}.\n\nPlease view or settle your bill at the hospital billing desk or Patient Portal.\n\nThank you.`,
          metadata: { billId: updatedBill.id },
        });
      }
    }

    res.json({
      success: true,
      message: 'Bill finalized successfully',
      data: {
        ...updatedBill,
        totalAmount: updatedBill.grossTotal,
        balanceAmount: updatedBill.outstandingAmount,
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/billing/bills/:id/send-reminder
router.post('/bills/:id/send-reminder', requirePermission('billing.bills.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const bill = await req.prismaTenant.bill.findFirst({
      where: { id: req.params.id, tenantId },
      include: { patient: { select: { id: true, firstName: true, lastName: true, email: true } } },
    });
    if (!bill) throw AppError.notFound('Bill not found');
    if (bill.status === 'CANCELLED') throw AppError.badRequest('Cannot send reminder for a cancelled bill');
    if ((bill.outstandingAmount || 0) <= 0) {
      return res.json({ success: true, message: 'No outstanding balance due on this invoice', sentEmail: false });
    }

    const dueStr = Number(bill.outstandingAmount).toFixed(2);
    await notificationService.dispatch({
      tenantId,
      recipientId: bill.patientId,
      channel: 'IN_APP',
      title: `Payment Reminder — ${bill.billNumber}`,
      message: `Reminder: Outstanding balance of Rs. ${dueStr} is due on invoice ${bill.billNumber}.`,
      deepLink: '/portal',
      metadata: { link: '/portal', billId: bill.id },
    });

    let sentEmail = false;
    if (bill.patient?.email) {
      const emailRes = await notificationService.dispatch({
        tenantId,
        recipientId: bill.patientId,
        recipientContact: bill.patient.email,
        channel: 'EMAIL',
        title: `Payment Reminder — Invoice ${bill.billNumber} (Rs. ${dueStr})`,
        message: `Hello ${bill.patient.firstName || 'Patient'},\n\nThis is a friendly reminder that invoice ${bill.billNumber} has an outstanding balance of Rs. ${dueStr}.\n\nThank you.`,
        metadata: { billId: bill.id },
      });
      sentEmail = emailRes.success;
    }

    res.json({ success: true, message: sentEmail ? 'Payment reminder email sent' : 'In-app reminder sent (patient email not on file)', sentEmail });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/billing/bills/:id/cancel
router.post('/bills/:id/cancel', requirePermission('billing.bills.edit'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const { reason } = z.object({ reason: z.string().min(3).optional() }).parse(req.body || {});

    const cancelledBill = await req.prismaTenant.$transaction(async (tx: any) => {
      const bill = await tx.bill.findFirst({
        where: { tenantId, id: req.params.id },
      });
      if (!bill) throw AppError.notFound('Bill invoice not found');
      if (bill.status === 'CANCELLED') {
        throw AppError.badRequest('Bill is already cancelled', 'INVALID_STATUS_TRANSITION');
      }
      if ((bill.paidAmount || 0) > 0) {
        throw AppError.badRequest(
          'Cannot cancel a bill with active payments. Issue a refund first.',
          'INVALID_STATUS_TRANSITION'
        );
      }

      const updated = await tx.bill.update({
        where: { id: bill.id },
        data: {
          status: 'CANCELLED',
          outstandingAmount: 0,
          patientPayable: 0,
        },
      });

      await tx.auditLog.create({
        data: {
          tenantId,
          userId,
          action: 'BILL_CANCELLED',
          entity: 'Bill',
          entityId: bill.id,
          before: { status: bill.status, grossTotal: bill.grossTotal },
          after: { status: 'CANCELLED', reason: reason || 'Cancelled by billing clerk' },
        },
      });

      return updated;
    });

    res.json({ success: true, message: 'Bill cancelled', data: cancelledBill });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 3. PAYMENTS, REFUNDS, ADVANCES & CLEARANCE
// =========================================================================

// POST /api/v1/billing/bills/:id/payments (Process Payment — Transactional, Rounded, Idempotent)
router.post('/bills/:id/payments', requirePermission('billing.payments.create'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const body = ProcessPaymentSchema.parse(req.body);
    const idempotencyKey = (req.headers['idempotency-key'] as string | undefined)?.trim();

    const mode = (body.paymentMode || body.paymentMethod || 'CASH').toUpperCase();
    const ref = (body.referenceNumber || body.transactionRef || '').trim();
    const payAmount = roundMoney(body.amount);

    const outcome = await req.prismaTenant.$transaction(async (tx: any) => {
      const bill = await tx.bill.findFirst({
        where: { tenantId, id: req.params.id },
        include: { items: true, patient: true },
      });

      if (!bill) {
        throw AppError.notFound('Bill invoice not found');
      }

      if (bill.status === 'CANCELLED') {
        throw AppError.badRequest('Cannot collect payment for a cancelled bill', 'INVALID_STATUS_TRANSITION');
      }
      if (bill.status === 'DRAFT') {
        throw AppError.badRequest(
          'Finalize the draft bill before collecting payment.',
          'FINALIZE_BEFORE_PAYMENT'
        );
      }

      // Check idempotency key replay
      if (idempotencyKey) {
        const existingLog = await tx.auditLog.findFirst({
          where: {
            tenantId,
            action: 'PAYMENT_IDEMPOTENCY',
            entity: 'BillPayment',
            entityId: `${bill.id}:${idempotencyKey}`,
          },
        });
        if (existingLog && (existingLog.after as any)?.paymentId) {
          const replayPayment = await tx.payment.findFirst({
            where: { id: (existingLog.after as any).paymentId, tenantId },
            include: { receivedBy: { select: { firstName: true, lastName: true } } },
          });
          if (replayPayment) {
            return {
              payment: replayPayment,
              bill: {
                ...bill,
                totalAmount: bill.grossTotal,
                balanceAmount: Math.max(0, roundMoney(bill.grossTotal - bill.paidAmount)),
              },
              idempotentReplay: true,
            };
          }
        }
      }

      // Guard against duplicate transaction reference on the same bill
      if (ref) {
        const dupPayment = await tx.payment.findFirst({
          where: {
            tenantId,
            billId: bill.id,
            transactionRef: ref,
            status: 'SUCCESS',
          },
        });
        if (dupPayment) {
          throw AppError.conflict(
            `Duplicate payment detected: transaction reference "${ref}" was already recorded for this bill.`,
            'DUPLICATE_PAYMENT'
          );
        }
      }

      const currentOutstandingPaise = Math.max(0, Math.round(roundMoney(bill.grossTotal - (bill.paidAmount || 0)) * 100));
      const currentOutstanding = currentOutstandingPaise / 100;
      const payAmountPaise = Math.round(payAmount * 100);
      if (bill.status === 'PAID' || currentOutstandingPaise <= 0) {
        throw AppError.badRequest('Bill is already fully paid', 'BILL_ALREADY_PAID');
      }

      if (payAmountPaise > currentOutstandingPaise) {
        throw AppError.badRequest(
          `Payment amount (${payAmount.toFixed(2)}) exceeds outstanding balance (${currentOutstanding.toFixed(2)})`,
          'OVERPAYMENT_NOT_ALLOWED'
        );
      }

      const receiptNumber = await generateUniqueReceiptNumber();
      const payment = await tx.payment.create({
        data: {
          tenantId,
          billId: bill.id,
          patientId: bill.patientId,
          receiptNumber,
          paymentMethod: mode,
          amount: payAmount,
          transactionRef: ref,
          status: 'SUCCESS',
          paymentType: 'BILL_PAYMENT',
          receivedById: userId,
        },
        include: {
          receivedBy: { select: { firstName: true, lastName: true } },
        },
      });

      const newPaidAmount = roundMoney((bill.paidAmount || 0) + payAmount);
      const rawBalance = roundMoney(bill.grossTotal - newPaidAmount);
      const newBalance = rawBalance <= 0.009 ? 0 : rawBalance;
      const newStatus = newBalance === 0 ? 'PAID' : 'PARTIALLY_PAID';
      const newPatientPayable = Math.max(
        0,
        roundMoney(bill.grossTotal - newPaidAmount - (bill.payerExpected || 0))
      );

      const billClaim = await tx.bill.updateMany({
        where: { id: bill.id, paidAmount: bill.paidAmount, grossTotal: bill.grossTotal },
        data: {
          paidAmount: newPaidAmount,
          outstandingAmount: newBalance,
          status: newStatus,
          patientPayable: newPatientPayable,
        },
      });
      if (billClaim.count === 0) {
        throw AppError.badRequest('Bill was updated concurrently; payment rejected to prevent overpayment', 'CONCURRENT_PAYMENT');
      }
      const updatedBill = await tx.bill.findUnique({
        where: { id: bill.id },
        include: { items: true, patient: true },
      });

      await tryAutoPostJournal(tx, {
        tenantId,
        userId,
        eventType: 'PAYMENT_RECEIVED',
        sourceModule: 'BILLING',
        sourceRefId: payment.id,
        amount: payAmount,
        description: `Payment Receipt ${receiptNumber} for Bill ${bill.billNumber}`,
      });

      await tx.auditLog.create({
        data: {
          tenantId,
          userId,
          action: 'PAYMENT_RECORDED',
          entity: 'BillPayment',
          entityId: payment.id,
          after: {
            billId: bill.id,
            billNumber: bill.billNumber,
            receiptNumber,
            amount: payAmount,
            paymentMode: body.paymentMode,
            balanceAmount: newBalance,
          },
        },
      });

      if (idempotencyKey) {
        await tx.auditLog.create({
          data: {
            tenantId,
            userId,
            action: 'PAYMENT_IDEMPOTENCY',
            entity: 'BillPayment',
            entityId: `${bill.id}:${idempotencyKey}`,
            after: { paymentId: payment.id, amount: payAmount },
          },
        });
      }

      return {
        payment,
        bill: {
          ...updatedBill,
          totalAmount: updatedBill.grossTotal,
          balanceAmount: newBalance,
        },
        idempotentReplay: false,
      };
    });

    res.status(outcome.idempotentReplay ? 200 : 201).json({
      success: true,
      message: outcome.idempotentReplay
        ? 'Payment already recorded (idempotent replay)'
        : 'Payment processed successfully',
      data: {
        payment: outcome.payment,
        bill: outcome.bill,
        ...(outcome.idempotentReplay ? { idempotentReplay: true } : {}),
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/billing/payments/:id/refund (Issue Payment Refund / Reversal)
router.post('/payments/:id/refund', requirePermission('billing.payments.create'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const body = RefundPaymentSchema.parse(req.body);
    const refundAmount = roundMoney(body.amount);

    const result = await req.prismaTenant.$transaction(async (tx: any) => {
      const payment = await tx.payment.findFirst({
        where: { tenantId, id: req.params.id },
        include: { refunds: true, bill: true },
      });

      if (!payment) {
        throw AppError.notFound('Payment record not found');
      }

      if (payment.status !== 'SUCCESS' && payment.status !== 'PARTIALLY_REFUNDED') {
        throw AppError.badRequest(
          `Cannot refund payment with status ${payment.status}`,
          'INVALID_STATUS_TRANSITION'
        );
      }

      const alreadyRefunded = roundMoney(
        (payment.refunds || []).reduce((s: number, r: any) => s + (r.amount || 0), 0)
      );
      const refundableRemaining = roundMoney(payment.amount - alreadyRefunded);

      if (refundAmount > refundableRemaining + 0.001) {
        throw AppError.badRequest(
          `Refund amount (${refundAmount.toFixed(2)}) exceeds refundable balance (${refundableRemaining.toFixed(2)})`,
          'REFUND_EXCEEDS_PAYMENT'
        );
      }

      const refundMethod =
        body.refundMethod === 'ORIGINAL_METHOD' ? payment.paymentMethod : body.refundMethod;

      const refund = await tx.refund.create({
        data: {
          tenantId,
          paymentId: payment.id,
          amount: refundAmount,
          reason: body.reason,
          refundMethod,
          transactionRef: body.transactionRef || `RFND-${Date.now().toString().slice(-6)}`,
          status: 'COMPLETED',
          refundedById: userId,
        },
        include: {
          refundedBy: { select: { firstName: true, lastName: true } },
        },
      });

      const totalRefundedAfter = roundMoney(alreadyRefunded + refundAmount);
      const nextPaymentStatus =
        totalRefundedAfter >= roundMoney(payment.amount) - 0.009
          ? 'REFUNDED'
          : 'PARTIALLY_REFUNDED';

      const payClaim = await tx.payment.updateMany({
        where: { id: payment.id, status: payment.status },
        data: { status: nextPaymentStatus },
      });
      if (payClaim.count === 0) {
        throw AppError.badRequest('Payment was refunded concurrently; please retry', 'CONCURRENT_REFUND');
      }
      const updatedPayment = await tx.payment.findUnique({ where: { id: payment.id } });

      let updatedBill: any = null;
      if (payment.billId && payment.bill && payment.paymentType !== 'ADVANCE') {
        const newPaid = Math.max(0, roundMoney((payment.bill.paidAmount || 0) - refundAmount));
        const newBalance = Math.max(0, roundMoney(payment.bill.grossTotal - newPaid));
        const nextBillStatus =
          payment.bill.status === 'CANCELLED'
            ? 'CANCELLED'
            : newBalance <= 0.009
            ? 'PAID'
            : newPaid > 0
            ? 'PARTIALLY_PAID'
            : 'INVOICED';

        updatedBill = await tx.bill.update({
          where: { id: payment.billId },
          data: {
            paidAmount: newPaid,
            outstandingAmount: newBalance,
            status: nextBillStatus,
            patientPayable: Math.max(
              0,
              roundMoney(payment.bill.grossTotal - newPaid - (payment.bill.payerExpected || 0))
            ),
          },
        });
      }

      await tryAutoPostJournal(tx, {
        tenantId,
        userId,
        eventType: 'REFUND_ISSUED',
        sourceModule: 'BILLING',
        sourceRefId: refund.id,
        amount: refundAmount,
        description: `Refund for Payment ${payment.receiptNumber}`,
      });

      await tx.auditLog.create({
        data: {
          tenantId,
          userId,
          action: 'PAYMENT_REFUNDED',
          entity: 'Refund',
          entityId: refund.id,
          after: {
            paymentId: payment.id,
            billId: payment.billId,
            amount: refundAmount,
            reason: body.reason,
          },
        },
      });

      return { refund, payment: updatedPayment, bill: updatedBill };
    });

    res.status(201).json({
      success: true,
      message: 'Refund processed successfully',
      data: result,
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/billing/refunds (List Refunds)
router.get('/refunds', requirePermission('billing.payments.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const refunds = await req.prismaTenant.refund.findMany({
      where: { tenantId },
      include: {
        payment: {
          select: {
            id: true,
            receiptNumber: true,
            paymentMethod: true,
            billId: true,
            patient: { select: { id: true, mrn: true, firstName: true, lastName: true } },
          },
        },
        refundedBy: { select: { firstName: true, lastName: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    res.json({ success: true, data: refunds });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/billing/advances (Patient Advance Deposits & Remaining Balance)
router.get('/advances', requirePermission('billing.payments.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const patientId = req.query.patientId ? String(req.query.patientId) : undefined;

    const advances = await req.prismaTenant.payment.findMany({
      where: {
        tenantId,
        paymentType: 'ADVANCE',
        ...(patientId ? { patientId } : {}),
      },
      include: {
        patient: { select: { id: true, mrn: true, firstName: true, lastName: true } },
        refunds: true,
        receivedBy: { select: { firstName: true, lastName: true } },
      },
      orderBy: { paymentDate: 'desc' },
    });

    const applications = await req.prismaTenant.payment.findMany({
      where: {
        tenantId,
        paymentType: 'ADVANCE_APPLICATION',
        status: 'SUCCESS',
        ...(patientId ? { patientId } : {}),
      },
      select: { patientId: true, amount: true },
    });

    const appliedByPatient = new Map<string, number>();
    for (const app of applications) {
      appliedByPatient.set(
        app.patientId,
        roundMoney((appliedByPatient.get(app.patientId) || 0) + app.amount)
      );
    }

    const totalDepositsByPatient = new Map<string, number>();
    for (const adv of advances) {
      const refunded = (adv.refunds || []).reduce((s: number, r: any) => s + (r.amount || 0), 0);
      const net = Math.max(0, roundMoney(adv.amount - refunded));
      totalDepositsByPatient.set(
        adv.patientId,
        roundMoney((totalDepositsByPatient.get(adv.patientId) || 0) + net)
      );
    }

    const patientBalances: Record<string, number> = {};
    for (const [pid, dep] of totalDepositsByPatient.entries()) {
      patientBalances[pid] = Math.max(0, roundMoney(dep - (appliedByPatient.get(pid) || 0)));
    }

    res.json({
      success: true,
      data: advances,
      meta: { patientBalances },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/billing/advances (Collect Patient Advance Deposit)
router.post('/advances', requirePermission('billing.payments.create'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const body = CreateAdvanceSchema.parse(req.body);

    await assertTenantOwnership(tenantId, { patientId: body.patientId });

    const amount = roundMoney(body.amount);
    const payment = await req.prismaTenant.payment.create({
      data: {
        tenantId,
        billId: null,
        patientId: body.patientId,
        receiptNumber: await generateUniqueReceiptNumber(),
        paymentMethod: body.paymentMethod,
        amount,
        transactionRef: body.transactionRef || '',
        status: 'SUCCESS',
        paymentType: 'ADVANCE',
        receivedById: userId,
      },
      include: {
        patient: { select: { id: true, mrn: true, firstName: true, lastName: true } },
        receivedBy: { select: { firstName: true, lastName: true } },
      },
    });

    res.status(201).json({
      success: true,
      message: 'Patient advance deposit recorded successfully',
      data: payment,
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/billing/bills/:id/apply-advance (Apply Patient Advance Balance to Bill)
router.post('/bills/:id/apply-advance', requirePermission('billing.payments.create'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const body = ApplyAdvanceSchema.parse(req.body || {});
    const idempotencyKey = (req.headers['idempotency-key'] as string | undefined)?.trim();

    const result = await req.prismaTenant.$transaction(async (tx: any) => {
      if (idempotencyKey && typeof tx.$executeRaw === 'function') {
        const lockKey = `${tenantId}:adv:${req.params.id}:${idempotencyKey}`;
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`.catch(() => {});
        const existingLog = await tx.auditLog.findFirst({
          where: { tenantId, action: 'ADVANCE_IDEMPOTENCY', entity: 'BillPayment', entityId: `${req.params.id}:${idempotencyKey}` },
        });
        if (existingLog?.after) {
          return { ...(existingLog.after as any), idempotentReplay: true };
        }
      }
      const bill = await tx.bill.findFirst({
        where: { tenantId, id: req.params.id },
        include: { items: true, patient: true },
      });
      if (!bill) throw AppError.notFound('Bill invoice not found');
      if (bill.status === 'CANCELLED' || bill.status === 'PAID') {
        throw AppError.badRequest(`Cannot apply advance to bill with status ${bill.status}`);
      }
      if (bill.status === 'DRAFT') {
        throw AppError.badRequest(
          'Finalize the draft bill before applying patient advance.',
          'FINALIZE_BEFORE_PAYMENT'
        );
      }

      const outstanding = Math.max(0, roundMoney(bill.grossTotal - (bill.paidAmount || 0)));
      if (outstanding <= 0.009) {
        throw AppError.badRequest('Bill has no outstanding balance');
      }

      const advances = await tx.payment.findMany({
        where: { tenantId, patientId: bill.patientId, paymentType: 'ADVANCE' },
        include: { refunds: true },
      });
      const totalDeposited = roundMoney(
        advances.reduce((sum: number, a: any) => {
          const refunded = (a.refunds || []).reduce((s: number, r: any) => s + (r.amount || 0), 0);
          return sum + Math.max(0, a.amount - refunded);
        }, 0)
      );

      const appliedRows = await tx.payment.findMany({
        where: {
          tenantId,
          patientId: bill.patientId,
          paymentType: 'ADVANCE_APPLICATION',
          status: 'SUCCESS',
        },
        select: { amount: true },
      });
      const totalApplied = roundMoney(appliedRows.reduce((s: number, a: any) => s + a.amount, 0));
      const availableAdvance = Math.max(0, roundMoney(totalDeposited - totalApplied));

      if (availableAdvance <= 0.009) {
        throw AppError.badRequest('Patient has no available advance balance', 'INSUFFICIENT_ADVANCE');
      }

      const applyPaise = body.amount
        ? toPaise(body.amount)
        : Math.min(toPaise(availableAdvance), toPaise(outstanding));
      const applyAmount = fromPaise(applyPaise);

      if (applyPaise > toPaise(availableAdvance)) {
        throw AppError.badRequest(
          `Requested advance (${applyAmount.toFixed(2)}) exceeds available balance (${availableAdvance.toFixed(2)})`,
          'INSUFFICIENT_ADVANCE'
        );
      }
      if (applyPaise > toPaise(outstanding)) {
        throw AppError.badRequest(
          `Requested advance (${applyAmount.toFixed(2)}) exceeds bill balance (${outstanding.toFixed(2)})`,
          'OVERPAYMENT_NOT_ALLOWED'
        );
      }

      const payment = await tx.payment.create({
        data: {
          tenantId,
          billId: bill.id,
          patientId: bill.patientId,
          receiptNumber: await generateUniqueReceiptNumber(),
          paymentMethod: 'ADVANCE',
          amount: applyAmount,
          transactionRef: `ADV-APPLY-${Date.now().toString().slice(-6)}`,
          status: 'SUCCESS',
          paymentType: 'ADVANCE_APPLICATION',
          receivedById: userId,
        },
      });

      const newPaidPaise = toPaise(bill.paidAmount || 0) + applyPaise;
      const newBalancePaise = Math.max(0, toPaise(bill.grossTotal) - newPaidPaise);
      const newPaid = fromPaise(newPaidPaise);
      const newBalance = fromPaise(newBalancePaise);
      const newStatus = newBalancePaise === 0 ? 'PAID' : 'PARTIALLY_PAID';

      const billClaim = await tx.bill.updateMany({
        where: { id: bill.id, paidAmount: bill.paidAmount, grossTotal: bill.grossTotal },
        data: {
          paidAmount: newPaid,
          outstandingAmount: newBalance,
          status: newStatus,
          patientPayable: fromPaise(
            Math.max(0, newBalancePaise - toPaise(bill.payerExpected || 0))
          ),
        },
      });
      if (billClaim.count === 0) {
        throw AppError.conflict('Bill balance changed concurrently; please retry applying advance');
      }
      const updatedBill = await tx.bill.findFirst({
        where: { id: bill.id },
        include: { items: true, patient: true },
      });

      const payloadOut = {
        payment,
        bill: { ...updatedBill, totalAmount: updatedBill.grossTotal, balanceAmount: newBalance },
        remainingAdvance: roundMoney(availableAdvance - applyAmount),
      };
      if (idempotencyKey) {
        await tx.auditLog.create({
          data: {
            tenantId,
            userId,
            action: 'ADVANCE_IDEMPOTENCY',
            entity: 'BillPayment',
            entityId: `${bill.id}:${idempotencyKey}`,
            after: payloadOut,
          },
        }).catch(() => {});
      }
      return payloadOut;
    });

    res.status(result.idempotentReplay ? 200 : 201).json({
      success: true,
      message: result.idempotentReplay ? 'Advance application already recorded (idempotent replay)' : 'Advance applied to bill successfully',
      data: result,
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/billing/clearance/admission/:admissionId (IPD Discharge Billing Dependency)
router.get('/clearance/admission/:admissionId', requirePermission('billing.bills.read'), async (req, res, next) => {
  try {
    const clearance = await getAdmissionBillingClearance(
      req.prismaTenant,
      req.tenantId!,
      req.params.admissionId,
      req.user!.userId
    );
    res.json({ success: true, data: clearance });
  } catch (error) {
    next(error);
  }
});

// ---------------------------------------------------------------------------
// Online payments (Razorpay when keys are configured, simulator otherwise)
// ---------------------------------------------------------------------------

const PayOnlineSchema = z.object({
  amount: z.number().positive().optional(),
});

// POST /api/v1/billing/bills/:id/pay-online - Create an online payment order
router.post('/bills/:id/pay-online', requirePermission('billing.payments.create'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;

    const bill = await req.prismaTenant.bill.findFirst({
      where: { tenantId, id: req.params.id },
      include: { patient: true },
    });
    if (!bill) {
      throw AppError.notFound('Bill invoice not found');
    }
    if (bill.status === 'CANCELLED') {
      throw AppError.badRequest('Cannot pay a cancelled bill');
    }

    const balance = Math.max(0, roundMoney(bill.grossTotal - bill.paidAmount));
    if (balance <= 0.009) {
      return next(AppError.badRequest('Bill is already fully paid'));
    }

    const body = PayOnlineSchema.parse(req.body || {});
    const amount = body.amount && body.amount <= balance ? roundMoney(body.amount) : balance;

    const gateway = getPaymentGateway();
    const order = await gateway.createOrder({
      tenantId,
      invoiceId: bill.id,
      amount,
      currency: 'INR',
      patientPhone: bill.patient?.mobile,
    });

    const payment = await req.prismaTenant.payment.create({
      data: {
        tenantId,
        billId: bill.id,
        patientId: bill.patientId,
        receiptNumber: await generateUniqueReceiptNumber(),
        paymentMethod: 'ONLINE',
        amount,
        transactionRef: order.orderId,
        status: 'PENDING',
        paymentType: 'BILL_PAYMENT',
        receivedById: userId,
      },
    });

    res.status(201).json({
      success: true,
      data: {
        orderId: order.orderId,
        amount,
        currency: 'INR',
        gateway: order.gateway,
        isSimulator: gateway.isSimulator(),
        keyId: getRazorpayKeyId(),
        paymentId: payment.id,
        billId: bill.id,
        billNumber: bill.billNumber,
        patientName: bill.patient
          ? `${bill.patient.firstName} ${bill.patient.lastName}`.trim()
          : undefined,
        patientMobile: bill.patient?.mobile,
      },
    });
  } catch (error) {
    next(error);
  }
});

const VerifyOnlinePaymentSchema = z.object({
  orderId: z.string().min(1),
  paymentId: z.string().min(1),
  signature: z.string().min(1),
});

// POST /api/v1/billing/bills/:id/pay-online/verify - Verify gateway signature and settle
router.post('/bills/:id/pay-online/verify', requirePermission('billing.payments.create'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const body = VerifyOnlinePaymentSchema.parse(req.body);

    const gateway = getPaymentGateway();
    const verification = await gateway.verifyPayment(body);
    if (!verification.verified) {
      return next(AppError.badRequest('Payment signature verification failed'));
    }

    const settled = await req.prismaTenant.$transaction(async (tx: any) => {
      const payment = await tx.payment.findFirst({
        where: { tenantId, billId: req.params.id, transactionRef: body.orderId },
      });
      if (!payment) {
        throw AppError.notFound('Pending online payment not found for this order');
      }
      if (payment.status === 'SUCCESS') {
        const existingBill = await tx.bill.findFirst({
          where: { tenantId, id: req.params.id },
          include: { items: true, patient: true },
        });
        return { payment, bill: existingBill, alreadyProcessed: true };
      }

      const claimed = await tx.payment.updateMany({
        where: { id: payment.id, status: 'PENDING' },
        data: { status: 'SUCCESS', transactionRef: body.paymentId },
      });
      if (claimed.count === 0) {
        const existingBill = await tx.bill.findFirst({
          where: { tenantId, id: req.params.id },
          include: { items: true, patient: true },
        });
        return { payment, bill: existingBill, alreadyProcessed: true };
      }
      const updatedPayment = await tx.payment.findUnique({ where: { id: payment.id } });

      const bill = await tx.bill.findFirst({
        where: { tenantId, id: req.params.id },
      });

      let updatedBill: any = bill;
      if (bill) {
        const newPaidAmount = roundMoney(bill.paidAmount + payment.amount);
        const rawBal = roundMoney(bill.grossTotal - newPaidAmount);
        const newBalance = rawBal <= 0.009 ? 0 : rawBal;
        const billUpd = await tx.bill.updateMany({
          where: { id: bill.id, paidAmount: bill.paidAmount },
          data: {
            paidAmount: newPaidAmount,
            outstandingAmount: newBalance,
            status: newBalance === 0 ? 'PAID' : 'PARTIALLY_PAID',
            patientPayable: Math.max(
              0,
              roundMoney(bill.grossTotal - newPaidAmount - (bill.payerExpected || 0))
            ),
          },
        });
        if (billUpd.count === 0) {
          throw AppError.conflict('Bill was updated concurrently during payment verification');
        }
        updatedBill = await tx.bill.findUnique({
          where: { id: bill.id },
          include: { items: true, patient: true },
        });
        await tryAutoPostJournal(tx, {
          tenantId,
          userId: req.user!.userId,
          eventType: 'PAYMENT_RECEIVED',
          sourceModule: 'BILLING',
          sourceRefId: payment.id,
          amount: payment.amount,
          description: `Verified Online Payment ${payment.receiptNumber}`,
        });
      }

      return { payment: updatedPayment, bill: updatedBill, alreadyProcessed: false };
    });

    res.json({
      success: true,
      data: settled,
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/billing/payments (List Payments)
router.get('/payments', requirePermission('billing.payments.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { from, to } = req.query as Record<string, string>;
    const real = (v: any) => v && v !== 'undefined' && v !== 'null';
    const paymentWhere: any = { tenantId };
    if (real(from) || real(to)) {
      paymentWhere.paymentDate = {};
      if (real(from)) paymentWhere.paymentDate.gte = new Date(String(from).includes('T') ? String(from) : `${from}T00:00:00.000Z`);
      if (real(to)) paymentWhere.paymentDate.lte = new Date(String(to).includes('T') ? String(to) : `${to}T23:59:59.999Z`);
    }
    const { page: pageNum, limit: take, skip } = parsePagination(req.query, 50, 200);
    const [payments, total, paymentGroups, refundAgg] = await Promise.all([
      req.prismaTenant.payment.findMany({
        where: paymentWhere,
        include: {
          patient: { select: { id: true, mrn: true, firstName: true, lastName: true } },
          bill: { select: { id: true, billNumber: true, grossTotal: true } },
          receivedBy: { select: { firstName: true, lastName: true } },
          refunds: true,
        },
        orderBy: { paymentDate: 'desc' },
        take,
        skip,
      }),
      req.prismaTenant.payment.count({ where: paymentWhere }),
      req.prismaTenant.payment.groupBy({
        by: ['paymentType'],
        where: { tenantId, status: { in: ['SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED'] } },
        _sum: { amount: true },
      }),
      req.prismaTenant.refund.aggregate({
        where: {
          tenantId,
          payment: { status: { in: ['SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED'] } },
        },
        _sum: { amount: true },
      }),
    ]);

    let cashCollected = 0;
    let advanceDeposits = 0;
    let advanceAllocations = 0;
    const refundedAmount = roundMoney(Number(refundAgg?._sum?.amount || 0));
    for (const g of paymentGroups) {
      const amt = roundMoney(Number(g._sum?.amount || 0));
      if (g.paymentType === 'ADVANCE') advanceDeposits = roundMoney(advanceDeposits + amt);
      else if (g.paymentType === 'ADVANCE_APPLICATION') advanceAllocations = roundMoney(advanceAllocations + amt);
      else cashCollected = roundMoney(cashCollected + amt);
    }

    res.json({
      success: true,
      data: payments,
      summary: {
        cashCollected,
        advanceDeposits,
        advanceAllocations,
        refundedAmount,
        netCashCollected: roundMoney(cashCollected + advanceDeposits - refundedAmount),
      },
      pagination: buildPaginationMeta(pageNum, take, total),
    });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 4. CASHIER SHIFTS (PERSISTENT & RECONCILED)
// =========================================================================

// GET /api/v1/billing/cashier/shifts/current
router.get('/cashier/shifts/current', requirePermission('billing.cashier'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const key = `cashier_shift_${userId}`;

    const setting = await req.prismaTenant.systemSetting.findFirst({
      where: { tenantId, key },
    });
    if (!setting) {
      return res.json({ success: true, data: null });
    }
    const shift = JSON.parse(setting.value);
    if (shift.status === 'OPEN') {
      const openedAt = new Date(shift.openedAt);
      const payments = await req.prismaTenant.payment.findMany({
        where: {
          tenantId,
          receivedById: userId,
          paymentDate: { gte: openedAt },
          status: { in: ['SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED'] },
        },
        select: { amount: true, paymentMethod: true },
      });
      const refunds = await req.prismaTenant.refund.findMany({
        where: { tenantId, refundedById: userId, createdAt: { gte: openedAt } },
        select: { amount: true, refundMethod: true },
      });
      const totalCollections = roundMoney(
        payments.reduce((s: number, p: any) => s + (p.amount || 0), 0)
      );
      const totalRefunds = roundMoney(
        refunds.reduce((s: number, r: any) => s + (r.amount || 0), 0)
      );
      shift.totalCollections = totalCollections;
      shift.totalRefunds = totalRefunds;
    }
    res.json({ success: true, data: shift });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/billing/cashier/shifts/open
router.post('/cashier/shifts/open', requirePermission('billing.cashier'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const { openingBalance = 0 } = z
      .object({ openingBalance: moneySchema('Opening balance').default(0) })
      .parse(req.body || {});

    const shift = {
      id: `SHIFT-${Date.now()}`,
      userId,
      status: 'OPEN',
      openedAt: new Date().toISOString(),
      openingBalance: roundMoney(Number(openingBalance)),
      totalCollections: 0,
    };

    const key = `cashier_shift_${userId}`;
    const existing = await req.prismaTenant.systemSetting.findFirst({
      where: { tenantId, key },
    });
    if (existing) {
      await req.prismaTenant.systemSetting.update({
        where: { id: existing.id },
        data: { value: JSON.stringify(shift) },
      });
    } else {
      await req.prismaTenant.systemSetting.create({
        data: { tenantId, key, value: JSON.stringify(shift) },
      });
    }

    res.json({ success: true, message: 'Cashier shift opened', data: shift });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/billing/cashier/shifts/close
router.post('/cashier/shifts/close', requirePermission('billing.cashier'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const { closingBalance = 0, notes } = z
      .object({
        closingBalance: moneySchema('Closing balance').default(0),
        notes: z.string().optional(),
      })
      .parse(req.body || {});

    const key = `cashier_shift_${userId}`;
    const setting = await req.prismaTenant.systemSetting.findFirst({
      where: { tenantId, key },
    });
    const openShift = setting ? JSON.parse(setting.value) : null;
    const openedAt = openShift?.openedAt ? new Date(openShift.openedAt) : new Date(Date.now() - 24 * 3600 * 1000);
    const openingBalance = roundMoney(Number(openShift?.openingBalance || 0));

    const payments = await req.prismaTenant.payment.findMany({
      where: {
        tenantId,
        receivedById: userId,
        paymentDate: { gte: openedAt },
        paymentType: { not: 'ADVANCE_APPLICATION' },
        status: { in: ['SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED'] },
      },
      select: { amount: true, paymentMethod: true },
    });
    const refunds = await req.prismaTenant.refund.findMany({
      where: { tenantId, refundedById: userId, createdAt: { gte: openedAt } },
      select: { amount: true, refundMethod: true },
    });

    const cashCollections = roundMoney(
      payments.filter((p: any) => p.paymentMethod === 'CASH').reduce((s: number, p: any) => s + p.amount, 0)
    );
    const nonCashCollections = roundMoney(
      payments.filter((p: any) => p.paymentMethod !== 'CASH').reduce((s: number, p: any) => s + p.amount, 0)
    );
    const cashRefunds = roundMoney(
      refunds.filter((r: any) => r.refundMethod === 'CASH').reduce((s: number, r: any) => s + r.amount, 0)
    );
    const totalCollections = roundMoney(cashCollections + nonCashCollections);
    const expectedClosingCash = roundMoney(openingBalance + cashCollections - cashRefunds);
    const declaredClosing = roundMoney(Number(closingBalance));
    const variance = roundMoney(declaredClosing - expectedClosingCash);

    const closedShift = {
      id: openShift?.id || `SHIFT-${Date.now()}`,
      userId,
      status: 'CLOSED',
      openedAt: openedAt.toISOString(),
      closedAt: new Date().toISOString(),
      openingBalance,
      cashCollections,
      nonCashCollections,
      totalCollections,
      cashRefunds,
      expectedClosingCash,
      closingBalance: declaredClosing,
      variance,
      notes: notes || 'Cashier shift closed successfully',
    };

    if (setting) {
      await req.prismaTenant.systemSetting.update({
        where: { id: setting.id },
        data: { value: JSON.stringify(closedShift) },
      });
    }

    await req.prismaTenant.auditLog.create({
      data: {
        tenantId,
        userId,
        action: 'CASHIER_SHIFT_CLOSED',
        entity: 'CashierShift',
        entityId: closedShift.id,
        after: closedShift,
      },
    });

    res.json({ success: true, message: 'Cashier shift closed', data: closedShift });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 5. PDF DOCUMENTS GENERATION (TAX INVOICE & RECEIPT)
// =========================================================================

// GET /api/v1/billing/bills/:id/invoice-pdf (Generate PDF Tax Invoice)
router.get('/bills/:id/invoice-pdf', requirePermission('billing.bills.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const bill = await req.prismaTenant.bill.findFirst({
      where: { tenantId, id: req.params.id },
      include: {
        patient: true,
        items: true,
        hospital: true,
        payments: true,
      },
    });

    if (!bill) {
      throw AppError.notFound('Bill invoice not found');
    }

    const profile = await getHospitalProfile(req);
    const hospitalAddress = [
      bill.hospital?.address,
      bill.hospital?.city,
      bill.hospital?.state,
      bill.hospital?.pincode,
    ]
      .filter(Boolean)
      .join(', ');
    const pdfBuffer = await pdfService.generateInvoicePdf({
      ...withOutstanding(bill),
      hospitalName: bill.hospital?.name || profile.name,
      hospitalAddress: hospitalAddress || undefined,
      hospitalGstin: (bill.hospital as any)?.gstin || (profile as any)?.gstin || undefined,
    });
    const isDownload = String(req.query.download || '') === '1' || String(req.query.disposition || '').toLowerCase() === 'attachment';
    const safeNumber = String(bill.billNumber || bill.id).replace(/[^A-Za-z0-9._-]/g, '_');

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `${isDownload ? 'attachment' : 'inline'}; filename="Invoice-${safeNumber}.pdf"`);
    res.send(pdfBuffer);
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/billing/payments/:id/receipt-pdf (Generate PDF Payment Receipt)
router.get('/payments/:id/receipt-pdf', requirePermission('billing.payments.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const payment = await req.prismaTenant.payment.findFirst({
      where: { tenantId, id: req.params.id },
      include: {
        patient: true,
        bill: { include: { hospital: true } },
        receivedBy: true,
      },
    });

    if (!payment) {
      throw AppError.notFound('Payment record not found');
    }

    const profile = await getHospitalProfile(req);
    const pdfBuffer = await pdfService.generateReceiptPdf({ ...payment, hospitalName: profile.name });
    const isDownload = String(req.query.download || '') === '1' || String(req.query.disposition || '').toLowerCase() === 'attachment';
    const safeNumber = String(payment.receiptNumber || payment.id).replace(/[^A-Za-z0-9._-]/g, '_');

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `${isDownload ? 'attachment' : 'inline'}; filename="Receipt-${safeNumber}.pdf"`);
    res.send(pdfBuffer);
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 6. ADJUSTMENTS, REVERSALS, CREDIT NOTES, PATIENT ACCOUNTS & PACKAGES
// =========================================================================

// POST /api/v1/billing/bills/:id/items/:itemId/reverse (Controlled Charge Reversal)
router.post('/bills/:id/items/:itemId/reverse', requirePermission('billing.bills.edit'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const body = ReverseBillItemSchema.parse(req.body);

    const updated = await req.prismaTenant.$transaction(async (tx: any) => {
      const bill = await tx.bill.findFirst({
        where: { tenantId, id: req.params.id },
        include: { items: true },
      });
      if (!bill) throw AppError.notFound('Bill invoice not found');
      if (bill.status === 'CANCELLED') {
        throw AppError.badRequest('Cannot reverse items on a cancelled bill', 'BILL_CANCELLED');
      }

      const targetItem = bill.items.find((i: any) => i.id === req.params.itemId);
      if (!targetItem) throw AppError.notFound('Bill item not found');
      if (targetItem.sourceModule === 'REVERSAL' || targetItem.lineTotal <= 0) {
        throw AppError.badRequest('Cannot reverse a reversal or non-positive line item', 'INVALID_REVERSAL');
      }

      const alreadyReversed = bill.items.some(
        (i: any) => i.sourceModule === 'REVERSAL' && i.sourceRefId === targetItem.id
      );
      if (alreadyReversed) {
        throw AppError.conflict('Bill item has already been reversed', 'ALREADY_REVERSED');
      }

      const reversalItem = await tx.billItem.create({
        data: {
          billId: bill.id,
          chargeMasterId: targetItem.chargeMasterId,
          serviceName: `REVERSAL: ${targetItem.serviceName}`,
          quantity: targetItem.quantity,
          unitPrice: -Math.abs(roundMoney(targetItem.unitPrice)),
          discountAmount: -Math.abs(roundMoney(targetItem.discountAmount || 0)),
          taxAmount: -Math.abs(roundMoney(targetItem.taxAmount || 0)),
          lineTotal: -Math.abs(roundMoney(targetItem.lineTotal)),
          sourceModule: 'REVERSAL',
          sourceRefId: targetItem.id,
        },
      });

      const existingItemDisc = roundMoney(
        bill.items.reduce((s: number, i: any) => s + (i.discountAmount || 0), 0)
      );
      const billLevelDisc = Math.max(0, roundMoney((bill.totalDiscount || 0) - existingItemDisc));
      const allItems = [...bill.items, reversalItem];
      const subTotal = Math.max(0, roundMoney(allItems.reduce((s: number, i: any) => s + i.quantity * i.unitPrice, 0)));
      const totalDiscount = Math.max(
        0,
        roundMoney(billLevelDisc + allItems.reduce((s: number, i: any) => s + (i.discountAmount || 0), 0))
      );
      const totalTax = Math.max(0, roundMoney(allItems.reduce((s: number, i: any) => s + (i.taxAmount || 0), 0)));
      const grossTotal = Math.max(0, roundMoney(subTotal - totalDiscount + totalTax));
      const paidAmount = roundMoney(bill.paidAmount || 0);

      if (grossTotal < paidAmount - 0.01) {
        throw AppError.badRequest(
          `Reversal would reduce gross total (${grossTotal.toFixed(2)}) below already paid amount (${paidAmount.toFixed(2)}). Issue a refund first.`,
          'REVERSAL_BELOW_PAID'
        );
      }

      const outstandingAmount = Math.max(0, roundMoney(grossTotal - paidAmount));
      const patientPayable = Math.max(0, roundMoney(grossTotal - paidAmount - (bill.payerExpected || 0)));
      const nextStatus =
        outstandingAmount === 0 && paidAmount > 0 ? 'PAID' : bill.status;

      const updatedBill = await tx.bill.update({
        where: { id: bill.id },
        data: {
          subTotal,
          totalDiscount,
          totalTax,
          grossTotal,
          outstandingAmount,
          patientPayable,
          status: nextStatus,
        },
        include: { items: true, payments: true },
      });

      await tx.auditLog.create({
        data: {
          tenantId,
          userId,
          action: 'BILL_ITEM_REVERSED',
          entity: 'BillItem',
          entityId: targetItem.id,
          after: {
            billId: bill.id,
            reversedItemId: targetItem.id,
            reversalItemId: reversalItem.id,
            reason: body.reason,
            resultingGrossTotal: grossTotal,
            resultingOutstanding: outstandingAmount,
          },
        },
      });

      return updatedBill;
    });

    res.json({ success: true, message: 'Bill item reversed successfully', data: withOutstanding(updated) });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/billing/bills/:id/apply-discount (Controlled Discount with Limit & Approval)
// Up to 25% the billing counter applies it directly. Above that only a supervisor (approvals.decide)
// can apply it; for anyone else the request goes to the Approvals inbox and is applied on approval.
router.post(
  '/bills/:id/apply-discount',
  requireAnyPermission(['billing.bills.edit', 'approvals.decide']),
  async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const body = ApplyDiscountSchema.parse(req.body);

    const result: any = await req.prismaTenant.$transaction(async (tx: any) => {
      const bill = await tx.bill.findFirst({
        where: { tenantId, id: req.params.id },
      });
      if (!bill) throw AppError.notFound('Bill invoice not found');

      const measured = measureBillDiscount(bill, body);
      if (measured.totalDiscountPercent > DISCOUNT_APPROVAL_THRESHOLD_PERCENT + 0.0001) {
        const userPerms = req.user?.permissions || [];
        const userRoles = req.user?.roles || [];
        const canApproveDiscount =
          userPerms.includes('*') ||
          userPerms.includes('approvals.decide') ||
          userRoles.includes('Hospital Admin') ||
          userRoles.includes('Billing Manager') ||
          userRoles.includes('System Administrator') ||
          userRoles.includes('Super Admin');
        if (!canApproveDiscount) {
          return { needsApproval: { bill, measured } };
        }
        if (bill.createdById && bill.createdById === userId) {
          throw AppError.forbidden(
            'Maker-checker violation: bill creator cannot self-approve a discount exceeding 25%',
            'MAKER_CHECKER_VIOLATION'
          );
        }
      }

      return { bill: await applyBillDiscount(tx, bill, body, { tenantId, userId }) };
    });

    if (result.needsApproval) {
      const approval = await requestDiscountApproval(
        prisma,
        result.needsApproval.bill,
        body,
        { tenantId, userId, hospitalId: req.hospitalId },
        result.needsApproval.measured
      );
      throw AppError.forbidden(
        `Discounts above ${DISCOUNT_APPROVAL_THRESHOLD_PERCENT}% need a Hospital Admin's approval. ` +
          `Request ${approval.id} has been sent to the Approvals inbox; the discount is applied once it is approved.`,
        'DISCOUNT_APPROVAL_REQUIRED'
      );
    }

    res.json({ success: true, message: 'Discount applied successfully', data: withOutstanding(result.bill) });
  } catch (error) {
    next(error);
  }
  }
);

// POST /api/v1/billing/bills/:id/credit-notes (Issue Controlled Credit Note on Finalized Invoice)
router.post('/bills/:id/credit-notes', requirePermission('billing.bills.edit'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const body = CreditNoteSchema.parse(req.body);

    const result = await req.prismaTenant.$transaction(async (tx: any) => {
      const bill = await tx.bill.findFirst({
        where: { tenantId, id: req.params.id },
      });
      if (!bill) throw AppError.notFound('Bill invoice not found');
      if (bill.status === 'CANCELLED') {
        throw AppError.badRequest('Cannot issue credit note on a cancelled bill', 'BILL_CANCELLED');
      }
      if (bill.status === 'DRAFT') {
        throw AppError.badRequest('Edit draft bills directly instead of issuing a credit note', 'BILL_IS_DRAFT');
      }

      const paidAmount = roundMoney(bill.paidAmount || 0);
      const currentOutstanding = Math.max(0, roundMoney((bill.grossTotal || 0) - paidAmount));
      const creditAmount = roundMoney(body.amount);

      if (creditAmount > currentOutstanding + 0.01) {
        throw AppError.badRequest(
          `Credit note amount (${creditAmount.toFixed(2)}) exceeds outstanding balance (${currentOutstanding.toFixed(2)})`,
          'CREDIT_EXCEEDS_OUTSTANDING'
        );
      }

      const newTotalDiscount = roundMoney((bill.totalDiscount || 0) + creditAmount);
      const newGrossTotal = Math.max(0, roundMoney((bill.grossTotal || 0) - creditAmount));
      const newOutstanding = Math.max(0, roundMoney(newGrossTotal - paidAmount));
      const newPatientPayable = Math.max(0, roundMoney(newGrossTotal - paidAmount - (bill.payerExpected || 0)));
      const nextStatus = newOutstanding === 0 && paidAmount > 0 ? 'PAID' : bill.status;

      const updatedBill = await tx.bill.update({
        where: { id: bill.id },
        data: {
          totalDiscount: newTotalDiscount,
          grossTotal: newGrossTotal,
          outstandingAmount: newOutstanding,
          patientPayable: newPatientPayable,
          status: nextStatus,
        },
      });

      const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const creditNoteNumber = `CN-${dateStr}-${crypto.randomInt(1000, 10000)}`;
      const creditNote = {
        creditNoteNumber,
        billId: bill.id,
        billNumber: bill.billNumber,
        patientId: bill.patientId,
        amount: creditAmount,
        category: body.category,
        reason: body.reason,
        issuedById: userId,
        issuedAt: new Date().toISOString(),
        resultingBalance: newOutstanding,
      };

      await tx.systemSetting.create({
        data: {
          tenantId,
          key: `credit_note_${creditNoteNumber}`,
          value: JSON.stringify(creditNote),
        },
      });

      await tx.auditLog.create({
        data: {
          tenantId,
          userId,
          action: 'CREDIT_NOTE_ISSUED',
          entity: 'Bill',
          entityId: bill.id,
          after: creditNote,
        },
      });

      return { creditNote, bill: withOutstanding(updatedBill) };
    });

    res.status(201).json({ success: true, message: 'Credit note issued successfully', data: result });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/billing/credit-notes (List Credit Notes)
router.get('/credit-notes', requirePermission('billing.bills.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { billId, patientId } = req.query;

    const settings = await req.prismaTenant.systemSetting.findMany({
      where: { tenantId, key: { startsWith: 'credit_note_' } },
      orderBy: { updatedAt: 'desc' },
    });

    let notes = settings
      .map((s: any) => {
        try {
          return JSON.parse(s.value);
        } catch {
          return null;
        }
      })
      .filter(Boolean);

    if (billId && billId !== 'undefined') {
      notes = notes.filter((n: any) => n.billId === String(billId));
    }
    if (patientId && patientId !== 'undefined') {
      notes = notes.filter((n: any) => n.patientId === String(patientId));
    }

    res.json({ success: true, data: notes });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/billing/bills/consolidate-admission/:admissionId (Consolidate Draft IPD Bills)
router.post('/bills/consolidate-admission/:admissionId', requirePermission('billing.bills.edit'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;

    const consolidated = await req.prismaTenant.$transaction(async (tx: any) => {
      const admission = await tx.admission.findFirst({
        where: { tenantId, id: req.params.admissionId },
        select: { id: true, encounterId: true, patientId: true },
      });
      if (!admission) throw AppError.notFound('Admission not found');

      const draftBills = await tx.bill.findMany({
        where: {
          tenantId,
          patientId: admission.patientId,
          status: 'DRAFT',
          ...(admission.encounterId ? { encounterId: admission.encounterId } : { billType: 'IPD' }),
        },
        include: { items: true },
        orderBy: { createdAt: 'asc' },
      });

      if (draftBills.length === 0) {
        throw AppError.notFound('No draft bills found for this admission');
      }

      const primary = draftBills[0];
      if (draftBills.length === 1) {
        return primary;
      }

      const mergedIds: string[] = [];
      for (const secondary of draftBills.slice(1)) {
        for (const item of secondary.items) {
          await tx.billItem.update({
            where: { id: item.id },
            data: { billId: primary.id },
          });
        }
        await tx.bill.update({
          where: { id: secondary.id },
          data: {
            status: 'CANCELLED',
            subTotal: 0,
            totalDiscount: 0,
            totalTax: 0,
            grossTotal: 0,
            outstandingAmount: 0,
            patientPayable: 0,
          },
        });
        mergedIds.push(secondary.id);
      }

      const allItems = await tx.billItem.findMany({ where: { billId: primary.id } });
      const itemDiscSum = roundMoney(
        allItems.reduce((s: number, it: any) => s + (it.discountAmount || 0), 0)
      );
      const extraBillDisc = Math.max(0, roundMoney((primary.totalDiscount || 0) - itemDiscSum));
      const itemTotals = computeBillTotals(allItems, primary.paidAmount || 0, primary.payerExpected || 0);
      const totalDiscount = roundMoney(itemTotals.totalDiscount + extraBillDisc);
      const grossTotal = Math.max(0, roundMoney(itemTotals.subTotal - totalDiscount + itemTotals.totalTax));
      const outstandingAmount = Math.max(0, roundMoney(grossTotal - (primary.paidAmount || 0)));
      const totals = {
        ...itemTotals,
        totalDiscount,
        grossTotal,
        outstandingAmount,
        patientPayable: Math.max(0, roundMoney(outstandingAmount - (primary.payerExpected || 0))),
      };

      const updatedPrimary = await tx.bill.update({
        where: { id: primary.id },
        data: {
          billType: 'IPD',
          subTotal: totals.subTotal,
          totalDiscount: totals.totalDiscount,
          totalTax: totals.totalTax,
          grossTotal: totals.grossTotal,
          outstandingAmount: totals.outstandingAmount,
          patientPayable: totals.patientPayable,
        },
        include: { items: true, payments: true },
      });

      await tx.auditLog.create({
        data: {
          tenantId,
          userId,
          action: 'IPD_BILLS_CONSOLIDATED',
          entity: 'Bill',
          entityId: primary.id,
          after: { admissionId: admission.id, primaryBillId: primary.id, mergedBillIds: mergedIds },
        },
      });

      return updatedPrimary;
    });

    res.json({ success: true, message: 'Admission bills consolidated', data: withOutstanding(consolidated) });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/billing/payments/allocate (Allocate Payment or Advance Across Multiple Bills)
router.post('/payments/allocate', requirePermission('billing.payments.create'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const body = AllocatePaymentSchema.parse(req.body);

    const allocSumPaise = body.allocations.reduce((s, a) => s + toPaise(a.amount), 0);
    if (allocSumPaise !== toPaise(body.amount)) {
      throw AppError.badRequest(
        `Sum of bill allocations (${fromPaise(allocSumPaise).toFixed(2)}) must match total payment amount (${body.amount.toFixed(2)})`,
        'ALLOCATION_MISMATCH'
      );
    }

    await assertTenantOwnership(tenantId, { patientId: body.patientId });

    const createdPayments = await req.prismaTenant.$transaction(async (tx: any) => {
      if (body.paymentMethod === 'ADVANCE') {
        const advPayments = await tx.payment.findMany({
          where: {
            tenantId,
            patientId: body.patientId,
            status: 'SUCCESS',
            paymentType: { in: ['ADVANCE', 'ADVANCE_APPLICATION'] },
          },
          select: { amount: true, paymentType: true },
        });
        const available = roundMoney(
          advPayments.reduce(
            (s: number, p: any) => s + (p.paymentType === 'ADVANCE' ? p.amount : -p.amount),
            0
          )
        );
        if (body.amount > available + 0.001) {
          throw AppError.badRequest(
            `Requested advance allocation (${body.amount.toFixed(2)}) exceeds available deposit (${available.toFixed(2)})`,
            'INSUFFICIENT_ADVANCE'
          );
        }
      }

      const payments: any[] = [];
      for (const alloc of body.allocations) {
        const bill = await tx.bill.findFirst({
          where: { tenantId, id: alloc.billId, patientId: body.patientId },
        });
        if (!bill) throw AppError.notFound(`Bill ${alloc.billId} not found for patient`);
        if (bill.status === 'CANCELLED') {
          throw AppError.badRequest(`Cannot allocate payment to cancelled bill ${bill.billNumber}`);
        }

        const currentOutstandingPaise = Math.max(0, toPaise(bill.grossTotal || 0) - toPaise(bill.paidAmount || 0));
        const allocPaise = toPaise(alloc.amount);
        if (allocPaise > currentOutstandingPaise) {
          throw AppError.badRequest(
            `Allocation (${alloc.amount.toFixed(2)}) exceeds outstanding (${fromPaise(currentOutstandingPaise).toFixed(2)}) on bill ${bill.billNumber}`,
            'OVERPAYMENT_NOT_ALLOWED'
          );
        }

        const receiptNumber = await generateUniqueReceiptNumber();
        const payment = await tx.payment.create({
          data: {
            tenantId,
            billId: bill.id,
            patientId: body.patientId,
            receiptNumber,
            paymentMethod: body.paymentMethod,
            amount: fromPaise(allocPaise),
            transactionRef: body.transactionRef || null,
            status: 'SUCCESS',
            paymentType: body.paymentMethod === 'ADVANCE' ? 'ADVANCE_APPLICATION' : 'BILL_PAYMENT',
            receivedById: userId,
          },
        });

        const newPaidPaise = toPaise(bill.paidAmount || 0) + allocPaise;
        const newOutstandingPaise = Math.max(0, toPaise(bill.grossTotal || 0) - newPaidPaise);
        const nextStatus = newOutstandingPaise === 0 ? 'PAID' : 'PARTIALLY_PAID';

        const allocClaim = await tx.bill.updateMany({
          where: { id: bill.id, paidAmount: bill.paidAmount, grossTotal: bill.grossTotal },
          data: {
            paidAmount: fromPaise(newPaidPaise),
            outstandingAmount: fromPaise(newOutstandingPaise),
            patientPayable: fromPaise(Math.max(0, newOutstandingPaise - toPaise(bill.payerExpected || 0))),
            status: nextStatus,
          },
        });
        if (allocClaim.count === 0) {
          throw AppError.conflict(`Bill ${bill.billNumber} balance changed concurrently; please retry`);
        }

        payments.push(payment);
      }

      await tx.auditLog.create({
        data: {
          tenantId,
          userId,
          action: 'PAYMENT_ALLOCATED',
          entity: 'Patient',
          entityId: body.patientId,
          after: {
            totalAmount: body.amount,
            paymentMethod: body.paymentMethod,
            allocations: body.allocations,
            receiptNumbers: payments.map((p) => p.receiptNumber),
          },
        },
      });

      return payments;
    });

    res.status(201).json({
      success: true,
      message: 'Payment allocated across bills successfully',
      data: createdPayments,
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/billing/patients/:patientId/account (Authoritative Patient Account Statement & Ageing)
router.get('/patients/:patientId/account', requirePermission('billing.bills.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { patientId } = req.params;

    const patient = await req.prismaTenant.patient.findFirst({
      where: { tenantId, id: patientId },
      select: { id: true, mrn: true, firstName: true, lastName: true, mobile: true },
    });
    if (!patient) throw AppError.notFound('Patient not found');

    const [bills, payments, refunds, creditNoteSettings] = await Promise.all([
      req.prismaTenant.bill.findMany({
        where: { tenantId, patientId },
        include: { items: true, encounter: { select: { id: true, type: true, startTime: true } } },
        orderBy: { billDate: 'desc' },
      }),
      req.prismaTenant.payment.findMany({
        where: { tenantId, patientId },
        include: { bill: { select: { id: true, billNumber: true } } },
        orderBy: { paymentDate: 'desc' },
      }),
      req.prismaTenant.refund.findMany({
        where: { tenantId, payment: { patientId }, status: 'COMPLETED' },
        include: { payment: { select: { id: true, receiptNumber: true, billId: true } } },
        orderBy: { createdAt: 'desc' },
      }),
      req.prismaTenant.systemSetting.findMany({
        where: { tenantId, key: { startsWith: 'credit_note_' } },
      }),
    ]);

    const activeBills = bills.filter((b: any) => b.status !== 'CANCELLED').map(withOutstanding);
    const totalBilled = roundMoney(activeBills.reduce((s: number, b: any) => s + (b.grossTotal || 0), 0));
    const totalDiscounts = roundMoney(activeBills.reduce((s: number, b: any) => s + (b.totalDiscount || 0), 0));
    const totalTax = roundMoney(activeBills.reduce((s: number, b: any) => s + (b.totalTax || 0), 0));
    const totalPaidOnBills = roundMoney(activeBills.reduce((s: number, b: any) => s + (b.paidAmount || 0), 0));
    const outstandingAmount = roundMoney(activeBills.reduce((s: number, b: any) => s + (b.outstandingAmount || 0), 0));

    let totalAdvancesCollected = 0;
    let totalAdvancesApplied = 0;
    for (const p of payments) {
      if (p.status !== 'SUCCESS') continue;
      if (p.paymentType === 'ADVANCE') totalAdvancesCollected = roundMoney(totalAdvancesCollected + p.amount);
      if (p.paymentType === 'ADVANCE_APPLICATION') totalAdvancesApplied = roundMoney(totalAdvancesApplied + p.amount);
    }
    const availableDepositBalance = Math.max(0, roundMoney(totalAdvancesCollected - totalAdvancesApplied));
    const totalRefunded = roundMoney(refunds.reduce((s: number, r: any) => s + (r.amount || 0), 0));

    const creditNotes = creditNoteSettings
      .map((s: any) => {
        try {
          return JSON.parse(s.value);
        } catch {
          return null;
        }
      })
      .filter((cn: any) => cn && cn.patientId === patientId);
    const totalCreditNotes = roundMoney(creditNotes.reduce((s: number, cn: any) => s + (cn.amount || 0), 0));

    const nowMs = Date.now();
    const ageing = { current_0_30: 0, days_31_60: 0, days_61_90: 0, over_90: 0 };
    for (const b of activeBills) {
      if ((b.outstandingAmount || 0) <= 0) continue;
      const ageDays = Math.floor((nowMs - new Date(b.billDate).getTime()) / 86400000);
      if (ageDays <= 30) ageing.current_0_30 = roundMoney(ageing.current_0_30 + b.outstandingAmount);
      else if (ageDays <= 60) ageing.days_31_60 = roundMoney(ageing.days_31_60 + b.outstandingAmount);
      else if (ageDays <= 90) ageing.days_61_90 = roundMoney(ageing.days_61_90 + b.outstandingAmount);
      else ageing.over_90 = roundMoney(ageing.over_90 + b.outstandingAmount);
    }

    const transactions = [
      ...activeBills.map((b: any) => ({
        id: b.id,
        type: 'BILL',
        reference: b.billNumber,
        date: b.billDate,
        debit: roundMoney(b.grossTotal || 0),
        credit: 0,
        status: b.status,
      })),
      ...payments
        .filter((p: any) => p.status === 'SUCCESS')
        .map((p: any) => ({
          id: p.id,
          type: p.paymentType,
          reference: p.receiptNumber,
          date: p.paymentDate,
          debit: 0,
          credit: roundMoney(p.amount || 0),
          status: p.status,
          method: p.paymentMethod,
        })),
      ...refunds.map((r: any) => ({
        id: r.id,
        type: 'REFUND',
        reference: r.payment?.receiptNumber || r.id,
        date: r.createdAt,
        debit: roundMoney(r.amount || 0),
        credit: 0,
        status: r.status,
        reason: r.reason,
      })),
      ...creditNotes.map((cn: any) => ({
        id: cn.creditNoteNumber,
        type: 'CREDIT_NOTE',
        reference: cn.creditNoteNumber,
        date: cn.issuedAt,
        debit: 0,
        credit: roundMoney(cn.amount || 0),
        status: 'ISSUED',
        reason: cn.reason,
      })),
    ].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

    res.json({
      success: true,
      data: {
        patient,
        summary: {
          totalBilled,
          totalDiscounts,
          totalTax,
          totalPaidOnBills,
          outstandingAmount,
          totalAdvancesCollected,
          totalAdvancesApplied,
          availableDepositBalance,
          totalRefunded,
          totalCreditNotes,
          netCreditBalance: availableDepositBalance,
        },
        ageing,
        bills: activeBills,
        creditNotes,
        transactions,
      },
    });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/billing/tariffs/:id (Update Tariff & Items without Mutating Historical Bills)
router.patch('/tariffs/:id', requirePermission('billing.tariffs.manage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { name, validTo, isActive, items } = req.body;

    const existing = await req.prismaTenant.tariff.findFirst({
      where: { tenantId, id: req.params.id },
    });
    if (!existing) throw AppError.notFound('Tariff not found');

    const updated = await req.prismaTenant.$transaction(async (tx: any) => {
      await tx.tariff.update({
        where: { id: existing.id },
        data: {
          ...(name !== undefined ? { name: String(name) } : {}),
          ...(validTo !== undefined ? { validTo: validTo ? new Date(validTo) : null } : {}),
          ...(isActive !== undefined ? { isActive: Boolean(isActive) } : {}),
        },
      });

      if (Array.isArray(items)) {
        for (const item of items) {
          if (!item.chargeMasterId) continue;
          const price = roundMoney(Number(item.price || 0));
          const discount = roundMoney(Number(item.discount || 0));
          await tx.tariffItem.upsert({
            where: {
              tariffId_chargeMasterId: {
                tariffId: existing.id,
                chargeMasterId: item.chargeMasterId,
              },
            },
            update: { price, discount, isActive: item.isActive !== false },
            create: {
              tariffId: existing.id,
              chargeMasterId: item.chargeMasterId,
              price,
              discount,
              isActive: item.isActive !== false,
            },
          });
        }
      }

      return tx.tariff.findFirst({
        where: { id: existing.id },
        include: { items: { include: { chargeMaster: true } } },
      });
    });

    res.json({ success: true, message: 'Tariff updated (historical invoices preserved)', data: updated });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/billing/packages (List Configurable Hospital Packages)
router.get('/packages', requirePermission('billing.tariffs.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const settings = await req.prismaTenant.systemSetting.findMany({
      where: { tenantId, key: { startsWith: 'pkg_' } },
      orderBy: { updatedAt: 'desc' },
    });
    const packages = settings
      .map((s: any) => {
        try {
          return JSON.parse(s.value);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    res.json({ success: true, data: packages });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/billing/packages (Create or Update Hospital Package)
router.post('/packages', requirePermission('billing.tariffs.manage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const body = PackageSchema.parse(req.body);

    const key = `pkg_${body.code.toUpperCase()}`;
    const pkg = {
      ...body,
      code: body.code.toUpperCase(),
      packagePrice: roundMoney(body.packagePrice),
      updatedAt: new Date().toISOString(),
      updatedById: userId,
    };

    const existing = await req.prismaTenant.systemSetting.findFirst({
      where: { tenantId, key },
    });

    if (existing) {
      await req.prismaTenant.systemSetting.update({
        where: { id: existing.id },
        data: { value: JSON.stringify(pkg) },
      });
    } else {
      await req.prismaTenant.systemSetting.create({
        data: { tenantId, key, value: JSON.stringify(pkg) },
      });
    }

    res.status(existing ? 200 : 201).json({ success: true, data: pkg });
  } catch (error) {
    next(error);
  }
});

export default router;
