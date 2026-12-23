import { randomUUID } from 'crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { prisma } from '../packages/database/src/index';
import { authService } from '../apps/api/src/services/authService';
import { externalVideoBaseUrl } from '../apps/api/src/services/videoCall';

const MINUTE = 60_000;

describe('Video consultation call', () => {
  let tenantId: string;
  let branchId: string;
  let departmentId: string;
  let doctorId: string;
  let patientId: string;
  let token: string;

  // Slots are spread far apart so the double-booking rule never links two tests
  let slot = Date.now() + 400 * 24 * 60 * MINUTE + Math.floor(Math.random() * 1e6) * MINUTE;
  const nextSlot = () => new Date((slot += 120 * MINUTE));

  const makeSession = async (data: object = {}, startTime = nextSlot()) => {
    const appointment = await prisma.appointment.create({
      data: {
        tenantId,
        branchId,
        departmentId,
        doctorId,
        patientId,
        type: 'VIDEO',
        appointmentDate: startTime,
        startTime,
        endTime: new Date(startTime.getTime() + 30 * MINUTE),
        status: 'SCHEDULED',
      },
    });
    return prisma.telemedicineSession.create({
      data: {
        tenantId,
        appointmentId: appointment.id,
        patientId,
        doctorId,
        roomName: `hms-${randomUUID()}`,
        joinToken: randomUUID(),
        ...data,
      },
      include: { appointment: true },
    });
  };
  const running = { status: 'IN_PROGRESS', consentGiven: true, startedAt: new Date() };

  const asDoctor = (path: string, body: object = {}) =>
    request(app).post(`/api/v1/telemedicine/${path}`).set('Authorization', `Bearer ${token}`).send(body);
  const asPatient = (joinToken: string, body: object) =>
    request(app).post(`/api/v1/telemedicine/join/${joinToken}/call`).send(body);

  beforeAll(async () => {
    tenantId = (
      await prisma.tenant.upsert({
        where: { code: 'TEST-VIDEO-CALL' },
        update: { isActive: true },
        create: { name: 'Video Call Test', code: 'TEST-VIDEO-CALL', isActive: true },
      })
    ).id;
    await Promise.all(
      ['foundation', 'patients', 'scheduling', 'opd', 'telemedicine'].map((moduleId) =>
        prisma.tenantEntitlement.upsert({
          where: { tenantId_moduleId: { tenantId, moduleId } },
          update: { enabled: true },
          create: { tenantId, moduleId, enabled: true },
        })
      )
    );
    const stamp = Date.now();
    const hospital = await prisma.hospital.create({ data: { tenantId, name: `Video ${stamp}`, isActive: true } });
    const branch = await prisma.branch.create({ data: { hospitalId: hospital.id, name: 'Main', code: `VC${stamp}` } });
    branchId = branch.id;
    departmentId = (await prisma.department.create({ data: { branchId, name: 'General', code: `G${stamp}` } })).id;
    const role = await prisma.role.upsert({
      where: { tenantId_name: { tenantId, name: 'Doctor' } },
      update: {},
      create: { tenantId, name: 'Doctor', isSystem: true },
    });
    const email = `video.${stamp}@test-video-call.com`;
    const user = await prisma.user.create({
      data: {
        tenantId,
        email,
        passwordHash: 'not-used',
        firstName: 'Video',
        lastName: 'Doctor',
        roles: { create: { roleId: role.id } },
        staffRecord: { create: { branchId, departmentId } },
      },
    });
    doctorId = (await prisma.doctor.create({ data: { userId: user.id, branchId, departmentId } })).id;
    patientId = (
      await prisma.patient.create({
        data: {
          tenantId,
          hospitalId: hospital.id,
          mrn: `VC-${stamp}`,
          firstName: 'Video',
          lastName: 'Patient',
          dateOfBirth: new Date('1990-01-01'),
          gender: 'FEMALE',
          mobile: '9876500003',
        },
      })
    ).id;
    token = authService.generateAccessToken(
      { userId: user.id, tenantId, hospitalId: hospital.id, branchId, email, roles: ['Doctor'], permissions: [] },
      { compactPermissions: true }
    );
  });

  it('never sends a call to meet.jit.si, which guests cannot start', () => {
    const before = process.env.TELEMEDICINE_VIDEO_BASE_URL;
    try {
      process.env.TELEMEDICINE_VIDEO_BASE_URL = 'https://meet.jit.si/';
      expect(externalVideoBaseUrl()).toBeNull();
      process.env.TELEMEDICINE_VIDEO_BASE_URL = 'https://video.example.com/';
      expect(externalVideoBaseUrl()).toBe('https://video.example.com');
    } finally {
      if (before === undefined) delete process.env.TELEMEDICINE_VIDEO_BASE_URL;
      else process.env.TELEMEDICINE_VIDEO_BASE_URL = before;
    }
  });

  it("passes the doctor's offer and the patient's answer, then clears them at the end", async () => {
    const session = await makeSession(running);
    const [doctor, patient, id] = [randomUUID(), randomUUID(), randomUUID()];

    const opened = await asDoctor(`${session.id}/call`, { peerId: doctor, claim: true });
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    expect(opened.body.data.peer).toBeNull();
    expect(opened.body.data.iceServers.length).toBeGreaterThan(0);

    const joined = await asPatient(session.joinToken, { peerId: patient, claim: true });
    expect(joined.body.data.peer.peerId).toBe(doctor);

    const offer = { id, to: patient, type: 'offer', sdp: 'offer-sdp' };
    const offered = await asDoctor(`${session.id}/call`, { peerId: doctor, description: offer });
    expect(offered.body.data.peer.peerId).toBe(patient);
    // The offer stays available on later check-ins
    await asDoctor(`${session.id}/call`, { peerId: doctor });

    const answer = { id, to: doctor, type: 'answer', sdp: 'answer-sdp' };
    const answered = await asPatient(session.joinToken, { peerId: patient, description: answer });
    expect(answered.body.data.peer.description).toEqual(offer);
    expect((await asDoctor(`${session.id}/call`, { peerId: doctor })).body.data.peer.description).toEqual(answer);

    expect((await asDoctor(`${session.id}/end`)).status).toBe(200);
    expect((await asPatient(session.joinToken, { peerId: patient })).body.data).toMatchObject({
      status: 'COMPLETED',
      closed: true,
    });
    const stored = await prisma.telemedicineSession.findUnique({ where: { id: session.id } });
    expect([stored?.doctorSignal, stored?.patientSignal]).toEqual([null, null]);
  });

  it('keeps one window per side, and frees the place when it leaves', async () => {
    const session = await makeSession(running);
    const [first, second] = [randomUUID(), randomUUID()];
    await asDoctor(`${session.id}/call`, { peerId: first, claim: true });
    await asDoctor(`${session.id}/call`, { peerId: second, claim: true });
    expect((await asDoctor(`${session.id}/call`, { peerId: first })).body.data.replaced).toBe(true);
    // An old window closing must not remove the new one
    await asDoctor(`${session.id}/call`, { peerId: first, leave: true });
    const patient = randomUUID();
    expect((await asPatient(session.joinToken, { peerId: patient, claim: true })).body.data.peer.peerId).toBe(second);
    await asDoctor(`${session.id}/call`, { peerId: second, leave: true });
    expect((await asPatient(session.joinToken, { peerId: patient })).body.data.peer).toBeNull();
  });

  it('keeps callers out until they are allowed in', async () => {
    const peerId = randomUUID();
    const session = await makeSession();
    expect((await request(app).post(`/api/v1/telemedicine/${session.id}/call`).send({ peerId })).status).toBe(401);
    expect((await asDoctor(`${session.id}/call`, { peerId })).status).toBe(400);
    expect((await asPatient(session.joinToken, { peerId })).status).toBe(400);
    expect((await asPatient(randomUUID(), { peerId })).status).toBe(404);

    // Consent given, but the slot is far away: only the doctor starting early opens the room
    await prisma.telemedicineSession.update({ where: { id: session.id }, data: { consentGiven: true, status: 'WAITING' } });
    expect((await asPatient(session.joinToken, { peerId })).status).toBe(400);
    await prisma.telemedicineSession.update({ where: { id: session.id }, data: { status: 'IN_PROGRESS' } });
    expect((await asPatient(session.joinToken, { peerId })).status).toBe(200);
  });

  it('reschedules only to a free time that has not passed', async () => {
    const [session, other] = [await makeSession(), await makeSession()];
    const moveTo = (start: Date) =>
      asDoctor(`${session.id}/reschedule`, {
        appointmentDate: `${start.toISOString().slice(0, 10)}T00:00:00.000Z`,
        startTime: start.toISOString(),
        endTime: new Date(start.getTime() + 30 * MINUTE).toISOString(),
      });
    expect((await moveTo(new Date(Date.now() - 24 * 60 * MINUTE))).status).toBe(400);
    expect((await moveTo(other.appointment.startTime)).status).toBe(409);
    const free = await moveTo(nextSlot());
    expect(free.status, JSON.stringify(free.body)).toBe(200);
  });
});
