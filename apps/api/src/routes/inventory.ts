import { Router } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { authenticateToken, requireModule, requirePermission } from '../middleware/auth';
import { AppError } from '../utils/errors';
import { moneySchema, quantitySchema, percentageSchema } from '@enterprise-hms/types';
import { roundMoney } from '../utils/money';
import { prisma } from '@enterprise-hms/database';
import { assertTenantOwnership } from '../utils/tenantOwnership';
import { chargeCaptureService } from '../services/chargeCaptureService';

const router = Router();

// Authentication and Module Enforcement
router.use(authenticateToken);
router.use(requireModule('inventory'));

// Zod Schemas
const CreateProductSchema = z.object({
  name: z.string().min(1, 'Item name is required'),
  code: z.string().optional(),
  categoryName: z.string().default('General Supplies'),
  unitName: z.string().default('Unit'),
  genericName: z.string().optional(),
  dosageForm: z.string().optional(),
  strength: z.string().optional(),
  manufacturer: z.string().optional(),
  requiresPrescription: z.boolean().default(false),
  reorderLevel: quantitySchema(0, 'Reorder level').default(10),
  taxRate: percentageSchema('Tax rate').default(0),
});

const CreateBatchSchema = z.object({
  productId: z.string().min(1, 'Product ID is required'),
  locationId: z.string().min(1, 'Location ID is required'),
  batchNumber: z.string().min(1, 'Batch number is required'),
  expiryDate: z.string().min(1, 'Expiry date is required'),
  manufactureDate: z.string().optional(),
  quantity: quantitySchema(1, 'Quantity'),
  purchaseRate: moneySchema('Purchase rate'),
  mrp: moneySchema('MRP'),
  sellingRate: moneySchema('Selling rate'),
  supplierName: z.string().optional(),
});

const CreateAdjustmentSchema = z.object({
  productId: z.string().min(1, 'Product ID is required'),
  batchId: z.string().min(1, 'Batch ID is required'),
  locationId: z.string().min(1, 'Location ID is required'),
  quantity: z.number().int().refine((v) => v !== 0, 'Adjustment quantity cannot be zero'),
  reason: z.string().min(1, 'Adjustment reason is required'),
});

const CreateTransferSchema = z.object({
  productId: z.string().min(1, 'Product ID is required'),
  batchId: z.string().min(1, 'Source batch ID is required'),
  fromLocationId: z.string().min(1, 'Source location ID is required'),
  toLocationId: z.string().min(1, 'Destination location ID is required'),
  quantity: z.number().int().positive('Transfer quantity must be greater than zero'),
  notes: z.string().optional(),
});

const CreateLocationSchema = z.object({
  name: z.string().min(1, 'Location name is required'),
  type: z.enum(['PHARMACY', 'MAIN_STORE', 'WARD_STORE']).default('MAIN_STORE'),
  departmentId: z.string().optional(),
});

const UpdateBatchStatusSchema = z.object({
  status: z.enum(['ACTIVE', 'QUARANTINED', 'EXPIRED', 'RECALLED']),
  reason: z.string().min(3, 'Reason for batch status change is required'),
});

const StockIssueSchema = z.object({
  productId: z.string().min(1),
  locationId: z.string().min(1),
  quantity: z.number().int().positive('Issue quantity must be greater than zero'),
  departmentId: z.string().optional(),
  patientId: z.string().optional(),
  encounterId: z.string().optional(),
  billable: z.boolean().default(false),
  notes: z.string().optional(),
  idempotencyKey: z.string().optional(),
});

const CreateStockCountSchema = z.object({
  locationId: z.string().min(1),
  notes: z.string().optional(),
  items: z
    .array(
      z.object({
        batchId: z.string().min(1),
        physicalQty: z.number().int().min(0, 'Physical quantity cannot be negative'),
        reason: z.string().optional(),
      })
    )
    .min(1, 'At least one batch count item is required'),
});

// GET /api/v1/inventory/locations (List locations)
router.get('/locations', requirePermission('inventory.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const hospitalId = req.hospitalId || (req.user as any)?.hospitalId;

    const locations = await req.prismaTenant.inventoryLocation.findMany({
      where: { tenantId, ...(hospitalId ? { hospitalId } : {}) },
      orderBy: { name: 'asc' },
    });

    res.json({
      success: true,
      data: locations,
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/inventory/locations (Create location)
router.post('/locations', requirePermission('inventory.adjust'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const hospitalId = req.hospitalId || (req.user as any)?.hospitalId;
    const branchId = req.branchId || (req.user as any)?.branchId;

    if (!hospitalId || !branchId) {
      throw AppError.badRequest('Hospital context is required. You do not have a hospital assigned. Please contact the system administrator to assign a hospital to your account.');
    }

    const { name, type, departmentId } = CreateLocationSchema.parse(req.body);

    const location = await req.prismaTenant.inventoryLocation.create({
      data: {
        tenantId,
        hospitalId,
        branchId,
        name,
        type,
        departmentId: departmentId || null,
        isActive: true,
      },
    });

    res.status(201).json({
      success: true,
      data: location,
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/inventory/items (List Item Master)
router.get('/items', requirePermission('inventory.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const search = req.query.q as string | undefined;
    const locationId =
      typeof req.query.locationId === 'string' && req.query.locationId.trim()
        ? req.query.locationId.trim()
        : undefined;
    const now = new Date();

    const where: any = { tenantId, isActive: true };
    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { code: { contains: search, mode: 'insensitive' } },
      ];
    }

    const products = await req.prismaTenant.product.findMany({
      where,
      include: {
        category: true,
        unit: true,
        generic: true,
        batches: {
          where: {
            availableQty: { gt: 0 },
            expiryDate: { gt: now },
            status: 'ACTIVE',
            ...(locationId ? { locationId } : {}),
          },
          orderBy: { expiryDate: 'asc' },
          select: {
            id: true,
            locationId: true,
            batchNumber: true,
            availableQty: true,
            expiryDate: true,
            sellingRate: true,
            mrp: true,
          },
        },
      },
      orderBy: { name: 'asc' },
    });

    const items = products.map((p: any) => {
      const totalStock = p.batches.reduce((sum: number, b: any) => sum + b.availableQty, 0);
      const isLowStock = totalStock <= p.reorderLevel;

      return {
        id: p.id,
        name: p.name,
        code: p.code,
        category: p.category.name,
        unit: String(p.unit?.name || '').replace(/-[0-9a-f]{6}(-\d+)?$/i, ''),
        genericName: p.generic?.name || null,
        dosageForm: p.dosageForm,
        strength: p.strength,
        reorderLevel: p.reorderLevel,
        totalStock,
        isLowStock,
        requiresPrescription: p.requiresPrescription,
        activeBatchesCount: p.batches.length,
        batches: p.batches,
        recommendedLocationId: p.batches[0]?.locationId || null,
      };
    });

    res.json({
      success: true,
      data: items,
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/inventory/items (Create Item Master entry)
router.post('/items', requirePermission('inventory.adjust'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const body = CreateProductSchema.parse(req.body);

    const product = await req.prismaTenant.$transaction(async (tx: any) => {
      let category = await tx.productCategory.findFirst({
        where: { tenantId, name: body.categoryName },
      });
      if (!category) {
        category = await tx.productCategory.create({
          data: { tenantId, name: body.categoryName },
        });
      }

      const tenantUnitSuffix = `${body.unitName}-${tenantId.slice(0, 6)}`;
      let unit = await tx.unit.findFirst({
        where: { tenantId, name: { in: [body.unitName, tenantUnitSuffix] } },
      });
      if (!unit) {
        const globalUnit = await prisma.unit.findFirst({
          where: { name: body.unitName },
          select: { id: true },
        });
        let unitNameToCreate = globalUnit ? tenantUnitSuffix : body.unitName;
        if (globalUnit) {
          const suffixTaken = await prisma.unit.findFirst({
            where: { name: unitNameToCreate },
            select: { id: true },
          });
          if (suffixTaken) {
            unitNameToCreate = `${tenantUnitSuffix}-${Date.now()}`;
          }
        }
        unit = await tx.unit.create({
          data: { tenantId, name: unitNameToCreate },
        });
      }

      let genericId: string | null = null;
      if (body.genericName) {
        const tenantGenericSuffix = `${body.genericName}-${tenantId.slice(0, 6)}`;
        let generic = await tx.genericMedicine.findFirst({
          where: { tenantId, name: { in: [body.genericName, tenantGenericSuffix] } },
        });
        if (!generic) {
          const globalGeneric = await prisma.genericMedicine.findFirst({
            where: { name: body.genericName },
            select: { id: true },
          });
          let genericNameToCreate = globalGeneric ? tenantGenericSuffix : body.genericName;
          if (globalGeneric) {
            const suffixTaken = await prisma.genericMedicine.findFirst({
              where: { name: genericNameToCreate },
              select: { id: true },
            });
            if (suffixTaken) {
              genericNameToCreate = `${tenantGenericSuffix}-${Date.now()}`;
            }
          }
          generic = await tx.genericMedicine.create({
            data: { tenantId, name: genericNameToCreate },
          });
        }
        genericId = generic.id;
      }

      const skuPrefix = body.name.replace(/[^A-Za-z0-9]/g, '').slice(0, 4).toUpperCase() || 'ITEM';
      const productCode = body.code?.trim()
        ? body.code.trim().toUpperCase()
        : `SKU-${skuPrefix}-${crypto.randomInt(1000, 10000)}`;

      return tx.product.create({
        data: {
          tenantId,
          name: body.name,
          code: productCode,
          categoryId: category.id,
          unitId: unit.id,
          genericId,
          dosageForm: body.dosageForm || null,
          strength: body.strength || null,
          manufacturer: body.manufacturer || null,
          requiresPrescription: body.requiresPrescription,
          reorderLevel: body.reorderLevel,
          taxRate: body.taxRate,
        },
        include: {
          category: true,
          unit: true,
          generic: true,
        },
      });
    });

    res.status(201).json({
      success: true,
      data: {
        id: product.id,
        name: product.name,
        code: product.code,
        category: product.category.name,
        unit: product.unit.name,
        genericName: product.generic?.name || null,
        dosageForm: product.dosageForm,
        strength: product.strength,
        reorderLevel: product.reorderLevel,
      },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/inventory/items/:id (Product Details & Batches)
router.get('/items/:id', requirePermission('inventory.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const product = await req.prismaTenant.product.findFirst({
      where: { tenantId, id: req.params.id },
      include: {
        category: true,
        unit: true,
        generic: true,
        batches: {
          orderBy: { expiryDate: 'asc' }, // FEFO ordering
          include: { location: true },
        },
      },
    });

    if (!product) {
      throw AppError.notFound('Product not found in inventory');
    }

    const totalStock = product.batches.reduce((sum: number, b: any) => sum + b.availableQty, 0);

    res.json({
      success: true,
      data: {
        ...product,
        totalStock,
        isLowStock: totalStock <= product.reorderLevel,
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/inventory/batches (Receive new stock batch — transactional)
router.post('/batches', requirePermission('inventory.adjust'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const body = CreateBatchSchema.parse(req.body);

    const expiryDate = new Date(body.expiryDate);
    if (Number.isNaN(expiryDate.getTime())) {
      throw AppError.badRequest('Invalid expiry date');
    }
    if (expiryDate.getTime() <= Date.now()) {
      throw AppError.badRequest('Cannot receive an already expired stock batch', 'EXPIRED_BATCH_NOT_ALLOWED');
    }
    const manufactureDate = body.manufactureDate ? new Date(body.manufactureDate) : null;

    const result = await req.prismaTenant.$transaction(async (tx: any) => {
      const product = await tx.product.findFirst({
        where: { tenantId, id: body.productId },
      });
      if (!product) throw AppError.notFound('Product not found');

      const location = await tx.inventoryLocation.findFirst({
        where: { tenantId, id: body.locationId },
      });
      if (!location) throw AppError.notFound('Location not found');

      let supplierId: string | null = null;
      if (body.supplierName) {
        let supplier = await tx.supplier.findFirst({
          where: { tenantId, name: body.supplierName },
        });
        if (!supplier) {
          supplier = await tx.supplier.create({
            data: {
              tenantId,
              name: body.supplierName,
              code: 'SUP-' + crypto.randomInt(1000, 10000),
            },
          });
        }
        supplierId = supplier.id;
      }

      const batch = await tx.inventoryBatch.upsert({
        where: {
          productId_locationId_batchNumber: {
            productId: body.productId,
            locationId: body.locationId,
            batchNumber: body.batchNumber,
          },
        },
        update: {
          availableQty: { increment: body.quantity },
          purchaseRate: roundMoney(body.purchaseRate),
          mrp: roundMoney(body.mrp),
          sellingRate: roundMoney(body.sellingRate),
          expiryDate,
          status: 'ACTIVE',
        },
        create: {
          tenantId,
          productId: body.productId,
          locationId: body.locationId,
          batchNumber: body.batchNumber,
          expiryDate,
          manufactureDate,
          purchaseRate: roundMoney(body.purchaseRate),
          mrp: roundMoney(body.mrp),
          sellingRate: roundMoney(body.sellingRate),
          availableQty: body.quantity,
          supplierId,
          status: 'ACTIVE',
        },
      });

      const ledger = await tx.inventoryLedger.create({
        data: {
          tenantId,
          productId: body.productId,
          batchId: batch.id,
          locationId: body.locationId,
          transactionType: 'PURCHASE',
          quantity: body.quantity,
          userId,
          notes: `Received batch ${body.batchNumber}`,
        },
      });

      return { batch, ledgerId: ledger.id };
    });

    res.status(201).json({
      success: true,
      data: result,
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/inventory/batches (List batches with FEFO ordering)
router.get('/batches', requirePermission('inventory.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const productId = req.query.productId as string | undefined;
    const locationId = req.query.locationId as string | undefined;

    const where: any = { tenantId, availableQty: { gt: 0 } };
    if (productId) where.productId = productId;
    if (locationId) where.locationId = locationId;

    const batches = await req.prismaTenant.inventoryBatch.findMany({
      where,
      include: {
        product: { select: { id: true, name: true, code: true } },
        location: { select: { id: true, name: true, type: true } },
      },
      orderBy: { expiryDate: 'asc' },
    });

    res.json({
      success: true,
      data: batches,
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/inventory/adjustments (Atomic transactional stock adjustment / write-off)
router.post('/adjustments', requirePermission('inventory.adjust'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const body = CreateAdjustmentSchema.parse(req.body);

    const outcome = await req.prismaTenant.$transaction(async (tx: any) => {
      const batch = await tx.inventoryBatch.findFirst({
        where: { tenantId, id: body.batchId },
      });
      if (!batch) throw AppError.notFound('Batch not found');

      if (batch.productId !== body.productId || batch.locationId !== body.locationId) {
        throw AppError.badRequest(
          'Batch does not match the specified product and location',
          'BATCH_MISMATCH'
        );
      }

      if (body.quantity < 0) {
        const decQty = Math.abs(body.quantity);
        const resUpdate = await tx.inventoryBatch.updateMany({
          where: { id: batch.id, tenantId, availableQty: { gte: decQty } },
          data: { availableQty: { decrement: decQty } },
        });
        if (resUpdate.count === 0) {
          throw AppError.badRequest(
            `Cannot reduce stock by ${decQty}; current available is ${batch.availableQty}`,
            'INSUFFICIENT_STOCK'
          );
        }
      } else {
        await tx.inventoryBatch.update({
          where: { id: batch.id },
          data: { availableQty: { increment: body.quantity } },
        });
      }

      const updatedBatch = await tx.inventoryBatch.findFirst({
        where: { id: batch.id, tenantId },
      });

      const ledger = await tx.inventoryLedger.create({
        data: {
          tenantId,
          productId: body.productId,
          batchId: body.batchId,
          locationId: body.locationId,
          transactionType: 'ADJUSTMENT',
          quantity: body.quantity,
          userId,
          notes: body.reason,
        },
      });

      return {
        batchId: updatedBatch.id,
        availableQty: updatedBatch.availableQty,
        ledgerId: ledger.id,
      };
    });

    res.json({
      success: true,
      data: outcome,
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/inventory/transfers (Atomic inter-location stock batch transfer)
router.post('/transfers', requirePermission('inventory.adjust'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const body = CreateTransferSchema.parse(req.body);

    if (body.fromLocationId === body.toLocationId) {
      throw AppError.badRequest('Source and destination locations must be different');
    }

    const result = await req.prismaTenant.$transaction(async (tx: any) => {
      const [fromLoc, toLoc, sourceBatch] = await Promise.all([
        tx.inventoryLocation.findFirst({ where: { id: body.fromLocationId, tenantId } }),
        tx.inventoryLocation.findFirst({ where: { id: body.toLocationId, tenantId } }),
        tx.inventoryBatch.findFirst({ where: { id: body.batchId, tenantId } }),
      ]);

      if (!fromLoc) throw AppError.notFound('Source inventory location not found');
      if (!toLoc) throw AppError.notFound('Destination inventory location not found');
      if (!sourceBatch) throw AppError.notFound('Source batch not found');

      if (sourceBatch.productId !== body.productId || sourceBatch.locationId !== body.fromLocationId) {
        throw AppError.badRequest('Batch does not belong to the source location or product', 'BATCH_MISMATCH');
      }
      if (sourceBatch.status !== 'ACTIVE') {
        throw AppError.badRequest(`Cannot transfer batch with status ${sourceBatch.status}`, 'BATCH_NOT_ACTIVE');
      }
      if (new Date(sourceBatch.expiryDate).getTime() <= Date.now()) {
        throw AppError.badRequest('Cannot transfer an expired batch', 'BATCH_EXPIRED');
      }

      const dec = await tx.inventoryBatch.updateMany({
        where: { id: sourceBatch.id, tenantId, availableQty: { gte: body.quantity } },
        data: { availableQty: { decrement: body.quantity } },
      });
      if (dec.count === 0) {
        throw AppError.badRequest(
          `Insufficient stock in source batch ${sourceBatch.batchNumber}; available: ${sourceBatch.availableQty}`,
          'INSUFFICIENT_STOCK'
        );
      }

      const destBatch = await tx.inventoryBatch.upsert({
        where: {
          productId_locationId_batchNumber: {
            productId: body.productId,
            locationId: body.toLocationId,
            batchNumber: sourceBatch.batchNumber,
          },
        },
        update: {
          availableQty: { increment: body.quantity },
          purchaseRate: sourceBatch.purchaseRate,
          mrp: sourceBatch.mrp,
          sellingRate: sourceBatch.sellingRate,
          expiryDate: sourceBatch.expiryDate,
          status: sourceBatch.status,
        },
        create: {
          tenantId,
          productId: body.productId,
          locationId: body.toLocationId,
          batchNumber: sourceBatch.batchNumber,
          expiryDate: sourceBatch.expiryDate,
          manufactureDate: sourceBatch.manufactureDate,
          purchaseRate: sourceBatch.purchaseRate,
          mrp: sourceBatch.mrp,
          sellingRate: sourceBatch.sellingRate,
          availableQty: body.quantity,
          supplierId: sourceBatch.supplierId,
          status: sourceBatch.status,
        },
      });

      const transferRef = `TRF-${Date.now().toString().slice(-8)}`;
      const notesOut = body.notes || `Transferred ${body.quantity} to ${toLoc.name}`;
      const notesIn = body.notes || `Received ${body.quantity} from ${fromLoc.name}`;

      await tx.inventoryLedger.create({
        data: {
          tenantId,
          productId: body.productId,
          batchId: sourceBatch.id,
          locationId: body.fromLocationId,
          transactionType: 'TRANSFER_OUT',
          quantity: -body.quantity,
          referenceId: transferRef,
          userId,
          notes: notesOut,
        },
      });

      await tx.inventoryLedger.create({
        data: {
          tenantId,
          productId: body.productId,
          batchId: destBatch.id,
          locationId: body.toLocationId,
          transactionType: 'TRANSFER_IN',
          quantity: body.quantity,
          referenceId: transferRef,
          userId,
          notes: notesIn,
        },
      });

      const updatedSource = await tx.inventoryBatch.findFirst({ where: { id: sourceBatch.id } });
      return {
        transferRef,
        sourceBatch: updatedSource,
        destinationBatch: destBatch,
      };
    });

    res.status(201).json({
      success: true,
      message: 'Stock transferred between locations successfully',
      data: result,
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/inventory/alerts (Low stock & near-expiry alerts)
router.get('/alerts', requirePermission('inventory.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const now = new Date();
    const ninetyDaysFuture = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000);

    const products = await req.prismaTenant.product.findMany({
      where: { tenantId, isActive: true },
      include: {
        batches: {
          where: { availableQty: { gt: 0 } },
          select: { availableQty: true },
        },
      },
    });

    const lowStockAlerts = products
      .map((p: any) => {
        const totalStock = p.batches.reduce((sum: number, b: any) => sum + b.availableQty, 0);
        return {
          productId: p.id,
          name: p.name,
          code: p.code,
          currentStock: totalStock,
          reorderLevel: p.reorderLevel,
          deficit: Math.max(0, p.reorderLevel - totalStock),
        };
      })
      .filter((p: any) => p.currentStock <= p.reorderLevel);

    const expiringBatches = await req.prismaTenant.inventoryBatch.findMany({
      where: {
        tenantId,
        availableQty: { gt: 0 },
        expiryDate: { lte: ninetyDaysFuture },
      },
      include: {
        product: { select: { id: true, name: true, code: true } },
        location: { select: { id: true, name: true } },
      },
      orderBy: { expiryDate: 'asc' },
    });

    const expiryAlerts = expiringBatches.map((b: any) => {
      const daysUntilExpiry = Math.ceil((new Date(b.expiryDate).getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
      return {
        batchId: b.id,
        batchNumber: b.batchNumber,
        productName: b.product.name,
        productCode: b.product.code,
        locationName: b.location.name,
        availableQty: b.availableQty,
        expiryDate: b.expiryDate,
        daysUntilExpiry,
        isExpired: daysUntilExpiry <= 0,
      };
    });

    res.json({
      success: true,
      data: {
        lowStock: lowStockAlerts,
        expiringBatches: expiryAlerts,
        totalAlerts: lowStockAlerts.length + expiryAlerts.length,
      },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/inventory/ledger (Movement history)
router.get('/ledger', requirePermission('inventory.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const productId = req.query.productId as string | undefined;

    const where: any = { tenantId };
    if (productId) where.productId = productId;

    const ledgers = await req.prismaTenant.inventoryLedger.findMany({
      where,
      include: {
        product: { select: { name: true, code: true } },
        batch: { select: { batchNumber: true, expiryDate: true } },
        location: { select: { name: true } },
        user: { select: { firstName: true, lastName: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    res.json({
      success: true,
      data: ledgers,
    });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/inventory/batches/:id/status (Quarantine, Recall, Expire, or Reactivate Batch)
router.patch('/batches/:id/status', requirePermission('inventory.adjust'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const body = UpdateBatchStatusSchema.parse(req.body);

    const existing = await req.prismaTenant.inventoryBatch.findFirst({
      where: { tenantId, id: req.params.id },
    });
    if (!existing) throw AppError.notFound('Inventory batch not found');

    const updated = await req.prismaTenant.$transaction(async (tx: any) => {
      const batch = await tx.inventoryBatch.update({
        where: { id: existing.id },
        data: { status: body.status },
      });

      await tx.auditLog.create({
        data: {
          tenantId,
          userId,
          action: 'BATCH_STATUS_CHANGED',
          entity: 'InventoryBatch',
          entityId: existing.id,
          before: { status: existing.status, batchNumber: existing.batchNumber },
          after: { status: body.status, reason: body.reason },
        },
      });

      return batch;
    });

    res.json({ success: true, message: `Batch status updated to ${body.status}`, data: updated });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/inventory/issues (FEFO Department / Clinical Stock Issue with Optional Billing)
router.post('/issues', requirePermission('inventory.adjust'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const body = StockIssueSchema.parse(req.body);

    if (body.patientId) {
      await assertTenantOwnership(tenantId, {
        patientId: body.patientId,
        encounterId: body.encounterId,
        departmentId: body.departmentId,
      });
    } else if (body.departmentId) {
      await assertTenantOwnership(tenantId, { departmentId: body.departmentId });
    }

    const result = await req.prismaTenant.$transaction(async (tx: any) => {
      if (body.idempotencyKey) {
        const existingIssue = await tx.inventoryLedger.findMany({
          where: { tenantId, transactionType: 'ISSUE', referenceId: body.idempotencyKey },
        });
        if (existingIssue.length > 0) {
          return { deduplicated: true, ledgerEntries: existingIssue, totalIssued: body.quantity };
        }
      }

      const [product, location] = await Promise.all([
        tx.product.findFirst({ where: { tenantId, id: body.productId } }),
        tx.inventoryLocation.findFirst({ where: { tenantId, id: body.locationId } }),
      ]);
      if (!product) throw AppError.notFound('Inventory product not found');
      if (!location) throw AppError.notFound('Inventory location not found');

      const now = new Date();
      const candidateBatches = await tx.inventoryBatch.findMany({
        where: {
          tenantId,
          productId: body.productId,
          locationId: body.locationId,
          status: 'ACTIVE',
          expiryDate: { gt: now },
          availableQty: { gt: 0 },
        },
        orderBy: { expiryDate: 'asc' },
      });

      const totalAvailable = candidateBatches.reduce((s: number, b: any) => s + b.availableQty, 0);
      if (totalAvailable < body.quantity) {
        throw AppError.badRequest(
          `Insufficient active unexpired stock for "${product.name}". Available: ${totalAvailable}, Requested: ${body.quantity}`,
          'INSUFFICIENT_STOCK'
        );
      }

      let remaining = body.quantity;
      const ledgerEntries: any[] = [];
      let totalCost = 0;

      for (const batch of candidateBatches) {
        if (remaining <= 0) break;
        const takeQty = Math.min(remaining, batch.availableQty);

        const dec = await tx.inventoryBatch.updateMany({
          where: { id: batch.id, tenantId, status: 'ACTIVE', availableQty: { gte: takeQty } },
          data: { availableQty: { decrement: takeQty } },
        });
        if (dec.count === 0) {
          throw AppError.conflict(`Concurrent stock change on batch ${batch.batchNumber}; retry`);
        }

        const ledger = await tx.inventoryLedger.create({
          data: {
            tenantId,
            productId: body.productId,
            batchId: batch.id,
            locationId: body.locationId,
            transactionType: 'ISSUE',
            quantity: -takeQty,
            referenceId: body.idempotencyKey || body.encounterId || body.departmentId || null,
            userId,
            notes: body.notes || `Stock issue (${takeQty} units)`,
          },
        });

        totalCost = roundMoney(totalCost + takeQty * (batch.sellingRate || batch.purchaseRate || 0));
        ledgerEntries.push(ledger);
        remaining -= takeQty;
      }

      let billingResult: any = null;
      if (body.billable && body.patientId && req.hospitalId && req.branchId) {
        const unitPrice = roundMoney(totalCost / body.quantity);
        const sourceMod = location.type === 'PHARMACY' ? 'PHARMACY' : 'IPD';
        billingResult = await chargeCaptureService.postCharge(
          {
            tenantId,
            hospitalId: req.hospitalId,
            branchId: req.branchId,
            patientId: body.patientId,
            encounterId: body.encounterId,
            chargeCode: product.code,
            description: product.name,
            quantity: body.quantity,
            unitPrice,
            sourceModule: sourceMod,
            sourceReferenceId: body.idempotencyKey || ledgerEntries[0]?.id,
            createdById: userId,
          },
          tx
        );
      }

      return {
        deduplicated: false,
        totalIssued: body.quantity,
        ledgerEntries,
        billingResult,
      };
    });

    res.status(result.deduplicated ? 200 : 201).json({
      success: true,
      message: result.deduplicated ? 'Duplicate issue prevented' : 'Stock issued via FEFO',
      data: result,
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/inventory/stock-counts (Create Physical Stock Count Session)
router.post('/stock-counts', requirePermission('inventory.adjust'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const body = CreateStockCountSchema.parse(req.body);

    const location = await req.prismaTenant.inventoryLocation.findFirst({
      where: { tenantId, id: body.locationId },
    });
    if (!location) throw AppError.notFound('Inventory location not found');

    const batchIds = body.items.map((i) => i.batchId);
    const batches = await req.prismaTenant.inventoryBatch.findMany({
      where: { tenantId, locationId: body.locationId, id: { in: batchIds } },
      include: { product: { select: { id: true, name: true, code: true } } },
    });

    const batchMap = new Map(batches.map((b: any) => [b.id, b]));
    const evaluatedItems = body.items.map((item) => {
      const batch: any = batchMap.get(item.batchId);
      if (!batch) throw AppError.notFound(`Batch ${item.batchId} not found in this location`);
      const variance = item.physicalQty - batch.availableQty;
      return {
        batchId: batch.id,
        batchNumber: batch.batchNumber,
        productId: batch.productId,
        productName: batch.product?.name,
        systemQty: batch.availableQty,
        physicalQty: item.physicalQty,
        variance,
        varianceValue: roundMoney(variance * (batch.purchaseRate || 0)),
        reason: item.reason || null,
      };
    });

    const id = `SC-${Date.now()}-${crypto.randomInt(100, 1000)}`;
    const session = {
      id,
      locationId: body.locationId,
      locationName: location.name,
      status: 'PENDING_APPROVAL',
      notes: body.notes || null,
      items: evaluatedItems,
      totalVarianceQty: evaluatedItems.reduce((s, i) => s + i.variance, 0),
      totalVarianceValue: roundMoney(evaluatedItems.reduce((s, i) => s + i.varianceValue, 0)),
      createdById: userId,
      createdAt: new Date().toISOString(),
    };

    await req.prismaTenant.systemSetting.create({
      data: { tenantId, key: `stock_count_${id}`, value: JSON.stringify(session) },
    });

    res.status(201).json({ success: true, data: session });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/inventory/stock-counts (List Physical Stock Count Sessions)
router.get('/stock-counts', requirePermission('inventory.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const settings = await req.prismaTenant.systemSetting.findMany({
      where: { tenantId, key: { startsWith: 'stock_count_' } },
      orderBy: { updatedAt: 'desc' },
    });
    const sessions = settings
      .map((s: any) => {
        try {
          return JSON.parse(s.value);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    res.json({ success: true, data: sessions });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/inventory/stock-counts/:id/approve (Approve Physical Count & Apply Adjustments Once)
router.post('/stock-counts/:id/approve', requirePermission('inventory.adjust'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const key = `stock_count_${req.params.id}`;

    const updated = await req.prismaTenant.$transaction(async (tx: any) => {
      const setting = await tx.systemSetting.findFirst({ where: { tenantId, key } });
      if (!setting) throw AppError.notFound('Stock count session not found');

      const session = JSON.parse(setting.value);
      if (session.status === 'APPROVED') {
        throw AppError.conflict('Stock count session has already been approved', 'ALREADY_APPROVED');
      }

      for (const item of session.items) {
        if (item.variance === 0) continue;
        if (item.variance < 0) {
          const decQty = Math.abs(item.variance);
          const dec = await tx.inventoryBatch.updateMany({
            where: { id: item.batchId, tenantId, availableQty: { gte: decQty } },
            data: { availableQty: { decrement: decQty } },
          });
          if (dec.count === 0) {
            throw AppError.badRequest(
              `Cannot apply negative variance of -${decQty} on batch ${item.batchNumber}`,
              'INSUFFICIENT_STOCK'
            );
          }
        } else {
          await tx.inventoryBatch.update({
            where: { id: item.batchId },
            data: { availableQty: { increment: item.variance } },
          });
        }

        await tx.inventoryLedger.create({
          data: {
            tenantId,
            productId: item.productId,
            batchId: item.batchId,
            locationId: session.locationId,
            transactionType: 'ADJUSTMENT',
            quantity: item.variance,
            referenceId: session.id,
            userId,
            notes: item.reason || `Physical stock count approval (${session.id})`,
          },
        });
      }

      const approvedSession = {
        ...session,
        status: 'APPROVED',
        approvedById: userId,
        approvedAt: new Date().toISOString(),
      };

      await tx.systemSetting.update({
        where: { id: setting.id },
        data: { value: JSON.stringify(approvedSession) },
      });

      await tx.auditLog.create({
        data: {
          tenantId,
          userId,
          action: 'STOCK_COUNT_APPROVED',
          entity: 'StockCount',
          entityId: session.id,
          after: approvedSession,
        },
      });

      return approvedSession;
    });

    res.json({ success: true, message: 'Physical stock count approved and ledger updated', data: updated });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/inventory/valuation (Authoritative Purchase & Retail Valuation by Category & Location)
router.get('/valuation', requirePermission('inventory.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const batches = await req.prismaTenant.inventoryBatch.findMany({
      where: { tenantId, availableQty: { gt: 0 } },
      include: {
        product: { include: { category: true } },
        location: { select: { id: true, name: true, type: true } },
      },
    });

    let totalPurchaseValue = 0;
    let totalRetailValue = 0;
    let activeStockValue = 0;
    let nonUsableStockValue = 0;
    const byCategory: Record<string, { category: string; units: number; purchaseValue: number }> = {};
    const byLocation: Record<string, { location: string; units: number; purchaseValue: number }> = {};
    const nowMs = Date.now();

    for (const b of batches) {
      const pVal = roundMoney(b.availableQty * (b.purchaseRate || 0));
      const rVal = roundMoney(b.availableQty * (b.sellingRate || 0));
      totalPurchaseValue = roundMoney(totalPurchaseValue + pVal);
      totalRetailValue = roundMoney(totalRetailValue + rVal);

      const isUsable = b.status === 'ACTIVE' && new Date(b.expiryDate).getTime() > nowMs;
      if (isUsable) activeStockValue = roundMoney(activeStockValue + pVal);
      else nonUsableStockValue = roundMoney(nonUsableStockValue + pVal);

      const catName = b.product?.category?.name || 'Uncategorized';
      if (!byCategory[catName]) byCategory[catName] = { category: catName, units: 0, purchaseValue: 0 };
      byCategory[catName].units += b.availableQty;
      byCategory[catName].purchaseValue = roundMoney(byCategory[catName].purchaseValue + pVal);

      const locName = b.location?.name || b.locationId;
      if (!byLocation[locName]) byLocation[locName] = { location: locName, units: 0, purchaseValue: 0 };
      byLocation[locName].units += b.availableQty;
      byLocation[locName].purchaseValue = roundMoney(byLocation[locName].purchaseValue + pVal);
    }

    res.json({
      success: true,
      data: {
        valuationMethod: 'BATCH_PURCHASE_COST',
        totalPurchaseValue,
        totalRetailValue,
        activeStockValue,
        nonUsableStockValue,
        byCategory: Object.values(byCategory),
        byLocation: Object.values(byLocation),
      },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/inventory/reorder-plan (Replenishment Plan Accounting for Pending POs)
router.get('/reorder-plan', requirePermission('inventory.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const [products, openPoItems] = await Promise.all([
      req.prismaTenant.product.findMany({
        where: { tenantId, isActive: true },
        include: {
          batches: {
            where: { status: 'ACTIVE', expiryDate: { gt: new Date() }, availableQty: { gt: 0 } },
            select: { availableQty: true },
          },
          unit: { select: { name: true } },
        },
      }),
      req.prismaTenant.purchaseOrderItem.findMany({
        where: {
          po: { tenantId, status: { in: ['DRAFT', 'SENT', 'PARTIAL'] } },
        },
        select: { productId: true, quantity: true },
      }),
    ]);

    const pendingByProduct = new Map<string, number>();
    for (const poItem of openPoItems) {
      const rem = Math.max(0, poItem.quantity || 0);
      pendingByProduct.set(poItem.productId, (pendingByProduct.get(poItem.productId) || 0) + rem);
    }

    const suggestions = products
      .map((p: any) => {
        const availableQty = p.batches.reduce((s: number, b: any) => s + b.availableQty, 0);
        const pendingPoQty = pendingByProduct.get(p.id) || 0;
        const effectiveStock = availableQty + pendingPoQty;
        const targetStock = Math.max(p.reorderLevel * 2, p.reorderLevel + 10);
        const suggestedReorderQty = effectiveStock <= p.reorderLevel ? Math.max(1, targetStock - effectiveStock) : 0;
        return {
          productId: p.id,
          name: p.name,
          code: p.code,
          unit: p.unit?.name,
          availableQty,
          pendingPoQty,
          reorderLevel: p.reorderLevel,
          suggestedReorderQty,
        };
      })
      .filter((s: any) => s.suggestedReorderQty > 0);

    res.json({ success: true, data: suggestions });
  } catch (error) {
    next(error);
  }
});

export default router;
