/**
 * Explicit administrative, supervisory, and approval permissions for Hospital Admin.
 * Deliberately excludes clinical write permissions (diagnosing, prescribing, administering
 * medications, entering lab results, verifying radiology reports, dispensing medicines).
 */
export const HOSPITAL_ADMIN_PERMISSIONS: readonly string[] = [
  // Foundation & Administration
  'dashboard.view',
  'settings.read',
  'settings.update',
  'settings.delete',
  'roles.create',
  'roles.update',
  'roles.delete',
  'roles.assign',
  'staff.read',
  'staff.create',
  'staff.update',
  'staff.delete',
  'departments.read',
  'departments.create',
  'departments.update',
  'departments.delete',
  'doctors.read',
  'doctors.create',
  'doctors.update',
  'doctors.delete',
  'audit.read',
  'approvals.view',
  'approvals.decide',

  // Privacy & DPDP Administration
  'privacy.audit.read',
  'privacy.consent.manage',
  'privacy.correction.approve',
  'privacy.dpa.manage',
  'privacy.erasure.approve',
  'privacy.export',
  'privacy.incidents.read',
  'privacy.notice.manage',
  'privacy.requests.read',
  'privacy.requests.resolve',
  'privacy.retention.manage',

  // Analytics & Reports
  'analytics.view',
  'analytics.export',
  'analytics.custom_reports.manage',
  'analytics.schedules.manage',

  // Patient records: view, export and merge duplicates only.
  // Registration, booking, queue, admission, billing counter and pharmacy sale
  // belong to front-desk and clinical roles, not the hospital admin.
  'patients.read',
  'patients.export',
  'patients.merge',

  // Scheduling: view, and manage doctor schedules
  'scheduling.appointments.read',
  'scheduling.queue.read',
  'scheduling.schedules.read',
  'scheduling.schedules.manage',

  // Clinical Supervisory Read-Only (NO clinical write permissions)
  'opd.consultation.read',
  'ipd.admissions.read',
  'ipd.beds.read',
  'ipd.wards.read',
  'ipd.nursing.read',
  'ipd.rounds.read',
  'icu.read',
  'emergency.board.view',
  'emergency.triage',
  'ot.theatres.read',
  'ot.requests.read',
  'ot.schedules.read',
  'laboratory.catalog.read',
  'laboratory.catalog.manage', // test catalog and prices are hospital master data
  // Wards, beds and theatres are hospital master data the admin sets up
  'ipd.wards.create',
  'ipd.beds.create',
  'ot.theatres.create',
  'ot.theatres.update',
  'laboratory.samples.read',
  'laboratory.worklist.read',
  'laboratory.results.read',
  'radiology.worklist.read',

  // Pharmacy, Inventory & Procurement Supervision (pharmacy is view-only: no dispensing)
  'pharmacy.read',
  'telemedicine.read',
  'inventory.view',
  'inventory.adjust',
  'procurement.create_po',
  'procurement.receive_grn',

  // Billing, Insurance, Finance & Assets
  'billing.bills.read',
  'billing.payments.read',
  'billing.tariffs.read',
  'billing.tariffs.manage',
  'insurance.providers.read',
  'insurance.policies.read',
  'insurance.claims.read',
  'insurance.claims.manage',
  'finance.ledger.view',
  'finance.journals.post',
  'assets.manage',

  // HR & Support Operations
  'hr.employees.manage',
  'hr.roster.manage',
  'bloodbank.inventory.read',
  'bloodbank.donors.read',
  'bloodbank.donations.read',
  'bloodbank.issue.read',
  'cssd.cycles.read',
  'dietary.orders.read',
  'housekeeping.tasks.read',
  'ambulance.trips.read',
  // Support services the admin runs: sterilisation, housekeeping, ambulance fleet, blood bank
  // donors and stock, and the diet menu (diet types use the diet-order permission).
  'cssd.cycles.create',
  'cssd.cycles.update',
  'housekeeping.tasks.create',
  'housekeeping.tasks.update',
  'ambulance.trips.create',
  'ambulance.trips.update',
  'bloodbank.donors.create',
  'bloodbank.donations.create',
  'bloodbank.donations.update',
  'dietary.orders.create',
  'crm.feedback.view',
  'notifications.send',
  'notifications.manage',
];

export interface RoleTemplateDef {
  key: string;
  name: string;
  description: string;
  permissions: string[];
}

export const ROLE_TEMPLATES: RoleTemplateDef[] = [
  {
    key: 'medical_superintendent',
    name: 'Medical Superintendent',
    description: 'Hospital-wide clinical supervision, quality, audit, and dashboard read access.',
    permissions: [
      'dashboard.view',
      'analytics.view',
      'audit.read',
      'patients.read',
      'opd.consultation.read',
      'ipd.admissions.read',
      'ipd.beds.read',
      'ipd.nursing.read',
      'ipd.rounds.read',
      'icu.read',
      'emergency.board.view',
      'ot.schedules.read',
      'laboratory.results.read',
      'radiology.worklist.read',
    ],
  },
  {
    key: 'nursing_supervisor',
    name: 'Nursing Supervisor',
    description: 'Ward, bed, nursing station, ICU, and care-plan supervision.',
    permissions: [
      'dashboard.view',
      'patients.read',
      'ipd.admissions.read',
      'ipd.beds.read',
      'ipd.wards.read',
      'ipd.nursing.read',
      'ipd.nursing.create',
      'ipd.nursing.administer',
      'icu.read',
      'icu.create',
    ],
  },
  {
    key: 'billing_manager',
    name: 'Billing Manager',
    description: 'Billing, invoices, payments, cashier shifts, insurance claims, and approvals.',
    permissions: [
      'dashboard.view',
      'patients.read',
      'billing.bills.read',
      'billing.payments.read',
      'insurance.providers.read',
      'insurance.policies.read',
      'insurance.claims.read',
      'insurance.claims.manage',
      'approvals.view',
      'approvals.decide',
    ],
  },
  {
    key: 'laboratory_supervisor',
    name: 'Laboratory Supervisor',
    description: 'Laboratory catalog, sample tracking, result validation, and critical alert review.',
    permissions: [
      'dashboard.view',
      'patients.read',
      'laboratory.catalog.read',
      'laboratory.samples.read',
      'laboratory.samples.collect',
      'laboratory.worklist.read',
      'laboratory.results.read',
      'laboratory.results.enter',
      'laboratory.validate',
    ],
  },
  {
    key: 'radiology_supervisor',
    name: 'Radiology Supervisor',
    description: 'Radiology worklist, study performance, and report verification.',
    permissions: [
      'dashboard.view',
      'patients.read',
      'radiology.worklist.read',
      'radiology.perform',
      'radiology.report.create',
      'radiology.report.verify',
    ],
  },
  {
    key: 'pharmacist',
    name: 'Pharmacist',
    description: 'Pharmacy prescription dispensing, POS, and stock management.',
    permissions: [
      'patients.read',
      'pharmacy.dispense',
      'inventory.view',
    ],
  },
  {
    key: 'department_head',
    name: 'Department Head',
    description: 'Department-level scheduling, OPD/IPD oversight, and staff roster management.',
    permissions: [
      'dashboard.view',
      'departments.read',
      'doctors.read',
      'staff.read',
      'patients.read',
      'scheduling.appointments.read',
      'scheduling.queue.read',
      'opd.consultation.read',
      'ipd.admissions.read',
    ],
  },
  {
    key: 'lab_technician',
    name: 'Lab Technician',
    description: 'Sample collection, processing, and laboratory result entry.',
    permissions: [
      'patients.read',
      'laboratory.samples.read',
      'laboratory.samples.collect',
      'laboratory.worklist.read',
      'laboratory.results.read',
      'laboratory.results.enter',
    ],
  },
  {
    key: 'radiologist',
    name: 'Radiologist',
    description: 'Radiology reporting and report verification.',
    permissions: [
      'patients.read',
      'radiology.worklist.read',
      'radiology.report.create',
      'radiology.report.verify',
    ],
  },
  {
    key: 'hr_manager',
    name: 'HR Manager',
    description: 'Employee master, attendance, shift rosters, leave, and payroll administration.',
    permissions: [
      'dashboard.view',
      'staff.read',
      'staff.create',
      'staff.update',
      'hr.employees.manage',
      'hr.roster.manage',
      'approvals.view',
      'approvals.decide',
    ],
  },
];
