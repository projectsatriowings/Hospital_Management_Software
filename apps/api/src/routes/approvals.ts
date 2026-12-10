import { Router } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { prisma } from '@enterprise-hms/database';
import { authenticateToken, requireAnyPermission, requirePermission } from '../middleware/auth';
import { AppError } from '../utils/errors';

const router = Router();
router.use(authenticateToken);

export type ApprovalType =
  | 'PURCHASE_REQUEST'
  | 'LEAVE_REQUEST'
  | 'PRIVACY_REQUEST'
  | 'DISCOUNT_ABOVE_25'
  | 'REFUND'
  | 'FINANCIAL_JOURNAL';

const CreateApprovalRequestSchema = z.object({
  type: z.enum(['DISCOUNT_ABOVE_25', 'REFUND', 'FINANCIAL_JOURNAL']),
  entityId: z.string().min(1),
  amount: z.number().nonnegative().optional(),
  reason: z.string().min(3).max(500),
  metadata: z.record(z.any()).optional(),
});

const DecideApprovalSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  comments: z.string().max(500).optional(),
});

// GET /api/v1/approvals - Consolidated hospital-scoped approvals inbox
router.get(
  '/',
  requireAnyPermission([
    'approvals.view',
    'approvals.decide',
    'procurement.create_po',
    'hr.employees.manage',
    'billing.bills.edit',
    'privacy.requests.read',
  ]),
  async (req, res, next) => {
    try {
      const tenantId = req.tenantId!;
      const userId = req.user!.userId;
      const statusFilter = ((req.query.status as string) || 'ALL').toUpperCase();
      const typeFilter = ((req.query.type as string) || 'ALL').toUpperCase();
      const mineOnly = req.query.mine === 'true';

      const [prs, leaves, privacyReqs, customApprovals] = await Promise.all([
        typeFilter === 'ALL' || typeFilter === 'PURCHASE_REQUEST'
          ? req.prismaTenant.purchaseRequest
              .findMany({
                orderBy: { createdAt: 'desc' },
                take: 50,
              })
              .catch(() => [])
          : Promise.resolve([]),
        typeFilter === 'ALL' || typeFilter === 'LEAVE_REQUEST'
          ? req.prismaTenant.leaveRequest
              .findMany({
                include: {
                  employee: {
                    select: {
                      id: true,
                      userId: true,
                      firstName: true,
                      lastName: true,
                    },
                  },
                },
                orderBy: { createdAt: 'desc' },
                take: 50,
              })
              .catch(() => [])
          : Promise.resolve([]),
        typeFilter === 'ALL' || typeFilter === 'PRIVACY_REQUEST'
          ? req.prismaTenant.dataPrincipalRequest
              .findMany({
                include: { patient: { select: { firstName: true, lastName: true, mrn: true } } },
                orderBy: { createdAt: 'desc' },
                take: 50,
              })
              .catch(() => [])
          : Promise.resolve([]),
        req.prismaTenant.systemSetting
          .findMany({
            where: { tenantId, key: { startsWith: 'approval_req_' } },
            orderBy: { updatedAt: 'desc' },
          })
          .catch(() => []),
      ]);

      const items: any[] = [];

      for (const pr of prs as any[]) {
        const normStatus =
          pr.status === 'PENDING_APPROVAL' || pr.status === 'DRAFT' ? 'PENDING' : pr.status;
        items.push({
          id: pr.id,
          type: 'PURCHASE_REQUEST',
          entityId: pr.id,
          reference: pr.prNumber,
          title: `Purchase Request ${pr.prNumber}`,
          reason: pr.reason || 'Procurement requisition',
          requestedById: pr.requestedById,
          status: normStatus,
          createdAt: pr.createdAt,
          decidedAt: pr.updatedAt !== pr.createdAt ? pr.updatedAt : null,
          hospitalId: req.hospitalId || null,
        });
      }

      for (const lv of leaves as any[]) {
        items.push({
          id: lv.id,
          type: 'LEAVE_REQUEST',
          entityId: lv.id,
          reference: `${lv.employee?.firstName || ''} ${lv.employee?.lastName || ''}`.trim() || lv.employeeId,
          title: `${lv.leaveType} Leave (${new Date(lv.startDate).toLocaleDateString()} - ${new Date(lv.endDate).toLocaleDateString()})`,
          reason: lv.reason || lv.leaveType,
          requestedById: lv.employee?.userId || lv.employeeId,
          approvedById: lv.approvedById,
          status: lv.status,
          createdAt: lv.createdAt,
          hospitalId: req.hospitalId || null,
        });
      }

      for (const pr of privacyReqs as any[]) {
        const normStatus =
          pr.status === 'SUBMITTED' || pr.status === 'IN_REVIEW'
            ? 'PENDING'
            : pr.status === 'RESOLVED'
            ? 'APPROVED'
            : pr.status;
        items.push({
          id: pr.id,
          type: 'PRIVACY_REQUEST',
          entityId: pr.id,
          reference: pr.requestNumber,
          title: `DPDP ${pr.requestType} (${pr.patient?.mrn || pr.patientId})`,
          reason: pr.description || pr.requestType,
          requestedById: pr.submittedById || pr.patientId,
          approvedById: pr.resolvedById,
          status: normStatus,
          createdAt: pr.createdAt,
          decidedAt: pr.resolvedAt,
          hospitalId: req.hospitalId || null,
        });
      }

      for (const s of customApprovals as any[]) {
        try {
          const parsed = JSON.parse(s.value);
          if (req.hospitalId && parsed.hospitalId && parsed.hospitalId !== req.hospitalId) continue;
          if (typeFilter !== 'ALL' && parsed.type !== typeFilter) continue;
          items.push(parsed);
        } catch {}
      }

      const filtered = items
        .filter((it) => {
          if (statusFilter !== 'ALL' && it.status !== statusFilter) return false;
          if (mineOnly && it.requestedById !== userId) return false;
          return true;
        })
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

      res.json({ success: true, data: filtered });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/v1/approvals - Submit a new Discount >25%, Refund, or Journal approval request
router.post(
  '/',
  requireAnyPermission(['approvals.view', 'billing.bills.edit', 'billing.payments.create', 'finance.journals.post']),
  async (req, res, next) => {
    try {
      const tenantId = req.tenantId!;
      const userId = req.user!.userId;
      const body = CreateApprovalRequestSchema.parse(req.body);

      const id = `APR-${Date.now()}-${crypto.randomInt(100, 1000)}`;
      const record = {
        id,
        tenantId,
        hospitalId: req.hospitalId || null,
        type: body.type,
        entityId: body.entityId,
        reference: body.entityId,
        title: `${body.type.replace(/_/g, ' ')} Request`,
        amount: body.amount ?? null,
        reason: body.reason,
        metadata: body.metadata || {},
        requestedById: userId,
        status: 'PENDING',
        createdAt: new Date().toISOString(),
        decidedAt: null,
        approvedById: null,
        comments: null,
      };

      await prisma.systemSetting.create({
        data: { tenantId, key: `approval_req_${id}`, value: JSON.stringify(record) },
      });

      await prisma.auditLog
        .create({
          data: {
            tenantId,
            userId,
            action: 'APPROVAL_REQUEST_SUBMITTED',
            entity: 'ApprovalRequest',
            entityId: id,
            after: { type: body.type, entityId: body.entityId, amount: body.amount },
            ipAddress: req.ip,
            userAgent: req.headers['user-agent'] as string,
          },
        })
        .catch(() => {});

      res.status(201).json({ success: true, data: record });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/v1/approvals/:type/:id/decide - Transactional decision with strict Maker-Checker
router.post(
  '/:type/:id/decide',
  requirePermission('approvals.decide'),
  async (req, res, next) => {
    try {
      const tenantId = req.tenantId!;
      const userId = req.user!.userId;
      const type = req.params.type.toUpperCase() as ApprovalType;
      const id = req.params.id;
      const body = DecideApprovalSchema.parse(req.body);

      const result = await req.prismaTenant.$transaction(async (tx: any) => {
        if (type === 'PURCHASE_REQUEST') {
          const pr = await tx.purchaseRequest.findFirst({ where: { id, tenantId } });
          if (!pr) throw AppError.notFound('Purchase request not found');
          if (pr.status !== 'PENDING_APPROVAL' && pr.status !== 'DRAFT') {
            throw AppError.conflict(`Purchase request is already ${pr.status}`, 'ALREADY_DECIDED');
          }
          if (pr.requestedById && pr.requestedById === userId) {
            throw AppError.forbidden(
              'Maker-checker violation: requester cannot approve or reject their own purchase request',
              'MAKER_CHECKER_VIOLATION'
            );
          }
          const updated = await tx.purchaseRequest.update({
            where: { id: pr.id },
            data: {
              status: body.decision,
              ...(body.comments ? { reason: body.comments } : {}),
            },
          });
          return { id: updated.id, type, status: updated.status, decidedBy: userId };
        }

        if (type === 'LEAVE_REQUEST') {
          const lv = await tx.leaveRequest.findFirst({
            where: { id },
            include: { employee: { select: { userId: true } } },
          });
          if (!lv) throw AppError.notFound('Leave request not found');
          if (lv.status !== 'PENDING') {
            throw AppError.conflict(`Leave request is already ${lv.status}`, 'ALREADY_DECIDED');
          }
          if (lv.employee?.userId && lv.employee.userId === userId) {
            throw AppError.forbidden(
              'Maker-checker violation: employee cannot approve or reject their own leave request',
              'MAKER_CHECKER_VIOLATION'
            );
          }
          const updated = await tx.leaveRequest.update({
            where: { id: lv.id },
            data: { status: body.decision, approvedById: userId },
          });
          return { id: updated.id, type, status: updated.status, decidedBy: userId };
        }

        if (type === 'PRIVACY_REQUEST') {
          const pr = await tx.dataPrincipalRequest.findFirst({ where: { id, tenantId } });
          if (!pr) throw AppError.notFound('Privacy request not found');
          if (pr.status !== 'SUBMITTED' && pr.status !== 'IN_REVIEW') {
            throw AppError.conflict(`Privacy request is already ${pr.status}`, 'ALREADY_DECIDED');
          }
          if (pr.submittedById && pr.submittedById === userId) {
            throw AppError.forbidden(
              'Maker-checker violation: submitter cannot decide their own privacy request',
              'MAKER_CHECKER_VIOLATION'
            );
          }
          const updated = await tx.dataPrincipalRequest.update({
            where: { id: pr.id },
            data: {
              status: body.decision === 'APPROVED' ? 'RESOLVED' : 'REJECTED',
              resolvedById: userId,
              resolvedAt: new Date(),
              resolutionNotes: body.comments || null,
            },
          });
          return { id: updated.id, type, status: body.decision, decidedBy: userId };
        }

        if (type === 'DISCOUNT_ABOVE_25' || type === 'REFUND' || type === 'FINANCIAL_JOURNAL') {
          const setting = await prisma.systemSetting.findFirst({
            where: { tenantId, key: `approval_req_${id}` },
          });
          if (!setting) throw AppError.notFound('Approval request not found');
          const parsed = JSON.parse(setting.value);
          if (req.hospitalId && parsed.hospitalId && parsed.hospitalId !== req.hospitalId) {
            throw AppError.notFound('Approval request not found');
          }
          if (parsed.status !== 'PENDING') {
            throw AppError.conflict(`Approval request is already ${parsed.status}`, 'ALREADY_DECIDED');
          }
          if (parsed.requestedById === userId) {
            throw AppError.forbidden(
              'Maker-checker violation: requester cannot approve or reject their own request',
              'MAKER_CHECKER_VIOLATION'
            );
          }
          const updatedRecord = {
            ...parsed,
            status: body.decision,
            approvedById: userId,
            decidedAt: new Date().toISOString(),
            comments: body.comments || null,
          };
          await prisma.systemSetting.update({
            where: { id: setting.id },
            data: { value: JSON.stringify(updatedRecord) },
          });
          return updatedRecord;
        }

        throw AppError.badRequest(`Unsupported approval type: ${type}`);
      });

      await prisma.auditLog
        .create({
          data: {
            tenantId,
            userId,
            action: `APPROVAL_${body.decision}`,
            entity: 'ApprovalRequest',
            entityId: id,
            after: { type, decision: body.decision, comments: body.comments },
            ipAddress: req.ip,
            userAgent: req.headers['user-agent'] as string,
          },
        })
        .catch(() => {});

      res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
