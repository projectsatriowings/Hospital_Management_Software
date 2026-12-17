import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { prisma } from '@enterprise-hms/database';
import { app } from '../apps/api/src/index';
import { authService } from '../apps/api/src/services/authService';
import { validateSafeExternalUrl } from '../apps/api/src/utils/urlSafety';
import { storageService } from '../apps/api/src/services/storage';
import { resetInMemoryRateLimits } from '../apps/api/src/middleware/rateLimit';
import { signPublicReportToken } from '../apps/api/src/routes/laboratory';

describe('Wave 1 — Security & Access Control Hardening', () => {
  let tenantId: string;
  let tenantCode: string;
  let hospitalId: string;
  let branchId: string;
  let adminToken: string;
  let nurseToken: string;
  let adminUserId: string;
  let nurseUserId: string;
  let auditId: string;
  const suffix = Date.now().toString(36);

  beforeAll(async () => {
    const tenant = await prisma.tenant.create({
      data: {
        name: `Wave1 Sec Hospital ${suffix}`,
        code: `W1SEC-${suffix}`,
        status: 'ACTIVE',
        isActive: true,
      },
    });
    tenantId = tenant.id;
    tenantCode = tenant.code;

    const hospital = await prisma.hospital.create({
      data: { tenantId, name: `Wave1 Hospital ${suffix}` },
    });
    hospitalId = hospital.id;

    const branch = await prisma.branch.create({
      data: { hospitalId, name: 'Main Branch', code: `W1B-${suffix}` },
    });
    branchId = branch.id;

    const pwHash = await authService.hashPassword('TestPass123!');
    const adminUser = await prisma.user.create({
      data: {
        tenantId,
        email: `w1-admin-${suffix}@test.local`,
        passwordHash: pwHash,
        firstName: 'Admin',
        lastName: 'User',
        isActive: true,
      },
    });
    adminUserId = adminUser.id;

    const nurseUser = await prisma.user.create({
      data: {
        tenantId,
        email: `w1-nurse-${suffix}@test.local`,
        passwordHash: pwHash,
        firstName: 'Nurse',
        lastName: 'User',
        isActive: true,
      },
    });
    nurseUserId = nurseUser.id;

    await prisma.systemSetting.createMany({
      data: [
        { tenantId, key: 'hospital.displayName', value: 'Wave1 Hospital' },
        { tenantId, key: 'portal_acct_secret_test', value: '{"passwordHash":"$argon2id$secret"}' },
        { tenantId, key: 'webhook_evt_test_1', value: '{"processed":true}' },
      ],
    });

    const audit = await prisma.auditLog.create({
      data: {
        tenantId,
        userId: adminUserId,
        action: 'TEST_AUDIT',
        entity: 'User',
        entityId: adminUserId,
        after: { email: 'a@b.com', passwordHash: 'secret_hash_value', token: 'secret_tok' },
      },
    });
    auditId = audit.id;

    adminToken = authService.generateAccessToken({
      userId: adminUserId,
      tenantId,
      hospitalId,
      branchId,
      email: adminUser.email,
      roles: ['Hospital Admin'],
      permissions: ['*'],
    });

    nurseToken = authService.generateAccessToken({
      userId: nurseUserId,
      tenantId,
      hospitalId,
      branchId,
      email: nurseUser.email,
      roles: ['Nurse'],
      permissions: ['patients.read', 'ipd.nursing.read'],
    });
  });

  afterAll(async () => {
    resetInMemoryRateLimits();
    if (!tenantId) return;
    await prisma.auditLog.deleteMany({ where: { tenantId } });
    await prisma.systemSetting.deleteMany({ where: { tenantId } });
    await prisma.user.deleteMany({ where: { tenantId } });
    await prisma.branch.deleteMany({ where: { hospitalId } });
    await prisma.hospital.deleteMany({ where: { tenantId } });
    await prisma.tenant.deleteMany({ where: { id: tenantId } });
  });

  it('blocks unauthorized GET /settings and redacts sensitive keys for admins', async () => {
    const unauthRes = await request(app)
      .get('/api/v1/settings')
      .set('Authorization', `Bearer ${nurseToken}`);
    expect(unauthRes.status).toBe(403);

    const adminRes = await request(app)
      .get('/api/v1/settings')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminRes.status).toBe(200);
    expect(adminRes.body.data.values['hospital.displayName']).toBe('Wave1 Hospital');
    expect(adminRes.body.data.values['portal_acct_secret_test']).toBeUndefined();
    expect(adminRes.body.data.values['webhook_evt_test_1']).toBeUndefined();

    const secretKeyRes = await request(app)
      .get('/api/v1/settings/portal_acct_secret_test')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(secretKeyRes.status).toBe(403);
  });

  it('blocks unauthorized GET /audit and redacts sensitive fields', async () => {
    const unauthList = await request(app)
      .get('/api/v1/audit')
      .set('Authorization', `Bearer ${nurseToken}`);
    expect(unauthList.status).toBe(403);

    const unauthOne = await request(app)
      .get(`/api/v1/audit/${auditId}`)
      .set('Authorization', `Bearer ${nurseToken}`);
    expect(unauthOne.status).toBe(403);

    const adminOne = await request(app)
      .get(`/api/v1/audit/${auditId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminOne.status).toBe(200);
    expect(adminOne.body.data.after.passwordHash).toBe('[REDACTED]');
    expect(adminOne.body.data.after.token).toBe('[REDACTED]');
  });

  it('protects public lab report with signed expiring tokens', async () => {
    const missingTok = await request(app).get('/api/v1/laboratory/report/public/LAB-20261210-9999');
    expect(missingTok.status).toBe(401);

    const wrongSampleTok = signPublicReportToken('LAB-20261210-1111', tenantId);
    const mismatchRes = await request(app).get(
      `/api/v1/laboratory/report/public/LAB-20261210-9999?token=${encodeURIComponent(wrongSampleTok)}`
    );
    expect(mismatchRes.status).toBe(403);
  });

  it('rejects SSRF destinations in validateSafeExternalUrl', async () => {
    await expect(validateSafeExternalUrl('http://127.0.0.1:8080')).rejects.toThrow();
    await expect(validateSafeExternalUrl('http://169.254.169.254/latest/meta-data/')).rejects.toThrow();
    await expect(validateSafeExternalUrl('http://10.0.0.1/pacs')).rejects.toThrow();
    await expect(validateSafeExternalUrl('http://localhost:8042')).rejects.toThrow();
    await expect(validateSafeExternalUrl('file:///etc/passwd')).rejects.toThrow();
    await expect(validateSafeExternalUrl('https://user:pass@pacs.example.com')).rejects.toThrow();
  });

  it('rejects Windows and POSIX path traversal in storage and file download', async () => {
    expect(storageService.getFile(`tenants/${tenantId}/..\\..\\package.json`)).toBeNull();
    expect(storageService.getFile(`tenants/${tenantId}/../../package.json`)).toBeNull();

    const dlRes = await request(app)
      .get(`/api/v1/platform/files/download/${encodeURIComponent(`tenants/${tenantId}/..\\..\\package.json`)}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(dlRes.status).toBe(403);
  });

  it('allows tenantCode-less patient portal auth and enforces invalid-credential rejection', async () => {
    const missingTenant = await request(app).post('/api/v1/patient-portal/auth/login').send({
      mrn: 'NONEXISTENT-MRN-0001',
      password: 'Password123',
    });
    expect(missingTenant.status).toBe(401);

    const badLogin = await request(app).post('/api/v1/patient-portal/auth/login').send({
      tenantCode,
      mrn: 'NONEXISTENT-MRN',
      password: 'WrongPassword',
    });
    expect(badLogin.status).toBe(401);
  });
});
