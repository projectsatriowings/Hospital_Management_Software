import { describe, it, expect, beforeAll } from 'vitest';
import { createIpdHospital, IpdHospital, FIVE_RIGHTS } from './helpers/ipdHospital';

const T = 120_000;
const PRICE = 10;

describe('IPD Stage 1: Scenario C, medicine from order to MAR and bill', () => {
  let h: IpdHospital;
  let wardId: string;
  let locationId: string;
  let productId: string;
  let batchId: string;

  beforeAll(async () => {
    h = await createIpdHospital('med');
    wardId = (await h.newWard('GENERAL')).id;
    const [category, unit, location] = await Promise.all([
      h.prisma.productCategory.create({ data: { tenantId: h.tenantId, name: 'Medicines' } }),
      h.prisma.unit.create({ data: { tenantId: h.tenantId, name: `Tablet-${h.suffix}` } }),
      h.prisma.inventoryLocation.create({
        data: { tenantId: h.tenantId, hospitalId: h.hospitalId, branchId: h.branchId, name: 'Pharmacy', type: 'PHARMACY' },
      }),
    ]);
    locationId = location.id;
    const product = await h.prisma.product.create({
      data: {
        tenantId: h.tenantId, name: 'Amoxicillin 500mg', code: `AMX-${h.suffix}`, categoryId: category.id,
        unitId: unit.id, strength: '500mg',
      },
    });
    productId = product.id;
    batchId = (
      await h.prisma.inventoryBatch.create({
        data: {
          tenantId: h.tenantId, productId, locationId, batchNumber: `B-${h.suffix}`,
          expiryDate: new Date(Date.now() + 365 * 86_400_000), purchaseRate: 4, mrp: 12, sellingRate: PRICE, availableQty: 100,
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
  const dispense = (orderId: string, quantity: number) =>
    h.pharmacist.call('post', '/pharmacy/dispense', { prescriptionId: orderId, locationId, items: [{ productId, quantity }] });
  const give = (orderId: string, extra: object = {}, who = h.nurse) =>
    who.call('post', `/ipd/mar/${orderId}/administer`, { status: 'GIVEN', ...FIVE_RIGHTS, ...extra });
  const supplyOf = async (admissionId: string, orderId: string) => {
    const res = await h.nurse.call('get', `/ipd/admissions/${admissionId}/medication-orders`);
    return res.body.data.find((o: any) => o.id === orderId).dispensing;
  };
  const stock = async () => (await h.prisma.inventoryBatch.findUnique({ where: { id: batchId } }))!.availableQty;
  const pharmacyTotal = async (encounterId: string) =>
    (await h.billLines(encounterId)).filter((l) => l.sourceModule === 'PHARMACY').reduce((s, l) => s + l.lineTotal, 0);

  it('order, dispense in parts, give doses: stock and bill move once, on dispensing only', async () => {
    const { admission, orderId } = await startOrder();
    const queue = await h.pharmacist.call('get', '/pharmacy/queue');
    expect(JSON.stringify(queue.body)).toContain(orderId);
    expect(await supplyOf(admission.id, orderId)).toMatchObject({ status: 'PENDING', prescribedQuantity: 3 });

    const early = await give(orderId);
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('MEDICATION_NOT_DISPENSED');

    const before = await stock();
    const part = await dispense(orderId, 1);
    expect(part.status, JSON.stringify(part.body)).toBeLessThan(300);
    expect(await stock()).toBe(before - 1);
    expect(await supplyOf(admission.id, orderId)).toMatchObject({ status: 'PARTIALLY_DISPENSED', dispensedQuantity: 1 });
    // Dispensed is not given
    expect(await h.prisma.medicationAdministration.count({ where: { orderId, status: 'GIVEN' } })).toBe(0);

    const missing = await give(orderId, { patientVerificationChecked: false });
    expect(missing.status).toBe(400);
    const first = await give(orderId);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const second = await give(orderId);
    expect(second.body.error?.code).toBe('DISPENSED_QUANTITY_USED');

    expect((await dispense(orderId, 2)).status).toBeLessThan(300);
    const tooMuch = await dispense(orderId, 1);
    expect(tooMuch.status).toBeGreaterThanOrEqual(400);
    expect(await supplyOf(admission.id, orderId)).toMatchObject({ status: 'DISPENSED', dispensedQuantity: 3 });
    expect((await give(orderId)).status).toBe(201);
    expect((await give(orderId)).status).toBe(201);
    expect((await give(orderId)).status).toBe(409);

    expect(await stock()).toBe(before - 3);
    expect(await pharmacyTotal(admission.encounterId)).toBe(3 * PRICE);
    const lines = await h.billLines(admission.encounterId);
    expect(lines.filter((l) => l.sourceModule === 'IPD' && l.sourceRefId?.startsWith('ipd-mar:'))).toEqual([]);

    const actions = (
      await h.prisma.auditLog.findMany({ where: { tenantId: h.tenantId }, select: { action: true } })
    ).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['IPD_MEDICATION_ORDERED', 'MAR_ADMINISTRATION']));
  }, T);

  it('a replayed dispense request neither takes stock nor bills again', async () => {
    const { admission, orderId } = await startOrder();
    const before = await stock();
    const body = { prescriptionId: orderId, locationId, items: [{ productId, quantity: 2 }] };
    const key = { 'Idempotency-Key': `disp-${orderId}` };
    for (let i = 0; i < 2; i++) {
      const res = await h.pharmacist.call('post', '/pharmacy/dispense', body, key);
      expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    }
    expect(await stock()).toBe(before - 2);
    expect(await pharmacyTotal(admission.encounterId)).toBe(2 * PRICE);
  }, T);

  it('two nurses cannot both use the only dispensed tablet', async () => {
    const { orderId } = await startOrder();
    expect((await dispense(orderId, 1)).status).toBeLessThan(300);
    const results = await Promise.all([give(orderId), give(orderId)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  }, T);

  it('an emergency dose before dispensing needs a reason and a doctor, and is audited', async () => {
    const { orderId } = await startOrder();
    const noDoctor = await give(orderId, { emergencyOverrideReason: 'Septic shock' });
    expect(noDoctor.status).toBe(403);
    expect(noDoctor.body.error.code).toBe('EMERGENCY_AUTHORISATION_REQUIRED');
    const ok = await give(orderId, { emergencyOverrideReason: 'Septic shock', emergencyAuthorizedByDoctorId: h.doctorId });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const log = await h.prisma.auditLog.findFirst({
      where: { tenantId: h.tenantId, action: 'MAR_ADMINISTRATION', entityId: ok.body.data.id },
    });
    expect((log!.after as any).emergencyOverride).toMatchObject({ reason: 'Septic shock', doctorId: h.doctorId });
  }, T);

  it('stopping a medicine cancels its doses and pharmacy request; a return credits the bill and restores stock', async () => {
    const { admission, orderId } = await startOrder();
    const before = await stock();
    const disp = await dispense(orderId, 2);
    const dispensing = await h.prisma.pharmacyDispensing.findFirst({ where: { prescriptionId: orderId } });
    expect(dispensing, JSON.stringify(disp.body)).toBeTruthy();

    const byNurse = await h.nurse.call('post', `/ipd/medication-orders/${orderId}/discontinue`, { reason: 'Rash' });
    expect(byNurse.status).toBe(403);
    const stop = await h.doctor.call('post', `/ipd/medication-orders/${orderId}/discontinue`, { reason: 'Rash seen' });
    expect(stop.status, JSON.stringify(stop.body)).toBe(200);
    expect(await h.prisma.medicationAdministration.count({ where: { orderId, status: 'SCHEDULED' } })).toBe(0);
    expect((await give(orderId)).body.error?.code).toBe('ORDER_INACTIVE');
    expect((await dispense(orderId, 1)).status).toBeGreaterThanOrEqual(400);

    const back = await h.pharmacist.call('post', '/pharmacy/returns', {
      dispensingId: dispensing!.id, items: [{ productId, batchId, quantity: 2, reason: 'Order stopped' }],
    });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body.data.returnCreditAmount).toBe(2 * PRICE);
    expect(await stock()).toBe(before);
    expect(await supplyOf(admission.id, orderId)).toMatchObject({ status: 'RETURNED', dispensedQuantity: 0 });
    const bill = await h.prisma.bill.findFirst({ where: { encounterId: admission.encounterId } });
    expect(bill!.grossTotal).toBe(500); // only the bed is left
    expect((await h.prisma.prescription.findUnique({ where: { id: orderId } }))!.status).toBe('CANCELLED');
  }, T);

  it('a missed dose needs a reason and a delayed dose can still be given', async () => {
    const { orderId } = await startOrder();
    await dispense(orderId, 3);
    const noReason = await h.nurse.call('post', `/ipd/mar/${orderId}/administer`, { status: 'MISSED' });
    expect(noReason.status).toBe(400);
    const doses = await h.prisma.medicationAdministration.findMany({ where: { orderId }, orderBy: { scheduledTime: 'asc' } });
    const mark = (id: string, status: string) =>
      h.nurse.call('post', `/ipd/mar/${id}/administer`, { status, reason: 'Patient in scan' });
    expect((await mark(doses[0].id, 'MISSED')).status).toBe(201);
    expect((await mark(doses[1].id, 'DELAYED')).status).toBe(201);
    expect((await give(doses[2].id)).status).toBe(201);
    // The delayed dose keeps the order open
    expect((await h.prisma.medicationOrder.findUnique({ where: { id: orderId } }))!.status).toBe('ACTIVE');
    expect((await give(doses[1].id)).status).toBe(201);
    expect((await h.prisma.medicationOrder.findUnique({ where: { id: orderId } }))!.status).toBe('COMPLETED');
  }, T);

  it('charges the nursing fee per dose only when the hospital has set one', async () => {
    const { admission, orderId } = await startOrder();
    await dispense(orderId, 3);
    await h.setTariff('Nursing dose fee', 25, 'IPD-MAR-DOSE');
    expect((await give(orderId)).status).toBe(201);
    const fee = (await h.billLines(admission.encounterId)).filter((l) => l.sourceRefId?.startsWith('ipd-mar:'));
    expect(fee.map((l) => l.lineTotal)).toEqual([25]);
    expect(await pharmacyTotal(admission.encounterId)).toBe(3 * PRICE);
  }, T);
});
