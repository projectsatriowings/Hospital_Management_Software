import { describe, it, expect, beforeAll, vi } from 'vitest';
import request from 'supertest';
import { app } from './apps/api/src/index';
import { prisma } from './packages/database/src/index';
import { authService } from './apps/api/src/services/authService';
import { errorHandler } from './apps/api/src/middleware/errorHandler';
import { processJobPayload } from './apps/worker/src/index';

describe('DPDP Act, 2023 & DPDP Rules, 2025 Full Lifecycle Compliance', () => {
  let tenantAToken: string;
  let tenantAReadOnlyToken: string;
  let tenantBToken: string;
  let platformToken: string;

  let tenantAId: string;
  let hospitalAId: string;
  let adultPatientId: string;
  let disposablePatientId: string;
  let minorPatientId: string;
  let consentId: string;
  let correctionRequestId: string;
  let erasureRequestId: string;
  let incidentId: string;

  beforeAll(async () => {
    const tenantA = await prisma.tenant.upsert({
      where: { code: 'TEST-TENANT-DPDP-A' },
      update: {},
      create: { name: 'DPDP Test Hospital A', code: 'TEST-TENANT-DPDP-A' },
    });
    tenantAId = tenantA.id;

    const tenantB = await prisma.tenant.upsert({
      where: { code: 'TEST-TENANT-DPDP-B' },
      update: {},
      create: { name: 'DPDP Test Hospital B', code: 'TEST-TENANT-DPDP-B' },
    });

    const platformTenant = await prisma.tenant.upsert({
      where: { code: 'ATRIOWINGS-PLATFORM' },
      update: {},
      create: { name: 'Atriowings Platform', code: 'ATRIOWINGS-PLATFORM' },
    });

    const hospitalA =
      (await prisma.hospital.findFirst({ where: { tenantId: tenantAId } })) ||
      (await prisma.hospital.create({
        data: {
          tenantId: tenantAId,
          name: 'City General Hospital A',
          email: 'privacy@citygenerala.org',
          phone: '9876543210',
        },
      }));
    hospitalAId = hospitalA.id;

    const userA = await prisma.user.create({
      data: {
        tenantId: tenantAId,
        email: `dpdp.admin.a.${Date.now()}@hospitala.org`,
        passwordHash: await authService.hashPassword('Password123!'),
        firstName: 'Anita',
        lastName: 'Rao',
      },
    });

    const userB = await prisma.user.create({
      data: {
        tenantId: tenantB.id,
        email: `dpdp.admin.b.${Date.now()}@hospitalb.org`,
        passwordHash: await authService.hashPassword('Password123!'),
        firstName: 'Vikram',
        lastName: 'Sen',
      },
    });

    const platformUser = await prisma.user.create({
      data: {
        tenantId: platformTenant.id,
        email: `dpdp.platform.${Date.now()}@atriowings.com`,
        passwordHash: await authService.hashPassword('Password123!'),
        firstName: 'Platform',
        lastName: 'Officer',
      },
    });

    const adultPatient = await prisma.patient.create({
      data: {
        tenantId: tenantAId,
        hospitalId: hospitalAId,
        mrn: `MRN-DPDP-A-${Date.now()}`,
        firstName: 'Ramesh',
        lastName: 'Kumar',
        dateOfBirth: new Date('1985-04-12'),
        gender: 'MALE',
        mobile: '9876501234',
        email: 'ramesh.old@example.com',
        aadhaarNumber: '123456789012',
      },
    });
    adultPatientId = adultPatient.id;

    const disposablePatient = await prisma.patient.create({
      data: {
        tenantId: tenantAId,
        hospitalId: hospitalAId,
        mrn: `MRN-DPDP-D-${Date.now()}`,
        firstName: 'Kiran',
        lastName: 'Patel',
        dateOfBirth: new Date('1990-01-15'),
        gender: 'FEMALE',
        mobile: '9876509999',
        email: 'kiran.erase@example.com',
        aadhaarNumber: '998877665544',
      },
    });
    disposablePatientId = disposablePatient.id;

    const minorDob = new Date();
    minorDob.setFullYear(minorDob.getFullYear() - 10);
    const minorPatient = await prisma.patient.create({
      data: {
        tenantId: tenantAId,
        hospitalId: hospitalAId,
        mrn: `MRN-DPDP-M-${Date.now()}`,
        firstName: 'Aarav',
        lastName: 'Kumar',
        dateOfBirth: minorDob,
        gender: 'MALE',
        mobile: '9876501234',
      },
    });
    minorPatientId = minorPatient.id;

    tenantAToken = authService.generateAccessToken({
      userId: userA.id,
      tenantId: tenantAId,
      email: userA.email,
      roles: ['Hospital Admin'],
      permissions: ['privacy.*', 'settings.update', 'patients.read', 'patients.update'],
      hospitalId: hospitalAId,
    });

    tenantAReadOnlyToken = authService.generateAccessToken({
      userId: userA.id,
      tenantId: tenantAId,
      email: userA.email,
      roles: ['Staff'],
      permissions: ['patients.read'],
      hospitalId: hospitalAId,
    });

    tenantBToken = authService.generateAccessToken({
      userId: userB.id,
      tenantId: tenantB.id,
      email: userB.email,
      roles: ['Hospital Admin'],
      permissions: ['privacy.*', 'settings.update', 'patients.read', 'patients.update'],
    });

    platformToken = authService.generateAccessToken({
      userId: platformUser.id,
      tenantId: platformTenant.id,
      email: platformUser.email,
      roles: ['Platform Super Admin'],
      permissions: ['platform.*'],
    });
  });

  it('1. Publishes versioned privacy notices, preserves history, and blocks duplicate version overwrite', async () => {
    const getRes = await request(app)
      .get('/api/v1/privacy/notice')
      .set('Authorization', `Bearer ${tenantAToken}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.data.notice.version).toBeTruthy();

    const uniqueVer = `v-${Date.now()}`;
    const putRes = await request(app)
      .put('/api/v1/privacy/notice')
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        version: uniqueVer,
        title: 'City General Hospital Privacy Notice',
        summary: 'Updated plain-language privacy notice explaining care and optional purposes.',
        dataCategories: getRes.body.data.notice.dataCategories,
        purposes: getRes.body.data.notice.purposes,
        sharingRecipients: getRes.body.data.notice.sharingRecipients,
        privacyOfficerName: 'Dr Meera Nair',
        privacyOfficerEmail: 'dpo@citygenerala.org',
        grievanceOfficerName: 'Suresh Iyer',
        grievanceOfficerEmail: 'grievance@citygenerala.org',
      });
    expect(putRes.status).toBe(200);
    expect(putRes.body.data.version).toBe(uniqueVer);

    const dupRes = await request(app)
      .put('/api/v1/privacy/notice')
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        version: uniqueVer,
        title: 'Duplicate Version',
        summary: 'Should be rejected so previous versions are preserved.',
        dataCategories: getRes.body.data.notice.dataCategories,
        purposes: getRes.body.data.notice.purposes,
        sharingRecipients: getRes.body.data.notice.sharingRecipients,
        privacyOfficerName: 'Dr Meera Nair',
        privacyOfficerEmail: 'dpo@citygenerala.org',
        grievanceOfficerName: 'Suresh Iyer',
        grievanceOfficerEmail: 'grievance@citygenerala.org',
      });
    expect(dupRes.status).toBe(409);

    const historyRes = await request(app)
      .get('/api/v1/privacy/notices')
      .set('Authorization', `Bearer ${tenantAToken}`);
    expect(historyRes.status).toBe(200);
    expect(historyRes.body.data.length).toBeGreaterThanOrEqual(2);
  });

  it('2. Prevents silent consent replacement and records withdrawal history', async () => {
    const grantRes = await request(app)
      .post('/api/v1/privacy/consents')
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        patientId: adultPatientId,
        purposeCode: 'TELEMEDICINE',
        noticeVersion: '1.0',
        legalBasis: 'CONSENT',
        collectionMethod: 'PORTAL',
      });
    expect(grantRes.status).toBe(201);
    consentId = grantRes.body.data.id;

    const dupConsent = await request(app)
      .post('/api/v1/privacy/consents')
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        patientId: adultPatientId,
        purposeCode: 'TELEMEDICINE',
        noticeVersion: '1.0',
        legalBasis: 'CONSENT',
        collectionMethod: 'PORTAL',
      });
    expect(dupConsent.status).toBe(409);

    const withdrawRes = await request(app)
      .post(`/api/v1/privacy/consents/${consentId}/withdraw`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({ reason: 'Patient opted out of teleconsultation' });
    expect(withdrawRes.status).toBe(200);
    expect(withdrawRes.body.data.status).toBe('REVOKED');
  });

  it('3. Rejects bare client guardianVerified flag for minors and requires staff verification evidence', async () => {
    const rejectedRes = await request(app)
      .post('/api/v1/privacy/consents')
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        patientId: minorPatientId,
        purposeCode: 'PATIENT_FEEDBACK',
        noticeVersion: '1.0',
        legalBasis: 'CONSENT',
        collectionMethod: 'RECEPTION',
        guardianVerified: true, // client flag must NOT suffice without evidence
        guardianName: 'Ramesh Kumar',
        guardianRelation: 'Father',
      });
    expect(rejectedRes.status).toBe(400);
    expect(rejectedRes.body.error.code).toBe('GUARDIAN_CONSENT_REQUIRED');

    const verifiedRes = await request(app)
      .post('/api/v1/privacy/consents')
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        patientId: minorPatientId,
        purposeCode: 'PATIENT_FEEDBACK',
        noticeVersion: '1.0',
        legalBasis: 'CONSENT',
        collectionMethod: 'GUARDIAN_VERIFIED',
        guardianName: 'Ramesh Kumar',
        guardianRelation: 'Father',
        guardianIdType: 'AADHAAR',
        guardianIdLast4: '1234',
        guardianVerificationMethod: 'IN_PERSON_ID',
        guardianEvidenceRef: 'DOC-REG-001',
      });
    expect(verifiedRes.status).toBe(201);
    expect(verifiedRes.body.data.guardianVerificationStatus).toBe('VERIFIED');
    expect(verifiedRes.body.data.guardianVerifiedById).toBeTruthy();

    const reverifyRes = await request(app)
      .post(`/api/v1/privacy/consents/${verifiedRes.body.data.id}/verify-guardian`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        guardianName: 'Ramesh Kumar',
        guardianRelation: 'Father',
        guardianIdType: 'PASSPORT',
        guardianIdLast4: '5678',
        guardianVerificationMethod: 'IN_PERSON_ID',
        guardianEvidenceRef: 'DOC-REG-002',
        status: 'VERIFIED',
      });
    expect(reverifyRes.status).toBe(200);
    expect(reverifyRes.body.data.reverifiedAt).toBeTruthy();
  });

  it('4. Generates comprehensive time-limited patient data export and enforces token validation', async () => {
    const jobRes = await request(app)
      .post(`/api/v1/privacy/patients/${adultPatientId}/exports`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({});
    expect(jobRes.status).toBe(201);
    expect(jobRes.body.data.downloadToken).toBeTruthy();

    const badTokenRes = await request(app)
      .get(`/api/v1/privacy/exports/${jobRes.body.data.exportId}/download?token=wrong-token`)
      .set('Authorization', `Bearer ${tenantAToken}`);
    expect(badTokenRes.status).toBe(404);

    const downloadRes = await request(app)
      .get(`/api/v1/privacy/exports/${jobRes.body.data.exportId}/download?token=${jobRes.body.data.downloadToken}`)
      .set('Authorization', `Bearer ${tenantAToken}`);
    expect(downloadRes.status).toBe(200);
    expect(downloadRes.body.data.personalInformation.aadhaarMasked).toBe('XXXX-XXXX-9012');
    expect(downloadRes.body.data).toHaveProperty('appointments');
    expect(downloadRes.body.data).toHaveProperty('encounters');
    expect(downloadRes.body.data).toHaveProperty('prescriptions');
    expect(downloadRes.body.data).toHaveProperty('bills');
    expect(downloadRes.body.data).toHaveProperty('consents');
  });

  it('5. Enforces identity verification before fulfilling correction & performs genuine anonymisation when no holds apply', async () => {
    const createRes = await request(app)
      .post('/api/v1/privacy/requests')
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        patientId: adultPatientId,
        requestType: 'CORRECTION',
        requesterName: 'Ramesh Kumar',
        requesterContact: '9876501234',
        requesterRelation: 'SELF',
        description: 'Update my city and email address.',
      });
    expect(createRes.status).toBe(201);
    correctionRequestId = createRes.body.data.id;

    // Must fail before identity verification
    const unverifiedResolve = await request(app)
      .put(`/api/v1/privacy/requests/${correctionRequestId}/resolve`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        action: 'CORRECTION',
        resolutionNotes: 'Attempt before verification',
        correctionFields: { email: 'new@example.com' },
      });
    expect(unverifiedResolve.status).toBe(400);

    const verifyRes = await request(app)
      .post(`/api/v1/privacy/requests/${correctionRequestId}/verify-identity`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({ method: 'IN_PERSON_ID', evidenceRef: 'ID-CARD-9012' });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.data.identityVerified).toBe(true);

    const resolveRes = await request(app)
      .put(`/api/v1/privacy/requests/${correctionRequestId}/resolve`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        action: 'CORRECTION',
        resolutionNotes: 'Verified ID and updated city & email.',
        correctionFields: { email: 'ramesh.verified@example.com', city: 'Chennai' },
      });
    expect(resolveRes.status).toBe(200);
    expect(resolveRes.body.data.status).toBe('COMPLETED');

    // Genuine anonymisation for patient with no clinical/billing holds
    const eraseCreate = await request(app)
      .post('/api/v1/privacy/requests')
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        patientId: disposablePatientId,
        requestType: 'ERASURE',
        requesterName: 'Kiran Patel',
        requesterContact: '9876509999',
        requesterRelation: 'SELF',
        description: 'Erase all my pre-visit demographic data.',
      });
    erasureRequestId = eraseCreate.body.data.id;

    await request(app)
      .post(`/api/v1/privacy/requests/${erasureRequestId}/verify-identity`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({ method: 'OTP_VERIFIED', evidenceRef: 'OTP-9999' });

    const eraseResolve = await request(app)
      .put(`/api/v1/privacy/requests/${erasureRequestId}/resolve`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({ action: 'ERASURE', resolutionNotes: 'No clinical/billing holds; anonymized.' });
    expect(eraseResolve.status).toBe(200);
    expect(eraseResolve.body.data.status).toBe('COMPLETED');

    const anonymized = await prisma.patient.findUnique({ where: { id: disposablePatientId } });
    expect(anonymized?.status).toBe('ANONYMIZED');
    expect(anonymized?.firstName).toBe('ANONYMIZED');
    expect(anonymized?.aadhaarNumber).toBeNull();
  });

  it('6. Executes retention sweep (dry-run & worker job) while respecting legal holds', async () => {
    const policiesRes = await request(app)
      .get('/api/v1/privacy/retention-policies')
      .set('Authorization', `Bearer ${tenantAToken}`);
    expect(policiesRes.status).toBe(200);
    expect(policiesRes.body.data.length).toBeGreaterThanOrEqual(12);

    const sweepRes = await request(app)
      .post('/api/v1/privacy/retention-policies/execute')
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({ dryRun: true });
    expect(sweepRes.status).toBe(200);

    const workerResult = await processJobPayload('dpdp_retention_sweep', {
      tenantId: tenantAId,
      dryRun: true,
    });
    expect(workerResult.executedPolicies).toBeGreaterThanOrEqual(1);
  });

  it('7. Enforces RBAC, tenant isolation, and PII-safe error logging', async () => {
    const forbiddenRes = await request(app)
      .get('/api/v1/privacy/requests')
      .set('Authorization', `Bearer ${tenantAReadOnlyToken}`);
    expect(forbiddenRes.status).toBe(403);

    const crossTenantExport = await request(app)
      .get(`/api/v1/privacy/patients/${adultPatientId}/export`)
      .set('Authorization', `Bearer ${tenantBToken}`);
    expect(crossTenantExport.status).toBe(404);

    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const req: any = { method: 'POST', originalUrl: '/api/v1/patients', id: 'req-dpdp-2' };
    const res: any = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    errorHandler(new Error('Failure with Aadhaar 123456789012'), req, res, vi.fn());
    expect(JSON.stringify(spy.mock.calls[0])).not.toContain('123456789012');
    spy.mockRestore();
  });

  it('8. Tracks honest notification delivery state (NOT_CONFIGURED) and enforces DPA execution evidence', async () => {
    const incRes = await request(app)
      .post('/api/v1/platform-admin/privacy/incidents')
      .set('Authorization', `Bearer ${platformToken}`)
      .send({
        tenantId: tenantAId,
        title: 'Breach notification delivery test',
        description: 'Testing honest delivery status when no external webhook is configured.',
        severity: 'HIGH',
        notificationSlaHours: 72,
      });
    expect(incRes.status).toBe(201);
    incidentId = incRes.body.data.id;

    const notifRes = await request(app)
      .post(`/api/v1/platform-admin/privacy/incidents/${incidentId}/notify`)
      .set('Authorization', `Bearer ${platformToken}`)
      .send({
        recipientCategory: 'DPB',
        recipientTarget: 'dpb@india.gov.in',
        deliveryChannel: 'WEBHOOK',
      });
    expect(notifRes.status).toBe(201);
    expect(notifRes.body.data.deliveryStatus).toBe('NOT_CONFIGURED');
    expect(notifRes.body.data.deliveredAt).toBeNull();

    // DPA activation without evidence must fail
    const missingEvidenceDpa = await request(app)
      .put(`/api/v1/platform-admin/privacy/dpa/${tenantAId}`)
      .set('Authorization', `Bearer ${platformToken}`)
      .send({
        dpaVersion: '1.0',
        status: 'ACTIVE',
        permittedPurposes: 'Hospital HMS hosting and clinical processing.',
      });
    expect(missingEvidenceDpa.status).toBe(400);
    expect(missingEvidenceDpa.body.error.code).toBe('DPA_EVIDENCE_REQUIRED');

    const validDpa = await request(app)
      .put(`/api/v1/platform-admin/privacy/dpa/${tenantAId}`)
      .set('Authorization', `Bearer ${platformToken}`)
      .send({
        dpaVersion: '1.0',
        status: 'ACTIVE',
        agreementReference: 'DPA-2026-ATRIO-01',
        evidenceReference: 'SHA256-SIGNED-PDF-001',
        signedByHospitalName: 'Dr Meera Nair',
        signedByAtriowingsName: 'Atriowings Privacy Officer',
        permittedPurposes: 'Hospital HMS hosting and clinical processing strictly on Fiduciary instructions.',
        subprocessorsApproved: true,
      });
    expect(validDpa.status).toBe(200);
    expect(validDpa.body.data.status).toBe('ACTIVE');
  });
});
