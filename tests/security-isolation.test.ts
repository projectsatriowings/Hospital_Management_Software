import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { app } from './apps/api/src/index';
import { prisma, createTenantClient, TenantViolationError } from './packages/database/src/index';
import { authService } from './apps/api/src/services/authService';
import { assertTenantOwnership } from './apps/api/src/utils/tenantOwnership';
import { storageService } from './apps/api/src/services/storage';

describe('Security & Multi-Tenant Isolation Suite', () => {
  let tenantAId: string;
  let tenantBId: string;
  let hospitalAId: string;
  let hospitalBId: string;
  let branchAId: string;
  let branchBId: string;
  let userAId: string;
  let userBId: string;
  let patientAId: string;
  let patientBId: string;

  let tokenA: string;
  let tokenALowPriv: string;
  let tokenB: string;
  let platformToken: string;

  const userAEmail = `sec.admin.a.${Date.now()}@hospitala.org`;
  const userAPassword = 'SecurePassword123!';

  beforeAll(async () => {
    const tenantA = await prisma.tenant.upsert({
      where: { code: 'SEC-TENANT-A' },
      update: { status: 'ACTIVE', isActive: true },
      create: { name: 'Security Hospital A', code: 'SEC-TENANT-A', status: 'ACTIVE', isActive: true },
    });
    tenantAId = tenantA.id;

    const tenantB = await prisma.tenant.upsert({
      where: { code: 'SEC-TENANT-B' },
      update: { status: 'ACTIVE', isActive: true },
      create: { name: 'Security Hospital B', code: 'SEC-TENANT-B', status: 'ACTIVE', isActive: true },
    });
    tenantBId = tenantB.id;

    const platformTenant = await prisma.tenant.upsert({
      where: { code: 'ATRIOWINGS-PLATFORM' },
      update: { status: 'ACTIVE', isActive: true },
      create: { name: 'Atriowings Platform', code: 'ATRIOWINGS-PLATFORM', status: 'ACTIVE', isActive: true },
    });

    const hospA =
      (await prisma.hospital.findFirst({ where: { tenantId: tenantAId } })) ||
      (await prisma.hospital.create({ data: { tenantId: tenantAId, name: 'Sec Hospital A' } }));
    hospitalAId = hospA.id;

    const hospB =
      (await prisma.hospital.findFirst({ where: { tenantId: tenantBId } })) ||
      (await prisma.hospital.create({ data: { tenantId: tenantBId, name: 'Sec Hospital B' } }));
    hospitalBId = hospB.id;

    const brA =
      (await prisma.branch.findFirst({ where: { hospitalId: hospitalAId } })) ||
      (await prisma.branch.create({ data: { hospitalId: hospitalAId, name: 'Main A', code: `BR-A-${Date.now()}` } }));
    branchAId = brA.id;

    const brB =
      (await prisma.branch.findFirst({ where: { hospitalId: hospitalBId } })) ||
      (await prisma.branch.create({ data: { hospitalId: hospitalBId, name: 'Main B', code: `BR-B-${Date.now()}` } }));
    branchBId = brB.id;

    const passwordHash = await authService.hashPassword(userAPassword);
    const uA = await prisma.user.create({
      data: { tenantId: tenantAId, email: userAEmail, passwordHash, firstName: 'Alice', lastName: 'Admin' },
    });
    userAId = uA.id;

    const uB = await prisma.user.create({
      data: {
        tenantId: tenantBId,
        email: `sec.admin.b.${Date.now()}@hospitalb.org`,
        passwordHash,
        firstName: 'Bob',
        lastName: 'Admin',
      },
    });
    userBId = uB.id;

    const uPlat = await prisma.user.create({
      data: {
        tenantId: platformTenant.id,
        email: `sec.platform.${Date.now()}@atriowings.com`,
        passwordHash,
        firstName: 'Platform',
        lastName: 'Admin',
      },
    });

    const pA = await prisma.patient.create({
      data: {
        tenantId: tenantAId,
        hospitalId: hospitalAId,
        mrn: `MRN-SEC-A-${Date.now()}`,
        firstName: 'PatientA',
        lastName: 'One',
        dateOfBirth: new Date('1990-05-10'),
        gender: 'MALE',
        mobile: '9876540001',
      },
    });
    patientAId = pA.id;

    const pB = await prisma.patient.create({
      data: {
        tenantId: tenantBId,
        hospitalId: hospitalBId,
        mrn: `MRN-SEC-B-${Date.now()}`,
        firstName: 'PatientB',
        lastName: 'Two',
        dateOfBirth: new Date('1988-09-20'),
        gender: 'FEMALE',
        mobile: '9876540002',
      },
    });
    patientBId = pB.id;

    tokenA = authService.generateAccessToken({
      userId: userAId,
      tenantId: tenantAId,
      email: uA.email,
      roles: ['Hospital Admin'],
      permissions: ['*'],
      hospitalId: hospitalAId,
      branchId: branchAId,
    });

    tokenALowPriv = authService.generateAccessToken({
      userId: userAId,
      tenantId: tenantAId,
      email: uA.email,
      roles: ['Viewer'],
      permissions: ['opd.consultation.read'],
      hospitalId: hospitalAId,
      branchId: branchAId,
    });

    tokenB = authService.generateAccessToken({
      userId: userBId,
      tenantId: tenantBId,
      email: uB.email,
      roles: ['Hospital Admin'],
      permissions: ['*'],
      hospitalId: hospitalBId,
      branchId: branchBId,
    });

    platformToken = authService.generateAccessToken({
      userId: uPlat.id,
      tenantId: platformTenant.id,
      email: uPlat.email,
      roles: ['Platform Super Admin'],
      permissions: ['platform.*'],
    });
  });

  it('A1. Enforces Prisma createTenantClient isolation across findUnique, update, delete, upsert, aggregate, createMany', async () => {
    const clientA = createTenantClient(tenantAId, prisma);

    // findUnique & findUniqueOrThrow block cross-tenant reads
    const crossRead = await clientA.patient.findUnique({ where: { id: patientBId } });
    expect(crossRead).toBeNull();
    await expect(clientA.patient.findUniqueOrThrow({ where: { id: patientBId } })).rejects.toThrow(
      TenantViolationError
    );

    // aggregate & groupBy only see Tenant A
    const agg = await clientA.patient.aggregate({ _count: { id: true }, where: { id: patientBId } });
    expect(agg._count.id).toBe(0);

    // create & createMany reject forged tenantId
    await expect(
      clientA.patient.create({
        data: {
          tenantId: tenantBId,
          hospitalId: hospitalAId,
          mrn: `FORGED-${Date.now()}`,
          firstName: 'Forged',
          lastName: 'User',
          dateOfBirth: new Date('1991-01-01'),
          gender: 'MALE',
          mobile: '9876541111',
        },
      })
    ).rejects.toThrow(TenantViolationError);

    await expect(
      clientA.patient.createMany({
        data: [
          {
            tenantId: tenantBId,
            hospitalId: hospitalAId,
            mrn: `FORGED-M-${Date.now()}`,
            firstName: 'Forged',
            lastName: 'Many',
            dateOfBirth: new Date('1991-01-01'),
            gender: 'MALE',
            mobile: '9876541112',
          },
        ],
      })
    ).rejects.toThrow(TenantViolationError);

    // update & delete block cross-tenant IDOR
    await expect(
      clientA.patient.update({ where: { id: patientBId }, data: { firstName: 'Hacked' } })
    ).rejects.toThrow(TenantViolationError);

    await expect(clientA.patient.delete({ where: { id: patientBId } })).rejects.toThrow(TenantViolationError);

    // updateMany & deleteMany affect 0 rows of Tenant B
    const updMany = await clientA.patient.updateMany({ where: { id: patientBId }, data: { city: 'Hacked' } });
    expect(updMany.count).toBe(0);
    const delMany = await clientA.patient.deleteMany({ where: { id: patientBId } });
    expect(delMany.count).toBe(0);

    // upsert blocks updating Tenant B's record
    await expect(
      clientA.patient.upsert({
        where: { id: patientBId },
        update: { firstName: 'HackedUpsert' },
        create: {
          tenantId: tenantAId,
          hospitalId: hospitalAId,
          mrn: `UPS-${Date.now()}`,
          firstName: 'New',
          lastName: 'Patient',
          dateOfBirth: new Date('1995-01-01'),
          gender: 'MALE',
          mobile: '9876542222',
        },
      })
    ).rejects.toThrow(TenantViolationError);
  });

  it('A2. Validates cross-tenant foreign-key references via assertTenantOwnership', async () => {
    await expect(assertTenantOwnership(tenantAId, { hospitalId: hospitalBId })).rejects.toThrow();
    await expect(assertTenantOwnership(tenantAId, { branchId: branchBId })).rejects.toThrow();
    await expect(assertTenantOwnership(tenantAId, { patientId: patientBId })).rejects.toThrow();
    await expect(assertTenantOwnership(tenantAId, { hospitalId: hospitalAId, branchId: branchAId })).resolves.toBeUndefined();
  });

  it('B. Protects /api/v1/tenants and /api/v1/platform-admin from unauthenticated & hospital users', async () => {
    const unauth = await request(app).get('/api/v1/tenants');
    expect(unauth.status).toBe(401);

    const hospAdminList = await request(app)
      .get('/api/v1/tenants')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(hospAdminList.status).toBe(403);

    const hospSuspendAttempt = await request(app)
      .post(`/api/v1/platform-admin/customers/${tenantBId}/suspend`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ reason: 'Unauthorized attempt' });
    expect(hospSuspendAttempt.status).toBe(403);

    const platList = await request(app)
      .get('/api/v1/tenants')
      .set('Authorization', `Bearer ${platformToken}`);
    expect(platList.status).toBe(200);
    expect(Array.isArray(platList.body.data)).toBe(true);
  });

  it('C. Rejects query-string ?token=, invalid/expired JWTs, and enforces HttpOnly cookie session rotation & logout', async () => {
    // ?token= in URL must be rejected
    const queryTokenRes = await request(app).get(`/api/v1/auth/me?token=${encodeURIComponent(tokenA)}`);
    expect(queryTokenRes.status).toBe(401);

    // Invalid & expired tokens rejected
    const invalidRes = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', 'Bearer invalid.jwt.token');
    expect(invalidRes.status).toBe(401);

    const expiredToken = jwt.sign(
      { userId: userAId, tenantId: tenantAId, email: userAEmail, roles: ['Hospital Admin'], permissions: ['*'] },
      process.env.JWT_SECRET!,
      { expiresIn: -10 }
    );
    const expiredRes = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${expiredToken}`);
    expect(expiredRes.status).toBe(401);

    // Login sets HttpOnly cookies
    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: userAEmail, password: userAPassword });
    expect(loginRes.status).toBe(200);
    const cookies = loginRes.headers['set-cookie'] as unknown as string[];
    expect(Array.isArray(cookies)).toBe(true);
    expect(cookies.some((c) => c.includes('hms_access_token=') && c.includes('HttpOnly'))).toBe(true);
    expect(cookies.some((c) => c.includes('hms_refresh_token=') && c.includes('HttpOnly'))).toBe(true);

    const firstRefresh = loginRes.body.data.refreshToken;
    // Refresh rotates token
    const refreshRes = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: firstRefresh });
    expect(refreshRes.status).toBe(200);
    const secondRefresh = refreshRes.body.data.refreshToken;
    expect(secondRefresh).not.toBe(firstRefresh);

    // Replaying firstRefresh fails
    const replayRes = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: firstRefresh });
    expect(replayRes.status).toBe(401);

    // Logout revokes session and clears cookies
    const logoutRes = await request(app).post('/api/v1/auth/logout').send({ refreshToken: secondRefresh });
    expect(logoutRes.status).toBe(200);
    const afterLogoutRefresh = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: secondRefresh });
    expect(afterLogoutRefresh.status).toBe(401);
  });

  it('D. Enforces granular permissions and tenant boundaries on /api/v1/platform endpoints', async () => {
    // Low-privilege user denied file upload, simulator outbox, print, and jobs
    const uploadDenied = await request(app)
      .post('/api/v1/platform/files/upload')
      .set('Authorization', `Bearer ${tokenALowPriv}`)
      .send({ filename: 'test.pdf', mimeType: 'application/pdf', content: Buffer.from('%PDF-1.4').toString('base64') });
    expect(uploadDenied.status).toBe(403);

    const outboxDenied = await request(app)
      .get('/api/v1/platform/notifications/simulator-outbox')
      .set('Authorization', `Bearer ${tokenALowPriv}`);
    expect(outboxDenied.status).toBe(403);

    const jobsDenied = await request(app)
      .get('/api/v1/platform/jobs')
      .set('Authorization', `Bearer ${tokenALowPriv}`);
    expect(jobsDenied.status).toBe(403);

    // Reading another user's private notifications without permission denied
    const notifOtherDenied = await request(app)
      .get(`/api/v1/platform/notifications?recipientId=${userBId}`)
      .set('Authorization', `Bearer ${tokenALowPriv}`);
    expect(notifOtherDenied.status).toBe(403);

    // Sending notification to Tenant B user denied
    const sendCrossTenant = await request(app)
      .post('/api/v1/platform/notifications/send')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        recipientId: userBId,
        title: 'Cross tenant',
        message: 'Should be blocked',
        channel: 'IN_APP',
      });
    expect(sendCrossTenant.status).toBe(403);

    // Tenant A cannot download Tenant B's file
    const fileMetaB = await storageService.uploadFile(
      tenantBId,
      'secret-b.pdf',
      'application/pdf',
      Buffer.from('%PDF-1.4 tenant B')
    );
    const crossFileDownload = await request(app)
      .get(`/api/v1/platform/files/download/${encodeURIComponent(fileMetaB.key)}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(crossFileDownload.status).toBe(403);

    // Non-tenant-prefixed key also denied
    const rawKeyDownload = await request(app)
      .get('/api/v1/platform/files/download/arbitrary-key.pdf')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(rawKeyDownload.status).toBe(403);
  });
});
