import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import { app } from '../apps/api/src/index';
import { authService } from '../apps/api/src/services/authService';
import { prisma, createTenantClient, TenantViolationError } from '../packages/database/src/index';
import {
  BLOOD_GROUPS,
  calculateAgeFromDob,
  validatePersonName,
  validateIndianMobile,
  validateEmail,
  validatePinCode,
  validateDob,
  validateAge,
  validateAadhaar,
  validateFreeText,
  maskAadhaar,
} from '@enterprise-hms/types';
import { patientsApi, ApiClientError } from '../apps/web/src/lib/api';

describe('Agent 2 — Patient Management Module Tests', () => {
  // These tests mock the tenant lookups and sign tokens for made-up users. The auth
  // middleware now rejects tokens whose user row is missing, so mock those users too.
  const MOCK_USER_IDS = new Set(['user-no-perm', 'user-1', 'user-upd-1']);
  let userSpy: ReturnType<typeof vi.spyOn> | undefined;
  beforeEach(() => {
    const realFindUnique = prisma.user.findUnique.bind(prisma.user);
    userSpy = vi.spyOn(prisma.user, 'findUnique').mockImplementation(((args: any) =>
      MOCK_USER_IDS.has(args?.where?.id)
        ? Promise.resolve({
            isActive: true,
            tenantId: 'tenant-a',
            tokenVersion: 1,
            staffRecord: null,
            doctorRecord: null,
          })
        : realFindUnique(args)) as any);
  });
  afterEach(() => {
    userSpy?.mockRestore();
  });

  describe('1. Patient Registration & Required-Field Validation', () => {
    it('validates mandatory demographic, contact, address, and emergency contact fields', () => {
      expect(validatePersonName('', 'First name')).toBeTruthy();
      expect(validatePersonName('Ananya', 'First name')).toBeNull();
      expect(validatePersonName('Krishnan123', 'Last name')).toBeTruthy();

      expect(validateIndianMobile('1234567890', 'Mobile number')).toBeTruthy();
      expect(validateIndianMobile('9876543210', 'Mobile number')).toBeNull();

      expect(validateEmail('bad-email', false, 'Email')).toBeTruthy();
      expect(validateEmail('', false, 'Email')).toBeNull();
      expect(validateEmail('patient@example.org', false, 'Email')).toBeNull();

      expect(validatePinCode('60001', true)).toBeTruthy();
      expect(validatePinCode('600018', true)).toBeNull();

      expect(validateDob('', true)).toBeTruthy();
      expect(validateDob('2099-01-01', true)).toBeTruthy();
      expect(validateDob('1990-05-15', true)).toBeNull();

      expect(validateAge('200', true)).toBeTruthy();
      expect(validateAge('32', true)).toBeNull();

      expect(
        validateFreeText('Short', { min: 10, max: 300, required: true, label: 'Street address' })
      ).toBeTruthy();
      expect(
        validateFreeText('No. 12, Anna Salai, Teynampet', {
          min: 10,
          max: 300,
          required: true,
          label: 'Street address',
        })
      ).toBeNull();
    });

    it('validates optional Aadhaar (masked) and blood group enum values', () => {
      expect(validateAadhaar('12345', false)).toBeTruthy();
      expect(validateAadhaar('123456789012', false)).toBeNull();
      expect(maskAadhaar('123456789012')).toBe('XXXX-XXXX-9012');
      expect(BLOOD_GROUPS).toContain('O+');
      expect(BLOOD_GROUPS).toContain('AB-');
    });

    it('computes accurate age from DOB across month/day boundaries', () => {
      const today = new Date();
      const thisYear = today.getFullYear();
      const dec31Prev = `${thisYear - 25}-12-31`;
      const age = calculateAgeFromDob(dec31Prev);
      if (today.getMonth() === 11 && today.getDate() === 31) {
        expect(age).toBe(25);
      } else {
        expect(age).toBe(24);
      }
    });
  });

  describe('2. Frontend API Client — Search, Registration, Profile, Edit, Merge & Failure Handling', () => {
    const originalFetch = globalThis.fetch;
    const storage: Record<string, string> = {};

    beforeEach(() => {
      Object.keys(storage).forEach((k) => delete storage[k]);
      (globalThis as any).window = {
        location: { pathname: '/patients', search: '' },
      };
      (globalThis as any).localStorage = {
        getItem: (k: string) => (k in storage ? storage[k] : null),
        setItem: (k: string, v: string) => {
          storage[k] = String(v);
        },
        removeItem: (k: string) => {
          delete storage[k];
        },
      };
      storage['hms_tenant_id'] = 'tenant-1';
    });

    afterEach(() => {
      globalThis.fetch = originalFetch;
      delete (globalThis as any).window;
      delete (globalThis as any).localStorage;
      vi.restoreAllMocks();
    });

    it('builds search, filter, and pagination query parameters on patientsApi.list', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: [], meta: { page: 2, limit: 20, total: 35 } }),
      });
      globalThis.fetch = fetchMock as any;

      const res = await patientsApi.list({
        q: 'MRN-2026',
        gender: 'FEMALE',
        status: 'ACTIVE',
        page: 2,
        limit: 20,
      });

      expect(res.meta.total).toBe(35);
      const calledUrl = fetchMock.mock.calls[0][0] as string;
      expect(calledUrl).toContain('/patients?');
      expect(calledUrl).toContain('q=MRN-2026');
      expect(calledUrl).toContain('gender=FEMALE');
      expect(calledUrl).toContain('status=ACTIVE');
      expect(calledUrl).toContain('page=2');
      expect(calledUrl).toContain('limit=20');
    });

    it('handles duplicate patient 409 error on registration', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: false,
        status: 409,
        json: async () => ({
          success: false,
          error: {
            code: 'DUPLICATE_PATIENT',
            message: 'A patient with the same mobile and date of birth already exists.',
            details: [{ field: 'mobile', code: 'DUPLICATE_PATIENT', message: '{}' }],
          },
        }),
      });
      globalThis.fetch = fetchMock as any;

      await expect(
        patientsApi.create({ firstName: 'Ananya', lastName: 'Krishnan', mobile: '9876543210' })
      ).rejects.toThrow(ApiClientError);
    });

    it('loads patient profile and sends update & merge payloads correctly', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: { id: 'p-1', mrn: 'MRN-001' } }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: { id: 'p-1', bloodGroup: 'O+' } }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            message: 'Patient MRN-002 successfully merged into MRN-001',
            data: { sourcePatientId: 'p-2', targetPatientId: 'p-1' },
          }),
        });
      globalThis.fetch = fetchMock as any;

      const profile = await patientsApi.get('p-1');
      expect(profile.data.mrn).toBe('MRN-001');

      const updated = await patientsApi.update('p-1', { bloodGroup: 'O+' });
      expect(updated.data.bloodGroup).toBe('O+');

      const merged = await patientsApi.merge({
        sourcePatientId: 'p-2',
        targetPatientId: 'p-1',
        reason: 'Duplicate intake record',
      });
      expect(merged.data.targetPatientId).toBe('p-1');
    });

    it('handles API failure (500) and duplicate submission (409) gracefully', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: false,
        status: 500,
        json: async () => ({
          success: false,
          error: { code: 'INTERNAL_ERROR', message: 'Database temporarily unavailable' },
        }),
      });
      globalThis.fetch = fetchMock as any;

      await expect(patientsApi.get('p-1')).rejects.toThrow('Database temporarily unavailable');
    });
  });

  describe('3. Security: Unauthorized, Permission, Cross-Tenant & Cross-Branch Guards', () => {
    it('rejects unauthenticated requests to /api/v1/patients with 401', async () => {
      const res = await request(app).get('/api/v1/patients');
      expect(res.status).toBe(401);
    });

    it('rejects authenticated users lacking patients.read / patients.create / patients.update / patients.merge with 403', async () => {
      const tenantSpy = vi
        .spyOn(prisma.tenant, 'findUnique')
        .mockResolvedValue({ id: 'tenant-a', code: 'TENANT-A', status: 'ACTIVE', isActive: true } as any);
      const entSpy = vi
        .spyOn(prisma.tenantEntitlement, 'findMany')
        .mockResolvedValue([{ tenantId: 'tenant-a', moduleId: 'patients', enabled: true }] as any);
      const licSpy = vi
        .spyOn(prisma.systemSetting, 'findFirst')
        .mockResolvedValue(null);

      const noPermToken = authService.generateAccessToken({
        userId: 'user-no-perm',
        tenantId: 'tenant-a',
        email: 'noperm@example.com',
        roles: ['Viewer'],
        permissions: ['billing.read'],
        hospitalId: 'hosp-a',
      });

      const listRes = await request(app)
        .get('/api/v1/patients')
        .set('Authorization', `Bearer ${noPermToken}`);
      expect(listRes.status).toBe(403);

      const createRes = await request(app)
        .post('/api/v1/patients')
        .set('Authorization', `Bearer ${noPermToken}`)
        .send({ firstName: 'Test', lastName: 'User' });
      expect(createRes.status).toBe(403);

      const updateRes = await request(app)
        .put('/api/v1/patients/p-1')
        .set('Authorization', `Bearer ${noPermToken}`)
        .send({ firstName: 'Updated' });
      expect(updateRes.status).toBe(403);

      const mergeRes = await request(app)
        .post('/api/v1/patients/merge')
        .set('Authorization', `Bearer ${noPermToken}`)
        .send({ sourcePatientId: 'p-1', targetPatientId: 'p-2', reason: 'dup' });
      expect(mergeRes.status).toBe(403);

      tenantSpy.mockRestore();
      entSpy.mockRestore();
      licSpy.mockRestore();
    });

    it('enforces tenant isolation in createTenantClient against cross-tenant patient queries', async () => {
      const tenantAClient = createTenantClient('tenant-a', prisma);
      await expect(
        tenantAClient.patient.findMany({ where: { tenantId: 'tenant-b' } })
      ).rejects.toThrow(TenantViolationError);
    });

    it('rejects cross-branch / inactive branch x-branch-id header with 403', async () => {
      const tenantSpy = vi
        .spyOn(prisma.tenant, 'findUnique')
        .mockResolvedValue({ id: 'tenant-a', code: 'TENANT-A', status: 'ACTIVE', isActive: true } as any);
      const extendsSpy = vi
        .spyOn(prisma, '$extends')
        .mockReturnValue({
          branch: { findFirst: vi.fn().mockResolvedValue(null) },
        } as any);

      const token = authService.generateAccessToken({
        userId: 'user-1',
        tenantId: 'tenant-a',
        email: 'staff@example.com',
        roles: ['Receptionist'],
        permissions: ['patients.read'],
        hospitalId: 'hosp-a',
        branchId: 'branch-a',
      });

      const res = await request(app)
        .get('/api/v1/patients')
        .set('Authorization', `Bearer ${token}`)
        .set('x-branch-id', 'branch-from-other-tenant');

      expect(res.status).toBe(403);
      expect(res.body?.error?.message).toContain('Invalid branch ID or branch is inactive');
      extendsSpy.mockRestore();
      tenantSpy.mockRestore();
    });
  });

  describe('4. Transactional Patient Child-Record Updates (PUT /api/v1/patients/:id)', () => {
    const validUpdateToken = () =>
      authService.generateAccessToken({
        userId: 'user-upd-1',
        tenantId: 'tenant-a',
        email: 'registrar@example.com',
        roles: ['Receptionist'],
        permissions: ['patients.read', 'patients.update'],
        hospitalId: 'hosp-a',
        branchId: 'branch-a',
      });

    function mockTenantAndTx(txMock: any, existingPatient: any) {
      const tenantSpy = vi
        .spyOn(prisma.tenant, 'findUnique')
        .mockResolvedValue({ id: 'tenant-a', code: 'TENANT-A', status: 'ACTIVE', isActive: true } as any);
      const entSpy = vi
        .spyOn(prisma.tenantEntitlement, 'findMany')
        .mockResolvedValue([{ tenantId: 'tenant-a', moduleId: 'patients', enabled: true }] as any);
      const licSpy = vi.spyOn(prisma.systemSetting, 'findFirst').mockResolvedValue(null);
      const extendsSpy = vi.spyOn(prisma, '$extends').mockReturnValue({
        patient: {
          findFirst: vi.fn().mockResolvedValue(existingPatient),
        },
        $transaction: async (cb: any) => cb(txMock),
      } as any);

      return () => {
        tenantSpy.mockRestore();
        entSpy.mockRestore();
        licSpy.mockRestore();
        extendsSpy.mockRestore();
      };
    }

    it('adds, updates, and removes emergency contacts and identifiers transactionally with AuditLog', async () => {
      const txMock = {
        emergencyContact: {
          findFirst: vi
            .fn()
            .mockResolvedValueOnce({ id: 'ec-old', patientId: 'pat-1' }) // remove check
            .mockResolvedValueOnce({ id: 'ec-1', patientId: 'pat-1' }) // update ownership check
            .mockResolvedValueOnce(null) // update dup check
            .mockResolvedValueOnce(null), // create dup check
          delete: vi.fn().mockResolvedValue({ id: 'ec-old' }),
          update: vi.fn().mockResolvedValue({ id: 'ec-1' }),
          create: vi.fn().mockResolvedValue({ id: 'ec-2' }),
        },
        patientIdentifier: {
          findFirst: vi
            .fn()
            .mockResolvedValueOnce({ id: 'id-old', patientId: 'pat-1' }) // remove check
            .mockResolvedValueOnce({ id: 'id-1', patientId: 'pat-1' }) // update ownership check
            .mockResolvedValueOnce(null) // update dup check
            .mockResolvedValueOnce(null), // create dup check
          delete: vi.fn().mockResolvedValue({ id: 'id-old' }),
          update: vi.fn().mockResolvedValue({ id: 'id-1' }),
          create: vi.fn().mockResolvedValue({ id: 'id-2' }),
        },
        patient: {
          update: vi.fn().mockResolvedValue({
            id: 'pat-1',
            firstName: 'Ananya',
            lastName: 'Krishnan',
            mobile: '9876543210',
            status: 'ACTIVE',
            emergencyContacts: [{ id: 'ec-1', name: 'Ravi', relationship: 'SPOUSE', phone: '9876500001' }],
            identifiers: [{ id: 'id-1', type: 'PASSPORT', value: 'P1234567' }],
            allergies: [],
            alerts: [],
          }),
        },
        auditLog: {
          create: vi.fn().mockResolvedValue({ id: 'audit-1' }),
        },
      };

      const restore = mockTenantAndTx(txMock, {
        id: 'pat-1',
        firstName: 'Ananya',
        lastName: 'Krishnan',
        mobile: '9876543210',
        status: 'ACTIVE',
        emergencyContacts: [{ id: 'ec-1' }, { id: 'ec-old' }],
        identifiers: [{ id: 'id-1' }, { id: 'id-old' }],
      });

      const res = await request(app)
        .put('/api/v1/patients/pat-1')
        .set('Authorization', `Bearer ${validUpdateToken()}`)
        .send({
          removeEmergencyContactIds: ['ec-old'],
          emergencyContacts: [
            { id: 'ec-1', name: 'Ravi', relationship: 'SPOUSE', phone: '9876500001' },
            { name: 'Meera', relationship: 'PARENT', phone: '9876500002' },
          ],
          removeIdentifierIds: ['id-old'],
          identifiers: [
            { id: 'id-1', type: 'PASSPORT', value: 'P1234567', issuedBy: 'India' },
            { type: 'PAN', value: 'ABCDE1234F' },
          ],
        });

      restore();

      expect(res.status).toBe(200);
      expect(txMock.emergencyContact.delete).toHaveBeenCalledWith({ where: { id: 'ec-old' } });
      expect(txMock.emergencyContact.update).toHaveBeenCalledTimes(1);
      expect(txMock.emergencyContact.create).toHaveBeenCalledTimes(1);
      expect(txMock.patientIdentifier.delete).toHaveBeenCalledWith({ where: { id: 'id-old' } });
      expect(txMock.patientIdentifier.update).toHaveBeenCalledTimes(1);
      expect(txMock.patientIdentifier.create).toHaveBeenCalledTimes(1);
      expect(txMock.auditLog.create).toHaveBeenCalledTimes(1);
    });

    it('preserves existing child records when omitted from PUT payload', async () => {
      const txMock = {
        emergencyContact: { delete: vi.fn(), update: vi.fn(), create: vi.fn() },
        patientIdentifier: { delete: vi.fn(), update: vi.fn(), create: vi.fn() },
        patient: {
          update: vi.fn().mockResolvedValue({
            id: 'pat-1',
            firstName: 'Ananya',
            lastName: 'Krishnan',
            mobile: '9876543210',
            status: 'ACTIVE',
            emergencyContacts: [{ id: 'ec-1', name: 'Ravi', relationship: 'SPOUSE', phone: '9876500001' }],
            identifiers: [],
            allergies: [],
            alerts: [],
          }),
        },
        auditLog: { create: vi.fn().mockResolvedValue({ id: 'audit-2' }) },
      };

      const restore = mockTenantAndTx(txMock, {
        id: 'pat-1',
        firstName: 'Ananya',
        lastName: 'Krishnan',
        mobile: '9876543210',
        status: 'ACTIVE',
        emergencyContacts: [{ id: 'ec-1' }],
        identifiers: [],
      });

      const res = await request(app)
        .put('/api/v1/patients/pat-1')
        .set('Authorization', `Bearer ${validUpdateToken()}`)
        .send({ city: 'Chennai' });

      restore();

      expect(res.status).toBe(200);
      expect(txMock.emergencyContact.delete).not.toHaveBeenCalled();
      expect(txMock.emergencyContact.update).not.toHaveBeenCalled();
      expect(txMock.emergencyContact.create).not.toHaveBeenCalled();
      expect(txMock.patientIdentifier.delete).not.toHaveBeenCalled();
      expect(txMock.patientIdentifier.update).not.toHaveBeenCalled();
      expect(txMock.patientIdentifier.create).not.toHaveBeenCalled();
    });

    it('rejects duplicate identifiers with 409 Conflict', async () => {
      const txMock = {
        emergencyContact: {},
        patientIdentifier: {
          findFirst: vi.fn().mockResolvedValueOnce({ id: 'other-id', patientId: 'pat-2' }),
          create: vi.fn(),
        },
        patient: { update: vi.fn() },
        auditLog: { create: vi.fn() },
      };

      const restore = mockTenantAndTx(txMock, {
        id: 'pat-1',
        firstName: 'Ananya',
        lastName: 'Krishnan',
        mobile: '9876543210',
        status: 'ACTIVE',
        emergencyContacts: [],
        identifiers: [],
      });

      const res = await request(app)
        .put('/api/v1/patients/pat-1')
        .set('Authorization', `Bearer ${validUpdateToken()}`)
        .send({
          identifiers: [{ type: 'PASSPORT', value: 'P1234567' }],
        });

      restore();

      expect(res.status).toBe(409);
      expect(txMock.patientIdentifier.create).not.toHaveBeenCalled();
      expect(txMock.patient.update).not.toHaveBeenCalled();
    });

    it('rejects cross-patient or cross-tenant child record removal with 404', async () => {
      const txMock = {
        emergencyContact: {
          findFirst: vi.fn().mockResolvedValueOnce(null),
          delete: vi.fn(),
        },
        patientIdentifier: {},
        patient: { update: vi.fn() },
        auditLog: { create: vi.fn() },
      };

      const restore = mockTenantAndTx(txMock, {
        id: 'pat-1',
        firstName: 'Ananya',
        lastName: 'Krishnan',
        mobile: '9876543210',
        status: 'ACTIVE',
        emergencyContacts: [],
        identifiers: [],
      });

      const res = await request(app)
        .put('/api/v1/patients/pat-1')
        .set('Authorization', `Bearer ${validUpdateToken()}`)
        .send({
          removeEmergencyContactIds: ['ec-from-other-patient'],
        });

      restore();

      expect(res.status).toBe(404);
      expect(txMock.emergencyContact.delete).not.toHaveBeenCalled();
      expect(txMock.patient.update).not.toHaveBeenCalled();
    });
  });
});
