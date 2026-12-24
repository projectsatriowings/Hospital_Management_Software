import { Router } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { prisma } from '@enterprise-hms/database';
import { authenticateToken, requireModule, requirePermission } from '../middleware/auth';
import { AppError } from '../utils/errors';
import { authService } from '../services/authService';
import { roundMoney } from '../utils/money';
import { assertTenantOwnership } from '../utils/tenantOwnership';
import {
  personNameSchema,
  optionalEmailSchema,
  indianMobileSchema,
  dobSchema,
  moneySchema,
  sanitizeText,
} from '@enterprise-hms/types';

const router = Router();

router.use(authenticateToken);

// "My Leaves" is for every staff login, so it also works in a hospital that has not bought the HR module
const SELF_SERVICE_PATHS = ['/my-schedule', '/my-leaves'];
const requireHrModule = requireModule('hr');
const requireAnyHospital = requireModule('foundation');
router.use((req, res, next) =>
  (SELF_SERVICE_PATHS.includes(req.path) ? requireAnyHospital : requireHrModule)(req, res, next)
);

function generateEmployeeCode(): string {
  const rand = crypto.randomInt(1000, 10000);
  return `EMP-${Date.now().toString().slice(-4)}${rand}`;
}

// =========================================================================
// VALIDATION SCHEMAS
// =========================================================================

const CreateEmployeeSchema = z.object({
  userId: z.string().optional(),
  email: optionalEmailSchema('Email'),
  firstName: personNameSchema('First name'),
  lastName: personNameSchema('Last name'),
  phone: indianMobileSchema('Phone number').optional(),
  dateOfBirth: dobSchema.optional(),
  salary: moneySchema('Salary').optional(),
  employeeCode: z.string().optional(),
  departmentId: z.string().optional(),
  designation: z.string().transform((v) => sanitizeText(v)).refine((v) => v.length >= 1, { message: 'Designation is required' }),
  employmentType: z.enum(['FULL_TIME', 'PART_TIME', 'CONTRACT']).default('FULL_TIME'),
  joiningDate: z.string().optional(),
  reportingManagerId: z.string().optional(),
  status: z.enum(['ACTIVE', 'NOTICE_PERIOD', 'TERMINATED', 'RESIGNED']).default('ACTIVE'),
});

const AddCredentialSchema = z.object({
  credentialType: z.enum(['DEGREE', 'LICENSE', 'REGISTRATION', 'BOARD_CERTIFICATION', 'BLS_ACLS']),
  authority: z.string().min(1, 'Issuing authority is required'),
  registrationNumber: z.string().min(1, 'Registration/license number is required'),
  issueDate: z.string().optional(),
  expiryDate: z.string().min(1, 'Expiry date is required'),
});

const RecordAttendanceSchema = z.object({
  employeeId: z.string().min(1, 'Employee ID is required'),
  date: z.string().optional(),
  checkIn: z.string().optional(),
  checkOut: z.string().optional(),
  status: z.enum(['PRESENT', 'ABSENT', 'HALF_DAY', 'LATE', 'LEAVE']).default('PRESENT'),
  overtimeHours: z.number().min(0).default(0),
});

const SubmitLeaveSchema = z.object({
  employeeId: z.string().min(1, 'Employee ID is required'),
  leaveType: z.enum(['CASUAL', 'SICK', 'EARNED', 'MATERNITY', 'COMPENSATORY']).default('CASUAL'),
  startDate: z.string().min(1, 'Start date is required'),
  endDate: z.string().min(1, 'End date is required'),
  reason: z.string().optional(),
});

const ProcessPayrollSchema = z.object({
  month: z.number().int().min(1).max(12),
  year: z.number().int().min(2020),
});

// =========================================================================
// 1. EMPLOYEE MASTER
// =========================================================================

// GET /api/v1/hr/employees
async function syncStaffToEmployees(db: any, tenantId: string, actorUserId?: string) {
  const activeStaff = await prisma.staff.findMany({
    where: { isActive: true, branch: { hospital: { tenantId } } },
    include: {
      department: { select: { name: true } },
      user: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          roles: { select: { role: { select: { name: true } } } },
        },
      },
    },
  });

  const [existingEmployees, tenantDepts] = await Promise.all([
    db.employee.findMany({
      where: { tenantId },
      select: { userId: true },
    }),
    db.department.findMany({
      where: { branch: { hospital: { tenantId } } },
      select: { id: true, name: true, code: true, type: true },
    }),
  ]);
  const linkedUserIds = new Set(existingEmployees.map((e: any) => e.userId));
  const ROLE_DEPT_HINTS: Record<string, string[]> = {
    Doctor: ['general medicine', 'medicine', 'opd', 'clinical', 'medical'],
    Nurse: ['nursing', 'ward', 'ipd'],
    Pharmacist: ['pharmacy'],
    'Lab Technician': ['laboratory', 'pathology', 'lab', 'radiology', 'imaging'],
    Receptionist: ['front office', 'reception', 'registration'],
    'Billing Clerk': ['billing', 'finance', 'accounts'],
    'Hospital Admin': ['administration', 'admin'],
  };
  const findDeptForRole = (roleName: string | null) => {
    if (!roleName) return undefined;
    const hints = ROLE_DEPT_HINTS[roleName] || [roleName.toLowerCase()];
    const match = tenantDepts.find((d: any) =>
      hints.some((h) => `${d.name} ${d.code} ${d.type}`.toLowerCase().includes(h))
    );
    return match?.id;
  };

  let createdCount = 0;
  for (const s of activeStaff) {
    if (!s.userId || linkedUserIds.has(s.userId)) continue;
    const employeeCode = s.employeeId || generateEmployeeCode();
    const codeCollision = await prisma.employee.findUnique({
      where: { employeeCode },
      select: { id: true },
    });
    const roleNames = ((s as any).user?.roles || [])
      .map((ur: any) => ur?.role?.name)
      .filter(Boolean);
    const primaryRole = roleNames[0] || null;
    const deptName = (s as any).department?.name || null;
    const derivedDesignation =
      s.designation && s.designation !== 'Hospital Staff'
        ? s.designation
        : primaryRole || (deptName ? `${deptName} Staff` : 'Staff Member');
    const roleDeptId = findDeptForRole(primaryRole);
    await db.employee.create({
      data: {
        tenantId,
        userId: s.userId,
        employeeCode: codeCollision ? generateEmployeeCode() : employeeCode,
        departmentId: roleDeptId || s.departmentId || undefined,
        designation: derivedDesignation,
        employmentType: 'FULL_TIME',
        joiningDate: s.createdAt || new Date(),
        status: 'ACTIVE',
      },
    });
    linkedUserIds.add(s.userId);
    createdCount++;
  }

  if (createdCount > 0 && actorUserId) {
    await db.auditLog.create({
      data: {
        tenantId,
        userId: actorUserId,
        action: 'HR_STAFF_SYNCED',
        entity: 'Employee',
        entityId: tenantId,
        after: { createdCount, totalStaff: activeStaff.length },
      },
    }).catch(() => {});
  }

  return { createdCount, totalStaff: activeStaff.length };
}

router.get('/employees', requirePermission('hr.employees.manage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { departmentId, status, search } = req.query as Record<string, string>;
    const where: any = { tenantId };

    if (departmentId) where.departmentId = departmentId;
    if (status) where.status = status;
    if (search) {
      where.OR = [
        { employeeCode: { contains: search, mode: 'insensitive' } },
        { designation: { contains: search, mode: 'insensitive' } },
        { user: { firstName: { contains: search, mode: 'insensitive' } } },
        { user: { lastName: { contains: search, mode: 'insensitive' } } },
      ];
    }

    let [employees, activeStaffCount] = await Promise.all([
      req.prismaTenant.employee.findMany({
        where,
        include: {
          user: { select: { id: true, firstName: true, lastName: true, email: true } },
          department: true,
          credentials: true,
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.staff.count({
        where: { isActive: true, branch: { hospital: { tenantId } } },
      }),
    ]);

    if (employees.length === 0 && !departmentId && !status && !search && activeStaffCount > 0) {
      const synced = await syncStaffToEmployees(req.prismaTenant, tenantId, req.user?.userId);
      if (synced.createdCount > 0) {
        employees = await req.prismaTenant.employee.findMany({
          where,
          include: {
            user: { select: { id: true, firstName: true, lastName: true, email: true } },
            department: true,
            credentials: true,
          },
          orderBy: { createdAt: 'desc' },
        });
      }
    }

    const existingUserIds = new Set(employees.map((e: any) => e.userId).filter(Boolean));
    const unlinkedStaffCount = await prisma.staff.count({
      where: {
        isActive: true,
        branch: { hospital: { tenantId } },
        ...(existingUserIds.size > 0 ? { userId: { notIn: Array.from(existingUserIds) as string[] } } : {}),
      },
    });

    res.json({
      success: true,
      data: employees,
      meta: { activeStaffCount, unlinkedStaffCount },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/hr/employees/sync-from-staff
// Creates HR Employee profiles for active Hospital Staff records that do not yet have one.
router.post('/employees/sync-from-staff', requirePermission('hr.employees.manage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { createdCount, totalStaff } = await syncStaffToEmployees(req.prismaTenant, tenantId, req.user!.userId);

    res.json({
      success: true,
      message: createdCount > 0 ? `Synced ${createdCount} staff member(s) into HR Employee profiles` : 'All active staff already have HR Employee profiles',
      data: { createdCount, totalStaff },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/hr/employees
router.post('/employees', requirePermission('hr.employees.manage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const body = CreateEmployeeSchema.parse(req.body);

    let userId = body.userId;
    let temporaryPassword: string | undefined;
    if (!userId) {
      const email = body.email?.trim().toLowerCase() || `emp.${Date.now()}@hospital.internal`;
      const existingUser = await prisma.user.findUnique({
        where: { email },
        select: { id: true, tenantId: true, employeeProfile: { select: { id: true } } },
      });
      if (existingUser) {
        if (existingUser.tenantId !== tenantId) {
          throw AppError.conflict('A user with this email already exists.');
        }
        if (existingUser.employeeProfile) {
          throw AppError.conflict('An employee profile already exists for this email.');
        }
        userId = existingUser.id;
      } else {
        temporaryPassword = authService.generateTemporaryPassword();
        const user = await req.prismaTenant.user.create({
          data: {
            tenantId,
            email,
            passwordHash: await authService.hashPassword(temporaryPassword),
            mustChangePassword: true,
            firstName: body.firstName,
            lastName: body.lastName,
          },
        });
        userId = user.id;
      }
    } else {
      const existingProfile = await req.prismaTenant.employee.findFirst({
        where: { userId },
        select: { id: true },
      });
      if (existingProfile) {
        throw AppError.conflict('An employee profile already exists for this user.');
      }
    }

    let employeeCode = body.employeeCode?.trim() || generateEmployeeCode();
    const existingCode = await prisma.employee.findUnique({
      where: { employeeCode },
      select: { id: true },
    });
    if (existingCode) {
      if (body.employeeCode?.trim()) {
        throw AppError.conflict(`Employee code ${employeeCode} is already in use.`);
      }
      employeeCode = generateEmployeeCode();
    }
    const joiningDate = body.joiningDate ? new Date(body.joiningDate) : new Date();

    const employee = await req.prismaTenant.employee.create({
      data: {
        tenantId,
        userId,
        employeeCode,
        departmentId: body.departmentId,
        designation: body.designation,
        employmentType: body.employmentType,
        joiningDate,
        reportingManagerId: body.reportingManagerId,
        status: body.status,
      },
      include: {
        user: { select: { id: true, firstName: true, lastName: true, email: true } },
        department: true,
      },
    });

    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json({
      success: true,
      message: `Employee ${employee.employeeCode} onboarded`,
      // Shown to HR once, to hand over; only its hash is stored
      data: { ...employee, temporaryPassword },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/hr/employees/:id
router.get('/employees/:id', requirePermission('hr.employees.manage'), async (req, res, next) => {
  try {
    const employee = await req.prismaTenant.employee.findFirst({
      where: { id: req.params.id },
      include: {
        user: { select: { id: true, firstName: true, lastName: true, email: true } },
        department: true,
        credentials: true,
        attendances: { orderBy: { date: 'desc' }, take: 30 },
        leaveRequests: { orderBy: { createdAt: 'desc' }, take: 10 },
        payslips: { include: { payrollPeriod: true }, orderBy: { createdAt: 'desc' }, take: 12 },
      },
    });

    if (!employee) throw AppError.notFound('Employee record not found');
    res.json({ success: true, data: employee });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 2. CREDENTIALS & COMPLIANCE ALERTS
// =========================================================================

// POST /api/v1/hr/employees/:id/credentials
router.post('/employees/:id/credentials', requirePermission('hr.employees.manage'), async (req, res, next) => {
  try {
    const body = AddCredentialSchema.parse(req.body);
    const employee = await req.prismaTenant.employee.findFirst({ where: { id: req.params.id } });
    if (!employee) throw AppError.notFound('Employee not found');

    const expiryDate = new Date(body.expiryDate);
    const isExpired = expiryDate.getTime() < Date.now();

    const cred = await req.prismaTenant.employeeCredential.create({
      data: {
        employeeId: employee.id,
        credentialType: body.credentialType,
        authority: body.authority,
        registrationNumber: body.registrationNumber,
        issueDate: body.issueDate ? new Date(body.issueDate) : undefined,
        expiryDate,
        status: isExpired ? 'EXPIRED' : 'VALID',
      },
    });

    res.status(201).json({
      success: true,
      message: 'Professional credential recorded',
      data: cred,
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/hr/compliance/expiring-credentials or /api/v1/hr/credentials
router.get(['/compliance/expiring-credentials', '/credentials'], requirePermission('hr.employees.manage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const now = new Date();
    const in90Days = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000);

    const credentials = await req.prismaTenant.employeeCredential.findMany({
      where: {
        employee: { tenantId },
        expiryDate: { lte: in90Days },
      },
      include: {
        employee: {
          include: {
            user: { select: { firstName: true, lastName: true, email: true } },
            department: true,
          },
        },
      },
      orderBy: { expiryDate: 'asc' },
    });

    const mapped = credentials.map((c: any) => {
      const daysLeft = Math.ceil((new Date(c.expiryDate).getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
      return {
        id: c.id,
        employeeName: `${c.employee.user.firstName} ${c.employee.user.lastName}`,
        employeeCode: c.employee.employeeCode,
        department: c.employee.department?.name || 'General',
        credentialType: c.credentialType,
        authority: c.authority,
        registrationNumber: c.registrationNumber,
        expiryDate: c.expiryDate,
        daysRemaining: daysLeft,
        daysUntilExpiry: daysLeft,
        isExpired: daysLeft <= 0,
        isExpiringSoon: daysLeft > 0 && daysLeft <= 90,
        severity: daysLeft <= 0 ? 'CRITICAL' : daysLeft <= 30 ? 'HIGH' : 'MEDIUM',
      };
    });

    res.json({ success: true, data: mapped });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 3. ATTENDANCE & SHIFTS
// =========================================================================

// POST /api/v1/hr/attendance
// GET /api/v1/hr/attendance (list attendance records; optional ?date=YYYY-MM-DD)
router.get('/attendance', requirePermission('hr.employees.manage'), async (req, res, next) => {
  try {
    const where: any = {};
    if (req.query.date) {
      const day = new Date(String(req.query.date));
      day.setHours(0, 0, 0, 0);
      where.date = day;
    }
    if (req.query.employeeId) where.employeeId = String(req.query.employeeId);

    const records = await req.prismaTenant.attendance.findMany({
      where,
      include: { employee: { include: { user: true } } },
      orderBy: { date: 'desc' },
      take: 200,
    });

    res.json({ success: true, data: records });
  } catch (error) {
    next(error);
  }
});

router.post('/attendance', requirePermission('hr.roster.manage'), async (req, res, next) => {
  try {
    const body = RecordAttendanceSchema.parse(req.body);
    const dateObj = body.date ? new Date(body.date) : new Date();
    dateObj.setHours(0, 0, 0, 0);

    const checkIn = body.checkIn ? new Date(body.checkIn) : new Date();
    const checkOut = body.checkOut ? new Date(body.checkOut) : undefined;

    const record = await req.prismaTenant.attendance.upsert({
      where: {
        employeeId_date: {
          employeeId: body.employeeId,
          date: dateObj,
        },
      },
      update: {
        checkIn,
        checkOut,
        status: body.status,
        overtimeHours: body.overtimeHours,
      },
      create: {
        employeeId: body.employeeId,
        date: dateObj,
        checkIn,
        checkOut,
        status: body.status,
        overtimeHours: body.overtimeHours,
      },
    });

    res.status(201).json({
      success: true,
      message: 'Attendance record saved',
      data: record,
    });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// Self-service shift schedule endpoints for all logged-in staff
router.get('/my-schedule', async (req, res, next) => {
  try {
    const userId = req.user?.userId;
    if (!userId) throw AppError.unauthorized('Authentication required');
    const setting = await prisma.hospitalSetting.findFirst({
      where: { hospitalId: req.hospitalId!, key: `staff_shift_schedule:${userId}` },
    });
    const parsed = setting ? JSON.parse(setting.value) : null;
    res.json({
      success: true,
      data: parsed || { days: [], updatedAt: null },
    });
  } catch (error) {
    next(error);
  }
});

router.put('/my-schedule', async (req, res, next) => {
  try {
    const userId = req.user?.userId;
    if (!userId) throw AppError.unauthorized('Authentication required');
    const days = Array.isArray(req.body?.days) ? req.body.days : [];
    const payload = { days, updatedAt: new Date().toISOString() };
    const key = `staff_shift_schedule:${userId}`;
    const existing = await prisma.hospitalSetting.findFirst({
      where: { hospitalId: req.hospitalId!, key },
    });
    if (existing) {
      await prisma.hospitalSetting.update({
        where: { id: existing.id },
        data: { value: JSON.stringify(payload) },
      });
    } else {
      await prisma.hospitalSetting.create({
        data: {
          hospitalId: req.hospitalId!,
          key,
          value: JSON.stringify(payload),
        },
      });
    }
    res.json({ success: true, data: payload });
  } catch (error) {
    next(error);
  }
});

// Self-service leave endpoints for all logged-in staff
router.get('/my-leaves', async (req, res, next) => {
  try {
    const userId = req.user?.userId;
    if (!userId) throw AppError.unauthorized('Authentication required');
    const emp = await prisma.employee.findFirst({
      where: { tenantId: req.tenantId!, userId },
      select: { id: true },
    });
    if (!emp) return res.json({ success: true, data: [] });
    const leaves = await prisma.leaveRequest.findMany({
      where: { employeeId: emp.id },
      orderBy: { startDate: 'desc' },
    });
    res.json({ success: true, data: leaves });
  } catch (error) {
    next(error);
  }
});

router.post('/my-leaves', async (req, res, next) => {
  try {
    const userId = req.user?.userId;
    if (!userId) throw AppError.unauthorized('Authentication required');
    let emp = await prisma.employee.findFirst({
      where: { tenantId: req.tenantId!, userId },
      select: { id: true },
    });
    if (!emp) {
      emp = await prisma.employee.create({
        data: {
          tenantId: req.tenantId!,
          userId,
          employeeCode: `EMP-${userId.slice(0, 8).toUpperCase()}`,
          designation: req.user?.roles?.[0] || 'Staff',
          employmentType: 'FULL_TIME',
          status: 'ACTIVE',
          joiningDate: new Date(),
        },
        select: { id: true },
      });
    }

    const fromDate = String(req.body?.fromDate || '').trim();
    const toDate = String(req.body?.toDate || fromDate).trim();
    const leaveType = String(req.body?.leaveType || 'FULL_DAY').toUpperCase();
    const reason = String(req.body?.reason || '').trim();

    if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(toDate) || toDate < fromDate) {
      throw AppError.badRequest('Valid From Date and To Date (To >= From) are required');
    }
    if (!['FULL_DAY', 'HALF_DAY_MORNING', 'HALF_DAY_AFTERNOON'].includes(leaveType)) {
      throw AppError.badRequest('Invalid leaveType');
    }
    if ((leaveType === 'HALF_DAY_MORNING' || leaveType === 'HALF_DAY_AFTERNOON') && fromDate !== toDate) {
      throw AppError.badRequest('Half-Day Leave is allowed for a single date only');
    }
    if (!reason) throw AppError.badRequest('Leave reason is required');

    const startDate = new Date(`${fromDate}T00:00:00.000Z`);
    const endDate = new Date(`${toDate}T23:59:59.999Z`);
    const overlap = await prisma.leaveRequest.findFirst({
      where: {
        employeeId: emp.id,
        status: { in: ['PENDING', 'APPROVED', 'AMENDMENT_PENDING', 'CANCELLATION_REQUESTED'] },
        startDate: { lte: endDate },
        endDate: { gte: startDate },
      },
    });
    if (overlap) {
      throw AppError.conflict('Overlapping leave request already exists', 'LEAVE_OVERLAP');
    }

    const created = await prisma.leaveRequest.create({
      data: {
        employeeId: emp.id,
        leaveType,
        startDate,
        endDate,
        status: 'PENDING',
        reason,
      },
    });
    res.status(201).json({ success: true, data: created });
  } catch (error) {
    next(error);
  }
});

// 4. LEAVE WORKFLOW
// =========================================================================

// GET /api/v1/hr/leaves (list leave requests; optional ?status=PENDING)
router.get(['/leaves', '/leave'], requirePermission('hr.employees.manage'), async (req, res, next) => {
  try {
    const where: any = {};
    if (req.query.status) where.status = String(req.query.status);
    if (req.query.employeeId) where.employeeId = String(req.query.employeeId);

    const leaves = await req.prismaTenant.leaveRequest.findMany({
      where,
      include: { employee: { include: { user: true } } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });

    res.json({ success: true, data: leaves });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/hr/leaves or /api/v1/hr/leave (with date & overlap validation)
router.post(['/leaves', '/leave'], requirePermission('hr.employees.manage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const body = SubmitLeaveSchema.parse(req.body);
    const start = new Date(body.startDate);
    const end = new Date(body.endDate);
    if (end.getTime() < start.getTime()) {
      throw AppError.badRequest('Leave end date cannot precede start date');
    }

    const emp = await req.prismaTenant.employee.findFirst({
      where: { id: body.employeeId, tenantId },
    });
    if (!emp) throw AppError.notFound('Employee not found');

    const overlapping = await req.prismaTenant.leaveRequest.findFirst({
      where: {
        employeeId: body.employeeId,
        status: { in: ['PENDING', 'APPROVED'] },
        startDate: { lte: end },
        endDate: { gte: start },
      },
    });
    if (overlapping) {
      throw AppError.conflict('Overlapping leave request already exists for this period', 'LEAVE_OVERLAP');
    }

    const leave = await req.prismaTenant.leaveRequest.create({
      data: {
        employeeId: body.employeeId,
        leaveType: body.leaveType,
        startDate: start,
        endDate: end,
        reason: body.reason,
        status: 'PENDING',
      },
      include: {
        employee: { include: { user: true } },
      },
    });

    res.status(201).json({ success: true, data: leave });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/hr/leaves/:id/approve or /api/v1/hr/leave/:id
router.patch(['/leaves/:id/approve', '/leaves/:id', '/leave/:id/approve', '/leave/:id'], requirePermission('hr.employees.manage'), async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const statusParam = req.body.status || (req.body.approved === false ? 'REJECTED' : 'APPROVED');

    const leave = await req.prismaTenant.leaveRequest.update({
      where: { id: req.params.id },
      data: {
        status: statusParam,
        approvedById: userId,
      },
      include: {
        employee: { include: { user: true } },
        approvedBy: { select: { firstName: true, lastName: true } },
      },
    });

    await req.prismaTenant.auditLog
      .create({
        data: {
          tenantId: req.tenantId!,
          userId,
          action: statusParam === 'APPROVED' ? 'LEAVE_REQUEST_APPROVED' : 'LEAVE_REQUEST_REJECTED',
          entity: 'LeaveRequest',
          entityId: leave.id,
          after: { status: statusParam, employeeId: leave.employeeId },
          ipAddress: req.ip,
          userAgent: req.headers['user-agent'] as string,
        },
      })
      .catch(() => {});

    res.json({
      success: true,
      message: statusParam === 'APPROVED' ? 'Leave request approved' : 'Leave request rejected',
      data: leave,
    });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 5. PAYROLL RUN & PAYSLIPS
// =========================================================================

// POST /api/v1/hr/payroll/run (Uses SalaryStructure + Attendance Overtime, Prevents Re-run of Approved/Paid)
router.post('/payroll/run', requirePermission('hr.employees.manage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const body = ProcessPayrollSchema.parse(req.body);

    const existingPeriod = await req.prismaTenant.payrollPeriod.findFirst({
      where: { tenantId, month: body.month, year: body.year },
    });
    if (existingPeriod && ['APPROVED', 'PAID'].includes(existingPeriod.status)) {
      throw AppError.conflict(
        `Payroll period ${body.month}/${body.year} is already ${existingPeriod.status} and locked`,
        'PAYROLL_LOCKED'
      );
    }

    const period = await req.prismaTenant.payrollPeriod.upsert({
      where: {
        tenantId_month_year: {
          tenantId,
          month: body.month,
          year: body.year,
        },
      },
      update: { status: 'PROCESSING' },
      create: {
        tenantId,
        month: body.month,
        year: body.year,
        status: 'PROCESSING',
      },
    });

    const employees = await req.prismaTenant.employee.findMany({
      where: { tenantId, status: 'ACTIVE' },
    });

    const periodStart = new Date(body.year, body.month - 1, 1);
    const periodEnd = new Date(body.year, body.month, 0, 23, 59, 59);

    const payslips = [];
    for (const emp of employees) {
      const salaryStruct = await req.prismaTenant.salaryStructure.findFirst({
        where: { employeeId: emp.id, status: 'ACTIVE' },
      });

      const basicPay = roundMoney(salaryStruct?.basicSalary ?? 4500);
      const allowancesObj = (salaryStruct?.allowances as Record<string, number> | null) || {};
      const deductionsObj = (salaryStruct?.deductions as Record<string, number> | null) || {};

      const baseAllowances = salaryStruct
        ? roundMoney(Object.values(allowancesObj).reduce((s, v) => s + Number(v || 0), 0))
        : 750;
      const deductions = salaryStruct
        ? roundMoney(Object.values(deductionsObj).reduce((s, v) => s + Number(v || 0), 0))
        : 350;

      const attendances = await req.prismaTenant.attendance.findMany({
        where: { employeeId: emp.id, date: { gte: periodStart, lte: periodEnd } },
        select: { overtimeHours: true },
      });
      const totalOvertimeHours = attendances.reduce((s: number, a: any) => s + (a.overtimeHours || 0), 0);
      const overtimePay = roundMoney(totalOvertimeHours * (basicPay / 160) * 1.5);

      const allowances = roundMoney(baseAllowances + overtimePay);
      const netPay = Math.max(0, roundMoney(basicPay + allowances - deductions));

      let slip = await req.prismaTenant.payslip.findFirst({
        where: { employeeId: emp.id, payrollPeriodId: period.id },
      });

      if (!slip) {
        slip = await req.prismaTenant.payslip.create({
          data: {
            employeeId: emp.id,
            payrollPeriodId: period.id,
            basicPay,
            totalAllowances: allowances,
            totalDeductions: deductions,
            netPay,
            status: 'GENERATED',
          },
        });
      } else {
        slip = await req.prismaTenant.payslip.update({
          where: { id: slip.id },
          data: { basicPay, totalAllowances: allowances, totalDeductions: deductions, netPay },
        });
      }
      payslips.push(slip);
    }

    await req.prismaTenant.payrollPeriod.update({
      where: { id: period.id },
      data: { status: 'FINALIZED' },
    });

    res.status(201).json({
      success: true,
      message: `Payroll finalized for ${body.month}/${body.year}; ${payslips.length} payslip(s) generated`,
      data: {
        period: { ...period, status: 'FINALIZED' },
        payslipCount: payslips.length,
        payslipsCount: payslips.length,
        totalDisbursement: roundMoney(payslips.reduce((s: number, p: any) => s + p.netPay, 0)),
        payslips,
      },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/hr/payroll/payslips or /payslips
router.get(['/payroll/payslips', '/payslips'], requirePermission('hr.employees.manage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { periodId, employeeId } = req.query as Record<string, string>;
    const where: any = { employee: { tenantId } };

    if (periodId) where.payrollPeriodId = periodId;
    if (employeeId) where.employeeId = employeeId;

    const payslips = await req.prismaTenant.payslip.findMany({
      where,
      include: {
        employee: { include: { user: true } },
        payrollPeriod: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    res.json({ success: true, data: payslips });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/hr/payroll/periods
router.get('/payroll/periods', requirePermission('hr.employees.manage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const periods = await req.prismaTenant.payrollPeriod.findMany({
      where: { tenantId },
      include: {
        payslips: {
          select: {
            basicPay: true,
            totalAllowances: true,
            totalDeductions: true,
            netPay: true,
          },
        },
      },
      orderBy: [{ year: 'desc' }, { month: 'desc' }],
    });

    const mapped = periods.map((p: any) => {
      const totalGross = p.payslips.reduce((s: number, slip: any) => s + slip.basicPay + slip.totalAllowances, 0);
      const totalDeductions = p.payslips.reduce((s: number, slip: any) => s + slip.totalDeductions, 0);
      const totalNet = p.payslips.reduce((s: number, slip: any) => s + slip.netPay, 0);
      return {
        id: p.id,
        month: p.month,
        year: p.year,
        status: p.status,
        createdAt: p.createdAt,
        totalGross,
        totalDeductions,
        totalNet,
      };
    });

    res.json({ success: true, data: mapped });
  } catch (error) {
    next(error);
  }
});

// =========================================================================
// 6. EMPLOYEE UPDATES, STATUS SYNC, SALARY STRUCTURE, SHIFTS & ROSTERS
// =========================================================================

// PUT /api/v1/hr/employees/:id (Update Employee Department, Designation, Manager, Employment Type)
router.put('/employees/:id', requirePermission('hr.employees.manage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { departmentId, designation, employmentType, reportingManagerId } = req.body;

    const existing = await req.prismaTenant.employee.findFirst({
      where: { id: req.params.id, tenantId },
    });
    if (!existing) throw AppError.notFound('Employee not found');

    if (departmentId) {
      await assertTenantOwnership(tenantId, { departmentId });
    }

    const updated = await req.prismaTenant.$transaction(async (tx: any) => {
      const emp = await tx.employee.update({
        where: { id: existing.id },
        data: {
          ...(departmentId !== undefined ? { departmentId: departmentId || null } : {}),
          ...(designation !== undefined ? { designation: sanitizeText(String(designation)) } : {}),
          ...(employmentType !== undefined ? { employmentType } : {}),
          ...(reportingManagerId !== undefined ? { reportingManagerId: reportingManagerId || null } : {}),
        },
        include: { user: true, department: true },
      });

      // Keep Staff record synchronized if linked
      await tx.staff.updateMany({
        where: { userId: existing.userId },
        data: {
          ...(departmentId !== undefined ? { departmentId: departmentId || null } : {}),
          ...(designation !== undefined ? { designation: sanitizeText(String(designation)) } : {}),
        },
      });

      return emp;
    });

    res.json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/hr/employees/:id/status (Deactivate / Separate / Rejoin — Syncs User.isActive)
router.patch('/employees/:id/status', requirePermission('hr.employees.manage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const { status, reason } = req.body;

    if (!['ACTIVE', 'NOTICE_PERIOD', 'TERMINATED', 'RESIGNED'].includes(String(status))) {
      throw AppError.badRequest('Invalid employee status');
    }

    const existing = await req.prismaTenant.employee.findFirst({
      where: { id: req.params.id, tenantId },
    });
    if (!existing) throw AppError.notFound('Employee not found');

    const isDeactivating = status === 'TERMINATED' || status === 'RESIGNED';
    const updated = await req.prismaTenant.$transaction(async (tx: any) => {
      const emp = await tx.employee.update({
        where: { id: existing.id },
        data: { status },
      });

      await tx.user.update({
        where: { id: existing.userId },
        data: { isActive: !isDeactivating },
      });

      await tx.staff.updateMany({
        where: { userId: existing.userId },
        data: { isActive: !isDeactivating },
      });

      await tx.auditLog.create({
        data: {
          tenantId,
          userId,
          action: 'EMPLOYEE_STATUS_CHANGED',
          entity: 'Employee',
          entityId: existing.id,
          before: { status: existing.status },
          after: { status, reason: reason || null, userIsActive: !isDeactivating },
        },
      });

      return emp;
    });

    res.json({ success: true, message: `Employee status updated to ${status}`, data: updated });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/hr/employees/:id/salary-structure
router.get('/employees/:id/salary-structure', requirePermission('hr.employees.manage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const emp = await req.prismaTenant.employee.findFirst({
      where: { id: req.params.id, tenantId },
    });
    if (!emp) throw AppError.notFound('Employee not found');

    const structure = await req.prismaTenant.salaryStructure.findFirst({
      where: { employeeId: emp.id },
    });
    res.json({ success: true, data: structure });
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/hr/employees/:id/salary-structure
router.put('/employees/:id/salary-structure', requirePermission('hr.employees.manage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { basicSalary, allowances, deductions, effectiveFrom } = req.body;
    const emp = await req.prismaTenant.employee.findFirst({
      where: { id: req.params.id, tenantId },
    });
    if (!emp) throw AppError.notFound('Employee not found');

    const safeBasic = roundMoney(Number(basicSalary || 0));
    if (safeBasic <= 0) throw AppError.badRequest('Basic salary must be greater than 0');

    const structure = await req.prismaTenant.salaryStructure.upsert({
      where: { employeeId: emp.id },
      update: {
        basicSalary: safeBasic,
        allowances: allowances || {},
        deductions: deductions || {},
        effectiveFrom: effectiveFrom ? new Date(effectiveFrom) : new Date(),
        status: 'ACTIVE',
      },
      create: {
        employeeId: emp.id,
        basicSalary: safeBasic,
        allowances: allowances || {},
        deductions: deductions || {},
        effectiveFrom: effectiveFrom ? new Date(effectiveFrom) : new Date(),
        status: 'ACTIVE',
      },
    });

    res.json({ success: true, data: structure });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/hr/payroll/periods/:id/approve (Lock Approved Payroll Against Silent Edits)
router.post('/payroll/periods/:id/approve', requirePermission('hr.employees.manage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;

    const period = await req.prismaTenant.payrollPeriod.findFirst({
      where: { id: req.params.id, tenantId },
    });
    if (!period) throw AppError.notFound('Payroll period not found');
    if (period.status === 'PAID') {
      throw AppError.badRequest('Payroll period is already PAID');
    }

    const updated = await req.prismaTenant.$transaction(async (tx: any) => {
      const p = await tx.payrollPeriod.update({
        where: { id: period.id },
        data: { status: 'APPROVED' },
      });
      await tx.payslip.updateMany({
        where: { payrollPeriodId: period.id },
        data: { status: 'APPROVED' },
      });
      await tx.auditLog.create({
        data: {
          tenantId,
          userId,
          action: 'PAYROLL_APPROVED',
          entity: 'PayrollPeriod',
          entityId: period.id,
          after: { month: period.month, year: period.year, status: 'APPROVED' },
        },
      });
      return p;
    });

    res.json({ success: true, message: 'Payroll period approved and locked', data: updated });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/hr/payroll/periods/:id/pay (Disburse Approved Payroll + Optional Accounting Journal)
router.post('/payroll/periods/:id/pay', requirePermission('hr.employees.manage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const { paymentRef } = req.body;

    const period = await req.prismaTenant.payrollPeriod.findFirst({
      where: { id: req.params.id, tenantId },
      include: { payslips: true },
    });
    if (!period) throw AppError.notFound('Payroll period not found');
    if (period.status !== 'APPROVED') {
      throw AppError.badRequest('Payroll period must be APPROVED before disbursement', 'PAYROLL_NOT_APPROVED');
    }

    const totalNet = roundMoney(period.payslips.reduce((s: number, p: any) => s + (p.netPay || 0), 0));

    const updated = await req.prismaTenant.$transaction(async (tx: any) => {
      const p = await tx.payrollPeriod.update({
        where: { id: period.id },
        data: { status: 'PAID' },
      });
      await tx.payslip.updateMany({
        where: { payrollPeriodId: period.id },
        data: { status: 'PAID' },
      });

      // Post balanced GL journal if tenant has Expense & Cash/Bank accounts
      const accounts = await tx.chartOfAccount.findMany({ where: { tenantId } });
      const expAcct = accounts.find((a: any) => a.accountType === 'EXPENSE');
      const cashAcct = accounts.find((a: any) => a.accountType === 'ASSET');
      if (expAcct && cashAcct && totalNet > 0) {
        await tx.journal.create({
          data: {
            tenantId,
            journalNumber: `JRN-PAY-${period.year}${String(period.month).padStart(2, '0')}-${crypto.randomInt(1000, 10000)}`,
            date: new Date(),
            reference: paymentRef || `PAYROLL-${period.year}-${period.month}`,
            description: `Payroll disbursement for ${period.month}/${period.year}`,
            createdById: userId,
            lines: {
              create: [
                { accountId: expAcct.id, debit: totalNet, credit: 0 },
                { accountId: cashAcct.id, debit: 0, credit: totalNet },
              ],
            },
          },
        });
      }

      await tx.auditLog.create({
        data: {
          tenantId,
          userId,
          action: 'PAYROLL_PAID',
          entity: 'PayrollPeriod',
          entityId: period.id,
          after: { status: 'PAID', totalNet, paymentRef: paymentRef || null },
        },
      });

      return p;
    });

    res.json({ success: true, message: 'Payroll marked as PAID', data: { ...updated, totalDisbursed: totalNet } });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/hr/attendance/check-in (Prevent Duplicate Check-in)
router.post('/attendance/check-in', requirePermission('hr.employees.manage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { employeeId, checkInTime } = req.body;
    if (!employeeId) throw AppError.badRequest('employeeId is required');

    const emp = await req.prismaTenant.employee.findFirst({ where: { id: employeeId, tenantId } });
    if (!emp) throw AppError.notFound('Employee not found');

    const now = checkInTime ? new Date(checkInTime) : new Date();
    const day = new Date(now);
    day.setHours(0, 0, 0, 0);

    const existing = await req.prismaTenant.attendance.findFirst({
      where: { employeeId, date: day },
    });
    if (existing?.checkIn) {
      throw AppError.conflict('Employee has already checked in for this date', 'ALREADY_CHECKED_IN');
    }

    const record = await req.prismaTenant.attendance.create({
      data: {
        employeeId,
        date: day,
        checkIn: now,
        status: 'PRESENT',
      },
    });
    res.status(201).json({ success: true, data: record });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/hr/attendance/check-out (Supports Overnight Shifts, Blocks Invalid Check-out)
router.post('/attendance/check-out', requirePermission('hr.employees.manage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { employeeId, checkOutTime } = req.body;
    if (!employeeId) throw AppError.badRequest('employeeId is required');

    const emp = await req.prismaTenant.employee.findFirst({ where: { id: employeeId, tenantId } });
    if (!emp) throw AppError.notFound('Employee not found');

    const now = checkOutTime ? new Date(checkOutTime) : new Date();
    const today = new Date(now);
    today.setHours(0, 0, 0, 0);
    const yesterday = new Date(today.getTime() - 86400000);

    const openRecord = await req.prismaTenant.attendance.findFirst({
      where: {
        employeeId,
        date: { in: [today, yesterday] },
        checkIn: { not: null },
        checkOut: null,
      },
      orderBy: { date: 'desc' },
    });

    if (!openRecord || !openRecord.checkIn) {
      throw AppError.badRequest('No open check-in found for employee', 'NO_OPEN_CHECK_IN');
    }

    const hours = (now.getTime() - new Date(openRecord.checkIn).getTime()) / 3600000;
    const overtimeHours = hours > 8 ? roundMoney(hours - 8) : 0;

    const updated = await req.prismaTenant.attendance.update({
      where: { id: openRecord.id },
      data: { checkOut: now, overtimeHours },
    });
    res.json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/hr/attendance/:id/correct (Manual Attendance Correction with Audit Log)
router.patch('/attendance/:id/correct', requirePermission('hr.roster.manage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const { checkIn, checkOut, status, overtimeHours, reason } = req.body;
    if (!reason || String(reason).trim().length < 3) {
      throw AppError.badRequest('Correction reason is required');
    }

    const existing = await req.prismaTenant.attendance.findFirst({
      where: { id: req.params.id, employee: { tenantId } },
    });
    if (!existing) throw AppError.notFound('Attendance record not found');

    const updated = await req.prismaTenant.$transaction(async (tx: any) => {
      const rec = await tx.attendance.update({
        where: { id: existing.id },
        data: {
          ...(checkIn ? { checkIn: new Date(checkIn) } : {}),
          ...(checkOut ? { checkOut: new Date(checkOut) } : {}),
          ...(status ? { status } : {}),
          ...(overtimeHours !== undefined ? { overtimeHours: Number(overtimeHours) } : {}),
        },
      });

      await tx.auditLog.create({
        data: {
          tenantId,
          userId,
          action: 'ATTENDANCE_CORRECTED',
          entity: 'Attendance',
          entityId: existing.id,
          before: existing,
          after: { ...rec, reason },
        },
      });

      return rec;
    });

    res.json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/hr/leaves/:id/cancel
router.post(['/leaves/:id/cancel', '/leave/:id/cancel'], requirePermission('hr.employees.manage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;

    const existing = await req.prismaTenant.leaveRequest.findFirst({
      where: { id: req.params.id, employee: { tenantId } },
    });
    if (!existing) throw AppError.notFound('Leave request not found');
    if (existing.status === 'CANCELLED' || existing.status === 'REJECTED') {
      throw AppError.badRequest(`Leave is already ${existing.status}`);
    }

    const updated = await req.prismaTenant.$transaction(async (tx: any) => {
      const rec = await tx.leaveRequest.update({
        where: { id: existing.id },
        data: { status: 'CANCELLED' },
      });
      await tx.auditLog.create({
        data: {
          tenantId,
          userId,
          action: 'LEAVE_CANCELLED',
          entity: 'LeaveRequest',
          entityId: existing.id,
          before: { status: existing.status },
          after: { status: 'CANCELLED' },
        },
      });
      return rec;
    });

    res.json({ success: true, message: 'Leave request cancelled', data: updated });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/hr/leaves/balances (Leave Balance Summary)
router.get('/leaves/balances', requirePermission('hr.employees.manage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { employeeId } = req.query;
    const leaves = await req.prismaTenant.leaveRequest.findMany({
      where: {
        employee: { tenantId },
        status: 'APPROVED',
        ...(employeeId ? { employeeId: String(employeeId) } : {}),
      },
    });

    const usedByType: Record<string, number> = { CASUAL: 0, SICK: 0, EARNED: 0, MATERNITY: 0, COMPENSATORY: 0 };
    for (const l of leaves) {
      const days = Math.max(1, Math.ceil((new Date(l.endDate).getTime() - new Date(l.startDate).getTime()) / 86400000) + 1);
      usedByType[l.leaveType] = (usedByType[l.leaveType] || 0) + days;
    }

    res.json({
      success: true,
      data: {
        entitlements: { CASUAL: 12, SICK: 10, EARNED: 15, MATERNITY: 180, COMPENSATORY: 5 },
        used: usedByType,
      },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/hr/shifts & POST /api/v1/hr/shifts (Shift Master with Overnight Support)
router.get('/shifts', requirePermission('hr.employees.manage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const settings = await req.prismaTenant.systemSetting.findMany({
      where: { tenantId, key: { startsWith: 'hr_shift_' } },
      orderBy: { updatedAt: 'desc' },
    });
    const shifts = settings.map((s: any) => JSON.parse(s.value));
    res.json({ success: true, data: shifts });
  } catch (error) {
    next(error);
  }
});

router.post('/shifts', requirePermission('hr.roster.manage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const { code, name, startTime, endTime, breakMinutes = 30, isOvernight = false, departmentId } = req.body;
    if (!code || !name || !startTime || !endTime) {
      throw AppError.badRequest('code, name, startTime, and endTime are required');
    }

    const shiftCode = String(code).toUpperCase();
    const shift = {
      code: shiftCode,
      name,
      startTime,
      endTime,
      breakMinutes: Number(breakMinutes),
      isOvernight: Boolean(isOvernight),
      departmentId: departmentId || null,
    };

    const key = `hr_shift_${shiftCode}`;
    const existing = await req.prismaTenant.systemSetting.findFirst({ where: { tenantId, key } });
    if (existing) {
      await req.prismaTenant.systemSetting.update({ where: { id: existing.id }, data: { value: JSON.stringify(shift) } });
    } else {
      await req.prismaTenant.systemSetting.create({ data: { tenantId, key, value: JSON.stringify(shift) } });
    }

    res.status(201).json({ success: true, data: shift });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/hr/rosters & POST /api/v1/hr/rosters (Conflict-Checked Duty Roster)
router.get('/rosters', requirePermission('hr.employees.manage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const settings = await req.prismaTenant.systemSetting.findMany({
      where: { tenantId, key: { startsWith: 'hr_roster_' } },
      orderBy: { updatedAt: 'desc' },
    });
    const rosters = settings.map((s: any) => JSON.parse(s.value));
    res.json({ success: true, data: rosters });
  } catch (error) {
    next(error);
  }
});

router.post('/rosters', requirePermission('hr.roster.manage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const { employeeId, shiftCode, rosterDate, departmentId, notes } = req.body;
    if (!employeeId || !shiftCode || !rosterDate) {
      throw AppError.badRequest('employeeId, shiftCode, and rosterDate are required');
    }

    const emp = await req.prismaTenant.employee.findFirst({ where: { id: employeeId, tenantId } });
    if (!emp) throw AppError.notFound('Employee not found');
    if (emp.status !== 'ACTIVE') {
      throw AppError.badRequest('Cannot schedule inactive employee', 'EMPLOYEE_INACTIVE');
    }

    const dateKey = new Date(rosterDate).toISOString().slice(0, 10);
    const existingRosters = await req.prismaTenant.systemSetting.findMany({
      where: { tenantId, key: { startsWith: 'hr_roster_' } },
    });
    const conflict = existingRosters
      .map((s: any) => JSON.parse(s.value))
      .find((r: any) => r.employeeId === employeeId && r.rosterDate === dateKey && r.status !== 'CANCELLED');

    if (conflict) {
      throw AppError.conflict(`Employee already has shift ${conflict.shiftCode} on ${dateKey}`, 'SHIFT_CONFLICT');
    }

    const id = `RST-${Date.now()}-${crypto.randomInt(100, 1000)}`;
    const roster = {
      id,
      employeeId,
      shiftCode: String(shiftCode).toUpperCase(),
      rosterDate: dateKey,
      departmentId: departmentId || emp.departmentId || null,
      status: 'SCHEDULED',
      notes: notes || null,
      createdById: userId,
      createdAt: new Date().toISOString(),
    };

    await req.prismaTenant.systemSetting.create({
      data: { tenantId, key: `hr_roster_${id}`, value: JSON.stringify(roster) },
    });

    res.status(201).json({ success: true, data: roster });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/hr/advances-reimbursements & POST & PATCH approve
router.get('/advances-reimbursements', requirePermission('hr.employees.manage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const settings = await req.prismaTenant.systemSetting.findMany({
      where: { tenantId, key: { startsWith: 'hr_fin_' } },
      orderBy: { updatedAt: 'desc' },
    });
    res.json({ success: true, data: settings.map((s: any) => JSON.parse(s.value)) });
  } catch (error) {
    next(error);
  }
});

router.post('/advances-reimbursements', requirePermission('hr.employees.manage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const { employeeId, type = 'ADVANCE', amount, category, reason } = req.body;
    if (!employeeId || !amount || Number(amount) <= 0) {
      throw AppError.badRequest('Valid employeeId and positive amount are required');
    }

    const emp = await req.prismaTenant.employee.findFirst({ where: { id: employeeId, tenantId } });
    if (!emp) throw AppError.notFound('Employee not found');

    const id = `HRFIN-${Date.now()}-${crypto.randomInt(100, 1000)}`;
    const record = {
      id,
      employeeId,
      type,
      amount: roundMoney(Number(amount)),
      category: category || 'GENERAL',
      reason: reason || null,
      status: 'PENDING',
      createdById: userId,
      createdAt: new Date().toISOString(),
    };

    await req.prismaTenant.systemSetting.create({
      data: { tenantId, key: `hr_fin_${id}`, value: JSON.stringify(record) },
    });
    res.status(201).json({ success: true, data: record });
  } catch (error) {
    next(error);
  }
});

router.patch('/advances-reimbursements/:id/approve', requirePermission('hr.employees.manage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const userId = req.user!.userId;
    const { status = 'APPROVED' } = req.body;
    const key = `hr_fin_${req.params.id}`;

    const setting = await req.prismaTenant.systemSetting.findFirst({ where: { tenantId, key } });
    if (!setting) throw AppError.notFound('HR financial request not found');

    const existing = JSON.parse(setting.value);
    const updated = { ...existing, status, approvedById: userId, approvedAt: new Date().toISOString() };
    await req.prismaTenant.systemSetting.update({ where: { id: setting.id }, data: { value: JSON.stringify(updated) } });
    res.json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/hr/dashboard (Persisted HR & Workforce Analytics Summary)
router.get('/dashboard', requirePermission('hr.employees.manage'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const in90Days = new Date(Date.now() + 90 * 86400000);

    const [employees, pendingLeaves, todayAttendance, expiringCredentials, payrollPeriods] = await Promise.all([
      req.prismaTenant.employee.findMany({
        where: { tenantId },
        include: { department: { select: { name: true } } },
      }),
      req.prismaTenant.leaveRequest.count({
        where: { employee: { tenantId }, status: 'PENDING' },
      }),
      req.prismaTenant.attendance.count({
        where: { employee: { tenantId }, date: today },
      }),
      req.prismaTenant.employeeCredential.count({
        where: { employee: { tenantId }, expiryDate: { lte: in90Days } },
      }),
      req.prismaTenant.payrollPeriod.count({ where: { tenantId } }),
    ]);

    const activeEmployees = employees.filter((e: any) => e.status === 'ACTIVE').length;
    const byDepartment: Record<string, number> = {};
    for (const e of employees) {
      const dept = e.department?.name || 'Unassigned';
      byDepartment[dept] = (byDepartment[dept] || 0) + 1;
    }

    res.json({
      success: true,
      data: {
        totalEmployees: employees.length,
        activeEmployees,
        inactiveEmployees: employees.length - activeEmployees,
        pendingLeavesCount: pendingLeaves,
        todayAttendanceCount: todayAttendance,
        expiringCredentialsCount: expiringCredentials,
        payrollPeriodsCount: payrollPeriods,
        byDepartment,
      },
    });
  } catch (error) {
    next(error);
  }
});

export default router;
