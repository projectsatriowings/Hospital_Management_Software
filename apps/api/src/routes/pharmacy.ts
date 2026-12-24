import { Router } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { authenticateToken, requireModule, requirePermission, requireAnyPermission } from '../middleware/auth';
import { AppError } from '../utils/errors';
import { chargeCaptureService } from '../services/chargeCaptureService';
import { roundMoney } from '../utils/money';
import { tryAutoPostJournal, invalidateReconcileCache } from '../services/glPostingService';
import { formatDateIN } from '../utils/hospitalTime';
import { findAllergyConflicts } from '@enterprise-hms/types';
import { invalidateAnalyticsCache } from '../services/analyticsService';
import { invalidateTenantCache } from '../utils/tenantCache';
import { keepNetDispensedItems } from '../services/dispensedQuantityService';
import { findInpatientEncounter, lockForTransaction } from '../services/admissionService';

const router = Router();

// Authentication and Module Enforcement
router.use(authenticateToken);
router.use(requireModule('pharmacy'));

// Zod Schemas
const DispenseItemSchema = z.object({
  productId: z.string().min(1, 'Product ID is required'),
  batchId: z.string().nullish(),
  quantity: z.coerce.number().int().positive('Quantity must be greater than zero'),
  unitPrice: z.coerce.number().min(0).nullish(),
  instructions: z.string().nullish(),
});

const DispenseSchema = z.object({
  prescriptionId: z.string().nullish(),
  patientId: z.string().nullish(),
  locationId: z.string().min(1, 'Pharmacy location ID is required'),
  items: z.array(DispenseItemSchema).min(1, 'At least one item must be dispensed'),
  isNarcotic: z.boolean().default(false),
  doctorLicense: z.string().nullish(),
  overrideAllergyRationale: z.string().trim().optional(),
  notes: z.string().nullish(),
});

const WalkInPosSchema = z.object({
  customerName: z.string().default('Walk-in Customer'),
  customerPhone: z.string().nullish(),
  patientId: z.string().nullish(),
  locationId: z.string().min(1, 'Location ID is required'),
  items: z.array(DispenseItemSchema).min(1, 'At least one item must be dispensed'),
  paymentMethod: z.enum(['CASH', 'CARD', 'UPI']).default('CASH'),
  discountAmount: z.number().min(0).optional(),
  discountPercent: z.number().min(0).max(100).optional(),
});

const ReturnMedicationSchema = z.object({
  dispensingId: z.string().min(1),
  items: z.array(
    z.object({
      productId: z.string().min(1),
      batchId: z.string().min(1),
      quantity: z.number().int().positive(),
      reason: z.string().min(1),
    })
  ).min(1, 'At least one returned item is required'),
});

// Helper to normalize medicine name (strip strength/form tokens) and prevent unsafe substitution
function normalizeMedCore(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/\b\d+(\.\d+)?\s*(mg|mcg|g|gm|ml|iu|%|tab|tabs|tablet|tablets|cap|caps|capsule|capsules|syp|syrup|inj|drops)\b/gi, ' ')
    .replace(/\b(tab|tablet|tablets|cap|capsule|capsules|syrup|inj|injection|drops|ointment|cream|gel)\b/gi, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function extractStrengthToken(raw: string): string | null {
  const m = String(raw || '').toLowerCase().match(/\b(\d+(?:\.\d+)?)\s*(mg|mcg|g|gm|ml|iu|%)\b/i);
  if (!m) return null;
  const unit = m[2].toLowerCase() === 'gm' ? 'g' : m[2].toLowerCase();
  return `${parseFloat(m[1])}${unit}`;
}

/** Name plus strength of a prescribed line. A liquid dose ("5 ml") is how much to take, not the strength. */
export function prescribedNameWithStrength(item: {
  medicationName?: string | null;
  strength?: string | null;
  dosage?: string | null;
}): string {
  const dose = String(item.dosage || '');
  const strength = item.strength || (/\d\s*ml\b/i.test(dose) && !/\d\s*(mg|mcg|g|iu)\b/i.test(dose) ? '' : dose);
  return `${item.medicationName || ''} ${strength}`.trim();
}

export function doesMedicineMatchProduct(
  prescribedName: string,
  productName: string,
  genericName?: string | null,
  productStrength?: string | null
): boolean {
  const medStrength = extractStrengthToken(prescribedName);
  const prodStrength = extractStrengthToken(productName) || extractStrengthToken(productStrength || '');
  if (medStrength && (!prodStrength || medStrength !== prodStrength)) {
    return false;
  }
  const medCore = normalizeMedCore(prescribedName);
  const prodCore = normalizeMedCore(productName);
  const genCore = normalizeMedCore(genericName || '');
  if (!medCore || (!prodCore && !genCore)) return false;

  const medTokens = medCore.split(/\s+/).filter((t) => t.length >= 3);
  const checkCandidate = (cand: string) => {
    if (!cand) return false;
    if (cand === medCore) return true;
    if (cand.length >= 4 && medCore.length >= 4 && (cand.includes(medCore) || medCore.includes(cand))) {
      return true;
    }
    const candTokens = cand.split(/\s+/).filter((t) => t.length >= 4);
    return medTokens.some((mt) => mt.length >= 4 && candTokens.includes(mt));
  };

  return checkCandidate(prodCore) || checkCandidate(genCore);
}

// GET /api/v1/pharmacy/queue (Prescription Queue)
router.get('/queue', requireAnyPermission(['pharmacy.dispense', 'pharmacy.read']), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;

    const prescriptions = await req.prismaTenant.prescription.findMany({
      where: {
        tenantId,
        status: { in: ['ACTIVE', 'PENDING', 'PRESCRIBED', 'PARTIALLY_DISPENSED'] },
      },
      include: {
        patient: {
          select: {
            id: true,
            mrn: true,
            firstName: true,
            lastName: true,
            gender: true,
            dateOfBirth: true,
            allergies: { where: { status: 'ACTIVE' }, select: { allergen: true } },
            alerts: { where: { isActive: true }, select: { description: true, severity: true } },
          },
        },
        doctor: {
          include: {
            user: { select: { firstName: true, lastName: true } },
          },
        },
        items: true,
        dispensings: {
          where: { status: { not: 'CANCELLED' } },
          include: {
            items: {
              select: {
                productId: true,
                quantity: true,
                product: { select: { name: true } },
              },
            },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });
    await keepNetDispensedItems(req.prismaTenant, tenantId, prescriptions);

    res.json({
      success: true,
      data: prescriptions.map((rx: any) => {
        const dispensedByName = new Map<string, number>();
        let totalDispensedForRx = 0;
        for (const disp of rx.dispensings || []) {
          for (const di of disp.items || []) {
            const pName = String(di.product?.name || '').toLowerCase();
            if (pName) dispensedByName.set(pName, (dispensedByName.get(pName) || 0) + (di.quantity || 0));
            totalDispensedForRx += di.quantity || 0;
          }
        }
        const itemsWithProgress = (rx.items || []).map((item: any) => {
          const medLower = String(item.medicationName || '').toLowerCase();
          let dispensedQty = 0;
          for (const [pName, qty] of dispensedByName.entries()) {
            if (pName === medLower || medLower.includes(pName) || pName.includes(medLower)) {
              dispensedQty += qty;
            }
          }
          const prescribedQty = item.quantity || 0;
          const remainingQty = prescribedQty > 0 ? Math.max(0, prescribedQty - dispensedQty) : null;
          return {
            ...item,
            dispensedQuantity: dispensedQty,
            remainingQuantity: remainingQty,
          };
        });
        return {
          id: rx.id,
          prescriptionNumber: rx.prescriptionNumber || rx.id.slice(0, 8).toUpperCase(),
          encounterId: rx.encounterId,
          patient: rx.patient,
          prescriber: rx.doctor?.user ? `Dr. ${rx.doctor.user.firstName} ${rx.doctor.user.lastName}` : 'Physician',
          createdAt: rx.createdAt,
          status: rx.status,
          itemCount: rx.items.length,
          totalDispensedCount: totalDispensedForRx,
          items: itemsWithProgress,
        };
      }),
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/pharmacy/prescriptions/:id (Prescription Detail & FEFO Batch Options)
router.get('/prescriptions/:id', requireAnyPermission(['pharmacy.dispense', 'pharmacy.read']), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const rx = await req.prismaTenant.prescription.findFirst({
      where: { tenantId, id: req.params.id },
      include: {
        patient: {
          include: {
            allergies: { where: { status: 'ACTIVE' } },
            alerts: { where: { isActive: true } },
          },
        },
        doctor: { include: { user: true } },
        items: true,
        dispensings: {
          where: { status: { not: 'CANCELLED' } },
          include: {
            items: {
              select: {
                productId: true,
                quantity: true,
                product: { select: { name: true } },
              },
            },
          },
        },
      },
    });

    if (!rx) {
      throw AppError.notFound('Prescription not found');
    }
    await keepNetDispensedItems(req.prismaTenant, tenantId, [rx]);

    const now = new Date();
    // Single upfront catalog+FEFO load avoids slow N+1 product queries on multi-line prescriptions
    const catalogProducts = await req.prismaTenant.product.findMany({
      where: { tenantId, isActive: true },
      include: {
        generic: { select: { name: true } },
        batches: {
          where: {
            availableQty: { gt: 0 },
            expiryDate: { gt: now },
            status: 'ACTIVE',
          },
          orderBy: { expiryDate: 'asc' },
        },
      },
      take: 1000,
    });

    const findMatchingProduct = (medWithStrength: string, medName: string, baseMedName: string) => {
      // The doctor picked this very product from the pharmacy list
      const exact = catalogProducts.find((p: any) => p.name.toLowerCase() === medName.toLowerCase());
      if (exact && doesMedicineMatchProduct(medWithStrength, exact.name, exact.generic?.name, exact.strength)) {
        return exact;
      }
      const strictHits = catalogProducts.filter((p: any) =>
        doesMedicineMatchProduct(medWithStrength, p.name, p.generic?.name, p.strength)
      );
      if (strictHits.length > 0) {
        return strictHits[0];
      }
      if (extractStrengthToken(medWithStrength)) {
        // Prescribed strength was specified; never silently fall back to a different strength SKU
        return null;
      }
      const searchTerms = Array.from(new Set([medName, baseMedName].filter((t) => t.length >= 2))).map((t) =>
        t.toLowerCase()
      );
      for (const term of searchTerms) {
        const hit = catalogProducts.find((p: any) => {
          const pName = String(p.name || '').toLowerCase();
          const pCode = String(p.code || '').toLowerCase();
          const gName = String(p.generic?.name || '').toLowerCase();
          return pName.includes(term) || pCode === term || (gName && gName.includes(term));
        });
        if (hit) return hit;
      }
      return null;
    };

    const itemsWithBatches = rx.items.map((item: any) => {
      const medName = String(item.medicationName || item.drugName || '').trim();
      const medWithStrength = prescribedNameWithStrength({ ...item, medicationName: medName });
      const baseMedName = medName
        .replace(/\b\d+(\.\d+)?\s*(mg|mcg|g|gm|ml|iu|%|tab|tabs|tablet|tablets|cap|caps|capsule|capsules)\b/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
      const product = findMatchingProduct(medWithStrength, medName, baseMedName);

        const medLower = medName.toLowerCase();
        let dispensedQuantity = 0;
        for (const disp of (rx as any).dispensings || []) {
          for (const di of disp.items || []) {
            const pName = String(di.product?.name || '').toLowerCase();
            if (
              (product && di.productId === product.id) ||
              (pName && (pName === medLower || medLower.includes(pName) || pName.includes(medLower)))
            ) {
              dispensedQuantity += di.quantity || 0;
            }
          }
        }
        const prescribedQty = item.quantity || 0;
        const remainingQuantity = prescribedQty > 0 ? Math.max(0, prescribedQty - dispensedQuantity) : null;

        return {
          ...item,
          drugName: medName,
          medicationName: medName,
          strength: item.strength || item.dosage || null,
          route: item.route || 'ORAL',
          productId: product?.id || null,
          productName: product?.name || null,
          dispensedQuantity,
          remainingQuantity,
          availableStock: product?.batches.reduce((sum: number, b: any) => sum + b.availableQty, 0) || 0,
          fefoBatches: product?.batches || [],
          recommendedBatch: product?.batches[0] || null,
        };
      });

    res.json({
      success: true,
      data: {
        ...rx,
        items: itemsWithBatches,
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/pharmacy/prescriptions/:id/complete (Mark prescription completed when items are bought outside / skipped)
router.post('/prescriptions/:id/complete', requirePermission('pharmacy.dispense'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { id } = req.params;
    const updated = await req.prismaTenant.$transaction(async (tx: any) => {
      await lockForTransaction(tx, `${tenantId}:dispense:${id}`);
      const rx = await tx.prescription.findFirst({ where: { id, tenantId } });
      if (!rx) throw AppError.notFound('Prescription not found');
      if (rx.status === 'CANCELLED') {
        throw AppError.conflict('This prescription was cancelled and cannot be completed.', 'PRESCRIPTION_CANCELLED');
      }
      if (rx.status === 'DISPENSED') return rx;
      await tx.auditLog.create({
        data: {
          tenantId,
          userId: req.user!.userId,
          action: 'PRESCRIPTION_CLOSED_WITHOUT_DISPENSING',
          entity: 'Prescription',
          entityId: rx.id,
          before: { status: rx.status },
          after: { status: 'DISPENSED' },
        },
      });
      return tx.prescription.update({ where: { id: rx.id }, data: { status: 'DISPENSED' } });
    });
    res.json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/pharmacy/dispense (Transactional FEFO Batch Picking, Concurrency Safe & Charge Capture)
router.post('/dispense', requirePermission('pharmacy.dispense'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const idempotencyKey = (req.headers['idempotency-key'] as string | undefined)?.trim();

    const body = DispenseSchema.parse(req.body);
    const now = new Date();

    const outcome = await req.prismaTenant.$transaction(async (tx: any) => {
      // The same click sent twice, or two pharmacists on one prescription, take turns: the second
      // one reads what the first one dispensed
      if (idempotencyKey) await lockForTransaction(tx, `${tenantId}:dispense-key:${idempotencyKey}`);
      if (body.prescriptionId) await lockForTransaction(tx, `${tenantId}:dispense:${body.prescriptionId}`);

      // Idempotency replay check
      if (idempotencyKey) {
        const existingLog = await tx.auditLog.findFirst({
          where: {
            tenantId,
            action: 'DISPENSE_IDEMPOTENCY',
            entity: 'PharmacyDispensing',
            entityId: idempotencyKey,
          },
        });
        if (existingLog && (existingLog.after as any)?.dispensingId) {
          const existingDisp = await tx.pharmacyDispensing.findFirst({
            where: { id: (existingLog.after as any).dispensingId, tenantId },
            include: { items: true },
          });
          if (existingDisp) {
            return {
              dispensing: existingDisp,
              patientId: existingDisp.patientId,
              totalAmount: existingDisp.totalAmount,
              items: existingDisp.items,
              charge: (existingLog.after as any).charge || null,
              onInpatientBill: Boolean((existingLog.after as any).onInpatientBill),
              idempotentReplay: true,
            };
          }
        }
      }

      const location = await tx.inventoryLocation.findFirst({
        where: { tenantId, id: body.locationId, isActive: true },
      });
      if (!location) {
        throw AppError.notFound('Pharmacy dispensing location not found in your organization');
      }

      // The prescription also tells whose allergies to check
      const allergyPatientId =
        body.patientId ||
        (body.prescriptionId
          ? (
              await tx.prescription.findFirst({
                where: { id: body.prescriptionId, tenantId },
                select: { patientId: true },
              })
            )?.patientId
          : undefined);
      if (allergyPatientId) {
        const [patientAllergies, dispensedProducts] = await Promise.all([
          tx.patientAllergy.findMany({
            where: { patientId: allergyPatientId, status: 'ACTIVE' },
            select: { allergen: true, severity: true, reaction: true, status: true },
          }),
          tx.product.findMany({
            where: { tenantId, id: { in: body.items.map((i) => i.productId) } },
            select: { id: true, name: true, generic: { select: { name: true } } },
          }),
        ]);
        const medNames = dispensedProducts.flatMap((p: any) =>
          [p.name, p.generic?.name].filter(Boolean)
        );
        const conflicts = findAllergyConflicts(medNames, patientAllergies);
        if (conflicts.length > 0) {
          const rationale = (body.overrideAllergyRationale || '').trim();
          if (rationale.length < 5) {
            throw AppError.badRequest(
              `${conflicts[0].warning} Provide overrideAllergyRationale (min 5 characters) to dispense.`,
              'DRUG_ALLERGY_CONFLICT'
            );
          }
          await tx.auditLog.create({
            data: {
              tenantId,
              userId,
              action: 'PHARMACY_ALLERGY_OVERRIDE',
              entity: 'Patient',
              entityId: allergyPatientId,
              after: {
                prescriptionId: body.prescriptionId || null,
                conflicts,
                overrideRationale: rationale,
              },
            },
          });
        }
      }

      const hospitalId = req.hospitalId || (req.user as any)?.hospitalId || location.hospitalId;
      const branchId = req.branchId || (req.user as any)?.branchId || location.branchId;

      let patientId = body.patientId;
      let rxEncounterId: string | undefined;
      let rxRecord: any = null;
      const priorDispensedByProductId = new Map<string, number>();
      const priorDispensedByMedItemId = new Map<string, number>();

      if (body.prescriptionId) {
        rxRecord = await tx.prescription.findFirst({
          where: { id: body.prescriptionId, tenantId },
          include: {
            items: true,
            dispensings: {
              where: { status: { not: 'CANCELLED' } },
              include: {
                items: {
                  select: {
                    productId: true,
                    quantity: true,
                    product: { select: { name: true, strength: true, generic: { select: { name: true } } } },
                  },
                },
              },
            },
          },
        });
        if (!rxRecord) {
          throw AppError.notFound('Prescription not found');
        }
        if (rxRecord.status === 'DISPENSED' || rxRecord.status === 'CANCELLED') {
          throw AppError.conflict(
            `Prescription is already in status "${rxRecord.status}" and cannot be dispensed again`,
            'PRESCRIPTION_ALREADY_DISPENSED'
          );
        }
        if (patientId && rxRecord.patientId !== patientId) {
          throw AppError.badRequest('Prescription does not belong to the specified patient');
        }
        patientId = rxRecord.patientId;
        rxEncounterId = rxRecord.encounterId;
        await keepNetDispensedItems(tx, tenantId, [rxRecord]);

        for (const disp of rxRecord.dispensings || []) {
          for (const di of disp.items || []) {
            if (di.productId) {
              priorDispensedByProductId.set(
                di.productId,
                (priorDispensedByProductId.get(di.productId) || 0) + (di.quantity || 0)
              );
            }
            const pName = di.product?.name || '';
            const gName = di.product?.generic?.name || null;
            const matchedItem = (rxRecord.items || []).find((ri: any) =>
              doesMedicineMatchProduct(
                prescribedNameWithStrength(ri),
                pName,
                gName,
                di.product?.strength
              )
            );
            if (matchedItem) {
              priorDispensedByMedItemId.set(
                matchedItem.id,
                (priorDispensedByMedItemId.get(matchedItem.id) || 0) + (di.quantity || 0)
              );
            }
          }
        }
      }

      if (!patientId) {
        throw AppError.badRequest('Patient ID is required or must be linked via prescriptionId');
      }

      const patient = await tx.patient.findFirst({
        where: { tenantId, id: patientId },
      });
      if (!patient) throw AppError.notFound('Patient not found');

      // A patient in the ward pays on the inpatient bill, also for a medicine prescribed in OPD earlier
      const wardEncounterId = await findInpatientEncounter(tx, {
        tenantId,
        patientId,
        requestedEncounterId: rxEncounterId,
      });

      let totalAmount = 0;
      const dispensedItemDetails: Array<{
        productId: string;
        productName: string;
        productCode: string;
        batchId: string;
        batchNumber: string;
        quantity: number;
        unitPrice: number;
        totalPrice: number;
      }> = [];

      for (const item of body.items) {
        const product = await tx.product.findFirst({
          where: { tenantId, id: item.productId },
          include: { generic: { select: { name: true } } },
        });
        if (!product) throw AppError.notFound(`Product with ID ${item.productId} not found`);

        let matchedRxStrength = '';
        if (rxRecord) {
          const matchedRxItem = (rxRecord.items || []).find((ri: any) =>
            doesMedicineMatchProduct(
              prescribedNameWithStrength(ri),
              product.name,
              product.generic?.name,
              product.strength
            )
          );
          if (!matchedRxItem) {
            throw AppError.badRequest(
              `Unsafe substitution blocked: "${product.name}" does not match any prescribed medicine in this Rx. Obtain doctor approval before substituting.`,
              'PRESCRIPTION_PRODUCT_MISMATCH'
            );
          }
          matchedRxStrength = String(matchedRxItem.strength || '').trim();
          const prescribedQty = Number(matchedRxItem.quantity || 0);
          const alreadyDispensed = Math.max(
            priorDispensedByMedItemId.get(matchedRxItem.id) || 0,
            priorDispensedByProductId.get(product.id) || 0
          );
          if (prescribedQty > 0 && alreadyDispensed + item.quantity > prescribedQty) {
            throw AppError.conflict(
              `Cannot dispense ${item.quantity} unit(s) of "${matchedRxItem.medicationName}": prescribed ${prescribedQty}, already dispensed ${alreadyDispensed}, remaining ${Math.max(0, prescribedQty - alreadyDispensed)}.`,
              'OVER_DISPENSE_BLOCKED'
            );
          }
          priorDispensedByMedItemId.set(matchedRxItem.id, alreadyDispensed + item.quantity);
          priorDispensedByProductId.set(product.id, (priorDispensedByProductId.get(product.id) || 0) + item.quantity);
        }

        const allocations: Array<{ batch: any; allocQty: number }> = [];
        if (item.batchId) {
          const targetBatch = await tx.inventoryBatch.findFirst({
            where: { tenantId, id: item.batchId, locationId: body.locationId, productId: item.productId },
          });
          if (!targetBatch) {
            throw AppError.badRequest(
              `Selected batch was not found for "${product.name}" in this pharmacy location`
            );
          }
          if (targetBatch.status !== 'ACTIVE') {
            throw AppError.badRequest(`Batch ${targetBatch.batchNumber} is ${targetBatch.status}`);
          }
          if (new Date(targetBatch.expiryDate).getTime() <= now.getTime()) {
            throw AppError.badRequest(
              `Batch ${targetBatch.batchNumber} expired on ${formatDateIN(targetBatch.expiryDate)}`
            );
          }
          if (targetBatch.availableQty < item.quantity) {
            throw AppError.badRequest(
              `Batch ${targetBatch.batchNumber} has only ${targetBatch.availableQty} units available; requested ${item.quantity}`
            );
          }
          allocations.push({ batch: targetBatch, allocQty: item.quantity });
        } else {
          // FEFO allocation across one or more unexpired ACTIVE batches in the selected location
          const fefoBatches = await tx.inventoryBatch.findMany({
            where: {
              tenantId,
              productId: item.productId,
              locationId: body.locationId,
              availableQty: { gt: 0 },
              expiryDate: { gt: now },
              status: 'ACTIVE',
            },
            orderBy: { expiryDate: 'asc' },
          });
          const totalAvailable = fefoBatches.reduce((sum: number, b: any) => sum + (b.availableQty || 0), 0);
          if (totalAvailable < item.quantity) {
            throw AppError.badRequest(
              `Insufficient unexpired stock for "${product.name}" in location. Available: ${totalAvailable}, Required: ${item.quantity}`
            );
          }
          let remaining = item.quantity;
          for (const candidateBatch of fefoBatches) {
            if (remaining <= 0) break;
            const allocQty = Math.min(remaining, candidateBatch.availableQty);
            if (allocQty > 0) {
              allocations.push({ batch: candidateBatch, allocQty });
              remaining -= allocQty;
            }
          }
        }

        for (const { batch: targetBatch, allocQty } of allocations) {
          // Atomic conditional decrement to prevent negative stock under concurrency
          const decremented = await tx.inventoryBatch.updateMany({
            where: {
              id: targetBatch.id,
              tenantId,
              availableQty: { gte: allocQty },
            },
            data: { availableQty: { decrement: allocQty } },
          });
          if (decremented.count === 0) {
            throw AppError.conflict(
              `Concurrent stock depletion on batch ${targetBatch.batchNumber}; please retry`,
              'CONCURRENT_STOCK_CONFLICT'
            );
          }

          const unitPrice = roundMoney(item.unitPrice ?? targetBatch.sellingRate ?? 0);
          const lineTotal = roundMoney(allocQty * unitPrice);
          totalAmount = roundMoney(totalAmount + lineTotal);

          const displayProductName =
            matchedRxStrength && !product.name.toLowerCase().includes(matchedRxStrength.toLowerCase())
              ? `${product.name} (${matchedRxStrength})`
              : product.name;

          dispensedItemDetails.push({
            productId: product.id,
            productName: displayProductName,
            productCode: product.code || 'MED',
            batchId: targetBatch.id,
            batchNumber: targetBatch.batchNumber,
            quantity: allocQty,
            unitPrice,
            totalPrice: lineTotal,
          });
        }
      }

      const dispensing = await tx.pharmacyDispensing.create({
        data: {
          tenantId,
          locationId: body.locationId,
          prescriptionId: body.prescriptionId || null,
          patientId,
          dispensedById: userId,
          status: 'COMPLETED',
          totalAmount,
          items: {
            create: dispensedItemDetails.map((d) => ({
              productId: d.productId,
              batchId: d.batchId,
              quantity: d.quantity,
              unitPrice: d.unitPrice,
              totalPrice: d.totalPrice,
            })),
          },
        },
        include: { items: true },
      });

      // Write ledger entries with dispensing referenceId
      for (const d of dispensedItemDetails) {
        await tx.inventoryLedger.create({
          data: {
            tenantId,
            productId: d.productId,
            batchId: d.batchId,
            locationId: body.locationId,
            transactionType: 'DISPENSE',
            quantity: -d.quantity,
            referenceId: dispensing.id,
            userId,
            notes: body.prescriptionId ? `Dispensed for Rx ${body.prescriptionId}` : 'OTC Dispense',
          },
        });
      }

      let nextPrescriptionStatus: string | undefined;
      if (body.prescriptionId) {
        const rxWithDispensings = await tx.prescription.findFirst({
          where: { id: body.prescriptionId, tenantId },
          include: {
            items: true,
            dispensings: {
              where: { status: { not: 'CANCELLED' } },
              include: { items: true },
            },
          },
        });
        if (rxWithDispensings) await keepNetDispensedItems(tx, tenantId, [rxWithDispensings]);
        const rxItems = rxWithDispensings?.items || [];
        const totalPrescribedQty = rxItems.reduce(
          (sum: number, it: any) => sum + (it.quantity && it.quantity > 0 ? it.quantity : 1),
          0
        );
        const dispensedByProduct = new Map<string, number>();
        let totalDispensedQty = 0;
        for (const d of rxWithDispensings?.dispensings || []) {
          for (const di of d.items || []) {
            const q = Number(di.quantity || 0);
            totalDispensedQty += q;
            if (di.productId) {
              dispensedByProduct.set(di.productId, (dispensedByProduct.get(di.productId) || 0) + q);
            }
          }
        }
        const missingLinkedItem = rxItems.some(
          (it: any) =>
            it.productId &&
            (dispensedByProduct.get(it.productId) || 0) < (it.quantity && it.quantity > 0 ? it.quantity : 1)
        );
        const distinctRequired =
          rxItems.length <= 1
            ? rxItems.length
            : new Set(rxItems.map((it: any) => it.productId || it.id)).size;
        nextPrescriptionStatus =
          missingLinkedItem ||
          dispensedByProduct.size < distinctRequired ||
          totalDispensedQty < totalPrescribedQty
            ? 'PARTIALLY_DISPENSED'
            : 'DISPENSED';

        await tx.prescription.update({
          where: { id: body.prescriptionId },
          data: { status: nextPrescriptionStatus },
        });
      }

      // Resolve configured GST % from hospital/system settings (same rule as POS)
      const gstSetting =
        (await tx.hospitalSetting.findFirst({
          where: { hospitalId, key: 'billing.gstPercent' },
          select: { value: true },
        })) ||
        (await tx.systemSetting.findFirst({
          where: { tenantId, key: 'billing.gstPercent' },
          select: { value: true },
        }));
      const gstPercent = Math.max(0, Math.min(100, Number(gstSetting?.value || 0) || 0));

      let totalTaxAmount = 0;
      let chargeResult: any = null;
      for (let idx = 0; idx < dispensedItemDetails.length; idx++) {
        const d = dispensedItemDetails[idx];
        const dispItem = dispensing.items[idx];
        const lineTax = gstPercent > 0 ? roundMoney((d.totalPrice * gstPercent) / 100) : 0;
        totalTaxAmount = roundMoney(totalTaxAmount + lineTax);
        chargeResult = await chargeCaptureService.postCharge(
          {
            tenantId,
            hospitalId,
            branchId,
            patientId,
            encounterId: wardEncounterId || rxEncounterId,
            chargeCode: `PHARM-${d.productCode}`,
            description: `${d.productName} (Batch: ${d.batchNumber})`,
            quantity: d.quantity,
            unitPrice: d.unitPrice,
            taxAmount: lineTax,
            sourceModule: 'PHARMACY',
            sourceReferenceId: dispItem?.id || `${dispensing.id}:${d.productId}:${d.batchId}`,
            createdById: userId,
          },
          tx
        );
      }
      if (totalTaxAmount > 0) {
        await tx.pharmacyDispensing.update({
          where: { id: dispensing.id },
          data: { totalAmount: roundMoney(totalAmount + totalTaxAmount) },
        });
      }

      if (idempotencyKey) {
        await tx.auditLog.create({
          data: {
            tenantId,
            userId,
            action: 'DISPENSE_IDEMPOTENCY',
            entity: 'PharmacyDispensing',
            entityId: idempotencyKey,
            after: { dispensingId: dispensing.id, charge: chargeResult, onInpatientBill: Boolean(wardEncounterId) },
          },
        });
      }

      return {
        dispensing,
        prescriptionStatus: nextPrescriptionStatus || 'DISPENSED',
        patientId,
        subtotal: totalAmount,
        taxAmount: totalTaxAmount,
        totalAmount: roundMoney(totalAmount + totalTaxAmount),
        items: dispensedItemDetails,
        charge: chargeResult,
        onInpatientBill: Boolean(wardEncounterId),
        idempotentReplay: false,
      };
    }, { maxWait: 10_000, timeout: 30_000 });

    if (!outcome.idempotentReplay) {
      invalidateAnalyticsCache(tenantId);
      invalidateReconcileCache(tenantId);
      void invalidateTenantCache(tenantId, 'dashboard:sidebar-badges');
    }

    res.status(outcome.idempotentReplay ? 200 : 201).json({
      success: true,
      message: outcome.idempotentReplay
        ? 'Medications already dispensed (idempotent replay)'
        : 'Medications dispensed successfully',
      data: {
        dispensingId: outcome.dispensing.id,
        patientId: outcome.patientId,
        subtotal: outcome.subtotal,
        taxAmount: outcome.taxAmount,
        totalAmount: outcome.totalAmount,
        status: outcome.dispensing.status,
        prescriptionStatus: outcome.prescriptionStatus,
        billId: outcome.charge?.billId || null,
        items: outcome.items,
        charge: outcome.charge,
        receiptMode: outcome.charge?.receiptMode || 'INVOICE',
        isBilled: Boolean(outcome.charge?.isBilled),
        onInpatientBill: Boolean(outcome.onInpatientBill),
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/pharmacy/pos (Walk-in OTC Sale)
router.post('/pos', requirePermission('pharmacy.pos'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const hospitalId = req.hospitalId || (req.user as any)?.hospitalId;
    const branchId = req.branchId || (req.user as any)?.branchId;

    if (!hospitalId || !branchId) {
      throw AppError.badRequest('Context error: hospitalId and branchId are required for POS sales.');
    }

    const body = WalkInPosSchema.parse(req.body);
    const rawIdemKey = req.headers['idempotency-key'];
    const idempotencyKey = typeof rawIdemKey === 'string' && rawIdemKey.trim() ? rawIdemKey.trim() : null;

    if (idempotencyKey) {
      const prior = await req.prismaTenant.auditLog.findFirst({
        where: { tenantId, action: 'POS_IDEMPOTENCY', entityId: idempotencyKey },
        orderBy: { createdAt: 'desc' },
      });
      const cached = prior?.after as any;
      if (cached?.dispensingId) {
        return res.status(200).json({
          success: true,
          message: 'Walk-in POS sale already recorded (idempotent replay)',
          data: { ...cached, idempotentReplay: true },
        });
      }
    }

    const result = await req.prismaTenant.$transaction(async (tx: any) => {
      if (idempotencyKey && typeof tx.$executeRaw === 'function') {
        const posLockKey = `pos:${tenantId}:${idempotencyKey}`;
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${posLockKey}))`.catch(() => {});
        const priorInTx = await tx.auditLog.findFirst({
          where: { tenantId, action: 'POS_IDEMPOTENCY', entityId: idempotencyKey },
          orderBy: { createdAt: 'desc' },
        });
        const cachedInTx = priorInTx?.after as any;
        if (cachedInTx?.dispensingId) {
          return { ...cachedInTx, idempotentReplay: true };
        }
      }

      const location = await tx.inventoryLocation.findFirst({
        where: { tenantId, id: body.locationId, isActive: true },
      });
      if (!location) throw AppError.notFound('Pharmacy location not found');

      let patientId: string = body.patientId || '';
      if (patientId) {
        const p = await tx.patient.findFirst({ where: { tenantId, id: patientId } });
        if (!p) throw AppError.notFound('Patient not found');
      } else {
        const rawCustName = (body.customerName || 'Walk-in Customer').trim().replace(/\s+/g, ' ');
        const nameParts = rawCustName.split(' ').filter(Boolean);
        const walkInFirstName =
          rawCustName.toLowerCase() === 'walk-in customer'
            ? 'Walk-in'
            : nameParts[0] || 'Walk-in';
        const walkInLastName =
          rawCustName.toLowerCase() === 'walk-in customer'
            ? 'Customer'
            : nameParts.length > 1
              ? nameParts.slice(1).join(' ')
              : nameParts[0]?.toLowerCase() === 'walk-in'
                ? 'Customer'
                : '.';
        const walkInPatient = await tx.patient.create({
          data: {
            tenantId,
            hospitalId,
            mrn: `POS-${Date.now()}-${crypto.randomInt(100, 1000)}`,
            firstName: walkInFirstName,
            lastName: walkInLastName,
            gender: 'UNKNOWN',
            dateOfBirth: new Date('1990-01-01'),
            mobile: body.customerPhone || '0000000000',
            registrationSource: 'PHARMACY_WALK_IN',
            status: 'ACTIVE',
          },
        });
        patientId = walkInPatient.id;
      }

      const now = new Date();
      let totalAmount = 0;
      const itemsProcessed: any[] = [];
      const lineItemsForDb: any[] = [];

      const posProducts = await tx.product.findMany({
        where: { tenantId, id: { in: body.items.map((i) => i.productId) } },
        include: { generic: { select: { name: true } } },
      });
      const prodById = new Map<string, any>(posProducts.map((p: any) => [p.id, p]));

      if (patientId) {
        const patientAllergies = await tx.patientAllergy.findMany({
          where: { patientId, status: 'ACTIVE' },
          select: { allergen: true, severity: true, reaction: true, status: true },
        });
        const medNames = posProducts.flatMap((p: any) => [p.name, p.generic?.name].filter(Boolean));
        const posAllergyConflicts = findAllergyConflicts(medNames, patientAllergies);
        if (posAllergyConflicts.length > 0) {
          const rationale = String((req.body as any)?.overrideAllergyRationale || '').trim();
          if (rationale.length < 5) {
            throw AppError.badRequest(
              `${posAllergyConflicts[0].warning} Provide overrideAllergyRationale (min 5 characters) to dispense.`,
              'DRUG_ALLERGY_CONFLICT'
            );
          }
        }
      }

      for (const item of body.items) {
        const product = prodById.get(item.productId);
        if (!product) throw AppError.notFound(`Product not found: ${item.productId}`);

        const fefoBatches = await tx.inventoryBatch.findMany({
          where: {
            tenantId,
            productId: item.productId,
            locationId: body.locationId,
            availableQty: { gt: 0 },
            expiryDate: { gt: now },
            status: 'ACTIVE',
          },
          orderBy: { expiryDate: 'asc' },
        });

        const totalAvailable = fefoBatches.reduce((sum: number, b: any) => sum + (b.availableQty || 0), 0);
        if (totalAvailable < item.quantity) {
          throw AppError.badRequest(`Insufficient unexpired stock for "${product.name}". Available: ${totalAvailable}, Requested: ${item.quantity}`);
        }

        let remaining = item.quantity;
        for (const batch of fefoBatches) {
          if (remaining <= 0) break;
          const allocQty = Math.min(remaining, batch.availableQty);
          if (allocQty <= 0) continue;

          const dec = await tx.inventoryBatch.updateMany({
            where: { id: batch.id, tenantId, availableQty: { gte: allocQty } },
            data: { availableQty: { decrement: allocQty } },
          });
          if (dec.count === 0) {
            throw AppError.conflict(`Concurrent stock depletion for "${product.name}"`, 'CONCURRENT_STOCK_CONFLICT');
          }

          const unitPrice = roundMoney(item.unitPrice ?? batch.sellingRate);
          const lineTotal = roundMoney(allocQty * unitPrice);
          totalAmount = roundMoney(totalAmount + lineTotal);

          lineItemsForDb.push({
            productId: product.id,
            batchId: batch.id,
            quantity: allocQty,
            unitPrice,
            totalPrice: lineTotal,
          });

          itemsProcessed.push({
            productId: product.id,
            productName: product.name,
            batchId: batch.id,
            batchNumber: batch.batchNumber,
            quantity: allocQty,
            unitPrice,
            totalPrice: lineTotal,
          });
          remaining -= allocQty;
        }
      }

      const dispensing = await tx.pharmacyDispensing.create({
        data: {
          tenantId,
          locationId: body.locationId,
          patientId,
          dispensedById: userId,
          status: 'COMPLETED',
          totalAmount,
          items: {
            create: lineItemsForDb,
          },
        },
        include: { items: true },
      });

      for (const it of itemsProcessed) {
        await tx.inventoryLedger.create({
          data: {
            tenantId,
            productId: it.productId,
            batchId: it.batchId,
            locationId: body.locationId,
            transactionType: 'DISPENSE',
            quantity: -it.quantity,
            referenceId: dispensing.id,
            userId,
            notes: `Walk-in POS Sale (${body.paymentMethod})`,
          },
        });
      }

      // Resolve configured GST % from hospital/system settings
      const gstSetting =
        (await tx.hospitalSetting.findFirst({
          where: { hospitalId, key: 'billing.gstPercent' },
          select: { value: true },
        })) ||
        (await tx.systemSetting.findFirst({
          where: { tenantId, key: 'billing.gstPercent' },
          select: { value: true },
        }));
      const gstPercent = Math.max(0, Math.min(100, Number(gstSetting?.value || 0) || 0));

      const discountAmount =
        body.discountPercent !== undefined && body.discountPercent > 0
          ? roundMoney((totalAmount * body.discountPercent) / 100)
          : roundMoney(body.discountAmount || 0);
      if (discountAmount > totalAmount) {
        throw AppError.badRequest('POS discount cannot exceed sale subtotal');
      }
      const netSubtotal = Math.max(0, roundMoney(totalAmount - discountAmount));

      let billId: string | undefined;
      let charge: any = null;
      let totalTaxAmount = 0;
      let remainingDiscount = discountAmount;
      for (let idx = 0; idx < itemsProcessed.length; idx++) {
        const it = itemsProcessed[idx];
        const itemDiscount =
          remainingDiscount <= 0
            ? 0
            : idx === itemsProcessed.length - 1
            ? roundMoney(Math.min(it.totalPrice, remainingDiscount))
            : totalAmount > 0
            ? roundMoney(Math.min(it.totalPrice, (it.totalPrice / totalAmount) * discountAmount))
            : 0;
        remainingDiscount = Math.max(0, roundMoney(remainingDiscount - itemDiscount));
        const taxableLine = Math.max(0, roundMoney(it.totalPrice - itemDiscount));
        const lineTax = gstPercent > 0 ? roundMoney((taxableLine * gstPercent) / 100) : 0;
        totalTaxAmount = roundMoney(totalTaxAmount + lineTax);
        charge = await chargeCaptureService.postCharge(
          {
            tenantId,
            hospitalId,
            branchId,
            patientId,
            chargeCode: 'PHARM-OTC-SALE',
            description: it.productName,
            quantity: it.quantity,
            unitPrice: it.unitPrice,
            discountAmount: itemDiscount,
            taxAmount: lineTax,
            sourceModule: 'PHARMACY',
            sourceReferenceId: `${dispensing.id}:${it.productId}:${it.batchId}`,
            createdById: userId,
          },
          tx
        );
        if (charge.billId) billId = charge.billId;
      }

      const grandTotal = roundMoney(netSubtotal + totalTaxAmount);
      if (totalTaxAmount > 0 || discountAmount > 0) {
        await tx.pharmacyDispensing.update({
          where: { id: dispensing.id },
          data: { totalAmount: grandTotal },
        });
      }

      let paymentRecord: any = null;
      if (billId && grandTotal > 0) {
        const rand = crypto.randomInt(1000, 10000);
        const receiptNumber = `RCPT-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${rand}`;
        paymentRecord = await tx.payment.create({
          data: {
            tenantId,
            billId,
            patientId,
            receiptNumber,
            paymentMethod: body.paymentMethod,
            amount: grandTotal,
            transactionRef: `POS-${dispensing.id.slice(0, 8).toUpperCase()}`,
            status: 'SUCCESS',
            paymentType: 'BILL_PAYMENT',
            receivedById: userId,
          },
        });

        await tx.bill.update({
          where: { id: billId },
          data: {
            status: 'PAID',
            paidAmount: grandTotal,
            outstandingAmount: 0,
            patientPayable: 0,
          },
        });

        await tryAutoPostJournal(tx, {
          tenantId,
          userId,
          eventType: 'POS_CASH_SALE',
          sourceModule: 'PHARMACY',
          sourceRefId: paymentRecord.id,
          amount: grandTotal,
          taxAmount: totalTaxAmount,
          description: `Pharmacy POS Sale (${receiptNumber})`,
        });
      }

      const receiptNumber =
        paymentRecord?.receiptNumber ||
        `POS-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomInt(1000, 10000)}`;

      const responsePayload = {
        receiptNumber,
        paymentId: paymentRecord?.id || null,
        billId: charge?.billId || null,
        dispensingId: dispensing.id,
        customerName: body.customerName,
        paymentMethod: body.paymentMethod,
        subtotal: totalAmount,
        discountAmount,
        gstPercent,
        taxAmount: totalTaxAmount,
        totalAmount: grandTotal,
        grandTotal,
        receiptMode: charge?.receiptMode || 'RECEIPT',
        isBilled: Boolean(charge?.isBilled),
        items: itemsProcessed,
      };

      if (idempotencyKey) {
        await tx.auditLog.create({
          data: {
            tenantId,
            userId,
            action: 'POS_IDEMPOTENCY',
            entity: 'PharmacyDispensing',
            entityId: idempotencyKey,
            after: responsePayload,
          },
        });
      }

      return responsePayload;
    }, { timeout: 20000 });

    res.status(201).json({
      success: true,
      data: result,
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/pharmacy/dispensings (History)
router.get('/dispensings', requireAnyPermission(['pharmacy.dispense', 'pharmacy.read']), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;

    const dispensings = await req.prismaTenant.pharmacyDispensing.findMany({
      where: { tenantId },
      include: {
        patient: { select: { mrn: true, firstName: true, lastName: true } },
        dispensedBy: { select: { firstName: true, lastName: true } },
        items: {
          include: {
            product: { select: { name: true, code: true } },
            batch: { select: { batchNumber: true, expiryDate: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    const enriched = dispensings.map((d: any) => {
      const itemsSubTotal = (d.items || []).reduce((sum: number, it: any) => sum + Number(it.totalPrice || 0), 0);
      const computedTax = Math.max(0, roundMoney(Number(d.totalAmount || 0) - itemsSubTotal));
      return {
        ...d,
        taxAmount: computedTax,
      };
    });

    res.json({
      success: true,
      data: enriched,
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/pharmacy/controlled-register (Narcotics & Controlled Substances)
router.get('/controlled-register', requireAnyPermission(['pharmacy.dispense', 'pharmacy.read']), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;

    const dispensings = await req.prismaTenant.pharmacyDispensing.findMany({
      where: {
        tenantId,
        items: {
          some: {
            product: { requiresPrescription: true },
          },
        },
      },
      include: {
        patient: { select: { mrn: true, firstName: true, lastName: true } },
        dispensedBy: { select: { firstName: true, lastName: true } },
        prescription: {
          include: {
            doctor: { include: { user: { select: { firstName: true, lastName: true } } } },
          },
        },
        items: {
          where: { product: { requiresPrescription: true } },
          include: {
            product: { select: { name: true, code: true, strength: true } },
            batch: { select: { batchNumber: true, expiryDate: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });

    const enriched = dispensings.map((d: any) => {
      const itemsSubTotal = (d.items || []).reduce((sum: number, it: any) => sum + Number(it.totalPrice || 0), 0);
      const computedTax = Math.max(0, roundMoney(Number(d.totalAmount || 0) - itemsSubTotal));
      return {
        ...d,
        taxAmount: computedTax,
      };
    });

    res.json({
      success: true,
      data: enriched,
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/pharmacy/returns (Validated Return & Stock Reversal)
router.post('/returns', requirePermission('pharmacy.dispense'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const body = ReturnMedicationSchema.parse(req.body);

    const outcome = await req.prismaTenant.$transaction(async (tx: any) => {
      const dispensing = await tx.pharmacyDispensing.findFirst({
        where: { tenantId, id: body.dispensingId },
        include: { items: true },
      });
      if (!dispensing) throw AppError.notFound('Dispensing record not found');
      if (dispensing.status === 'RETURNED') {
        throw AppError.badRequest('Dispensing has already been fully returned', 'INVALID_STATUS_TRANSITION');
      }

      // Sum prior returns for this dispensing
      const priorReturns = await tx.inventoryLedger.findMany({
        where: {
          tenantId,
          transactionType: 'RETURN',
          referenceId: dispensing.id,
        },
        select: { productId: true, batchId: true, quantity: true },
      });

      const returnedQtyMap = new Map<string, number>();
      for (const r of priorReturns) {
        const key = `${r.productId}:${r.batchId}`;
        returnedQtyMap.set(key, (returnedQtyMap.get(key) || 0) + Math.abs(r.quantity));
      }

      let returnCreditAmount = 0;
      // What the patient was charged for each line, tax included
      const billedLines = await tx.billItem.findMany({
        where: {
          sourceModule: 'PHARMACY',
          sourceRefId: { in: dispensing.items.map((di: any) => di.id) },
          bill: { tenantId, status: { not: 'CANCELLED' } },
        },
        select: { sourceRefId: true, lineTotal: true },
      });
      const billedByLine = new Map<string, number>(
        billedLines.map((b: any) => [b.sourceRefId, Number(b.lineTotal || 0)])
      );

      for (const item of body.items) {
        const dispItem = dispensing.items.find(
          (di: any) => di.productId === item.productId && di.batchId === item.batchId
        );
        if (!dispItem) {
          throw AppError.badRequest(
            `Product ${item.productId} / Batch ${item.batchId} was not part of dispensing ${dispensing.id}`,
            'RETURN_ITEM_MISMATCH'
          );
        }

        const key = `${item.productId}:${item.batchId}`;
        const alreadyReturned = returnedQtyMap.get(key) || 0;
        const remainingReturnable = dispItem.quantity - alreadyReturned;

        if (item.quantity > remainingReturnable) {
          throw AppError.badRequest(
            `Cannot return ${item.quantity} unit(s); only ${remainingReturnable} unit(s) remain returnable for this item`,
            'RETURN_EXCEEDS_DISPENSED'
          );
        }

        returnedQtyMap.set(key, alreadyReturned + item.quantity);
        const billedAmount = billedByLine.get(dispItem.id) ?? dispItem.quantity * dispItem.unitPrice;
        // Credit up to the running total, so several part returns add up to exactly what was billed
        const creditedUpTo = (qty: number) => roundMoney((billedAmount * qty) / dispItem.quantity);
        returnCreditAmount = roundMoney(
          returnCreditAmount + creditedUpTo(alreadyReturned + item.quantity) - creditedUpTo(alreadyReturned)
        );

        await tx.inventoryBatch.update({
          where: { id: item.batchId },
          data: { availableQty: { increment: item.quantity } },
        });

        await tx.inventoryLedger.create({
          data: {
            tenantId,
            productId: item.productId,
            batchId: item.batchId,
            locationId: dispensing.locationId,
            transactionType: 'RETURN',
            quantity: item.quantity,
            referenceId: dispensing.id,
            userId,
            notes: `Return from Dispensing #${dispensing.id.slice(0, 8)}: ${item.reason}`,
          },
        });
      }

      const allReturned = dispensing.items.every((di: any) => {
        const key = `${di.productId}:${di.batchId}`;
        return (returnedQtyMap.get(key) || 0) >= di.quantity;
      });

      const nextStatus = allReturned ? 'RETURNED' : 'PARTIAL';
      const dispClaim = await tx.pharmacyDispensing.updateMany({
        where: { id: dispensing.id, status: dispensing.status },
        data: { status: nextStatus },
      });
      if (dispClaim.count === 0) {
        throw AppError.conflict('Dispensing return was processed concurrently');
      }

      if (dispensing.prescriptionId) {
        const remainingActiveDisp = await tx.pharmacyDispensing.count({
          where: {
            prescriptionId: dispensing.prescriptionId,
            status: { in: ['COMPLETED', 'PARTIAL'] },
          },
        });
        // A stopped order (or a discharged patient's) stays cancelled when its medicine comes back
        await tx.prescription.updateMany({
          where: { id: dispensing.prescriptionId, status: { not: 'CANCELLED' } },
          data: { status: remainingActiveDisp === 0 ? 'ACTIVE' : 'PARTIALLY_DISPENSED' },
        });
      }

      if (returnCreditAmount > 0) {
        const refCandidates = [
          dispensing.id,
          ...dispensing.items.map((di: any) => di.id),
          ...dispensing.items.map((di: any) => `${dispensing.id}:${di.productId}:${di.batchId}`),
        ];
        const linkedItem = await tx.billItem.findFirst({
          where: {
            sourceModule: 'PHARMACY',
            sourceRefId: { in: refCandidates },
            bill: { tenantId, status: { not: 'CANCELLED' } },
          },
          include: { bill: true },
        });
        if (linkedItem?.bill) {
          const bill = linkedItem.bill;
          const newGross = Math.max(0, roundMoney((bill.grossTotal || 0) - returnCreditAmount));
          const newDiscount = roundMoney((bill.totalDiscount || 0) + returnCreditAmount);
          const newOutstanding = Math.max(0, roundMoney(newGross - (bill.paidAmount || 0)));
          const credited = await tx.bill.updateMany({
            where: { id: bill.id, grossTotal: bill.grossTotal, paidAmount: bill.paidAmount },
            data: {
              totalDiscount: newDiscount,
              grossTotal: newGross,
              outstandingAmount: newOutstanding,
              patientPayable: Math.max(0, roundMoney(newOutstanding - (bill.payerExpected || 0))),
              status: newOutstanding <= 0.009 && (bill.paidAmount || 0) > 0 ? 'PAID' : bill.status,
            },
          });
          if (credited.count === 0) {
            throw AppError.conflict('The bill was changed at the same moment. Please retry the return.', 'BILL_CHANGED');
          }
        }
      }

      await tx.auditLog.create({
        data: {
          tenantId,
          userId,
          action: 'PHARMACY_RETURN',
          entity: 'PharmacyDispensing',
          entityId: dispensing.id,
          after: { status: nextStatus, returnCreditAmount, items: body.items },
        },
      });

      return { status: nextStatus, returnCreditAmount };
    }, { timeout: 20000 });

    res.json({
      success: true,
      message: 'Medications returned and stock restored',
      data: outcome,
    });
  } catch (error) {
    next(error);
  }
});

const CreatePharmacyIndentSchema = z.object({
  prescriptionId: z.string().min(1),
  prescriptionItemId: z.string().optional(),
  medicineName: z.string().min(1),
  requestedQty: z.number().int().positive().max(10000),
  patientId: z.string().optional(),
  patientName: z.string().optional(),
  prescriberName: z.string().optional(),
  notes: z.string().optional(),
});

// POST /api/v1/pharmacy/indents (Create prefilled procurement indent for non-stock Rx line)
router.post('/indents', requirePermission('pharmacy.dispense'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const body = CreatePharmacyIndentSchema.parse(req.body);

    const rx = await req.prismaTenant.prescription.findFirst({
      where: { tenantId, id: body.prescriptionId },
      select: {
        id: true,
        patientId: true,
        patient: { select: { firstName: true, lastName: true, mrn: true } },
        doctor: { select: { user: { select: { firstName: true, lastName: true } } } },
      },
    });
    if (!rx) {
      throw AppError.notFound('Prescription not found');
    }

    const now = new Date();
    const ymd = now.toISOString().slice(0, 10).replace(/-/g, '');
    const indentId = `IND-${ymd}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const patientName =
      body.patientName ||
      (rx.patient ? `${rx.patient.firstName} ${rx.patient.lastName}`.trim() : 'Unknown Patient');
    const prescriberName =
      body.prescriberName ||
      (rx.doctor?.user ? `Dr. ${rx.doctor.user.firstName} ${rx.doctor.user.lastName}`.trim() : 'Prescriber');

    await req.prismaTenant.auditLog.create({
      data: {
        tenantId,
        userId,
        action: 'PHARMACY_INDENT_CREATED',
        entity: 'Prescription',
        entityId: rx.id,
        after: {
          indentId,
          prescriptionId: rx.id,
          prescriptionItemId: body.prescriptionItemId || null,
          medicineName: body.medicineName,
          requestedQty: body.requestedQty,
          patientId: body.patientId || rx.patientId,
          patientName,
          prescriberName,
          reason: 'not-in-stock-indent',
          notes: body.notes || null,
        },
      },
    });

    res.status(201).json({
      success: true,
      message: `Procurement indent ${indentId} created for ${body.medicineName}`,
      data: {
        indentId,
        prescriptionId: rx.id,
        prescriptionItemId: body.prescriptionItemId || null,
        medicineName: body.medicineName,
        requestedQty: body.requestedQty,
        patientId: body.patientId || rx.patientId,
        patientName,
        prescriberName,
        status: 'PENDING_PROCUREMENT',
        createdAt: now.toISOString(),
      },
    });
  } catch (error) {
    next(error);
  }
});

export default router;
