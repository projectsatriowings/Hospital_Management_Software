import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app } from './apps/api/src/index';
import { prisma } from './packages/database/src/index';
import { authService } from './apps/api/src/services/authService';
import { LicensingService } from './packages/modules/src/licensing';
import { provisionTenant } from './scripts/provision';

describe('Workstream D: Ed25519 Licensing, Provisioning CLI & Module Manager', () => {
  let superAdminToken: string;
  let tenantId: string;
  let hospitalId: string;

  beforeAll(async () => {
    // 1. Setup Tenant
    const tenant = await prisma.tenant.upsert({
      where: { code: 'TEST-TENANT-LIC' },
      update: {},
      create: { name: 'Hospital Licensing Test', code: 'TEST-TENANT-LIC' },
    });
    tenantId = tenant.id;

    // Enable analytics & patients modules
    await Promise.all([
      prisma.tenantEntitlement.upsert({
        where: { tenantId_moduleId: { tenantId, moduleId: 'analytics' } },
        update: { enabled: true },
        create: { tenantId, moduleId: 'analytics', enabled: true },
      }),
      prisma.tenantEntitlement.upsert({
        where: { tenantId_moduleId: { tenantId, moduleId: 'patients' } },
        update: { enabled: true },
        create: { tenantId, moduleId: 'patients', enabled: true },
      }),
    ]);

    const hospital =
      (await prisma.hospital.findFirst({ where: { tenantId } })) ||
      (await prisma.hospital.create({
        data: { tenantId, name: 'Licensing Test Center' },
      }));
    hospitalId = hospital.id;

    // Create Super Admin user
    const adminUser = await prisma.user.upsert({
      where: { email: 'super.admin@licensing-test.com' },
      update: {},
      create: {
        tenantId,
        email: 'super.admin@licensing-test.com',
        passwordHash: await authService.hashPassword('Password123!'),
        firstName: 'System',
        lastName: 'Admin',
      },
    });

    superAdminToken = authService.generateAccessToken({
      userId: adminUser.id,
      tenantId,
      email: adminUser.email,
      roles: ['HospitalAdmin', 'Platform Super Admin'],
      permissions: ['*'],
      hospitalId,
    });
  });

  describe('1. Ed25519 Cryptographic Licensing Service', () => {
    const keyPair = LicensingService.generateKeyPair();

    it('generates, signs, and validates a valid Ed25519 license', () => {
      const now = new Date();
      const expiresAt = new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000); // 1 year

      const license = LicensingService.issueLicense(
        {
          clientId: 'HOSPITAL-ALBANY-01',
          clientName: 'Albany Medical Center',
          tier: 'STANDARD',
          modules: ['patients', 'scheduling', 'opd'],
          limits: { users: 50, beds: 100, hospitals: 1 },
          issuedAt: now.toISOString(),
          expiresAt: expiresAt.toISOString(),
        },
        keyPair.privateKey
      );

      expect(license.signature).toBeDefined();
      expect(license.payload.clientId).toBe('HOSPITAL-ALBANY-01');

      const verification = LicensingService.verifyLicense(license, keyPair.publicKey);
      expect(verification.isValid).toBe(true);
      expect(verification.readOnly).toBe(false);
      expect(verification.inGracePeriod).toBe(false);
    });

    it('detects and rejects a tampered license payload', () => {
      const now = new Date();
      const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

      const license = LicensingService.issueLicense(
        {
          clientId: 'HOSPITAL-HONEST-01',
          clientName: 'Honest Care',
          tier: 'BASIC',
          modules: ['patients'],
          limits: { users: 5, beds: 10, hospitals: 1 },
          issuedAt: now.toISOString(),
          expiresAt: expiresAt.toISOString(),
        },
        keyPair.privateKey
      );

      // Malicious tamper: inject extra module into payload without resigning
      const tampered = JSON.parse(JSON.stringify(license));
      tampered.payload.modules.push('billing', 'pharmacy');

      const verification = LicensingService.verifyLicense(tampered, keyPair.publicKey);
      expect(verification.isValid).toBe(false);
      expect(verification.reason).toBe('INVALID_SIGNATURE');
    });

    it('enforces 14-day clinical safety grace period on expired license', () => {
      const now = new Date();
      // Expired 5 days ago (well within 14-day grace period)
      const fiveDaysAgo = new Date(now.getTime() - 5 * 24 * 60 * 60 * 1000);
      const fortyDaysAgo = new Date(now.getTime() - 40 * 24 * 60 * 60 * 1000);

      const license = LicensingService.issueLicense(
        {
          clientId: 'HOSPITAL-EXPIRED-GRACE',
          clientName: 'Grace Hospital',
          tier: 'BASIC',
          modules: ['patients'],
          limits: { users: 10, beds: 10, hospitals: 1 },
          issuedAt: fortyDaysAgo.toISOString(),
          expiresAt: fiveDaysAgo.toISOString(),
        },
        keyPair.privateKey
      );

      const verification = LicensingService.verifyLicense(license, keyPair.publicKey);
      expect(verification.isValid).toBe(false);
      expect(verification.inGracePeriod).toBe(true);
      expect(verification.readOnly).toBe(false); // Grace period keeps critical workflows operational
    });

    it('enforces read-only safety fallback when expiration exceeds 14-day grace period', () => {
      const now = new Date();
      // Expired 30 days ago (past the 14-day grace period)
      const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      const sixtyDaysAgo = new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000);

      const license = LicensingService.issueLicense(
        {
          clientId: 'HOSPITAL-EXPIRED-LOCKED',
          clientName: 'Locked Out Clinic',
          tier: 'BASIC',
          modules: ['patients'],
          limits: { users: 10, beds: 10, hospitals: 1 },
          issuedAt: sixtyDaysAgo.toISOString(),
          expiresAt: thirtyDaysAgo.toISOString(),
        },
        keyPair.privateKey
      );

      const verification = LicensingService.verifyLicense(license, keyPair.publicKey);
      expect(verification.isValid).toBe(false);
      expect(verification.inGracePeriod).toBe(false);
      expect(verification.readOnly).toBe(true); // Read-only mode for historical record lookup without writing
    });
  });

  describe('2. Idempotent Provisioning Engine', () => {
    it('provisions a complete client edition with tenant, branch, admin, entitlements, and license', async () => {
      const result = await provisionTenant({
        clientName: 'Prov St Jude Care',
        clientCode: 'TEST-ST-JUDE',
        preset: 'patients-only',
        adminEmail: 'admin@st-jude-test.com',
        adminFirstName: 'Francis',
        adminLastName: 'Jude',
        adminPassword: 'TemporaryPass123!',
      });

      expect(result.tenant.id).toBeDefined();
      expect(result.tenant.code).toBe('TEST-ST-JUDE');
      expect(result.hospital.id).toBeDefined();
      expect(result.branch.id).toBeDefined();
      expect(result.adminUser.email).toBe('admin@st-jude-test.com');
      expect(result.adminUser.requiresPasswordChange).toBe(true);
      expect(result.entitlements.length).toBeGreaterThanOrEqual(2); // foundation, patients
      expect(result.license).toBeDefined();
      expect(result.license.signature).toBeDefined();

      // Idempotency: run again for same client code
      const secondRun = await provisionTenant({
        clientName: 'Prov St Jude Care',
        clientCode: 'TEST-ST-JUDE',
        preset: 'patients-only',
        adminEmail: 'admin@st-jude-test.com',
        adminFirstName: 'Francis',
        adminLastName: 'Jude',
      });

      expect(secondRun.tenant.id).toBe(result.tenant.id);
      expect(secondRun.hospital.id).toBe(result.hospital.id);
    }, 60000);
  });

  describe('3. Module Manager API & Dynamic Entitlements', () => {
    const prevPlatformCode = process.env.PLATFORM_TENANT_CODE;
    beforeAll(() => {
      process.env.PLATFORM_TENANT_CODE = 'TEST-TENANT-LIC';
    });
    afterAll(() => {
      if (prevPlatformCode === undefined) delete process.env.PLATFORM_TENANT_CODE;
      else process.env.PLATFORM_TENANT_CODE = prevPlatformCode;
    });

    it('retrieves active modules and available presets for tenant', async () => {
      const res = await request(app)
        .get('/api/v1/enterprise/modules')
        .set('Authorization', `Bearer ${superAdminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveProperty('modules');
      expect(res.body.data).toHaveProperty('presets');
      expect(res.body.data.presets.length).toBeGreaterThanOrEqual(6);
    });

    it('applies client edition preset (e.g. opd-clinic)', async () => {
      const res = await request(app)
        .post('/api/v1/enterprise/modules/apply-preset')
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({
          presetId: 'opd-clinic',
        });

      expect(res.status).toBe(200);
      expect(res.body.data.enabledModules).toContain('patients');
      expect(res.body.data.enabledModules).toContain('scheduling');
      expect(res.body.data.enabledModules).toContain('opd');
    });

    it('rejects disabling a module that other active modules require', async () => {
      // With opd-clinic active, opd requires patients. Attempting to disable patients must be rejected.
      const res = await request(app)
        .put('/api/v1/enterprise/modules/patients')
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({
          enabled: false,
          autoEnableDependencies: false,
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('MODULE_DEPENDENCY_ERROR');
      expect(res.body.error.message).toContain('required by');
    });
  });

  describe('4. License Quota Enforcement & Status Endpoint', () => {
    it('enforces maxUsers, maxBeds, and maxHospitals quotas via enforceLicenseQuota', async () => {
      const { enforceLicenseQuota } = await import('../apps/api/src/utils/licenseQuota');
      const kp = LicensingService.generateKeyPair();
      const signed = LicensingService.issueLicense(
        {
          clientId: 'TEST-TENANT-LIC',
          clientName: 'Hospital Licensing Test',
          modules: ['foundation', 'patients'],
          limits: { maxUsers: 2, maxBeds: 5, maxHospitals: 1 },
          issuedAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 60 * 86400000).toISOString(),
          gracePeriodDays: 14,
        },
        kp.privateKey,
        kp.publicKey
      );

      const existingSetting = await prisma.systemSetting.findFirst({
        where: { tenantId, key: 'license_signed_json' },
      });
      if (existingSetting) {
        await prisma.systemSetting.update({
          where: { id: existingSetting.id },
          data: { value: JSON.stringify(signed) },
        });
      } else {
        await prisma.systemSetting.create({
          data: { tenantId, key: 'license_signed_json', value: JSON.stringify(signed) },
        });
      }

      // Below limits -> resolves
      await expect(enforceLicenseQuota(tenantId, 'users', 1)).resolves.toBeUndefined();
      await expect(enforceLicenseQuota(tenantId, 'beds', 4)).resolves.toBeUndefined();
      await expect(enforceLicenseQuota(tenantId, 'hospitals', 0)).resolves.toBeUndefined();

      // At/above limits -> rejects with specific error codes
      await expect(enforceLicenseQuota(tenantId, 'users', 2)).rejects.toMatchObject({
        code: 'USER_LIMIT_EXCEEDED',
      });
      await expect(enforceLicenseQuota(tenantId, 'beds', 5)).rejects.toMatchObject({
        code: 'BED_LIMIT_EXCEEDED',
      });
      await expect(enforceLicenseQuota(tenantId, 'hospitals', 1)).rejects.toMatchObject({
        code: 'HOSPITAL_LIMIT_EXCEEDED',
      });
    });

    it('reports revoked status accurately from GET /api/v1/licensing/status', async () => {
      const existingSetting = await prisma.systemSetting.findFirst({
        where: { tenantId, key: 'license_signed_json' },
      });
      const parsed = JSON.parse(existingSetting!.value);
      await prisma.systemSetting.update({
        where: { id: existingSetting!.id },
        data: {
          value: JSON.stringify({
            ...parsed,
            revoked: true,
            revokedReason: 'Non-payment test',
          }),
        },
      });

      const res = await request(app)
        .get('/api/v1/licensing/status')
        .set('Authorization', `Bearer ${superAdminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.data.revoked).toBe(true);
      expect(res.body.data.isReadOnly).toBe(true);
      expect(res.body.data.isValid).toBe(false);
      expect(res.body.data.error).toBe('LICENSE_REVOKED');
      expect(res.body.data.revokedReason).toBe('Non-payment test');
    });
  });

  describe('5. E2E Clinical Safety Grace Period, Read-Only & Revoke/Renew Enforcement', () => {
    let customerTenantId: string;
    let customerHospitalId: string;
    let customerToken: string;
    let platformAdminToken: string;
    const prevPlatformCode = process.env.PLATFORM_TENANT_CODE;

    beforeAll(async () => {
      // Ensure a platform tenant exists for /platform-admin routes
      const platCode = prevPlatformCode || 'ATRIOWINGS-PLATFORM';
      process.env.PLATFORM_TENANT_CODE = platCode;
      const platTenant = await prisma.tenant.upsert({
        where: { code: platCode },
        update: {},
        create: { name: 'Atriowings Platform', code: platCode, isActive: true },
      });
      const platUser = await prisma.user.upsert({
        where: { email: 'plat.e2e@licensing-test.com' },
        update: { tenantId: platTenant.id },
        create: {
          tenantId: platTenant.id,
          email: 'plat.e2e@licensing-test.com',
          passwordHash: await authService.hashPassword('Password123!'),
          firstName: 'Platform',
          lastName: 'Admin',
        },
      });
      platformAdminToken = authService.generateAccessToken({
        userId: platUser.id,
        tenantId: platTenant.id,
        email: platUser.email,
        roles: ['Platform Super Admin'],
        permissions: ['*'],
      });

      // Create customer tenant with foundation + patients modules
      const custTenant = await prisma.tenant.upsert({
        where: { code: 'TEST-GRACE-E2E' },
        update: { isActive: true },
        create: { name: 'Grace E2E Hospital', code: 'TEST-GRACE-E2E', isActive: true },
      });
      customerTenantId = custTenant.id;

      for (const mod of ['foundation', 'patients']) {
        await prisma.tenantEntitlement.upsert({
          where: { tenantId_moduleId: { tenantId: customerTenantId, moduleId: mod } },
          update: { enabled: true },
          create: { tenantId: customerTenantId, moduleId: mod, enabled: true },
        });
      }

      const hosp =
        (await prisma.hospital.findFirst({ where: { tenantId: customerTenantId } })) ||
        (await prisma.hospital.create({
          data: { tenantId: customerTenantId, name: 'Grace E2E Medical Center', isActive: true },
        }));
      customerHospitalId = hosp.id;

      const custUser = await prisma.user.upsert({
        where: { email: 'doctor.e2e@grace-test.com' },
        update: { tenantId: customerTenantId },
        create: {
          tenantId: customerTenantId,
          email: 'doctor.e2e@grace-test.com',
          passwordHash: await authService.hashPassword('Password123!'),
          firstName: 'Dr',
          lastName: 'Grace',
        },
      });
      customerToken = authService.generateAccessToken({
        userId: custUser.id,
        tenantId: customerTenantId,
        hospitalId: customerHospitalId,
        email: custUser.email,
        roles: ['HospitalAdmin'],
        permissions: ['patients.read', 'patients.create'],
      });
    });

    afterAll(async () => {
      if (prevPlatformCode === undefined) delete process.env.PLATFORM_TENANT_CODE;
      else process.env.PLATFORM_TENANT_CODE = prevPlatformCode;
    });

    it('1) Grace Period: allows both reads and writes while warning via /licensing/status', async () => {
      const threeDaysAgo = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);
      const issueRes = await request(app)
        .put(`/api/v1/platform-admin/customers/${customerTenantId}/license`)
        .set('Authorization', `Bearer ${platformAdminToken}`)
        .send({ expiresAt: threeDaysAgo, gracePeriodDays: 14, maxUsers: 50, maxBeds: 100, maxHospitals: 1 });
      expect(issueRes.status).toBe(200);
      expect(issueRes.body.data.status).toBe('GRACE_PERIOD');

      const statusRes = await request(app)
        .get('/api/v1/licensing/status')
        .set('Authorization', `Bearer ${customerToken}`);
      expect(statusRes.status).toBe(200);
      expect(statusRes.body.data.inGracePeriod).toBe(true);
      expect(statusRes.body.data.isReadOnly).toBe(false);
      expect(statusRes.body.data.graceDaysRemaining).toBeGreaterThan(0);

      // Writes succeed during grace period
      const createRes = await request(app)
        .post('/api/v1/patients')
        .set('Authorization', `Bearer ${customerToken}`)
        .send({
          firstName: 'Grace',
          lastName: 'Patient',
          gender: 'FEMALE',
          age: 32,
          mobile: '9876543210',
          address: '123 Clinical Safety Street',
          city: 'Bengaluru',
          postalCode: '560001',
          emergencyContactName: 'Ravi Kumar',
          emergencyContactPhone: '9876500001',
          emergencyRelationship: 'Spouse',
          hasKnownAllergies: false,
          confirmDuplicate: true,
        });
      if (createRes.status !== 201) {
        throw new Error(`Expected 201, got ${createRes.status}: ${JSON.stringify(createRes.body)}`);
      }
      expect(createRes.status).toBe(201);

      // Reads succeed during grace period
      const listRes = await request(app)
        .get('/api/v1/patients')
        .set('Authorization', `Bearer ${customerToken}`);
      expect(listRes.status).toBe(200);
    });

    it('2) Past Grace Period: blocks the whole tenant (reads and writes) with 403 LICENSE_EXPIRED', async () => {
      const twentyDaysAgo = new Date(Date.now() - 20 * 86400000).toISOString().slice(0, 10);
      const issueRes = await request(app)
        .put(`/api/v1/platform-admin/customers/${customerTenantId}/license`)
        .set('Authorization', `Bearer ${platformAdminToken}`)
        .send({ expiresAt: twentyDaysAgo, gracePeriodDays: 14, maxUsers: 50, maxBeds: 100, maxHospitals: 1 });
      expect(issueRes.status).toBe(200);
      expect(issueRes.body.data.status).toBe('EXPIRED');

      const statusRes = await request(app)
        .get('/api/v1/licensing/status')
        .set('Authorization', `Bearer ${customerToken}`);
      expect(statusRes.status).toBe(200);
      expect(statusRes.body.data.isExpired).toBe(true);
      expect(statusRes.body.data.inGracePeriod).toBe(false);
      expect(statusRes.body.data.isReadOnly).toBe(true);
      expect(statusRes.body.data.error).toBe('LICENSE_EXPIRED_READ_ONLY');

      // The tenant is locked out: reads are refused too
      const listRes = await request(app)
        .get('/api/v1/patients')
        .set('Authorization', `Bearer ${customerToken}`);
      expect(listRes.status).toBe(403);

      // Writes MUST be blocked
      const createRes = await request(app)
        .post('/api/v1/patients')
        .set('Authorization', `Bearer ${customerToken}`)
        .send({
          firstName: 'Blocked',
          lastName: 'Patient',
          gender: 'MALE',
          phone: '9876543211',
        });
      expect(createRes.status).toBe(403);
      expect(['LICENSE_EXPIRED', 'SUBSCRIPTION_EXPIRED']).toContain(createRes.body.error.code);
      expect(['LICENSE_EXPIRED', 'SUBSCRIPTION_EXPIRED']).toContain(listRes.body.error.code);
    });

    it('3) Revoked License: blocks the whole tenant (reads and writes) with 403 LICENSE_REVOKED', async () => {
      const nextYear = new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10);
      await request(app)
        .put(`/api/v1/platform-admin/customers/${customerTenantId}/license`)
        .set('Authorization', `Bearer ${platformAdminToken}`)
        .send({ expiresAt: nextYear, gracePeriodDays: 14, maxUsers: 50, maxBeds: 100, maxHospitals: 1 });

      const revokeRes = await request(app)
        .put(`/api/v1/platform-admin/customers/${customerTenantId}/license`)
        .set('Authorization', `Bearer ${platformAdminToken}`)
        .send({ revoke: true, revokeReason: 'Suspended for E2E proof' });
      expect(revokeRes.status).toBe(200);
      expect(revokeRes.body.data.status).toBe('REVOKED');

      const statusRes = await request(app)
        .get('/api/v1/licensing/status')
        .set('Authorization', `Bearer ${customerToken}`);
      expect(statusRes.status).toBe(200);
      expect(statusRes.body.data.revoked).toBe(true);
      expect(statusRes.body.data.isReadOnly).toBe(true);
      expect(statusRes.body.data.error).toBe('LICENSE_REVOKED');

      // The tenant is locked out: reads are refused too
      const listRes = await request(app)
        .get('/api/v1/patients')
        .set('Authorization', `Bearer ${customerToken}`);
      expect(listRes.status).toBe(403);

      // Writes MUST be blocked
      const createRes = await request(app)
        .post('/api/v1/patients')
        .set('Authorization', `Bearer ${customerToken}`)
        .send({
          firstName: 'Revoked',
          lastName: 'Patient',
          gender: 'MALE',
          phone: '9876543212',
        });
      expect(createRes.status).toBe(403);
      expect(createRes.body.error.code).toBe('LICENSE_REVOKED');
      expect(listRes.body.error.code).toBe('LICENSE_REVOKED');
    });

    it('4) Renewed / Re-issued License: restores full read/write access', async () => {
      const nextYear = new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10);
      const renewRes = await request(app)
        .put(`/api/v1/platform-admin/customers/${customerTenantId}/license`)
        .set('Authorization', `Bearer ${platformAdminToken}`)
        .send({ expiresAt: nextYear, gracePeriodDays: 14, maxUsers: 50, maxBeds: 100, maxHospitals: 1 });
      expect(renewRes.status).toBe(200);
      expect(renewRes.body.data.status).toBe('VALID');

      const statusRes = await request(app)
        .get('/api/v1/licensing/status')
        .set('Authorization', `Bearer ${customerToken}`);
      expect(statusRes.status).toBe(200);
      expect(statusRes.body.data.isValid).toBe(true);
      expect(statusRes.body.data.isReadOnly).toBe(false);
      expect(statusRes.body.data.revoked).toBe(false);

      const createRes = await request(app)
        .post('/api/v1/patients')
        .set('Authorization', `Bearer ${customerToken}`)
        .send({
          firstName: 'Restored',
          lastName: 'Patient',
          gender: 'FEMALE',
          age: 29,
          mobile: '9876543213',
          address: '456 Restored Access Avenue',
          city: 'Bengaluru',
          postalCode: '560001',
          emergencyContactName: 'Priya Sharma',
          emergencyContactPhone: '9876500002',
          emergencyRelationship: 'Parent',
          hasKnownAllergies: false,
          confirmDuplicate: true,
        });
      if (createRes.status !== 201) {
        throw new Error(`Expected 201, got ${createRes.status}: ${JSON.stringify(createRes.body)}`);
      }
      expect(createRes.status).toBe(201);
    });
  });
});
