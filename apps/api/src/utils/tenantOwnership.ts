import { prisma } from '@enterprise-hms/database';
import { AppError } from './errors';

export interface OwnershipCheckInput {
  hospitalId?: string | null;
  branchId?: string | null;
  departmentId?: string | null;
  patientId?: string | null;
  doctorId?: string | null;
  encounterId?: string | null;
  appointmentId?: string | null;
  admissionId?: string | null;
  wardId?: string | null;
  bedId?: string | null;
  prescriptionId?: string | null;
  investigationOrderId?: string | null;
  sampleId?: string | null;
  billId?: string | null;
  paymentId?: string | null;
  surgeryRequestId?: string | null;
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

  if (refs.appointmentId) {
    const appt = await prisma.appointment.findFirst({
      where: { id: refs.appointmentId, tenantId },
      select: { id: true },
    });
    if (!appt) {
      throw AppError.notFound('Appointment not found in your organization.');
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

  if (refs.admissionId) {
    const admission = await prisma.admission.findFirst({
      where: { id: refs.admissionId, tenantId },
      select: { id: true },
    });
    if (!admission) {
      throw AppError.notFound('Admission not found in your organization.');
    }
  }

  if (refs.wardId) {
    const ward = await prisma.ward.findFirst({
      where: { id: refs.wardId, tenantId },
      select: { id: true },
    });
    if (!ward) {
      throw AppError.notFound('Ward not found in your organization.');
    }
  }

  if (refs.bedId) {
    const bed = await prisma.bed.findFirst({
      where: {
        id: refs.bedId,
        ward: {
          tenantId,
          ...(refs.wardId ? { id: refs.wardId } : {}),
        },
      },
      select: { id: true },
    });
    if (!bed) {
      throw AppError.notFound('Bed not found in your organization.');
    }
  }

  if (refs.prescriptionId) {
    const rx = await prisma.prescription.findFirst({
      where: { id: refs.prescriptionId, tenantId },
      select: { id: true },
    });
    if (!rx) {
      throw AppError.notFound('Prescription not found in your organization.');
    }
  }

  if (refs.investigationOrderId) {
    const order = await prisma.investigationOrder.findFirst({
      where: { id: refs.investigationOrderId, tenantId },
      select: { id: true },
    });
    if (!order) {
      throw AppError.notFound('Investigation order not found in your organization.');
    }
  }

  if (refs.sampleId) {
    const sample = await prisma.labSample.findFirst({
      where: { id: refs.sampleId, tenantId },
      select: { id: true },
    });
    if (!sample) {
      throw AppError.notFound('Laboratory sample not found in your organization.');
    }
  }

  if (refs.billId) {
    const bill = await prisma.bill.findFirst({
      where: { id: refs.billId, tenantId },
      select: { id: true },
    });
    if (!bill) {
      throw AppError.notFound('Bill not found in your organization.');
    }
  }

  if (refs.paymentId) {
    const payment = await prisma.payment.findFirst({
      where: { id: refs.paymentId, tenantId },
      select: { id: true },
    });
    if (!payment) {
      throw AppError.notFound('Payment not found in your organization.');
    }
  }

  if (refs.surgeryRequestId) {
    const sr = await prisma.surgeryRequest.findFirst({
      where: { id: refs.surgeryRequestId, tenantId },
      select: { id: true },
    });
    if (!sr) {
      throw AppError.notFound('Surgery request not found in your organization.');
    }
  }
}
