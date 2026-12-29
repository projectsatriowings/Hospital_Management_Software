import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { prisma } from '../packages/database/src/index';
import { authService } from '../apps/api/src/services/authService';
import { standardRolePermissionKeys } from '../apps/api/src/utils/standardRoles';

describe('Radiology Worklist: Doctor Order -> Radiographer Perform, Report, Sign', () => {
  let tenantId: string;
  let hospitalId: string;
  let branchId: string;
  let departmentId: string;
  let doctorId: string;
  let patientId: string;
  let doctorToken: string;
  let radiographerToken: string;

  beforeAll(async () => {
    const ts = Date.now();
    const tenant = await prisma.tenant.create({
      data: { name: `Rad E2E ${ts}`, code: `RADE2E-${ts}`, isActive: true, status: 'ACTIVE' },
    });
    tenantId = tenant.id;

    for (const mod of ['foundation', 'patients', 'opd', 'radiology', 'billing']) {
      await prisma.tenantEntitlement.create({ data: { tenantId, moduleId: mod, enabled: true } });
    }

    const hospital = await prisma.hospital.create({ data: { tenantId, name: `Rad Hosp ${ts}` } });
    hospitalId = hospital.id;
    const branch = await prisma.branch.create({ data: { hospitalId, name: 'Main', code: `RM-${ts}` } });
    branchId = branch.id;
    const dept = await prisma.department.create({ data: { branchId, name: 'Radiology', code: `RAD-${ts}` } });
    departmentId = dept.id;

    const pwHash = await authService.hashPassword('Test@12345');

    const docPerms = standardRolePermissionKeys('Doctor') || [];
    const docUser = await prisma.user.create({
      data: { tenantId, email: `doc-${ts}@rade2e.test`, passwordHash: pwHash, firstName: 'Dr', lastName: 'Clinician', isActive: true },
    });
    doctorToken = authService.generateAccessToken({
      userId: docUser.id,
      tenantId,
      email: docUser.email,
      roles: ['Doctor'],
      permissions: docPerms,
    });
    const doc = await prisma.doctor.create({
      data: { userId: docUser.id, branchId, departmentId, specialization: 'General Medicine' },
    });
    doctorId = doc.id;

    const radPerms = standardRolePermissionKeys('Lab Technician') || [];
    const radUser = await prisma.user.create({
      data: { tenantId, email: `rad-${ts}@rade2e.test`, passwordHash: pwHash, firstName: 'Riya', lastName: 'LabTech', isActive: true },
    });
    radiographerToken = authService.generateAccessToken({
      userId: radUser.id,
      tenantId,
      email: radUser.email,
      roles: ['Lab Technician'],
      permissions: radPerms,
    });

    const patient = await prisma.patient.create({
      data: {
        tenantId,
        hospitalId,
        mrn: `MRN-RAD-${ts}`,
        firstName: 'Kiran',
        lastName: 'Patel',
        mobile: '9876501234',
        dateOfBirth: new Date('1990-01-15T00:00:00.000Z'),
        gender: 'MALE',
        status: 'ACTIVE',
      },
    });
    patientId = patient.id;
  });

  afterAll(async () => {
    if (!tenantId) return;
    await prisma.radiologyReport.deleteMany({ where: { study: { tenantId } } }).catch(() => {});
    await prisma.radiologyImage.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.radiologyStudy.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.investigationOrderItem.deleteMany({ where: { order: { tenantId } } }).catch(() => {});
    await prisma.investigationOrder.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.billItem.deleteMany({ where: { bill: { tenantId } } }).catch(() => {});
    await prisma.bill.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.encounter.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.auditLog.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.patient.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.doctor.deleteMany({ where: { user: { tenantId } } }).catch(() => {});
    await prisma.user.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.department.deleteMany({ where: { branch: { hospital: { tenantId } } } }).catch(() => {});
    await prisma.branch.deleteMany({ where: { hospital: { tenantId } } }).catch(() => {});
    await prisma.hospital.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.tenantEntitlement.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {});
  });

  it('Doctor orders Chest X-Ray -> Radiographer sees it in worklist, performs, reports, and signs', async () => {
    // 1. Doctor orders Chest X-Ray
    const orderRes = await request(app)
      .post('/api/v1/radiology/orders')
      .set('Authorization', `Bearer ${doctorToken}`)
      .send({
        patientId,
        doctorId,
        modality: 'X-RAY',
        bodyPart: 'Chest',
        priority: 'URGENT',
        clinicalIndication: 'Persistent cough',
      });

    expect(orderRes.status).toBe(201);
    const createdStudy = orderRes.body.data?.studies?.[0];
    expect(createdStudy?.id).toBeTruthy();

    // 2. Radiographer fetches worklist and sees the ordered Chest X-Ray with patient, modality, priority, status, orderedAtIST
    const wlRes = await request(app)
      .get('/api/v1/radiology/worklist')
      .set('Authorization', `Bearer ${radiographerToken}`);

    expect(wlRes.status).toBe(200);
    expect(wlRes.body.success).toBe(true);
    const found = wlRes.body.data.find((s: any) => s.id === createdStudy.id);
    expect(found).toBeTruthy();
    expect(found.patient?.firstName).toBe('Kiran');
    expect(found.patient?.lastName).toBe('Patel');
    expect(found.modality).toBe('X-RAY');
    expect(found.priority).toBe('URGENT');
    expect(found.status).toBe('SCHEDULED');
    expect(found.orderedAtIST).toMatch(/IST$/);

    // 3. Radiographer performs study
    const performRes = await request(app)
      .post(`/api/v1/radiology/studies/${createdStudy.id}/perform`)
      .set('Authorization', `Bearer ${radiographerToken}`);
    expect(performRes.status).toBe(200);
    expect(performRes.body.data.status).toBe('IN_PROGRESS');

    // 4. Radiographer submits report
    const reportRes = await request(app)
      .post(`/api/v1/radiology/studies/${createdStudy.id}/report`)
      .set('Authorization', `Bearer ${radiographerToken}`)
      .send({
        indication: 'Persistent cough',
        technique: 'PA view',
        findings: 'Clear lung fields, normal heart size.',
        impression: 'Normal chest radiograph.',
        noImageAttestation: true,
      });
    expect(reportRes.status).toBe(200);
    expect(reportRes.body.data.status).toBe('REPORTED');

    // 5. Doctor signs & verifies report
    const verifyRes = await request(app)
      .post(`/api/v1/radiology/studies/${createdStudy.id}/verify`)
      .set('Authorization', `Bearer ${doctorToken}`)
      .send({ noImageAttestation: true });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.data.status).toBe('VERIFIED');

    // 6. Worklist reflects VERIFIED status & report details
    const wlAfterRes = await request(app)
      .get('/api/v1/radiology/worklist')
      .set('Authorization', `Bearer ${radiographerToken}`);
    expect(wlAfterRes.status).toBe(200);
    const verifiedStudy = wlAfterRes.body.data.find((s: any) => s.id === createdStudy.id);
    expect(verifiedStudy.status).toBe('VERIFIED');
    expect(verifiedStudy.report?.status).toBe('VERIFIED');
    expect(verifiedStudy.report?.verifiedAt).toBeTruthy();
    expect(verifiedStudy.report?.verifiedByName).toBe('Dr Clinician');
  }, 60_000);
});
