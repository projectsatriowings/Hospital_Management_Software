import { AppError } from './errors';

export const DOCTOR_ROLE_NAME = 'Doctor';

export interface DoctorProfileInput {
  branchId?: string | null;
  departmentId?: string | null;
  specialization?: string | null;
  licenseNumber?: string | null;
}

/**
 * Appointments, OPD queues and prescriptions all hang off a Doctor record, not the user.
 * Assigning the Doctor role must therefore also create (or re-activate) that record,
 * otherwise the new doctor never appears in booking or consultation screens.
 *
 * `db` is a tenant-scoped client or a transaction client. The branch falls back to the
 * user's staff branch, then to `fallbackBranchId` (normally the admin's own branch).
 */
export async function ensureDoctorProfile(
  db: any,
  userId: string,
  input: DoctorProfileInput,
  fallbackBranchId?: string
) {
  const existing = await db.doctor.findFirst({ where: { userId } });
  if (existing) {
    const updates: Record<string, any> = {};
    if (!existing.isActive) updates.isActive = true;
    if (input.specialization) updates.specialization = input.specialization;
    if (input.licenseNumber) updates.licenseNumber = input.licenseNumber;
    if (input.departmentId) updates.departmentId = input.departmentId;
    if (Object.keys(updates).length === 0) return existing;
    return db.doctor.update({ where: { id: existing.id }, data: updates });
  }

  const staff = await db.staff.findFirst({ where: { userId } });
  const branchId = input.branchId || staff?.branchId || fallbackBranchId;
  if (!branchId) {
    throw AppError.badRequest('Select a branch for this doctor so patients can book appointments with them');
  }

  return db.doctor.create({
    data: {
      userId,
      branchId,
      staffId: staff?.id ?? null,
      departmentId: input.departmentId || staff?.departmentId || null,
      specialization: input.specialization || null,
      licenseNumber: input.licenseNumber || null,
    },
  });
}

/** Hides a doctor from booking when the Doctor role is removed (history is kept). */
export async function deactivateDoctorProfile(db: any, userId: string) {
  const existing = await db.doctor.findFirst({ where: { userId, isActive: true } });
  if (existing) {
    await db.doctor.update({ where: { id: existing.id }, data: { isActive: false } });
  }
}
