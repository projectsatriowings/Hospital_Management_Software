import { randomUUID } from 'crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../apps/api/src/index';
import { authService } from '../apps/api/src/services/authService';
import { GUIDE_RELEASED_AT } from '../apps/api/src/services/guideService';
import { getEnv } from '../packages/config/src/index';
import { prisma } from '../packages/database/src/index';

const db = prisma as any;
const stamp = Date.now();
const afterRelease = new Date(GUIDE_RELEASED_AT.getTime() + 60_000);
const beforeRelease = new Date(GUIDE_RELEASED_AT.getTime() - 60_000);
const userIds: string[] = [];
let tenantId: string;
let patientId: string;
let hospitalId: string;

async function login(createdAt: Date, extra: object = {}, roles = ['Receptionist'], permissions: string[] = []) {
  const user = await db.user.create({
    data: {
      tenantId, createdAt, email: `guide-${randomUUID()}@test-guide.com`, firstName: 'Guide', lastName: 'Test',
      passwordHash: await authService.hashPassword(randomUUID()), ...extra,
    },
  });
  userIds.push(user.id);
  const token = authService.generateAccessToken({ userId: user.id, tenantId, hospitalId, email: user.email, roles, permissions } as any);
  return {
    id: user.id as string,
    get: async (url = '/api/v1/auth/guide') => (await request(app).get(url).set('Authorization', `Bearer ${token}`)).body.data,
    post: (body: object) => request(app).post('/api/v1/auth/guide').set('Authorization', `Bearer ${token}`).send(body),
  };
}

beforeAll(async () => {
  const tenant = await db.tenant.upsert({
    where: { code: 'TEST-GUIDE' }, update: { isActive: true }, create: { name: 'Guide Test', code: 'TEST-GUIDE', isActive: true },
  });
  tenantId = tenant.id;
  for (const moduleId of ['foundation', 'patients', 'patient_portal']) {
    await db.tenantEntitlement.upsert({
      where: { tenantId_moduleId: { tenantId, moduleId } }, update: { enabled: true }, create: { tenantId, moduleId, enabled: true },
    });
  }
  const hospital = (await db.hospital.findFirst({ where: { tenantId } })) || (await db.hospital.create({ data: { tenantId, name: 'Guide Hospital', isActive: true } }));
  hospitalId = hospital.id;
  const patient = await db.patient.create({
    data: { tenantId, hospitalId, mrn: `GUIDE-${stamp}`, firstName: 'Guide', lastName: 'Patient', gender: 'MALE', dateOfBirth: new Date('1990-01-01'), mobile: '9000000001' },
  });
  patientId = patient.id;
}, 60_000);

afterAll(async () => {
  await db.systemSetting.deleteMany({ where: { tenantId, OR: [{ key: { startsWith: 'guide_seen_' } }, { key: `portal_acct_${patientId}` }] } });
  await db.patient.deleteMany({ where: { id: patientId } });
  await db.user.deleteMany({ where: { id: { in: userIds } } });
}, 60_000);

describe('First-time guide is shown once', () => {
  it('starts for a new account one time only, also with two tabs open', async () => {
    const user = await login(afterRelease);
    expect(await user.get()).toEqual({ status: 'new', seen: [] });
    const starts = await Promise.all([user.post({ event: 'start' }), user.post({ event: 'start' })]);
    expect(starts.map((res) => res.body.data.first).sort()).toEqual([false, true]);
    expect((await user.get()).status).toBe('started');
    expect((await user.post({ event: 'start' })).body.data.first).toBe(false);
  }, 60_000);

  it('never starts for an account older than the guide', async () => {
    expect((await (await login(beforeRelease)).get()).status).toBe('off');
  }, 60_000);

  it('waits until the first password has been changed', async () => {
    const user = await login(afterRelease, { mustChangePassword: true });
    expect((await user.get()).status).toBe('wait');
    await db.user.update({ where: { id: user.id }, data: { mustChangePassword: false } });
    expect((await user.get()).status).toBe('new');
  }, 60_000);

  it('remembers pages that arrive together, and that it was skipped', async () => {
    const user = await login(afterRelease);
    await user.post({ event: 'start' });
    await Promise.all(['/patients', '/opd', '/patients', '/ipd/chart/[id]'].map((page) => user.post({ event: 'seen', page })));
    expect((await user.get()).seen.sort()).toEqual(['/ipd/chart/[id]', '/opd', '/patients']);
    await user.post({ event: 'skip' });
    expect((await user.get()).status).toBe('skipped');
  }, 60_000);

  it('refuses anything that is not a page, and a visitor without a login', async () => {
    const user = await login(afterRelease);
    expect((await user.post({ event: 'seen', page: 'javascript:alert(1)' })).status).toBe(400);
    expect((await user.post({ event: 'reset' })).status).toBe(400);
    expect((await request(app).get('/api/v1/auth/guide')).status).toBe(401);
  }, 60_000);

  it('stays out of the hospital settings list', async () => {
    const admin = await login(afterRelease, {}, ['Hospital Admin'], ['*']);
    await admin.post({ event: 'start' });
    expect(JSON.stringify(await admin.get('/api/v1/settings'))).not.toContain('guide_seen_');
  }, 60_000);

  it('works the same for a patient in the portal', async () => {
    const token = jwt.sign({ type: 'PATIENT_PORTAL', patientId, tenantId, hospitalId, mrn: `GUIDE-${stamp}` }, getEnv().JWT_SECRET, { expiresIn: '10m' });
    const url = '/api/v1/patient-portal/me/guide';
    const get = async () => (await request(app).get(url).set('Authorization', `Bearer ${token}`)).body.data;
    const post = (body: object) => request(app).post(url).set('Authorization', `Bearer ${token}`).send(body);
    expect((await get()).status).toBe('off');
    await db.systemSetting.create({ data: { tenantId, key: `portal_acct_${patientId}`, value: '{}', createdAt: afterRelease } });
    expect((await get()).status).toBe('new');
    expect((await post({ event: 'start' })).body.data.first).toBe(true);
    await post({ event: 'seen', page: '/portal#overview' });
    await post({ event: 'finish' });
    expect(await get()).toEqual({ status: 'finished', seen: ['/portal#overview'] });
  }, 60_000);
});
