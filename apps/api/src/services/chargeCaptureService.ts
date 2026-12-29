import crypto from 'crypto';
import { prisma } from '@enterprise-hms/database';
import { entitlementService } from './entitlementService';
import { StandaloneChargeCapturePort } from '@enterprise-hms/modules';
import { roundMoney } from '../utils/money';

export interface PostChargeInput {
  tenantId: string;
  hospitalId: string;
  branchId: string;
  patientId: string;
  encounterId?: string;
  chargeCode: string;
  description: string;
  quantity: number;
  unitPrice: number;
  discountAmount?: number;
  taxAmount?: number;
  sourceModule: 'PHARMACY' | 'EMERGENCY' | 'OPD' | 'LAB' | 'RADIOLOGY' | 'IPD';
  sourceReferenceId?: string;
  createdById: string;
}

const MAX_BILL_CREATE_ATTEMPTS = 8;

export function isBillNumberUniqueCollision(err: any): boolean {
  if (err?.code !== 'P2002') return false;
  const target = err?.meta?.target;
  if (target === null || target === undefined) return false;
  if (Array.isArray(target)) {
    return (
      target.length === 1 &&
      (target[0] === 'billNumber' || target[0] === 'bill_number')
    );
  }
  if (typeof target === 'string') {
    return (
      target === 'billNumber' ||
      target === 'bill_number' ||
      target === 'bills_billNumber_key' ||
      target === 'bills_bill_number_key'
    );
  }
  return false;
}

function resolveBillType(sourceModule: PostChargeInput['sourceModule']): string {
  switch (sourceModule) {
    case 'PHARMACY':
      return 'PHARMACY';
    case 'IPD':
      return 'IPD';
    case 'EMERGENCY':
      return 'EMERGENCY';
    default:
      return 'OPD';
  }
}

export async function createBillWithUniqueNumber(client: any, input: PostChargeInput) {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const prefix = `INV-${dateStr}-`;

  const isMockClient =
    typeof client?.$queryRaw !== 'function' && typeof client?.$executeRaw !== 'function';
  const lookupClient = isMockClient || client !== prisma ? client : prisma;

  for (let attempt = 0; attempt < MAX_BILL_CREATE_ATTEMPTS; attempt++) {
    // Use the active transaction client when inside $transaction to avoid Neon/pgbouncer pool starvation
    const latest = await lookupClient.bill.findFirst({
      where: { billNumber: { startsWith: prefix } },
      orderBy: { billNumber: 'desc' },
      select: { billNumber: true },
    });

    let nextSeq = 1 + attempt;
    if (latest?.billNumber) {
      const seqPart = latest.billNumber.slice(prefix.length).split('-')[0];
      const parsed = Number.parseInt(seqPart, 10);
      if (Number.isFinite(parsed) && parsed >= 1) {
        nextSeq = parsed + 1 + attempt;
      }
    }

    const baseNumber = `${prefix}${String(nextSeq).padStart(4, '0')}`;
    const billNumber =
      attempt >= 1 || client !== prisma
        ? `${baseNumber}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`
        : baseNumber;

    try {
      let resolvedBillType = resolveBillType(input.sourceModule);
      if (resolvedBillType !== 'IPD' && input.encounterId) {
        const enc = await client.encounter
          .findFirst({ where: { id: input.encounterId }, select: { type: true } })
          .catch(() => null);
        if (enc?.type && ['OPD', 'IPD', 'EMERGENCY'].includes(String(enc.type).toUpperCase())) {
          resolvedBillType = String(enc.type).toUpperCase();
        }
      }
      return await client.bill.create({
        data: {
          tenantId: input.tenantId,
          hospitalId: input.hospitalId,
          branchId: input.branchId,
          patientId: input.patientId,
          encounterId: input.encounterId || null,
          billNumber,
          billType: resolvedBillType,
          status: 'DRAFT',
          subTotal: 0,
          grossTotal: 0,
          patientPayable: 0,
          outstandingAmount: 0,
          createdById: input.createdById,
        },
      });
    } catch (err: any) {
      if (!isBillNumberUniqueCollision(err) || attempt === MAX_BILL_CREATE_ATTEMPTS - 1) {
        throw err;
      }
    }
  }
}

async function resolveTenantChargeMaster(
  client: any,
  tenantId: string,
  chargeCode: string,
  description: string,
  sourceModule: string
) {
  const scopedCode = `${tenantId.slice(0, 8)}:${chargeCode}`;
  let chargeMaster = await client.chargeMaster.findFirst({
    where: {
      tenantId,
      code: { in: [chargeCode, scopedCode] },
    },
  });

  if (chargeMaster) return chargeMaster;

  // Always use tenant-scoped code when creating inside a transaction to avoid global P2002 or cross-connection locks
  const targetCode = scopedCode;

  try {
    return await client.chargeMaster.create({
      data: {
        tenantId,
        code: targetCode,
        name: description,
        category: sourceModule,
        isBillable: true,
      },
    });
  } catch (err: any) {
    if (err?.code === 'P2002') {
      const existingSameTenant = await client.chargeMaster.findFirst({
        where: { tenantId, code: { in: [chargeCode, scopedCode] } },
      });
      if (existingSameTenant) return existingSameTenant;

      // Global code collision with another tenant -> create tenant-scoped code
      try {
        return await client.chargeMaster.create({
          data: {
            tenantId,
            code: scopedCode,
            name: description,
            category: sourceModule,
            isBillable: true,
          },
        });
      } catch {
        const retry = await client.chargeMaster.findFirst({
          where: { tenantId, code: scopedCode },
        });
        if (retry) return retry;
      }
    }
    throw err;
  }
}

export interface ChargeCaptureResult {
  success: boolean;
  receiptMode: 'INVOICE' | 'POS';
  billId?: string;
  billItemId?: string;
  amount: number;
  isBilled: boolean;
  deduplicated?: boolean;
}

export class ChargeCaptureService {
  private fallbackPort = new StandaloneChargeCapturePort();

  /**
   * Posts a billable charge from any clinical module.
   * If billing module is enabled for the tenant:
   *   - Automatically creates or updates an open Bill and creates a BillItem.
   * If billing module is disabled:
   *   - Gracefully falls back to POS/standalone capture without blocking clinical workflows.
   */
  async postCharge(
    input: PostChargeInput,
    client: any = prisma
  ): Promise<ChargeCaptureResult> {
    const isBillingEnabled = await entitlementService.isModuleEnabled(input.tenantId, 'billing');
    const safeQty = Math.max(1, Math.trunc(input.quantity));
    const safeUnitPrice = Math.max(0, roundMoney(input.unitPrice));
    const baseAmount = roundMoney(safeQty * safeUnitPrice);
    const safeDiscount = Math.min(baseAmount, Math.max(0, roundMoney(input.discountAmount || 0)));
    const safeTax = Math.max(0, roundMoney(input.taxAmount || 0));
    const totalAmount = Math.max(0, roundMoney(baseAmount - safeDiscount + safeTax));

    if (!isBillingEnabled) {
      await this.fallbackPort.postCharge({
        patientId: input.patientId,
        encounterId: input.encounterId,
        chargeCode: input.chargeCode,
        description: input.description,
        quantity: safeQty,
        unitPrice: safeUnitPrice,
        sourceModule: input.sourceModule,
        sourceReferenceId: input.sourceReferenceId,
      });

      return {
        success: true,
        receiptMode: 'POS',
        amount: totalAmount,
        isBilled: false,
      };
    }

    // Ensure charge capture runs inside an interactive transaction when a raw prisma client is passed,
    // so advisory xact locks + deduplication + bill total recomputation execute atomically.
    if (client === prisma && typeof prisma.$transaction === 'function') {
      return prisma.$transaction((tx) => this.postChargeInTx(input, tx));
    }
    return this.postChargeInTx(input, client);
  }

  private async postChargeInTx(
    input: PostChargeInput,
    client: any
  ): Promise<ChargeCaptureResult> {
    const safeQty = Math.max(1, Math.trunc(input.quantity));
    const safeUnitPrice = Math.max(0, roundMoney(input.unitPrice));
    const baseAmount = roundMoney(safeQty * safeUnitPrice);
    const safeDiscount = Math.min(baseAmount, Math.max(0, roundMoney(input.discountAmount || 0)));
    const safeTax = Math.max(0, roundMoney(input.taxAmount || 0));
    const totalAmount = Math.max(0, roundMoney(baseAmount - safeDiscount + safeTax));

    // Serialize concurrent charges targeting the same patient/encounter open bill
    if (typeof client.$executeRaw === 'function') {
      const billLockKey = `${input.tenantId}:bill-charge:${input.encounterId || input.patientId}`;
      await client.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${billLockKey}))`.catch(() => {});
    }

    // Advisory xact lock when sourceReferenceId is supplied to prevent concurrent duplicate line creation
    if (input.sourceReferenceId && typeof client.$executeRaw === 'function') {
      const lockKey = `${input.tenantId}:${input.sourceModule}:${input.sourceReferenceId}`;
      await client.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`.catch(() => {});
    }

    // Idempotency guard: do not double-post the exact same sourceModule + sourceReferenceId
    if (input.sourceReferenceId) {
      const existingItem = await client.billItem.findFirst({
        where: {
          sourceModule: input.sourceModule,
          sourceRefId: input.sourceReferenceId,
          bill: {
            tenantId: input.tenantId,
            status: { not: 'CANCELLED' },
          },
        },
        select: { id: true, billId: true, lineTotal: true },
      });
      if (existingItem) {
        return {
          success: true,
          receiptMode: 'INVOICE',
          billId: existingItem.billId,
          billItemId: existingItem.id,
          amount: roundMoney(existingItem.lineTotal),
          isBilled: true,
          deduplicated: true,
        };
      }
    }

    let bill = input.encounterId
      ? await client.bill.findFirst({
          where: {
            tenantId: input.tenantId,
            encounterId: input.encounterId,
            status: 'DRAFT',
          },
        })
      : null;

    if (!bill && !input.encounterId) {
      bill = await client.bill.findFirst({
        where: {
          tenantId: input.tenantId,
          patientId: input.patientId,
          encounterId: null,
          status: 'DRAFT',
        },
      });
    }

    if (!bill) {
      bill = await createBillWithUniqueNumber(client, input);
    }

    const chargeMaster = await resolveTenantChargeMaster(
      client,
      input.tenantId,
      input.chargeCode,
      input.description,
      input.sourceModule
    );

    const billItem = await client.billItem.create({
      data: {
        billId: bill.id,
        chargeMasterId: chargeMaster.id,
        serviceName: input.description,
        quantity: safeQty,
        unitPrice: safeUnitPrice,
        discountAmount: safeDiscount,
        taxAmount: safeTax,
        lineTotal: totalAmount,
        sourceModule: input.sourceModule,
        sourceRefId: input.sourceReferenceId || null,
      },
    });

    // Recompute bill totals from authoritative persisted items + latest bill row to avoid lost updates under concurrency
    const [latestBill, allItems] = await Promise.all([
      client.bill.findUnique({ where: { id: bill.id } }),
      client.billItem.findMany({ where: { billId: bill.id } }),
    ]);
    const refBill = latestBill || bill;
    const itemBaseSubTotal = roundMoney(
      allItems.reduce((sum: number, it: any) => sum + roundMoney((it.quantity || 1) * (it.unitPrice || 0)), 0)
    );
    const itemDiscountSum = roundMoney(
      allItems.reduce((sum: number, it: any) => sum + roundMoney(it.discountAmount || 0), 0)
    );
    const itemTaxSum = roundMoney(
      allItems.reduce((sum: number, it: any) => sum + roundMoney(it.taxAmount || 0), 0)
    );
    const billLevelExtraDiscount = Math.max(
      0,
      roundMoney((refBill.totalDiscount || 0) - Math.max(0, itemDiscountSum - safeDiscount))
    );
    const newTotalDiscount = roundMoney(itemDiscountSum + billLevelExtraDiscount);
    const newGrossTotal = Math.max(0, roundMoney(itemBaseSubTotal - newTotalDiscount + itemTaxSum));
    const newOutstanding = Math.max(0, roundMoney(newGrossTotal - (refBill.paidAmount || 0)));
    const newPatientPayable = Math.max(
      0,
      roundMoney(newGrossTotal - (refBill.paidAmount || 0) - (refBill.payerExpected || 0))
    );

    await client.bill.update({
      where: { id: bill.id },
      data: {
        subTotal: itemBaseSubTotal,
        totalDiscount: newTotalDiscount,
        totalTax: itemTaxSum,
        grossTotal: newGrossTotal,
        patientPayable: newPatientPayable,
        outstandingAmount: newOutstanding,
      },
    });

    return {
      success: true,
      receiptMode: 'INVOICE',
      billId: bill.id,
      billItemId: billItem.id,
      amount: totalAmount,
      isBilled: true,
    };
  }
}

export const chargeCaptureService = new ChargeCaptureService();
