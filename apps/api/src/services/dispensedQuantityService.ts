/** Units returned to stock, keyed `<dispensing id>:<product id>`. */
export async function getReturnedQuantities(
  db: any,
  tenantId: string,
  dispensingIds: string[]
): Promise<Map<string, number>> {
  const returned = new Map<string, number>();
  if (dispensingIds.length === 0) return returned;
  const rows = await db.inventoryLedger.findMany({
    where: { tenantId, transactionType: 'RETURN', referenceId: { in: dispensingIds } },
    select: { referenceId: true, productId: true, quantity: true },
  });
  for (const r of rows) {
    const key = `${r.referenceId}:${r.productId}`;
    returned.set(key, (returned.get(key) || 0) + Math.abs(r.quantity));
  }
  return returned;
}

/**
 * Replaces the lines of each dispensing with what the patient still holds: one line per product,
 * less returned units. Lines returned in full are left out, so they can be dispensed again.
 */
export async function keepNetDispensedItems(
  db: any,
  tenantId: string,
  prescriptions: Array<{ dispensings?: any[] }>
): Promise<void> {
  const dispensings = prescriptions.flatMap((rx) => rx.dispensings || []);
  const returned = await getReturnedQuantities(
    db,
    tenantId,
    dispensings.map((d) => d.id)
  );
  for (const disp of dispensings) {
    const byProduct = new Map<string, any>();
    for (const item of disp.items || []) {
      const line = byProduct.get(item.productId);
      if (line) line.quantity += item.quantity || 0;
      else byProduct.set(item.productId, { ...item, quantity: item.quantity || 0 });
    }
    disp.items = Array.from(byProduct.values())
      .map((line) => ({
        ...line,
        quantity: line.quantity - (returned.get(`${disp.id}:${line.productId}`) || 0),
      }))
      .filter((line) => line.quantity > 0);
  }
}
