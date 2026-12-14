import { Router } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { authenticateToken, requireModule, requirePermission } from '../middleware/auth';
import { AppError } from '../utils/errors';
import { roundMoney } from '../utils/money';
import { tryAutoPostJournal } from '../services/glPostingService';

const router = Router();

router.use(authenticateToken);
router.use(requireModule('procurement'));

function generatePrNumber(): string {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomInt(1000, 10000);
  return `PR-${dateStr}-${rand}`;
}

function generatePoNumber(): string {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomInt(1000, 10000);
  return `PO-${dateStr}-${rand}`;
}

function generateGrnNumber(): string {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomInt(1000, 10000);
  return `GRN-${dateStr}-${rand}`;
}

// =========================================================================
// VALIDATION SCHEMAS
// =========================================================================

const CreateSupplierSchema = z.object({
  name: z.string().min(1, 'Supplier name is required'),
  code: z.string().optional(),
  contactName: z.string().optional(),
  phone: z.string().optional(),
  email: z.string().email().optional(),
  address: z.string().optional(),
  taxInfo: z.string().optional(),
});

const UpdateSupplierSchema = CreateSupplierSchema.partial().extend({
  isActive: z.boolean().optional(),
});

const CreatePurchaseRequestSchema = z.object({
  branchId: z.string().optional(),
  departmentId: z.string().optional(),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']).default('MEDIUM'),
  reason: z.string().optional(),
  items: z
    .array(
      z.object({
        productId: z.string().min(1, 'Product ID is required'),
        quantity: z.number().int().positive('Quantity must be positive'),
      })
    )
    .min(1, 'At least one item is required in requisition'),
});

const ApprovePurchaseRequestSchema = z.object({
  approved: z.boolean(),
  rejectionReason: z.string().optional(),
  items: z
    .array(
      z.object({
        itemId: z.string(),
        approvedQuantity: z.number().int().min(0),
      })
    )
    .optional(),
});

const CreatePurchaseOrderSchema = z.object({
  supplierId: z.string().min(1, 'Supplier ID is required'),
  requestId: z.string().optional(),
  expectedDelivery: z.string().optional(),
  items: z
    .array(
      z.object({
        productId: z.string().min(1, 'Product ID is required'),
        quantity: z.number().int().positive(),
        unitPrice: z.number().positive(),
        taxAmount: z.number().min(0).default(0),
        discount: z.number().min(0).default(0),
      })
    )
    .min(1, 'At least one PO item is required'),
});

const CreateGoodsReceiptSchema = z.object({
  supplierId: z.string().min(1, 'Supplier ID is required'),
  purchaseOrderId: z.string().optional(),
  invoiceNumber: z.string().optional(),
  invoiceDate: z.string().optional(),
  destinationLocationId: z.string().optional(),
  items: z
    .array(
      z.object({
        productId: z.string().min(1, 'Product ID is required'),
        batchNumber: z.string().min(1, 'Batch number is required'),
        expiryDate: z.string().min(1, 'Expiry date is required'),
        quantity: z.number().int().positive(),
        purchaseRate: z.number().positive(),
        mrp: z.number().positive().optional(),
        sellingRate: z.number().positive().optional(),
        taxAmount: z.number().min(0).default(0),
      })
    )
    .min(1, 'At least one received item is required'),
});

// =========================================================================
// 1. SUPPLIERS
// =========================================================================

// GET /api/v1/procurement/suppliers
router.get('/suppliers', requirePermission('procurement.create_po'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const suppliers = await req.prismaTenant.supplier.findMany({
      where: { tenantId },
      orderBy: { name: 'asc' },
    });
    res.json({ success: true, data: suppliers });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/procurement/suppliers
router.post('/suppliers', requirePermission('procurement.create_po'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const body = CreateSupplierSchema.parse(req.body);

    const supPrefix = body.name.replace(/[^A-Za-z0-9]/g, '').slice(0, 4).toUpperCase() || 'SUP';
    const supplierCode = body.code?.trim()
      ? body.code.trim().toUpperCase()
      : `SUP-${supPrefix}-${crypto.randomInt(1000, 10000)}`;

    const supplier = await req.prismaTenant.supplier.create({
      data: {
        tenantId,
        name: body.name,
        code: supplierCode,
        contactName: body.contactName,
        phone: body.phone,
        email: body.email,
        address: body.address,
        taxInfo: body.taxInfo,
      },
    });

    res.status(201).json({ success: true, data: supplier });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/procurement/suppliers/:id
router.patch('/suppliers/:id', requirePermission('procurement.create_po'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const body = UpdateSupplierSchema.parse(req.body);

    const existing = await req.prismaTenant.supplier.findFirst({
      where: { id: req.params.id, tenantId },
    });
    if (!existing) throw AppError.notFound('Supplier not found');

    const updated = await req.prismaTenant.supplier.update({
      where: { id: existing.id },
      data: {
        name: body.name ?? existing.name,
        code: body.code ?? existing.code,
        contactName: body.contactName !== undefined ? body.contactName : existing.contactName,
        phone: body.phone !== undefined ? body.phone : existing.phone,
        email: body.email !== undefined ? body.email : existing.email,
        address: body.address !== undefined ? body.address : existing.address,
        taxInfo: body.taxInfo !== undefined ? body.taxInfo : existing.taxInfo,
        isActive: body.isActive !== undefined ? body.isActive : existing.isActive,
      },
    });

    res.json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 2. PURCHASE REQUESTS / REQUISITIONS (PR)
// =========================================================================

// GET /api/v1/procurement/requests
router.get('/requests', requirePermission('procurement.create_po'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const requests = await req.prismaTenant.purchaseRequest.findMany({
      where: { tenantId },
      include: {
        requestedBy: { select: { id: true, firstName: true, lastName: true, email: true } },
        department: true,
        branch: true,
        items: { include: { product: true } },
        purchaseOrders: true,
      },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ success: true, data: requests });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/procurement/requests
router.post('/requests', requirePermission('procurement.create_po'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const body = CreatePurchaseRequestSchema.parse(req.body);

    let branchId = body.branchId || req.branchId || (req.user as any)?.branchId;
    if (!branchId) {
      const b = await req.prismaTenant.branch.findFirst({ where: { hospital: { tenantId } } });
      branchId = b?.id;
    } else {
      const b = await req.prismaTenant.branch.findFirst({
        where: { id: branchId, hospital: { tenantId } },
      });
      if (!b) throw AppError.forbidden('Branch does not belong to your organization', 'CROSS_TENANT_REFERENCE');
    }
    if (!branchId) {
      throw AppError.badRequest('Branch context is required. You do not have a branch assigned. Please contact the system administrator to assign a branch to your account.');
    }

    for (const item of body.items) {
      const prod = await req.prismaTenant.product.findFirst({
        where: { id: item.productId, tenantId },
        select: { id: true },
      });
      if (!prod) throw AppError.notFound(`Product not found: ${item.productId}`);
    }

    const prNumber = generatePrNumber();

    const request = await req.prismaTenant.purchaseRequest.create({
      data: {
        tenantId,
        branchId,
        departmentId: body.departmentId,
        requestedById: userId,
        prNumber,
        priority: body.priority,
        reason: body.reason || 'Restock inventory requisition',
        status: 'PENDING_APPROVAL',
        items: {
          create: body.items.map((i) => ({
            productId: i.productId,
            quantity: i.quantity,
            approvedQuantity: i.quantity,
          })),
        },
      },
      include: {
        items: { include: { product: true } },
        requestedBy: { select: { id: true, firstName: true, lastName: true } },
      },
    });

    res.status(201).json({
      success: true,
      message: `Purchase Requisition ${prNumber} created`,
      data: request,
    });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/procurement/requests/:id/approve
router.patch('/requests/:id/approve', requirePermission('procurement.create_po'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const body = ApprovePurchaseRequestSchema.parse(req.body);

    const updated = await req.prismaTenant.$transaction(async (tx: any) => {
      const pr = await tx.purchaseRequest.findFirst({
        where: { id: req.params.id, tenantId },
        include: { items: true },
      });

      if (!pr) throw AppError.notFound('Purchase request not found');
      if (pr.status !== 'PENDING_APPROVAL' && pr.status !== 'DRAFT') {
        throw AppError.badRequest(
          `Purchase request in status "${pr.status}" cannot be approved or rejected`,
          'INVALID_STATUS_TRANSITION'
        );
      }

      if (body.items && body.items.length > 0) {
        const prItemIds = new Set(pr.items.map((x: any) => x.id));
        for (const it of body.items) {
          if (!prItemIds.has(it.itemId)) {
            throw AppError.badRequest(`Item ${it.itemId} does not belong to purchase request ${pr.prNumber}`);
          }
          await tx.purchaseRequestItem.update({
            where: { id: it.itemId },
            data: { approvedQuantity: it.approvedQuantity },
          });
        }
      }

      const result = await tx.purchaseRequest.update({
        where: { id: pr.id },
        data: {
          status: body.approved ? 'APPROVED' : 'REJECTED',
          reason: body.rejectionReason || pr.reason,
        },
        include: { items: { include: { product: true } } },
      });

      await tx.auditLog.create({
        data: {
          tenantId,
          userId: req.user?.userId,
          action: body.approved ? 'PURCHASE_REQUEST_APPROVED' : 'PURCHASE_REQUEST_REJECTED',
          entity: 'PurchaseRequest',
          entityId: pr.id,
          after: { status: result.status, prNumber: pr.prNumber },
          ipAddress: req.ip,
          userAgent: req.headers['user-agent'] as string,
        },
      });

      return result;
    });

    res.json({
      success: true,
      message: body.approved ? 'Purchase requisition approved' : 'Purchase requisition rejected',
      data: updated,
    });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 3. PURCHASE ORDERS (PO)
// =========================================================================

// GET /api/v1/procurement/orders
router.get('/orders', requirePermission('procurement.create_po'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const orders = await req.prismaTenant.purchaseOrder.findMany({
      where: { tenantId },
      include: {
        supplier: true,
        request: true,
        createdBy: { select: { id: true, firstName: true, lastName: true } },
        items: { include: { product: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ success: true, data: orders });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/procurement/orders
router.post('/orders', requirePermission('procurement.create_po'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const body = CreatePurchaseOrderSchema.parse(req.body);

    const po = await req.prismaTenant.$transaction(async (tx: any) => {
      const supplier = await tx.supplier.findFirst({
        where: { id: body.supplierId, tenantId, isActive: true },
      });
      if (!supplier) throw AppError.notFound('Active supplier not found in your organization');

      if (body.requestId) {
        const pr = await tx.purchaseRequest.findFirst({
          where: { id: body.requestId, tenantId },
        });
        if (!pr) throw AppError.notFound('Purchase request not found');
        if (pr.status !== 'APPROVED') {
          throw AppError.badRequest(
            `Purchase request must be APPROVED before issuing PO (current: ${pr.status})`,
            'INVALID_STATUS_TRANSITION'
          );
        }
      }

      let totalAmount = 0;
      const itemsData = [];
      for (const i of body.items) {
        const prod = await tx.product.findFirst({
          where: { id: i.productId, tenantId },
          select: { id: true },
        });
        if (!prod) throw AppError.notFound(`Product not found: ${i.productId}`);

        const lineTotal = Math.max(0, roundMoney(i.quantity * i.unitPrice + i.taxAmount - i.discount));
        totalAmount = roundMoney(totalAmount + lineTotal);
        itemsData.push({
          productId: i.productId,
          quantity: i.quantity,
          unitPrice: roundMoney(i.unitPrice),
          taxAmount: roundMoney(i.taxAmount),
          discount: roundMoney(i.discount),
          lineTotal,
        });
      }

      const poNumber = generatePoNumber();
      const createdPo = await tx.purchaseOrder.create({
        data: {
          tenantId,
          supplierId: body.supplierId,
          requestId: body.requestId,
          poNumber,
          status: 'SENT',
          expectedDelivery: body.expectedDelivery ? new Date(body.expectedDelivery) : undefined,
          totalAmount,
          createdById: userId,
          items: {
            create: itemsData,
          },
        },
        include: {
          supplier: true,
          items: { include: { product: true } },
        },
      });

      if (body.requestId) {
        await tx.purchaseRequest.update({
          where: { id: body.requestId },
          data: { status: 'PO_CREATED' },
        });
      }

      return createdPo;
    });

    res.status(201).json({
      success: true,
      message: `Purchase Order ${po.poNumber} issued to supplier`,
      data: po,
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/procurement/orders/:id/cancel
router.post('/orders/:id/cancel', requirePermission('procurement.create_po'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const po = await req.prismaTenant.purchaseOrder.findFirst({
      where: { id: req.params.id, tenantId },
    });
    if (!po) throw AppError.notFound('Purchase Order not found');
    if (po.status === 'COMPLETED' || po.status === 'CANCELLED' || po.status === 'PARTIAL') {
      throw AppError.badRequest(`Cannot cancel PO in status "${po.status}"`, 'INVALID_STATUS_TRANSITION');
    }
    const existingGrnLog = await req.prismaTenant.auditLog.findFirst({
      where: { tenantId, action: 'PO_GOODS_RECEIVED', entity: 'PurchaseOrder', entityId: po.id },
      select: { id: true },
    });
    if (existingGrnLog) {
      throw AppError.badRequest('Cannot cancel PO that already has recorded goods receipts', 'INVALID_STATUS_TRANSITION');
    }

    const updated = await req.prismaTenant.purchaseOrder.update({
      where: { id: po.id },
      data: { status: 'CANCELLED' },
    });

    res.json({ success: true, message: `Purchase Order ${po.poNumber} cancelled`, data: updated });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 4. GOODS RECEIVED NOTE (GRN) & PHARMACY BATCH RESTOCKING
// =========================================================================

// GET /api/v1/procurement/goods-receipts
router.get('/goods-receipts', requirePermission('procurement.receive_grn'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const receipts = await req.prismaTenant.goodsReceipt.findMany({
      where: { tenantId },
      include: {
        supplier: true,
        receivedBy: { select: { id: true, firstName: true, lastName: true } },
        items: { include: { product: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ success: true, data: receipts });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/procurement/goods-receipts (Transactional GRN + InventoryBatch + Ledger + PO status)
router.post('/goods-receipts', requirePermission('procurement.receive_grn'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const body = CreateGoodsReceiptSchema.parse(req.body);

    const invoiceNumber = body.invoiceNumber || generateGrnNumber();
    const invoiceDate = body.invoiceDate ? new Date(body.invoiceDate) : new Date();

    const outcome = await req.prismaTenant.$transaction(async (tx: any) => {
      const supplier = await tx.supplier.findFirst({
        where: { id: body.supplierId, tenantId },
      });
      if (!supplier) throw AppError.notFound('Supplier not found in your organization');

      let linkedPo: any = null;
      if (body.purchaseOrderId) {
        linkedPo = await tx.purchaseOrder.findFirst({
          where: { id: body.purchaseOrderId, tenantId },
          include: { items: true },
        });
        if (!linkedPo) throw AppError.notFound('Purchase Order not found');
        if (linkedPo.supplierId !== body.supplierId) {
          throw AppError.badRequest('Supplier does not match the linked Purchase Order');
        }
        if (linkedPo.status === 'CANCELLED' || linkedPo.status === 'COMPLETED') {
          throw AppError.badRequest(
            `Cannot receive goods against PO in status "${linkedPo.status}"`,
            'INVALID_STATUS_TRANSITION'
          );
        }
      }

      let locationId = body.destinationLocationId;
      if (locationId) {
        const loc = await tx.inventoryLocation.findFirst({
          where: { id: locationId, tenantId },
        });
        if (!loc) throw AppError.notFound('Destination inventory location not found');
      } else {
        const loc =
          (await tx.inventoryLocation.findFirst({ where: { tenantId, type: 'PHARMACY' } })) ||
          (await tx.inventoryLocation.findFirst({ where: { tenantId } }));
        locationId = loc?.id;
      }

      if (!locationId) {
        const branch = await tx.branch.findFirst({ where: { hospital: { tenantId } } });
        if (!branch) throw AppError.badRequest('No hospital branch found for creating default inventory location');

        const newLoc = await tx.inventoryLocation.create({
          data: {
            tenantId,
            hospitalId: branch.hospitalId,
            branchId: branch.id,
            name: 'Central Inpatient & Outpatient Pharmacy',
            type: 'PHARMACY',
            isActive: true,
          },
        });
        locationId = newLoc.id;
      }

      let totalAmount = 0;
      const receiptItemsData = [];
      for (const i of body.items) {
        const prod = await tx.product.findFirst({
          where: { id: i.productId, tenantId },
          select: { id: true },
        });
        if (!prod) throw AppError.notFound(`Product not found: ${i.productId}`);

        const exp = new Date(i.expiryDate);
        if (Number.isNaN(exp.getTime())) {
          throw AppError.badRequest(`Invalid expiry date for batch ${i.batchNumber}`);
        }
        if (exp.getTime() <= Date.now()) {
          throw AppError.badRequest(`Cannot receive expired batch ${i.batchNumber}`, 'EXPIRED_BATCH_NOT_ALLOWED');
        }

        const lineTotal = roundMoney(i.quantity * i.purchaseRate + i.taxAmount);
        totalAmount = roundMoney(totalAmount + lineTotal);
        receiptItemsData.push({
          productId: i.productId,
          batchNumber: i.batchNumber,
          expiryDate: exp,
          quantity: i.quantity,
          purchaseRate: roundMoney(i.purchaseRate),
          mrp: roundMoney(i.mrp || i.sellingRate || i.purchaseRate * 1.25),
          sellingRate: roundMoney(i.sellingRate || i.mrp || i.purchaseRate * 1.25),
          taxAmount: roundMoney(i.taxAmount),
          totalAmount: lineTotal,
        });
      }

      const receipt = await tx.goodsReceipt.create({
        data: {
          tenantId,
          supplierId: body.supplierId,
          invoiceNumber,
          invoiceDate,
          totalAmount,
          status: 'COMPLETED',
          receivedById: userId,
          items: {
            create: receiptItemsData,
          },
        },
        include: {
          supplier: true,
          items: { include: { product: true } },
        },
      });

      const createdBatches = [];
      for (const item of receiptItemsData) {
        const batch = await tx.inventoryBatch.upsert({
          where: {
            productId_locationId_batchNumber: {
              productId: item.productId,
              locationId: locationId!,
              batchNumber: item.batchNumber,
            },
          },
          update: {
            availableQty: { increment: item.quantity },
            purchaseRate: item.purchaseRate,
            mrp: item.mrp,
            sellingRate: item.sellingRate,
            expiryDate: item.expiryDate,
            status: 'ACTIVE',
          },
          create: {
            tenantId,
            productId: item.productId,
            locationId: locationId!,
            batchNumber: item.batchNumber,
            expiryDate: item.expiryDate,
            purchaseRate: item.purchaseRate,
            mrp: item.mrp,
            sellingRate: item.sellingRate,
            availableQty: item.quantity,
            supplierId: body.supplierId,
            status: 'ACTIVE',
          },
          include: { product: true, location: true },
        });

        await tx.inventoryLedger.create({
          data: {
            tenantId,
            productId: item.productId,
            batchId: batch.id,
            locationId: locationId!,
            transactionType: 'PURCHASE',
            quantity: item.quantity,
            referenceId: receipt.id,
            userId,
            notes: `GRN ${invoiceNumber} received from ${receipt.supplier.name}${linkedPo ? ` (PO ${linkedPo.poNumber})` : ''}`,
          },
        });

        createdBatches.push(batch);
      }

      if (linkedPo) {
        const priorLogs = await tx.auditLog.findMany({
          where: {
            tenantId,
            action: 'PO_GOODS_RECEIVED',
            entity: 'PurchaseOrder',
            entityId: linkedPo.id,
          },
          select: { after: true },
        });
        const receivedByProduct = new Map<string, number>();
        for (const log of priorLogs) {
          const priorItems = Array.isArray((log.after as any)?.items) ? (log.after as any).items : [];
          for (const pi of priorItems) {
            receivedByProduct.set(
              pi.productId,
              (receivedByProduct.get(pi.productId) || 0) + Number(pi.quantity || 0)
            );
          }
        }
        for (const it of receiptItemsData) {
          const poItem = linkedPo.items.find((p: any) => p.productId === it.productId);
          if (!poItem) {
            throw AppError.badRequest(
              `Product ${it.productId} is not part of Purchase Order ${linkedPo.poNumber}`,
              'PO_ITEM_MISMATCH'
            );
          }
          const newTotalReceived = (receivedByProduct.get(it.productId) || 0) + it.quantity;
          if (newTotalReceived > poItem.quantity) {
            throw AppError.badRequest(
              `Over-receipt not allowed for product ${it.productId}: ordered ${poItem.quantity}, total received would be ${newTotalReceived}`,
              'OVER_RECEIPT_NOT_ALLOWED'
            );
          }
          receivedByProduct.set(it.productId, newTotalReceived);
        }
        const fullyReceived = linkedPo.items.every(
          (poItem: any) => (receivedByProduct.get(poItem.productId) || 0) >= poItem.quantity
        );
        await tx.purchaseOrder.update({
          where: { id: linkedPo.id },
          data: { status: fullyReceived ? 'COMPLETED' : 'PARTIAL' },
        });
      }

      await tryAutoPostJournal(tx, {
        tenantId,
        userId,
        eventType: 'GRN_RECEIVED',
        sourceModule: 'PROCUREMENT',
        sourceRefId: receipt.id,
        amount: totalAmount,
        description: `Goods Receipt ${invoiceNumber}`,
      });

      if (linkedPo) {
        await tx.auditLog.create({
          data: {
            tenantId,
            userId,
            action: 'PO_GOODS_RECEIVED',
            entity: 'PurchaseOrder',
            entityId: linkedPo.id,
            after: {
              grnId: receipt.id,
              invoiceNumber,
              items: receiptItemsData.map((it) => ({
                productId: it.productId,
                quantity: it.quantity,
              })),
            },
          },
        });
      }

      return { receipt, locationId, createdBatches };
    }, { timeout: 20000 });

    res.status(201).json({
      success: true,
      message: `Goods Received Note ${invoiceNumber} completed; ${outcome.createdBatches.length} batch(es) restocked to ${outcome.createdBatches[0]?.location?.name || 'Inventory'}`,
      data: {
        ...outcome.receipt,
        receipt: outcome.receipt,
        destinationLocationId: outcome.locationId,
        batches: outcome.createdBatches,
      },
    });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 5. 3-WAY MATCH & SUMMARY
// =========================================================================

// GET /api/v1/procurement/match-summary/:poId
router.get('/match-summary/:poId', requirePermission('procurement.create_po'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const po = await req.prismaTenant.purchaseOrder.findFirst({
      where: { id: req.params.poId, tenantId },
      include: {
        supplier: true,
        request: { include: { items: true } },
        items: { include: { product: true } },
      },
    });

    if (!po) throw AppError.notFound('Purchase Order not found');

    const grns = await req.prismaTenant.goodsReceipt.findMany({
      where: { tenantId, supplierId: po.supplierId },
      include: { items: { include: { product: true } } },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });

    res.json({
      success: true,
      data: {
        purchaseOrder: po,
        purchaseRequest: po.request,
        goodsReceipts: grns,
        threeWayMatchVerified: po.status === 'COMPLETED',
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/procurement/requests/:id/reject (Reject Purchase Requisition)
router.post('/requests/:id/reject', requirePermission('procurement.create_po'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const { reason } = req.body;
    if (!reason || String(reason).trim().length < 3) {
      throw AppError.badRequest('Rejection reason is required');
    }

    const pr = await req.prismaTenant.purchaseRequest.findFirst({
      where: { id: req.params.id, tenantId },
    });
    if (!pr) throw AppError.notFound('Purchase requisition not found');
    if (pr.status === 'APPROVED' || pr.status === 'REJECTED') {
      throw AppError.badRequest(`Cannot reject requisition with status ${pr.status}`);
    }

    const updated = await req.prismaTenant.purchaseRequest.update({
      where: { id: pr.id },
      data: { status: 'REJECTED', reason },
    });

    await req.prismaTenant.auditLog.create({
      data: {
        tenantId,
        userId,
        action: 'PR_REJECTED',
        entity: 'PurchaseRequest',
        entityId: pr.id,
        after: { status: 'REJECTED', reason },
      },
    });

    res.json({ success: true, message: 'Purchase requisition rejected', data: updated });
  } catch (error) {
    next(error);
  }
});

const CreateSupplierReturnSchema = z.object({
  supplierId: z.string().min(1),
  batchId: z.string().min(1),
  quantity: z.number().int().positive('Return quantity must be greater than zero'),
  classification: z.enum(['DAMAGED', 'EXPIRED', 'QUALITY_REJECT', 'EXCESS']).default('DAMAGED'),
  reason: z.string().min(3, 'Return reason is required'),
  grnId: z.string().optional(),
  creditNoteRef: z.string().optional(),
});

// GET /api/v1/procurement/returns (List Supplier Returns)
router.get('/returns', requirePermission('procurement.create_po'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const settings = await req.prismaTenant.systemSetting.findMany({
      where: { tenantId, key: { startsWith: 'sup_return_' } },
      orderBy: { updatedAt: 'desc' },
    });
    const returns = settings
      .map((s: any) => {
        try {
          return JSON.parse(s.value);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    res.json({ success: true, data: returns });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/procurement/returns (Create Supplier Return Request)
router.post('/returns', requirePermission('procurement.create_po'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const body = CreateSupplierReturnSchema.parse(req.body);

    const [supplier, batch] = await Promise.all([
      req.prismaTenant.supplier.findFirst({ where: { id: body.supplierId, tenantId } }),
      req.prismaTenant.inventoryBatch.findFirst({
        where: { id: body.batchId, tenantId },
        include: { product: { select: { id: true, name: true, code: true } } },
      }),
    ]);
    if (!supplier) throw AppError.notFound('Supplier not found');
    if (!batch) throw AppError.notFound('Inventory batch not found');
    if (batch.availableQty < body.quantity) {
      throw AppError.badRequest(
        `Requested return quantity (${body.quantity}) exceeds batch available quantity (${batch.availableQty})`
      );
    }

    const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const returnNumber = `SRN-${dateStr}-${crypto.randomInt(1000, 10000)}`;
    const record = {
      id: returnNumber,
      returnNumber,
      supplierId: supplier.id,
      supplierName: supplier.name,
      batchId: batch.id,
      batchNumber: batch.batchNumber,
      productId: batch.productId,
      productName: batch.product?.name,
      locationId: batch.locationId,
      quantity: body.quantity,
      unitCost: roundMoney(batch.purchaseRate || 0),
      totalReturnValue: roundMoney(body.quantity * (batch.purchaseRate || 0)),
      classification: body.classification,
      reason: body.reason,
      grnId: body.grnId || null,
      creditNoteRef: body.creditNoteRef || null,
      status: 'PENDING_APPROVAL',
      createdById: userId,
      createdAt: new Date().toISOString(),
    };

    await req.prismaTenant.systemSetting.create({
      data: { tenantId, key: `sup_return_${returnNumber}`, value: JSON.stringify(record) },
    });

    res.status(201).json({ success: true, data: record });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/procurement/returns/:id/approve (Approve Supplier Return & Deduct Stock Atomically)
router.patch('/returns/:id/approve', requirePermission('procurement.create_po'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const key = `sup_return_${req.params.id}`;

    const approved = await req.prismaTenant.$transaction(async (tx: any) => {
      const setting = await tx.systemSetting.findFirst({ where: { tenantId, key } });
      if (!setting) throw AppError.notFound('Supplier return not found');

      const record = JSON.parse(setting.value);
      if (record.status === 'APPROVED') {
        throw AppError.conflict('Supplier return has already been approved', 'ALREADY_APPROVED');
      }

      const dec = await tx.inventoryBatch.updateMany({
        where: { id: record.batchId, tenantId, availableQty: { gte: record.quantity } },
        data: { availableQty: { decrement: record.quantity } },
      });
      if (dec.count === 0) {
        throw AppError.badRequest(
          `Insufficient stock on batch ${record.batchNumber} to complete supplier return`,
          'INSUFFICIENT_STOCK'
        );
      }

      const ledger = await tx.inventoryLedger.create({
        data: {
          tenantId,
          productId: record.productId,
          batchId: record.batchId,
          locationId: record.locationId,
          transactionType: 'RETURN',
          quantity: -record.quantity,
          referenceId: record.returnNumber,
          userId,
          notes: `Supplier Return (${record.classification}): ${record.reason}`,
        },
      });

      const updated = {
        ...record,
        status: 'APPROVED',
        ledgerId: ledger.id,
        approvedById: userId,
        approvedAt: new Date().toISOString(),
      };

      await tx.systemSetting.update({
        where: { id: setting.id },
        data: { value: JSON.stringify(updated) },
      });

      await tx.auditLog.create({
        data: {
          tenantId,
          userId,
          action: 'SUPPLIER_RETURN_APPROVED',
          entity: 'SupplierReturn',
          entityId: record.returnNumber,
          after: updated,
        },
      });

      return updated;
    });

    res.json({ success: true, message: 'Supplier return approved and stock deducted', data: approved });
  } catch (error) {
    next(error);
  }
});

export default router;
