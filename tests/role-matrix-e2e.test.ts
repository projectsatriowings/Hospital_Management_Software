import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { prisma } from '../packages/database/src/index';
import { authService } from '../apps/api/src/services/authService';
import {
  STANDARD_ROLE_PERMISSIONS,
  ensurePermissionCatalog,
  standardRolePermissionIds,
} from '../apps/api/src/utils/standardRoles';

type RoleName = 'Hospital Admin' | 'Doctor' | 'Nurse' | 'Receptionist' | 'Pharmacist' | 'Billing Clerk';

const ROLES: RoleName[] = [
  'Hospital Admin',
  'Doctor',
  'Nurse',
  'Receptionist',
  'Pharmacist',
  'Billing Clerk',
];

describe('Role Matrix Verification (6 Demo Logins -> Test -> Cleanup)', () => {
  let tenantId: string;
  let hospitalId: string;
  let branchId: string;
  let departmentId: string;
  let doctorId: string;
  let patientId: string;
  let encounterId: string;
  let billId: string;
  const createdUserIds: string[] = [];
  const tokens: Record<RoleName, string> = {} as any;
  const userPerms: Record<RoleName, Set<string>> = {} as any;

  beforeAll(async () => {
    const code = `DEMO-MATRIX-${Date.now()}`;
    const tenant = await prisma.tenant.create({
      data: { name: 'Demo Matrix Hospital', code, isActive: true },
    });
    tenantId = tenant.id;

    for (const mod of [
      'foundation',
      'patients',
      'scheduling',
      'opd',
      'ipd',
      'laboratory',
      'radiology',
      'pharmacy',
      'billing',
      'analytics',
      'privacy',
    ]) {
      await prisma.tenantEntitlement.create({
        data: { tenantId, moduleId: mod, enabled: true },
      });
    }

    const hospital = await prisma.hospital.create({
      data: { tenantId, name: 'Demo Matrix Center', isActive: true },
    });
    hospitalId = hospital.id;

    const branch = await prisma.branch.create({
      data: { hospitalId, name: 'Main Branch', code: `MB-${Date.now()}`, isActive: true },
    });
    branchId = branch.id;

    const dept = await prisma.department.create({
      data: { branchId, name: 'General Medicine', code: `GM-${Date.now()}`, isActive: true },
    });
    departmentId = dept.id;

    const pwHash = await authService.hashPassword('DemoPass123!');

    await ensurePermissionCatalog(prisma);

    // Create 6 roles + 6 demo users and actually log in via /api/v1/auth/login
    for (const roleName of ROLES) {
      const permissionIds = await standardRolePermissionIds(prisma, roleName);
      const role = await prisma.role.create({
        data: {
          tenantId,
          name: roleName,
          description: `Demo ${roleName}`,
          isSystem: true,
          permissions: {
            create: permissionIds.map((permissionId) => ({ permissionId })),
          },
        },
      });

      const email = `demo.${roleName.toLowerCase().replace(/\s+/g, '.')}.${Date.now()}@demo-matrix.test`;
      const user = await prisma.user.create({
        data: {
          tenantId,
          email,
          passwordHash: pwHash,
          firstName: 'Demo',
          lastName: roleName,
          isActive: true,
        },
      });
      createdUserIds.push(user.id);

      await prisma.userRole.create({
        data: { userId: user.id, roleId: role.id },
      });

      if (roleName === 'Doctor') {
        const doc = await prisma.doctor.create({
          data: {
            userId: user.id,
            branchId,
            departmentId,
            licenseNumber: `LIC-${Date.now()}`,
            specialization: 'General Medicine',
            isActive: true,
          },
        });
        doctorId = doc.id;
      }

      const loginRes = await request(app).post('/api/v1/auth/login').send({
        email,
        password: 'DemoPass123!',
      });
      expect(loginRes.status).toBe(200);
      const token = loginRes.body.data?.accessToken || loginRes.headers['set-cookie']?.[0]?.match(/hms_access_token=([^;]+)/)?.[1];
      expect(token).toBeTruthy();
      tokens[roleName] = token;

      const meRes = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
      expect(meRes.status).toBe(200);
      userPerms[roleName] = new Set(meRes.body.data.permissions || []);
    }

    // Seed patient, encounter, and unpaid bill for testing actions
    const patient = await prisma.patient.create({
      data: {
        tenantId,
        hospitalId,
        mrn: `MRN-MTX-${Date.now()}`,
        firstName: 'Test',
        lastName: 'Patient',
        dateOfBirth: new Date('1990-01-01'),
        gender: 'FEMALE',
        mobile: '9876543210',
      },
    });
    patientId = patient.id;

    const encounter = await prisma.encounter.create({
      data: {
        tenantId,
        hospitalId,
        branchId,
        departmentId,
        patientId,
        doctorId,
        type: 'OPD',
        status: 'IN_PROGRESS',
        startTime: new Date(),
      },
    });
    encounterId = encounter.id;

    const bill = await prisma.bill.create({
      data: {
        tenantId,
        hospitalId,
        branchId,
        patientId,
        encounterId,
        billNumber: `BILL-MTX-${Date.now()}`,
        billType: 'OPD',
        subTotal: 1000,
        totalDiscount: 0,
        totalTax: 0,
        grossTotal: 1000,
        patientPayable: 1000,
        paidAmount: 0,
        outstandingAmount: 1000,
        status: 'PENDING',
        createdById: createdUserIds[0],
      },
    });
    billId = bill.id;
  }, 60000);

  afterAll(async () => {
    // Delete all demo logins and temporary test tenant data
    if (tenantId) {
      await prisma.auditLog.deleteMany({ where: { tenantId } });
      await prisma.bill.deleteMany({ where: { tenantId } });
      await prisma.encounter.deleteMany({ where: { tenantId } });
      await prisma.patient.deleteMany({ where: { tenantId } });
      await prisma.doctor.deleteMany({ where: { branchId } });
      await prisma.userRole.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.session.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
      await prisma.rolePermission.deleteMany({ where: { role: { tenantId } } });
      await prisma.role.deleteMany({ where: { tenantId } });
      await prisma.department.deleteMany({ where: { branchId } });
      await prisma.branch.deleteMany({ where: { hospitalId } });
      await prisma.hospital.deleteMany({ where: { tenantId } });
      await prisma.tenantEntitlement.deleteMany({ where: { tenantId } });
      await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => undefined);
    }
  }, 30000);

  const hasPerm = (role: RoleName, perm: string) =>
    userPerms[role].has('*') || userPerms[role].has(perm);

  it('1) Create staff, roles, schedules, settings: Hospital Admin = Yes; all others = No', async () => {
    expect(hasPerm('Hospital Admin', 'staff.create')).toBe(true);
    expect(hasPerm('Hospital Admin', 'roles.create')).toBe(true);
    expect(hasPerm('Hospital Admin', 'scheduling.schedules.manage')).toBe(true);
    expect(hasPerm('Hospital Admin', 'settings.update')).toBe(true);

    for (const r of ['Doctor', 'Nurse', 'Receptionist', 'Pharmacist', 'Billing Clerk'] as RoleName[]) {
      expect(hasPerm(r, 'staff.create')).toBe(false);
      expect(hasPerm(r, 'roles.create')).toBe(false);
      expect(hasPerm(r, 'scheduling.schedules.manage')).toBe(false);
      expect(hasPerm(r, 'settings.update')).toBe(false);

      const res = await request(app)
        .post('/api/v1/users')
        .set('Authorization', `Bearer ${tokens[r]}`)
        .send({ email: 'unauth@test.com', password: 'Password123!', firstName: 'No', lastName: 'Access' });
      expect(res.status).toBe(403);
    }
  });

  it('2) Register patient: Hospital Admin & Receptionist = Yes; clinical/pharmacy/billing = No', async () => {
    expect(hasPerm('Hospital Admin', 'patients.create')).toBe(true);
    expect(hasPerm('Receptionist', 'patients.create')).toBe(true);

    for (const r of ['Doctor', 'Nurse', 'Pharmacist', 'Billing Clerk'] as RoleName[]) {
      expect(hasPerm(r, 'patients.create')).toBe(false);
      const res = await request(app)
        .post('/api/v1/patients')
        .set('Authorization', `Bearer ${tokens[r]}`)
        .send({ firstName: 'X', lastName: 'Y' });
      expect(res.status).toBe(403);
    }
  });

  it('3) Book or check in appointment: Doctor & Receptionist = Yes; others = No', async () => {
    for (const r of ['Doctor', 'Receptionist'] as RoleName[]) {
      expect(hasPerm(r, 'scheduling.appointments.create')).toBe(true);
      expect(hasPerm(r, 'scheduling.queue.manage')).toBe(true);
    }
    for (const r of ['Hospital Admin', 'Nurse', 'Pharmacist', 'Billing Clerk'] as RoleName[]) {
      expect(hasPerm(r, 'scheduling.appointments.create')).toBe(false);
      expect(hasPerm(r, 'scheduling.queue.manage')).toBe(false);
    }
  });

  it('4) Consult, prescribe, order tests: Doctor = Yes; all others = No', async () => {
    expect(hasPerm('Doctor', 'opd.consultation.create')).toBe(true);
    expect(hasPerm('Doctor', 'opd.prescriptions.create')).toBe(true);
    expect(hasPerm('Doctor', 'laboratory.orders.create')).toBe(true);

    for (const r of ['Hospital Admin', 'Nurse', 'Receptionist', 'Pharmacist', 'Billing Clerk'] as RoleName[]) {
      expect(hasPerm(r, 'opd.consultation.create')).toBe(false);
      expect(hasPerm(r, 'opd.prescriptions.create')).toBe(false);
      expect(hasPerm(r, 'laboratory.orders.create')).toBe(false);

      const rxRes = await request(app)
        .post(`/api/v1/opd/encounters/${encounterId}/prescriptions`)
        .set('Authorization', `Bearer ${tokens[r]}`)
        .send({ items: [{ medicationName: 'Paracetamol', dosage: '500mg', frequency: 'BID', duration: '3d', quantity: 6 }] });
      expect(rxRes.status).toBe(403);
    }
  });

  it('5) View medical history and reports: Hospital Admin (RO), Doctor, Nurse = Yes; Receptionist, Pharmacist, Billing Clerk = No', async () => {
    for (const r of ['Hospital Admin', 'Doctor', 'Nurse'] as RoleName[]) {
      const emr = await request(app)
        .get(`/api/v1/patients/${patientId}/emr`)
        .set('Authorization', `Bearer ${tokens[r]}`);
      expect(emr.status).toBe(200);
      expect(emr.body.data.visible.history).toBe(true);
    }

    for (const r of ['Receptionist', 'Pharmacist', 'Billing Clerk'] as RoleName[]) {
      const emr = await request(app)
        .get(`/api/v1/patients/${patientId}/emr`)
        .set('Authorization', `Bearer ${tokens[r]}`);
      if (emr.status === 200) {
        expect(emr.body.data.visible.history).toBe(false);
        expect(emr.body.data.visible.lab).toBe(false);
        expect(emr.body.data.visible.followUps).toBe(false);
      } else {
        expect(emr.status).toBe(403);
      }
    }
  });

  it('6) Dispense medicines: Pharmacist = Yes; all others = No', async () => {
    expect(hasPerm('Pharmacist', 'pharmacy.dispense')).toBe(true);
    for (const r of ['Hospital Admin', 'Doctor', 'Nurse', 'Receptionist', 'Billing Clerk'] as RoleName[]) {
      expect(hasPerm(r, 'pharmacy.dispense')).toBe(false);
    }
  });

  it('7) Take payment: Receptionist & Billing Clerk = Yes; others = No', async () => {
    for (const r of ['Receptionist', 'Billing Clerk'] as RoleName[]) {
      expect(hasPerm(r, 'billing.payments.create')).toBe(true);
    }
    for (const r of ['Hospital Admin', 'Doctor', 'Nurse', 'Pharmacist'] as RoleName[]) {
      expect(hasPerm(r, 'billing.payments.create')).toBe(false);
      const payRes = await request(app)
        .post(`/api/v1/billing/bills/${billId}/payments`)
        .set('Authorization', `Bearer ${tokens[r]}`)
        .send({ amount: 100, paymentMethod: 'CASH' });
      expect(payRes.status).toBe(403);
    }
  });

  it('8) Discount over 25%: Hospital Admin = Yes; all others = No (requires approval)', async () => {
    expect(hasPerm('Hospital Admin', 'approvals.decide')).toBe(true);
    for (const r of ['Doctor', 'Nurse', 'Receptionist', 'Pharmacist', 'Billing Clerk'] as RoleName[]) {
      expect(hasPerm(r, 'approvals.decide')).toBe(false);
    }
  });

  it('9 & 10) Approvals, audit, privacy requests & Reports/analytics: Hospital Admin = Yes; all others = No', async () => {
    expect(hasPerm('Hospital Admin', 'privacy.audit.read')).toBe(true);
    expect(hasPerm('Hospital Admin', 'analytics.view')).toBe(true);

    for (const r of ['Doctor', 'Nurse', 'Receptionist', 'Pharmacist', 'Billing Clerk'] as RoleName[]) {
      expect(hasPerm(r, 'privacy.audit.read')).toBe(false);
      expect(hasPerm(r, 'analytics.view')).toBe(false);

      const auditRes = await request(app)
        .get('/api/v1/privacy/audit')
        .set('Authorization', `Bearer ${tokens[r]}`);
      expect(auditRes.status).toBe(403);
    }
  });
});
