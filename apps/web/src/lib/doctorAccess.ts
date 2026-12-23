/**
 * Doctor types and the work areas an admin can switch on for one doctor.
 * The API enforces the same lists in apps/api/src/utils/doctorAccess.ts.
 */
export interface DoctorAreaDef {
  id: string;
  label: string;
  hint: string;
  moduleId: string;
}

export const DOCTOR_AREAS: DoctorAreaDef[] = [
  { id: 'INPATIENT', label: 'Inpatient care', hint: 'Admissions, beds, rounds, discharge summary', moduleId: 'ipd' },
  { id: 'ICU', label: 'ICU', hint: 'ICU flowsheets and patient charts', moduleId: 'icu' },
  { id: 'OT', label: 'Operation theatre', hint: 'Surgery requests, schedule and notes', moduleId: 'ot' },
  { id: 'EMERGENCY', label: 'Emergency (ER)', hint: 'Emergency board and triage', moduleId: 'emergency' },
  { id: 'TELEMEDICINE', label: 'Video consultations', hint: 'Online visits with patients', moduleId: 'telemedicine' },
  { id: 'LABORATORY', label: 'Laboratory page', hint: "The whole hospital's lab worklist", moduleId: 'laboratory' },
  { id: 'RADIOLOGY', label: 'Radiology page', hint: 'Scan worklist and report verification', moduleId: 'radiology' },
];

export interface DoctorTypeDef {
  id: string;
  label: string;
  examples: string;
  areas: string[];
}

export const DOCTOR_TYPES: DoctorTypeDef[] = [
  { id: 'CLINIC', label: 'Clinic / OPD doctor', examples: 'Dental, skin, eye', areas: [] },
  { id: 'PHYSICIAN', label: 'Physician', examples: 'General medicine, cardiology, pediatrics', areas: ['INPATIENT'] },
  { id: 'SURGEON', label: 'Surgeon', examples: 'General surgery, ortho, gynaecology, ENT', areas: ['INPATIENT', 'OT'] },
  { id: 'ANAESTHETIST', label: 'Anaesthetist', examples: 'Anaesthesia', areas: ['OT', 'ICU'] },
  { id: 'INTENSIVIST', label: 'ICU specialist', examples: 'Critical care', areas: ['INPATIENT', 'ICU'] },
  { id: 'EMERGENCY', label: 'Emergency doctor', examples: 'Casualty, trauma', areas: ['EMERGENCY', 'INPATIENT'] },
];

export function doctorTypeLabel(id?: string | null): string | null {
  return DOCTOR_TYPES.find((t) => t.id === id)?.label ?? null;
}

/** `access` is null for everyone except a doctor whose admin chose a doctor type. */
export function doctorMayOpen(access: string[] | null | undefined, areas: string[] | undefined): boolean {
  if (!access || !areas || areas.length === 0) return true;
  return areas.some((area) => access.includes(area));
}

/**
 * Shorter menu for a doctor with a doctor type: one page for the day's patients instead of two,
 * and no hospital administration pages. The pages themselves stay open to the doctor.
 */
export function tidyDoctorMenu<T extends { id: string; label: string }>(
  access: string[] | null | undefined,
  items: T[],
  allVisibleIds: string[]
): T[] {
  if (!access) return items;
  // Without the scheduling module there is no queue page, so OPD Overview stays
  const hasQueue = allVisibleIds.includes('queue');
  return items
    .filter((item) => item.id !== 'crm' && !(item.id === 'opd' && hasQueue))
    .map((item) => (item.id === 'queue' ? { ...item, label: 'My Queue' } : item));
}
