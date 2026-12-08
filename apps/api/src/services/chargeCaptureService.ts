import crypto from 'crypto';
import { prisma } from '@enterprise-hms/database';
import { entitlementService } from './entitlementService';
import { StandaloneChargeCapturePort } from '@enterprise-hms/modules';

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

export async function createBillWithUniqueNumber(client: any, input: PostChargeInput) {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const prefix = `INV-${dateStr}-`;

  for (let attempt = 0; attempt < MAX_BILL_CREATE_ATTEMPTS; attempt++) {
    const latest = await client.bill.findFirst({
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
      attempt >= 3
        ? `${baseNumber}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`
        : baseNumber;

    try {
      return await client.bill.create({
        data: {
          tenantId: input.tenantId,
          hospitalId: input.hospitalId,
          branchId: input.branchId,
          patientId: input.patientId,
          encounterId: input.encounterId || null,
          billNumber,
          billType: input.sourceModule === 'PHARMACY' ? 'PHARMACY' : 'OPD',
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

export interface ChargeCaptureResult {
  success: boolean;
  receiptMode: 'INVOICE' | 'POS';
  billId?: string;
  billItemId?: string;
  amount: number;
  isBilled: boolean;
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
    // Pass the caller's transaction client when calling inside $transaction,
    // otherwise freshly-created rows (e.g. walk-in POS patient) are invisible
    // to the base client and bill creation fails on the patient FK.
    client: any = prisma
  ): Promise<ChargeCaptureResult> {
    const isBillingEnabled = await entitlementService.isModuleEnabled(input.tenantId, 'billing');

    const totalAmount = input.quantity * input.unitPrice;

    if (!isBillingEnabled) {
      // Billing module is disabled - degrade gracefully to standalone POS
      await this.fallbackPort.postCharge({
        patientId: input.patientId,
        encounterId: input.encounterId,
        chargeCode: input.chargeCode,
        description: input.description,
        quantity: input.quantity,
        unitPrice: input.unitPrice,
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

    // Billing module IS enabled - flow charges into Bill and BillItem
    let bill = input.encounterId
      ? await client.bill.findFirst({
          where: {
            tenantId: input.tenantId,
            encounterId: input.encounterId,
            status: { in: ['DRAFT', 'PARTIALLY_PAID'] },
          },
        })
      : null;

    if (!bill) {
      bill = await client.bill.findFirst({
        where: {
          tenantId: input.tenantId,
          patientId: input.patientId,
          status: 'DRAFT',
        },
      });
    }

    if (!bill) {
      bill = await createBillWithUniqueNumber(client, input);
    }

    // Find or create ChargeMaster item
    let chargeMaster = await client.chargeMaster.findFirst({
      where: { code: input.chargeCode },
    });

    if (!chargeMaster) {
      try {
        chargeMaster = await client.chargeMaster.create({
          data: {
            tenantId: input.tenantId,
            code: input.chargeCode,
            name: input.description,
            category: input.sourceModule,
            isBillable: true,
          },
        });
      } catch {
        chargeMaster = (await client.chargeMaster.findFirst({
          where: { code: input.chargeCode },
        }))!;
      }
    }

    // Create BillItem
    const billItem = await client.billItem.create({
      data: {
        billId: bill.id,
        chargeMasterId: chargeMaster.id,
        serviceName: input.description,
        quantity: input.quantity,
        unitPrice: input.unitPrice,
        lineTotal: totalAmount,
        sourceModule: input.sourceModule,
        sourceRefId: input.sourceReferenceId || null,
      },
    });

    // Update Bill Totals
    await client.bill.update({
      where: { id: bill.id },
      data: {
        subTotal: { increment: totalAmount },
        grossTotal: { increment: totalAmount },
        patientPayable: { increment: totalAmount },
        outstandingAmount: { increment: totalAmount },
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
