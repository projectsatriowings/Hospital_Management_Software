import { AppError } from '../utils/errors';

export interface FinalizeDischargeInput {
  prismaTenant: any;
  tenantId: string;
  userId: string;
  admissionId: string;
  fallbackBranchId?: string;
  dischargeDateOverride?: Date | string | null;
}

export interface FinalizeDischargeResult {
  alreadyDischarged: boolean;
  admission: any;
  releasedBeds: string[];
  housekeepingTriggered: boolean;
}

/**
 * Shared atomic, idempotent inpatient discharge finalization service.
 * Used by both IPD Chart Confirm Discharge and Discharge Summary Finalize workflows.
 */
export async function finalizeAdmissionDischarge(
  input: FinalizeDischargeInput
): Promise<FinalizeDischargeResult> {
  const { prismaTenant, tenantId, userId, admissionId, fallbackBranchId, dischargeDateOverride } = input;

  const admission = await prismaTenant.admission.findFirst({
    where: { id: admissionId, tenantId },
    include: {
      bedAllocations: {
        where: { status: 'ACTIVE', endTime: null },
        include: { bed: { include: { ward: true } } },
      },
      encounter: {
        include: {
          bills: { where: { status: { not: 'CANCELLED' } } },
        },
      },
      dischargeSummary: true,
    },
  });

  if (!admission) {
    throw AppError.notFound('Admission not found');
  }

  if (admission.status === 'DISCHARGED') {
    return {
      alreadyDischarged: true,
      admission,
      releasedBeds: [],
      housekeepingTriggered: false,
    };
  }

  if (admission.status === 'CANCELLED') {
    throw AppError.badRequest('Cannot finalize discharge for a cancelled admission');
  }

  const effectiveDischargeDate = dischargeDateOverride
    ? new Date(dischargeDateOverride)
    : admission.dischargeSummary?.dischargeDate
    ? new Date(admission.dischargeSummary.dischargeDate)
    : new Date();

  if (
    !Number.isNaN(effectiveDischargeDate.getTime()) &&
    effectiveDischargeDate.getTime() < new Date(admission.admissionDate).getTime()
  ) {
    throw AppError.badRequest(
      'Discharge date and time cannot be earlier than admission date and time',
      'DISCHARGE_BEFORE_ADMISSION'
    );
  }

  const unpaidBills = (admission.encounter?.bills || []).filter(
    (b: any) => Number(b.outstandingAmount || 0) > 0.01
  );
  if (unpaidBills.length > 0) {
    const outstandingAmount = unpaidBills.reduce(
      (sum: number, b: any) => sum + Number(b.outstandingAmount || 0),
      0
    );
    throw AppError.badRequest(
      `Inpatient discharge requires billing clearance. Outstanding balance: Rs. ${outstandingAmount.toFixed(2)} across ${unpaidBills.length} invoice(s) (${unpaidBills.map((b: any) => b.billNumber).join(', ')}).`,
      'BILLING_CLEARANCE_REQUIRED'
    );
  }

  const now = new Date();
  const allocatedBeds = admission.bedAllocations || [];

  const discharged = await prismaTenant.$transaction(async (tx: any) => {
    const claimed = await tx.admission.updateMany({
      where: { id: admission.id, status: { notIn: ['DISCHARGED', 'CANCELLED'] } },
      data: { status: 'DISCHARGED', actualDischargeDate: effectiveDischargeDate },
    });

    if (claimed.count === 0) {
      return null;
    }

    for (const alloc of allocatedBeds) {
      await tx.bedAllocation.update({
        where: { id: alloc.id },
        data: { status: 'RELEASED', endTime: now, releasedById: userId },
      });

      await tx.bed.update({
        where: { id: alloc.bedId },
        data: { status: 'CLEANING' },
      });

      const branchId = admission.branchId || alloc.bed?.ward?.branchId || fallbackBranchId;
      if (!branchId) {
        throw AppError.badRequest('Cannot schedule terminal cleaning without an admission branch');
      }

      await tx.housekeepingTask.create({
        data: {
          tenantId,
          branchId,
          locationRef: alloc.bed.id,
          locationType: 'WARD',
          taskType: 'TERMINAL',
          priority: 'HIGH',
          status: 'REQUESTED',
          requestedTime: now,
        },
      });
    }

    if (admission.encounterId) {
      await tx.encounter.update({
        where: { id: admission.encounterId },
        data: { status: 'COMPLETED', endTime: now },
      });
    }

    if (admission.dischargeSummary) {
      await tx.dischargeSummary.update({
        where: { id: admission.dischargeSummary.id },
        data: {
          status: 'COMPLETED',
          isLocked: true,
          dischargeDate: admission.dischargeSummary.dischargeDate || effectiveDischargeDate,
        },
      });
    }

    await tx.dischargePlan.updateMany({
      where: { admissionId: admission.id },
      data: { status: 'COMPLETED' },
    });

    return tx.admission.findUnique({
      where: { id: admission.id },
      include: {
        patient: true,
        dischargeSummary: true,
      },
    });
  });

  if (!discharged) {
    const latest = await prismaTenant.admission.findFirst({
      where: { id: admission.id, tenantId },
      include: { patient: true, dischargeSummary: true },
    });
    return {
      alreadyDischarged: true,
      admission: latest || admission,
      releasedBeds: [],
      housekeepingTriggered: false,
    };
  }

  return {
    alreadyDischarged: false,
    admission: discharged,
    releasedBeds: allocatedBeds.map((a: any) => a.bed?.bedNumber || a.bedId),
    housekeepingTriggered: allocatedBeds.length > 0,
  };
}
