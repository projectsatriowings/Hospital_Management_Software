import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { prisma } from '../packages/database/src/index';
import { authService } from '../apps/api/src/services/authService';
import { ALL_PERMISSION_KEYS } from '../apps/api/src/utils/standardRoles';

describe('Analytics, Reporting & Intelligence Platform', () => {
  let tenantAId: string;
  let tenantBId: string;
  let adminAToken: string;
  let clerkAToken: string;
  let limitedAToken: string;
  let adminBToken: string;
  let adminAEmail: string;
  let adminAId: string;
  let savedReportId: string;
  let scheduleId: string;

  beforeAll(async () => {
    const suffix = Date.now();
    const tenantA = await prisma.tenant.create({
      data: { name: `Analytics Hospital A ${suffix}`, code: `AN-A-${suffix}` },
    });
    const tenantB = await prisma.tenant.create({
      data: { name: `Analytics Hospital B ${suffix}`, code: `AN-B-${suffix}` },
    });
    tenantAId = tenantA.id;
    tenantBId = tenantB.id;

    // Enable analytics + core modules on both tenants
    for (const tid of [tenantAId, tenantBId]) {
      for (const moduleId of ['analytics', 'patients', 'billing', 'ipd', 'inventory', 'hr']) {
        await prisma.tenantEntitlement.upsert({
          where: { tenantId_moduleId: { tenantId: tid, moduleId } },
          update: { enabled: true },
          create: { tenantId: tid, moduleId, enabled: true },
        });
      }
    }

    const hospA = await prisma.hospital.create({ data: { tenantId: tenantAId, name: 'Analytics Main A' } });
    const branchA = await prisma.branch.create({ data: { hospitalId: hospA.id, name: 'Main Branch A', code: `BR-A-${suffix}` } });
    const hospB = await prisma.hospital.create({ data: { tenantId: tenantBId, name: 'Analytics Main B' } });
    const branchB = await prisma.branch.create({ data: { hospitalId: hospB.id, name: 'Main Branch B', code: `BR-B-${suffix}` } });

    // Roles & Users
    const adminRoleA = await prisma.role.create({ data: { tenantId: tenantAId, name: `Admin_${suffix}` } });
    const clerkRoleA = await prisma.role.create({ data: { tenantId: tenantAId, name: `Clerk_${suffix}` } });
    const limitedRoleA = await prisma.role.create({ data: { tenantId: tenantAId, name: `Limited_${suffix}` } });
    const adminRoleB = await prisma.role.create({ data: { tenantId: tenantBId, name: `AdminB_${suffix}` } });

    const pwHash = await authService.hashPassword('TestPass@123');
    adminAEmail = `an-admin-a-${suffix}@test.hms`;
    const adminA = await prisma.user.create({
      data: { tenantId: tenantAId, email: adminAEmail, passwordHash: pwHash, firstName: 'Admin', lastName: 'A', isActive: true },
    });
    adminAId = adminA.id;
    const clerkA = await prisma.user.create({
      data: { tenantId: tenantAId, email: `an-clerk-a-${suffix}@test.hms`, passwordHash: pwHash, firstName: 'Clerk', lastName: 'A', isActive: true },
    });
    const limitedA = await prisma.user.create({
      data: { tenantId: tenantAId, email: `an-lim-a-${suffix}@test.hms`, passwordHash: pwHash, firstName: 'Lim', lastName: 'A', isActive: true },
    });
    const adminB = await prisma.user.create({
      data: { tenantId: tenantBId, email: `an-admin-b-${suffix}@test.hms`, passwordHash: pwHash, firstName: 'Admin', lastName: 'B', isActive: true },
    });

    await prisma.userRole.createMany({
      data: [
        { userId: adminA.id, roleId: adminRoleA.id },
        { userId: clerkA.id, roleId: clerkRoleA.id },
        { userId: limitedA.id, roleId: limitedRoleA.id },
        { userId: adminB.id, roleId: adminRoleB.id },
      ],
    });

    adminAToken = authService.generateAccessToken({ userId: adminA.id, tenantId: tenantAId, email: adminA.email, roles: ['Hospital Admin'], permissions: ALL_PERMISSION_KEYS });
    clerkAToken = authService.generateAccessToken({ userId: clerkA.id, tenantId: tenantAId, email: clerkA.email, roles: ['Billing Clerk'], permissions: ['analytics.view', 'analytics.export'] });
    limitedAToken = authService.generateAccessToken({ userId: limitedA.id, tenantId: tenantAId, email: limitedA.email, roles: ['Receptionist'], permissions: ['patients.read'] });
    adminBToken = authService.generateAccessToken({ userId: adminB.id, tenantId: tenantBId, email: adminB.email, roles: ['Hospital Admin'], permissions: ALL_PERMISSION_KEYS });

    // Seed verified financial & operational data in Tenant A vs Tenant B
    const patA = await prisma.patient.create({
      data: { tenantId: tenantAId, hospitalId: hospA.id, mrn: `MRN-A-${suffix}`, firstName: 'Ravi', lastName: 'Kumar', gender: 'MALE', mobile: '9876543210', dateOfBirth: new Date('1990-05-15') },
    });
    const patB = await prisma.patient.create({
      data: { tenantId: tenantBId, hospitalId: hospB.id, mrn: `MRN-B-${suffix}`, firstName: 'Sita', lastName: 'Devi', gender: 'FEMALE', mobile: '9876543211', dateOfBirth: new Date('1992-08-20') },
    });

    // Tenant A: 1000 billed, 600 paid, 100 refunded -> Net = 500, Outstanding = 400
    const billA = await prisma.bill.create({
      data: {
        tenantId: tenantAId,
        hospitalId: hospA.id,
        branchId: branchA.id,
        patientId: patA.id,
        billNumber: `BILL-A-${suffix}`,
        billType: 'OPD',
        status: 'PARTIALLY_PAID',
        subTotal: 1000,
        grossTotal: 1000,
        paidAmount: 600,
        createdById: adminA.id,
      },
    });
    const payA = await prisma.payment.create({
      data: {
        tenantId: tenantAId,
        billId: billA.id,
        patientId: patA.id,
        receiptNumber: `RCPT-A-${suffix}`,
        amount: 600,
        paymentMethod: 'UPI',
        paymentType: 'REGULAR',
        status: 'PARTIALLY_REFUNDED',
        receivedById: adminA.id,
      },
    });
    await prisma.refund.create({
      data: {
        tenantId: tenantAId,
        paymentId: payA.id,
        amount: 100,
        reason: 'Partial adjustment',
        refundMethod: 'UPI',
        status: 'COMPLETED',
        refundedById: adminA.id,
      },
    });

    // Tenant B: 50000 billed (must NEVER leak into Tenant A)
    await prisma.bill.create({
      data: {
        tenantId: tenantBId,
        hospitalId: hospB.id,
        branchId: branchB.id,
        patientId: patB.id,
        billNumber: `BILL-B-${suffix}`,
        billType: 'IPD',
        status: 'PAID',
        subTotal: 50000,
        grossTotal: 50000,
        paidAmount: 50000,
        createdById: adminB.id,
      },
    });
  });

  it('enforces authentication and analytics.view RBAC', async () => {
    const unauth = await request(app).get('/api/v1/analytics/executive');
    expect(unauth.status).toBe(401);

    const forbidden = await request(app)
      .get('/api/v1/analytics/executive')
      .set('Authorization', `Bearer ${limitedAToken}`);
    expect(forbidden.status).toBe(403);

    const allowed = await request(app)
      .get('/api/v1/analytics/executive')
      .set('Authorization', `Bearer ${adminAToken}`);
    expect(allowed.status).toBe(200);
    expect(allowed.body.data.hospitalOverview.totalRegisteredPatients).toBe(1);
    expect(allowed.body.data.extensionPoints.futureIntegrations.length).toBeGreaterThan(0);
  });

  it('reconciles financial analytics and enforces strict tenant isolation', async () => {
    const resA = await request(app)
      .get('/api/v1/analytics/financial?granularity=daily')
      .set('Authorization', `Bearer ${adminAToken}`);
    expect(resA.status).toBe(200);
    expect(resA.body.data.summary.billedRevenue).toBe(1000);
    expect(resA.body.data.summary.collectedRevenue).toBe(600);
    expect(resA.body.data.summary.totalRefunded).toBe(100);
    expect(resA.body.data.summary.netCollections).toBe(500);
    expect(resA.body.data.summary.outstandingBalance).toBe(400);

    const resB = await request(app)
      .get('/api/v1/analytics/financial')
      .set('Authorization', `Bearer ${adminBToken}`);
    expect(resB.status).toBe(200);
    expect(resB.body.data.summary.billedRevenue).toBe(50000);
  });

  it('rejects invalid date ranges and removes hardcoded infectionRatePercent: 0', async () => {
    const badRange = await request(app)
      .get('/api/v1/analytics/executive?from=2026-12-10&to=2026-12-01')
      .set('Authorization', `Bearer ${adminAToken}`);
    expect(badRange.status).toBe(400);

    const kpis = await request(app)
      .get('/api/v1/analytics/kpis')
      .set('Authorization', `Bearer ${adminAToken}`);
    expect(kpis.status).toBe(200);
    expect(kpis.body.data.clinical.infectionRatePercent).toBeNull();
    expect(kpis.body.data.clinical.infectionRateNote).toBe('NOT_TRACKED');
  });

  it('serves patient, OPD, IPD, clinical quality, diagnostics, specialized, inventory, HR & forecasts with salary gating', async () => {
    const [pat, opd, ipd, cq, diag, spec, inv, hrClerk, hrAdmin, fc] = await Promise.all([
      request(app).get('/api/v1/analytics/patients').set('Authorization', `Bearer ${adminAToken}`),
      request(app).get('/api/v1/analytics/opd').set('Authorization', `Bearer ${adminAToken}`),
      request(app).get('/api/v1/analytics/ipd').set('Authorization', `Bearer ${adminAToken}`),
      request(app).get('/api/v1/analytics/clinical-quality').set('Authorization', `Bearer ${adminAToken}`),
      request(app).get('/api/v1/analytics/diagnostics-detailed').set('Authorization', `Bearer ${adminAToken}`),
      request(app).get('/api/v1/analytics/specialized-departments').set('Authorization', `Bearer ${adminAToken}`),
      request(app).get('/api/v1/analytics/inventory-procurement').set('Authorization', `Bearer ${adminAToken}`),
      request(app).get('/api/v1/analytics/hr-assets').set('Authorization', `Bearer ${clerkAToken}`),
      request(app).get('/api/v1/analytics/hr-assets').set('Authorization', `Bearer ${adminAToken}`),
      request(app).get('/api/v1/analytics/forecasts').set('Authorization', `Bearer ${adminAToken}`),
    ]);

    expect(pat.status).toBe(200);
    expect(opd.status).toBe(200);
    expect(ipd.status).toBe(200);
    expect(cq.status).toBe(200);
    expect(cq.body.data.clinicalDisclaimer).toContain('not a validated clinical outcome');
    expect(diag.status).toBe(200);
    expect(spec.status).toBe(200);
    expect(inv.status).toBe(200);
    expect(hrClerk.status).toBe(200);
    expect(hrClerk.body.data.hr.payroll.restricted).toBe(true);
    expect(hrAdmin.status).toBe(200);
    expect(hrAdmin.body.data.hr.payroll.restricted).toBeUndefined();
    expect(fc.status).toBe(200);
    expect(fc.body.data.forecasts.length).toBe(7);
  });

  it('enforces allowlisted custom report builder and blocks non-allowlisted fields & unauthorized creation', async () => {
    const deniedCreate = await request(app)
      .post('/api/v1/analytics/custom-reports')
      .set('Authorization', `Bearer ${clerkAToken}`)
      .send({ name: 'Unauthorized', category: 'BILLING', fields: ['billNumber'] });
    expect(deniedCreate.status).toBe(403);

    const invalidField = await request(app)
      .post('/api/v1/analytics/custom-reports/run')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ category: 'BILLING', fields: ['billNumber', 'passwordHash'] });
    expect(invalidField.status).toBe(400);

    const created = await request(app)
      .post('/api/v1/analytics/custom-reports')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({
        name: 'Billing Audit Report',
        category: 'BILLING',
        fields: ['billNumber', 'billType', 'grossTotal', 'paidAmount'],
        isShared: true,
      });
    expect(created.status).toBe(201);
    savedReportId = created.body.data.id;

    const runRes = await request(app)
      .post(`/api/v1/analytics/custom-reports/${savedReportId}/run`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ page: 1, limit: 10 });
    expect(runRes.status).toBe(200);
    expect(runRes.body.data.rows.length).toBe(1);
    expect(runRes.body.data.rows[0].grossTotal).toBe(1000);

    // Tenant B must not see or run Tenant A's saved report
    const crossRun = await request(app)
      .post(`/api/v1/analytics/custom-reports/${savedReportId}/run`)
      .set('Authorization', `Bearer ${adminBToken}`)
      .send({});
    expect(crossRun.status).toBe(404);
  });

  it('exports reports in PDF, XLSX, CSV, JSON, and async background worker', async () => {
    const pdfRes = await request(app)
      .post('/api/v1/analytics/export')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ reportType: 'EXECUTIVE_SUMMARY', format: 'pdf' });
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers['content-type']).toContain('application/pdf');
    expect(Buffer.from(pdfRes.body).toString('utf8', 0, 4)).toBe('%PDF');

    const xlsxRes = await request(app)
      .post('/api/v1/analytics/export')
      .set('Authorization', `Bearer ${adminAToken}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.from(c)));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .send({ reportType: 'FINANCIAL_SUMMARY', format: 'xlsx' });
    expect(xlsxRes.status).toBe(200);
    expect(xlsxRes.headers['content-type']).toContain('spreadsheetml.sheet');
    expect(Buffer.from(xlsxRes.body).toString('utf8', 0, 2)).toBe('PK');

    const csvRes = await request(app)
      .post('/api/v1/analytics/export')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ reportType: 'FINANCIAL_SUMMARY', format: 'csv' });
    expect(csvRes.status).toBe(200);
    expect(csvRes.text).toContain('Total Billed Revenue');

    const asyncRes = await request(app)
      .post('/api/v1/analytics/export')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ reportType: 'EXECUTIVE_SUMMARY', format: 'pdf', async: true });
    expect(asyncRes.status).toBe(202);
    expect(asyncRes.body.data.jobType).toBe('report_generation');
  });

  it('validates scheduled report recipient authorization and tracks execution runs', async () => {
    const badRecipient = await request(app)
      .post('/api/v1/analytics/schedules')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({
        name: 'External Leak Attempt',
        reportType: 'BILLING_SUMMARY',
        frequency: 'DAILY',
        format: 'pdf',
        recipientEmails: ['attacker@external.com'],
      });
    expect(badRecipient.status).toBe(400);

    const created = await request(app)
      .post('/api/v1/analytics/schedules')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({
        name: 'Weekly Executive Pack',
        reportType: 'EXECUTIVE_SUMMARY',
        frequency: 'WEEKLY',
        format: 'pdf',
        recipientUserIds: [adminAId],
        recipientEmails: [adminAEmail],
      });
    expect(created.status).toBe(201);
    scheduleId = created.body.data.id;

    const runRes = await request(app)
      .post(`/api/v1/analytics/schedules/${scheduleId}/run`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({});
    expect(runRes.status).toBe(200);
    expect(runRes.body.data.status).toBe('COMPLETED');
    expect(runRes.body.data.deliveryStatus).toBe('NOT_CONFIGURED');
  });
});
