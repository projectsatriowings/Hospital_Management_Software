import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { prisma } from '../packages/database/src/index';
import { authService } from '../apps/api/src/services/authService';
import { entitlementService } from '../apps/api/src/services/entitlementService';
import { getFinancialAnalytics } from '../apps/api/src/services/analyticsService';
import { defaultResolver } from '../packages/modules/src/index';
import { maskDdMmYyyy, parseDdMmYyyyToIso } from '../packages/ui/src/DateInput';
import { isChunkLoadError } from '../apps/web/src/components/ChunkRecovery';

describe('Handover P0 Regression Fixes', () => {
  let tenantId: string;
  let tenantCode: string;
  let hospitalId: string;
  let branchId: string;
  let deptId: string;
  let doctorId: string;
  let patientId: string;
  let adminToken: string;

  beforeAll(async () => {
    const ts = Date.now();
    tenantCode = `HP0-${ts}`;
    const tenant = await prisma.tenant.create({
      data: { name: `Handover P0 ${ts}`, code: tenantCode, isActive: true, status: 'ACTIVE' },
    });
    tenantId = tenant.id;

    for (const mod of [
      'foundation',
      'patients',
      'opd',
      'ipd',
      'ot',
      'laboratory',
      'radiology',
      'billing',
      'insurance',
      'analytics',
      'finance',
      'patient_portal',
    ]) {
      await prisma.tenantEntitlement.create({ data: { tenantId, moduleId: mod, enabled: true } });
    }
    entitlementService.invalidateCache(tenantId);

    const hosp = await prisma.hospital.create({ data: { tenantId, name: `HP0 Hosp ${ts}` } });
    hospitalId = hosp.id;
    const branch = await prisma.branch.create({ data: { hospitalId, name: 'Main', code: `HP0B-${ts}` } });
    branchId = branch.id;
    const dept = await prisma.department.create({ data: { branchId, name: 'General', code: `HP0D-${ts}` } });
    deptId = dept.id;

    const pwHash = await authService.hashPassword('Test@12345');
    const user = await prisma.user.create({
      data: { tenantId, email: `admin-${ts}@hp0.test`, passwordHash: pwHash, firstName: 'Admin', lastName: 'P0', isActive: true },
    });
    adminToken = authService.generateAccessToken({
      userId: user.id,
      tenantId,
      email: user.email,
      roles: ['Hospital Admin'],
      permissions: ['*'],
      hospitalId,
      branchId,
    });

    const doc = await prisma.doctor.create({
      data: { userId: user.id, branchId, departmentId: deptId, specialization: 'Surgery' },
    });
    doctorId = doc.id;

    const pat = await prisma.patient.create({
      data: {
        tenantId,
        hospitalId,
        mrn: `MRN-HP0-${ts}`,
        firstName: 'Kiran',
        lastName: 'Das',
        mobile: '9876543211',
        dateOfBirth: new Date('1990-05-15T00:00:00.000Z'),
        gender: 'MALE',
        status: 'ACTIVE',
      },
    });
    patientId = pat.id;
  });

  afterAll(async () => {
    if (!tenantId) return;
    await prisma.auditLog.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.oTProcedureNote.deleteMany({ where: { schedule: { request: { tenantId } } } }).catch(() => {});
    await prisma.surgerySchedule.deleteMany({ where: { request: { tenantId } } }).catch(() => {});
    await prisma.surgeryRequest.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.criticalResult.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.labResult.deleteMany({ where: { sample: { tenantId } } }).catch(() => {});
    await prisma.labSample.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.investigationOrderItem.deleteMany({ where: { order: { tenantId } } }).catch(() => {});
    await prisma.investigationOrder.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.claimSettlement.deleteMany({ where: { claim: { tenantId } } }).catch(() => {});
    await prisma.claim.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.insuranceProvider.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.billItem.deleteMany({ where: { bill: { tenantId } } }).catch(() => {});
    await prisma.bill.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.encounter.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.doctor.deleteMany({ where: { user: { tenantId } } }).catch(() => {});
    await prisma.department.deleteMany({ where: { branch: { hospital: { tenantId } } } }).catch(() => {});
    await prisma.branch.deleteMany({ where: { hospital: { tenantId } } }).catch(() => {});
    await prisma.hospital.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.patient.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.tenantEntitlement.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.user.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {});
  });

  it('P0-1: ChunkRecovery recognizes ChunkLoadError, RSC payload failures, and HTML 404 syntax errors', () => {
    expect(isChunkLoadError(new Error('Loading chunk 123 failed'))).toBe(true);
    expect(isChunkLoadError(new Error('Failed to fetch RSC payload for /patients/1'))).toBe(true);
    expect(isChunkLoadError(new SyntaxError("Unexpected token '<'"))).toBe(true);
    expect(isChunkLoadError(new Error('Normal validation error'))).toBe(false);
  });

  it('P0-2: DateInput maskDdMmYyyy supports continuous digit typing without dropping year digits', () => {
    let masked = '';
    for (const ch of '15051990') {
      masked = maskDdMmYyyy(masked + ch);
    }
    expect(masked).toBe('15/05/1990');
    expect(maskDdMmYyyy('15-05-1990')).toBe('15/05/1990');
    expect(parseDdMmYyyyToIso(masked)).toBe('1990-05-15');
  });

  it('P0-5: date-filtered getFinancialAnalytics queries Journal.date cleanly without crashing', async () => {
    const fin = await getFinancialAnalytics(
      prisma,
      tenantId,
      { from: new Date('2026-01-01T00:00:00.000+05:30'), to: new Date('2026-12-31T23:59:59.999+05:30') },
      'daily'
    );
    expect(fin.summary).toBeDefined();
    expect(typeof fin.summary.billedRevenue).toBe('number');
  });

  it('P0-6: Insurance blocks DRAFT bills, enforces adjudicate guards, and returns KPI summary + audit history', async () => {
    const provRes = await request(app)
      .post('/api/v1/insurance/providers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Star Health', code: `STAR-${Date.now()}` });
    expect(provRes.status).toBe(201);

    const draftBillRes = await request(app)
      .post('/api/v1/billing/bills')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        patientId,
        billType: 'OPD',
        items: [{ serviceName: 'Consult', quantity: 1, unitPrice: 1000 }],
      });
    expect(draftBillRes.status).toBe(201);
    const billId = draftBillRes.body.data.id;

    const draftClaimAttempt = await request(app)
      .post('/api/v1/insurance/claims')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ billId, providerId: provRes.body.data.id, claimedAmount: 1000 });
    expect(draftClaimAttempt.status).toBe(400);

    const finRes = await request(app)
      .post(`/api/v1/billing/bills/${billId}/finalize`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    expect(finRes.status).toBe(200);

    const claimRes = await request(app)
      .post('/api/v1/insurance/claims')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ billId, providerId: provRes.body.data.id, claimedAmount: 1000 });
    expect(claimRes.status).toBe(201);
    const claimId = claimRes.body.data.id;

    const rejectRes = await request(app)
      .patch(`/api/v1/insurance/claims/${claimId}/adjudicate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'REJECTED', remarks: 'Policy excluded' });
    expect(rejectRes.status).toBe(200);

    const reAdjudicateRejected = await request(app)
      .patch(`/api/v1/insurance/claims/${claimId}/adjudicate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'APPROVED', approvedAmount: 500 });
    expect(reAdjudicateRejected.status).toBe(400);

    const listRes = await request(app)
      .get('/api/v1/insurance/claims')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.summary.totalClaims).toBeGreaterThanOrEqual(1);
    expect(listRes.body.summary.rejectedCount).toBeGreaterThanOrEqual(1);

    const auditRes = await request(app)
      .get(`/api/v1/insurance/claims/${claimId}/audit`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(auditRes.status).toBe(200);
    expect(auditRes.body.data.auditLogs.length).toBeGreaterThanOrEqual(2);
  });

  it('P0-6: Lab preserves explicit CRITICAL flag and Medical Documents streams lab- PDF preview', async () => {
    const enc = await prisma.encounter.create({
      data: { tenantId, hospitalId, branchId, departmentId: deptId, patientId, doctorId, type: 'OPD', status: 'IN_PROGRESS' },
    });
    const order = await prisma.investigationOrder.create({
      data: { tenantId, encounterId: enc.id, patientId, doctorId, departmentId: deptId, priority: 'STAT', status: 'ORDERED' },
    });
    const orderItem = await prisma.investigationOrderItem.create({
      data: { orderId: order.id, category: 'LABORATORY', testName: 'Hemoglobin', testCode: 'HB', status: 'ORDERED' },
    });
    const collectRes = await request(app)
      .post('/api/v1/laboratory/samples/collect')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ orderItemId: orderItem.id });
    expect(collectRes.status).toBe(201);
    const sample = collectRes.body.data;

    const resEnter = await request(app)
      .post(`/api/v1/laboratory/samples/${sample.id}/results`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        results: [
          {
            parameterName: 'Hemoglobin',
            value: '5.5',
            unit: 'g/dL',
            referenceRange: '13.0 - 17.0',
            flag: 'CRITICAL',
            isCritical: true,
          },
        ],
      });
    expect(resEnter.status).toBe(201);
    expect(resEnter.body.data.criticalTriggered).toBe(true);
    expect(resEnter.body.data.sample.status).toBe('CRITICAL');

    const critList = await request(app)
      .get('/api/v1/laboratory/critical-results')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(critList.status).toBe(200);
    expect(critList.body.data.some((c: any) => c.orderItemId === orderItem.id)).toBe(true);

    const previewRes = await request(app)
      .get(`/api/v1/medical-documents/lab-${sample.id}/file`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(previewRes.status).toBe(200);
    expect(previewRes.headers['content-type']).toContain('application/pdf');
  });

  it('Portal module is resolvable in ModuleResolver and blocked when explicitly disabled', async () => {
    const resolved = defaultResolver.resolveDependencies(['patient_portal']);
    expect(resolved.enabled).toContain('patient_portal');
    expect(resolved.missing).not.toContain('patient_portal');

    await prisma.tenantEntitlement.update({
      where: { tenantId_moduleId: { tenantId, moduleId: 'patient_portal' } },
      data: { enabled: false },
    });
    const disabledRes = await request(app).get(
      `/api/v1/patient-portal/public/hospital-info?tenantCode=${tenantCode}`
    );
    expect(disabledRes.status).toBe(404);
    expect(disabledRes.body.error?.code).toBe('MODULE_NOT_ENABLED');

    await prisma.tenantEntitlement.update({
      where: { tenantId_moduleId: { tenantId, moduleId: 'patient_portal' } },
      data: { enabled: true },
    });
    const enabledRes = await request(app).get(
      `/api/v1/patient-portal/public/hospital-info?tenantCode=${tenantCode}`
    );
    expect(enabledRes.status).toBe(200);
  });
});
