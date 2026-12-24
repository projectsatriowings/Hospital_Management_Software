import { chargeCaptureService } from './chargeCaptureService';
import { findTariffPrice } from './tariffPriceService';
import { AppError } from '../utils/errors';
import { roundMoney } from '../utils/money';

const DAY_MS = 86_400_000;

// ---------------------------------------------------------------------------
// Daily rate
// ---------------------------------------------------------------------------

// The beds table has no rate column, so the "Daily Rate" typed on the Add Bed form is kept here.
const bedRateKey = (bedId: string) => `bed_daily_rate_${bedId}`;

export async function saveBedDailyRate(db: any, tenantId: string, bedId: string, dailyRate: number): Promise<void> {
  const value = String(roundMoney(dailyRate));
  await db.systemSetting.upsert({
    where: { tenantId_key: { tenantId, key: bedRateKey(bedId) } },
    create: { tenantId, key: bedRateKey(bedId), value },
    update: { value },
  });
}

/** Rates saved on the beds themselves. Beds without one are left out. */
export async function getBedDailyRates(db: any, tenantId: string, bedIds: string[]): Promise<Map<string, number>> {
  const rates = new Map<string, number>();
  if (bedIds.length === 0) return rates;
  const rows = await db.systemSetting.findMany({
    where: { tenantId, key: { in: Array.from(new Set(bedIds)).map(bedRateKey) } },
    select: { key: true, value: true },
  });
  for (const row of rows) {
    const rate = Number(row.value);
    if (Number.isFinite(rate) && rate > 0) rates.set(row.key.slice(bedRateKey('').length), rate);
  }
  return rates;
}

export function bedChargeClass(bed: any): { chargeCode: string; isIcu: boolean; defaultRate: number } {
  const bedType = String(bed?.bedType || '').toUpperCase();
  const wardType = String(bed?.ward?.wardType || '').toUpperCase();
  if (bedType === 'ICU' || bedType === 'VENTILATOR' || wardType === 'ICU') {
    return { chargeCode: 'IPD-ICU-DAY', isIcu: true, defaultRate: 4500 };
  }
  if (wardType === 'PRIVATE') return { chargeCode: 'IPD-PRIVATE-BED-DAY', isIcu: false, defaultRate: 2500 };
  return { chargeCode: 'IPD-BED-DAY', isIcu: false, defaultRate: 1200 };
}

// ---------------------------------------------------------------------------
// Bed-day charges
// ---------------------------------------------------------------------------

export interface BedStay {
  allocationId: string;
  startMs: number;
  /** null while the patient is still in the bed */
  endMs: number | null;
  rate: number;
}

export interface PlannedBedCharge {
  ref: string;
  allocationId: string;
  stayDay: number;
  amount: number;
  /** True when the day already has a charge and only the difference to a costlier bed is added. */
  isUpgrade: boolean;
}

/**
 * One charge per 24-hour stay day, at the rate of the costliest bed used that day.
 * A transfer in the middle of a day therefore adds only the difference, never a second full day.
 * Posted lines are never changed: `posted` maps references already on the bill to their amounts.
 */
export function planBedCharges(stays: BedStay[], nowMs: number, posted: Map<string, number>): PlannedBedCharge[] {
  if (stays.length === 0) return [];
  const ordered = [...stays].sort((a, b) => a.startMs - b.startMs);
  const stayStart = ordered[0].startMs;
  const endOf = (s: BedStay) => Math.max(s.endMs ?? nowMs, s.startMs + 1);
  const stayEnd = Math.max(...ordered.map(endOf));
  const days = Math.max(1, Math.ceil((stayEnd - stayStart) / DAY_MS));

  const planned: PlannedBedCharge[] = [];
  for (let day = 1; day <= days; day++) {
    const dayStart = stayStart + (day - 1) * DAY_MS;
    const dayEnd = dayStart + DAY_MS;
    const used = ordered
      .filter((s) => s.startMs < dayEnd && endOf(s) > dayStart)
      .map((s) => {
        const firstDay = Math.floor((s.startMs - stayStart) / DAY_MS) + 1;
        return { stay: s, ref: `ipd-bed:${s.allocationId}:day:${day - firstDay + 1}` };
      });
    let billed = used.reduce((sum, u) => sum + (posted.get(u.ref) || 0), 0);
    for (const { stay, ref } of used) {
      if (posted.has(ref) || stay.rate <= billed) continue;
      planned.push({
        ref,
        allocationId: stay.allocationId,
        stayDay: day,
        amount: roundMoney(stay.rate - billed),
        isUpgrade: billed > 0,
      });
      billed = stay.rate;
    }
  }
  return planned;
}

export interface BillingSyncResult {
  status: 'OK' | 'FAILED';
  postedLines: number;
  message?: string;
}

/**
 * Brings the bed charges of an admission up to date. Safe to repeat: each stay day has its own reference.
 * Billing trouble never stops patient care, but it is reported to the caller and kept in the audit log.
 */
export async function syncAdmissionBedCharges(
  db: any,
  admissionId: string,
  userId: string
): Promise<BillingSyncResult> {
  let postedLines = 0;
  let tenantId: string | undefined;
  try {
    const adm = await db.admission.findFirst({
      where: { id: admissionId },
      include: { bedAllocations: { include: { bed: { include: { ward: true } } } } },
    });
    if (!adm || !adm.encounterId || !adm.bedAllocations?.length) return { status: 'OK', postedLines };
    tenantId = adm.tenantId;

    const ownRates = await getBedDailyRates(
      db,
      adm.tenantId,
      adm.bedAllocations.map((a: any) => a.bedId)
    );
    const tariffRates = new Map<string, number>();
    const allocations = new Map<string, any>();
    const stays: BedStay[] = [];
    for (const alloc of adm.bedAllocations) {
      const cls = bedChargeClass(alloc.bed);
      let rate = ownRates.get(alloc.bedId);
      if (!rate) {
        if (!tariffRates.has(cls.chargeCode)) {
          const tariff = await findTariffPrice(db, adm.tenantId, { codes: [cls.chargeCode] });
          tariffRates.set(cls.chargeCode, tariff?.price || cls.defaultRate);
        }
        rate = tariffRates.get(cls.chargeCode)!;
      }
      allocations.set(alloc.id, { alloc, cls });
      stays.push({
        allocationId: alloc.id,
        startMs: new Date(alloc.startTime).getTime(),
        endMs: alloc.endTime ? new Date(alloc.endTime).getTime() : null,
        rate,
      });
    }

    const postedItems = await db.billItem.findMany({
      where: {
        sourceModule: 'IPD',
        OR: adm.bedAllocations.map((a: any) => ({ sourceRefId: { startsWith: `ipd-bed:${a.id}:` } })),
        bill: { tenantId: adm.tenantId, status: { not: 'CANCELLED' } },
      },
      select: { sourceRefId: true, lineTotal: true },
    });
    const posted = new Map<string, number>(
      postedItems.map((i: any) => [String(i.sourceRefId), Number(i.lineTotal || 0)])
    );

    for (const line of planBedCharges(stays, Date.now(), posted)) {
      const { alloc, cls } = allocations.get(line.allocationId);
      const bedLabel = `${alloc.bed?.ward?.name || 'Ward'} / ${alloc.bed?.bedNumber || 'Bed'}`;
      const result = await chargeCaptureService.postCharge({
        tenantId: adm.tenantId,
        hospitalId: adm.hospitalId,
        branchId: adm.branchId,
        patientId: adm.patientId,
        encounterId: adm.encounterId,
        chargeCode: cls.chargeCode,
        description: `${cls.isIcu ? 'ICU Bed' : 'Inpatient Bed'} Charge — ${bedLabel} (Day ${line.stayDay}${line.isUpgrade ? ', transfer difference' : ''})`,
        quantity: 1,
        unitPrice: line.amount,
        sourceModule: 'IPD',
        sourceReferenceId: line.ref,
        createdById: userId,
      });
      if (!result.isBilled) break; // billing module is switched off for this hospital
      if (!result.deduplicated) postedLines++;
    }
    return { status: 'OK', postedLines };
  } catch (err: any) {
    return reportBillingFailure(db, {
      tenantId,
      userId,
      entity: 'Admission',
      entityId: admissionId,
      what: 'Bed charges',
      err,
      postedLines,
    });
  }
}

/** Records a charge that could not be posted, so it is visible instead of lost. */
export async function reportBillingFailure(
  db: any,
  opts: {
    tenantId?: string;
    userId: string;
    entity: string;
    entityId: string;
    what: string;
    err: any;
    postedLines?: number;
  }
): Promise<BillingSyncResult> {
  console.error(`[IPD billing] ${opts.what} could not be posted (${opts.entity} ${opts.entityId}):`, opts.err);
  if (opts.tenantId) {
    await db.auditLog
      .create({
        data: {
          tenantId: opts.tenantId,
          userId: opts.userId,
          action: 'BILLING_SYNC_FAILED',
          entity: opts.entity,
          entityId: opts.entityId,
          after: { what: opts.what, error: String(opts.err?.message || opts.err).slice(0, 500) },
        },
      })
      .catch((auditErr: any) => console.error('[IPD billing] could not record the failure:', auditErr));
  }
  return {
    status: 'FAILED',
    postedLines: opts.postedLines || 0,
    message: `${opts.what} could not be added to the bill. Please check the bill before settlement.`,
  };
}

// ---------------------------------------------------------------------------
// Occupying and vacating
// ---------------------------------------------------------------------------

/** Takes an AVAILABLE bed. Only one of two simultaneous requests can win. */
export async function claimBed(tx: any, bed: { id: string; bedNumber: string }): Promise<void> {
  const claimed = await tx.bed.updateMany({
    where: { id: bed.id, status: 'AVAILABLE' },
    data: { status: 'OCCUPIED' },
  });
  if (claimed.count === 0) {
    throw AppError.conflict(`Bed ${bed.bedNumber} is no longer available`, 'BED_CONFLICT');
  }
}

/** Ends bed allocations, sends the beds to cleaning and asks housekeeping to clean them. */
export async function vacateBeds(
  tx: any,
  opts: {
    tenantId: string;
    userId: string;
    branchId?: string | null;
    allocations: Array<{ id: string; bedId: string; bed?: any }>;
    at: Date;
  }
): Promise<void> {
  for (const alloc of opts.allocations) {
    const branchId = opts.branchId || alloc.bed?.ward?.branchId;
    if (!branchId) throw AppError.badRequest('Cannot schedule terminal cleaning without an admission branch');
    await tx.bedAllocation.update({
      where: { id: alloc.id },
      data: { status: 'RELEASED', endTime: opts.at, releasedById: opts.userId },
    });
    await tx.bed.update({ where: { id: alloc.bedId }, data: { status: 'CLEANING' } });
    await tx.housekeepingTask.create({
      data: {
        tenantId: opts.tenantId,
        branchId,
        locationRef: alloc.bedId,
        locationType: 'WARD',
        taskType: 'TERMINAL',
        priority: 'HIGH',
        status: 'REQUESTED',
        requestedTime: opts.at,
      },
    });
  }
}
