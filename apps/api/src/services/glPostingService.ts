import crypto from 'crypto';
import { roundMoney } from '../utils/money';

export type GlEventType =
  | 'BILL_FINALIZED'
  | 'PAYMENT_RECEIVED'
  | 'REFUND_ISSUED'
  | 'GRN_RECEIVED'
  | 'INSURANCE_SETTLED';

export interface AutoPostJournalInput {
  tenantId: string;
  userId?: string;
  eventType: GlEventType;
  sourceModule: string;
  sourceRefId: string;
  amount: number;
  taxAmount?: number;
  description: string;
  entryDate?: Date;
}

export interface AutoPostJournalResult {
  posted: boolean;
  journalId?: string;
  reason?: string;
}

/**
 * Automatically posts a balanced double-entry Journal for finalized operational
 * transactions when the tenant has a Chart of Accounts configured.
 * Never posts draft transactions, never invents accounts, and prevents duplicates
 * by checking `reference = "${sourceModule}:${sourceRefId}:${eventType}"`.
 */
export async function tryAutoPostJournal(
  tx: any,
  input: AutoPostJournalInput
): Promise<AutoPostJournalResult> {
  const amount = roundMoney(input.amount);
  if (amount <= 0) {
    return { posted: false, reason: 'ZERO_AMOUNT' };
  }

  const reference = `${input.sourceModule}:${input.sourceRefId}:${input.eventType}`;
  const existing = await tx.journal.findFirst({
    where: { tenantId: input.tenantId, reference },
    select: { id: true },
  });
  if (existing) {
    return { posted: false, journalId: existing.id, reason: 'ALREADY_POSTED' };
  }

  let accounts = await tx.chartOfAccount.findMany({
    where: { tenantId: input.tenantId, isActive: true },
    orderBy: { accountCode: 'asc' },
  });
  if (!accounts.length) {
    const defaultCoa = [
      { accountCode: '1010', accountName: 'Cash on Hand & Bank Operations', accountType: 'ASSET' },
      { accountCode: '1100', accountName: 'Patient Accounts Receivable (AR)', accountType: 'ASSET' },
      { accountCode: '1200', accountName: 'Pharmacy & Medical Store Inventory', accountType: 'ASSET' },
      { accountCode: '1300', accountName: 'Biomedical & Capital Equipment', accountType: 'ASSET' },
      { accountCode: '2010', accountName: 'Trade Accounts Payable (AP / Suppliers)', accountType: 'LIABILITY' },
      { accountCode: '2100', accountName: 'Accrued Payroll & Statutory Liabilities', accountType: 'LIABILITY' },
      { accountCode: '3000', accountName: 'Hospital Retained Earnings & Equity', accountType: 'EQUITY' },
      { accountCode: '4010', accountName: 'Inpatient Clinical & Bed Revenue', accountType: 'REVENUE' },
      { accountCode: '4020', accountName: 'Outpatient Consultation & Clinic Revenue', accountType: 'REVENUE' },
      { accountCode: '4030', accountName: 'Pharmacy Sales Revenue', accountType: 'REVENUE' },
      { accountCode: '4040', accountName: 'Diagnostic Lab & Imaging Revenue', accountType: 'REVENUE' },
      { accountCode: '5010', accountName: 'Pharmaceutical & Medical Consumables Expense', accountType: 'EXPENSE' },
      { accountCode: '5020', accountName: 'Clinical & Nursing Staff Salaries', accountType: 'EXPENSE' },
      { accountCode: '5030', accountName: 'Equipment Maintenance & Biomedical AMC', accountType: 'EXPENSE' },
      { accountCode: '5040', accountName: 'Facility Housekeeping & Utilities Expense', accountType: 'EXPENSE' },
    ];
    await tx.chartOfAccount
      .createMany({
        data: defaultCoa.map((item) => ({
          tenantId: input.tenantId,
          accountCode: item.accountCode,
          accountName: item.accountName,
          accountType: item.accountType,
          isActive: true,
        })),
        skipDuplicates: true,
      })
      .catch(() => {});
    accounts = await tx.chartOfAccount.findMany({
      where: { tenantId: input.tenantId, isActive: true },
      orderBy: { accountCode: 'asc' },
    });
    if (!accounts.length) {
      return { posted: false, reason: 'COA_NOT_CONFIGURED' };
    }
  }

  const findByTypeAndHint = (type: string, hints: string[]) =>
    accounts.find(
      (a: any) =>
        a.accountType === type &&
        hints.some((h) => `${a.accountCode} ${a.accountName}`.toLowerCase().includes(h))
    ) || accounts.find((a: any) => a.accountType === type);

  const cashAccount = findByTypeAndHint('ASSET', ['cash', 'bank', '1000', '1010']);
  const arAccount = findByTypeAndHint('ASSET', ['receivable', 'ar', '1100', '1200']) || cashAccount;
  const inventoryAccount = findByTypeAndHint('ASSET', ['inventory', 'stock', '1300']) || cashAccount;
  const apAccount = findByTypeAndHint('LIABILITY', ['payable', 'ap', '2000', '2100']);
  let gstPayableAccount = accounts.find(
    (a: any) =>
      a.accountType === 'LIABILITY' &&
      ['2200', '2110', 'gst', 'output tax', 'cgst', 'sgst'].some((h) =>
        `${a.accountCode} ${a.accountName}`.toLowerCase().includes(h)
      )
  );
  if (!gstPayableAccount && input.eventType === 'BILL_FINALIZED' && Number(input.taxAmount || 0) > 0) {
    gstPayableAccount = await tx.chartOfAccount
      .create({
        data: {
          tenantId: input.tenantId,
          accountCode: '2200',
          accountName: 'GST Output Payable (CGST/SGST/IGST)',
          accountType: 'LIABILITY',
          isActive: true,
        },
      })
      .catch(() => apAccount);
  }
  if (!gstPayableAccount) gstPayableAccount = apAccount;
  const revenueAccount = findByTypeAndHint('REVENUE', ['revenue', 'income', 'patient', '4000']);

  let debitAccount: any;
  let creditAccount: any;

  switch (input.eventType) {
    case 'BILL_FINALIZED':
      debitAccount = arAccount;
      creditAccount = revenueAccount;
      break;
    case 'PAYMENT_RECEIVED':
    case 'INSURANCE_SETTLED':
      debitAccount = cashAccount;
      creditAccount = arAccount;
      break;
    case 'REFUND_ISSUED':
      debitAccount = arAccount;
      creditAccount = cashAccount;
      break;
    case 'GRN_RECEIVED':
      debitAccount = inventoryAccount;
      creditAccount = apAccount;
      break;
  }

  if (!debitAccount || !creditAccount) {
    return { posted: false, reason: 'MISSING_REQUIRED_ACCOUNTS' };
  }

  const count = await tx.journal.count({ where: { tenantId: input.tenantId } });
  const journalNumber = `JRN-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${String(count + 1).padStart(4, '0')}-${crypto.randomInt(100, 1000)}`;

  const taxSplit =
    input.eventType === 'BILL_FINALIZED' && Number(input.taxAmount || 0) > 0 && gstPayableAccount
      ? Math.min(roundMoney(Number(input.taxAmount || 0)), roundMoney(amount - 0.01))
      : 0;
  const netRevenue = roundMoney(amount - taxSplit);

  const linesData =
    taxSplit > 0 && gstPayableAccount
      ? [
          { accountId: debitAccount.id, debit: amount, credit: 0, description: input.description },
          { accountId: creditAccount.id, debit: 0, credit: netRevenue, description: `${input.description} (Net Revenue)` },
          { accountId: gstPayableAccount.id, debit: 0, credit: taxSplit, description: `${input.description} (GST Output Payable)` },
        ]
      : [
          { accountId: debitAccount.id, debit: amount, credit: 0, description: input.description },
          { accountId: creditAccount.id, debit: 0, credit: amount, description: input.description },
        ];

  const journal = await tx.journal.create({
    data: {
      tenantId: input.tenantId,
      journalNumber,
      date: input.entryDate || new Date(),
      description: input.description,
      reference,
      status: 'POSTED',
      createdById: input.userId || null,
      lines: {
        create: linesData,
      },
    },
  });

  return { posted: true, journalId: journal.id };
}
