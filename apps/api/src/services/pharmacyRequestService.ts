/**
 * Pharmacy requests of an inpatient medicine. The first one carries the order's own id and every
 * later one (the doses of the next day) adds a number: `<order id>-2`, `<order id>-3`.
 * That is how dispensing, MAR and discharge find each other without a link column.
 */
export function pharmacyRequestsOf(orderIds: string[]) {
  // Prisma can drop an empty OR, which would select every prescription instead of none
  if (orderIds.length === 0) return { id: { in: [] as string[] } };
  return { OR: orderIds.map((id) => ({ id: { startsWith: id } })) };
}

export async function createPharmacyRequest(
  tx: any,
  opts: {
    tenantId: string;
    admission: { admissionNumber: string; encounterId: string; patientId: string };
    order: {
      id: string;
      doctorId: string;
      medicationName: string;
      dose: string;
      route: string;
      frequency: string;
      instructions?: string | null;
    };
    doses: number;
  }
): Promise<{ id: string }> {
  const { admission, order } = opts;
  const earlier = await tx.prescription.count({
    where: { tenantId: opts.tenantId, ...pharmacyRequestsOf([order.id]) },
  });
  return tx.prescription.create({
    data: {
      id: earlier === 0 ? order.id : `${order.id}-${earlier + 1}`,
      tenantId: opts.tenantId,
      encounterId: admission.encounterId,
      patientId: admission.patientId,
      doctorId: order.doctorId,
      status: 'ACTIVE',
      notes: `IPD MAR Dispense Request (${admission.admissionNumber})`,
      items: {
        create: [
          {
            medicationName: order.medicationName,
            dosage: order.dose,
            route: order.route,
            frequency: order.frequency,
            duration: 'Inpatient MAR',
            quantity: opts.doses,
            instructions: order.instructions || 'Inpatient MAR order',
          },
        ],
      },
    },
    select: { id: true },
  });
}
