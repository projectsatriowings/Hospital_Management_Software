import { Router } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { authenticateToken, requireModule, requirePermission, requireAnyPermission } from '../middleware/auth';
import { AppError } from '../utils/errors';
import { assertTenantOwnership } from '../utils/tenantOwnership';
import { roundMoney } from '../utils/money';
import { tryAutoPostJournal } from '../services/glPostingService';
import { invalidateAnalyticsCache } from '../services/analyticsService';
import { parsePagination, buildPaginationMeta } from '../utils/pagination';

const router = Router();

// Authentication and Module Enforcement
router.use(authenticateToken);
router.use(requireModule('insurance'));
router.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.on('finish', () => {
      if (res.statusCode < 400 && req.tenantId) {
        invalidateAnalyticsCache(req.tenantId);
      }
    });
  }
  next();
});

// Validation Schemas
const CreateProviderSchema = z.object({
  name: z.string().min(2),
  code: z.string().min(2),
  payerId: z.string().optional(),
  contact: z.string().optional(),
  contactPerson: z.string().optional(),
  email: z.string().email().optional(),
  phone: z.string().optional(),
  address: z.string().optional(),
});

const CreateTpaSchema = z.object({
  name: z.string().min(2),
  code: z.string().min(2),
  contact: z.string().optional(),
  contactPerson: z.string().optional(),
  email: z.string().email().optional(),
  phone: z.string().optional(),
  address: z.string().optional(),
});

const AddPatientInsuranceSchema = z.object({
  patientId: z.string().optional(),
  providerId: z.string().min(1),
  tpaId: z.string().optional(),
  policyNumber: z.string().min(3),
  memberId: z.string().optional(),
  sumInsured: z.number().optional(),
  tpaName: z.string().optional(),
  validFrom: z.string().or(z.date()),
  validTo: z.string().or(z.date()),
});

const CreateClaimSchema = z.object({
  billId: z.string().min(1),
  providerId: z.string().min(1),
  tpaId: z.string().optional(),
  claimedAmount: z.number().positive().optional(),
  claimAmount: z.number().positive().optional(),
  remarks: z.string().optional(),
  patientId: z.string().optional(),
  policyNumber: z.string().optional(),
  preAuthNumber: z.string().optional(),
  diagnosisNotes: z.string().optional(),
});

const SettleClaimSchema = z.object({
  approvedAmount: z.number().nonnegative().optional(),
  settledAmount: z.number().nonnegative().optional(),
  deductionAmount: z.number().nonnegative().optional(),
  coPayAmount: z.number().nonnegative().optional(),
  transactionRef: z.string().optional(),
  paymentReference: z.string().optional(),
  settlementDate: z.string().optional(),
  remarks: z.string().optional(),
  notes: z.string().optional(),
});

function generateClaimNumber(): string {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomInt(1000, 10000);
  return `CLM-${dateStr}-${rand}`;
}

export function computeClaimBalances(claim: any) {
  const alreadySettled = roundMoney(
    (claim.settlements || []).reduce((acc: number, s: any) => acc + Number(s.amount || 0), 0)
  );
  const maxCap = roundMoney(
    claim.approvedAmount && claim.approvedAmount > 0 ? claim.approvedAmount : claim.claimedAmount || 0
  );
  const remainingCap = Math.max(0, roundMoney(maxCap - alreadySettled));
  const billGross = roundMoney(claim.bill?.grossTotal || 0);
  const billPaid = roundMoney(claim.bill?.paidAmount || 0);
  const billOutstanding = claim.bill
    ? Math.max(0, roundMoney(billGross - billPaid))
    : remainingCap;
  const settleableBalance = roundMoney(Math.min(remainingCap, billOutstanding));
  const isSettledEffectively =
    claim.status === 'SETTLED' ||
    (claim.status === 'PARTIALLY_SETTLED' && settleableBalance <= 0.009);
  const effectiveStatus = isSettledEffectively ? 'SETTLED' : claim.status;

  return {
    alreadySettled,
    settledAmountTotal: alreadySettled,
    maxCap,
    remainingCap,
    billOutstanding,
    settleableBalance,
    effectiveStatus,
  };
}

function decorateClaim(claim: any) {
  const balances = computeClaimBalances(claim);
  return {
    ...claim,
    status: balances.effectiveStatus,
    rawStatus: claim.status,
    ...balances,
  };
}

// =========================================================================
// 1. PROVIDERS & TPAS
// =========================================================================

// GET /api/v1/insurance/providers
router.get('/providers', requirePermission('insurance.providers.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const providers = await req.prismaTenant.insuranceProvider.findMany({
      where: { tenantId, isActive: true },
      orderBy: { name: 'asc' },
    });
    res.json({ success: true, data: providers });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/insurance/providers
router.post('/providers', requirePermission('insurance.providers.create'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const body = CreateProviderSchema.parse(req.body);
    const contactInfo = body.contact || body.contactPerson || body.phone;

    const existing = await req.prismaTenant.insuranceProvider.findFirst({
      where: { tenantId, code: body.code },
    });

    const provider = existing
      ? await req.prismaTenant.insuranceProvider.update({
          where: { id: existing.id },
          data: {
            name: body.name,
            contact: contactInfo,
            email: body.email,
            address: body.address,
          },
        })
      : await req.prismaTenant.insuranceProvider.create({
          data: {
            tenantId,
            name: body.name,
            code: body.code,
            contact: contactInfo,
            email: body.email,
            address: body.address,
          },
        });

    res.status(201).json({ success: true, data: provider });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/insurance/tpas
router.get('/tpas', requirePermission('insurance.providers.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const tpas = await req.prismaTenant.tpa.findMany({
      where: { tenantId, isActive: true },
      orderBy: { name: 'asc' },
    });
    res.json({ success: true, data: tpas });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/insurance/tpas
router.post('/tpas', requirePermission('insurance.providers.create'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const body = CreateTpaSchema.parse(req.body);
    const contactInfo = body.contact || body.contactPerson || body.phone;

    const existing = await req.prismaTenant.tpa.findFirst({
      where: { tenantId, code: body.code },
    });

    const tpa = existing
      ? await req.prismaTenant.tpa.update({
          where: { id: existing.id },
          data: {
            name: body.name,
            contact: contactInfo,
            email: body.email,
            address: body.address,
          },
        })
      : await req.prismaTenant.tpa.create({
          data: {
            tenantId,
            name: body.name,
            code: body.code,
            contact: contactInfo,
            email: body.email,
            address: body.address,
          },
        });

    res.status(201).json({ success: true, data: tpa });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 2. PATIENT INSURANCE POLICIES
// =========================================================================

// POST /api/v1/insurance/policies
router.post('/policies', requirePermission('insurance.policies.create'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const body = AddPatientInsuranceSchema.parse(req.body);
    const patientId = body.patientId || req.body.patientId;
    if (!patientId) {
      throw AppError.badRequest('patientId is required');
    }

    await assertTenantOwnership(tenantId, { patientId });

    const provider = await req.prismaTenant.insuranceProvider.findFirst({
      where: { id: body.providerId, tenantId },
    });
    if (!provider) throw AppError.notFound('Insurance provider not found in your organization');

    if (body.tpaId) {
      const tpa = await req.prismaTenant.tpa.findFirst({
        where: { id: body.tpaId, tenantId },
      });
      if (!tpa) throw AppError.notFound('TPA not found in your organization');
    }

    let tpaId = body.tpaId;
    if (!tpaId && body.tpaName) {
      const tpaCode = `TPA-${Date.now().toString().slice(-6)}`;
      const newTpa = await req.prismaTenant.tpa.create({
        data: {
          tenantId,
          name: body.tpaName,
          code: tpaCode,
        },
      });
      tpaId = newTpa.id;
    }

    const policy = await req.prismaTenant.patientInsurance.create({
      data: {
        patientId,
        providerId: body.providerId,
        tpaId,
        policyNumber: body.policyNumber,
        memberId: body.memberId || body.policyNumber,
        validFrom: new Date(body.validFrom),
        validTo: new Date(body.validTo),
        isActive: true,
      },
      include: { provider: true, tpa: true },
    });

    res.status(201).json({
      success: true,
      message: 'Policy registered successfully',
      data: policy,
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/insurance/patients/:patientId/policies
router.get('/patients/:patientId/policies', requirePermission('insurance.policies.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    await assertTenantOwnership(tenantId, { patientId: req.params.patientId });

    const policies = await req.prismaTenant.patientInsurance.findMany({
      where: { patientId: req.params.patientId, isActive: true, patient: { tenantId } },
      include: { provider: true, tpa: true },
      orderBy: { createdAt: 'desc' },
    });

    res.json({ success: true, data: policies });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/insurance/patients/:patientId/policies
router.post('/patients/:patientId/policies', requirePermission('insurance.policies.create'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const body = AddPatientInsuranceSchema.parse(req.body);
    await assertTenantOwnership(tenantId, { patientId: req.params.patientId });

    const provider = await req.prismaTenant.insuranceProvider.findFirst({
      where: { id: body.providerId, tenantId },
    });
    if (!provider) throw AppError.notFound('Insurance provider not found in your organization');

    const policy = await req.prismaTenant.patientInsurance.create({
      data: {
        patientId: req.params.patientId,
        providerId: body.providerId,
        tpaId: body.tpaId,
        policyNumber: body.policyNumber,
        memberId: body.memberId || body.policyNumber,
        validFrom: new Date(body.validFrom),
        validTo: new Date(body.validTo),
        isActive: true,
      },
      include: { provider: true, tpa: true },
    });

    res.status(201).json({ success: true, message: 'Policy registered', data: policy });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 3. PRE-AUTHORIZATION
// =========================================================================

// POST /api/v1/insurance/pre-auth
router.post('/pre-auth', requirePermission('insurance.claims.create'), async (req, res, next) => {
  try {
    const {
      patientId,
      providerId,
      policyId,
      requestedAmount,
      estimatedAmount,
      approvedAmount,
      status = 'APPROVED',
      preAuthNumber,
      treatmentDetails,
      diagnosis,
      plannedProcedure,
    } = req.body;

    if (patientId) {
      await assertTenantOwnership(req.tenantId!, { patientId });
    }

    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const id = preAuthNumber || `PA-${Date.now()}-${crypto.randomInt(100, 1000)}`;
    const amountRequested = roundMoney(Number(requestedAmount ?? estimatedAmount ?? 0));
    const amountApproved = roundMoney(
      status === 'REJECTED' ? 0 : Number(approvedAmount ?? amountRequested)
    );

    const record = {
      id,
      preAuthId: id,
      preAuthNumber: id,
      patientId: patientId || null,
      providerId: providerId || null,
      policyId: policyId || null,
      requestedAmount: amountRequested,
      approvedAmount: amountApproved,
      treatmentDetails: treatmentDetails || plannedProcedure || diagnosis || 'Clinical diagnostics and therapy',
      status,
      submittedAt: new Date().toISOString(),
      submittedById: userId,
      validityDays: 30,
    };

    await req.prismaTenant.systemSetting.create({
      data: {
        tenantId,
        key: `preauth_${id}`,
        value: JSON.stringify(record),
      },
    });

    await req.prismaTenant.auditLog.create({
      data: {
        tenantId,
        userId,
        action: 'PREAUTH_RECORDED',
        entity: 'PreAuthorization',
        entityId: id,
        after: record,
      },
    });

    res.status(201).json({
      success: true,
      message: 'Pre-authorization request processed',
      data: record,
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/insurance/pre-auth (List Persisted Pre-Authorizations)
router.get('/pre-auth', requirePermission('insurance.claims.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { patientId, status } = req.query;

    const settings = await req.prismaTenant.systemSetting.findMany({
      where: { tenantId, key: { startsWith: 'preauth_' } },
      orderBy: { updatedAt: 'desc' },
    });

    let list = settings
      .map((s: any) => {
        try {
          return JSON.parse(s.value);
        } catch {
          return null;
        }
      })
      .filter(Boolean);

    if (patientId && patientId !== 'undefined') {
      list = list.filter((p: any) => p.patientId === String(patientId));
    }
    if (status && status !== 'undefined') {
      list = list.filter((p: any) => p.status === String(status));
    }

    res.json({ success: true, data: list });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/insurance/pre-auth/:id/status (Approve or Reject Pre-Authorization)
router.patch('/pre-auth/:id/status', requirePermission('insurance.claims.settle'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const { status, approvedAmount, remarks } = req.body;

    if (!['APPROVED', 'REJECTED', 'UNDER_REVIEW'].includes(String(status))) {
      throw AppError.badRequest('Status must be APPROVED, REJECTED, or UNDER_REVIEW');
    }

    const key = `preauth_${req.params.id}`;
    const setting = await req.prismaTenant.systemSetting.findFirst({
      where: { tenantId, key },
    });
    if (!setting) throw AppError.notFound('Pre-authorization record not found');

    const existing = JSON.parse(setting.value);
    const updated = {
      ...existing,
      status,
      approvedAmount:
        status === 'REJECTED'
          ? 0
          : roundMoney(Number(approvedAmount ?? existing.approvedAmount ?? existing.requestedAmount ?? 0)),
      remarks: remarks || existing.remarks || null,
      reviewedAt: new Date().toISOString(),
      reviewedById: userId,
    };

    await req.prismaTenant.systemSetting.update({
      where: { id: setting.id },
      data: { value: JSON.stringify(updated) },
    });

    await req.prismaTenant.auditLog.create({
      data: {
        tenantId,
        userId,
        action: 'PREAUTH_ADJUDICATED',
        entity: 'PreAuthorization',
        entityId: req.params.id,
        before: existing,
        after: updated,
      },
    });

    res.json({ success: true, message: `Pre-authorization ${status}`, data: updated });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 4. CLAIMS & SETTLEMENTS
// =========================================================================

// GET /api/v1/insurance/claims
router.get('/claims', requirePermission('insurance.claims.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { status, providerId, search } = req.query;
    const { page, limit, skip } = parsePagination(req.query, 50, 200);

    const normalizedStatus = status ? String(status).trim().toUpperCase() : 'ALL';
    const isEffectiveSettlementFilter =
      normalizedStatus === 'SETTLED' || normalizedStatus === 'PARTIALLY_SETTLED';

    const where: any = { tenantId };
    if (normalizedStatus !== 'ALL') {
      where.status = isEffectiveSettlementFilter
        ? { in: ['SETTLED', 'PARTIALLY_SETTLED'] }
        : normalizedStatus;
    }
    if (providerId) where.providerId = String(providerId);
    if (search && String(search).trim()) {
      const q = String(search).trim();
      where.OR = [
        { claimNumber: { contains: q, mode: 'insensitive' } },
        { bill: { billNumber: { contains: q, mode: 'insensitive' } } },
        { bill: { patient: { firstName: { contains: q, mode: 'insensitive' } } } },
        { bill: { patient: { lastName: { contains: q, mode: 'insensitive' } } } },
        { bill: { patient: { mrn: { contains: q, mode: 'insensitive' } } } },
        { provider: { name: { contains: q, mode: 'insensitive' } } },
      ];
    }

    const [rawClaims, rawTotal, allTenantClaims] = await Promise.all([
      req.prismaTenant.claim.findMany({
        where,
        include: {
          provider: true,
          tpa: true,
          bill: {
            include: { patient: { select: { id: true, mrn: true, firstName: true, lastName: true } } },
          },
          settlements: true,
        },
        orderBy: { submissionDate: 'desc' },
        ...(isEffectiveSettlementFilter ? {} : { take: limit, skip }),
      }),
      isEffectiveSettlementFilter ? Promise.resolve(0) : req.prismaTenant.claim.count({ where }),
      req.prismaTenant.claim.findMany({
        where: { tenantId },
        select: {
          status: true,
          claimedAmount: true,
          approvedAmount: true,
          bill: { select: { grossTotal: true, paidAmount: true } },
          settlements: { select: { amount: true } },
        },
      }),
    ]);

    const decoratedAll = rawClaims.map(decorateClaim);
    const filteredClaims = isEffectiveSettlementFilter
      ? decoratedAll.filter((c: any) => c.effectiveStatus === normalizedStatus)
      : decoratedAll;
    const total = isEffectiveSettlementFilter ? filteredClaims.length : rawTotal;
    const pagedClaims = isEffectiveSettlementFilter
      ? filteredClaims.slice(skip, skip + limit)
      : filteredClaims;

    let pendingAdjudicationCount = 0;
    let readyToSettleCount = 0;
    let settledCount = 0;
    let rejectedCount = 0;
    let totalClaimed = 0;
    let totalApproved = 0;
    let totalSettled = 0;

    for (const c of allTenantClaims as any[]) {
      const balances = computeClaimBalances(c);
      const claimed = Number(c.claimedAmount || 0);
      const approved = Number(c.approvedAmount || 0);
      totalClaimed = roundMoney(totalClaimed + claimed);
      totalApproved = roundMoney(totalApproved + approved);
      totalSettled = roundMoney(totalSettled + balances.alreadySettled);

      if (c.status === 'SUBMITTED' || c.status === 'UNDER_REVIEW') {
        pendingAdjudicationCount += 1;
      } else if (balances.effectiveStatus === 'SETTLED') {
        settledCount += 1;
      } else if (
        ['APPROVED', 'PARTIALLY_APPROVED', 'PARTIALLY_SETTLED'].includes(balances.effectiveStatus) &&
        balances.settleableBalance > 0.009
      ) {
        readyToSettleCount += 1;
      } else if (balances.effectiveStatus === 'REJECTED') {
        rejectedCount += 1;
      }
    }

    res.json({
      success: true,
      data: pagedClaims,
      pagination: buildPaginationMeta(page, limit, total),
      summary: {
        totalClaims: allTenantClaims.length,
        pendingAdjudicationCount,
        readyToSettleCount,
        settledCount,
        rejectedCount,
        totalClaimed,
        totalApproved,
        totalSettled,
      },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/insurance/claims/:id/audit
router.get('/claims/:id/audit', requirePermission('insurance.claims.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const claim = await req.prismaTenant.claim.findFirst({
      where: { tenantId, id: req.params.id },
      include: {
        settlements: {
          include: { recordedBy: { select: { firstName: true, lastName: true, email: true } } },
          orderBy: { settlementDate: 'desc' },
        },
      },
    });
    if (!claim) {
      throw AppError.notFound('Insurance claim not found');
    }

    const rawAuditLogs = await req.prismaTenant.auditLog.findMany({
      where: { tenantId, entity: 'Claim', entityId: claim.id },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    const actorIds = Array.from(new Set(rawAuditLogs.map((l: any) => l.userId).filter(Boolean))) as string[];
    const actors = actorIds.length
      ? await req.prismaTenant.user.findMany({
          where: { id: { in: actorIds } },
          select: { id: true, firstName: true, lastName: true, email: true },
        })
      : [];
    const actorMap = new Map(actors.map((u: any) => [u.id, u]));
    const auditLogs = rawAuditLogs.map((l: any) => ({
      ...l,
      user: l.userId ? actorMap.get(l.userId) || null : null,
    }));

    res.json({
      success: true,
      data: {
        claimId: claim.id,
        claimNumber: claim.claimNumber,
        settlements: claim.settlements,
        auditLogs,
      },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/insurance/claims/:id
router.get('/claims/:id', requirePermission('insurance.claims.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const claim = await req.prismaTenant.claim.findFirst({
      where: { tenantId, id: req.params.id },
      include: {
        provider: true,
        tpa: true,
        bill: {
          include: { patient: true, items: true },
        },
        settlements: {
          include: { recordedBy: { select: { firstName: true, lastName: true } } },
        },
      },
    });

    if (!claim) {
      throw AppError.notFound('Insurance claim not found');
    }

    res.json({ success: true, data: decorateClaim(claim) });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/insurance/claims (Create & Submit Claim from Bill)
router.post('/claims', requireAnyPermission(['insurance.claims.create', 'insurance.claims.manage']), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user?.userId || null;
    const body = CreateClaimSchema.parse(req.body);

    const claim = await req.prismaTenant.$transaction(async (tx: any) => {
      const bill = await tx.bill.findFirst({
        where: { tenantId, id: body.billId },
      });
      if (!bill) throw AppError.notFound('Bill invoice not found');
      if (bill.status === 'CANCELLED' || bill.status === 'DRAFT') {
        throw AppError.badRequest(
          bill.status === 'DRAFT'
            ? 'Finalize the bill invoice before submitting an insurance claim'
            : 'Cannot submit insurance claim for a cancelled bill'
        );
      }
      const billUnpaid = Math.max(0, roundMoney((bill.grossTotal || 0) - (bill.paidAmount || 0)));
      if (billUnpaid <= 0.009) {
        throw AppError.badRequest('Cannot submit insurance claim for an already settled bill');
      }

      const existingActiveClaim = await tx.claim.findFirst({
        where: { tenantId, billId: bill.id, status: { notIn: ['REJECTED', 'CANCELLED'] } },
      });
      if (existingActiveClaim) {
        throw AppError.conflict(
          `An active insurance claim (${existingActiveClaim.claimNumber}) already exists for this bill`,
          'DUPLICATE_CLAIM'
        );
      }

      const provider = await tx.insuranceProvider.findFirst({
        where: { tenantId, id: body.providerId },
      });
      if (!provider) throw AppError.notFound('Insurance provider not found');

      if (body.tpaId) {
        const tpa = await tx.tpa.findFirst({ where: { tenantId, id: body.tpaId } });
        if (!tpa) throw AppError.notFound('TPA not found');
      }

      const amount = roundMoney(body.claimedAmount ?? body.claimAmount ?? bill.grossTotal);
      if (amount > roundMoney(bill.grossTotal) + 0.01) {
        throw AppError.badRequest(
          `Claimed amount (${amount.toFixed(2)}) exceeds bill gross total (${bill.grossTotal.toFixed(2)})`
        );
      }

      const claimNumber = generateClaimNumber();
      const created = await tx.claim.create({
        data: {
          tenantId,
          billId: bill.id,
          providerId: body.providerId,
          tpaId: body.tpaId,
          claimNumber,
          claimedAmount: amount,
          status: 'SUBMITTED',
          remarks: body.remarks || body.diagnosisNotes,
        },
        include: {
          provider: true,
          tpa: true,
          bill: { include: { patient: true } },
        },
      });

      await tx.bill.update({
        where: { id: bill.id },
        data: {
          payerExpected: amount,
          patientPayable: Math.max(0, roundMoney(bill.grossTotal - (bill.paidAmount || 0) - amount)),
        },
      });

      await tx.auditLog.create({
        data: {
          tenantId,
          userId,
          action: 'CLAIM_SUBMITTED',
          entity: 'Claim',
          entityId: created.id,
          after: {
            claimNumber: created.claimNumber,
            billId: bill.id,
            billNumber: bill.billNumber,
            claimedAmount: amount,
            status: 'SUBMITTED',
          },
        },
      });

      return created;
    });

    res.status(201).json({
      success: true,
      message: 'Insurance claim submitted successfully',
      data: decorateClaim(claim),
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/insurance/claims/:id/settle (Transactional Claim Settlement & Bill Sync)
router.post('/claims/:id/settle', requireAnyPermission(['insurance.claims.settle', 'insurance.claims.manage']), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const body = SettleClaimSchema.parse(req.body);

    const outcome = await req.prismaTenant.$transaction(async (tx: any) => {
      const claim = await tx.claim.findFirst({
        where: { tenantId, id: req.params.id },
        include: { bill: true, settlements: true },
      });

      if (!claim) {
        throw AppError.notFound('Claim record not found');
      }

      if (claim.status === 'SETTLED' || claim.status === 'REJECTED') {
        throw AppError.badRequest(`Cannot settle claim with status ${claim.status}`, 'INVALID_STATUS_TRANSITION');
      }

      const { alreadySettled, maxCap, remainingCap, billOutstanding: billRemaining, settleableBalance } =
        computeClaimBalances(claim);

      if (remainingCap <= 0.009 || billRemaining <= 0.009 || settleableBalance <= 0.009) {
        const reqAmt = body.settledAmount ?? body.approvedAmount;
        if (reqAmt !== undefined && reqAmt > Math.max(remainingCap, billRemaining) + 0.01) {
          throw AppError.badRequest(
            `Settled amount (${roundMoney(reqAmt).toFixed(2)}) exceeds settleable balance (${settleableBalance.toFixed(2)})`,
            'OVERPAYMENT_NOT_ALLOWED'
          );
        }
        throw AppError.conflict(
          billRemaining <= 0.009
            ? 'Invoice balance is already ₹0.00; claim cannot be settled further'
            : 'Claim is already fully settled',
          'DUPLICATE_SETTLEMENT'
        );
      }

      const settled = roundMoney(body.settledAmount ?? body.approvedAmount ?? settleableBalance);
      if (settled <= 0) {
        throw AppError.badRequest('Settlement amount must be greater than zero');
      }
      if (settled > remainingCap + 0.01) {
        throw AppError.badRequest(
          `Settled amount (${settled.toFixed(2)}) exceeds remaining settleable claim balance (${remainingCap.toFixed(2)})`,
          'OVERPAYMENT_NOT_ALLOWED'
        );
      }
      if (settled > billRemaining + 0.01) {
        throw AppError.badRequest(
          `Settled amount (${settled.toFixed(2)}) exceeds remaining unpaid invoice balance (${billRemaining.toFixed(2)})`,
          'OVERPAYMENT_NOT_ALLOWED'
        );
      }

      const deduction =
        body.coPayAmount !== undefined || body.deductionAmount !== undefined
          ? roundMoney(body.coPayAmount ?? body.deductionAmount ?? 0)
          : roundMoney(claim.patientResponsibility ?? 0);
      const ref = body.paymentReference || body.transactionRef || 'SETTLE-REF';
      const cumulativeSettled = roundMoney(alreadySettled + settled);
      const newPaid = roundMoney((claim.bill.paidAmount || 0) + settled);
      const rawOutstanding = roundMoney(claim.bill.grossTotal - newPaid);
      const newOutstanding = rawOutstanding <= 0.009 ? 0 : rawOutstanding;
      const finalStatus =
        cumulativeSettled + 0.01 < maxCap && newOutstanding > 0.009 ? 'PARTIALLY_SETTLED' : 'SETTLED';
      const settleDate = body.settlementDate ? new Date(body.settlementDate) : new Date();

      const claimUpdate = await tx.claim.updateMany({
        where: { id: claim.id, status: claim.status },
        data: {
          approvedAmount: maxCap,
          patientResponsibility: deduction,
          settlementDate: settleDate,
          status: finalStatus,
          ...(body.notes || body.remarks ? { remarks: body.notes || body.remarks } : {}),
        },
      });
      if (claimUpdate.count === 0) {
        throw AppError.conflict('Claim was settled concurrently');
      }

      const settlement = await tx.claimSettlement.create({
        data: {
          claimId: claim.id,
          settlementDate: settleDate,
          amount: settled,
          transactionRef: ref,
          recordedById: userId,
        },
      });

      const updatedClaim = await tx.claim.findUnique({
        where: { id: claim.id },
        include: { provider: true, tpa: true, bill: true, settlements: true },
      });

      const nextBillStatus =
        claim.bill.status === 'CANCELLED'
          ? 'CANCELLED'
          : newOutstanding === 0
          ? 'PAID'
          : 'PARTIALLY_PAID';

      const nextPayerExpected = Math.max(0, roundMoney((claim.bill.payerExpected || 0) - settled));
      const nextPatientPayable = Math.max(0, roundMoney(newOutstanding - nextPayerExpected));

      await tx.bill.updateMany({
        where: { id: claim.billId, paidAmount: claim.bill.paidAmount },
        data: {
          paidAmount: newPaid,
          outstandingAmount: newOutstanding,
          patientPayable: nextPatientPayable,
          payerExpected: nextPayerExpected,
          status: nextBillStatus,
        },
      });

      await tryAutoPostJournal(tx, {
        tenantId,
        userId,
        eventType: 'INSURANCE_SETTLED',
        sourceModule: 'INSURANCE',
        sourceRefId: settlement.id,
        amount: settled,
        description: `Insurance Claim Settlement (${claim.claimNumber})`,
      });

      await tx.auditLog.create({
        data: {
          tenantId,
          userId,
          action: 'CLAIM_SETTLED',
          entity: 'Claim',
          entityId: claim.id,
          after: {
            claimNumber: claim.claimNumber,
            billNumber: claim.bill?.billNumber || null,
            status: finalStatus,
            settledAmount: settled,
            cumulativeSettled,
            transactionRef: ref,
            billId: claim.billId,
            billOutstanding: newOutstanding,
          },
        },
      });

      return { updatedClaim, settlement, settled };
    });

    res.json({
      success: true,
      message: 'Claim settled successfully',
      data: {
        ...decorateClaim(outcome.updatedClaim),
        settlement: {
          ...outcome.settlement,
          settledAmount: outcome.settled,
        },
      },
    });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/insurance/claims/:id/adjudicate (Approve / Partially Approve / Reject Claim BEFORE Settlement)
router.patch('/claims/:id/adjudicate', requireAnyPermission(['insurance.claims.settle', 'insurance.claims.manage']), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const { status, approvedAmount, patientResponsibility, remarks } = req.body;

    if (!['APPROVED', 'PARTIALLY_APPROVED', 'REJECTED', 'UNDER_REVIEW'].includes(String(status))) {
      throw AppError.badRequest('Status must be UNDER_REVIEW, APPROVED, PARTIALLY_APPROVED, or REJECTED');
    }

    const updated = await req.prismaTenant.$transaction(async (tx: any) => {
      const claim = await tx.claim.findFirst({
        where: { tenantId, id: req.params.id },
        include: { bill: true },
      });
      if (!claim) throw AppError.notFound('Claim record not found');
      if (['SETTLED', 'PARTIALLY_SETTLED', 'REJECTED'].includes(claim.status)) {
        throw AppError.badRequest(`Cannot adjudicate a claim with status ${claim.status}`, 'INVALID_STATUS_TRANSITION');
      }

      const billOutstanding = Math.max(0, roundMoney((claim.bill.grossTotal || 0) - (claim.bill.paidAmount || 0)));
      const defaultApproved = Math.min(roundMoney(claim.claimedAmount), billOutstanding);
      const approved =
        status === 'REJECTED'
          ? 0
          : roundMoney(Number(approvedAmount ?? defaultApproved));
      if (approved > roundMoney(claim.claimedAmount) + 0.01) {
        throw AppError.badRequest('Approved amount cannot exceed claimed amount');
      }

      const resp =
        patientResponsibility !== undefined
          ? roundMoney(Number(patientResponsibility))
          : Math.max(0, roundMoney(billOutstanding - approved));

      const updatedClaim = await tx.claim.update({
        where: { id: claim.id },
        data: {
          status,
          approvedAmount: approved,
          patientResponsibility: resp,
          ...(remarks ? { remarks: String(remarks) } : {}),
        },
        include: { provider: true, tpa: true, bill: true, settlements: true },
      });

      // Do NOT mark unsettled claim as paidAmount; only update expected insurer vs patient responsibility
      await tx.bill.update({
        where: { id: claim.billId },
        data: {
          payerExpected: approved,
          patientPayable: Math.max(0, roundMoney(billOutstanding - approved)),
        },
      });

      await tx.auditLog.create({
        data: {
          tenantId,
          userId,
          action: 'CLAIM_ADJUDICATED',
          entity: 'Claim',
          entityId: claim.id,
          after: {
            claimNumber: claim.claimNumber,
            billNumber: claim.bill?.billNumber || null,
            status,
            approvedAmount: approved,
            patientResponsibility: resp,
            remarks,
          },
        },
      });

      return updatedClaim;
    });

    res.json({ success: true, message: `Claim marked as ${status}`, data: decorateClaim(updated) });
  } catch (error) {
    next(error);
  }
});

export default router;
