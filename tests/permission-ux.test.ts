import { describe, it, expect, vi } from 'vitest';
import { formatPermissionDeniedMessage, requireAnyPermission } from '../apps/api/src/middleware/auth';
import { resolveUserRolesAndPermissions } from '../apps/api/src/utils/standardRoles';

describe('Permission UX & Role-Permission Matrix', () => {
  it('formats human-readable 403 messages with zero raw dotted permission codes', () => {
    const msg1 = formatPermissionDeniedMessage('scheduling.appointments.create');
    expect(msg1).not.toMatch(/scheduling\.appointments\.create/);
    expect(msg1).toContain('book or confirm appointments');

    const msg2 = formatPermissionDeniedMessage('ipd.rounds.create');
    expect(msg2).not.toMatch(/ipd\.rounds\.create/);
    expect(msg2).toContain('document doctor round notes');

    const msgFallback = formatPermissionDeniedMessage('custom_domain.records.approve');
    expect(msgFallback).not.toMatch(/custom_domain\.records\.approve/);
    expect(msgFallback).toContain('Please contact your Hospital Administrator');
  });

  it('requireAnyPermission denies with clean 403 message when user lacks all listed permissions', () => {
    const mw = requireAnyPermission(['ipd.rounds.create', 'ipd.admissions.edit']);
    const next = vi.fn();
    const req: any = {
      user: { userId: 'u-nurse', roles: ['Nurse'], permissions: ['ipd.rounds.read', 'ipd.nursing.create'] },
      tenantId: 't-1',
      ip: '127.0.0.1',
      headers: {},
      originalUrl: '/api/v1/ipd/admissions/1/rounds',
    };
    mw(req, {} as any, next);
    expect(next).toHaveBeenCalledTimes(1);
    const err = next.mock.calls[0][0];
    expect(err.statusCode).toBe(403);
    expect(err.message).not.toMatch(/ipd\.rounds\.create/);
    expect(err.message).not.toMatch(/ipd\.admissions\.edit/);
  });

  it('enforces the authoritative role-permission matrix across standard roles', () => {
    const admin = resolveUserRolesAndPermissions([{ role: { name: 'Hospital Admin', permissions: [] } }]);
    expect(admin.permissions).toContain('scheduling.schedules.manage');
    expect(admin.permissions).not.toContain('scheduling.appointments.create');
    expect(admin.permissions).not.toContain('ipd.rounds.create');

    const nurse = resolveUserRolesAndPermissions([{ role: { name: 'Nurse', permissions: [] } }]);
    expect(nurse.permissions).toContain('ipd.nursing.create');
    expect(nurse.permissions).toContain('ipd.rounds.read');
    expect(nurse.permissions).not.toContain('ipd.rounds.create');
    expect(nurse.permissions).not.toContain('ipd.admissions.create');

    const doctor = resolveUserRolesAndPermissions([{ role: { name: 'Doctor', permissions: [] } }]);
    expect(doctor.permissions).toContain('ipd.rounds.create');
    expect(doctor.permissions).toContain('opd.consultation.create');
    expect(doctor.permissions).not.toContain('pharmacy.dispense');

    const recep = resolveUserRolesAndPermissions([{ role: { name: 'Receptionist', permissions: [] } }]);
    expect(recep.permissions).toContain('scheduling.appointments.create');
    expect(recep.permissions).not.toContain('opd.prescriptions.create');

    const pharm = resolveUserRolesAndPermissions([{ role: { name: 'Pharmacist', permissions: [] } }]);
    expect(pharm.permissions).toContain('pharmacy.dispense');
    expect(pharm.permissions).not.toContain('billing.bills.finalize');

    const billing = resolveUserRolesAndPermissions([{ role: { name: 'Billing Clerk', permissions: [] } }]);
    expect(billing.permissions).toContain('billing.payments.create');
    expect(billing.permissions).not.toContain('ipd.rounds.create');
  });
});
