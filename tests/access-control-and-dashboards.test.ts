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
  let branchAId: string;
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
      expect(healthRes.body.data.database.status).toBe('UP');
    });
  });
});
