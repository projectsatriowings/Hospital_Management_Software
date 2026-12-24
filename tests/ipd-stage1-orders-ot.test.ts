import { describe, it, expect, beforeAll } from 'vitest';
import { createIpdHospital, IpdHospital } from './helpers/ipdHospital';

const T = 120_000;
const WHO_CHECKLIST = {
  patientIdentityConfirmed: true, surgicalSiteMarked: true, anaesthesiaMachineCheckComplete: true,
  pulseOximeterFunctioning: true, knownAllergiesReviewed: true, difficultAirwayAssessed: true,
  bloodLossRiskAssessed: true, teamIntroduced: true, verbalConfirmationPatientSiteProcedure: true,
  anticipatedCriticalEventsReviewed: true, antibioticProphylaxisGiven: true, essentialImagingDisplayed: true,
  procedureNameRecorded: true, instrumentNeedleSpongeCountComplete: true, specimenLabeledCorrectly: true,
  equipmentIssuesIdentified: false, keyConcernsForRecoveryReviewed: true,
};

describe('IPD Stage 1: Scenario D (lab, radiology) and Scenario E (OT)', () => {
  let h: IpdHospital;
  let wardId: string;
  let admission: any;
  let oldVisitId: string;
  let theatreId: string;
  let anaesthetist: { userId: string };

  const visit = (patientId: string, type: string, status: string) =>
    h.prisma.encounter.create({
      data: {
        tenantId: h.tenantId, hospitalId: h.hospitalId, branchId: h.branchId, departmentId: h.departmentId,
        doctorId: h.doctorId, patientId, type, status,
      },
    });
  const linesOf = async (module: string, encounterId = admission.encounterId) =>
    (await h.billLines(encounterId)).filter((l) => l.sourceModule === module);

  const otLines = async (kind: 'procedure' | 'implant') =>
    (await h.billLines(admission.encounterId)).filter(
      (l) => l.sourceModule === 'IPD' && !l.sourceRefId?.startsWith('ipd-') &&
        l.sourceRefId?.startsWith('ot-implant:') === (kind === 'implant')
    );

  beforeAll(async () => {
    h = await createIpdHospital('ord');
    wardId = (await h.newWard('GENERAL')).id;
    const patient = await h.newPatient();
    oldVisitId = (await visit(patient.id, 'OPD', 'IN_PROGRESS')).id;
    admission = await h.admit(patient.id, await h.newBed(wardId, 'REGULAR', 500));
    anaesthetist = await h.login('Doctor');
    const theatre = await h.admin.call('post', '/ot/theatres', { name: 'OT 1', code: `OT-${h.suffix}` });
    theatreId = theatre.body.data.id;
  }, T);

  it('a lab order of an inpatient is billed on the stay even when the screen sends an old visit', async () => {
    const order = await h.doctor.call('post', '/laboratory/orders', {
      patientId: admission.patientId, encounterId: oldVisitId, doctorId: h.doctorId,
      tests: [{ testName: 'Serum Potassium', testCode: 'K', price: 200 }], idempotencyKey: `lab-${h.suffix}`,
    });
    expect(order.status, JSON.stringify(order.body)).toBe(201);
    const saved = await h.prisma.investigationOrder.findFirst({
      where: { patientId: admission.patientId }, include: { items: true },
    });
    expect(saved!.encounterId).toBe(admission.encounterId);
    expect((await linesOf('LAB')).map((l) => l.lineTotal)).toEqual([200]);
    expect(await h.billLines(oldVisitId)).toEqual([]);

    // The same request sent twice is one order and one charge
    await h.doctor.call('post', '/laboratory/orders', {
      patientId: admission.patientId, doctorId: h.doctorId,
      tests: [{ testName: 'Serum Potassium', testCode: 'K', price: 200 }], idempotencyKey: `lab-${h.suffix}`,
    });
    expect(await linesOf('LAB')).toHaveLength(1);

    const sample = await h.lab.call('post', '/laboratory/samples/collect', { orderItemId: saved!.items[0].id });
    expect(sample.status, JSON.stringify(sample.body)).toBeLessThan(300);
    const sampleRow = await h.prisma.labSample.findFirst({ where: { orderItemId: saved!.items[0].id } });
    const result = await h.lab.call('post', `/laboratory/samples/${sampleRow!.id}/results`, {
      results: [{ parameter: 'Potassium', numericValue: 7.2, unit: 'mmol/L', isCritical: true, flag: 'CRITICAL_HIGH' }],
    });
    expect(result.status, JSON.stringify(result.body)).toBeLessThan(300);

    // A critical value nobody acknowledged blocks the discharge
    const clearance = () => h.doctor.call('get', `/ipd/admissions/${admission.id}/billing-clearance`);
    const codes = (res: any) => res.body.data.blockers.map((b: any) => b.code);
    expect(codes(await clearance())).toContain('CRITICAL_RESULTS_PENDING');
    const alert = await h.prisma.criticalResult.findFirst({ where: { patientId: admission.patientId } });
    const ack = await h.lab.call('post', `/laboratory/critical-results/${alert!.id}/acknowledge`, { notes: 'Calcium gluconate given' });
    expect(ack.status, JSON.stringify(ack.body)).toBeLessThan(300);
    expect(codes(await clearance())).not.toContain('CRITICAL_RESULTS_PENDING');

    const valid = await h.admin.call('post', `/laboratory/samples/${sampleRow!.id}/validate`, {});
    expect(valid.status, JSON.stringify(valid.body)).toBeLessThan(300);
    expect((await h.prisma.labSample.findUnique({ where: { id: sampleRow!.id } }))!.status).toBe('VERIFIED');
  }, T);

  it('a radiology order uses the catalog price and is billed on the stay', async () => {
    const category = await h.prisma.diagnosticCategory.create({
      data: { tenantId: h.tenantId, name: 'Radiology', type: 'RADIOLOGY' },
    });
    await h.prisma.diagnosticService.create({
      data: { tenantId: h.tenantId, categoryId: category.id, name: 'Chest X-Ray PA', code: `CXR-${h.suffix}`, price: 450 },
    });
    const order = await h.doctor.call('post', '/radiology/orders', {
      patientId: admission.patientId, encounterId: oldVisitId, items: [{ testName: 'Chest X-Ray PA' }],
    });
    expect(order.status, JSON.stringify(order.body)).toBe(201);
    expect((await linesOf('RADIOLOGY')).map((l) => l.lineTotal)).toEqual([450]);

    const study = await h.prisma.radiologyStudy.findFirst({ where: { tenantId: h.tenantId, patientId: admission.patientId } });
    const steps: Array<[string, object]> = [
      ['perform', {}],
      ['report', { findings: 'Clear lung fields', impression: 'Normal study', noImageAttestation: true }],
    ];
    if (study!.status !== 'SCHEDULED') {
      const sch = await h.admin.call('patch', `/radiology/studies/${study!.id}/schedule`, { scheduledTime: new Date().toISOString() });
      expect(sch.status, JSON.stringify(sch.body)).toBe(200);
    }
    for (const [step, body] of steps) {
      const res = await h.admin.call('post', `/radiology/studies/${study!.id}/${step}`, body);
      expect(res.status, `${step} ${JSON.stringify(res.body)}`).toBeLessThan(300);
    }
    expect(await linesOf('RADIOLOGY')).toHaveLength(1);
  }, T);

  it('an outpatient order stays on the outpatient visit', async () => {
    const patient = await h.newPatient();
    const opd = await visit(patient.id, 'OPD', 'IN_PROGRESS');
    const res = await h.doctor.call('post', '/laboratory/orders', {
      patientId: patient.id, encounterId: opd.id, doctorId: h.doctorId, tests: [{ testName: 'CBC', price: 300 }],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect((await h.billLines(opd.id)).map((l) => l.lineTotal)).toEqual([300]);
  }, T);

  it('two active stays are never guessed between, and a wrong patient visit is refused', async () => {
    const patient = await h.newPatient();
    const stays: any[] = [];
    // Older data can hold two active stays; the screens cannot create this any more
    for (let i = 0; i < 2; i++) {
      const enc = await visit(patient.id, 'IPD', 'IN_PROGRESS');
      stays.push(
        await h.prisma.admission.create({
          data: {
            tenantId: h.tenantId, hospitalId: h.hospitalId, branchId: h.branchId, patientId: patient.id, encounterId: enc.id,
            admissionNumber: `ADM-T${i}-${h.suffix}`, admissionType: 'PLANNED', admissionSource: 'DIRECT',
            departmentId: h.departmentId, admittingDocId: h.doctorId, attendingDocId: h.doctorId, status: 'ADMITTED',
          },
        })
      );
    }
    const order = (encounterId?: string) =>
      h.doctor.call('post', '/laboratory/orders', {
        patientId: patient.id, encounterId, doctorId: h.doctorId, tests: [{ testName: 'CBC', price: 300 }],
      });
    const unclear = await order();
    expect(unclear.status).toBe(409);
    expect(unclear.body.error.code).toBe('AMBIGUOUS_ACTIVE_ADMISSION');
    const clear = await order(stays[1].encounterId);
    expect(clear.status, JSON.stringify(clear.body)).toBe(201);
    expect(await h.billLines(stays[1].encounterId)).toHaveLength(1);
    expect(await h.billLines(stays[0].encounterId)).toHaveLength(0);

    const stranger = await h.newPatient();
    const wrong = await h.doctor.call('post', '/laboratory/orders', {
      patientId: stranger.id, encounterId: admission.encounterId, doctorId: h.doctorId, tests: [{ testName: 'CBC', price: 300 }],
    });
    expect(wrong.status).toBeGreaterThanOrEqual(400);
    expect(wrong.status).toBeLessThan(500);
  }, T);

  const book = async (hoursAhead: number, extra: object) => {
    const start = Date.now() + hoursAhead * 3_600_000;
    const res = await h.doctor.call('post', '/ot/schedules', {
      patientId: admission.patientId, procedureName: 'Appendicectomy', otId: theatreId,
      surgeonUserId: h.doctor.userId, anaesthetistUserId: anaesthetist.userId, anaesthesiaType: 'GENERAL',
      scheduledStart: new Date(start).toISOString(), scheduledEnd: new Date(start + 3_600_000).toISOString(), ...extra,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.data;
  };
  const complete = async (scheduleId: string) => {
    let last: any;
    for (const status of ['IN_PROGRESS', 'COMPLETED']) {
      if (status === 'IN_PROGRESS') {
        const who = await h.admin.call('post', `/ot/schedules/${scheduleId}/who-checklist`, WHO_CHECKLIST);
        if (who.status >= 300) throw new Error(JSON.stringify(who.body));
      }
      last = await h.admin.call('patch', `/ot/schedules/${scheduleId}/status`, { status, allowEarlyStart: true });
      expect(last.status, `${status} ${JSON.stringify(last.body)}`).toBe(200);
    }
    return last;
  };

  it('Scenario E: a completed surgery bills its booked fee once on the stay, implants at the tariff', async () => {
    const schedule = await book(2, { procedureFee: 18_000 });
    await complete(schedule.id);
    const proc = async () => await otLines('procedure');
    expect((await proc()).map((l) => l.lineTotal)).toEqual([18_000]);
    await h.admin.call('patch', `/ot/schedules/${schedule.id}/status`, { status: 'COMPLETED' });
    expect(await proc()).toHaveLength(1);

    await h.setTariff('Titanium Mesh', 6000);
    const implant = await h.doctor.call('post', `/ot/schedules/${schedule.id}/implants`, {
      implantName: 'Titanium Mesh', quantity: 2, cost: 1500,
    });
    expect(implant.status, JSON.stringify(implant.body)).toBe(201);
    expect(implant.body.billingWarning).toBeUndefined();
    const implantLines = (await otLines('implant'));
    expect(implantLines.map((l) => l.lineTotal)).toEqual([12_000]);

    // No price set up: nothing is invented and the purchase cost is not billed
    const noPrice = await h.doctor.call('post', `/ot/schedules/${schedule.id}/implants`, { implantName: 'Unknown Screw', cost: 900 });
    expect(noPrice.status).toBe(201);
    expect(noPrice.body.billingWarning).toBeTruthy();
    expect((await otLines('implant'))).toHaveLength(1);

    const wrongPatient = await h.doctor.call('post', `/ot/schedules/${schedule.id}/implants`, {
      implantName: 'Titanium Mesh', patientId: (await h.newPatient()).id,
    });
    expect(wrongPatient.body.error.code).toBe('IMPLANT_PATIENT_MISMATCH');
  }, T);

  it('without a booked fee the tariff is used, and with neither a warning is shown instead of Rs. 5000', async () => {
    const none = await complete((await book(5, { procedureName: 'Rare Procedure' })).id);
    expect(none.body.billingWarning).toBeTruthy();
    await h.setTariff('Hernia Repair', 22_000);
    const priced = await complete((await book(8, { procedureName: 'Hernia Repair' })).id);
    expect(priced.body.billingWarning).toBeUndefined();
    const totals = (await otLines('procedure')).map((l) => l.lineTotal);
    expect(totals).toContain(22_000);
    expect(totals).not.toContain(5000);
  }, T);
});
