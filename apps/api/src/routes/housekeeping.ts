import { Router } from 'express';
import { z } from 'zod';
import { authenticateToken, requireModule, requirePermission } from '../middleware/auth';
import { AppError } from '../utils/errors';
import { invalidateAnalyticsCache } from '../services/analyticsService';
import { invalidateTenantCache } from '../utils/tenantCache';

const router = Router();

router.use(authenticateToken);
router.use(requireModule('housekeeping'));

/**
 * A bed waiting for cleaning is ready again once no cleaning task for it is still open.
 * Returns whether the bed was made AVAILABLE.
 */
async function releaseCleanedBed(tx: any, tenantId: string, bedId: string | null): Promise<boolean> {
  if (!bedId) return false;
  const stillOpen = await tx.housekeepingTask.count({
    where: { tenantId, locationRef: bedId, status: { in: ['REQUESTED', 'ASSIGNED', 'IN_PROGRESS'] } },
  });
  if (stillOpen > 0) return false;
  const released = await tx.bed.updateMany({
    where: { id: bedId, status: 'CLEANING' },
    data: { status: 'AVAILABLE' },
  });
  return released.count > 0;
}

const CreateTaskSchema = z.object({
  locationRef: z.string().min(1, 'Location reference is required'),
  locationType: z.enum(['WARD', 'ROOM', 'OT', 'ICU', 'AREA', 'BED']).default('BED'),
  taskType: z.enum(['ROUTINE', 'TERMINAL', 'SPILL']).default('TERMINAL'),
  priority: z.enum(['LOW', 'NORMAL', 'HIGH', 'URGENT']).default('NORMAL'),
  assignedToId: z.string().optional(),
  branchId: z.string().optional(),
});

const AssignTaskSchema = z.object({
  assignedToId: z.string().min(1, 'Assigned user ID is required'),
});

// GET /api/v1/housekeeping/tasks
router.get('/tasks', requirePermission('housekeeping.tasks.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { status, taskType, priority, locationType } = req.query;
    const where: any = { tenantId };
    if (status) where.status = String(status);
    if (taskType) where.taskType = String(taskType);
    if (priority) where.priority = String(priority);
    if (locationType) where.locationType = String(locationType);

    const tasks = await req.prismaTenant.housekeepingTask.findMany({
      where,
      include: {
        branch: { select: { id: true, name: true } },
        assignedTo: { select: { id: true, firstName: true, lastName: true, email: true } },
      },
      orderBy: [
        { priority: 'desc' },
        { requestedTime: 'desc' },
      ],
    });

    const locationRefs = Array.from(
      new Set(tasks.map((t: any) => t.locationRef).filter((ref: any) => typeof ref === 'string' && ref.length > 0))
    );
    const [beds, theatres, wards, rooms] =
      locationRefs.length > 0
        ? await Promise.all([
            req.prismaTenant.bed
              .findMany({
                where: { id: { in: locationRefs } },
                include: { ward: { select: { id: true, name: true } } },
              })
              .catch(() => []),
            req.prismaTenant.operatingTheatre
              .findMany({
                where: { id: { in: locationRefs } },
                select: { id: true, name: true, code: true },
              })
              .catch(() => []),
            req.prismaTenant.ward
              .findMany({
                where: { id: { in: locationRefs } },
                select: { id: true, name: true },
              })
              .catch(() => []),
            req.prismaTenant.room
              .findMany({
                where: { id: { in: locationRefs } },
                include: { ward: { select: { name: true } } },
              })
              .catch(() => []),
          ])
        : [[], [], [], []];
    const bedMap = new Map<string, any>(beds.map((b: any) => [b.id, b]));
    const otMap = new Map<string, any>(theatres.map((ot: any) => [ot.id, ot]));
    const wardMap = new Map<string, any>(wards.map((w: any) => [w.id, w]));
    const roomMap = new Map<string, any>(rooms.map((r: any) => [r.id, r]));
    const enrichedTasks = tasks.map((t: any) => {
      const bed = bedMap.get(t.locationRef);
      const ot = otMap.get(t.locationRef);
      const ward = wardMap.get(t.locationRef);
      const room = roomMap.get(t.locationRef);
      const isUuid = typeof t.locationRef === 'string' && /^[0-9a-f-]{36}$/i.test(t.locationRef);
      const locationLabel = bed
        ? `${bed.bedNumber}${bed.ward?.name ? ` (${bed.ward.name})` : ''}`
        : ot
          ? `OT: ${ot.name}${ot.code ? ` (${ot.code})` : ''}`
          : room
            ? `Room ${room.roomNumber}${room.ward?.name ? ` (${room.ward.name})` : ''}`
            : ward
              ? `Ward: ${ward.name}`
              : isUuid
                ? `${t.locationType || 'Facility'} Unit`
                : t.locationRef;
      return {
        ...t,
        bedNumber: bed?.bedNumber || null,
        bedStatus: bed?.status || null,
        wardName: bed?.ward?.name || ward?.name || room?.ward?.name || null,
        locationLabel,
      };
    });

    res.json({ success: true, data: enrichedTasks });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/housekeeping/tasks
router.post('/tasks', requirePermission('housekeeping.tasks.create'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const data = CreateTaskSchema.parse(req.body);

    let branchId = data.branchId || req.branchId;
    if (!branchId) {
      const b = await req.prismaTenant.branch.findFirst();
      branchId = b?.id;
    }
    if (!branchId) {
      throw AppError.badRequest('Branch is required');
    }

    if (data.taskType === 'TERMINAL' && data.locationRef) {
      const targetBed = await req.prismaTenant.bed.findFirst({
        where: { id: data.locationRef },
        select: { id: true, status: true, bedNumber: true },
      });
      if (targetBed && targetBed.status === 'OCCUPIED') {
        throw AppError.conflict(
          `Bed ${targetBed.bedNumber} is still OCCUPIED. Finalize patient discharge before starting terminal cleaning.`,
          'TERMINAL_REQUIRES_DISCHARGE'
        );
      }
    }

    const task = await req.prismaTenant.housekeepingTask.create({
      data: {
        tenantId,
        branchId,
        locationRef: data.locationRef,
        locationType: data.locationType,
        taskType: data.taskType,
        priority: data.priority,
        assignedToId: data.assignedToId,
        status: data.assignedToId ? 'ASSIGNED' : 'REQUESTED',
      },
      include: {
        assignedTo: { select: { id: true, firstName: true, lastName: true } },
      },
    });

    res.status(201).json({ success: true, data: task });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/housekeeping/tasks/:id/assign
router.patch('/tasks/:id/assign', requirePermission('housekeeping.tasks.update'), async (req, res, next) => {
  try {
    const data = AssignTaskSchema.parse(req.body);

    const task = await req.prismaTenant.housekeepingTask.update({
      where: { id: req.params.id },
      data: {
        assignedToId: data.assignedToId,
        status: 'ASSIGNED',
      },
      include: {
        assignedTo: { select: { id: true, firstName: true, lastName: true } },
      },
    });

    res.json({ success: true, data: task });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/housekeeping/tasks/:id/start
router.patch('/tasks/:id/start', requirePermission('housekeeping.tasks.update'), async (req, res, next) => {
  try {
    const task = await req.prismaTenant.housekeepingTask.update({
      where: { id: req.params.id },
      data: { status: 'IN_PROGRESS' },
      include: {
        assignedTo: { select: { id: true, firstName: true, lastName: true } },
      },
    });

    res.json({ success: true, data: task });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/housekeeping/tasks/:id/complete
router.patch('/tasks/:id/complete', requirePermission('housekeeping.tasks.update'), async (req, res, next) => {
  try {
    const task = await req.prismaTenant.housekeepingTask.findUnique({
      where: { id: req.params.id },
    });

    if (!task) {
      throw AppError.notFound('Housekeeping task not found');
    }

    const { updatedTask, bedUpdated } = await req.prismaTenant.$transaction(async (tx: any) => {
      const completed = await tx.housekeepingTask.update({
        where: { id: task.id },
        data: {
          status: 'COMPLETED',
          completedTime: new Date(),
        },
        include: {
          assignedTo: { select: { id: true, firstName: true, lastName: true } },
        },
      });
      return { updatedTask: completed, bedUpdated: await releaseCleanedBed(tx, req.tenantId!, task.locationRef) };
    });
    if (bedUpdated) {
      invalidateAnalyticsCache(req.tenantId!);
      void invalidateTenantCache(req.tenantId!, 'dashboard:sidebar-badges');
    }

    res.json({
      success: true,
      data: updatedTask,
      bedStatusUpdated: bedUpdated,
      message: bedUpdated
        ? 'Housekeeping task completed and Bed marked AVAILABLE'
        : 'Housekeeping task completed successfully',
    });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/housekeeping/tasks/:id/verify
router.patch('/tasks/:id/verify', requirePermission('housekeeping.tasks.update'), async (req, res, next) => {
  try {
    const existing = await req.prismaTenant.housekeepingTask.findFirst({ where: { id: req.params.id } });
    if (!existing) throw AppError.notFound('Housekeeping task not found');
    if (!existing.assignedToId) {
      throw AppError.badRequest(
        'Cannot verify an unassigned housekeeping task. Assign a staff member first.',
        'ASSIGNEE_REQUIRED'
      );
    }
    const { task, bedUpdated } = await req.prismaTenant.$transaction(async (tx: any) => {
      const verified = await tx.housekeepingTask.update({
        where: { id: existing.id },
        data: { status: 'VERIFIED' },
        include: {
          assignedTo: { select: { id: true, firstName: true, lastName: true } },
        },
      });
      return { task: verified, bedUpdated: await releaseCleanedBed(tx, req.tenantId!, existing.locationRef) };
    });
    if (bedUpdated) {
      invalidateAnalyticsCache(req.tenantId!);
      void invalidateTenantCache(req.tenantId!, 'dashboard:sidebar-badges');
    }

    res.json({ success: true, data: task });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/housekeeping/stats
router.get('/stats', requirePermission('housekeeping.tasks.read'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const [total, requested, assigned, inProgress, completed, verified] = await Promise.all([
      req.prismaTenant.housekeepingTask.count({ where: { tenantId } }),
      req.prismaTenant.housekeepingTask.count({ where: { tenantId, status: 'REQUESTED' } }),
      req.prismaTenant.housekeepingTask.count({ where: { tenantId, status: 'ASSIGNED' } }),
      req.prismaTenant.housekeepingTask.count({ where: { tenantId, status: 'IN_PROGRESS' } }),
      req.prismaTenant.housekeepingTask.count({ where: { tenantId, status: 'COMPLETED' } }),
      req.prismaTenant.housekeepingTask.count({ where: { tenantId, status: 'VERIFIED' } }),
    ]);

    res.json({
      success: true,
      data: {
        total,
        requested,
        assigned,
        inProgress,
        completed,
        verified,
      },
    });
  } catch (error) {
    next(error);
  }
});

export default router;
