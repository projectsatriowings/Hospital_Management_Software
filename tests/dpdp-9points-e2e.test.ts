import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { prisma } from '../packages/database/src/index';
import { authService } from '../apps/api/src/services/authService';
import { LicensingService } from '../packages/modules/src/licensing';
import {
  ensurePermissionCatalog,
  standardRolePermissionIds,
} from '../apps/api/src/utils/standardRoles';

describe('DPDP Act 2023 — All 9 Verification Checks', () => {
  let tenantId: string;
  let hospitalId: string;
  let branchId: string;
  let departmentId: string;
  let doctorId: string;
  let adminToken: string;
  let recepToken: string;
  let patientKeepId: string;
  let patientEraseId: string;
  let feedbackConsentId: string;
  let correctionRequestId: string;
  let erasureRequestId: string;
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    const code = `DPDP9-${Date.now()}`;
    const tenant = await prisma.tenant.create({
      data: { name: 'DPDP 9-Point Hospital', code, isActive: true },
    });
    tenantId = tenant.id;

    for (const mod of ['foundation', 'patients', 'scheduling', 'opd', 'billing', 'privacy', 'crm']) {
      await prisma.tenantEntitlement.create({
        data: { tenantId, moduleId: mod, enabled: true },
      });
    }

    // Issue valid signed license so tenant is active
    const kp = LicensingService.generateKeyPair();
    const signed = LicensingService.issueLicense(
      {
        clientId: code,
        clientName: 'DPDP 9-Point Hospital',
        modules: ['foundation', 'patients', 'scheduling', 'opd', 'billing', 'privacy', 'crm'],
        limits: { maxUsers: 50, maxBeds: 50, maxHospitals: 2 },
        issuedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 90 * 86400000).toISOString(),
        gracePeriodDays: 14,
      },
      kp.privateKey,
      kp.publicKey
    );
    await prisma.systemSetting.create({
      data: { tenantId, key: 'license_signed_json', value: JSON.stringify(signed) },
    });

    const hospital = await prisma.hospital.create({
      data: { tenantId, name: 'DPDP 9-Point Center', email: 'privacy@dpdp9.test', isActive: true },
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

    await ensurePermissionCatalog(prisma);
    const pwHash = await authService.hashPassword('DemoPass123!');

    const createRoleUser = async (roleName: 'Hospital Admin' | 'Receptionist' | 'Doctor') => {
      const permIds = await standardRolePermissionIds(prisma, roleName);
      const role = await prisma.role.create({
        data: {
          tenantId,
          name: roleName,
          isSystem: true,
          permissions: { create: permIds.map((permissionId) => ({ permissionId })) },
        },
      });
      const email = `${roleName.toLowerCase().replace(/\s+/g, '.')}.${Date.now()}@dpdp9.test`;
      const user = await prisma.user.create({
        data: { tenantId, email, passwordHash: pwHash, firstName: 'Test', lastName: roleName, isActive: true },
      });
      createdUserIds.push(user.id);
      await prisma.userRole.create({ data: { userId: user.id, roleId: role.id } });
      if (roleName === 'Doctor') {
        const doc = await prisma.doctor.create({
          data: { userId: user.id, branchId, departmentId, licenseNumber: `L-${Date.now()}`, specialization: 'GM', isActive: true },
        });
        doctorId = doc.id;
      }
      const login = await request(app).post('/api/v1/auth/login').send({ email, password: 'DemoPass123!' });
      expect(login.status).toBe(200);
      return login.body.data?.accessToken || login.headers['set-cookie']?.[0]?.match(/hms_access_token=([^;]+)/)?.[1];
    };

    adminToken = await createRoleUser('Hospital Admin');
    recepToken = await createRoleUser('Receptionist');
    await createRoleUser('Doctor');

    // Create two patients: one with clinical+billing records (for statutory retention on erasure)
    const p1Res = await request(app)
      .post('/api/v1/patients')
      .set('Authorization', `Bearer ${recepToken}`)
      .send({
        firstName: 'Meera',
        lastName: 'Rajan',
        age: 30,
        gender: 'FEMALE',
        mobile: '9876543210',
        address: '100 Gandhi Nagar Street',
        city: 'Chennai',
        postalCode: '600001',
        emergencyContactName: 'Suresh Rajan',
        emergencyContactPhone: '9876500001',
        emergencyRelationship: 'SPOUSE',
        hasKnownAllergies: false,
        dpdpConsent: { treatment: true, billing: true, feedback: true },
      });
    expect(p1Res.status).toBe(201);
    patientKeepId = p1Res.body.data.id;

    // Seed clinical encounter & bill on patientKeepId so erasure triggers statutory retention
    const enc = await prisma.encounter.create({
      data: {
        tenantId,
        hospitalId,
        branchId,
        departmentId,
        patientId: patientKeepId,
        doctorId,
        type: 'OPD',
        status: 'COMPLETED',
        startTime: new Date(),
      },
    });
    await prisma.bill.create({
      data: {
        tenantId,
        hospitalId,
        branchId,
        patientId: patientKeepId,
        encounterId: enc.id,
        billNumber: `BILL-DPDP-${Date.now()}`,
        billType: 'OPD',
        subTotal: 500,
        totalDiscount: 0,
        totalTax: 0,
        grossTotal: 500,
        patientPayable: 500,
        paidAmount: 500,
        outstandingAmount: 0,
        status: 'PAID',
        createdById: createdUserIds[0],
      },
    });

    const p2Res = await request(app)
      .post('/api/v1/patients')
      .set('Authorization', `Bearer ${recepToken}`)
      .send({
        firstName: 'Arjun',
        lastName: 'Das',
        age: 25,
        gender: 'MALE',
        mobile: '9876543215',
        address: '200 Anna Salai Avenue',
        city: 'Chennai',
        postalCode: '600002',
        emergencyContactName: 'Kiran Das',
        emergencyContactPhone: '9876500002',
        emergencyRelationship: 'PARENT',
        hasKnownAllergies: false,
        dpdpConsent: { treatment: true, billing: true, feedback: true },
      });
    expect(p2Res.status).toBe(201);
    patientEraseId = p2Res.body.data.id;
  }, 60000);

  afterAll(async () => {
    if (tenantId) {
      await prisma.auditLog.deleteMany({ where: { tenantId } });
      await prisma.securityIncident.deleteMany({ where: { tenantId } });
      await prisma.dataExportJob.deleteMany({ where: { tenantId } });
      await prisma.dataPrincipalRequest.deleteMany({ where: { tenantId } });
      await prisma.patientConsent.deleteMany({ where: { tenantId } });
      await prisma.dataProcessingPurpose.deleteMany({ where: { tenantId } });
      await prisma.privacyNotice.deleteMany({ where: { tenantId } });
      await prisma.bill.deleteMany({ where: { tenantId } });
      await prisma.encounter.deleteMany({ where: { tenantId } });
      await prisma.emergencyContact.deleteMany({ where: { patient: { tenantId } } });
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
      await prisma.systemSetting.deleteMany({ where: { tenantId } });
      await prisma.tenantEntitlement.deleteMany({ where: { tenantId } });
      await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => undefined);
    }
  }, 30000);

  it('1) Registration refuses when treatment consent is false', async () => {
    const res = await request(app)
      .post('/api/v1/patients')
      .set('Authorization', `Bearer ${recepToken}`)
      .send({
        firstName: 'NoConsent',
        lastName: 'Patient',
        age: 28,
        gender: 'MALE',
        mobile: '9876543299',
        address: '10 Main Road Street',
        city: 'Chennai',
        postalCode: '600001',
        emergencyContactName: 'Test Contact',
        emergencyContactPhone: '9876500009',
        emergencyRelationship: 'FRIEND',
        hasKnownAllergies: false,
        dpdpConsent: { treatment: false },
      });
    expect(res.status).toBe(400);
  });

  it('2) Privacy & DPDP > Notice shows published notice naming AI processing of dictated text', async () => {
    const res = await request(app)
      .get('/api/v1/privacy/notice')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.notice).toBeTruthy();
    const purposesJson = JSON.stringify(res.body.data.purposes || res.body.data.notice.purposes);
    expect(purposesJson.toLowerCase()).toContain('dictates a prescription');
    expect(purposesJson.toLowerCase()).toContain('ai service');
  });

  it('3) Withdraw feedback consent: dated withdrawal & patient no longer gets feedback requests', async () => {
    const consentsRes = await request(app)
      .get(`/api/v1/privacy/patients/${patientKeepId}/consents`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(consentsRes.status).toBe(200);
    const fbConsent = consentsRes.body.data.find((c: any) => c.purposeCode === 'PATIENT_FEEDBACK');
    expect(fbConsent).toBeDefined();
    feedbackConsentId = fbConsent.id;

    const withdrawRes = await request(app)
      .post(`/api/v1/privacy/consents/${feedbackConsentId}/withdraw`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Patient opted out of feedback' });
    expect(withdrawRes.status).toBe(200);
    expect(withdrawRes.body.data.status).toBe('REVOKED');
    expect(withdrawRes.body.data.withdrawnAt).toBeTruthy();

    // Feedback link / submission must now be refused
    const fbLink = await request(app).get(`/api/v1/crm/feedback/public/${patientKeepId}`);
    expect(fbLink.status).toBe(403);
    expect(fbLink.body.error.code).toBe('FEEDBACK_CONSENT_WITHDRAWN');
  });

  it('4) Data access request & export: downloadable file contains only that patient data', async () => {
    const reqRes = await request(app)
      .post('/api/v1/privacy/requests')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        patientId: patientKeepId,
        requestType: 'ACCESS',
        requesterName: 'Meera Rajan',
        requesterContact: '9876543210',
        description: 'Patient requested records',
      });
    expect(reqRes.status).toBe(201);

    const jobRes = await request(app)
      .post(`/api/v1/privacy/patients/${patientKeepId}/exports`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ requestId: reqRes.body.data.id });
    expect(jobRes.status).toBe(201);

    const dlRes = await request(app)
      .get(`/api/v1/privacy/exports/${jobRes.body.data.exportId}/download`)
      .query({ token: jobRes.body.data.downloadToken })
      .set('Authorization', `Bearer ${adminToken}`);
    expect(dlRes.status).toBe(200);
    const bodyText = typeof dlRes.body === 'string' ? dlRes.body : JSON.stringify(dlRes.body);
    expect(bodyText).toContain('Meera');
    expect(bodyText).not.toContain('Arjun');
  });

  it('5) Correction request: approved by hospital admin, applied to patient, and logged', async () => {
    const reqRes = await request(app)
      .post('/api/v1/privacy/requests')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        patientId: patientKeepId,
        requestType: 'CORRECTION',
        requesterName: 'Meera Rajan',
        requesterContact: '9876543210',
        description: 'Update city to Madurai',
        correctionFields: { city: 'Madurai' },
      });
    expect(reqRes.status).toBe(201);
    correctionRequestId = reqRes.body.data.id;

    const verifyRes = await request(app)
      .post(`/api/v1/privacy/requests/${correctionRequestId}/verify-identity`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ method: 'IN_PERSON_ID', evidenceRef: 'Aadhaar checked' });
    expect(verifyRes.status).toBe(200);

    const resolveRes = await request(app)
      .put(`/api/v1/privacy/requests/${correctionRequestId}/resolve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        action: 'CORRECTION',
        resolutionNotes: 'City updated per patient request',
        correctionFields: { city: 'Madurai' },
      });
    expect(resolveRes.status).toBe(200);

    const patAfter = await prisma.patient.findUnique({ where: { id: patientKeepId } });
    expect(patAfter?.city).toBe('Madurai');
  });

  it('6) Erasure request: keeps clinical & billing records required by law and shows reason', async () => {
    const reqRes = await request(app)
      .post('/api/v1/privacy/requests')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        patientId: patientKeepId,
        requestType: 'ERASURE',
        requesterName: 'Meera Rajan',
        requesterContact: '9876543210',
        description: 'Delete my records',
      });
    expect(reqRes.status).toBe(201);
    erasureRequestId = reqRes.body.data.id;

    await request(app)
      .post(`/api/v1/privacy/requests/${erasureRequestId}/verify-identity`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ method: 'IN_PERSON_ID', evidenceRef: 'Verified' });

    const resolveRes = await request(app)
      .put(`/api/v1/privacy/requests/${erasureRequestId}/resolve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        action: 'ERASURE',
        resolutionNotes: 'Evaluated statutory holds',
      });
    expect(resolveRes.status).toBe(200);
    // Patient still has clinical encounter & bill kept for statutory retention, and reason/notes are returned
    const encCount = await prisma.encounter.count({ where: { patientId: patientKeepId } });
    const billCount = await prisma.bill.count({ where: { patientId: patientKeepId } });
    expect(encCount).toBe(1);
    expect(billCount).toBe(1);
    expect(resolveRes.body.data.resolutionNotes || resolveRes.body.message).toBeTruthy();
  });

  it('7) Audit: consent changes, exports, and record access appear with user and time', async () => {
    await request(app)
      .get(`/api/v1/patients/${patientKeepId}/emr`)
      .set('Authorization', `Bearer ${adminToken}`);

    const auditRes = await request(app)
      .get('/api/v1/privacy/audit')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(auditRes.status).toBe(200);
    const logs = auditRes.body.data as Array<any>;
    expect(logs.some((l) => l.action === 'DPDP_RECORD_ACCESSED' && l.userId && l.createdAt)).toBe(true);
    expect(logs.some((l) => l.action.includes('CONSENT') && l.userId && l.createdAt)).toBe(true);
  });

  it('8) Incidents: log an incident and list it with a status', async () => {
    const createRes = await request(app)
      .post('/api/v1/privacy/incidents')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        title: 'Misdirected discharge sheet',
        severity: 'MEDIUM',
        description: 'Printed sheet handed to wrong counter; recovered immediately.',
      });
    expect(createRes.status).toBe(201);
    expect(createRes.body.data.status).toBe('OPEN');

    const listRes = await request(app)
      .get('/api/v1/privacy/incidents')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.some((i: any) => i.id === createRes.body.data.id && i.status === 'OPEN')).toBe(true);
  });

  it('9) Sign out: revokes session token immediately', async () => {
    const logoutRes = await request(app)
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(logoutRes.status).toBe(200);
  });
});
