import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { prisma } from '@enterprise-hms/database';
import { app } from '../apps/api/src/index';
import { authService } from '../apps/api/src/services/authService';
import { processJobPayload } from '../apps/worker/src/index';
import { S3StorageProvider } from '../apps/api/src/services/storage';

describe('Wave 4 — Analytics, Assets, Storage & Worker Verification', () => {
  let tenantId: string;
  let hospitalId: string;
  let branchId: string;
  let userId: string;
  let token: string;
  const suffix = Date.now().toString(36);

  beforeAll(async () => {
    const tenant = await prisma.tenant.create({
      data: {
        name: `Wave4 Analytics Hospital ${suffix}`,
        code: `W4ANA-${suffix}`,
        status: 'ACTIVE',
        isActive: true,
      },
    });
    tenantId = tenant.id;

    for (const moduleId of ['foundation', 'analytics', 'assets', 'billing', 'inventory']) {
      await prisma.tenantEntitlement.create({
        data: { tenantId, moduleId, enabled: true },
      });
    }

    const hospital = await prisma.hospital.create({
      data: { tenantId, name: `Wave4 Hospital ${suffix}` },
    });
    hospitalId = hospital.id;

    const branch = await prisma.branch.create({
      data: { hospitalId, name: 'Main Branch', code: `W4B-${suffix}` },
    });
    branchId = branch.id;

    const pwHash = await authService.hashPassword('TestPass123!');
    const user = await prisma.user.create({
      data: {
        tenantId,
        email: `w4-admin-${suffix}@test.local`,
        passwordHash: pwHash,
        firstName: 'Analytics',
        lastName: 'Admin',
        isActive: true,
      },
    });
    userId = user.id;

    await prisma.asset.create({
      data: {
        tenantId,
        assetCode: `BME-W4-${suffix}`,
        name: 'ICU Ventilator X1',
        category: 'BIOMEDICAL_LIFE_SUPPORT',
        status: 'ACTIVE',
        purchaseCost: 120000,
      },
    });

    token = authService.generateAccessToken({
      userId,
      tenantId,
      hospitalId,
      branchId,
      email: user.email,
      roles: ['Hospital Admin'],
      permissions: ['*'],
    });
  });

  afterAll(async () => {
    if (!tenantId) return;
    await prisma.auditLog.deleteMany({ where: { tenantId } });
    await prisma.asset.deleteMany({ where: { tenantId } });
    await prisma.user.deleteMany({ where: { tenantId } });
    await prisma.branch.deleteMany({ where: { hospitalId } });
    await prisma.hospital.deleteMany({ where: { tenantId } });
    await prisma.tenantEntitlement.deleteMany({ where: { tenantId } });
    await prisma.tenant.deleteMany({ where: { id: tenantId } });
  });

  it('runs ASSETS custom report using assetCode without crashing', async () => {
    const res = await request(app)
      .post('/api/v1/analytics/custom-reports/run')
      .set('Authorization', `Bearer ${token}`)
      .send({
        category: 'ASSETS',
        fields: ['assetCode', 'name', 'category', 'status', 'purchaseCost'],
      });
    expect(res.status).toBe(200);
    expect(res.body.data.rows.length).toBeGreaterThanOrEqual(1);
    expect(res.body.data.rows[0].assetCode).toBe(`BME-W4-${suffix}`);
  });

  it('routes POST /analytics/export by reportType', async () => {
    const finRes = await request(app)
      .post('/api/v1/analytics/export')
      .set('Authorization', `Bearer ${token}`)
      .send({ reportType: 'FINANCIAL_SUMMARY', format: 'csv' });
    expect(finRes.status).toBe(200);
    expect(finRes.text).toContain('Total Billed Revenue');
    expect(finRes.text).not.toContain('Low Stock SKUs');

    const invRes = await request(app)
      .post('/api/v1/analytics/export')
      .set('Authorization', `Bearer ${token}`)
      .send({ reportType: 'INVENTORY_SUMMARY', format: 'csv' });
    expect(invRes.status).toBe(200);
    expect(invRes.text).toContain('Low Stock SKUs');
    expect(invRes.text).not.toContain('Total Billed Revenue');
  });

  it('returns honest NOT_CONFIGURED from worker when webhooks are unset and constructs S3StorageProvider', async () => {
    const notif = await processJobPayload('notifications', { channel: 'EMAIL', recipients: ['a@b.com'] });
    expect(notif.status).toBe('NOT_CONFIGURED');

    const s3 = new S3StorageProvider('test-bucket');
    expect(s3.getFile('any')).toBeNull();
  });
});
