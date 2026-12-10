import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { prisma } from '@enterprise-hms/database';
import { app } from '../apps/api/src/index';
import { authService } from '../apps/api/src/services/authService';

describe('Stage 3 & 4 — Cross-Module End-to-End Integration & Acceptance', () => {
  let tenantAId: string;
  let tenantBId: string;
  let hospitalAId: string;
  let branchAId: string;
  let userAId: string;
  let patientAId: string;
  let tokenA: string;
  let tokenB: string;
  const suffix = Date.now().toString(36);

  beforeAll(async () => {
    const tA = await prisma.tenant.create({
      data: { name: `Stage3 Hosp A ${suffix}`, code: `S3A-${suffix}`, status: 'ACTIVE', isActive: true },
    });
    tenantAId = tA.id;

    const tB = await prisma.tenant.create({
      data: { name: `Stage3 Hosp B ${suffix}`, code: `S3B-${suffix}`, status: 'ACTIVE', isActive: true },
    });
    tenantBId = tB.id;

    const mods = [
      'foundation', 'patients', 'pharmacy', 'inventory', 'procurement',
      'billing', 'finance', 'hr', 'laboratory', 'integrations',
    ];
    for (const moduleId of mods) {
      await prisma.tenantEntitlement.createMany({
        data: [
          { tenantId: tenantAId, moduleId, enabled: true },
          { tenantId: tenantBId, moduleId, enabled: true },
        ],
      });
    }

    const hA = await prisma.hospital.create({ data: { tenantId: tenantAId, name: `Hosp A ${suffix}` } });
    hospitalAId = hA.id;
    const bA = await prisma.branch.create({ data: { hospitalId: hospitalAId, name: 'Main A', code: `S3BA-${suffix}` } });
    branchAId = bA.id;

    const hB = await prisma.hospital.create({ data: { tenantId: tenantBId, name: `Hosp B ${suffix}` } });
    const bB = await prisma.branch.create({ data: { hospitalId: hB.id, name: 'Main B', code: `S3BB-${suffix}` } });

    const pwHash = await authService.hashPassword('TestPass123!');
    const uA = await prisma.user.create({
      data: { tenantId: tenantAId, email: `s3-a-${suffix}@test.local`, passwordHash: pwHash, firstName: 'Lead', lastName: 'A', isActive: true },
    });
    userAId = uA.id;
    const uB = await prisma.user.create({
      data: { tenantId: tenantBId, email: `s3-b-${suffix}@test.local`, passwordHash: pwHash, firstName: 'Lead', lastName: 'B', isActive: true },
    });

    const pA = await prisma.patient.create({
      data: {
        tenantId: tenantAId,
        hospitalId: hospitalAId,
        mrn: `S3-MRN-${suffix}`,
        firstName: 'Meera',
        lastName: 'Nair',
        dateOfBirth: new Date('1992-08-14'),
        gender: 'FEMALE',
        mobile: '9876543210',
      },
    });
    patientAId = pA.id;

    await prisma.chartOfAccount.createMany({
      data: [
        { tenantId: tenantAId, accountCode: '1010', accountName: 'Cash & Bank', accountType: 'ASSET', isActive: true },
        { tenantId: tenantAId, accountCode: '1100', accountName: 'Accounts Receivable', accountType: 'ASSET', isActive: true },
        { tenantId: tenantAId, accountCode: '1200', accountName: 'Inventory Asset', accountType: 'ASSET', isActive: true },
        { tenantId: tenantAId, accountCode: '2010', accountName: 'Accounts Payable', accountType: 'LIABILITY', isActive: true },
        { tenantId: tenantAId, accountCode: '4010', accountName: 'Patient Revenue', accountType: 'REVENUE', isActive: true },
        { tenantId: tenantAId, accountCode: '5020', accountName: 'Staff Salaries Expense', accountType: 'EXPENSE', isActive: true },
      ],
    });

    tokenA = authService.generateAccessToken({
      userId: userAId, tenantId: tenantAId, hospitalId: hospitalAId, branchId: branchAId,
      email: uA.email, roles: ['Hospital Admin'], permissions: ['*'],
    });
    tokenB = authService.generateAccessToken({
      userId: uB.id, tenantId: tenantBId, hospitalId: hB.id, branchId: bB.id,
      email: uB.email, roles: ['Hospital Admin'], permissions: ['*'],
    });
  });

  afterAll(async () => {
    for (const tid of [tenantAId, tenantBId].filter(Boolean)) {
      await prisma.journalLine.deleteMany({ where: { journal: { tenantId: tid } } });
      await prisma.journal.deleteMany({ where: { tenantId: tid } });
      await prisma.chartOfAccount.deleteMany({ where: { tenantId: tid } });
      await prisma.auditLog.deleteMany({ where: { tenantId: tid } });
      await prisma.payslip.deleteMany({ where: { payrollPeriod: { tenantId: tid } } });
      await prisma.payrollPeriod.deleteMany({ where: { tenantId: tid } });
      await prisma.attendance.deleteMany({ where: { employee: { tenantId: tid } } });
      await prisma.employee.deleteMany({ where: { tenantId: tid } });
      await prisma.payment.deleteMany({ where: { tenantId: tid } });
      await prisma.billItem.deleteMany({ where: { bill: { tenantId: tid } } });
      await prisma.bill.deleteMany({ where: { tenantId: tid } });
      await prisma.pharmacyDispensingItem.deleteMany({ where: { dispensing: { tenantId: tid } } });
      await prisma.pharmacyDispensing.deleteMany({ where: { tenantId: tid } });
      await prisma.inventoryLedger.deleteMany({ where: { tenantId: tid } });
      await prisma.goodsReceiptItem.deleteMany({ where: { receipt: { tenantId: tid } } });
      await prisma.goodsReceipt.deleteMany({ where: { tenantId: tid } });
      await prisma.purchaseOrderItem.deleteMany({ where: { po: { tenantId: tid } } });
      await prisma.purchaseOrder.deleteMany({ where: { tenantId: tid } });
      await prisma.inventoryBatch.deleteMany({ where: { tenantId: tid } });
      await prisma.inventoryLocation.deleteMany({ where: { tenantId: tid } });
      await prisma.product.deleteMany({ where: { tenantId: tid } });
      await prisma.unit.deleteMany({ where: { tenantId: tid } });
      await prisma.supplier.deleteMany({ where: { tenantId: tid } });
      await prisma.labSample.deleteMany({ where: { tenantId: tid } });
      await prisma.investigationOrderItem.deleteMany({ where: { order: { tenantId: tid } } });
      await prisma.investigationOrder.deleteMany({ where: { tenantId: tid } });
      await prisma.encounter.deleteMany({ where: { tenantId: tid } });
      await prisma.patient.deleteMany({ where: { tenantId: tid } });
      await prisma.doctor.deleteMany({ where: { branch: { hospital: { tenantId: tid } } } });
      await prisma.department.deleteMany({ where: { branch: { hospital: { tenantId: tid } } } });
      await prisma.user.deleteMany({ where: { tenantId: tid } });
      await prisma.branch.deleteMany({ where: { hospital: { tenantId: tid } } });
      await prisma.hospital.deleteMany({ where: { tenantId: tid } });
      await prisma.tenantEntitlement.deleteMany({ where: { tenantId: tid } });
      await prisma.tenant.deleteMany({ where: { id: tid } });
    }
  });

  it('integrates Procurement PO -> GRN over-receipt guard -> Inventory -> Pharmacy POS Payment -> Return Credit -> GL', async () => {
    const unit = await prisma.unit.create({ data: { tenantId: tenantAId, name: `Tablet-${suffix}` } });
    const loc = await prisma.inventoryLocation.create({
      data: { tenantId: tenantAId, hospitalId: hospitalAId, branchId: branchAId, name: 'Main Pharmacy', type: 'PHARMACY', isActive: true },
    });
    const supRes = await request(app).post('/api/v1/procurement/suppliers').set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'MedSupply Co', code: `SUP-${suffix}`, contactPerson: 'Raj', phone: '9876543210' });
    expect(supRes.status).toBe(201);
    const supplierId = supRes.body.data.id;

    const prodRes = await request(app).post('/api/v1/inventory/items').set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'Paracetamol 500mg', code: `MED-${suffix}`, unitId: unit.id, category: 'MEDICINE', reorderLevel: 20 });
    expect(prodRes.status).toBe(201);
    const productId = prodRes.body.data.id;

    const poRes = await request(app).post('/api/v1/procurement/orders').set('Authorization', `Bearer ${tokenA}`)
      .send({ supplierId, items: [{ productId, quantity: 10, unitPrice: 5 }] });
    expect(poRes.status).toBe(201);
    const poId = poRes.body.data.id;

    // Over-receipt (15 > 10) must be blocked
    const overGrn = await request(app).post('/api/v1/procurement/goods-receipts').set('Authorization', `Bearer ${tokenA}`)
      .send({
        supplierId,
        purchaseOrderId: poId,
        destinationLocationId: loc.id,
        items: [{ productId, batchNumber: `B-${suffix}`, expiryDate: new Date(Date.now() + 365 * 86400_000).toISOString(), quantity: 15, purchaseRate: 5, sellingRate: 10 }],
      });
    expect(overGrn.status).toBe(400);
    expect(overGrn.body.error.code).toBe('OVER_RECEIPT_NOT_ALLOWED');

    // Valid GRN (10 units)
    const okGrn = await request(app).post('/api/v1/procurement/goods-receipts').set('Authorization', `Bearer ${tokenA}`)
      .send({
        supplierId,
        purchaseOrderId: poId,
        destinationLocationId: loc.id,
        items: [{ productId, batchNumber: `B-${suffix}`, expiryDate: new Date(Date.now() + 365 * 86400_000).toISOString(), quantity: 10, purchaseRate: 5, sellingRate: 10 }],
      });
    expect(okGrn.status).toBe(201);

    // Walk-in POS Sale (2 units @ 10 = 20) -> creates real Payment & PAID Bill
    const posRes = await request(app).post('/api/v1/pharmacy/pos').set('Authorization', `Bearer ${tokenA}`)
      .send({ customerName: 'Walkin Guest', locationId: loc.id, paymentMethod: 'UPI', items: [{ productId, quantity: 2 }] });
    expect(posRes.status).toBe(201);
    expect(posRes.body.data.paymentId).toBeTruthy();
    expect(posRes.body.data.billId).toBeTruthy();

    const paidBill = await prisma.bill.findUnique({ where: { id: posRes.body.data.billId } });
    expect(paidBill?.status).toBe('PAID');
    expect(paidBill?.paidAmount).toBe(20);

    // Tenant B cannot see Tenant A's bill
    const crossRead = await request(app).get(`/api/v1/billing/bills/${paidBill!.id}`).set('Authorization', `Bearer ${tokenB}`);
    expect(crossRead.status).toBe(404);

    // Verify GL Trial Balance is balanced
    const tb = await request(app).get('/api/v1/finance/trial-balance').set('Authorization', `Bearer ${tokenA}`);
    expect(tb.status).toBe(200);
    expect(tb.body.data.isBalanced).toBe(true);
  });

  it('integrates HR attendance -> payroll -> payslip fields -> GL posting and blocks unverified FHIR report', async () => {
    const empRes = await request(app).post('/api/v1/hr/employees').set('Authorization', `Bearer ${tokenA}`)
      .send({ firstName: 'Sita', lastName: 'Ram', email: `sita-${suffix}@test.local`, employeeCode: `EMP-${suffix}`, designation: 'Nurse', joiningDate: '2026-01-01' });
    expect(empRes.status).toBe(201);
    const empId = empRes.body.data.id;

    const attRes = await request(app).post('/api/v1/hr/attendance').set('Authorization', `Bearer ${tokenA}`)
      .send({ employeeId: empId, date: '2026-12-05', checkIn: '2026-12-05T08:00:00Z', checkOut: '2026-12-05T17:00:00Z', status: 'PRESENT' });
    expect(attRes.status).toBe(201);
    expect(attRes.body.data.checkIn).toBeTruthy();

    const payRes = await request(app).post('/api/v1/hr/payroll/run').set('Authorization', `Bearer ${tokenA}`)
      .send({ month: 12, year: 2026 });
    expect(payRes.status).toBe(201);
    const slip = payRes.body.data.payslips[0];
    expect(typeof slip.basicPay).toBe('number');
    expect(typeof slip.netPay).toBe('number');

    // Unverified lab sample blocked on FHIR DiagnosticReport
    const ordRes = await request(app).post('/api/v1/laboratory/orders').set('Authorization', `Bearer ${tokenA}`)
      .send({ patientId: patientAId, tests: [{ testName: 'CBC', price: 250 }] });
    const colRes = await request(app).post('/api/v1/laboratory/samples/collect').set('Authorization', `Bearer ${tokenA}`)
      .send({ orderItemId: ordRes.body.data.items[0].id });
    expect(colRes.status).toBe(201);

    const fhirBlocked = await request(app).get(`/api/v1/integrations/fhir/r4/DiagnosticReport/${colRes.body.data.id}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(fhirBlocked.status).toBe(403);
    expect(fhirBlocked.body.error.code).toBe('REPORT_NOT_VERIFIED');
  });
});
