import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { prisma } from '../packages/database/src/index';
import { authService } from '../apps/api/src/services/authService';

describe('Stage 0.4: IPD Discharge Billing Clearance Integration', () => {
  let token: string;
  let tenantId: string;
  let hospitalId: string;
  let branchId: string;
  let deptId: string;
  let doctorId: string;
  let userId: string;
  let patientId: string;
  let encounterId: string;
  let admissionId: string;
  let wardId: string;
  let bedId: string;

  beforeAll(async () => {
    const suffix = Date.now().toString();
    const tenant = await prisma.tenant.create({
      data: { name: `IPD Clearance Tenant ${suffix}`, code: `IPD-CLR-${suffix}` },
    });
    tenantId = tenant.id;

    await prisma.tenantEntitlement.createMany({
      data: [
        { tenantId, moduleId: 'patients', enabled: true },
        { tenantId, moduleId: 'ipd', enabled: true },
        { tenantId, moduleId: 'billing', enabled: true },
        { tenantId, moduleId: 'housekeeping', enabled: true },
      ],
    });

    const hospital = await prisma.hospital.create({
      data: { tenantId, name: `IPD Clearance Hospital ${suffix}` },
    });
    hospitalId = hospital.id;
    const branch = await prisma.branch.create({
      data: { hospitalId, name: 'Main Branch', code: `BR-CLR-${suffix}` },
    });
    branchId = branch.id;
    const dept = await prisma.department.create({
      data: { branchId, name: 'General Medicine', code: `MED-${suffix}` },
    });
    deptId = dept.id;

    const user = await prisma.user.create({
      data: {
        tenantId,
        email: `ipd.clr.${suffix}@test.local`,
        passwordHash: await authService.hashPassword('Password123!'),
        firstName: 'Clearance',
        lastName: 'Tester',
      },
    });
    userId = user.id;

    const staff = await prisma.staff.create({
      data: { userId, branchId, departmentId: deptId, designation: 'Consultant' },
    });
    const doctor = await prisma.doctor.create({
      data: {
        userId,
        staffId: staff.id,
        branchId,
        departmentId: deptId,
        specialization: 'Internal Medicine',
      },
    });
    doctorId = doctor.id;

    const patient = await prisma.patient.create({
      data: {
        tenantId,
        hospitalId,
        mrn: `MRN-CLR-${suffix}`,
        firstName: 'Arjun',
        lastName: 'Menon',
        dateOfBirth: new Date('1980-04-12'),
        gender: 'MALE',
        mobile: '9876543211',
      },
    });
    patientId = patient.id;

    const ward = await prisma.ward.create({
      data: {
        tenantId,
        branchId,
        departmentId: deptId,
        name: `Ward CLR ${suffix}`,
        code: `WCLR-${suffix}`,
        wardType: 'GENERAL',
        capacity: 10,
      },
    });
    wardId = ward.id;

    const bed = await prisma.bed.create({
      data: {
        wardId,
        bedNumber: `B-${suffix.slice(-4)}`,
        bedType: 'STANDARD',
        status: 'OCCUPIED',
      },
    });
    bedId = bed.id;

    const encounter = await prisma.encounter.create({
      data: {
        tenantId,
        hospitalId,
        branchId,
        departmentId: deptId,
        doctorId,
        patientId,
        type: 'IPD',
        status: 'IN_PROGRESS',
      },
    });
    encounterId = encounter.id;

    const admission = await prisma.admission.create({
      data: {
        tenantId,
        hospitalId,
        branchId,
        patientId,
        encounterId,
        departmentId: deptId,
        admittingDocId: doctorId,
        attendingDocId: doctorId,
        admissionNumber: `ADM-CLR-${suffix}`,
        admissionType: 'ELECTIVE',
        admissionSource: 'OPD',
        status: 'ADMITTED',
      },
    });
    admissionId = admission.id;

    await prisma.bedAllocation.create({
      data: {
        admissionId,
        bedId,
        status: 'ACTIVE',
        allocatedById: userId,
      },
    });

    token = authService.generateAccessToken({
      userId,
      tenantId,
      hospitalId,
      branchId,
      email: user.email,
      roles: ['Hospital Admin'],
      permissions: ['*'],
    });
  });

  // Bed days are added to the running bill before clearance, so they are part of what is due
  const totalDue = async () => {
    const bills = await prisma.bill.findMany({ where: { encounterId, status: { not: 'CANCELLED' } } });
    return bills.reduce((sum, b) => sum + (b.outstandingAmount || 0), 0);
  };

  it('blocks discharge for DRAFT, INVOICED, FINALIZED, and PARTIALLY_PAID bills consistently with billing clearance API', async () => {
    const statusesToBlock = ['DRAFT', 'INVOICED', 'FINALIZED', 'PARTIALLY_PAID'];
    for (const status of statusesToBlock) {
      const paidAmount = status === 'PARTIALLY_PAID' ? 400 : 0;
      const outstandingAmount = 1000 - paidAmount;

      const bill = await prisma.bill.create({
        data: {
          tenantId,
          hospitalId,
          branchId,
          patientId,
          encounterId,
          billNumber: `INV-CLR-${status}-${Date.now()}`,
          billType: 'IPD',
          status,
          subTotal: 1000,
          grossTotal: 1000,
          patientPayable: 1000,
          paidAmount,
          outstandingAmount,
          createdById: userId,
        },
      });

      const [billingClearanceRes, ipdClearanceRes] = await Promise.all([
        request(app)
          .get(`/api/v1/billing/clearance/admission/${admissionId}`)
          .set('Authorization', `Bearer ${token}`),
        request(app)
          .get(`/api/v1/ipd/admissions/${admissionId}/billing-clearance`)
          .set('Authorization', `Bearer ${token}`),
      ]);
      expect(billingClearanceRes.status).toBe(200);
      expect(billingClearanceRes.body.data.cleared).toBe(false);
      const due = await totalDue();
      expect(due).toBeGreaterThanOrEqual(outstandingAmount);
      expect(billingClearanceRes.body.data.outstandingAmount).toBe(due);

      expect(ipdClearanceRes.status).toBe(200);
      expect(ipdClearanceRes.body.data.cleared).toBe(false);
      expect(ipdClearanceRes.body.data.outstandingAmount).toBe(due);

      const dischargeRes = await request(app)
        .post(`/api/v1/ipd/admissions/${admissionId}/discharge`)
        .set('Authorization', `Bearer ${token}`)
        .send({});
      expect(dischargeRes.status).toBe(400);
      expect(dischargeRes.body.error.code).toBe('BILLING_CLEARANCE_REQUIRED');

      await prisma.bill.update({
        where: { id: bill.id },
        data: { status: 'CANCELLED', outstandingAmount: 0 },
      });
    }
  });

  it('allows discharge when bills are PAID or CANCELLED', async () => {
    await prisma.bill.create({
      data: {
        tenantId,
        hospitalId,
        branchId,
        patientId,
        encounterId,
        billNumber: `INV-CLR-PAID-${Date.now()}`,
        billType: 'IPD',
        status: 'PAID',
        subTotal: 1000,
        grossTotal: 1000,
        patientPayable: 1000,
        paidAmount: 1000,
        outstandingAmount: 0,
        createdById: userId,
      },
    });

    await prisma.dischargeSummary.create({
      data: {
        tenantId,
        admissionId,
        finalDiagnosis: 'Viral fever',
        hospitalCourse: 'Recovered on supportive care',
        dischargeCondition: 'STABLE',
        createdById: userId,
        completedById: userId,
      },
    });
    // The bed days of the stay are settled too
    for (const b of await prisma.bill.findMany({
      where: { encounterId, status: { notIn: ['CANCELLED', 'PAID'] } },
    })) {
      await prisma.bill.update({
        where: { id: b.id },
        data: { status: 'PAID', paidAmount: b.grossTotal, outstandingAmount: 0, patientPayable: 0 },
      });
    }

    const [billingClearanceRes, ipdClearanceRes] = await Promise.all([
      request(app)
        .get(`/api/v1/billing/clearance/admission/${admissionId}`)
        .set('Authorization', `Bearer ${token}`),
      request(app)
        .get(`/api/v1/ipd/admissions/${admissionId}/billing-clearance`)
        .set('Authorization', `Bearer ${token}`),
    ]);
    expect(billingClearanceRes.status).toBe(200);
    expect(billingClearanceRes.body.data.cleared).toBe(true);
    expect(billingClearanceRes.body.data.outstandingAmount).toBe(0);

    expect(ipdClearanceRes.status).toBe(200);
    expect(ipdClearanceRes.body.data.cleared).toBe(true);
    expect(ipdClearanceRes.body.data.outstandingAmount).toBe(0);

    const dischargeRes = await request(app)
      .post(`/api/v1/ipd/admissions/${admissionId}/discharge`)
      .set('Authorization', `Bearer ${token}`)
      .send({});
    expect(dischargeRes.status).toBe(200);
    expect(dischargeRes.body.data.admission.status).toBe('DISCHARGED');
  });
});
