import { randomUUID } from 'crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { prisma } from '../packages/database/src/index';
import { authService } from '../apps/api/src/services/authService';
import {
  DOCTOR_AREAS,
  DOCTOR_TYPES,
  DOCTOR_TYPE_DEFAULT_AREAS,
  doctorMayUse,
} from '../apps/api/src/utils/doctorAccess';
import {
  STANDARD_ROLE_PERMISSIONS,
  expandRolePermissions,
  resolveUserRolesAndPermissions,
} from '../apps/api/src/utils/standardRoles';
import * as web from '../apps/web/src/lib/doctorAccess';

const doctorRole = [{ role: { name: 'Doctor', permissions: [] } }] as any;
const permissionsFor = (areas: string[] | null) => resolveUserRolesAndPermissions(doctorRole, false, areas).permissions;

describe('Doctor access rules', () => {
  it('leaves a doctor without a type exactly as before', () => {
    expect([...permissionsFor(null)].sort()).toEqual([...expandRolePermissions(STANDARD_ROLE_PERMISSIONS.Doctor)].sort());
  });

  it('keeps OPD work and test ordering for a clinic doctor, and nothing from the other areas', () => {
    const perms = permissionsFor([]);
    for (const kept of [
      'opd.consultation.create',
      'patients.read',
      'scheduling.appointments.read',
      'laboratory.orders.create',
      'laboratory.catalog.read',
      'laboratory.results.read',
      'radiology.orders.create',
    ]) {
      expect(perms, kept).toContain(kept);
    }
    expect(perms.filter((p) => /^(ipd|icu|ot|emergency|telemedicine)\./.test(p))).toEqual([]);
    expect(perms).not.toContain('laboratory.worklist.read');
    expect(perms).not.toContain('radiology.worklist.read');
  });

  it('gives an ICU-only doctor the admitted patient data the ICU screen reads', () => {
    expect(doctorMayUse(['ICU'], 'icu.create')).toBe(true);
    expect(doctorMayUse(['ICU'], 'ipd.admissions.read')).toBe(true);
    expect(doctorMayUse(['ICU'], 'ipd.admissions.create')).toBe(false);
    expect(doctorMayUse(['ICU'], 'ot.schedules.read')).toBe(false);
  });

  it('never narrows another role held by the same user', () => {
    const { permissions } = resolveUserRolesAndPermissions(
      [...doctorRole, { role: { name: 'Nurse', permissions: [] } }] as any,
      false,
      []
    );
    for (const perm of expandRolePermissions(STANDARD_ROLE_PERMISSIONS.Nurse)) expect(permissions).toContain(perm);
  });

  it('keeps the web list the same as the API list', () => {
    expect(web.DOCTOR_AREAS.map((a) => a.id)).toEqual([...DOCTOR_AREAS]);
    expect(web.DOCTOR_TYPES.map((t) => t.id)).toEqual([...DOCTOR_TYPES]);
    for (const type of web.DOCTOR_TYPES) {
      expect(type.areas).toEqual(DOCTOR_TYPE_DEFAULT_AREAS[type.id as keyof typeof DOCTOR_TYPE_DEFAULT_AREAS]);
    }
  });
});

describe('Doctor menu', () => {
  const items = ['patients', 'opd', 'queue', 'crm'].map((id) => ({ id, label: id }));
  const menuFor = (access: string[] | null, visible = items) =>
    web.tidyDoctorMenu(access, visible, visible.map((i) => i.id));

  it('is unchanged without a doctor type', () => {
    expect(menuFor(null)).toEqual(items);
  });

  it('keeps one page for the day and drops hospital administration', () => {
    expect(menuFor([])).toEqual([
      { id: 'patients', label: 'patients' },
      { id: 'queue', label: 'My Queue' },
    ]);
  });

  it('keeps OPD Overview when the hospital has no queue page', () => {
    expect(menuFor([], items.filter((i) => i.id !== 'queue')).map((i) => i.id)).toEqual(['patients', 'opd']);
  });
});

describe('Doctor access through the API', () => {
  const stamp = Date.now();
  let tenantId: string;
  let hospitalId: string;
  let branchId: string;
  let departmentId: string;
  let doctorRoleId: string;
  let nurseRoleId: string;
  let adminToken: string;

  const asAdmin = (method: 'post' | 'put' | 'get', url: string) =>
    request(app)[method](url).set('Authorization', `Bearer ${adminToken}`);
  const newDoctor = (extra: object) =>
    asAdmin('post', '/api/v1/users').send({
      email: `doc.${randomUUID()}@test-doctor-access.com`,
      password: `T-${randomUUID()}`,
      firstName: 'Access',
      lastName: 'Doctor',
      branchId,
      departmentId,
      roleIds: [doctorRoleId],
      ...extra,
    });
  // Same token a browser login gets: no permission list, so the API resolves it on every request
  const tokenFor = (user: any) =>
    authService.generateAccessToken(
      { userId: user.id, tenantId, hospitalId, branchId, email: user.email, roles: ['Doctor'], permissions: [] },
      { compactPermissions: true }
    );
  const statusOf = async (token: string, url: string) =>
    (await request(app).get(url).set('Authorization', `Bearer ${token}`)).status;

  beforeAll(async () => {
    const tenant = await prisma.tenant.upsert({
      where: { code: 'TEST-DOCTOR-ACCESS' },
      update: { isActive: true },
      create: { name: 'Doctor Access Test', code: 'TEST-DOCTOR-ACCESS', isActive: true },
    });
    tenantId = tenant.id;
    await Promise.all(
      ['foundation', 'patients', 'scheduling', 'opd', 'ipd', 'icu', 'ot', 'emergency', 'telemedicine', 'laboratory', 'radiology'].map(
        (moduleId) =>
          prisma.tenantEntitlement.upsert({
            where: { tenantId_moduleId: { tenantId, moduleId } },
            update: { enabled: true },
            create: { tenantId, moduleId, enabled: true },
          })
      )
    );
    hospitalId = (
      (await prisma.hospital.findFirst({ where: { tenantId } })) ||
      (await prisma.hospital.create({ data: { tenantId, name: 'Doctor Access Hospital', isActive: true } }))
    ).id;
    branchId = (
      (await prisma.branch.findFirst({ where: { hospitalId } })) ||
      (await prisma.branch.create({ data: { hospitalId, name: 'Main', code: `DA-${stamp}`, isActive: true } }))
    ).id;
    departmentId = (
      (await prisma.department.findFirst({ where: { branchId } })) ||
      (await prisma.department.create({ data: { branchId, name: 'General', code: `DG-${stamp}`, isActive: true } }))
    ).id;

    const role = (name: string) =>
      prisma.role.upsert({
        where: { tenantId_name: { tenantId, name } },
        update: {},
        create: { tenantId, name, isSystem: true },
      });
    doctorRoleId = (await role('Doctor')).id;
    nurseRoleId = (await role('Nurse')).id;
    // The hospital's stored Doctor role lists OT too, so the permission check's database fallback is covered
    const otRead = await prisma.permission.upsert({
      where: { category_action: { category: 'ot', action: 'schedules.read' } },
      update: {},
      create: { category: 'ot', action: 'schedules.read' },
    });
    await prisma.rolePermission.upsert({
      where: { roleId_permissionId: { roleId: doctorRoleId, permissionId: otRead.id } },
      update: {},
      create: { roleId: doctorRoleId, permissionId: otRead.id },
    });

    const admin = await prisma.user.upsert({
      where: { email: 'admin@test-doctor-access.com' },
      update: { tenantId, isActive: true },
      create: {
        tenantId,
        email: 'admin@test-doctor-access.com',
        passwordHash: 'not-used',
        firstName: 'Access',
        lastName: 'Admin',
      },
    });
    adminToken = authService.generateAccessToken({
      userId: admin.id,
      tenantId,
      hospitalId,
      branchId,
      email: admin.email,
      roles: ['Hospital Admin'],
      permissions: expandRolePermissions(STANDARD_ROLE_PERMISSIONS['Hospital Admin']),
    });
  }, 60_000);

  it('blocks pages outside the type, then opens them as soon as the admin changes it', async () => {
    const created = await newDoctor({ doctorType: 'CLINIC' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.data.doctor).toMatchObject({ doctorType: 'CLINIC', accessAreas: [] });
    const token = tokenFor(created.body.data);

    expect(await statusOf(token, '/api/v1/opd/encounters')).toBe(200);
    expect(await statusOf(token, '/api/v1/ot/schedules')).toBe(403);
    expect(await statusOf(token, '/api/v1/ipd/admissions')).toBe(403);
    expect(await statusOf(token, '/api/v1/icu/flowsheets')).toBe(403);
    expect(await statusOf(token, '/api/v1/emergency/board')).toBe(403);

    const me = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
    expect(me.body.data.doctorAccess).toEqual([]);

    const updated = await asAdmin('put', `/api/v1/users/${created.body.data.id}`).send({ doctorType: 'SURGEON' });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    expect(updated.body.data.doctor).toMatchObject({ doctorType: 'SURGEON', accessAreas: ['INPATIENT', 'OT'] });

    expect(await statusOf(token, '/api/v1/ot/schedules')).toBe(200);
    expect(await statusOf(token, '/api/v1/ipd/admissions')).toBe(200);
    // Inpatient access alone does not open the ICU, although both read admissions
    expect(await statusOf(token, '/api/v1/icu/flowsheets')).toBe(403);
  }, 60_000);

  it('saves the areas the admin ticked instead of the usual ones for the type', async () => {
    const created = await newDoctor({ doctorType: 'CLINIC', accessAreas: ['OT'] });
    expect(created.status).toBe(201);
    const token = tokenFor(created.body.data);
    expect(await statusOf(token, '/api/v1/ot/schedules')).toBe(200);
    expect(await statusOf(token, '/api/v1/ipd/admissions')).toBe(403);
  }, 60_000);

  it('does not restrict a doctor created without a type', async () => {
    const created = await newDoctor({});
    expect(created.status).toBe(201);
    expect(created.body.data.doctor.doctorType).toBeNull();
    const token = tokenFor(created.body.data);
    expect(await statusOf(token, '/api/v1/ot/schedules')).toBe(200);
    expect(await statusOf(token, '/api/v1/icu/flowsheets')).toBe(200);
    const me = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
    expect(me.body.data.doctorAccess).toBeNull();
  }, 60_000);

  it('rejects doctor access on other roles, unknown values, and changes by a doctor', async () => {
    const nurse = await newDoctor({ roleIds: [nurseRoleId], doctorType: 'SURGEON' });
    expect(nurse.status).toBe(400);
    expect((await newDoctor({ doctorType: 'WIZARD' })).status).toBe(400);
    expect((await newDoctor({ accessAreas: ['OT'] })).status).toBe(400);

    const created = await newDoctor({ doctorType: 'CLINIC' });
    const self = await request(app)
      .put(`/api/v1/users/${created.body.data.id}`)
      .set('Authorization', `Bearer ${tokenFor(created.body.data)}`)
      .send({ accessAreas: ['OT'] });
    expect(self.status).toBe(403);
  }, 60_000);
});
