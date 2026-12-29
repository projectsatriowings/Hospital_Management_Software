import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { prisma } from '../packages/database/src/index';
import { authService } from '../apps/api/src/services/authService';
import { entitlementService } from '../apps/api/src/services/entitlementService';
import { HOSPITAL_ADMIN_PERMISSIONS } from '../apps/api/src/utils/hospitalPermissions';
import { getClinicalQualityAnalytics } from '../apps/api/src/services/analyticsService';
import { chargeCaptureService } from '../apps/api/src/services/chargeCaptureService';

describe('Final Handover P0 & P1 Regression Fixes', () => {
  let tenantId: string;
  let tenantCode: string;
  let hospitalId: string;
  let branchId: string;
  let deptId: string;
  let doctorId: string;
  let userId: string;
  let patientId: string;
  let patientMrn: string;
  let wardId: string;
  let bedId: string;
  let otId: string;
  let adminToken: string;

  beforeAll(async () => {
    const ts = Date.now();
    tenantCode = `FHF-${ts}`;
    const tenant = await prisma.tenant.create({
      data: { name: `Final Handover ${ts}`, code: tenantCode, isActive: true, status: 'ACTIVE' },
    });
    tenantId = tenant.id;

    await prisma.tenantEntitlement.createMany({
      data: [
        'foundation',
        'patients',
        'scheduling',
        'opd',
        'ipd',
        'emergency',
        'ot',
        'laboratory',
        'radiology',
        'pharmacy',
        'billing',
        'insurance',
        'analytics',
        'finance',
        'patient_portal',
      ].map((mod) => ({ tenantId, moduleId: mod, enabled: true })),
    });
    entitlementService.invalidateCache(tenantId);

    const hosp = await prisma.hospital.create({
      data: { tenantId, name: `Final Handover Hosp ${ts}`, isActive: true },
    });
    hospitalId = hosp.id;
    const branch = await prisma.branch.create({
      data: { hospitalId, name: 'Main Branch', code: `FHFB-${ts}`, isActive: true },
    });
    branchId = branch.id;
    const dept = await prisma.department.create({
      data: { branchId, name: 'General Surgery', code: `FHFD-${ts}`, isActive: true },
    });
    deptId = dept.id;

    const pwHash = await authService.hashPassword('Test@12345');
    const user = await prisma.user.create({
      data: {
        tenantId,
        email: `admin-${ts}@fhf.test`,
        passwordHash: pwHash,
        firstName: 'Admin',
        lastName: 'User',
        isActive: true,
      },
    });
    userId = user.id;
    adminToken = authService.generateAccessToken({
      userId: user.id,
      tenantId,
      email: user.email,
      roles: ['Hospital Admin'],
      permissions: ['*'],
      hospitalId,
      branchId,
    });

    const doc = await prisma.doctor.create({
      data: { userId: user.id, branchId, departmentId: deptId, specialization: 'General Surgery', isActive: true },
    });
    doctorId = doc.id;

    await prisma.doctorSchedule.create({
      data: {
        tenantId,
        doctorId,
        branchId,
        dayOfWeek: 1,
        startTime: '08:00',
        endTime: '20:00',
        slotDuration: 30,
        isActive: true,
      },
    });

    const pat = await prisma.patient.create({
      data: {
        tenantId,
        hospitalId,
        mrn: `MRN-FHF-${ts}`,
        firstName: 'Arjun',
        lastName: 'Menon',
        mobile: '9876501234',
        // IST 1990-05-15T00:00:00+05:30 stored as 1990-05-14T18:30:00.000Z
        dateOfBirth: new Date('1990-05-14T18:30:00.000Z'),
        gender: 'MALE',
        status: 'ACTIVE',
      },
    });
    patientId = pat.id;
    patientMrn = pat.mrn;

    const ward = await prisma.ward.create({
      data: { tenantId, branchId, name: 'Surgical Ward', code: `WARD-${Date.now()}`, wardType: 'GENERAL', capacity: 10 },
    });
    wardId = ward.id;
    const bed = await prisma.bed.create({
      data: { wardId, bedNumber: 'S-101', bedType: 'STANDARD', status: 'AVAILABLE' },
    });
    bedId = bed.id;

    const ot = await prisma.operatingTheatre.create({
      data: { tenantId, branchId, name: 'OT-1', code: `OT1-${Date.now()}`, type: 'MAJOR', status: 'AVAILABLE' },
    });
    otId = ot.id;
  });

  afterAll(async () => {
    if (!tenantId) return;
    await prisma.systemSetting.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.auditLog.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.surgicalTeam.deleteMany({ where: { schedule: { request: { tenantId } } } }).catch(() => {});
    await prisma.surgerySchedule.deleteMany({ where: { request: { tenantId } } }).catch(() => {});
    await prisma.surgeryRequest.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.medicationAdministration.deleteMany({ where: { order: { admission: { tenantId } } } }).catch(() => {});
    await prisma.medicationOrder.deleteMany({ where: { admission: { tenantId } } }).catch(() => {});
    await prisma.bedAllocation.deleteMany({ where: { admission: { tenantId } } }).catch(() => {});
    await prisma.admission.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.bed.deleteMany({ where: { wardId } }).catch(() => {});
    await prisma.ward.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.operatingTheatre.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.claimSettlement.deleteMany({ where: { claim: { tenantId } } }).catch(() => {});
    await prisma.claim.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.insuranceProvider.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.billItem.deleteMany({ where: { bill: { tenantId } } }).catch(() => {});
    await prisma.bill.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.chargeMaster.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.queue.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.appointment.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.encounterNote.deleteMany({ where: { encounter: { tenantId } } }).catch(() => {});
    await prisma.encounter.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.doctorSchedule.deleteMany({ where: { doctorId } }).catch(() => {});
    await prisma.doctor.deleteMany({ where: { user: { tenantId } } }).catch(() => {});
    await prisma.department.deleteMany({ where: { branch: { hospital: { tenantId } } } }).catch(() => {});
    await prisma.branch.deleteMany({ where: { hospital: { tenantId } } }).catch(() => {});
    await prisma.hospital.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.patient.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.tenantEntitlement.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.user.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {});
  });

  it('P0-1 & P0-2: IPD admission create + list succeed (200) and MAR administers DELAYED/PRN and returns 409 when completed', async () => {
    const createAdmRes = await request(app)
      .post('/api/v1/ipd/admissions')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        patientId,
        bedId,
        admissionType: 'PLANNED',
        admissionSource: 'DIRECT',
        reason: 'Cholecystectomy',
      });
    expect(createAdmRes.status).toBe(201);
    const admissionId = createAdmRes.body.data.id;
    expect(Array.isArray(createAdmRes.body.data.bedAllocations)).toBe(true);
    expect(createAdmRes.body.data.bedAllocations.length).toBe(1);

    const listRes = await request(app)
      .get('/api/v1/ipd/admissions?status=ACTIVE')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.some((a: any) => a.id === admissionId)).toBe(true);

    const boardRes = await request(app)
      .get('/api/v1/ipd/bed-board')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(boardRes.status).toBe(200);
    expect(boardRes.body.data.activeAdmissionsCount).toBeGreaterThanOrEqual(1);

    // Create a STAT (1 dose) medication order and mark slot DELAYED to test DELAYED fallback + 409 completion
    const medRes = await request(app)
      .post(`/api/v1/ipd/admissions/${admissionId}/medication-orders`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        medicationName: 'Inj Paracetamol',
        dose: '1 g',
        route: 'IV',
        frequency: 'STAT',
      });
    expect(medRes.status).toBe(201);
    const order = medRes.body.data;
    const slotId = order.administrations[0].id;
    await prisma.medicationAdministration.update({
      where: { id: slotId },
      data: { status: 'DELAYED' },
    });

    const giveRes = await request(app)
      .post(`/api/v1/ipd/mar/${order.id}/administer`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        status: 'GIVEN',
        patientVerificationChecked: true,
        medicationVerificationChecked: true,
        doseVerificationChecked: true,
        routeVerificationChecked: true,
        timeVerificationChecked: true,
        // The pharmacy has not dispensed this STAT dose, so it is given as an authorised emergency
        emergencyOverrideReason: 'STAT dose from ward stock',
        emergencyAuthorizedByDoctorId: doctorId,
      });
    expect(giveRes.status, JSON.stringify(giveRes.body)).toBe(201);
    expect(giveRes.body.data.status).toBe('GIVEN');

    // Second call for exhausted non-PRN order returns 409 ALREADY_ADMINISTERED (not 404 task not found)
    const dupRes = await request(app)
      .post(`/api/v1/ipd/mar/${order.id}/administer`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        status: 'GIVEN',
        patientVerificationChecked: true,
        medicationVerificationChecked: true,
        doseVerificationChecked: true,
        routeVerificationChecked: true,
        timeVerificationChecked: true,
      });
    expect(dupRes.status).toBe(409);
    expect(dupRes.body.error?.code).toBe('ALREADY_ADMINISTERED');

    // Clinical Quality Analytics queries actualTime (not nonexistent administeredAt)
    const cq = await getClinicalQualityAnalytics(prisma, tenantId, {});
    expect(cq.medicationAdministrations).toBeGreaterThanOrEqual(1);
  });

  it('P0-3: Insurance GET /claims?status=SETTLED reconciles PARTIALLY_SETTLED claims whose balance is 0 with KPI summary', async () => {
    const provRes = await request(app)
      .post('/api/v1/insurance/providers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Care Health', code: `CARE-${Date.now()}` });
    expect(provRes.status).toBe(201);

    const billRes = await request(app)
      .post('/api/v1/billing/bills')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        patientId,
        billType: 'OPD',
        items: [{ serviceName: 'Panel Test', quantity: 1, unitPrice: 1000 }],
      });
    expect(billRes.status).toBe(201);
    const billId = billRes.body.data.id;

    await request(app)
      .post(`/api/v1/billing/bills/${billId}/finalize`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});

    // Partially pay 400 first so bill remaining is 600
    await prisma.bill.update({
      where: { id: billId },
      data: { paidAmount: 1000, outstandingAmount: 0, patientPayable: 0, status: 'PAID' },
    });
    const claim = await prisma.claim.create({
      data: {
        tenantId,
        billId,
        providerId: provRes.body.data.id,
        claimNumber: `CLM-FHF-${Date.now()}`,
        claimedAmount: 1000,
        approvedAmount: 1000,
        status: 'PARTIALLY_SETTLED',
      },
    });
    await prisma.claimSettlement.create({
      data: { claimId: claim.id, amount: 600, recordedById: userId, transactionRef: 'SETTLE-FHF' },
    });

    const settledList = await request(app)
      .get('/api/v1/insurance/claims?status=SETTLED')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(settledList.status).toBe(200);
    expect(settledList.body.data.some((c: any) => c.id === claim.id && c.effectiveStatus === 'SETTLED')).toBe(true);
    expect(settledList.body.summary.settledCount).toBeGreaterThanOrEqual(1);
    expect(settledList.body.summary.readyToSettleCount).toBe(0);
  });

  it('P0-5: Billing invoice PDF returns attachment Content-Disposition when ?download=1', async () => {
    const billRes = await request(app)
      .post('/api/v1/billing/bills')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        patientId,
        billType: 'OPD',
        items: [{ serviceName: 'PDF Test Item', quantity: 1, unitPrice: 250 }],
      });
    const billId = billRes.body.data.id;

    const dlRes = await request(app)
      .get(`/api/v1/billing/bills/${billId}/invoice-pdf?download=1`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers['content-type']).toContain('application/pdf');
    expect(dlRes.headers['content-disposition']).toMatch(/^attachment; filename="Invoice-/);
  });

  it('P0-6: Hospital Admin has OT schedule permissions, GET /ot/doctors works, and POST /ot/schedules persists anaesthesiaType', async () => {
    expect(HOSPITAL_ADMIN_PERMISSIONS).toContain('ot.schedules.create');
    expect(HOSPITAL_ADMIN_PERMISSIONS).toContain('ot.schedules.update');
    expect(HOSPITAL_ADMIN_PERMISSIONS).toContain('ot.requests.create');

    const docsRes = await request(app)
      .get('/api/v1/ot/doctors')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(docsRes.status).toBe(200);
    expect(docsRes.body.data.some((d: any) => d.id === doctorId)).toBe(true);

    const startIso = new Date(Date.now() + 2 * 3600_000).toISOString();
    const endIso = new Date(Date.now() + 3 * 3600_000).toISOString();
    const schedRes = await request(app)
      .post('/api/v1/ot/schedules')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        patientId,
        procedureName: 'Laparoscopic Cholecystectomy',
        diagnosis: 'Gallstones',
        otId,
        surgeonUserId: userId,
        anaesthesiaType: 'GENERAL',
        scheduledStart: startIso,
        scheduledEnd: endIso,
      });
    expect(schedRes.status).toBe(201);
    expect(schedRes.body.data.anaesthesiaRecord?.anaesthesiaType).toBe('GENERAL');
  });

  it('P0-8: Portal verify returns 404 for unknown code, activates IST-stored DOB, and /me/dashboard returns followUps & admissions', async () => {
    const unknownRes = await request(app).get('/api/v1/patient-portal/public/hospital-info?tenantCode=NO_SUCH_HOSP');
    expect(unknownRes.status).toBe(404);

    const verifyRes = await request(app).get(`/api/v1/patient-portal/public/hospital-info?tenantCode=${tenantCode}`);
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.data.patientPortalEnabled).toBe(true);

    const actRes = await request(app)
      .post('/api/v1/patient-portal/auth/activate')
      .send({
        tenantCode,
        mrn: patientMrn,
        mobile: '9876501234',
        dateOfBirth: '15/05/1990',
        password: 'Password@123',
      });
    expect(actRes.status).toBe(201);
    const portalToken = actRes.body.data.token;

    const dashRes = await request(app)
      .get('/api/v1/patient-portal/me/dashboard')
      .set('Authorization', `Bearer ${portalToken}`);
    expect(dashRes.status).toBe(200);
    expect(Array.isArray(dashRes.body.data.followUps)).toBe(true);
    expect(Array.isArray(dashRes.body.data.admissions)).toBe(true);
  });

  it('P1: Appointment confirm (future date), search, billing dedupe, and OPD encounter reopen + re-close dedupe', async () => {
    // Find next Monday so schedule rule (dayOfWeek: 1) matches cleanly
    const target = new Date();
    do {
      target.setUTCDate(target.getUTCDate() + 1);
    } while (target.getUTCDay() !== 1);
    const dateKey = target.toISOString().slice(0, 10);
    const startTime = new Date(`${dateKey}T10:00:00.000+05:30`);
    const endTime = new Date(`${dateKey}T10:30:00.000+05:30`);

    const futureAppt = await prisma.appointment.create({
      data: {
        tenantId,
        branchId,
        departmentId: deptId,
        doctorId,
        patientId,
        appointmentDate: new Date(`${dateKey}T00:00:00.000Z`),
        startTime,
        endTime,
        type: 'OPD',
        status: 'REQUESTED',
      },
    });

    const confirmRes = await request(app)
      .post(`/api/v1/scheduling/appointments/${futureAppt.id}/confirm`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(confirmRes.status).toBe(200);
    expect(confirmRes.body.data.appointment.status).toBe('CONFIRMED');

    const auditConfirm = await prisma.auditLog.findFirst({
      where: { tenantId, action: 'APPOINTMENT_CONFIRMED', entityId: futureAppt.id },
    });
    expect(auditConfirm).toBeTruthy();

    const searchRes = await request(app)
      .get('/api/v1/scheduling/appointments?search=arjun')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(searchRes.status).toBe(200);
    expect(searchRes.body.data.some((a: any) => a.id === futureAppt.id)).toBe(true);

    // OPD reopen + billing dedupe
    const enc = await prisma.encounter.create({
      data: {
        tenantId,
        hospitalId,
        branchId,
        departmentId: deptId,
        patientId,
        doctorId,
        type: 'OPD',
        status: 'IN_PROGRESS',
      },
    });

    // Satisfy clinical minimum before closing encounter
    await prisma.vitalRecord.create({
      data: {
        encounterId: enc.id,
        recordedById: docUser.id,
        bpSystolic: 120,
        bpDiastolic: 80,
        pulseRate: 76,
        temperature: 36.8,
        spo2: 98,
        respRate: 16,
      },
    });

    const close1 = await request(app)
      .post(`/api/v1/opd/encounters/${enc.id}/close`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(close1.status).toBe(200);

    const reopenRes = await request(app)
      .post(`/api/v1/opd/encounters/${enc.id}/reopen`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Correct diagnosis spelling' });
    expect(reopenRes.status).toBe(200);
    expect(reopenRes.body.data.status).toBe('IN_PROGRESS');

    const close2 = await request(app)
      .post(`/api/v1/opd/encounters/${enc.id}/close`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(close2.status).toBe(200);
    expect(close2.body.data.chargeCapture?.deduplicated).toBe(true);

    const opdCharges = await prisma.billItem.findMany({
      where: { sourceModule: 'OPD', sourceRefId: enc.id },
    });
    expect(opdCharges.length).toBe(1);

    // chargeCaptureService direct deduplication
    const c1 = await chargeCaptureService.postCharge({
      tenantId,
      hospitalId,
      branchId,
      patientId,
      encounterId: enc.id,
      chargeCode: 'MISC-TEST',
      description: 'Single Charge Check',
      quantity: 1,
      unitPrice: 120,
      sourceModule: 'OPD',
      sourceReferenceId: `dedupe-${enc.id}`,
      createdById: userId,
    });
    const c2 = await chargeCaptureService.postCharge({
      tenantId,
      hospitalId,
      branchId,
      patientId,
      encounterId: enc.id,
      chargeCode: 'MISC-TEST',
      description: 'Single Charge Check',
      quantity: 1,
      unitPrice: 120,
      sourceModule: 'OPD',
      sourceReferenceId: `dedupe-${enc.id}`,
      createdById: userId,
    });
    expect(c1.isBilled).toBe(true);
    expect(c2.deduplicated).toBe(true);
  });
});
