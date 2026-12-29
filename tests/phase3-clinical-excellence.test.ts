import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { prisma } from '../packages/database/src/index';
import { authService } from '../apps/api/src/services/authService';

describe('Clinical Excellence & Patient Care Integration', () => {
  let tokenA: string;
  let tokenB: string;

  let tenantAId: string;
  let hospitalAId: string;
  let branchAId: string;
  let deptAId: string;
  let doctorAId: string;
  let userAId: string;
  let patientAId: string;
  let opdEncounterId: string;
  let admissionId: string;
  let marAdminId: string;
  let otScheduleId: string;
  let labSampleId: string;
  let radStudyId: string;
  let alertId: string;

  beforeAll(async () => {
    const suffix = Date.now().toString();
    const tenantA = await prisma.tenant.create({
      data: { name: `ClinEx Tenant A ${suffix}`, code: `CEA-${suffix}` },
    });
    tenantAId = tenantA.id;

    const tenantB = await prisma.tenant.create({
      data: { name: `ClinEx Tenant B ${suffix}`, code: `CEB-${suffix}` },
    });

    await prisma.tenantEntitlement.createMany({
      data: [
        'patients',
        'opd',
        'ipd',
        'ot',
        'laboratory',
        'radiology',
      ].map((moduleId) => ({ tenantId: tenantAId, moduleId, enabled: true })),
    });

    const hospA = await prisma.hospital.create({
      data: { tenantId: tenantAId, name: `ClinEx Hospital ${suffix}` },
    });
    hospitalAId = hospA.id;
    const branchA = await prisma.branch.create({
      data: { hospitalId: hospitalAId, name: 'Main Branch', code: `P3BR-${suffix}` },
    });
    branchAId = branchA.id;
    const deptA = await prisma.department.create({
      data: { branchId: branchAId, name: 'General Medicine', code: `P3GEN-${suffix}` },
    });
    deptAId = deptA.id;

    const pwHash = await authService.hashPassword('Password123!');
    const userA = await prisma.user.create({
      data: {
        tenantId: tenantAId,
        email: `p3.doc.${suffix}@test.local`,
        passwordHash: pwHash,
        firstName: 'Meera',
        lastName: 'Nair',
      },
    });
    userAId = userA.id;

    const staffA = await prisma.staff.create({
      data: { userId: userAId, branchId: branchAId, departmentId: deptAId, designation: 'Senior Consultant' },
    });
    const docA = await prisma.doctor.create({
      data: {
        userId: userAId,
        staffId: staffA.id,
        branchId: branchAId,
        departmentId: deptAId,
        specialization: 'Internal Medicine',
      },
    });
    doctorAId = docA.id;

    const userB = await prisma.user.create({
      data: {
        tenantId: tenantB.id,
        email: `p3.other.${suffix}@test.local`,
        passwordHash: pwHash,
        firstName: 'Other',
        lastName: 'Admin',
      },
    });

    const patientA = await prisma.patient.create({
      data: {
        tenantId: tenantAId,
        hospitalId: hospitalAId,
        mrn: `MRN-P3-${suffix}`,
        firstName: 'Kavya',
        lastName: 'Rao',
        dateOfBirth: new Date('1991-03-15'),
        gender: 'FEMALE',
        mobile: '9876500001',
      },
    });
    patientAId = patientA.id;

    const enc = await prisma.encounter.create({
      data: {
        tenantId: tenantAId,
        hospitalId: hospitalAId,
        branchId: branchAId,
        departmentId: deptAId,
        doctorId: doctorAId,
        patientId: patientAId,
        type: 'OPD',
        status: 'IN_PROGRESS',
      },
    });
    opdEncounterId = enc.id;

    const ipdEnc = await prisma.encounter.create({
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

    const adm = await prisma.admission.create({
      data: {
        tenantId: tenantAId,
        hospitalId: hospitalAId,
        branchId: branchAId,
        patientId: patientAId,
        encounterId: ipdEnc.id,
        departmentId: deptAId,
        admittingDocId: doctorAId,
        attendingDocId: doctorAId,
        admissionNumber: `ADM-P3-${suffix}`,
        admissionType: 'ELECTIVE',
        admissionSource: 'OPD',
        status: 'ADMITTED',
      },
    });
    admissionId = adm.id;

    const medOrder = await prisma.medicationOrder.create({
      data: {
        admissionId,
        medicationName: 'Ceftriaxone 1g',
        dose: '1g',
        route: 'IV',
        frequency: 'BD',
        doctorId: doctorAId,
        status: 'ACTIVE',
      },
    });
    const mar = await prisma.medicationAdministration.create({
      data: {
        orderId: medOrder.id,
        nurseId: userAId,
        scheduledTime: new Date(),
        status: 'SCHEDULED',
      },
    });
    marAdminId = mar.id;

    const ot = await prisma.operatingTheatre.create({
      data: {
        tenantId: tenantAId,
        branchId: branchAId,
        name: `OT-P3-${suffix}`,
        code: `OTP3-${suffix}`,
        type: 'GENERAL',
        status: 'AVAILABLE',
      },
    });
    const reqSurg = await prisma.surgeryRequest.create({
      data: {
        tenantId: tenantAId,
        patientId: patientAId,
        encounterId: ipdEnc.id,
        requestedById: doctorAId,
        procedureName: 'Diagnostic Laparoscopy',
        priority: 'ELECTIVE',
        status: 'SCHEDULED',
      },
    });
    const sched = await prisma.surgerySchedule.create({
      data: {
        requestId: reqSurg.id,
        otId: ot.id,
        scheduledStart: new Date(),
        scheduledEnd: new Date(Date.now() + 3600000),
        status: 'COMPLETED',
      },
    });
    otScheduleId = sched.id;

    const specimenType = await prisma.specimenType.create({
      data: {
        tenantId: tenantAId,
        name: `Blood-${suffix}`,
        code: `BLD-${suffix}`,
      },
    });

    const invOrder = await prisma.investigationOrder.create({
      data: {
        tenantId: tenantAId,
        patientId: patientAId,
        encounterId: opdEncounterId,
        doctorId: doctorAId,
        departmentId: deptAId,
        status: 'ORDERED',
        items: {
          create: [
            { testName: 'Complete Blood Count', category: 'LABORATORY', status: 'VERIFIED' },
            { testName: 'Chest X-Ray', category: 'RADIOLOGY', status: 'VERIFIED' },
          ],
        },
      },
      include: { items: true },
    });

    const labSample = await prisma.labSample.create({
      data: {
        tenantId: tenantAId,
        orderItemId: invOrder.items[0].id,
        patientId: patientAId,
        specimenTypeId: specimenType.id,
        sampleId: `SMP-P3-${suffix}`,
        collectedById: userAId,
        status: 'VERIFIED',
      },
    });
    labSampleId = labSample.id;

    const radStudy = await prisma.radiologyStudy.create({
      data: {
        tenantId: tenantAId,
        orderItemId: invOrder.items[1].id,
        patientId: patientAId,
        studyNumber: `RAD-P3-${suffix}`,
        modality: 'XRAY',
        status: 'VERIFIED',
      },
    });
    radStudyId = radStudy.id;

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

  it('Workstream C: detects duplicate medications and resolves patient safety alerts with audit log', async () => {
    const dupRes = await request(app)
      .post(`/api/v1/opd/encounters/${opdEncounterId}/prescriptions`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        items: [
          { medicationName: 'Paracetamol 500mg', dosage: '1 tab', frequency: 'TID', duration: '3 days' },
          { medicationName: 'Paracetamol 500mg', dosage: '1 tab', frequency: 'TID', duration: '3 days' },
        ],
      });
    expect(dupRes.status).toBe(400);
    expect(dupRes.body.error.code).toBe('DUPLICATE_MEDICATION_CONFLICT');

    const overrideRes = await request(app)
      .post(`/api/v1/opd/encounters/${opdEncounterId}/prescriptions`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        overrideDuplicateAlerts: true,
        overrideRationale: 'Split morning and evening regimen documented',
        items: [
          { medicationName: 'Paracetamol 500mg', dosage: '1 tab', frequency: 'OD', duration: '3 days' },
          { medicationName: 'Paracetamol 500mg', dosage: '1 tab', frequency: 'HS', duration: '3 days' },
        ],
      });
    expect(overrideRes.status).toBe(201);

    const createAlertRes = await request(app)
      .post(`/api/v1/patients/${patientAId}/alerts`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ alertType: 'CLINICAL', description: 'High fall risk', severity: 'HIGH' });
    expect(createAlertRes.status).toBe(201);
    alertId = createAlertRes.body.data.id;

    const resolveRes = await request(app)
      .patch(`/api/v1/patients/${patientAId}/alerts/${alertId}/resolve`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ resolutionNote: 'Patient stable and ambulatory' });
    expect(resolveRes.status).toBe(200);
    expect(resolveRes.body.data.isActive).toBe(false);
  });

  it('Workstream B & H: enforces post-closure clinical amendments without overwriting signed records', async () => {
    const preCloseAmend = await request(app)
      .post(`/api/v1/opd/encounters/${opdEncounterId}/amendments`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ section: 'SOAP', reason: 'Premature amendment', content: 'Should fail' });
    expect(preCloseAmend.status).toBe(400);
    expect(preCloseAmend.body.error.code).toBe('ENCOUNTER_NOT_COMPLETED');

    const closeRes = await request(app)
      .post(`/api/v1/opd/encounters/${opdEncounterId}/close`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ overrideReason: 'QA encounter closure test' });
    expect(closeRes.status).toBe(200);

    const amendRes = await request(app)
      .post(`/api/v1/opd/encounters/${opdEncounterId}/amendments`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        section: 'SOAP',
        reason: 'Patient called back with additional symptom',
        content: 'Reported mild evening cough',
      });
    expect(amendRes.status).toBe(201);
    expect(amendRes.body.data.noteType).toBe('AMENDMENT');
  });

  it('Workstream D: prevents duplicate MAR administration and manages discharge plan & nurse assignments', async () => {
    const missingReason = await request(app)
      .post(`/api/v1/ipd/mar/${marAdminId}/administer`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ status: 'WITHHELD' });
    expect(missingReason.status).toBe(400);

    const withheld = await request(app)
      .post(`/api/v1/ipd/mar/${marAdminId}/administer`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ status: 'WITHHELD', reason: 'Patient NPO prior to procedure' });
    expect(withheld.status).toBe(201);
    expect(withheld.body.data.status).toBe('WITHHELD');

    const dupAdmin = await request(app)
      .post(`/api/v1/ipd/mar/${marAdminId}/administer`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        status: 'GIVEN',
        patientVerificationChecked: true,
        medicationVerificationChecked: true,
        doseVerificationChecked: true,
        routeVerificationChecked: true,
        timeVerificationChecked: true,
      });
    expect(dupAdmin.status).toBe(409);
    expect(dupAdmin.body.error.code).toBe('ALREADY_ADMINISTERED');

    const planRes = await request(app)
      .post(`/api/v1/ipd/admissions/${admissionId}/discharge-plan`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ readiness: 'READY_FOR_REVIEW', instructions: 'Continue oral antibiotics', status: 'READY' });
    expect(planRes.status).toBe(201);

    const assignRes = await request(app)
      .post(`/api/v1/ipd/admissions/${admissionId}/nurse-assignments`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        nurseId: userAId,
        shiftStart: new Date().toISOString(),
        shiftEnd: new Date(Date.now() + 8 * 3600000).toISOString(),
      });
    expect(assignRes.status).toBe(201);
  });

  it('Workstream F & G: blocks invalid OT status transitions and records doctor review of verified lab/rad results', async () => {
    const badOt = await request(app)
      .patch(`/api/v1/ot/schedules/${otScheduleId}/status`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ status: 'IN_PROGRESS' });
    expect(badOt.status).toBe(400);
    expect(badOt.body.error.code).toBe('INVALID_STATUS_TRANSITION');

    const labRev = await request(app)
      .post(`/api/v1/laboratory/samples/${labSampleId}/review`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ notes: 'Reviewed CBC' });
    expect(labRev.status).toBe(200);

    const radRev = await request(app)
      .post(`/api/v1/radiology/studies/${radStudyId}/review`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ notes: 'Reviewed CXR' });
    expect(radRev.status).toBe(200);
  });

  it('Workstream A: returns complete longitudinal clinical record and enforces tenant isolation', async () => {
    const recRes = await request(app)
      .get(`/api/v1/patients/${patientAId}/clinical-record`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(recRes.status).toBe(200);
    expect(recRes.body.data.encounters.length).toBeGreaterThanOrEqual(2);

    const crossRes = await request(app)
      .get(`/api/v1/patients/${patientAId}/clinical-record`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect([403, 404]).toContain(crossRes.status);
  });
});
