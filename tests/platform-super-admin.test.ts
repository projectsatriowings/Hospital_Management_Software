import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { prisma } from '../packages/database/src/index';
import { authService } from '../apps/api/src/services/authService';
import { entitlementService } from '../apps/api/src/services/entitlementService';
import { PLATFORM_TENANT_CODE } from '../apps/api/src/utils/platformTenant';

describe('Atriowings Platform Super Admin & Multi-Tenant Isolation', () => {
  let platformToken = '';
  let hospitalAToken = '';
  let hospitalBToken = '';
  let hospitalATenantId = '';
  let hospitalBTenantId = '';
  let hospitalAPatientId = '';
  const suffix = Date.now().toString().slice(-6);

  const platformAdminEmail = `plat-test-${suffix}@atriowings.demo`;
  const hospACode = `HOSPA-${suffix}`;
  const hospBCode = `CLINICB-${suffix}`;
  const hospAEmail = `admin-a-${suffix}@test.org`;
  const hospBEmail = `admin-b-${suffix}@test.org`;
  const testPassword = 'Password123!';

  beforeAll(async () => {
    // Ensure Platform Tenant & Platform Super Admin exist
    const platTenant = await (prisma.tenant as any).upsert({
      where: { code: PLATFORM_TENANT_CODE },
      update: { isActive: true, status: 'ACTIVE', organizationType: 'PLATFORM' },
      create: {
        name: 'Atriowings Platform',
        code: PLATFORM_TENANT_CODE,
        isActive: true,
        status: 'ACTIVE',
        organizationType: 'PLATFORM',
      },
    });

    const platRole = await prisma.role.upsert({
      where: { tenantId_name: { tenantId: platTenant.id, name: 'Platform Super Admin' } },
      update: { isSystem: true },
      create: {
        tenantId: platTenant.id,
        name: 'Platform Super Admin',
        isSystem: true,
      },
    });

    const hash = await authService.hashPassword(testPassword);
    const platUser = await prisma.user.create({
      data: {
        tenantId: platTenant.id,
        email: platformAdminEmail,
        passwordHash: hash,
        firstName: 'Platform',
        lastName: 'Tester',
        isActive: true,
      },
    });
    await prisma.userRole.create({ data: { userId: platUser.id, roleId: platRole.id } });
  });

  afterAll(async () => {
    // Its login sessions keep this user from being deleted, so switch it off first: an active super
    // admin with a password written in this file must never stay in the database.
    await prisma.user.updateMany({ where: { email: platformAdminEmail }, data: { isActive: false } });
    try {
      await prisma.user.deleteMany({ where: { email: platformAdminEmail } });
    } catch {}
  });

  it('1. Platform Super Admin logs in via real auth and gets isPlatformTenant=true', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .set('X-HMS-Client-Type', 'machine')
      .send({ email: platformAdminEmail, password: testPassword });

    expect(res.status).toBe(200);
    expect(res.body.data.accessToken).toBeDefined();
    expect(res.body.data.user.isPlatformTenant).toBe(true);
    platformToken = res.body.data.accessToken;
  });

  it('2. Unauthenticated request to /api/v1/tenants and /api/v1/platform-admin/overview is rejected', async () => {
    const r1 = await request(app).get('/api/v1/tenants');
    expect(r1.status).toBe(401);
    const r2 = await request(app).get('/api/v1/platform-admin/overview');
    expect(r2.status).toBe(401);
  });

  it('3. Platform Super Admin onboards Hospital A with Pharmacy (auto-enabling dependencies) & signed license', async () => {
    const expiry = new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10);
    const res = await request(app)
      .post('/api/v1/platform-admin/customers/onboard')
      .set('Authorization', `Bearer ${platformToken}`)
      .send({
        organizationName: 'Alpha Care Hospital',
        organizationType: 'HOSPITAL',
        customerCode: hospACode,
        contactPerson: 'Dr. Alpha',
        contactEmail: `contact-a-${suffix}@test.org`,
        contactPhone: '9876543210',
        address: '100 Main Road, Anna Nagar',
        country: 'India',
        state: 'Tamil Nadu',
        city: 'Chennai',
        postalCode: '600040',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        hospitalName: 'Alpha Care Main',
        branches: [{ name: 'Main Campus', code: 'MAIN-01' }],
        modules: ['patients', 'pharmacy'],
        adminFirstName: 'Alpha',
        adminLastName: 'Admin',
        adminEmail: hospAEmail,
        adminPassword: testPassword,
        licenseExpiryDate: expiry,
        gracePeriodDays: 14,
        activateImmediately: true,
      });

    expect(res.status).toBe(201);
    expect(res.body.data.tenantCode).toBe(hospACode);
    expect(res.body.data.enabledModules).toContain('pharmacy');
    expect(res.body.data.enabledModules).toContain('inventory'); // auto-resolved dependency
    expect(res.body.data.license.status).toBe('VALID');
    hospitalATenantId = res.body.data.tenantId;
  });

  it('4. Duplicate customerCode or adminEmail is rejected with 409', async () => {
    const expiry = new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10);
    const res = await request(app)
      .post('/api/v1/platform-admin/customers/onboard')
      .set('Authorization', `Bearer ${platformToken}`)
      .send({
        organizationName: 'Duplicate Hospital',
        organizationType: 'HOSPITAL',
        customerCode: hospACode,
        contactPerson: 'Dr. Dup',
        contactEmail: `dup-${suffix}@test.org`,
        contactPhone: '9876543211',
        address: '101 Main Road, Anna Nagar',
        country: 'India',
        state: 'Tamil Nadu',
        city: 'Chennai',
        hospitalName: 'Dup Hospital',
        branches: [{ name: 'Main', code: 'M1' }],
        modules: ['patients'],
        adminFirstName: 'Dup',
        adminLastName: 'Admin',
        adminEmail: `dup-admin-${suffix}@test.org`,
        adminPassword: testPassword,
        licenseExpiryDate: expiry,
      });

    expect(res.status).toBe(409);
  });

  it('5. Platform Super Admin onboards Clinic B with OPD & Scheduling only (no Pharmacy)', async () => {
    const expiry = new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10);
    const res = await request(app)
      .post('/api/v1/platform-admin/customers/onboard')
      .set('Authorization', `Bearer ${platformToken}`)
      .send({
        organizationName: 'Beta Clinic',
        organizationType: 'CLINIC',
        customerCode: hospBCode,
        contactPerson: 'Dr. Beta',
        contactEmail: `contact-b-${suffix}@test.org`,
        contactPhone: '9876543212',
        address: '200 Park Street, Adyar',
        country: 'India',
        state: 'Tamil Nadu',
        city: 'Chennai',
        hospitalName: 'Beta Outpatient Clinic',
        branches: [{ name: 'Adyar Clinic', code: 'ADYAR-01' }],
        modules: ['patients', 'opd', 'scheduling'],
        adminFirstName: 'Beta',
        adminLastName: 'Admin',
        adminEmail: hospBEmail,
        adminPassword: testPassword,
        licenseExpiryDate: expiry,
      });

    expect(res.status).toBe(201);
    expect(res.body.data.enabledModules).not.toContain('pharmacy');
    hospitalBTenantId = res.body.data.tenantId;
  });

  it('6. Hospital A Admin & Clinic B Admin log in with isPlatformTenant=false and cannot access platform endpoints', async () => {
    const resA = await request(app)
      .post('/api/v1/auth/login')
      .set('X-HMS-Client-Type', 'machine')
      .send({ email: hospAEmail, password: testPassword });
    expect(resA.status).toBe(200);
    expect(resA.body.data.user.isPlatformTenant).toBe(false);
    hospitalAToken = resA.body.data.accessToken;

    const resB = await request(app)
      .post('/api/v1/auth/login')
      .set('X-HMS-Client-Type', 'machine')
      .send({ email: hospBEmail, password: testPassword });
    expect(resB.status).toBe(200);
    expect(resB.body.data.user.isPlatformTenant).toBe(false);
    hospitalBToken = resB.body.data.accessToken;

    // Hospital Admin blocked from platform endpoints
    const platCheck1 = await request(app)
      .get('/api/v1/platform-admin/overview')
      .set('Authorization', `Bearer ${hospitalAToken}`);
    expect(platCheck1.status).toBe(403);

    const platCheck2 = await request(app)
      .get('/api/v1/tenants')
      .set('Authorization', `Bearer ${hospitalAToken}`);
    expect(platCheck2.status).toBe(403);
  });

  it('7. Module enforcement: Clinic B cannot access Pharmacy API (404 MODULE_NOT_ENABLED)', async () => {
    const res = await request(app)
      .get('/api/v1/pharmacy/dispensings')
      .set('Authorization', `Bearer ${hospitalBToken}`);
    expect(res.status).toBe(404);
  });

  it('8. Tenant isolation: Hospital A patient is completely inaccessible to Clinic B', async () => {
    const hospA = await prisma.hospital.findFirst({ where: { tenantId: hospitalATenantId } });
    const createdPat = await prisma.patient.create({
      data: {
        tenantId: hospitalATenantId,
        hospitalId: hospA!.id,
        mrn: `MRN-ISO-${Date.now()}`,
        firstName: 'Ravi',
        lastName: 'Shankar',
        dateOfBirth: new Date('1990-05-15'),
        gender: 'MALE',
        mobile: '9876501234',
      },
    });
    hospitalAPatientId = createdPat.id;

    // Clinic B tries to fetch Hospital A's patient by ID
    const crossFetch = await request(app)
      .get(`/api/v1/patients/${hospitalAPatientId}`)
      .set('Authorization', `Bearer ${hospitalBToken}`);
    expect(crossFetch.status).toBe(404);
  });

  it('9. Customer lifecycle: Suspending Hospital A blocks login & existing JWTs; reactivating restores access', async () => {
    const susp = await request(app)
      .post(`/api/v1/platform-admin/customers/${hospitalATenantId}/suspend`)
      .set('Authorization', `Bearer ${platformToken}`)
      .send({ reason: 'Non-payment test' });
    expect(susp.status).toBe(200);

    // Existing JWT blocked
    const blockedReq = await request(app)
      .get('/api/v1/patients')
      .set('Authorization', `Bearer ${hospitalAToken}`);
    expect(blockedReq.status).toBe(403);

    // New login blocked
    const blockedLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: hospAEmail, password: testPassword });
    expect([401, 403]).toContain(blockedLogin.status);

    // Reactivate
    const act = await request(app)
      .post(`/api/v1/platform-admin/customers/${hospitalATenantId}/activate`)
      .set('Authorization', `Bearer ${platformToken}`);
    expect(act.status).toBe(200);

    const restoredLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: hospAEmail, password: testPassword });
    expect(restoredLogin.status).toBe(200);
  });

  it('10. License lifecycle: Revoked license locks the tenant out (sign-in, reads, writes); renewal restores access', async () => {
    const rev = await request(app)
      .put(`/api/v1/platform-admin/customers/${hospitalATenantId}/license`)
      .set('Authorization', `Bearer ${platformToken}`)
      .send({
        expiresAt: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10),
        revoke: true,
        revokeReason: 'Test revoke',
      });
    expect(rev.status).toBe(200);
    expect(rev.body.data.status).toBe('REVOKED');

    // The tenant is locked out: existing sessions cannot read, and nobody can sign in
    const readRes = await request(app)
      .get('/api/v1/patients')
      .set('Authorization', `Bearer ${hospitalAToken}`);
    expect(readRes.status).toBe(403);
    expect(readRes.body.error.code).toBe('LICENSE_REVOKED');
    const blockedLogin = await request(app)
      .post('/api/v1/auth/login')
      .set('X-HMS-Client-Type', 'machine')
      .send({ email: hospAEmail, password: testPassword });
    expect(blockedLogin.status).toBe(403);
    expect(blockedLogin.body.error.code).toBe('LICENSE_REVOKED');

    // Writes blocked
    const writeRes = await request(app)
      .post('/api/v1/patients')
      .set('Authorization', `Bearer ${hospitalAToken}`)
      .send({
        firstName: 'Test',
        lastName: 'Blocked',
        dateOfBirth: '1990-01-01',
        gender: 'MALE',
        mobile: '9876509999',
        address: '123 Test Street, Chennai',
        city: 'Chennai',
        postalCode: '600001',
        emergencyContactName: 'Test Contact',
        emergencyContactPhone: '9876509998',
        emergencyRelationship: 'SPOUSE',
        hasKnownAllergies: false,
      });
    expect(writeRes.status).toBe(403);

    // Renew license
    const ren = await request(app)
      .put(`/api/v1/platform-admin/customers/${hospitalATenantId}/license`)
      .set('Authorization', `Bearer ${platformToken}`)
      .send({
        expiresAt: new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10),
        revoke: false,
      });
    expect(ren.status).toBe(200);
    expect(ren.body.data.status).toBe('VALID');
    const loginAgain = await request(app)
      .post('/api/v1/auth/login')
      .set('X-HMS-Client-Type', 'machine')
      .send({ email: hospAEmail, password: testPassword });
    expect(loginAgain.status).toBe(200);
  });

  it('11. Demo status endpoint exposes both demo experiences when enabled', async () => {
    // Demo login is off unless ENABLE_DEMO_LOGIN=true (and never in production)
    const previous = process.env.ENABLE_DEMO_LOGIN;
    process.env.ENABLE_DEMO_LOGIN = 'true';
    const res = await request(app).get('/api/v1/auth/demo-status');
    if (previous === undefined) delete process.env.ENABLE_DEMO_LOGIN;
    else process.env.ENABLE_DEMO_LOGIN = previous;
    expect(res.status).toBe(200);
    expect(res.body.data.enabled).toBe(true);
    const types = res.body.data.options.map((o: any) => o.type);
    expect(types).toContain('platform_admin');
    expect(types).toContain('hospital_admin');
  });

  it('12. Platform accounts cannot use hospital modules; hospital admins can view pharmacy and video visits', async () => {
    for (const path of ['/api/v1/patients', '/api/v1/billing/bills', '/api/v1/scheduling/appointments']) {
      const res = await request(app).get(path).set('Authorization', `Bearer ${platformToken}`);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('PLATFORM_ACCOUNT_NO_HOSPITAL_ACCESS');
    }
    // The platform portal itself still works
    const overview = await request(app)
      .get('/api/v1/platform-admin/overview')
      .set('Authorization', `Bearer ${platformToken}`);
    expect(overview.status).toBe(200);

    const login = await request(app)
      .post('/api/v1/auth/login')
      .set('X-HMS-Client-Type', 'machine')
      .send({ email: hospAEmail, password: testPassword });
    expect(login.status).toBe(200);
    const perms: string[] = login.body.data.user.permissions;
    expect(perms).toEqual(expect.arrayContaining(['pharmacy.read', 'telemedicine.read']));
    // View-only: no dispensing or consulting
    expect(perms).not.toContain('pharmacy.dispense');
    expect(perms).not.toContain('telemedicine.consult');
  });

  it('13. Lost module rows: every platform screen shows the licensed modules, and saving Operation Theatre works', async () => {
    const bought = ['foundation', 'inventory', 'patients', 'pharmacy'];
    const asPlatform = (r: request.Test) => r.set('Authorization', `Bearer ${platformToken}`);

    await prisma.tenantEntitlement.deleteMany({ where: { tenantId: hospitalATenantId } });
    entitlementService.invalidateCache(hospitalATenantId);

    const list = await asPlatform(request(app).get(`/api/v1/platform-admin/customers?compact=true&search=${hospACode}`));
    expect(list.status).toBe(200);
    expect([...list.body.data[0].enabledModules].sort()).toEqual(bought);
    const detail = await asPlatform(request(app).get(`/api/v1/platform-admin/customers/${hospitalATenantId}`));
    expect([...detail.body.data.enabledModules].sort()).toEqual(bought);
    const licenses = await asPlatform(request(app).get(`/api/v1/platform-admin/licenses?search=${hospACode}`));
    expect(licenses.body.data[0].enabledModulesCount).toBe(bought.length);

    // Renewing the license while the rows are missing must not empty its module list
    const renewed = await asPlatform(
      request(app).put(`/api/v1/platform-admin/customers/${hospitalATenantId}/license`)
    ).send({ expiresAt: new Date(Date.now() + 200 * 86400000).toISOString().slice(0, 10) });
    expect(renewed.status).toBe(200);
    expect([...renewed.body.data.modules].sort()).toEqual(bought);

    const saved = await asPlatform(
      request(app).put(`/api/v1/platform-admin/customers/${hospitalATenantId}/modules`)
    ).send({ modules: [...bought, 'ot'] });
    expect(saved.status).toBe(200);
    expect(saved.body.data.enabledModules).toContain('ot');

    const login = await request(app)
      .post('/api/v1/auth/login')
      .set('X-HMS-Client-Type', 'machine')
      .send({ email: hospAEmail, password: testPassword });
    expect(login.body.data.enabledModules).toContain('ot');
    const theatre = await request(app)
      .post('/api/v1/ot/theatres')
      .set('Authorization', `Bearer ${login.body.data.accessToken}`)
      .send({ name: 'Test OT 1', code: 'TOT-01' });
    expect(theatre.status).toBe(201);
    expect(theatre.body.data).toMatchObject({ code: 'TOT-01', status: 'AVAILABLE' });
  });
});
