import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { prisma } from '../packages/database/src/index';
import { authService } from '../apps/api/src/services/authService';
import { chargeCaptureService } from '../apps/api/src/services/chargeCaptureService';

describe('Financial Management Integration Suite', () => {
  let tokenA: string;
  let tokenB: string;

  let tenantAId: string;
  let hospitalAId: string;
  let branchAId: string;
  let deptAId: string;
  let userAId: string;
  let doctorAId: string;
  let patientAId: string;
  let admissionAId: string;
  let ipdEncounterAId: string;
  let providerAId: string;

  beforeAll(async () => {
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 9000 + 1000)}`;
    const tenantA = await prisma.tenant.create({
      data: { name: `FinMgmt Tenant A ${suffix}`, code: `FMA-${suffix}` },
    });
    tenantAId = tenantA.id;

    const tenantB = await prisma.tenant.create({
      data: { name: `FinMgmt Tenant B ${suffix}`, code: `FMB-${suffix}` },
    });

    await prisma.tenantEntitlement.createMany({
      data: ['patients', 'opd', 'ipd', 'billing', 'insurance', 'finance'].map((moduleId) => ({
        tenantId: tenantAId,
        moduleId,
        enabled: true,
      })),
    });
    await prisma.tenantEntitlement.createMany({
      data: ['patients', 'billing', 'finance'].map((moduleId) => ({
        tenantId: tenantB.id,
        moduleId,
        enabled: true,
      })),
    });

    const hospA = await prisma.hospital.create({
      data: { tenantId: tenantAId, name: `FinMgmt Hospital ${suffix}` },
    });
    hospitalAId = hospA.id;

    const branchA = await prisma.branch.create({
      data: { hospitalId: hospitalAId, name: 'Main Branch', code: `FMBR-${suffix}` },
    });
    branchAId = branchA.id;

    const deptA = await prisma.department.create({
      data: { branchId: branchAId, name: 'General Medicine', code: `FMGEN-${suffix}` },
    });
    deptAId = deptA.id;

    const pwHash = await authService.hashPassword('Password123!');
    const userA = await prisma.user.create({
      data: {
        tenantId: tenantAId,
        email: `fm.admin.${suffix}@test.local`,
        passwordHash: pwHash,
        firstName: 'Fin',
        lastName: 'Admin',
      },
    });
    userAId = userA.id;

    const staffA = await prisma.staff.create({
      data: { userId: userAId, branchId: branchAId, departmentId: deptAId, designation: 'Billing Head' },
    });
    const docA = await prisma.doctor.create({
      data: {
        userId: userAId,
        staffId: staffA.id,
        branchId: branchAId,
        departmentId: deptAId,
        specialization: 'General Medicine',
      },
    });
    doctorAId = docA.id;

    const userB = await prisma.user.create({
      data: {
        tenantId: tenantB.id,
        email: `fm.other.${suffix}@test.local`,
        passwordHash: pwHash,
        firstName: 'Other',
        lastName: 'Admin',
      },
    });

    const patientA = await prisma.patient.create({
      data: {
        tenantId: tenantAId,
        hospitalId: hospitalAId,
        mrn: `MRN-FM-${suffix}`,
        firstName: 'Rohan',
        lastName: 'Kulkarni',
        dateOfBirth: new Date('1986-07-22'),
        gender: 'MALE',
        mobile: '9876511223',
      },
    });
    patientAId = patientA.id;

    const encA = await prisma.encounter.create({
      data: {
        tenantId: tenantAId,
        hospitalId: hospitalAId,
        branchId: branchAId,
        departmentId: deptAId,
        doctorId: doctorAId,
        patientId: patientAId,
        type: 'IPD',
        status: 'IN_PROGRESS',
      },
    });
    ipdEncounterAId = encA.id;

    const admA = await prisma.admission.create({
      data: {
        tenantId: tenantAId,
        hospitalId: hospitalAId,
        branchId: branchAId,
        patientId: patientAId,
        encounterId: ipdEncounterAId,
        departmentId: deptAId,
        admittingDocId: doctorAId,
        attendingDocId: doctorAId,
        admissionNumber: `ADM-FM-${suffix}`,
        admissionType: 'ELECTIVE',
        admissionSource: 'OPD',
        status: 'ADMITTED',
      },
    });
    admissionAId = admA.id;

    const prov = await prisma.insuranceProvider.create({
      data: {
        tenantId: tenantAId,
        name: `Star Health ${suffix}`,
        code: `STAR-${suffix}`,
      },
    });
    providerAId = prov.id;

    tokenA = authService.generateAccessToken({
      userId: userAId,
      tenantId: tenantAId,
      hospitalId: hospitalAId,
      branchId: branchAId,
      email: userA.email,
      roles: ['Hospital Admin'],
      permissions: ['*'],
    });

    tokenB = authService.generateAccessToken({
      userId: userB.id,
      tenantId: tenantB.id,
      email: userB.email,
      roles: ['Hospital Admin'],
      permissions: ['*'],
    });
  });

  it('Workstream A & G: deduplicates charge capture, reverses bill items cleanly, and consolidates IPD admission bills', async () => {
    const sourceRefId = `LAB-EVT-${Date.now()}`;
    const first = await chargeCaptureService.postCharge({
      tenantId: tenantAId,
      hospitalId: hospitalAId,
      branchId: branchAId,
      patientId: patientAId,
      encounterId: ipdEncounterAId,
      chargeCode: 'CBC-01',
      description: 'Complete Blood Count',
      quantity: 1,
      unitPrice: 450,
      sourceModule: 'LAB',
      sourceReferenceId: sourceRefId,
      createdById: userAId,
    });
    expect(first.isBilled).toBe(true);

    const dup = await chargeCaptureService.postCharge({
      tenantId: tenantAId,
      hospitalId: hospitalAId,
      branchId: branchAId,
      patientId: patientAId,
      encounterId: ipdEncounterAId,
      chargeCode: 'CBC-01',
      description: 'Complete Blood Count',
      quantity: 1,
      unitPrice: 450,
      sourceModule: 'LAB',
      sourceReferenceId: sourceRefId,
      createdById: userAId,
    });
    expect(dup.deduplicated).toBe(true);
    expect(dup.billItemId).toBe(first.billItemId);

    // Create a second draft IPD bill and consolidate both
    const bill2Res = await request(app)
      .post('/api/v1/billing/bills')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        patientId: patientAId,
        encounterId: ipdEncounterAId,
        billType: 'IPD',
        items: [{ serviceName: 'Nursing Care Charge', quantity: 1, unitPrice: 800 }],
      });
    expect(bill2Res.status).toBe(201);

    const consRes = await request(app)
      .post(`/api/v1/billing/bills/consolidate-admission/${admissionAId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(consRes.status).toBe(200);
    expect(consRes.body.data.grossTotal).toBe(1250);

    // Reverse the CBC item on the consolidated bill
    const revRes = await request(app)
      .post(`/api/v1/billing/bills/${consRes.body.data.id}/items/${first.billItemId}/reverse`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ reason: 'Duplicate order entry by ward clerk' });
    expect(revRes.status).toBe(200);
    expect(revRes.body.data.grossTotal).toBe(800);

    // Second reversal of same item must be blocked with 409
    const revDup = await request(app)
      .post(`/api/v1/billing/bills/${consRes.body.data.id}/items/${first.billItemId}/reverse`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ reason: 'Retry reversal' });
    expect(revDup.status).toBe(409);
  });

  it('Workstream B & G: enforces discount approval limits and issues credit notes on finalized bills', async () => {
    // A billing clerk raises the bill: they may give up to 25% themselves, above that it needs approval
    const clerk = await prisma.user.create({
      data: {
        tenantId: tenantAId,
        email: `fm.clerk.${Date.now()}@test.local`,
        passwordHash: await authService.hashPassword('Password123!'),
        firstName: 'Bill',
        lastName: 'Clerk',
      },
    });
    const clerkToken = authService.generateAccessToken({
      userId: clerk.id,
      tenantId: tenantAId,
      hospitalId: hospitalAId,
      branchId: branchAId,
      email: clerk.email,
      roles: ['Billing Clerk'],
      permissions: ['billing.bills.create', 'billing.bills.read', 'billing.bills.edit', 'patients.read'],
    });

    const billRes = await request(app)
      .post('/api/v1/billing/bills')
      .set('Authorization', `Bearer ${clerkToken}`)
      .send({
        patientId: patientAId,
        billType: 'OPD',
        items: [{ serviceName: 'Specialist Consultation', quantity: 1, unitPrice: 1000 }],
      });
    expect(billRes.status).toBe(201);
    const billId = billRes.body.data.id;

    // Up to 25% the clerk applies directly
    const smallDisc = await request(app)
      .post(`/api/v1/billing/bills/${billId}/apply-discount`)
      .set('Authorization', `Bearer ${clerkToken}`)
      .send({ discountType: 'FIXED', value: 100, category: 'GOODWILL', reason: 'Rounding off' });
    expect(smallDisc.status).toBe(200);
    expect(smallDisc.body.data.grossTotal).toBe(900);

    // The limit is on the bill's total: another 20% on top of 10% is over 25%
    const stacked = await request(app)
      .post(`/api/v1/billing/bills/${billId}/apply-discount`)
      .set('Authorization', `Bearer ${clerkToken}`)
      .send({ discountType: 'PERCENTAGE', value: 20, category: 'GOODWILL', reason: 'Second concession' });
    expect(stacked.status).toBe(403);
    expect(stacked.body.error.code).toBe('DISCOUNT_APPROVAL_REQUIRED');

    // >25% by the clerk is blocked, even with a typed-in "approved by", and goes to the approvals inbox
    const blockedDisc = await request(app)
      .post(`/api/v1/billing/bills/${billId}/apply-discount`)
      .set('Authorization', `Bearer ${clerkToken}`)
      .send({
        discountType: 'PERCENTAGE',
        value: 30,
        category: 'CHARITY',
        reason: 'Senior citizen concession',
        approvedBy: 'Medical Superintendent',
      });
    expect(blockedDisc.status).toBe(403);
    expect(blockedDisc.body.error.code).toBe('DISCOUNT_APPROVAL_REQUIRED');

    const inbox = await request(app)
      .get('/api/v1/approvals?status=PENDING&type=DISCOUNT_ABOVE_25')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(inbox.status).toBe(200);
    const pending = (inbox.body.data.items || inbox.body.data).find(
      (i: any) => i.entityId === billId && i.metadata?.value === 30
    );
    expect(pending).toBeTruthy();

    // The hospital admin approves it and the discount lands on the bill
    const approveRes = await request(app)
      .post(`/api/v1/approvals/DISCOUNT_ABOVE_25/${pending.id}/decide`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ decision: 'APPROVED', comments: 'Verified concession' });
    expect(approveRes.status).toBe(200);
    const billAfter = await prisma.bill.findUnique({ where: { id: billId } });
    expect(billAfter!.grossTotal).toBe(600);

    const finRes = await request(app)
      .post(`/api/v1/billing/bills/${billId}/finalize`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(finRes.status).toBe(200);

    const cnRes = await request(app)
      .post(`/api/v1/billing/bills/${billId}/credit-notes`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ amount: 200, reason: 'Billing tariff adjustment' });
    expect(cnRes.status).toBe(201);
    expect(cnRes.body.data.bill.outstandingAmount).toBe(400);

    const listCn = await request(app)
      .get(`/api/v1/billing/credit-notes?billId=${billId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(listCn.status).toBe(200);
    expect(listCn.body.data.length).toBe(1);
  });

  it('Workstream C & D: allocates multi-bill payments and returns authoritative patient account statement', async () => {
    const b1 = await request(app)
      .post('/api/v1/billing/bills')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ patientId: patientAId, billType: 'OPD', items: [{ serviceName: 'X-Ray', quantity: 1, unitPrice: 600 }] });
    const b2 = await request(app)
      .post('/api/v1/billing/bills')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ patientId: patientAId, billType: 'OPD', items: [{ serviceName: 'ECG', quantity: 1, unitPrice: 400 }] });

    const allocRes = await request(app)
      .post('/api/v1/billing/payments/allocate')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        patientId: patientAId,
        amount: 1000,
        paymentMethod: 'UPI',
        transactionRef: 'UPI-MULTI-1000',
        allocations: [
          { billId: b1.body.data.id, amount: 600 },
          { billId: b2.body.data.id, amount: 400 },
        ],
      });
    expect(allocRes.status).toBe(201);
    expect(allocRes.body.data.length).toBe(2);

    const acctRes = await request(app)
      .get(`/api/v1/billing/patients/${patientAId}/account`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(acctRes.status).toBe(200);
    expect(acctRes.body.data.summary.totalPaidOnBills).toBeGreaterThanOrEqual(1000);
    expect(acctRes.body.data.transactions.length).toBeGreaterThanOrEqual(3);
  });

  it('Workstream E: persists pre-authorizations and adjudicates claims without marking unsettled claims as paid', async () => {
    const paRes = await request(app)
      .post('/api/v1/insurance/pre-auth')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        patientId: patientAId,
        providerId: providerAId,
        requestedAmount: 5000,
        status: 'UNDER_REVIEW',
        treatmentDetails: 'Laparoscopic procedure',
      });
    expect(paRes.status).toBe(201);
    const paId = paRes.body.data.id;

    const paUpdate = await request(app)
      .patch(`/api/v1/insurance/pre-auth/${paId}/status`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ status: 'APPROVED', approvedAmount: 4500, remarks: 'Approved up to policy limit' });
    expect(paUpdate.status).toBe(200);
    expect(paUpdate.body.data.approvedAmount).toBe(4500);

    const billRes = await request(app)
      .post('/api/v1/billing/bills')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        patientId: patientAId,
        billType: 'IPD',
        items: [{ serviceName: 'Surgical Package', quantity: 1, unitPrice: 5000 }],
      });
    const billId = billRes.body.data.id;

    const finRes = await request(app)
      .post(`/api/v1/billing/bills/${billId}/finalize`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({});
    expect(finRes.status).toBe(200);

    const claimRes = await request(app)
      .post('/api/v1/insurance/claims')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ billId, providerId: providerAId, claimedAmount: 5000 });
    expect(claimRes.status).toBe(201);

    const adjRes = await request(app)
      .patch(`/api/v1/insurance/claims/${claimRes.body.data.id}/adjudicate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ status: 'PARTIALLY_APPROVED', approvedAmount: 4000, patientResponsibility: 1000 });
    expect(adjRes.status).toBe(200);
    expect(adjRes.body.data.status).toBe('PARTIALLY_APPROVED');

    // Unsettled claim must NOT mark bill as paid
    const billCheck = await request(app)
      .get(`/api/v1/billing/bills/${billId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(billCheck.body.data.paidAmount).toBe(0);
    expect(billCheck.body.data.payerExpected).toBe(4000);
    expect(billCheck.body.data.patientPayable).toBe(1000);
  });

  it('Workstream F, I, J & Security: manages packages, separates financial report metrics, and enforces tenant isolation', async () => {
    const pkgRes = await request(app)
      .post('/api/v1/billing/packages')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        code: `EXEC-HC-${Date.now().toString().slice(-4)}`,
        name: 'Executive Health Checkup',
        packagePrice: 2999,
        inclusions: ['CBC', 'Lipid Profile', 'ECG'],
        exclusions: ['MRI'],
      });
    expect(pkgRes.status).toBe(201);

    const repRes = await request(app)
      .get('/api/v1/finance/reports/summary')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(repRes.status).toBe(200);
    expect(repRes.body.data.totals.billedRevenue).toBeGreaterThan(0);
    expect(repRes.body.data.totals.collectedRevenue).toBeGreaterThan(0);
    expect(repRes.body.data.totals.insuranceReceivables).toBeGreaterThanOrEqual(4000);

    // Tenant B must not access Tenant A's patient account
    const isoRes = await request(app)
      .get(`/api/v1/billing/patients/${patientAId}/account`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(isoRes.status).toBe(404);
  });
});
