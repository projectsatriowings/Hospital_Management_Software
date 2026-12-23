import { Router } from 'express';
import { z } from 'zod';
import { authenticateToken, requireAnyPermission, requirePermission } from '../middleware/auth';
import { AppError } from '../utils/errors';

const router = Router();
router.use(authenticateToken);

const ACTIVE_ASSESSMENT_STATUSES = [
  'UNASSIGNED',
  'NURSE_ASSIGNED',
  'VITALS_PENDING',
  'VITALS_IN_PROGRESS',
  'HANDOVER_PENDING',
];

const VitalsPayloadSchema = z.object({
  bpSystolic: z.coerce.number().int().min(30).max(350).nullable().optional(),
  bpDiastolic: z.coerce.number().int().min(20).max(250).nullable().optional(),
  pulseRate: z.coerce.number().int().min(20).max(300).nullable().optional(),
  heartRate: z.coerce.number().int().min(20).max(300).nullable().optional(),
  temperature: z.coerce.number().min(25).max(115).nullable().optional(),
  temperatureUnit: z.enum(['C', 'F']).optional().default('C'),
  spo2: z.coerce.number().min(30).max(100).nullable().optional(),
  respiratoryRate: z.coerce.number().int().min(4).max(80).nullable().optional(),
  heightCm: z.coerce.number().min(20).max(300).nullable().optional(),
  weightKg: z.coerce.number().min(0.5).max(500).nullable().optional(),
  chiefComplaints: z.string().max(4000).nullable().optional(),
  nurseNotes: z.string().max(4000).nullable().optional(),
  customVitalsJson: z.record(z.any()).nullable().optional(),
});

function withBpGuard<T extends z.ZodRawShape>(schema: z.ZodObject<T>) {
  return schema
    .refine(
      (v: any) =>
        v.bpSystolic === undefined ||
        v.bpSystolic === null ||
        v.bpDiastolic === undefined ||
        v.bpDiastolic === null ||
        v.bpSystolic > v.bpDiastolic,
      { message: 'Systolic blood pressure must be greater than diastolic blood pressure' }
    )
    .refine(
      (v: any) =>
        v.temperature === undefined ||
        v.temperature === null ||
        (v.temperatureUnit === 'F'
          ? v.temperature >= 77 && v.temperature <= 115
          : v.temperature >= 25 && v.temperature <= 45),
      {
        message:
          'Temperature is outside valid clinical range (25–45 °C or 77–115 °F)',
      }
    )
    .refine(
      (v: any) =>
        v.temperature === undefined ||
        v.temperature === null ||
        v.temperatureUnit === 'F' ||
        (v.temperature >= 25 && v.temperature <= 45),
      { message: 'Temperature in °C must be between 25 and 45 (switch unit to °F for Fahrenheit)' }
    );
}

async function getActiveConfigSnapshot(prismaTenant: any, tenantId: string, departmentId?: string | null) {
  const fields = await prismaTenant.vitalsConfigField.findMany({
    where: {
      tenantId,
      isActive: true,
      ...(departmentId
        ? { OR: [{ departmentId: null }, { departmentId }] }
        : {}),
    },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
  });
  return fields;
}

async function getEligibleNursesWithWorkload(
  prismaTenant: any,
  tenantId: string,
  branchId?: string | null,
  departmentId?: string | null
) {
  const nurses = await prismaTenant.user.findMany({
    where: {
      tenantId,
      isActive: true,
      roles: { some: { role: { name: 'Nurse' } } },
    },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      isActive: true,
      staffRecord: {
        select: { branchId: true, departmentId: true },
      },
    },
    orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
  });

  const activeRows = await prismaTenant.patientVitalsAssessment.findMany({
    where: {
      tenantId,
      assignedNurseId: { not: null },
      status: { in: ACTIVE_ASSESSMENT_STATUSES },
    },
    select: { assignedNurseId: true },
  });

  const countMap = new Map<string, number>();
  for (const row of activeRows) {
    if (row.assignedNurseId) {
      countMap.set(row.assignedNurseId, (countMap.get(row.assignedNurseId) ?? 0) + 1);
    }
  }

  return nurses
    .filter((n: any) => !branchId || !n.staffRecord?.branchId || n.staffRecord.branchId === branchId)
    .map((n: any) => ({
      id: n.id,
      firstName: n.firstName,
      lastName: n.lastName,
      email: n.email,
      branchId: n.staffRecord?.branchId ?? null,
      departmentId: n.staffRecord?.departmentId ?? null,
      isActive: n.isActive,
      fullName: `${n.firstName} ${n.lastName}`.trim(),
      activeWorkload: countMap.get(n.id) ?? 0,
      departmentMatch: departmentId ? n.staffRecord?.departmentId === departmentId : true,
    }))
    .sort((a: any, b: any) => {
      if (a.departmentMatch !== b.departmentMatch) return a.departmentMatch ? -1 : 1;
      return a.activeWorkload - b.activeWorkload;
    });
}

/**
 * Automatic nurse assignment after patient check-in.
 * Never modifies the appointment's assigned doctor.
 */
export async function autoAssignNurseForAppointment(
  prismaTenant: any,
  tenantId: string,
  appointment: {
    id: string;
    patientId: string;
    doctorId: string;
    branchId: string;
    departmentId: string;
  },
  actorId: string
) {
  const existing = await prismaTenant.patientVitalsAssessment.findFirst({
    where: { tenantId, appointmentId: appointment.id },
  });
  if (existing) return existing;

    const autoAssignSetting = await prismaTenant.systemSetting.findFirst({
      where: { tenantId, key: 'nurse_auto_assign_enabled' },
    });
    const autoEnabled = autoAssignSetting ? autoAssignSetting.value !== 'false' : true;

    let selectedNurse: any = null;
    if(autoEnabled) {
      const eligible = await getEligibleNursesWithWorkload(
        prismaTenant,
        tenantId,
        appointment.branchId,
        appointment.departmentId
      );
      selectedNurse = eligible[0] ?? null;
    }

  const now = new Date();
    const status = selectedNurse ? 'NURSE_ASSIGNED' : 'UNASSIGNED';

    const assessment = await prismaTenant.patientVitalsAssessment.create({
      data: {
        tenantId,
        patientId: appointment.patientId,
        appointmentId: appointment.id,
        branchId: appointment.branchId,
        departmentId: appointment.departmentId,
        assignedDoctorId: appointment.doctorId,
        assignedNurseId: selectedNurse ? selectedNurse.id : null,
        status,
        assignedAt: selectedNurse ? now : null,
        assignedById: actorId,
        lastUpdatedById: actorId,
      },
    });

    await prismaTenant.assessmentAuditLog.create({
      data: {
        tenantId,
        assessmentId: assessment.id,
        action: selectedNurse ? 'AUTO_ASSIGNED' : 'CREATED',
        actorId,
        actorRole: 'SYSTEM',
        newValuesJson: {
          status,
          assignedNurseId: selectedNurse ? selectedNurse.id : null,
          assignedDoctorId: appointment.doctorId,
        },
        reason: selectedNurse
          ? `Auto-assigned to ${selectedNurse.fullName} on check-in`
          : 'No eligible nurse available; placed in unassigned queue',
      },
    });

    return assessment;
  }

// GET /api/v1/vitals-assessments/nurses/eligible
router.get(
    '/nurses/eligible',
    requireAnyPermission([
      'scheduling.queue.read',
      'scheduling.queue.manage',
      'opd.vitals.create',
      'opd.consultation.read',
    ]),
    async (req, res, next) => {
      try {
        const tenantId = req.user!.tenantId;
        const branchId = (req.query.branchId as string) || undefined;
        const departmentId = (req.query.departmentId as string) || undefined;
        const nurses = await getEligibleNursesWithWorkload(req.prismaTenant, tenantId, branchId, departmentId);
        res.json({ success: true, data: nurses });
      } catch (error) {
        next(error);
      }
    }
  );

  // GET /api/v1/vitals-assessments/config/fields
  router.get('/config/fields', async (req, res, next) => {
    try {
      const tenantId = req.user!.tenantId;
      const includeInactive = req.query.includeInactive === 'true';
      const departmentId = (req.query.departmentId as string) || undefined;

      const fields = await req.prismaTenant.vitalsConfigField.findMany({
        where: {
          tenantId,
          ...(includeInactive ? {} : { isActive: true }),
          ...(departmentId ? { OR: [{ departmentId: null }, { departmentId }] } : {}),
        },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      });
      res.json({ success: true, data: fields });
    } catch (error) {
      next(error);
    }
  });

  const ConfigFieldSchema = z.object({
    key: z.string().min(1).max(64).regex(/^[a-zA-Z0-9_]+$/),
    label: z.string().min(1).max(120),
    fieldType: z.enum(['NUMBER', 'TEXT', 'DROPDOWN', 'BOOLEAN', 'DATE']),
    unit: z.string().max(32).nullable().optional(),
    minValue: z.coerce.number().nullable().optional(),
    maxValue: z.coerce.number().nullable().optional(),
    referenceRange: z.string().max(120).nullable().optional(),
    optionsJson: z.array(z.string()).nullable().optional(),
    isRequired: z.boolean().optional().default(false),
    isActive: z.boolean().optional().default(true),
    sortOrder: z.coerce.number().int().optional().default(0),
    departmentId: z.string().nullable().optional(),
  });

  // POST /api/v1/vitals-assessments/config/fields
  router.post('/config/fields', requirePermission('settings.update'), async (req, res, next) => {
    try {
      const tenantId = req.user!.tenantId;
      const body = ConfigFieldSchema.parse(req.body);
      const created = await req.prismaTenant.vitalsConfigField.create({
        data: {
          tenantId,
          key: body.key,
          label: body.label,
          fieldType: body.fieldType,
          unit: body.unit ?? null,
          minValue: body.minValue ?? null,
          maxValue: body.maxValue ?? null,
          referenceRange: body.referenceRange ?? null,
          optionsJson: body.optionsJson ?? undefined,
          isRequired: body.isRequired,
          isActive: body.isActive,
          sortOrder: body.sortOrder,
          departmentId: body.departmentId || null,
        },
      });
      res.status(201).json({ success: true, data: created });
    } catch (error) {
      next(error);
    }
  });

  // PUT /api/v1/vitals-assessments/config/fields/:id
  router.put('/config/fields/:id', requirePermission('settings.update'), async (req, res, next) => {
    try {
      const tenantId = req.user!.tenantId;
      const existing = await req.prismaTenant.vitalsConfigField.findFirst({
        where: { id: req.params.id, tenantId },
      });
      if (!existing) throw AppError.notFound('Vitals config field not found');

      const body = ConfigFieldSchema.partial().parse(req.body);
      const updated = await req.prismaTenant.vitalsConfigField.update({
        where: { id: existing.id },
        data: {
          ...body,
          version: existing.version + 1,
        },
      });
      res.json({ success: true, data: updated });
    } catch (error) {
      next(error);
    }
  });

  // DELETE /api/v1/vitals-assessments/config/fields/:id
  router.delete('/config/fields/:id', requirePermission('settings.update'), async (req, res, next) => {
    try {
      const tenantId = req.user!.tenantId;
      const existing = await req.prismaTenant.vitalsConfigField.findFirst({
        where: { id: req.params.id, tenantId },
      });
      if (!existing) throw AppError.notFound('Vitals config field not found');

      await req.prismaTenant.vitalsConfigField.update({
        where: { id: existing.id },
        data: { isActive: false },
      });
      res.json({ success: true, message: 'Field disabled' });
    } catch (error) {
      next(error);
    }
  });

  // GET /api/v1/vitals-assessments
  router.get(
    '/',
    requireAnyPermission([
      'scheduling.queue.read',
      'opd.vitals.create',
      'opd.consultation.read',
      'emergency.triage',
    ]),
    async (req, res, next) => {
      try {
        const tenantId = req.user!.tenantId;
        const {
          status,
          branchId,
          departmentId,
          assignedNurseId,
          assignedDoctorId,
          patientId,
          appointmentId,
          isEmergency,
          search,
        } = req.query as Record<string, string | undefined>;

        const where: any = { tenantId };
        if (status) where.status = status;
        else where.createdAt = { gte: new Date(Date.now() - 36 * 60 * 60 * 1000) };
        if (branchId) where.branchId = branchId;
        if (departmentId) where.departmentId = departmentId;
        if (assignedNurseId) where.assignedNurseId = assignedNurseId;
        if (assignedDoctorId) where.assignedDoctorId = assignedDoctorId;
        if (patientId) where.patientId = patientId;
        if (appointmentId) where.appointmentId = appointmentId;
        if (isEmergency === 'true') where.isEmergency = true;

        // Sync any ARRIVED appointments that do not yet have a vitals assessment
        const arrivedAppts = await req.prismaTenant.appointment.findMany({
          where: { tenantId, status: 'ARRIVED' },
          select: { id: true, patientId: true, doctorId: true, branchId: true, departmentId: true },
          take: 25,
          orderBy: { updatedAt: 'desc' },
        });
        for (const appt of arrivedAppts) {
          await autoAssignNurseForAppointment(req.prismaTenant, tenantId, appt, req.user!.userId);
        }

        const assessments = await req.prismaTenant.patientVitalsAssessment.findMany({
          where,
          include: {
            handovers: { orderBy: { initiatedAt: 'desc' } },
            auditLogs: { orderBy: { createdAt: 'desc' }, take: 10 },
          },
          orderBy: [{ isEmergency: 'desc' }, { createdAt: 'desc' }],
          take: 100,
        });

        // Enrich with patient, appointment, queue token, doctor, nurse names
        const patientIds = [...new Set(assessments.map((a: any) => a.patientId))];
        const appointmentIds = [...new Set(assessments.map((a: any) => a.appointmentId).filter(Boolean))];
        const doctorIds = [...new Set(assessments.map((a: any) => a.assignedDoctorId).filter(Boolean))];
        const userIds = [
          ...new Set(
            assessments
              .flatMap((a: any) => [
                a.assignedNurseId,
                a.collectedByNurseId,
                a.enteredById,
                a.submittedById,
                ...a.handovers.flatMap((h: any) => [h.fromNurseId, h.toNurseId]),
              ])
              .filter(Boolean)
          ),
        ];

        const [patients, appointments, queues, doctors, users, departments] = await Promise.all([
          patientIds.length
            ? req.prismaTenant.patient.findMany({
              where: { id: { in: patientIds } },
              select: { id: true, mrn: true, firstName: true, lastName: true, mobile: true, gender: true },
            })
            : [],
          appointmentIds.length
            ? req.prismaTenant.appointment.findMany({
              where: { id: { in: appointmentIds } },
              select: { id: true, appointmentDate: true, startTime: true, status: true, type: true },
            })
            : [],
          appointmentIds.length
            ? req.prismaTenant.queue.findMany({
              where: { appointmentId: { in: appointmentIds } },
              select: { appointmentId: true, queueNumber: true, status: true },
            })
            : [],
          doctorIds.length
            ? req.prismaTenant.doctor.findMany({
              where: { id: { in: doctorIds } },
              include: { user: { select: { id: true, firstName: true, lastName: true } } },
            })
            : [],
          userIds.length
            ? req.prismaTenant.user.findMany({
              where: { id: { in: userIds } },
              select: { id: true, firstName: true, lastName: true },
            })
            : [],
          req.prismaTenant.department.findMany({
            select: { id: true, name: true },
          }),
        ]);

        const patientMap = new Map<string, any>(patients.map((p: any) => [p.id, p]));
        const apptMap = new Map<string, any>(appointments.map((a: any) => [a.id, a]));
        const queueMap = new Map<string, any>(queues.map((q: any) => [q.appointmentId, q]));
        const doctorMap = new Map<string, any>(doctors.map((d: any) => [d.id, d]));
        const userMap = new Map<string, any>(users.map((u: any) => [u.id, u]));
        const deptMap = new Map<string, any>(departments.map((d: any) => [d.id, d]));

        let enriched = assessments
          .filter((a: any) => {
            const appointment = a.appointmentId ? apptMap.get(a.appointmentId) || null : null;
            const queue = a.appointmentId ? queueMap.get(a.appointmentId) || null : null;
            if (appointment && ['NO_SHOW', 'CANCELLED'].includes(String(appointment.status || '').toUpperCase())) {
              return false;
            }
            if (queue && ['NO_SHOW', 'SKIPPED', 'CANCELLED'].includes(String(queue.status || '').toUpperCase())) {
              return false;
            }
            return true;
          })
          .map((a: any) => {
          const patient = patientMap.get(a.patientId) || null;
          const appointment = a.appointmentId ? apptMap.get(a.appointmentId) || null : null;
          const queue = a.appointmentId ? queueMap.get(a.appointmentId) || null : null;
          const doctor = a.assignedDoctorId ? doctorMap.get(a.assignedDoctorId) || null : null;
          const nurse = a.assignedNurseId ? userMap.get(a.assignedNurseId) || null : null;
          const enteredBy = a.enteredById ? userMap.get(a.enteredById) || null : null;
          const submittedBy = a.submittedById ? userMap.get(a.submittedById) || null : null;
          const department = a.departmentId ? deptMap.get(a.departmentId) || null : null;

          return {
            ...a,
            patient,
            appointment,
            tokenNumber: queue?.queueNumber ?? null,
            department,
            assignedDoctor: doctor
              ? {
                id: doctor.id,
                name: `${doctor.user?.firstName || ''} ${doctor.user?.lastName || ''}`.trim(),
              }
              : null,
            assignedNurse: nurse
              ? { id: nurse.id, name: `${nurse.firstName} ${nurse.lastName}`.trim() }
              : null,
            enteredByName: enteredBy ? `${enteredBy.firstName} ${enteredBy.lastName}`.trim() : null,
            submittedByName: submittedBy ? `${submittedBy.firstName} ${submittedBy.lastName}`.trim() : null,
            handovers: a.handovers.map((h: any) => {
              const fromU = userMap.get(h.fromNurseId);
              const toU = userMap.get(h.toNurseId);
              return {
                ...h,
                fromNurseName: fromU ? `${fromU.firstName} ${fromU.lastName}`.trim() : h.fromNurseId,
                toNurseName: toU ? `${toU.firstName} ${toU.lastName}`.trim() : h.toNurseId,
              };
            }),
          };
        });

        if (search && search.trim()) {
          const q = search.trim().toLowerCase();
          enriched = enriched.filter((item: any) => {
            const pName = `${item.patient?.firstName || ''} ${item.patient?.lastName || ''}`.toLowerCase();
            const uhid = (item.patient?.mrn || '').toLowerCase();
            const token = (item.tokenNumber || '').toLowerCase();
            return pName.includes(q) || uhid.includes(q) || token.includes(q);
          });
        }

        res.json({ success: true, data: enriched });
      } catch (error) {
        next(error);
      }
    }
  );

  // GET /api/v1/vitals-assessments/:id
  router.get(
    '/:id',
    requireAnyPermission([
      'scheduling.queue.read',
      'opd.vitals.create',
      'opd.consultation.read',
      'emergency.triage',
    ]),
    async (req, res, next) => {
      try {
        const tenantId = req.user!.tenantId;
        const assessment = await req.prismaTenant.patientVitalsAssessment.findFirst({
          where: { id: req.params.id, tenantId },
          include: {
            handovers: { orderBy: { initiatedAt: 'desc' } },
            auditLogs: { orderBy: { createdAt: 'desc' } },
          },
        });
        if (!assessment) throw AppError.notFound('Assessment not found');
        res.json({ success: true, data: assessment });
      } catch (error) {
        next(error);
      }
    }
  );

  // POST /api/v1/vitals-assessments/assign
  router.post(
    '/assign',
    requireAnyPermission(['scheduling.queue.manage', 'scheduling.appointments.update']),
    async (req, res, next) => {
      try {
        const tenantId = req.user!.tenantId;
        const actorId = req.user!.userId;
        const body = z
          .object({
            assessmentId: z.string().optional(),
            appointmentId: z.string().optional(),
            nurseId: z.string().min(1),
            reason: z.string().max(500).optional(),
          })
          .parse(req.body);

        const nurse = await req.prismaTenant.user.findFirst({
          where: { id: body.nurseId, tenantId, isActive: true, roles: { some: { role: { name: 'Nurse' } } } },
          select: { id: true, firstName: true, lastName: true },
        });
        if (!nurse) throw AppError.badRequest('Selected nurse is not active or eligible');

        let assessment: any = null;
        if (body.assessmentId) {
          assessment = await req.prismaTenant.patientVitalsAssessment.findFirst({
            where: { id: body.assessmentId, tenantId },
          });
        } else if (body.appointmentId) {
          assessment = await req.prismaTenant.patientVitalsAssessment.findFirst({
            where: { appointmentId: body.appointmentId, tenantId },
          });
          if (!assessment) {
            const appt = await req.prismaTenant.appointment.findFirst({
              where: { id: body.appointmentId, tenantId },
            });
            if (!appt) throw AppError.notFound('Appointment not found');
            assessment = await req.prismaTenant.patientVitalsAssessment.create({
              data: {
                tenantId,
                patientId: appt.patientId,
                appointmentId: appt.id,
                branchId: appt.branchId,
                departmentId: appt.departmentId,
                assignedDoctorId: appt.doctorId,
                status: 'UNASSIGNED',
              },
            });
          }
        }
        if (!assessment) throw AppError.notFound('Assessment not found');

        const isReassign = Boolean(assessment.assignedNurseId && assessment.assignedNurseId !== nurse.id);
        const nextStatus =
          assessment.status === 'UNASSIGNED' ? 'NURSE_ASSIGNED' : assessment.status;

        const updated = await req.prismaTenant.$transaction(async (tx: any) => {
          const resAss = await tx.patientVitalsAssessment.update({
            where: { id: assessment.id },
            data: {
              assignedNurseId: nurse.id,
              assignedById: actorId,
              assignedAt: new Date(),
              lastUpdatedById: actorId,
              status: nextStatus,
            },
          });

          await tx.assessmentAuditLog.create({
            data: {
              tenantId,
              assessmentId: assessment.id,
              action: isReassign ? 'REASSIGNED' : 'MANUAL_ASSIGNED',
              actorId,
              actorRole: (req.user as any)?.role || 'Receptionist',
              previousValuesJson: { assignedNurseId: assessment.assignedNurseId, status: assessment.status },
              newValuesJson: { assignedNurseId: nurse.id, status: nextStatus },
              reason: body.reason || (isReassign ? 'Manual reassignment by receptionist' : 'Manual assignment by receptionist'),
            },
          });

          return resAss;
        });

        res.json({ success: true, data: updated });
      } catch (error) {
        next(error);
      }
    }
  );

  // POST /api/v1/vitals-assessments/paper-entry
  router.post(
    '/paper-entry',
    requireAnyPermission(['nursing.vitals.record', 'opd.vitals.create', 'opd.consultation.update', 'scheduling.queue.manage']),
    async (req, res, next) => {
      try {
        const tenantId = req.user!.tenantId;
        const actorId = req.user!.userId;
        const body = withBpGuard(
          VitalsPayloadSchema.extend({
            assessmentId: z.string().optional(),
            appointmentId: z.string().optional(),
            patientId: z.string().optional(),
            collectedByNurseId: z.string().optional(),
            collectedByName: z.string().min(1, 'Actual nurse name who collected vitals is required'),
            collectionAt: z.string().optional(),
            submit: z.boolean().optional().default(true),
          })
        ).parse(req.body);

        let assessment: any = null;
        if (body.assessmentId) {
          assessment = await req.prismaTenant.patientVitalsAssessment.findFirst({
            where: { id: body.assessmentId, tenantId },
          });
        } else if (body.appointmentId) {
          assessment = await req.prismaTenant.patientVitalsAssessment.findFirst({
            where: { appointmentId: body.appointmentId, tenantId },
          });
          if (!assessment) {
            const appt = await req.prismaTenant.appointment.findFirst({
              where: { id: body.appointmentId, tenantId },
            });
            if (!appt) throw AppError.notFound('Appointment not found');
            assessment = await req.prismaTenant.patientVitalsAssessment.create({
              data: {
                tenantId,
                patientId: appt.patientId,
                appointmentId: appt.id,
                branchId: appt.branchId,
                departmentId: appt.departmentId,
                assignedDoctorId: appt.doctorId,
                status: 'VITALS_PENDING',
              },
            });
          }
        }
        if (!assessment) throw AppError.notFound('Assessment not found');

        const configSnapshot = await getActiveConfigSnapshot(req.prismaTenant, tenantId, assessment.departmentId);
        const now = new Date();
        const collectionTime = body.collectionAt ? new Date(body.collectionAt) : now;
        const nextStatus = body.submit ? 'VITALS_COMPLETED' : 'VITALS_IN_PROGRESS';

        const updated = await req.prismaTenant.$transaction(async (tx: any) => {
          const resAss = await tx.patientVitalsAssessment.update({
            where: { id: assessment.id },
            data: {
              entryMethod: 'PAPER',
              status: nextStatus,
              bpSystolic: body.bpSystolic ?? assessment.bpSystolic,
              bpDiastolic: body.bpDiastolic ?? assessment.bpDiastolic,
              pulseRate: body.pulseRate ?? assessment.pulseRate,
              heartRate: body.heartRate ?? assessment.heartRate,
              temperature: body.temperature ?? assessment.temperature,
              temperatureUnit: body.temperatureUnit,
              spo2: body.spo2 ?? assessment.spo2,
              respiratoryRate: body.respiratoryRate ?? assessment.respiratoryRate,
              heightCm: body.heightCm ?? assessment.heightCm,
              weightKg: body.weightKg ?? assessment.weightKg,
              chiefComplaints: body.chiefComplaints ?? assessment.chiefComplaints,
              nurseNotes: body.nurseNotes ?? assessment.nurseNotes,
              customVitalsJson: body.customVitalsJson ?? assessment.customVitalsJson,
              configVersionSnapshot: configSnapshot,
              collectedByNurseId: body.collectedByNurseId || assessment.collectedByNurseId || null,
              collectedByName: body.collectedByName,
              enteredById: actorId,
              lastUpdatedById: actorId,
              submittedById: body.submit ? actorId : assessment.submittedById,
              collectionAt: collectionTime,
              entryAt: now,
              submittedAt: body.submit ? now : assessment.submittedAt,
            },
          });

          await tx.assessmentAuditLog.create({
            data: {
              tenantId,
              assessmentId: assessment.id,
              action: body.submit ? 'SUBMITTED' : 'DRAFT_SAVED',
              actorId,
              actorRole: (req.user as any)?.role || 'Receptionist',
              previousValuesJson: {
                bpSystolic: assessment.bpSystolic,
                bpDiastolic: assessment.bpDiastolic,
                pulseRate: assessment.pulseRate,
                temperature: assessment.temperature,
                spo2: assessment.spo2,
                status: assessment.status,
              },
              newValuesJson: {
                entryMethod: 'PAPER',
                collectedByName: body.collectedByName,
                enteredById: actorId,
                status: nextStatus,
              },
              reason: `Paper vitals ${body.submit ? 'submitted' : 'saved as draft'} (Collected by: ${body.collectedByName})`,
            },
          });

          return resAss;
        });

        res.json({ success: true, data: updated });
      } catch (error) {
        next(error);
      }
    }
  );

  // POST /api/v1/vitals-assessments/digital-entry
  router.post(
    '/digital-entry',
    requirePermission('opd.vitals.create'),
    async (req, res, next) => {
      try {
        const tenantId = req.user!.tenantId;
        const actorId = req.user!.userId;
        const body = withBpGuard(
          VitalsPayloadSchema.extend({
            assessmentId: z.string().min(1),
            submit: z.boolean().optional().default(false),
          })
        ).parse(req.body);

        const assessment = await req.prismaTenant.patientVitalsAssessment.findFirst({
          where: { id: body.assessmentId, tenantId },
        });
        if (!assessment) throw AppError.notFound('Assessment not found');

        const configSnapshot = await getActiveConfigSnapshot(req.prismaTenant, tenantId, assessment.departmentId);
        const now = new Date();
        const nextStatus = body.submit ? 'VITALS_COMPLETED' : 'VITALS_IN_PROGRESS';

        const actorUser = await req.prismaTenant.user.findUnique({
          where: { id: actorId },
          select: { firstName: true, lastName: true },
        });
        const nurseName = actorUser ? `${actorUser.firstName} ${actorUser.lastName}`.trim() : 'Nurse';

        const updated = await req.prismaTenant.$transaction(async (tx: any) => {
          const resAss = await tx.patientVitalsAssessment.update({
            where: { id: assessment.id },
            data: {
              entryMethod: 'DIGITAL',
              status: nextStatus,
              assignedNurseId: assessment.assignedNurseId || actorId,
              bpSystolic: body.bpSystolic ?? assessment.bpSystolic,
              bpDiastolic: body.bpDiastolic ?? assessment.bpDiastolic,
              pulseRate: body.pulseRate ?? assessment.pulseRate,
              heartRate: body.heartRate ?? assessment.heartRate,
              temperature: body.temperature ?? assessment.temperature,
              temperatureUnit: body.temperatureUnit,
              spo2: body.spo2 ?? assessment.spo2,
              respiratoryRate: body.respiratoryRate ?? assessment.respiratoryRate,
              heightCm: body.heightCm ?? assessment.heightCm,
              weightKg: body.weightKg ?? assessment.weightKg,
              chiefComplaints: body.chiefComplaints ?? assessment.chiefComplaints,
              nurseNotes: body.nurseNotes ?? assessment.nurseNotes,
              customVitalsJson: body.customVitalsJson ?? assessment.customVitalsJson,
              configVersionSnapshot: configSnapshot,
              startedById: assessment.startedById || actorId,
              collectedByNurseId: assessment.collectedByNurseId || actorId,
              collectedByName: assessment.collectedByName || nurseName,
              enteredById: actorId,
              lastUpdatedById: actorId,
              submittedById: body.submit ? actorId : assessment.submittedById,
              collectionAt: assessment.collectionAt || now,
              entryAt: now,
              submittedAt: body.submit ? now : assessment.submittedAt,
            },
          });

          await tx.assessmentAuditLog.create({
            data: {
              tenantId,
              assessmentId: assessment.id,
              action: body.submit ? 'SUBMITTED' : 'DRAFT_SAVED',
              actorId,
              actorRole: (req.user as any)?.role || 'Nurse',
              previousValuesJson: {
                bpSystolic: assessment.bpSystolic,
                bpDiastolic: assessment.bpDiastolic,
                pulseRate: assessment.pulseRate,
                temperature: assessment.temperature,
                spo2: assessment.spo2,
                chiefComplaints: assessment.chiefComplaints,
                nurseNotes: assessment.nurseNotes,
                customVitalsJson: assessment.customVitalsJson,
                status: assessment.status,
              },
              newValuesJson: {
                bpSystolic: resAss.bpSystolic,
                bpDiastolic: resAss.bpDiastolic,
                pulseRate: resAss.pulseRate,
                temperature: resAss.temperature,
                spo2: resAss.spo2,
                status: nextStatus,
              },
              reason: `Digital vitals ${body.submit ? 'submitted' : 'saved as draft'} by ${nurseName}`,
            },
          });

          return resAss;
        });

        res.json({ success: true, data: updated });
      } catch (error) {
        next(error);
      }
    }
  );

  // POST /api/v1/vitals-assessments/:id/handover
  router.post(
    '/:id/handover',
    requirePermission('opd.vitals.create'),
    async (req, res, next) => {
      try {
        const tenantId = req.user!.tenantId;
        const actorId = req.user!.userId;
        const body = z
          .object({
            toNurseId: z.string().min(1),
            reason: z.string().min(3).max(500),
          })
          .parse(req.body);

        const assessment = await req.prismaTenant.patientVitalsAssessment.findFirst({
          where: { id: req.params.id, tenantId },
        });
        if (!assessment) throw AppError.notFound('Assessment not found');
        if (body.toNurseId === actorId) throw AppError.badRequest('Cannot hand over to yourself');

        const targetNurse = await req.prismaTenant.user.findFirst({
          where: { id: body.toNurseId, tenantId, isActive: true, roles: { some: { role: { name: 'Nurse' } } } },
          select: { id: true, firstName: true, lastName: true },
        });
        if (!targetNurse) throw AppError.badRequest('Target nurse is not active or eligible');

        const result = await req.prismaTenant.$transaction(async (tx: any) => {
          const handover = await tx.assessmentHandover.create({
            data: {
              tenantId,
              assessmentId: assessment.id,
              fromNurseId: actorId,
              toNurseId: targetNurse.id,
              reason: body.reason,
              status: 'PENDING',
            },
          });

          const updated = await tx.patientVitalsAssessment.update({
            where: { id: assessment.id },
            data: {
              status: 'HANDOVER_PENDING',
              lastUpdatedById: actorId,
            },
          });

          await tx.assessmentAuditLog.create({
            data: {
              tenantId,
              assessmentId: assessment.id,
              action: 'HANDOVER_INITIATED',
              actorId,
              actorRole: 'Nurse',
              previousValuesJson: { assignedNurseId: assessment.assignedNurseId, status: assessment.status },
              newValuesJson: { toNurseId: targetNurse.id, status: 'HANDOVER_PENDING' },
              reason: body.reason,
            },
          });

          return { handover, assessment: updated };
        });

        res.json({ success: true, data: result });
      } catch (error) {
        next(error);
      }
    }
  );

  // POST /api/v1/vitals-assessments/:id/handover/accept
  router.post(
    '/:id/handover/accept',
    requirePermission('opd.vitals.create'),
    async (req, res, next) => {
      try {
        const tenantId = req.user!.tenantId;
        const actorId = req.user!.userId;

        const assessment = await req.prismaTenant.patientVitalsAssessment.findFirst({
          where: { id: req.params.id, tenantId },
        });
        if (!assessment) throw AppError.notFound('Assessment not found');

        const pendingHandover = await req.prismaTenant.assessmentHandover.findFirst({
          where: { assessmentId: assessment.id, tenantId, toNurseId: actorId, status: 'PENDING' },
          orderBy: { initiatedAt: 'desc' },
        });
        if (!pendingHandover) throw AppError.badRequest('No pending handover found for you on this assessment');

        const result = await req.prismaTenant.$transaction(async (tx: any) => {
          const handover = await tx.assessmentHandover.update({
            where: { id: pendingHandover.id },
            data: { status: 'ACCEPTED', acceptedAt: new Date() },
          });

          const updated = await tx.patientVitalsAssessment.update({
            where: { id: assessment.id },
            data: {
              assignedNurseId: actorId,
              status: 'VITALS_IN_PROGRESS',
              lastUpdatedById: actorId,
            },
          });

          await tx.assessmentAuditLog.create({
            data: {
              tenantId,
              assessmentId: assessment.id,
              action: 'HANDOVER_ACCEPTED',
              actorId,
              actorRole: 'Nurse',
              previousValuesJson: { assignedNurseId: assessment.assignedNurseId, status: assessment.status },
              newValuesJson: { assignedNurseId: actorId, status: 'VITALS_IN_PROGRESS' },
              reason: `Handover accepted`,
            },
          });

          return { handover, assessment: updated };
        });

        res.json({ success: true, data: result });
      } catch (error) {
        next(error);
      }
    }
  );

  // POST /api/v1/vitals-assessments/:id/doctor-review
  router.post(
    '/:id/doctor-review',
    requirePermission('opd.consultation.create'),
    async (req, res, next) => {
      try {
        const tenantId = req.user!.tenantId;
        const actorId = req.user!.userId;

        const assessment = await req.prismaTenant.patientVitalsAssessment.findFirst({
          where: { id: req.params.id, tenantId },
        });
        if (!assessment) throw AppError.notFound('Assessment not found');

        const updated = await req.prismaTenant.$transaction(async (tx: any) => {
          const resAss = await tx.patientVitalsAssessment.update({
            where: { id: assessment.id },
            data: {
              status: 'DOCTOR_REVIEWED',
              reviewedByDoctorId: actorId,
              reviewedAt: new Date(),
              lastUpdatedById: actorId,
            },
          });

          await tx.assessmentAuditLog.create({
            data: {
              tenantId,
              assessmentId: assessment.id,
              action: 'DOCTOR_REVIEWED',
              actorId,
              actorRole: 'Doctor',
              previousValuesJson: { status: assessment.status },
              newValuesJson: { status: 'DOCTOR_REVIEWED', reviewedByDoctorId: actorId },
              reason: 'Assessment reviewed by doctor',
            },
          });

          return resAss;
        });

        res.json({ success: true, data: updated });
      } catch (error) {
        next(error);
      }
    }
  );

  // POST /api/v1/vitals-assessments/emergency
  router.post(
    '/emergency',
    requireAnyPermission(['emergency.triage', 'opd.vitals.create', 'nursing.vitals.record']),
    async (req, res, next) => {
      try {
        const tenantId = req.user!.tenantId;
        const actorId = req.user!.userId;
        const body = withBpGuard(
          VitalsPayloadSchema.extend({
            patientId: z.string().optional(),
            tempPatientName: z.string().optional(),
            branchId: z.string().min(1),
            departmentId: z.string().optional(),
            assignedDoctorId: z.string().optional(),
            emergencyPriority: z.enum(['RED', 'ORANGE', 'YELLOW', 'GREEN', 'BLUE']).default('RED'),
            entryMethod: z.enum(['PAPER', 'DIGITAL']).default('DIGITAL'),
            collectedByName: z.string().optional(),
            collectionAt: z.string().optional(),
            submit: z.boolean().optional().default(true),
          })
        ).parse(req.body);

        let patientId = body.patientId;
        if (!patientId) {
          if (!body.tempPatientName) {
            throw AppError.badRequest('Either patientId or tempPatientName is required for emergency assessment');
          }
          const parts = body.tempPatientName.trim().split(/\s+/);
          const firstName = parts[0] || 'Emergency';
          const lastName = parts.slice(1).join(' ') || 'Patient';
          const tempPatient = await req.prismaTenant.patient.create({
            data: {
              tenantId,
              hospitalId: body.branchId,
              mrn: `ER-${Date.now().toString().slice(-6)}`,
              firstName,
              lastName,
              gender: 'OTHER',
              mobile: '0000000000',
            },
          });
          patientId = tempPatient.id;
        }

        const configSnapshot = await getActiveConfigSnapshot(req.prismaTenant, tenantId, body.departmentId || null);
        const now = new Date();
        const collectionTime = body.collectionAt ? new Date(body.collectionAt) : now;

        const created = await req.prismaTenant.$transaction(async (tx: any) => {
          const resAss = await tx.patientVitalsAssessment.create({
            data: {
              tenantId,
              patientId,
              branchId: body.branchId,
              departmentId: body.departmentId || null,
              assignedDoctorId: body.assignedDoctorId || null,
              assignedNurseId: body.entryMethod === 'DIGITAL' ? actorId : null,
              status: body.submit ? 'VITALS_COMPLETED' : 'VITALS_IN_PROGRESS',
              entryMethod: body.entryMethod,
              isEmergency: true,
              emergencyPriority: body.emergencyPriority,
              bpSystolic: body.bpSystolic ?? null,
              bpDiastolic: body.bpDiastolic ?? null,
              pulseRate: body.pulseRate ?? null,
              heartRate: body.heartRate ?? null,
              temperature: body.temperature ?? null,
              temperatureUnit: body.temperatureUnit,
              spo2: body.spo2 ?? null,
              respiratoryRate: body.respiratoryRate ?? null,
              heightCm: body.heightCm ?? null,
              weightKg: body.weightKg ?? null,
              chiefComplaints: body.chiefComplaints ?? null,
              nurseNotes: body.nurseNotes ?? null,
              customVitalsJson: body.customVitalsJson ?? undefined,
              configVersionSnapshot: configSnapshot,
              collectedByName: body.collectedByName || 'Emergency Nurse',
              enteredById: actorId,
              startedById: actorId,
              lastUpdatedById: actorId,
              submittedById: body.submit ? actorId : null,
              collectionAt: collectionTime,
              entryAt: now,
              submittedAt: body.submit ? now : null,
            },
          });

          await tx.assessmentAuditLog.create({
            data: {
              tenantId,
              assessmentId: resAss.id,
              action: 'EMERGENCY_CREATED',
              actorId,
              actorRole: (req.user as any)?.role || 'Staff',
              newValuesJson: {
                isEmergency: true,
                emergencyPriority: body.emergencyPriority,
                entryMethod: body.entryMethod,
                status: resAss.status,
              },
              reason: 'Immediate emergency vitals assessment',
            },
          });

          return resAss;
        });

        res.status(201).json({ success: true, data: created });
      } catch (error) {
        next(error);
      }
    }
  );

  export default router;

