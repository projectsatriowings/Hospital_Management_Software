import { PrismaClient } from '@prisma/client';

export class TenantViolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TenantViolationError';
  }
}

/**
 * Truly global reference catalogs or platform-managed registries.
 * Every other model in the schema is strictly isolated per tenant (directly or via parent chain).
 */
export const GLOBAL_OR_PLATFORM_MODELS = new Set([
  'Tenant',
  'Permission',
  'DiagnosisTerminology',
  'MedicationReference',
  'Subprocessor',
]);

type ScopeBuilder = (tenantId: string) => Record<string, any>;

/**
 * Parent-ownership paths for models that do not carry a direct `tenantId` column.
 */
export const PARENT_OWNERSHIP_PATH: Record<string, ScopeBuilder> = {
  Session: (t) => ({ user: { tenantId: t } }),
  UserRole: (t) => ({ AND: [{ user: { tenantId: t } }, { role: { tenantId: t } }] }),
  RolePermission: (t) => ({ role: { tenantId: t } }),
  SalaryStructure: (t) => ({ employee: { tenantId: t } }),
  Branch: (t) => ({ hospital: { tenantId: t } }),
  Department: (t) => ({ branch: { hospital: { tenantId: t } } }),
  HospitalSetting: (t) => ({ hospital: { tenantId: t } }),
  Staff: (t) => ({ user: { tenantId: t } }),
  Doctor: (t) => ({ user: { tenantId: t } }),
  PatientIdentifier: (t) => ({ patient: { tenantId: t } }),
  EmergencyContact: (t) => ({ patient: { tenantId: t } }),
  PatientAllergy: (t) => ({ patient: { tenantId: t } }),
  PatientAlert: (t) => ({ patient: { tenantId: t } }),
  BedReservation: (t) => ({ patient: { tenantId: t } }),
  ImplantRecord: (t) => ({ patient: { tenantId: t } }),
  EncounterNote: (t) => ({ encounter: { tenantId: t } }),
  ClinicalHistory: (t) => ({ encounter: { tenantId: t } }),
  VitalRecord: (t) => ({ encounter: { tenantId: t } }),
  ClinicalExamination: (t) => ({ encounter: { tenantId: t } }),
  EncounterDiagnosis: (t) => ({ encounter: { tenantId: t } }),
  FollowUp: (t) => ({ encounter: { tenantId: t } }),
  EncounterReferral: (t) => ({ encounter: { tenantId: t } }),
  CareTeam: (t) => ({ encounter: { tenantId: t } }),
  TriageAssessment: (t) => ({ encounter: { tenantId: t } }),
  EmergencyResuscitationEvent: (t) => ({ encounter: { tenantId: t } }),
  ICUFlowsheet: (t) => ({ encounter: { tenantId: t } }),
  BloodIssue: (t) => ({ encounter: { tenantId: t } }),
  DietOrder: (t) => ({ encounter: { tenantId: t } }),
  PrescriptionItem: (t) => ({ prescription: { tenantId: t } }),
  InvestigationOrderItem: (t) => ({ order: { tenantId: t } }),
  Room: (t) => ({ ward: { tenantId: t } }),
  Bed: (t) => ({ ward: { tenantId: t } }),
  BedAllocation: (t) => ({ admission: { tenantId: t } }),
  NursingAssessment: (t) => ({ admission: { tenantId: t } }),
  NursingNote: (t) => ({ admission: { tenantId: t } }),
  IntakeOutputRecord: (t) => ({ admission: { tenantId: t } }),
  CarePlan: (t) => ({ admission: { tenantId: t } }),
  DoctorRound: (t) => ({ admission: { tenantId: t } }),
  ClinicalProcedure: (t) => ({ admission: { tenantId: t } }),
  InpatientOrder: (t) => ({ admission: { tenantId: t } }),
  InpatientOrderItem: (t) => ({ order: { admission: { tenantId: t } } }),
  MedicationOrder: (t) => ({ admission: { tenantId: t } }),
  MedicationAdministration: (t) => ({ order: { admission: { tenantId: t } } }),
  Transfer: (t) => ({ admission: { tenantId: t } }),
  DischargePlan: (t) => ({ admission: { tenantId: t } }),
  DischargeSummary: (t) => ({ admission: { tenantId: t } }),
  DiagnosticPanel: (t) => ({ service: { tenantId: t } }),
  DiagnosticParameterRange: (t) => ({ parameter: { tenantId: t } }),
  CareTeamMember: (t) => ({ careTeam: { encounter: { tenantId: t } } }),
  NurseAssignment: (t) => ({ nurse: { tenantId: t } }),
  CarePlanItem: (t) => ({ carePlan: { admission: { tenantId: t } } }),
  RadiologyReport: (t) => ({ study: { tenantId: t } }),
  CriticalResultAcknowledgment: (t) => ({ criticalResult: { tenantId: t } }),
  GoodsReceiptItem: (t) => ({ receipt: { tenantId: t } }),
  PharmacyDispensingItem: (t) => ({ dispensing: { tenantId: t } }),
  TariffItem: (t) => ({ tariff: { tenantId: t } }),
  PatientInsurance: (t) => ({ patient: { tenantId: t } }),
  ClaimSettlement: (t) => ({ claim: { tenantId: t } }),
  BillItem: (t) => ({ bill: { tenantId: t } }),
  PaymentAllocation: (t) => ({ payment: { tenantId: t } }),
  SampleResult: (t) => ({ sample: { tenantId: t } }),
  LabResult: (t) => ({ sample: { tenantId: t } }),
  InsuranceClaimItem: (t) => ({ claim: { tenantId: t } }),
  StockBatch: (t) => ({ product: { tenantId: t } }),
  StockLedger: (t) => ({ product: { tenantId: t } }),
  StockMovement: (t) => ({ product: { tenantId: t } }),
  GRNItem: (t) => ({ grn: { tenantId: t } }),
  SurgerySchedule: (t) => ({ request: { tenantId: t } }),
  SurgicalTeam: (t) => ({ schedule: { request: { tenantId: t } } }),
  OTProcedureNote: (t) => ({ schedule: { request: { tenantId: t } } }),
  PurchaseRequestItem: (t) => ({ request: { tenantId: t } }),
  PurchaseOrderItem: (t) => ({ po: { tenantId: t } }),
  BloodDonation: (t) => ({ donor: { tenantId: t } }),
  BloodComponent: (t) => ({ donation: { donor: { tenantId: t } } }),
  EmployeeCredential: (t) => ({ employee: { tenantId: t } }),
  Attendance: (t) => ({ employee: { tenantId: t } }),
  LeaveRequest: (t) => ({ employee: { tenantId: t } }),
  Payslip: (t) => ({ employee: { tenantId: t } }),
  JournalLine: (t) => ({ journal: { tenantId: t } }),
  Enterprise: (t) => ({ hospitals: { some: { tenantId: t } } }),
  Subscription: (t) => ({ enterprise: { hospitals: { some: { tenantId: t } } } }),
  FeatureEntitlement: (t) => ({ subscription: { enterprise: { hospitals: { some: { tenantId: t } } } } }),
};

export const GLOBAL_OR_UNSCOPED_MODELS = GLOBAL_OR_PLATFORM_MODELS;

const RELATION_FIELD_TO_MODEL: Record<string, string> = {
  hospital: 'Hospital',
  branch: 'Branch',
  department: 'Department',
  toDepartment: 'Department',
  patient: 'Patient',
  emergencyContacts: 'EmergencyContact',
  allergies: 'PatientAllergy',
  alerts: 'PatientAlert',
  identifiers: 'PatientIdentifier',
  doctor: 'Doctor',
  toDoctor: 'Doctor',
  admittingDoctor: 'Doctor',
  attendingDoctor: 'Doctor',
  encounter: 'Encounter',
  encounters: 'Encounter',
  appointment: 'Appointment',
  appointments: 'Appointment',
  admission: 'Admission',
  admissions: 'Admission',
  bed: 'Bed',
  ward: 'Ward',
  prescription: 'Prescription',
  prescriptions: 'Prescription',
  order: 'InvestigationOrder',
  bill: 'Bill',
  bills: 'Bill',
  payment: 'Payment',
  payments: 'Payment',
  user: 'User',
  role: 'Role',
  nurse: 'User',
  study: 'RadiologyStudy',
  sample: 'LabSample',
  criticalResult: 'CriticalResult',
  receipt: 'GoodsReceipt',
  dispensing: 'PharmacyDispensing',
  tariff: 'Tariff',
  claim: 'Claim',
  careTeam: 'CareTeam',
  carePlan: 'CarePlan',
  schedule: 'SurgerySchedule',
  request: 'SurgeryRequest',
  po: 'PurchaseOrder',
  donor: 'Donor',
  employee: 'Employee',
  journal: 'Journal',
  account: 'ChartOfAccount',
  product: 'Product',
  service: 'DiagnosticService',
  parameter: 'DiagnosticParameter',
  chargeMaster: 'ChargeMaster',
};

const FK_FIELD_TO_MODEL: Record<string, string> = {
  hospitalId: 'Hospital',
  branchId: 'Branch',
  departmentId: 'Department',
  patientId: 'Patient',
  doctorId: 'Doctor',
  encounterId: 'Encounter',
  appointmentId: 'Appointment',
  admissionId: 'Admission',
  wardId: 'Ward',
  bedId: 'Bed',
  prescriptionId: 'Prescription',
  billId: 'Bill',
  paymentId: 'Payment',
  userId: 'User',
  roleId: 'Role',
  employeeId: 'Employee',
  journalId: 'Journal',
  accountId: 'ChartOfAccount',
  productId: 'Product',
  sampleId: 'LabSample',
  studyId: 'RadiologyStudy',
  donorId: 'Donor',
  tariffId: 'Tariff',
  claimId: 'Claim',
  chargeMasterId: 'ChargeMaster',
  careTeamId: 'CareTeam',
  carePlanId: 'CarePlan',
  serviceId: 'DiagnosticService',
  parameterId: 'DiagnosticParameter',
  criticalResultId: 'CriticalResult',
  receiptId: 'GoodsReceipt',
  dispensingId: 'PharmacyDispensing',
  poId: 'PurchaseOrder',
};

function toDelegateName(model: string): string {
  return model.charAt(0).toLowerCase() + model.slice(1);
}

async function getScopeWhere(
  model: string,
  tenantId: string,
  basePrisma: PrismaClient
): Promise<Record<string, any> | null> {
  if (GLOBAL_OR_PLATFORM_MODELS.has(model)) return null;
  if (model === 'SalaryStructure') {
    const employees = await basePrisma.employee.findMany({
      where: { tenantId },
      select: { id: true },
    });
    return { employeeId: { in: employees.map((e) => e.id) } };
  }
  const builder = PARENT_OWNERSHIP_PATH[model];
  return builder ? builder(tenantId) : { tenantId };
}

function mergeWhere(existingWhere: any, scopeWhere: Record<string, any>): Record<string, any> {
  if (!existingWhere || Object.keys(existingWhere).length === 0) {
    return scopeWhere;
  }
  return { AND: [existingWhere, scopeWhere] };
}

function assertWhereTenantMatches(where: any, tenantId: string, op: string) {
  if (where && typeof where.tenantId === 'string' && where.tenantId !== tenantId) {
    throw new TenantViolationError(
      `Cross-tenant ${op} violation: requested tenantId does not match context "${tenantId}"`
    );
  }
}

async function assertRecordOwnedByTenant(
  basePrisma: PrismaClient,
  model: string,
  where: any,
  tenantId: string,
  op: string,
  ownedCache?: Set<string>
) {
  if (ownedCache && typeof where?.id === 'string' && ownedCache.has(`${model}:${where.id}`)) {
    return;
  }
  const scope = await getScopeWhere(model, tenantId, basePrisma);
  if (!scope) return;
  const delegate = (basePrisma as any)[toDelegateName(model)];
  if (!delegate) return;
  if (!PARENT_OWNERSHIP_PATH[model]) {
    const existing = await delegate.findUnique({
      where,
      select: { tenantId: true },
    });
    if (!existing || existing.tenantId !== tenantId) {
      throw new TenantViolationError(
        `Cross-tenant ${op} blocked: ${model} does not belong to context "${tenantId}"`
      );
    }
    return;
  }

  // Parent-owned model: handle compound unique keys by resolving id first if needed
  const hasCompoundKey = where && Object.keys(where).some((k) => k.includes('_'));
  if (hasCompoundKey) {
    const rec = await delegate.findUnique({ where, select: { id: true } });
    if (!rec) {
      throw new TenantViolationError(
        `Cross-tenant ${op} blocked: ${model} not found in context "${tenantId}"`
      );
    }
    const count = await delegate.count({ where: mergeWhere({ id: rec.id }, scope) });
    if (count === 0) {
      throw new TenantViolationError(
        `Cross-tenant ${op} blocked: ${model} does not belong to context "${tenantId}"`
      );
    }
    return;
  }

  const count = await delegate.count({ where: mergeWhere(where, scope) });
  if (count === 0) {
    throw new TenantViolationError(
      `Cross-tenant ${op} blocked: ${model} does not belong to context "${tenantId}"`
    );
  }
}

async function validateScalarForeignKeys(
  obj: any,
  tenantId: string,
  basePrisma: PrismaClient,
  model: string,
  ownedCache?: Set<string>
) {
  if (!obj || typeof obj !== 'object') return;
  for (const [fk, targetModel] of Object.entries(FK_FIELD_TO_MODEL)) {
    const val = obj[fk];
    if (typeof val !== 'string' || !val) continue;
    if (model === 'InvestigationOrderItem' && fk === 'orderId') {
      await assertRecordOwnedByTenant(basePrisma, 'InvestigationOrder', { id: val }, tenantId, 'foreign key', ownedCache);
      continue;
    }
    await assertRecordOwnedByTenant(basePrisma, targetModel, { id: val }, tenantId, `foreign key (${fk})`, ownedCache);
  }
  if (model === 'InvestigationOrderItem' && typeof obj.orderId === 'string') {
    await assertRecordOwnedByTenant(basePrisma, 'InvestigationOrder', { id: obj.orderId }, tenantId, 'foreign key (orderId)', ownedCache);
  }
  if (model === 'InpatientOrderItem' && typeof obj.orderId === 'string') {
    await assertRecordOwnedByTenant(basePrisma, 'InpatientOrder', { id: obj.orderId }, tenantId, 'foreign key (orderId)', ownedCache);
  }
  if (model === 'MedicationAdministration' && typeof obj.orderId === 'string') {
    await assertRecordOwnedByTenant(basePrisma, 'MedicationOrder', { id: obj.orderId }, tenantId, 'foreign key (orderId)', ownedCache);
  }
}

async function validateNestedRelations(
  obj: any,
  tenantId: string,
  basePrisma: PrismaClient,
  currentModel: string,
  ownedCache?: Set<string>
) {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      await validateNestedRelations(item, tenantId, basePrisma, currentModel, ownedCache);
    }
    return;
  }

  if (typeof obj.tenantId === 'string' && obj.tenantId !== tenantId) {
    throw new TenantViolationError(
      `Cross-tenant write blocked: attempted to write ${currentModel} for foreign tenant "${obj.tenantId}"`
    );
  }

  await validateScalarForeignKeys(obj, tenantId, basePrisma, currentModel, ownedCache);

  for (const [key, val] of Object.entries(obj)) {
    if (!val || typeof val !== 'object') continue;
    const targetModel = RELATION_FIELD_TO_MODEL[key];

    if (targetModel && !GLOBAL_OR_PLATFORM_MODELS.has(targetModel)) {
      const rel = val as any;
      if (rel.connect) {
        const targets = Array.isArray(rel.connect) ? rel.connect : [rel.connect];
        for (const t of targets) {
          await assertRecordOwnedByTenant(basePrisma, targetModel, t, tenantId, 'nested connect');
        }
      }
      if (rel.connectOrCreate) {
        const items = Array.isArray(rel.connectOrCreate) ? rel.connectOrCreate : [rel.connectOrCreate];
        for (const item of items) {
          if (item.where) {
            const scope = await getScopeWhere(targetModel, tenantId, basePrisma);
            const delegate = (basePrisma as any)[toDelegateName(targetModel)];
            if (scope && delegate) {
              const found = await delegate.findUnique({ where: item.where, select: { id: true } });
              if (found) {
                await assertRecordOwnedByTenant(
                  basePrisma,
                  targetModel,
                  { id: found.id },
                  tenantId,
                  'nested connectOrCreate'
                );
              }
            }
          }
          if (item.create) {
            await validateNestedRelations(item.create, tenantId, basePrisma, targetModel);
          }
        }
      }
      if (rel.set) {
        const targets = Array.isArray(rel.set) ? rel.set : [rel.set];
        for (const t of targets) {
          await assertRecordOwnedByTenant(basePrisma, targetModel, t, tenantId, 'nested set');
        }
      }
      if (rel.disconnect && typeof rel.disconnect === 'object') {
        const targets = Array.isArray(rel.disconnect) ? rel.disconnect : [rel.disconnect];
        for (const t of targets) {
          await assertRecordOwnedByTenant(basePrisma, targetModel, t, tenantId, 'nested disconnect');
        }
      }
      if (rel.update) {
        const items = Array.isArray(rel.update) ? rel.update : [rel.update];
        for (const item of items) {
          if (item?.where) {
            await assertRecordOwnedByTenant(basePrisma, targetModel, item.where, tenantId, 'nested update');
          }
          await validateNestedRelations(item?.data ?? item, tenantId, basePrisma, targetModel);
        }
      }
      if (rel.updateMany) {
        const items = Array.isArray(rel.updateMany) ? rel.updateMany : [rel.updateMany];
        for (const item of items) {
          if (item?.where && Object.keys(item.where).length > 0) {
            const scope = await getScopeWhere(targetModel, tenantId, basePrisma);
            const delegate = (basePrisma as any)[toDelegateName(targetModel)];
            if (scope && delegate) {
              const total = await delegate.count({ where: item.where });
              if (total > 0) {
                const owned = await delegate.count({ where: mergeWhere(item.where, scope) });
                if (owned !== total) {
                  throw new TenantViolationError(
                    `Cross-tenant nested updateMany blocked on ${targetModel}`
                  );
                }
              }
            }
          }
          if (item?.data) {
            await validateNestedRelations(item.data, tenantId, basePrisma, targetModel);
          }
        }
      }
      if (rel.delete && typeof rel.delete === 'object') {
        const targets = Array.isArray(rel.delete) ? rel.delete : [rel.delete];
        for (const t of targets) {
          await assertRecordOwnedByTenant(basePrisma, targetModel, t, tenantId, 'nested delete');
        }
      }
      if (rel.deleteMany && typeof rel.deleteMany === 'object') {
        const targets = Array.isArray(rel.deleteMany) ? rel.deleteMany : [rel.deleteMany];
        for (const t of targets) {
          if (Object.keys(t).length > 0) {
            await assertRecordOwnedByTenant(basePrisma, targetModel, t, tenantId, 'nested deleteMany');
          }
        }
      }
      if (rel.upsert) {
        const items = Array.isArray(rel.upsert) ? rel.upsert : [rel.upsert];
        for (const item of items) {
          if (item?.where) {
            await assertRecordOwnedByTenant(basePrisma, targetModel, item.where, tenantId, 'nested upsert');
          }
        }
      }
      if (rel.create) {
        await validateNestedRelations(rel.create, tenantId, basePrisma, targetModel);
      }
      if (rel.createMany?.data) {
        await validateNestedRelations(rel.createMany.data, tenantId, basePrisma, targetModel);
      }
    } else if ((val as any).create || (val as any).createMany) {
      if ((val as any).create) await validateNestedRelations((val as any).create, tenantId, basePrisma, currentModel);
      if ((val as any).createMany?.data) {
        await validateNestedRelations((val as any).createMany.data, tenantId, basePrisma, currentModel);
      }
    }
  }
}

export function createTenantClient(tenantId: string, basePrisma: PrismaClient) {
  if (!tenantId || typeof tenantId !== 'string' || tenantId.trim().length === 0) {
    throw new TenantViolationError('Tenant context required: tenantId must be provided.');
  }

  const ownedCache = new Set<string>();

  return basePrisma.$extends({
    name: 'tenant-isolation-extension',
    query: {
      $allModels: {
        async findMany({ model, args, query }: any) {
          const scope = await getScopeWhere(model, tenantId, basePrisma);
          if (!scope) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'findMany');
          args.where = mergeWhere(args.where, scope);
          return query(args);
        },

        async findFirst({ model, args, query }: any) {
          const scope = await getScopeWhere(model, tenantId, basePrisma);
          if (!scope) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'findFirst');
          args.where = mergeWhere(args.where, scope);
          return query(args);
        },

        async findFirstOrThrow({ model, args, query }: any) {
          const scope = await getScopeWhere(model, tenantId, basePrisma);
          if (!scope) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'findFirstOrThrow');
          args.where = mergeWhere(args.where, scope);
          return query(args);
        },

        async findUnique({ model, args, query }: any) {
          const scope = await getScopeWhere(model, tenantId, basePrisma);
          if (!scope) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'findUnique');

          if (PARENT_OWNERSHIP_PATH[model]) {
            const delegate = (basePrisma as any)[toDelegateName(model)];
            const rec = await delegate.findUnique({ where: args.where, select: { id: true } });
            if (!rec) return null;
            const ownedCount = await delegate.count({ where: mergeWhere({ id: rec.id }, scope) });
            if (ownedCount === 0) return null;
            return query(args);
          }

          const callerHadSelect = Boolean(args.select);
          const callerSelectedTenantId = Boolean(args.select?.tenantId);
          if (callerHadSelect && !callerSelectedTenantId) {
            args.select = { ...args.select, tenantId: true };
          }
          const result = await query(args);
          if (!result) return null;
          if (result.tenantId !== tenantId) return null;
          if (callerHadSelect && !callerSelectedTenantId) {
            delete result.tenantId;
          }
          return result;
        },

        async findUniqueOrThrow({ model, args, query }: any) {
          const scope = await getScopeWhere(model, tenantId, basePrisma);
          if (!scope) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'findUniqueOrThrow');

          if (PARENT_OWNERSHIP_PATH[model]) {
            await assertRecordOwnedByTenant(basePrisma, model, args.where, tenantId, 'findUniqueOrThrow');
            return query(args);
          }

          const callerHadSelect = Boolean(args.select);
          const callerSelectedTenantId = Boolean(args.select?.tenantId);
          if (callerHadSelect && !callerSelectedTenantId) {
            args.select = { ...args.select, tenantId: true };
          }
          const result = await query(args);
          if (!result || result.tenantId !== tenantId) {
            throw new TenantViolationError(
              `Cross-tenant findUniqueOrThrow blocked for ${model} in context "${tenantId}"`
            );
          }
          if (callerHadSelect && !callerSelectedTenantId) {
            delete result.tenantId;
          }
          return result;
        },

        async count({ model, args, query }: any) {
          const scope = await getScopeWhere(model, tenantId, basePrisma);
          if (!scope) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'count');
          args.where = mergeWhere(args.where, scope);
          return query(args);
        },

        async aggregate({ model, args, query }: any) {
          const scope = await getScopeWhere(model, tenantId, basePrisma);
          if (!scope) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'aggregate');
          args.where = mergeWhere(args.where, scope);
          return query(args);
        },

        async groupBy({ model, args, query }: any) {
          const scope = await getScopeWhere(model, tenantId, basePrisma);
          if (!scope) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'groupBy');
          args.where = mergeWhere(args.where, scope);
          return query(args);
        },

        async create({ model, args, query }: any) {
          const scope = await getScopeWhere(model, tenantId, basePrisma);
          if (!scope) return query(args);
          const data = args.data as any;
          await validateNestedRelations(data, tenantId, basePrisma, model, ownedCache);
          if (!PARENT_OWNERSHIP_PATH[model]) {
            data.tenantId = tenantId;
          }
          const created = await query(args);
          if (created && typeof created.id === 'string' && ownedCache.size < 500) {
            ownedCache.add(`${model}:${created.id}`);
          }
          return created;
        },

        async createMany({ model, args, query }: any) {
          const scope = await getScopeWhere(model, tenantId, basePrisma);
          if (!scope) return query(args);
          const items = Array.isArray(args.data) ? args.data : [args.data];
          for (const item of items) {
            if (item.tenantId && item.tenantId !== tenantId) {
              throw new TenantViolationError(
                `Cross-tenant createMany blocked: attempted to create ${model} for foreign tenant "${item.tenantId}"`
              );
            }
            await validateScalarForeignKeys(item, tenantId, basePrisma, model, ownedCache);
            if (!PARENT_OWNERSHIP_PATH[model]) {
              item.tenantId = tenantId;
            }
          }
          return query(args);
        },

        async update({ model, args, query }: any) {
          const scope = await getScopeWhere(model, tenantId, basePrisma);
          if (!scope) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'update');
          if (args.data?.tenantId && args.data.tenantId !== tenantId) {
            throw new TenantViolationError(
              `Cross-tenant update blocked: cannot reassign tenantId on ${model}`
            );
          }
          if (args.data && 'tenantId' in args.data) {
            delete args.data.tenantId;
          }
          await validateNestedRelations(args.data, tenantId, basePrisma, model);
          await assertRecordOwnedByTenant(basePrisma, model, args.where, tenantId, 'update');
          return query(args);
        },

        async updateMany({ model, args, query }: any) {
          const scope = await getScopeWhere(model, tenantId, basePrisma);
          if (!scope) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'updateMany');
          if (args.data?.tenantId && args.data.tenantId !== tenantId) {
            throw new TenantViolationError(
              `Cross-tenant updateMany blocked: cannot reassign tenantId on ${model}`
            );
          }
          if (args.data && 'tenantId' in args.data) {
            delete args.data.tenantId;
          }
          await validateScalarForeignKeys(args.data, tenantId, basePrisma, model);
          args.where = mergeWhere(args.where, scope);
          return query(args);
        },

        async delete({ model, args, query }: any) {
          const scope = await getScopeWhere(model, tenantId, basePrisma);
          if (!scope) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'delete');
          await assertRecordOwnedByTenant(basePrisma, model, args.where, tenantId, 'delete');
          return query(args);
        },

        async deleteMany({ model, args, query }: any) {
          const scope = await getScopeWhere(model, tenantId, basePrisma);
          if (!scope) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'deleteMany');
          args.where = mergeWhere(args.where, scope);
          return query(args);
        },

        async upsert({ model, args, query }: any) {
          const scope = await getScopeWhere(model, tenantId, basePrisma);
          if (!scope) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'upsert');
          await validateNestedRelations(args.create, tenantId, basePrisma, model);
          if (args.update?.tenantId && args.update.tenantId !== tenantId) {
            throw new TenantViolationError(
              `Cross-tenant upsert blocked: cannot reassign tenantId on ${model}`
            );
          }
          if (args.update && 'tenantId' in args.update) {
            delete args.update.tenantId;
          }
          await validateNestedRelations(args.update, tenantId, basePrisma, model);
          if (!PARENT_OWNERSHIP_PATH[model]) {
            args.create.tenantId = tenantId;
          }

          const delegate = (basePrisma as any)[toDelegateName(model)];
          if (!PARENT_OWNERSHIP_PATH[model]) {
            const existing = await delegate.findUnique({
              where: args.where,
              select: { tenantId: true },
            });
            if (existing && existing.tenantId !== tenantId) {
              throw new TenantViolationError(
                `Cross-tenant upsert blocked: ${model} belongs to another tenant`
              );
            }
          } else {
            const existing = await delegate.findUnique({
              where: args.where,
              select: { id: true },
            });
            if (existing) {
              await assertRecordOwnedByTenant(basePrisma, model, { id: existing.id }, tenantId, 'upsert');
            }
          }
          return query(args);
        },
      },
    },
  });
}
