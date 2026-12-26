import { prisma } from '@enterprise-hms/database';

/** In a small clinic the doctor is also the admin... */
export const CLINIC_DOCTOR_ROLES = ['Hospital Admin', 'Doctor'] as const;
/** ...and one front-desk person does every other job. */
export const CLINIC_FRONT_DESK_ROLES = ['Receptionist', 'Nurse', 'Pharmacist', 'Billing Clerk'] as const;

/**
 * A hospital keeps one role per person. In a clinic two or three people do every job, so there
 * one login may hold several roles; its permissions are those of all its roles together.
 */
export async function mayHoldSeveralRoles(tenantId: string): Promise<boolean> {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { organizationType: true },
  });
  return tenant?.organizationType === 'CLINIC';
}
