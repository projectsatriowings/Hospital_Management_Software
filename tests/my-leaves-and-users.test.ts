import { describe, it, expect, beforeAll, vi } from 'vitest';
import { createIpdHospital, IpdHospital } from './helpers/ipdHospital';
import { errorHandler } from '../apps/api/src/middleware/errorHandler';

const T = 120_000;

// The test hospital has not bought the HR module
describe('My Leaves and Users & Roles in a hospital without the HR module', () => {
  let h: IpdHospital;

  beforeAll(async () => {
    h = await createIpdHospital('leave');
  }, T);

  it('every staff login can save a shift schedule and ask for leave', async () => {
    expect((await h.nurse.call('get', '/hr/my-schedule')).body.data).toMatchObject({ days: [] });
    const days = [{ dayOfWeek: 1, enabled: true, morningEnabled: true, morningStart: '08:00', morningEnd: '14:00' }];
    expect((await h.nurse.call('put', '/hr/my-schedule', { days })).status).toBe(200);
    expect((await h.nurse.call('get', '/hr/my-schedule')).body.data.days).toEqual(days);

    const asked = await h.nurse.call('post', '/hr/my-leaves', {
      fromDate: '2027-01-11', toDate: '2027-01-12', leaveType: 'FULL_DAY', reason: 'Family function',
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    const mine = await h.nurse.call('get', '/hr/my-leaves');
    expect(mine.body.data.map((l: any) => l.id)).toEqual([asked.body.data.id]);
    // Someone else's login does not see it
    expect((await h.reception.call('get', '/hr/my-leaves')).body.data).toEqual([]);

    const inbox = await h.admin.call('get', '/approvals?type=LEAVE_REQUEST');
    expect(JSON.stringify(inbox.body)).toContain(asked.body.data.id);
    const decided = await h.admin.call('post', `/approvals/LEAVE_REQUEST/${asked.body.data.id}/decide`, { decision: 'APPROVED' });
    expect(decided.status, JSON.stringify(decided.body)).toBe(200);
    expect((await h.nurse.call('get', '/hr/my-leaves')).body.data[0].status).toBe('APPROVED');
  }, T);

  it('the rest of the HR module stays closed', async () => {
    for (const path of ['/hr/employees', '/hr/leaves', '/hr/payroll/periods', '/hr/dashboard']) {
      const res = await h.admin.call('get', path);
      expect(res.status, path).toBe(404);
      expect(res.body.error.code).toBe('MODULE_NOT_ENABLED');
    }
  }, T);

  it('a doctor sees the same leave on My Schedule & Leave', async () => {
    const asked = await h.doctor.call('post', '/hr/my-leaves', {
      fromDate: '2027-02-01', toDate: '2027-02-01', leaveType: 'FULL_DAY', reason: 'Conference',
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    const onSchedulePage = await h.doctor.call('get', '/doctors/me/leaves');
    expect(onSchedulePage.body.data.map((l: any) => l.id)).toContain(asked.body.data.id);
  }, T);

  it('Users & Roles lists the staff with the fee of each doctor', async () => {
    await h.prisma.doctor.updateMany({ where: { userId: h.doctor.userId }, data: { consultationFee: 450 } });
    const role = await h.prisma.role.create({ data: { tenantId: h.tenantId, name: 'Doctor' } });
    await h.prisma.userRole.create({ data: { userId: h.doctor.userId, roleId: role.id } });
    const res = await h.admin.call('get', '/users?limit=50');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.find((u: any) => u.id === h.doctor.userId).doctor.consultationFee).toBe(450);
  }, T);

  it('a database error never shows the query or a file path to the user', () => {
    const json = vi.fn();
    const status = vi.fn(() => ({ json }));
    const error = Object.assign(new Error('Invalid `findMany()` invocation in C:\\hms\\users.ts:143'), {
      name: 'PrismaClientValidationError',
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    errorHandler(error, { id: 'r1' } as any, { status } as any, vi.fn());
    expect(status).toHaveBeenCalledWith(500);
    expect(JSON.stringify(json.mock.calls)).not.toMatch(/findMany|users\.ts/);
  });
});
