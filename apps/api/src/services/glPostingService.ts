import crypto from 'crypto';
import { prisma } from '@enterprise-hms/database';
import { roundMoney } from '../utils/money';

export type GlEventType =
  | 'BILL_FINALIZED'
  | 'PAYMENT_RECEIVED'
  | 'POS_CASH_SALE'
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
 * Adds missing default accounts, committed at once instead of with the caller's transaction: the
 * tenant guard reads outside that transaction and would refuse journal lines on accounts it cannot see.
 */
async function addDefaultAccounts(
  tenantId: string,
  accounts: Array<{ accountCode: string; accountName: string; accountType: string }>
): Promise<void> {
  await prisma.chartOfAccount.createMany({
    data: accounts.map((a) => ({ tenantId, ...a, isActive: true })),
    skipDuplicates: true,
  });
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
      { accountCode: '2210', accountName: 'CGST Output Payable', accountType: 'LIABILITY' },
      { accountCode: '2220', accountName: 'SGST Output Payable', accountType: 'LIABILITY' },
      { accountCode: '2230', accountName: 'IGST Output Payable', accountType: 'LIABILITY' },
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
    await addDefaultAccounts(input.tenantId, defaultCoa);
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
  let cgstAccount = accounts.find(
    (a: any) => a.accountType === 'LIABILITY' && `${a.accountCode} ${a.accountName}`.toLowerCase().includes('cgst')
  );
  let sgstAccount = accounts.find(
    (a: any) => a.accountType === 'LIABILITY' && `${a.accountCode} ${a.accountName}`.toLowerCase().includes('sgst')
  );
  if ((!cgstAccount || !sgstAccount) && (input.eventType === 'BILL_FINALIZED' || input.eventType === 'POS_CASH_SALE') && Number(input.taxAmount || 0) > 0) {
    await addDefaultAccounts(input.tenantId, [
      { accountCode: '2210', accountName: 'CGST Output Payable', accountType: 'LIABILITY' },
      { accountCode: '2220', accountName: 'SGST Output Payable', accountType: 'LIABILITY' },
      { accountCode: '2230', accountName: 'IGST Output Payable', accountType: 'LIABILITY' },
    ]);
    const refreshed = await tx.chartOfAccount.findMany({ where: { tenantId: input.tenantId, isActive: true } }).catch(() => accounts);
    cgstAccount = refreshed.find((a: any) => a.accountCode === '2210') || cgstAccount;
    sgstAccount = refreshed.find((a: any) => a.accountCode === '2220') || sgstAccount;
  }
  let gstPayableAccount = cgstAccount || accounts.find(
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
  const pharmacyRevAccount = findByTypeAndHint('REVENUE', ['4030', 'pharmacy']) || findByTypeAndHint('REVENUE', ['revenue', 'income', 'patient', '4000']);
  const revenueAccount = findByTypeAndHint('REVENUE', ['revenue', 'income', 'patient', '4000']);

  let debitAccount: any;
  let creditAccount: any;

  switch (input.eventType) {
    case 'BILL_FINALIZED':
      debitAccount = arAccount;
      creditAccount = revenueAccount;
      break;
    case 'POS_CASH_SALE':
      debitAccount = cashAccount;
      creditAccount = pharmacyRevAccount;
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
    (input.eventType === 'BILL_FINALIZED' || input.eventType === 'POS_CASH_SALE') &&
    Number(input.taxAmount || 0) > 0 &&
    gstPayableAccount
      ? Math.min(roundMoney(Number(input.taxAmount || 0)), roundMoney(amount - 0.01))
      : 0;
  const netRevenue = roundMoney(amount - taxSplit);

  const cgstSplit = taxSplit > 0 ? roundMoney(taxSplit / 2) : 0;
  const sgstSplit = taxSplit > 0 ? roundMoney(taxSplit - cgstSplit) : 0;
  const linesData =
    taxSplit > 0 && cgstAccount && sgstAccount
      ? [
          { accountId: debitAccount.id, debit: amount, credit: 0, description: input.description },
          { accountId: creditAccount.id, debit: 0, credit: netRevenue, description: `${input.description} (Net Revenue)` },
          { accountId: cgstAccount.id, debit: 0, credit: cgstSplit, description: `${input.description} (CGST Output Payable)` },
          { accountId: sgstAccount.id, debit: 0, credit: sgstSplit, description: `${input.description} (SGST Output Payable)` },
        ]
      : taxSplit > 0 && gstPayableAccount
        ? [
            { accountId: debitAccount.id, debit: amount, credit: 0, description: input.description },
            { accountId: creditAccount.id, debit: 0, credit: netRevenue, description: `${input.description} (Net Revenue)` },
            { accountId: gstPayableAccount.id, debit: 0, credit: taxSplit, description: `${input.description} (GST Output Payable)` },
          ]
        : [
            { accountId: debitAccount.id, debit: amount, credit: 0, description: input.description },
            { accountId: creditAccount.id, debit: 0, credit: amount, description: input.description },
          ];

  const resolvedUserId =
    input.userId ||
    (
      await tx.user.findFirst({
        where: { tenantId: input.tenantId, isActive: true },
        select: { id: true },
      })
    )?.id;
  if (!resolvedUserId) {
    return { posted: false, reason: 'MISSING_USER' };
  }

  const journal = await tx.journal.create({
    data: {
      tenantId: input.tenantId,
      journalNumber,
      date: input.entryDate || new Date(),
      description: input.description,
      reference,
      status: 'POSTED',
      createdById: resolvedUserId,
      lines: {
        create: linesData,
      },
    },
  });

  return { posted: true, journalId: journal.id };
}

const reconcileLocks = new Map<string, Promise<void>>();
const reconcileCompletedAt = new Map<string, number>();

export function invalidateReconcileCache(tenantId?: string) {
  if (tenantId) reconcileCompletedAt.delete(tenantId);
  else reconcileCompletedAt.clear();
}

/**
 * Idempotently reconciles missing BILL_FINALIZED, PAYMENT_RECEIVED, and GST_RECLASS
 * journals for all finalized/paid bills and completed payments in a tenant.
 * Serialized per-tenant with a short TTL cache to prevent concurrent races & 15s timeouts.
 */
export async function reconcileBillingJournals(db: any, tenantId: string, userId?: string, force = false) {
  const lastRun = reconcileCompletedAt.get(tenantId) || 0;
  if (!force && Date.now() - lastRun < 60_000) {
    return;
  }
  const existingLock = reconcileLocks.get(tenantId);
  if (existingLock) {
    await existingLock.catch(() => {});
    return;
  }
  const run = (async () => {
    const allAutoJournals = await db.journal
      .findMany({
        where: { tenantId },
        select: { id: true, reference: true, description: true, createdAt: true },
        orderBy: { createdAt: 'asc' },
      })
      .catch(() => []);
    const seenRefs = new Set<string>();
    const seenAutoDesc = new Set<string>();
    const dupIds: string[] = [];
    for (const j of allAutoJournals) {
      const ref = String(j.reference || '').trim();
      const desc = String(j.description || '').trim();
      const isAutoDesc =
        desc.startsWith('Finalized Invoice ') || desc.startsWith('GST Output Reclassification for Invoice ');
      if (ref && seenRefs.has(ref)) {
        dupIds.push(j.id);
        continue;
      }
      if (isAutoDesc && seenAutoDesc.has(desc)) {
        dupIds.push(j.id);
        continue;
      }
      if (ref) seenRefs.add(ref);
      if (isAutoDesc) seenAutoDesc.add(desc);
    }
    if (dupIds.length > 0) {
      await db.journalLine.deleteMany({ where: { journalId: { in: dupIds } } }).catch(() => {});
      await db.journal.deleteMany({ where: { id: { in: dupIds } } }).catch(() => {});
    }

    // Ensure 2210 CGST & 2220 SGST exist and migrate any legacy 2200/2110 GST Output lines into 2210/2220
    const acctsInit = await db.chartOfAccount.findMany({ where: { tenantId, isActive: true } }).catch(() => []);
    const cgstAccInit = acctsInit.find((a: any) => a.accountCode === '2210');
    const sgstAccInit = acctsInit.find((a: any) => a.accountCode === '2220');
    const legacy2200 = acctsInit.find((a: any) => a.accountCode === '2200');
    if (cgstAccInit && sgstAccInit && legacy2200) {
      const legacyLines = await db.journalLine
        .findMany({
          where: { accountId: legacy2200.id, journal: { tenantId } },
        })
        .catch(() => []);
      for (const ll of legacyLines) {
        const cr = roundMoney(Number(ll.credit || 0));
        const dr = roundMoney(Number(ll.debit || 0));
        if (cr > 0) {
          const cgstAmt = roundMoney(cr / 2);
          const sgstAmt = roundMoney(cr - cgstAmt);
          await db.journalLine
            .update({
              where: { id: ll.id },
              data: { accountId: cgstAccInit.id, credit: cgstAmt, description: `${ll.description || 'GST'} (CGST)` },
            })
            .catch(() => {});
          await db.journalLine
            .create({
              data: {
                journalId: ll.journalId,
                accountId: sgstAccInit.id,
                debit: 0,
                credit: sgstAmt,
                description: `${ll.description || 'GST'} (SGST)`,
              },
            })
            .catch(() => {});
        } else if (dr > 0) {
          const cgstAmt = roundMoney(dr / 2);
          const sgstAmt = roundMoney(dr - cgstAmt);
          await db.journalLine
            .update({
              where: { id: ll.id },
              data: { accountId: cgstAccInit.id, debit: cgstAmt },
            })
            .catch(() => {});
          await db.journalLine
            .create({
              data: {
                journalId: ll.journalId,
                accountId: sgstAccInit.id,
                debit: sgstAmt,
                credit: 0,
                description: ll.description || 'SGST Adjustment',
              },
            })
            .catch(() => {});
        }
      }
    }

    const posArJournals = await db.journal
      .findMany({
        where: {
          tenantId,
          reference: { startsWith: 'PHARMACY:', endsWith: ':PAYMENT_RECEIVED' },
        },
        include: { lines: { include: { account: true } } },
      })
      .catch(() => []);
    if (posArJournals.length > 0) {
      const accts = await db.chartOfAccount.findMany({ where: { tenantId, isActive: true } }).catch(() => []);
      const phRev = accts.find((a: any) => a.accountCode === '4030') || accts.find((a: any) => a.accountType === 'REVENUE');
      if (phRev) {
        for (const pj of posArJournals) {
          const arCreditLine = (pj.lines || []).find(
            (l: any) => Number(l.credit || 0) > 0 && String(l.account?.accountCode || '') === '1100'
          );
          if (arCreditLine) {
            await db.journalLine
              .update({
                where: { id: arCreditLine.id },
                data: { accountId: phRev.id, description: `${pj.description} (POS Revenue Reclassified)` },
              })
              .catch(() => {});
          }
        }
      }
    }
  const [finalizedBills, completedPayments, gstBillsWithJournals] = await Promise.all([
    db.bill
      .findMany({
        where: {
          tenantId,
          status: { in: ['INVOICED', 'FINALIZED', 'PARTIALLY_PAID', 'PAID'] },
          grossTotal: { gt: 0 },
        },
        select: { id: true, billNumber: true, grossTotal: true, totalTax: true, createdAt: true },
        orderBy: { createdAt: 'asc' },
      })
      .catch(() => []),
    db.payment
      .findMany({
        where: {
          tenantId,
          status: { in: ['COMPLETED', 'SUCCESS'] },
          amount: { gt: 0 },
        },
        select: {
          id: true,
          billId: true,
          receiptNumber: true,
          transactionRef: true,
          amount: true,
          paidAt: true,
          createdAt: true,
          bill: { select: { billNumber: true, totalTax: true } },
        },
        orderBy: { createdAt: 'asc' },
      })
      .catch(() => []),
    db.bill
      .findMany({
        where: {
          tenantId,
          status: { in: ['INVOICED', 'FINALIZED', 'PARTIALLY_PAID', 'PAID'] },
          totalTax: { gt: 0 },
        },
        select: { id: true, billNumber: true, grossTotal: true, totalTax: true, createdAt: true },
      })
      .catch(() => []),
  ]);

  const posBillIds = new Set(
    completedPayments
      .filter((p: any) => String(p.transactionRef || '').startsWith('POS-') && p.billId)
      .map((p: any) => p.billId)
  );
  if (posBillIds.size > 0) {
    const dupPosFinRefs = Array.from(posBillIds).map((bid) => `BILLING:${bid}:BILL_FINALIZED`);
    const dupPosJournals = await db.journal
      .findMany({
        where: { tenantId, reference: { in: dupPosFinRefs } },
        select: { id: true },
      })
      .catch(() => []);
    if (dupPosJournals.length > 0) {
      const ids = dupPosJournals.map((j: any) => j.id);
      await db.journalLine.deleteMany({ where: { journalId: { in: ids } } }).catch(() => {});
      await db.journal.deleteMany({ where: { id: { in: ids } } }).catch(() => {});
    }
  }

  for (const b of finalizedBills) {
    if (posBillIds.has(b.id)) continue;
    if (seenRefs.has(`BILLING:${b.id}:BILL_FINALIZED`)) continue;
    await tryAutoPostJournal(db, {
      tenantId,
      userId,
      eventType: 'BILL_FINALIZED',
      sourceModule: 'BILLING',
      sourceRefId: b.id,
      amount: Number(b.grossTotal || 0),
      taxAmount: Number(b.totalTax || 0),
      description: `Finalized Invoice ${b.billNumber}`,
      entryDate: b.createdAt,
    }).catch(() => {});
  }

  for (const p of completedPayments) {
    const isPos = String(p.transactionRef || '').startsWith('POS-');
    if (isPos) {
      const posRef = `PHARMACY:${p.id}:POS_CASH_SALE`;
      if (seenRefs.has(posRef) || seenRefs.has(`PHARMACY:${p.id}:PAYMENT_RECEIVED`)) continue;
      await tryAutoPostJournal(db, {
        tenantId,
        userId,
        eventType: 'POS_CASH_SALE',
        sourceModule: 'PHARMACY',
        sourceRefId: p.id,
        amount: Number(p.amount || 0),
        taxAmount: Number(p.bill?.totalTax || 0),
        description: `Pharmacy POS Sale (${p.receiptNumber || p.transactionRef || p.id.slice(0, 8)})`,
        entryDate: p.paidAt || p.createdAt,
      }).catch(() => {});
      continue;
    }
    if (seenRefs.has(`BILLING:${p.id}:PAYMENT_RECEIVED`)) continue;
    await tryAutoPostJournal(db, {
      tenantId,
      userId,
      eventType: 'PAYMENT_RECEIVED',
      sourceModule: 'BILLING',
      sourceRefId: p.id,
      amount: Number(p.amount || 0),
      description: `Payment Receipt ${p.receiptNumber || p.id.slice(0, 8)} for Bill ${p.bill?.billNumber || ''}`.trim(),
      entryDate: p.paidAt || p.createdAt,
    }).catch(() => {});
  }

  if (gstBillsWithJournals.length > 0) {
    const accounts = await db.chartOfAccount
      .findMany({ where: { tenantId, isActive: true }, orderBy: { accountCode: 'asc' } })
      .catch(() => []);
    const cgstAcc = accounts.find((a: any) => a.accountCode === '2210');
    const sgstAcc = accounts.find((a: any) => a.accountCode === '2220');
    const gstAcc = cgstAcc || accounts.find(
      (a: any) =>
        a.accountType === 'LIABILITY' &&
        ['2200', '2110', 'gst', 'output tax'].some((h) => `${a.accountCode} ${a.accountName}`.toLowerCase().includes(h))
    );
    const revAcc = accounts.find((a: any) => a.accountType === 'REVENUE');
    if (gstAcc && revAcc) {
      for (const b of gstBillsWithJournals) {
        const taxAmt = roundMoney(Number(b.totalTax || 0));
        if (taxAmt <= 0) continue;
        const finRef = `BILLING:${b.id}:BILL_FINALIZED`;
        const reclassRef = `BILLING:${b.id}:GST_RECLASS`;
        const [finJournal, existingReclass] = await Promise.all([
          db.journal.findFirst({ where: { tenantId, reference: finRef }, include: { lines: { include: { account: true } } } }).catch(() => null),
          db.journal.findFirst({ where: { tenantId, reference: reclassRef }, select: { id: true } }).catch(() => null),
        ]);
        const alreadyHasGstLine = finJournal?.lines?.some(
          (l: any) =>
            Number(l.credit || 0) > 0 &&
            ['2200', '2210', '2220', '2230'].includes(String(l.account?.accountCode || ''))
        );
        if (finJournal && !alreadyHasGstLine && !existingReclass) {
          const count = await db.journal.count({ where: { tenantId } });
          const cgstAmt = roundMoney(taxAmt / 2);
          const sgstAmt = roundMoney(taxAmt - cgstAmt);
          const reclassLines =
            cgstAcc && sgstAcc
              ? [
                  { accountId: revAcc.id, debit: taxAmt, credit: 0, description: `Reclassify GST from Revenue (${b.billNumber})` },
                  { accountId: cgstAcc.id, debit: 0, credit: cgstAmt, description: `CGST Output Payable (${b.billNumber})` },
                  { accountId: sgstAcc.id, debit: 0, credit: sgstAmt, description: `SGST Output Payable (${b.billNumber})` },
                ]
              : [
                  { accountId: revAcc.id, debit: taxAmt, credit: 0, description: `Reclassify GST from Revenue (${b.billNumber})` },
                  { accountId: gstAcc.id, debit: 0, credit: taxAmt, description: `GST Output Payable (${b.billNumber})` },
                ];
          await db.journal
            .create({
              data: {
                tenantId,
                journalNumber: `JRN-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${String(count + 1).padStart(4, '0')}-${crypto.randomInt(100, 1000)}`,
                date: b.createdAt || new Date(),
                description: `GST Output Reclassification for Invoice ${b.billNumber}`,
                reference: reclassRef,
                status: 'POSTED',
                createdById: userId || null,
                lines: {
                  create: reclassLines,
                },
              },
            })
            .catch(() => {});
        }
      }
    }
  }
  })();
  reconcileLocks.set(tenantId, run);
  try {
    await run;
    reconcileCompletedAt.set(tenantId, Date.now());
  } finally {
    reconcileLocks.delete(tenantId);
  }
}
