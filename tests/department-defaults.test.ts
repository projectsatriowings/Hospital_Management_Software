import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { prisma } from '../packages/database/src/index';
import { authService } from '../apps/api/src/services/authService';

describe('Department Defaults, Doctor Department Validation & Analytics Filtering', () => {
  let tenantId: string;
  let hospitalId: string;
  let branchId: string;
  let adminToken: string;
  let genDeptId: string;
  let qaDeptId: string;
  let doctorRoleId: string;

  beforeAll(async () => {
    const uniq = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const tenant = await prisma.tenant.create({
      data: { name: `Dept Defaults Tenant ${uniq}`, code: `DDT-${uniq}`, status: 'ACTIVE' },
    });
    tenantId = tenant.id;

    await prisma.tenantEntitlement.createMany({
      data: [
        { tenantId, moduleId: 'analytics', enabled: true },
        { tenantId, moduleId: 'scheduling', enabled: true },
        { tenantId, moduleId: 'patients', enabled: true },
      ],
    });

    const hospital = await prisma.hospital.create({
      data: { tenantId, name: `Dept Defaults Hospital ${uniq}`, isActive: true },
    });
    hospitalId = hospital.id;

    const branch = await prisma.branch.create({
      data: { hospitalId, name: 'Main Branch', code: `MB-${uniq}`, isActive: true },
    });
    branchId = branch.id;

    const [genDept, qaDept] = await Promise.all([
      prisma.department.create({
        data: { branchId, name: 'General Medicine', code: 'GEN', type: 'CLINICAL', isActive: true },
      }),
      prisma.department.create({
        data: { branchId, name: 'QA Diagnostics', code: 'QAD', type: 'CLINICAL', isActive: true },
      }),
    ]);
    genDeptId = genDept.id;
    qaDeptId = qaDept.id;

    let docRole = await prisma.role.findFirst({ where: { tenantId, name: 'Doctor' } });
    if (!docRole) {
      docRole = await prisma.role.create({ data: { tenantId, name: 'Doctor', description: 'Doctor role' } });
    }
    doctorRoleId = docRole.id;

    const adminUser = await prisma.user.create({
      data: {
        tenantId,
        email: `admin-${uniq}@dept.test`,
        passwordHash: 'hash',
        firstName: 'Admin',
        lastName: 'User',
        isActive: true,
      },
    });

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

  it('requires departmentId when creating a user with Doctor role', async () => {
    const res = await request(app)
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        firstName: 'Test',
        lastName: 'Doctor',
        email: `doc-nodept-${Date.now()}@dept.test`,
        password: 'Password123!',
        branchId,
        roleIds: [doctorRoleId],
      });
    expect(res.status).toBe(400);
    expect(res.body.error?.code).toBe('DEPARTMENT_REQUIRED');
  });

  it('requires departmentId when creating a doctor via POST /api/v1/doctors', async () => {
    const plainUser = await prisma.user.create({
      data: {
        tenantId,
        email: `plain-${Date.now()}@dept.test`,
        passwordHash: 'hash',
        firstName: 'Plain',
        lastName: 'User',
        isActive: true,
      },
    });
    const res = await request(app)
      .post('/api/v1/doctors')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        userId: plainUser.id,
        branchId,
        specialization: 'General Medicine',
      });
    expect(res.status).toBe(400);
  });

  it('returns all active departments including QA department from GET /api/v1/departments', async () => {
    const res = await request(app)
      .get('/api/v1/departments')
      .set('Authorization', `Bearer ${adminToken}`)
      .query({ branchId });
    expect(res.status).toBe(200);
    const ids = (res.body.data || []).map((d: any) => d.id);
    expect(ids).toContain(genDeptId);
    expect(ids).toContain(qaDeptId);
  });

  it('filters analytics executive metrics by departmentId', async () => {
    const patient = await prisma.patient.create({
      data: {
        tenantId,
        hospitalId,
        mrn: `MRN-AN-${Date.now()}`,
        firstName: 'Ana',
        lastName: 'Patient',
        dateOfBirth: new Date('1990-01-01'),
        gender: 'FEMALE',
        mobile: '+919999999999',
      },
    });
    const docUser = await prisma.user.create({
      data: {
        tenantId,
        email: `doc-an-${Date.now()}@dept.test`,
        passwordHash: 'hash',
        firstName: 'Doc',
        lastName: 'Gen',
        isActive: true,
      },
    });
    const doc = await prisma.doctor.create({
      data: {
        userId: docUser.id,
        branchId,
        departmentId: genDeptId,
        licenseNumber: `LIC-AN-${Date.now()}`,
      },
    });
    await prisma.appointment.create({
      data: {
        tenantId,
        branchId,
        patientId: patient.id,
        doctorId: doc.id,
        departmentId: genDeptId,
        appointmentDate: new Date(),
        startTime: new Date(),
        endTime: new Date(Date.now() + 900_000),
        status: 'SCHEDULED',
        type: 'NEW',
      },
    });

    const [allRes, genRes, qaRes] = await Promise.all([
      request(app).get('/api/v1/analytics/executive').set('Authorization', `Bearer ${adminToken}`),
      request(app)
        .get('/api/v1/analytics/executive')
        .set('Authorization', `Bearer ${adminToken}`)
        .query({ departmentId: genDeptId }),
      request(app)
        .get('/api/v1/analytics/executive')
        .set('Authorization', `Bearer ${adminToken}`)
        .query({ departmentId: qaDeptId }),
    ]);

    expect(allRes.status).toBe(200);
    expect(genRes.status).toBe(200);
    expect(qaRes.status).toBe(200);
    expect(genRes.body.data.hospitalOverview.appointmentsCount).toBe(1);
    expect(qaRes.body.data.hospitalOverview.appointmentsCount).toBe(0);
  });
});
