import { entitlementService } from './entitlementService';
import { getReturnedQuantities } from './dispensedQuantityService';
import { doesMedicineMatchProduct, prescribedNameWithStrength } from '../routes/pharmacy';

/**
 * What the pharmacy has handed over for an inpatient medication order.
 * An order's pharmacy request is the prescription with the SAME id as the order.
 */
export type SupplyStatus =
  | 'PENDING'
  | 'PARTIALLY_DISPENSED'
  | 'DISPENSED'
  | 'RETURNED'
  | 'CANCELLED'
  /** Older order that never reached the pharmacy */
  | 'NOT_LINKED'
  | 'PHARMACY_DISABLED';

export interface MedicationSupply {
  status: SupplyStatus;
  prescriptionId: string | null;
  prescribedQuantity: number | null;
  /** Dispensed minus returned */
  dispensedQuantity: number;
}

const none = (status: SupplyStatus): MedicationSupply => ({
  status,
  prescriptionId: null,
  prescribedQuantity: null,
  dispensedQuantity: 0,
});

export async function getMedicationSupply(
  db: any,
  tenantId: string,
  orders: Array<{ id: string; medicationName: string }>
): Promise<Map<string, MedicationSupply>> {
  const supply = new Map<string, MedicationSupply>();
  if (orders.length === 0) return supply;
  if (!(await entitlementService.isModuleEnabled(tenantId, 'pharmacy'))) {
    for (const o of orders) supply.set(o.id, none('PHARMACY_DISABLED'));
    return supply;
  }

  // Orders copied from an OPD prescription use the medicines dispensed against that prescription
  const imported = await db.auditLog.findMany({
    where: { tenantId, action: 'MAR_OPD_RX_IMPORTED', entityId: { in: orders.map((o) => o.id) } },
    select: { entityId: true, after: true },
  });
  const rxIdByOrder = new Map<string, string>(orders.map((o) => [o.id, o.id]));
  for (const log of imported) {
    const rxId = (log.after as any)?.prescriptionId;
    if (rxId) rxIdByOrder.set(log.entityId, rxId);
  }

  const prescriptions = await db.prescription.findMany({
    where: { tenantId, id: { in: Array.from(new Set(rxIdByOrder.values())) } },
    include: {
      items: true,
      dispensings: {
        where: { status: { not: 'CANCELLED' } },
        include: {
          items: {
            include: { product: { select: { name: true, strength: true, generic: { select: { name: true } } } } },
          },
        },
      },
    },
  });
  const rxById = new Map<string, any>(prescriptions.map((rx: any) => [rx.id, rx]));
  const returned = await getReturnedQuantities(
    db,
    tenantId,
    prescriptions.flatMap((rx: any) => rx.dispensings.map((d: any) => d.id))
  );

  for (const order of orders) {
    const rx = rxById.get(rxIdByOrder.get(order.id)!);
    if (!rx) {
      supply.set(order.id, none('NOT_LINKED'));
      continue;
    }
    // An OPD prescription can hold several medicines; count only this one
    const line =
      rx.items.length > 1
        ? rx.items.find((it: any) =>
            order.medicationName.toLowerCase().startsWith(String(it.medicationName || '').trim().toLowerCase())
          )
        : rx.items[0];
    let given = 0;
    let handedOver = 0;
    for (const disp of rx.dispensings) {
      const takenBack = new Map<string, number>();
      for (const item of disp.items) {
        const isThisMedicine =
          rx.items.length <= 1 ||
          (line &&
            doesMedicineMatchProduct(
              prescribedNameWithStrength(line),
              item.product?.name || '',
              item.product?.generic?.name,
              item.product?.strength
            ));
        if (!isThisMedicine) continue;
        given += item.quantity;
        handedOver += item.quantity;
        takenBack.set(item.productId, returned.get(`${disp.id}:${item.productId}`) || 0);
      }
      for (const qty of takenBack.values()) handedOver -= qty;
    }
    handedOver = Math.max(0, handedOver);
    const prescribed = line?.quantity && line.quantity > 0 ? line.quantity : null;

    let status: SupplyStatus;
    if (handedOver > 0) {
      status =
        (rx.status === 'DISPENSED' && handedOver === given) || (prescribed !== null && handedOver >= prescribed)
          ? 'DISPENSED'
          : 'PARTIALLY_DISPENSED';
    } else if (given > 0) status = 'RETURNED';
    else if (rx.status === 'CANCELLED') status = 'CANCELLED';
    // The pharmacist closed it without stock: the medicine was bought outside
    else if (rx.status === 'DISPENSED') status = 'DISPENSED';
    else status = 'PENDING';

    supply.set(order.id, {
      status,
      prescriptionId: rx.id,
      prescribedQuantity: prescribed,
      dispensedQuantity: handedOver,
    });
  }
  return supply;
}

/** Why a dose may not be given yet, or null when the medicine is available. */
export function supplyProblem(
  supply: MedicationSupply | undefined,
  dosesAlreadyGiven: number
): { code: string; message: string } | null {
  if (!supply) return null;
  switch (supply.status) {
    case 'PENDING':
      return { code: 'MEDICATION_NOT_DISPENSED', message: 'The pharmacy has not dispensed this medicine yet.' };
    case 'RETURNED':
      return { code: 'MEDICATION_NOT_DISPENSED', message: 'This medicine was returned to the pharmacy.' };
    case 'CANCELLED':
      return { code: 'MEDICATION_NOT_DISPENSED', message: 'The pharmacy request for this medicine was cancelled.' };
    case 'PARTIALLY_DISPENSED':
      return dosesAlreadyGiven >= supply.dispensedQuantity
        ? {
            code: 'DISPENSED_QUANTITY_USED',
            message: `Only ${supply.dispensedQuantity} unit(s) were dispensed and all are used. The pharmacy must dispense the rest.`,
          }
        : null;
    default:
      return null;
  }
}
