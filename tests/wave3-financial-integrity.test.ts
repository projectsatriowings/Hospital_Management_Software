import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { prisma } from '@enterprise-hms/database';
import { app } from '../apps/api/src/index';
import { authService } from '../apps/api/src/services/authService';
import { tryAutoPostJournal } from '../apps/api/src/services/glPostingService';

describe('Wave 3 — Financial, Inventory & GL Integrity', () => {
  let tenantId: string;
  let hospitalId: string;
  let branchId: string;
  let userId: string;
  let patientId: string;
  let token: string;
  const suffix = Date.now().toString(36);

  beforeAll(async () => {
    const tenant = await prisma.tenant.create({
      data: {
        name: `Wave3 Finance Hospital ${suffix}`,
        code: `W3FIN-${suffix}`,
        status: 'ACTIVE',
        isActive: true,
      },
    });
    tenantId = tenant.id;

    for (const moduleId of ['foundation', 'patients', 'billing', 'insurance', 'pharmacy', 'inventory', 'procurement', 'finance']) {
      await prisma.tenantEntitlement.create({
        data: { tenantId, moduleId, enabled: true },
      });
    }

    const hospital = await prisma.hospital.create({
      data: { tenantId, name: `Wave3 Hospital ${suffix}` },
    });
    hospitalId = hospital.id;

    const branch = await prisma.branch.create({
      data: { hospitalId, name: 'Main Branch', code: `W3B-${suffix}` },
    });
    branchId = branch.id;

    const pwHash = await authService.hashPassword('TestPass123!');
    const user = await prisma.user.create({
      data: {
        tenantId,
        email: `w3-fin-${suffix}@test.local`,
        passwordHash: pwHash,
        firstName: 'Finance',
        lastName: 'Lead',
        isActive: true,
      },
    });
    userId = user.id;

    const patient = await prisma.patient.create({
      data: {
        tenantId,
        hospitalId,
        mrn: `W3-MRN-${suffix}`,
        firstName: 'Kiran',
        lastName: 'Mehta',
        dateOfBirth: new Date('1986-04-12'),
        gender: 'MALE',
        mobile: '9876501111',
      },
    });
    patientId = patient.id;

    // Seed basic COA accounts for GL automation tests
    await prisma.chartOfAccount.createMany({
      data: [
        { tenantId, accountCode: '1010', accountName: 'Cash & Bank', accountType: 'ASSET', isActive: true },
        { tenantId, accountCode: '1100', accountName: 'Accounts Receivable', accountType: 'ASSET', isActive: true },
        { tenantId, accountCode: '1200', accountName: 'Inventory Asset', accountType: 'ASSET', isActive: true },
        { tenantId, accountCode: '2010', accountName: 'Accounts Payable', accountType: 'LIABILITY', isActive: true },
        { tenantId, accountCode: '4010', accountName: 'Patient Revenue', accountType: 'REVENUE', isActive: true },
      ],
    });

    token = authService.generateAccessToken({
      userId,
      tenantId,
      hospitalId,
      branchId,
      email: user.email,
      roles: ['Hospital Admin'],
      permissions: ['*'],
    });
  });

  afterAll(async () => {
    if (!tenantId) return;
    await prisma.journalLine.deleteMany({ where: { journal: { tenantId } } });
    await prisma.journal.deleteMany({ where: { tenantId } });
    await prisma.chartOfAccount.deleteMany({ where: { tenantId } });
    await prisma.auditLog.deleteMany({ where: { tenantId } });
    await prisma.claimSettlement.deleteMany({ where: { claim: { tenantId } } });
    await prisma.claim.deleteMany({ where: { tenantId } });
    await prisma.insuranceProvider.deleteMany({ where: { tenantId } });
    await prisma.refund.deleteMany({ where: { tenantId } });
    await prisma.payment.deleteMany({ where: { tenantId } });
    await prisma.billItem.deleteMany({ where: { bill: { tenantId } } });
    await prisma.bill.deleteMany({ where: { tenantId } });
    await prisma.patient.deleteMany({ where: { tenantId } });
    await prisma.user.deleteMany({ where: { tenantId } });
    await prisma.branch.deleteMany({ where: { hospitalId } });
    await prisma.hospital.deleteMany({ where: { tenantId } });
    await prisma.systemSetting.deleteMany({ where: { tenantId } });
    await prisma.tenantEntitlement.deleteMany({ where: { tenantId } });
    await prisma.tenant.deleteMany({ where: { id: tenantId } });
  });

  it('prevents concurrent payment overpayment & concurrent over-refund, and posts balanced GL journals', async () => {
    const billRes = await request(app)
      .post('/api/v1/billing/bills')
      .set('Authorization', `Bearer ${token}`)
      .send({
        patientId,
        items: [{ description: 'Consultation & Lab', quantity: 1, unitPrice: 1000 }],
      });
    expect(billRes.status).toBe(201);
    const billId = billRes.body.data.id;

    const finRes = await request(app)
      .post(`/api/v1/billing/bills/${billId}/finalize`)
      .set('Authorization', `Bearer ${token}`)
      .send({});
    expect(finRes.status).toBe(200);

    // Concurrent full payments -> only 1 succeeds
    const [p1, p2] = await Promise.all([
      request(app)
        .post(`/api/v1/billing/bills/${billId}/payments`)
        .set('Authorization', `Bearer ${token}`)
        .send({ amount: 1000, paymentMethod: 'UPI', transactionRef: `TXN-1-${suffix}` }),
      request(app)
        .post(`/api/v1/billing/bills/${billId}/payments`)
        .set('Authorization', `Bearer ${token}`)
        .send({ amount: 1000, paymentMethod: 'CARD', transactionRef: `TXN-2-${suffix}` }),
    ]);
    const payStatuses = [p1.status, p2.status].sort((a, b) => a - b);
    expect([200, 201]).toContain(payStatuses[0]);
    expect(payStatuses[1]).toBe(400);

    const paymentId = p1.status < 300 ? p1.body.data.payment.id : p2.body.data.payment.id;

    // Concurrent full refunds -> only 1 succeeds
    const [r1, r2] = await Promise.all([
      request(app)
        .post(`/api/v1/billing/payments/${paymentId}/refund`)
        .set('Authorization', `Bearer ${token}`)
        .send({ amount: 1000, reason: 'Duplicate charge' }),
      request(app)
        .post(`/api/v1/billing/payments/${paymentId}/refund`)
        .set('Authorization', `Bearer ${token}`)
        .send({ amount: 1000, reason: 'Duplicate charge 2' }),
    ]);
    const refStatuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect([200, 201]).toContain(refStatuses[0]);
    expect(refStatuses[1]).toBe(400);

    // Verify Trial Balance is balanced and GL posted automatically
    const tbRes = await request(app)
      .get('/api/v1/finance/trial-balance')
      .set('Authorization', `Bearer ${token}`);
    expect(tbRes.status).toBe(200);
    expect(tbRes.body.data.isBalanced).toBe(true);

    // Verify duplicate journal posting is prevented
    const dupPost = await prisma.$transaction((tx) =>
      tryAutoPostJournal(tx, {
        tenantId,
        userId,
        eventType: 'BILL_FINALIZED',
        sourceModule: 'BILLING',
        sourceRefId: billId,
        amount: 1000,
        description: 'Duplicate test',
      })
    );
    expect(dupPost.posted).toBe(false);
    expect(dupPost.reason).toBe('ALREADY_POSTED');
  });

  it('respects deductionAmount in insurance settle and blocks duplicate active claims per bill', async () => {
    const billRes = await request(app)
      .post('/api/v1/billing/bills')
      .set('Authorization', `Bearer ${token}`)
      .send({
        patientId,
        items: [{ description: 'Procedure Package', quantity: 1, unitPrice: 5000 }],
      });
    expect(billRes.status).toBe(201);
    const billId = billRes.body.data.id;

    const finBillRes = await request(app)
      .post(`/api/v1/billing/bills/${billId}/finalize`)
      .set('Authorization', `Bearer ${token}`)
      .send({});
    expect(finBillRes.status).toBe(200);

    const provRes = await request(app)
      .post('/api/v1/insurance/providers')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Star Health', code: `STAR-${suffix}` });
    expect(provRes.status).toBe(201);
    const providerId = provRes.body.data.id;

    const clm1 = await request(app)
      .post('/api/v1/insurance/claims')
      .set('Authorization', `Bearer ${token}`)
      .send({ billId, providerId, claimedAmount: 5000 });
    expect(clm1.status).toBe(201);

    // Second active claim on same bill must be rejected with 409
    const clmDup = await request(app)
      .post('/api/v1/insurance/claims')
      .set('Authorization', `Bearer ${token}`)
      .send({ billId, providerId, claimedAmount: 4000 });
    expect(clmDup.status).toBe(409);

    // Settle with deductionAmount (and omit coPayAmount)
    const settleRes = await request(app)
      .post(`/api/v1/insurance/claims/${clm1.body.data.id}/settle`)
      .set('Authorization', `Bearer ${token}`)
      .send({ settledAmount: 4200, deductionAmount: 800 });
    expect(settleRes.status).toBe(200);
    expect(settleRes.body.data.patientResponsibility).toBe(800);
  });
});
