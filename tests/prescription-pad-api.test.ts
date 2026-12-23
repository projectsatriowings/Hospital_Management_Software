import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { prisma } from '../packages/database/src/index';
import { authService } from '../apps/api/src/services/authService';
import { resolveScheduledTimes } from '../apps/api/src/routes/ipd';
import { newLine, toPrescriptionItem } from '../apps/web/src/lib/rxPad';

const db = prisma as any;
const stamp = Date.now();
let tenantId: string, hospitalId: string, branchId: string, locationId: string;
let doctorToken: string, pharmacyToken: string, encounterId: string, patientId: string;
let syrupId: string, twinId: string;
const userIds: string[] = [];
const auth = (r: request.Test, t: string) => r.set('Authorization', `Bearer ${t}`);

beforeAll(async () => {
  const tenant = await db.tenant.upsert({
    where: { code: 'TEST-RX-PAD' },
    update: { isActive: true },
    create: { name: 'Prescription Pad Test', code: 'TEST-RX-PAD', isActive: true },
  });
  tenantId = tenant.id;
  for (const moduleId of ['foundation', 'patients', 'scheduling', 'opd', 'pharmacy', 'inventory', 'billing']) {
    await db.tenantEntitlement.upsert({
      where: { tenantId_moduleId: { tenantId, moduleId } }, update: { enabled: true }, create: { tenantId, moduleId, enabled: true },
    });
  }
  const hospital = (await db.hospital.findFirst({ where: { tenantId } })) || (await db.hospital.create({ data: { tenantId, name: 'Rx Pad Hospital', isActive: true } }));
  hospitalId = hospital.id;
  const branch = (await db.branch.findFirst({ where: { hospitalId } })) || (await db.branch.create({ data: { hospitalId, name: 'Main', code: 'RXPAD', isActive: true } }));
  branchId = branch.id;
  const department = (await db.department.findFirst({ where: { branchId } })) || (await db.department.create({ data: { branchId, name: 'General Medicine', code: 'RXGM', type: 'CLINICAL', isActive: true } }));
  const user = await db.user.create({ data: { tenantId, email: `rx-doctor-${stamp}@test-rx-pad.com`, passwordHash: await authService.hashPassword(randomUUID()), firstName: 'Rx', lastName: 'Doctor' } });
  userIds.push(user.id);
  const doctor = await db.doctor.create({ data: { userId: user.id, branchId, departmentId: department.id, specialization: 'General Medicine', licenseNumber: `RX-${stamp}`, isActive: true } });
  const token = (roles: string[]) => authService.generateAccessToken({ userId: user.id, tenantId, hospitalId, branchId, email: user.email, roles, permissions: roles[0] === 'Doctor' ? ['opd.prescriptions.create', 'opd.consultation.read'] : ['*'] } as any);
  doctorToken = token(['Doctor']);
  pharmacyToken = token(['Hospital Admin']);

  const patient = await db.patient.create({ data: { tenantId, hospitalId, mrn: `RXPAD-${stamp}`, firstName: 'Pad', lastName: 'Patient', gender: 'MALE', dateOfBirth: new Date('1990-01-01'), mobile: '9000000000' } });
  patientId = patient.id;
  const encounter = await db.encounter.create({ data: { tenantId, hospitalId, patientId, doctorId: doctor.id, branchId, departmentId: department.id, type: 'OPD', status: 'IN_PROGRESS' } });
  encounterId = encounter.id;

  const location = await db.inventoryLocation.create({ data: { tenantId, hospitalId, branchId, name: `Pharmacy ${stamp}`, type: 'PHARMACY' } });
  locationId = location.id;
  const store = await db.inventoryLocation.create({ data: { tenantId, hospitalId, branchId, name: `Store ${stamp}`, type: 'MAIN_STORE' } });
  const category = await db.productCategory.create({ data: { tenantId, name: `Medicines ${stamp}` } });
  const supplies = await db.productCategory.create({ data: { tenantId, name: `General Supplies ${stamp}` } });
  const unit = await db.unit.create({ data: { tenantId, name: `Unit ${stamp}` } });
  const generic = await db.genericMedicine.create({ data: { tenantId, name: `Ambroxol${stamp}-${tenantId.slice(0, 6)}` } });
  const product = (name: string, extra: object = {}) =>
    db.product.create({ data: { tenantId, name, code: `${name}-${randomUUID()}`, categoryId: category.id, unitId: unit.id, ...extra } });
  // An older product with the same generic must not be offered in place of the one the doctor picked
  twinId = (await product(`Zedcof${stamp} Syrup`, { genericId: generic.id, dosageForm: 'Syrup' })).id;
  syrupId = (await product(`Coughex${stamp} Syrup`, { genericId: generic.id, dosageForm: 'Syrup' })).id;
  await product(`Coughex${stamp} Gloves`, { categoryId: supplies.id });
  const batch = (productId: string, loc: string, qty: number, days = 200) =>
    db.inventoryBatch.create({ data: { tenantId, productId, locationId: loc, batchNumber: randomUUID().slice(0, 8), expiryDate: new Date(Date.now() + days * 86_400_000), purchaseRate: 1, mrp: 2, sellingRate: 2, availableQty: qty } });
  await batch(syrupId, locationId, 12);
  await batch(syrupId, locationId, 50, -1); // expired
  await batch(syrupId, store.id, 100); // not on the pharmacy counter
}, 60_000);

afterAll(async () => {
  await db.product.updateMany({ where: { tenantId }, data: { isActive: false } });
  await db.user.updateMany({ where: { id: { in: userIds } }, data: { isActive: false } });
});

describe('Prescription pad on the server', () => {
  it('finds medicines by name or generic, with usable pharmacy stock only', async () => {
    const byName = await auth(request(app).get(`/api/v1/opd/medicines?q=coughex${stamp}`), doctorToken);
    expect(byName.status, JSON.stringify(byName.body)).toBe(200);
    expect(byName.body.data).toEqual([
      { id: syrupId, name: `Coughex${stamp} Syrup`, genericName: `Ambroxol${stamp}`, strength: null, dosageForm: 'Syrup', stock: 12 },
    ]);
    const byGeneric = await auth(request(app).get(`/api/v1/opd/medicines?q=ambroxol${stamp}`), doctorToken);
    expect(byGeneric.body.data.map((m: any) => m.id)).toEqual([syrupId, twinId]); // in stock first
    expect((await request(app).get('/api/v1/opd/medicines?q=a')).status).toBe(401);
  }, 30_000);

  it('a syrup signed on the pad reaches the pharmacy as the right product and can be given out', async () => {
    const found = (await auth(request(app).get(`/api/v1/opd/medicines?q=coughex${stamp}`), doctorToken)).body.data[0];
    const item = toPrescriptionItem({ ...newLine(found.name, found), amount: '5', slots: [true, false, false, true], length: '5' });
    const signed = await auth(request(app).post(`/api/v1/opd/encounters/${encounterId}/prescriptions`), doctorToken).send({ items: [item] });
    expect(signed.status, JSON.stringify(signed.body)).toBe(201);
    expect(signed.body.data.items[0]).toMatchObject({ dosage: '5 ml', frequency: '1-0-1 (Morning, Night)', quantity: 1 });

    const rx = await auth(request(app).get(`/api/v1/pharmacy/prescriptions/${signed.body.data.id}`), pharmacyToken);
    expect(rx.body.data.items[0].productId).toBe(syrupId);
    const given = await auth(request(app).post('/api/v1/pharmacy/dispense'), pharmacyToken).send({
      prescriptionId: signed.body.data.id, patientId, locationId, items: [{ productId: syrupId, quantity: 1 }],
    });
    expect(given.status, JSON.stringify(given.body)).toBeLessThan(300);
  }, 60_000);

  it('does not count bottles, units or weekly medicines per dose when no quantity is sent', async () => {
    const base = { route: 'ORAL', duration: '10 days', durationDays: 10 };
    const signed = await auth(request(app).post(`/api/v1/opd/encounters/${encounterId}/prescriptions`), doctorToken).send({
      items: [
        { ...base, medicationName: 'Aaa Syrup', dosage: '5ml', frequency: 'BD' },
        { ...base, medicationName: 'Bbb Injection', dosage: '10 units', frequency: '1-0-1 (Morning, Night)' },
        { ...base, medicationName: 'Ccc Tablet', dosage: '1 tablet', frequency: 'Once a week' },
        { ...base, medicationName: 'Ddd Tablet', dosage: '1 tablet', frequency: '1-0-1 (Morning, Night)' },
        { ...base, medicationName: 'Eee Tablet', dosage: '1 tablet', frequency: 'TDS' },
      ],
    });
    expect(signed.status, JSON.stringify(signed.body)).toBe(201);
    const byName = Object.fromEntries(signed.body.data.items.map((i: any) => [i.medicationName.slice(0, 3), i.quantity]));
    expect(byName).toEqual({ Aaa: null, Bbb: null, Ccc: null, Ddd: 20, Eee: 30 });
  }, 30_000);

  it('gives ward doses at the prescribed times of day', () => {
    const count = (f: string) => resolveScheduledTimes(f).length;
    expect(count('1-0-1 (MORNING, NIGHT)')).toBe(2);
    expect(count('1-0-1')).toBe(2);
    expect(count('½-0-0 (MORNING)')).toBe(1);
    expect(count('1-1-1-1 (MORNING, AFTERNOON, EVENING, NIGHT)')).toBe(4);
    expect(count('ONCE A WEEK')).toBe(1);
    expect(count('EVERY 8 HOURS')).toBe(3);
    expect(count('SOS (WHEN NEEDED)')).toBe(0);
    expect(count('STAT (ONE DOSE NOW)')).toBe(1);
    expect(count('BD')).toBe(2);
    expect(count('TDS')).toBe(3);
  });
});
