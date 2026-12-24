import request from 'supertest';
import { app } from '../../apps/api/src/index';
import { prisma } from '../../packages/database/src/index';
import { authService } from '../../apps/api/src/services/authService';
import { standardRolePermissionKeys } from '../../apps/api/src/utils/standardRoles';

const MODULES = [
  'patients', 'scheduling', 'opd', 'emergency', 'ipd', 'icu', 'ot', 'pharmacy', 'inventory',
  'laboratory', 'radiology', 'billing', 'housekeeping',
];

type Method = 'get' | 'post' | 'patch' | 'put';
export type Caller = (method: Method, path: string, body?: object, headers?: Record<string, string>) => Promise<any>;

/**
 * A new hospital for one test file, with one login per standard role. Tokens carry the real
 * permission list of the role, so a missing permission fails the test like it would for staff.
 */
export async function createIpdHospital(label: string) {
  const suffix = `${label}${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const tenant = await prisma.tenant.create({ data: { name: `IPD Stage1 ${suffix}`, code: `IPDS1-${suffix}` } });
  const tenantId = tenant.id;
  await prisma.tenantEntitlement.createMany({
    data: MODULES.map((moduleId) => ({ tenantId, moduleId, enabled: true })),
  });
  const hospital = await prisma.hospital.create({ data: { tenantId, name: `Hospital ${suffix}` } });
  const branch = await prisma.branch.create({
    data: { hospitalId: hospital.id, name: 'Main', code: `BR-${suffix}` },
  });
  const department = await prisma.department.create({
    data: { branchId: branch.id, name: 'General Medicine', code: `GM-${suffix}` },
  });

  let logins = 0;
  const login = async (role: string, permissions?: string[]) => {
    const email = `${role.toLowerCase().replace(/\s/g, '.')}${++logins}.${suffix}@test.local`;
    const user = await prisma.user.create({
      data: { tenantId, email, passwordHash: 'not-a-real-hash', firstName: role, lastName: 'Tester' },
    });
    const token = authService.generateAccessToken({
      userId: user.id,
      tenantId,
      hospitalId: hospital.id,
      branchId: branch.id,
      email,
      roles: [role],
      permissions: permissions || standardRolePermissionKeys(role)!,
    });
    const call: Caller = (method, path, body, headers = {}) => {
      const req = request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${token}`).set(headers);
      return body ? req.send(body) : req;
    };
    return { userId: user.id, call };
  };

  const [doctor, nurse, pharmacist, lab, billing, admin, reception] = await Promise.all([
    login('Doctor'),
    login('Nurse'),
    login('Pharmacist'),
    login('Lab Technician'),
    login('Billing Clerk'),
    login('Super Admin', ['*']),
    login('Receptionist'),
  ]);
  const doctorProfile = await prisma.doctor.create({
    data: {
      userId: doctor.userId,
      branchId: branch.id,
      departmentId: department.id,
      specialization: 'Internal Medicine',
    },
  });

  let patients = 0;
  const newPatient = () =>
    prisma.patient.create({
      data: {
        tenantId,
        hospitalId: hospital.id,
        mrn: `MRN-${suffix}-${++patients}`,
        firstName: `Patient${patients}`,
        lastName: 'Test',
        dateOfBirth: new Date('1980-04-12'),
        gender: 'MALE',
        mobile: '9876543211',
      },
    });

  let wards = 0;
  const newWard = (wardType: string) =>
    prisma.ward.create({
      data: {
        tenantId,
        branchId: branch.id,
        departmentId: department.id,
        name: `${wardType} Ward ${++wards}`,
        code: `W${wards}-${suffix}`,
        wardType,
        capacity: 10,
      },
    });

  let beds = 0;
  const newBed = async (wardId: string, bedType = 'REGULAR', dailyRate?: number): Promise<string> => {
    const res = await admin.call('post', '/ipd/beds', { wardId, bedNumber: `B${++beds}-${suffix}`, bedType, dailyRate });
    if (res.status !== 201) throw new Error(`bed: ${JSON.stringify(res.body)}`);
    return res.body.data.id;
  };

  /** Adds a price the way the Tariffs screen stores it. */
  const setTariff = async (name: string, rate: number, code?: string) => {
    const res = await admin.call('post', '/billing/tariffs', {
      name,
      rate,
      code: code || `T-${suffix}-${Math.floor(Math.random() * 1e6)}`,
      category: 'MISC',
    });
    if (res.status !== 201) throw new Error(`tariff: ${JSON.stringify(res.body)}`);
    return res.body.data;
  };

  const admit = async (patientId: string, bedId?: string) => {
    const res = await doctor.call('post', '/ipd/admissions', { patientId, bedId, reason: 'Fever under evaluation' });
    if (res.status !== 201) throw new Error(`admit: ${JSON.stringify(res.body)}`);
    return res.body.data;
  };

  const billLines = (encounterId: string) =>
    prisma.billItem.findMany({
      where: { bill: { encounterId, status: { not: 'CANCELLED' } } },
      orderBy: { lineTotal: 'asc' },
    });

  /** Finalizes and pays every open bill of a stay in cash, like the billing desk does. */
  const settle = async (encounterId: string) => {
    const bills = await prisma.bill.findMany({ where: { encounterId, status: { notIn: ['CANCELLED', 'PAID'] } } });
    for (const bill of bills) {
      if (bill.status === 'DRAFT') {
        const fin = await billing.call('post', `/billing/bills/${bill.id}/finalize`);
        if (fin.status !== 200) throw new Error(`finalize: ${JSON.stringify(fin.body)}`);
      }
      const latest = await prisma.bill.findUnique({ where: { id: bill.id } });
      if (latest!.outstandingAmount! > 0) {
        const paid = await billing.call('post', `/billing/bills/${bill.id}/payments`, {
          amount: latest!.outstandingAmount,
          paymentMode: 'CASH',
        });
        if (paid.status >= 300) throw new Error(`pay: ${JSON.stringify(paid.body)}`);
      }
    }
  };

  return {
    prisma, tenantId, hospitalId: hospital.id, branchId: branch.id, departmentId: department.id,
    doctorId: doctorProfile.id, suffix, login,
    doctor, nurse, pharmacist, lab, billing, admin, reception,
    newPatient, newWard, newBed, setTariff, admit, billLines, settle,
  };
}

export type IpdHospital = Awaited<ReturnType<typeof createIpdHospital>>;

export const FIVE_RIGHTS = {
  patientVerificationChecked: true,
  medicationVerificationChecked: true,
  doseVerificationChecked: true,
  routeVerificationChecked: true,
  timeVerificationChecked: true,
};
