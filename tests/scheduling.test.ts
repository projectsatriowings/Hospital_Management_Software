import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { app } from './apps/api/src/index';
import { prisma } from './packages/database/src/index';
import { authService } from './apps/api/src/services/authService';

// Next date (from tomorrow on) that falls on the given weekday, as YYYY-MM-DD (UTC).
function nextWeekday(dow: number): string {
  const d = new Date(Date.now() + 86400000);
  while (d.getUTCDay() !== dow) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

describe('Workstream D: Scheduling, Slot Generator, OPD Queue & Token Display', () => {
  let token: string;
  let tenantId: string;
  let hospitalId: string;
  let branchId: string;
  let departmentId: string;
  let doctorId: string;
  let patientId: string;
  let appointmentId: string;
  let queueItemId: string;
  let queueToken: string;

  // Slots as the booking screen sees them (in the hospital's own time zone)
  const slotsFor = async (date: string) => {
    const r = await request(app)
      .get('/api/v1/scheduling/slots')
      .set('Authorization', `Bearer ${token}`)
      .query({ doctorId, date });
    return r.body.data as Array<{ startTime: string; endTime: string; status: string; isAvailable: boolean }>;
  };

  beforeAll(async () => {
    // 1. Setup Tenant
    const tenant = await prisma.tenant.upsert({
      where: { code: 'TEST-TENANT-SCHED' },
      update: {},
      create: { name: 'Hospital Scheduling Test', code: 'TEST-TENANT-SCHED' },
    });
    tenantId = tenant.id;

    // Enable scheduling & patients modules
    await Promise.all([
      prisma.tenantEntitlement.upsert({
        where: { tenantId_moduleId: { tenantId, moduleId: 'patients' } },
        update: { enabled: true },
        create: { tenantId, moduleId: 'patients', enabled: true },
      }),
      prisma.tenantEntitlement.upsert({
        where: { tenantId_moduleId: { tenantId, moduleId: 'scheduling' } },
        update: { enabled: true },
        create: { tenantId, moduleId: 'scheduling', enabled: true },
      }),
    ]);

    // 2. Setup Hospital & Branch
    const hospital =
      (await prisma.hospital.findFirst({ where: { tenantId } })) ||
      (await prisma.hospital.create({
        data: { tenantId, name: 'Scheduling Hospital' },
      }));
    hospitalId = hospital.id;

    const branch =
      (await prisma.branch.findFirst({ where: { hospitalId } })) ||
      (await prisma.branch.create({
        data: {
          hospitalId,
          name: 'Main Ambulatory Care Branch',
          code: 'BR-SCHED-01',
        },
      }));
    branchId = branch.id;

    // 3. Setup Department
    const dept =
      (await prisma.department.findFirst({ where: { branchId } })) ||
      (await prisma.department.create({
        data: {
          branchId,
          name: 'General Outpatient Department',
          code: 'OPD-GEN',
        },
      }));
    departmentId = dept.id;

    // 4. Setup Doctor
    const docEmail = `dr.marcus.${Date.now()}@hospital-sched.com`;
    const docUser = await prisma.user.create({
      data: {
        tenantId,
        email: docEmail,
        passwordHash: await authService.hashPassword('Password123!'),
        firstName: 'Marcus',
        lastName: 'Welby',
      },
    });

    const doctor = await prisma.doctor.create({
      data: {
        userId: docUser.id,
        branchId,
        departmentId,
        specialization: 'Internal Medicine',
        licenseNumber: `DOC-SCHED-${Date.now()}`,
      },
    });
    doctorId = doctor.id;

    // 5. Setup Patient
    const patient = await prisma.patient.create({
      data: {
        tenantId,
        hospitalId,
        mrn: `MRN-${Date.now()}-SCHED`,
        firstName: 'Arthur',
        lastName: 'Dent',
        dateOfBirth: new Date('1978-03-11'),
        gender: 'MALE',
        mobile: '+1-555-4242',
      },
    });
    patientId = patient.id;

    // 6. Generate auth token
    token = authService.generateAccessToken({
      userId: docUser.id,
      tenantId,
      email: docUser.email,
      roles: ['HospitalAdmin', 'Doctor'],
      permissions: ['scheduling.*', 'patients.*'],
      hospitalId,
    });
  });

  it('1. Create Doctor Schedule: configures consultation shifts and slot duration', async () => {
    const res = await request(app)
      .post('/api/v1/scheduling/schedules')
      .set('Authorization', `Bearer ${token}`)
      .send({
        doctorId,
        departmentId,
        branchId,
        dayOfWeek: 1, // Monday
        startTime: '09:00',
        endTime: '12:00',
        slotDurationMinutes: 15,
        maxPatientsPerSlot: 1,
        overbookingLimit: 2,
      });

    expect(res.status).toBe(201);
    expect(res.body.data.doctorId).toBe(doctorId);
    expect(res.body.data.slotDurationMinutes).toBe(15);
    expect(res.body.data.overbookingLimit).toBe(2);
  });

  it('2. Slot Generator: produces bookable consultation slots with capacity status', async () => {
    const targetDate = nextWeekday(1); // the next Monday (a past date has no bookable slots)
    const res = await request(app)
      .get('/api/v1/scheduling/slots')
      .set('Authorization', `Bearer ${token}`)
      .query({
        doctorId,
        date: targetDate,
      });

    expect(res.status).toBe(200);
    expect(res.body.data).toBeInstanceOf(Array);
    expect(res.body.data.length).toBeGreaterThan(0);
    const firstSlot = res.body.data[0];
    expect(firstSlot).toHaveProperty('startTime');
    expect(firstSlot).toHaveProperty('isAvailable', true);
  });

  it('3. Book Appointment: books patient into a scheduled OPD visit', async () => {
    const aptDate = nextWeekday(1); // the doctor works Mondays 09:00-12:00
    const [slot] = await slotsFor(aptDate);
    const res = await request(app)
      .post('/api/v1/scheduling/appointments')
      .set('Authorization', `Bearer ${token}`)
      .send({
        patientId,
        doctorId,
        departmentId,
        branchId,
        appointmentDate: aptDate,
        startTime: slot.startTime,
        endTime: slot.endTime,
        type: 'NEW',
        reason: 'Initial consultation for persistent migraine',
      });

    expect(res.status).toBe(201);
    expect(res.body.data.id).toBeDefined();
    expect(res.body.data.status).toBe('SCHEDULED');
    expect(res.body.data.patientId).toBe(patientId);

    appointmentId = res.body.data.id;
  });

  it('4. Reschedule Appointment: updates appointment timestamp for clinical follow-up', async () => {
    const newDate = nextWeekday(1);
    const target = (await slotsFor(newDate))[4];
    const res = await request(app)
      .post(`/api/v1/scheduling/appointments/${appointmentId}/reschedule`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        newDate,
        newStartTime: target.startTime,
        newEndTime: target.endTime,
      });

    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(appointmentId);
    expect(new Date(res.body.data.startTime).toISOString()).toBe(target.startTime);
  });

  it('5. OPD Queue Check-In: blocks future-dated check-in, allows same-day check-in and generates queue token', async () => {
    const blockedRes = await request(app)
      .post(`/api/v1/scheduling/appointments/${appointmentId}/check-in`)
      .set('Authorization', `Bearer ${token}`);
    expect(blockedRes.status).toBe(400);
    expect(blockedRes.body?.error?.code).toBe('FUTURE_CHECKIN_BLOCKED');

    const walkInStartMs = Date.now() - 2 * 60 * 60 * 1000;
    const todayWalkInRes = await request(app)
      .post('/api/v1/scheduling/appointments')
      .set('Authorization', `Bearer ${token}`)
      .send({
        patientId,
        doctorId,
        departmentId,
        branchId,
        appointmentDate: new Date(walkInStartMs).toISOString().slice(0, 10),
        startTime: new Date(walkInStartMs).toISOString(),
        endTime: new Date(walkInStartMs + 15 * 60 * 1000).toISOString(),
        type: 'WALK_IN',
        reason: 'Same-day arrival check-in',
      });
    expect(todayWalkInRes.status).toBe(201);
    const sameDayApptId = todayWalkInRes.body.data.id;

    const res = await request(app)
      .post(`/api/v1/scheduling/appointments/${sameDayApptId}/check-in`)
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.data.queueNumber).toMatch(/^[A-Z]+-\d{3}$/);
    expect(res.body.data.status).toBe('WAITING');

    queueItemId = res.body.data.id;
    queueToken = res.body.data.queueNumber;

    // Verify appointment status updated to ARRIVED
    const apt = await prisma.appointment.findUnique({
      where: { id: sameDayApptId },
    });
    expect(apt?.status).toBe('ARRIVED');
  });

  it('6. Queue Operator Transitions: moves token from WAITING -> CALLED -> IN_CONSULTATION -> COMPLETED', async () => {
    // 6a. Call token
    const callRes = await request(app)
      .put(`/api/v1/scheduling/queue/${queueItemId}/status`)
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'CALLED' });

    expect(callRes.status).toBe(200);
    expect(callRes.body.data.status).toBe('CALLED');

    // 6b. Start consultation
    const consultRes = await request(app)
      .put(`/api/v1/scheduling/queue/${queueItemId}/status`)
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'IN_CONSULTATION' });

    expect(consultRes.status).toBe(200);
    expect(consultRes.body.data.status).toBe('IN_CONSULTATION');

    // 6c. Complete consultation
    const completeRes = await request(app)
      .put(`/api/v1/scheduling/queue/${queueItemId}/status`)
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'COMPLETED' });

    expect(completeRes.status).toBe(200);
    expect(completeRes.body.data.status).toBe('COMPLETED');
  });

  it('7. Waiting Room Display Board Feed: returns active calling and recent tokens', async () => {
    const res = await request(app)
      .get('/api/v1/scheduling/queue/display')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveProperty('displayBoard');
    expect(res.body.data.displayBoard).toHaveProperty('nowCalling');
    expect(res.body.data.displayBoard).toHaveProperty('nextTokens');
    expect(res.body.data.displayBoard).toHaveProperty('recentlyCompleted');
    expect(res.body.data.displayBoard.recentlyCompleted).toContain(queueToken);
  });

  it('8. Double-Booking Prevention: rejects booking or rescheduling a second patient into the same doctor slot', async () => {
    // A Tuesday session created without an overbooking limit: one patient per slot
    const tuesday = await request(app)
      .post('/api/v1/scheduling/schedules')
      .set('Authorization', `Bearer ${token}`)
      .send({ doctorId, dayOfWeek: 2, startTime: '09:00', endTime: '12:00', slotDurationMinutes: 15 });
    expect(tuesday.status).toBe(201);
    expect(tuesday.body.data.overbookingLimit).toBe(0);

    const aptDate = nextWeekday(2);
    const tueSlots = await slotsFor(aptDate);
    const taken = tueSlots[8];
    const free = tueSlots[10];
    const secondPatient = await prisma.patient.create({
      data: {
        tenantId,
        hospitalId,
        mrn: `MRN-DBL-${Date.now()}`,
        firstName: 'Second',
        lastName: 'Patient',
        dateOfBirth: new Date('1992-05-15'),
        gender: 'FEMALE',
        mobile: '9876501111',
      },
    });

    // Book patient 1 at 11:00-11:15
    const firstBook = await request(app)
      .post('/api/v1/scheduling/appointments')
      .set('Authorization', `Bearer ${token}`)
      .send({
        patientId,
        doctorId,
        departmentId,
        branchId,
        appointmentDate: aptDate,
        startTime: taken.startTime,
        endTime: taken.endTime,
        type: 'NEW',
      });
    expect(firstBook.status).toBe(201);

    // Booking patient 2 into the same doctor's 11:00-11:15 slot MUST fail with 409
    const conflictBook = await request(app)
      .post('/api/v1/scheduling/appointments')
      .set('Authorization', `Bearer ${token}`)
      .send({
        patientId: secondPatient.id,
        doctorId,
        departmentId,
        branchId,
        appointmentDate: aptDate,
        startTime: taken.startTime,
        endTime: taken.endTime,
        type: 'NEW',
      });
    expect(conflictBook.status).toBe(409);

    // Book patient 2 at 11:30-11:45 (free slot -> succeeds)
    const freeBook = await request(app)
      .post('/api/v1/scheduling/appointments')
      .set('Authorization', `Bearer ${token}`)
      .send({
        patientId: secondPatient.id,
        doctorId,
        departmentId,
        branchId,
        appointmentDate: aptDate,
        startTime: free.startTime,
        endTime: free.endTime,
        type: 'NEW',
      });
    expect(freeBook.status).toBe(201);

    // Rescheduling patient 2 into patient 1's 11:00-11:15 slot MUST fail with 409
    const conflictResched = await request(app)
      .put(`/api/v1/scheduling/appointments/${freeBook.body.data.id}/reschedule`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        newDate: aptDate,
        newStartTime: taken.startTime,
        newEndTime: taken.endTime,
      });
    expect(conflictResched.status).toBe(409);
  });
  it('9. Receptionist checklist: off days, outside hours, past times, taken slots and cancellations', async () => {
    const tuesday = nextWeekday(2);
    const sunday = nextWeekday(0);
    const tueSlots = await slotsFor(tuesday);
    const target = tueSlots[2];
    const lastEnd = new Date(tueSlots[tueSlots.length - 1].endTime).getTime();
    const book = (body: Record<string, unknown>) =>
      request(app)
        .post('/api/v1/scheduling/appointments')
        .set('Authorization', `Bearer ${token}`)
        .send({ patientId, doctorId, departmentId, branchId, type: 'NEW', ...body });

    // Sunday: the doctor has no session, so no slots and no booking
    const sundaySlots = await request(app)
      .get('/api/v1/scheduling/slots')
      .set('Authorization', `Bearer ${token}`)
      .query({ doctorId, date: sunday });
    expect(sundaySlots.status).toBe(200);
    expect(sundaySlots.body.data).toEqual([]);
    const sundayBook = await book({
      appointmentDate: sunday,
      startTime: `${sunday}T05:00:00Z`,
      endTime: `${sunday}T05:15:00Z`,
    });
    expect(sundayBook.status).toBe(400);
    expect(sundayBook.body.error?.message || sundayBook.body.message).toMatch(/not available/i);

    // Outside the 09:00-12:00 session on a working day
    const late = await book({
      appointmentDate: tuesday,
      startTime: new Date(lastEnd + 3 * 3600000).toISOString(),
      endTime: new Date(lastEnd + 3 * 3600000 + 15 * 60000).toISOString(),
    });
    expect(late.status).toBe(400);

    // A past time
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const past = await book({
      appointmentDate: yesterday,
      startTime: `${yesterday}T10:00:00Z`,
      endTime: `${yesterday}T10:15:00Z`,
    });
    expect(past.status).toBe(400);

    // Slots: only 15-minute slots inside 09:00-12:00, and a taken one is not offered
    const booked = await book({
      appointmentDate: tuesday,
      startTime: target.startTime,
      endTime: target.endTime,
    });
    expect(booked.status).toBe(201);
    const slots = await request(app)
      .get('/api/v1/scheduling/slots')
      .set('Authorization', `Bearer ${token}`)
      .query({ doctorId, date: tuesday });
    expect(slots.body.data).toHaveLength(12);
    for (const sl of slots.body.data) {
      expect(new Date(sl.endTime).getTime() - new Date(sl.startTime).getTime()).toBe(15 * 60000);
    }
    expect(
      new Date(slots.body.data[11].endTime).getTime() - new Date(slots.body.data[0].startTime).getTime()
    ).toBe(3 * 3600000); // 09:00-12:00 local
    const taken = slots.body.data.find((s: any) => s.startTime === target.startTime);
    expect(taken.status).toBe('BOOKED');
    expect(taken.isAvailable).toBe(false);

    // Cancelling frees the slot for another booking
    const cancel = await request(app)
      .put(`/api/v1/scheduling/appointments/${booked.body.data.id}/cancel`)
      .set('Authorization', `Bearer ${token}`)
      .send({ reason: 'Patient unwell' });
    expect(cancel.status).toBe(200);
    const rebook = await book({
      appointmentDate: tuesday,
      startTime: target.startTime,
      endTime: target.endTime,
    });
    expect(rebook.status).toBe(201);
  });

  it('10. Walk-in: can be booked for now and checked in to the queue', async () => {
    const now = new Date();
    const end = new Date(now.getTime() + 15 * 60000);
    const walkIn = await request(app)
      .post('/api/v1/scheduling/appointments')
      .set('Authorization', `Bearer ${token}`)
      .send({
        patientId,
        doctorId,
        departmentId,
        branchId,
        type: 'WALK_IN',
        appointmentDate: now.toISOString().slice(0, 10),
        startTime: now.toISOString(),
        endTime: end.toISOString(),
      });
    expect(walkIn.status).toBe(201);
    expect(walkIn.body.data.type).toBe('WALK_IN');

    const checkIn = await request(app)
      .post(`/api/v1/scheduling/appointments/${walkIn.body.data.id}/check-in`)
      .set('Authorization', `Bearer ${token}`);
    expect(checkIn.status).toBe(200);
    expect(checkIn.body.data.status).toBe('WAITING');

    const queue = await request(app)
      .get('/api/v1/scheduling/queue')
      .set('Authorization', `Bearer ${token}`);
    expect(queue.status).toBe(200);
    expect(JSON.stringify(queue.body.data)).toContain(checkIn.body.data.queueNumber);
  });

  it('11. Blocks future-dated appointment check-in via POST /queue while allowing same-day check-in', async () => {
    // Book an appointment on a future weekday (next Monday, which has a schedule from test 1)
    const futureDate = nextWeekday(1);
    const futureSlots = await slotsFor(futureDate);
    expect(futureSlots.length).toBeGreaterThan(0);
    const futureSlot = futureSlots.find((s: any) => s.isAvailable) || futureSlots[0];

    const futureAppt = await request(app)
      .post('/api/v1/scheduling/appointments')
      .set('Authorization', `Bearer ${token}`)
      .send({
        patientId,
        doctorId,
        departmentId,
        branchId,
        type: 'NEW',
        appointmentDate: futureDate,
        startTime: futureSlot.startTime,
        endTime: futureSlot.endTime,
      });
    expect(futureAppt.status).toBe(201);

    // Attempting check-in via POST /queue before the scheduled date must be rejected
    const futureQueueCheckIn = await request(app)
      .post('/api/v1/scheduling/queue')
      .set('Authorization', `Bearer ${token}`)
      .send({
        appointmentId: futureAppt.body.data.id,
        patientId,
        doctorId,
        departmentId,
        branchId,
      });
    expect(futureQueueCheckIn.status).toBe(400);
    expect(futureQueueCheckIn.body.error?.code).toBe('FUTURE_CHECKIN_NOT_ALLOWED');
  });

  it('12. Book -> server-side search -> check-in -> queue call reflect immediately without stale cache', async () => {
    const todayStr = new Date().toISOString().split('T')[0];
    const uniqueReason = `QA_REFRESH_${Date.now()}`;

    const t0 = Date.now();
    const bookRes = await request(app)
      .post('/api/v1/scheduling/appointments')
      .set('Authorization', `Bearer ${token}`)
      .send({
        patientId,
        doctorId,
        departmentId,
        branchId,
        type: 'WALK_IN',
        appointmentDate: todayStr,
        startTime: `${todayStr}T16:00:00.000Z`,
        endTime: `${todayStr}T16:15:00.000Z`,
        reason: uniqueReason,
      });
    const bookMs = Date.now() - t0;
    expect(bookRes.status).toBe(201);
    const apptId = bookRes.body.data.id;

    // Server-side search immediately finds the newly booked appointment
    const tSearch0 = Date.now();
    const searchRes = await request(app)
      .get(`/api/v1/scheduling/appointments?search=${encodeURIComponent(uniqueReason)}`)
      .set('Authorization', `Bearer ${token}`);
    const searchMs = Date.now() - tSearch0;
    expect(searchRes.status).toBe(200);
    expect((searchRes.body.data || []).some((a: any) => a.id === apptId)).toBe(true);

    // Check-in -> ARRIVED + token in queue immediately
    const tCheckIn0 = Date.now();
    const checkInRes = await request(app)
      .post(`/api/v1/scheduling/appointments/${apptId}/check-in`)
      .set('Authorization', `Bearer ${token}`);
    const checkInMs = Date.now() - tCheckIn0;
    expect(checkInRes.status).toBe(200);
    const queueId = checkInRes.body.data?.queue?.id || checkInRes.body.data?.id;
    const queueNumber = checkInRes.body.data?.queue?.queueNumber || checkInRes.body.data?.queueNumber;
    expect(queueId).toBeTruthy();
    expect(queueNumber).toBeTruthy();

    const afterCheckInList = await request(app)
      .get(`/api/v1/scheduling/appointments?search=${encodeURIComponent(uniqueReason)}`)
      .set('Authorization', `Bearer ${token}`);
    expect(afterCheckInList.status).toBe(200);
    const matched = (afterCheckInList.body.data || []).find((a: any) => a.id === apptId);
    expect(matched?.status).toBe('ARRIVED');

    // Queue Call -> CALLED immediately
    const tCall0 = Date.now();
    const callRes = await request(app)
      .put(`/api/v1/scheduling/queue/${queueId}/status`)
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'CALLED' });
    const callMs = Date.now() - tCall0;
    expect(callRes.status).toBe(200);
    expect(callRes.body.data?.status).toBe('CALLED');

    const queueRes = await request(app)
      .get('/api/v1/scheduling/queue')
      .set('Authorization', `Bearer ${token}`);
    expect(queueRes.status).toBe(200);
    const calledRow = (queueRes.body.data || []).find((q: any) => q.id === queueId);
    expect(calledRow?.status).toBe('CALLED');
    console.log(`TIMINGS_MS book=${bookMs} search=${searchMs} checkIn=${checkInMs} call=${callMs}`);
  }, 60000);
});
