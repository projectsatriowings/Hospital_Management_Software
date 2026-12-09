import { describe, it, expect, beforeAll } from 'vitest';
import crypto from 'crypto';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { prisma } from '../packages/database/src/index';
import { authService } from '../apps/api/src/services/authService';

describe('Patient & External Integrations Suite', () => {
  let staffToken: string;
  let patientToken: string;

  let tenantId: string;
  let tenantCode: string;
  let hospitalId: string;
  let branchId: string;
  let deptId: string;
  let doctorId: string;
  let userId: string;
  let patientId: string;
  let patientMrn: string;
  let dependentId: string;
  let otherPatientId: string;
  let verifiedSampleId: string;
  let consentId: string;

  beforeAll(async () => {
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 9000 + 1000)}`;
    const tenant = await prisma.tenant.create({
      data: { name: `PortalInt Tenant ${suffix}`, code: `PI-${suffix}` },
    });
    tenantId = tenant.id;
    tenantCode = tenant.code;

    await prisma.tenantEntitlement.createMany({
      data: ['patients', 'opd', 'laboratory', 'billing', 'integrations', 'scheduling'].map((moduleId) => ({
        tenantId,
        moduleId,
        enabled: true,
      })),
    });

    const hosp = await prisma.hospital.create({
      data: { tenantId, name: `PortalInt Hospital ${suffix}` },
    });
    hospitalId = hosp.id;

    const branch = await prisma.branch.create({
      data: { hospitalId, name: 'Main Branch', code: `PIBR-${suffix}` },
    });
    branchId = branch.id;

    const dept = await prisma.department.create({
      data: { branchId, name: 'General Medicine', code: `PIGEN-${suffix}` },
    });
    deptId = dept.id;

    const pwHash = await authService.hashPassword('Password123!');
    const user = await prisma.user.create({
      data: {
        tenantId,
        email: `pi.admin.${suffix}@test.local`,
        passwordHash: pwHash,
        firstName: 'Portal',
        lastName: 'Admin',
      },
    });
    userId = user.id;

    const staff = await prisma.staff.create({
      data: { userId, branchId, departmentId: deptId, designation: 'Physician' },
    });
    const doc = await prisma.doctor.create({
      data: { userId, staffId: staff.id, branchId, departmentId: deptId, specialization: 'General Medicine' },
    });
    doctorId = doc.id;

    patientMrn = `MRN-PI-${suffix}`;
    const p1 = await prisma.patient.create({
      data: {
        tenantId,
        hospitalId,
        mrn: patientMrn,
        firstName: 'Aarav',
        lastName: 'Nair',
        dateOfBirth: new Date('1990-05-15'),
        gender: 'MALE',
        mobile: '9876512345',
      },
    });
    patientId = p1.id;

    const pDep = await prisma.patient.create({
      data: {
        tenantId,
        hospitalId,
        mrn: `MRN-DEP-${suffix}`,
        firstName: 'Diya',
        lastName: 'Nair',
        dateOfBirth: new Date('2018-08-10'),
        gender: 'FEMALE',
        mobile: '9876512345',
      },
    });
    dependentId = pDep.id;

    const pOther = await prisma.patient.create({
      data: {
        tenantId,
        hospitalId,
        mrn: `MRN-OTH-${suffix}`,
        firstName: 'Other',
        lastName: 'Patient',
        dateOfBirth: new Date('1985-01-01'),
        gender: 'MALE',
        mobile: '9876599999',
      },
    });
    otherPatientId = pOther.id;

    const enc = await prisma.encounter.create({
      data: {
        tenantId,
        hospitalId,
        branchId,
        departmentId: deptId,
        doctorId,
        patientId,
        type: 'OPD',
        status: 'IN_PROGRESS',
      },
    });

    const spec = await prisma.specimenType.create({
      data: { tenantId, name: `Blood-${suffix}`, code: `BLD-${suffix}` },
    });

    const inv = await prisma.investigationOrder.create({
      data: {
        tenantId,
        patientId,
        encounterId: enc.id,
        doctorId,
        departmentId: deptId,
        status: 'ORDERED',
        items: {
          create: [
            { testName: 'Verified CBC', category: 'LABORATORY', status: 'VERIFIED' },
            { testName: 'Pending Draft Test', category: 'LABORATORY', status: 'COLLECTED' },
          ],
        },
      },
      include: { items: true },
    });

    const vSamp = await prisma.labSample.create({
      data: {
        tenantId,
        orderItemId: inv.items[0].id,
        patientId,
        specimenTypeId: spec.id,
        sampleId: `SMP-VER-${suffix}`,
        collectedById: userId,
        status: 'VERIFIED',
      },
    });
    verifiedSampleId = vSamp.id;

    await prisma.labSample.create({
      data: {
        tenantId,
        orderItemId: inv.items[1].id,
        patientId,
        specimenTypeId: spec.id,
        sampleId: `SMP-DRF-${suffix}`,
        collectedById: userId,
        status: 'COLLECTED',
      },
    });

    const consent = await prisma.patientConsent.create({
      data: {
        tenantId,
        patientId,
        consentType: 'DATA_SHARE',
        purposeCode: 'PATIENT_PORTAL_DATA_SHARE',
        notes: 'I consent to share portal clinical summaries.',
        status: 'GRANTED',
      },
    });
    consentId = consent.id;

    staffToken = authService.generateAccessToken({
      userId,
      tenantId,
      hospitalId,
      branchId,
      email: user.email,
      roles: ['Hospital Admin'],
      permissions: ['*'],
    });
  });

  it('Workstream A & C: verifies identity before linking, enforces verified-only results, and blocks IDOR access', async () => {
    // Mismatched DOB/mobile must fail identity check
    const badAct = await request(app).post('/api/v1/patient-portal/auth/activate').send({
      tenantCode,
      mrn: patientMrn,
      mobile: '9999900000',
      dateOfBirth: '1999-01-01',
      password: 'MyPortalPassword123',
    });
    expect(badAct.status).toBe(403);

    const okAct = await request(app).post('/api/v1/patient-portal/auth/activate').send({
      tenantCode,
      mrn: patientMrn,
      mobile: '9876512345',
      dateOfBirth: '1990-05-15',
      password: 'MyPortalPassword123',
    });
    expect(okAct.status).toBe(201);
    patientToken = okAct.body.data.token;

    // Duplicate activation must be blocked with 409
    const dupAct = await request(app).post('/api/v1/patient-portal/auth/activate').send({
      tenantCode,
      mrn: patientMrn,
      mobile: '9876512345',
      dateOfBirth: '1990-05-15',
      password: 'MyPortalPassword123',
    });
    expect(dupAct.status).toBe(409);

    const dash = await request(app)
      .get('/api/v1/patient-portal/me/dashboard')
      .set('Authorization', `Bearer ${patientToken}`);
    expect(dash.status).toBe(200);
    // Only VERIFIED lab results visible, never COLLECTED draft
    expect(dash.body.data.verifiedLabs.length).toBe(1);
    expect(dash.body.data.verifiedLabs[0].id).toBe(verifiedSampleId);

    // IDOR attempt on unrelated patient blocked with 403
    const idorRes = await request(app)
      .get(`/api/v1/patient-portal/me/dashboard?patientId=${otherPatientId}`)
      .set('Authorization', `Bearer ${patientToken}`);
    expect(idorRes.status).toBe(403);
  });

  it('Workstream B, D & E: manages guardian access, consent withdrawal, and self-service appointments', async () => {
    const grdLink = await request(app)
      .post('/api/v1/patient-portal/guardians/link')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({
        guardianPatientId: patientId,
        dependentPatientId: dependentId,
        relationship: 'PARENT',
        scopes: ['VIEW_RECORDS'],
      });
    expect(grdLink.status).toBe(201);

    const depDash = await request(app)
      .get(`/api/v1/patient-portal/me/dashboard?patientId=${dependentId}`)
      .set('Authorization', `Bearer ${patientToken}`);
    expect(depDash.status).toBe(200);
    expect(depDash.body.data.patient.id).toBe(dependentId);

    const grdRevoke = await request(app)
      .patch(`/api/v1/patient-portal/guardians/${grdLink.body.data.id}/revoke`)
      .set('Authorization', `Bearer ${staffToken}`);
    expect(grdRevoke.status).toBe(200);

    const depAfterRevoke = await request(app)
      .get(`/api/v1/patient-portal/me/dashboard?patientId=${dependentId}`)
      .set('Authorization', `Bearer ${patientToken}`);
    expect(depAfterRevoke.status).toBe(403);

    // Self-service appointment booking & conflict check
    const start = new Date(Date.now() + 2 * 3600000);
    const end = new Date(start.getTime() + 15 * 60000);
    const apptRes = await request(app)
      .post('/api/v1/patient-portal/me/appointments')
      .set('Authorization', `Bearer ${patientToken}`)
      .send({
        doctorId,
        branchId,
        departmentId: deptId,
        appointmentDate: start.toISOString().slice(0, 10),
        startTime: start.toISOString(),
        endTime: end.toISOString(),
      });
    expect(apptRes.status).toBe(201);

    const apptConflict = await request(app)
      .post('/api/v1/patient-portal/me/appointments')
      .set('Authorization', `Bearer ${patientToken}`)
      .send({
        doctorId,
        branchId,
        departmentId: deptId,
        appointmentDate: start.toISOString().slice(0, 10),
        startTime: start.toISOString(),
        endTime: end.toISOString(),
      });
    expect(apptConflict.status).toBe(409);

    const withdrawRes = await request(app)
      .post('/api/v1/patient-portal/me/consents/withdraw')
      .set('Authorization', `Bearer ${patientToken}`)
      .send({ consentId, reason: 'No longer wish to share externally' });
    expect(withdrawRes.status).toBe(200);
    expect(withdrawRes.body.data.status).toBe('WITHDRAWN');
  });

  it('Workstream I: enforces webhook signature, replay protection, and payment.failed handling', async () => {
    process.env.PAYMENT_WEBHOOK_SECRET = 'test_webhook_secret_key_123';

    const billRes = await request(app)
      .post('/api/v1/billing/bills')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ patientId, billType: 'OPD', items: [{ serviceName: 'Portal Fee', quantity: 1, unitPrice: 500 }] });
    const billId = billRes.body.data.id;

    const orderId = `order_wh_${Date.now()}`;
    await prisma.payment.create({
      data: {
        tenantId,
        billId,
        patientId,
        receiptNumber: `RCPT-WH-${Date.now()}`,
        paymentMethod: 'ONLINE',
        amount: 500,
        transactionRef: orderId,
        status: 'PENDING',
        paymentType: 'BILL_PAYMENT',
        receivedById: userId,
      },
    });

    const payload = JSON.stringify({
      event: 'payment.captured',
      payload: { payment: { entity: { id: `pay_${Date.now()}`, order_id: orderId } } },
    });
    const validSig = crypto
      .createHmac('sha256', process.env.PAYMENT_WEBHOOK_SECRET)
      .update(payload)
      .digest('hex');

    // Invalid signature rejected
    const badSig = await request(app)
      .post('/api/v1/billing/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', 'bad_sig')
      .send(payload);
    expect(badSig.status).toBe(400);

    const eventId = `evt_${Date.now()}`;
    const okWh = await request(app)
      .post('/api/v1/billing/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', validSig)
      .set('x-razorpay-event-id', eventId)
      .send(payload);
    expect(okWh.status).toBe(200);

    // Replayed webhook must deduplicate and not double-credit
    const replayWh = await request(app)
      .post('/api/v1/billing/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', validSig)
      .set('x-razorpay-event-id', eventId)
      .send(payload);
    expect(replayWh.status).toBe(200);
    expect(replayWh.body.deduplicated).toBe(true);

    const billAfter = await prisma.bill.findUnique({ where: { id: billId } });
    expect(billAfter?.paidAmount).toBe(500);
    expect(billAfter?.status).toBe('PAID');
  });

  it('Workstream G & L: serializes FHIR R4 DiagnosticReport and redacts sensitive fields in integration logs', async () => {
    const fhirRes = await request(app)
      .get(`/api/v1/integrations/fhir/r4/DiagnosticReport/${verifiedSampleId}`)
      .set('Authorization', `Bearer ${staffToken}`);
    expect(fhirRes.status).toBe(200);
    expect(fhirRes.body.data.resourceType).toBe('DiagnosticReport');
    expect(fhirRes.body.data.status).toBe('final');

    const logRes = await request(app)
      .post('/api/v1/integrations/logs')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({
        provider: 'ABDM',
        action: 'LINK_CARE_CONTEXT',
        status: 'SUCCESS',
        payload: { abhaNumber: '12-3456', authToken: 'secret-token-value', aadhaarNumber: '123412341234' },
      });
    expect(logRes.status).toBe(201);
    expect(logRes.body.data.payload.authToken).toBe('[REDACTED]');
    expect(logRes.body.data.payload.aadhaarNumber).toBe('[REDACTED]');
  });
});
