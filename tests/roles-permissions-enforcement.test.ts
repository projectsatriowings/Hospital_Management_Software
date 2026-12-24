import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { prisma } from '../packages/database/src/index';
import { authService } from '../apps/api/src/services/authService';
import { MODULE_CATALOG } from '../packages/modules/src/index';

describe('Roles & Permissions Enforcement (Issues 1-4)', () => {
  const ts = Date.now();
  let tenantId = '';
  let hospitalId = '';
  let branchId = '';
  let adminUserId = '';
  let adminToken = '';
  let testUserId = '';
  let testUserToken = '';

  let adminRoleId = '';
  let doctorRoleId = '';
  let billingClerkRoleId = '';
  let customRoleId = '';

  let patReadId = '';
  let apptReadId = '';
  let apptCreateId = '';
  let billReadId = '';

  beforeAll(async () => {
    const tenant = await prisma.tenant.create({
      data: { name: `RBAC Test ${ts}`, code: `RBACTEST-${ts}`, isActive: true, status: 'ACTIVE' },
    });
    tenantId = tenant.id;

    const hospital = await prisma.hospital.create({
      data: { tenantId, name: `RBAC Hospital ${ts}` },
    });
    hospitalId = hospital.id;

    const branch = await prisma.branch.create({
      data: { hospitalId, name: 'Main Branch', code: `RBACB-${ts}` },
    });
    branchId = branch.id;

    await prisma.tenantEntitlement.createMany({
      data: Object.values(MODULE_CATALOG).map((m) => ({
        tenantId,
        moduleId: m.id,
        enabled: true,
      })),
      skipDuplicates: true,
    });

    const perms = await prisma.permission.findMany({
      where: {
        OR: [
          { category: 'patients', action: 'read' },
          { category: 'scheduling.appointments', action: 'read' },
          { category: 'scheduling.appointments', action: 'create' },
          { category: 'billing.bills', action: 'read' },
        ],
      },
    });
    const findPerm = (cat: string, act: string) =>
      perms.find((p) => p.category === cat && p.action === act)?.id || '';

    patReadId = findPerm('patients', 'read');
    apptReadId = findPerm('scheduling.appointments', 'read');
    apptCreateId = findPerm('scheduling.appointments', 'create');
    billReadId = findPerm('billing.bills', 'read');

    const [adminRole, doctorRole, billingRole] = await Promise.all([
      prisma.role.create({ data: { tenantId, name: 'Hospital Admin', isSystem: true } }),
      // Intentionally seed with isSystem: false to verify Issue 1 runtime protection
      prisma.role.create({ data: { tenantId, name: 'Doctor', isSystem: false } }),
      prisma.role.create({ data: { tenantId, name: 'Billing Clerk', isSystem: false } }),
    ]);
    adminRoleId = adminRole.id;
    doctorRoleId = doctorRole.id;
    billingClerkRoleId = billingRole.id;

    const allPerms = await prisma.permission.findMany({ select: { id: true } });
    await prisma.rolePermission.createMany({
      data: allPerms.map((p) => ({ roleId: adminRoleId, permissionId: p.id })),
      skipDuplicates: true,
    });

    const pwdHash = await authService.hashPassword(`TestPwd!${ts}`);
    const adminUser = await prisma.user.create({
      data: {
        tenantId,
        email: `admin-${ts}@rbac.test`,
        passwordHash: pwdHash,
        firstName: 'Admin',
        lastName: 'User',
        isActive: true,
      },
    });
    adminUserId = adminUser.id;
    await prisma.staff.create({ data: { userId: adminUserId, branchId, isActive: true } });
    await prisma.userRole.create({ data: { userId: adminUserId, roleId: adminRoleId } });

    adminToken = authService.generateAccessToken({
      userId: adminUserId,
      tenantId,
      email: adminUser.email,
      roles: ['Hospital Admin'],
      permissions: ['*'],
      hospitalId,
      branchId,
      tokenVersion: 1,
    });

    const disposableUser = await prisma.user.create({
      data: {
        tenantId,
        email: `opd-desk-${ts}@rbac.test`,
        passwordHash: pwdHash,
        firstName: 'OPD',
        lastName: 'Desk',
        isActive: true,
      },
    });
    testUserId = disposableUser.id;
    await prisma.staff.create({ data: { userId: testUserId, branchId, isActive: true } });
  }, 60_000);

  afterAll(async () => {
    try {
      await prisma.session.deleteMany({ where: { user: { tenantId } } });
      await prisma.userRole.deleteMany({ where: { user: { tenantId } } });
      await prisma.rolePermission.deleteMany({ where: { role: { tenantId } } });
      await prisma.staff.deleteMany({ where: { user: { tenantId } } });
      await prisma.user.deleteMany({ where: { tenantId } });
      await prisma.role.deleteMany({ where: { tenantId } });
      await prisma.tenantEntitlement.deleteMany({ where: { tenantId } });
      await prisma.branch.deleteMany({ where: { hospitalId } });
      await prisma.hospital.deleteMany({ where: { id: hospitalId } });
      await prisma.auditLog.deleteMany({ where: { tenantId } });
      await prisma.tenant.deleteMany({ where: { id: tenantId } });
    } catch {
      // ignore cleanup errors
    }
  }, 60_000);

  it('Issue 1 & 2: Built-in Doctor, Billing Clerk, and Hospital Admin are System read-only', async () => {
    const listRes = await request(app)
      .get('/api/v1/roles')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(listRes.status).toBe(200);
    const roles: any[] = listRes.body.data;

    for (const name of ['Hospital Admin', 'Doctor', 'Billing Clerk']) {
      const found = roles.find((r) => r.name === name);
      expect(found).toBeDefined();
      expect(found.isSystem).toBe(true);
    }

    // Description / permission updates & delete must be rejected with 403
    const editAdminDesc = await request(app)
      .put(`/api/v1/roles/${adminRoleId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ description: 'Tampered description' });
    expect(editAdminDesc.status).toBe(403);

    const editDoctor = await request(app)
      .put(`/api/v1/roles/${doctorRoleId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ permissionIds: [patReadId] });
    expect(editDoctor.status).toBe(403);

    const delBilling = await request(app)
      .delete(`/api/v1/roles/${billingClerkRoleId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delBilling.status).toBe(403);
  });

  it('Issue 3 & 4: Custom role create/edit/live enforcement/unassign/delete works immediately', async () => {
    expect(patReadId).toBeTruthy();
    expect(apptReadId).toBeTruthy();
    expect(apptCreateId).toBeTruthy();
    expect(billReadId).toBeTruthy();

    // 1. Create custom role (Patients View + Appointments View/Create)
    const createRes = await request(app)
      .post('/api/v1/roles')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: `Test OPD Desk ${ts}`,
        description: 'OPD front desk custom role',
        permissionIds: [patReadId, apptReadId, apptCreateId],
      });
    expect(createRes.status).toBe(201);
    customRoleId = createRes.body.data.id;
    expect(createRes.body.data.isSystem).toBe(false);
    expect(createRes.body.data.permissions.length).toBe(3);

    // Roles list immediately reflects new role (cache invalidated)
    const afterCreateList = await request(app)
      .get('/api/v1/roles')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(afterCreateList.body.data.some((r: any) => r.id === customRoleId)).toBe(true);

    // 2. Assign role to disposable user and verify enforcement
    const assignRes = await request(app)
      .post(`/api/v1/roles/${customRoleId}/assign`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ userId: testUserId });
    expect(assignRes.status).toBe(201);

    const assignedUser = await prisma.user.findUnique({
      where: { id: testUserId },
      select: { tokenVersion: true },
    });
    testUserToken = authService.generateAccessToken({
      userId: testUserId,
      tenantId,
      email: `opd-desk-${ts}@rbac.test`,
      roles: [`Test OPD Desk ${ts}`],
      permissions: ['patients.read', 'scheduling.appointments.read', 'scheduling.appointments.create'],
      hospitalId,
      branchId,
      tokenVersion: assignedUser?.tokenVersion ?? 1,
    });

    // Allowed endpoints
    const patGet = await request(app).get('/api/v1/patients').set('Authorization', `Bearer ${testUserToken}`);
    expect(patGet.status).toBe(200);
    const apptGet = await request(app)
      .get('/api/v1/scheduling/appointments')
      .set('Authorization', `Bearer ${testUserToken}`);
    expect(apptGet.status).toBe(200);

    // Blocked endpoints (write patients, billing, pharmacy, lab, radiology, users, settings)
    const patCreate = await request(app)
      .post('/api/v1/patients')
      .set('Authorization', `Bearer ${testUserToken}`)
      .send({ firstName: 'Blocked', lastName: 'Patient', mobile: '9999999999', gender: 'OTHER' });
    expect(patCreate.status).toBe(403);

    for (const blockedPath of [
      '/api/v1/billing/bills',
      '/api/v1/pharmacy/queue',
      '/api/v1/laboratory/worklist',
      '/api/v1/radiology/worklist',
      '/api/v1/users',
      '/api/v1/settings/audit-logs',
    ]) {
      const res = await request(app).get(blockedPath).set('Authorization', `Bearer ${testUserToken}`);
      expect(res.status).toBe(403);
    }

    // 3. Edit custom role: add View Invoices & Bills (billing.bills.read)
    const editRes = await request(app)
      .put(`/api/v1/roles/${customRoleId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        description: 'OPD desk + read-only billing',
        permissionIds: [patReadId, apptReadId, apptCreateId, billReadId],
      });
    expect(editRes.status).toBe(200);
    expect(editRes.body.data.permissions.length).toBe(4);
    expect(editRes.body.data.description).toBe('OPD desk + read-only billing');

    const updatedUser = await prisma.user.findUnique({
      where: { id: testUserId },
      select: { tokenVersion: true },
    });
    const readOnlyBillingToken = authService.generateAccessToken({
      userId: testUserId,
      tenantId,
      email: `opd-desk-${ts}@rbac.test`,
      roles: [`Test OPD Desk ${ts}`],
      permissions: [
        'patients.read',
        'scheduling.appointments.read',
        'scheduling.appointments.create',
        'billing.bills.read',
      ],
      hospitalId,
      branchId,
      tokenVersion: updatedUser?.tokenVersion ?? 2,
    });
    const billsGet = await request(app)
      .get('/api/v1/billing/bills')
      .set('Authorization', `Bearer ${readOnlyBillingToken}`);
    expect(billsGet.status).toBe(200);
    const billsCreate = await request(app)
      .post('/api/v1/billing/bills')
      .set('Authorization', `Bearer ${readOnlyBillingToken}`)
      .send({});
    expect(billsCreate.status).toBe(403);

    // 4. Delete blocked while assigned (userCount = 1)
    const blockedDel = await request(app)
      .delete(`/api/v1/roles/${customRoleId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(blockedDel.status).toBe(409);

    // 5. Unassign user -> userCount = 0 -> Delete succeeds -> List updates immediately
    const unassignRes = await request(app)
      .delete(`/api/v1/roles/${customRoleId}/assign/${testUserId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(unassignRes.status).toBe(200);

    const delRes = await request(app)
      .delete(`/api/v1/roles/${customRoleId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delRes.status).toBe(200);

    const afterDeleteList = await request(app)
      .get('/api/v1/roles')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(afterDeleteList.body.data.some((r: any) => r.id === customRoleId)).toBe(false);
  }, 90_000);
});
