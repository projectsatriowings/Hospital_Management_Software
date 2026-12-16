import { AppError } from './errors';

export interface OrderIdempotencyCheckInput {
  tenantId: string;
  action: 'LAB_ORDER_IDEMPOTENCY' | 'RADIOLOGY_ORDER_IDEMPOTENCY' | 'OPD_ORDER_IDEMPOTENCY';
  idempotencyKey?: string;
}

export interface OrderIdempotencyRecordInput extends OrderIdempotencyCheckInput {
  userId: string;
  orderId: string;
}

/**
 * Looks up a prior investigation order created with the same idempotency key
 * so rapid double-clicks or retries return the original order without re-billing.
 */
export async function findOrderIdempotencyReplay(
  tx: any,
  input: OrderIdempotencyCheckInput
): Promise<string | null> {
  if (!input.idempotencyKey) return null;
  const existing = await tx.auditLog.findFirst({
    where: {
      tenantId: input.tenantId,
      action: input.action,
      entity: 'InvestigationOrder',
      entityId: input.idempotencyKey,
    },
    select: { after: true },
  });
  const orderId = (existing?.after as any)?.orderId;
  return typeof orderId === 'string' && orderId.length > 0 ? orderId : null;
}

/**
 * Persists an idempotency marker for a newly created investigation order.
 */
export async function recordOrderIdempotencyKey(
  tx: any,
  input: OrderIdempotencyRecordInput
): Promise<void> {
  if (!input.idempotencyKey) return;
  await tx.auditLog.create({
    data: {
      tenantId: input.tenantId,
      userId: input.userId,
      action: input.action,
      entity: 'InvestigationOrder',
      entityId: input.idempotencyKey,
      after: { orderId: input.orderId },
    },
  });
}

/**
 * Validates intentional repeat metadata or throws a 409 conflict when an exact
 * pending duplicate order already exists for the encounter.
 */
export function assertRepeatAllowedOrReject(
  allowRepeat: boolean | undefined,
  repeatReason: string | undefined,
  duplicateSummary: { orderId: string; itemLabel: string } | null
): void {
  if (allowRepeat) {
    if (!repeatReason || repeatReason.trim().length < 3) {
      throw AppError.badRequest(
        'A confirmation reason (at least 3 characters) is required to place an intentional repeat order.',
        'REPEAT_REASON_REQUIRED'
      );
    }
    return;
  }

  if (duplicateSummary) {
    throw AppError.conflict(
      `A pending order for "${duplicateSummary.itemLabel}" (${duplicateSummary.orderId}) already exists for this encounter. Provide a repeat reason to place an intentional repeat order.`,
      'DUPLICATE_PENDING_ORDER'
    );
  }
}

/**
 * Appends an intentional repeat reason to order notes for clinical auditability.
 */
export function appendRepeatReasonNote(
  baseNotes: string,
  allowRepeat: boolean | undefined,
  repeatReason: string | undefined
): string {
  if (!allowRepeat || !repeatReason?.trim()) return baseNotes;
  return `${baseNotes} [Repeat reason: ${repeatReason.trim()}]`;
}
