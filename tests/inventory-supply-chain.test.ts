import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { prisma } from '../packages/database/src/index';
import { authService } from '../apps/api/src/services/authService';

describe('Inventory & Supply Chain Integration Suite', () => {
  let tokenA: string;
  let tokenB: string;

  let tenantAId: string;
  let hospitalAId: string;
  let branchAId: string;
  let deptAId: string;
  let mainLocId: string;
  let wardLocId: string;
  let productId: string;
  let supplierId: string;
  let patientAId: string;
  let batchEarlyId: string;
  let batchLateId: string;
  let batchExpiredId: string;

  beforeAll(async () => {
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 9000 + 1000)}`;
    const tenantA = await prisma.tenant.create({
      data: { name: `InvSC Tenant A ${suffix}`, code: `ISA-${suffix}` },
    });
    tenantAId = tenantA.id;

    const tenantB = await prisma.tenant.create({
      data: { name: `InvSC Tenant B ${suffix}`, code: `ISB-${suffix}` },
    });

    await prisma.tenantEntitlement.createMany({
      data: ['patients', 'inventory', 'procurement', 'pharmacy', 'billing'].map((moduleId) => ({
        tenantId: tenantAId,
        moduleId,
        enabled: true,
      })),
    });
    await prisma.tenantEntitlement.createMany({
      data: ['inventory', 'procurement'].map((moduleId) => ({
        tenantId: tenantB.id,
        moduleId,
        enabled: true,
      })),
    });

    const hospA = await prisma.hospital.create({
      data: { tenantId: tenantAId, name: `InvSC Hospital ${suffix}` },
    });
    hospitalAId = hospA.id;

    const branchA = await prisma.branch.create({
      data: { hospitalId: hospitalAId, name: 'Main Branch', code: `ISBR-${suffix}` },
    });
    branchAId = branchA.id;

    const deptA = await prisma.department.create({
      data: { branchId: branchAId, name: 'Central Pharmacy', code: `ISPH-${suffix}` },
    });
    deptAId = deptA.id;

    const pwHash = await authService.hashPassword('Password123!');
    const userA = await prisma.user.create({
      data: {
        tenantId: tenantAId,
        email: `invsc.admin.${suffix}@test.local`,
        passwordHash: pwHash,
        firstName: 'Store',
        lastName: 'Manager',
      },
    });
    const userB = await prisma.user.create({
      data: {
        tenantId: tenantB.id,
        email: `invsc.other.${suffix}@test.local`,
        passwordHash: pwHash,
        firstName: 'Other',
        lastName: 'Manager',
      },
    });

    const patientA = await prisma.patient.create({
      data: {
        tenantId: tenantAId,
        hospitalId: hospitalAId,
        mrn: `MRN-IS-${suffix}`,
        firstName: 'Neha',
        lastName: 'Verma',
        dateOfBirth: new Date('1992-05-10'),
        gender: 'FEMALE',
        mobile: '9876599887',
      },
    });
    patientAId = patientA.id;

    const mainLoc = await prisma.inventoryLocation.create({
      data: { tenantId: tenantAId, hospitalId: hospitalAId, branchId: branchAId, name: `Main Store ${suffix}`, type: 'MAIN_STORE' },
    });
    mainLocId = mainLoc.id;

    const wardLoc = await prisma.inventoryLocation.create({
      data: { tenantId: tenantAId, hospitalId: hospitalAId, branchId: branchAId, name: `Ward Store ${suffix}`, type: 'WARD_STORE', departmentId: deptAId },
    });
    wardLocId = wardLoc.id;

    const cat = await prisma.productCategory.create({
      data: { tenantId: tenantAId, name: `Surgical-${suffix}` },
    });
    const unit = await prisma.unit.create({
      data: { tenantId: tenantAId, name: `Box-${suffix}` },
    });
    const prod = await prisma.product.create({
      data: {
        tenantId: tenantAId,
        name: `Surgical Gloves ${suffix}`,
        code: `GLV-${suffix}`,
        categoryId: cat.id,
        unitId: unit.id,
        reorderLevel: 50,
      },
    });
    productId = prod.id;

    const sup = await prisma.supplier.create({
      data: { tenantId: tenantAId, name: `MedSupply ${suffix}`, code: `SUP-${suffix}` },
    });
    supplierId = sup.id;

    const now = Date.now();
    const bEarly = await prisma.inventoryBatch.create({
      data: {
        tenantId: tenantAId,
        productId,
        locationId: mainLocId,
        batchNumber: `B-EARLY-${suffix}`,
        expiryDate: new Date(now + 30 * 86400000),
        purchaseRate: 100,
        mrp: 150,
        sellingRate: 140,
        availableQty: 20,
        supplierId,
        status: 'ACTIVE',
      },
    });
    batchEarlyId = bEarly.id;

    const bLate = await prisma.inventoryBatch.create({
      data: {
        tenantId: tenantAId,
        productId,
        locationId: mainLocId,
        batchNumber: `B-LATE-${suffix}`,
        expiryDate: new Date(now + 180 * 86400000),
        purchaseRate: 110,
        mrp: 150,
        sellingRate: 140,
        availableQty: 25,
        supplierId,
        status: 'ACTIVE',
      },
    });
    batchLateId = bLate.id;

    const bExpired = await prisma.inventoryBatch.create({
      data: {
        tenantId: tenantAId,
        productId,
        locationId: mainLocId,
        batchNumber: `B-EXP-${suffix}`,
        expiryDate: new Date(now - 5 * 86400000),
        purchaseRate: 90,
        mrp: 150,
        sellingRate: 140,
        availableQty: 15,
        supplierId,
        status: 'ACTIVE',
      },
    });
    batchExpiredId = bExpired.id;

    tokenA = authService.generateAccessToken({
      userId: userA.id,
      tenantId: tenantAId,
      hospitalId: hospitalAId,
      branchId: branchAId,
      email: userA.email,
      roles: ['Hospital Admin'],
      permissions: ['*'],
    });

    tokenB = authService.generateAccessToken({
      userId: userB.id,
      tenantId: tenantB.id,
      email: userB.email,
      roles: ['Hospital Admin'],
      permissions: ['*'],
    });
  });

  it('Workstream F & H: enforces batch quarantine/recall and blocks transferring quarantined or expired batches', async () => {
    const qRes = await request(app)
      .patch(`/api/v1/inventory/batches/${batchLateId}/status`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ status: 'QUARANTINED', reason: 'Suspected packaging defect' });
    expect(qRes.status).toBe(200);
    expect(qRes.body.data.status).toBe('QUARANTINED');

    // Transferring quarantined batch must fail
    const trBlocked = await request(app)
      .post('/api/v1/inventory/transfers')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        productId,
        batchId: batchLateId,
        fromLocationId: mainLocId,
        toLocationId: wardLocId,
        quantity: 2,
      });
    expect(trBlocked.status).toBe(400);
    expect(trBlocked.body.error.code).toBe('BATCH_NOT_ACTIVE');

    // Transferring expired batch must fail
    const trExpBlocked = await request(app)
      .post('/api/v1/inventory/transfers')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        productId,
        batchId: batchExpiredId,
        fromLocationId: mainLocId,
        toLocationId: wardLocId,
        quantity: 2,
      });
    expect(trExpBlocked.status).toBe(400);
    expect(trExpBlocked.body.error.code).toBe('BATCH_EXPIRED');

    // Reactivate batchLateId for subsequent tests
    const actRes = await request(app)
      .patch(`/api/v1/inventory/batches/${batchLateId}/status`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ status: 'ACTIVE', reason: 'Cleared QA inspection' });
    expect(actRes.status).toBe(200);
  });

  it('Workstream G & J: issues stock via FEFO, deduplicates via idempotencyKey, and bills clinical consumption once', async () => {
    const idemKey = `ISSUE-KEY-${Date.now()}`;
    const res1 = await request(app)
      .post('/api/v1/inventory/issues')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        productId,
        locationId: mainLocId,
        quantity: 5,
        departmentId: deptAId,
        patientId: patientAId,
        billable: true,
        notes: 'OT surgical gloves consumption',
        idempotencyKey: idemKey,
      });
    expect(res1.status).toBe(201);
    expect(res1.body.data.ledgerEntries[0].batchId).toBe(batchEarlyId);
    expect(res1.body.data.billingResult?.isBilled).toBe(true);

    // Retry with same idempotencyKey must NOT deduct stock twice
    const resDup = await request(app)
      .post('/api/v1/inventory/issues')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        productId,
        locationId: mainLocId,
        quantity: 5,
        departmentId: deptAId,
        patientId: patientAId,
        billable: true,
        idempotencyKey: idemKey,
      });
    expect(resDup.status).toBe(200);
    expect(resDup.body.data.deduplicated).toBe(true);

    const earlyCheck = await prisma.inventoryBatch.findUnique({ where: { id: batchEarlyId } });
    expect(earlyCheck?.availableQty).toBe(15);
  });

  it('Workstream L: creates physical stock count, calculates variance, and prevents duplicate approval', async () => {
    const scRes = await request(app)
      .post('/api/v1/inventory/stock-counts')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        locationId: mainLocId,
        notes: 'Monthly cycle count',
        items: [{ batchId: batchEarlyId, physicalQty: 13, reason: '2 damaged boxes' }],
      });
    expect(scRes.status).toBe(201);
    expect(scRes.body.data.totalVarianceQty).toBe(-2);
    const scId = scRes.body.data.id;

    const appRes = await request(app)
      .post(`/api/v1/inventory/stock-counts/${scId}/approve`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(appRes.status).toBe(200);
    expect(appRes.body.data.status).toBe('APPROVED');

    const earlyCheck = await prisma.inventoryBatch.findUnique({ where: { id: batchEarlyId } });
    expect(earlyCheck?.availableQty).toBe(13);

    // Duplicate approval blocked with 409
    const dupApp = await request(app)
      .post(`/api/v1/inventory/stock-counts/${scId}/approve`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(dupApp.status).toBe(409);
  });

  it('Workstream C & K: rejects purchase requisitions and processes supplier returns atomically', async () => {
    const prRes = await request(app)
      .post('/api/v1/procurement/requests')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        priority: 'LOW',
        reason: 'Test rejection',
        items: [{ productId, quantity: 10 }],
      });
    expect(prRes.status).toBe(201);

    const rejRes = await request(app)
      .post(`/api/v1/procurement/requests/${prRes.body.data.id}/reject`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ reason: 'Budget hold' });
    expect(rejRes.status).toBe(200);
    expect(rejRes.body.data.status).toBe('REJECTED');

    const retRes = await request(app)
      .post('/api/v1/procurement/returns')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        supplierId,
        batchId: batchLateId,
        quantity: 5,
        classification: 'DAMAGED',
        reason: 'Water-damaged outer cartons',
      });
    expect(retRes.status).toBe(201);
    const retNum = retRes.body.data.returnNumber;

    const appRet = await request(app)
      .patch(`/api/v1/procurement/returns/${retNum}/approve`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(appRet.status).toBe(200);
    expect(appRet.body.data.status).toBe('APPROVED');

    const lateCheck = await prisma.inventoryBatch.findUnique({ where: { id: batchLateId } });
    expect(lateCheck?.availableQty).toBe(20);

    // Duplicate supplier return approval blocked with 409
    const dupRet = await request(app)
      .patch(`/api/v1/procurement/returns/${retNum}/approve`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(dupRet.status).toBe(409);
  });

  it('Workstream M, N & Q: computes inventory valuation, reorder plan, and enforces tenant isolation', async () => {
    const valRes = await request(app)
      .get('/api/v1/inventory/valuation')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(valRes.status).toBe(200);
    expect(valRes.body.data.activeStockValue).toBeGreaterThan(0);
    expect(valRes.body.data.nonUsableStockValue).toBeGreaterThan(0);

    const reorderRes = await request(app)
      .get('/api/v1/inventory/reorder-plan')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(reorderRes.status).toBe(200);
    expect(Array.isArray(reorderRes.body.data)).toBe(true);
    expect(reorderRes.body.data.some((r: any) => r.productId === productId)).toBe(true);

    // Cross-tenant isolation: Tenant B cannot quarantine Tenant A's batch
    const isoRes = await request(app)
      .patch(`/api/v1/inventory/batches/${batchEarlyId}/status`)
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ status: 'QUARANTINED', reason: 'Cross-tenant attempt' });
    expect(isoRes.status).toBe(404);
  });
});
