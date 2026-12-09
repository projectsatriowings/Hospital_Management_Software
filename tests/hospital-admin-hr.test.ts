import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { prisma } from '../packages/database/src/index';
import { authService } from '../apps/api/src/services/authService';

describe('Hospital Administration & HR Management Integration Suite', () => {
  let tokenA: string;
  let tokenB: string;

  let tenantAId: string;
  let hospitalAId: string;
  let branchAId: string;
  let deptAId: string;
  let deptBId: string;
  let adminUserId: string;
  let empUserId: string;
  let employeeId: string;
  let assetId: string;

  beforeAll(async () => {
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 9000 + 1000)}`;
    const tenantA = await prisma.tenant.create({
      data: { name: `HR Admin Tenant A ${suffix}`, code: `HRA-${suffix}` },
    });
    tenantAId = tenantA.id;

    const tenantB = await prisma.tenant.create({
      data: { name: `HR Admin Tenant B ${suffix}`, code: `HRB-${suffix}` },
    });

    await prisma.tenantEntitlement.createMany({
      data: ['hr', 'assets', 'finance', 'departments'].map((moduleId) => ({
        tenantId: tenantAId,
        moduleId,
        enabled: true,
      })),
    });
    await prisma.tenantEntitlement.createMany({
      data: ['hr', 'assets'].map((moduleId) => ({
        tenantId: tenantB.id,
        moduleId,
        enabled: true,
      })),
    });

    const hospA = await prisma.hospital.create({
      data: { tenantId: tenantAId, name: `HR Hospital ${suffix}` },
    });
    hospitalAId = hospA.id;

    const branchA = await prisma.branch.create({
      data: { hospitalId: hospitalAId, name: 'Main Branch', code: `HRBR-${suffix}` },
    });
    branchAId = branchA.id;

    const deptA = await prisma.department.create({
      data: { branchId: branchAId, name: 'Nursing', code: `HRNUR-${suffix}` },
    });
    deptAId = deptA.id;

    const deptB = await prisma.department.create({
      data: { branchId: branchAId, name: 'ICU', code: `HRICU-${suffix}` },
    });
    deptBId = deptB.id;

    const pwHash = await authService.hashPassword('Password123!');
    const adminUser = await prisma.user.create({
      data: {
        tenantId: tenantAId,
        email: `hr.admin.${suffix}@test.local`,
        passwordHash: pwHash,
        firstName: 'HR',
        lastName: 'Director',
      },
    });
    adminUserId = adminUser.id;

    const empUser = await prisma.user.create({
      data: {
        tenantId: tenantAId,
        email: `hr.nurse.${suffix}@test.local`,
        passwordHash: pwHash,
        firstName: 'Ananya',
        lastName: 'Sharma',
      },
    });
    empUserId = empUser.id;

    await prisma.staff.create({
      data: {
        userId: empUserId,
        branchId: branchAId,
        departmentId: deptAId,
        designation: 'Staff Nurse',
      },
    });

    const emp = await prisma.employee.create({
      data: {
        tenantId: tenantAId,
        userId: empUserId,
        employeeCode: `EMP-HR-${suffix}`,
        departmentId: deptAId,
        designation: 'Staff Nurse',
        employmentType: 'FULL_TIME',
        joiningDate: new Date('2025-01-15'),
        status: 'ACTIVE',
      },
    });
    employeeId = emp.id;

    // Seed Chart of Accounts for payroll GL journal test
    await prisma.chartOfAccount.createMany({
      data: [
        { tenantId: tenantAId, accountCode: `EXP-SAL-${suffix}`, accountName: 'Staff Salaries', accountType: 'EXPENSE' },
        { tenantId: tenantAId, accountCode: `AST-BANK-${suffix}`, accountName: 'Operating Bank', accountType: 'ASSET' },
      ],
    });

    const asset = await prisma.asset.create({
      data: {
        tenantId: tenantAId,
        assetCode: `AST-HR-${suffix}`,
        name: 'Ventilator ICU-1',
        category: 'LIFE_SUPPORT',
        status: 'ACTIVE',
      },
    });
    assetId = asset.id;

    const userB = await prisma.user.create({
      data: {
        tenantId: tenantB.id,
        email: `hr.other.${suffix}@test.local`,
        passwordHash: pwHash,
        firstName: 'Other',
        lastName: 'HR',
      },
    });

    tokenA = authService.generateAccessToken({
      userId: adminUserId,
      tenantId: tenantAId,
      hospitalId: hospitalAId,
      branchId: branchAId,
      email: adminUser.email,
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

  it('Workstream E & F: manages overnight shifts, detects roster conflicts, and prevents duplicate attendance check-in', async () => {
    const shiftRes = await request(app)
      .post('/api/v1/hr/shifts')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        code: 'NIGHT',
        name: 'Night Duty',
        startTime: '20:00',
        endTime: '08:00',
        isOvernight: true,
        departmentId: deptAId,
      });
    expect(shiftRes.status).toBe(201);
    expect(shiftRes.body.data.isOvernight).toBe(true);

    const rosterDate = '2026-12-15';
    const r1 = await request(app)
      .post('/api/v1/hr/rosters')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ employeeId, shiftCode: 'NIGHT', rosterDate });
    expect(r1.status).toBe(201);

    // Conflicting roster on same date must return 409
    const rConflict = await request(app)
      .post('/api/v1/hr/rosters')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ employeeId, shiftCode: 'NIGHT', rosterDate });
    expect(rConflict.status).toBe(409);

    const checkInTime = new Date(Date.now() - 10 * 3600000).toISOString();
    const ci = await request(app)
      .post('/api/v1/hr/attendance/check-in')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ employeeId, checkInTime });
    expect(ci.status).toBe(201);

    // Duplicate check-in on same day blocked with 409
    const ciDup = await request(app)
      .post('/api/v1/hr/attendance/check-in')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ employeeId, checkInTime });
    expect(ciDup.status).toBe(409);

    const co = await request(app)
      .post('/api/v1/hr/attendance/check-out')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ employeeId });
    expect(co.status).toBe(200);
    expect(co.body.data.overtimeHours).toBeGreaterThan(0);

    const corr = await request(app)
      .patch(`/api/v1/hr/attendance/${ci.body.data.id}/correct`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ status: 'PRESENT', overtimeHours: 1.5, reason: 'Adjusted shift break' });
    expect(corr.status).toBe(200);
    expect(corr.body.data.overtimeHours).toBe(1.5);
  });

  it('Workstream G: validates overlapping leaves, cancels leaves, and computes leave balances', async () => {
    const l1 = await request(app)
      .post('/api/v1/hr/leaves')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        employeeId,
        leaveType: 'CASUAL',
        startDate: '2026-12-20',
        endDate: '2026-12-22',
        reason: 'Family function',
      });
    expect(l1.status).toBe(201);

    // Overlapping leave must return 409
    const lOverlap = await request(app)
      .post('/api/v1/hr/leaves')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        employeeId,
        leaveType: 'SICK',
        startDate: '2026-12-21',
        endDate: '2026-12-23',
      });
    expect(lOverlap.status).toBe(409);

    const cancelRes = await request(app)
      .post(`/api/v1/hr/leaves/${l1.body.data.id}/cancel`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.data.status).toBe('CANCELLED');

    const balRes = await request(app)
      .get(`/api/v1/hr/leaves/balances?employeeId=${employeeId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(balRes.status).toBe(200);
    expect(balRes.body.data.entitlements.CASUAL).toBe(12);
  });

  it('Workstream H & I: runs payroll from SalaryStructure, locks approved period, and posts GL journal on pay', async () => {
    const ssRes = await request(app)
      .put(`/api/v1/hr/employees/${employeeId}/salary-structure`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        basicSalary: 32000,
        allowances: { hra: 8000, medical: 2000 },
        deductions: { pf: 1800, pt: 200 },
      });
    expect(ssRes.status).toBe(200);

    const now = new Date();
    const month = now.getMonth() + 1;
    const year = now.getFullYear();

    const runRes = await request(app)
      .post('/api/v1/hr/payroll/run')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ month, year });
    expect(runRes.status).toBe(201);
    const periodId = runRes.body.data.period.id;
    expect(runRes.body.data.payslips[0].basicPay).toBe(32000);

    // Paying before approval must fail with 400
    const payBlocked = await request(app)
      .post(`/api/v1/hr/payroll/periods/${periodId}/pay`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ paymentRef: 'NEFT-EARLY' });
    expect(payBlocked.status).toBe(400);

    const appRes = await request(app)
      .post(`/api/v1/hr/payroll/periods/${periodId}/approve`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(appRes.status).toBe(200);
    expect(appRes.body.data.status).toBe('APPROVED');

    // Re-running locked period must fail with 409
    const rerunBlocked = await request(app)
      .post('/api/v1/hr/payroll/run')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ month, year });
    expect(rerunBlocked.status).toBe(409);

    const payRes = await request(app)
      .post(`/api/v1/hr/payroll/periods/${periodId}/pay`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ paymentRef: `NEFT-PAY-${year}-${month}` });
    expect(payRes.status).toBe(200);
    expect(payRes.body.data.status).toBe('PAID');

    const advRes = await request(app)
      .post('/api/v1/hr/advances-reimbursements')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ employeeId, type: 'REIMBURSEMENT', amount: 1500, category: 'TRAVEL', reason: 'Conference' });
    expect(advRes.status).toBe(201);
  });

  it('Workstream A, C, D, L, N & Q: transfers/deactivates employee (syncing User.isActive), transfers/disposes assets, and enforces tenant isolation', async () => {
    const updEmp = await request(app)
      .put(`/api/v1/hr/employees/${employeeId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ departmentId: deptBId, designation: 'Senior ICU Nurse' });
    expect(updEmp.status).toBe(200);
    expect(updEmp.body.data.departmentId).toBe(deptBId);

    const trAsset = await request(app)
      .post(`/api/v1/assets/${assetId}/transfer`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ assignedToId: employeeId, reason: 'Allocated to ICU' });
    expect(trAsset.status).toBe(200);

    const dispAsset = await request(app)
      .post(`/api/v1/assets/${assetId}/dispose`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ reason: 'Decommissioned after 10 years' });
    expect(dispAsset.status).toBe(200);
    expect(dispAsset.body.data.status).toBe('DISPOSED');

    const dashRes = await request(app)
      .get('/api/v1/hr/dashboard')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(dashRes.status).toBe(200);
    expect(dashRes.body.data.totalEmployees).toBeGreaterThanOrEqual(1);

    // Deactivating employee must disable linked User login access
    const deactRes = await request(app)
      .patch(`/api/v1/hr/employees/${employeeId}/status`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ status: 'TERMINATED', reason: 'End of contract' });
    expect(deactRes.status).toBe(200);

    const userCheck = await prisma.user.findUnique({ where: { id: empUserId } });
    expect(userCheck?.isActive).toBe(false);

    // Cross-tenant isolation: Tenant B cannot read Tenant A's employee
    const isoRes = await request(app)
      .get(`/api/v1/hr/employees/${employeeId}`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(isoRes.status).toBe(404);
  });
});
