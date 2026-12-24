import { describe, it, expect } from 'vitest';
import { planBedCharges, BedStay } from '../apps/api/src/services/ipdBedService';
import { withAdmissionNumber, generateAdmissionNumber } from '../apps/api/src/services/admissionService';
import { supplyProblem, MedicationSupply } from '../apps/api/src/services/medicationSupplyService';
import { pharmacyRequestsOf } from '../apps/api/src/services/pharmacyRequestService';
import { evaluateDischargeBlockers } from '../apps/api/src/services/billingClearanceService';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 11, 1, 4);
const stay = (id: string, from: number, to: number | null, rate: number): BedStay => ({
  allocationId: id,
  startMs: T0 + from,
  endMs: to === null ? null : T0 + to,
  rate,
});
const total = (lines: Array<{ amount: number }>) => lines.reduce((s, l) => s + l.amount, 0);

describe('IPD Stage 1: bed charge rules', () => {
  it('bills one day on admission and one more after every 24 hours', () => {
    const at = (h: number) => planBedCharges([stay('a', 0, null, 1000)], T0 + h * HOUR, new Map());
    expect(at(1).map((l) => l.ref)).toEqual(['ipd-bed:a:day:1']);
    expect(at(24)).toHaveLength(1);
    expect(at(25)).toHaveLength(2);
    expect(total(at(71))).toBe(3000);
  });

  it('adds nothing when every day is already billed', () => {
    const stays = [stay('a', 0, null, 1000)];
    const first = planBedCharges(stays, T0 + 2 * DAY, new Map());
    const posted = new Map(first.map((l) => [l.ref, l.amount]));
    expect(planBedCharges(stays, T0 + 2 * DAY, posted)).toEqual([]);
  });

  it('charges a transfer day once, at the costlier bed', () => {
    // General for 5 hours, then ICU until the end of day 2, then General again
    const stays = [
      stay('gen1', 0, 5 * HOUR, 1000),
      stay('icu', 5 * HOUR, 30 * HOUR, 4000),
      stay('gen2', 30 * HOUR, null, 1000),
    ];
    const lines = planBedCharges(stays, T0 + 50 * HOUR, new Map());
    // day 1: 1000 + 3000 difference, day 2: ICU 4000, day 3: 1000
    expect(lines.map((l) => [l.allocationId, l.stayDay, l.amount])).toEqual([
      ['gen1', 1, 1000],
      ['icu', 1, 3000],
      ['icu', 2, 4000],
      ['gen2', 3, 1000],
    ]);
    expect(lines[1].isUpgrade).toBe(true);
  });

  it('gives the same total whether charges are posted daily or at the end', () => {
    const until = (h: number) => [
      stay('gen1', 0, h > 5 ? 5 * HOUR : null, 1000),
      ...(h > 5 ? [stay('icu', 5 * HOUR, h > 30 ? 30 * HOUR : null, 4000)] : []),
      ...(h > 30 ? [stay('gen2', 30 * HOUR, null, 1000)] : []),
    ];
    const posted = new Map<string, number>();
    for (const h of [1, 6, 26, 31, 50]) {
      for (const l of planBedCharges(until(h), T0 + h * HOUR, posted)) {
        expect(posted.has(l.ref)).toBe(false);
        posted.set(l.ref, l.amount);
      }
    }
    expect([...posted.values()].reduce((s, v) => s + v, 0)).toBe(9000);
  });
});

describe('IPD Stage 1: admission numbers', () => {
  const taken = { code: 'P2002', meta: { target: ['admissionNumber'] } };
  it('retries with another number when the first is taken', async () => {
    const tried: string[] = [];
    const result = await withAdmissionNumber(async (n) => {
      tried.push(n);
      if (tried.length < 3) throw taken;
      return n;
    });
    expect(tried).toHaveLength(3);
    expect(result).toBe(tried[2]);
    expect(generateAdmissionNumber()).toMatch(/^ADM-\d{8}-\d{4}$/);
  });
  it('reports a second admission on the same encounter as a duplicate', async () => {
    await expect(
      withAdmissionNumber(async () => {
        throw { code: 'P2002', meta: { target: ['encounterId'] } };
      })
    ).rejects.toMatchObject({ code: 'DUPLICATE_ADMISSION' });
  });
});

describe('IPD Stage 1: medicine supply and discharge rules', () => {
  const supply = (status: MedicationSupply['status'], dispensedQuantity = 0, coveredDoses = dispensedQuantity): MedicationSupply => ({
    status,
    dispensedQuantity,
    coveredDoses,
    requestedDoses: 3,
    prescribedQuantity: 3,
    prescriptionId: 'rx',
  });
  it('blocks a dose only when the pharmacy supply does not cover it', () => {
    expect(supplyProblem(supply('PENDING'), 0)?.code).toBe('MEDICATION_NOT_DISPENSED');
    expect(supplyProblem(supply('RETURNED'), 0)?.code).toBe('MEDICATION_NOT_DISPENSED');
    expect(supplyProblem(supply('PARTIALLY_DISPENSED', 2), 1)).toBeNull();
    expect(supplyProblem(supply('PARTIALLY_DISPENSED', 2), 2)?.code).toBe('DISPENSED_QUANTITY_USED');
    expect(supplyProblem(supply('DISPENSED', 3), 2, true)).toBeNull();
    expect(supplyProblem(supply('DISPENSED', 3), 3, true)?.code).toBe('DISPENSED_QUANTITY_USED');
    // One bottle handed over for three doses
    expect(supplyProblem(supply('DISPENSED', 1, 3), 2, true)).toBeNull();
    // Bought outside: nothing left the hospital's stock
    expect(supplyProblem(supply('DISPENSED', 0, 3), 5, true)).toBeNull();
    expect(supplyProblem(supply('NOT_LINKED'), 0)).toBeNull();
    expect(supplyProblem(supply('PHARMACY_DISABLED'), 0)).toBeNull();
  });
  it('finds the pharmacy requests of the given orders only, and none when there are no orders', () => {
    expect(pharmacyRequestsOf(['a'])).toEqual({ OR: [{ id: { startsWith: 'a' } }] });
    // Never an empty OR: Prisma may drop it and select every prescription of the hospital
    expect(pharmacyRequestsOf([])).toEqual({ id: { in: [] } });
  });
  it('lists every open item before discharge', () => {
    const summary = { finalDiagnosis: 'Fever', hospitalCourse: 'Recovered', status: 'DRAFT' };
    const codes = (p: any) => evaluateDischargeBlockers({ bills: [], ...p }).blockers.map((b) => b.code);
    expect(codes({ dischargeSummary: summary, canApproveSummary: true })).toEqual([]);
    expect(codes({ dischargeSummary: summary })).toEqual(['DISCHARGE_SUMMARY_NOT_APPROVED']);
    expect(codes({ dischargeSummary: { ...summary, status: 'COMPLETED' } })).toEqual([]);
    expect(
      codes({
        bills: [{ status: 'INVOICED', grossTotal: 100, paidAmount: 0 }],
        criticalResults: [{ resultValue: '7.1', orderItem: { testName: 'Potassium' } }],
        billingSyncError: 'Bed charges could not be added',
      })
    ).toEqual([
      'BILLING_CLEARANCE_REQUIRED',
      'BILLING_SYNC_FAILED',
      'CRITICAL_RESULTS_PENDING',
      'DISCHARGE_SUMMARY_INCOMPLETE',
    ]);
  });
});
