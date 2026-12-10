import { describe, it, expect, beforeAll } from 'vitest';
import { ensureTestUser } from './helpers/testUser';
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

    // Explicit machine-client login issues tokens + HttpOnly cookies
    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .set('X-HMS-Client-Type', 'machine')
      .send({ email: userAEmail, password: userAPassword });
    expect(loginRes.status).toBe(200);
    const cookies = loginRes.headers['set-cookie'] as unknown as string[];
    expect(Array.isArray(cookies)).toBe(true);
    expect(cookies.some((c) => c.includes('hms_access_token=') && c.includes('HttpOnly'))).toBe(true);
    expect(cookies.some((c) => c.includes('hms_refresh_token=') && c.includes('HttpOnly'))).toBe(true);

    const firstRefresh = loginRes.body.data.refreshToken;
    // Refresh rotates token in machine mode
    const refreshRes = await request(app)
      .post('/api/v1/auth/refresh')
      .set('X-HMS-Client-Type', 'machine')
      .send({ refreshToken: firstRefresh });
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

  it('E. Blocks select-omitting-tenantId bypass, parent-owned model bypass, and nested connect/delete attacks', async () => {
    const clientA = createTenantClient(tenantAId, prisma);

    // 1. findUnique with select omitting tenantId must STILL block Tenant B
    const selectBypass = await clientA.patient.findUnique({
      where: { id: patientBId },
      select: { id: true, firstName: true },
    });
    expect(selectBypass).toBeNull();

    // 2. Parent-owned model (Branch, EmergencyContact) scoped automatically
    const branchReadByA = await clientA.branch.findUnique({ where: { id: branchBId } });
    expect(branchReadByA).toBeNull();
    const branchesA = await clientA.branch.findMany({ where: { id: branchBId } });
    expect(branchesA.length).toBe(0);

    // 3. Nested connect attack: creating EmergencyContact on Tenant B patient
    await expect(
      clientA.emergencyContact.create({
        data: {
          name: 'Attacker',
          relationship: 'Other',
          mobile: '9876543210',
          patient: { connect: { id: patientBId } },
        },
      })
    ).rejects.toThrow(TenantViolationError);

    // 4. Nested connectOrCreate attack on Tenant B patient
    await expect(
      clientA.emergencyContact.create({
        data: {
          name: 'Attacker2',
          relationship: 'Other',
          mobile: '9876543211',
          patient: {
            connectOrCreate: {
              where: { id: patientBId },
              create: {
                tenantId: tenantAId,
                hospitalId: hospitalAId,
                mrn: `COC-${Date.now()}`,
                firstName: 'X',
                lastName: 'Y',
                dateOfBirth: new Date('1990-01-01'),
                gender: 'MALE',
                mobile: '9876543211',
              },
            },
          },
        },
      })
    ).rejects.toThrow(TenantViolationError);

    // 5. Nested delete attack on Tenant B emergency contact from Tenant A patient update
    const contactB = await prisma.emergencyContact.create({
      data: { patientId: patientBId, name: 'B Contact', relationship: 'Spouse', phone: '9876500001' },
    });
    await expect(
      clientA.patient.update({
        where: { id: patientAId },
        data: {
          emergencyContacts: {
            delete: { id: contactB.id },
          },
        },
      })
    ).rejects.toThrow(TenantViolationError);
  });

  it('F. Blocks cross-tenant references on real clinical, billing, notification, and worker routes', async () => {
    // Ensure modules enabled for Tenant A
    for (const mod of ['patients', 'scheduling', 'opd', 'ipd', 'laboratory', 'radiology', 'billing']) {
      await prisma.tenantEntitlement.upsert({
        where: { tenantId_moduleId: { tenantId: tenantAId, moduleId: mod } },
        update: { enabled: true },
        create: { tenantId: tenantAId, moduleId: mod, enabled: true },
      });
    }

    // Cross-tenant hospital on patient creation
    const crossHospPatient = await request(app)
      .post('/api/v1/patients')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        hospitalId: hospitalBId,
        firstName: 'Cross',
        lastName: 'Hospital',
        dateOfBirth: '1990-01-01',
        gender: 'MALE',
        mobile: '9876543333',
        address: '123 Cross Street',
        city: 'Chennai',
        state: 'TN',
        postalCode: '600001',
        hasKnownAllergies: false,
        emergencyContact: {
          name: 'Emergency Contact',
          relationship: 'Spouse',
          phone: '9876543334',
        },
      });
    expect(crossHospPatient.status).toBe(403);

    // Cross-tenant patient on appointment booking
    const crossAppt = await request(app)
      .post('/api/v1/scheduling/appointments')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        patientId: patientBId,
        appointmentDate: new Date(Date.now() + 86400000).toISOString().slice(0, 10),
        startTime: '10:00',
        endTime: '10:30',
        branchId: branchAId,
      });
    expect(crossAppt.status).toBe(404);

    // Cross-tenant branch on OPD encounter
    const crossEnc = await request(app)
      .post('/api/v1/opd/encounters')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        patientId: patientAId,
        branchId: branchBId,
      });
    expect([403, 404]).toContain(crossEnc.status);

    // Cross-tenant patient on IPD admission
    const crossAdm = await request(app)
      .post('/api/v1/ipd/admissions')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ patientId: patientBId });
    expect(crossAdm.status).toBe(404);

    // Cross-tenant patient on Lab & Radiology orders
    const crossLab = await request(app)
      .post('/api/v1/laboratory/orders')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ patientId: patientBId, tests: [{ testName: 'CBC', testCode: 'CBC', price: 100 }] });
    expect(crossLab.status).toBe(404);

    const crossRad = await request(app)
      .post('/api/v1/radiology/orders')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ patientId: patientBId, modality: 'XRAY', bodyPart: 'Chest', price: 500 });
    expect(crossRad.status).toBe(404);

    // Cross-tenant patient on Billing
    const crossBill = await request(app)
      .post('/api/v1/billing/bills')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ patientId: patientBId, items: [{ description: 'Consult', quantity: 1, unitPrice: 500 }] });
    expect(crossBill.status).toBe(404);

    // Cross-user notification mark-as-read denied
    const notifRes = await request(app)
      .post('/api/v1/platform/notifications/send')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        recipientId: userAId,
        title: 'Private Alert',
        message: 'For user A only',
        channel: 'IN_APP',
      });
    expect(notifRes.status).toBe(201);
    const notifId = notifRes.body.data.notificationId;

    // Different user in same tenant (without manage permission) cannot mark userA's notification read
    const otherUserInAToken = authService.generateAccessToken({
      userId: await ensureTestUser(tenantAId, 'other@hospitala.org'),
      tenantId: tenantAId,
      email: 'other@hospitala.org',
      roles: ['Nurse'],
      permissions: ['opd.consultation.read'],
    });
    const markOtherRead = await request(app)
      .put(`/api/v1/platform/notifications/${notifId}/read`)
      .set('Authorization', `Bearer ${otherUserInAToken}`);
    expect(markOtherRead.status).toBe(404);

    // Worker job isolation: Tenant B cannot read Tenant A's job
    const jobRes = await request(app)
      .post('/api/v1/platform/jobs/enqueue')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ jobType: 'reminders', payload: { appointmentIds: ['a1'] } });
    expect(jobRes.status).toBe(202);
    const jobId = jobRes.body.data.id;

    const crossJobStatus = await request(app)
      .get(`/api/v1/platform/jobs/${jobId}`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(crossJobStatus.status).toBe(404);
  });

  it('G. Enforces strict CSRF origin validation and hides tokens from browser cookie JSON responses', async () => {
    // Browser login with X-Requested-With: XMLHttpRequest omits accessToken/refreshToken from JSON
    const browserLogin = await request(app)
      .post('/api/v1/auth/login')
      .set('X-Requested-With', 'XMLHttpRequest')
      .send({ email: userAEmail, password: userAPassword });
    expect(browserLogin.status).toBe(200);
    expect(browserLogin.body.data.accessToken).toBeUndefined();
    expect(browserLogin.body.data.refreshToken).toBeUndefined();
    expect(browserLogin.body.data.user.email).toBe(userAEmail);

    const setCookies = browserLogin.headers['set-cookie'] as unknown as string[];
    const accessCookie = setCookies.find((c) => c.startsWith('hms_access_token='))!.split(';')[0];

    // Lookalike untrusted origin attack with cookie must fail CSRF check
    const lookalikeCsrf = await request(app)
      .post('/api/v1/patients')
      .set('Cookie', accessCookie)
      .set('Origin', 'http://localhost:3000.evil.com')
      .send({
        firstName: 'Csrf',
        lastName: 'Attack',
        dateOfBirth: '1990-01-01',
        gender: 'MALE',
        mobile: '9876548888',
      });
    expect(lookalikeCsrf.status).toBe(403);
    expect(lookalikeCsrf.body.error.code).toBe('CSRF_FAILED');
  });

  it('H. Isolates Session, UserRole, RolePermission, SalaryStructure, SecurityIncident & parent-owned createMany', async () => {
    const clientA = createTenantClient(tenantAId, prisma);

    // 1. Session isolation
    const sessB = await prisma.session.create({
      data: {
        userId: userBId,
        token: `tok-b-${Date.now()}`,
        expiresAt: new Date(Date.now() + 60000),
      },
    });
    expect(await clientA.session.findUnique({ where: { id: sessB.id } })).toBeNull();
    await expect(clientA.session.delete({ where: { id: sessB.id } })).rejects.toThrow(TenantViolationError);

    // 2. UserRole & RolePermission isolation
    const roleB = await prisma.role.create({ data: { tenantId: tenantBId, name: `RoleB-${Date.now()}` } });
    await expect(
      clientA.userRole.create({ data: { userId: userAId, roleId: roleB.id } })
    ).rejects.toThrow(TenantViolationError);

    const perm = await prisma.permission.upsert({
      where: { category_action: { category: 'patients', action: 'read' } },
      update: {},
      create: { category: 'patients', action: 'read' },
    });
    await expect(
      clientA.rolePermission.create({ data: { roleId: roleB.id, permissionId: perm.id } })
    ).rejects.toThrow(TenantViolationError);

    // 3. SalaryStructure isolation
    const empUserB = await prisma.user.create({
      data: {
        tenantId: tenantBId,
        email: `emp.b.${Date.now()}@hospitalb.org`,
        passwordHash: await authService.hashPassword('Password123!'),
        firstName: 'Bob',
        lastName: 'Emp',
      },
    });
    const empB = await prisma.employee.create({
      data: {
        tenantId: tenantBId,
        userId: empUserB.id,
        employeeCode: `EMP-B-${Date.now()}`,
        designation: 'Nurse',
        employmentType: 'FULL_TIME',
        joiningDate: new Date(),
      },
    });
    const salB = await prisma.salaryStructure.create({
      data: { employeeId: empB.id, basicSalary: 50000, effectiveFrom: new Date() },
    });
    expect(await clientA.salaryStructure.findUnique({ where: { id: salB.id } })).toBeNull();

    // 4. SecurityIncident: Tenant A cannot see platform-level (tenantId: null) or Tenant B incidents
    const platInc = await prisma.securityIncident.create({
      data: {
        tenantId: null,
        incidentNumber: `INC-PLAT-${Date.now()}`,
        title: 'Platform Infra Incident',
        description: 'Platform-only security event',
        affectedDataCategories: ['Metadata'],
        dpbNotificationDueAt: new Date(Date.now() + 72 * 3600 * 1000),
      },
    });
    expect(await clientA.securityIncident.findUnique({ where: { id: platInc.id } })).toBeNull();

    // 5. Parent-owned createMany rejects mixed-tenant bulk payload atomically (0 inserted)
    const beforeCount = await prisma.patientAllergy.count({ where: { patientId: patientAId } });
    await expect(
      clientA.patientAllergy.createMany({
        data: [
          { patientId: patientAId, allergen: 'Dust', severity: 'MILD', recordedById: userAId },
          { patientId: patientBId, allergen: 'Latex', severity: 'SEVERE', recordedById: userBId },
        ],
      })
    ).rejects.toThrow(TenantViolationError);
    const afterCount = await prisma.patientAllergy.count({ where: { patientId: patientAId } });
    expect(afterCount).toBe(beforeCount);

    // 6. Same-tenant, different-hospital & different-branch hierarchy checks
    const hospA2 = await prisma.hospital.create({ data: { tenantId: tenantAId, name: 'Sec Hospital A2' } });
    const brA2 = await prisma.branch.create({
      data: { hospitalId: hospA2.id, name: 'Branch A2', code: `BR-A2-${Date.now()}` },
    });
    await expect(assertTenantOwnership(tenantAId, { hospitalId: hospitalAId, branchId: brA2.id })).rejects.toThrow();
    const patientA2 = await prisma.patient.create({
      data: {
        tenantId: tenantAId,
        hospitalId: hospA2.id,
        mrn: `MRN-A2-${Date.now()}`,
        firstName: 'Hosp2',
        lastName: 'Patient',
        dateOfBirth: new Date('1992-01-01'),
        gender: 'FEMALE',
        mobile: '9876547777',
      },
    });
    await expect(assertTenantOwnership(tenantAId, { hospitalId: hospitalAId, patientId: patientA2.id })).rejects.toThrow();
  });

  it('I. Enforces server-side browser token suppression and rejects spoofed Host / untrusted Origins', async () => {
    // Even WITHOUT X-Requested-With, sending Origin (browser request) MUST omit tokens from JSON
    const browserWithOriginOnly = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', 'http://localhost:3000')
      .send({ email: userAEmail, password: userAPassword });
    expect(browserWithOriginOnly.status).toBe(200);
    expect(browserWithOriginOnly.body.data.accessToken).toBeUndefined();
    expect(browserWithOriginOnly.body.data.refreshToken).toBeUndefined();

    const setCookies = browserWithOriginOnly.headers['set-cookie'] as unknown as string[];
    const accessCookie = setCookies.find((c) => c.startsWith('hms_access_token='))!.split(';')[0];

    // Spoofed Host + matching Origin must STILL be rejected (Host header is not trusted)
    const spoofedHost = await request(app)
      .post('/api/v1/patients')
      .set('Cookie', accessCookie)
      .set('Host', 'evil.com')
      .set('Origin', 'https://evil.com')
      .set('X-Requested-With', 'XMLHttpRequest')
      .send({ firstName: 'Spoof', lastName: 'Host' });
    expect(spoofedHost.status).toBe(403);
    expect(spoofedHost.body.error.code).toBe('CSRF_FAILED');

    // Unexpected port rejected
    const badPort = await request(app)
      .post('/api/v1/patients')
      .set('Cookie', accessCookie)
      .set('Origin', 'http://localhost:9999')
      .set('X-Requested-With', 'XMLHttpRequest')
      .send({ firstName: 'Bad', lastName: 'Port' });
    expect(badPort.status).toBe(403);

    // HTTP vs HTTPS mismatch rejected
    const protoMismatch = await request(app)
      .post('/api/v1/patients')
      .set('Cookie', accessCookie)
      .set('Origin', 'https://localhost:3000')
      .set('X-Requested-With', 'XMLHttpRequest')
      .send({ firstName: 'Proto', lastName: 'Mismatch' });
    expect(protoMismatch.status).toBe(403);

    // Missing X-Requested-With even with trusted Origin rejected
    const missingHeader = await request(app)
      .post('/api/v1/patients')
      .set('Cookie', accessCookie)
      .set('Origin', 'http://localhost:3000')
      .send({ firstName: 'Missing', lastName: 'Header' });
    expect(missingHeader.status).toBe(403);
  });

  it('J. Enforces schema-complete scalar FK ownership across clinical, lab, inventory, HR, and asset models', async () => {
    const clientA = createTenantClient(tenantAId, prisma);
    const ts = Date.now();

    // PatientAllergy.recordedById -> User
    await expect(
      clientA.patientAllergy.create({
        data: { patientId: patientAId, allergen: 'Pollen', severity: 'MILD', recordedById: userBId },
      })
    ).rejects.toThrow(TenantViolationError);

    // EncounterNote.authorId -> User
    const deptA = await prisma.department.create({
      data: { branchId: branchAId, name: `Dept-FK-${ts}`, code: `DPT-FK-${ts}` },
    });
    const docUserA = await prisma.user.create({
      data: {
        tenantId: tenantAId,
        email: `doc.fk.${ts}@hospitala.org`,
        passwordHash: await authService.hashPassword('Password123!'),
        firstName: 'Doc',
        lastName: 'FK',
      },
    });
    const docA = await prisma.doctor.create({
      data: {
        userId: docUserA.id,
        branchId: branchAId,
        departmentId: deptA.id,
        licenseNumber: `LIC-FK-${ts}`,
        specialization: 'General',
      },
    });
    const encA = await prisma.encounter.create({
      data: {
        tenantId: tenantAId,
        hospitalId: hospitalAId,
        branchId: branchAId,
        departmentId: deptA.id,
        doctorId: docA.id,
        patientId: patientAId,
        type: 'OPD',
      },
    });
    await expect(
      clientA.encounterNote.create({
        data: { encounterId: encA.id, noteType: 'PROGRESS', content: 'Cross-tenant author', authorId: userBId },
      })
    ).rejects.toThrow(TenantViolationError);

    // LabSample.specimenTypeId -> SpecimenType
    const specB = await prisma.specimenType.create({
      data: { tenantId: tenantBId, name: `BloodB-${ts}`, code: `BLD-B-${ts}` },
    });
    await expect(
      clientA.labSample.create({
        data: {
          tenantId: tenantAId,
          patientId: patientAId,
          sampleNumber: `SMP-FK-${ts}`,
          specimenTypeId: specB.id,
        },
      })
    ).rejects.toThrow(TenantViolationError);

    // InventoryBatch.supplierId -> Supplier
    const catA = await prisma.productCategory.create({
      data: { tenantId: tenantAId, name: `CatA-${ts}` },
    });
    const unitA = await prisma.unit.create({
      data: { tenantId: tenantAId, name: `BoxA-${ts}` },
    });
    const locA = await prisma.inventoryLocation.create({
      data: { tenantId: tenantAId, hospitalId: hospitalAId, branchId: branchAId, name: `LocA-${ts}`, type: 'STORE' },
    });
    const prodA = await prisma.product.create({
      data: { tenantId: tenantAId, name: `ProdA-${ts}`, code: `PRD-A-${ts}`, categoryId: catA.id, unitId: unitA.id },
    });
    const supB = await prisma.supplier.create({
      data: { tenantId: tenantBId, name: `SupB-${ts}`, code: `SUP-B-${ts}` },
    });
    await expect(
      clientA.inventoryBatch.create({
        data: {
          tenantId: tenantAId,
          productId: prodA.id,
          locationId: locA.id,
          batchNumber: `BAT-${ts}`,
          expiryDate: new Date(Date.now() + 86400000),
          purchaseRate: 5,
          mrp: 10,
          sellingRate: 9,
          availableQty: 10,
          supplierId: supB.id,
        },
      })
    ).rejects.toThrow(TenantViolationError);

    // Payslip.payrollPeriodId -> PayrollPeriod
    const empUserA = await prisma.user.create({
      data: {
        tenantId: tenantAId,
        email: `emp.a.fk.${ts}@hospitala.org`,
        passwordHash: await authService.hashPassword('Password123!'),
        firstName: 'Alice',
        lastName: 'Emp',
      },
    });
    const empA = await prisma.employee.create({
      data: {
        tenantId: tenantAId,
        userId: empUserA.id,
        employeeCode: `EMP-A-FK-${ts}`,
        designation: 'Nurse',
        employmentType: 'FULL_TIME',
        joiningDate: new Date(),
      },
    });
    const randYear = 2100 + (Math.floor(ts / 1000) % 7000);
    const periodB =
      (await prisma.payrollPeriod.findFirst({ where: { tenantId: tenantBId, month: 12, year: randYear } })) ||
      (await prisma.payrollPeriod.create({
        data: {
          tenantId: tenantBId,
          month: 12,
          year: randYear,
        },
      }));
    await expect(
      clientA.payslip.create({
        data: {
          employeeId: empA.id,
          payrollPeriodId: periodB.id,
          grossSalary: 1000,
          netSalary: 900,
        },
      })
    ).rejects.toThrow(TenantViolationError);

    // Asset.assignedToId -> Employee & MaintenanceTask.assetId -> Asset
    const empUserB = await prisma.user.create({
      data: {
        tenantId: tenantBId,
        email: `emp.b.fk.${ts}@hospitalb.org`,
        passwordHash: await authService.hashPassword('Password123!'),
        firstName: 'Bob',
        lastName: 'AssetEmp',
      },
    });
    const empB = await prisma.employee.create({
      data: {
        tenantId: tenantBId,
        userId: empUserB.id,
        employeeCode: `EMP-B-FK-${ts}`,
        designation: 'Technician',
        employmentType: 'FULL_TIME',
        joiningDate: new Date(),
      },
    });
    await expect(
      clientA.asset.create({
        data: {
          tenantId: tenantAId,
          assetCode: `AST-A-${ts}`,
          name: 'MRI Scanner',
          category: 'MEDICAL',
          assignedToId: empB.id,
        },
      })
    ).rejects.toThrow(TenantViolationError);

    const assetB = await prisma.asset.create({
      data: { tenantId: tenantBId, assetCode: `AST-B-${ts}`, name: 'CT Scanner', category: 'MEDICAL' },
    });
    await expect(
      clientA.maintenanceTask.create({
        data: {
          tenantId: tenantAId,
          assetId: assetB.id,
          description: 'Preventive check',
          priority: 'HIGH',
        },
      })
    ).rejects.toThrow(TenantViolationError);
  });

  it('K. Enforces nested upsert (where, create, update) and ownedCache eviction on delete', async () => {
    const clientA = createTenantClient(tenantAId, prisma);

    const allergyB = await prisma.patientAllergy.create({
      data: { patientId: patientBId, allergen: 'Peanuts', severity: 'SEVERE', recordedById: userBId },
    });

    // Nested upsert targeting Tenant B record in `where`
    await expect(
      clientA.patient.update({
        where: { id: patientAId },
        data: {
          allergies: {
            upsert: {
              where: { id: allergyB.id },
              create: { allergen: 'Peanuts', severity: 'SEVERE', recordedById: userAId },
              update: { severity: 'MILD' },
            },
          },
        },
      })
    ).rejects.toThrow(TenantViolationError);

    const allergyA = await prisma.patientAllergy.create({
      data: { patientId: patientAId, allergen: 'Sulfa', severity: 'MODERATE', recordedById: userAId },
    });

    // Nested upsert with cross-tenant FK in `create` branch
    await expect(
      clientA.patient.update({
        where: { id: patientAId },
        data: {
          allergies: {
            upsert: {
              where: { id: allergyA.id },
              create: { allergen: 'Sulfa', severity: 'MODERATE', recordedById: userBId },
              update: { severity: 'MILD' },
            },
          },
        },
      })
    ).rejects.toThrow(TenantViolationError);

    // Nested upsert with cross-tenant FK in `update` branch
    await expect(
      clientA.patient.update({
        where: { id: patientAId },
        data: {
          allergies: {
            upsert: {
              where: { id: allergyA.id },
              create: { allergen: 'Sulfa', severity: 'MODERATE', recordedById: userAId },
              update: { recordedById: userBId },
            },
          },
        },
      })
    ).rejects.toThrow(TenantViolationError);

    // Delete evicts ownedCache so subsequent findUnique returns null
    const tempAllergy = await clientA.patientAllergy.create({
      data: { patientId: patientAId, allergen: 'TempTest', severity: 'MILD', recordedById: userAId },
    });
    expect(await clientA.patientAllergy.findUnique({ where: { id: tempAllergy.id } })).not.toBeNull();
    await clientA.patientAllergy.delete({ where: { id: tempAllergy.id } });
    expect(await clientA.patientAllergy.findUnique({ where: { id: tempAllergy.id } })).toBeNull();
  });

  it('L. Enforces strict CSRF on POST /api/v1/auth/refresh and suppresses tokens for browser headers', async () => {
    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', 'http://localhost:3000')
      .send({ email: userAEmail, password: userAPassword });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.data.accessToken).toBeUndefined();
    expect(loginRes.body.data.refreshToken).toBeUndefined();

    const setCookies = loginRes.headers['set-cookie'] as unknown as string[];
    const refreshCookie = setCookies.find((c) => c.startsWith('hms_refresh_token='))!.split(';')[0];

    // 1. Missing X-Requested-With on cookie refresh -> 403 CSRF_FAILED
    const missingCsrf = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', refreshCookie)
      .set('Origin', 'http://localhost:3000');
    expect(missingCsrf.status).toBe(403);
    expect(missingCsrf.body.error.code).toBe('CSRF_FAILED');

    // 2. Untrusted Referer fallback (no Origin) -> 403 CSRF_FAILED
    const untrustedReferer = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', refreshCookie)
      .set('X-Requested-With', 'XMLHttpRequest')
      .set('Referer', 'https://evil.com/csrf.html');
    expect(untrustedReferer.status).toBe(403);
    expect(untrustedReferer.body.error.code).toBe('CSRF_FAILED');

    // 3. Spoofed Host + untrusted Origin -> 403 CSRF_FAILED
    const spoofedHost = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', refreshCookie)
      .set('X-Requested-With', 'XMLHttpRequest')
      .set('Host', 'evil.com')
      .set('Origin', 'https://evil.com');
    expect(spoofedHost.status).toBe(403);
    expect(spoofedHost.body.error.code).toBe('CSRF_FAILED');

    // 4. Valid trusted Origin + X-Requested-With -> 200, tokens suppressed from JSON body
    const validRefresh = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', refreshCookie)
      .set('X-Requested-With', 'XMLHttpRequest')
      .set('Origin', 'http://localhost:3000');
    expect(validRefresh.status).toBe(200);
    expect(validRefresh.body.data.accessToken).toBeUndefined();
    expect(validRefresh.body.data.refreshToken).toBeUndefined();
    expect(validRefresh.body.data.expiresIn).toBe(900);
  });

  it('M. Validates nested create payloads across User, Patient, Product, and Department FKs', async () => {
    const clientA = createTenantClient(tenantAId, prisma);
    const ts = Date.now();

    // 1. Nested child referencing another tenant's User
    await expect(
      clientA.patient.create({
        data: {
          tenantId: tenantAId,
          hospitalId: hospitalAId,
          mrn: `MRN-NC-USR-${ts}`,
          firstName: 'Nested',
          lastName: 'UserAttack',
          dateOfBirth: new Date('1990-01-01'),
          gender: 'MALE',
          mobile: `98765${String(ts).slice(-5)}`,
          allergies: {
            create: {
              allergen: 'Latex',
              severity: 'SEVERE',
              recordedById: userBId,
            },
          },
        },
      })
    ).rejects.toThrow(TenantViolationError);

    // 2. Nested child referencing another tenant's Patient
    const deptA = await prisma.department.create({
      data: { branchId: branchAId, name: `Dept-NC-${ts}`, code: `DNC-${ts}` },
    });
    const docUserA = await prisma.user.create({
      data: {
        tenantId: tenantAId,
        email: `doc.nc.${ts}@hospitala.org`,
        passwordHash: await authService.hashPassword('Password123!'),
        firstName: 'Doc',
        lastName: 'NC',
      },
    });
    const docA = await prisma.doctor.create({
      data: {
        userId: docUserA.id,
        branchId: branchAId,
        departmentId: deptA.id,
        licenseNumber: `LIC-NC-${ts}`,
        specialization: 'General',
      },
    });

    await expect(
      clientA.encounter.create({
        data: {
          tenantId: tenantAId,
          hospitalId: hospitalAId,
          branchId: branchAId,
          departmentId: deptA.id,
          doctorId: docA.id,
          patientId: patientAId,
          type: 'OPD',
          prescriptions: {
            create: {
              tenantId: tenantAId,
              patientId: patientBId,
              doctorId: docA.id,
            },
          },
        },
      })
    ).rejects.toThrow(TenantViolationError);

    // 3. Nested child referencing another tenant's Product
    const supA = await prisma.supplier.create({
      data: { tenantId: tenantAId, name: `SupA-NC-${ts}`, code: `SUPA-NC-${ts}` },
    });
    const catB = await prisma.productCategory.create({
      data: { tenantId: tenantBId, name: `CatB-NC-${ts}` },
    });
    const unitB = await prisma.unit.create({
      data: { tenantId: tenantBId, name: `UnitB-NC-${ts}` },
    });
    const prodB = await prisma.product.create({
      data: {
        tenantId: tenantBId,
        name: `ProdB-NC-${ts}`,
        code: `PRDB-NC-${ts}`,
        categoryId: catB.id,
        unitId: unitB.id,
      },
    });

    await expect(
      clientA.goodsReceipt.create({
        data: {
          tenantId: tenantAId,
          grnNumber: `GRN-NC-${ts}`,
          supplierId: supA.id,
          receivedById: userAId,
          items: {
            create: {
              productId: prodB.id,
              batchNumber: `B-${ts}`,
              expiryDate: new Date(Date.now() + 86400000),
              quantity: 5,
              purchaseRate: 10,
              mrp: 15,
            },
          },
        },
      })
    ).rejects.toThrow(TenantViolationError);

    // 4. Nested child referencing another tenant's Department
    const deptB = await prisma.department.create({
      data: { branchId: branchBId, name: `DeptB-NC-${ts}`, code: `DB-NC-${ts}` },
    });
    await expect(
      clientA.patient.create({
        data: {
          tenantId: tenantAId,
          hospitalId: hospitalAId,
          mrn: `MRN-NC-DEP-${ts}`,
          firstName: 'Nested',
          lastName: 'DeptAttack',
          dateOfBirth: new Date('1991-01-01'),
          gender: 'FEMALE',
          mobile: `98764${String(ts).slice(-5)}`,
          appointments: {
            create: {
              tenantId: tenantAId,
              branchId: branchAId,
              departmentId: deptB.id,
              doctorId: docA.id,
              appointmentDate: new Date(Date.now() + 86400000),
              startTime: new Date(Date.now() + 86400000),
              endTime: new Date(Date.now() + 88200000),
            },
          },
        },
      })
    ).rejects.toThrow(TenantViolationError);

    // 5. Valid same-tenant nested create succeeds
    const validPatient = await clientA.patient.create({
      data: {
        tenantId: tenantAId,
        hospitalId: hospitalAId,
        mrn: `MRN-NC-OK-${ts}`,
        firstName: 'Nested',
        lastName: 'Valid',
        dateOfBirth: new Date('1992-02-02'),
        gender: 'MALE',
        mobile: `98763${String(ts).slice(-5)}`,
        allergies: {
          create: {
            allergen: 'Pollen',
            severity: 'MILD',
            recordedById: userAId,
          },
        },
      },
      include: { allergies: true },
    });
    expect(validPatient.allergies).toHaveLength(1);
    expect(validPatient.allergies[0].recordedById).toBe(userAId);
  });

  it('N. Validates nested createMany atomically for mixed-tenant vs valid same-tenant payloads', async () => {
    const clientA = createTenantClient(tenantAId, prisma);
    const ts = Date.now();
    const beforeCount = await prisma.patientAllergy.count({ where: { patientId: patientAId } });

    // Mixed-tenant nested createMany must reject and insert zero rows
    await expect(
      clientA.patient.update({
        where: { id: patientAId },
        data: {
          allergies: {
            createMany: {
              data: [
                { allergen: `ValidAllergen-${ts}`, severity: 'MILD', recordedById: userAId },
                { allergen: `BadAllergen-${ts}`, severity: 'SEVERE', recordedById: userBId },
              ],
            },
          },
        },
      })
    ).rejects.toThrow(TenantViolationError);

    const afterRejectCount = await prisma.patientAllergy.count({ where: { patientId: patientAId } });
    expect(afterRejectCount).toBe(beforeCount);

    // Valid same-tenant nested createMany succeeds
    await clientA.patient.update({
      where: { id: patientAId },
      data: {
        allergies: {
          createMany: {
            data: [
              { allergen: `Safe1-${ts}`, severity: 'MILD', recordedById: userAId },
              { allergen: `Safe2-${ts}`, severity: 'MODERATE', recordedById: userAId },
            ],
          },
        },
      },
    });

    const afterValidCount = await prisma.patientAllergy.count({ where: { patientId: patientAId } });
    expect(afterValidCount).toBe(beforeCount + 2);
  });

  it('O. Enforces explicit browser vs machine auth transport modes and suppresses tokens for unclassified requests', async () => {
    // 1. Browser login with Origin -> cookies set, no JSON tokens
    const byOrigin = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', 'http://localhost:3000')
      .send({ email: userAEmail, password: userAPassword });
    expect(byOrigin.status).toBe(200);
    expect(byOrigin.body.data.accessToken).toBeUndefined();
    expect(byOrigin.body.data.refreshToken).toBeUndefined();

    // 2. Browser login with Referer -> cookies set, no JSON tokens
    const byReferer = await request(app)
      .post('/api/v1/auth/login')
      .set('Referer', 'http://localhost:3000/login')
      .send({ email: userAEmail, password: userAPassword });
    expect(byReferer.status).toBe(200);
    expect(byReferer.body.data.accessToken).toBeUndefined();
    expect(byReferer.body.data.refreshToken).toBeUndefined();

    // 3. Browser login with Sec-Fetch-Site -> cookies set, no JSON tokens
    const bySecFetch = await request(app)
      .post('/api/v1/auth/login')
      .set('Sec-Fetch-Site', 'same-origin')
      .send({ email: userAEmail, password: userAPassword });
    expect(bySecFetch.status).toBe(200);
    expect(bySecFetch.body.data.accessToken).toBeUndefined();
    expect(bySecFetch.body.data.refreshToken).toBeUndefined();

    // 4. Browser login with Cookie -> cookies set, no JSON tokens
    const byCookie = await request(app)
      .post('/api/v1/auth/login')
      .set('Cookie', 'hms_session_hint=1')
      .send({ email: userAEmail, password: userAPassword });
    expect(byCookie.status).toBe(200);
    expect(byCookie.body.data.accessToken).toBeUndefined();
    expect(byCookie.body.data.refreshToken).toBeUndefined();

    // 5. Unclassified request (no browser headers AND no X-HMS-Client-Type: machine) -> no JSON tokens
    const unclassified = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: userAEmail, password: userAPassword });
    expect(unclassified.status).toBe(200);
    expect(unclassified.body.data.accessToken).toBeUndefined();
    expect(unclassified.body.data.refreshToken).toBeUndefined();

    // 6. Browser headers CANNOT be downgraded to machine mode via X-HMS-Client-Type: machine
    const spoofedMachine = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', 'http://localhost:3000')
      .set('X-HMS-Client-Type', 'machine')
      .send({ email: userAEmail, password: userAPassword });
    expect(spoofedMachine.status).toBe(200);
    expect(spoofedMachine.body.data.accessToken).toBeUndefined();
    expect(spoofedMachine.body.data.refreshToken).toBeUndefined();

    // 7. Explicit machine-client mode (no browser headers + X-HMS-Client-Type: machine) -> JSON tokens returned
    const explicitMachine = await request(app)
      .post('/api/v1/auth/login')
      .set('X-HMS-Client-Type', 'machine')
      .send({ email: userAEmail, password: userAPassword });
    expect(explicitMachine.status).toBe(200);
    expect(explicitMachine.body.data.accessToken).toBeDefined();
    expect(explicitMachine.body.data.refreshToken).toBeDefined();
  });
});
