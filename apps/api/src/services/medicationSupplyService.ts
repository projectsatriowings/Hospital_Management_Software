import { entitlementService } from './entitlementService';
import { getReturnedQuantities } from './dispensedQuantityService';
import { pharmacyRequestsOf } from './pharmacyRequestService';
import { doesMedicineMatchProduct, prescribedNameWithStrength } from '../routes/pharmacy';

/**
 * What the pharmacy has handed over for an inpatient medication order, over all its pharmacy
 * requests (see pharmacyRequestService) and the OPD prescription it was copied from, if any.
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
  /**
   * Doses that may be given. A request asks for a number of doses, so one the pharmacy has finished
   * covers all of them even when it handed over a single bottle.
   */
  coveredDoses: number;
  /** The same, once the pharmacy has finished every open request */
  requestedDoses: number;
}

const none = (status: SupplyStatus): MedicationSupply => ({
  status,
  prescriptionId: null,
  prescribedQuantity: null,
  dispensedQuantity: 0,
  coveredDoses: 0,
  requestedDoses: 0,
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
  const opdRxByOrder = new Map<string, string>();
  for (const log of imported) {
    const rxId = (log.after as any)?.prescriptionId;
    if (rxId) opdRxByOrder.set(log.entityId, rxId);
  }

  const prescriptions = await db.prescription.findMany({
    where: {
      tenantId,
      OR: [
        { id: { in: Array.from(new Set(opdRxByOrder.values())) } },
        pharmacyRequestsOf(orders.map((o) => o.id)),
      ],
    },
    orderBy: { createdAt: 'asc' },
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
  const returned = await getReturnedQuantities(
    db,
    tenantId,
    prescriptions.flatMap((rx: any) => rx.dispensings.map((d: any) => d.id))
  );

  for (const order of orders) {
    const requests = prescriptions
      .filter((rx: any) => rx.id === opdRxByOrder.get(order.id) || rx.id.startsWith(order.id))
      .map((rx: any) => readRequest(rx, order.medicationName, returned));
    if (requests.length === 0) {
      supply.set(order.id, none('NOT_LINKED'));
      continue;
    }

    const total = (pick: (r: PharmacyRequest) => number) =>
      requests.reduce((sum: number, r: PharmacyRequest) => sum + pick(r), 0);
    let status: SupplyStatus;
    if (requests.every((r: PharmacyRequest) => r.finished)) status = 'DISPENSED';
    else if (requests.some((r: PharmacyRequest) => r.finished || r.handedOver > 0)) status = 'PARTIALLY_DISPENSED';
    else if (requests.some((r: PharmacyRequest) => r.given > 0)) status = 'RETURNED';
    else if (requests.every((r: PharmacyRequest) => r.cancelled)) status = 'CANCELLED';
    else status = 'PENDING';

    supply.set(order.id, {
      status,
      prescriptionId: requests[0].id,
      prescribedQuantity: requests.some((r: PharmacyRequest) => r.prescribed !== null)
        ? total((r) => r.prescribed || 0)
        : null,
      dispensedQuantity: total((r) => r.handedOver),
      coveredDoses: total((r) => (r.finished ? Math.max(r.prescribed || 0, r.handedOver) : r.handedOver)),
      requestedDoses: total((r) => (r.cancelled ? r.handedOver : Math.max(r.prescribed || 0, r.handedOver))),
    });
  }
  return supply;
}

interface PharmacyRequest {
  id: string;
  prescribed: number | null;
  given: number;
  /** Given minus returned */
  handedOver: number;
  finished: boolean;
  cancelled: boolean;
}

/** What one prescription says about this medicine. */
function readRequest(rx: any, medicationName: string, returned: Map<string, number>): PharmacyRequest {
  // An OPD prescription can hold several medicines; count only this one
  const line =
    rx.items.length > 1
      ? rx.items.find((it: any) =>
          medicationName.toLowerCase().startsWith(String(it.medicationName || '').trim().toLowerCase())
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
  const finished =
    handedOver > 0
      ? (rx.status === 'DISPENSED' && handedOver === given) || (prescribed !== null && handedOver >= prescribed)
      : // The pharmacist closed it without stock: the medicine was bought outside
        given === 0 && rx.status === 'DISPENSED';
  return { id: rx.id, prescribed, given, handedOver, finished, cancelled: rx.status === 'CANCELLED' };
}

/**
 * Why a dose may not be given yet, or null when the medicine is available.
 * `freshDose`: added on the spot, not one of the doses the pharmacy request was made for.
 */
export function supplyProblem(
  supply: MedicationSupply | undefined,
  dosesAlreadyGiven: number,
  freshDose = false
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
      return dosesAlreadyGiven >= supply.coveredDoses
        ? {
            code: 'DISPENSED_QUANTITY_USED',
            message: `The pharmacy has dispensed only ${supply.coveredDoses} dose(s) and all are used. It must dispense the rest.`,
          }
        : null;
    case 'DISPENSED':
      // Nothing taken from stock means it was bought outside, in a quantity nobody recorded
      return freshDose && supply.dispensedQuantity > 0 && dosesAlreadyGiven >= supply.coveredDoses
        ? {
            code: 'DISPENSED_QUANTITY_USED',
            message: 'All doses dispensed by the pharmacy are given. Request the next doses first.',
          }
        : null;
    default:
      return null;
  }
}
