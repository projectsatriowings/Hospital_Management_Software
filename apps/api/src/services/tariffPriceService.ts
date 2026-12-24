/**
 * Reads the patient selling price a hospital has configured in its tariffs.
 * Purchase costs are never used as a selling price.
 */
export interface TariffPriceQuery {
  /** ChargeMaster codes, with or without the `<tenant>:` prefix. */
  codes?: string[];
  /** Exact ChargeMaster names (case-insensitive). */
  names?: string[];
}

export interface TariffPrice {
  price: number;
  chargeCode: string;
  name: string;
}

export async function findTariffPrice(
  db: any,
  tenantId: string,
  query: TariffPriceQuery,
  at: Date = new Date()
): Promise<TariffPrice | null> {
  const codes = (query.codes || []).map((c) => c.trim()).filter(Boolean);
  const names = (query.names || []).map((n) => n.trim()).filter(Boolean);
  const match = [
    ...codes.flatMap((code) => [
      { code: { equals: code, mode: 'insensitive' as const } },
      { code: { equals: `${tenantId.slice(0, 8)}:${code}`, mode: 'insensitive' as const } },
      // Codes typed on the Tariffs screen are stored with this prefix
      { code: { equals: `CHG-${code}`, mode: 'insensitive' as const } },
      { code: { equals: `${tenantId.slice(0, 8)}:CHG-${code}`, mode: 'insensitive' as const } },
    ]),
    ...names.map((name) => ({ name: { equals: name, mode: 'insensitive' as const } })),
  ];
  if (match.length === 0) return null;

  const rows = await db.tariffItem.findMany({
    where: {
      isActive: true,
      price: { gt: 0 },
      tariff: {
        tenantId,
        isActive: true,
        validFrom: { lte: at },
        OR: [{ validTo: null }, { validTo: { gte: at } }],
      },
      chargeMaster: { tenantId, isActive: true, OR: match },
    },
    include: {
      tariff: { select: { tariffType: true } },
      chargeMaster: { select: { code: true, name: true } },
    },
    orderBy: { updatedAt: 'desc' },
    take: 20,
  });
  if (rows.length === 0) return null;

  // Self-pay patients are billed from the general price list when there is one.
  const row = rows.find((r: any) => r.tariff?.tariffType === 'GENERAL') || rows[0];
  return { price: Number(row.price), chargeCode: row.chargeMaster.code, name: row.chargeMaster.name };
}
