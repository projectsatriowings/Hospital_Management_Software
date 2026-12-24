import { AppError } from '../utils/errors';
import { lockAdmissionBeds } from './admissionService';
import { evaluateBillsClearance, evaluateDischargeBlockers, getDischargeClearance } from './billingClearanceService';
import { vacateBeds } from './ipdBedService';
import { pharmacyRequestsOf } from './pharmacyRequestService';

export interface FinalizeDischargeInput {
  prismaTenant: any;
  tenantId: string;
  userId: string;
  admissionId: string;
  fallbackBranchId?: string;
  dischargeDateOverride?: Date | string | null;
  /** The person confirming may sign clinical documents (see maySignAsDoctor). */
  canApproveSummary?: boolean;
  overridePolicyReason?: string;
  overrideAuthorized?: boolean;
}

export interface FinalizeDischargeResult {
  alreadyDischarged: boolean;
  admission: any;
  releasedBeds: string[];
  housekeepingTriggered: boolean;
}

export type DischargeClearance = ReturnType<typeof evaluateDischargeBlockers>;

/** Discharge refused; carries the full list so the chart can show every open item. */
export class DischargeBlockedError extends AppError {
  constructor(public readonly clearance: DischargeClearance) {
    super(
      400,
      clearance.blockers[0]?.code || 'DISCHARGE_BLOCKED',
      clearance.blockers.map((b) => b.message).join(' | ')
    );
    Object.setPrototypeOf(this, DischargeBlockedError.prototype);
  }
}

/** Only a doctor signs a discharge summary; edit permission alone is not enough. */
export async function maySignAsDoctor(req: any): Promise<boolean> {
  if (req.user?.permissions?.includes('*')) return true;
  const doctor = await req.prismaTenant.doctor.findFirst({
    where: { userId: req.user!.userId, isActive: true },
    select: { id: true },
  });
  return Boolean(doctor);
}

/** Discharging with open blockers is a supervisor decision, not part of ordinary edit access. */
export function mayOverrideDischarge(req: any): boolean {
  const permissions: string[] = req.user?.permissions || [];
  return permissions.includes('*') || permissions.includes('approvals.decide');
}

/**
 * Shared atomic, idempotent inpatient discharge finalization service.
 * Used by both IPD Chart Confirm Discharge and Discharge Summary Finalize workflows.
 */
export async function finalizeAdmissionDischarge(
  input: FinalizeDischargeInput
): Promise<FinalizeDischargeResult> {
  const { prismaTenant, tenantId, userId, admissionId, fallbackBranchId, dischargeDateOverride } = input;

  const current = await prismaTenant.admission.findFirst({
    where: { id: admissionId, tenantId },
    include: { patient: true, dischargeSummary: true },
  });
  if (!current) throw AppError.notFound('Admission not found');
  if (current.status === 'DISCHARGED') {
    return { alreadyDischarged: true, admission: current, releasedBeds: [], housekeepingTriggered: false };
  }
  if (current.status === 'CANCELLED') {
    throw AppError.badRequest('Cannot finalize discharge for a cancelled admission');
  }
  if (current.status === 'REQUESTED' || current.status === 'APPROVED') {
    throw AppError.badRequest(
      'This patient has not been admitted to a bed yet. Cancel the admission request instead.',
      'NOT_ADMITTED'
    );
  }

  const requestedDate = dischargeDateOverride || current.dischargeSummary?.dischargeDate;
  const effectiveDischargeDate = requestedDate ? new Date(requestedDate) : new Date();
  if (
    !Number.isNaN(effectiveDischargeDate.getTime()) &&
    effectiveDischargeDate.getTime() < new Date(current.admissionDate).getTime()
  ) {
    throw AppError.badRequest(
      'Discharge date and time cannot be earlier than admission date and time',
      'DISCHARGE_BEFORE_ADMISSION'
    );
  }

  const { admission, clearance } = await getDischargeClearance(prismaTenant, {
    tenantId,
    admissionId,
    userId,
    canApproveSummary: Boolean(input.canApproveSummary),
  });
  const overrideReason = (input.overridePolicyReason || '').trim();
  const overriding = Boolean(input.overrideAuthorized && overrideReason.length >= 5);
  if (!clearance.canDischarge && !overriding) throw new DischargeBlockedError(clearance);

  const now = new Date();
  let allocatedBeds: any[] = [];

  const discharged = await prismaTenant.$transaction(
    async (tx: any) => {
      await lockAdmissionBeds(tx, tenantId, admission.id);
      const claimed = await tx.admission.updateMany({
        where: { id: admission.id, status: { notIn: ['DISCHARGED', 'CANCELLED'] } },
        data: { status: 'DISCHARGED', actualDischargeDate: effectiveDischargeDate },
      });
      if (claimed.count === 0) return null;

      // A charge may have been added since the check above
      const latestBills = await tx.bill.findMany({ where: { encounterId: admission.encounterId, tenantId } });
      if (!overriding && !evaluateBillsClearance(latestBills).cleared) {
        throw AppError.conflict(
          'A new charge was just added to the bill. Settle it and confirm the discharge again.',
          'BILLING_CLEARANCE_REQUIRED'
        );
      }

      // Read here, not from the check above: the patient may have been moved to another bed since
      allocatedBeds = await tx.bedAllocation.findMany({
        where: { admissionId: admission.id, status: 'ACTIVE' },
        include: { bed: { include: { ward: true } } },
      });
      await vacateBeds(tx, {
        tenantId,
        userId,
        branchId: admission.branchId || fallbackBranchId,
        allocations: allocatedBeds,
        at: now,
      });

      if (admission.encounterId) {
        await tx.encounter.update({
          where: { id: admission.encounterId },
          data: { status: 'COMPLETED', endTime: now },
        });
      }

      const summary = admission.dischargeSummary;
      if (summary) {
        const alreadyApproved = ['COMPLETED', 'AMENDED'].includes(summary.status);
        const signNow = !alreadyApproved && clearance.summaryComplete && Boolean(input.canApproveSummary);
        await tx.dischargeSummary.update({
          where: { id: summary.id },
          data: {
            dischargeDate: summary.dischargeDate || effectiveDischargeDate,
            ...(alreadyApproved ? { isLocked: true } : {}),
            ...(signNow ? { status: 'COMPLETED', isLocked: true, approvedById: userId, approvedAt: now } : {}),
          },
        });
        if (signNow) {
          await tx.dischargeApproval.create({
            data: {
              summaryId: summary.id,
              action: 'APPROVED',
              actorId: userId,
              comments: 'Approved by the doctor while confirming the discharge',
            },
          });
        }
      }

      await tx.dischargePlan.updateMany({
        where: { admissionId: admission.id },
        data: { status: 'COMPLETED' },
      });

      // Nothing more may be dispensed to this stay
      const orders = await tx.medicationOrder.findMany({
        where: { admissionId: admission.id },
        select: { id: true },
      });
      await tx.prescription.updateMany({
        where: {
          tenantId,
          ...pharmacyRequestsOf(orders.map((o: any) => o.id)),
          status: { in: ['ACTIVE', 'PARTIALLY_DISPENSED'] },
        },
        data: { status: 'CANCELLED' },
      });

      await tx.auditLog.create({
        data: {
          tenantId,
          userId,
          action: 'IPD_PATIENT_DISCHARGED',
          entity: 'Admission',
          entityId: admission.id,
          before: { status: admission.status },
          after: {
            status: 'DISCHARGED',
            actualDischargeDate: effectiveDischargeDate.toISOString(),
            dischargeType: summary?.dischargeType || null,
            releasedBeds: allocatedBeds.map((a) => a.bed?.bedNumber || a.bedId),
            ...(overriding
              ? { overrideReason, overriddenBlockers: clearance.blockers.map((b) => b.code) }
              : {}),
          },
        },
      });

      return tx.admission.findUnique({
        where: { id: admission.id },
        include: { patient: true, dischargeSummary: true },
      });
    },
    { maxWait: 10_000, timeout: 30_000 }
  );

  if (!discharged) {
    const latest = await prismaTenant.admission.findFirst({
      where: { id: admission.id, tenantId },
      include: { patient: true, dischargeSummary: true },
    });
    if (latest?.status === 'CANCELLED') {
      throw AppError.badRequest('Cannot finalize discharge for a cancelled admission');
    }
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
    releasedBeds: allocatedBeds.map((a) => a.bed?.bedNumber || a.bedId),
    housekeepingTriggered: allocatedBeds.length > 0,
  };
}
