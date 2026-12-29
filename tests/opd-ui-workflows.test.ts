import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { prisma } from '../packages/database/src/index';
import { authService } from '../apps/api/src/services/authService';

describe('Agent 3: OPD Scheduling, Queue & Consultation Workflows', () => {
  let tokenA: string;
  let tokenB: string;
  let limitedToken: string;

  let tenantAId: string;
  let branchAId: string;
  let deptAId: string;
  let doctorAId: string;
  let patientAId: string;

  let appointmentId: string;
  let queueItemId: string;
  let encounterId: string;

  beforeAll(async () => {
    const suffix = Date.now().toString();

    const tenantA = await prisma.tenant.create({
      data: { name: `OPD WF Tenant A ${suffix}`, code: `OPD-WFA-${suffix}` },
    });
    tenantAId = tenantA.id;

    const tenantB = await prisma.tenant.create({
      data: { name: `OPD WF Tenant B ${suffix}`, code: `OPD-WFB-${suffix}` },
    });

    for (const tid of [tenantAId, tenantB.id]) {
      await prisma.tenantEntitlement.createMany({
        data: [
          { tenantId: tid, moduleId: 'patients', enabled: true },
          { tenantId: tid, moduleId: 'scheduling', enabled: true },
          { tenantId: tid, moduleId: 'opd', enabled: true },
        ],
      });
    }

    const hospA = await prisma.hospital.create({
      data: { tenantId: tenantAId, name: `Hospital A ${suffix}` },
    });
    const branchA = await prisma.branch.create({
      data: { hospitalId: hospA.id, name: 'Main Branch A', code: `BRA-${suffix}` },
    });
    branchAId = branchA.id;
    const deptA = await prisma.department.create({
      data: { branchId: branchAId, name: 'General Medicine', code: `GEN-${suffix}` },
    });
    deptAId = deptA.id;

    const hospB = await prisma.hospital.create({
      data: { tenantId: tenantB.id, name: `Hospital B ${suffix}` },
    });
    const branchB = await prisma.branch.create({
      data: { hospitalId: hospB.id, name: 'Main Branch B', code: `BRB-${suffix}` },
    });

    const pwHash = await authService.hashPassword('Password123!');

    const userA = await prisma.user.create({
      data: {
        tenantId: tenantAId,
        email: `doc.a.${suffix}@test.local`,
        passwordHash: pwHash,
        firstName: 'Arun',
        lastName: 'Kumar',
      },
    });
    const staffA = await prisma.staff.create({
      data: { userId: userA.id, branchId: branchAId, departmentId: deptAId, designation: 'Consultant' },
    });
    const docA = await prisma.doctor.create({
      data: {
        userId: userA.id,
        staffId: staffA.id,
        branchId: branchAId,
        departmentId: deptAId,
        specialization: 'General Medicine',
      },
    });
    doctorAId = docA.id;

    const limitedUser = await prisma.user.create({
      data: {
        tenantId: tenantAId,
        email: `limited.${suffix}@test.local`,
        passwordHash: pwHash,
        firstName: 'Limited',
        lastName: 'User',
      },
    });

    const userB = await prisma.user.create({
      data: {
        tenantId: tenantB.id,
        email: `admin.b.${suffix}@test.local`,
        passwordHash: pwHash,
        firstName: 'Admin',
        lastName: 'B',
      },
    });

    const patientA = await prisma.patient.create({
      data: {
        tenantId: tenantAId,
        hospitalId: hospA.id,
        mrn: `MRN-WF-${suffix}`,
        firstName: 'Priya',
        lastName: 'Sharma',
        dateOfBirth: new Date('1992-05-10'),
        gender: 'FEMALE',
        mobile: '9876543210',
      },
    });
    patientAId = patientA.id;

    await prisma.patientAllergy.create({
      data: {
        patientId: patientAId,
        allergen: 'Penicillin',
        severity: 'SEVERE',
        status: 'ACTIVE',
        recordedById: userA.id,
      },
    });

    tokenA = authService.generateAccessToken({
      userId: userA.id,
      tenantId: tenantAId,
      hospitalId: hospA.id,
      branchId: branchAId,
      email: userA.email,
      roles: ['Doctor'],
      permissions: [
        'patients.read',
        'scheduling.appointments.read',
        'scheduling.appointments.create',
        'scheduling.appointments.update',
        'scheduling.queue.read',
        'scheduling.queue.manage',
        'opd.consultation.read',
        'opd.consultation.create',
        'opd.consultation.update',
        'opd.prescriptions.create',
      ],
    });

    limitedToken = authService.generateAccessToken({
      userId: limitedUser.id,
      tenantId: tenantAId,
      hospitalId: hospA.id,
      branchId: branchAId,
      email: limitedUser.email,
      roles: ['Viewer'],
      permissions: ['scheduling.appointments.read'],
    });

    tokenB = authService.generateAccessToken({
      userId: userB.id,
      tenantId: tenantB.id,
      hospitalId: hospB.id,
      branchId: branchB.id,
      email: userB.email,
      roles: ['Hospital Admin'],
      permissions: ['*'],
    });
  });

  it('rejects unauthenticated and unauthorized appointment creation', async () => {
    const noAuth = await request(app).get('/api/v1/scheduling/appointments');
    expect(noAuth.status).toBe(401);

    const noPerm = await request(app)
      .post('/api/v1/scheduling/appointments')
      .set('Authorization', `Bearer ${limitedToken}`)
      .send({
        patientId: patientAId,
        doctorId: doctorAId,
        departmentId: deptAId,
        branchId: branchAId,
        appointmentDate: '2026-12-20',
        startTime: '2026-12-20T09:00:00.000Z',
        endTime: '2026-12-20T09:15:00.000Z',
      });
    expect(noPerm.status).toBe(403);
  });

  it('rejects invalid appointment data (missing patientId / invalid time range)', async () => {
    const res = await request(app)
      .post('/api/v1/scheduling/appointments')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        doctorId: doctorAId,
        departmentId: deptAId,
        branchId: branchAId,
        appointmentDate: '2026-12-20',
        startTime: '2026-12-20T09:30:00.000Z',
        endTime: '2026-12-20T09:00:00.000Z',
      });
    expect(res.status).toBe(400);
  });

  it('creates appointment, lists with filters, checks in, and blocks duplicate check-in', async () => {
    let start = new Date(Date.now() + 2 * 60 * 60 * 1000);
    const startIstHour = new Date(start.getTime() + 5.5 * 60 * 60 * 1000).getUTCHours();
    if (startIstHour === 13) {
      start = new Date(start.getTime() + 60 * 60 * 1000);
    }
    const end = new Date(start.getTime() + 15 * 60 * 1000);
    const apptDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(start);
    const createRes = await request(app)
      .post('/api/v1/scheduling/appointments')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        patientId: patientAId,
        doctorId: doctorAId,
        departmentId: deptAId,
        branchId: branchAId,
        appointmentDate: apptDate,
        startTime: start.toISOString(),
        endTime: end.toISOString(),
        type: 'NEW',
        reason: 'Fever and cough',
      });
    expect(createRes.status).toBe(201);
    expect(createRes.body.data.status).toBe('SCHEDULED');
    appointmentId = createRes.body.data.id;

    const listRes = await request(app)
      .get(`/api/v1/scheduling/appointments?doctorId=${doctorAId}&status=SCHEDULED`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.some((a: any) => a.id === appointmentId)).toBe(true);

    const checkInRes = await request(app)
      .post(`/api/v1/scheduling/appointments/${appointmentId}/check-in`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({});
    expect(checkInRes.status).toBe(200);
    expect(checkInRes.body.data.queueNumber).toBeTruthy();
    queueItemId = checkInRes.body.data.id;

    const dupCheckIn = await request(app)
      .post(`/api/v1/scheduling/appointments/${appointmentId}/check-in`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({});
    expect(dupCheckIn.status).toBe(409);
  });

  it('enforces valid queue transitions and rejects invalid IN_CONSULTATION -> NO_SHOW', async () => {
    const called = await request(app)
      .put(`/api/v1/scheduling/queue/${queueItemId}/status`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ status: 'CALLED' });
    expect(called.status).toBe(200);
    expect(called.body.data.status).toBe('CALLED');

    const inConsult = await request(app)
      .put(`/api/v1/scheduling/queue/${queueItemId}/status`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ status: 'IN_CONSULTATION' });
    expect(inConsult.status).toBe(200);
    expect(inConsult.body.data.status).toBe('IN_CONSULTATION');

    const invalidNoShow = await request(app)
      .put(`/api/v1/scheduling/queue/${queueItemId}/status`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ status: 'NO_SHOW' });
    expect(invalidNoShow.status).toBe(400);
  });

  it('runs full consultation, enforces allergy check, completes encounter, and blocks edits after close', async () => {
    const startRes = await request(app)
      .post('/api/v1/opd/encounters')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        patientId: patientAId,
        doctorId: doctorAId,
        branchId: branchAId,
        departmentId: deptAId,
        appointmentId,
        type: 'OPD',
      });
    expect(startRes.status).toBe(201);
    encounterId = startRes.body.data.id;

    const getRes = await request(app)
      .get(`/api/v1/opd/encounters/${encounterId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(getRes.status).toBe(200);
    // Regression check (Finding A): patientBanner.name must be interpolated, not literal ${...}
    expect(getRes.body.data.patientBanner.name).toBe('Priya Sharma');
    expect(getRes.body.data.patientBanner.name).not.toContain('${');

    const vitalsRes = await request(app)
      .post(`/api/v1/opd/encounters/${encounterId}/vitals`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ bpSystolic: 120, bpDiastolic: 80, pulse: 76, spo2: 98 });
    expect(vitalsRes.status).toBe(201);

    const soapRes = await request(app)
      .post(`/api/v1/opd/encounters/${encounterId}/soap`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        chiefComplaint: 'Fever for 2 days',
        examinationFindings: 'Throat mild erythema',
        assessmentPlan: 'Supportive care',
      });
    expect(soapRes.status).toBe(200);

    const diagRes = await request(app)
      .post(`/api/v1/opd/encounters/${encounterId}/diagnoses`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ diagnosisCode: 'J06.9', description: 'Upper respiratory infection', type: 'PRIMARY' });
    expect(diagRes.status).toBe(201);

    const conflictRx = await request(app)
      .post(`/api/v1/opd/encounters/${encounterId}/prescriptions`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        items: [
          {
            medicationName: 'Amoxicillin 500mg',
            dosage: '1 tab',
            frequency: 'TID',
            duration: '5 days',
          },
        ],
      });
    expect(conflictRx.status).toBe(400);
    expect(conflictRx.body.error.code).toBe('DRUG_ALLERGY_CONFLICT');

    const closeRes = await request(app)
      .post(`/api/v1/opd/encounters/${encounterId}/close`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({});
    expect(closeRes.status).toBe(200);
    expect(closeRes.body.data.status).toBe('COMPLETED');
    // Regression check (Finding B): chargeAmount matches unitPrice (150.0) * quantity (1)
    expect(closeRes.body.data.chargeAmount).toBe(150);

    // Verify DB state after close: encounter, appointment, and queue are COMPLETED
    const [dbEncounter, dbAppointment, dbQueue] = await Promise.all([
      prisma.encounter.findUnique({ where: { id: encounterId } }),
      prisma.appointment.findUnique({ where: { id: appointmentId } }),
      prisma.queue.findUnique({ where: { id: queueItemId } }),
    ]);
    expect(dbEncounter?.status).toBe('COMPLETED');
    expect(dbEncounter?.endTime).toBeTruthy();
    expect(dbAppointment?.status).toBe('COMPLETED');
    expect(dbQueue?.status).toBe('COMPLETED');

    const dupClose = await request(app)
      .post(`/api/v1/opd/encounters/${encounterId}/close`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({});
    expect(dupClose.status).toBe(400);
    expect(dupClose.body.error.code).toBe('ENCOUNTER_ALREADY_CLOSED');

    const editClosedVitals = await request(app)
      .post(`/api/v1/opd/encounters/${encounterId}/vitals`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ pulse: 80 });
    expect(editClosedVitals.status).toBe(400);
    expect(editClosedVitals.body.error.code).toBe('ENCOUNTER_CLOSED');
  });

  it('normalizes queue date safely for YYYY-MM-DD, IST offset, undefined, and rejects invalid dates', async () => {
    const today = new Date().toISOString().slice(0, 10);

    const ymdRes = await request(app)
      .get(`/api/v1/scheduling/queue?date=${today}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(ymdRes.status).toBe(200);
    expect(ymdRes.body.data.some((q: any) => q.id === queueItemId)).toBe(true);

    const istRes = await request(app)
      .get(`/api/v1/scheduling/queue?date=${encodeURIComponent(`${today}T08:30:00+05:30`)}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(istRes.status).toBe(200);
    expect(istRes.body.data.some((q: any) => q.id === queueItemId)).toBe(true);

    // Crossing UTC calendar-day boundary: 01:30 +05:30 is 20:00 UTC of the previous day
    const istCrossRes = await request(app)
      .get(`/api/v1/scheduling/queue?date=${encodeURIComponent(`${today}T01:30:00+05:30`)}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(istCrossRes.status).toBe(200);
    expect(istCrossRes.body.data.some((q: any) => q.id === queueItemId)).toBe(false);

    const undefRes = await request(app)
      .get('/api/v1/scheduling/queue?date=undefined')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(undefRes.status).toBe(200);

    const badRes = await request(app)
      .get('/api/v1/scheduling/queue?date=not-a-date')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(badRes.status).toBe(400);
  });

  it('blocks cross-tenant access and cross-tenant x-branch-id spoofing', async () => {
    const crossEncounter = await request(app)
      .get(`/api/v1/opd/encounters/${encounterId}`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect([403, 404]).toContain(crossEncounter.status);

    const crossBranch = await request(app)
      .get('/api/v1/scheduling/appointments')
      .set('Authorization', `Bearer ${tokenB}`)
      .set('x-branch-id', branchAId);
    expect(crossBranch.status).toBe(403);
  });
});
