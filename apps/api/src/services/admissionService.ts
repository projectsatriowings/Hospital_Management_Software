import crypto from 'crypto';
import { AppError } from '../utils/errors';

/** An admission in any of these states blocks a second one for the same patient. */
export const OPEN_ADMISSION_STATUSES = ['REQUESTED', 'APPROVED', 'ADMITTED', 'TRANSFERRED', 'DISCHARGE_PLANNED'];
/** The patient is physically in the ward. */
export const IN_WARD_STATUSES = ['ADMITTED', 'TRANSFERRED', 'DISCHARGE_PLANNED'];

const MAX_NUMBER_ATTEMPTS = 5;

export function generateAdmissionNumber(attempt = 0): string {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  // Usual 4 digits; a longer number after a collision so a busy day cannot run out
  const rand = attempt === 0 ? crypto.randomInt(1000, 10000) : crypto.randomInt(100000, 1000000);
  return `ADM-${dateStr}-${rand}`;
}

function uniqueTarget(err: any): string {
  if (err?.code !== 'P2002') return '';
  const target = err?.meta?.target;
  return Array.isArray(target) ? target.join(',') : String(target || '');
}

/**
 * Runs an admission transaction with a fresh admission number and repeats the whole transaction
 * if that number was already taken (PostgreSQL cancels the transaction on a unique violation).
 */
export async function withAdmissionNumber<T>(
  run: (admissionNumber: string) => Promise<T>,
  nextNumber: (attempt: number) => string = generateAdmissionNumber
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run(nextNumber(attempt));
    } catch (err: any) {
      const target = uniqueTarget(err);
      if (target.includes('admissionNumber') && attempt < MAX_NUMBER_ATTEMPTS - 1) continue;
      if (target.includes('ncounterId')) {
        throw AppError.conflict('An admission is already linked to this encounter.', 'DUPLICATE_ADMISSION');
      }
      throw err;
    }
  }
}

/** Second requests for the same key wait until the first transaction ends. */
export async function lockForTransaction(tx: any, key: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
}

/** Moving, cancelling and discharging one admission take turns, so a bed is never left behind. */
export async function lockAdmissionBeds(tx: any, tenantId: string, admissionId: string): Promise<void> {
  await lockForTransaction(tx, `${tenantId}:admission-bed:${admissionId}`);
}

/** Call inside the admission transaction: stops two admissions being created at the same moment. */
export async function assertNoOpenAdmission(tx: any, tenantId: string, patientId: string): Promise<void> {
  await lockForTransaction(tx, `${tenantId}:admission:${patientId}`);
  const open = await tx.admission.findFirst({
    where: { tenantId, patientId, status: { in: OPEN_ADMISSION_STATUSES } },
    select: { admissionNumber: true },
  });
  if (open) {
    throw AppError.conflict(
      `Patient already has an active inpatient admission (${open.admissionNumber}).`,
      'DUPLICATE_ADMISSION'
    );
  }
}

/**
 * Frees a source encounter that is still held by a cancelled admission (the column is unique),
 * so the patient can be admitted again from the same visit. The old link stays in the audit log.
 */
export async function claimSourceEncounter(
  tx: any,
  opts: { tenantId: string; userId: string; sourceEncounterId: string }
): Promise<void> {
  const linked = await tx.admission.findFirst({
    where: { tenantId: opts.tenantId, sourceEncounterId: opts.sourceEncounterId },
    select: { id: true, admissionNumber: true, status: true },
  });
  if (!linked) return;
  if (linked.status !== 'CANCELLED') {
    throw AppError.conflict(
      `An admission (${linked.admissionNumber}) is already linked to this encounter.`,
      'DUPLICATE_ADMISSION'
    );
  }
  await tx.admission.updateMany({ where: { id: linked.id }, data: { sourceEncounterId: null } });
  await tx.auditLog.create({
    data: {
      tenantId: opts.tenantId,
      userId: opts.userId,
      action: 'CANCELLED_ADMISSION_SOURCE_RELEASED',
      entity: 'Admission',
      entityId: linked.id,
      before: { sourceEncounterId: opts.sourceEncounterId },
      after: { sourceEncounterId: null },
    },
  });
}

interface EncounterQuery {
  tenantId: string;
  patientId: string;
  requestedEncounterId?: string | null;
}

/** The encounter of the patient's current ward stay, or null when the patient is not in the ward. */
export async function findInpatientEncounter(db: any, opts: EncounterQuery): Promise<string | null> {
  const { tenantId, patientId, requestedEncounterId } = opts;
  const inWard = await db.admission.findMany({
    where: { tenantId, patientId, status: { in: IN_WARD_STATUSES } },
    select: { encounterId: true, admissionNumber: true },
  });
  if (inWard.length === 1) return inWard[0].encounterId;
  if (inWard.length > 1) {
    if (requestedEncounterId && inWard.some((a: any) => a.encounterId === requestedEncounterId)) {
      return requestedEncounterId;
    }
    throw AppError.conflict(
      `Patient has more than one active admission (${inWard.map((a: any) => a.admissionNumber).join(', ')}). Place this order from the correct admission chart.`,
      'AMBIGUOUS_ACTIVE_ADMISSION'
    );
  }
  return null;
}

/**
 * Chooses the encounter an order must be filed and billed under.
 * A patient who is in the ward is always billed on the inpatient encounter, whatever the screen sent.
 * Returns null when there is nothing to attach to and the caller may open a new visit.
 */
export async function resolveOrderEncounter(db: any, opts: EncounterQuery): Promise<string | null> {
  const { tenantId, patientId, requestedEncounterId } = opts;
  const inpatientEncounterId = await findInpatientEncounter(db, opts);
  if (inpatientEncounterId) return inpatientEncounterId;

  const closedAdmission = { admission: { is: { status: { in: ['DISCHARGED', 'CANCELLED'] } } } };
  if (requestedEncounterId) {
    const closed = await db.encounter.findFirst({
      where: { id: requestedEncounterId, tenantId, type: 'IPD', ...closedAdmission },
      select: { id: true },
    });
    if (closed) {
      throw AppError.conflict(
        'This inpatient stay is closed. Open a new visit to place more orders.',
        'ADMISSION_CLOSED'
      );
    }
    return requestedEncounterId;
  }
  const latest = await db.encounter.findFirst({
    where: { tenantId, patientId, status: { not: 'CANCELLED' }, NOT: { type: 'IPD', ...closedAdmission } },
    orderBy: { createdAt: 'desc' },
    select: { id: true },
  });
  return latest?.id || null;
}
