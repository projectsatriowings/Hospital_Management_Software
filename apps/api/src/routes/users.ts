import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma } from '@enterprise-hms/database';
import { authenticateToken, invalidateAuthCaches, requireAnyPermission, requirePermission } from '../middleware/auth';
import { invalidateTenantCache } from '../utils/tenantCache';
import { authService } from '../services/authService';
import { removeMfa } from '../services/mfaService';
import { isPlatformTenant } from '../utils/platformTenant';
import { AppError } from '../utils/errors';
import { DOCTOR_ROLE_NAME, ensureDoctorProfile, deactivateDoctorProfile } from '../utils/doctorProfile';
import { DOCTOR_AREAS, DOCTOR_TYPES, DOCTOR_TYPE_DEFAULT_AREAS } from '../utils/doctorAccess';
import { enforceLicenseQuota } from '../utils/licenseQuota';
import { mayHoldSeveralRoles } from '../utils/clinicRoles';
import { buildPaginationMeta, parsePagination } from '../utils/pagination';

const router = Router();

router.use(authenticateToken);

const USER_ADMIN_PERMISSIONS = ['roles.assign', 'roles.create', 'roles.update', 'staff.create', 'staff.update'];
const PROTECTED_PLATFORM_ROLES = new Set(['Platform Super Admin', 'System Administrator', 'Super Admin']);

const CreateUserSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  firstName: z.string().min(1).max(100),
  lastName: z.string().min(1).max(100),
  roleIds: z.array(z.string().uuid()).optional(),
  branchId: z.string().uuid().optional(),
  departmentId: z.string().uuid().optional(),
  designation: z.string().optional(),
  // Used when the Doctor role is assigned
  specialization: z.string().trim().max(120).optional(),
  licenseNumber: z.string().trim().max(60).optional(),
  consultationFee: z.number().min(0).max(1000000).nullable().optional(),
  doctorType: z.enum(DOCTOR_TYPES).optional(),
  // Left out: the usual areas of the chosen type
  accessAreas: z.array(z.enum(DOCTOR_AREAS)).optional(),
});

const UpdateUserSchema = z.object({
  firstName: z.string().min(1).max(100).optional(),
  lastName: z.string().min(1).max(100).optional(),
  isActive: z.boolean().optional(),
  roleIds: z.array(z.string().uuid()).optional(),
  // Doctor details: only for a user whose role is Doctor
  departmentId: z.string().uuid().optional(),
  specialization: z.string().trim().max(120).optional(),
  licenseNumber: z.string().trim().max(60).optional(),
  consultationFee: z.number().min(0).max(1000000).nullable().optional(),
  doctorType: z.enum(DOCTOR_TYPES).optional(),
  accessAreas: z.array(z.enum(DOCTOR_AREAS)).optional(),
});

const DOCTOR_DETAIL_FIELDS = ['departmentId', 'specialization', 'licenseNumber', 'consultationFee', 'doctorType', 'accessAreas'] as const;

const DOCTOR_DETAIL_SELECT = {
  branchId: true,
  departmentId: true,
  specialization: true,
  licenseNumber: true,
  consultationFee: true,
  doctorType: true,
  accessAreas: true,
};

function mapUser(u: any) {
  return {
    id: u.id,
    firstName: u.firstName,
    lastName: u.lastName,
    email: u.email,
    mobile: u.mobile,
    isActive: u.isActive,
    lastLoginAt: u.lastLoginAt,
    mfaEnabled: Boolean(u.mfa?.enabledAt),
    branchId: u.staffRecord?.branchId,
    branchName: u.staffRecord?.branch?.name,
    roles: u.roles ? u.roles.map((r: any) => r.role?.name || 'STAFF') : [],
    roleIds: u.roles ? u.roles.map((r: any) => r.roleId) : [],
    doctor:
      u.doctorRecord && u.roles?.some((r: any) => r.role?.name === DOCTOR_ROLE_NAME)
        ? {
            branchId: u.doctorRecord.branchId,
            departmentId: u.doctorRecord.departmentId,
            specialization: u.doctorRecord.specialization,
            licenseNumber: u.doctorRecord.licenseNumber,
            consultationFee: u.doctorRecord.consultationFee,
            doctorType: u.doctorRecord.doctorType,
            accessAreas: u.doctorRecord.accessAreas,
          }
        : null,
  };
}

router.get('/', requireAnyPermission(USER_ADMIN_PERMISSIONS), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const branchId = (req.query.branchId as string | undefined)?.trim();
    const departmentId = (req.query.departmentId as string | undefined)?.trim();
    const search = (req.query.search as string | undefined)?.trim();
    const sortBy = (req.query.sortBy as string | undefined)?.trim();
    const sortOrder = (req.query.sortOrder as string | undefined)?.toLowerCase() === 'asc' ? 'asc' : 'desc';
    const { page, limit, skip } = parsePagination(req.query, 20, 50);
    const andClauses: any[] = [];
    if (branchId && branchId !== 'all') {
      andClauses.push({
        OR: [{ staffRecord: { branchId } }, { doctorRecord: { branchId } }],
      });
    }
    if (departmentId && departmentId !== 'all') {
      andClauses.push({
        OR: [{ staffRecord: { departmentId } }, { doctorRecord: { departmentId } }],
      });
    }
    if (req.hospitalId) {
      andClauses.push({
        OR: [
          { staffRecord: { branch: { hospitalId: req.hospitalId } } },
          { doctorRecord: { branch: { hospitalId: req.hospitalId } } },
          { AND: [{ staffRecord: null }, { doctorRecord: null }] },
        ],
      });
    }
    if (search) {
      andClauses.push({
        OR: [
          { firstName: { contains: search, mode: 'insensitive' } },
          { lastName: { contains: search, mode: 'insensitive' } },
          { email: { contains: search, mode: 'insensitive' } },
        ],
      });
    }
    const where: any = andClauses.length > 0 ? { AND: andClauses } : {};
    const orderBy =
      sortBy === 'name'
        ? [{ firstName: sortOrder }, { lastName: sortOrder }]
        : sortBy === 'email'
        ? { email: sortOrder }
        : sortBy === 'lastLoginAt'
        ? { lastLoginAt: sortOrder }
        : { createdAt: sortOrder };

    const [users, total] = await Promise.all([
      req.prismaTenant.user.findMany({
        where,
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          isActive: true,
          lastLoginAt: true,
          mfa: { select: { enabledAt: true } },
          roles: {
            select: {
              roleId: true,
              role: { select: { name: true } },
            },
          },
          staffRecord: {
            select: {
              branchId: true,
              branch: { select: { id: true, name: true, hospitalId: true } },
            },
          },
          doctorRecord: {
            select: {
              ...DOCTOR_DETAIL_SELECT,
              branch: { select: { hospitalId: true } },
            },
          },
        },
        orderBy,
        skip,
        take: limit,
      }),
      req.prismaTenant.user.count({ where }),
    ]);

    res.json({
      success: true,
      data: users.map(mapUser),
      pagination: buildPaginationMeta(page, limit, total),
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/users — Create user in current tenant
router.post('/', requirePermission('staff.create'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = CreateUserSchema.parse(req.body);
    const emailLower = body.email.trim().toLowerCase();

    const existing = await prisma.user.findUnique({ where: { email: emailLower } });
    if (existing) {
      throw AppError.conflict('A user with this email already exists');
    }

    const isPlat = await isPlatformTenant(req.tenantId!);
    if (!isPlat) {
      const activeUsersCount = await prisma.user.count({
        where: { tenantId: req.tenantId!, isActive: true },
      });
      await enforceLicenseQuota(req.tenantId!, 'users', activeUsersCount);
    }
    let isDoctor = false;
    if (body.roleIds?.length) {
      if (new Set(body.roleIds).size > 1 && !(await mayHoldSeveralRoles(req.tenantId!))) {
        throw AppError.badRequest('A user can only be assigned a single role');
      }
      const roles = await req.prismaTenant.role.findMany({
        where: { id: { in: body.roleIds } },
        select: { id: true, name: true },
      });
      if (roles.length !== new Set(body.roleIds).size) {
        throw AppError.badRequest('One or more roleIds are invalid');
      }
      if (!isPlat && roles.some((r: any) => PROTECTED_PLATFORM_ROLES.has(r.name))) {
        throw AppError.forbidden('Platform-level roles cannot be assigned in a hospital tenant');
      }
      isDoctor = roles.some((r: any) => r.name === DOCTOR_ROLE_NAME);
    }

    // Clinical staff must belong to a branch so their work stays inside this hospital
    if (!body.branchId && req.branchId && (isDoctor || req.hospitalId)) {
      body.branchId = req.branchId;
    }

    if (body.departmentId) {
      const dept = await req.prismaTenant.department.findFirst({ where: { id: body.departmentId } });
      if (!dept) throw AppError.badRequest('Department not found');
    }

    if (body.branchId) {
      const branch = await req.prismaTenant.branch.findFirst({
        where: {
          id: body.branchId,
          ...(req.hospitalId ? { hospitalId: req.hospitalId } : {}),
          hospital: { tenantId: req.tenantId! },
        },
      });
      if (!branch) {
        throw AppError.forbidden('Invalid branchId for this hospital');
      }
    }

    if (!isDoctor && (body.doctorType || body.accessAreas)) {
      throw AppError.badRequest('Doctor type and access apply only to the Doctor role', 'NOT_A_DOCTOR');
    }
    if (body.accessAreas && !body.doctorType) {
      throw AppError.badRequest('Choose a doctor type before choosing their access', 'DOCTOR_TYPE_REQUIRED');
    }

    if (isDoctor && !body.departmentId) {
      throw AppError.badRequest('Department is required when creating a doctor', 'DEPARTMENT_REQUIRED');
    }

    const passwordHash = await authService.hashPassword(body.password);
    const created = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          tenantId: req.tenantId!,
          email: emailLower,
          passwordHash,
          firstName: body.firstName.trim(),
          lastName: body.lastName.trim(),
          isActive: true,
        },
      });

      if (body.roleIds?.length) {
        await tx.userRole.createMany({
          data: [...new Set(body.roleIds)].map((roleId) => ({ userId: user.id, roleId })),
        });
      }

      if (body.branchId) {
        await tx.staff.create({
          data: {
            userId: user.id,
            branchId: body.branchId,
            departmentId: body.departmentId || null,
            designation: body.designation || (isDoctor ? 'Doctor' : null),
            isActive: true,
          },
        });
      }

      if (isDoctor) {
        await ensureDoctorProfile(
          tx,
          user.id,
          {
            branchId: body.branchId,
            departmentId: body.departmentId,
            specialization: body.specialization,
            licenseNumber: body.licenseNumber,
            consultationFee: body.consultationFee,
            doctorType: body.doctorType,
            accessAreas: body.doctorType
              ? body.accessAreas ?? DOCTOR_TYPE_DEFAULT_AREAS[body.doctorType]
              : undefined,
          },
          req.branchId
        );
      }

      return tx.user.findUnique({
        where: { id: user.id },
        include: {
          roles: { include: { role: true } },
          staffRecord: { include: { branch: { select: { id: true, name: true } } } },
          doctorRecord: { select: DOCTOR_DETAIL_SELECT },
        },
      });
    });

    if (req.tenantId && (body.departmentId || isDoctor || body.roleIds?.length)) {
      await invalidateTenantCache(req.tenantId, body.roleIds?.length ? 'roles' : 'masters:departments');
      if (body.roleIds?.length && (body.departmentId || isDoctor)) {
        await invalidateTenantCache(req.tenantId, 'masters:departments');
      }
    }

    await prisma.auditLog
      .create({
        data: {
          tenantId: req.tenantId!,
          userId: req.user?.userId,
          action: 'USER_CREATED',
          entity: 'User',
          entityId: created!.id,
          after: {
            email: emailLower,
            roleIds: body.roleIds || [],
            branchId: body.branchId,
            ...(isDoctor ? { doctor: created!.doctorRecord } : {}),
          },
          ipAddress: req.ip,
          userAgent: req.headers['user-agent'] as string,
        },
      })
      .catch(() => {});

    res.status(201).json({ success: true, data: mapUser(created) });
  } catch (err) {
    next(err);
  }
});

// PUT /api/v1/users/:id — Update user profile, status, or roles
router.put('/:id', requirePermission('staff.update'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = UpdateUserSchema.parse(req.body);
    const targetUser = await req.prismaTenant.user.findUnique({
      where: { id: req.params.id },
      include: {
        roles: { include: { role: true } },
        staffRecord: { include: { branch: { select: { hospitalId: true } } } },
        doctorRecord: { include: { branch: { select: { hospitalId: true } } } },
      },
    });
    if (!targetUser) {
      throw AppError.notFound('User not found');
    }

    const targetHospitalId =
      targetUser.staffRecord?.branch?.hospitalId || targetUser.doctorRecord?.branch?.hospitalId;
    if (req.hospitalId && targetHospitalId && targetHospitalId !== req.hospitalId) {
      throw AppError.notFound('User not found');
    }

    const isPlat = await isPlatformTenant(req.tenantId!);
    if (!isPlat) {
      const activeUsersCount = await prisma.user.count({
        where: { tenantId: req.tenantId!, isActive: true },
      });
      await enforceLicenseQuota(req.tenantId!, 'users', activeUsersCount);
    }
    if (!isPlat && targetUser.roles?.some((ur: any) => PROTECTED_PLATFORM_ROLES.has(ur.role?.name))) {
      throw AppError.forbidden('Cannot modify platform administrator accounts');
    }

    if (body.isActive === false && req.params.id === req.user?.userId) {
      throw AppError.badRequest('You cannot deactivate your own active account');
    }

    let nextHasHospitalAdmin = targetUser.roles?.some((ur: any) => ur.role?.name === 'Hospital Admin');
    const wasDoctor = targetUser.roles?.some((ur: any) => ur.role?.name === DOCTOR_ROLE_NAME);
    let nextIsDoctor = wasDoctor;
    if (body.roleIds) {
      if (new Set(body.roleIds).size > 1 && !(await mayHoldSeveralRoles(req.tenantId!))) {
        throw AppError.badRequest('A user can only be assigned a single role');
      }
      const roles = await req.prismaTenant.role.findMany({
        where: { id: { in: body.roleIds } },
        select: { id: true, name: true },
      });
      if (roles.length !== new Set(body.roleIds).size) {
        throw AppError.badRequest('One or more roleIds are invalid');
      }
      if (!isPlat && roles.some((r: any) => PROTECTED_PLATFORM_ROLES.has(r.name))) {
        throw AppError.forbidden('Platform-level roles cannot be assigned in a hospital tenant');
      }
      nextHasHospitalAdmin = roles.some((r: any) => r.name === 'Hospital Admin');
      nextIsDoctor = roles.some((r: any) => r.name === DOCTOR_ROLE_NAME);
    }

    const changesDoctorDetails = DOCTOR_DETAIL_FIELDS.some((field) => body[field] !== undefined);
    if (changesDoctorDetails && !nextIsDoctor) {
      throw AppError.badRequest('Doctor type and access apply only to the Doctor role', 'NOT_A_DOCTOR');
    }
    if (body.accessAreas && !body.doctorType && !targetUser.doctorRecord?.doctorType) {
      throw AppError.badRequest('Choose a doctor type before choosing their access', 'DOCTOR_TYPE_REQUIRED');
    }

    const currentlyHasHospitalAdmin = targetUser.roles?.some(
      (ur: any) => ur.role?.name === 'Hospital Admin'
    );
    const removingLastAdmin =
      currentlyHasHospitalAdmin && (body.isActive === false || !nextHasHospitalAdmin);

    const updated = await prisma.$transaction(async (tx) => {
      if (removingLastAdmin) {
        const otherActiveAdmins = await tx.userRole.count({
          where: {
            userId: { not: req.params.id },
            role: { tenantId: req.tenantId!, name: 'Hospital Admin' },
            user: { isActive: true },
          },
        });
        if (otherActiveAdmins === 0) {
          throw AppError.conflict('Cannot deactivate or remove the last active Hospital Admin');
        }
      }

      await tx.user.update({
        where: { id: req.params.id },
        data: {
          ...(body.firstName !== undefined ? { firstName: body.firstName.trim() } : {}),
          ...(body.lastName !== undefined ? { lastName: body.lastName.trim() } : {}),
          ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
        },
      });

      if (body.roleIds !== undefined) {
        await tx.userRole.deleteMany({ where: { userId: req.params.id } });
        if (body.roleIds.length > 0) {
          await tx.userRole.createMany({
            data: [...new Set(body.roleIds)].map((roleId) => ({ userId: req.params.id, roleId })),
          });
        }
        if (nextIsDoctor) {
          await ensureDoctorProfile(tx, req.params.id, {}, req.branchId);
        } else if (wasDoctor) {
          await deactivateDoctorProfile(tx, req.params.id);
        }
      }

      if (changesDoctorDetails) {
        const doctor = await ensureDoctorProfile(tx, req.params.id, {}, req.branchId);
        if (body.departmentId) {
          const dept = await tx.department.findFirst({
            where: { id: body.departmentId, branchId: doctor.branchId },
            select: { id: true },
          });
          if (!dept) throw AppError.badRequest("Department not found in this doctor's branch");
          await tx.staff.updateMany({
            where: { userId: req.params.id },
            data: { departmentId: body.departmentId },
          });
        }
        const accessAreas =
          body.accessAreas ?? (body.doctorType ? DOCTOR_TYPE_DEFAULT_AREAS[body.doctorType] : undefined);
        await tx.doctor.update({
          where: { id: doctor.id },
          data: {
            ...(body.departmentId ? { departmentId: body.departmentId } : {}),
            ...(body.specialization !== undefined ? { specialization: body.specialization || null } : {}),
            ...(body.licenseNumber !== undefined ? { licenseNumber: body.licenseNumber || null } : {}),
            ...(body.consultationFee !== undefined ? { consultationFee: body.consultationFee } : {}),
            ...(body.doctorType ? { doctorType: body.doctorType } : {}),
            ...(accessAreas ? { accessAreas } : {}),
          },
        });
      }

      if (body.isActive === false || body.roleIds !== undefined) {
        await tx.session.deleteMany({ where: { userId: req.params.id } });
      }

      return tx.user.findUnique({
        where: { id: req.params.id },
        include: {
          roles: { include: { role: true } },
          staffRecord: { include: { branch: { select: { id: true, name: true } } } },
          doctorRecord: { select: DOCTOR_DETAIL_SELECT },
        },
      });
    });

    if (body.isActive === false || body.roleIds !== undefined) {
      await authService.revokeUserTokensPersistent(req.params.id);
      if (body.roleIds !== undefined && req.tenantId) {
        await invalidateTenantCache(req.tenantId, 'roles');
      }
    }
    if (changesDoctorDetails) {
      // The doctor stays signed in; the API applies the new access from their next request
      invalidateAuthCaches({ userId: req.params.id });
      await invalidateTenantCache(req.tenantId!, 'masters:departments');
    }

    await prisma.auditLog
      .create({
        data: {
          tenantId: req.tenantId!,
          userId: req.user?.userId,
          action: body.isActive === false ? 'USER_DEACTIVATED' : 'USER_UPDATED',
          entity: 'User',
          entityId: req.params.id,
          ...(changesDoctorDetails && targetUser.doctorRecord
            ? {
                before: {
                  doctor: Object.fromEntries(DOCTOR_DETAIL_FIELDS.map((f) => [f, targetUser.doctorRecord[f]])),
                },
              }
            : {}),
          after: {
            isActive: body.isActive,
            roleIds: body.roleIds,
            ...(changesDoctorDetails ? { doctor: updated!.doctorRecord } : {}),
          },
          ipAddress: req.ip,
          userAgent: req.headers['user-agent'] as string,
        },
      })
      .catch(() => {});

    res.json({ success: true, data: mapUser(updated) });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/v1/users/:id/status — Activate or deactivate a user
router.patch('/:id/status', requirePermission('staff.update'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { isActive } = z.object({ isActive: z.boolean() }).parse(req.body);
    if (!isActive && req.params.id === req.user?.userId) {
      throw AppError.badRequest('You cannot deactivate your own active account');
    }

    const existing = await req.prismaTenant.user.findUnique({
      where: { id: req.params.id },
      include: {
        roles: { include: { role: true } },
        staffRecord: { include: { branch: { select: { hospitalId: true } } } },
        doctorRecord: { include: { branch: { select: { hospitalId: true } } } },
      },
    });
    if (!existing) {
      throw AppError.notFound('User not found');
    }

    const existingHospitalId =
      existing.staffRecord?.branch?.hospitalId || existing.doctorRecord?.branch?.hospitalId;
    if (req.hospitalId && existingHospitalId && existingHospitalId !== req.hospitalId) {
      throw AppError.notFound('User not found');
    }

    const isPlat = await isPlatformTenant(req.tenantId!);
    if (!isPlat) {
      const activeUsersCount = await prisma.user.count({
        where: { tenantId: req.tenantId!, isActive: true },
      });
      await enforceLicenseQuota(req.tenantId!, 'users', activeUsersCount);
    }
    if (!isPlat && existing.roles?.some((ur: any) => PROTECTED_PLATFORM_ROLES.has(ur.role?.name))) {
      throw AppError.forbidden('Cannot modify platform administrator accounts');
    }

    const updated = await prisma.$transaction(async (tx) => {
      if (!isActive && existing.roles?.some((ur: any) => ur.role?.name === 'Hospital Admin')) {
        const otherActiveAdmins = await tx.userRole.count({
          where: {
            userId: { not: req.params.id },
            role: { tenantId: req.tenantId!, name: 'Hospital Admin' },
            user: { isActive: true },
          },
        });
        if (otherActiveAdmins === 0) {
          throw AppError.conflict('Cannot deactivate the last active Hospital Admin');
        }
      }

      const u = await tx.user.update({
        where: { id: req.params.id },
        data: { isActive },
        include: {
          roles: { include: { role: true } },
          staffRecord: { include: { branch: { select: { id: true, name: true } } } },
          doctorRecord: { select: DOCTOR_DETAIL_SELECT },
        },
      });

      if (!isActive) {
        await tx.session.deleteMany({ where: { userId: req.params.id } });
      }
      return u;
    });

    if (!isActive) {
      await authService.revokeUserTokensPersistent(req.params.id);
    }
    invalidateAuthCaches({ userId: req.params.id });
    if (req.tenantId) {
      await invalidateTenantCache(req.tenantId, 'auth:me');
      await invalidateTenantCache(req.tenantId, 'masters:branches');
      await invalidateTenantCache(req.tenantId, 'masters:departments');
    }

    await prisma.auditLog
      .create({
        data: {
          tenantId: req.tenantId!,
          userId: req.user?.userId,
          action: isActive ? 'USER_ACTIVATED' : 'USER_DEACTIVATED',
          entity: 'User',
          entityId: req.params.id,
          after: { isActive },
          ipAddress: req.ip,
          userAgent: req.headers['user-agent'] as string,
        },
      })
      .catch(() => {});

    res.json({ success: true, data: mapUser(updated) });
  } catch (err) {
    next(err);
  }
});

/** The staff member a login reset is aimed at, if this admin may touch their account. */
async function findResettableUser(req: Request) {
  const existing = await req.prismaTenant.user.findUnique({
    where: { id: req.params.id },
    include: {
      roles: { include: { role: true } },
      staffRecord: { include: { branch: { select: { hospitalId: true } } } },
      doctorRecord: { include: { branch: { select: { hospitalId: true } } } },
    },
  });
  if (!existing) throw AppError.notFound('User not found');

  const existingHospitalId =
    existing.staffRecord?.branch?.hospitalId || existing.doctorRecord?.branch?.hospitalId;
  if (req.hospitalId && existingHospitalId && existingHospitalId !== req.hospitalId) {
    throw AppError.notFound('User not found');
  }
  if (
    !(await isPlatformTenant(req.tenantId!)) &&
    existing.roles?.some((ur: any) => PROTECTED_PLATFORM_ROLES.has(ur.role?.name))
  ) {
    throw AppError.forbidden('Cannot modify platform administrator accounts');
  }
  return existing;
}

// POST /api/v1/users/:id/reset-mfa
// For a staff member who lost their phone and recovery codes: the next login needs only the password.
router.post('/:id/reset-mfa', requirePermission('staff.update'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.params.id === req.user?.userId) {
      throw AppError.badRequest('Turn off your own two-step login from My Account');
    }
    const existing = await findResettableUser(req);
    if (!(await removeMfa(existing.id))) {
      throw AppError.badRequest('Two-step login is not on for this user');
    }
    authService.resetFailedAttempts(`mfa:${existing.email}`);
    await prisma.auditLog.create({
      data: {
        tenantId: req.tenantId!,
        userId: req.user?.userId,
        action: 'USER_MFA_RESET',
        entity: 'User',
        entityId: existing.id,
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'] as string,
      },
    });
    res.json({ success: true, data: { id: existing.id, email: existing.email } });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/users/:id/reset-password
// Hospital admin sets a new temporary password for a staff member who forgot theirs.
// Signs the person out everywhere, clears any lockout, and records who did it (never the password).
router.post('/:id/reset-password', requirePermission('staff.update'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { password } = z
      .object({ password: z.string().min(8, 'Password must be at least 8 characters').max(128) })
      .parse(req.body);
    if (req.params.id === req.user?.userId) {
      throw AppError.badRequest('Use your own profile to change your password, not the staff reset');
    }

    const existing = await findResettableUser(req);
    if (!(await isPlatformTenant(req.tenantId!))) {
      const activeUsersCount = await prisma.user.count({
        where: { tenantId: req.tenantId!, isActive: true },
      });
      await enforceLicenseQuota(req.tenantId!, 'users', activeUsersCount);
    }

    const passwordHash = await authService.hashPassword(password);
    await prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: existing.id }, data: { passwordHash } });
      await tx.session.deleteMany({ where: { userId: existing.id } });
    });
    await authService.revokeUserTokensPersistent(existing.id);
    invalidateAuthCaches({ userId: existing.id });
    if (req.tenantId) {
      await invalidateTenantCache(req.tenantId, 'auth:me');
    }
    authService.resetFailedAttempts(existing.email);

    await prisma.auditLog
      .create({
        data: {
          tenantId: req.tenantId!,
          userId: req.user?.userId,
          action: 'USER_PASSWORD_RESET',
          entity: 'User',
          entityId: existing.id,
          ipAddress: req.ip,
          userAgent: req.headers['user-agent'] as string,
        },
      })
      .catch(() => {});

    res.json({ success: true, data: { id: existing.id, email: existing.email } });
  } catch (err) {
    next(err);
  }
});

export default router;
