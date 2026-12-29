import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { prisma } from '../packages/database/src/index';
import { authService } from '../apps/api/src/services/authService';
import { standardRolePermissionKeys } from '../apps/api/src/utils/standardRoles';

describe('Small Correctness Batch: ER Complaint & IPD MAR IST Schedule', () => {
  let tenantId: string;
  let hospitalId: string;
  let branchId: string;
  let departmentId: string;
  let wardId: string;
  let bedId: string;
  let doctorId: string;
  let doctorToken: string;
  let nurseToken: string;

  beforeAll(async () => {
    const ts = Date.now();
    const tenant = await prisma.tenant.create({
      data: { name: `SCB ${ts}`, code: `SCB-${ts}`, isActive: true, status: 'ACTIVE' },
    });
    tenantId = tenant.id;

    for (const mod of ['foundation', 'patients', 'opd', 'ipd', 'emergency']) {
      await prisma.tenantEntitlement.create({ data: { tenantId, moduleId: mod, enabled: true } });
    }

    const hospital = await prisma.hospital.create({ data: { tenantId, name: `SCB Hosp ${ts}` } });
    hospitalId = hospital.id;
    const branch = await prisma.branch.create({ data: { hospitalId, name: 'Main', code: `SB-${ts}` } });
    branchId = branch.id;
    const dept = await prisma.department.create({ data: { branchId, name: 'General Medicine', code: `SGM-${ts}` } });
    departmentId = dept.id;
    const ward = await prisma.ward.create({ data: { tenantId, branchId, name: 'SCB Ward', code: `SW-${ts}`, wardType: 'GENERAL', capacity: 10 } });
    wardId = ward.id;
    const bed = await prisma.bed.create({ data: { wardId, bedNumber: `SBED-${ts}`, bedType: 'GENERAL', status: 'AVAILABLE' } });
    bedId = bed.id;

    const pwHash = await authService.hashPassword('Test@12345');

    const docUser = await prisma.user.create({
      data: { tenantId, email: `doc-${ts}@scb.test`, passwordHash: pwHash, firstName: 'Doc', lastName: 'SCB', isActive: true },
    });
    doctorToken = authService.generateAccessToken({
      userId: docUser.id,
      tenantId,
      hospitalId,
      branchId,
      email: docUser.email,
      roles: ['Doctor'],
      permissions: standardRolePermissionKeys('Doctor') || [],
    });
    const doc = await prisma.doctor.create({
      data: { userId: docUser.id, branchId, departmentId, specialization: 'General Medicine' },
    });
    doctorId = doc.id;

    const nurseUser = await prisma.user.create({
      data: { tenantId, email: `nurse-${ts}@scb.test`, passwordHash: pwHash, firstName: 'Nurse', lastName: 'SCB', isActive: true },
    });
    nurseToken = authService.generateAccessToken({
      userId: nurseUser.id,
      tenantId,
      hospitalId,
      branchId,
      email: nurseUser.email,
      roles: ['Nurse'],
      permissions: [...(standardRolePermissionKeys('Nurse') || []), 'emergency.triage', 'emergency.board.view'],
    });
  });

  afterAll(async () => {
    if (!tenantId) return;
    await prisma.medicationAdministration.deleteMany({ where: { order: { admission: { tenantId } } } }).catch(() => {});
    await prisma.medicationOrder.deleteMany({ where: { admission: { tenantId } } }).catch(() => {});
    await prisma.admission.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.encounterNote.deleteMany({ where: { encounter: { tenantId } } }).catch(() => {});
    await prisma.triageAssessment.deleteMany({ where: { encounter: { tenantId } } }).catch(() => {});
    await prisma.encounter.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.bed.deleteMany({ where: { ward: { tenantId } } }).catch(() => {});
    await prisma.ward.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.patient.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.doctor.deleteMany({ where: { user: { tenantId } } }).catch(() => {});
    await prisma.user.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.department.deleteMany({ where: { branch: { hospital: { tenantId } } } }).catch(() => {});
    await prisma.branch.deleteMany({ where: { hospital: { tenantId } } }).catch(() => {});
    await prisma.hospital.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.tenantEntitlement.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {});
  });

  it('ER fast-register without priority preserves chiefComplaint on ER board', async () => {
    const regRes = await request(app)
      .post('/api/v1/emergency/fast-register')
      .set('Authorization', `Bearer ${nurseToken}`)
      .send({
        firstName: 'Ravi',
        lastName: 'Verma',
        gender: 'MALE',
        arrivalMode: 'WALK_IN',
        chiefComplaint: 'Severe chest tightness and sweating',
      });

    expect(regRes.status).toBe(201);
    const encounterId = regRes.body.data?.encounter?.id;
    expect(encounterId).toBeTruthy();

    const boardRes = await request(app)
      .get('/api/v1/emergency/board')
      .set('Authorization', `Bearer ${nurseToken}`);

    expect(boardRes.status).toBe(200);
    const entry = boardRes.body.data?.patients?.find((p: any) => p.encounterId === encounterId);
    expect(entry).toBeTruthy();
    expect(entry.chiefComplaint).toBe('Severe chest tightness and sweating');
  }, 45_000);

  it('IPD MAR BD order schedules 09:00 and 21:00 in Asia/Kolkata (IST), not UTC', async () => {
    const patient = await prisma.patient.create({
      data: {
        tenantId,
        hospitalId,
        mrn: `MRN-MAR-${Date.now()}`,
        firstName: 'Meera',
        lastName: 'Nair',
        mobile: '9876543299',
        dateOfBirth: new Date('1988-03-10T00:00:00.000Z'),
        gender: 'FEMALE',
        status: 'ACTIVE',
      },
    });
    const enc = await prisma.encounter.create({
      data: { tenantId, hospitalId, branchId, departmentId, doctorId, patientId: patient.id, type: 'IPD', status: 'IN_PROGRESS' },
    });
    const adm = await prisma.admission.create({
      data: {
        tenantId,
        hospitalId,
        branchId,
        departmentId,
        patientId: patient.id,
        encounterId: enc.id,
        attendingDocId: doctorId,
        admittingDocId: doctorId,
        admissionNumber: `ADM-${Date.now()}`,
        admissionType: 'ELECTIVE',
        admissionSource: 'OPD',
        reason: 'Fever',
        status: 'ADMITTED',
      },
    });

    const medRes = await request(app)
      .post(`/api/v1/ipd/admissions/${adm.id}/medication-orders`)
      .set('Authorization', `Bearer ${doctorToken}`)
      .send({
        medicationName: 'Paracetamol 500mg',
        dose: '1 tablet',
        route: 'ORAL',
        frequency: 'BD',
      });

    expect(medRes.status).toBe(201);
    const admins = medRes.body.data?.administrations || [];
    expect(admins.length).toBe(2);

    const istHours = admins.map((a: any) =>
      new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Kolkata',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(new Date(a.scheduledTime))
    );
    expect([...istHours].sort()).toEqual(['09:00', '21:00']);
  }, 45_000);
});
