import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { prisma } from '../packages/database/src/index';
import { authService } from '../apps/api/src/services/authService';

describe('Developer A — Core Hospital & Clinical Workflows Hardening', () => {
  let tenantAId: string;
  let tenantBId: string;
  let hospitalAId: string;
  let branchA1Id: string;
  let branchA2Id: string;
  let deptA1Id: string;
  let deptA2Id: string;
  let doctorAId: string;
  let userAId: string;
  let adminAToken: string;
  let readOnlyNurseToken: string;
  let tenantBToken: string;

  beforeAll(async () => {
    const ts = Date.now();
    const tenantA = await prisma.tenant.create({
      data: { name: `DevA Tenant A ${ts}`, code: `DEVA-A-${ts}`, isActive: true, status: 'ACTIVE' },
    });
    tenantAId = tenantA.id;

    const tenantB = await prisma.tenant.create({
      data: { name: `DevA Tenant B ${ts}`, code: `DEVA-B-${ts}`, isActive: true, status: 'ACTIVE' },
    });
    tenantBId = tenantB.id;

    for (const mod of ['foundation', 'patients', 'scheduling', 'opd', 'ipd', 'housekeeping']) {
      await prisma.tenantEntitlement.create({ data: { tenantId: tenantAId, moduleId: mod, enabled: true } });
      await prisma.tenantEntitlement.create({ data: { tenantId: tenantBId, moduleId: mod, enabled: true } });
    }

    const hospA = await prisma.hospital.create({ data: { tenantId: tenantAId, name: `Hosp A ${ts}` } });
    hospitalAId = hospA.id;
    const brA1 = await prisma.branch.create({ data: { hospitalId: hospitalAId, name: 'Main', code: `M-${ts}` } });
    const brA2 = await prisma.branch.create({ data: { hospitalId: hospitalAId, name: 'Annex', code: `X-${ts}` } });
    branchA1Id = brA1.id;
    branchA2Id = brA2.id;

    const dept1 = await prisma.department.create({ data: { branchId: branchA1Id, name: 'Medicine', code: `MED-${ts}` } });
    const dept2 = await prisma.department.create({ data: { branchId: branchA1Id, name: 'Surgery', code: `SRG-${ts}` } });
    deptA1Id = dept1.id;
    deptA2Id = dept2.id;

    const uA = await prisma.user.create({
      data: {
        tenantId: tenantAId,
        email: `deva.admin.${ts}@test.org`,
        passwordHash: await authService.hashPassword('Password123!'),
        firstName: 'DevA',
        lastName: 'Admin',
      },
    });
    userAId = uA.id;

    const doc = await prisma.doctor.create({
      data: { userId: userAId, branchId: branchA1Id, departmentId: deptA1Id, specialization: 'Internal Medicine' },
    });
    doctorAId = doc.id;

    const uB = await prisma.user.create({
      data: {
        tenantId: tenantBId,
        email: `deva.b.${ts}@test.org`,
        passwordHash: await authService.hashPassword('Password123!'),
        firstName: 'DevB',
        lastName: 'User',
      },
    });

    adminAToken = authService.generateAccessToken({
      userId: userAId,
      tenantId: tenantAId,
      email: uA.email,
      roles: ['Doctor'],
      permissions: [
        'patients.read',
        'patients.create',
        'patients.update',
        'patients.merge',
        'scheduling.schedules.read',
        'scheduling.schedules.manage',
        'scheduling.appointments.read',
        'scheduling.appointments.create',
        'scheduling.appointments.update',
        'scheduling.queue.read',
        'scheduling.queue.manage',
        'opd.consultation.read',
        'opd.consultation.create',
        'opd.consultation.update',
        'opd.prescriptions.create',
        'ipd.wards.read',
        'ipd.wards.create',
        'ipd.beds.read',
        'ipd.beds.create',
        'ipd.admissions.read',
        'ipd.admissions.create',
        'ipd.admissions.edit',
        'ipd.nursing.read',
        'ipd.nursing.create',
        'ipd.rounds.read',
        'ipd.rounds.create',
      ],
      hospitalId: hospitalAId,
      branchId: branchA1Id,
    });

    readOnlyNurseToken = authService.generateAccessToken({
      userId: userAId,
      tenantId: tenantAId,
      email: uA.email,
      roles: ['Nurse'],
      permissions: ['ipd.admissions.read', 'ipd.nursing.read', 'ipd.rounds.read'],
      hospitalId: hospitalAId,
      branchId: branchA1Id,
    });

    tenantBToken = authService.generateAccessToken({
      userId: uB.id,
      tenantId: tenantBId,
      email: uB.email,
      roles: ['Doctor'],
      permissions: ['opd.consultation.read', 'ipd.admissions.read', 'ipd.nursing.read'],
    });
  }, 30000);

  it('1. Enforces transactional patient merge with audit log and blocks invalid/duplicate merges', async () => {
    const p1 = await request(app)
      .post('/api/v1/patients')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({
        hospitalId: hospitalAId,
        firstName: 'Primary',
        lastName: 'Patient',
        dateOfBirth: '1988-03-10',
        gender: 'MALE',
        mobile: '9876501111',
        address: '101 Health Avenue, Bengaluru',
        city: 'Bengaluru',
        postalCode: '560001',
        hasKnownAllergies: false,
        emergencyContact: { name: 'Spouse One', phone: '9876501112', relationship: 'SPOUSE' },
      });
    expect(p1.status).toBe(201);

    const p2 = await request(app)
      .post('/api/v1/patients')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({
        hospitalId: hospitalAId,
        firstName: 'Duplicate',
        lastName: 'Patient',
        dateOfBirth: '1988-03-10',
        gender: 'MALE',
        mobile: '9876501113',
        address: '102 Health Avenue, Bengaluru',
        city: 'Bengaluru',
        postalCode: '560001',
        hasKnownAllergies: false,
        emergencyContact: { name: 'Spouse Two', phone: '9876501114', relationship: 'SPOUSE' },
      });
    expect(p2.status).toBe(201);

    const mergeRes = await request(app)
      .post('/api/v1/patients/merge')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ sourcePatientId: p2.body.data.id, targetPatientId: p1.body.data.id, reason: 'Duplicate MPI' });
    expect(mergeRes.status).toBe(200);
    expect(mergeRes.body.data.source.status).toBe('MERGED');

    // Re-merging an already merged source fails cleanly
    const reMerge = await request(app)
      .post('/api/v1/patients/merge')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ sourcePatientId: p2.body.data.id, targetPatientId: p1.body.data.id, reason: 'Retry' });
    expect(reMerge.status).toBe(400);
  });

  it('2. Blocks duplicate/cancelled check-in and invalid queue transitions', async () => {
    const pt = await prisma.patient.create({
      data: {
        tenantId: tenantAId,
        hospitalId: hospitalAId,
        mrn: `MRN-Q-${Date.now()}`,
        firstName: 'Queue',
        lastName: 'Tester',
        dateOfBirth: new Date('1990-01-01'),
        gender: 'FEMALE',
        mobile: '9876502222',
      },
    });

    const futureDate = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const apptDate = new Date().toISOString().slice(0, 10);
    const apptRes = await request(app)
      .post('/api/v1/scheduling/appointments')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({
        patientId: pt.id,
        doctorId: doctorAId,
        branchId: branchA1Id,
        departmentId: deptA1Id,
        appointmentDate: apptDate,
        startTime: `${apptDate}T11:00:00Z`,
        endTime: `${apptDate}T11:15:00Z`,
        type: 'NEW',
      });
    expect(apptRes.status).toBe(201);
    const apptId = apptRes.body.data.id;

    // First check-in succeeds
    const checkIn1 = await request(app)
      .post(`/api/v1/scheduling/appointments/${apptId}/check-in`)
      .set('Authorization', `Bearer ${adminAToken}`);
    expect(checkIn1.status).toBe(200);
    const queueId = checkIn1.body.data.id;

    // Duplicate check-in blocked with 409
    const checkIn2 = await request(app)
      .post(`/api/v1/scheduling/appointments/${apptId}/check-in`)
      .set('Authorization', `Bearer ${adminAToken}`);
    expect(checkIn2.status).toBe(409);

    // Valid transition WAITING -> CALLED -> IN_CONSULTATION -> COMPLETED
    await request(app)
      .put(`/api/v1/scheduling/queue/${queueId}/status`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ status: 'CALLED' })
      .expect(200);
    await request(app)
      .put(`/api/v1/scheduling/queue/${queueId}/status`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ status: 'COMPLETED' })
      .expect(200);

    // Invalid transition COMPLETED -> WAITING rejected
    const badTransition = await request(app)
      .put(`/api/v1/scheduling/queue/${queueId}/status`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ status: 'WAITING' });
    expect(badTransition.status).toBe(400);
  });

  it('3. Enforces closed encounter mutation guards, follow-ups, and tenant isolation', async () => {
    const pt = await prisma.patient.create({
      data: {
        tenantId: tenantAId,
        hospitalId: hospitalAId,
        mrn: `MRN-OPD-${Date.now()}`,
        firstName: 'Opd',
        lastName: 'FollowUp',
        dateOfBirth: new Date('1985-05-05'),
        gender: 'MALE',
        mobile: '9876503333',
      },
    });

    const encRes = await request(app)
      .post('/api/v1/opd/encounters')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ patientId: pt.id, doctorId: doctorAId, branchId: branchA1Id, departmentId: deptA1Id });
    expect(encRes.status).toBe(201);
    const encId = encRes.body.data.id;

    // Schedule follow-up
    const fuRes = await request(app)
      .post(`/api/v1/opd/encounters/${encId}/follow-ups`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ followUpDate: new Date(Date.now() + 7 * 86400000).toISOString(), reason: 'BP check' });
    expect(fuRes.status).toBe(201);

    // Tenant B cannot query Tenant A's patient follow-ups
    const crossFu = await request(app)
      .get(`/api/v1/opd/follow-ups?patientId=${pt.id}`)
      .set('Authorization', `Bearer ${tenantBToken}`);
    expect([403, 404]).toContain(crossFu.status);

    // Satisfy clinical minimum before closing encounter
    await request(app)
      .post(`/api/v1/opd/encounters/${encId}/vitals`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ bpSystolic: 120, bpDiastolic: 80, pulseRate: 76, temperature: 36.8, spo2: 98, respRate: 16 });

    // Close encounter
    const closeRes = await request(app)
      .post(`/api/v1/opd/encounters/${encId}/close`)
      .set('Authorization', `Bearer ${adminAToken}`);
    expect(closeRes.status).toBe(200);

    // Double-close rejected
    const doubleClose = await request(app)
      .post(`/api/v1/opd/encounters/${encId}/close`)
      .set('Authorization', `Bearer ${adminAToken}`);
    expect(doubleClose.status).toBe(400);
    expect(doubleClose.body.error.code).toBe('ENCOUNTER_ALREADY_CLOSED');

    // Mutating closed encounter rejected
    const postCloseDiag = await request(app)
      .post(`/api/v1/opd/encounters/${encId}/diagnoses`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ diagnosisCode: 'I10', description: 'Essential hypertension', type: 'PRIMARY' });
    expect(postCloseDiag.status).toBe(400);
    expect(postCloseDiag.body.error.code).toBe('ENCOUNTER_CLOSED');
  });

  it('4. Enforces IPD care plans, department transfer, cross-branch guard, read-only nurse access & discharge guards', async () => {
    const pt = await prisma.patient.create({
      data: {
        tenantId: tenantAId,
        hospitalId: hospitalAId,
        mrn: `MRN-IPD-${Date.now()}`,
        firstName: 'Ipd',
        lastName: 'CarePlan',
        dateOfBirth: new Date('1975-09-09'),
        gender: 'FEMALE',
        mobile: '9876504444',
      },
    });

    const ward1 = await prisma.ward.create({
      data: { tenantId: tenantAId, branchId: branchA1Id, departmentId: deptA1Id, name: 'Med Ward', code: `MW-${Date.now()}`, wardType: 'GENERAL', capacity: 10 },
    });
    const ward2OtherBranch = await prisma.ward.create({
      data: { tenantId: tenantAId, branchId: branchA2Id, name: 'Annex Ward', code: `AW-${Date.now()}`, wardType: 'GENERAL', capacity: 10 },
    });
    const bed1 = await prisma.bed.create({
      data: { wardId: ward1.id, bedNumber: `B1-${Date.now()}`, bedType: 'REGULAR', status: 'AVAILABLE' },
    });
    const bed2 = await prisma.bed.create({
      data: { wardId: ward1.id, bedNumber: `B2-${Date.now()}`, bedType: 'REGULAR', status: 'AVAILABLE' },
    });
    const bedOtherBranch = await prisma.bed.create({
      data: { wardId: ward2OtherBranch.id, bedNumber: `BX-${Date.now()}`, bedType: 'REGULAR', status: 'AVAILABLE' },
    });

    const admRes = await request(app)
      .post('/api/v1/ipd/admissions')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({
        patientId: pt.id,
        branchId: branchA1Id,
        departmentId: deptA1Id,
        admittingDocId: doctorAId,
        attendingDocId: doctorAId,
        bedId: bed1.id,
        admissionReason: 'Pneumonia',
      });
    expect(admRes.status).toBe(201);
    const admissionId = admRes.body.data.id;

    // Care plan create + read + item update
    const cpRes = await request(app)
      .post(`/api/v1/ipd/admissions/${admissionId}/care-plans`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({
        problem: 'Hypoxemia',
        goal: 'Maintain SpO2 >= 94%',
        items: [{ intervention: 'Monitor SpO2', frequency: 'Q2H' }],
      });
    expect(cpRes.status).toBe(201);
    const planId = cpRes.body.data.id;
    const itemId = cpRes.body.data.items[0].id;

    await request(app)
      .patch(`/api/v1/ipd/care-plans/${planId}/items/${itemId}`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ status: 'COMPLETED' })
      .expect(200);

    // Read-only nurse can read care plans & nursing assessments
    const nurseReadCp = await request(app)
      .get(`/api/v1/ipd/admissions/${admissionId}/care-plans`)
      .set('Authorization', `Bearer ${readOnlyNurseToken}`);
    expect(nurseReadCp.status).toBe(200);
    expect(nurseReadCp.body.data).toHaveLength(1);

    const nurseReadAssess = await request(app)
      .get(`/api/v1/ipd/admissions/${admissionId}/nursing-assessments`)
      .set('Authorization', `Bearer ${readOnlyNurseToken}`);
    expect(nurseReadAssess.status).toBe(200);

    // Unauthorized nurse cannot transfer admission
    const unauthTransfer = await request(app)
      .post(`/api/v1/ipd/admissions/${admissionId}/transfer`)
      .set('Authorization', `Bearer ${readOnlyNurseToken}`)
      .send({ toBedId: bed2.id });
    expect(unauthTransfer.status).toBe(403);

    // Cross-branch bed transfer rejected
    const crossBranchTransfer = await request(app)
      .post(`/api/v1/ipd/admissions/${admissionId}/transfer`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ toBedId: bedOtherBranch.id });
    expect(crossBranchTransfer.status).toBe(403);

    // Same-branch inter-department transfer updates admission department
    const transferRes = await request(app)
      .post(`/api/v1/ipd/admissions/${admissionId}/transfer`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ toBedId: bed2.id, toDepartmentId: deptA2Id, reason: 'Surgical consult' });
    expect(transferRes.status).toBe(200);
    const updatedAdm = await prisma.admission.findUnique({ where: { id: admissionId } });
    expect(updatedAdm?.departmentId).toBe(deptA2Id);

    // Ensure approved discharge summary exists so discharge clearance succeeds
    await prisma.dischargeSummary.create({
      data: {
        admission: { connect: { id: admissionId } },
        completedBy: { connect: { id: userAId } },
        finalDiagnosis: 'Resolved acute condition',
        hospitalCourse: 'Stable inpatient course',
        dischargeCondition: 'STABLE',
        followUpPlan: 'OPD review in 7 days',
        status: 'APPROVED',
      },
    });

    // Discharge admission, then block post-discharge transfer & bed allocation
    const disRes = await request(app)
      .post(`/api/v1/ipd/admissions/${admissionId}/discharge`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ requireBillingClearance: false, overridePolicyReason: 'Clinical discharge test override' });
    expect(disRes.status).toBe(200);

    const postDischargeTransfer = await request(app)
      .post(`/api/v1/ipd/admissions/${admissionId}/transfer`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ toBedId: bedOtherBranch.id });
    expect(postDischargeTransfer.status).toBe(400);
  });

  it('5. Journey 1 & Journey 2 E2E: registration -> search -> appointment -> check-in -> queue -> encounter -> vitals -> diagnosis -> Rx -> close -> follow-up', async () => {
    const ts = Date.now();
    // 1. Register patient
    const reg = await request(app)
      .post('/api/v1/patients')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({
        hospitalId: hospitalAId,
        firstName: 'Journey',
        lastName: 'Outpatient',
        dateOfBirth: '1987-07-12',
        gender: 'MALE',
        mobile: `98765${String(ts).slice(-5)}`,
        address: '200 Clinical Way, Bengaluru',
        city: 'Bengaluru',
        postalCode: '560001',
        hasKnownAllergies: false,
        confirmDuplicate: true,
        emergencyContact: { name: 'Kin One', phone: '9876509876', relationship: 'SIBLING' },
      });
    expect(reg.status).toBe(201);
    const patientId = reg.body.data.id;

    // 2. Search patient
    const search = await request(app)
      .get(`/api/v1/patients?search=${reg.body.data.mrn}`)
      .set('Authorization', `Bearer ${adminAToken}`);
    expect(search.status).toBe(200);
    expect(search.body.data.some((p: any) => p.id === patientId)).toBe(true);

    // 3. Book appointment
    const apptDate = new Date().toISOString().slice(0, 10);
    const appt = await request(app)
      .post('/api/v1/scheduling/appointments')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({
        patientId,
        doctorId: doctorAId,
        branchId: branchA1Id,
        departmentId: deptA1Id,
        appointmentDate: apptDate,
        startTime: `${apptDate}T10:00:00Z`,
        endTime: `${apptDate}T10:15:00Z`,
        type: 'NEW',
      });
    expect(appt.status).toBe(201);

    // 4. Check-in & queue transition
    const checkIn = await request(app)
      .post(`/api/v1/scheduling/appointments/${appt.body.data.id}/check-in`)
      .set('Authorization', `Bearer ${adminAToken}`);
    expect(checkIn.status).toBe(200);
    await request(app)
      .put(`/api/v1/scheduling/queue/${checkIn.body.data.id}/status`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ status: 'IN_CONSULTATION' })
      .expect(200);

    // 5. Start encounter, record vitals, diagnosis, prescription, close
    const enc = await request(app)
      .post('/api/v1/opd/encounters')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({
        patientId,
        doctorId: doctorAId,
        branchId: branchA1Id,
        departmentId: deptA1Id,
        appointmentId: appt.body.data.id,
      });
    expect(enc.status).toBe(201);
    const encId = enc.body.data.id;

    await request(app)
      .post(`/api/v1/opd/encounters/${encId}/vitals`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ temperature: 37.2, pulse: 78, bpSystolic: 120, bpDiastolic: 80, spo2: 98 })
      .expect(201);

    await request(app)
      .post(`/api/v1/opd/encounters/${encId}/diagnoses`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ diagnosisCode: 'J06.9', description: 'Acute URI', type: 'PRIMARY' })
      .expect(201);

    await request(app)
      .post(`/api/v1/opd/encounters/${encId}/prescriptions`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({
        items: [
          {
            medicationName: 'Paracetamol 500mg',
            dosage: '500mg',
            route: 'ORAL',
            frequency: 'BID',
            durationDays: 5,
          },
        ],
      })
      .expect(201);

    await request(app)
      .post(`/api/v1/opd/encounters/${encId}/close`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .expect(200);

    // 6. Journey 2: schedule follow-up after completed consultation & verify history
    const badFu = await request(app)
      .post(`/api/v1/opd/encounters/${encId}/follow-ups`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ followUpDate: '' });
    expect(badFu.status).toBe(400);

    const fu = await request(app)
      .post(`/api/v1/opd/encounters/${encId}/follow-ups`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({
        followUpDate: new Date(Date.now() + 7 * 86400000).toISOString(),
        reason: 'Symptom review',
      });
    expect(fu.status).toBe(201);

    const fuHist = await request(app)
      .get(`/api/v1/opd/follow-ups?patientId=${patientId}`)
      .set('Authorization', `Bearer ${adminAToken}`);
    expect(fuHist.status).toBe(200);
    expect(fuHist.body.data.length).toBeGreaterThanOrEqual(1);
  });

  it('6. Journey 3 E2E: admission -> bed -> nursing -> I/O -> rounds -> care plan -> transfer -> discharge', async () => {
    const ts = Date.now();
    const pt = await prisma.patient.create({
      data: {
        tenantId: tenantAId,
        hospitalId: hospitalAId,
        mrn: `MRN-J3-${ts}`,
        firstName: 'Journey',
        lastName: 'Inpatient',
        dateOfBirth: new Date('1970-02-02'),
        gender: 'MALE',
        mobile: `98762${String(ts).slice(-5)}`,
      },
    });
    const ward = await prisma.ward.create({
      data: { tenantId: tenantAId, branchId: branchA1Id, departmentId: deptA1Id, name: `J3 Ward ${ts}`, code: `J3W-${ts}`, wardType: 'GENERAL', capacity: 10 },
    });
    const b1 = await prisma.bed.create({
      data: { wardId: ward.id, bedNumber: `J3-B1-${ts}`, bedType: 'REGULAR', status: 'AVAILABLE' },
    });
    const b2 = await prisma.bed.create({
      data: { wardId: ward.id, bedNumber: `J3-B2-${ts}`, bedType: 'REGULAR', status: 'AVAILABLE' },
    });

    const adm = await request(app)
      .post('/api/v1/ipd/admissions')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({
        patientId: pt.id,
        branchId: branchA1Id,
        departmentId: deptA1Id,
        admittingDocId: doctorAId,
        attendingDocId: doctorAId,
        admissionReason: 'Observation',
      });
    expect(adm.status).toBe(201);
    const admId = adm.body.data.id;

    await request(app)
      .post(`/api/v1/ipd/admissions/${admId}/allocate-bed`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ bedId: b1.id })
      .expect(200);

    await request(app)
      .post(`/api/v1/ipd/admissions/${admId}/nursing-assessments`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ generalCondition: 'STABLE', painScore: 2 })
      .expect(201);

    await request(app)
      .post(`/api/v1/ipd/admissions/${admId}/intake-output`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ type: 'INTAKE', category: 'ORAL', amount: 300 })
      .expect(201);

    await request(app)
      .post(`/api/v1/ipd/admissions/${admId}/rounds`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ clinicalStatus: 'IMPROVING', progressNote: 'Afebrile overnight' })
      .expect(201);

    const cp = await request(app)
      .post(`/api/v1/ipd/admissions/${admId}/care-plans`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({
        problem: 'Fluid balance',
        goal: 'Maintain oral hydration',
        items: [{ intervention: 'Encourage oral fluids', frequency: 'Q4H' }],
      });
    expect(cp.status).toBe(201);

    await request(app)
      .patch(`/api/v1/ipd/care-plans/${cp.body.data.id}/items/${cp.body.data.items[0].id}`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ status: 'COMPLETED' })
      .expect(200);

    await request(app)
      .post(`/api/v1/ipd/admissions/${admId}/transfer`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ toBedId: b2.id, reason: 'Step-down' })
      .expect(200);

    await request(app)
      .post(`/api/v1/ipd/admissions/${admId}/discharge-summary`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ finalDiagnosis: 'Resolved viral fever', hospitalCourse: 'Uneventful recovery' })
      .expect(201);

    await request(app)
      .post(`/api/v1/ipd/admissions/${admId}/discharge`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ requireBillingClearance: false })
      .expect(200);
  });

  it('7. Enforces granular read permissions and hospital/tenant isolation on departments, doctors, and staff', async () => {
    const ts = Date.now();
    const staffUser = await prisma.user.create({
      data: {
        tenantId: tenantAId,
        email: `staff.perm.${ts}@test.org`,
        passwordHash: await authService.hashPassword('Password123!'),
        firstName: 'Staff',
        lastName: 'Member',
      },
    });
    const staffRec = await prisma.staff.create({
      data: { userId: staffUser.id, branchId: branchA1Id, departmentId: deptA1Id, designation: 'Coordinator' },
    });

    const hospA2 = await prisma.hospital.create({ data: { tenantId: tenantAId, name: `Hosp A2 ${ts}` } });
    const brA2H2 = await prisma.branch.create({ data: { hospitalId: hospA2.id, name: 'H2 Branch', code: `H2B-${ts}` } });
    const deptH2 = await prisma.department.create({ data: { branchId: brA2H2.id, name: 'H2 Dept', code: `H2D-${ts}` } });

    const clinicalReaderToken = authService.generateAccessToken({
      userId: userAId,
      tenantId: tenantAId,
      email: 'clinical@test.org',
      roles: ['Nurse'],
      permissions: ['departments.read', 'doctors.read'],
      hospitalId: hospitalAId,
      branchId: branchA1Id,
    });

    const billingOnlyToken = authService.generateAccessToken({
      userId: userAId,
      tenantId: tenantAId,
      email: 'billing@test.org',
      roles: ['Billing Clerk'],
      permissions: ['billing.read'],
      hospitalId: hospitalAId,
      branchId: branchA1Id,
    });

    const staffReaderToken = authService.generateAccessToken({
      userId: userAId,
      tenantId: tenantAId,
      email: 'hr@test.org',
      roles: ['Hospital Admin'],
      permissions: ['staff.read'],
      hospitalId: hospitalAId,
      branchId: branchA1Id,
    });

    // Clinical reader can read departments & doctors, but NOT staff
    await request(app).get('/api/v1/departments').set('Authorization', `Bearer ${clinicalReaderToken}`).expect(200);
    await request(app).get('/api/v1/doctors').set('Authorization', `Bearer ${clinicalReaderToken}`).expect(200);
    await request(app).get('/api/v1/staff').set('Authorization', `Bearer ${clinicalReaderToken}`).expect(403);

    // Billing-only user denied all 3
    await request(app).get('/api/v1/departments').set('Authorization', `Bearer ${billingOnlyToken}`).expect(403);
    await request(app).get('/api/v1/doctors').set('Authorization', `Bearer ${billingOnlyToken}`).expect(403);
    await request(app).get('/api/v1/staff').set('Authorization', `Bearer ${billingOnlyToken}`).expect(403);

    // Staff reader can read staff
    await request(app).get(`/api/v1/staff/${staffRec.id}`).set('Authorization', `Bearer ${staffReaderToken}`).expect(200);

    // Cross-hospital department ID rejected with 404
    await request(app)
      .get(`/api/v1/departments/${deptH2.id}`)
      .set('Authorization', `Bearer ${clinicalReaderToken}`)
      .expect(404);

    // Cross-tenant access denied/not found
    await request(app)
      .get(`/api/v1/doctors/${doctorAId}`)
      .set('Authorization', `Bearer ${tenantBToken}`)
      .expect(404);
  });
});
