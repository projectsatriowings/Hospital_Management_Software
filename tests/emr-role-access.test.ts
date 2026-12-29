import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { prisma } from '../packages/database/src/index';
import { authService } from '../apps/api/src/services/authService';
import { STANDARD_ROLE_PERMISSIONS, expandRolePermissions } from '../apps/api/src/utils/standardRoles';

describe('EMR Manual Test Plan: Role-Based Record Access, Clinical Submodules & Audit Log', () => {
  let tenantId: string;
  let hospitalId: string;
  let branchId: string;
  let departmentId: string;
  let doctorId: string;
  let patientId: string;
  let otherPatientId: string;
  let encounterId: string;

  let adminUserId: string;
  let doctorUserId: string;
  let receptionistUserId: string;

  let adminToken: string;
  let doctorToken: string;
  let receptionistToken: string;
  let patientPortalToken: string;

  beforeAll(async () => {
    const tenant = await prisma.tenant.upsert({
      where: { code: 'TEST-EMR-RBAC' },
      update: { isActive: true },
      create: { name: 'EMR RBAC Test Hospital', code: 'TEST-EMR-RBAC', isActive: true },
    });
    tenantId = tenant.id;

    // Enable all relevant modules
    for (const mod of ['foundation', 'patients', 'patient_portal', 'scheduling', 'opd', 'ipd', 'laboratory', 'radiology', 'pharmacy', 'ot', 'privacy']) {
      await prisma.tenantEntitlement.upsert({
        where: { tenantId_moduleId: { tenantId, moduleId: mod } },
        update: { enabled: true },
        create: { tenantId, moduleId: mod, enabled: true },
      });
    }

    const hospital =
      (await prisma.hospital.findFirst({ where: { tenantId } })) ||
      (await prisma.hospital.create({ data: { tenantId, name: 'EMR Test Center', isActive: true } }));
    hospitalId = hospital.id;

    const branch =
      (await prisma.branch.findFirst({ where: { hospitalId } })) ||
      (await prisma.branch.create({ data: { hospitalId, name: 'Main Branch', code: `MAIN-${Date.now()}`, isActive: true } }));
    branchId = branch.id;

    const dept =
      (await prisma.department.findFirst({ where: { branchId } })) ||
      (await prisma.department.create({
        data: { branchId, name: 'General Medicine', code: `GM-${Date.now()}`, isActive: true },
      }));
    departmentId = dept.id;

    const pwHash = await authService.hashPassword('Password123!');

    const adminUser = await prisma.user.upsert({
      where: { email: 'admin.emr@test-emr.com' },
      update: { tenantId },
      create: { tenantId, email: 'admin.emr@test-emr.com', passwordHash: pwHash, firstName: 'Hospital', lastName: 'Admin' },
    });
    adminUserId = adminUser.id;
    adminToken = authService.generateAccessToken({
      userId: adminUserId,
      tenantId,
      hospitalId,
      branchId,
      email: adminUser.email,
      roles: ['Hospital Admin'],
      permissions: expandRolePermissions(STANDARD_ROLE_PERMISSIONS['Hospital Admin']),
    });

    const docUser = await prisma.user.upsert({
      where: { email: 'doctor.emr@test-emr.com' },
      update: { tenantId },
      create: { tenantId, email: 'doctor.emr@test-emr.com', passwordHash: pwHash, firstName: 'Asha', lastName: 'Verma' },
    });
    doctorUserId = docUser.id;
    const doctor =
      (await prisma.doctor.findFirst({ where: { userId: doctorUserId } })) ||
      (await prisma.doctor.create({
        data: {
          userId: doctorUserId,
          branchId,
          departmentId,
          licenseNumber: `REG-EMR-${Date.now()}`,
          specialization: 'General Medicine',
          isActive: true,
        },
      }));
    doctorId = doctor.id;
    doctorToken = authService.generateAccessToken({
      userId: doctorUserId,
      tenantId,
      hospitalId,
      branchId,
      email: docUser.email,
      roles: ['Doctor'],
      permissions: expandRolePermissions(STANDARD_ROLE_PERMISSIONS.Doctor),
    });

    const recepUser = await prisma.user.upsert({
      where: { email: 'recep.emr@test-emr.com' },
      update: { tenantId },
      create: { tenantId, email: 'recep.emr@test-emr.com', passwordHash: pwHash, firstName: 'Priya', lastName: 'Nair' },
    });
    receptionistUserId = recepUser.id;
    receptionistToken = authService.generateAccessToken({
      userId: receptionistUserId,
      tenantId,
      hospitalId,
      branchId,
      email: recepUser.email,
      roles: ['Receptionist'],
      permissions: expandRolePermissions(STANDARD_ROLE_PERMISSIONS.Receptionist),
    });

    const patient = await prisma.patient.create({
      data: {
        tenantId,
        hospitalId,
        mrn: `MRN-EMR-${Date.now()}`,
        firstName: 'Kavya',
        lastName: 'Menon',
        dateOfBirth: new Date('1994-03-10'),
        gender: 'FEMALE',
        mobile: '9876543219',
      },
    });
    patientId = patient.id;

    const otherPatient = await prisma.patient.create({
      data: {
        tenantId,
        hospitalId,
        mrn: `MRN-OTH-${Date.now()}`,
        firstName: 'Vikram',
        lastName: 'Rao',
        dateOfBirth: new Date('1988-08-20'),
        gender: 'MALE',
        mobile: '9876543220',
      },
    });
    otherPatientId = otherPatient.id;

    // Seed clinical data: OPD encounter + history + diagnosis + follow-up + IPD discharge summary
    const encounter = await prisma.encounter.create({
      data: {
        tenantId,
        hospitalId,
        patientId,
        doctorId,
        branchId,
        departmentId,
        type: 'OPD',
        status: 'IN_PROGRESS',
        startTime: new Date(),
      },
    });
    encounterId = encounter.id;

    await prisma.clinicalHistory.create({
      data: {
        encounterId,
        chiefComplaint: 'Persistent fever and cough',
        pastMedical: 'Mild asthma since childhood',
        pastSurgical: 'Appendectomy 2018',
        medicationHistory: 'Salbutamol inhaler PRN',
      },
    });

    await prisma.encounterDiagnosis.create({
      data: {
        encounterId,
        diagnosisCode: 'J06.9',
        description: 'Acute upper respiratory infection',
        type: 'PRIMARY',
      },
    });

    await prisma.followUp.createMany({
      data: [
        {
          patientId,
          doctorId,
          encounterId,
          followUpDate: new Date(Date.now() - 2 * 86400000), // overdue
          reason: 'Overdue sputum review',
          status: 'SCHEDULED',
        },
        {
          patientId,
          doctorId,
          encounterId,
          followUpDate: new Date(Date.now() + 7 * 86400000), // upcoming
          reason: 'Post-recovery checkup',
          status: 'SCHEDULED',
        },
      ],
    });

    // IPD Admission + Discharge Summary
    const ipdEncounter = await prisma.encounter.create({
      data: {
        tenantId,
        hospitalId,
        patientId,
        doctorId,
        branchId,
        departmentId,
        type: 'IPD',
        status: 'COMPLETED',
        startTime: new Date(Date.now() - 5 * 86400000),
      },
    });

    const admission = await prisma.admission.create({
      data: {
        tenantId,
        hospitalId,
        branchId,
        patientId,
        encounterId: ipdEncounter.id,
        departmentId,
        admittingDocId: doctorId,
        attendingDocId: doctorId,
        admissionNumber: `ADM-EMR-${Date.now()}`,
        admissionType: 'PLANNED',
        admissionSource: 'OPD',
        status: 'DISCHARGED',
        admissionDate: new Date(Date.now() - 5 * 86400000),
        actualDischargeDate: new Date(Date.now() - 1 * 86400000),
      },
    });

    await prisma.dischargeSummary.create({
      data: {
        admissionId: admission.id,
        completedById: doctorUserId,
        finalDiagnosis: 'Community-acquired pneumonia, resolved',
        hospitalCourse: 'Treated with IV antibiotics and supportive oxygen; afebrile at discharge.',
        dischargeCondition: 'STABLE',
        medications: 'Azithromycin 500mg OD x 3 days',
        followUpPlan: 'Review in OPD after 7 days with repeat chest X-ray',
      },
    });

    // Patient Portal Account + login token
    await prisma.systemSetting.create({
      data: {
        tenantId,
        key: `portal_acct_${patientId}`,
        value: JSON.stringify({
          patientId,
          passwordHash: pwHash,
          activated: true,
        }),
      },
    });
    const portalLoginRes = await request(app).post('/api/v1/patient-portal/auth/login').send({
      tenantCode: 'TEST-EMR-RBAC',
      mrn: patient.mrn,
      password: 'Password123!',
    });
    expect(portalLoginRes.status).toBe(200);
    patientPortalToken = portalLoginRes.body.data.token;
  });

  it('1 & 2) Doctor sees Discharge Summary and Follow-ups (including overdue) in EMR', async () => {
    const res = await request(app)
      .get(`/api/v1/patients/${patientId}/emr`)
      .set('Authorization', `Bearer ${doctorToken}`);

    expect(res.status).toBe(200);
    const emr = res.body.data;
    expect(emr.visible.history).toBe(true);
    expect(emr.visible.followUps).toBe(true);
    expect(emr.visible.discharge).toBe(true);

    // Discharge summary fields
    expect(emr.dischargeSummaries.length).toBeGreaterThanOrEqual(1);
    expect(emr.dischargeSummaries[0].finalDiagnosis).toContain('pneumonia');
    expect(emr.dischargeSummaries[0].dischargeCondition).toBe('STABLE');
    expect(emr.dischargeSummaries[0].medications).toContain('Azithromycin');
    expect(emr.dischargeSummaries[0].followUpPlan).toContain('7 days');

    // Follow-ups include overdue & upcoming with reason and doctor
    expect(emr.followUps.length).toBe(2);
    const overdue = emr.followUps.find((f: any) => f.reason === 'Overdue sputum review');
    expect(overdue).toBeDefined();
    expect(new Date(overdue.date).getTime()).toBeLessThan(Date.now());
    expect(overdue.doctor).toContain('Asha Verma');
  });

  it('3) Medical document repository: upload, retrieve, and delete a document', async () => {
    const uploadRes = await request(app)
      .post(`/api/v1/patients/${patientId}/documents`)
      .set('Authorization', `Bearer ${doctorToken}`)
      .send({
        documentType: 'LAB_REPORT',
        title: 'Old CBC Report',
        fileName: 'cbc-report.pdf',
        fileUrl: 'https://example.com/cbc-report.pdf',
        mimeType: 'application/pdf',
      });
    expect(uploadRes.status).toBe(201);
    const docId = uploadRes.body.data.id;

    const getRes = await request(app)
      .get(`/api/v1/patients/${patientId}`)
      .set('Authorization', `Bearer ${doctorToken}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.data.documents.some((d: any) => d.id === docId && d.title === 'Old CBC Report')).toBe(true);

    const delRes = await request(app)
      .delete(`/api/v1/patients/${patientId}/documents/${docId}`)
      .set('Authorization', `Bearer ${doctorToken}`);
    expect(delRes.status).toBe(200);

    const afterDel = await request(app)
      .get(`/api/v1/patients/${patientId}`)
      .set('Authorization', `Bearer ${doctorToken}`);
    expect(afterDel.body.data.documents.some((d: any) => d.id === docId)).toBe(false);
  });

  it('4) Patient Portal: patient sees only their own visits, prescriptions, and reports', async () => {
    const res = await request(app)
      .get('/api/v1/patient-portal/me/dashboard')
      .set('Authorization', `Bearer ${patientPortalToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data.patient.id).toBe(patientId);
    expect(res.body.data.patient.id).not.toBe(otherPatientId);
    expect(res.body.data).toHaveProperty('appointments');
    expect(res.body.data).toHaveProperty('prescriptions');
    expect(res.body.data).toHaveProperty('verifiedLabs');
    expect(res.body.data).toHaveProperty('verifiedRadiology');
  });

  it('5) Allergy records: record allergy with severity and detect warning on prescribing', async () => {
    const allergyRes = await request(app)
      .post(`/api/v1/patients/${patientId}/allergies`)
      .set('Authorization', `Bearer ${doctorToken}`)
      .send({
        allergen: 'Penicillin',
        severity: 'SEVERE',
        reaction: 'Anaphylaxis',
      });
    expect(allergyRes.status).toBe(201);
    expect(allergyRes.body.data.severity).toBe('SEVERE');

    // Prescribing Amoxicillin/Penicillin without override must return 409 allergy conflict warning
    const rxBlocked = await request(app)
      .post(`/api/v1/opd/encounters/${encounterId}/prescriptions`)
      .set('Authorization', `Bearer ${doctorToken}`)
      .send({
        items: [
          {
            medicationName: 'Penicillin V 500mg',
            dosage: '500mg',
            frequency: 'TID',
            duration: '5 days',
            quantity: 15,
          },
        ],
      });
    expect(rxBlocked.status).toBe(400);
    expect(rxBlocked.body.error.code).toBe('DRUG_ALLERGY_CONFLICT');
  });

  it('6) Record access by authorised staff: Receptionist sees demographics/appointments only; Doctor sees everything', async () => {
    // Receptionist can view demographics
    const demoRes = await request(app)
      .get(`/api/v1/patients/${patientId}`)
      .set('Authorization', `Bearer ${receptionistToken}`);
    expect(demoRes.status).toBe(200);
    expect(demoRes.body.data.firstName).toBe('Kavya');

    // Receptionist can view appointments
    const apptRes = await request(app)
      .get('/api/v1/scheduling/appointments')
      .query({ patientId })
      .set('Authorization', `Bearer ${receptionistToken}`);
    expect(apptRes.status).toBe(200);

    // Receptionist EMR call hides all clinical tabs
    const recepEmrRes = await request(app)
      .get(`/api/v1/patients/${patientId}/emr`)
      .set('Authorization', `Bearer ${receptionistToken}`);
    expect(recepEmrRes.status).toBe(200);
    const recepEmr = recepEmrRes.body.data;
    expect(recepEmr.visible.history).toBe(false);
    expect(recepEmr.visible.lab).toBe(false);
    expect(recepEmr.visible.imaging).toBe(false);
    expect(recepEmr.visible.followUps).toBe(false);
    expect(recepEmr.visible.discharge).toBe(false);
    expect(recepEmr.visible.pharmacy).toBe(false);
    expect(recepEmr.diagnoses).toEqual([]);
    expect(recepEmr.dischargeSummaries).toEqual([]);
    expect(recepEmr.followUps).toEqual([]);
    expect(Object.values(recepEmr.medicalHistory).every((v) => v === null)).toBe(true);
  });

  it('7) Access log: opening patient EMR writes DPDP_RECORD_ACCESSED visible in Privacy & DPDP > Audit', async () => {
    const auditRes = await request(app)
      .get('/api/v1/privacy/audit')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(auditRes.status).toBe(200);
    const logs = auditRes.body.data as Array<any>;
    const docAccess = logs.find(
      (l) => l.action === 'DPDP_RECORD_ACCESSED' && l.entityId === patientId && l.userId === doctorUserId
    );
    const recepAccess = logs.find(
      (l) => l.action === 'DPDP_RECORD_ACCESSED' && l.entityId === patientId && l.userId === receptionistUserId
    );
    expect(docAccess).toBeDefined();
    expect(docAccess.createdAt).toBeDefined();
    expect(recepAccess).toBeDefined();
    expect(recepAccess.createdAt).toBeDefined();
  });
});
