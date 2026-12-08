import { Router } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { prisma } from '@enterprise-hms/database';
import { authenticateToken, requireModule, requirePermission } from '../middleware/auth';
import { AppError } from '../utils/errors';
import { assertTenantOwnership } from '../utils/tenantOwnership';
import { moneySchema, quantitySchema } from '@enterprise-hms/types';
import { pdfService } from '../services/pdfService';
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

    if (
      (event.event === 'payment.captured' || event.event === 'order.paid') &&
      paymentEntity?.order_id
    ) {
      const pending = await prisma.payment.findFirst({
        where: { transactionRef: paymentEntity.order_id, status: 'PENDING' },
      });

      if (pending) {
        await prisma.payment.update({
          where: { id: pending.id },
          data: { status: 'SUCCESS', transactionRef: paymentEntity.id },
        });

        if (pending.billId) {
          const bill = await prisma.bill.findUnique({ where: { id: pending.billId } });
          if (bill) {
            const newPaidAmount = bill.paidAmount + pending.amount;
            const newBalance = Math.max(0, bill.grossTotal - newPaidAmount);
            await prisma.bill.update({
              where: { id: bill.id },
              data: {
                paidAmount: newPaidAmount,
                outstandingAmount: newBalance,
                status: newBalance <= 0 ? 'PAID' : 'PARTIALLY_PAID',
                patientPayable: Math.max(0, bill.patientPayable - pending.amount),
              },
            });
          }
        }
      }
    }

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

// Authentication and Module Enforcement
router.use(authenticateToken);
router.use(requireModule('billing'));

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

// =========================================================================
// 1. TARIFFS & CHARGE MASTER
// =========================================================================

// GET /api/v1/billing/tariffs
router.get('/tariffs', requirePermission('billing.tariffs.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { category } = req.query;

    const tariffs = await req.prismaTenant.tariff.findMany({
      where: { tenantId, isActive: true },
      include: {
        items: {
          include: { chargeMaster: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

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

    const { name, code, category = 'CONSULTATION', rate = 100, taxPercent = 0, tariffType = 'GENERAL' } = req.body;

    const chargeCode = `CHG-${code || Date.now()}`;
    const charge = await req.prismaTenant.chargeMaster.upsert({
      where: { code: chargeCode },
      update: { name, category, taxRate: Number(taxPercent) },
      create: {
        tenantId,
        code: chargeCode,
        name,
        category,
        taxRate: Number(taxPercent),
      },
    });

    const tariffCode = code || `TAR-${Date.now()}`;
    const tariff = await req.prismaTenant.tariff.create({
      data: {
        tenantId,
        hospitalId,
        name,
        code: tariffCode,
        tariffType,
        validFrom: new Date(),
        items: {
          create: [
            {
              chargeMasterId: charge.id,
              price: Number(rate),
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

// GET /api/v1/billing/bills (List Bills)
// outstandingAmount is derived (gross - paid). The stored column was never
// maintained (always 0), which hid the Collect Payment button in the UI.
const withOutstanding = (bill: any) => ({
  ...bill,
  outstandingAmount: Math.max(0, (bill.grossTotal || 0) - (bill.paidAmount || 0)),
});

router.get('/bills', requirePermission('billing.bills.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { patientId, status, billType, page = '1', limit = '50' } = req.query;

    const where: any = { tenantId };
    // Ignore literal "undefined"/"null" strings some clients send for unset filters
    const real = (v: any) => v && v !== 'undefined' && v !== 'null';
    if (real(patientId)) where.patientId = String(patientId);
    if (real(status)) where.status = String(status);
    if (real(billType)) where.billType = String(billType);

    const take = parseInt(String(limit), 10);
    const skip = (parseInt(String(page), 10) - 1) * take;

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
      pagination: { total, page: parseInt(String(page), 10), limit: take },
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
          include: { receivedBy: { select: { firstName: true, lastName: true, email: true } } },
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
    const billNumber = generateBillNumber('BL');

    let defaultCharge = await req.prismaTenant.chargeMaster.findFirst({ where: { tenantId } });
    if (!defaultCharge) {
      defaultCharge = await req.prismaTenant.chargeMaster.create({
        data: {
          tenantId,
          code: 'GEN-CONSULT',
          name: 'General Consultation',
          category: 'CONSULTATION',
          taxRate: 0,
        },
      });
    }

    const itemsToCreate = (body.items || []).map((i) => {
      const price = i.unitPrice ?? i.rate ?? 0;
      const name = i.serviceName || i.description || 'Medical Service';
      const lineTotal = i.quantity * price - i.discountAmount + i.taxAmount;
      return {
        chargeMasterId: i.chargeMasterId || defaultCharge!.id,
        serviceName: name,
        quantity: i.quantity,
        unitPrice: price,
        discountAmount: i.discountAmount,
        taxAmount: i.taxAmount,
        lineTotal,
        sourceModule: i.sourceModule || i.category || 'OPD',
        sourceRefId: i.sourceRefId,
      };
    });

    const subTotal = itemsToCreate.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
    const totalDiscount = itemsToCreate.reduce((sum, item) => sum + item.discountAmount, 0);
    const totalTax = itemsToCreate.reduce((sum, item) => sum + item.taxAmount, 0);
    const grossTotal = subTotal - totalDiscount + totalTax;

    let creatorId = req.user?.userId;
    if (!creatorId) {
      const u = await req.prismaTenant.user.findFirst({ where: { tenantId } });
      creatorId = u?.id;
    }

    const bill = await req.prismaTenant.bill.create({
      data: {
        tenantId,
        billNumber,
        billType: body.billType,
        status: 'DRAFT',
        subTotal,
        totalDiscount,
        totalTax,
        grossTotal,
        paidAmount: 0,
        patientPayable: grossTotal,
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
        balanceAmount: bill.grossTotal - bill.paidAmount,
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
    const bill = await req.prismaTenant.bill.findFirst({
      where: { tenantId, id: req.params.id },
      include: { items: true },
    });

    if (!bill) {
      throw AppError.notFound('Bill invoice not found');
    }

    if (bill.status === 'PAID' || bill.status === 'CANCELLED') {
      throw AppError.badRequest(`Cannot modify bill with status ${bill.status}`);
    }

    const body = AddBillItemSchema.parse(req.body);

    let chargeMasterId = body.chargeMasterId;
    if (!chargeMasterId) {
      let defaultCharge = await req.prismaTenant.chargeMaster.findFirst({ where: { tenantId } });
      if (!defaultCharge) {
        defaultCharge = await req.prismaTenant.chargeMaster.create({
          data: {
            tenantId,
            code: 'MISC-001',
            name: 'Miscellaneous Clinical Service',
            category: 'MISC',
            taxRate: 0,
          },
        });
      }
      chargeMasterId = defaultCharge.id;
    }

    const price = body.unitPrice ?? body.rate ?? 0;
    const name = body.serviceName || body.description || 'Clinical Service';
    const lineTotal = body.quantity * price - body.discountAmount + body.taxAmount;

    const newItem = await req.prismaTenant.billItem.create({
      data: {
        billId: bill.id,
        chargeMasterId,
        serviceName: name,
        quantity: body.quantity,
        unitPrice: price,
        discountAmount: body.discountAmount,
        taxAmount: body.taxAmount,
        lineTotal,
        sourceModule: body.sourceModule || 'OPD',
        sourceRefId: body.sourceRefId,
      },
    });

    const allItems = [...bill.items, newItem];
    const subTotal = allItems.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
    const totalDiscount = allItems.reduce((sum, item) => sum + item.discountAmount, 0);
    const totalTax = allItems.reduce((sum, item) => sum + item.taxAmount, 0);
    const grossTotal = subTotal - totalDiscount + totalTax;

    const updatedBill = await req.prismaTenant.bill.update({
      where: { id: bill.id },
      data: {
        subTotal,
        totalDiscount,
        totalTax,
        grossTotal,
        patientPayable: Math.max(0, grossTotal - bill.paidAmount - bill.payerExpected),
      },
      include: { items: true, patient: true },
    });

    res.json({
      success: true,
      message: 'Item added to bill',
      data: {
        ...updatedBill,
        totalAmount: updatedBill.grossTotal,
        balanceAmount: updatedBill.grossTotal - updatedBill.paidAmount,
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
    const bill = await req.prismaTenant.bill.findFirst({
      where: { tenantId, id: req.params.id },
      include: { items: true },
    });

    if (!bill) {
      throw AppError.notFound('Bill invoice not found');
    }

    if (bill.items.length === 0) {
      throw AppError.badRequest('Cannot finalize a bill with 0 items');
    }

    const invoiceNumber = bill.billNumber.startsWith('INV-')
      ? bill.billNumber
      : generateBillNumber('INV');

    const updatedBill = await req.prismaTenant.bill.update({
      where: { id: bill.id },
      data: {
        billNumber: invoiceNumber,
        status: bill.paidAmount >= bill.grossTotal ? 'PAID' : 'INVOICED',
        outstandingAmount: Math.max(0, bill.grossTotal - bill.paidAmount),
      },
      include: { items: true, patient: true },
    });

    res.json({
      success: true,
      message: 'Bill finalized successfully',
      data: {
        ...updatedBill,
        totalAmount: updatedBill.grossTotal,
        balanceAmount: updatedBill.grossTotal - updatedBill.paidAmount,
      },
    });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 3. PAYMENTS & COLLECTIONS
// =========================================================================

// POST /api/v1/billing/bills/:id/payments (Process Payment)
router.post('/bills/:id/payments', requirePermission('billing.payments.create'), async (req, res, next) => {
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

    const body = ProcessPaymentSchema.parse(req.body);
    const receiptNumber = generateReceiptNumber();
    const mode = (body.paymentMode || body.paymentMethod || 'CASH').toUpperCase();
    const ref = body.referenceNumber || body.transactionRef || '';

    const payment = await req.prismaTenant.payment.create({
      data: {
        tenantId,
        billId: bill.id,
        patientId: bill.patientId,
        receiptNumber,
        paymentMethod: mode,
        amount: body.amount,
        transactionRef: ref,
        status: 'SUCCESS',
        paymentType: 'BILL_PAYMENT',
        receivedById: userId,
      },
      include: {
        receivedBy: { select: { firstName: true, lastName: true } },
      },
    });

    const newPaidAmount = bill.paidAmount + body.amount;
    const newBalance = Math.max(0, bill.grossTotal - newPaidAmount);
    const newStatus = newBalance <= 0 ? 'PAID' : 'PARTIALLY_PAID';

    const updatedBill = await req.prismaTenant.bill.update({
      where: { id: bill.id },
      data: {
        paidAmount: newPaidAmount,
        outstandingAmount: newBalance,
        status: newStatus,
        patientPayable: Math.max(0, bill.patientPayable - body.amount),
      },
      include: { items: true, patient: true },
    });

    const billResponse = {
      ...updatedBill,
      totalAmount: updatedBill.grossTotal,
      balanceAmount: newBalance,
    };

    res.status(201).json({
      success: true,
      message: 'Payment processed successfully',
      data: {
        payment,
        bill: billResponse,
      },
    });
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

    const balance = Math.max(0, bill.grossTotal - bill.paidAmount);
    if (balance <= 0) {
      return next(AppError.badRequest('Bill is already fully paid'));
    }

    const body = PayOnlineSchema.parse(req.body || {});
    const amount = body.amount && body.amount <= balance ? body.amount : balance;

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
        receiptNumber: generateReceiptNumber(),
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

    const payment = await req.prismaTenant.payment.findFirst({
      where: { tenantId, billId: req.params.id, transactionRef: body.orderId },
    });
    if (!payment) {
      return next(AppError.notFound('Pending online payment not found for this order'));
    }
    if (payment.status === 'SUCCESS') {
      return res.json({ success: true, data: { payment, alreadyProcessed: true } });
    }

    const updatedPayment = await req.prismaTenant.payment.update({
      where: { id: payment.id },
      data: { status: 'SUCCESS', transactionRef: body.paymentId },
    });

    const bill = await req.prismaTenant.bill.findFirst({
      where: { tenantId, id: req.params.id },
    });

    let updatedBill: any = bill;
    if (bill) {
      const newPaidAmount = bill.paidAmount + payment.amount;
      const newBalance = Math.max(0, bill.grossTotal - newPaidAmount);
      updatedBill = await req.prismaTenant.bill.update({
        where: { id: bill.id },
        data: {
          paidAmount: newPaidAmount,
          status: newBalance <= 0 ? 'PAID' : 'PARTIALLY_PAID',
          patientPayable: Math.max(0, bill.patientPayable - payment.amount),
        },
        include: { items: true, patient: true },
      });
    }

    res.json({
      success: true,
      data: { payment: updatedPayment, bill: updatedBill },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/billing/payments (List Payments)
router.get('/payments', requirePermission('billing.payments.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const payments = await req.prismaTenant.payment.findMany({
      where: { tenantId },
      include: {
        patient: { select: { id: true, mrn: true, firstName: true, lastName: true } },
        bill: { select: { id: true, billNumber: true, grossTotal: true } },
        receivedBy: { select: { firstName: true, lastName: true } },
      },
      orderBy: { paymentDate: 'desc' },
      take: 50,
    });

    res.json({ success: true, data: payments });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 4. CASHIER SHIFTS
// =========================================================================

// POST /api/v1/billing/cashier/shifts/open
router.post('/cashier/shifts/open', requirePermission('billing.cashier'), async (req, res, next) => {
  try {
    const { openingBalance = 0 } = req.body;
    const shift = {
      id: `SHIFT-${Date.now()}`,
      status: 'OPEN',
      openedAt: new Date(),
      openingBalance: Number(openingBalance),
      totalCollections: 0,
    };
    res.json({ success: true, message: 'Cashier shift opened', data: shift });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/billing/cashier/shifts/close
router.post('/cashier/shifts/close', requirePermission('billing.cashier'), async (req, res, next) => {
  try {
    const { closingBalance = 0, notes } = req.body;
    const shift = {
      id: `SHIFT-${Date.now()}`,
      status: 'CLOSED',
      closedAt: new Date(),
      closingBalance: Number(closingBalance),
      notes: notes || 'Cashier shift closed successfully',
    };
    res.json({ success: true, message: 'Cashier shift closed', data: shift });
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

    const pdfBuffer = await pdfService.generateInvoicePdf(bill);

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="Invoice-${bill.billNumber}.pdf"`);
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

    const pdfBuffer = await pdfService.generateReceiptPdf(payment);

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="Receipt-${payment.receiptNumber}.pdf"`);
    res.send(pdfBuffer);
  } catch (error) {
    next(error);
  }
});

export default router;
