import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { prisma } from '@enterprise-hms/database';
import { app } from '../apps/api/src/index';
import { authService } from '../apps/api/src/services/authService';

describe('Wave 2 — Patient Safety & Clinical State Integrity', () => {
  let tenantId: string;
  let hospitalId: string;
  let branchId: string;
  let departmentId: string;
  let doctorId: string;
  let userId: string;
  let patientId: string;
  let patientNoBgId: string;
  let wardId: string;
  let bedId: string;
  let token: string;
  const suffix = Date.now().toString(36);

  beforeAll(async () => {
    const tenant = await prisma.tenant.create({
      data: {
        name: `Wave2 Clinical Hospital ${suffix}`,
        code: `W2CLIN-${suffix}`,
        status: 'ACTIVE',
        isActive: true,
      },
    });
    tenantId = tenant.id;

    for (const moduleId of ['foundation', 'patients', 'opd', 'ipd', 'laboratory', 'bloodbank', 'ot', 'billing']) {
      await prisma.tenantEntitlement.create({
        data: { tenantId, moduleId, enabled: true },
      });
    }

    const hospital = await prisma.hospital.create({
      data: { tenantId, name: `Wave2 Hospital ${suffix}` },
    });
    hospitalId = hospital.id;

    const branch = await prisma.branch.create({
      data: { hospitalId, name: 'Main Campus', code: `W2B-${suffix}` },
    });
    branchId = branch.id;

    const dept = await prisma.department.create({
      data: { branchId, name: 'General Medicine', code: `GM-${suffix}` },
    });
    departmentId = dept.id;

    const pwHash = await authService.hashPassword('TestPass123!');
    const user = await prisma.user.create({
      data: {
        tenantId,
        email: `w2-doc-${suffix}@test.local`,
        passwordHash: pwHash,
        firstName: 'Clinical',
        lastName: 'Lead',
        isActive: true,
      },
    });
    userId = user.id;

    const doc = await prisma.doctor.create({
      data: {
        user: { connect: { id: userId } },
        branch: { connect: { id: branchId } },
        department: { connect: { id: departmentId } },
        licenseNumber: `REG-W2-${suffix}`,
        specialization: 'Internal Medicine',
        isActive: true,
      },
    });
    doctorId = doc.id;

    const p1 = await prisma.patient.create({
      data: {
        tenantId,
        hospitalId,
        mrn: `W2-MRN-1-${suffix}`,
        firstName: 'Asha',
        lastName: 'Devi',
        dateOfBirth: new Date('1988-03-10'),
        gender: 'FEMALE',
        mobile: '9876500001',
        bloodGroup: 'A+',
      },
    });
    patientId = p1.id;

    const p2 = await prisma.patient.create({
      data: {
        tenantId,
        hospitalId,
        mrn: `W2-MRN-2-${suffix}`,
        firstName: 'Ravi',
        lastName: 'Kumar',
        dateOfBirth: new Date('1991-07-22'),
        gender: 'MALE',
        mobile: '9876500002',
        bloodGroup: null,
      },
    });
    patientNoBgId = p2.id;

    const ward = await prisma.ward.create({
      data: { tenantId, branchId, name: `Ward W2 ${suffix}`, code: `WW2-${suffix}`, wardType: 'GENERAL', capacity: 10 },
    });
    wardId = ward.id;

    const bed = await prisma.bed.create({
      data: { wardId, bedNumber: `W2-B1-${suffix}`, bedType: 'STANDARD', status: 'AVAILABLE' },
    });
    bedId = bed.id;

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
    if (!tenantId || !bedId) return;
    await prisma.housekeepingTask.deleteMany({ where: { tenantId } });
    await prisma.auditLog.deleteMany({ where: { tenantId } });
    await prisma.systemSetting.deleteMany({ where: { tenantId } });
    await prisma.medicationAdministration.deleteMany({ where: { order: { admission: { tenantId } } } });
    await prisma.medicationOrder.deleteMany({ where: { admission: { tenantId } } });
    await prisma.bedAllocation.deleteMany({ where: { bed: { wardId } } });
    await prisma.bed.deleteMany({ where: { wardId } });
    await prisma.dischargeSummary.deleteMany({ where: { admission: { tenantId } } });
    await prisma.admission.deleteMany({ where: { tenantId } });
    await prisma.ward.deleteMany({ where: { branchId } });
    await prisma.bloodIssue.deleteMany({ where: { patient: { tenantId } } });
    await prisma.bloodComponent.deleteMany({ where: { donation: { donor: { tenantId } } } });
    await prisma.bloodDonation.deleteMany({ where: { donor: { tenantId } } });
    await prisma.donor.deleteMany({ where: { tenantId } });
    await prisma.criticalResultAcknowledgment.deleteMany({ where: { criticalResult: { tenantId } } });
    await prisma.criticalResult.deleteMany({ where: { tenantId } });
    await prisma.labResult.deleteMany({ where: { sample: { tenantId } } });
    await prisma.labSample.deleteMany({ where: { tenantId } });
    await prisma.investigationOrderItem.deleteMany({ where: { order: { tenantId } } });
    await prisma.investigationOrder.deleteMany({ where: { tenantId } });
    await prisma.billItem.deleteMany({ where: { bill: { tenantId } } });
    await prisma.bill.deleteMany({ where: { tenantId } });
    await prisma.encounter.deleteMany({ where: { tenantId } });
    await prisma.patient.deleteMany({ where: { tenantId } });
    await prisma.doctor.deleteMany({ where: { id: doctorId } });
    await prisma.department.deleteMany({ where: { id: departmentId } });
    await prisma.user.deleteMany({ where: { tenantId } });
    await prisma.branch.deleteMany({ where: { hospitalId } });
    await prisma.hospital.deleteMany({ where: { tenantId } });
    await prisma.tenantEntitlement.deleteMany({ where: { tenantId } });
    await prisma.tenant.deleteMany({ where: { id: tenantId } });
  });

  it('prevents concurrent double-booking of an IPD bed and blocks client discharge clearance bypass', async () => {
    const adm1Res = await request(app)
      .post('/api/v1/ipd/admissions')
      .set('Authorization', `Bearer ${token}`)
      .send({ patientId, departmentId, attendingDocId: doctorId });
    expect(adm1Res.status).toBe(201);
    const adm1Id = adm1Res.body.data.id;
    const enc1Id = adm1Res.body.data.encounterId;

    const adm2Res = await request(app)
      .post('/api/v1/ipd/admissions')
      .set('Authorization', `Bearer ${token}`)
      .send({ patientId: patientNoBgId, departmentId, attendingDocId: doctorId });
    expect(adm2Res.status).toBe(201);
    const adm2Id = adm2Res.body.data.id;

    // Concurrent bed allocation on same bedId -> 1 succeeds, 1 conflicts (409/400)
    const [alloc1, alloc2] = await Promise.all([
      request(app).post(`/api/v1/ipd/admissions/${adm1Id}/allocate-bed`).set('Authorization', `Bearer ${token}`).send({ bedId }),
      request(app).post(`/api/v1/ipd/admissions/${adm2Id}/allocate-bed`).set('Authorization', `Bearer ${token}`).send({ bedId }),
    ]);
    const statuses = [alloc1.status, alloc2.status].sort((a, b) => a - b);
    expect(statuses[0]).toBe(200);
    expect([400, 409]).toContain(statuses[1]);

    // Create unpaid bill on enc1
    const billRes = await request(app)
      .post('/api/v1/billing/bills')
      .set('Authorization', `Bearer ${token}`)
      .send({
        patientId,
        encounterId: enc1Id,
        items: [{ description: 'IPD Bed Charge', quantity: 1, unitPrice: 1200 }],
      });
    expect(billRes.status).toBe(201);

    // Client attempts to bypass billing clearance with requireBillingClearance: false -> MUST BE BLOCKED
    const bypassRes = await request(app)
      .post(`/api/v1/ipd/admissions/${adm1Id}/discharge`)
      .set('Authorization', `Bearer ${token}`)
      .send({ requireBillingClearance: false });
    expect(bypassRes.status).toBe(400);
    expect(bypassRes.body.error.code).toBe('BILLING_CLEARANCE_REQUIRED');
  });

  it('enforces blood bank compatibility, null bloodGroup block, concurrent issue guard, and legal transitions', async () => {
    const donorRes = await request(app)
      .post('/api/v1/bloodbank/donors')
      .set('Authorization', `Bearer ${token}`)
      .send({
        firstName: 'Donor',
        lastName: 'B',
        bloodGroup: 'B+',
        mobile: '9888800001',
        dateOfBirth: '1992-05-15',
        gender: 'MALE',
      });
    expect(donorRes.status).toBe(201);
    const donRes = await request(app)
      .post('/api/v1/bloodbank/donations')
      .set('Authorization', `Bearer ${token}`)
      .send({ donorId: donorRes.body.data.id, volume: 450 });
    expect(donRes.status).toBe(201);
    const procRes = await request(app)
      .post(`/api/v1/bloodbank/donations/${donRes.body.data.id}/process`)
      .set('Authorization', `Bearer ${token}`)
      .send({ components: ['PRBC'] });
    expect(procRes.status).toBe(200);
    const comp = procRes.body.data[0];

    // Null bloodGroup patient blocked
    const nullBgRes = await request(app)
      .post('/api/v1/bloodbank/issues')
      .set('Authorization', `Bearer ${token}`)
      .send({ componentId: comp.id, patientId: patientNoBgId });
    expect(nullBgRes.status).toBe(400);

    // Incompatible A+ patient blocked for B+ unit
    const incompatRes = await request(app)
      .post('/api/v1/bloodbank/issues')
      .set('Authorization', `Bearer ${token}`)
      .send({ componentId: comp.id, patientId });
    expect(incompatRes.status).toBe(400);

    // Compatible B+ patient: concurrent issue -> only 1 succeeds
    const pB = await prisma.patient.create({
      data: {
        tenantId,
        hospitalId,
        mrn: `W2-MRN-B-${suffix}`,
        firstName: 'Bala',
        lastName: 'Rao',
        dateOfBirth: new Date('1985-01-01'),
        gender: 'MALE',
        mobile: '9876500009',
        bloodGroup: 'B+',
      },
    });
    const encB = await prisma.encounter.create({
      data: {
        tenantId,
        hospitalId,
        branchId,
        departmentId,
        doctorId,
        patientId: pB.id,
        type: 'IPD',
        status: 'IN_PROGRESS',
      },
    });
    const [iss1, iss2] = await Promise.all([
      request(app).post('/api/v1/bloodbank/issues').set('Authorization', `Bearer ${token}`).send({ componentId: comp.id, patientId: pB.id, encounterId: encB.id }),
      request(app).post('/api/v1/bloodbank/issues').set('Authorization', `Bearer ${token}`).send({ componentId: comp.id, patientId: pB.id, encounterId: encB.id }),
    ]);
    const issStatuses = [iss1.status, iss2.status].sort((a, b) => a - b);
    expect(issStatuses[0]).toBe(201);
    expect([400, 409]).toContain(issStatuses[1]);

    const issueId = iss1.status === 201 ? iss1.body.data.id : iss2.body.data.id;
    const compRes = await request(app)
      .patch(`/api/v1/bloodbank/issues/${issueId}/transfusion`)
      .set('Authorization', `Bearer ${token}`)
      .send({ transfusionStatus: 'COMPLETED' });
    expect(compRes.status).toBe(200);

    // Reverting COMPLETED transfusion to RETURNED must fail
    const revertIssue = await request(app)
      .patch(`/api/v1/bloodbank/issues/${issueId}/transfusion`)
      .set('Authorization', `Bearer ${token}`)
      .send({ transfusionStatus: 'RETURNED' });
    expect(revertIssue.status).toBe(400);

    // Reverting TRANSFUSED component to AVAILABLE must fail
    const revertComp = await request(app)
      .patch(`/api/v1/bloodbank/components/${comp.id}/status`)
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'AVAILABLE', reason: 'Attempt invalid revert' });
    expect(revertComp.status).toBe(400);
  });

  it('allows lab recollection after rejection and blocks validation before critical result ack', async () => {
    const orderRes = await request(app)
      .post('/api/v1/laboratory/orders')
      .set('Authorization', `Bearer ${token}`)
      .send({ patientId, tests: [{ testName: 'Potassium', price: 300 }] });
    expect(orderRes.status).toBe(201);
    const orderItemId = orderRes.body.data.items[0].id;

    const collect1 = await request(app)
      .post('/api/v1/laboratory/samples/collect')
      .set('Authorization', `Bearer ${token}`)
      .send({ orderItemId });
    expect(collect1.status).toBe(201);
    const sample1Id = collect1.body.data.id;

    const rejectRes = await request(app)
      .post(`/api/v1/laboratory/samples/${sample1Id}/reject`)
      .set('Authorization', `Bearer ${token}`)
      .send({ reason: 'Hemolyzed specimen' });
    expect(rejectRes.status).toBe(200);

    // Recollection must succeed
    const collect2 = await request(app)
      .post('/api/v1/laboratory/samples/collect')
      .set('Authorization', `Bearer ${token}`)
      .send({ orderItemId });
    expect(collect2.status).toBe(201);
    const sample2Id = collect2.body.data.id;

    // Enter critical result
    const resEntry = await request(app)
      .post(`/api/v1/laboratory/samples/${sample2Id}/results`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        results: [{ parameterName: 'Serum K+', value: '6.9', flag: 'CRITICAL_HIGH', isCritical: true }],
      });
    expect(resEntry.status).toBe(201);

    // Validate before critical acknowledgement must fail
    const valFail = await request(app)
      .post(`/api/v1/laboratory/samples/${sample2Id}/validate`)
      .set('Authorization', `Bearer ${token}`)
      .send({});
    expect(valFail.status).toBe(400);
    expect(valFail.body.error.code).toBe('CRITICAL_ACK_REQUIRED');
  });

  it('blocks mutations on closed OPD encounters', async () => {
    const enc = await prisma.encounter.create({
      data: {
        tenantId,
        hospitalId,
        branchId,
        departmentId,
        doctorId,
        patientId,
        type: 'OPD',
        status: 'COMPLETED',
        endTime: new Date(),
      },
    });

    const invRes = await request(app)
      .post(`/api/v1/opd/encounters/${enc.id}/investigations`)
      .set('Authorization', `Bearer ${token}`)
      .send({ items: [{ testName: 'CBC', category: 'LABORATORY' }] });
    expect(invRes.status).toBe(400);
    expect(invRes.body.error.code).toBe('ENCOUNTER_CLOSED');

    const certRes = await request(app)
      .post(`/api/v1/opd/encounters/${enc.id}/certificates`)
      .set('Authorization', `Bearer ${token}`)
      .send({ certificateType: 'FITNESS', diagnosis: 'Recovered', notes: 'Fit for duty' });
    expect(certRes.status).toBe(400);
    expect(certRes.body.error.code).toBe('ENCOUNTER_CLOSED');
  });
});
