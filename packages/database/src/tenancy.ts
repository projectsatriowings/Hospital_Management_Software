import { PrismaClient } from '@prisma/client';

export class TenantViolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TenantViolationError';
  }
}

// Models that are global or child relations without a direct tenantId column
export const GLOBAL_OR_UNSCOPED_MODELS = new Set([
  'Tenant',
  'Branch',
  'Department',
  'Session',
  'Permission',
  'RolePermission',
  'UserRole',
  'Staff',
  'Doctor',
  'HospitalSetting',
  'PatientIdentifier',
  'EmergencyContact',
  'PatientAllergy',
  'PatientAlert',
  'EncounterNote',
  'ClinicalHistory',
  'VitalRecord',
  'ClinicalExamination',
  'DiagnosisTerminology',
  'EncounterDiagnosis',
  'MedicationReference',
  'PrescriptionItem',
  'InvestigationOrderItem',
  'FollowUp',
  'EncounterReferral',
  'Room',
  'Bed',
  'BedAllocation',
  'BedReservation',
  'CareTeam',
  'CareTeamMember',
  'NurseAssignment',
  'NursingAssessment',
  'NursingNote',
  'IntakeOutputRecord',
  'CarePlan',
  'CarePlanItem',
  'DoctorRound',
  'ClinicalProcedure',
  'DischargeSummary',
  'SampleResult',
  'RadiologyReport',
  'BillItem',
  'PaymentAllocation',
  'InsuranceClaimItem',
  'StockBatch',
  'StockLedger',
  'StockMovement',
  'GRNItem',
  'TriageAssessment',
  'EmergencyResuscitationEvent',
  'SurgerySchedule',
  'SurgicalTeam',
  'OTProcedureNote',
  'ImplantRecord',
  'ICUFlowsheet',
  'PurchaseRequestItem',
  'PurchaseOrderItem',
  'BloodDonation',
  'BloodComponent',
  'BloodIssue',
  'DietOrder',
  'Enterprise',
  'Subscription',
  'FeatureEntitlement',
  'EmployeeCredential',
  'Attendance',
  'LeaveRequest',
  'SalaryStructure',
  'Payslip',
  'JournalLine',
  'SecurityIncident',
  'IncidentNotification',
  'Subprocessor',
]);

function toDelegateName(model: string): string {
  return model.charAt(0).toLowerCase() + model.slice(1);
}

function assertWhereTenantMatches(where: any, tenantId: string, op: string) {
  if (where && typeof where.tenantId === 'string' && where.tenantId !== tenantId) {
    throw new TenantViolationError(
      `Cross-tenant ${op} violation: requested tenantId does not match context "${tenantId}"`
    );
  }
}

function sanitizeNestedCreateTenant(obj: any, tenantId: string, model: string) {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    for (const item of obj) sanitizeNestedCreateTenant(item, tenantId, model);
    return;
  }
  if (typeof obj.tenantId === 'string' && obj.tenantId !== tenantId) {
    throw new TenantViolationError(
      `Cross-tenant write blocked: attempted to write ${model} for foreign tenant "${obj.tenantId}"`
    );
  }
  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object') {
      if ((val as any).create) sanitizeNestedCreateTenant((val as any).create, tenantId, model);
      if ((val as any).createMany?.data) sanitizeNestedCreateTenant((val as any).createMany.data, tenantId, model);
    }
  }
}

export function createTenantClient(tenantId: string, basePrisma: PrismaClient) {
  if (!tenantId || typeof tenantId !== 'string' || tenantId.trim().length === 0) {
    throw new TenantViolationError('Tenant context required: tenantId must be provided.');
  }

  return basePrisma.$extends({
    name: 'tenant-isolation-extension',
    query: {
      $allModels: {
        async findMany({ model, args, query }: any) {
          if (GLOBAL_OR_UNSCOPED_MODELS.has(model)) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'findMany');
          args.where = { ...(args.where || {}), tenantId };
          return query(args);
        },

        async findFirst({ model, args, query }: any) {
          if (GLOBAL_OR_UNSCOPED_MODELS.has(model)) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'findFirst');
          args.where = { ...(args.where || {}), tenantId };
          return query(args);
        },

        async findFirstOrThrow({ model, args, query }: any) {
          if (GLOBAL_OR_UNSCOPED_MODELS.has(model)) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'findFirstOrThrow');
          args.where = { ...(args.where || {}), tenantId };
          return query(args);
        },

        async findUnique({ model, args, query }: any) {
          if (GLOBAL_OR_UNSCOPED_MODELS.has(model)) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'findUnique');
          const result = await query(args);
          if (result && typeof result.tenantId === 'string' && result.tenantId !== tenantId) {
            return null;
          }
          return result;
        },

        async findUniqueOrThrow({ model, args, query }: any) {
          if (GLOBAL_OR_UNSCOPED_MODELS.has(model)) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'findUniqueOrThrow');
          const result = await query(args);
          if (result && typeof result.tenantId === 'string' && result.tenantId !== tenantId) {
            throw new TenantViolationError(
              `Cross-tenant findUniqueOrThrow blocked for ${model} in context "${tenantId}"`
            );
          }
          return result;
        },

        async count({ model, args, query }: any) {
          if (GLOBAL_OR_UNSCOPED_MODELS.has(model)) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'count');
          args.where = { ...(args.where || {}), tenantId };
          return query(args);
        },

        async aggregate({ model, args, query }: any) {
          if (GLOBAL_OR_UNSCOPED_MODELS.has(model)) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'aggregate');
          args.where = { ...(args.where || {}), tenantId };
          return query(args);
        },

        async groupBy({ model, args, query }: any) {
          if (GLOBAL_OR_UNSCOPED_MODELS.has(model)) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'groupBy');
          args.where = { ...(args.where || {}), tenantId };
          return query(args);
        },

        async create({ model, args, query }: any) {
          if (GLOBAL_OR_UNSCOPED_MODELS.has(model)) return query(args);
          const data = args.data as any;
          sanitizeNestedCreateTenant(data, tenantId, model);
          data.tenantId = tenantId;
          return query(args);
        },

        async createMany({ model, args, query }: any) {
          if (GLOBAL_OR_UNSCOPED_MODELS.has(model)) return query(args);
          const items = Array.isArray(args.data) ? args.data : [args.data];
          for (const item of items) {
            if (item.tenantId && item.tenantId !== tenantId) {
              throw new TenantViolationError(
                `Cross-tenant createMany blocked: attempted to create ${model} for foreign tenant "${item.tenantId}"`
              );
            }
            item.tenantId = tenantId;
          }
          return query(args);
        },

        async update({ model, args, query }: any) {
          if (GLOBAL_OR_UNSCOPED_MODELS.has(model)) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'update');
          if (args.data?.tenantId && args.data.tenantId !== tenantId) {
            throw new TenantViolationError(
              `Cross-tenant update blocked: cannot reassign tenantId on ${model}`
            );
          }
          if (args.data && 'tenantId' in args.data) {
            delete args.data.tenantId;
          }
          const delegate = (basePrisma as any)[toDelegateName(model)];
          const existing = await delegate.findUnique({
            where: args.where,
            select: { tenantId: true },
          });
          if (!existing || existing.tenantId !== tenantId) {
            throw new TenantViolationError(
              `Cross-tenant update blocked: ${model} does not belong to context "${tenantId}"`
            );
          }
          return query(args);
        },

        async updateMany({ model, args, query }: any) {
          if (GLOBAL_OR_UNSCOPED_MODELS.has(model)) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'updateMany');
          if (args.data?.tenantId && args.data.tenantId !== tenantId) {
            throw new TenantViolationError(
              `Cross-tenant updateMany blocked: cannot reassign tenantId on ${model}`
            );
          }
          if (args.data && 'tenantId' in args.data) {
            delete args.data.tenantId;
          }
          args.where = { ...(args.where || {}), tenantId };
          return query(args);
        },

        async delete({ model, args, query }: any) {
          if (GLOBAL_OR_UNSCOPED_MODELS.has(model)) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'delete');
          const delegate = (basePrisma as any)[toDelegateName(model)];
          const existing = await delegate.findUnique({
            where: args.where,
            select: { tenantId: true },
          });
          if (!existing || existing.tenantId !== tenantId) {
            throw new TenantViolationError(
              `Cross-tenant delete blocked: ${model} does not belong to context "${tenantId}"`
            );
          }
          return query(args);
        },

        async deleteMany({ model, args, query }: any) {
          if (GLOBAL_OR_UNSCOPED_MODELS.has(model)) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'deleteMany');
          args.where = { ...(args.where || {}), tenantId };
          return query(args);
        },

        async upsert({ model, args, query }: any) {
          if (GLOBAL_OR_UNSCOPED_MODELS.has(model)) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'upsert');
          sanitizeNestedCreateTenant(args.create, tenantId, model);
          if (args.update?.tenantId && args.update.tenantId !== tenantId) {
            throw new TenantViolationError(
              `Cross-tenant upsert blocked: cannot reassign tenantId on ${model}`
            );
          }
          if (args.update && 'tenantId' in args.update) {
            delete args.update.tenantId;
          }
          args.create.tenantId = tenantId;

          const delegate = (basePrisma as any)[toDelegateName(model)];
          const existing = await delegate.findUnique({
            where: args.where,
            select: { tenantId: true },
          });
          if (existing && existing.tenantId !== tenantId) {
            throw new TenantViolationError(
              `Cross-tenant upsert blocked: ${model} belongs to another tenant`
            );
          }
          return query(args);
        },
      },
    },
  });
}
