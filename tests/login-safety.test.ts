import { randomUUID } from 'crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { prisma } from '../packages/database/src/index';
import { authService } from '../apps/api/src/services/authService';
import { currentStep, toBase32, totpCode } from '../apps/api/src/services/mfaService';
import { resolveConfiguredProvider } from '../apps/api/src/services/notificationDeliveryService';
import { messageWebhookUrl } from '../apps/api/src/utils/messageTargets';
import { stripSecretFields } from '../apps/api/src/utils/secretFields';
import { processJobPayload } from '../apps/worker/src/index';
import { resetInMemoryRateLimits } from '../apps/api/src/middleware/rateLimit';

const TENANT = 'TEST-LOGIN-SAFETY';
const stamp = Date.now();
const PASSWORD = `Pw-${randomUUID()}-A1`;
const NEW_PASSWORD = `Pw-${randomUUID()}-B2`;

let tenantId: string;
let hospitalId: string;
let adminToken: string;
const createdUserIds: string[] = [];

const login = (email: string, password: string) =>
  request(app).post('/api/v1/auth/login').send({ email, password });
const cookiesOf = (res: request.Response) =>
  ((res.headers['set-cookie'] as unknown as string[]) || []).map((c) => c.split(';')[0]).join('; ');
const as = (cookies: string) => ({
  get: (url: string) => request(app).get(url).set('Cookie', cookies),
  post: (url: string, body: object = {}) =>
    request(app)
      .post(url)
      .set('Cookie', cookies)
      .set('X-Requested-With', 'XMLHttpRequest')
      .set('Origin', 'http://localhost:3000')
      .send(body),
});

async function newUser(name: string, extra: object = {}) {
  const user = await prisma.user.create({
    data: {
      tenantId,
      email: `${name}-${stamp}@test-login-safety.com`,
      passwordHash: await authService.hashPassword(PASSWORD),
      firstName: name,
      lastName: 'Tester',
      ...extra,
    },
  });
  createdUserIds.push(user.id);
  return user;
}

beforeAll(async () => {
  const tenant = await prisma.tenant.upsert({
    where: { code: TENANT },
    update: { isActive: true },
    create: { name: 'Login Safety Test', code: TENANT, isActive: true },
  });
  tenantId = tenant.id;
  await Promise.all(
    ['foundation', 'patients', 'scheduling', 'opd', 'hr'].map((moduleId) =>
      prisma.tenantEntitlement.upsert({
        where: { tenantId_moduleId: { tenantId, moduleId } },
        update: { enabled: true },
        create: { tenantId, moduleId, enabled: true },
      })
    )
  );
  hospitalId = (
    (await prisma.hospital.findFirst({ where: { tenantId } })) ||
    (await prisma.hospital.create({ data: { tenantId, name: 'Login Safety Hospital', isActive: true } }))
  ).id;
  const admin = await newUser('admin');
  adminToken = authService.generateAccessToken({
    userId: admin.id,
    tenantId,
    hospitalId,
    email: admin.email,
    roles: ['Hospital Admin'],
    permissions: ['*'],
  } as any);
}, 60_000);

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetInMemoryRateLimits();
});

afterAll(async () => {
  await prisma.user.updateMany({ where: { id: { in: createdUserIds } }, data: { isActive: false } });
});

describe('Secrets stay on the server', () => {
  it('drops password hashes from a reply at any depth', async () => {
    const reply = { rows: [{ doctor: { user: { firstName: 'A', passwordHash: 'x' } } }], tokenHash: 'y' };
    expect(JSON.parse(JSON.stringify(reply, stripSecretFields))).toEqual({ rows: [{ doctor: { user: { firstName: 'A' } } }] });
    expect(JSON.stringify({ passwordHash: '[REDACTED]' }, stripSecretFields)).toBe('{"passwordHash":"[REDACTED]"}');
    expect(app.get('json replacer')).toBe(stripSecretFields);
  });

  it('keeps password reset codes out of the settings list', async () => {
    const key = `pwd_reset_${randomUUID()}`;
    await prisma.systemSetting.create({ data: { tenantId, key, value: '{"codeHash":"abc"}' } });
    const list = await request(app).get('/api/v1/settings').set('Authorization', `Bearer ${adminToken}`);
    expect(list.status).toBe(200);
    expect(list.text).not.toContain('pwd_reset_');
    const single = await request(app).get(`/api/v1/settings/${key}`).set('Authorization', `Bearer ${adminToken}`);
    expect(single.text).not.toContain('codeHash');
    const write = await request(app)
      .put(`/api/v1/settings/${key}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ value: '{"codeHash":"mine"}' });
    expect(write.status).toBeGreaterThanOrEqual(400);
    await prisma.systemSetting.deleteMany({ where: { tenantId, key } });
  }, 30_000);
});

describe('Messages never go to a public test inbox', () => {
  it('ignores webhook.site for email and SMS, and keeps a real provider', () => {
    vi.stubEnv('EMAIL_WEBHOOK_URL', 'https://webhook.site/abc');
    vi.stubEnv('SMS_WEBHOOK_URL', 'https://x.webhook.site/abc');
    expect(messageWebhookUrl('EMAIL')).toBeUndefined();
    expect(resolveConfiguredProvider('EMAIL').configured).toBe(false);
    expect(resolveConfiguredProvider('SMS').configured).toBe(false);
    vi.stubEnv('EMAIL_WEBHOOK_URL', 'https://mail.example.com/send');
    expect(messageWebhookUrl('EMAIL')).toBe('https://mail.example.com/send');
  });

  it('does not post job data to it from the background worker', async () => {
    vi.stubEnv('EMAIL_WEBHOOK_URL', 'https://webhook.site/abc');
    vi.stubEnv('SMS_WEBHOOK_URL', 'https://webhook.site/abc');
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    for (const job of ['reminders', 'notifications', 'scheduled_exports']) {
      expect((await processJobPayload(job, { to: 'patient' })).status).toBe('NOT_CONFIGURED');
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('Forgot password', () => {
  it('sends the code only to a real provider, locks after 5 wrong codes, and signs old sessions out', async () => {
    const user = await newUser('forgot');
    const old = await login(user.email, PASSWORD);
    expect(old.status, JSON.stringify(old.body)).toBe(200);

    const sent: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: any) => {
      sent.push(JSON.parse(init.body));
      return new Response('{}', { status: 200 });
    }));
    const ask = () => request(app).post('/api/v1/auth/forgot-password').send({ email: user.email });

    vi.stubEnv('SMTP_HOST', '');
    vi.stubEnv('EMAIL_WEBHOOK_URL', 'https://webhook.site/abc');
    const known = await ask();
    const unknown = await request(app).post('/api/v1/auth/forgot-password').send({ email: `nobody-${stamp}@test-login-safety.com` });
    expect(known.body).toEqual(unknown.body);
    await new Promise((r) => setTimeout(r, 1500));
    expect(sent).toHaveLength(0);

    vi.stubEnv('EMAIL_WEBHOOK_URL', 'https://mail.example.com/send');
    await ask();
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 8000 });
    const reset = (code: string) =>
      request(app).post('/api/v1/auth/reset-password').send({ email: user.email, code, newPassword: NEW_PASSWORD });

    const done = await reset(sent[0].code);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect((await as(cookiesOf(old)).get('/api/v1/auth/me')).status).toBe(401);
    expect((await login(user.email, NEW_PASSWORD)).status).toBe(200);

    await ask();
    await vi.waitFor(() => expect(sent).toHaveLength(2), { timeout: 8000 });
    const wrong = sent[1].code === '111111' ? '222222' : '111111';
    for (let i = 0; i < 4; i++) expect((await reset(wrong)).status).toBe(400);
    expect((await reset(wrong)).status).toBe(423);
    expect((await reset(sent[1].code)).status).toBe(423);
  }, 60_000);
});

describe('New staff from HR', () => {
  it('gives each person a different password that must be changed before anything else works', async () => {
    const create = (n: string) =>
      request(app)
        .post('/api/v1/hr/employees')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ firstName: 'Staff', lastName: n, email: `hr-${n}-${stamp}@test-login-safety.com`, designation: 'Nurse', employmentType: 'FULL_TIME' });
    const a = await create('One');
    const b = await create('Two');
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    createdUserIds.push(a.body.data.userId, b.body.data.userId);
    const temp = a.body.data.temporaryPassword;
    expect(temp).toMatch(/^[A-Z][a-z]{3}-\d{4}-[a-z]{4}$/);
    expect(b.body.data.temporaryPassword).not.toBe(temp);
    const list = await request(app).get('/api/v1/hr/employees').set('Authorization', `Bearer ${adminToken}`);
    expect(list.text).not.toContain(temp);

    const email = a.body.data.user.email;
    expect((await login(email, 'TempPass123!')).status).toBe(401);
    const first = await login(email, temp);
    expect(first.body.data.user.mustChangePassword).toBe(true);
    const session = as(cookiesOf(first));
    expect((await session.get('/api/v1/auth/me')).body.data.mustChangePassword).toBe(true);
    const blocked = await session.get('/api/v1/branches/allowed');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');

    expect((await session.post('/api/v1/auth/change-password', { currentPassword: temp, newPassword: temp })).status).toBe(400);
    const changed = await session.post('/api/v1/auth/change-password', { currentPassword: temp, newPassword: NEW_PASSWORD });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    const second = await login(email, NEW_PASSWORD);
    expect(second.body.data.user.mustChangePassword).toBe(false);
    expect((await as(cookiesOf(second)).get('/api/v1/branches/allowed')).body.error?.code).not.toBe('PASSWORD_CHANGE_REQUIRED');
  }, 60_000);
});

describe('Two-step login', () => {
  it('matches the published RFC 6238 codes', () => {
    const secret = toBase32(Buffer.from('12345678901234567890'));
    expect(secret).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(totpCode(secret, Math.floor(59 / 30))).toBe('287082');
    expect(totpCode(secret, Math.floor(1111111109 / 30))).toBe('081804');
    expect(totpCode(secret, Math.floor(20000000000 / 30))).toBe('353130');
  });

  it('asks for a code after the password, once per code, and accepts a recovery code once', async () => {
    const user = await newUser('twostep');
    const session = as(cookiesOf(await login(user.email, PASSWORD)));

    expect((await session.post('/api/v1/auth/mfa/setup', { password: 'wrong' })).status).toBe(400);
    const setup = await session.post('/api/v1/auth/mfa/setup', { password: PASSWORD });
    expect(setup.status, JSON.stringify(setup.body)).toBe(200);
    expect(setup.body.data.qrImage).toMatch(/^data:image\/png;base64,/);
    const secret = setup.body.data.setupKey.replace(/ /g, '');
    // Not confirmed yet, so login is unchanged
    expect((await login(user.email, PASSWORD)).body.data.mfaRequired).toBeUndefined();

    const step = currentStep();
    const enabled = await session.post('/api/v1/auth/mfa/enable', { code: totpCode(secret, step) });
    expect(enabled.status, JSON.stringify(enabled.body)).toBe(200);
    const recovery: string[] = enabled.body.data.recoveryCodes;
    expect(new Set(recovery).size).toBe(8);

    const first = await login(user.email, PASSWORD);
    expect(first.body.data).toEqual({ mfaRequired: true, mfaToken: expect.any(String) });
    expect(first.headers['set-cookie']).toBeUndefined();
    const mfaToken = first.body.data.mfaToken;
    // The first-step token opens nothing by itself
    expect((await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${mfaToken}`)).status).toBe(401);

    const verify = (code: string, token = mfaToken) =>
      request(app).post('/api/v1/auth/mfa/verify').send({ mfaToken: token, code });
    expect((await verify(totpCode(secret, step))).status).toBe(400); // already used to turn it on
    const ok = await verify(totpCode(secret, step + 1));
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.data.user.email).toBe(user.email);
    expect((await as(cookiesOf(ok)).get('/api/v1/auth/me')).status).toBe(200);
    expect((await verify(totpCode(secret, step + 1))).status).toBe(400);

    expect((await verify(recovery[0])).status).toBe(200);
    expect((await verify(recovery[0])).status).toBe(400);
    expect((await as(cookiesOf(ok)).get('/api/v1/auth/mfa')).body.data).toMatchObject({ enabled: true, recoveryCodesLeft: 7 });

    // Five wrong codes in a row lock the code step, and a correct password does not unlock it
    expect((await verify(recovery[1])).status).toBe(200);
    for (let i = 0; i < 4; i++) expect((await verify('0000000000')).status).toBe(400);
    expect((await verify('0000000000')).status).toBe(423);
    expect((await login(user.email, PASSWORD)).status).toBe(423);

    // The admin can turn it off for someone who lost the phone
    const users = await request(app).get(`/api/v1/users?search=${encodeURIComponent(user.email)}`).set('Authorization', `Bearer ${adminToken}`);
    expect(users.body.data[0].mfaEnabled).toBe(true);
    const reset = await request(app).post(`/api/v1/users/${user.id}/reset-mfa`).set('Authorization', `Bearer ${adminToken}`).send({});
    expect(reset.status, JSON.stringify(reset.body)).toBe(200);
    expect((await login(user.email, PASSWORD)).body.data.user.email).toBe(user.email);
  }, 90_000);

  it('turning it off needs both the password and a code', async () => {
    const user = await newUser('turnoff');
    const session = as(cookiesOf(await login(user.email, PASSWORD)));
    const setup = await session.post('/api/v1/auth/mfa/setup', { password: PASSWORD });
    const secret = setup.body.data.setupKey.replace(/ /g, '');
    const enabled = await session.post('/api/v1/auth/mfa/enable', { code: totpCode(secret, currentStep()) });
    const code = enabled.body.data.recoveryCodes[0];
    expect((await session.post('/api/v1/auth/mfa/disable', { password: 'wrong', code })).status).toBe(400);
    expect((await session.post('/api/v1/auth/mfa/disable', { password: PASSWORD, code: '000000' })).status).toBe(400);
    expect((await session.post('/api/v1/auth/mfa/disable', { password: PASSWORD, code })).status).toBe(200);
    expect((await login(user.email, PASSWORD)).body.data.user.email).toBe(user.email);
  }, 60_000);
});
