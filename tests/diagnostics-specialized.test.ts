import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { prisma } from '../packages/database/src/index';
import { authService } from '../apps/api/src/services/authService';

describe('Diagnostics & Specialized Departments Integration Suite', () => {
  let tokenA: string;
  let tokenB: string;

  let tenantAId: string;
  let hospitalAId: string;
  let branchAId: string;
  let deptAId: string;
  let userAId: string;
  let doctorAId: string;
  let patientAId: string;
  let encounterAId: string;

  let labSampleId: string;
  let labResultId: string;
  let radStudyId: string;
  let bloodComponentId: string;
  let bloodIssueId: string;

  beforeAll(async () => {
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 9000 + 1000)}`;
    const tenantA = await prisma.tenant.create({
      data: { name: `DiagSpec Tenant A ${suffix}`, code: `DSA-${suffix}` },
    });
    tenantAId = tenantA.id;

    const tenantB = await prisma.tenant.create({
      data: { name: `DiagSpec Tenant B ${suffix}`, code: `DSB-${suffix}` },
    });

    await prisma.tenantEntitlement.createMany({
      data: ['patients', 'opd', 'laboratory', 'radiology', 'bloodbank', 'cssd', 'billing'].map((moduleId) => ({
        tenantId: tenantAId,
        moduleId,
        enabled: true,
      })),
    });
    await prisma.tenantEntitlement.createMany({
      data: ['laboratory', 'radiology', 'bloodbank', 'cssd'].map((moduleId) => ({
        tenantId: tenantB.id,
        moduleId,
        enabled: true,
      })),
    });

    const hospA = await prisma.hospital.create({
      data: { tenantId: tenantAId, name: `DiagSpec Hospital ${suffix}` },
    });
    hospitalAId = hospA.id;

    const branchA = await prisma.branch.create({
      data: { hospitalId: hospitalAId, name: 'Main Branch', code: `DSBR-${suffix}` },
    });
    branchAId = branchA.id;

    const deptA = await prisma.department.create({
      data: { branchId: branchAId, name: 'Diagnostics', code: `DSDG-${suffix}` },
    });
    deptAId = deptA.id;

    const pwHash = await authService.hashPassword('Password123!');
    const userA = await prisma.user.create({
      data: {
        tenantId: tenantAId,
        email: `ds.admin.${suffix}@test.local`,
        passwordHash: pwHash,
        firstName: 'Diag',
        lastName: 'Lead',
      },
    });
    userAId = userA.id;

    const staffA = await prisma.staff.create({
      data: { userId: userAId, branchId: branchAId, departmentId: deptAId, designation: 'Chief Pathologist' },
    });
    const docA = await prisma.doctor.create({
      data: {
        userId: userAId,
        staffId: staffA.id,
        branchId: branchAId,
        departmentId: deptAId,
        specialization: 'Pathology',
      },
    });
    doctorAId = docA.id;

    const userB = await prisma.user.create({
      data: {
        tenantId: tenantB.id,
        email: `ds.other.${suffix}@test.local`,
        passwordHash: pwHash,
        firstName: 'Other',
        lastName: 'Lead',
      },
    });

    const patientA = await prisma.patient.create({
      data: {
        tenantId: tenantAId,
        hospitalId: hospitalAId,
        mrn: `MRN-DS-${suffix}`,
        firstName: 'Vikram',
        lastName: 'Rathore',
        dateOfBirth: new Date('1984-09-12'),
        gender: 'MALE',
        bloodGroup: 'O+',
        mobile: '9876544556',
      },
    });
    patientAId = patientA.id;

    const encA = await prisma.encounter.create({
      data: {
        tenantId: tenantAId,
        hospitalId: hospitalAId,
        branchId: branchAId,
        departmentId: deptAId,
        doctorId: doctorAId,
        patientId: patientAId,
        type: 'OPD',
        status: 'IN_PROGRESS',
      },
    });
    encounterAId = encA.id;

    const specimenType = await prisma.specimenType.create({
      data: { tenantId: tenantAId, name: `Serum-${suffix}`, code: `SRM-${suffix}` },
    });

    const invOrder = await prisma.investigationOrder.create({
      data: {
        tenantId: tenantAId,
        patientId: patientAId,
        encounterId: encounterAId,
        doctorId: doctorAId,
        departmentId: deptAId,
        status: 'ORDERED',
        items: {
          create: [
            { testName: 'Lipid Profile', category: 'LABORATORY', status: 'COLLECTED' },
            { testName: 'MRI Brain', category: 'RADIOLOGY', status: 'REPORTED' },
          ],
        },
      },
      include: { items: true },
    });

    const sample = await prisma.labSample.create({
      data: {
        tenantId: tenantAId,
        orderItemId: invOrder.items[0].id,
        patientId: patientAId,
        specimenTypeId: specimenType.id,
        sampleId: `SMP-DS-${suffix}`,
        collectedById: userAId,
        status: 'COLLECTED',
      },
    });
    labSampleId = sample.id;

    const labRes = await prisma.labResult.create({
      data: {
        sampleId: labSampleId,
        value: '210',
        unit: 'mg/dL',
        flag: 'HIGH',
        enteredById: userAId,
      },
    });
    labResultId = labRes.id;

    const radStudy = await prisma.radiologyStudy.create({
      data: {
        tenantId: tenantAId,
        orderItemId: invOrder.items[1].id,
        patientId: patientAId,
        studyNumber: `RAD-DS-${suffix}`,
        modality: 'MRI',
        status: 'VERIFIED',
      },
    });
    radStudyId = radStudy.id;

    await prisma.radiologyReport.create({
      data: {
        studyId: radStudyId,
        findings: 'Initial normal study',
        impression: 'No acute abnormality',
        reportedById: userAId,
      },
    });

    const donor = await prisma.donor.create({
      data: {
        tenantId: tenantAId,
        donorId: `DNR-DS-${suffix}`,
        firstName: 'Donor',
        lastName: `DS-${suffix}`,
        bloodGroup: 'O+',
        dateOfBirth: new Date('1994-01-01'),
        gender: 'MALE',
        mobile: '9876500112',
      },
    });
    const donation = await prisma.bloodDonation.create({
      data: {
        donorId: donor.id,
        bagId: `BAG-DS-${suffix}`,
        volume: 450,
        collectedById: userAId,
      },
    });
    const comp = await prisma.bloodComponent.create({
      data: {
        donationId: donation.id,
        componentType: 'PRBC',
        bloodGroup: 'O+',
        unitId: `UNIT-DS-${suffix}`,
        expiryDate: new Date(Date.now() + 30 * 86400000),
        status: 'AVAILABLE',
      },
    });
    bloodComponentId = comp.id;

    tokenA = authService.generateAccessToken({
      userId: userAId,
      tenantId: tenantAId,
      hospitalId: hospitalAId,
      branchId: branchAId,
      email: userA.email,
      roles: ['Hospital Admin'],
      permissions: ['*'],
    });

    tokenB = authService.generateAccessToken({
      userId: userB.id,
      tenantId: tenantB.id,
      email: userB.email,
      roles: ['Hospital Admin'],
      permissions: ['*'],
    });
  });

  it('Workstream A & B: handles Lab QC, result amendment, sample rejection, Radiology amendment & stats', async () => {
    const qcRes = await request(app)
      .post('/api/v1/laboratory/qc-records')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ testName: 'Lipid Profile', controlLevel: 'NORMAL', measuredValue: '195', status: 'PASS' });
    expect(qcRes.status).toBe(201);

    const amendLab = await request(app)
      .patch(`/api/v1/laboratory/samples/${labSampleId}/results/${labResultId}/amend`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ value: '198', flag: 'NORMAL', reason: 'Repeat dilution verified' });
    expect(amendLab.status).toBe(200);
    expect(amendLab.body.data.value).toBe('198');

    const rejRes = await request(app)
      .post(`/api/v1/laboratory/samples/${labSampleId}/reject`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ reason: 'Hemolyzed specimen; recollect required' });
    expect(rejRes.status).toBe(200);
    expect(rejRes.body.data.status).toBe('REJECTED');

    const amendRad = await request(app)
      .post(`/api/v1/radiology/studies/${radStudyId}/report/amend`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        findings: 'Mild chronic microvascular ischemic changes',
        impression: 'Chronic small vessel disease',
        reason: 'Addendum after peer review',
      });
    expect(amendRad.status).toBe(200);
    expect(amendRad.body.data.impression).toContain('small vessel');

    const radStats = await request(app)
      .get('/api/v1/radiology/stats')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(radStats.status).toBe(200);
    expect(radStats.body.data.verified).toBeGreaterThanOrEqual(1);
  });

  it('Workstream C: enforces blood component quarantine and records transfusion reactions', async () => {
    const qRes = await request(app)
      .patch(`/api/v1/bloodbank/components/${bloodComponentId}/status`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ status: 'QUARANTINED', reason: 'Pending NAT confirmation' });
    expect(qRes.status).toBe(200);

    // Quarantined component cannot be issued
    const issueBlocked = await request(app)
      .post('/api/v1/bloodbank/issues')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ componentId: bloodComponentId, patientId: patientAId });
    expect(issueBlocked.status).toBe(400);

    // Release back to AVAILABLE, issue, and document reaction
    await request(app)
      .patch(`/api/v1/bloodbank/components/${bloodComponentId}/status`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ status: 'AVAILABLE', reason: 'NAT negative confirmed' });

    const issueOk = await request(app)
      .post('/api/v1/bloodbank/issues')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ componentId: bloodComponentId, patientId: patientAId, encounterId: encounterAId });
    expect(issueOk.status).toBe(201);
    bloodIssueId = issueOk.body.data.id;

    const reactRes = await request(app)
      .patch(`/api/v1/bloodbank/issues/${bloodIssueId}/transfusion`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ transfusionStatus: 'REACTION', reactionNotes: 'Mild urticaria observed at 15 min' });
    expect(reactRes.status).toBe(200);
    expect(reactRes.body.data.transfusionStatus).toBe('REACTION');
  });

  it('Workstream D: blocks tray issue from FAILED sterilization cycle, allows PASSED cycle, and prevents duplicate issue', async () => {
    const trayCode = `OT-TRAY-${Date.now().toString().slice(-4)}`;
    const trayRes = await request(app)
      .post('/api/v1/cssd/trays')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ code: trayCode, name: 'Major Laparotomy Set', instruments: ['Scalpel', 'Forceps'] });
    expect(trayRes.status).toBe(201);

    const cFail = await request(app)
      .post('/api/v1/cssd/cycles')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ machineId: 'AUTOCLAVE-1', method: 'AUTOCLAVE', loads: [trayCode] });
    expect(cFail.status).toBe(201);
    await request(app)
      .post(`/api/v1/cssd/cycles/${cFail.body.data.id}/complete`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ result: 'PASSED', chemicalIndicatorPassed: false, biologicalIndicatorPassed: true });

    const issueFailBlocked = await request(app)
      .post(`/api/v1/cssd/cycles/${cFail.body.data.id}/issue-tray`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ trayCode, departmentId: deptAId });
    expect(issueFailBlocked.status).toBe(400);
    expect(issueFailBlocked.body.error.code).toBe('STERILIZATION_NOT_CERTIFIED');

    const cPass = await request(app)
      .post('/api/v1/cssd/cycles')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ machineId: 'AUTOCLAVE-1', method: 'AUTOCLAVE', loads: [trayCode] });
    expect(cPass.status).toBe(201);
    await request(app)
      .post(`/api/v1/cssd/cycles/${cPass.body.data.id}/complete`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ result: 'PASSED', chemicalIndicatorPassed: true, biologicalIndicatorPassed: true });

    const issueOk = await request(app)
      .post(`/api/v1/cssd/cycles/${cPass.body.data.id}/issue-tray`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ trayCode, departmentId: deptAId });
    expect(issueOk.status).toBe(200);
    expect(issueOk.body.data.status).toBe('ISSUED');

    // Duplicate issue blocked with 409
    const dupIssue = await request(app)
      .post(`/api/v1/cssd/cycles/${cPass.body.data.id}/issue-tray`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ trayCode, departmentId: deptAId });
    expect(dupIssue.status).toBe(409);

    const retRes = await request(app)
      .post(`/api/v1/cssd/trays/${trayCode}/return`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(retRes.status).toBe(200);
    expect(retRes.body.data.status).toBe('RETURNED');
  });

  it('Workstream E, F, I & N: completes Dialysis & Physiotherapy workflows with billing and enforces tenant isolation', async () => {
    const diaCreate = await request(app)
      .post('/api/v1/dialysis/sessions')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        patientId: patientAId,
        encounterId: encounterAId,
        machineCode: 'HD-M01',
        dialysisType: 'HEMODIALYSIS',
        prescribedDurationMin: 240,
      });
    expect(diaCreate.status).toBe(201);
    const diaId = diaCreate.body.data.id;

    await request(app).post(`/api/v1/dialysis/sessions/${diaId}/start`).set('Authorization', `Bearer ${tokenA}`).send({});
    const diaDone = await request(app)
      .post(`/api/v1/dialysis/sessions/${diaId}/complete`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ ultrafiltrationMl: 1800, sessionFee: 2500, billable: true });
    expect(diaDone.status).toBe(200);
    expect(diaDone.body.data.status).toBe('COMPLETED');
    expect(diaDone.body.data.billingResult?.isBilled).toBe(true);

    const phyPlan = await request(app)
      .post('/api/v1/physiotherapy/plans')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        patientId: patientAId,
        encounterId: encounterAId,
        diagnosis: 'Post-ACL reconstruction rehab',
        goals: 'Restore 120 deg knee flexion',
        plannedSessions: 8,
      });
    expect(phyPlan.status).toBe(201);
    const planId = phyPlan.body.data.id;

    const phySess = await request(app)
      .post(`/api/v1/physiotherapy/plans/${planId}/sessions`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ interventions: 'Quadriceps strengthening & ROM exercises', functionalScore: 75, billable: true });
    expect(phySess.status).toBe(201);
    expect(phySess.body.data.sessions.length).toBe(1);

    const phyDisch = await request(app)
      .post(`/api/v1/physiotherapy/plans/${planId}/discharge`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ dischargeSummary: 'Target ROM achieved' });
    expect(phyDisch.status).toBe(200);
    expect(phyDisch.body.data.status).toBe('DISCHARGED');

    // Cross-tenant isolation: Tenant B cannot access Tenant A's lab sample
    const isoLab = await request(app)
      .post(`/api/v1/laboratory/samples/${labSampleId}/reject`)
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ reason: 'Cross-tenant attempt' });
    expect(isoLab.status).toBe(404);
  });
});
