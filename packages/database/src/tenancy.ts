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
  UserMfa: (t) => ({ user: { tenantId: t } }),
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
  DischargeDiagnosis: (t) => ({ summary: { admission: { tenantId: t } } }),
  DischargeMedication: (t) => ({ summary: { admission: { tenantId: t } } }),
  DischargeInstruction: (t) => ({ summary: { admission: { tenantId: t } } }),
  DischargeFollowUp: (t) => ({ summary: { admission: { tenantId: t } } }),
  DischargeApproval: (t) => ({ summary: { admission: { tenantId: t } } }),
  DocumentVersion: (t) => ({ document: { tenantId: t } }),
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
  DischargeDiagnosis: { summaryId: 'DischargeSummary' },
  DischargeMedication: { summaryId: 'DischargeSummary' },
  DischargeInstruction: { summaryId: 'DischargeSummary' },
  DischargeFollowUp: { summaryId: 'DischargeSummary' },
  DischargeApproval: { summaryId: 'DischargeSummary' },
  MedicalDocument: { categoryId: 'DocumentCategory' },
  DocumentVersion: { documentId: 'MedicalDocument' },
  DocumentAuditLog: { documentId: 'MedicalDocument' },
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
  ChartOfAccount: { parentAccountId: 'ChartOfAccount' },
  Journal: { createdById: 'User' },
  JournalLine: { journalId: 'Journal', accountId: 'ChartOfAccount' },
  Asset: { assignedToId: 'Employee' },
  MaintenanceTask: { assetId: 'Asset', assignedToId: 'User' },
  PatientFeedback: { patientId: 'Patient', encounterId: 'Encounter' },
  SecurityEvent: { userId: 'User' },
  TelemedicineSession: { tenantId: 'Tenant', appointmentId: 'Appointment', encounterId: 'Encounter', patientId: 'Patient', doctorId: 'Doctor' },
  UserMfa: { userId: 'User' },
  AssessmentHandover: { assessmentId: 'PatientVitalsAssessment' },
  AssessmentAuditLog: { assessmentId: 'PatientVitalsAssessment' },
  IncidentNotification: { incidentId: 'SecurityIncident' },
  ScheduledReportRun: { scheduledReportId: 'ScheduledReport' },
};

export const MODEL_RELATION_TARGETS: Record<string, Record<string, string>> = {
  Tenant: { hospitals: 'Hospital', users: 'User', roles: 'Role', auditLogs: 'AuditLog', systemSettings: 'SystemSetting', entitlements: 'TenantEntitlement', telemedicineSessions: 'TelemedicineSession' },
  Hospital: { tenant: 'Tenant', branches: 'Branch', settings: 'HospitalSetting', tariffs: 'Tariff', bills: 'Bill', enterprise: 'Enterprise' },
  Branch: { hospital: 'Hospital', departments: 'Department', staff: 'Staff', doctors: 'Doctor', Appointment: 'Appointment', Queue: 'Queue', Encounter: 'Encounter', wards: 'Ward', bills: 'Bill', operatingTheatres: 'OperatingTheatre', purchaseRequests: 'PurchaseRequest', housekeepingTasks: 'HousekeepingTask', schedules: 'DoctorSchedule' },
  Department: { branch: 'Branch', staff: 'Staff', doctors: 'Doctor', Appointment: 'Appointment', Queue: 'Queue', Encounter: 'Encounter', admissions: 'Admission', wards: 'Ward', purchaseRequests: 'PurchaseRequest', Employee: 'Employee', referrals: 'EncounterReferral' },
  User: { tenant: 'Tenant', roles: 'UserRole', staffRecord: 'Staff', doctorRecord: 'Doctor', sessions: 'Session', mfa: 'UserMfa', PatientAllergy: 'PatientAllergy', PatientAlert: 'PatientAlert', EncounterNote: 'EncounterNote', VitalRecord: 'VitalRecord', bedAllocations: 'BedAllocation', bedReleases: 'BedAllocation', bedReservations: 'BedReservation', careTeamMembers: 'CareTeamMember', nurseAssignments: 'NurseAssignment', nursingAssessments: 'NursingAssessment', nursingNotes: 'NursingNote', intakeOutputRecords: 'IntakeOutputRecord', carePlans: 'CarePlan', medicationAdministrations: 'MedicationAdministration', transfersRequested: 'Transfer', transfersApproved: 'Transfer', dischargePlans: 'DischargePlan', dischargeSummaries: 'DischargeSummary', samplesCollected: 'LabSample', resultsEntered: 'LabResult', resultsVerified: 'LabResult', criticalAcks: 'CriticalResultAcknowledgment', studiesPerformed: 'RadiologyStudy', radiologyReports: 'RadiologyReport', radiologyVerifs: 'RadiologyReport', radiologyImagesUploaded: 'RadiologyImage', dispensingsDone: 'PharmacyDispensing', ledgerEntries: 'InventoryLedger', goodsReceived: 'GoodsReceipt', billsCreated: 'Bill', paymentsReceived: 'Payment', refundsProcessed: 'Refund', claimSettlements: 'ClaimSettlement', triageAssessments: 'TriageAssessment', emergencyResuscitations: 'EmergencyResuscitationEvent', surgicalTeams: 'SurgicalTeam', icuFlowsheets: 'ICUFlowsheet', prRequested: 'PurchaseRequest', poCreated: 'PurchaseOrder', bloodCollections: 'BloodDonation', bloodIssues: 'BloodIssue', sterilizationCycles: 'SterilizationCycle', housekeepingTasks: 'HousekeepingTask', ambulanceTripsDriven: 'AmbulanceTrip', employeeProfile: 'Employee', approvedLeaves: 'LeaveRequest', createdJournals: 'Journal', assignedMaintenance: 'MaintenanceTask', securityEvents: 'SecurityEvent', uploadedPatientDocs: 'PatientDocument', deletedPatientDocs: 'PatientDocument' },
  UserMfa: { user: 'User' },
  Session: { user: 'User' },
  Role: { tenant: 'Tenant', permissions: 'RolePermission', users: 'UserRole' },
  Permission: { roles: 'RolePermission' },
  RolePermission: { role: 'Role', permission: 'Permission' },
  UserRole: { user: 'User', role: 'Role' },
  Staff: { user: 'User', branch: 'Branch', department: 'Department', doctor: 'Doctor' },
  Doctor: { user: 'User', staff: 'Staff', branch: 'Branch', department: 'Department', Appointment: 'Appointment', Queue: 'Queue', Encounter: 'Encounter', Prescription: 'Prescription', InvestigationOrder: 'InvestigationOrder', FollowUp: 'FollowUp', admissionsAdmitting: 'Admission', admissionsAttending: 'Admission', doctorRounds: 'DoctorRound', clinicalProcedures: 'ClinicalProcedure', inpatientOrders: 'InpatientOrder', medicationOrders: 'MedicationOrder', surgeryRequests: 'SurgeryRequest', otProcedureNotes: 'OTProcedureNote', dietOrders: 'DietOrder', schedules: 'DoctorSchedule', issuedCertificates: 'MedicalCertificate', incomingReferrals: 'EncounterReferral', telemedicineSessions: 'TelemedicineSession' },
  SystemSetting: { tenant: 'Tenant' },
  HospitalSetting: { hospital: 'Hospital' },
  AuditLog: { tenant: 'Tenant' },
  TenantEntitlement: { tenant: 'Tenant' },
  Patient: { identifiers: 'PatientIdentifier', emergencyContacts: 'EmergencyContact', allergies: 'PatientAllergy', alerts: 'PatientAlert', appointments: 'Appointment', encounters: 'Encounter', prescriptions: 'Prescription', investigationOrders: 'InvestigationOrder', queues: 'Queue', telemedicineSessions: 'TelemedicineSession', FollowUp: 'FollowUp', consents: 'PatientConsent', documents: 'PatientDocument', certificates: 'MedicalCertificate', admissions: 'Admission', bedReservations: 'BedReservation', labSamples: 'LabSample', criticalResults: 'CriticalResult', radiologyStudies: 'RadiologyStudy', dispensings: 'PharmacyDispensing', bills: 'Bill', payments: 'Payment', patientInsurances: 'PatientInsurance', surgeryRequests: 'SurgeryRequest', implantRecords: 'ImplantRecord', bloodIssues: 'BloodIssue', dietOrders: 'DietOrder', ambulanceTrips: 'AmbulanceTrip', feedbacks: 'PatientFeedback' },
  PatientIdentifier: { patient: 'Patient' },
  EmergencyContact: { patient: 'Patient' },
  PatientAllergy: { patient: 'Patient', recordedBy: 'User' },
  PatientAlert: { patient: 'Patient', recordedBy: 'User' },
  Appointment: { patient: 'Patient', doctor: 'Doctor', department: 'Department', branch: 'Branch', encounters: 'Encounter', queues: 'Queue', telemedicineSession: 'TelemedicineSession' },
  Queue: { patient: 'Patient', appointment: 'Appointment', doctor: 'Doctor', department: 'Department', branch: 'Branch' },
  Encounter: { patient: 'Patient', doctor: 'Doctor', department: 'Department', branch: 'Branch', appointment: 'Appointment', vitals: 'VitalRecord', notes: 'EncounterNote', clinicalHistory: 'ClinicalHistory', examinations: 'ClinicalExamination', diagnoses: 'EncounterDiagnosis', prescriptions: 'Prescription', investigations: 'InvestigationOrder', followUps: 'FollowUp', admission: 'Admission', careTeam: 'CareTeam', bills: 'Bill', triageAssessment: 'TriageAssessment', emergencyResuscitations: 'EmergencyResuscitationEvent', surgeryRequests: 'SurgeryRequest', icuFlowsheets: 'ICUFlowsheet', bloodIssues: 'BloodIssue', dietOrders: 'DietOrder', ambulanceTrips: 'AmbulanceTrip', feedbacks: 'PatientFeedback', referrals: 'EncounterReferral', certificates: 'MedicalCertificate', telemedicineSession: 'TelemedicineSession' },
  EncounterNote: { encounter: 'Encounter', author: 'User' },
  ClinicalHistory: { encounter: 'Encounter' },
  VitalRecord: { encounter: 'Encounter', recordedBy: 'User' },
  ClinicalExamination: { encounter: 'Encounter' },
  EncounterDiagnosis: { encounter: 'Encounter' },
  Prescription: { patient: 'Patient', encounter: 'Encounter', doctor: 'Doctor', items: 'PrescriptionItem', dispensings: 'PharmacyDispensing' },
  MedicationReference: { items: 'PrescriptionItem' },
  PrescriptionItem: { prescription: 'Prescription', medication: 'MedicationReference' },
  InvestigationOrder: { patient: 'Patient', encounter: 'Encounter', doctor: 'Doctor', items: 'InvestigationOrderItem' },
  InvestigationOrderItem: { order: 'InvestigationOrder', service: 'DiagnosticService', labSample: 'LabSample', radiologyStudy: 'RadiologyStudy', criticalResults: 'CriticalResult' },
  FollowUp: { encounter: 'Encounter', patient: 'Patient', doctor: 'Doctor' },
  DoctorSchedule: { doctor: 'Doctor', branch: 'Branch' },
  PatientConsent: { patient: 'Patient' },
  PatientDocument: { patient: 'Patient', uploadedBy: 'User', deletedBy: 'User' },
  EncounterReferral: { encounter: 'Encounter', toDepartment: 'Department', toDoctor: 'Doctor' },
  MedicalCertificate: { encounter: 'Encounter', patient: 'Patient', doctor: 'Doctor' },
  Admission: { patient: 'Patient', encounter: 'Encounter', department: 'Department', admittingDoctor: 'Doctor', attendingDoctor: 'Doctor', bedAllocations: 'BedAllocation', transfers: 'Transfer', nursingAssessments: 'NursingAssessment', nursingNotes: 'NursingNote', doctorRounds: 'DoctorRound', carePlans: 'CarePlan', inpatientOrders: 'InpatientOrder', medicationOrders: 'MedicationOrder', intakeOutputs: 'IntakeOutputRecord', procedures: 'ClinicalProcedure', dischargePlan: 'DischargePlan', dischargeSummary: 'DischargeSummary' },
  Ward: { branch: 'Branch', department: 'Department', rooms: 'Room', beds: 'Bed' },
  Room: { ward: 'Ward', beds: 'Bed' },
  Bed: { ward: 'Ward', room: 'Room', allocations: 'BedAllocation', reservations: 'BedReservation', transfersFrom: 'Transfer', transfersTo: 'Transfer' },
  BedAllocation: { admission: 'Admission', bed: 'Bed', allocatedBy: 'User', releasedBy: 'User' },
  BedReservation: { bed: 'Bed', patient: 'Patient', reservedBy: 'User' },
  CareTeam: { encounter: 'Encounter', members: 'CareTeamMember' },
  CareTeamMember: { careTeam: 'CareTeam', user: 'User' },
  NurseAssignment: { nurse: 'User' },
  NursingAssessment: { admission: 'Admission', nurse: 'User' },
  NursingNote: { admission: 'Admission', nurse: 'User' },
  IntakeOutputRecord: { admission: 'Admission', recordedBy: 'User' },
  CarePlan: { admission: 'Admission', assignedTo: 'User', items: 'CarePlanItem' },
  CarePlanItem: { carePlan: 'CarePlan' },
  DoctorRound: { admission: 'Admission', doctor: 'Doctor' },
  ClinicalProcedure: { admission: 'Admission', doctor: 'Doctor' },
  InpatientOrder: { admission: 'Admission', doctor: 'Doctor', items: 'InpatientOrderItem' },
  InpatientOrderItem: { order: 'InpatientOrder' },
  MedicationOrder: { admission: 'Admission', doctor: 'Doctor', administrations: 'MedicationAdministration' },
  MedicationAdministration: { order: 'MedicationOrder', nurse: 'User' },
  Transfer: { admission: 'Admission', fromBed: 'Bed', toBed: 'Bed', requestedBy: 'User', approvedBy: 'User' },
  DischargePlan: { admission: 'Admission', plannedBy: 'User' },
  DischargeSummary: { admission: 'Admission', completedBy: 'User', diagnoses: 'DischargeDiagnosis', medicationItems: 'DischargeMedication', instructions: 'DischargeInstruction', followUp: 'DischargeFollowUp', approvals: 'DischargeApproval' },
  DischargeDiagnosis: { summary: 'DischargeSummary' },
  DischargeMedication: { summary: 'DischargeSummary' },
  DischargeInstruction: { summary: 'DischargeSummary' },
  DischargeFollowUp: { summary: 'DischargeSummary' },
  DischargeApproval: { summary: 'DischargeSummary' },
  DocumentCategory: { documents: 'MedicalDocument' },
  MedicalDocument: { category: 'DocumentCategory', versions: 'DocumentVersion', auditLogs: 'DocumentAuditLog' },
  DocumentVersion: { document: 'MedicalDocument' },
  DocumentAuditLog: { document: 'MedicalDocument' },
  DiagnosticCategory: { services: 'DiagnosticService' },
  DiagnosticService: { category: 'DiagnosticCategory', specimenType: 'SpecimenType', panels: 'DiagnosticPanel', orderItems: 'InvestigationOrderItem' },
  DiagnosticPanel: { service: 'DiagnosticService', parameter: 'DiagnosticParameter' },
  DiagnosticParameter: { panels: 'DiagnosticPanel', ranges: 'DiagnosticParameterRange', results: 'LabResult' },
  DiagnosticParameterRange: { parameter: 'DiagnosticParameter' },
  SpecimenType: { services: 'DiagnosticService', samples: 'LabSample' },
  LabSample: { orderItem: 'InvestigationOrderItem', patient: 'Patient', specimenType: 'SpecimenType', collectedBy: 'User', results: 'LabResult' },
  LabResult: { sample: 'LabSample', parameter: 'DiagnosticParameter', enteredBy: 'User', verifiedBy: 'User' },
  CriticalResult: { patient: 'Patient', orderItem: 'InvestigationOrderItem', acknowledgments: 'CriticalResultAcknowledgment' },
  CriticalResultAcknowledgment: { criticalResult: 'CriticalResult', acknowledgedBy: 'User' },
  RadiologyStudy: { orderItem: 'InvestigationOrderItem', patient: 'Patient', technician: 'User', report: 'RadiologyReport', images: 'RadiologyImage' },
  RadiologyReport: { study: 'RadiologyStudy', reportedBy: 'User', verifiedBy: 'User' },
  RadiologyImage: { study: 'RadiologyStudy', uploadedBy: 'User' },
  ProductCategory: { products: 'Product' },
  GenericMedicine: { products: 'Product' },
  Unit: { products: 'Product' },
  Supplier: { receipts: 'GoodsReceipt', batches: 'InventoryBatch', PurchaseOrder: 'PurchaseOrder' },
  Product: { category: 'ProductCategory', generic: 'GenericMedicine', unit: 'Unit', batches: 'InventoryBatch', receiptItems: 'GoodsReceiptItem', dispensingItems: 'PharmacyDispensingItem', ledgerEntries: 'InventoryLedger', prItems: 'PurchaseRequestItem', poItems: 'PurchaseOrderItem' },
  InventoryLocation: { batches: 'InventoryBatch', ledgerEntries: 'InventoryLedger', dispensings: 'PharmacyDispensing' },
  InventoryBatch: { product: 'Product', location: 'InventoryLocation', supplier: 'Supplier', ledgerEntries: 'InventoryLedger', dispensingItems: 'PharmacyDispensingItem' },
  InventoryLedger: { product: 'Product', batch: 'InventoryBatch', location: 'InventoryLocation', user: 'User' },
  GoodsReceipt: { supplier: 'Supplier', receivedBy: 'User', items: 'GoodsReceiptItem' },
  GoodsReceiptItem: { receipt: 'GoodsReceipt', product: 'Product' },
  PharmacyDispensing: { location: 'InventoryLocation', prescription: 'Prescription', patient: 'Patient', dispensedBy: 'User', items: 'PharmacyDispensingItem' },
  PharmacyDispensingItem: { dispensing: 'PharmacyDispensing', product: 'Product', batch: 'InventoryBatch' },
  ChargeMaster: { tariffItems: 'TariffItem', billItems: 'BillItem' },
  Tariff: { hospital: 'Hospital', items: 'TariffItem', bills: 'Bill' },
  TariffItem: { tariff: 'Tariff', chargeMaster: 'ChargeMaster' },
  Bill: { patient: 'Patient', encounter: 'Encounter', hospital: 'Hospital', branch: 'Branch', tariff: 'Tariff', createdBy: 'User', items: 'BillItem', payments: 'Payment', claims: 'Claim' },
  BillItem: { bill: 'Bill', chargeMaster: 'ChargeMaster' },
  Payment: { bill: 'Bill', patient: 'Patient', receivedBy: 'User', refunds: 'Refund' },
  Refund: { payment: 'Payment', refundedBy: 'User' },
  InsuranceProvider: { patientInsurances: 'PatientInsurance', claims: 'Claim' },
  Tpa: { patientInsurances: 'PatientInsurance', claims: 'Claim' },
  PatientInsurance: { patient: 'Patient', provider: 'InsuranceProvider', tpa: 'Tpa' },
  Claim: { bill: 'Bill', provider: 'InsuranceProvider', tpa: 'Tpa', settlements: 'ClaimSettlement' },
  ClaimSettlement: { claim: 'Claim', recordedBy: 'User' },
  TriageAssessment: { encounter: 'Encounter', triageNurse: 'User' },
  EmergencyResuscitationEvent: { encounter: 'Encounter', recordedBy: 'User' },
  OperatingTheatre: { branch: 'Branch', schedules: 'SurgerySchedule' },
  SurgeryRequest: { patient: 'Patient', encounter: 'Encounter', requestedBy: 'Doctor', schedules: 'SurgerySchedule' },
  SurgerySchedule: { request: 'SurgeryRequest', ot: 'OperatingTheatre', team: 'SurgicalTeam', notes: 'OTProcedureNote', implants: 'ImplantRecord' },
  SurgicalTeam: { schedule: 'SurgerySchedule', user: 'User' },
  OTProcedureNote: { schedule: 'SurgerySchedule', author: 'Doctor' },
  ImplantRecord: { schedule: 'SurgerySchedule', patient: 'Patient' },
  ICUFlowsheet: { encounter: 'Encounter', recordedBy: 'User' },
  PurchaseRequest: { branch: 'Branch', department: 'Department', requestedBy: 'User', items: 'PurchaseRequestItem', purchaseOrders: 'PurchaseOrder' },
  PurchaseRequestItem: { request: 'PurchaseRequest', product: 'Product' },
  PurchaseOrder: { supplier: 'Supplier', request: 'PurchaseRequest', createdBy: 'User', items: 'PurchaseOrderItem' },
  PurchaseOrderItem: { po: 'PurchaseOrder', product: 'Product' },
  Donor: { donations: 'BloodDonation' },
  BloodDonation: { donor: 'Donor', collectedBy: 'User', components: 'BloodComponent' },
  BloodComponent: { donation: 'BloodDonation', issues: 'BloodIssue' },
  BloodIssue: { component: 'BloodComponent', patient: 'Patient', encounter: 'Encounter', issuedBy: 'User' },
  SterilizationCycle: { operator: 'User' },
  DietType: { orders: 'DietOrder' },
  DietOrder: { patient: 'Patient', encounter: 'Encounter', dietType: 'DietType', doctor: 'Doctor' },
  HousekeepingTask: { branch: 'Branch', assignedTo: 'User' },
  Ambulance: { trips: 'AmbulanceTrip' },
  AmbulanceTrip: { ambulance: 'Ambulance', patient: 'Patient', encounter: 'Encounter', driver: 'User' },
  Enterprise: { subscriptions: 'Subscription', hospitals: 'Hospital' },
  Subscription: { enterprise: 'Enterprise', entitlements: 'FeatureEntitlement' },
  FeatureEntitlement: { subscription: 'Subscription' },
  Employee: { user: 'User', department: 'Department', manager: 'Employee', directReports: 'Employee', credentials: 'EmployeeCredential', attendances: 'Attendance', leaveRequests: 'LeaveRequest', payslips: 'Payslip', assignedAssets: 'Asset' },
  EmployeeCredential: { employee: 'Employee' },
  Attendance: { employee: 'Employee' },
  LeaveRequest: { employee: 'Employee', approvedBy: 'User' },
  Payslip: { employee: 'Employee', payrollPeriod: 'PayrollPeriod' },
  PayrollPeriod: { payslips: 'Payslip' },
  ChartOfAccount: { parent: 'ChartOfAccount', children: 'ChartOfAccount', journalLines: 'JournalLine' },
  Journal: { createdBy: 'User', lines: 'JournalLine' },
  JournalLine: { journal: 'Journal', account: 'ChartOfAccount' },
  Asset: { assignedTo: 'Employee', maintenanceTasks: 'MaintenanceTask' },
  MaintenanceTask: { asset: 'Asset', assignedTo: 'User' },
  PatientFeedback: { patient: 'Patient', encounter: 'Encounter' },
  SecurityEvent: { user: 'User' },
  TelemedicineSession: { tenant: 'Tenant', appointment: 'Appointment', encounter: 'Encounter', patient: 'Patient', doctor: 'Doctor' },
  SecurityIncident: { notifications: 'IncidentNotification' },
  IncidentNotification: { incident: 'SecurityIncident' },
  SavedReport: {},
  ScheduledReport: { runs: 'ScheduledReportRun' },
  ScheduledReportRun: { scheduledReport: 'ScheduledReport' },
  VitalsConfigField: {},
  PatientVitalsAssessment: { handovers: 'AssessmentHandover', auditLogs: 'AssessmentAuditLog' },
  AssessmentHandover: { assessment: 'PatientVitalsAssessment' },
  AssessmentAuditLog: { assessment: 'PatientVitalsAssessment' },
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

const DIRECT_HOSPITAL_MODELS = new Set([
  'Branch',
  'HospitalSetting',
  'Patient',
  'Encounter',
  'Admission',
  'InventoryLocation',
  'Bill',
  'DataPrincipalRequest',
]);

export const HOSPITAL_OWNERSHIP_PATH: Record<string, (hospitalId: string) => Record<string, any>> = {
  Hospital: (h) => ({ id: h }),
  Branch: (h) => ({ hospitalId: h }),
  HospitalSetting: (h) => ({ hospitalId: h }),
  Patient: (h) => ({ hospitalId: h }),
  Encounter: (h) => ({ hospitalId: h }),
  Admission: (h) => ({ hospitalId: h }),
  InventoryLocation: (h) => ({ hospitalId: h }),
  Bill: (h) => ({ hospitalId: h }),
  // Advance deposits have no bill yet: they belong to the hospital through the patient
  Payment: (h) => ({ OR: [{ bill: { hospitalId: h } }, { billId: null, patient: { hospitalId: h } }] }),
  Department: (h) => ({ branch: { hospitalId: h } }),
  Staff: (h) => ({ branch: { hospitalId: h } }),
  Doctor: (h) => ({ branch: { hospitalId: h } }),
  Appointment: (h) => ({ branch: { hospitalId: h } }),
  Queue: (h) => ({ branch: { hospitalId: h } }),
  Ward: (h) => ({ branch: { hospitalId: h } }),
  NurseAssignment: (h) => ({
    nurse: {
      OR: [
        { staffRecord: { branch: { hospitalId: h } } },
        { doctorRecord: { branch: { hospitalId: h } } },
      ],
    },
  }),
  SurgeryRequest: (h) => ({ patient: { hospitalId: h } }),
  HousekeepingTask: (h) => ({ branch: { hospitalId: h } }),
  Employee: (h) => ({
    OR: [
      { department: { branch: { hospitalId: h } } },
      { user: { staffRecord: { branch: { hospitalId: h } } } },
      { user: { doctorRecord: { branch: { hospitalId: h } } } },
      { AND: [{ departmentId: null }, { user: { is: { staffRecord: null, doctorRecord: null } } }] },
    ],
  }),
  Room: (h) => ({ ward: { branch: { hospitalId: h } } }),
  Bed: (h) => ({ ward: { branch: { hospitalId: h } } }),
  PatientIdentifier: (h) => ({ patient: { hospitalId: h } }),
  EmergencyContact: (h) => ({ patient: { hospitalId: h } }),
  PatientAllergy: (h) => ({ patient: { hospitalId: h } }),
  PatientAlert: (h) => ({ patient: { hospitalId: h } }),
  BedReservation: (h) => ({ patient: { hospitalId: h } }),
  ImplantRecord: (h) => ({ patient: { hospitalId: h } }),
  LabSample: (h) => ({ patient: { hospitalId: h } }),
  RadiologyStudy: (h) => ({ patient: { hospitalId: h } }),
  InvestigationOrder: (h) => ({ patient: { hospitalId: h } }),
  Prescription: (h) => ({ patient: { hospitalId: h } }),
  PharmacyDispensing: (h) => ({ patient: { hospitalId: h } }),
  PatientInsurance: (h) => ({ patient: { hospitalId: h } }),
  Claim: (h) => ({ bill: { hospitalId: h } }),
  PatientFeedback: (h) => ({ patient: { hospitalId: h } }),
  DataPrincipalRequest: (h) => ({ hospitalId: h }),
  EncounterNote: (h) => ({ encounter: { hospitalId: h } }),
  ClinicalHistory: (h) => ({ encounter: { hospitalId: h } }),
  VitalRecord: (h) => ({ encounter: { hospitalId: h } }),
  ClinicalExamination: (h) => ({ encounter: { hospitalId: h } }),
  EncounterDiagnosis: (h) => ({ encounter: { hospitalId: h } }),
  FollowUp: (h) => ({ encounter: { hospitalId: h } }),
  EncounterReferral: (h) => ({ encounter: { hospitalId: h } }),
  CareTeam: (h) => ({ encounter: { hospitalId: h } }),
  TriageAssessment: (h) => ({ encounter: { hospitalId: h } }),
  EmergencyResuscitationEvent: (h) => ({ encounter: { hospitalId: h } }),
  ICUFlowsheet: (h) => ({ encounter: { hospitalId: h } }),
  BloodIssue: (h) => ({ encounter: { hospitalId: h } }),
  DietOrder: (h) => ({ encounter: { hospitalId: h } }),
  BedAllocation: (h) => ({ admission: { hospitalId: h } }),
  NursingAssessment: (h) => ({ admission: { hospitalId: h } }),
  NursingNote: (h) => ({ admission: { hospitalId: h } }),
  IntakeOutputRecord: (h) => ({ admission: { hospitalId: h } }),
  CarePlan: (h) => ({ admission: { hospitalId: h } }),
  DoctorRound: (h) => ({ admission: { hospitalId: h } }),
  ClinicalProcedure: (h) => ({ admission: { hospitalId: h } }),
  InpatientOrder: (h) => ({ admission: { hospitalId: h } }),
  MedicationOrder: (h) => ({ admission: { hospitalId: h } }),
  Transfer: (h) => ({ admission: { hospitalId: h } }),
  DischargePlan: (h) => ({ admission: { hospitalId: h } }),
  DischargeSummary: (h) => ({ admission: { hospitalId: h } }),
  DischargeDiagnosis: (h) => ({ summary: { admission: { hospitalId: h } } }),
  DischargeMedication: (h) => ({ summary: { admission: { hospitalId: h } } }),
  DischargeInstruction: (h) => ({ summary: { admission: { hospitalId: h } } }),
  DischargeFollowUp: (h) => ({ summary: { admission: { hospitalId: h } } }),
  DischargeApproval: (h) => ({ summary: { admission: { hospitalId: h } } }),
  BillItem: (h) => ({ bill: { hospitalId: h } }),
  Refund: (h) => ({
    payment: { OR: [{ bill: { hospitalId: h } }, { billId: null, patient: { hospitalId: h } }] },
  }),
  Attendance: (h) => ({
    employee: {
      OR: [
        { department: { branch: { hospitalId: h } } },
        { user: { staffRecord: { branch: { hospitalId: h } } } },
        { user: { doctorRecord: { branch: { hospitalId: h } } } },
        { AND: [{ departmentId: null }, { user: { is: { staffRecord: null, doctorRecord: null } } }] },
      ],
    },
  }),
  LeaveRequest: (h) => ({
    employee: {
      OR: [
        { department: { branch: { hospitalId: h } } },
        { user: { staffRecord: { branch: { hospitalId: h } } } },
        { user: { doctorRecord: { branch: { hospitalId: h } } } },
        { AND: [{ departmentId: null }, { user: { is: { staffRecord: null, doctorRecord: null } } }] },
      ],
    },
  }),
  Payslip: (h) => ({
    employee: {
      OR: [
        { department: { branch: { hospitalId: h } } },
        { user: { staffRecord: { branch: { hospitalId: h } } } },
        { user: { doctorRecord: { branch: { hospitalId: h } } } },
        { AND: [{ departmentId: null }, { user: { is: { staffRecord: null, doctorRecord: null } } }] },
      ],
    },
  }),
};

async function getScopeWhere(
  model: string,
  tenantId: string,
  basePrisma: PrismaClient,
  hospitalId?: string
): Promise<Record<string, any> | null> {
  if (GLOBAL_OR_PLATFORM_MODELS.has(model)) return null;
  let tenantScope: Record<string, any>;
  if (model === 'SalaryStructure') {
    const employees = await basePrisma.employee.findMany({
      where: {
        tenantId,
        ...(hospitalId
          ? {
              OR: [
                { department: { branch: { hospitalId } } },
                { user: { staffRecord: { branch: { hospitalId } } } },
                { user: { doctorRecord: { branch: { hospitalId } } } },
                { AND: [{ departmentId: null }, { user: { is: { staffRecord: null, doctorRecord: null } } }] },
              ],
            }
          : {}),
      },
      select: { id: true },
    });
    return { employeeId: { in: employees.map((e: { id: string }) => e.id) } };
  } else {
    const builder = PARENT_OWNERSHIP_PATH[model];
    tenantScope = builder ? builder(tenantId) : { tenantId };
  }
  if (hospitalId && HOSPITAL_OWNERSHIP_PATH[model]) {
    return mergeWhere(tenantScope, HOSPITAL_OWNERSHIP_PATH[model](hospitalId));
  }
  return tenantScope;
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
  const SCALAR_ONLY_FK_POLICIES: Record<string, Record<string, string>> = {
    SalaryStructure: { employeeId: 'Employee' },
  };
  const modelPolicies = {
    ...(MODEL_FK_POLICIES[model] || {}),
    ...(SCALAR_ONLY_FK_POLICIES[model] || {}),
  };
  if (Object.keys(modelPolicies).length === 0) return;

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
  const perModelTarget = MODEL_RELATION_TARGETS[parentModel]?.[relKey];
  if (perModelTarget) return perModelTarget;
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
    const rel = val as any;
    const isNestedRelationOp =
      'connect' in rel ||
      'connectOrCreate' in rel ||
      'create' in rel ||
      'createMany' in rel ||
      'update' in rel ||
      'updateMany' in rel ||
      'upsert' in rel ||
      'delete' in rel ||
      'deleteMany' in rel ||
      'set' in rel ||
      'disconnect' in rel;

    if (isNestedRelationOp && !targetModel) {
      throw new TenantViolationError(
        `Unmapped nested relation "${currentModel}.${key}" blocked by tenant isolation policy.`
      );
    }

    if (targetModel && !GLOBAL_OR_PLATFORM_MODELS.has(targetModel)) {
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
            if (typeof item.create.tenantId === 'string' && item.create.tenantId !== tenantId) {
              throw new TenantViolationError(
                `Cross-tenant nested connectOrCreate blocked: attempted to create ${targetModel} for foreign tenant "${item.create.tenantId}"`
              );
            }
            if (MODEL_FK_POLICIES[targetModel]?.tenantId === 'Tenant') {
              item.create.tenantId = tenantId;
            }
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
        const items = Array.isArray(rel.create) ? rel.create : [rel.create];
        for (const item of items) {
          if (!item || typeof item !== 'object') continue;
          if (typeof item.tenantId === 'string' && item.tenantId !== tenantId) {
            throw new TenantViolationError(
              `Cross-tenant nested create blocked: attempted to create ${targetModel} for foreign tenant "${item.tenantId}"`
            );
          }
          if (MODEL_FK_POLICIES[targetModel]?.tenantId === 'Tenant') {
            item.tenantId = tenantId;
          }
          await validateNestedRelations(item, tenantId, basePrisma, targetModel, ownedCache);
        }
      }
      if (rel.createMany?.data) {
        const items = Array.isArray(rel.createMany.data)
          ? rel.createMany.data
          : [rel.createMany.data];
        for (const item of items) {
          if (!item || typeof item !== 'object') continue;
          if (typeof item.tenantId === 'string' && item.tenantId !== tenantId) {
            throw new TenantViolationError(
              `Cross-tenant nested createMany blocked: attempted to create ${targetModel} for foreign tenant "${item.tenantId}"`
            );
          }
          if (MODEL_FK_POLICIES[targetModel]?.tenantId === 'Tenant') {
            item.tenantId = tenantId;
          }
          await validateNestedRelations(item, tenantId, basePrisma, targetModel, ownedCache);
        }
      }
    }
  }
}

function cacheCreatedRelations(
  model: string,
  record: any,
  ownedCache: Set<string>,
  depth = 0
) {
  if (!record || typeof record !== 'object' || depth > 3 || ownedCache.size >= 500) return;
  if (typeof record.id === 'string') {
    ownedCache.add(`${model}:${record.id}`);
  }
  for (const [key, val] of Object.entries(record)) {
    if (!val || typeof val !== 'object') continue;
    const targetModel = resolveRelationTargetModel(model, key);
    if (!targetModel) continue;
    if (Array.isArray(val)) {
      for (const child of val) {
        cacheCreatedRelations(targetModel, child, ownedCache, depth + 1);
      }
    } else {
      cacheCreatedRelations(targetModel, val, ownedCache, depth + 1);
    }
  }
}

export function createTenantClient(tenantId: string, basePrisma: PrismaClient, hospitalId?: string) {
  if (!tenantId || typeof tenantId !== 'string' || tenantId.trim().length === 0) {
    throw new TenantViolationError('Tenant context required: tenantId must be provided.');
  }

  const ownedCache = new Set<string>();

  return basePrisma.$extends({
    name: 'tenant-isolation-extension',
    query: {
      $allModels: {
        async findMany({ model, args, query }: any) {
          const scope = await getScopeWhere(model, tenantId, basePrisma, hospitalId);
          if (!scope) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'findMany');
          args.where = mergeWhere(args.where, scope);
          return query(args);
        },

        async findFirst({ model, args, query }: any) {
          const scope = await getScopeWhere(model, tenantId, basePrisma, hospitalId);
          if (!scope) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'findFirst');
          args.where = mergeWhere(args.where, scope);
          return query(args);
        },

        async findFirstOrThrow({ model, args, query }: any) {
          const scope = await getScopeWhere(model, tenantId, basePrisma, hospitalId);
          if (!scope) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'findFirstOrThrow');
          args.where = mergeWhere(args.where, scope);
          return query(args);
        },

        async findUnique({ model, args, query }: any) {
          const scope = await getScopeWhere(model, tenantId, basePrisma, hospitalId);
          if (!scope) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'findUnique');

          if (PARENT_OWNERSHIP_PATH[model] || (hospitalId && HOSPITAL_OWNERSHIP_PATH[model])) {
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
          const scope = await getScopeWhere(model, tenantId, basePrisma, hospitalId);
          if (!scope) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'count');
          args.where = mergeWhere(args.where, scope);
          return query(args);
        },

        async aggregate({ model, args, query }: any) {
          const scope = await getScopeWhere(model, tenantId, basePrisma, hospitalId);
          if (!scope) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'aggregate');
          args.where = mergeWhere(args.where, scope);
          return query(args);
        },

        async groupBy({ model, args, query }: any) {
          const scope = await getScopeWhere(model, tenantId, basePrisma, hospitalId);
          if (!scope) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'groupBy');
          args.where = mergeWhere(args.where, scope);
          return query(args);
        },

        async create({ model, args, query }: any) {
          const scope = await getScopeWhere(model, tenantId, basePrisma, hospitalId);
          if (!scope) return query(args);
          const data = args.data as any;
          await validateNestedRelations(data, tenantId, basePrisma, model, ownedCache);
          if (!PARENT_OWNERSHIP_PATH[model]) {
            data.tenantId = tenantId;
          }
          if (hospitalId && DIRECT_HOSPITAL_MODELS.has(model)) {
            if (data.hospital?.connect?.id) {
              if (data.hospital.connect.id !== hospitalId) {
                throw new TenantViolationError(
                  `Cross-hospital create blocked: attempted to create ${model} for foreign hospital "${data.hospital.connect.id}"`
                );
              }
            } else {
              if (data.hospitalId && data.hospitalId !== hospitalId) {
                throw new TenantViolationError(
                  `Cross-hospital create blocked: attempted to create ${model} for foreign hospital "${data.hospitalId}"`
                );
              }
              const usesCheckedRelations = Object.values(data).some(
                (v) =>
                  v &&
                  typeof v === 'object' &&
                  !Array.isArray(v) &&
                  !(v instanceof Date) &&
                  ('connect' in v || 'connectOrCreate' in v)
              );
              if (usesCheckedRelations) {
                data.hospital = { connect: { id: hospitalId } };
              } else {
                data.hospitalId = hospitalId;
              }
            }
          }
          const created = await query(args);
          cacheCreatedRelations(model, created, ownedCache);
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
          const scope = await getScopeWhere(model, tenantId, basePrisma, hospitalId);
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
          if (
            hospitalId &&
            HOSPITAL_OWNERSHIP_PATH[model] &&
            !(typeof args.where?.id === 'string' && ownedCache.has(`${model}:${args.where.id}`))
          ) {
            const delegate = (basePrisma as any)[toDelegateName(model)];
            const ownedCount = await delegate.count({ where: mergeWhere(args.where, scope) });
            if (ownedCount === 0) {
              throw new TenantViolationError(`Cross-hospital update blocked on ${model}`);
            }
          }
          return query(args);
        },

        async updateMany({ model, args, query }: any) {
          const scope = await getScopeWhere(model, tenantId, basePrisma, hospitalId);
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
          const scope = await getScopeWhere(model, tenantId, basePrisma, hospitalId);
          if (!scope) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'delete');
          await assertRecordOwnedByTenant(basePrisma, model, args.where, tenantId, 'delete', ownedCache);
          if (
            hospitalId &&
            HOSPITAL_OWNERSHIP_PATH[model] &&
            !(typeof args.where?.id === 'string' && ownedCache.has(`${model}:${args.where.id}`))
          ) {
            const delegate = (basePrisma as any)[toDelegateName(model)];
            const ownedCount = await delegate.count({ where: mergeWhere(args.where, scope) });
            if (ownedCount === 0) {
              throw new TenantViolationError(`Cross-hospital delete blocked on ${model}`);
            }
          }
          if (typeof args.where?.id === 'string') {
            ownedCache.delete(`${model}:${args.where.id}`);
          }
          return query(args);
        },

        async deleteMany({ model, args, query }: any) {
          const scope = await getScopeWhere(model, tenantId, basePrisma, hospitalId);
          if (!scope) return query(args);
          assertWhereTenantMatches(args.where, tenantId, 'deleteMany');
          for (const key of ownedCache) {
            if (key.startsWith(`${model}:`)) ownedCache.delete(key);
          }
          args.where = mergeWhere(args.where, scope);
          return query(args);
        },

        async upsert({ model, args, query }: any) {
          const scope = await getScopeWhere(model, tenantId, basePrisma, hospitalId);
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
          const result = await query(args);
          cacheCreatedRelations(model, result, ownedCache);
          return result;
        },
      },
    },
  });
}
