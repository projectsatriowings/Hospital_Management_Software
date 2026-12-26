import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { prisma } from '../packages/database/src/index';
import { authService } from '../apps/api/src/services/authService';
import { PLATFORM_TENANT_CODE } from '../apps/api/src/utils/platformTenant';
import { resolvePresetModules } from '../packages/modules/src/index';

const T = 120_000;
const PASSWORD = 'Password123!';
const suffix = `${Date.now().toString().slice(-7)}${Math.floor(Math.random() * 90 + 10)}`;
const platformEmail = `plat-clinic-${suffix}@atriowings.demo`;

const signIn = async (email: string) => {
  const res = await request(app)
    .post('/api/v1/auth/login')
    .set('X-HMS-Client-Type', 'machine')
    .send({ email, password: PASSWORD });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const auth = `Bearer ${res.body.data.accessToken}`;
  return {
    user: res.body.data.user,
    call: (method: 'get' | 'post' | 'put' | 'delete', path: string, body?: object) => {
      const req = request(app)[method](`/api/v1${path}`).set('Authorization', auth);
      return body ? req.send(body) : req;
    },
  };
};
type Session = Awaited<ReturnType<typeof signIn>>;

// The doctor is also the admin, and one front-desk person does every other job
describe('Small clinic: one login may hold several roles', () => {
  let platform: Session;
  let tenantId = '';
  const doctorEmail = `doctor-${suffix}@test.org`;
  const frontDeskEmail = `desk-${suffix}@test.org`;

  const onboard = (over: Record<string, unknown> = {}) =>
    platform.call('post', '/platform-admin/customers/onboard', {
      organizationName: 'Small Clinic Auto Test',
      organizationType: 'CLINIC',
      customerCode: `SMALL-${suffix}`,
      contactPerson: 'Clinic Tester',
      contactEmail: `contact-${suffix}@test.org`,
      contactPhone: '9876543210',
      address: '12 Main Road, Anna Nagar',
      state: 'Tamil Nadu',
      city: 'Chennai',
      hospitalName: 'Small Clinic Auto Test',
      branches: [{ name: 'Main Branch', code: 'MAIN-01' }],
      departments: [
        { name: 'Accounts', code: 'ACC', type: 'ADMINISTRATIVE' },
        { name: 'General Medicine', code: 'GEN', type: 'CLINICAL' },
      ],
      modules: resolvePresetModules('small-clinic').enabled,
      adminFirstName: 'Clinic',
      adminLastName: 'Doctor',
      adminEmail: doctorEmail,
      adminPassword: PASSWORD,
      adminIsDoctor: true,
      frontDesk: { firstName: 'Front', lastName: 'Desk', email: frontDeskEmail, password: PASSWORD },
      licenseExpiryDate: new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10),
      ...over,
    });

  beforeAll(async () => {
    const tenant = await prisma.tenant.findUnique({ where: { code: PLATFORM_TENANT_CODE } });
    const role = await prisma.role.findFirst({ where: { tenantId: tenant!.id, name: 'Platform Super Admin' } });
    await prisma.user.create({
      data: {
        tenantId: tenant!.id,
        email: platformEmail,
        passwordHash: await authService.hashPassword(PASSWORD),
        firstName: 'Platform',
        lastName: 'Tester',
        roles: { create: { roleId: role!.id } },
      },
    });
    platform = await signIn(platformEmail);
  }, T);

  afterAll(async () => {
    await prisma.user.updateMany({ where: { email: platformEmail }, data: { isActive: false } }).catch(() => {});
  });

  it('onboarding refuses the setup for a hospital, or one email for both people', async () => {
    const hospital = await onboard({ organizationType: 'HOSPITAL' });
    expect(hospital.status).toBe(400);
    expect(JSON.stringify(hospital.body)).toContain('only for the organization type Clinic');
    const sameEmail = await onboard({
      frontDesk: { firstName: 'Front', lastName: 'Desk', email: doctorEmail.toUpperCase(), password: PASSWORD },
    });
    expect(sameEmail.status).toBe(400);
    expect(JSON.stringify(sameEmail.body)).toContain('different email');
    const takenEmail = await onboard({
      frontDesk: { firstName: 'Front', lastName: 'Desk', email: platformEmail, password: PASSWORD },
    });
    expect(takenEmail.status).toBe(409);
    expect(takenEmail.body.error.message).toContain(platformEmail);
  }, T);

  it('onboarding creates both logins with their roles and a bookable doctor', async () => {
    const res = await onboard();
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data.frontDeskUser.email).toBe(frontDeskEmail);
    tenantId = res.body.data.tenantId;
    const doctor = await prisma.doctor.findFirst({
      where: { user: { email: doctorEmail } },
      include: { department: true, user: { include: { roles: { include: { role: true } } } } },
    });
    expect(doctor!.user.roles.map((r) => r.role.name).sort()).toEqual(['Doctor', 'Hospital Admin']);
    expect(doctor).toMatchObject({ isActive: true, doctorType: 'CLINIC', accessAreas: ['TELEMEDICINE'] });
    // The first department is an office, so the doctor goes to the first clinical one
    expect(doctor!.department!.name).toBe('General Medicine');
    expect(await prisma.doctorSchedule.count({ where: { doctorId: doctor!.id } })).toBe(6);
  }, T);

  it('the doctor sees patients and runs the clinic from one login', async () => {
    const doctor = await signIn(doctorEmail);
    expect(doctor.user.organizationType).toBe('CLINIC');
    for (const p of [
      'opd.consultation.create', 'opd.prescriptions.create', 'scheduling.appointments.create',
      'telemedicine.consult', 'staff.create', 'settings.update', 'analytics.view',
    ]) {
      expect(doctor.user.permissions, p).toContain(p);
    }
    expect((await doctor.call('get', '/users')).status).toBe(200);
    const day = await doctor.call('get', '/analytics/my-day');
    expect(day.body.data.isDoctor, JSON.stringify(day.body)).toBe(true);
    expect((await doctor.call('get', '/analytics/dashboard')).status).toBe(200);
  }, T);

  it('the front desk does reception, vitals, pharmacy and billing, but not the admin or doctor work', async () => {
    const desk = await signIn(frontDeskEmail);
    expect([...desk.user.roles].sort()).toEqual(['Billing Clerk', 'Nurse', 'Pharmacist', 'Receptionist']);
    for (const p of [
      'patients.create', 'scheduling.appointments.create', 'scheduling.queue.manage', 'opd.vitals.create',
      'pharmacy.dispense', 'pharmacy.pos', 'inventory.adjust', 'billing.bills.create', 'billing.payments.create',
    ]) {
      expect(desk.user.permissions, p).toContain(p);
    }
    for (const p of ['opd.prescriptions.create', 'staff.create', 'settings.update', 'audit.read', 'roles.assign']) {
      expect(desk.user.permissions, p).not.toContain(p);
    }
    for (const path of ['/patients', '/scheduling/appointments', '/pharmacy/queue', '/inventory/items', '/billing/bills']) {
      const res = await desk.call('get', path);
      expect(res.status, `${path} ${JSON.stringify(res.body).slice(0, 200)}`).toBe(200);
    }
    expect((await desk.call('get', '/users')).status).toBe(403);
  }, T);

  it('booking requests reach the doctor who is also the admin', async () => {
    const doctorRow = await prisma.doctor.findFirst({ where: { user: { email: doctorEmail } }, include: { branch: true } });
    const patient = await prisma.patient.create({
      data: {
        tenantId, hospitalId: doctorRow!.branch!.hospitalId, mrn: `MRN-${suffix}`, firstName: 'Kavin', lastName: 'Test',
        dateOfBirth: new Date('1990-01-01'), gender: 'MALE', mobile: '9876543211',
      },
    });
    const startTime = new Date(Date.now() + 2 * 86400000);
    const requested = await prisma.appointment.create({
      data: {
        tenantId, patientId: patient.id, doctorId: doctorRow!.id, branchId: doctorRow!.branchId,
        departmentId: doctorRow!.departmentId!, appointmentDate: startTime, type: 'NEW',
        startTime, endTime: new Date(startTime.getTime() + 15 * 60000), status: 'REQUESTED',
      },
    });
    const doctor = await signIn(doctorEmail);
    const list = await doctor.call('get', '/scheduling/appointments');
    expect(list.body.data.map((a: any) => a.id)).toContain(requested.id);
  }, T);

  it('Users & Roles saves several roles in a clinic and keeps one role in a hospital', async () => {
    const doctor = await signIn(doctorEmail);
    const roles: Array<{ id: string; name: string }> = (await doctor.call('get', '/roles')).body.data;
    const ids = (...names: string[]) => names.map((n) => roles.find((r) => r.name === n)!.id);
    const newUser = (email: string, roleIds: string[]) => ({
      firstName: 'New', lastName: 'Person', email, password: PASSWORD, roleIds,
    });

    const helper = await doctor.call('post', '/users', newUser(`helper-${suffix}@test.org`, ids('Receptionist', 'Nurse')));
    expect(helper.status, JSON.stringify(helper.body)).toBe(201);
    const helperId = helper.body.data.id;
    const plusRole = await doctor.call('post', `/roles/${ids('Pharmacist')[0]}/assign`, { userId: helperId });
    expect(plusRole.status, JSON.stringify(plusRole.body)).toBe(201);
    const edited = await doctor.call('put', `/users/${helperId}`, { roleIds: ids('Receptionist', 'Doctor') });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect([...edited.body.data.roles].sort()).toEqual(['Doctor', 'Receptionist']);
    expect(edited.body.data.doctor).not.toBeNull();
    // A second doctor without the admin role still sees only their own appointments
    await doctor.call('put', `/users/${helperId}`, { roleIds: ids('Doctor') });
    const plainDoctor = await signIn(`helper-${suffix}@test.org`);
    const own = await plainDoctor.call('get', '/scheduling/appointments');
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    expect(own.body.data).toEqual([]);
    // Taking the Doctor role away hides them from booking again
    await doctor.call('put', `/users/${helperId}`, { roleIds: ids('Receptionist') });
    expect((await prisma.doctor.findFirst({ where: { userId: helperId } }))!.isActive).toBe(false);

    // The only admin cannot untick their own admin role and lock the clinic out
    const lockout = await doctor.call('put', `/users/${doctor.user.id}`, { roleIds: ids('Doctor') });
    expect(lockout.status).toBe(409);
    expect((await doctor.call('get', '/users')).status).toBe(200);

    await prisma.tenant.update({ where: { id: tenantId }, data: { organizationType: 'HOSPITAL' } });
    try {
      const refused = [
        await doctor.call('post', '/users', newUser(`second-${suffix}@test.org`, ids('Receptionist', 'Nurse'))),
        await doctor.call('put', `/users/${helperId}`, { roleIds: ids('Receptionist', 'Nurse') }),
        await doctor.call('post', `/roles/${ids('Nurse')[0]}/assign`, { userId: helperId }),
      ];
      expect(refused.map((r) => r.status)).toEqual([400, 400, 409]);
    } finally {
      await prisma.tenant.update({ where: { id: tenantId }, data: { organizationType: 'CLINIC' } });
    }
  }, T);
});
