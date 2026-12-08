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
  SalaryStructure: (t) => ({ employeeId: { in: [] } }), // resolved dynamically in getScopeWhere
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

/**
 * Complete schema-derived foreign-key policies per model for every `@relation(fields: [...])`
 * in `packages/database/prisma/schema.prisma`.
 */
export const MODEL_FK_POLICIES: Record<string, Record<string, string>> = {
  Hospital: { tenantId: 'Tenant', enterpriseId: 'Enterprise' },
  Branch: { hospitalId: 'Hospital' },
  Department: { branchId: 'Branch' },
  User: { tenantId: 'Tenant' },
  Session: { userId: 'User' },
  Role: { tenantId: 'Tenant' },
  RolePermission: { roleId: 'Role', permissionId: 'Permission' },
  UserRole: { userId: 'User', roleId: 'Role' },
  Staff: { userId: 'User', branchId: 'Branch', departmentId: 'Department' },
  Doctor: { userId: 'User', staffId: 'Staff', branchId: 'Branch', departmentId: 'Department' },
  SystemSetting: { tenantId: 'Tenant' },
  HospitalSetting: { hospitalId: 'Hospital' },
  AuditLog: { tenantId: 'Tenant' },
  TenantEntitlement: { tenantId: 'Tenant' },
  PatientIdentifier: { patientId: 'Patient' },
  EmergencyContact: { patientId: 'Patient' },
  PatientAllergy: { patientId: 'Patient', recordedById: 'User' },
  PatientAlert: { patientId: 'Patient', recordedById: 'User' },
  Appointment: { patientId: 'Patient', doctorId: 'Doctor', departmentId: 'Department', branchId: 'Branch' },
  Queue: { patientId: 'Patient', appointmentId: 'Appointment', doctorId: 'Doctor', departmentId: 'Department', branchId: 'Branch' },
  Encounter: { patientId: 'Patient', doctorId: 'Doctor', departmentId: 'Department', branchId: 'Branch', appointmentId: 'Appointment' },
  EncounterNote: { encounterId: 'Encounter', authorId: 'User' },
  ClinicalHistory: { encounterId: 'Encounter' },
  VitalRecord: { encounterId: 'Encounter', recordedById: 'User' },
  ClinicalExamination: { encounterId: 'Encounter' },
  EncounterDiagnosis: { encounterId: 'Encounter' },
  Prescription: { patientId: 'Patient', encounterId: 'Encounter', doctorId: 'Doctor' },
  PrescriptionItem: { prescriptionId: 'Prescription', medicationId: 'MedicationReference' },
  InvestigationOrder: { patientId: 'Patient', encounterId: 'Encounter', doctorId: 'Doctor' },
  InvestigationOrderItem: { orderId: 'InvestigationOrder', serviceId: 'DiagnosticService' },
  FollowUp: { encounterId: 'Encounter', patientId: 'Patient', doctorId: 'Doctor' },
  DoctorSchedule: { doctorId: 'Doctor', branchId: 'Branch' },
  PatientConsent: { patientId: 'Patient' },
  PatientDocument: { patientId: 'Patient', uploadedById: 'User', deletedById: 'User' },
  EncounterReferral: { encounterId: 'Encounter', toDepartmentId: 'Department', toDoctorId: 'Doctor' },
  MedicalCertificate: { encounterId: 'Encounter', patientId: 'Patient', doctorId: 'Doctor' },
  Admission: { patientId: 'Patient', encounterId: 'Encounter', departmentId: 'Department', admittingDocId: 'Doctor', attendingDocId: 'Doctor' },
  Ward: { branchId: 'Branch', departmentId: 'Department' },
  Room: { wardId: 'Ward' },
  Bed: { wardId: 'Ward', roomId: 'Room' },
  BedAllocation: { admissionId: 'Admission', bedId: 'Bed', allocatedById: 'User', releasedById: 'User' },
  BedReservation: { bedId: 'Bed', patientId: 'Patient', reservedById: 'User' },
  CareTeam: { encounterId: 'Encounter' },
  CareTeamMember: { careTeamId: 'CareTeam', userId: 'User' },
  NurseAssignment: { nurseId: 'User' },
  NursingAssessment: { admissionId: 'Admission', nurseId: 'User' },
  NursingNote: { admissionId: 'Admission', nurseId: 'User' },
  IntakeOutputRecord: { admissionId: 'Admission', recordedById: 'User' },
  CarePlan: { admissionId: 'Admission', assignedToId: 'User' },
  CarePlanItem: { carePlanId: 'CarePlan' },
  DoctorRound: { admissionId: 'Admission', doctorId: 'Doctor' },
  ClinicalProcedure: { admissionId: 'Admission', doctorId: 'Doctor' },
  InpatientOrder: { admissionId: 'Admission', doctorId: 'Doctor' },
  InpatientOrderItem: { orderId: 'InpatientOrder' },
  MedicationOrder: { admissionId: 'Admission', doctorId: 'Doctor' },
  MedicationAdministration: { orderId: 'MedicationOrder', nurseId: 'User' },
  Transfer: { admissionId: 'Admission', fromBedId: 'Bed', toBedId: 'Bed', requestedById: 'User', approvedById: 'User' },
  DischargePlan: { admissionId: 'Admission', plannedById: 'User' },
  DischargeSummary: { admissionId: 'Admission', completedById: 'User' },
  DiagnosticService: { categoryId: 'DiagnosticCategory', specimenTypeId: 'SpecimenType' },
  DiagnosticPanel: { serviceId: 'DiagnosticService', parameterId: 'DiagnosticParameter' },
  DiagnosticParameterRange: { parameterId: 'DiagnosticParameter' },
  LabSample: { orderItemId: 'InvestigationOrderItem', patientId: 'Patient', specimenTypeId: 'SpecimenType', collectedById: 'User' },
  LabResult: { sampleId: 'LabSample', parameterId: 'DiagnosticParameter', enteredById: 'User', verifiedById: 'User' },
  CriticalResult: { patientId: 'Patient', orderItemId: 'InvestigationOrderItem' },
  CriticalResultAcknowledgment: { criticalResultId: 'CriticalResult', acknowledgedById: 'User' },
  RadiologyStudy: { orderItemId: 'InvestigationOrderItem', patientId: 'Patient', technicianId: 'User' },
  RadiologyReport: { studyId: 'RadiologyStudy', reportedById: 'User', verifiedById: 'User' },
  RadiologyImage: { studyId: 'RadiologyStudy', uploadedById: 'User' },
  Product: { categoryId: 'ProductCategory', genericId: 'GenericMedicine', unitId: 'Unit' },
  InventoryBatch: { productId: 'Product', locationId: 'InventoryLocation', supplierId: 'Supplier' },
  InventoryLedger: { productId: 'Product', batchId: 'InventoryBatch', locationId: 'InventoryLocation', userId: 'User' },
  GoodsReceipt: { supplierId: 'Supplier', receivedById: 'User' },
  GoodsReceiptItem: { receiptId: 'GoodsReceipt', productId: 'Product' },
  PharmacyDispensing: { locationId: 'InventoryLocation', prescriptionId: 'Prescription', patientId: 'Patient', dispensedById: 'User' },
  PharmacyDispensingItem: { dispensingId: 'PharmacyDispensing', productId: 'Product', batchId: 'InventoryBatch' },
  Tariff: { hospitalId: 'Hospital' },
  TariffItem: { tariffId: 'Tariff', chargeMasterId: 'ChargeMaster' },
  Bill: { patientId: 'Patient', encounterId: 'Encounter', hospitalId: 'Hospital', branchId: 'Branch', tariffId: 'Tariff', createdById: 'User' },
  BillItem: { billId: 'Bill', chargeMasterId: 'ChargeMaster' },
  Payment: { billId: 'Bill', patientId: 'Patient', receivedById: 'User' },
  PaymentAllocation: { paymentId: 'Payment' },
  Refund: { paymentId: 'Payment', refundedById: 'User' },
  PatientInsurance: { patientId: 'Patient', providerId: 'InsuranceProvider', tpaId: 'Tpa' },
  Claim: { billId: 'Bill', providerId: 'InsuranceProvider', tpaId: 'Tpa' },
  ClaimSettlement: { claimId: 'Claim', recordedById: 'User' },
  TriageAssessment: { encounterId: 'Encounter', triageNurseId: 'User' },
  EmergencyResuscitationEvent: { encounterId: 'Encounter', recordedById: 'User' },
  OperatingTheatre: { branchId: 'Branch' },
  SurgeryRequest: { patientId: 'Patient', encounterId: 'Encounter', requestedById: 'Doctor' },
  SurgerySchedule: { requestId: 'SurgeryRequest', otId: 'OperatingTheatre' },
  SurgicalTeam: { scheduleId: 'SurgerySchedule', userId: 'User' },
  OTProcedureNote: { scheduleId: 'SurgerySchedule', authorId: 'Doctor' },
  ImplantRecord: { scheduleId: 'SurgerySchedule', patientId: 'Patient' },
  ICUFlowsheet: { encounterId: 'Encounter', recordedById: 'User' },
  PurchaseRequest: { branchId: 'Branch', departmentId: 'Department', requestedById: 'User' },
  PurchaseRequestItem: { requestId: 'PurchaseRequest', productId: 'Product' },
  PurchaseOrder: { supplierId: 'Supplier', requestId: 'PurchaseRequest', createdById: 'User' },
  PurchaseOrderItem: { poId: 'PurchaseOrder', productId: 'Product' },
  BloodDonation: { donorId: 'Donor', collectedById: 'User' },
  BloodComponent: { donationId: 'BloodDonation' },
  BloodIssue: { componentId: 'BloodComponent', patientId: 'Patient', encounterId: 'Encounter', issuedById: 'User' },
  SterilizationCycle: { operatorId: 'User' },
  DietOrder: { patientId: 'Patient', encounterId: 'Encounter', dietTypeId: 'DietType', doctorId: 'Doctor' },
  HousekeepingTask: { branchId: 'Branch', assignedToId: 'User' },
  AmbulanceTrip: { ambulanceId: 'Ambulance', patientId: 'Patient', encounterId: 'Encounter', driverId: 'User' },
  Subscription: { enterpriseId: 'Enterprise' },
  FeatureEntitlement: { subscriptionId: 'Subscription' },
  Employee: { userId: 'User', departmentId: 'Department', reportingManagerId: 'Employee' },
  EmployeeCredential: { employeeId: 'Employee' },
  Attendance: { employeeId: 'Employee' },
  LeaveRequest: { employeeId: 'Employee', approvedById: 'User' },
  Payslip: { employeeId: 'Employee', payrollPeriodId: 'PayrollPeriod' },
  SalaryStructure: { employeeId: 'Employee' },
  ChartOfAccount: { parentAccountId: 'ChartOfAccount' },
  Journal: { createdById: 'User' },
  JournalLine: { journalId: 'Journal', accountId: 'ChartOfAccount' },
  Asset: { assignedToId: 'Employee' },
  MaintenanceTask: { assetId: 'Asset', assignedToId: 'User' },
  PatientFeedback: { patientId: 'Patient', encounterId: 'Encounter' },
  SecurityEvent: { userId: 'User' },
  TelemedicineSession: { tenantId: 'Tenant', appointmentId: 'Appointment', encounterId: 'Encounter', patientId: 'Patient', doctorId: 'Doctor' },
  IncidentNotification: { incidentId: 'SecurityIncident' },
};

const RELATION_FIELD_TO_MODEL: Record<string, string> = {
  hospital: 'Hospital',
  enterprise: 'Enterprise',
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
  requestedBy: 'Doctor',
  author: 'User',
  recordedBy: 'User',
  uploadedBy: 'User',
  deletedBy: 'User',
  allocatedBy: 'User',
  releasedBy: 'User',
  reservedBy: 'User',
  collectedBy: 'User',
  enteredBy: 'User',
  verifiedBy: 'User',
  acknowledgedBy: 'User',
  reportedBy: 'User',
  receivedBy: 'User',
  dispensedBy: 'User',
  createdBy: 'User',
  refundedBy: 'User',
  approvedBy: 'User',
  plannedBy: 'User',
  completedBy: 'User',
  issuedBy: 'User',
  triageNurse: 'User',
  assignedTo: 'User',
  driver: 'User',
  operator: 'User',
  technician: 'User',
  encounter: 'Encounter',
  encounters: 'Encounter',
  appointment: 'Appointment',
  appointments: 'Appointment',
  admission: 'Admission',
  admissions: 'Admission',
  bed: 'Bed',
  fromBed: 'Bed',
  toBed: 'Bed',
  room: 'Room',
  ward: 'Ward',
  prescription: 'Prescription',
  prescriptions: 'Prescription',
  order: 'InvestigationOrder',
  orderItem: 'InvestigationOrderItem',
  bill: 'Bill',
  bills: 'Bill',
  payment: 'Payment',
  payments: 'Payment',
  user: 'User',
  role: 'Role',
  nurse: 'User',
  staff: 'Staff',
  study: 'RadiologyStudy',
  sample: 'LabSample',
  criticalResult: 'CriticalResult',
  receipt: 'GoodsReceipt',
  dispensing: 'PharmacyDispensing',
  tariff: 'Tariff',
  claim: 'Claim',
  provider: 'InsuranceProvider',
  tpa: 'Tpa',
  careTeam: 'CareTeam',
  carePlan: 'CarePlan',
  schedule: 'SurgerySchedule',
  ot: 'OperatingTheatre',
  request: 'SurgeryRequest',
  po: 'PurchaseOrder',
  supplier: 'Supplier',
  location: 'InventoryLocation',
  batch: 'InventoryBatch',
  donor: 'Donor',
  donation: 'BloodDonation',
  component: 'BloodComponent',
  dietType: 'DietType',
  ambulance: 'Ambulance',
  employee: 'Employee',
  manager: 'Employee',
  payrollPeriod: 'PayrollPeriod',
  journal: 'Journal',
  account: 'ChartOfAccount',
  parent: 'ChartOfAccount',
  asset: 'Asset',
  product: 'Product',
  category: 'ProductCategory',
  generic: 'GenericMedicine',
  unit: 'Unit',
  service: 'DiagnosticService',
  parameter: 'DiagnosticParameter',
  specimenType: 'SpecimenType',
  chargeMaster: 'ChargeMaster',
  subscription: 'Subscription',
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
  const modelPolicies = MODEL_FK_POLICIES[model];
  if (!modelPolicies) return;

  for (const [fk, targetModel] of Object.entries(modelPolicies)) {
    const val = obj[fk];
    if (typeof val !== 'string' || !val) continue;
    if (targetModel === 'Tenant') {
      if (val !== tenantId) {
        throw new TenantViolationError(
          `Cross-tenant write blocked: ${model}.${fk} references foreign tenant "${val}"`
        );
      }
      continue;
    }
    if (GLOBAL_OR_PLATFORM_MODELS.has(targetModel)) {
      continue;
    }
    await assertRecordOwnedByTenant(basePrisma, targetModel, { id: val }, tenantId, `foreign key (${model}.${fk})`, ownedCache);
  }
}

function resolveRelationTargetModel(parentModel: string, relKey: string): string | undefined {
  if (parentModel === 'InpatientOrderItem' && relKey === 'order') return 'InpatientOrder';
  if (parentModel === 'MedicationAdministration' && relKey === 'order') return 'MedicationOrder';
  if ((parentModel === 'PurchaseRequestItem' || parentModel === 'PurchaseOrder') && relKey === 'request') {
    return 'PurchaseRequest';
  }
  if (parentModel === 'DiagnosticService' && relKey === 'category') return 'DiagnosticCategory';
  if ((parentModel === 'CarePlan' || parentModel === 'HousekeepingTask' || parentModel === 'MaintenanceTask') && relKey === 'assignedTo') {
    return 'User';
  }
  if (parentModel === 'Asset' && relKey === 'assignedTo') return 'Employee';
  return RELATION_FIELD_TO_MODEL[relKey];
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
    const targetModel = resolveRelationTargetModel(currentModel, key);

    if (targetModel && !GLOBAL_OR_PLATFORM_MODELS.has(targetModel)) {
      const rel = val as any;
      if (rel.connect) {
        const targets = Array.isArray(rel.connect) ? rel.connect : [rel.connect];
        for (const t of targets) {
          await assertRecordOwnedByTenant(basePrisma, targetModel, t, tenantId, 'nested connect', ownedCache);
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
                  'nested connectOrCreate',
                  ownedCache
                );
              }
            }
          }
          if (item.create) {
            await validateNestedRelations(item.create, tenantId, basePrisma, targetModel, ownedCache);
          }
        }
      }
      if (rel.set) {
        const targets = Array.isArray(rel.set) ? rel.set : [rel.set];
        for (const t of targets) {
          await assertRecordOwnedByTenant(basePrisma, targetModel, t, tenantId, 'nested set', ownedCache);
        }
      }
      if (rel.disconnect && typeof rel.disconnect === 'object') {
        const targets = Array.isArray(rel.disconnect) ? rel.disconnect : [rel.disconnect];
        for (const t of targets) {
          await assertRecordOwnedByTenant(basePrisma, targetModel, t, tenantId, 'nested disconnect', ownedCache);
        }
      }
      if (rel.update) {
        const items = Array.isArray(rel.update) ? rel.update : [rel.update];
        for (const item of items) {
          if (item?.where) {
            await assertRecordOwnedByTenant(basePrisma, targetModel, item.where, tenantId, 'nested update', ownedCache);
          }
          const payload = item?.data ?? item;
          if (payload && typeof payload.tenantId === 'string' && payload.tenantId !== tenantId) {
            throw new TenantViolationError(`Cross-tenant nested update blocked: cannot reassign tenantId on ${targetModel}`);
          }
          await validateNestedRelations(payload, tenantId, basePrisma, targetModel, ownedCache);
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
            if (typeof item.data.tenantId === 'string' && item.data.tenantId !== tenantId) {
              throw new TenantViolationError(`Cross-tenant nested updateMany blocked: cannot reassign tenantId on ${targetModel}`);
            }
            await validateNestedRelations(item.data, tenantId, basePrisma, targetModel, ownedCache);
          }
        }
      }
      if (rel.delete && typeof rel.delete === 'object') {
        const targets = Array.isArray(rel.delete) ? rel.delete : [rel.delete];
        for (const t of targets) {
          await assertRecordOwnedByTenant(basePrisma, targetModel, t, tenantId, 'nested delete', ownedCache);
        }
      }
      if (rel.deleteMany && typeof rel.deleteMany === 'object') {
        const targets = Array.isArray(rel.deleteMany) ? rel.deleteMany : [rel.deleteMany];
        for (const t of targets) {
          if (Object.keys(t).length > 0) {
            await assertRecordOwnedByTenant(basePrisma, targetModel, t, tenantId, 'nested deleteMany', ownedCache);
          }
        }
      }
      if (rel.upsert) {
        const items = Array.isArray(rel.upsert) ? rel.upsert : [rel.upsert];
        for (const item of items) {
          if (item?.where) {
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
                  'nested upsert',
                  ownedCache
                );
              }
            }
          }
          if (item?.create) {
            await validateNestedRelations(item.create, tenantId, basePrisma, targetModel, ownedCache);
            if (!PARENT_OWNERSHIP_PATH[targetModel]) {
              item.create.tenantId = tenantId;
            }
          }
          if (item?.update) {
            if (typeof item.update.tenantId === 'string' && item.update.tenantId !== tenantId) {
              throw new TenantViolationError(
                `Cross-tenant nested upsert blocked: cannot reassign tenantId on ${targetModel}`
              );
            }
            if ('tenantId' in item.update) {
              delete item.update.tenantId;
            }
            await validateNestedRelations(item.update, tenantId, basePrisma, targetModel, ownedCache);
          }
        }
      }
      if (rel.create) {
        await validateNestedRelations(rel.create, tenantId, basePrisma, targetModel, ownedCache);
      }
      if (rel.createMany?.data) {
        await validateNestedRelations(rel.createMany.data, tenantId, basePrisma, targetModel, ownedCache);
      }
    } else if ((val as any).create || (val as any).createMany) {
      if ((val as any).create) await validateNestedRelations((val as any).create, tenantId, basePrisma, currentModel, ownedCache);
      if ((val as any).createMany?.data) {
        await validateNestedRelations((val as any).createMany.data, tenantId, basePrisma, currentModel, ownedCache);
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
            await assertRecordOwnedByTenant(basePrisma, model, args.where, tenantId, 'findUniqueOrThrow', ownedCache);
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
          await validateNestedRelations(args.data, tenantId, basePrisma, model, ownedCache);
          await assertRecordOwnedByTenant(basePrisma, model, args.where, tenantId, 'update', ownedCache);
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
          await validateScalarForeignKeys(args.data, tenantId, basePrisma, model, ownedCache);
          args.where = mergeWhere(args.where, scope);
          return query(args);
        },

        async delete({ model, args, query }: any) {
          const scope = await getScopeWhere(model, tenantId, basePrisma);
          if (!scope) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'delete');
          await assertRecordOwnedByTenant(basePrisma, model, args.where, tenantId, 'delete', ownedCache);
          if (typeof args.where?.id === 'string') {
            ownedCache.delete(`${model}:${args.where.id}`);
          }
          return query(args);
        },

        async deleteMany({ model, args, query }: any) {
          const scope = await getScopeWhere(model, tenantId, basePrisma);
          if (!scope) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'deleteMany');
          for (const key of ownedCache) {
            if (key.startsWith(`${model}:`)) ownedCache.delete(key);
          }
          args.where = mergeWhere(args.where, scope);
          return query(args);
        },

        async upsert({ model, args, query }: any) {
          const scope = await getScopeWhere(model, tenantId, basePrisma);
          if (!scope) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'upsert');
          await validateNestedRelations(args.create, tenantId, basePrisma, model, ownedCache);
          if (args.update?.tenantId && args.update.tenantId !== tenantId) {
            throw new TenantViolationError(
              `Cross-tenant upsert blocked: cannot reassign tenantId on ${model}`
            );
          }
          if (args.update && 'tenantId' in args.update) {
            delete args.update.tenantId;
          }
          await validateNestedRelations(args.update, tenantId, basePrisma, model, ownedCache);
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
              await assertRecordOwnedByTenant(basePrisma, model, { id: existing.id }, tenantId, 'upsert', ownedCache);
            }
          }
          return query(args);
        },
      },
    },
  });
}
