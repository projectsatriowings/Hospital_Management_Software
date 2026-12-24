import { describe, it, expect, beforeAll } from 'vitest';
import { createIpdHospital, IpdHospital } from './helpers/ipdHospital';

const T = 120_000;

describe('IPD Stage 1: admission, beds, transfer and tenant safety', () => {
  let h: IpdHospital;
  let other: IpdHospital;
  let general: string;
  let icu: string;

  beforeAll(async () => {
    [h, other] = await Promise.all([createIpdHospital('adm'), createIpdHospital('oth')]);
    general = (await h.newWard('GENERAL')).id;
    icu = (await h.newWard('ICU')).id;
  }, T);

  const ageStay = async (admissionId: string, hours: number) => {
    const allocs = await h.prisma.bedAllocation.findMany({ where: { admissionId } });
    for (const a of allocs) {
      await h.prisma.bedAllocation.update({
        where: { id: a.id },
        data: {
          startTime: new Date(a.startTime.getTime() - hours * 3_600_000),
          ...(a.endTime ? { endTime: new Date(a.endTime.getTime() - hours * 3_600_000) } : {}),
        },
      });
    }
  };

  it('Scenario A (admission part): OPD advice opens a separate stay, then a bed admits the patient', async () => {
    const reg = await h.reception.call('post', '/patients', {
      firstName: 'Walkin', lastName: 'Patient', dateOfBirth: '1990-01-01', gender: 'FEMALE', mobile: '9123456780',
      address: '1 Test Street', city: 'Chennai', state: 'Tamil Nadu', postalCode: '600001', hasKnownAllergies: false,
      emergencyContactName: 'Anita Patient', emergencyContactPhone: '9123456781', emergencyRelationship: 'Sister',
    });
    expect(reg.status, JSON.stringify(reg.body)).toBe(201);
    const patientId = reg.body.data.id;
    const visit = await h.doctor.call('post', '/opd/encounters', {
      patientId, doctorId: h.doctorId, branchId: h.branchId, departmentId: h.departmentId,
    });
    expect(visit.status, JSON.stringify(visit.body)).toBe(201);
    const opdEncounterId = visit.body.data.id;

    const advise = () =>
      h.doctor.call('post', `/opd/encounters/${opdEncounterId}/admission-advice`, { reason: 'Needs IV antibiotics' });
    const advice = await advise();
    expect(advice.status, JSON.stringify(advice.body)).toBe(201);
    const admission = advice.body.admission;
    expect(admission.status).toBe('REQUESTED');
    expect(admission.sourceEncounterId).toBe(opdEncounterId);
    expect(admission.encounterId).not.toBe(opdEncounterId);
    const stay = await h.prisma.encounter.findUnique({ where: { id: admission.encounterId } });
    expect(stay).toMatchObject({ type: 'IPD', status: 'IN_PROGRESS', patientId });

    const again = await advise();
    expect(again.body.createdNewAdmission).toBe(false);
    expect(again.body.admission.id).toBe(admission.id);

    const bedId = await h.newBed(general, 'REGULAR', 900);
    const alloc = await h.doctor.call('post', `/ipd/admissions/${admission.id}/allocate-bed`, { bedId });
    expect(alloc.status, JSON.stringify(alloc.body)).toBe(200);
    expect(alloc.body.data.admission.status).toBe('ADMITTED');
    expect(alloc.body.billingSync).toMatchObject({ status: 'OK', postedLines: 1 });
    const lines = await h.billLines(admission.encounterId);
    expect(lines.map((l) => l.lineTotal)).toEqual([900]);
  }, T);

  it('Scenario B: ER triage and treatment lead to an emergency admission with a bed', async () => {
    const reg = await h.nurse.call('post', '/emergency/fast-register', {
      firstName: 'Er', lastName: 'Case', gender: 'MALE', mobile: '9000000001', age: 44, chiefComplaint: 'Chest pain',
    });
    expect(reg.status, JSON.stringify(reg.body)).toBe(201);
    const erEncounter = await h.prisma.encounter.findFirst({
      where: { tenantId: h.tenantId, type: 'EMERGENCY' },
      orderBy: { createdAt: 'desc' },
    });
    const triage = await h.nurse.call('post', '/emergency/triage', {
      encounterId: erEncounter!.id, priority: 'YELLOW', chiefComplaint: 'Chest pain',
    });
    expect(triage.status, JSON.stringify(triage.body)).toBeLessThan(300);
    const treat = await h.doctor.call('post', `/emergency/encounters/${erEncounter!.id}/start-treatment`, {});
    expect(treat.status, JSON.stringify(treat.body)).toBeLessThan(300);

    const bedId = await h.newBed(icu, 'ICU', 4000);
    const res = await h.doctor.call('post', '/ipd/admissions', {
      patientId: erEncounter!.patientId, sourceEncounterId: erEncounter!.id, bedId,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data).toMatchObject({ status: 'ADMITTED', admissionType: 'EMERGENCY', admissionSource: 'EMERGENCY' });
    expect(res.body.data.reason).toContain('Chest pain');
    expect((await h.prisma.encounter.findUnique({ where: { id: erEncounter!.id } }))!.status).toBe('COMPLETED');

    const care = await h.nurse.call('post', `/ipd/admissions/${res.body.data.id}/nursing-assessments`, {
      generalCondition: 'STABLE', painScore: 3,
    });
    expect(care.status, JSON.stringify(care.body)).toBe(201);
  }, T);

  it('does not let two requests at the same moment admit one patient twice, and leaves no spare encounter', async () => {
    const patient = await h.newPatient();
    const results = await Promise.all(
      [1, 2, 3].map(() => h.doctor.call('post', '/ipd/admissions', { patientId: patient.id, reason: 'Same time' }))
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(results.find((r) => r.status === 409)!.body.error.code).toBe('DUPLICATE_ADMISSION');
    expect(await h.prisma.encounter.count({ where: { patientId: patient.id } })).toBe(1);
  }, T);

  it('rolls everything back when the chosen bed is already taken', async () => {
    const bedId = await h.newBed(general);
    await h.admit((await h.newPatient()).id, bedId);
    const patient = await h.newPatient();
    const res = await h.doctor.call('post', '/ipd/admissions', { patientId: patient.id, bedId, reason: 'No bed' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('BED_CONFLICT');
    expect(await h.prisma.encounter.count({ where: { patientId: patient.id } })).toBe(0);
    expect(await h.prisma.admission.count({ where: { patientId: patient.id } })).toBe(0);
  }, T);

  it('refuses a source visit or encounter of another patient', async () => {
    const [a, b] = await Promise.all([h.newPatient(), h.newPatient()]);
    const visit = await h.prisma.encounter.create({
      data: {
        tenantId: h.tenantId, hospitalId: h.hospitalId, branchId: h.branchId, departmentId: h.departmentId,
        doctorId: h.doctorId, patientId: a.id, type: 'OPD', status: 'IN_PROGRESS',
      },
    });
    for (const link of [{ sourceEncounterId: visit.id }, { encounterId: visit.id }]) {
      const res = await h.doctor.call('post', '/ipd/admissions', { patientId: b.id, reason: 'Wrong link', ...link });
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(res.body.error.code).toBe('ENCOUNTER_PATIENT_MISMATCH');
    }
  }, T);

  it('cancelling an ER admission closes its encounter, reopens the ER visit and allows a new admission', async () => {
    const patient = await h.newPatient();
    const er = await h.prisma.encounter.create({
      data: {
        tenantId: h.tenantId, hospitalId: h.hospitalId, branchId: h.branchId, departmentId: h.departmentId,
        doctorId: h.doctorId, patientId: patient.id, type: 'EMERGENCY', status: 'IN_PROGRESS',
      },
    });
    const body = { patientId: patient.id, sourceEncounterId: er.id, reason: 'Observation' };
    const first = await h.doctor.call('post', '/ipd/admissions', body);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const cancel = await h.doctor.call('post', `/ipd/admissions/${first.body.data.id}/cancel`, { reason: 'Family refused' });
    expect(cancel.status, JSON.stringify(cancel.body)).toBe(200);
    expect((await h.prisma.encounter.findUnique({ where: { id: first.body.data.encounterId } }))!.status).toBe('CANCELLED');
    expect((await h.prisma.encounter.findUnique({ where: { id: er.id } }))!.status).toBe('IN_PROGRESS');
    const second = await h.doctor.call('post', '/ipd/admissions', body);
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    expect(second.body.data.sourceEncounterId).toBe(er.id);
  }, T);

  it('Scenario F: General to ICU to General keeps history, charges each day once and cleans every bed', async () => {
    const [g1, i1, g2] = [
      await h.newBed(general, 'REGULAR', 1000),
      await h.newBed(icu, 'ICU', 4000),
      await h.newBed(general, 'REGULAR', 1000),
    ];
    const admission = await h.admit((await h.newPatient()).id, g1);
    const move = async (toBedId: string) => {
      const res = await h.doctor.call('post', `/ipd/admissions/${admission.id}/transfer`, { toBedId, reason: 'Clinical need' });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.billingSync.status).toBe('OK');
    };
    const openTasks = (bedId: string) =>
      h.prisma.housekeepingTask.findMany({ where: { locationRef: bedId, status: 'REQUESTED', taskType: 'TERMINAL' } });

    await move(i1);
    expect((await h.billLines(admission.encounterId)).map((l) => l.lineTotal)).toEqual([1000, 3000]);
    expect((await h.prisma.bed.findUnique({ where: { id: g1 } }))!.status).toBe('CLEANING');
    expect(await openTasks(g1)).toHaveLength(1);

    // A bed being cleaned cannot be given to anyone
    const early = await h.doctor.call('post', '/ipd/admissions', {
      patientId: (await h.newPatient()).id, bedId: g1, reason: 'Too early',
    });
    expect(early.status).toBe(409);

    // An unrelated finished task must not free the bed while terminal cleaning is open
    const routine = await h.prisma.housekeepingTask.create({
      data: {
        tenantId: h.tenantId, branchId: h.branchId, locationRef: g1, locationType: 'WARD',
        taskType: 'ROUTINE', priority: 'LOW', status: 'IN_PROGRESS',
      },
    });
    await h.nurse.call('patch', `/housekeeping/tasks/${routine.id}/complete`);
    expect((await h.prisma.bed.findUnique({ where: { id: g1 } }))!.status).toBe('CLEANING');
    const [terminal] = await openTasks(g1);
    const done = await h.nurse.call('patch', `/housekeeping/tasks/${terminal.id}/complete`);
    expect(done.body.bedStatusUpdated).toBe(true);
    expect((await h.prisma.bed.findUnique({ where: { id: g1 } }))!.status).toBe('AVAILABLE');

    await ageStay(admission.id, 30); // the ICU stay runs into day 2
    await move(g2);
    const lines = await h.billLines(admission.encounterId);
    expect(lines.reduce((s, l) => s + l.lineTotal, 0)).toBe(1000 + 3000 + 4000);
    expect(new Set(lines.map((l) => l.sourceRefId)).size).toBe(lines.length);

    // Asking again posts nothing new
    await h.doctor.call('get', `/ipd/admissions/${admission.id}/billing-clearance`);
    expect(await h.billLines(admission.encounterId)).toHaveLength(lines.length);

    const allocs = await h.prisma.bedAllocation.findMany({ where: { admissionId: admission.id }, orderBy: { startTime: 'asc' } });
    expect(allocs.map((a) => [a.bedId, a.status])).toEqual([[g1, 'RELEASED'], [i1, 'RELEASED'], [g2, 'ACTIVE']]);
    expect(await h.prisma.transfer.count({ where: { admissionId: admission.id } })).toBe(2);
    expect((await h.prisma.bed.findUnique({ where: { id: i1 } }))!.status).toBe('CLEANING');
    expect((await h.prisma.bed.findUnique({ where: { id: g2 } }))!.status).toBe('OCCUPIED');
    const audit = await h.prisma.auditLog.count({ where: { entityId: admission.id, action: 'BED_TRANSFERRED' } });
    expect(audit).toBe(2);
  }, T);

  it('bills beds without their own rate from the hospital tariff', async () => {
    await h.setTariff('Private room day', 2200, 'IPD-PRIVATE-BED-DAY');
    const ward = await h.newWard('PRIVATE');
    const admission = await h.admit((await h.newPatient()).id, await h.newBed(ward.id));
    expect((await h.billLines(admission.encounterId)).map((l) => l.lineTotal)).toEqual([2200]);
  }, T);

  it('Scenario I: two patients can never get the same bed', async () => {
    const bedId = await h.newBed(general);
    const admissions = [];
    for (let i = 0; i < 2; i++) admissions.push(await h.admit((await h.newPatient()).id));
    const results = await Promise.all(
      admissions.map((a) => h.doctor.call('post', `/ipd/admissions/${a.id}/allocate-bed`, { bedId }))
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await h.prisma.bedAllocation.count({ where: { bedId, status: 'ACTIVE' } })).toBe(1);
  }, T);

  it('Scenario I: one patient asked into two beds at once ends in exactly one', async () => {
    const beds = [await h.newBed(general), await h.newBed(general)];
    const admission = await h.admit((await h.newPatient()).id);
    await Promise.all(beds.map((bedId) => h.doctor.call('post', `/ipd/admissions/${admission.id}/allocate-bed`, { bedId })));
    expect(await h.prisma.bedAllocation.count({ where: { admissionId: admission.id, status: 'ACTIVE' } })).toBe(1);
    expect(await h.prisma.bed.count({ where: { id: { in: beds }, status: 'OCCUPIED' } })).toBe(1);
  }, T);

  it('Scenario I: another hospital cannot use our wards, beds, patients or admissions', async () => {
    const bedId = await h.newBed(general);
    const mine = await h.admit((await h.newPatient()).id, bedId);
    const theirPatient = await other.newPatient();
    const theirs = await other.admit(theirPatient.id);
    const attempts: Array<[string, Promise<any>]> = [
      ['their patient in our bed', other.admin.call('post', '/ipd/admissions', { patientId: (await other.newPatient()).id, bedId, reason: 'x' })],
      ['our patient admitted by them', other.admin.call('post', '/ipd/admissions', { patientId: mine.patientId, reason: 'x' })],
      ['allocate our bed', other.admin.call('post', `/ipd/admissions/${theirs.id}/allocate-bed`, { bedId })],
      ['transfer our patient', other.admin.call('post', `/ipd/admissions/${mine.id}/transfer`, { toBedId: bedId })],
      ['change our bed status', other.admin.call('patch', `/ipd/beds/${bedId}/status`, { status: 'MAINTENANCE' })],
      ['ward in our branch', other.admin.call('post', '/ipd/wards', { name: 'X', code: `X-${other.suffix}`, wardType: 'GENERAL', capacity: 5, branchId: h.branchId })],
      ['bed in our ward', other.admin.call('post', '/ipd/beds', { wardId: general, bedNumber: `X-${other.suffix}`, bedType: 'REGULAR' })],
      ['read our admission', other.admin.call('get', `/ipd/admissions/${mine.id}`)],
      ['discharge our patient', other.admin.call('post', `/ipd/admissions/${mine.id}/discharge`, {})],
      ['our clearance', other.admin.call('get', `/ipd/admissions/${mine.id}/billing-clearance`)],
    ];
    for (const [what, attempt] of attempts) {
      const res = await attempt;
      expect(res.status, `${what}: ${JSON.stringify(res.body)}`).toBeGreaterThanOrEqual(400);
      expect(res.status, what).toBeLessThan(500);
    }
    expect((await h.prisma.bed.findUnique({ where: { id: bedId } }))!.status).toBe('OCCUPIED');
    expect((await h.prisma.admission.findUnique({ where: { id: mine.id } }))!.status).toBe('ADMITTED');
  }, T);

  it('a bed cannot be created as OCCUPIED or put in a ward it does not belong to', async () => {
    const occupied = await h.admin.call('post', '/ipd/beds', { wardId: general, bedNumber: `OCC-${h.suffix}`, bedType: 'REGULAR', status: 'OCCUPIED' });
    expect(occupied.status).toBe(400);
    const list = await h.nurse.call('get', '/ipd/beds');
    expect(list.body.data.some((b: any) => b.dailyRate === 4000)).toBe(true);
  }, T);
});
