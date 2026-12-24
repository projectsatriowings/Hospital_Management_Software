import { Router } from 'express';
import { z } from 'zod';
import { authenticateToken, requirePermission, requireAnyPermission } from '../middleware/auth';
import { AppError } from '../utils/errors';
import { getHospitalProfile, invalidateHospitalProfileCache } from '../utils/hospitalProfile';
import { invalidateHospitalTimeZoneCache } from '../utils/hospitalTime';
import { getOrSetTenantCache, invalidateTenantCache } from '../utils/tenantCache';
import { seedHospitalStarterMasters } from '../utils/starterMasters';
import { entitlementService } from '../services/entitlementService';
import { GUIDE_KEY_PREFIX } from '../services/guideService';
import { prisma } from '@enterprise-hms/database';
import { getSystemHealthSnapshot } from '../utils/systemHealth';
import {
  validatePercentage,
  validateMoney,
  validateIndianMobile,
  validateEmail,
} from '@enterprise-hms/types';

const router = Router();
router.use(authenticateToken);

const ScopeSchema = z.enum(['system', 'hospital']);

const UpsertSettingSchema = z.object({
  scope: ScopeSchema.optional(),
  key: z.string().min(1),
  value: z.string(),
});

const BulkSettingsSchema = z.object({
  scope: ScopeSchema.optional(),
  settings: z.record(z.string(), z.string()),
});

function resolveScope(req: any): 'system' | 'hospital' {
  const raw = (req.query.scope as string) || req.body?.scope || 'system';
  return raw === 'hospital' ? 'hospital' : 'system';
}

async function listSettings(req: any, scope: 'system' | 'hospital') {
  if (scope === 'hospital') {
    const hospitalId = (req.query.hospitalId as string) || req.hospitalId;
    if (!hospitalId) throw AppError.badRequest('hospitalId is required for hospital scope');
    return req.prismaTenant.hospitalSetting.findMany({
      where: { hospitalId },
      orderBy: { key: 'asc' },
    });
  }
  return req.prismaTenant.systemSetting.findMany({
    where: { NOT: { key: { startsWith: GUIDE_KEY_PREFIX } } },
    orderBy: { key: 'asc' },
  });
}

async function upsertSetting(req: any, scope: 'system' | 'hospital', key: string, value: string) {
  if (scope === 'system' && isProtectedSettingKey(key)) {
    throw AppError.forbidden(`Setting "${key}" is managed by the platform and cannot be changed here`);
  }
  if (key === 'billing.gstPercent' && value !== '') {
    const err = validatePercentage(value, false, 'GST %');
    if (err) throw AppError.badRequest(err);
  }
  if (key === 'billing.consultationFee' && value !== '') {
    const err = validateMoney(value, false, 'Consultation fee');
    if (err) throw AppError.badRequest(err);
  }
  if (key === 'hospital.phone' && value !== '') {
    const err = validateIndianMobile(value, 'Hospital phone');
    if (err) throw AppError.badRequest(err);
  }
  if (key === 'hospital.email' && value !== '') {
    const err = validateEmail(value, false, 'Hospital email');
    if (err) throw AppError.badRequest(err);
  }
  if (scope === 'hospital') {
    const hospitalId = (req.query.hospitalId as string) || req.body?.hospitalId || req.hospitalId;
    if (!hospitalId) throw AppError.badRequest('hospitalId is required for hospital scope');
    const existing = await req.prismaTenant.hospitalSetting.findFirst({
      where: { hospitalId, key },
    });
    if (existing) {
      return req.prismaTenant.hospitalSetting.update({
        where: { id: existing.id },
        data: { value },
      });
    }
    return req.prismaTenant.hospitalSetting.create({ data: { hospitalId, key, value } });
  }

  const existing = await req.prismaTenant.systemSetting.findFirst({ where: { key } });
  if (existing) {
    return req.prismaTenant.systemSetting.update({ where: { id: existing.id }, data: { value } });
  }
  return req.prismaTenant.systemSetting.create({ data: { key, value } });
}

const SENSITIVE_SETTING_PREFIXES = [
  GUIDE_KEY_PREFIX,
  'portal_acct_',
  'portal_guardian_',
  'portal_support_',
  'pwd_reset_',
  'dpdp_webhook_config',
  'webhook_evt_',
  'license_signed_json',
  'int_log_',
  'hr_fin_',
  'revoked_lab_report_',
  'integration_config:',
  'integration_health:',
];

function isSensitiveSettingKey(key: string): boolean {
  if (SENSITIVE_SETTING_PREFIXES.some((prefix) => key.startsWith(prefix))) {
    return true;
  }
  return /(secret|password|token|private_?key|api_?key)/i.test(key);
}

// Keys managed only by the platform (license) or by internal workflows. Hospital users may
// not create, overwrite or delete them through the generic settings API: deleting the
// license, for example, would lift the read-only lock on an expired subscription.
function isProtectedSettingKey(key: string): boolean {
  return key.startsWith('license_') || isSensitiveSettingKey(key);
}

function toValuesMap(rows: any[]) {
  const values: Record<string, string> = {};
  for (const row of rows) {
    if (!isSensitiveSettingKey(row.key)) {
      values[row.key] = row.value;
    }
  }
  return values;
}

// GET /api/v1/settings/system-status — Live DB, Redis, queue, disk, uptime & build status for Tenant Admin
router.get('/system-status', requireAnyPermission(['settings.read', 'settings.update']), async (req, res, next) => {
  try {
    const snapshot = await getSystemHealthSnapshot(req.tenantId!);
    res.json({ success: true, data: snapshot });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/settings/hospital-profile - the hospital's name, address and contact details for
// headers, printouts and patient messages. Any signed-in staff member may read it.
router.get('/hospital-profile', async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { data } = await getOrSetTenantCache({
      tenantId,
      namespace: 'settings:hospital-profile',
      key: req.hospitalId || 'default',
      ttlSeconds: 300,
      loader: () => getHospitalProfile(req),
    });
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
});

const setupReadinessCache = new Map<string, { data: any; expiresAt: number }>();
const SETUP_READINESS_TTL_MS = 60_000;

export function invalidateSetupReadinessCache(tenantId?: string) {
  if (tenantId) {
    setupReadinessCache.delete(tenantId);
    void invalidateTenantCache(tenantId, 'settings:setup-readiness');
  } else {
    setupReadinessCache.clear();
  }
}

// GET /api/v1/settings/setup-readiness - Guided clinical readiness status for Hospital Admin
router.get('/setup-readiness', requireAnyPermission(['settings.update', 'settings.read', 'dashboard.view']), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    if (process.env.NODE_ENV !== 'test') {
      const cached = setupReadinessCache.get(tenantId);
      if (cached && cached.expiresAt > Date.now()) {
        return res.json({ success: true, data: cached.data });
      }
    }
    const enabledList = await entitlementService.getTenantModules(tenantId);
    const enabled = new Set(enabledList);
    const db = req.prismaTenant;

    const [storageLocations, wards, beds, labServices, radServices, tariffs, doctors, schedules, clinicalStaff] =
      await Promise.all([
        db.inventoryLocation.count({ where: { isActive: true } }),
        db.ward.count({ where: { status: 'ACTIVE' } }),
        db.bed.count(),
        db.diagnosticService.count({ where: { status: 'ACTIVE', category: { type: 'LABORATORY' } } }),
        db.diagnosticService.count({ where: { status: 'ACTIVE', category: { type: 'RADIOLOGY' } } }),
        db.tariff.count({ where: { isActive: true } }),
        db.doctor.count({ where: { isActive: true } }),
        db.doctorSchedule.count({ where: { isActive: true } }),
        db.user.count({
          where: {
            isActive: true,
            roles: { some: { role: { name: { in: ['Doctor', 'Nurse', 'Receptionist', 'Pharmacist', 'Billing Clerk'] } } } },
          },
        }),
      ]);

    const items = [
      ...(enabled.has('inventory') || enabled.has('pharmacy')
        ? [{
            key: 'storage_locations',
            label: 'Storage Locations (Pharmacy / Main Store)',
            ready: storageLocations > 0,
            count: storageLocations,
            href: '/inventory',
            actionLabel: storageLocations > 0 ? 'Manage Stores' : 'Add Storage Location',
          }]
        : []),
      ...(enabled.has('ipd') || enabled.has('icu')
        ? [{
            key: 'wards_beds',
            label: 'Wards & Beds',
            ready: wards > 0 && beds > 0,
            count: beds,
            href: '/ipd/bed-board',
            actionLabel: beds > 0 ? `${wards} ward(s), ${beds} bed(s)` : 'Add Ward & Beds',
          }]
        : []),
      ...(enabled.has('laboratory')
        ? [{
            key: 'lab_catalog',
            label: 'Laboratory Test Catalog',
            ready: labServices > 0,
            count: labServices,
            href: '/laboratory/catalog',
            actionLabel: labServices > 0 ? `${labServices} active test(s)` : 'Configure Tests',
          }]
        : []),
      ...(enabled.has('radiology')
        ? [{
            key: 'rad_catalog',
            label: 'Radiology Scan Catalog',
            ready: radServices > 0,
            count: radServices,
            href: '/radiology',
            actionLabel: radServices > 0 ? `${radServices} scan type(s)` : 'View Radiology',
          }]
        : []),
      ...(enabled.has('billing')
        ? [{
            key: 'tariffs',
            label: 'Billing Tariffs & Charge Master',
            ready: tariffs > 0,
            count: tariffs,
            href: '/billing/invoices',
            actionLabel: tariffs > 0 ? `${tariffs} tariff(s)` : 'Configure Billing',
          }]
        : []),
      {
        key: 'clinical_roles',
        label: 'Clinical & Front-Desk Staff Roles',
        ready: clinicalStaff > 0,
        count: clinicalStaff,
        href: '/users',
        actionLabel: clinicalStaff > 0 ? `${clinicalStaff} staff assigned` : 'Create Role Users',
      },
      ...(enabled.has('scheduling') || enabled.has('opd')
        ? [{
            key: 'doctor_schedules',
            label: 'Doctor Profiles & OPD Schedules',
            ready: doctors > 0 && schedules > 0,
            count: schedules,
            href: '/appointments',
            actionLabel: doctors > 0 && schedules > 0 ? `${doctors} doctor(s) scheduled` : 'Set Doctor Schedule',
          }]
        : []),
    ];

    const completed = items.filter((i) => i.ready).length;
    const payload = {
      items,
      completed,
      total: items.length,
      allReady: completed === items.length,
    };
    if (process.env.NODE_ENV !== 'test') {
      setupReadinessCache.set(tenantId, { data: payload, expiresAt: Date.now() + SETUP_READINESS_TTL_MS });
    }
    res.json({
      success: true,
      data: payload,
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/settings/seed-starter-masters - Safely initializes missing starter wards/stores/tariffs/catalogs
router.post('/seed-starter-masters', requirePermission('settings.update'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const hospitalId = req.hospitalId;
    const branchId = req.branchId;
    const hospital = hospitalId
      ? await req.prismaTenant.hospital.findFirst({ where: { id: hospitalId } })
      : await req.prismaTenant.hospital.findFirst({ where: { tenantId } });
    if (!hospital) throw AppError.badRequest('Hospital record not found');
    const branch = branchId
      ? await req.prismaTenant.branch.findFirst({ where: { id: branchId } })
      : await req.prismaTenant.branch.findFirst({ where: { hospitalId: hospital.id } });
    if (!branch) throw AppError.badRequest('Branch record not found');

    const enabledList = await entitlementService.getTenantModules(tenantId);
    await prisma.$transaction(async (tx) => {
      await seedHospitalStarterMasters(tx, {
        tenantId,
        hospitalId: hospital.id,
        branchId: branch.id,
        enabledModules: new Set(enabledList),
      });
    });

    invalidateSetupReadinessCache(tenantId);
    res.json({ success: true, message: 'Starter hospital masters initialized for missing items.' });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/settings?scope=system|hospital - All settings as a key/value map
router.get('/', requireAnyPermission(['settings.update', 'settings.read']), async (req, res, next) => {
  try {
    const scope = resolveScope(req);
    const rows = await listSettings(req, scope);
    res.json({ success: true, data: { scope, values: toValuesMap(rows) } });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/settings/:key?scope=system|hospital
router.get('/:key', requireAnyPermission(['settings.update', 'settings.read']), async (req, res, next) => {
  try {
    if (isSensitiveSettingKey(req.params.key)) {
      return next(AppError.forbidden('Access to internal or sensitive setting key is restricted'));
    }
    const scope = resolveScope(req);
    const rows = await listSettings(req, scope);
    const row = rows.find((r: any) => r.key === req.params.key);

    if (!row) {
      return next(AppError.notFound('Setting not found'));
    }

    res.json({
      success: true,
      data: { scope, key: row.key, value: row.value, updatedAt: row.updatedAt },
    });
  } catch (err) {
    next(err);
  }
});

// PUT /api/v1/settings - Create or update one setting
router.put('/', requirePermission('settings.update'), async (req, res, next) => {
  try {
    const body = UpsertSettingSchema.parse(req.body);
    const scope = body.scope || 'system';
    const row = await upsertSetting(req, scope, body.key, body.value);
    invalidateHospitalProfileCache(req.tenantId);
    invalidateHospitalTimeZoneCache();
    invalidateSetupReadinessCache(req.tenantId);
    if (req.tenantId) {
      await invalidateTenantCache(req.tenantId, 'masters:branches');
    }

    res.json({
      success: true,
      data: { scope, key: row.key, value: row.value, updatedAt: row.updatedAt },
    });
  } catch (err) {
    next(err);
  }
});

// PUT /api/v1/settings/bulk - Create or update many settings at once
router.put('/bulk', requirePermission('settings.update'), async (req, res, next) => {
  try {
    const body = BulkSettingsSchema.parse(req.body);
    const scope = body.scope || 'system';

    for (const [key, value] of Object.entries(body.settings)) {
      await upsertSetting(req, scope, key, value);
    }
    invalidateHospitalProfileCache(req.tenantId);
    invalidateHospitalTimeZoneCache();
    invalidateSetupReadinessCache(req.tenantId);
    if (req.tenantId) {
      await invalidateTenantCache(req.tenantId, 'masters:branches');
    }

    const rows = await listSettings(req, scope);
    res.json({ success: true, data: { scope, values: toValuesMap(rows) } });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/v1/settings/:key?scope=system|hospital
router.delete('/:key', requirePermission('settings.delete'), async (req, res, next) => {
  try {
    const scope = resolveScope(req);
    if (scope === 'system' && isProtectedSettingKey(req.params.key)) {
      return next(AppError.forbidden('This setting is managed by the platform and cannot be deleted'));
    }
    const rows = await listSettings(req, scope);
    const row = rows.find((r: any) => r.key === req.params.key);

    if (!row) {
      return next(AppError.notFound('Setting not found'));
    }

    if (scope === 'hospital') {
      await req.prismaTenant.hospitalSetting.delete({ where: { id: row.id } });
    } else {
      await req.prismaTenant.systemSetting.delete({ where: { id: row.id } });
    }

    res.json({ success: true, data: { scope, key: req.params.key, deleted: true } });
  } catch (err) {
    next(err);
  }
});

export default router;
