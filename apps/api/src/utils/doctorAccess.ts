/**
 * What a doctor may open, chosen by the hospital admin per doctor.
 *
 * Every doctor keeps the role "Doctor": appointments, emergency, lab, radiology and OT look
 * doctors up by that exact name. The doctor type and its work areas narrow that role.
 * A doctor without a type is not restricted, so doctors created earlier keep working as before.
 *
 * The web app keeps the labels in apps/web/src/lib/doctorAccess.ts (tests compare the two lists).
 */
export const DOCTOR_AREAS = [
  'INPATIENT',
  'ICU',
  'OT',
  'EMERGENCY',
  'TELEMEDICINE',
  'LABORATORY',
  'RADIOLOGY',
] as const;
export type DoctorArea = (typeof DOCTOR_AREAS)[number];

export const DOCTOR_TYPES = [
  'CLINIC',
  'PHYSICIAN',
  'SURGEON',
  'ANAESTHETIST',
  'INTENSIVIST',
  'EMERGENCY',
] as const;
export type DoctorType = (typeof DOCTOR_TYPES)[number];

/** Areas ticked when the admin picks a type. The admin can change them for one doctor. */
export const DOCTOR_TYPE_DEFAULT_AREAS: Record<DoctorType, DoctorArea[]> = {
  CLINIC: [],
  PHYSICIAN: ['INPATIENT'],
  SURGEON: ['INPATIENT', 'OT'],
  ANAESTHETIST: ['OT', 'ICU'],
  INTENSIVIST: ['INPATIENT', 'ICU'],
  EMERGENCY: ['EMERGENCY', 'INPATIENT'],
};

/** Permission prefixes that need an area. Anything else in the Doctor role is always kept. */
const AREA_CONTROLLED_PREFIXES = ['ipd.', 'icu.', 'ot.', 'emergency.', 'telemedicine.', 'laboratory.', 'radiology.'];

/** Needed inside a consultation: ordering tests, and seeing a critical result. */
const ALWAYS_ALLOWED = new Set([
  'laboratory.orders.create',
  'laboratory.catalog.read',
  'laboratory.results.read',
  'radiology.orders.create',
]);

const AREA_GRANTS: Record<DoctorArea, string[]> = {
  INPATIENT: ['ipd.'],
  // An ICU patient is an admitted patient: the ICU screen reads admissions and beds, and opens the chart
  ICU: [
    'icu.',
    'ipd.admissions.read',
    'ipd.beds.read',
    'ipd.wards.read',
    'ipd.rounds.',
    'ipd.medication.',
  ],
  OT: ['ot.'],
  EMERGENCY: ['emergency.'],
  TELEMEDICINE: ['telemedicine.'],
  LABORATORY: ['laboratory.'],
  RADIOLOGY: ['radiology.'],
};

/** The areas a doctor is limited to, or null when the admin has not chosen a doctor type yet. */
export function doctorAccessOf(
  doctor: { doctorType?: string | null; accessAreas?: string[] | null } | null | undefined
): string[] | null {
  return doctor?.doctorType ? doctor.accessAreas || [] : null;
}

export function doctorMayUse(areas: string[] | null | undefined, permission: string): boolean {
  if (!areas) return true;
  if (!AREA_CONTROLLED_PREFIXES.some((prefix) => permission.startsWith(prefix))) return true;
  if (ALWAYS_ALLOWED.has(permission)) return true;
  return areas.some((area) =>
    (AREA_GRANTS[area as DoctorArea] || []).some((grant) =>
      grant.endsWith('.') ? permission.startsWith(grant) : permission === grant
    )
  );
}
