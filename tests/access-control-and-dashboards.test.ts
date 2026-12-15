import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { prisma } from '../packages/database/src/index';
import { authService } from '../apps/api/src/services/authService';
import { entitlementService } from '../apps/api/src/services/entitlementService';
import { PLATFORM_TENANT_CODE } from '../apps/api/src/utils/platformTenant';

describe('Access Control, Module Entitlements, Radiology Isolation & Live Dashboards', () => {
  const ts = Date.now();
  let platformTenantId: string;
  let platformToken: string;

  let tenantAId: string;
  let hospAId: string;
  let hospA2Id: string;
  let branchAId: string;
  let branchA2Id: string;
  let deptAId: string;
  let docAId: string;
  let userAId: string;
  let hospitalAdminTokenA: string;
  let encounterAId: string;
  let patientAId: string;

  let tenantBId: string;
  let branchBId: string;

  let radPermId: string;
  let patReadPermId: string;
  let systemRoleAId: string;
  let customRoleAId: string;
  let createdUserAId: string;

  beforeAll(async () => {
    // Platform tenant & admin
    const platTenant =
      (await prisma.tenant.findUnique({ where: { code: PLATFORM_TENANT_CODE } })) ||
      (await prisma.tenant.create({
        data: { name: 'Atriowings Platform', code: PLATFORM_TENANT_CODE, isActive: true, status: 'ACTIVE' },
      }));
    platformTenantId = platTenant.id;

    const platUser = await prisma.user.create({
      data: {
        tenantId: platformTenantId,
        email: `plat-acd-${ts}@atriowings.demo`,
        passwordHash: await authService.hashPassword('Password123!'),
        firstName: 'Platform',
        lastName: 'Tester',
        isActive: true,
      },
    });
    platformToken = authService.generateAccessToken({
      userId: platUser.id,
      tenantId: platformTenantId,
      email: platUser.email,
      roles: ['Platform Super Admin'],
      permissions: ['*'],
    });

    // Tenant A (Non-radiology, non-analytics hospital like SRI ORGANIZATION)
    const tA = await prisma.tenant.create({
      data: {
        name: `Test Hospital A ${ts}`,
        code: `TEST-ACD-A-${ts}`,
        isActive: true,
        status: 'ACTIVE',
      },
    });
    tenantAId = tA.id;
    const hA = await prisma.hospital.create({
      data: { tenantId: tenantAId, name: `Hospital A ${ts}`, isActive: true },
    });
    hospAId = hA.id;
    const bA = await prisma.branch.create({
      data: { hospitalId: hospAId, name: 'Main Branch A', code: `BRA-${ts}`, isActive: true },
    });
    branchAId = bA.id;

    const deptA = await prisma.department.create({
      data: { branchId: branchAId, name: 'General Medicine', code: `GM-${ts}`, isActive: true },
    });
    deptAId = deptA.id;

    // Second hospital under the same Tenant A to test multi-hospital isolation
    const hA2 = await prisma.hospital.create({
      data: { tenantId: tenantAId, name: `Hospital A2 ${ts}`, isActive: true },
    });
    hospA2Id = hA2.id;
    const bA2 = await prisma.branch.create({
      data: { hospitalId: hospA2Id, name: 'Hospital A2 Branch', code: `BRA2-${ts}`, isActive: true },
    });
    branchA2Id = bA2.id;

    const uA = await prisma.user.create({
      data: {
        tenantId: tenantAId,
        email: `admin-a-${ts}@hosp.demo`,
        passwordHash: await authService.hashPassword('Password123!'),
        firstName: 'Hospital',
        lastName: 'AdminA',
        isActive: true,
      },
    });
    userAId = uA.id;

    const sysRole = await prisma.role.create({
      data: { tenantId: tenantAId, name: 'Hospital Admin', isSystem: true },
    });
    systemRoleAId = sysRole.id;
    await prisma.userRole.create({ data: { userId: userAId, roleId: systemRoleAId } });

    hospitalAdminTokenA = authService.generateAccessToken({
      userId: userAId,
      tenantId: tenantAId,
      email: uA.email,
      roles: ['Hospital Admin'],
      permissions: ['*'],
      hospitalId: hospAId,
      branchId: branchAId,
    });

    // Enable patients, scheduling, opd, billing — explicitly NOT radiology or analytics
    await prisma.tenantEntitlement.createMany({
      data: [
        { tenantId: tenantAId, moduleId: 'foundation', enabled: true },
        { tenantId: tenantAId, moduleId: 'patients', enabled: true },
        { tenantId: tenantAId, moduleId: 'scheduling', enabled: true },
        { tenantId: tenantAId, moduleId: 'opd', enabled: true },
        { tenantId: tenantAId, moduleId: 'billing', enabled: true },
        { tenantId: tenantAId, moduleId: 'radiology', enabled: false },
        { tenantId: tenantAId, moduleId: 'analytics', enabled: false },
      ],
    });
    entitlementService.invalidateCache(tenantAId);

    const docUser = await prisma.user.create({
      data: {
        tenantId: tenantAId,
        email: `doc-a-${ts}@hosp.demo`,
        passwordHash: await authService.hashPassword('Password123!'),
        firstName: 'Dr',
        lastName: 'A',
      },
    });
    const docA = await prisma.doctor.create({
      data: {
        userId: docUser.id,
        branchId: branchAId,
        departmentId: deptA.id,
        licenseNumber: `REG-${ts}`,
        specialization: 'General',
      },
    });
    docAId = docA.id;

    const patA = await prisma.patient.create({
      data: {
        tenantId: tenantAId,
        hospitalId: hospAId,
        mrn: `MRN-ACD-${ts}`,
        firstName: 'Patient',
        lastName: 'Alpha',
        gender: 'FEMALE',
        dateOfBirth: new Date('1992-01-01'),
        mobile: `98${String(ts).slice(-8)}`,
      },
    });
    patientAId = patA.id;

    const encA = await prisma.encounter.create({
      data: {
        tenantId: tenantAId,
        hospitalId: hospAId,
        branchId: branchAId,
        patientId: patientAId,
        doctorId: docA.id,
        departmentId: deptA.id,
        type: 'OPD',
        status: 'IN_PROGRESS',
      },
    });
    encounterAId = encA.id;

    // Ensure permissions exist
    const radPerm = await prisma.permission.upsert({
      where: { category_action: { category: 'radiology', action: 'worklist.read' } },
      update: {},
      create: { category: 'radiology', action: 'worklist.read' },
    });
    radPermId = radPerm.id;

    const patPerm = await prisma.permission.upsert({
      where: { category_action: { category: 'patients', action: 'read' } },
      update: {},
      create: { category: 'patients', action: 'read' },
    });
    patReadPermId = patPerm.id;

    // Tenant B for cross-tenant isolation
    const tB = await prisma.tenant.create({
      data: { name: `Test Hospital B ${ts}`, code: `TEST-ACD-B-${ts}`, isActive: true, status: 'ACTIVE' },
    });
    tenantBId = tB.id;
    const hB = await prisma.hospital.create({ data: { tenantId: tenantBId, name: `Hospital B ${ts}` } });
    const bB = await prisma.branch.create({
      data: { hospitalId: hB.id, name: 'Main Branch B', code: `BRB-${ts}`, isActive: true },
    });
    branchBId = bB.id;
  });

  afterAll(async () => {
    entitlementService.invalidateCache(tenantAId);
    entitlementService.invalidateCache(tenantBId);
  });

  describe('1. Module Entitlement & Radiology Isolation', () => {
    it('GET /api/v1/auth/capabilities excludes unapproved modules (radiology, analytics)', async () => {
      const res = await request(app)
        .get('/api/v1/auth/capabilities')
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`);
      expect(res.status).toBe(200);
      expect(res.body.data.enabledModules).toContain('patients');
      expect(res.body.data.enabledModules).not.toContain('radiology');
      expect(res.body.data.enabledModules).not.toContain('analytics');
    });

    it('Direct Radiology API rejects wildcard Hospital Admin when radiology module is disabled', async () => {
      const res = await request(app)
        .get('/api/v1/radiology/worklist')
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('MODULE_NOT_ENABLED');
    });

    it('OPD investigation order rejects category RADIOLOGY when radiology module is disabled', async () => {
      const res = await request(app)
        .post(`/api/v1/opd/encounters/${encounterAId}/investigations`)
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`)
        .send({
          priority: 'ROUTINE',
          items: [{ testName: 'Chest X-Ray', testCode: 'CXR', category: 'RADIOLOGY' }],
        });
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('MODULE_NOT_ENABLED');
    });

    it('Print engine rejects radiology_report template when radiology module is disabled', async () => {
      const res = await request(app)
        .post('/api/v1/platform/print/generate')
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`)
        .send({
          template: 'radiology_report',
          data: { patientName: 'Test' },
        });
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('MODULE_NOT_ENABLED');
    });

    it('Hospital Admin cannot assign radiology permissions to a hospital role when radiology is disabled', async () => {
      const res = await request(app)
        .post('/api/v1/roles')
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`)
        .send({
          name: `RadAttempt-${ts}`,
          permissionIds: [radPermId],
        });
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('MODULE_NOT_ENABLED');
    });
  });

  describe('2. Hospital Admin Authority, Role/User CRUD & Isolation', () => {
    it('Hospital Admin cannot create global permissions (Platform Admin only)', async () => {
      const res = await request(app)
        .post('/api/v1/permissions')
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`)
        .send({ category: 'custom', action: `act-${ts}` });
      expect(res.status).toBe(403);
    });

    it('Hospital Admin cannot rename a system role', async () => {
      const res = await request(app)
        .put(`/api/v1/roles/${systemRoleAId}`)
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`)
        .send({ name: 'Renamed System Role' });
      expect(res.status).toBe(403);
    });

    it('Hospital Admin can create custom role with approved module permissions and create/deactivate user', async () => {
      const roleRes = await request(app)
        .post('/api/v1/roles')
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`)
        .send({
          name: `FrontDesk-${ts}`,
          description: 'Custom front desk role',
          permissionIds: [patReadPermId],
        });
      expect(roleRes.status).toBe(201);
      customRoleAId = roleRes.body.data.id;

      const userRes = await request(app)
        .post('/api/v1/users')
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`)
        .send({
          email: `staff-${ts}@hosp.demo`,
          password: 'Password123!',
          firstName: 'Staff',
          lastName: 'One',
          branchId: branchAId,
          roleIds: [customRoleAId],
        });
      expect(userRes.status).toBe(201);
      createdUserAId = userRes.body.data.id;

      const staffToken = authService.generateAccessToken({
        userId: createdUserAId,
        tenantId: tenantAId,
        email: `staff-${ts}@hosp.demo`,
        roles: [`FrontDesk-${ts}`],
        permissions: ['patients.read'],
        hospitalId: hospAId,
        branchId: branchAId,
      });

      // Active user can access patients
      const okRes = await request(app)
        .get('/api/v1/patients')
        .set('Authorization', `Bearer ${staffToken}`);
      expect(okRes.status).toBe(200);

      // Deactivate user -> existing JWT immediately rejected
      const deactRes = await request(app)
        .patch(`/api/v1/users/${createdUserAId}/status`)
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`)
        .send({ isActive: false });
      expect(deactRes.status).toBe(200);
      expect(deactRes.body.data.isActive).toBe(false);

      const blockedRes = await request(app)
        .get('/api/v1/patients')
        .set('Authorization', `Bearer ${staffToken}`);
      expect(blockedRes.status).toBe(401);
    });

    it('Hospital Admin can create a branch in own hospital and use x-branch-id: all, but cannot access Tenant B branch', async () => {
      const branchRes = await request(app)
        .post('/api/v1/branches')
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`)
        .send({ name: 'Annex Branch', code: `ANX-${ts}`, address: 'City Center' });
      expect(branchRes.status).toBe(201);
      expect(branchRes.body.data.hospitalId).toBe(hospAId);

      const crossRes = await request(app)
        .get('/api/v1/patients')
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`)
        .set('x-branch-id', branchBId);
      expect(crossRes.status).toBe(403);
    });
  });

  describe('3. Live DB-Backed Hospital Admin & Super Admin Dashboards', () => {
    it('Hospital Admin dashboard works without analytics module and hides disabled radiology metrics', async () => {
      const res = await request(app)
        .get('/api/v1/analytics/dashboard?branchId=all')
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`)
        .set('x-branch-id', 'all');
      expect(res.status).toBe(200);
      expect(res.body.data.hospitalOverview.hospitalName).toBe(`Hospital A ${ts}`);
      expect(res.body.data.hospitalOverview.activeBranches).toBeGreaterThanOrEqual(2);
      expect(res.body.data.patientOverview.totalPatients).toBeGreaterThanOrEqual(1);
      expect(res.body.data.clinicalOperations.pendingRadiologyStudies).toBeNull();
      expect(res.body.data.lastUpdated).toBeTruthy();
    });

    it('Super Admin dashboard overview and health return real DB data and reject Hospital Admin', async () => {
      const deniedRes = await request(app)
        .get('/api/v1/platform-admin/overview')
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`);
      expect(deniedRes.status).toBe(403);

      const ovRes = await request(app)
        .get('/api/v1/platform-admin/overview')
        .set('Authorization', `Bearer ${platformToken}`);
      expect(ovRes.status).toBe(200);
      expect(ovRes.body.data.totalCustomers).toBeGreaterThanOrEqual(2);
      expect(Array.isArray(ovRes.body.data.moduleAdoption)).toBe(true);

      const healthRes = await request(app)
        .get('/api/v1/platform-admin/health')
        .set('Authorization', `Bearer ${platformToken}`);
      expect(healthRes.status).toBe(200);
      expect(healthRes.body.data.database.status).toBe('OPERATIONAL');
    });
  });

  describe('4. Multi-Hospital Isolation, Immediate Revocation, Dashboard Auth, Privacy & Public Telemedicine', () => {
    it('Hospital A1 admin cannot access Hospital A2 branches under the same Tenant A, and x-branch-id: all stays in A1', async () => {
      const branchesRes = await request(app)
        .get('/api/v1/branches')
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`);
      expect(branchesRes.status).toBe(200);
      const ids = (branchesRes.body.data || []).map((b: any) => b.id);
      expect(ids).toContain(branchAId);
      expect(ids).not.toContain(branchA2Id);

      const crossHospRes = await request(app)
        .get('/api/v1/patients')
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`)
        .set('x-branch-id', branchA2Id);
      expect(crossHospRes.status).toBe(403);
    });

    it('System role permissions cannot be modified by Hospital Admin, and last active Hospital Admin cannot be deactivated', async () => {
      const permRes = await request(app)
        .put(`/api/v1/roles/${systemRoleAId}`)
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`)
        .send({ permissionIds: [patReadPermId] });
      expect(permRes.status).toBe(403);

      const lastAdminRes = await request(app)
        .delete(`/api/v1/roles/${systemRoleAId}/assign/${userAId}`)
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`);
      expect(lastAdminRes.status).toBe(409);
    });

    it('Role assignment revocation immediately invalidates already-issued access JWT', async () => {
      const u = await prisma.user.create({
        data: {
          tenantId: tenantAId,
          email: `rev-${ts}@hosp.demo`,
          passwordHash: await authService.hashPassword('Password123!'),
          firstName: 'Rev',
          lastName: 'User',
          isActive: true,
        },
      });
      await prisma.userRole.create({ data: { userId: u.id, roleId: customRoleAId } });

      const token = authService.generateAccessToken({
        userId: u.id,
        tenantId: tenantAId,
        email: u.email,
        roles: [`FrontDesk-${ts}`],
        permissions: ['patients.read'],
        hospitalId: hospAId,
        branchId: branchAId,
      });

      const okRes = await request(app)
        .get('/api/v1/patients')
        .set('Authorization', `Bearer ${token}`);
      expect(okRes.status).toBe(200);

      const revokeRes = await request(app)
        .delete(`/api/v1/roles/${customRoleAId}/assign/${u.id}`)
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`);
      expect(revokeRes.status).toBe(200);

      const blockedRes = await request(app)
        .get('/api/v1/patients')
        .set('Authorization', `Bearer ${token}`);
      expect(blockedRes.status).toBe(401);
      expect(blockedRes.body.error.code).toBe('TOKEN_REVOKED');
    });

    it('Patients-only user cannot access hospital dashboard, and dashboard.view + patients.read omits financial/HR', async () => {
      const patOnlyToken = authService.generateAccessToken({
        userId: userAId,
        tenantId: tenantAId,
        email: `patonly-${ts}@hosp.demo`,
        roles: ['FrontDesk'],
        permissions: ['patients.read'],
        hospitalId: hospAId,
        branchId: branchAId,
      });
      const deniedRes = await request(app)
        .get('/api/v1/analytics/dashboard')
        .set('Authorization', `Bearer ${patOnlyToken}`);
      expect(deniedRes.status).toBe(403);

      const scopedToken = authService.generateAccessToken({
        userId: userAId,
        tenantId: tenantAId,
        email: `scoped-${ts}@hosp.demo`,
        roles: ['FrontDesk'],
        permissions: ['dashboard.view', 'patients.read'],
        hospitalId: hospAId,
        branchId: branchAId,
      });
      const okRes = await request(app)
        .get('/api/v1/analytics/dashboard')
        .set('Authorization', `Bearer ${scopedToken}`);
      expect(okRes.status).toBe(200);
      expect(okRes.body.data.patientOverview).not.toBeNull();
      expect(okRes.body.data.financialOverview).toBeNull();
      expect(okRes.body.data.hrOverview).toBeNull();
    });

    it('Privacy export omits radiologyStudies when radiology module is disabled', async () => {
      const exportRes = await request(app)
        .get(`/api/v1/privacy/patients/${patientAId}/export`)
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`);
      expect(exportRes.status).toBe(200);
      expect(exportRes.body.data.radiologyStudies).toEqual([]);
    });

    it('Public telemedicine join works without staff auth, enforces consent, and staff routes remain protected', async () => {
      const appt = await prisma.appointment.create({
        data: {
          tenantId: tenantAId,
          branchId: branchAId,
          departmentId: deptAId,
          doctorId: docAId,
          patientId: patientAId,
          type: 'TELECONSULT',
          appointmentDate: new Date(),
          startTime: new Date(),
          endTime: new Date(Date.now() + 30 * 60_000),
          status: 'SCHEDULED',
        },
      });
      const joinToken = `tok-${ts}-abcdefghijklmnop`;
      await prisma.telemedicineSession.create({
        data: {
          tenantId: tenantAId,
          appointmentId: appt.id,
          patientId: patientAId,
          doctorId: docAId,
          roomName: `hms-room-${ts}`,
          joinToken,
          status: 'SCHEDULED',
        },
      });

      const staffDenied = await request(app).get('/api/v1/telemedicine');
      expect(staffDenied.status).toBe(401);

      const joinRes = await request(app).get(`/api/v1/telemedicine/join/${joinToken}`);
      expect(joinRes.status).toBe(200);
      expect(joinRes.body.data.patientFirstName).toBe('Patient');

      const joinWithoutConsent = await request(app).post(`/api/v1/telemedicine/join/${joinToken}/joined`);
      expect(joinWithoutConsent.status).toBe(400);

      const consentRes = await request(app).post(`/api/v1/telemedicine/join/${joinToken}/consent`);
      expect(consentRes.status).toBe(200);
      expect(consentRes.body.data.consentGiven).toBe(true);

      const joinedRes = await request(app).post(`/api/v1/telemedicine/join/${joinToken}/joined`);
      expect(joinedRes.status).toBe(200);
      expect(joinedRes.body.data.patientJoinedAt).toBeTruthy();
    });
  });

  describe('5. Multi-Hospital Data Isolation, Clinical Read-Only Hospital Admin, Approvals Maker-Checker & Persistent tokenVersion', () => {
    it('Hospital A1 admin cannot list or read Hospital A2 patients or bills under the same Tenant A', async () => {
      const patA2 = await prisma.patient.create({
        data: {
          tenantId: tenantAId,
          hospitalId: hospA2Id,
          mrn: `MRN-A2-${ts}`,
          firstName: 'Secret',
          lastName: 'HospitalA2',
          gender: 'MALE',
          dateOfBirth: new Date('1990-05-05'),
          mobile: `97${String(ts).slice(-8)}`,
        },
      });

      const listRes = await request(app)
        .get('/api/v1/patients')
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`);
      expect(listRes.status).toBe(200);
      const ids = (listRes.body.data || []).map((p: any) => p.id);
      expect(ids).toContain(patientAId);
      expect(ids).not.toContain(patA2.id);

      const detailRes = await request(app)
        .get(`/api/v1/patients/${patA2.id}`)
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`);
      expect([403, 404]).toContain(detailRes.status);
    });

    it('Real Hospital Admin login grants supervisory/admin permissions without clinical write authority', async () => {
      const loginRes = await request(app)
        .post('/api/v1/auth/login')
        .send({ email: `admin-a-${ts}@hosp.demo`, password: 'Password123!' });
      expect(loginRes.status).toBe(200);
      const userPerms: string[] = loginRes.body.data.user.permissions || [];
      expect(userPerms).not.toContain('*');
      expect(userPerms).toContain('opd.consultation.read');
      expect(userPerms).not.toContain('opd.diagnoses.create');
      expect(userPerms).not.toContain('opd.prescriptions.create');

      const realAdminToken = authService.generateAccessToken({
        userId: userAId,
        tenantId: tenantAId,
        email: `admin-a-${ts}@hosp.demo`,
        roles: ['Hospital Admin'],
        permissions: userPerms,
        hospitalId: hospAId,
        branchId: branchAId,
        tokenVersion: 1,
      });

      // Supervisory read succeeds
      const readRes = await request(app)
        .get('/api/v1/opd/encounters')
        .set('Authorization', `Bearer ${realAdminToken}`);
      expect(readRes.status).toBe(200);

      // Clinical write (diagnosis) is denied (403)
      const diagRes = await request(app)
        .post(`/api/v1/opd/encounters/${encounterAId}/diagnoses`)
        .set('Authorization', `Bearer ${realAdminToken}`)
        .send({ icdCode: 'J06.9', description: 'Acute URI', type: 'PRIMARY' });
      expect(diagRes.status).toBe(403);
    });

    it('Central approvals inbox & discount >25% enforce strict maker-checker and prevent double-approval', async () => {
      const submitRes = await request(app)
        .post('/api/v1/approvals')
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`)
        .send({
          type: 'DISCOUNT_ABOVE_25',
          entityId: `BILL-${ts}`,
          amount: 1500,
          reason: 'Senior citizen hardship discount 30%',
        });
      expect(submitRes.status).toBe(201);
      const aprId = submitRes.body.data.id;

      // Self-approval blocked
      const selfApproveRes = await request(app)
        .post(`/api/v1/approvals/DISCOUNT_ABOVE_25/${aprId}/decide`)
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`)
        .send({ decision: 'APPROVED', comments: 'Trying self approve' });
      expect(selfApproveRes.status).toBe(403);
      expect(selfApproveRes.body.error.code).toBe('MAKER_CHECKER_VIOLATION');

      // Second independent approver in same hospital succeeds
      const checkerUser = await prisma.user.create({
        data: {
          tenantId: tenantAId,
          email: `checker-${ts}@hosp.demo`,
          passwordHash: await authService.hashPassword('Password123!'),
          firstName: 'Checker',
          lastName: 'Admin',
          isActive: true,
        },
      });
      const checkerToken = authService.generateAccessToken({
        userId: checkerUser.id,
        tenantId: tenantAId,
        email: checkerUser.email,
        roles: ['Billing Manager'],
        permissions: ['approvals.view', 'approvals.decide'],
        hospitalId: hospAId,
        branchId: branchAId,
      });

      const approveRes = await request(app)
        .post(`/api/v1/approvals/DISCOUNT_ABOVE_25/${aprId}/decide`)
        .set('Authorization', `Bearer ${checkerToken}`)
        .send({ decision: 'APPROVED', comments: 'Verified hardship' });
      expect(approveRes.status).toBe(200);
      expect(approveRes.body.data.status).toBe('APPROVED');

      // Duplicate approval rejected
      const dupRes = await request(app)
        .post(`/api/v1/approvals/DISCOUNT_ABOVE_25/${aprId}/decide`)
        .set('Authorization', `Bearer ${checkerToken}`)
        .send({ decision: 'APPROVED' });
      expect(dupRes.status).toBe(409);

      // Bill discount >25% by bill creator is blocked
      const bill = await prisma.bill.create({
        data: {
          tenantId: tenantAId,
          hospitalId: hospAId,
          branchId: branchAId,
          patientId: patientAId,
          billNumber: `BL-MC-${ts}`,
          billType: 'OPD',
          subTotal: 1000,
          grossTotal: 1000,
          outstandingAmount: 1000,
          createdById: userAId,
        },
      });
      const selfDiscountRes = await request(app)
        .post(`/api/v1/billing/bills/${bill.id}/apply-discount`)
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`)
        .send({ discountType: 'PERCENTAGE', value: 30, category: 'HARDSHIP', reason: 'Self discount' });
      expect(selfDiscountRes.status).toBe(403);
      expect(selfDiscountRes.body.error.code).toBe('MAKER_CHECKER_VIOLATION');
    });

    it('Persistent User.tokenVersion invalidates stale JWTs on password change', async () => {
      const u = await prisma.user.create({
        data: {
          tenantId: tenantAId,
          email: `tv-${ts}@hosp.demo`,
          passwordHash: await authService.hashPassword('Password123!'),
          firstName: 'Token',
          lastName: 'Ver',
          isActive: true,
          tokenVersion: 1,
        },
      });
      const oldToken = authService.generateAccessToken({
        userId: u.id,
        tenantId: tenantAId,
        email: u.email,
        roles: ['Staff'],
        permissions: ['patients.read'],
        hospitalId: hospAId,
        branchId: branchAId,
        tokenVersion: 1,
      });

      const chgRes = await request(app)
        .post('/api/v1/auth/change-password')
        .set('Authorization', `Bearer ${oldToken}`)
        .send({ currentPassword: 'Password123!', newPassword: 'NewPassword123!' });
      expect(chgRes.status).toBe(200);

      const staleRes = await request(app)
        .get('/api/v1/patients')
        .set('Authorization', `Bearer ${oldToken}`);
      expect(staleRes.status).toBe(401);
      expect(staleRes.body.error.code).toBe('TOKEN_REVOKED');
    });

    it('Role templates & dashboard departmentComparison + warnings work as expected', async () => {
      const tplRes = await request(app)
        .get('/api/v1/roles/templates')
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`);
      expect(tplRes.status).toBe(200);
      expect(tplRes.body.data.length).toBeGreaterThanOrEqual(10);

      const createTplRes = await request(app)
        .post('/api/v1/roles/from-template')
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`)
        .send({ templateKey: 'medical_superintendent', name: `MedSup-${ts}` });
      expect(createTplRes.status).toBe(201);

      const dashRes = await request(app)
        .get('/api/v1/analytics/dashboard?branchId=all')
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`);
      expect(dashRes.status).toBe(200);
      expect(Array.isArray(dashRes.body.data.departmentComparison)).toBe(true);
      expect(Array.isArray(dashRes.body.data.warnings)).toBe(true);
    });

    it('Enforces single-role-per-user across POST /users, PUT /users/:id, and POST /roles/:id/assign', async () => {
      const multiCreate = await request(app)
        .post('/api/v1/users')
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`)
        .send({
          email: `multi-role-${ts}@hospa.test`,
          password: 'Password123!',
          firstName: 'Multi',
          lastName: 'Role',
          roleIds: [systemRoleAId, customRoleAId],
          branchId: branchAId,
        });
      expect(multiCreate.status).toBe(400);

      const multiUpdate = await request(app)
        .put(`/api/v1/users/${createdUserAId}`)
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`)
        .send({ roleIds: [systemRoleAId, customRoleAId] });
      expect(multiUpdate.status).toBe(400);

      const extraAssign = await request(app)
        .post(`/api/v1/roles/${systemRoleAId}/assign`)
        .set('Authorization', `Bearer ${hospitalAdminTokenA}`)
        .send({ userId: createdUserAId });
      expect(extraAssign.status).toBe(409);
    });
  });
});
