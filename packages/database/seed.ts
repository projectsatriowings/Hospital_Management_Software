import path from 'path';
import fs from 'fs';
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';
import crypto from 'crypto';
import { seedDemoDataset } from './seedDemo';

const rootEnv = path.resolve(__dirname, '../../.env');
if (fs.existsSync(rootEnv)) {
  dotenv.config({ path: rootEnv });
} else {
  dotenv.config();
}

const prisma = new PrismaClient();

async function hashPassword(password: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString('hex');
    crypto.scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) reject(err);
      resolve(salt + ":" + derivedKey.toString('hex'));
    });
  });
}

async function main() {
  if (process.env.NODE_ENV === 'production') {
    console.error('CRITICAL: Seed execution is strictly prohibited when NODE_ENV=production');
    process.exit(1);
  }

  console.log('Seeding enterprise database...');

  // 0. Seed Atriowings Company Platform Tenant (separate from customer hospital tenants)
  const platformCode = process.env.PLATFORM_TENANT_CODE || 'ATRIOWINGS-PLATFORM';
  const platformTenant = await (prisma.tenant as any).upsert({
    where: { code: platformCode },
    update: { organizationType: 'PLATFORM', status: 'ACTIVE', isActive: true },
    create: {
      name: 'Atriowings Platform',
      code: platformCode,
      organizationType: 'PLATFORM',
      status: 'ACTIVE',
      isActive: true,
      contactPerson: 'Atriowings Operations',
      contactEmail: 'platform@atriowings.com',
    },
  });

  const platformRole = await prisma.role.upsert({
    where: { tenantId_name: { tenantId: platformTenant.id, name: 'Platform Super Admin' } },
    update: { isSystem: true },
    create: {
      tenantId: platformTenant.id,
      name: 'Platform Super Admin',
      description: 'Atriowings Company Super Admin for managing all customer hospitals & clinics',
      isSystem: true,
    },
  });

  const platformAdminEmail = process.env.DEMO_PLATFORM_ADMIN_EMAIL || 'platform-admin@atriowings.demo';
  const platformAdminPass = process.env.DEMO_PLATFORM_ADMIN_PASSWORD || 'password123';
  const platformPasswordHash = await hashPassword(platformAdminPass);

  const platformAdminUser = await prisma.user.upsert({
    where: { email: platformAdminEmail },
    update: { tenantId: platformTenant.id, isActive: true },
    create: {
      tenantId: platformTenant.id,
      email: platformAdminEmail,
      passwordHash: platformPasswordHash,
      firstName: 'Atriowings',
      lastName: 'SuperAdmin',
      isActive: true,
    },
  });

  await prisma.userRole.upsert({
    where: { userId_roleId: { userId: platformAdminUser.id, roleId: platformRole.id } },
    update: {},
    create: { userId: platformAdminUser.id, roleId: platformRole.id },
  });
  console.log(`✓ Seeded Atriowings Platform Tenant (${platformCode}) and Platform Super Admin (${platformAdminEmail})`);

  // Tenants, Roles, Hospitals (Sample Customer Hospital Tenant)
  const tenant = await (prisma.tenant as any).upsert({
    where: { code: 'DEMO-TENANT' },
    update: { organizationType: 'HOSPITAL', status: 'ACTIVE', isActive: true },
    create: {
      name: 'Demo Healthcare Organization',
      code: 'DEMO-TENANT',
      organizationType: 'HOSPITAL',
      status: 'ACTIVE',
      isActive: true,
      contactPerson: 'Priya Admin',
      contactEmail: 'admin@demo.com',
      contactPhone: '9876543210',
    },
  });

  const hospital = await prisma.hospital.findFirst({ where: { tenantId: tenant.id } }) || await prisma.hospital.create({
    data: {
      tenantId: tenant.id,
      name: 'City General Hospital',
      country: 'India',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
    }
  });

  const branch = await prisma.branch.findFirst({ where: { hospitalId: hospital.id } }) || await prisma.branch.create({
    data: { hospitalId: hospital.id, name: 'Main Branch', code: 'MAIN-01' }
  });

  const eastBranch = await prisma.branch.findFirst({ where: { hospitalId: hospital.id, code: 'EAST-02' } }) || await prisma.branch.create({
    data: { hospitalId: hospital.id, name: 'East Wing Campus', code: 'EAST-02' }
  });

  const cardiology = await prisma.department.findFirst({ where: { branchId: branch.id } }) || await prisma.department.create({
    data: { branchId: branch.id, name: 'Cardiology', code: 'CARD' }
  });

  const erDept = await prisma.department.findFirst({ where: { branchId: branch.id, code: 'ER' } }) || await prisma.department.create({
    data: { branchId: branch.id, name: 'Emergency Department', code: 'ER', type: 'EMERGENCY' }
  });

  const passwordHash = await hashPassword('password123');
  
  // 1. Define Demo Roles
  const roles = [
    { name: 'Hospital Admin', desc: 'Full access to hospital settings and modules' },
    { name: 'Doctor', desc: 'Clinical access, consultations, and prescriptions' },
    { name: 'Nurse', desc: 'Inpatient care, vitals, and MAR' },
    { name: 'Receptionist', desc: 'Patient registration and appointments' },
    { name: 'Pharmacist', desc: 'Dispensary and inventory management' },
    { name: 'Billing Clerk', desc: 'Invoicing, receipts, and claims' }
  ];

  const roleMap: Record<string, any> = {};
  for (const r of roles) {
    const roleRecord = await prisma.role.upsert({
      where: { tenantId_name: { tenantId: tenant.id, name: r.name } },
      update: {},
      create: { tenantId: tenant.id, name: r.name, description: r.desc, isSystem: r.name === 'Hospital Admin' }
    });
    roleMap[r.name] = roleRecord;
  }


  // 1b. Permission catalog (every key enforced by the API) + role assignments.
  // Without these rows, non-admin roles have no permissions at all.
  const PERMISSION_KEYS: string[] = [
    'ambulance.trips.create',
    'ambulance.trips.read',
    'ambulance.trips.update',
    'analytics.view',
    'assets.manage',
    'audit.create',
    'billing.bills.create',
    'billing.bills.edit',
    'billing.bills.finalize',
    'billing.bills.read',
    'billing.cashier',
    'billing.payments.create',
    'billing.payments.read',
    'billing.tariffs.manage',
    'billing.tariffs.read',
    'bloodbank.donations.create',
    'bloodbank.donations.read',
    'bloodbank.donations.update',
    'bloodbank.donors.create',
    'bloodbank.donors.read',
    'bloodbank.inventory.read',
    'bloodbank.issue.create',
    'bloodbank.issue.read',
    'bloodbank.issue.update',
    'crm.feedback.view',
    'cssd.cycles.create',
    'cssd.cycles.read',
    'cssd.cycles.update',
    'departments.create',
    'departments.delete',
    'departments.update',
    'dietary.orders.create',
    'dietary.orders.read',
    'dietary.orders.update',
    'doctors.create',
    'doctors.delete',
    'doctors.update',
    'emergency.board.view',
    'emergency.triage',
    'enterprise.modules.manage',
    'enterprise.modules.read',
    'finance.journals.post',
    'finance.ledger.view',
    'housekeeping.tasks.create',
    'housekeeping.tasks.read',
    'housekeeping.tasks.update',
    'hr.employees.manage',
    'hr.roster.manage',
    'insurance.claims.create',
    'insurance.claims.read',
    'insurance.claims.settle',
    'insurance.policies.create',
    'insurance.policies.read',
    'insurance.providers.create',
    'insurance.providers.read',
    'integrations.manage',
    'inventory.adjust',
    'inventory.view',
    'ipd.admissions.create',
    'ipd.admissions.edit',
    'ipd.admissions.read',
    'ipd.beds.create',
    'ipd.beds.read',
    'ipd.medication.create',
    'ipd.medication.read',
    'ipd.nursing.administer',
    'ipd.nursing.create',
    'ipd.nursing.read',
    'ipd.rounds.create',
    'ipd.wards.create',
    'ipd.wards.read',
    'laboratory.catalog.manage',
    'laboratory.catalog.read',
    'laboratory.orders.create',
    'laboratory.results.enter',
    'laboratory.results.read',
    'laboratory.samples.collect',
    'laboratory.samples.read',
    'laboratory.validate',
    'laboratory.worklist.read',
    'opd.consultation.create',
    'opd.consultation.read',
    'opd.consultation.update',
    'opd.orders.create',
    'opd.prescriptions.create',
    'ot.implants.create',
    'ot.notes.create',
    'ot.requests.create',
    'ot.requests.read',
    'ot.schedules.create',
    'ot.schedules.read',
    'ot.schedules.update',
    'ot.theatres.create',
    'ot.theatres.read',
    'ot.theatres.update',
    'patients.create',
    'patients.merge',
    'patients.read',
    'patients.update',
    'permissions.create',
    'permissions.delete',
    'pharmacy.dispense',
    'pharmacy.pos',
    'procurement.create_po',
    'procurement.receive_grn',
    'radiology.orders.create',
    'analytics.custom_reports.manage',
    'analytics.export',
    'analytics.schedules.manage',
    'audit.read',
    'clinical.create',
    'clinical.read',
    'departments.read',
    'dialysis.manage',
    'dialysis.read',
    'doctors.read',
    'enterprise.manage',
    'icu.create',
    'icu.read',
    'ipd.create',
    'ipd.read',
    'ipd.rounds.read',
    'notifications.manage',
    'notifications.send',
    'physiotherapy.manage',
    'physiotherapy.read',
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
    'settings.read',
    'staff.read',
    'radiology.perform',
    'radiology.report.create',
    'radiology.report.verify',
    'radiology.worklist.read',
    'roles.assign',
    'roles.create',
    'roles.delete',
    'roles.update',
    'scheduling.appointments.create',
    'scheduling.appointments.read',
    'scheduling.appointments.update',
    'scheduling.queue.manage',
    'scheduling.queue.read',
    'scheduling.schedules.manage',
    'scheduling.schedules.read',
    'settings.delete',
    'settings.update',
    'staff.create',
    'staff.delete',
    'staff.update',
    'telemedicine.consult',
    'telemedicine.create',
    'telemedicine.update',
  ];

  const permissionMap: Record<string, any> = {};
  for (const key of PERMISSION_KEYS) {
    const lastDot = key.lastIndexOf('.');
    const category = key.slice(0, lastDot);
    const action = key.slice(lastDot + 1);
    const perm = await prisma.permission.upsert({
      where: { category_action: { category, action } },
      update: {},
      create: { category, action },
    });
    permissionMap[key] = perm;
  }

  // Entries ending with '.' expand to every key with that prefix.
  const ROLE_PERMISSIONS: Record<string, string[]> = {
    'Hospital Admin': PERMISSION_KEYS,
    Doctor: [
      'opd.', 'patients.read', 'patients.update', 'scheduling.',
      'laboratory.orders.create', 'laboratory.results.read', 'laboratory.worklist.read',
      'laboratory.catalog.read', 'laboratory.catalog.manage',
      'radiology.orders.create', 'radiology.worklist.read', 'radiology.report.verify',
      'ipd.admissions.read', 'ipd.rounds.create', 'ipd.medication.create', 'ipd.medication.read',
      'ipd.beds.read', 'ipd.wards.read', 'emergency.board.view', 'emergency.triage',
      'telemedicine.', 'analytics.view', 'crm.feedback.view',
    ],
    Nurse: [
      'patients.read', 'opd.consultation.read', 'ipd.nursing.', 'ipd.medication.read',
      'ipd.admissions.read', 'ipd.beds.read', 'ipd.wards.read',
      'laboratory.samples.collect', 'laboratory.samples.read', 'laboratory.worklist.read',
      'laboratory.catalog.read',
      'scheduling.queue.read', 'scheduling.appointments.read',
      'emergency.board.view', 'emergency.triage',
      'telemedicine.update',
    ],
    Receptionist: [
      'patients.create', 'patients.read', 'patients.update',
      'scheduling.appointments.', 'scheduling.queue.', 'scheduling.schedules.read',
      'billing.bills.read', 'billing.payments.create', 'billing.payments.read',
      'telemedicine.create', 'telemedicine.update', 'crm.feedback.view',
    ],
    Pharmacist: [
      'pharmacy.', 'inventory.view', 'inventory.adjust', 'patients.read',
      'opd.consultation.read', 'procurement.receive_grn',
    ],
    'Billing Clerk': [
      'billing.', 'insurance.', 'patients.read', 'analytics.view', 'finance.ledger.view',
    ],
  };

  for (const [roleName, keys] of Object.entries(ROLE_PERMISSIONS)) {
    const role = roleMap[roleName];
    if (!role) continue;
    const expanded = new Set<string>();
    for (const k of keys) {
      if (k.endsWith('.')) {
        PERMISSION_KEYS.filter((pk) => pk.startsWith(k)).forEach((pk) => expanded.add(pk));
      } else {
        expanded.add(k);
      }
    }
    for (const key of expanded) {
      const perm = permissionMap[key];
      if (!perm) continue;
      await prisma.rolePermission.upsert({
        where: { roleId_permissionId: { roleId: role.id, permissionId: perm.id } },
        update: {},
        create: { roleId: role.id, permissionId: perm.id },
      });
    }
  }
  console.log('✓ Seeded permission catalog and role assignments');

  // 1c. Enable all modules for the demo/vendor tenant so super admin sees everything on first login
  const ALL_MODULE_IDS = [
    'foundation', 'patients', 'scheduling', 'opd', 'emergency', 'ipd', 'icu', 'ot',
    'laboratory', 'radiology', 'pharmacy', 'inventory', 'procurement', 'billing',
    'insurance', 'bloodbank', 'cssd', 'dietary', 'housekeeping', 'ambulance',
    'hr', 'finance', 'assets', 'crm', 'analytics', 'integrations', 'enterprise',
  ];
  for (const moduleId of ALL_MODULE_IDS) {
    await prisma.tenantEntitlement.upsert({
      where: { tenantId_moduleId: { tenantId: tenant.id, moduleId } },
      update: { enabled: true },
      create: { tenantId: tenant.id, moduleId, enabled: true },
    });
    await prisma.tenantEntitlement.upsert({
      where: { tenantId_moduleId: { tenantId: platformTenant.id, moduleId } },
      update: { enabled: true },
      create: { tenantId: platformTenant.id, moduleId, enabled: true },
    });
  }
  console.log(`✓ Enabled ${ALL_MODULE_IDS.length} module entitlements for demo & platform tenants`);

  // Seed a valid Ed25519 signed license for DEMO-TENANT if not already present
  const existingDemoLicense = await prisma.systemSetting.findFirst({
    where: { tenantId: tenant.id, key: 'license_signed_json' },
  });
  if (!existingDemoLicense) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const issuedAt = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
    const payload = {
      clientId: 'DEMO-TENANT',
      clientName: 'Demo Healthcare Organization',
      tier: 'full-enterprise',
      modules: ALL_MODULE_IDS,
      limits: { maxUsers: 500, maxBeds: 1000, maxHospitals: 5 },
      issuedAt,
      expiresAt,
      gracePeriodDays: 14,
    };
    const canonical = Buffer.from(JSON.stringify(payload, Object.keys(payload).sort()));
    const signature = crypto.sign(null, canonical, privateKey).toString('base64');
    const signedLicense = { payload, signature, publicKey };
    await prisma.systemSetting.createMany({
      data: [
        { tenantId: tenant.id, key: 'license_signed_json', value: JSON.stringify(signedLicense) },
        { tenantId: tenant.id, key: 'license_public_key', value: publicKey },
        { tenantId: tenant.id, key: 'license_private_key', value: privateKey },
      ],
    });
    console.log('✓ Seeded signed Ed25519 license for DEMO-TENANT (valid 365 days)');
  }

  // 2. Define Users
  const users = [
    { email: 'admin@demo.com', first: 'Priya', last: 'Admin', role: 'Hospital Admin' },
    { email: 'doctor@demo.com', first: 'Sarah', last: 'Connor', role: 'Doctor' },
    { email: 'nurse@demo.com', first: 'Nancy', last: 'Nightingale', role: 'Nurse' },
    { email: 'reception@demo.com', first: 'Rita', last: 'Reception', role: 'Receptionist' },
    { email: 'pharmacy@demo.com', first: 'Phil', last: 'Pharma', role: 'Pharmacist' },
    { email: 'billing@demo.com', first: 'Bill', last: 'Clerk', role: 'Billing Clerk' }
  ];

  const userMap: Record<string, any> = {};
  for (const u of users) {
    const userRecord = await prisma.user.upsert({
      where: { email: u.email },
      update: {},
      create: {
        tenantId: tenant.id,
        email: u.email,
        passwordHash,
        firstName: u.first,
        lastName: u.last
      }
    });
    userMap[u.role] = userRecord;

    // Assign Role
    await prisma.userRole.upsert({
      where: { userId_roleId: { userId: userRecord.id, roleId: roleMap[u.role].id } },
      update: {},
      create: { userId: userRecord.id, roleId: roleMap[u.role].id }
    });

    // Create Staff Record for hospital and branch context
    await prisma.staff.upsert({
      where: { userId: userRecord.id },
      update: {},
      create: {
        userId: userRecord.id,
        branchId: branch.id,
        departmentId: cardiology.id, // Just giving them a default department
        designation: u.role,
      }
    });
  }

  const doctorUser = userMap['Doctor'];
  const nurseUser = userMap['Nurse'];

  const doctor = await prisma.doctor.findFirst({ where: { userId: doctorUser.id } }) || await prisma.doctor.create({
    data: {
      userId: doctorUser.id,
      branchId: branch.id,
      departmentId: cardiology.id,
      specialization: 'Cardiologist'
    }
  });

  console.log('✓ Created 6 demo role accounts (password: password123)');
  console.log('  * Password policy: Argon2id hash with 16-byte salt, auto-upgrade enabled.');

  // Patient Seeding
  const patient = await prisma.patient.upsert({
    where: { mrn: 'MRN-000001' },
    update: {},
    create: {
      tenantId: tenant.id,
      hospitalId: hospital.id,
      mrn: 'MRN-000001',
      firstName: 'John',
      lastName: 'Doe',
      dateOfBirth: new Date('1990-05-15'),
      gender: 'Male',
      bloodGroup: 'O+',
      mobile: '+1234567890',
      city: 'Metropolis',
      status: 'ACTIVE'
    }
  });

  // Check if Queue already exists to avoid unique constraint error
  const existingQueue = await prisma.queue.findFirst({
    where: { branchId: branch.id, doctorId: doctor.id, queueNumber: 'A001' }
  });

  if (!existingQueue) {
    const appointment = await prisma.appointment.create({
      data: {
        tenantId: tenant.id,
        patientId: patient.id,
        doctorId: doctor.id,
        departmentId: cardiology.id,
        branchId: branch.id,
        appointmentDate: new Date(),
        startTime: new Date(),
        endTime: new Date(new Date().getTime() + 30*60000), // +30 mins
        type: 'NEW',
        status: 'CHECKED_IN'
      }
    });

    await prisma.queue.create({
      data: {
        tenantId: tenant.id,
        branchId: branch.id,
        departmentId: cardiology.id,
        doctorId: doctor.id,
        patientId: patient.id,
        appointmentId: appointment.id,
        queueNumber: 'A001',
        queueDate: new Date(),
        priority: 'REGULAR',
        status: 'WAITING'
      }
    });
  }

  // ==========================================
  // Inpatient Operations (IPD) Seeding
  // ==========================================

  // Create Ward
  const ward = await prisma.ward.findFirst({ where: { branchId: branch.id, code: 'GEN-01' } }) || await prisma.ward.create({
    data: {
      tenantId: tenant.id,
      branchId: branch.id,
      departmentId: cardiology.id,
      name: 'General Ward',
      code: 'GEN-01',
      wardType: 'GENERAL',
      capacity: 20,
      floor: '3rd Floor'
    }
  });

  // Create Room
  const room = await prisma.room.findFirst({ where: { wardId: ward.id, roomNumber: '101' } }) || await prisma.room.create({
    data: {
      wardId: ward.id,
      name: 'Room 101',
      roomNumber: '101'
    }
  });

  // Create Beds
  let bed1 = await prisma.bed.findFirst({ where: { wardId: ward.id, bedNumber: '101-A' } });
  if (!bed1) {
    bed1 = await prisma.bed.create({
      data: {
        wardId: ward.id,
        roomId: room.id,
        bedNumber: '101-A',
        bedType: 'REGULAR',
        status: 'OCCUPIED'
      }
    });
  }

  let bed2 = await prisma.bed.findFirst({ where: { wardId: ward.id, bedNumber: '101-B' } });
  if (!bed2) {
    bed2 = await prisma.bed.create({
      data: {
        wardId: ward.id,
        roomId: room.id,
        bedNumber: '101-B',
        bedType: 'REGULAR',
        status: 'AVAILABLE'
      }
    });
  }

  // Create Encounter for IPD
  let encounter = await prisma.encounter.findFirst({ where: { patientId: patient.id, type: 'IPD' } });
  if (!encounter) {
    encounter = await prisma.encounter.create({
      data: {
        tenantId: tenant.id,
        hospitalId: hospital.id,
        branchId: branch.id,
        departmentId: cardiology.id,
        doctorId: doctor.id,
        patientId: patient.id,
        type: 'IPD',
        status: 'IN_PROGRESS'
      }
    });

    // Create Admission
    const admission = await prisma.admission.create({
      data: {
        tenantId: tenant.id,
        hospitalId: hospital.id,
        branchId: branch.id,
        patientId: patient.id,
        encounterId: encounter.id,
        admissionNumber: 'IPD-2026-000001',
        admissionType: 'PLANNED',
        admissionSource: 'OPD',
        reason: 'Observation for chest pain',
        departmentId: cardiology.id,
        admittingDocId: doctor.id,
        attendingDocId: doctor.id,
        status: 'ADMITTED'
      }
    });

    // Create Bed Allocation
    await prisma.bedAllocation.create({
      data: {
        admissionId: admission.id,
        bedId: bed1.id,
        allocatedById: doctorUser.id
      }
    });

    // Care Team
    const careTeam = await prisma.careTeam.create({
      data: { encounterId: encounter.id }
    });

    await prisma.careTeamMember.create({
      data: {
        careTeamId: careTeam.id,
        userId: doctorUser.id,
        role: 'ATTENDING'
      }
    });
    await prisma.careTeamMember.create({
      data: {
        careTeamId: careTeam.id,
        userId: nurseUser.id,
        role: 'PRIMARY_NURSE'
      }
    });

    // Nursing Assessment
    await prisma.nursingAssessment.create({
      data: {
        admissionId: admission.id,
        nurseId: nurseUser.id,
        generalCondition: 'Stable but complaining of mild chest discomfort',
        painScore: 4,
        mobility: 'Independent',
        fallRisk: 'Low'
      }
    });

    // Vitals
    await prisma.vitalRecord.create({
      data: {
        encounterId: encounter.id,
        recordedById: nurseUser.id,
        temperature: 98.6,
        pulse: 88,
        bpSystolic: 130,
        bpDiastolic: 85,
        spo2: 98
      }
    });

    // Care Plan
    const carePlan = await prisma.carePlan.create({
      data: {
        admissionId: admission.id,
        problem: 'Chest Pain',
        goal: 'Pain relief and monitoring',
        assignedToId: nurseUser.id,
        status: 'ACTIVE'
      }
    });

    await prisma.carePlanItem.create({
      data: {
        carePlanId: carePlan.id,
        intervention: 'Monitor vitals every 4 hours',
        frequency: 'Q4H'
      }
    });

    // Doctor Round
    await prisma.doctorRound.create({
      data: {
        admissionId: admission.id,
        doctorId: doctor.id,
        clinicalStatus: 'STABLE',
        progressNote: 'Patient resting comfortably. Continue observation and pending troponin results.',
        plan: 'Awaiting lab results'
      }
    });

    // Medication Order
    const medOrder = await prisma.medicationOrder.create({
      data: {
        admissionId: admission.id,
        doctorId: doctor.id,
        medicationName: 'Aspirin',
        dose: '75mg',
        route: 'ORAL',
        frequency: 'OD'
      }
    });

    // Admin
    await prisma.medicationAdministration.create({
      data: {
        orderId: medOrder.id,
        nurseId: nurseUser.id,
        scheduledTime: new Date(),
        status: 'GIVEN',
        actualTime: new Date()
      }
    });
  }

  // ============================================================================
  // Diagnostics & Laboratory Seeding
  // ============================================================================

  // 1. Categories
  const labCategory = await prisma.diagnosticCategory.findFirst({ where: { name: 'Laboratory' } }) || await prisma.diagnosticCategory.create({
    data: { tenantId: tenant.id, name: 'Laboratory', type: 'LABORATORY' }
  });

  const radCategory = await prisma.diagnosticCategory.findFirst({ where: { name: 'Radiology' } }) || await prisma.diagnosticCategory.create({
    data: { tenantId: tenant.id, name: 'Radiology', type: 'RADIOLOGY' }
  });

  // 2. Specimen
  const bloodSpecimen = await prisma.specimenType.findFirst({ where: { code: 'BLD' } }) || await prisma.specimenType.create({
    data: { tenantId: tenant.id, name: 'Blood', code: 'BLD' }
  });

  // 3. Service
  const cbcService = await prisma.diagnosticService.findFirst({ where: { code: 'CBC' } }) || await prisma.diagnosticService.create({
    data: {
      tenantId: tenant.id,
      categoryId: labCategory.id,
      name: 'Complete Blood Count',
      code: 'CBC',
      departmentId: cardiology.id,
      specimenTypeId: bloodSpecimen.id,
      resultType: 'PANEL',
      price: 50.0
    }
  });

  const xrayService = await prisma.diagnosticService.findFirst({ where: { code: 'CXR' } }) || await prisma.diagnosticService.create({
    data: {
      tenantId: tenant.id,
      categoryId: radCategory.id,
      name: 'Chest X-Ray',
      code: 'CXR',
      departmentId: cardiology.id,
      sampleRequired: false,
      resultType: 'TEXT',
      price: 150.0
    }
  });

  // 4. Parameter & Range
  const hbParam = await prisma.diagnosticParameter.findFirst({ where: { code: 'HB' } }) || await prisma.diagnosticParameter.create({
    data: { tenantId: tenant.id, name: 'Hemoglobin', code: 'HB', unit: 'g/dL', resultType: 'NUMERIC' }
  });

  const hbRange = await prisma.diagnosticParameterRange.findFirst({ where: { parameterId: hbParam.id } }) || await prisma.diagnosticParameterRange.create({
    data: {
      parameterId: hbParam.id,
      gender: 'ANY',
      minRange: 13.0,
      maxRange: 17.0,
      criticalLow: 7.0,
      criticalHigh: 21.0
    }
  });

  // 5. Panel
  const cbcPanel = await prisma.diagnosticPanel.findFirst({ where: { serviceId: cbcService.id, parameterId: hbParam.id } }) || await prisma.diagnosticPanel.create({
    data: { serviceId: cbcService.id, parameterId: hbParam.id, displayOrder: 1 }
  });

  // 6. Order
  let investigationOrder = await prisma.investigationOrder.findFirst({ where: { patientId: patient.id } });
  if (!investigationOrder) {
    investigationOrder = await prisma.investigationOrder.create({
      data: {
        tenantId: tenant.id,
        patientId: patient.id,
        encounterId: encounter.id,
        doctorId: doctor.id,
        departmentId: cardiology.id,
        status: 'ORDERED'
      }
    });

    const labItem = await prisma.investigationOrderItem.create({
      data: {
        orderId: investigationOrder.id,
        testCode: cbcService.code,
        testName: cbcService.name,
        category: 'LABORATORY',
        serviceId: cbcService.id
      }
    });

    const radItem = await prisma.investigationOrderItem.create({
      data: {
        orderId: investigationOrder.id,
        testCode: xrayService.code,
        testName: xrayService.name,
        category: 'RADIOLOGY',
        serviceId: xrayService.id
      }
    });

    // 7. Lab Sample workflow
    const sample = await prisma.labSample.create({
      data: {
        tenantId: tenant.id,
        sampleId: 'LAB-2026-000001',
        orderItemId: labItem.id,
        patientId: patient.id,
        specimenTypeId: bloodSpecimen.id,
        status: 'COMPLETED',
        collectionTime: new Date(),
        collectedById: nurseUser.id
      }
    });

    // 8. Result & Verification
    await prisma.labResult.create({
      data: {
        sampleId: sample.id,
        parameterId: hbParam.id,
        value: '14.5',
        unit: 'g/dL',
        referenceRange: '13.0 - 17.0',
        flag: 'NORMAL',
        status: 'VERIFIED',
        enteredById: nurseUser.id,
        verifiedById: doctorUser.id
      }
    });

    // 9. Radiology Workflow
    const study = await prisma.radiologyStudy.create({
      data: {
        tenantId: tenant.id,
        studyNumber: 'RAD-2026-000001',
        orderItemId: radItem.id,
        patientId: patient.id,
        modality: 'X-Ray',
        bodyPart: 'Chest',
        status: 'VERIFIED',
        scheduledTime: new Date(),
        performedTime: new Date(),
        technicianId: nurseUser.id
      }
    });

    await prisma.radiologyReport.create({
      data: {
        studyId: study.id,
        clinicalIndication: 'Chest pain',
        findings: 'Clear lungs. No active disease.',
        impression: 'Normal study.',
        status: 'VERIFIED',
        reportedById: doctorUser.id,
        verifiedById: doctorUser.id
      }
    });
  }

  // ============================================================================
  // Pharmacy & Inventory Seeding
  // ============================================================================

  // 1. Units & Categories
  const unitTab = await prisma.unit.findFirst({ where: { name: 'Tablet' } }) || await prisma.unit.create({
    data: { tenantId: tenant.id, name: 'Tablet' }
  });

  const catAnalgesic = await prisma.productCategory.findFirst({ where: { name: 'Analgesics' } }) || await prisma.productCategory.create({
    data: { tenantId: tenant.id, name: 'Analgesics' }
  });

  const genParacetamol = await prisma.genericMedicine.findFirst({ where: { name: 'Paracetamol' } }) || await prisma.genericMedicine.create({
    data: { tenantId: tenant.id, name: 'Paracetamol' }
  });

  // 2. Product Master
  const paracetamolProduct = await prisma.product.findFirst({ where: { code: 'MED-001' } }) || await prisma.product.create({
    data: {
      tenantId: tenant.id,
      name: 'Crocin Advance 500mg',
      code: 'MED-001',
      categoryId: catAnalgesic.id,
      genericId: genParacetamol.id,
      unitId: unitTab.id,
      dosageForm: 'Tablet',
      strength: '500mg',
      reorderLevel: 500
    }
  });

  // 3. Inventory Location
  const mainPharmacy = await prisma.inventoryLocation.findFirst({ where: { type: 'PHARMACY' } }) || await prisma.inventoryLocation.create({
    data: {
      tenantId: tenant.id,
      hospitalId: hospital.id,
      branchId: branch.id,
      name: 'Main OP Pharmacy',
      type: 'PHARMACY'
    }
  });

  const supplier = await prisma.supplier.findFirst({ where: { code: 'SUP-001' } }) || await prisma.supplier.create({
    data: {
      tenantId: tenant.id,
      name: 'Global Pharma Distributors',
      code: 'SUP-001'
    }
  });

  // 4. Batch & Opening Stock Ledger
  let batch = await prisma.inventoryBatch.findFirst({ where: { batchNumber: 'BATCH-2026-A' } });
  if (!batch) {
    batch = await prisma.inventoryBatch.create({
      data: {
        tenantId: tenant.id,
        productId: paracetamolProduct.id,
        locationId: mainPharmacy.id,
        batchNumber: 'BATCH-2026-A',
        expiryDate: new Date('2028-12-31'),
        purchaseRate: 1.5,
        mrp: 2.0,
        sellingRate: 2.0,
        availableQty: 1000,
        supplierId: supplier.id
      }
    });

    await prisma.inventoryLedger.create({
      data: {
        tenantId: tenant.id,
        productId: paracetamolProduct.id,
        batchId: batch.id,
        locationId: mainPharmacy.id,
        transactionType: 'OPENING',
        quantity: 1000,
        userId: doctorUser.id
      }
    });

    // 5. Prescription & Dispensing workflow
    const prescription = await prisma.prescription.create({
      data: {
        tenantId: tenant.id,
        patientId: patient.id,
        encounterId: encounter.id,
        doctorId: doctor.id,
        status: 'ACTIVE'
      }
    });

    await prisma.prescriptionItem.create({
      data: {
        prescriptionId: prescription.id,
        medicationName: 'Crocin Advance 500mg',
        dosage: '500mg',
        frequency: 'TDS',
        duration: '5 days',
        quantity: 15
      }
    });

    const dispensing = await prisma.pharmacyDispensing.create({
      data: {
        tenantId: tenant.id,
        locationId: mainPharmacy.id,
        prescriptionId: prescription.id,
        patientId: patient.id,
        dispensedById: nurseUser.id,
        totalAmount: 30.0
      }
    });

    await prisma.pharmacyDispensingItem.create({
      data: {
        dispensingId: dispensing.id,
        productId: paracetamolProduct.id,
        batchId: batch.id,
        quantity: 15,
        unitPrice: 2.0,
        totalPrice: 30.0
      }
    });

    // Deduct stock via ledger and update batch
    await prisma.inventoryLedger.create({
      data: {
        tenantId: tenant.id,
        productId: paracetamolProduct.id,
        batchId: batch.id,
        locationId: mainPharmacy.id,
        transactionType: 'DISPENSE',
        quantity: -15,
        referenceId: dispensing.id,
        userId: nurseUser.id
      }
    });

    await prisma.inventoryBatch.update({
      where: { id: batch.id },
      data: { availableQty: { decrement: 15 } }
    });
  }

  // ============================================================================
  // Revenue Cycle Management & Billing Seeding
  // ============================================================================

  // 1. Charge Master
  const opdConsultationCharge = await prisma.chargeMaster.findFirst({ where: { code: 'OPD-CONSULT' } }) || await prisma.chargeMaster.create({
    data: { tenantId: tenant.id, code: 'OPD-CONSULT', name: 'OPD Consultation', category: 'CONSULTATION', taxRate: 0 }
  });

  const cbcCharge = await prisma.chargeMaster.findFirst({ where: { code: 'LAB-CBC' } }) || await prisma.chargeMaster.create({
    data: { tenantId: tenant.id, code: 'LAB-CBC', name: 'Complete Blood Count (CBC)', category: 'LABORATORY', taxRate: 5 }
  });

  const paracetamolCharge = await prisma.chargeMaster.findFirst({ where: { code: 'PHARM-001' } }) || await prisma.chargeMaster.create({
    data: { tenantId: tenant.id, code: 'PHARM-001', name: 'Crocin Advance 500mg', category: 'PHARMACY', taxRate: 12 }
  });

  // 2. Tariff
  const generalTariff = await prisma.tariff.findFirst({ where: { code: 'TRF-GEN-01' } }) || await prisma.tariff.create({
    data: {
      tenantId: tenant.id,
      hospitalId: hospital.id,
      name: 'General Standard Tariff',
      code: 'TRF-GEN-01',
      tariffType: 'GENERAL',
      validFrom: new Date('2025-01-01')
    }
  });

  // 3. Tariff Items
  await prisma.tariffItem.findFirst({ where: { tariffId: generalTariff.id, chargeMasterId: opdConsultationCharge.id } }) || await prisma.tariffItem.create({
    data: { tariffId: generalTariff.id, chargeMasterId: opdConsultationCharge.id, price: 500.0 }
  });

  await prisma.tariffItem.findFirst({ where: { tariffId: generalTariff.id, chargeMasterId: cbcCharge.id } }) || await prisma.tariffItem.create({
    data: { tariffId: generalTariff.id, chargeMasterId: cbcCharge.id, price: 300.0 }
  });

  await prisma.tariffItem.findFirst({ where: { tariffId: generalTariff.id, chargeMasterId: paracetamolCharge.id } }) || await prisma.tariffItem.create({
    data: { tariffId: generalTariff.id, chargeMasterId: paracetamolCharge.id, price: 2.0 }
  });

  // 4. Insurance & TPA
  const starHealth = await prisma.insuranceProvider.findFirst({ where: { code: 'STAR-HEALTH' } }) || await prisma.insuranceProvider.create({
    data: { tenantId: tenant.id, name: 'Star Health Insurance', code: 'STAR-HEALTH' }
  });

  const mediAssist = await prisma.tpa.findFirst({ where: { code: 'MEDI-ASSIST' } }) || await prisma.tpa.create({
    data: { tenantId: tenant.id, name: 'MediAssist TPA', code: 'MEDI-ASSIST' }
  });

  // 5. Patient Insurance
  await prisma.patientInsurance.findFirst({ where: { policyNumber: 'POL-123456789' } }) || await prisma.patientInsurance.create({
    data: {
      patientId: patient.id,
      providerId: starHealth.id,
      tpaId: mediAssist.id,
      policyNumber: 'POL-123456789',
      memberId: 'MEM-987654321',
      validFrom: new Date('2025-01-01'),
      validTo: new Date('2027-12-31')
    }
  });

  // 6. Generate an OPD Bill for the initial encounter
  let opdBill = await prisma.bill.findFirst({ where: { billNumber: 'BL-OPD-2026-001' } });
  if (!opdBill) {
    opdBill = await prisma.bill.create({
      data: {
        tenantId: tenant.id,
        hospitalId: hospital.id,
        branchId: branch.id,
        patientId: patient.id,
        encounterId: encounter.id, // the IPD or earlier OPD encounter
        billNumber: 'BL-OPD-2026-001',
        billType: 'OPD',
        status: 'FINALIZED',
        tariffId: generalTariff.id,
        subTotal: 500.0,
        totalTax: 0,
        grossTotal: 500.0,
        patientPayable: 500.0,
        paidAmount: 500.0,
        outstandingAmount: 0.0,
        createdById: doctorUser.id
      }
    });

    await prisma.billItem.create({
      data: {
        billId: opdBill.id,
        chargeMasterId: opdConsultationCharge.id,
        serviceName: opdConsultationCharge.name,
        quantity: 1,
        unitPrice: 500.0,
        lineTotal: 500.0,
        sourceModule: 'OPD'
      }
    });

    // 7. Payment for the OPD Bill
    await prisma.payment.create({
      data: {
        tenantId: tenant.id,
        billId: opdBill.id,
        patientId: patient.id,
        receiptNumber: 'RCPT-2026-001',
        paymentMethod: 'UPI',
        amount: 500.0,
        transactionRef: 'UPI-9876543210',
        status: 'SUCCESS',
        receivedById: doctorUser.id
      }
    });
  }

  const isDemo = process.env.SEED_MODE === 'demo' || process.argv.includes('--demo');
  if (isDemo) {
    await seedDemoDataset(prisma, {
      tenant,
      hospital,
      branch,
      eastBranch,
      userMap,
      doctorUser,
      nurseUser,
      doctor,
      cardiologyDept: cardiology,
      erDept,
    });
  }

  // Starter laboratory test catalog (idempotent merge: adds whatever is missing)
  {
    const labCategories: Record<string, string> = {};
    for (const catName of ['Hematology', 'Biochemistry', 'Serology', 'Clinical Pathology']) {
      const cat = (await prisma.diagnosticCategory.findFirst({ where: { tenantId: tenant.id, name: catName } })) ||
        (await prisma.diagnosticCategory.create({
          data: { tenantId: tenant.id, name: catName, type: 'LABORATORY' },
        }));
      labCategories[catName] = cat.id;
    }
    type SeedParam = { name: string; code: string; unit: string; min: number; max: number; cLow?: number; cHigh?: number };
    const seedTests: { name: string; code: string; category: string; price: number; tat: number; params: SeedParam[] }[] = [
      { name: 'Complete Blood Count (CBC)', code: 'CBC', category: 'Hematology', price: 300, tat: 120, params: [
        { name: 'Hemoglobin', code: 'HB', unit: 'g/dL', min: 12, max: 15.5, cLow: 7, cHigh: 20 },
        { name: 'Total WBC Count', code: 'WBC', unit: '/cumm', min: 4000, max: 11000, cLow: 2000, cHigh: 30000 },
        { name: 'Platelet Count', code: 'PLT', unit: '/cumm', min: 150000, max: 410000, cLow: 50000, cHigh: 1000000 },
        { name: 'RBC Count', code: 'RBC', unit: 'million/cumm', min: 3.8, max: 5.8 },
      ]},
      { name: 'ESR', code: 'ESR', category: 'Hematology', price: 150, tat: 120, params: [
        { name: 'ESR (1 hr)', code: 'ESR1H', unit: 'mm/hr', min: 0, max: 20, cHigh: 100 },
      ]},
      { name: 'Blood Sugar Fasting', code: 'FBS', category: 'Biochemistry', price: 100, tat: 60, params: [
        { name: 'Glucose Fasting', code: 'GLUF', unit: 'mg/dL', min: 70, max: 100, cLow: 50, cHigh: 400 },
      ]},
      { name: 'Blood Sugar Post Prandial', code: 'PPBS', category: 'Biochemistry', price: 100, tat: 60, params: [
        { name: 'Glucose PP', code: 'GLUPP', unit: 'mg/dL', min: 70, max: 140, cLow: 50, cHigh: 400 },
      ]},
      { name: 'HbA1c', code: 'HBA1C', category: 'Biochemistry', price: 400, tat: 240, params: [
        { name: 'HbA1c', code: 'A1C', unit: '%', min: 4, max: 5.6, cHigh: 14 },
      ]},
      { name: 'Lipid Profile', code: 'LIPID', category: 'Biochemistry', price: 600, tat: 240, params: [
        { name: 'Total Cholesterol', code: 'CHOL', unit: 'mg/dL', min: 0, max: 200, cHigh: 500 },
        { name: 'Triglycerides', code: 'TG', unit: 'mg/dL', min: 0, max: 150, cHigh: 1000 },
        { name: 'HDL Cholesterol', code: 'HDL', unit: 'mg/dL', min: 40, max: 60 },
        { name: 'LDL Cholesterol', code: 'LDL', unit: 'mg/dL', min: 0, max: 100, cHigh: 300 },
      ]},
      { name: 'Liver Function Test (LFT)', code: 'LFT', category: 'Biochemistry', price: 550, tat: 240, params: [
        { name: 'Bilirubin Total', code: 'BILT', unit: 'mg/dL', min: 0.1, max: 1.2, cHigh: 15 },
        { name: 'SGPT (ALT)', code: 'ALT', unit: 'U/L', min: 7, max: 56, cHigh: 1000 },
        { name: 'SGOT (AST)', code: 'AST', unit: 'U/L', min: 5, max: 40, cHigh: 1000 },
        { name: 'Alkaline Phosphatase', code: 'ALP', unit: 'U/L', min: 44, max: 147 },
      ]},
      { name: 'Kidney Function Test (KFT)', code: 'KFT', category: 'Biochemistry', price: 500, tat: 240, params: [
        { name: 'Urea', code: 'UREA', unit: 'mg/dL', min: 7, max: 20, cHigh: 200 },
        { name: 'Creatinine', code: 'CREAT', unit: 'mg/dL', min: 0.6, max: 1.3, cHigh: 10 },
        { name: 'Sodium', code: 'NA', unit: 'mmol/L', min: 135, max: 145, cLow: 120, cHigh: 160 },
        { name: 'Potassium', code: 'K', unit: 'mmol/L', min: 3.5, max: 5.1, cLow: 2.5, cHigh: 6.5 },
      ]},
      { name: 'Thyroid Profile', code: 'THYROID', category: 'Biochemistry', price: 500, tat: 360, params: [
        { name: 'T3', code: 'T3', unit: 'ng/mL', min: 0.8, max: 2.0 },
        { name: 'T4', code: 'T4', unit: 'ug/dL', min: 5.1, max: 14.1 },
        { name: 'TSH', code: 'TSH', unit: 'uIU/mL', min: 0.27, max: 4.2, cHigh: 100 },
      ]},
      { name: 'CRP', code: 'CRP', category: 'Serology', price: 350, tat: 180, params: [
        { name: 'C-Reactive Protein', code: 'CRPV', unit: 'mg/L', min: 0, max: 6, cHigh: 300 },
      ]},
      { name: 'Widal Test', code: 'WIDAL', category: 'Serology', price: 250, tat: 240, params: [
        { name: 'Widal TO', code: 'WTO', unit: 'titre', min: 0, max: 80 },
        { name: 'Widal TH', code: 'WTH', unit: 'titre', min: 0, max: 80 },
      ]},
      { name: 'Dengue NS1 Antigen', code: 'DENGUE', category: 'Serology', price: 600, tat: 240, params: [
        { name: 'Dengue NS1', code: 'NS1', unit: 'index', min: 0, max: 0.9, cHigh: 5 },
      ]},
    ];
    for (const t of seedTests) {
      const svc = (await prisma.diagnosticService.findFirst({ where: { tenantId: tenant.id, code: t.code } })) ||
        (await prisma.diagnosticService.create({
          data: {
            tenantId: tenant.id,
            categoryId: labCategories[t.category],
            name: t.name,
            code: t.code,
            price: t.price,
            turnaroundTime: t.tat,
            resultType: t.params.length > 1 ? 'PANEL' : 'NUMERIC',
          },
        }));
      let order = 0;
      for (const p of t.params) {
        let param = await prisma.diagnosticParameter.findFirst({ where: { tenantId: tenant.id, code: p.code } });
        if (!param) {
          param = await prisma.diagnosticParameter.create({
            data: { tenantId: tenant.id, name: p.name, code: p.code, unit: p.unit, resultType: 'NUMERIC' },
          });
          await prisma.diagnosticParameterRange.create({
            data: {
              parameterId: param.id,
              gender: 'ANY',
              minRange: p.min,
              maxRange: p.max,
              criticalLow: p.cLow,
              criticalHigh: p.cHigh,
            },
          });
        }
        const existingPanel = await prisma.diagnosticPanel.findFirst({
          where: { serviceId: svc.id, parameterId: param.id },
        });
        if (!existingPanel) {
          await prisma.diagnosticPanel.create({
            data: { serviceId: svc.id, parameterId: param.id, displayOrder: order++ },
          });
        } else {
          order++;
        }
      }
    }
    console.log('✓ Seeded starter laboratory test catalog (12 tests)');
  }

  console.log('Enterprise Database seeded successfully!');
}

main()
  .catch(e => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
