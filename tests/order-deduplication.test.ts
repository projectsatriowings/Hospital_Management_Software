import { describe, it, expect, vi } from 'vitest';
import {
  findOrderIdempotencyReplay,
  recordOrderIdempotencyKey,
  assertRepeatAllowedOrReject,
  appendRepeatReasonNote,
} from '../apps/api/src/utils/orderDeduplication';

describe('Clinical Order Deduplication & Idempotency', () => {
  it('replays original orderId when idempotencyKey already exists in auditLog', async () => {
    const tx = {
      auditLog: {
        findFirst: vi.fn().mockResolvedValue({ after: { orderId: 'ord-123' } }),
      },
    };
    const replayId = await findOrderIdempotencyReplay(tx, {
      tenantId: 't-1',
      action: 'RADIOLOGY_ORDER_IDEMPOTENCY',
      idempotencyKey: 'scan:enc-1:X-RAY:Chest:12345',
    });
    expect(replayId).toBe('ord-123');
  });

  it('records idempotencyKey for newly created orders', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'log-1' });
    const tx = { auditLog: { create } };
    await recordOrderIdempotencyKey(tx, {
      tenantId: 't-1',
      userId: 'u-1',
      action: 'LAB_ORDER_IDEMPOTENCY',
      idempotencyKey: 'lab:enc-1:CBC:12345',
      orderId: 'ord-999',
    });
    expect(create).toHaveBeenCalledWith({
      data: {
        tenantId: 't-1',
        userId: 'u-1',
        action: 'LAB_ORDER_IDEMPOTENCY',
        entity: 'InvestigationOrder',
        entityId: 'lab:enc-1:CBC:12345',
        after: { orderId: 'ord-999' },
      },
    });
  });

  it('rejects duplicate pending order with 409 DUPLICATE_PENDING_ORDER', () => {
    expect(() =>
      assertRepeatAllowedOrReject(false, undefined, {
        orderId: 'ord-existing-1',
        itemLabel: 'X-RAY Chest',
      })
    ).toThrow(/already exists for this encounter/i);
  });

  it('requires a confirmation reason when allowRepeat is true', () => {
    expect(() =>
      assertRepeatAllowedOrReject(true, '  ', {
        orderId: 'ord-existing-1',
        itemLabel: 'X-RAY Chest',
      })
    ).toThrow(/confirmation reason/i);
  });

  it('allows intentional repeat with valid reason and appends it to notes', () => {
    expect(() =>
      assertRepeatAllowedOrReject(true, 'Follow-up post-intubation chest X-ray', {
        orderId: 'ord-existing-1',
        itemLabel: 'X-RAY Chest',
      })
    ).not.toThrow();

    const notes = appendRepeatReasonNote(
      'Routine chest evaluation',
      true,
      'Follow-up post-intubation chest X-ray'
    );
    expect(notes).toBe(
      'Routine chest evaluation [Repeat reason: Follow-up post-intubation chest X-ray]'
    );
  });
});
