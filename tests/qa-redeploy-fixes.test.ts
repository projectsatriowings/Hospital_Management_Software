import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { prisma } from '../packages/database/src/index';
import { authService } from '../apps/api/src/services/authService';

describe('QA Redeploy Regression Fixes (P0-1 to P0-5)', () => {
  let tenantId: string;
  let tenantCode: string;
  let hospitalId: string;
  let branchId: string;
  let departmentId: string;
  let doctorId: string;
  let patientId: string;
  let patientMrn: string;
  let doctorToken: string;
  let nurseToken: string;
  let adminToken: string;
  let adminUserId: string;
  let radToken: string;

  beforeAll(async () => {
    const ts = Date.now();
    tenantCode = `QAREG-${ts}`;
    const tenant = await prisma.tenant.create({
      data: { name: `QA Regression ${ts}`, code: tenantCode, isActive: true, status: 'ACTIVE' },
    });
    tenantId = tenant.id;

    for (const mod of ['foundation', 'patients', 'scheduling', 'opd', 'ipd', 'radiology', 'laboratory', 'patient_portal']) {
      await prisma.tenantEntitlement.create({ data: { tenantId, moduleId: mod, enabled: true } });
    }

    const hospital = await prisma.hospital.create({ data: { tenantId, name: `QA Reg Hosp ${ts}` } });
    hospitalId = hospital.id;
    const branch = await prisma.branch.create({ data: { hospitalId, name: 'Main', code: `M-${ts}` } });
    branchId = branch.id;
    const dept = await prisma.department.create({ data: { branchId, name: 'General Medicine', code: `GM-${ts}` } });
    departmentId = dept.id;

    const pwHash = await authService.hashPassword('Test@12345');

    const createStaff = async (email: string, firstName: string, roleName: string, permissions: string[]) => {
      const user = await prisma.user.create({
        data: { tenantId, email, passwordHash: pwHash, firstName, lastName: 'QA', isActive: true },
      });
      return {
        user,
        token: authService.generateAccessToken({
          userId: user.id,
          tenantId,
          email: user.email,
          roles: [roleName],
          permissions,
        }),
      };
    };

    const docUser = await createStaff(`doc-${ts}@qareg.test`, 'Doctor', 'Doctor', [
      'opd.consultation.create',
      'opd.consultation.read',
      'opd.consultation.update',
      'opd.vitals.create',
      'patients.read',
      'ipd.admissions.read',
      'ipd.admissions.edit',
      'ipd.rounds.create',
    ]);
    doctorToken = docUser.token;

    const doc = await prisma.doctor.create({
      data: {
        userId: docUser.user.id,
        branchId,
        departmentId,
        specialization: 'General Medicine',
      },
    });
    doctorId = doc.id;

    const nurse = await createStaff(`nurse-${ts}@qareg.test`, 'Nurse', 'Nurse', [
      'opd.consultation.read',
      'opd.vitals.create',
      'patients.read',
    ]);
    nurseToken = nurse.token;

    const admin = await createStaff(`admin-${ts}@qareg.test`, 'Admin', 'Hospital Admin', [
      'ipd.admissions.read',
      'ipd.admissions.create',
      'ipd.admissions.edit',
      'ipd.beds.read',
      'ipd.beds.manage',
    ]);
    adminToken = admin.token;
    adminUserId = admin.user.id;

    const rad = await createStaff(`rad-${ts}@qareg.test`, 'Radiographer', 'Radiographer', [
      'radiology.worklist.read',
      'radiology.studies.perform',
      'radiology.report.create',
      'radiology.report.verify',
      'radiology.orders.create',
    ]);
    radToken = rad.token;

    patientMrn = `MRN-REG-${ts}`;
    const patient = await prisma.patient.create({
      data: {
        tenantId,
        hospitalId,
        mrn: patientMrn,
        firstName: 'Aarav',
        lastName: 'Sharma',
        mobile: '9876543210',
        dateOfBirth: new Date('1992-05-14T00:00:00.000Z'),
        gender: 'MALE',
        status: 'ACTIVE',
      },
    });
    patientId = patient.id;
  });

  afterAll(async () => {
    if (!tenantId) return;
    await prisma.bedAllocation.deleteMany({ where: { admission: { tenantId } } }).catch(() => {});
    await prisma.dischargeApproval.deleteMany({ where: { summary: { admission: { tenantId } } } }).catch(() => {});
    await prisma.dischargeSummary.deleteMany({ where: { admission: { tenantId } } }).catch(() => {});
    await prisma.admission.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.bed.deleteMany({ where: { ward: { tenantId } } }).catch(() => {});
    await prisma.ward.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.radiologyReport.deleteMany({ where: { study: { tenantId } } }).catch(() => {});
    await prisma.radiologyStudy.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.investigationOrderItem.deleteMany({ where: { order: { tenantId } } }).catch(() => {});
    await prisma.investigationOrder.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.clinicalHistory.deleteMany({ where: { encounter: { tenantId } } }).catch(() => {});
    await prisma.clinicalExamination.deleteMany({ where: { encounter: { tenantId } } }).catch(() => {});
    await prisma.encounterNote.deleteMany({ where: { encounter: { tenantId } } }).catch(() => {});
    await prisma.vitalRecord.deleteMany({ where: { encounter: { tenantId } } }).catch(() => {});
    await prisma.encounter.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.doctor.deleteMany({ where: { user: { tenantId } } }).catch(() => {});
    await prisma.department.deleteMany({ where: { branch: { hospital: { tenantId } } } }).catch(() => {});
    await prisma.branch.deleteMany({ where: { hospital: { tenantId } } }).catch(() => {});
    await prisma.hospital.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.systemSetting.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.tenantEntitlement.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.patient.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.auditLog.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.user.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {});
  });

  it('P0-1 & P0-2: Nurse saves OPD vitals and Doctor saves all SOAP fields without data loss', async () => {
    const startRes = await request(app)
      .post('/api/v1/opd/encounters')
      .set('Authorization', `Bearer ${nurseToken}`)
      .send({ patientId, doctorId, branchId, departmentId, type: 'OPD' });

    expect(startRes.status).toBe(201);
    const encounterId = startRes.body.data.id;

    // Nurse records vitals (no opd.consultation.create permission)
    const vitalsRes = await request(app)
      .post(`/api/v1/opd/encounters/${encounterId}/vitals`)
      .set('Authorization', `Bearer ${nurseToken}`)
      .send({
        bpSystolic: 122,
        bpDiastolic: 78,
        pulse: 76,
        temperature: 37.2,
        spo2: 99,
        height: 170,
        weight: 68,
      });

    expect(vitalsRes.status).toBe(201);
    expect(vitalsRes.body.data.bmi).toBe(23.5);

    // Doctor records all SOAP fields
    const soapPayload = {
      chiefComplaint: 'Persistent dry cough for 4 days',
      historyOfPresent: 'Started after travel; worse at night',
      pastMedical: 'Mild childhood asthma',
      pastSurgical: 'Appendectomy 2015',
      examinationFindings: 'Bilateral air entry equal, no wheeze',
      assessmentPlan: 'Acute bronchitis; symptomatic care and hydration',
    };

    const soapRes = await request(app)
      .post(`/api/v1/opd/encounters/${encounterId}/soap`)
      .set('Authorization', `Bearer ${doctorToken}`)
      .send(soapPayload);

    expect(soapRes.status).toBe(200);

    // Reload encounter and verify both Nurse vitals and Doctor SOAP fields persist
    const reloadRes = await request(app)
      .get(`/api/v1/opd/encounters/${encounterId}`)
      .set('Authorization', `Bearer ${doctorToken}`);

    expect(reloadRes.status).toBe(200);
    expect(reloadRes.body.data.vitals[0].bpSystolic).toBe(122);
    expect(reloadRes.body.data.vitals[0].temperature).toBe(37.2);
    expect(reloadRes.body.data.clinicalHistory.chiefComplaint).toBe(soapPayload.chiefComplaint);
    expect(reloadRes.body.data.clinicalHistory.historyOfPresent).toBe(soapPayload.historyOfPresent);
    expect(reloadRes.body.data.clinicalHistory.pastMedical).toBe(soapPayload.pastMedical);
    expect(reloadRes.body.data.clinicalHistory.pastSurgical).toBe(soapPayload.pastSurgical);
    expect(reloadRes.body.data.examinations[0].findings).toBe(soapPayload.examinationFindings);
  });

  it('P0-3: Radiology report returns nested report and appears in worklist', async () => {
    const enc = await prisma.encounter.create({
      data: {
        tenantId,
        hospitalId,
        patientId,
        doctorId,
        branchId,
        departmentId,
        type: 'OPD',
        status: 'IN_PROGRESS',
      },
    });
    const order = await prisma.investigationOrder.create({
      data: {
        tenantId,
        encounter: { connect: { id: enc.id } },
        patient: { connect: { id: patientId } },
        doctor: { connect: { id: doctorId } },
        departmentId,
        status: 'ORDERED',
        items: {
          create: {
            testName: 'Chest X-Ray PA',
            category: 'RADIOLOGY',
            status: 'ORDERED',
          },
        },
      },
      include: { items: true },
    });

    const study = await prisma.radiologyStudy.create({
      data: {
        tenantId,
        patientId,
        orderItemId: order.items[0].id,
        studyNumber: `RAD-${Date.now()}`,
        modality: 'XRAY',
        bodyPart: 'CHEST',
        status: 'IN_PROGRESS',
      },
    });

    const repRes = await request(app)
      .post(`/api/v1/radiology/studies/${study.id}/report`)
      .set('Authorization', `Bearer ${radToken}`)
      .send({
        indication: 'Rule out lower respiratory infection',
        technique: 'PA Chest Radiograph',
        findings: 'Clear lung fields bilaterally. Normal cardiomediastinal silhouette.',
        impression: 'Normal chest radiograph.',
        noImageAttestation: true,
      });

    expect(repRes.status).toBe(200);
    expect(repRes.body.data.report.findings).toBe('Clear lung fields bilaterally. Normal cardiomediastinal silhouette.');
    expect(repRes.body.data.report.impression).toBe('Normal chest radiograph.');

    const wlRes = await request(app)
      .get('/api/v1/radiology/worklist')
      .set('Authorization', `Bearer ${radToken}`);

    expect(wlRes.status).toBe(200);
    const found = wlRes.body.data.find((s: any) => s.id === study.id);
    expect(found?.report?.findings).toBe('Clear lung fields bilaterally. Normal cardiomediastinal silhouette.');
  });

  it('P0-4: Patient Portal hospital-info never guesses tenant and Activate MRN works case-insensitively with DD/MM/YYYY', async () => {
    const noCodeRes = await request(app).get('/api/v1/patient-portal/public/hospital-info');
    expect(noCodeRes.status).toBe(400);

    const withCodeRes = await request(app).get(`/api/v1/patient-portal/public/hospital-info?tenantCode=${tenantCode}`);
    expect(withCodeRes.status).toBe(200);
    expect(withCodeRes.body.data.tenantCode).toBe(tenantCode);

    const activateRes = await request(app)
      .post('/api/v1/patient-portal/auth/activate')
      .send({
        tenantCode: tenantCode.toLowerCase(),
        mrn: patientMrn,
        mobile: '9876543210',
        dateOfBirth: '14/05/1992',
        password: 'PortalUser@123',
      });

    expect(activateRes.status).toBe(201);
    expect(activateRes.body.data.token).toBeTruthy();
  });

  it('P0-5: Discharge Summary created via /ipd route submits, approves, generates PDF, and finalizes discharge', async () => {
    const ward = await prisma.ward.create({
      data: { tenantId, branchId, name: 'QA Ward', code: `QW-${Date.now()}`, wardType: 'GENERAL', capacity: 10 },
    });
    const bed = await prisma.bed.create({
      data: { wardId: ward.id, bedNumber: `B-${Date.now()}`, bedType: 'GENERAL', status: 'OCCUPIED' },
    });
    const ipdEnc = await prisma.encounter.create({
      data: {
        tenantId,
        hospitalId,
        patientId,
        doctorId,
        branchId,
        departmentId,
        type: 'IPD',
        status: 'IN_PROGRESS',
      },
    });
    const admission = await prisma.admission.create({
      data: {
        tenantId,
        hospitalId,
        branchId,
        encounterId: ipdEnc.id,
        patientId,
        departmentId,
        attendingDocId: doctorId,
        admittingDocId: doctorId,
        admissionNumber: `ADM-REG-${Date.now()}`,
        admissionType: 'ELECTIVE',
        admissionSource: 'OPD',
        reason: 'Observation',
        status: 'ADMITTED',
      },
    });
    await prisma.bedAllocation.create({
      data: {
        admission: { connect: { id: admission.id } },
        bed: { connect: { id: bed.id } },
        allocatedBy: { connect: { id: adminUserId } },
        status: 'ACTIVE',
      },
    });

    // Verify NOT_STARTED is counted and bucket sum equals counts.all
    const listBeforeRes = await request(app)
      .get('/api/v1/discharge-summaries')
      .set('Authorization', `Bearer ${doctorToken}`);
    expect(listBeforeRes.status).toBe(200);
    const c = listBeforeRes.body.data.counts;
    expect(c.not_started).toBeGreaterThanOrEqual(1);
    expect(c.not_started + c.ready + c.draft + c.pending_approval + c.completed).toBe(c.all);

    // Reject pre-admission discharge datetime
    const preAdmRes = await request(app)
      .post('/api/v1/discharge-summaries')
      .set('Authorization', `Bearer ${doctorToken}`)
      .send({
        admissionId: admission.id,
        dischargeDate: new Date(Date.now() - 48 * 3600_000).toISOString(),
        finalDiagnosis: 'Viral fever',
        hospitalCourse: 'Observation',
        dischargeCondition: 'STABLE',
      });
    expect(preAdmRes.status).toBe(400);
    expect(preAdmRes.body.error?.code).toBe('DISCHARGE_BEFORE_ADMISSION');

    // Reject empty required summary fields
    const emptySummaryRes = await request(app)
      .post('/api/v1/discharge-summaries')
      .set('Authorization', `Bearer ${doctorToken}`)
      .send({
        admissionId: admission.id,
        dischargeDate: new Date().toISOString(),
        finalDiagnosis: '   ',
        hospitalCourse: '',
        dischargeCondition: 'STABLE',
      });
    expect(emptySummaryRes.status).toBe(400);
    expect(emptySummaryRes.body.error?.code).toBe('MISSING_REQUIRED_FIELDS');

    // Legacy/IPD route creation (previously omitted tenantId)
    const ipdDraftRes = await request(app)
      .post(`/api/v1/ipd/admissions/${admission.id}/discharge-summary`)
      .set('Authorization', `Bearer ${doctorToken}`)
      .send({
        finalDiagnosis: 'Viral fever resolved',
        hospitalCourse: 'Afebrile for 48 hours on supportive therapy',
        dischargeCondition: 'STABLE',
      });

    expect(ipdDraftRes.status).toBe(201);
    const summaryId = ipdDraftRes.body.data.id;

    const submitRes = await request(app)
      .post(`/api/v1/discharge-summaries/${summaryId}/submit`)
      .set('Authorization', `Bearer ${doctorToken}`)
      .send({ comments: 'Ready for approval' });
    expect(submitRes.status).toBe(200);
    expect(submitRes.body.data.status).toBe('PENDING_APPROVAL');

    const approveRes = await request(app)
      .post(`/api/v1/discharge-summaries/${summaryId}/approve`)
      .set('Authorization', `Bearer ${doctorToken}`)
      .send({ doctorSignature: 'Dr. QA' });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.data.status).toBe('COMPLETED');

    const pdfRes = await request(app)
      .get(`/api/v1/discharge-summaries/${summaryId}/pdf`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers['content-type']).toContain('application/pdf');

    const finRes = await request(app)
      .post(`/api/v1/discharge-summaries/${summaryId}/finalize-discharge`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(finRes.status).toBe(200);

    // Repeat finalize-discharge call must be idempotent
    const finRepeatRes = await request(app)
      .post(`/api/v1/discharge-summaries/${summaryId}/finalize-discharge`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(finRepeatRes.status).toBe(200);
    expect(finRepeatRes.body.alreadyDischarged).toBe(true);

    const updatedAdm = await prisma.admission.findUnique({ where: { id: admission.id } });
    const updatedBed = await prisma.bed.findUnique({ where: { id: bed.id } });
    expect(updatedAdm?.status).toBe('DISCHARGED');
    expect(updatedBed?.status).toBe('CLEANING');
  });
});
