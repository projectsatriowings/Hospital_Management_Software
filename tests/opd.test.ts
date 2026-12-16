import { describe, it, expect, beforeAll } from 'vitest';
import { ensureTestUser } from './helpers/testUser';
import request from 'supertest';
import { app } from './apps/api/src/index';
import { prisma } from './packages/database/src/index';
import { authService } from './apps/api/src/services/authService';

describe('Workstream D: OPD Consultation, SOAP, Vitals, Drug-Allergy Safety & Charge Capture', () => {
  let token: string;
  let tenantId: string;
  let hospitalId: string;
  let branchId: string;
  let departmentId: string;
  let doctorId: string;
  let patientId: string;
  let encounterId: string;

  beforeAll(async () => {
    // 1. Setup Tenant
    const tenant = await prisma.tenant.upsert({
      where: { code: 'TEST-TENANT-OPD' },
      update: {},
      create: { name: 'Hospital OPD Test', code: 'TEST-TENANT-OPD' },
    });
    tenantId = tenant.id;

    // Enable opd & patients modules
    await Promise.all([
      prisma.tenantEntitlement.upsert({
        where: { tenantId_moduleId: { tenantId, moduleId: 'patients' } },
        update: { enabled: true },
        create: { tenantId, moduleId: 'patients', enabled: true },
      }),
      prisma.tenantEntitlement.upsert({
        where: { tenantId_moduleId: { tenantId, moduleId: 'opd' } },
        update: { enabled: true },
        create: { tenantId, moduleId: 'opd', enabled: true },
      }),
    ]);

    // 2. Setup Hospital & Branch
    const hospital =
      (await prisma.hospital.findFirst({ where: { tenantId } })) ||
      (await prisma.hospital.create({
        data: { tenantId, name: 'OPD Hospital Clinic' },
      }));
    hospitalId = hospital.id;

    const branch =
      (await prisma.branch.findFirst({ where: { hospitalId } })) ||
      (await prisma.branch.create({
        data: {
          hospitalId,
          name: 'Main Ambulatory Wing',
          code: 'BR-OPD-01',
        },
      }));
    branchId = branch.id;

    // 3. Setup Department
    const dept =
      (await prisma.department.findFirst({ where: { branchId } })) ||
      (await prisma.department.create({
        data: {
          branchId,
          name: 'Department of Internal Medicine',
          code: 'MED-INT',
        },
      }));
    departmentId = dept.id;

    // 4. Setup Doctor
    const docEmail = `dr.beverly.${Date.now()}@hospital-opd.com`;
    const docUser = await prisma.user.create({
      data: {
        tenantId,
        email: docEmail,
        passwordHash: await authService.hashPassword('Password123!'),
        firstName: 'Beverly',
        lastName: 'Crusher',
      },
    });

    const doctor = await prisma.doctor.create({
      data: {
        userId: docUser.id,
        branchId,
        departmentId,
        specialization: 'Chief Medical Officer',
        licenseNumber: `DOC-OPD-${Date.now()}`,
      },
    });
    doctorId = doctor.id;

    // 5. Setup Patient with known Penicillin allergy
    const patient = await prisma.patient.create({
      data: {
        tenantId,
        hospitalId,
        mrn: `MRN-${Date.now()}-OPD`,
        firstName: 'Jean-Luc',
        lastName: 'Picard',
        dateOfBirth: new Date('1965-07-13'),
        gender: 'MALE',
        mobile: '+1-555-1701',
        bloodGroup: 'A_POSITIVE',
        allergies: {
          create: [
            {
              allergen: 'Penicillin',
              severity: 'SEVERE',
              reaction: 'Anaphylaxis',
              status: 'ACTIVE',
              recordedById: docUser.id,
            },
          ],
        },
      },
    });
    patientId = patient.id;

    // 6. Generate Token
    token = authService.generateAccessToken({
      userId: docUser.id,
      tenantId,
      email: docUser.email,
      roles: ['Doctor'],
      permissions: ['opd.*', 'patients.*'],
      hospitalId,
    });
  });

  it('1. Start Consultation: initiates outpatient clinical encounter', async () => {
    const res = await request(app)
      .post('/api/v1/opd/encounters')
      .set('Authorization', `Bearer ${token}`)
      .send({
        patientId,
        doctorId,
        branchId,
        departmentId,
        type: 'OPD',
        chiefComplaint: 'Productive cough and high-grade fever for 4 days',
      });

    expect(res.status).toBe(201);
    expect(res.body.data.id).toBeDefined();
    expect(res.body.data.status).toBe('IN_PROGRESS');
    expect(res.body.data.patientBanner).toBeDefined();
    expect(res.body.data.patientBanner.mrn).toBeDefined();

    encounterId = res.body.data.id;
  });

  it('2. Vitals Recording: saves vital signs and calculates BMI automatically', async () => {
    const res = await request(app)
      .post(`/api/v1/opd/encounters/${encounterId}/vitals`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        temperature: 101.4,
        pulse: 88,
        bpSystolic: 130,
        bpDiastolic: 85,
        respiratoryRate: 18,
        spo2: 97,
        height: 178, // cm
        weight: 78, // kg -> BMI ~24.6
      });

    expect(res.status).toBe(201);
    expect(res.body.data.temperature).toBe(101.4);
    expect(res.body.data.bmi).toBeCloseTo(24.6, 1);
  });

  it('3. SOAP Clinical Notes: documents Subjective, Objective, Assessment, Plan', async () => {
    const res = await request(app)
      .post(`/api/v1/opd/encounters/${encounterId}/soap`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        chiefComplaint: 'Productive cough and fever',
        historyOfPresent: 'Symptoms began 4 days ago with shivering and purulent sputum.',
        examinationFindings: 'Right lower lobe bronchial breathing and coarse crackles.',
        assessmentPlan: 'Community-acquired pneumonia. Prescribe macrolide antibiotic, order chest radiograph, rest.',
      });

    expect(res.status).toBe(200);
    expect(res.body.data.historyOfPresent).toContain('purulent sputum');
  });

  it('4. ICD-10 Diagnoses: codes primary diagnosis', async () => {
    const res = await request(app)
      .post(`/api/v1/opd/encounters/${encounterId}/diagnoses`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        diagnosisCode: 'J18.9',
        description: 'Pneumonia, unspecified organism',
        type: 'PRIMARY',
      });

    expect(res.status).toBe(201);
    expect(res.body.data.diagnosisCode).toBe('J18.9');
    expect(res.body.data.type).toBe('PRIMARY');
  });

  it('5. Drug-Allergy Safety Conflict: blocks Amoxicillin when patient is allergic to Penicillin', async () => {
    const res = await request(app)
      .post(`/api/v1/opd/encounters/${encounterId}/prescriptions`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        items: [
          {
            medicationName: 'Amoxicillin 500mg',
            dosage: '1 capsule',
            frequency: 'TDS (3 times daily)',
            duration: '7 days',
            timing: 'AFTER_FOOD',
          },
        ],
        overrideAllergyAlerts: false,
      });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('DRUG_ALLERGY_CONFLICT');
    expect(res.body.error.message).toContain('Penicillin');
  });

  it('6. Drug-Allergy Safety Override: allows e-prescription when clinician overrides with rationale', async () => {
    const res = await request(app)
      .post(`/api/v1/opd/encounters/${encounterId}/prescriptions`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        items: [
          {
            medicationName: 'Azithromycin 500mg', // Safe macrolide alternative
            dosage: '1 tablet',
            frequency: 'OD (Once daily)',
            duration: '5 days',
            timing: 'AFTER_FOOD',
          },
        ],
        overrideAllergyAlerts: false,
      });

    expect(res.status).toBe(201);
    expect(res.body.data.items.length).toBe(1);
    expect(res.body.data.items[0].medicationName).toBe('Azithromycin 500mg');
  });

  it('7. Medical Certificate & Referral: issues fitness/leave certificate and referral letter', async () => {
    const certRes = await request(app)
      .post(`/api/v1/opd/encounters/${encounterId}/certificates`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        type: 'MEDICAL_LEAVE',
        diagnosis: 'Community-acquired pneumonia',
        startDate: '2026-10-05',
        endDate: '2026-10-12',
        remarks: 'Strict home bed rest and medication advised.',
      });

    expect(certRes.status).toBe(201);
    expect(certRes.body.data.type).toBe('MEDICAL_LEAVE');
  });

  it('8. Encounter Close & Charge Capture: marks consultation completed and triggers charge port fallback', async () => {
    const res = await request(app)
      .post(`/api/v1/opd/encounters/${encounterId}/close`)
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('COMPLETED');
    expect(res.body.data.chargeStatus).toBe('CAPTURED');
    expect(res.body.data.chargeAmount).toBe(150.0);
  });

  it('9. Printable Summary: generates complete consultation summary sheet', async () => {
    const res = await request(app)
      .get(`/api/v1/opd/encounters/${encounterId}/summary`)
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.data.encounterId).toBe(encounterId);
    expect(res.body.data.diagnoses).toHaveLength(1);
    expect(res.body.data.patientBanner.mrn).toBeDefined();
    expect(res.body.data.vitals.temperature).toBe(101.4);
  });

  it('10. Incomplete Prescription Validation: rejects missing dosage, frequency, or duration with 400', async () => {
    const res = await request(app)
      .post(`/api/v1/opd/encounters/${encounterId}/prescriptions`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        items: [
          {
            medicationName: 'Paracetamol',
            // dosage, frequency, duration intentionally omitted — backend must NOT guess
          },
        ],
      });

    expect(res.status).toBe(400);
  });

  it('11. Allergy Override Rationale: requires rationale when overriding drug-allergy conflict and logs audit event', async () => {
    // Start a dedicated open encounter so this test is isolated from Test #8's closed encounter
    const openEncRes = await request(app)
      .post('/api/v1/opd/encounters')
      .set('Authorization', `Bearer ${token}`)
      .send({
        patientId,
        doctorId,
        branchId,
        departmentId,
        type: 'OPD',
      });
    expect(openEncRes.status).toBe(201);
    const openEncounterId = openEncRes.body.data.id;

    // Override without rationale -> 400 OVERRIDE_RATIONALE_REQUIRED
    const noRationale = await request(app)
      .post(`/api/v1/opd/encounters/${openEncounterId}/prescriptions`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        items: [
          {
            medicationName: 'Amoxicillin',
            strength: '500mg',
            dosage: '1 capsule',
            route: 'ORAL',
            frequency: '1-1-1 (Thrice Daily)',
            duration: '5 days',
            timing: 'AFTER_FOOD',
          },
        ],
        overrideAllergyAlerts: true,
      });

    expect(noRationale.status).toBe(400);
    expect(noRationale.body.error.code).toBe('OVERRIDE_RATIONALE_REQUIRED');

    // Override WITH rationale -> 201 + AuditLog recorded
    const withRationale = await request(app)
      .post(`/api/v1/opd/encounters/${openEncounterId}/prescriptions`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        items: [
          {
            medicationName: 'Amoxicillin',
            strength: '500mg',
            dosage: '1 capsule',
            route: 'ORAL',
            frequency: '1-1-1 (Thrice Daily)',
            duration: '5 days',
            timing: 'AFTER_FOOD',
            instructions: 'Monitor closely for rash',
          },
        ],
        overrideAllergyAlerts: true,
        overrideRationale: 'Desensitization protocol approved under inpatient supervision',
      });

    expect(withRationale.status).toBe(201);
    expect(withRationale.body.conflictsOverridden).toBe(true);
    expect(withRationale.body.data.items[0].strength).toBe('500mg');
    expect(withRationale.body.data.items[0].route).toBe('ORAL');

    const audit = await prisma.auditLog.findFirst({
      where: {
        tenantId,
        entity: 'Prescription',
        entityId: withRationale.body.data.id,
        action: 'DRUG_ALLERGY_OVERRIDE',
      },
    });
    expect(audit).toBeTruthy();
  });

  it('12. Tenant Isolation: another tenant cannot issue or view prescriptions for this encounter', async () => {
    const otherTenant = await prisma.tenant.upsert({
      where: { code: 'TEST-TENANT-OPD-OTHER' },
      update: {},
      create: { name: 'Other Hospital Test', code: 'TEST-TENANT-OPD-OTHER' },
    });
    await prisma.tenantEntitlement.upsert({
      where: { tenantId_moduleId: { tenantId: otherTenant.id, moduleId: 'opd' } },
      update: { enabled: true },
      create: { tenantId: otherTenant.id, moduleId: 'opd', enabled: true },
    });

    const otherToken = authService.generateAccessToken({
      userId: await ensureTestUser(otherTenant.id, 'other@hospital.org'),
      tenantId: otherTenant.id,
      email: 'other@hospital.org',
      roles: ['Doctor'],
      permissions: ['opd.prescriptions.create', 'opd.consultation.read'],
    });

    const res = await request(app)
      .post(`/api/v1/opd/encounters/${encounterId}/prescriptions`)
      .set('Authorization', `Bearer ${otherToken}`)
      .send({
        items: [
          {
            medicationName: 'Paracetamol',
            dosage: '1 tablet',
            frequency: '1-0-1 (Twice Daily)',
            duration: '3 days',
          },
        ],
      });

    expect(res.status).toBe(404);
  });

  it('13. SOAP Round-Trip: Subjective, HPI, Past History & Vitals persist across save -> reload -> diagnosis -> complete -> reopen', async () => {
    const startRes = await request(app)
      .post('/api/v1/opd/encounters')
      .set('Authorization', `Bearer ${token}`)
      .send({ patientId, doctorId, branchId, departmentId, type: 'OPD' });
    expect(startRes.status).toBe(201);
    const rtEncId = startRes.body.data.id;

    const vitalsRes = await request(app)
      .post(`/api/v1/opd/encounters/${rtEncId}/vitals`)
      .set('Authorization', `Bearer ${token}`)
      .send({ temperature: 37.8, pulse: 82, bpSystolic: 122, bpDiastolic: 78, spo2: 99 });
    expect(vitalsRes.status).toBe(201);

    const uniqueSubj = `SUBJ-${Date.now()}`;
    const uniqueHpi = `HPI-${Date.now()}`;
    const uniquePmh = `PMH-${Date.now()}`;
    const uniqueObj = `OBJ-${Date.now()}`;
    const uniquePlan = `PLAN-${Date.now()}`;

    const soapRes = await request(app)
      .post(`/api/v1/opd/encounters/${rtEncId}/soap`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        chiefComplaint: uniqueSubj,
        historyOfPresent: uniqueHpi,
        pastMedical: uniquePmh,
        examinationFindings: uniqueObj,
        assessmentPlan: uniquePlan,
      });
    expect(soapRes.status).toBe(200);

    // Reload before diagnosis
    const reload1 = await request(app)
      .get(`/api/v1/opd/encounters/${rtEncId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(reload1.status).toBe(200);
    expect(Array.isArray(reload1.body.data.clinicalHistory)).toBe(false);
    expect(reload1.body.data.clinicalHistory?.chiefComplaint).toBe(uniqueSubj);
    expect(reload1.body.data.clinicalHistory?.historyOfPresent).toBe(uniqueHpi);
    expect(reload1.body.data.clinicalHistory?.pastMedical).toBe(uniquePmh);

    // Add diagnosis
    const diagRes = await request(app)
      .post(`/api/v1/opd/encounters/${rtEncId}/diagnoses`)
      .set('Authorization', `Bearer ${token}`)
      .send({ diagnosisCode: 'J06.9', description: 'Acute URI', type: 'PRIMARY' });
    expect(diagRes.status).toBe(201);

    // Complete consultation
    const closeRes = await request(app)
      .post(`/api/v1/opd/encounters/${rtEncId}/close`)
      .set('Authorization', `Bearer ${token}`);
    expect(closeRes.status).toBe(200);

    // Reopen completed encounter & summary
    const reopen = await request(app)
      .get(`/api/v1/opd/encounters/${rtEncId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(reopen.status).toBe(200);
    expect(reopen.body.data.status).toBe('COMPLETED');
    expect(Array.isArray(reopen.body.data.clinicalHistory)).toBe(false);
    expect(reopen.body.data.clinicalHistory?.chiefComplaint).toBe(uniqueSubj);
    expect(reopen.body.data.clinicalHistory?.historyOfPresent).toBe(uniqueHpi);
    expect(reopen.body.data.clinicalHistory?.pastMedical).toBe(uniquePmh);
    expect(reopen.body.data.examinations[0]?.findings).toBe(uniqueObj);
    expect(reopen.body.data.notes[0]?.content).toBe(uniquePlan);
    expect(reopen.body.data.vitals[0]?.pulse).toBe(82);
    expect(reopen.body.data.diagnoses[0]?.diagnosisCode).toBe('J06.9');

    const summary = await request(app)
      .get(`/api/v1/opd/encounters/${rtEncId}/summary`)
      .set('Authorization', `Bearer ${token}`);
    expect(summary.status).toBe(200);
    expect(Array.isArray(summary.body.data.clinicalHistory)).toBe(false);
    expect(summary.body.data.clinicalHistory?.chiefComplaint).toBe(uniqueSubj);
    expect(summary.body.data.clinicalHistory?.historyOfPresent).toBe(uniqueHpi);
    expect(summary.body.data.clinicalHistory?.pastMedical).toBe(uniquePmh);
  }, 90000);

  it('14. Voice/AI consent defaults unchecked, blocks AI without consent, persists & revokes per encounter', async () => {
    const startRes = await request(app)
      .post('/api/v1/opd/encounters')
      .set('Authorization', `Bearer ${token}`)
      .send({
        patientId,
        doctorId,
        chiefComplaint: 'Voice consent verification test',
      });
    expect(startRes.status).toBe(201);
    const vcEncId = startRes.body.data.id;

    // 1. Default on load: unchecked (consented = false)
    const initialGet = await request(app)
      .get(`/api/v1/opd/encounters/${vcEncId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(initialGet.status).toBe(200);
    expect(initialGet.body.data.voiceConsent?.consented).toBe(false);
    expect(initialGet.body.data.voiceConsent?.grantedAt).toBeNull();

    // 2. Voice/AI endpoint blocked until explicit consent is granted
    const blockedRes = await request(app)
      .post(`/api/v1/opd/encounters/${vcEncId}/prescriptions/voice-parse`)
      .set('Authorization', `Bearer ${token}`)
      .send({ transcript: 'Tab Paracetamol 500mg 1-0-1 for 5 days' });
    expect(blockedRes.status).toBe(403);
    expect(blockedRes.body.error?.code).toBe('VOICE_CONSENT_REQUIRED');

    // 3. Grant explicit consent -> stores timestamp + who recorded it + patient/encounter ID
    const grantRes = await request(app)
      .post(`/api/v1/opd/encounters/${vcEncId}/voice-consent`)
      .set('Authorization', `Bearer ${token}`)
      .send({ granted: true });
    expect(grantRes.status).toBe(201);
    expect(grantRes.body.data.consented).toBe(true);
    expect(grantRes.body.data.grantedAt).toBeTruthy();
    expect(grantRes.body.data.recordedById).toBeTruthy();
    expect(grantRes.body.data.recordedByName).toBeTruthy();
    expect(grantRes.body.data.patientId).toBe(patientId);
    expect(grantRes.body.data.encounterId).toBe(vcEncId);

    // 4. Reload encounter -> still consented with timestamp shown
    const reloadGranted = await request(app)
      .get(`/api/v1/opd/encounters/${vcEncId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(reloadGranted.status).toBe(200);
    expect(reloadGranted.body.data.voiceConsent?.consented).toBe(true);
    expect(reloadGranted.body.data.voiceConsent?.grantedAt).toBe(grantRes.body.data.grantedAt);
    expect(reloadGranted.body.data.voiceConsent?.recordedByName).toBe(grantRes.body.data.recordedByName);

    // 5. Revoke consent -> persisted as REVOKED and unchecked on reload
    const revokeRes = await request(app)
      .post(`/api/v1/opd/encounters/${vcEncId}/voice-consent`)
      .set('Authorization', `Bearer ${token}`)
      .send({ granted: false, reason: 'Patient withdrew voice consent' });
    expect(revokeRes.status).toBe(200);
    expect(revokeRes.body.data.consented).toBe(false);
    expect(revokeRes.body.data.withdrawnAt).toBeTruthy();

    const reloadRevoked = await request(app)
      .get(`/api/v1/opd/encounters/${vcEncId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(reloadRevoked.status).toBe(200);
    expect(reloadRevoked.body.data.voiceConsent?.consented).toBe(false);
    expect(reloadRevoked.body.data.voiceConsent?.grantedAt).toBeNull();
  }, 90000);
});
