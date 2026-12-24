import { HOSPITAL_ADMIN_PERMISSIONS } from './hospitalPermissions';
import { doctorMayUse } from './doctorAccess';

export const STANDARD_ROLE_NAMES = [
  'Hospital Admin',
  'Doctor',
  'Nurse',
  'Receptionist',
  'Pharmacist',
  'Billing Clerk',
  'Lab Technician',
] as const;

export const ALL_PERMISSION_KEYS: string[] = [
  'ambulance.trips.create',
  'ambulance.trips.read',
  'ambulance.trips.update',
  'analytics.custom_reports.manage',
  'analytics.export',
  'analytics.schedules.manage',
  'analytics.view',
  'approvals.decide',
  'approvals.view',
  'assets.manage',
  'audit.create',
  'audit.read',
  'billing.bills.create',
  'billing.bills.edit',
  'billing.bills.finalize',
  'billing.bills.read',
  'billing.cashier',
  'billing.payments.create',
  'billing.payments.read',
  'billing.tariffs.manage',
  'billing.tariffs.read',
  'bloodbank.donations.create',
  'bloodbank.donations.read',
  'bloodbank.donations.update',
  'bloodbank.donors.create',
  'bloodbank.donors.read',
  'bloodbank.inventory.read',
  'bloodbank.issue.create',
  'bloodbank.issue.read',
  'bloodbank.issue.update',
  'crm.feedback.view',
  'cssd.cycles.create',
  'cssd.cycles.read',
  'cssd.cycles.update',
  'dashboard.view',
  'departments.create',
  'departments.delete',
  'departments.read',
  'departments.update',
  'dietary.orders.create',
  'dietary.orders.read',
  'dietary.orders.update',
  'doctors.create',
  'doctors.delete',
  'doctors.read',
  'doctors.update',
  'emergency.board.view',
  'emergency.triage',
  'enterprise.modules.manage',
  'enterprise.modules.read',
  'finance.journals.post',
  'finance.ledger.view',
  'housekeeping.tasks.create',
  'housekeeping.tasks.read',
  'housekeeping.tasks.update',
  'hr.employees.manage',
  'hr.roster.manage',
  'icu.create',
  'icu.read',
  'insurance.claims.create',
  'insurance.claims.read',
  'insurance.claims.settle',
  'insurance.policies.create',
  'insurance.policies.read',
  'insurance.providers.create',
  'insurance.providers.read',
  'inventory.adjust',
  'inventory.view',
  'ipd.admissions.create',
  'ipd.admissions.edit',
  'ipd.admissions.read',
  'ipd.beds.create',
  'ipd.beds.read',
  'ipd.medication.create',
  'ipd.medication.read',
  'ipd.nursing.administer',
  'ipd.nursing.create',
  'ipd.nursing.read',
  'ipd.rounds.create',
  'ipd.rounds.read',
  'ipd.wards.create',
  'ipd.wards.read',
  'laboratory.catalog.manage',
  'laboratory.catalog.read',
  'laboratory.orders.create',
  'laboratory.results.enter',
  'laboratory.results.read',
  'laboratory.samples.collect',
  'laboratory.samples.read',
  'laboratory.validate',
  'laboratory.worklist.read',
  'opd.consultation.create',
  'opd.consultation.read',
  'opd.consultation.update',
  'opd.orders.create',
  'opd.prescriptions.create',
  'opd.vitals.create',
  'ot.implants.create',
  'ot.notes.create',
  'ot.requests.create',
  'ot.requests.read',
  'ot.schedules.create',
  'ot.schedules.read',
  'ot.schedules.update',
  'ot.theatres.create',
  'ot.theatres.read',
  'ot.theatres.update',
  'patients.create',
  'patients.merge',
  'patients.read',
  'patients.update',
  'permissions.create',
  'permissions.delete',
  'permissions.read',
  'pharmacy.dispense',
  'pharmacy.pos',
  'privacy.audit.read',
  'privacy.consent.manage',
  'privacy.correction.approve',
  'privacy.dpa.manage',
  'privacy.erasure.approve',
  'privacy.export',
  'privacy.incidents.manage',
  'privacy.incidents.read',
  'privacy.notice.manage',
  'privacy.requests.read',
  'privacy.requests.resolve',
  'privacy.retention.manage',
  'privacy.subprocessors.manage',
  'procurement.create_po',
  'procurement.receive_grn',
  'radiology.orders.create',
  'radiology.perform',
  'radiology.report.create',
  'radiology.report.verify',
  'radiology.worklist.read',
  'roles.assign',
  'roles.create',
  'roles.delete',
  'roles.update',
  'scheduling.appointments.create',
  'scheduling.appointments.read',
  'scheduling.appointments.update',
  'scheduling.queue.manage',
  'scheduling.queue.read',
  'scheduling.schedules.manage',
  'scheduling.schedules.read',
  'settings.delete',
  'settings.read',
  'settings.update',
  'staff.create',
  'staff.delete',
  'staff.read',
  'staff.update',
  'telemedicine.consult',
  'telemedicine.create',
  'telemedicine.update',
];

/**
 * Standard Role Permission Matrix (authoritative source):
 * - Doctor: Admit (`ipd.admissions.create`), Rounds (`ipd.rounds.create`), Prescribe MAR (`ipd.medication.create`),
 *   Discharge Summary Draft/Submit/Approve/Finalize (`ipd.admissions.edit`, `ipd.rounds.create`).
 * - Nurse: Read IPD/Rounds/MAR (`ipd.admissions.read`, `ipd.rounds.read`, `ipd.medication.read`),
 *   Nursing Station/Administer MAR (`ipd.nursing.*`), Draft Discharge Summary (`ipd.nursing.create`);
 *   NO Admit, NO Prescribe MAR, NO Submit/Approve/Finalize Discharge.
 * - Hospital Admin: Administrative & Read-only clinical supervision (`ipd.admissions.read`, `ipd.nursing.read`,
 *   `ipd.rounds.read`, `ipd.admissions.create`); NO clinical write/discharge drafting or approval.
 */
export const STANDARD_ROLE_PERMISSIONS: Record<string, string[]> = {
  'Super Admin': ALL_PERMISSION_KEYS,
  // Hospital Admin is administrative only: no prescribing, dispensing, result entry or
  // module management. Must match what login grants (see buildRolePermissions).
  'Hospital Admin': [...HOSPITAL_ADMIN_PERMISSIONS],
  Doctor: [
    'opd.',
    'patients.read',
    'patients.update',
    'departments.read',
    'doctors.read',
    'scheduling.appointments.',
    'scheduling.queue.',
    'scheduling.schedules.read',
    'laboratory.orders.create',
    'laboratory.samples.read',
    'laboratory.results.read',
    'laboratory.worklist.read',
    'laboratory.catalog.read',
    'radiology.orders.create',
    'radiology.worklist.read',
    'radiology.report.verify',
    'ipd.admissions.read',
    // Doctors admit, discharge (with summary) and run surgery requests/notes
    'ipd.admissions.create',
    'ipd.admissions.edit',
    'ot.requests.',
    'ot.schedules.',
    'ot.notes.create',
    'ot.implants.create',
    'ot.theatres.read',
    'ipd.rounds.create',
    'ipd.medication.create',
    'ipd.medication.read',
    'ipd.beds.read',
    'ipd.wards.read',
    'emergency.board.view',
    'emergency.triage',
    'telemedicine.',
    'crm.feedback.view',
    'ipd.rounds.read',
    'icu.',
    'dashboard.view',
  ],
  Nurse: [
    'patients.read',
    'departments.read',
    'doctors.read',
    'opd.consultation.read',
    'opd.vitals.create',
    'ipd.nursing.',
    'ipd.medication.read',
    'ipd.admissions.read',
    'ipd.rounds.read',
    'ot.schedules.read',
    'ot.theatres.read',
    // Ward nurses raise diet orders, blood issues, cleaning and ambulance requests for their patients
    'dietary.orders.',
    'bloodbank.issue.',
    'bloodbank.inventory.read',
    'housekeeping.tasks.create',
    'housekeeping.tasks.read',
    'housekeeping.tasks.update',
    'ambulance.trips.create',
    'ambulance.trips.read',
    'ipd.beds.read',
    'ipd.wards.read',
    'laboratory.samples.collect',
    'laboratory.samples.read',
    'laboratory.worklist.read',
    'laboratory.catalog.read',
    'scheduling.queue.read',
    'scheduling.appointments.read',
    'emergency.board.view',
    'emergency.triage',
    'telemedicine.update',
    'icu.',
    'dashboard.view',
  ],
  Receptionist: [
    'patients.create',
    'patients.read',
    'patients.update',
    'departments.read',
    'doctors.read',
    'scheduling.appointments.',
    'scheduling.queue.',
    'scheduling.schedules.read',
    // Front desk collects consultation fees at booking
    'billing.bills.read',
    'billing.payments.create',
    'billing.payments.read',
    'telemedicine.create',
    'telemedicine.update',
    'crm.feedback.view',
    'dashboard.view',
  ],
  Pharmacist: [
    'pharmacy.',
    'inventory.view',
    'inventory.adjust',
    'patients.read',
    'procurement.receive_grn',
    'dashboard.view',
  ],
  'Billing Clerk': [
    'billing.',
    'insurance.',
    'patients.read',
    'finance.ledger.view',
    'dashboard.view',
  ],
  'Lab Technician': [
    'laboratory.',
    'radiology.worklist.read',
    'radiology.perform',
    'radiology.report.create',
    'radiology.report.verify',
    'patients.read',
    'dashboard.view',
  ],
};

/**
 * Permission ids for a standard role, looked up from the permission catalog.
 * Keys are stored as category = text before the last dot, action = last segment.
 */
export async function standardRolePermissionIds(
  db: { permission: { findMany: (args: any) => Promise<Array<{ id: string; category: string; action: string }>> } },
  roleName: string
): Promise<string[]> {
  const patterns = STANDARD_ROLE_PERMISSIONS[roleName];
  if (!patterns) return [];
  const all = await db.permission.findMany({ select: { id: true, category: true, action: true } });
  const byKey = new Map(all.map((p) => [`${p.category}.${p.action}`, p.id]));
  return expandRolePermissions(patterns)
    .map((k) => byKey.get(k))
    .filter((id): id is string => Boolean(id));
}

export function expandRolePermissions(patterns: string[]): string[] {
  const expanded = new Set<string>();
  for (const k of patterns) {
    if (k.endsWith('.')) {
      ALL_PERMISSION_KEYS.filter((pk) => pk.startsWith(k)).forEach((pk) => expanded.add(pk));
    } else {
      expanded.add(k);
    }
  }
  return Array.from(expanded);
}

/** Expanded permission keys for a standard role name, or null for custom roles. */
export function standardRolePermissionKeys(roleName: string): string[] | null {
  const patterns = STANDARD_ROLE_PERMISSIONS[roleName];
  return patterns ? expandRolePermissions(patterns) : null;
}

/** True for built-in standard roles that must remain System read-only in hospital tenants. */
export function isBuiltInSystemRole(roleName: string): boolean {
  return Object.prototype.hasOwnProperty.call(STANDARD_ROLE_PERMISSIONS, roleName);
}

export interface RoleWithPermissionsLike {
  role: {
    name: string;
    permissions?: Array<{ permission: { category: string; action: string } }>;
  };
}

/**
 * Resolve role names and authoritative permission keys from a user's assigned DB roles.
 * Matches login/session token generation and middleware permission hydration identically.
 */
export function resolveUserRolesAndPermissions(
  userRoles: RoleWithPermissionsLike[],
  isPlatformTenant = false,
  /** Areas the admin allowed this doctor (see doctorAccess.ts); null = not restricted. */
  doctorAccess: string[] | null = null
): { roles: string[]; permissions: string[] } {
  const roles: string[] = [];
  const permissionsSet = new Set<string>();

  for (const ur of userRoles) {
    const roleName = ur.role.name;
    roles.push(roleName);
    if (
      roleName === 'System Administrator' ||
      roleName === 'Super Admin' ||
      (isPlatformTenant && roleName === 'Platform Super Admin')
    ) {
      permissionsSet.add('*');
    } else if (roleName === 'Hospital Admin') {
      // The Hospital Admin role is administrative only. Its stored permission rows are
      // ignored, so older tenants seeded with every permission do not get clinical write access
      // (prescribing, dispensing, result entry). Clinical work goes through clinical roles.
      for (const perm of HOSPITAL_ADMIN_PERMISSIONS) {
        permissionsSet.add(perm);
      }
      continue;
    }
    // Built-in standard roles use their authoritative code-defined permissions (never stale
    // extra DB rows from older seeds). Custom roles read their assigned DB permissions.
    const standardKeys = standardRolePermissionKeys(roleName);
    if (standardKeys) {
      const areas = roleName === 'Doctor' ? doctorAccess : null;
      for (const perm of standardKeys) {
        if (doctorMayUse(areas, perm)) permissionsSet.add(perm);
      }
      continue;
    }
    for (const rp of ur.role.permissions || []) {
      const perm = `${rp.permission.category}.${rp.permission.action}`;
      permissionsSet.add(perm);
    }
  }

  return {
    roles,
    permissions: permissionsSet.has('*') ? ['*'] : Array.from(permissionsSet),
  };
}

/**
 * Makes sure every permission key the code checks exists in the permission catalog,
 * so roles can be granted them from the Roles screen. Safe to run on every start.
 */
export async function ensurePermissionCatalog(db: {
  permission: { createMany: (args: any) => Promise<unknown> };
}): Promise<void> {
  await db.permission.createMany({
    data: ALL_PERMISSION_KEYS.map((key) => {
      const lastDot = key.lastIndexOf('.');
      return { category: key.slice(0, lastDot), action: key.slice(lastDot + 1) };
    }),
    skipDuplicates: true,
  });
}
