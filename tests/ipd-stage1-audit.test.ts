import { describe, it, expect, beforeAll } from 'vitest';
import { createIpdHospital, IpdHospital, FIVE_RIGHTS } from './helpers/ipdHospital';

/**
 * Post-implementation audit of IPD Stage 1. These cases were not covered by the Stage 1 tests:
 * two people doing the same thing at the same moment, a repeated save, and doses after the first day.
 */
const T = 180_000;
const PRICE = 10;

const WHO_CHECKLIST = Object.fromEntries(
  [
    'patientIdentityConfirmed', 'surgicalSiteMarked', 'anaesthesiaMachineCheckComplete', 'pulseOximeterFunctioning',
    'knownAllergiesReviewed', 'difficultAirwayAssessed', 'bloodLossRiskAssessed', 'teamIntroduced',
    'verbalConfirmationPatientSiteProcedure', 'anticipatedCriticalEventsReviewed', 'antibioticProphylaxisGiven',
    'essentialImagingDisplayed', 'procedureNameRecorded', 'instrumentNeedleSpongeCountComplete',
    'specimenLabeledCorrectly', 'equipmentIssuesIdentified', 'keyConcernsForRecoveryReviewed',
  ].map((k) => [k, k !== 'equipmentIssuesIdentified'])
);

const sum = (rows: Array<{ lineTotal: number }>) => rows.reduce((s, r) => s + r.lineTotal, 0);

describe('Audit A: pharmacy and MAR', () => {
  let h: IpdHospital;
  let wardId: string;
  let locationId: string;
  let productId: string;
  let batchId: string;

  beforeAll(async () => {
    h = await createIpdHospital('auda');
    wardId = (await h.newWard('GENERAL')).id;
    const [category, unit, location] = await Promise.all([
      h.prisma.productCategory.create({ data: { tenantId: h.tenantId, name: 'Medicines' } }),
      h.prisma.unit.create({ data: { tenantId: h.tenantId, name: `Tablet-${h.suffix}` } }),
      h.prisma.inventoryLocation.create({
        data: { tenantId: h.tenantId, hospitalId: h.hospitalId, branchId: h.branchId, name: 'Pharmacy', type: 'PHARMACY' },
      }),
    ]);
    locationId = location.id;
    productId = (
      await h.prisma.product.create({
        data: {
          tenantId: h.tenantId, name: 'Amoxicillin 500mg', code: `AMX-${h.suffix}`, categoryId: category.id,
          unitId: unit.id, strength: '500mg',
        },
      })
    ).id;
    batchId = (
      await h.prisma.inventoryBatch.create({
        data: {
          tenantId: h.tenantId, productId, locationId, batchNumber: `B-${h.suffix}`,
          expiryDate: new Date(Date.now() + 365 * 86_400_000), purchaseRate: 4, mrp: 12, sellingRate: PRICE, availableQty: 500,
        },
      })
    ).id;
  }, T);

  const startOrder = async () => {
    const admission = await h.admit((await h.newPatient()).id, await h.newBed(wardId, 'REGULAR', 500));
    const res = await h.doctor.call('post', `/ipd/admissions/${admission.id}/medication-orders`, {
      medicationName: 'Amoxicillin 500mg', dose: '500mg', frequency: 'TID', route: 'ORAL',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return { admission, orderId: res.body.data.id as string };
  };
  const dispense = (prescriptionId: string, quantity: number, headers?: Record<string, string>) =>
    h.pharmacist.call('post', '/pharmacy/dispense', { prescriptionId, locationId, items: [{ productId, quantity }] }, headers);
  const give = (id: string, extra: object = {}) =>
    h.nurse.call('post', `/ipd/mar/${id}/administer`, { status: 'GIVEN', ...FIVE_RIGHTS, ...extra });
  const stock = async () => (await h.prisma.inventoryBatch.findUnique({ where: { id: batchId } }))!.availableQty;
  const drugLines = async (encounterId: string) =>
    (await h.billLines(encounterId)).filter((l) => l.sourceModule === 'PHARMACY');

  it('every one of the 5 Rights is required and is kept with the nurse and time', async () => {
    const { orderId } = await startOrder();
    expect((await dispense(orderId, 3)).status).toBe(201);
    for (const right of Object.keys(FIVE_RIGHTS)) {
      const res = await give(orderId, { [right]: false });
      expect(res.status, right).toBe(400);
    }
    expect(await h.prisma.medicationAdministration.count({ where: { orderId, status: 'GIVEN' } })).toBe(0);
    const ok = await give(orderId);
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const dose = await h.prisma.medicationAdministration.findUnique({ where: { id: ok.body.data.id } });
    expect(dose).toMatchObject({ status: 'GIVEN', nurseId: h.nurse.userId });
    expect(dose!.actualTime).toBeTruthy();
    const log = await h.prisma.auditLog.findFirst({ where: { action: 'MAR_ADMINISTRATION', entityId: dose!.id } });
    expect(log!.userId).toBe(h.nurse.userId);
    expect((log!.after as any).verifiedRights).toEqual(FIVE_RIGHTS);
  }, T);

  it('a double click on Dispense (same request key, same moment) takes stock and bills once', async () => {
    const { admission, orderId } = await startOrder();
    const before = await stock();
    const key = { 'Idempotency-Key': `dbl-${orderId}` };
    const results = await Promise.all([dispense(orderId, 1, key), dispense(orderId, 1, key)]);
    const seen = { statuses: results.map((r) => r.status), taken: before - (await stock()), billed: sum(await drugLines(admission.encounterId)) };
    expect(seen).toMatchObject({ taken: 1, billed: PRICE });
  }, T);

  it('two pharmacists dispensing the full order at the same moment cannot both succeed', async () => {
    const { admission, orderId } = await startOrder();
    const before = await stock();
    const results = await Promise.all([dispense(orderId, 3), dispense(orderId, 3)]);
    const seen = { statuses: results.map((r) => r.status), taken: before - (await stock()), billed: sum(await drugLines(admission.encounterId)) };
    expect(seen).toMatchObject({ taken: 3, billed: 3 * PRICE });
  }, T);

  it('doses beyond what the pharmacy dispensed are refused, also after the first day is finished', async () => {
    const { admission, orderId } = await startOrder();
    expect((await dispense(orderId, 3)).status).toBe(201);
    for (let i = 0; i < 3; i++) expect((await give(orderId)).status).toBe(201);
    // The "add a dose" button on the chart, used from the second day on
    const extra = await give(orderId, { allowFreshDose: true });
    const given = await h.prisma.medicationAdministration.count({ where: { orderId, status: 'GIVEN' } });
    const billed = (await drugLines(admission.encounterId)).reduce((s, l) => s + l.quantity, 0);
    expect({ status: extra.status, given, billed }).toEqual({ status: 409, given: 3, billed: 3 });
  }, T);

  it('an OPD medicine continued in the ward is billed on the stay when dispensed after admission', async () => {
    const patient = await h.newPatient();
    const opd = await h.prisma.encounter.create({
      data: {
        tenantId: h.tenantId, hospitalId: h.hospitalId, branchId: h.branchId, departmentId: h.departmentId,
        doctorId: h.doctorId, patientId: patient.id, type: 'OPD', status: 'IN_PROGRESS',
      },
    });
    const rx = await h.prisma.prescription.create({
      data: {
        tenantId: h.tenantId, encounterId: opd.id, patientId: patient.id, doctorId: h.doctorId, status: 'SIGNED',
        items: { create: [{ medicationName: 'Amoxicillin 500mg', dosage: '500mg', route: 'ORAL', frequency: 'BD', duration: '1 day', quantity: 2 }] },
      },
    });
    const res = await h.doctor.call('post', '/ipd/admissions', {
      patientId: patient.id, sourceEncounterId: opd.id, bedId: await h.newBed(wardId, 'REGULAR', 500), reason: 'Observation',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const admission = res.body.data;
    expect(await h.prisma.medicationOrder.count({ where: { admissionId: admission.id } })).toBe(1);

    const done = await dispense(rx.id, 2);
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    const clearance = await h.doctor.call('get', `/ipd/admissions/${admission.id}/billing-clearance`);
    expect({
      onStay: sum(await drugLines(admission.encounterId)),
      onOpdVisit: sum(await drugLines(opd.id)),
      dueShownAtDischarge: clearance.body.data.outstandingAmount,
    }).toEqual({ onStay: 2 * PRICE, onOpdVisit: 0, dueShownAtDischarge: 500 + 2 * PRICE });
  }, T);
});

describe('Audit B, C, D: orders, OT and bed charges', () => {
  let h: IpdHospital;
  let wardId: string;
  let anaesthetist: { userId: string };
  let theatres: string[];

  beforeAll(async () => {
    h = await createIpdHospital('audb');
    wardId = (await h.newWard('GENERAL')).id;
    anaesthetist = await h.login('Doctor');
    theatres = [];
    for (let i = 1; i <= 2; i++) {
      const res = await h.admin.call('post', '/ot/theatres', { name: `OT ${i}`, code: `OT${i}-${h.suffix}` });
      theatres.push(res.body.data.id);
    }
    await h.setTariff('Titanium Mesh', 6000);
    // The first order of a new hospital also creates its price codes; do that before testing two at once
    const first = await stay();
    expect((await labOrder(first, 'CBC', 300)).status).toBe(201);
    expect((await scanOrder(first, 'USG Abdomen', 900)).status).toBe(201);
  }, T);

  const stay = async (rate = 1000) => h.admit((await h.newPatient()).id, await h.newBed(wardId, 'REGULAR', rate));
  const billsOf = (encounterId: string) =>
    h.prisma.bill.findMany({ where: { encounterId, status: { not: 'CANCELLED' } }, include: { items: true } });
  const labOrder = (admission: any, testName: string, price: number, key?: string) =>
    h.doctor.call('post', '/laboratory/orders', {
      patientId: admission.patientId, doctorId: h.doctorId, tests: [{ testName, price }], idempotencyKey: key,
    });
  const scanOrder = (admission: any, testName: string, price: number, key?: string) =>
    h.doctor.call('post', '/radiology/orders', {
      patientId: admission.patientId, items: [{ testName, price }], idempotencyKey: key,
    });
  const surgery = async (admission: any, hours: number, extra: object = {}, theatre = theatres[0]) => {
    const start = Date.now() + hours * 3_600_000;
    return h.doctor.call('post', '/ot/schedules', {
      patientId: admission.patientId, procedureName: 'Hernia Repair', otId: theatre,
      surgeonUserId: h.doctor.userId, anaesthetistUserId: anaesthetist.userId, anaesthesiaType: 'GENERAL',
      scheduledStart: new Date(start).toISOString(), scheduledEnd: new Date(start + 3_600_000).toISOString(), ...extra,
    });
  };
  const setStatus = (id: string, status: string) =>
    h.admin.call('patch', `/ot/schedules/${id}/status`, { status, allowEarlyStart: true });
  const startSurgery = async (id: string) => {
    expect((await h.admin.call('post', `/ot/schedules/${id}/who-checklist`, WHO_CHECKLIST)).status).toBeLessThan(300);
    expect((await setStatus(id, 'IN_PROGRESS')).status).toBe(200);
  };

  it('B: a double click on a lab or scan order (same key, same moment) makes one order and one charge', async () => {
    const admission = await stay();
    const results = await Promise.all([
      labOrder(admission, 'CBC', 300, `l-${admission.id}`),
      labOrder(admission, 'CBC', 300, `l-${admission.id}`),
      scanOrder(admission, 'USG Abdomen', 900, `s-${admission.id}`),
      scanOrder(admission, 'USG Abdomen', 900, `s-${admission.id}`),
    ]);
    const lines = await h.billLines(admission.encounterId);
    expect({
      statuses: results.map((r) => r.status),
      lab: lines.filter((l) => l.sourceModule === 'LAB').length,
      scan: lines.filter((l) => l.sourceModule === 'RADIOLOGY').length,
      ordersFiled: await h.prisma.investigationOrder.count({ where: { encounterId: admission.encounterId } }),
    }).toMatchObject({ lab: 1, scan: 1, ordersFiled: 2 });
  }, T);

  it('B: different orders placed at the same moment all reach the total of the running bill', async () => {
    const admission = await stay();
    const results = await Promise.all([
      labOrder(admission, 'CBC', 300),
      labOrder(admission, 'LFT', 700),
      scanOrder(admission, 'USG Abdomen', 900),
    ]);
    expect(results.map((r) => r.status)).toEqual([201, 201, 201]);
    const bills = await billsOf(admission.encounterId);
    const seen = {
      lines: bills.reduce((s, b) => s + sum(b.items), 0),
      totals: bills.reduce((s, b) => s + b.grossTotal, 0),
      openBills: bills.length,
    };
    // Finalizing adds the lines up again, so the invoice itself is right even when the running total was not
    const final = await h.billing.call('post', `/billing/bills/${bills[0].id}/finalize`);
    expect(final.body.data.grossTotal).toBe(sum(bills[0].items));
    expect(seen).toEqual({ lines: 2900, totals: 2900, openBills: 1 });
  }, T);

  it('C: two people completing one surgery at the same moment bill it once', async () => {
    const admission = await stay();
    const booked = await surgery(admission, 2, { procedureFee: 18_000 });
    expect(booked.status, JSON.stringify(booked.body)).toBe(201);
    const id = booked.body.data.id;
    await startSurgery(id);
    const results = await Promise.all([setStatus(id, 'COMPLETED'), setStatus(id, 'COMPLETED')]);
    expect(results.some((r) => r.status === 200)).toBe(true);
    const lines = (await h.billLines(admission.encounterId)).filter((l) => l.sourceRefId === id);
    expect(lines.map((l) => l.lineTotal)).toEqual([18_000]);
  }, T);

  it('C: one surgery request cannot be booked twice at the same moment', async () => {
    const admission = await stay();
    const asked = await h.doctor.call('post', '/ot/requests', {
      patientId: admission.patientId, encounterId: admission.encounterId, procedureName: 'Hernia Repair',
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    const requestId = asked.body.data.id;
    const results = await Promise.all([
      surgery(admission, 6, { requestId, surgeonUserId: undefined }, theatres[0]),
      surgery(admission, 6, { requestId, surgeonUserId: undefined }, theatres[1]),
    ]);
    const booked = await h.prisma.surgerySchedule.count({ where: { requestId, status: { not: 'CANCELLED' } } });
    expect({ statuses: results.map((r) => r.status).sort(), booked }).toEqual({ statuses: [201, 409], booked: 1 });
  }, T);

  it('C: saving the same implant (same serial number) again does not bill it a second time', async () => {
    const admission = await stay();
    const booked = await surgery(admission, 10, { procedureFee: 1 });
    expect(booked.status, JSON.stringify(booked.body)).toBe(201);
    const save = () =>
      h.doctor.call('post', `/ot/schedules/${booked.body.data.id}/implants`, {
        implantName: 'Titanium Mesh', serialNumber: `SN-${h.suffix}`, quantity: 1,
      });
    const statuses = [(await save()).status, (await save()).status];
    const lines = (await h.billLines(admission.encounterId)).filter((l) => l.sourceRefId?.startsWith('ot-implant:'));
    expect({ statuses, charged: sum(lines) }).toMatchObject({ charged: 6000 });
  }, T);

  it('C: an OT charge added after the patient went home is refused or reported, not left unpaid unseen', async () => {
    const admission = await stay();
    const booked = await surgery(admission, 14, { procedureFee: 1 });
    expect(booked.status, JSON.stringify(booked.body)).toBe(201);
    await h.settle(admission.encounterId);
    const saved = await h.doctor.call('post', `/ipd/admissions/${admission.id}/discharge-summary`, {
      finalDiagnosis: 'Hernia', hospitalCourse: 'Uneventful', dischargeCondition: 'STABLE',
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    const home = await h.doctor.call('post', `/ipd/admissions/${admission.id}/discharge`, {});
    expect(home.status, JSON.stringify(home.body)).toBe(200);

    const late = await h.doctor.call('post', `/ot/schedules/${booked.body.data.id}/implants`, { implantName: 'Titanium Mesh' });
    const unpaid = (await billsOf(admission.encounterId)).reduce((s, b) => s + (b.outstandingAmount || 0), 0);
    expect({ status: late.status, reported: Boolean(late.body.billingWarning) || late.status >= 400, unpaid }).toMatchObject({
      reported: true,
    });
  }, T);

  it('D: four screens updating the bed charges at the same moment bill each day once', async () => {
    const admission = await stay();
    await h.prisma.bedAllocation.updateMany({
      where: { admissionId: admission.id },
      data: { startTime: new Date(Date.now() - 55 * 3_600_000) },
    });
    const looks = await Promise.all(
      [h.doctor, h.nurse, h.doctor, h.nurse].map((who) => who.call('get', `/ipd/admissions/${admission.id}/billing-clearance`))
    );
    expect(looks.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    const bills = await billsOf(admission.encounterId);
    expect(bills.flatMap((b) => b.items).map((l) => l.lineTotal)).toEqual([1000, 1000, 1000]);
    expect(bills.reduce((s, b) => s + b.grossTotal, 0)).toBe(3000);
  }, T);

  it('D: a refused transfer changes nothing: bed, allocation, cleaning and bill stay as they were', async () => {
    const admission = await stay();
    const other = await stay();
    const bedOf = (id: string) => h.prisma.bedAllocation.findFirst({ where: { admissionId: id, status: 'ACTIVE' } });
    const [mine, taken] = [await bedOf(admission.id), await bedOf(other.id)];
    const res = await h.doctor.call('post', `/ipd/admissions/${admission.id}/transfer`, { toBedId: taken!.bedId, reason: 'Test' });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect((await bedOf(admission.id))!.id).toBe(mine!.id);
    expect((await h.prisma.bed.findUnique({ where: { id: mine!.bedId } }))!.status).toBe('OCCUPIED');
    expect(await h.prisma.housekeepingTask.count({ where: { tenantId: h.tenantId, locationRef: { in: [mine!.bedId, taken!.bedId] } } })).toBe(0);
    expect((await h.billLines(admission.encounterId)).map((l) => l.lineTotal)).toEqual([1000]);
  }, T);
});
