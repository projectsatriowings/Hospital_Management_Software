import { Router } from 'express';
import { z } from 'zod';
import { authenticateToken, requirePermission, requireAnyPermission } from '../middleware/auth';
import { AppError } from '../utils/errors';
import { getHospitalProfile } from '../utils/hospitalProfile';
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
  return req.prismaTenant.systemSetting.findMany({ orderBy: { key: 'asc' } });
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
  'portal_acct_',
  'portal_guardian_',
  'portal_support_',
  'webhook_evt_',
  'license_signed_json',
  'int_log_',
  'hr_fin_',
  'revoked_lab_report_',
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

// GET /api/v1/settings/hospital-profile - the hospital's name, address and contact details for
// headers, printouts and patient messages. Any signed-in staff member may read it.
router.get('/hospital-profile', async (req, res, next) => {
  try {
    res.json({ success: true, data: await getHospitalProfile(req) });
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
