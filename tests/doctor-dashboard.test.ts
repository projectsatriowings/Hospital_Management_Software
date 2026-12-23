import { randomUUID } from 'crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { prisma } from '../packages/database/src/index';
import { authService } from '../apps/api/src/services/authService';
import { orderSections } from '../apps/api/src/services/doctorDay';

const DAY = 24 * 60 * 60 * 1000;

describe('Doctor dashboard by doctor type', () => {
  // A new branch per run keeps the ICU and bed numbers exact
  const stamp = Date.now();
  let tenantId: string;
  let hospitalId: string;
  let branchId: string;
  let departmentId: string;
  let roleId: string;
  let theatreId: string;
  let icuBedId: string;
  let doctors: Record<string, { userId: string; doctorId: string; token: string }>;

  const makeDoctor = async (doctorType: string | null, accessAreas: string[]) => {
    const email = `day.${randomUUID()}@test-doctor-day.com`;
    const user = await prisma.user.create({
      data: {
        tenantId,
        email,
        passwordHash: 'not-used',
        firstName: doctorType || 'General',
        lastName: 'Doctor',
        roles: { create: { roleId } },
        staffRecord: { create: { branchId, departmentId } },
      },
    });
    const doctor = await prisma.doctor.create({
      data: { userId: user.id, branchId, departmentId, doctorType, accessAreas },
    });
    const token = authService.generateAccessToken(
      { userId: user.id, tenantId, hospitalId, branchId, email, roles: ['Doctor'], permissions: [] },
      { compactPermissions: true }
    );
    return { userId: user.id, doctorId: doctor.id, token };
  };

  const makeEncounter = async (lastName: string) => {
    const patient = await prisma.patient.create({
      data: {
        tenantId,
        hospitalId,
        mrn: `DD-${randomUUID().slice(0, 8)}`,
        firstName: 'Day',
        lastName,
        dateOfBirth: new Date('1990-01-01'),
        gender: 'FEMALE',
        mobile: '9876500000',
      },
    });
    const encounter = await prisma.encounter.create({
      data: { tenantId, hospitalId, branchId, departmentId, patientId: patient.id, type: 'IPD', status: 'IN_PROGRESS' },
    });
    return { patientId: patient.id, encounterId: encounter.id };
  };

  const makeSurgery = async (
    name: string,
    requestedById: string,
    startsAt: number,
    team: Array<{ userId: string; role: string }>,
    status = 'SCHEDULED'
  ) => {
    const ids = await makeEncounter(name);
    return prisma.surgerySchedule.create({
      data: {
        ot: { connect: { id: theatreId } },
        scheduledStart: new Date(startsAt),
        scheduledEnd: new Date(startsAt + 60 * 60 * 1000),
        status,
        request: {
          create: { tenantId, ...ids, requestedById, procedureName: name, priority: 'ROUTINE', status: 'SCHEDULED' },
        },
        team: { create: team },
      },
    });
  };

  const makeAdmission = async (lastName: string, attendingDocId: string, bedId?: string) => {
    const ids = await makeEncounter(lastName);
    return prisma.admission.create({
      data: {
        tenantId,
        hospitalId,
        branchId,
        departmentId,
        ...ids,
        admissionNumber: `DD-${randomUUID()}`,
        admissionType: 'PLANNED',
        admissionSource: 'DIRECT',
        admittingDocId: attendingDocId,
        attendingDocId,
        status: 'ADMITTED',
        ...(bedId ? { bedAllocations: { create: { bedId, allocatedById: doctors.surgeon.userId } } } : {}),
      },
    });
  };

  const myDay = async (who: string) => {
    const res = await request(app).get('/api/v1/analytics/my-day').set('Authorization', `Bearer ${doctors[who].token}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const { sections, lists } = res.body.data;
    return {
      ids: sections.map((s: any) => s.id),
      card: (id: string) =>
        Object.fromEntries((sections.find((s: any) => s.id === id)?.items || []).map((i: any) => [i.label, i.value])),
      lists,
      list: (id: string) => lists.find((l: any) => l.id === id),
    };
  };

  beforeAll(async () => {
    tenantId = (
      await prisma.tenant.upsert({
        where: { code: 'TEST-DOCTOR-DAY' },
        update: { isActive: true },
        create: { name: 'Doctor Day Test', code: 'TEST-DOCTOR-DAY', isActive: true },
      })
    ).id;
    await Promise.all(
      ['foundation', 'patients', 'scheduling', 'opd', 'ipd', 'icu', 'ot', 'emergency'].map((moduleId) =>
        prisma.tenantEntitlement.upsert({
          where: { tenantId_moduleId: { tenantId, moduleId } },
          update: { enabled: true },
          create: { tenantId, moduleId, enabled: true },
        })
      )
    );
    hospitalId = (
      (await prisma.hospital.findFirst({ where: { tenantId } })) ||
      (await prisma.hospital.create({ data: { tenantId, name: 'Doctor Day Hospital', isActive: true } }))
    ).id;
    branchId = (await prisma.branch.create({ data: { hospitalId, name: `Day ${stamp}`, code: `DD-${stamp}`, isActive: true } })).id;
    departmentId = (await prisma.department.create({ data: { branchId, name: 'General', code: `DDG-${stamp}`, isActive: true } })).id;
    roleId = (
      await prisma.role.upsert({
        where: { tenantId_name: { tenantId, name: 'Doctor' } },
        update: {},
        create: { tenantId, name: 'Doctor', isSystem: true },
      })
    ).id;
    theatreId = (
      await prisma.operatingTheatre.create({ data: { tenantId, branchId, name: 'OT 1', code: `OT-${stamp}`, type: 'MAJOR' } })
    ).id;
    const ward = (name: string, wardType: string, bedType: string, beds: number) =>
      prisma.ward.create({
        data: {
          tenantId,
          branchId,
          name,
          code: `${wardType}-${stamp}`,
          wardType,
          capacity: beds,
          beds: { create: Array.from({ length: beds }, (_, i) => ({ bedNumber: `${wardType}-${i + 1}`, bedType })) },
        },
        include: { beds: true },
      });
    const [icuWard] = await Promise.all([ward('ICU', 'ICU', 'ICU', 2), ward('General', 'GENERAL', 'REGULAR', 3)]);
    icuBedId = icuWard.beds[0].id;
    await prisma.bed.update({ where: { id: icuBedId }, data: { status: 'OCCUPIED' } });

    const [surgeon, otherSurgeon, anaesthetist, icu, physician, clinic, emergency, legacy] = await Promise.all([
      makeDoctor('SURGEON', ['INPATIENT', 'OT']),
      makeDoctor('SURGEON', ['INPATIENT', 'OT']),
      makeDoctor('ANAESTHETIST', ['OT', 'ICU']),
      makeDoctor('INTENSIVIST', ['INPATIENT', 'ICU']),
      makeDoctor('PHYSICIAN', ['INPATIENT']),
      makeDoctor('CLINIC', []),
      makeDoctor('EMERGENCY', ['EMERGENCY', 'INPATIENT']),
      makeDoctor(null, []),
    ]);
    doctors = { surgeon, otherSurgeon, anaesthetist, icu, physician, clinic, emergency, legacy };

    const now = Date.now();
    const asSurgeon = { userId: surgeon.userId, role: 'SURGEON' };
    const other = { userId: otherSurgeon.userId, role: 'SURGEON' };
    const gas = { userId: anaesthetist.userId, role: 'ANESTHETIST' };
    await Promise.all([
      makeSurgery('Mine', surgeon.doctorId, now, [asSurgeon, gas]),
      makeSurgery('Requested, no surgeon', surgeon.doctorId, now, []),
      makeSurgery('Cancelled', surgeon.doctorId, now, [asSurgeon], 'CANCELLED'),
      makeSurgery('Tomorrow', surgeon.doctorId, now + DAY, [asSurgeon]),
      makeSurgery('Not mine', otherSurgeon.doctorId, now, [other, gas]),
      // Requested by the surgeon but given to someone else
      makeSurgery('Handed over', surgeon.doctorId, now, [other, gas]),
    ]);
    const [icuPatient] = await Promise.all([
      makeAdmission('InIcu', icu.doctorId, icuBedId),
      makeAdmission('Ward', physician.doctorId),
      makeAdmission('Seen', physician.doctorId).then((a) =>
        prisma.doctorRound.create({ data: { admissionId: a.id, doctorId: physician.doctorId, progressNote: 'Stable' } })
      ),
    ]);
    await prisma.iCUFlowsheet.create({
      data: {
        encounterId: icuPatient.encounterId,
        recordedById: icu.userId,
        vitalSigns: { preliminaryAcuityIndicator: { riskCategory: 'HIGH' }, criticalAlarms: ['CRITICAL HYPOXEMIA'] },
      },
    });
  }, 90_000);

  it('gives a surgeon only their own surgeries, first on the page', async () => {
    const day = await myDay('surgeon');
    expect(day.ids.slice(0, 2)).toEqual(['surgery', 'ipd']);
    expect(day.ids).not.toContain('icu');
    expect(day.card('surgery')).toMatchObject({ Today: 2, 'Not started yet': 2, 'Next 6 days': 1 });
    expect(day.list('surgery').rows.map((r: any) => r.title).sort()).toEqual(['Day Mine', 'Day Requested, no surgeon']);
    expect(day.list('surgery').rows.find((r: any) => r.title.includes('no surgeon')).detail).toContain('No surgeon chosen');
  });

  it('shows an anaesthetist their surgeries and the ones without an anaesthetist', async () => {
    const day = await myDay('anaesthetist');
    expect(day.ids.slice(0, 2)).toEqual(['surgery', 'icu']);
    expect(day.ids).not.toContain('ipd');
    expect(day.card('surgery')).toMatchObject({ Today: 3, 'No anaesthetist chosen today': 1 });
    expect(day.list('surgery').total).toBe(4);
  });

  it('shows an ICU doctor the patients in ICU beds with their latest alarms', async () => {
    const day = await myDay('icu');
    expect(day.ids.slice(0, 2)).toEqual(['icu', 'ipd']);
    expect(day.card('icu')).toEqual({ 'Patients in ICU': 1, 'With critical alarms': 1, 'No reading today': 0, 'Free ICU beds': 1 });
    expect(day.list('icu').rows).toHaveLength(1);
    expect(day.list('icu').rows[0]).toMatchObject({ title: 'Day InIcu', tone: 'critical', status: 'HIGH acuity' });
  });

  it('counts only a physician’s own inpatients', async () => {
    const day = await myDay('physician');
    expect(day.ids[0]).toBe('appointments');
    expect(day.card('ipd')).toMatchObject({ 'Under my care': 2, 'No round yet today': 1 });
    expect(day.card('ipd')).not.toHaveProperty('Free beds');
    expect(day.lists).toEqual([]);
  });

  it('puts the ER first for an emergency doctor and shows free beds', async () => {
    const day = await myDay('emergency');
    expect(day.ids.slice(0, 2)).toEqual(['emergency', 'ipd']);
    expect(day.card('ipd')).toMatchObject({ 'Under my care': 0, 'Free beds': 4 });
  });

  it('keeps a clinic doctor on OPD work only', async () => {
    const day = await myDay('clinic');
    expect(day.ids).toEqual(['appointments', 'queue', 'opd']);
    expect(day.lists).toEqual([]);
  });

  it('leaves the dashboard of a doctor without a type as it was', async () => {
    const day = await myDay('legacy');
    expect(day.ids).toEqual(['appointments', 'emergency', 'queue', 'opd', 'ipd']);
    expect(day.card('ipd')).toMatchObject({ 'Currently admitted': 3, 'Free beds (ready)': 4 });
    expect(day.lists).toEqual([]);
  });

  it("counts only the doctor's own patients in the queue badge", async () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    for (const [i, who] of ['clinic', 'clinic', 'surgeon'].entries()) {
      const { patientId } = await makeEncounter(`Badge${i}`);
      await prisma.queue.create({
        data: {
          tenantId,
          branchId,
          departmentId,
          patientId,
          doctorId: doctors[who].doctorId,
          queueNumber: `B-${i}`,
          queueDate: new Date(`${today}T00:00:00.000Z`),
          status: 'WAITING',
          checkInTime: new Date(),
        },
      });
    }
    const badge = async (who: string) => {
      const res = await request(app)
        .get('/api/v1/platform/sidebar-badges')
        .set('Authorization', `Bearer ${doctors[who].token}`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body.data.queue;
    };
    expect(await badge('clinic')).toBe(2);
    expect(await badge('surgeon')).toBe(1);
    // A doctor without a type still sees the whole branch
    expect(await badge('legacy')).toBe(3);
  });

  it('keeps sections it does not know about, at the end', () => {
    expect(orderSections([{ id: 'radiology' }, { id: 'opd' }, { id: 'surgery' }], 'SURGEON').map((s) => s.id)).toEqual([
      'surgery',
      'opd',
      'radiology',
    ]);
  });
});
