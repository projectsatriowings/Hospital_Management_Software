import { prisma } from '@enterprise-hms/database';
import { AppError } from './errors';

export interface OwnershipCheckInput {
  hospitalId?: string | null;
  branchId?: string | null;
  departmentId?: string | null;
  patientId?: string | null;
  doctorId?: string | null;
  encounterId?: string | null;
}

/**
 * Validates that supplied foreign-key IDs belong to the authenticated tenant
 * (and hospital/branch hierarchy where applicable). Prevents cross-tenant IDOR &
 * relation connection attacks.
 */
export async function assertTenantOwnership(tenantId: string, refs: OwnershipCheckInput) {
  if (refs.hospitalId) {
    const hospital = await prisma.hospital.findFirst({
      where: { id: refs.hospitalId, tenantId },
      select: { id: true },
    });
    if (!hospital) {
      throw AppError.forbidden('Hospital does not belong to your organization.', 'CROSS_TENANT_REFERENCE');
    }
  }

  if (refs.branchId) {
    const branch = await prisma.branch.findFirst({
      where: {
        id: refs.branchId,
        hospital: {
          tenantId,
          ...(refs.hospitalId ? { id: refs.hospitalId } : {}),
        },
      },
      select: { id: true },
    });
    if (!branch) {
      throw AppError.forbidden('Branch does not belong to your organization.', 'CROSS_TENANT_REFERENCE');
    }
  }

  if (refs.departmentId) {
    const dept = await prisma.department.findFirst({
      where: {
        id: refs.departmentId,
        branch: {
          ...(refs.branchId ? { id: refs.branchId } : {}),
          hospital: { tenantId },
        },
      },
      select: { id: true },
    });
    if (!dept) {
      throw AppError.forbidden('Department does not belong to your organization.', 'CROSS_TENANT_REFERENCE');
    }
  }

  if (refs.patientId) {
    const patient = await prisma.patient.findFirst({
      where: { id: refs.patientId, tenantId },
      select: { id: true },
    });
    if (!patient) {
      throw AppError.notFound('Patient not found in your organization.');
    }
  }

  if (refs.doctorId) {
    const doctor = await prisma.doctor.findFirst({
      where: {
        id: refs.doctorId,
        user: { tenantId },
      },
      select: { id: true },
    });
    if (!doctor) {
      throw AppError.notFound('Doctor not found in your organization.');
    }
  }

  if (refs.encounterId) {
    const encounter = await prisma.encounter.findFirst({
      where: { id: refs.encounterId, tenantId },
      select: { id: true },
    });
    if (!encounter) {
      throw AppError.notFound('Encounter not found in your organization.');
    }
  }
}
