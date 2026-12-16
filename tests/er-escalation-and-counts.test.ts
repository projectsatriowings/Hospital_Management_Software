import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { prisma } from '../packages/database/src/index';
import { authService } from '../apps/api/src/services/authService';

describe('ER Wait Escalation, Dashboard Counts & Department Doctor Counts', () => {
  let tenantId: string;
  let hospitalId: string;
  let branchId: string;
  let deptId: string;
  let adminUserId: string;
  let patientId: string;
  let doctorId: string;
  let adminToken: string;

  beforeAll(async () => {
    const uniq = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const tenant = await prisma.tenant.create({
      data: { name: `ER Escalation Tenant ${uniq}`, code: `ERE-${uniq}`, status: 'ACTIVE' },
    });
    tenantId = tenant.id;

    await prisma.tenantEntitlement.createMany({
      data: [
        { tenantId, moduleId: 'emergency', enabled: true },
        { tenantId, moduleId: 'patients', enabled: true },
        { tenantId, moduleId: 'laboratory', enabled: true },
        { tenantId, moduleId: 'analytics', enabled: true },
      ],
    });

    const hospital = await prisma.hospital.create({
      data: { tenantId, name: `ER Escalation Hospital ${uniq}`, isActive: true },
    });
    hospitalId = hospital.id;

    const branch = await prisma.branch.create({
      data: { hospitalId, name: 'Main Branch', code: `MB-${uniq}`, isActive: true },
    });
    branchId = branch.id;

    const dept = await prisma.department.create({
      data: { branchId, name: 'General Medicine', code: 'GEN', type: 'CLINICAL', isActive: true },
    });
    deptId = dept.id;

    const adminUser = await prisma.user.create({
      data: {
        tenantId,
        email: `admin-${uniq}@er.test`,
        passwordHash: 'hash',
        firstName: 'Admin',
        lastName: 'User',
        isActive: true,
      },
    });
    adminUserId = adminUser.id;

    const docUser = await prisma.user.create({
      data: {
        tenantId,
        email: `doc-${uniq}@er.test`,
        passwordHash: 'hash',
        firstName: 'Doctor',
        lastName: 'One',
        isActive: true,
      },
    });
    const doctor = await prisma.doctor.create({
      data: {
        userId: docUser.id,
        branchId,
        departmentId: deptId,
        licenseNumber: `LIC-ER-${uniq}`,
        isActive: true,
      },
    });
    doctorId = doctor.id;

    const patient = await prisma.patient.create({
      data: {
        tenantId,
        hospitalId,
        mrn: `MRN-ER-${uniq}`,
        firstName: 'Emergency',
        lastName: 'Patient',
        dateOfBirth: new Date('1988-05-10'),
        gender: 'MALE',
        mobile: '+919876543210',
      },
    });
    patientId = patient.id;

    adminToken = authService.generateAccessToken({
      userId: adminUser.id,
      tenantId,
      email: adminUser.email,
      roles: ['HospitalAdmin'],
      permissions: ['*'],
      hospitalId,
      branchId,
    });
  });

  it('flags breached ER wait times and escalation level on GET /api/v1/emergency/board', async () => {
    const startedAgo = new Date(Date.now() - 45 * 60_000); // 45 mins ago (> 30m YELLOW threshold)
    const enc = await prisma.encounter.create({
      data: {
        tenantId,
        hospitalId,
        branchId,
        patientId,
        doctorId,
        departmentId: deptId,
        type: 'EMERGENCY',
        status: 'OPEN',
        startTime: startedAgo,
      },
    });
    await prisma.triageAssessment.create({
      data: {
        encounter: { connect: { id: enc.id } },
        triageNurse: { connect: { id: adminUserId } },
        priority: 'YELLOW',
        chiefComplaint: 'High fever and dehydration',
        consciousness: 'ALERT',
        painScore: 5,
        arrivalMode: 'WALK_IN',
      },
    });

    const res = await request(app)
      .get('/api/v1/emergency/board')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.counts.breachedCount).toBeGreaterThanOrEqual(1);
    const card = res.body.data.patients.find((p: any) => p.encounterId === enc.id);
    expect(card).toBeDefined();
    expect(card.waitThresholdMinutes).toBe(30);
    expect(card.waitBreached).toBe(true);
    expect(['BREACHED', 'CRITICAL']).toContain(card.escalationLevel);
  });

  it('includes newly created patients and pending lab orders in GET /api/v1/analytics/my-day', async () => {
    const enc = await prisma.encounter.create({
      data: {
        tenantId,
        hospitalId,
        branchId,
        patientId,
        doctorId,
        departmentId: deptId,
        type: 'OPD',
        status: 'OPEN',
        startTime: new Date(),
      },
    });
    await prisma.investigationOrder.create({
      data: {
        tenantId,
        patientId,
        encounterId: enc.id,
        doctorId,
        departmentId: deptId,
        priority: 'ROUTINE',
        items: {
          create: [
            {
              testCode: 'CBC',
              testName: 'Complete Blood Count',
              category: 'LABORATORY',
              status: 'ORDERED',
            },
          ],
        },
      },
    });

    const res = await request(app)
      .get('/api/v1/analytics/my-day')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    const sections = res.body.data.sections || [];
    const patientsSec = sections.find((s: any) => s.id === 'patients');
    const labSec = sections.find((s: any) => s.id === 'laboratory');
    expect(patientsSec?.items?.find((i: any) => i.label === 'New patients today')?.value).toBeGreaterThanOrEqual(1);
    expect(labSec?.items?.find((i: any) => i.label === 'Samples to collect')?.value).toBeGreaterThanOrEqual(1);
  });

  it('returns accurate active doctorCount per department from GET /api/v1/departments', async () => {
    const res = await request(app)
      .get('/api/v1/departments')
      .set('Authorization', `Bearer ${adminToken}`)
      .query({ branchId });
    expect(res.status).toBe(200);
    const gen = res.body.data.find((d: any) => d.id === deptId);
    expect(gen).toBeDefined();
    expect(gen.doctorCount).toBe(1);
  });
});
