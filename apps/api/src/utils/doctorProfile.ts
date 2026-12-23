import { AppError } from './errors';

export const DOCTOR_ROLE_NAME = 'Doctor';

export interface DoctorProfileInput {
  branchId?: string | null;
  departmentId?: string | null;
  specialization?: string | null;
  licenseNumber?: string | null;
  consultationFee?: number | null;
  doctorType?: string | null;
  accessAreas?: string[];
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
    if (input.consultationFee !== undefined) updates.consultationFee = input.consultationFee;
    if (input.departmentId) updates.departmentId = input.departmentId;
    if (input.doctorType) {
      updates.doctorType = input.doctorType;
      updates.accessAreas = input.accessAreas || [];
    }
    if (Object.keys(updates).length === 0) return existing;
    return db.doctor.update({ where: { id: existing.id }, data: updates });
  }

  const staff = await db.staff.findFirst({ where: { userId } });
  const branchId = input.branchId || staff?.branchId || fallbackBranchId;
  if (!branchId) {
    throw AppError.badRequest('Select a branch for this doctor so patients can book appointments with them');
  }

  const createdDoc = await db.doctor.create({
    data: {
      userId,
      branchId,
      staffId: staff?.id ?? null,
      departmentId: input.departmentId || staff?.departmentId || null,
      specialization: input.specialization || null,
      licenseNumber: input.licenseNumber || null,
      consultationFee: input.consultationFee ?? null,
      doctorType: input.doctorType || null,
      accessAreas: input.doctorType ? input.accessAreas || [] : [],
    },
  });

  // Seed standard Mon-Sat daytime schedule for a newly created doctor if none exists,
  // so appointment booking is immediately available without an extra manual step.
  try {
    if (db.doctorSchedule && createdDoc?.id && branchId) {
      const existingSched = await db.doctorSchedule.findFirst({
        where: { doctorId: createdDoc.id },
        select: { id: true },
      });
      if (!existingSched && createdDoc.departmentId !== undefined) {
        const branch = await db.branch?.findFirst?.({
          where: { id: branchId },
          include: { hospital: { select: { tenantId: true } } },
        });
        const tenantId = branch?.hospital?.tenantId;
        if (tenantId) {
          await db.doctorSchedule.createMany({
            data: [1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({
              tenantId,
              branchId,
              doctorId: createdDoc.id,
              dayOfWeek,
              startTime: '09:00',
              endTime: '17:00',
              slotDuration: 15,
              maxOverbooking: 0,
              isActive: true,
            })),
          });
        }
      }
    }
  } catch {
    // Non-fatal: schedule can still be configured manually from Scheduling
  }

  return createdDoc;
}

/** Hides a doctor from booking when the Doctor role is removed (history is kept). */
export async function deactivateDoctorProfile(db: any, userId: string) {
  const existing = await db.doctor.findFirst({ where: { userId, isActive: true } });
  if (existing) {
    await db.doctor.update({ where: { id: existing.id }, data: { isActive: false } });
  }
}
