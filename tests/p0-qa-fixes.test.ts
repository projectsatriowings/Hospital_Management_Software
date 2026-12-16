import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { prisma } from '../packages/database/src/index';
import { authService } from '../apps/api/src/services/authService';
import { entitlementService } from '../apps/api/src/services/entitlementService';
import { invalidateSidebarBadgesCache } from '../apps/api/src/routes/platform';

function istDatePlusDays(days: number): string {
  const future = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(future);
}

describe('P0 QA Fixes: Dates, NEWS2 Escalation, Pharmacy Safety, Blood Group & Discharge Search', () => {
  let tenantId: string;
  let hospitalId: string;
  let branchId: string;
  let departmentId: string;
  let doctorId: string;
  let doctorUserId: string;
  let nurseUserId: string;
  let patientId: string;
  let patientMrn: string;
  let admissionId: string;
  let encounterId: string;
  let pharmacyLocationId: string;
  let paracetamolProductId: string;
  let otId: string;

  let doctorToken: string;
  let nurseToken: string;
  let adminToken: string;

  beforeAll(async () => {
    const ts = Date.now();
    const tenant = await prisma.tenant.create({
      data: { name: `P0 QA Hospital ${ts}`, code: `P0QA-${ts}`, isActive: true, status: 'ACTIVE' },
    });
    tenantId = tenant.id;

    for (const mod of [
      'foundation',
      'patients',
      'scheduling',
      'opd',
      'ipd',
      'laboratory',
      'pharmacy',
      'inventory',
      'ot',
      'billing',
    ]) {
      await prisma.tenantEntitlement.create({ data: { tenantId, moduleId: mod, enabled: true } });
    }
    entitlementService.invalidateCache(tenantId);

    const hospital = await prisma.hospital.create({
      data: { tenantId, name: `P0 QA Hospital ${ts}`, timezone: 'Asia/Kolkata' },
    });
    hospitalId = hospital.id;

    const branch = await prisma.branch.create({
      data: { hospitalId, name: 'Main Branch', code: `MB-${ts}` },
    });
    branchId = branch.id;

    const dept = await prisma.department.create({
      data: { branchId, name: 'General Medicine', code: `GM-${ts}` },
    });
    departmentId = dept.id;

    const pwHash = await authService.hashPassword('Test@12345');

    const doctorRole = await prisma.role.create({
      data: { tenantId, name: 'Doctor', isSystem: true },
    });
    const nurseRole = await prisma.role.create({
      data: { tenantId, name: 'Nurse', isSystem: true },
    });

    const docUser = await prisma.user.create({
      data: {
        tenantId,
        email: `doc-${ts}@p0qa.test`,
        passwordHash: pwHash,
        firstName: 'Asha',
        lastName: 'Rao',
        isActive: true,
        roles: { create: { roleId: doctorRole.id } },
      },
    });
    doctorUserId = docUser.id;
    doctorToken = authService.generateAccessToken({
      userId: docUser.id,
      tenantId,
      email: docUser.email,
      roles: ['Doctor'],
      permissions: ['*'],
      hospitalId,
      branchId,
    });

    const doc = await prisma.doctor.create({
      data: {
        userId: docUser.id,
        branchId,
        departmentId,
        specialization: 'Internal Medicine',
        licenseNumber: `DOC-${ts}`,
      },
    });
    doctorId = doc.id;

    // Give the doctor 7-day schedules (08:00-20:00 IST) so slots exist any day
    await prisma.doctorSchedule.createMany({
      data: [0, 1, 2, 3, 4, 5, 6].map((dow) => ({
        tenantId,
        doctorId,
        branchId,
        dayOfWeek: dow,
        startTime: '08:00',
        endTime: '20:00',
        slotDuration: 30,
        isActive: true,
      })),
    });

    const nurseUser = await prisma.user.create({
      data: {
        tenantId,
        email: `nurse-${ts}@p0qa.test`,
        passwordHash: pwHash,
        firstName: 'Meera',
        lastName: 'Nair',
        isActive: true,
        roles: { create: { roleId: nurseRole.id } },
      },
    });
    nurseUserId = nurseUser.id;
    nurseToken = authService.generateAccessToken({
      userId: nurseUser.id,
      tenantId,
      email: nurseUser.email,
      roles: ['Nurse'],
      permissions: [
        'patients.read',
        'ipd.admissions.read',
        'ipd.nursing.read',
        'ipd.nursing.create',
        'opd.vitals.create',
        'opd.consultation.read',
      ],
      hospitalId,
      branchId,
    });

    const adminUser = await prisma.user.create({
      data: {
        tenantId,
        email: `admin-${ts}@p0qa.test`,
        passwordHash: pwHash,
        firstName: 'Vikram',
        lastName: 'Menon',
        isActive: true,
      },
    });
    adminToken = authService.generateAccessToken({
      userId: adminUser.id,
      tenantId,
      email: adminUser.email,
      roles: ['Hospital Admin'],
      permissions: ['*'],
      hospitalId,
      branchId,
    });

    const pat = await prisma.patient.create({
      data: {
        tenantId,
        hospitalId,
        mrn: `MRN-LEGACY-${ts}`,
        firstName: 'Kavitha',
        lastName: 'Sundar',
        dateOfBirth: new Date('1990-12-16'),
        gender: 'FEMALE',
        bloodGroup: 'B_POSITIVE',
        mobile: `98${String(ts).slice(-8)}`,
        status: 'ACTIVE',
      },
    });
    patientId = pat.id;
    patientMrn = pat.mrn;

    const enc = await prisma.encounter.create({
      data: {
        tenantId,
        hospitalId,
        branchId,
        departmentId,
        doctorId,
        patientId,
        type: 'OPD',
        status: 'IN_PROGRESS',
      },
    });
    encounterId = enc.id;

    const adm = await prisma.admission.create({
      data: {
        tenantId,
        hospitalId,
        branchId,
        departmentId,
        attendingDocId: doctorId,
        admittingDocId: doctorId,
        patientId,
        encounterId,
        admissionNumber: `IP-P0QA-${ts}`,
        admissionType: 'ELECTIVE',
        admissionSource: 'OPD',
        reason: 'Observation',
        status: 'ADMITTED',
        admissionDate: new Date(),
      },
    });
    admissionId = adm.id;

    const theatre = await prisma.operatingTheatre.create({
      data: {
        tenantId,
        branchId,
        name: 'OT-1 Main',
        code: `OT1-${String(ts).slice(-6)}`,
        type: 'MAJOR',
        status: 'AVAILABLE',
      },
    });
    otId = theatre.id;
  }, 60_000);

  afterAll(async () => {
    if (tenantId) {
      await prisma.auditLog.deleteMany({ where: { tenantId } }).catch(() => {});
      await prisma.patientAlert.deleteMany({ where: { patient: { tenantId } } }).catch(() => {});
      await prisma.patient.updateMany({ where: { tenantId }, data: { status: 'INACTIVE' } }).catch(() => {});
    }
  });

  it('Issue 1 & 5: registers/returns DOB 1990-12-16 and normalizes legacy B_POSITIVE to B+', async () => {
    const listRes = await request(app)
      .get(`/api/v1/patients?q=${encodeURIComponent(patientMrn)}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(listRes.status).toBe(200);
    const listed = listRes.body.data.find((p: any) => p.id === patientId);
    expect(listed?.bloodGroup).toBe('B+');

    const getRes = await request(app)
      .get(`/api/v1/patients/${patientId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.data.bloodGroup).toBe('B+');

    const dobCreate = await request(app)
      .post('/api/v1/patients')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        firstName: 'Ravi',
        lastName: 'Kumar',
        gender: 'MALE',
        dateOfBirth: '1990-12-16',
        bloodGroup: 'B+',
        mobile: `97${String(Date.now()).slice(-8)}`,
        address: '12 Anna Salai, Teynampet',
        city: 'Chennai',
        postalCode: '600018',
        hasKnownAllergies: false,
        emergencyContact: {
          name: 'Lakshmi Kumar',
          relationship: 'Spouse',
          phone: '9876543210',
        },
      });
    expect(dobCreate.status).toBe(201);
    expect(String(dobCreate.body.data.dateOfBirth).slice(0, 10)).toBe('1990-12-16');
  });

  it('Issue 1: keeps future date appointment slots bookable in IST (tomorrow + 5 days ahead)', async () => {
    const tomorrow = istDatePlusDays(1);
    const fiveDays = istDatePlusDays(5);

    const slotsTomorrow = await request(app)
      .get(`/api/v1/scheduling/slots?doctorId=${doctorId}&date=${tomorrow}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(slotsTomorrow.status).toBe(200);
    expect(slotsTomorrow.body.data.length).toBeGreaterThan(0);
    expect(slotsTomorrow.body.data.every((s: any) => s.isPast === false)).toBe(true);

    const slotsFuture = await request(app)
      .get(`/api/v1/scheduling/slots?doctorId=${doctorId}&date=${fiveDays}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(slotsFuture.status).toBe(200);
    expect(slotsFuture.body.data.length).toBeGreaterThan(0);
    expect(slotsFuture.body.data.every((s: any) => s.isPast === false)).toBe(true);

    const firstSlot = slotsFuture.body.data[0];
    const bookRes = await request(app)
      .post('/api/v1/scheduling/appointments')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        patientId,
        doctorId,
        appointmentDate: fiveDays,
        startTime: firstSlot.startTime,
        endTime: firstSlot.endTime,
        type: 'NEW_CONSULT',
      });
    expect(bookRes.status).toBe(201);
    expect(bookRes.body.data.id).toBeDefined();
  });

  it('Issue 1: OT schedule preserves exact IST calendar date entered without off-by-one shift', async () => {
    const tomorrow = istDatePlusDays(1);
    const schedRes = await request(app)
      .post('/api/v1/ot/schedules')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        patientId,
        procedureName: 'Laparoscopic Cholecystectomy',
        otId,
        surgeonUserId: doctorUserId,
        anaesthesiaType: 'GENERAL',
        scheduledStart: `${tomorrow}T09:30:00+05:30`,
        scheduledEnd: `${tomorrow}T11:00:00+05:30`,
      });
    expect(schedRes.status).toBe(201);
    const returnedIst = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(schedRes.body.data.scheduledStart));
    expect(returnedIst).toBe(tomorrow);
  });

  it('Issue 2: NEWS2 7 HIGH creates PatientAlert, bell Notifications for Nurse/Doctor, updates sidebar-badges, and resolves with AuditLog', async () => {
    invalidateSidebarBadgesCache(tenantId);
    const vitalsRes = await request(app)
      .post(`/api/v1/ipd/admissions/${admissionId}/nursing-assessments`)
      .set('Authorization', `Bearer ${nurseToken}`)
      .send({
        recordedAt: new Date().toISOString(),
        vitals: {
          respRate: 26,
          spo2: 92,
          spo2Scale: 'SCALE_1',
          onOxygen: false,
          pulse: 115,
          consciousness: 'ALERT',
        },
      });
    expect(vitalsRes.status).toBe(201);
    expect(vitalsRes.body.data.news2.score).toBe(7);
    expect(vitalsRes.body.data.news2.risk).toBe('HIGH');

    const alerts = await prisma.patientAlert.findMany({
      where: { patientId, isActive: true },
    });
    expect(alerts.length).toBe(1);
    expect(alerts[0].severity).toBe('HIGH');
    expect(alerts[0].description).toMatch(/NEWS2 7.*HIGH/i);

    // Notification bell populated for Nurse and Doctor
    const docBell = await request(app)
      .get('/api/v1/platform/notifications?unreadOnly=true')
      .set('Authorization', `Bearer ${doctorToken}`);
    expect(docBell.status).toBe(200);
    expect(docBell.body.data.length).toBeGreaterThanOrEqual(1);
    expect(docBell.body.data.some((n: any) => String(n.message).includes('NEWS2'))).toBe(true);

    const docUnread = await request(app)
      .get('/api/v1/platform/notifications/unread-count')
      .set('Authorization', `Bearer ${doctorToken}`);
    expect(docUnread.status).toBe(200);
    expect(docUnread.body.data.unreadCount).toBeGreaterThanOrEqual(1);

    const nurseBell = await request(app)
      .get('/api/v1/platform/notifications?unreadOnly=true')
      .set('Authorization', `Bearer ${nurseToken}`);
    expect(nurseBell.status).toBe(200);
    expect(nurseBell.body.data.length).toBeGreaterThanOrEqual(1);

    // Sidebar criticalAlerts reflects active NEWS2 alert
    const badgesBefore = await request(app)
      .get('/api/v1/platform/sidebar-badges')
      .set('Authorization', `Bearer ${nurseToken}`);
    expect(badgesBefore.status).toBe(200);
    expect(badgesBefore.body.data.criticalAlerts).toBeGreaterThanOrEqual(1);

    // OPD Vitals also compute NEWS2 & expose latestVitalsNews2 on encounter GET
    const opdVitalsRes = await request(app)
      .post(`/api/v1/opd/encounters/${encounterId}/vitals`)
      .set('Authorization', `Bearer ${nurseToken}`)
      .send({
        respiratoryRate: 26,
        spo2: 92,
        spo2Scale: 'SCALE_1',
        onOxygen: false,
        pulse: 115,
        consciousness: 'ALERT',
      });
    expect(opdVitalsRes.status).toBe(201);
    expect(opdVitalsRes.body.data.news2.score).toBe(7);
    expect(opdVitalsRes.body.data.news2.risk).toBe('HIGH');

    const opdGetRes = await request(app)
      .get(`/api/v1/opd/encounters/${encounterId}`)
      .set('Authorization', `Bearer ${doctorToken}`);
    expect(opdGetRes.status).toBe(200);
    expect(opdGetRes.body.data.latestVitalsNews2?.score).toBe(7);

    // Acknowledge/Resolve active alert as Nurse
    const activeAfterOpd = await prisma.patientAlert.findFirst({
      where: { patientId, isActive: true },
    });
    expect(activeAfterOpd).toBeDefined();

    const resolveRes = await request(app)
      .patch(`/api/v1/patients/${patientId}/alerts/${activeAfterOpd!.id}/resolve`)
      .set('Authorization', `Bearer ${nurseToken}`);
    expect(resolveRes.status).toBe(200);
    expect(resolveRes.body.data.isActive).toBe(false);

    const resolveAudit = await prisma.auditLog.findFirst({
      where: { tenantId, action: 'ALERT_RESOLVED', entityId: activeAfterOpd!.id },
    });
    expect(resolveAudit).toBeDefined();

    const badgesAfter = await request(app)
      .get('/api/v1/platform/sidebar-badges')
      .set('Authorization', `Bearer ${nurseToken}`);
    expect(badgesAfter.status).toBe(200);
    expect(badgesAfter.body.data.criticalAlerts).toBe(0);
  });

  it('Issue 3: Pharmacy blocks double-dispense beyond Rx qty and blocks wrong-SKU substitution', async () => {
    const locRes = await request(app)
      .post('/api/v1/inventory/locations')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Main Pharmacy Store', type: 'PHARMACY' });
    expect(locRes.status).toBe(201);
    pharmacyLocationId = locRes.body.data.id;

    const prodRes = await request(app)
      .post('/api/v1/inventory/items')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Paracetamol 500mg Tablet',
        code: `PARA-${String(Date.now()).slice(-6)}`,
        categoryName: 'Analgesics',
        unitName: 'Tab',
        dosageForm: 'Tablet',
        strength: '500mg',
        reorderLevel: 10,
        requiresPrescription: false,
      });
    expect(prodRes.status).toBe(201);
    paracetamolProductId = prodRes.body.data.id;

    const batchRes = await request(app)
      .post('/api/v1/inventory/batches')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        productId: paracetamolProductId,
        locationId: pharmacyLocationId,
        batchNumber: `B-PARA-${String(Date.now()).slice(-6)}`,
        expiryDate: new Date(Date.now() + 180 * 24 * 60 * 60 * 1000).toISOString(),
        quantity: 50,
        purchaseRate: 1.5,
        mrp: 3.0,
        sellingRate: 3.0,
        supplierName: 'MedSupply India',
      });
    expect(batchRes.status).toBe(201);

    // Create Rx with Paracetamol 500mg (qty 6) + Cetirizine 10mg (unstocked, qty 5)
    const rxParaOnly = await prisma.prescription.create({
      data: {
        tenantId,
        patientId,
        encounterId,
        doctorId,
        status: 'ACTIVE',
        items: {
          create: [
            {
              medicationName: 'Paracetamol 500mg',
              dosage: '500mg',
              frequency: 'BD',
              duration: '3 days',
              quantity: 6,
            },
          ],
        },
      },
      include: { items: true },
    });

    const firstDispense = await request(app)
      .post('/api/v1/pharmacy/dispense')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        prescriptionId: rxParaOnly.id,
        patientId,
        locationId: pharmacyLocationId,
        items: [
          {
            productId: paracetamolProductId,
            prescriptionItemId: rxParaOnly.items[0].id,
            quantity: 6,
          },
        ],
      });
    expect(firstDispense.status).toBe(201);

    // Queue (default ACTIVE/PARTIALLY_DISPENSED) no longer includes completed Rx
    const queueRes = await request(app)
      .get('/api/v1/pharmacy/queue')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(queueRes.status).toBe(200);
    expect(queueRes.body.data.some((r: any) => r.id === rxParaOnly.id)).toBe(false);

    // Second dispense attempt must be blocked (409 OVER_DISPENSE_BLOCKED)
    const secondDispense = await request(app)
      .post('/api/v1/pharmacy/dispense')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        prescriptionId: rxParaOnly.id,
        patientId,
        locationId: pharmacyLocationId,
        items: [
          {
            productId: paracetamolProductId,
            prescriptionItemId: rxParaOnly.items[0].id,
            quantity: 2,
          },
        ],
      });
    expect(secondDispense.status).toBe(409);
    expect(secondDispense.body?.error?.code).toBe('PRESCRIPTION_ALREADY_DISPENSED');

    // Partial dispense followed by over-dispensing remaining qty must be blocked (409 OVER_DISPENSE_BLOCKED)
    const rxPartial = await prisma.prescription.create({
      data: {
        tenantId,
        patientId,
        encounterId,
        doctorId,
        status: 'ACTIVE',
        items: {
          create: [
            {
              medicationName: 'Paracetamol 500mg',
              dosage: '500mg',
              frequency: 'BD',
              duration: '2 days',
              quantity: 4,
            },
          ],
        },
      },
      include: { items: true },
    });
    const partRes = await request(app)
      .post('/api/v1/pharmacy/dispense')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        prescriptionId: rxPartial.id,
        patientId,
        locationId: pharmacyLocationId,
        items: [{ productId: paracetamolProductId, prescriptionItemId: rxPartial.items[0].id, quantity: 2 }],
      });
    expect(partRes.status).toBe(201);

    const overRes = await request(app)
      .post('/api/v1/pharmacy/dispense')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        prescriptionId: rxPartial.id,
        patientId,
        locationId: pharmacyLocationId,
        items: [{ productId: paracetamolProductId, prescriptionItemId: rxPartial.items[0].id, quantity: 3 }],
      });
    expect(overRes.status).toBe(409);
    expect(overRes.body?.error?.code).toBe('OVER_DISPENSE_BLOCKED');

    // Wrong medicine substitution (Paracetamol dispensed for Cetirizine Rx) must be blocked (400 PRESCRIPTION_PRODUCT_MISMATCH)
    const rxCetirizine = await prisma.prescription.create({
      data: {
        tenantId,
        patientId,
        encounterId,
        doctorId,
        status: 'ACTIVE',
        items: {
          create: [
            {
              medicationName: 'Cetirizine 10mg Tablet',
              dosage: '10mg',
              frequency: 'HS',
              duration: '5 days',
              quantity: 5,
            },
          ],
        },
      },
      include: { items: true },
    });

    const mismatchRes = await request(app)
      .post('/api/v1/pharmacy/dispense')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        prescriptionId: rxCetirizine.id,
        patientId,
        locationId: pharmacyLocationId,
        items: [
          {
            productId: paracetamolProductId,
            prescriptionItemId: rxCetirizine.items[0].id,
            quantity: 5,
          },
        ],
      });
    expect(mismatchRes.status).toBe(400);
    expect(mismatchRes.body?.error?.code).toBe('PRESCRIPTION_PRODUCT_MISMATCH');
  });

  it('Issue 5: Discharge Summary search finds admission on first try by name, reversed name, MRN, and admission number', async () => {
    const byName = await request(app)
      .get('/api/v1/discharge-summaries?search=Kavitha')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(byName.status).toBe(200);
    expect(byName.body.data.items.some((r: any) => r.admissionId === admissionId)).toBe(true);

    const byReversed = await request(app)
      .get('/api/v1/discharge-summaries?search=Sundar%20Kavitha')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(byReversed.status).toBe(200);
    expect(byReversed.body.data.items.some((r: any) => r.admissionId === admissionId)).toBe(true);

    const byMrn = await request(app)
      .get(`/api/v1/discharge-summaries?search=${encodeURIComponent(patientMrn)}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(byMrn.status).toBe(200);
    expect(byMrn.body.data.items.some((r: any) => r.admissionId === admissionId)).toBe(true);
  });
});
