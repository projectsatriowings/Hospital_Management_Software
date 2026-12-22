import { Router } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { authenticateToken, requireModule, requirePermission } from '../middleware/auth';
import { AppError } from '../utils/errors';
import { roundMoney } from '../utils/money';

const router = Router();

router.use(authenticateToken);
router.use(requireModule('finance'));

function generateJournalNumber(): string {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomInt(1000, 10000);
  return `JRN-${dateStr}-${rand}`;
}

const DEFAULT_COA = [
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

const CreateAccountSchema = z.object({
  accountCode: z.string().optional(),
  accountName: z.string().min(1, 'Account name is required'),
  accountType: z.enum(['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE']),
  parentAccountId: z.string().optional(),
});

const JournalLineSchema = z
  .object({
    accountId: z.string().min(1, 'Account ID is required'),
    debit: z.number().min(0).default(0),
    credit: z.number().min(0).default(0),
    description: z.string().optional(),
    memo: z.string().optional(),
  })
  .refine((l) => l.debit > 0 || l.credit > 0, 'Each journal line must have a positive debit or credit');

const CreateJournalSchema = z.object({
  date: z.string().optional(),
  entryDate: z.string().optional(),
  reference: z.string().optional(),
  referenceNumber: z.string().optional(),
  description: z.string().min(1, 'Journal description is required'),
  lines: z
    .array(JournalLineSchema)
    .min(2, 'A double-entry journal requires at least two lines')
    .refine((lines) => {
      const totalDebit = roundMoney(lines.reduce((sum, l) => sum + l.debit, 0));
      const totalCredit = roundMoney(lines.reduce((sum, l) => sum + l.credit, 0));
      return totalDebit > 0 && Math.abs(totalDebit - totalCredit) < 0.01;
    }, 'Unbalanced journal: total debits must equal total credits'),
});

async function ensureDefaultCoa(db: any, tenantId: string) {
  await db.chartOfAccount.createMany({
    data: DEFAULT_COA.map((item) => ({
      tenantId,
      accountCode: item.accountCode,
      accountName: item.accountName,
      accountType: item.accountType,
      isActive: true,
    })),
    skipDuplicates: true,
  });
}

// =========================================================================
// 1. CHART OF ACCOUNTS (COA)
// =========================================================================

// GET /api/v1/finance/accounts
router.get('/accounts', requirePermission('finance.ledger.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    let accounts = await req.prismaTenant.chartOfAccount.findMany({
      where: { tenantId },
      include: { children: true, parent: true },
      orderBy: { accountCode: 'asc' },
    });

    if (accounts.length === 0 || !accounts.some((a: any) => a.accountCode === '2210')) {
      await ensureDefaultCoa(req.prismaTenant, tenantId);
      accounts = await req.prismaTenant.chartOfAccount.findMany({
        where: { tenantId },
        include: { children: true, parent: true },
        orderBy: { accountCode: 'asc' },
      });
    }
    const { reconcileBillingJournals } = await import('../services/glPostingService');
    void reconcileBillingJournals(req.prismaTenant, tenantId, req.user?.userId).catch(() => {});

    const lineSums = await req.prismaTenant.journalLine.groupBy({
      by: ['accountId'],
      where: { journal: { tenantId } },
      _sum: { debit: true, credit: true },
    });
    const sumByAccount = new Map<string, { debit: number; credit: number }>(
      lineSums.map((row: any) => [
        row.accountId,
        { debit: Number(row._sum?.debit || 0), credit: Number(row._sum?.credit || 0) },
      ])
    );

    const mapped = accounts.map((acc: any) => {
      const sums = sumByAccount.get(acc.id) || { debit: 0, credit: 0 };
      const debitSum = roundMoney(sums.debit);
      const creditSum = roundMoney(sums.credit);
      const isDebitNormal = acc.accountType === 'ASSET' || acc.accountType === 'EXPENSE';
      const currentBalance = roundMoney(isDebitNormal ? debitSum - creditSum : creditSum - debitSum);
      return {
        ...acc,
        currentBalance,
      };
    });

    res.json({ success: true, data: mapped });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/finance/accounts
router.post('/accounts', requirePermission('finance.journals.post'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const body = CreateAccountSchema.parse(req.body);

    const typePrefixMap: Record<string, string> = {
      ASSET: '1',
      LIABILITY: '2',
      EQUITY: '3',
      REVENUE: '4',
      EXPENSE: '5',
    };
    const accountCode =
      body.accountCode?.trim() ||
      `${typePrefixMap[body.accountType] || '9'}${crypto.randomInt(100, 1000)}`;

    const existing = await req.prismaTenant.chartOfAccount.findUnique({
      where: { tenantId_accountCode: { tenantId, accountCode } },
    });
    if (existing) {
      throw AppError.conflict(`Account code ${accountCode} already exists in Chart of Accounts`);
    }

    if (body.parentAccountId) {
      const parent = await req.prismaTenant.chartOfAccount.findFirst({
        where: { id: body.parentAccountId, tenantId },
        select: { id: true },
      });
      if (!parent) throw AppError.notFound('Parent account not found in your organization');
    }

    const account = await req.prismaTenant.chartOfAccount.create({
      data: {
        tenantId,
        accountCode,
        accountName: body.accountName,
        accountType: body.accountType,
        parentAccountId: body.parentAccountId,
        isActive: true,
      },
    });

    res.status(201).json({
      success: true,
      message: `Account ${account.accountCode} - ${account.accountName} added to Chart of Accounts`,
      data: account,
    });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 2. DOUBLE-ENTRY JOURNALS & GENERAL LEDGER
// =========================================================================

// GET /api/v1/finance/journals
router.get('/journals', requirePermission('finance.ledger.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { reconcileBillingJournals } = await import('../services/glPostingService');
    void reconcileBillingJournals(req.prismaTenant, tenantId, req.user?.userId).catch(() => {});
    const journals = await req.prismaTenant.journal.findMany({
      where: { tenantId },
      include: {
        createdBy: { select: { id: true, firstName: true, lastName: true } },
        lines: { include: { account: true } },
      },
      orderBy: { date: 'desc' },
      take: 100,
    });

    const mapped = journals.map((j: any) => {
      const rawRef = String(j.reference || '').trim();
      const hasUuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(rawRef);
      let displayRef = rawRef || j.journalNumber;
      if (hasUuid) {
        const parts = rawRef.split(':');
        if (parts.length >= 3) {
          displayRef = `${parts[0]} · ${parts[2].replace(/_/g, ' ')}`;
        } else {
          displayRef = j.journalNumber;
        }
      }
      return {
        ...j,
        referenceNumber: displayRef,
        entryDate: j.date,
      };
    });

    res.json({ success: true, data: mapped });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/finance/journals
router.post('/journals', requirePermission('finance.journals.post'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const body = CreateJournalSchema.parse(req.body);

    const journalNumber = generateJournalNumber();
    const rawDate = body.date || body.entryDate;
    const dateObj = rawDate ? new Date(rawDate) : new Date();
    if (Number.isNaN(dateObj.getTime())) {
      throw AppError.badRequest('Invalid journal date');
    }

    const accountIds = Array.from(new Set(body.lines.map((l) => l.accountId)));
    const validAccounts = await req.prismaTenant.chartOfAccount.findMany({
      where: { tenantId, id: { in: accountIds }, isActive: true },
      select: { id: true },
    });
    if (validAccounts.length !== accountIds.length) {
      throw AppError.forbidden(
        'One or more GL accounts do not exist or do not belong to your organization',
        'CROSS_TENANT_REFERENCE'
      );
    }

    const totalDebit = roundMoney(body.lines.reduce((s, l) => s + roundMoney(l.debit), 0));
    const totalCredit = roundMoney(body.lines.reduce((s, l) => s + roundMoney(l.credit), 0));

    const journal = await req.prismaTenant.$transaction(async (tx: any) => {
      return tx.journal.create({
        data: {
          tenantId,
          journalNumber,
          date: dateObj,
          reference: body.reference || body.referenceNumber,
          description: body.description,
          status: 'POSTED',
          createdById: userId,
          lines: {
            create: body.lines.map((l) => ({
              accountId: l.accountId,
              debit: roundMoney(l.debit),
              credit: roundMoney(l.credit),
              description: l.description || l.memo,
            })),
          },
        },
        include: {
          lines: { include: { account: true } },
        },
      });
    });

    res.status(201).json({
      success: true,
      message: `Double-entry journal ${journalNumber} posted (Debit: ₹${totalDebit.toFixed(2)}, Credit: ₹${totalCredit.toFixed(2)})`,
      data: {
        ...journal,
        referenceNumber: journal.reference || journal.journalNumber,
        entryDate: journal.date,
      },
    });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 3. TRIAL BALANCE & FINANCIAL STATEMENTS
// =========================================================================

// GET /api/v1/finance/trial-balance
router.get('/trial-balance', requirePermission('finance.ledger.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;

    let accounts = await req.prismaTenant.chartOfAccount.findMany({
      where: { tenantId, isActive: true },
      orderBy: { accountCode: 'asc' },
    });

    if (accounts.length === 0) {
      await ensureDefaultCoa(req.prismaTenant, tenantId);
      accounts = await req.prismaTenant.chartOfAccount.findMany({
        where: { tenantId, isActive: true },
        orderBy: { accountCode: 'asc' },
      });
    }

    const lineSums = await req.prismaTenant.journalLine.groupBy({
      by: ['accountId'],
      where: { journal: { tenantId } },
      _sum: { debit: true, credit: true },
    });
    const sumByAccount = new Map<string, { debit: number; credit: number }>(
      lineSums.map((row: any) => [
        row.accountId,
        { debit: Number(row._sum?.debit || 0), credit: Number(row._sum?.credit || 0) },
      ])
    );

    let grandTotalDebit = 0;
    let grandTotalCredit = 0;

    const rows = accounts.map((acc: any) => {
      const sums = sumByAccount.get(acc.id) || { debit: 0, credit: 0 };
      const debitSum = roundMoney(sums.debit);
      const creditSum = roundMoney(sums.credit);

      grandTotalDebit = roundMoney(grandTotalDebit + debitSum);
      grandTotalCredit = roundMoney(grandTotalCredit + creditSum);

      const isDebitNormal = acc.accountType === 'ASSET' || acc.accountType === 'EXPENSE';
      const netBalance = roundMoney(isDebitNormal ? debitSum - creditSum : creditSum - debitSum);

      return {
        accountId: acc.id,
        accountCode: acc.accountCode,
        accountName: acc.accountName,
        accountType: acc.accountType,
        debit: debitSum,
        credit: creditSum,
        totalDebit: debitSum,
        totalCredit: creditSum,
        netBalance,
      };
    });

    const isBalanced = Math.abs(grandTotalDebit - grandTotalCredit) < 0.01;

    res.json({
      success: true,
      data: {
        isBalanced,
        grandTotalDebit,
        grandTotalCredit,
        totalDebits: grandTotalDebit,
        totalCredits: grandTotalCredit,
        difference: roundMoney(Math.abs(grandTotalDebit - grandTotalCredit)),
        accounts: rows,
      },
    });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 4. AP / AR AGING SUMMARY & FINANCIAL RECONCILIATION
// =========================================================================

function bucketByAge(items: Array<{ amount: number; date: Date }>) {
  const nowMs = Date.now();
  const buckets = { total: 0, current: 0, days30to60: 0, days61to90: 0, over90: 0 };

  for (const item of items) {
    const amt = roundMoney(item.amount);
    if (amt <= 0) continue;
    const days = Math.floor((nowMs - new Date(item.date).getTime()) / (1000 * 60 * 60 * 24));
    buckets.total = roundMoney(buckets.total + amt);
    if (days <= 30) buckets.current = roundMoney(buckets.current + amt);
    else if (days <= 60) buckets.days30to60 = roundMoney(buckets.days30to60 + amt);
    else if (days <= 90) buckets.days61to90 = roundMoney(buckets.days61to90 + amt);
    else buckets.over90 = roundMoney(buckets.over90 + amt);
  }
  return buckets;
}

// GET /api/v1/finance/ap-ar-summary or /api/v1/finance/aging-summary
router.get(['/ap-ar-summary', '/aging-summary'], requirePermission('finance.ledger.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;

    const pendingBills = await req.prismaTenant.bill.findMany({
      where: {
        tenantId,
        status: { in: ['INVOICED', 'FINALIZED', 'PARTIALLY_PAID'] },
      },
      select: { grossTotal: true, paidAmount: true, outstandingAmount: true, billDate: true },
    });

    const arItems = pendingBills
      .map((b: any) => ({
        amount: Math.max(0, roundMoney((b.grossTotal || 0) - (b.paidAmount || 0))),
        date: b.billDate,
      }))
      .filter((x: any) => x.amount > 0);
    const arBuckets = bucketByAge(arItems);

    const grns = await req.prismaTenant.goodsReceipt.findMany({
      where: { tenantId },
      select: { totalAmount: true, invoiceDate: true },
    });
    const apBuckets = bucketByAge(
      grns.map((g: any) => ({ amount: g.totalAmount || 0, date: g.invoiceDate }))
    );

    res.json({
      success: true,
      data: {
        accountsReceivable: {
          total: arBuckets.total,
          invoiceCount: arItems.length,
        },
        accountsPayable: {
          total: apBuckets.total,
          receiptCount: grns.length,
        },
        ar: arBuckets,
        ap: apBuckets,
        totalOutstandingAR: arBuckets.total,
        totalOutstandingAP: apBuckets.total,
        netWorkingCapital: roundMoney(arBuckets.total - apBuckets.total),
      },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/finance/reconciliation (Billing, Payments, Refunds, Claims & GL Reconciliation)
router.get('/reconciliation', requirePermission('finance.ledger.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { from, to } = req.query;

    const dateFilter: any = {};
    if (from) dateFilter.gte = new Date(String(from));
    if (to) dateFilter.lte = new Date(String(to));
    const hasDate = Object.keys(dateFilter).length > 0;

    const [bills, payments, refunds, settlements, journalLines] = await Promise.all([
      req.prismaTenant.bill.findMany({
        where: {
          tenantId,
          status: { in: ['INVOICED', 'FINALIZED', 'PARTIALLY_PAID', 'PAID'] },
          ...(hasDate ? { billDate: dateFilter } : {}),
        },
        select: { grossTotal: true, paidAmount: true, outstandingAmount: true, status: true, billType: true },
      }),
      req.prismaTenant.payment.findMany({
        where: {
          tenantId,
          status: { in: ['SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED'] },
          ...(hasDate ? { paymentDate: dateFilter } : {}),
        },
        select: { amount: true, paymentMethod: true, paymentType: true },
      }),
      req.prismaTenant.refund.findMany({
        where: {
          tenantId,
          status: 'COMPLETED',
          ...(hasDate ? { createdAt: dateFilter } : {}),
        },
        select: { amount: true, refundMethod: true },
      }),
      req.prismaTenant.claimSettlement.findMany({
        where: {
          claim: { tenantId },
          ...(hasDate ? { settlementDate: dateFilter } : {}),
        },
        select: { amount: true },
      }),
      req.prismaTenant.journalLine.findMany({
        where: {
          journal: {
            tenantId,
            status: 'POSTED',
            ...(hasDate ? { date: dateFilter } : {}),
          },
        },
        select: { debit: true, credit: true },
      }),
    ]);

    const grossBilled = roundMoney(bills.reduce((s: number, b: any) => s + (b.grossTotal || 0), 0));
    const billPaidRecorded = roundMoney(bills.reduce((s: number, b: any) => s + (b.paidAmount || 0), 0));
    const recordedOutstanding = roundMoney(
      bills.reduce((s: number, b: any) => s + Math.max(0, (b.grossTotal || 0) - (b.paidAmount || 0)), 0)
    );

    const byMethod: Record<string, number> = {};
    let totalCollected = 0;
    let advancesCollected = 0;
    let advancesApplied = 0;
    for (const p of payments) {
      const amt = roundMoney(p.amount || 0);
      if (p.paymentType === 'ADVANCE') {
        advancesCollected = roundMoney(advancesCollected + amt);
      } else if (p.paymentType === 'ADVANCE_APPLICATION') {
        advancesApplied = roundMoney(advancesApplied + amt);
      } else {
        totalCollected = roundMoney(totalCollected + amt);
        byMethod[p.paymentMethod] = roundMoney((byMethod[p.paymentMethod] || 0) + amt);
      }
    }

    const totalRefunded = roundMoney(refunds.reduce((s: number, r: any) => s + (r.amount || 0), 0));
    const netCollections = roundMoney(totalCollected - totalRefunded);
    const insuranceSettled = roundMoney(settlements.reduce((s: number, c: any) => s + (c.amount || 0), 0));

    const glDebits = roundMoney(journalLines.reduce((s: number, l: any) => s + (l.debit || 0), 0));
    const glCredits = roundMoney(journalLines.reduce((s: number, l: any) => s + (l.credit || 0), 0));

    res.json({
      success: true,
      data: {
        billing: {
          invoiceCount: bills.length,
          grossBilled,
          billPaidRecorded,
          recordedOutstanding,
        },
        collections: {
          totalCollected,
          totalRefunded,
          netCollections,
          advancesCollected,
          advancesApplied,
          unappliedAdvances: Math.max(0, roundMoney(advancesCollected - advancesApplied)),
          insuranceSettled,
          byMethod,
        },
        generalLedger: {
          totalDebits: glDebits,
          totalCredits: glCredits,
          isBalanced: Math.abs(glDebits - glCredits) < 0.01,
        },
        variance: {
          billVsReceiptDelta: roundMoney(billPaidRecorded - (netCollections + insuranceSettled)),
        },
      },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/finance/reports/summary (Comprehensive Financial Reports: Revenue, Collections, Ageing, Branch & Cashier)
router.get('/reports/summary', requirePermission('finance.ledger.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { from, to, branchId, category } = req.query;

    const dateFilter: any = {};
    if (from && from !== 'undefined') dateFilter.gte = new Date(String(from));
    if (to && to !== 'undefined') dateFilter.lte = new Date(String(to));
    const hasDate = Object.keys(dateFilter).length > 0;
    const validBranchId = branchId && branchId !== 'undefined' ? String(branchId) : undefined;
    const validCategory = category && category !== 'undefined' ? String(category) : undefined;

    const [bills, payments, pendingOnlinePayments, refunds, claims] = await Promise.all([
      req.prismaTenant.bill.findMany({
        where: {
          tenantId,
          status: { in: ['INVOICED', 'FINALIZED', 'PARTIALLY_PAID', 'PAID'] },
          ...(hasDate ? { billDate: dateFilter } : {}),
          ...(validBranchId ? { branchId: validBranchId } : {}),
          ...(validCategory ? { billType: validCategory } : {}),
        },
        include: {
          branch: { select: { id: true, name: true } },
          items: { select: { sourceModule: true, lineTotal: true } },
        },
      }),
      req.prismaTenant.payment.findMany({
        where: {
          tenantId,
          status: { in: ['SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED'] },
          ...(hasDate ? { paymentDate: dateFilter } : {}),
          ...(validBranchId ? { bill: { branchId: validBranchId } } : {}),
        },
        include: {
          receivedBy: { select: { id: true, firstName: true, lastName: true } },
          bill: { select: { branchId: true } },
        },
      }),
      req.prismaTenant.payment.findMany({
        where: {
          tenantId,
          status: 'PENDING',
          paymentMethod: 'ONLINE',
        },
        select: { id: true, receiptNumber: true, amount: true, paymentDate: true, billId: true, patientId: true },
        orderBy: { paymentDate: 'desc' },
      }),
      req.prismaTenant.refund.findMany({
        where: {
          tenantId,
          status: 'COMPLETED',
          ...(hasDate ? { createdAt: dateFilter } : {}),
        },
        select: { amount: true, refundMethod: true },
      }),
      req.prismaTenant.claim.findMany({
        where: {
          tenantId,
          ...(hasDate ? { submissionDate: dateFilter } : {}),
        },
        select: { status: true, claimedAmount: true, approvedAmount: true },
      }),
    ]);

    const billedRevenue = roundMoney(bills.reduce((s: number, b: any) => s + (b.grossTotal || 0), 0));
    const totalDiscounts = roundMoney(bills.reduce((s: number, b: any) => s + (b.totalDiscount || 0), 0));
    const outstandingBalance = roundMoney(
      bills.reduce((s: number, b: any) => s + Math.max(0, (b.grossTotal || 0) - (b.paidAmount || 0)), 0)
    );

    const byBillType: Record<string, { billed: number; collected: number; outstanding: number }> = {};
    const byServiceCategory: Record<string, number> = {};
    const byBranch: Record<string, { branchName: string; billed: number; outstanding: number }> = {};
    const ageing = { current_0_30: 0, days_31_60: 0, days_61_90: 0, over_90: 0 };
    const nowMs = Date.now();

    for (const b of bills) {
      const gross = roundMoney(b.grossTotal || 0);
      const paid = roundMoney(b.paidAmount || 0);
      const out = Math.max(0, roundMoney(gross - paid));
      const bType = b.billType || 'OPD';

      if (!byBillType[bType]) byBillType[bType] = { billed: 0, collected: 0, outstanding: 0 };
      byBillType[bType].billed = roundMoney(byBillType[bType].billed + gross);
      byBillType[bType].collected = roundMoney(byBillType[bType].collected + paid);
      byBillType[bType].outstanding = roundMoney(byBillType[bType].outstanding + out);

      const bId = b.branchId;
      if (!byBranch[bId]) byBranch[bId] = { branchName: b.branch?.name || bId, billed: 0, outstanding: 0 };
      byBranch[bId].billed = roundMoney(byBranch[bId].billed + gross);
      byBranch[bId].outstanding = roundMoney(byBranch[bId].outstanding + out);

      for (const item of b.items || []) {
        const mod = item.sourceModule || bType;
        byServiceCategory[mod] = roundMoney((byServiceCategory[mod] || 0) + (item.lineTotal || 0));
      }

      if (out > 0) {
        const ageDays = Math.floor((nowMs - new Date(b.billDate).getTime()) / 86400000);
        if (ageDays <= 30) ageing.current_0_30 = roundMoney(ageing.current_0_30 + out);
        else if (ageDays <= 60) ageing.days_31_60 = roundMoney(ageing.days_31_60 + out);
        else if (ageDays <= 90) ageing.days_61_90 = roundMoney(ageing.days_61_90 + out);
        else ageing.over_90 = roundMoney(ageing.over_90 + out);
      }
    }

    let collectedRevenue = 0;
    let advancesCollected = 0;
    const byPaymentMethod: Record<string, number> = {};
    const byCashier: Record<string, { cashierName: string; collected: number; receiptCount: number }> = {};

    for (const p of payments) {
      const amt = roundMoney(p.amount || 0);
      if (p.paymentType === 'ADVANCE') {
        advancesCollected = roundMoney(advancesCollected + amt);
      } else if (p.paymentType === 'ADVANCE_APPLICATION') {
        // Already counted at deposit time
      } else {
        collectedRevenue = roundMoney(collectedRevenue + amt);
        byPaymentMethod[p.paymentMethod] = roundMoney((byPaymentMethod[p.paymentMethod] || 0) + amt);
        const cId = p.receivedById;
        const cName = p.receivedBy ? `${p.receivedBy.firstName} ${p.receivedBy.lastName}` : cId;
        if (!byCashier[cId]) byCashier[cId] = { cashierName: cName, collected: 0, receiptCount: 0 };
        byCashier[cId].collected = roundMoney(byCashier[cId].collected + amt);
        byCashier[cId].receiptCount += 1;
      }
    }

    const totalRefunds = roundMoney(refunds.reduce((s: number, r: any) => s + (r.amount || 0), 0));
    const netCollectedRevenue = roundMoney(collectedRevenue - totalRefunds);

    const insuranceSummary = {
      totalClaims: claims.length,
      totalClaimed: roundMoney(claims.reduce((s: number, c: any) => s + (c.claimedAmount || 0), 0)),
      totalApproved: roundMoney(claims.reduce((s: number, c: any) => s + (c.approvedAmount || 0), 0)),
      pendingReceivables: roundMoney(
        claims
          .filter((c: any) => ['SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'PARTIALLY_APPROVED'].includes(c.status))
          .reduce((s: number, c: any) => s + (c.approvedAmount ?? c.claimedAmount ?? 0), 0)
      ),
    };

    res.json({
      success: true,
      data: {
        totals: {
          billedRevenue,
          collectedRevenue,
          netCollectedRevenue,
          outstandingBalance,
          totalRefunds,
          totalDiscounts,
          advancesCollected,
          insuranceReceivables: insuranceSummary.pendingReceivables,
        },
        byBillType,
        byServiceCategory,
        byPaymentMethod,
        byBranch: Object.values(byBranch),
        byCashier: Object.values(byCashier),
        ageing,
        insuranceSummary,
        pendingOnlinePayments,
      },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/finance/ar-reconciliation (Diagnostic table naming every journal causing AR/Cash variance)
router.get('/ar-reconciliation', requirePermission('finance.ledger.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const [bills, arLines, cashLines] = await Promise.all([
      req.prismaTenant.bill.findMany({
        where: { tenantId, status: { in: ['INVOICED', 'FINALIZED', 'PARTIALLY_PAID', 'PAID'] } },
        select: { id: true, billNumber: true, billType: true, status: true, grossTotal: true, paidAmount: true },
      }),
      req.prismaTenant.journalLine.findMany({
        where: {
          journal: { tenantId },
          account: { accountCode: '1100' },
        },
        include: {
          journal: { select: { id: true, journalNumber: true, date: true, reference: true, description: true } },
        },
      }),
      req.prismaTenant.journalLine.findMany({
        where: {
          journal: { tenantId },
          account: { accountCode: { in: ['1000', '1010'] } },
        },
        include: {
          account: { select: { accountCode: true, accountName: true } },
          journal: { select: { id: true, journalNumber: true, date: true, reference: true, description: true } },
        },
      }),
    ]);

    const finalizedUnpaidSum = roundMoney(
      bills.reduce((s: number, b: any) => s + Math.max(0, roundMoney((b.grossTotal || 0) - (b.paidAmount || 0))), 0)
    );
    const gl1100Net = roundMoney(
      arLines.reduce((s: number, l: any) => s + Number(l.debit || 0) - Number(l.credit || 0), 0)
    );
    const billIdSet = new Set(bills.map((b: any) => b.id));
    const arDiscrepancyJournals = arLines
      .filter((l: any) => {
        const ref = String(l.journal?.reference || '');
        const parts = ref.split(':');
        const isPos = ref.startsWith('PHARMACY:') || String(l.journal?.description || '').includes('POS');
        const refBillMatched = parts[0] === 'BILLING' && billIdSet.has(parts[1]);
        return isPos || !refBillMatched;
      })
      .map((l: any) => ({
        journalNumber: l.journal?.journalNumber,
        date: l.journal?.date,
        reference: l.journal?.reference,
        description: l.journal?.description,
        debit: Number(l.debit || 0),
        credit: Number(l.credit || 0),
        netImpactOn1100: roundMoney(Number(l.debit || 0) - Number(l.credit || 0)),
      }));

    const cashGlNet = roundMoney(
      cashLines.reduce((s: number, l: any) => s + Number(l.debit || 0) - Number(l.credit || 0), 0)
    );

    res.json({
      success: true,
      data: {
        finalizedUnpaidSum,
        gl1100Net,
        arGap: roundMoney(gl1100Net - finalizedUnpaidSum),
        cashGlNet,
        arDiscrepancyJournals,
      },
    });
  } catch (error) {
    next(error);
  }
});

export default router;
