'use client';

import { formatDateIN } from '@/lib/dateFormat';
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Search,
  Plus,
  Shield,
  CheckCircle2,
  XCircle,
  X,
  Pencil,
  Trash2,
  UserPlus,
  Lock,
  Eye,
  EyeOff,
} from 'lucide-react';
import { Button, ErrorState, Badge } from '@enterprise-hms/ui';
import { userApi, rolesApi, permissionsApi, branchesApi, authApi, departmentsApi } from '@/lib/api';
import { doctorTypeLabel } from '@/lib/doctorAccess';
import DoctorAccessFields from '@/components/DoctorAccessFields';
import DoctorDetailsForm from '@/components/DoctorDetailsForm';

interface RoleDef {
  id: string;
  name: string;
  description?: string;
  isSystem?: boolean;
  userCount?: number;
  permissions?: Array<{ id: string; category: string; action: string; code: string }>;
}

interface PermissionDef {
  id: string;
  category: string;
  action: string;
  code: string;
  description?: string;
}

const KNOWN_MODULE_CATEGORIES = new Set([
  'patients', 'scheduling', 'opd', 'emergency', 'ipd', 'icu', 'ot',
  'laboratory', 'radiology', 'pharmacy', 'inventory', 'procurement',
  'billing', 'insurance', 'bloodbank', 'cssd', 'dietary', 'housekeeping',
  'ambulance', 'hr', 'finance', 'assets', 'crm', 'analytics',
  'telemedicine', 'enterprise', 'integrations', 'dialysis', 'physiotherapy',
]);

export default function UsersPage() {
  const [activeTab, setActiveTab] = useState<'users' | 'roles'>('users');
  const [users, setUsers] = useState<any[]>([]);
  const [roles, setRoles] = useState<RoleDef[]>([]);
  const [templates, setTemplates] = useState<Array<{ key: string; name: string; description: string; permissions: string[] }>>([]);
  const [permissions, setPermissions] = useState<PermissionDef[]>([]);
  const [branches, setBranches] = useState<Array<{ id: string; name: string }>>([]);
  const [enabledModules, setEnabledModules] = useState<string[] | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [branchFilter, setBranchFilter] = useState<string>('all');
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState<{ total: number; totalPages: number; page: number; limit: number }>({
    total: 0,
    totalPages: 1,
    page: 1,
    limit: 20,
  });
  const [sortBy, setSortBy] = useState<'createdAt' | 'name' | 'email' | 'lastLoginAt'>('createdAt');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');

  // Edit user roles modal
  const [editingUser, setEditingUser] = useState<any | null>(null);
  const [togglingRoleId, setTogglingRoleId] = useState<string | null>(null);
  const [roleError, setRoleError] = useState<string | null>(null);

  // Create user modal
  const [showCreateUser, setShowCreateUser] = useState(false);
  // Reset a staff member's password
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  useEffect(() => {
    try {
      setCurrentUserId(JSON.parse(localStorage.getItem('hms_user') || 'null')?.id || null);
    } catch {
      setCurrentUserId(null);
    }
  }, []);
  const [resetUser, setResetUser] = useState<any>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [resetConfirm, setResetConfirm] = useState('');
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetDone, setResetDone] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);
  const [showCreatePassword, setShowCreatePassword] = useState(false);
  const [showResetPassword, setShowResetPassword] = useState(false);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const emptyNewUser = {
    firstName: '',
    lastName: '',
    email: '',
    password: '',
    branchId: '',
    departmentId: '',
    specialization: '',
    licenseNumber: '',
    consultationFee: '',
    doctorType: '',
    accessAreas: [] as string[],
    roleIds: [] as string[],
  };
  const [newUser, setNewUser] = useState(emptyNewUser);
  const [departments, setDepartments] = useState<Array<{ id: string; name: string; branchId?: string }>>([]);
  const [createUserError, setCreateUserError] = useState<string | null>(null);
  const [creatingUser, setCreatingUser] = useState(false);

  // Create / Edit role modal
  const [roleModalOpen, setRoleModalOpen] = useState(false);
  const [editingRole, setEditingRole] = useState<RoleDef | null>(null);
  const [roleForm, setRoleForm] = useState<{
    name: string;
    description: string;
    permissionIds: string[];
  }>({ name: '', description: '', permissionIds: [] });
  const [roleModalError, setRoleModalError] = useState<string | null>(null);
  const [savingRole, setSavingRole] = useState(false);
  const [permSearch, setPermSearch] = useState('');
  const [loadingPerms, setLoadingPerms] = useState(false);

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const storedUserRaw = typeof window !== 'undefined' ? localStorage.getItem('hms_user') : null;
      const storedPerms: string[] = storedUserRaw ? JSON.parse(storedUserRaw)?.permissions || [] : [];
      const storedRoles: string[] = storedUserRaw ? JSON.parse(storedUserRaw)?.roles || [] : [];
      const isAdminRole =
        storedRoles.includes('Super Admin') ||
        storedRoles.includes('System Administrator') ||
        storedRoles.includes('Hospital Admin') ||
        storedPerms.includes('*');
      const canReadPerms =
        isAdminRole ||
        storedPerms.some((p) =>
          ['roles.read', 'roles.manage', 'roles.create', 'roles.update', 'roles.assign', 'permissions.read', 'roles.*'].includes(p)
        );

      const [usersRes, rolesRes, permsRes, branchesRes, capRes, tplRes] = await Promise.all([
        userApi.getUsers(branchFilter, { search: searchTerm.trim() || undefined, page, limit: 20, sortBy, sortOrder }),
        rolesApi.getRoles(),
        canReadPerms ? permissionsApi.getPermissions().catch(() => ({ data: [] })) : Promise.resolve({ data: [] }),
        branchesApi.getBranches().catch(() => ({ data: [] })),
        authApi.getCapabilities().catch(() => null),
        rolesApi.getTemplates().catch(() => ({ data: [] })),
      ]);
      setUsers(Array.isArray(usersRes?.data) ? usersRes.data : []);
      if (usersRes?.pagination) {
        setPagination(usersRes.pagination);
      }
      setRoles(Array.isArray(rolesRes?.data) ? rolesRes.data : []);
      setTemplates(Array.isArray(tplRes?.data) ? tplRes.data : []);
      setPermissions(Array.isArray(permsRes?.data) ? permsRes.data : []);
      setBranches(Array.isArray(branchesRes?.data) ? branchesRes.data : []);
      if (Array.isArray(capRes?.data?.enabledModules)) {
        setEnabledModules(capRes.data.enabledModules);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load access control data');
    } finally {
      setLoading(false);
    }
  }, [branchFilter, searchTerm, page, sortBy, sortOrder]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Only show permissions for foundation/non-module categories OR enabled modules
  const allowedPermissions = useMemo(() => {
    return permissions.filter((p) => {
      // Categories can be nested ("ambulance.trips", "finance.ledger"): the module is the first part
      const moduleId = String(p.category || '').split('.')[0];
      if (!KNOWN_MODULE_CATEGORIES.has(moduleId)) return true;
      return Boolean(enabledModules?.includes(moduleId));
    });
  }, [permissions, enabledModules]);

  const permissionsByCategory = useMemo(() => {
    const map: Record<string, PermissionDef[]> = {};
    for (const p of allowedPermissions) {
      if (!map[p.category]) map[p.category] = [];
      map[p.category].push(p);
    }
    return Object.entries(map).sort(([a], [b]) => a.localeCompare(b));
  }, [allowedPermissions]);

  const handleSelectRole = async (role: RoleDef, currentlyAssigned: boolean) => {
    if (!editingUser || currentlyAssigned) return;
    setRoleError(null);
    setTogglingRoleId(role.id);
    try {
      const res: any = await userApi.updateUser(editingUser.id, { roleIds: [role.id] });

      const changes = { roles: [role.name], roleIds: [role.id], doctor: res?.data?.doctor ?? null };
      setEditingUser({ ...editingUser, ...changes });
      setUsers((prev) => prev.map((u) => (u.id === editingUser.id ? { ...u, ...changes } : u)));
    } catch (err: any) {
      setRoleError(err?.message || 'Failed to update role assignment');
    } finally {
      setTogglingRoleId(null);
    }
  };

  const handleToggleUserStatus = async (user: any) => {
    setActionError(null);
    try {
      await userApi.updateUserStatus(user.id, !user.isActive);
      setUsers((prev) =>
        prev.map((u) => (u.id === user.id ? { ...u, isActive: !u.isActive } : u))
      );
    } catch (err: any) {
      setActionError(err?.message || 'Failed to update user status');
    }
  };

  const handleResetMfa = async (user: any) => {
    if (!window.confirm(`Turn off two-step login for ${user.email}? Do this only if they lost their phone. Their next login will need just the password.`)) return;
    setActionError(null);
    try {
      await userApi.resetUserMfa(user.id);
      setUsers((prev) => prev.map((u) => (u.id === user.id ? { ...u, mfaEnabled: false } : u)));
    } catch (err: any) {
      setActionError(err?.message || 'Failed to reset two-step login');
    }
  };

  const openReset = (user: any) => {
    setResetUser(user);
    setResetPassword('');
    setResetConfirm('');
    setShowResetPassword(false);
    setShowResetConfirm(false);
    setResetError(null);
    setResetDone(null);
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetUser) return;
    if (resetPassword.length < 8) {
      setResetError('Password must be at least 8 characters.');
      return;
    }
    if (resetPassword !== resetConfirm) {
      setResetError('The two passwords do not match.');
      return;
    }
    setResetting(true);
    setResetError(null);
    try {
      await userApi.resetUserPassword(resetUser.id, resetPassword);
      setResetDone(
        `Password changed for ${resetUser.email}. Give them the new password; they have been signed out of all devices.`
      );
      setResetPassword('');
      setResetConfirm('');
    } catch (err: any) {
      setResetError(err?.message || 'Could not reset the password.');
    } finally {
      setResetting(false);
    }
  };

  const doctorRoleId = roles.find((r) => r.name === 'Doctor')?.id;
  const isDoctorSelected = Boolean(doctorRoleId && newUser.roleIds.includes(doctorRoleId));

  useEffect(() => {
    if (!showCreateUser) return;
    departmentsApi
      .getDepartments(newUser.branchId ? { branchId: newUser.branchId } : undefined)
      .then((res: any) => {
        const list = Array.isArray(res?.data) ? res.data : [];
        setDepartments(list);
        if (isDoctorSelected && !newUser.departmentId && list.length > 0) {
          const genMed =
            list.find((d: any) => String(d.code || '').toUpperCase() === 'GEN') ||
            list.find((d: any) => String(d.name || '').toLowerCase().includes('general medicine'));
          if (genMed) {
            setNewUser((prev) => (prev.departmentId ? prev : { ...prev, departmentId: genMed.id }));
          }
        }
      })
      .catch(() => setDepartments([]));
  }, [showCreateUser, newUser.branchId, isDoctorSelected, newUser.departmentId]);

  useEffect(() => {
    if (!showCreateUser && !roleModalOpen && !resetUser) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (showCreateUser) setShowCreateUser(false);
        if (roleModalOpen) setRoleModalOpen(false);
        if (resetUser) setResetUser(null);
      }
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [showCreateUser, roleModalOpen, resetUser]);

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateUserError(null);
    setCreatingUser(true);
    try {
      if (newUser.roleIds.length === 0) {
        setCreateUserError('Select at least one role so the user can sign in to something useful.');
        return;
      }
      if (isDoctorSelected && !newUser.departmentId) {
        setCreateUserError('Department is required when creating a Doctor.');
        return;
      }
      if (isDoctorSelected && !newUser.doctorType) {
        setCreateUserError('Choose a doctor type. It decides which pages this doctor sees.');
        return;
      }
      const feeTrimmed = newUser.consultationFee.trim();
      const parsedFee = feeTrimmed === '' ? undefined : Number(feeTrimmed);
      if (isDoctorSelected && parsedFee !== undefined && (!Number.isFinite(parsedFee) || parsedFee < 0)) {
        setCreateUserError('Consultation fee must be a valid non-negative amount.');
        return;
      }
      await userApi.createUser({
        firstName: newUser.firstName,
        lastName: newUser.lastName,
        email: newUser.email,
        password: newUser.password,
        ...(newUser.branchId ? { branchId: newUser.branchId } : {}),
        ...(newUser.departmentId ? { departmentId: newUser.departmentId } : {}),
        ...(isDoctorSelected && newUser.specialization ? { specialization: newUser.specialization } : {}),
        ...(isDoctorSelected && newUser.licenseNumber ? { licenseNumber: newUser.licenseNumber } : {}),
        ...(isDoctorSelected && parsedFee !== undefined ? { consultationFee: parsedFee } : {}),
        ...(isDoctorSelected ? { doctorType: newUser.doctorType, accessAreas: newUser.accessAreas } : {}),
        roleIds: newUser.roleIds,
      });
      setShowCreateUser(false);
      setNewUser(emptyNewUser);
      await loadData();
    } catch (err: any) {
      setCreateUserError(err?.message || 'Failed to create user');
    } finally {
      setCreatingUser(false);
    }
  };

  const ensurePermissionsLoaded = async () => {
    if (permissions.length > 0 || loadingPerms) return;
    setLoadingPerms(true);
    try {
      const res = await permissionsApi.getPermissions();
      if (Array.isArray(res?.data)) setPermissions(res.data);
    } catch (err: any) {
      setRoleModalError(err?.message || 'Could not load permissions list.');
    } finally {
      setLoadingPerms(false);
    }
  };

  const openCreateRole = () => {
    setEditingRole(null);
    setRoleForm({ name: '', description: '', permissionIds: [] });
    setRoleModalError(null);
    setPermSearch('');
    setRoleModalOpen(true);
    void ensurePermissionsLoaded();
  };

  const openEditRole = (role: RoleDef) => {
    setEditingRole(role);
    setRoleForm({
      name: role.name,
      description: role.description || '',
      permissionIds: (role.permissions || []).map((p) => p.id),
    });
    setRoleModalError(null);
    setPermSearch('');
    setRoleModalOpen(true);
    void ensurePermissionsLoaded();
  };

  const openCloneRole = (role: RoleDef) => {
    setEditingRole(null);
    setRoleForm({
      name: `${role.name} Copy`,
      description: role.description || '',
      permissionIds: (role.permissions || []).map((p) => p.id),
    });
    setRoleModalError(null);
    setPermSearch('');
    setRoleModalOpen(true);
    void ensurePermissionsLoaded();
  };

  const handleApplyTemplate = (templateKey: string) => {
    if (!templateKey) return;
    const tpl = templates.find((t) => t.key === templateKey);
    if (!tpl) return;
    const tplCodes = new Set(tpl.permissions);
    const matchedPermIds = permissions
      .filter((p) => tplCodes.has(`${p.category}.${p.action}`) || tplCodes.has(p.code))
      .map((p) => p.id);
    setEditingRole(null);
    setRoleForm({
      name: tpl.name,
      description: tpl.description,
      permissionIds: matchedPermIds,
    });
    setRoleModalError(null);
    setRoleModalOpen(true);
  };

  const handleSaveRole = async (e: React.FormEvent) => {
    e.preventDefault();
    setRoleModalError(null);
    setSavingRole(true);
    try {
      if (editingRole) {
        await rolesApi.updateRole(editingRole.id, {
          ...(editingRole.isSystem ? {} : { name: roleForm.name }),
          description: roleForm.description,
          permissionIds: roleForm.permissionIds,
        });
      } else {
        await rolesApi.createRole({
          name: roleForm.name,
          description: roleForm.description,
          permissionIds: roleForm.permissionIds,
        });
      }
      setRoleModalOpen(false);
      await loadData();
    } catch (err: any) {
      setRoleModalError(err?.message || 'Failed to save role');
    } finally {
      setSavingRole(false);
    }
  };

  const handleDeleteRole = async (role: RoleDef) => {
    try {
      await rolesApi.deleteRole(role.id);
      await loadData();
    } catch (err: any) {
      setError(err?.message || 'Failed to delete role');
    }
  };

  const filteredUsers = users.filter(
    (u) =>
      `${u.firstName} ${u.lastName}`.toLowerCase().includes(searchTerm.toLowerCase()) ||
      u.email.toLowerCase().includes(searchTerm.toLowerCase())
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-text tracking-tight">Users &amp; Role Access</h1>
          <p className="text-xs text-text-muted mt-0.5">
            Manage hospital staff accounts, custom RBAC roles, and module-scoped permissions.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {activeTab === 'users' ? (
            <Button
              variant="primary"
              size="sm"
              leftIcon={<UserPlus className="w-4 h-4" aria-hidden="true" />}
              onClick={() => {
                setCreateUserError(null);
                setShowCreatePassword(false);
                setNewUser({ ...emptyNewUser, branchId: branches[0]?.id || '' });
                setShowCreateUser(true);
              }}
            >
              Add User
            </Button>
          ) : (
            <div className="flex items-center gap-2">
              {templates.length > 0 && (
                <select
                  defaultValue=""
                  onChange={(e) => {
                    const val = e.target.value;
                    e.target.value = '';
                    handleApplyTemplate(val);
                  }}
                  aria-label="Create role from template"
                  className="px-3 py-1.5 border border-border rounded-lg text-xs bg-surface text-text"
                >
                  <option value="" disabled>
                    + From Role Template...
                  </option>
                  {templates.map((t) => (
                    <option key={t.key} value={t.key}>
                      {t.name} ({t.permissions.length} perms)
                    </option>
                  ))}
                </select>
              )}
              <Button
                variant="primary"
                size="sm"
                leftIcon={<Plus className="w-4 h-4" aria-hidden="true" />}
                onClick={openCreateRole}
              >
                Create Role
              </Button>
            </div>
          )}
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-2 border-b border-border">
        <button
          type="button"
          onClick={() => setActiveTab('users')}
          className={`px-4 py-2 text-xs font-semibold border-b-2 transition-colors ${activeTab === 'users'
            ? 'border-brand text-brand'
            : 'border-transparent text-text-muted hover:text-text'
            }`}
        >
          Hospital Users ({users.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('roles')}
          className={`px-4 py-2 text-xs font-semibold border-b-2 transition-colors ${activeTab === 'roles'
            ? 'border-brand text-brand'
            : 'border-transparent text-text-muted hover:text-text'
            }`}
        >
          Roles &amp; Permissions ({roles.length})
        </button>
      </div>

      {error && <ErrorState title="Unable to load access data" message={error} onRetry={loadData} />}

      {actionError && (
        <div
          role="alert"
          className="rounded-xl border border-critical-border bg-critical-bg px-4 py-3 text-xs text-critical-text flex items-center justify-between gap-3"
        >
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            aria-label="Dismiss error"
            className="text-critical-text hover:opacity-80 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {activeTab === 'users' && (
        <div className="bg-surface border border-border rounded-xl shadow-xs overflow-hidden">
          <div className="p-4 border-b border-border bg-surface-subtle/50 flex flex-col sm:flex-row items-center justify-between gap-3">
            <div className="flex flex-col sm:flex-row items-center gap-3 w-full sm:w-auto">
              <div className="relative w-full sm:w-72">
                <Search className="w-4 h-4 text-text-muted absolute left-3 top-2.5" />
                <input
                  type="text"
                  placeholder="Search users by name, email..."
                  value={searchTerm}
                  onChange={(e) => {
                    setSearchTerm(e.target.value);
                    setPage(1);
                  }}
                  className="w-full pl-9 pr-3 py-1.5 border border-border rounded-lg text-xs bg-surface focus:outline-hidden focus:ring-2 focus:ring-brand"
                />
              </div>
              <select
                value={branchFilter}
                onChange={(e) => {
                  setBranchFilter(e.target.value);
                  setPage(1);
                }}
                aria-label="Filter users by branch"
                className="px-3 py-1.5 border border-border rounded-lg text-xs bg-surface text-text"
              >
                <option value="all">All Branches</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
              <select
                value={`${sortBy}:${sortOrder}`}
                onChange={(e) => {
                  const [sb, so] = e.target.value.split(':') as any;
                  setSortBy(sb);
                  setSortOrder(so);
                  setPage(1);
                }}
                aria-label="Sort users"
                className="px-3 py-1.5 border border-border rounded-lg text-xs bg-surface text-text"
              >
                <option value="createdAt:desc">Newest first</option>
                <option value="name:asc">Name (A-Z)</option>
                <option value="name:desc">Name (Z-A)</option>
                <option value="email:asc">Email (A-Z)</option>
                <option value="lastLoginAt:desc">Recently active</option>
              </select>
            </div>
            <span className="text-xs text-text-muted font-medium">
              {pagination.total || filteredUsers.length} {(pagination.total || filteredUsers.length) === 1 ? 'user' : 'users'} total
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-text-muted">
              <thead className="bg-surface-subtle border-b border-border text-text-muted uppercase font-semibold">
                <tr>
                  <th className="px-6 py-3">Personnel</th>
                  <th className="px-6 py-3">Branch</th>
                  <th className="px-6 py-3">Assigned Roles</th>
                  <th className="px-6 py-3">Account Status</th>
                  <th className="px-6 py-3">Last Active</th>
                  <th className="px-6 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {loading ? (
                  <tr>
                    <td colSpan={6} className="px-6 py-8 text-center text-text-muted">
                      Loading personnel records...
                    </td>
                  </tr>
                ) : filteredUsers.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-6 py-8 text-center text-text-muted">
                      No matching users found.
                    </td>
                  </tr>
                ) : (
                  filteredUsers.map((user) => (
                    <tr key={user.id} className="hover:bg-surface-subtle/50 transition-colors">
                      <td className="px-6 py-3.5">
                        <div className="flex items-center gap-3">
                          <div className="w-8 h-8 rounded-full bg-info-bg text-info-text font-semibold text-xs flex items-center justify-center">
                            {user.firstName?.[0] || 'U'}
                            {user.lastName?.[0] || ''}
                          </div>
                          <div>
                            <div className="font-semibold text-text">
                              {user.firstName} {user.lastName}
                            </div>
                            <div className="text-[11px] text-text-muted">{user.email}</div>
                          </div>
                        </div>
                      </td>
                      <td className="px-6 py-3.5 text-text">
                        {user.branchName || <span className="text-text-muted">Org-wide</span>}
                      </td>
                      <td className="px-6 py-3.5">
                        <div className="flex flex-wrap gap-1">
                          {(user.roles || []).map((role: string, idx: number) => (
                            <span
                              key={idx}
                              className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-surface-subtle text-text border border-border"
                            >
                              <Shield className="w-2.5 h-2.5 mr-1 text-text-muted" />
                              {role}
                            </span>
                          ))}
                        </div>
                        {user.doctor && (
                          <div className="mt-1 text-[11px] text-text-muted">
                            {doctorTypeLabel(user.doctor.doctorType) || 'Doctor type not set'}
                          </div>
                        )}
                      </td>
                      <td className="px-6 py-3.5">
                        {user.isActive ? (
                          <Badge variant="stable" size="sm">
                            Active
                          </Badge>
                        ) : (
                          <Badge variant="critical" size="sm">
                            Deactivated
                          </Badge>
                        )}
                      </td>
                      <td className="px-6 py-3.5 text-text-muted font-mono text-[11px]">
                        {user.lastLoginAt
                          ? formatDateIN(user.lastLoginAt)
                          : 'Never'}
                      </td>
                      <td className="px-6 py-3.5 text-right space-x-3">
                        <button
                          type="button"
                          onClick={() => {
                            setRoleError(null);
                            setEditingUser(user);
                          }}
                          className="text-info-text hover:underline font-medium text-xs"
                        >
                          Edit Access
                        </button>
                        {user.id !== currentUserId && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleToggleUserStatus(user)}
                              className="text-text-muted hover:text-text hover:underline font-medium text-xs"
                            >
                              {user.isActive ? 'Deactivate' : 'Activate'}
                            </button>
                            <button
                              type="button"
                              onClick={() => openReset(user)}
                              className="text-text-muted hover:text-text hover:underline font-medium text-xs"
                            >
                              Reset Password
                            </button>
                            {user.mfaEnabled && (
                              <button
                                type="button"
                                onClick={() => handleResetMfa(user)}
                                className="text-text-muted hover:text-text hover:underline font-medium text-xs"
                              >
                                Reset Two-Step Login
                              </button>
                            )}
                          </>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          {pagination.totalPages > 1 && (
            <div className="px-6 py-3 border-t border-border bg-surface-subtle/30 flex items-center justify-between text-xs text-text-muted">
              <span>
                Page {pagination.page} of {pagination.totalPages} ({pagination.total} {pagination.total === 1 ? 'user' : 'users'})
              </span>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page <= 1 || loading}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  Previous
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page >= pagination.totalPages || loading}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {activeTab === 'roles' && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {roles.map((role) => (
            <div
              key={role.id}
              className="bg-surface border border-border rounded-xl p-4 flex flex-col justify-between space-y-3"
            >
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Shield className="w-4 h-4 text-brand" />
                    <h3 className="text-sm font-bold text-text">{role.name}</h3>
                  </div>
                  {role.isSystem && (
                    <Badge variant="info" size="sm">
                      <Lock className="w-2.5 h-2.5 mr-1" /> System
                    </Badge>
                  )}
                </div>
                {role.description && <p className="text-xs text-text-muted">{role.description}</p>}
                <div className="text-[11px] text-text-muted pt-1">
                  {role.userCount ?? 0} {(role.userCount ?? 0) === 1 ? 'user' : 'users'} · {role.permissions?.length ?? 0} permissions
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-border">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => openCloneRole(role)}
                >
                  Clone
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  leftIcon={<Pencil className="w-3.5 h-3.5" />}
                  onClick={() => openEditRole(role)}
                >
                  Permissions
                </Button>
                {!role.isSystem && (role.userCount ?? 0) === 0 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    leftIcon={<Trash2 className="w-3.5 h-3.5 text-critical-text" />}
                    onClick={() => handleDeleteRole(role)}
                  >
                    Delete
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Edit User Roles Modal */}
      {editingUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-xl border border-border bg-surface p-6 shadow-xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold text-text">Edit Role Access</h2>
                <p className="text-xs text-text-muted">
                  {editingUser.firstName} {editingUser.lastName} ({editingUser.email})
                </p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => setEditingUser(null)}>
                <X className="w-4 h-4" />
              </Button>
            </div>

            {roleError && (
              <div className="rounded-lg border border-critical-border bg-critical-bg px-3 py-2 text-xs text-critical-text">
                {roleError}
              </div>
            )}

            <div className="space-y-2 max-h-72 overflow-y-auto">
              <p className="text-[11px] text-text-muted">Select one role for this user.</p>
              {roles.map((role) => {
                const assigned = (editingUser.roles || []).includes(role.name);
                const busy = togglingRoleId === role.id;
                return (
                  <label
                    key={role.id}
                    className="flex items-start gap-3 rounded-lg border border-border p-3 cursor-pointer hover:bg-surface-subtle/50"
                  >
                    <input
                      type="radio"
                      name="edit-user-role"
                      checked={assigned}
                      disabled={busy || Boolean(togglingRoleId)}
                      onChange={() => handleSelectRole(role, assigned)}
                      className="mt-0.5 h-4 w-4 border-border"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold text-text flex items-center justify-between">
                        <span>{role.name}</span>
                        {busy && <span className="text-[10px] text-text-muted">Saving...</span>}
                      </div>
                      {role.description && (
                        <div className="text-[11px] text-text-muted">{role.description}</div>
                      )}
                    </div>
                  </label>
                );
              })}
            </div>

            {editingUser.doctor && (
              <DoctorDetailsForm
                key={editingUser.id}
                userId={editingUser.id}
                doctor={editingUser.doctor}
                enabledModules={enabledModules}
                onSaved={(updated) => {
                  if (!updated?.doctor) return;
                  setEditingUser((prev: any) => (prev ? { ...prev, doctor: updated.doctor } : prev));
                  setUsers((prev) =>
                    prev.map((u) => (u.id === updated.id ? { ...u, doctor: updated.doctor } : u))
                  );
                }}
              />
            )}

            <div className="flex justify-end pt-2">
              <Button variant="outline" size="sm" onClick={() => setEditingUser(null)}>
                Done
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Reset Password Modal */}
      {resetUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm p-4">
          <form
            onSubmit={handleResetPassword}
            className="w-full max-w-md rounded-xl border border-border bg-surface p-6 shadow-xl space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-text">Reset Password</h2>
              <Button type="button" variant="ghost" size="sm" onClick={() => setResetUser(null)} aria-label="Close">
                <X className="w-4 h-4" />
              </Button>
            </div>
            <p className="text-xs text-text-muted">
              Set a new temporary password for{' '}
              <span className="font-semibold text-text">
                {[resetUser.firstName, resetUser.lastName].filter(Boolean).join(' ')} ({resetUser.email})
              </span>
              . They will be signed out everywhere and must sign in with the new password.
            </p>
            {resetError && (
              <div role="alert" className="rounded-lg border border-critical-border bg-critical-bg px-3 py-2 text-xs text-critical-text">
                {resetError}
              </div>
            )}
            {resetDone ? (
              <>
                <div role="status" className="rounded-lg border border-stable-border bg-stable-bg px-3 py-2 text-xs text-stable-text">
                  {resetDone}
                </div>
                <div className="flex justify-end">
                  <Button type="button" onClick={() => setResetUser(null)}>
                    Done
                  </Button>
                </div>
              </>
            ) : (
              <>
                <div>
                  <label className="block text-xs font-medium text-text mb-1" htmlFor="reset-password">
                    New Temporary Password (min 8 chars)
                  </label>
                  <div className="relative">
                    <input
                      id="reset-password"
                      type={showResetPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      minLength={8}
                      required
                      value={resetPassword}
                      onChange={(e) => setResetPassword(e.target.value)}
                      className="w-full px-3 py-1.5 pr-9 border border-border rounded-lg text-sm bg-surface text-text"
                    />
                    <button
                      type="button"
                      onClick={() => setShowResetPassword((v) => !v)}
                      aria-label={showResetPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-muted hover:text-text cursor-pointer"
                    >
                      {showResetPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-text mb-1" htmlFor="reset-password-confirm">
                    Type it again
                  </label>
                  <div className="relative">
                    <input
                      id="reset-password-confirm"
                      type={showResetConfirm ? 'text' : 'password'}
                      autoComplete="new-password"
                      minLength={8}
                      required
                      value={resetConfirm}
                      onChange={(e) => setResetConfirm(e.target.value)}
                      className="w-full px-3 py-1.5 pr-9 border border-border rounded-lg text-sm bg-surface text-text"
                    />
                    <button
                      type="button"
                      onClick={() => setShowResetConfirm((v) => !v)}
                      aria-label={showResetConfirm ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-muted hover:text-text cursor-pointer"
                    >
                      {showResetConfirm ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
                <div className="flex justify-end gap-2">
                  <Button type="button" variant="ghost" onClick={() => setResetUser(null)}>
                    Cancel
                  </Button>
                  <Button type="submit" disabled={resetting}>
                    {resetting ? 'Saving...' : 'Set New Password'}
                  </Button>
                </div>
              </>
            )}
          </form>
        </div>
      )}

      {/* Create User Modal */}
      {showCreateUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm p-4">
          <form
            onSubmit={handleCreateUser}
            data-enter-next="true"
            autoComplete="off"
            className="w-full max-w-md rounded-xl border border-border bg-surface p-6 shadow-xl space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-text">Create Hospital User</h2>
              <Button type="button" variant="ghost" size="sm" onClick={() => setShowCreateUser(false)}>
                <X className="w-4 h-4" />
              </Button>
            </div>
            {createUserError && (
              <div className="rounded-lg border border-critical-border bg-critical-bg px-3 py-2 text-xs text-critical-text">
                {createUserError}
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-text mb-1">First Name</label>
                <input
                  required
                  autoFocus
                  value={newUser.firstName}
                  onChange={(e) => setNewUser({ ...newUser, firstName: e.target.value })}
                  className="w-full px-3 py-1.5 border border-border rounded-lg text-xs bg-surface"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-text mb-1">Last Name</label>
                <input
                  required
                  autoFocus
                  value={newUser.lastName}
                  onChange={(e) => setNewUser({ ...newUser, lastName: e.target.value })}
                  className="w-full px-3 py-1.5 border border-border rounded-lg text-xs bg-surface"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-text mb-1">Work Email</label>
              <input
                type="email"
                name="hospital_user_work_email"
                autoComplete="off"
                required
                value={newUser.email}
                onChange={(e) => setNewUser({ ...newUser, email: e.target.value })}
                className="w-full px-3 py-1.5 border border-border rounded-lg text-xs bg-surface"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-text mb-1">Temporary Password (min 8 chars)</label>
              <div className="relative">
                <input
                  type={showCreatePassword ? 'text' : 'password'}
                  name="hospital_user_temp_password"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  value={newUser.password}
                  onChange={(e) => setNewUser({ ...newUser, password: e.target.value })}
                  className="w-full px-3 py-1.5 pr-9 border border-border rounded-lg text-xs bg-surface"
                />
                <button
                  type="button"
                  onClick={() => setShowCreatePassword((v) => !v)}
                  aria-label={showCreatePassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-muted hover:text-text cursor-pointer"
                >
                  {showCreatePassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-text mb-1">Branch</label>
              <select
                required={branches.length > 0}
                value={newUser.branchId}
                onChange={(e) => setNewUser({ ...newUser, branchId: e.target.value, departmentId: '' })}
                className="w-full px-3 py-1.5 border border-border rounded-lg text-xs bg-surface"
              >
                {branches.length === 0 && <option value="">Your branch</option>}
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-text mb-1">
                Department {isDoctorSelected && <span className="text-critical">*</span>}
              </label>
              <select
                required={isDoctorSelected}
                value={newUser.departmentId}
                onChange={(e) => setNewUser({ ...newUser, departmentId: e.target.value })}
                className="w-full px-3 py-1.5 border border-border rounded-lg text-xs bg-surface"
              >
                <option value="">{isDoctorSelected ? 'Select department...' : 'Not assigned'}</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-text mb-1">
                Role <span className="text-[11px] font-normal text-text-muted">(single role per user)</span>
              </label>
              <div className="max-h-36 overflow-y-auto border border-border rounded-lg p-2 space-y-1">
                {roles.map((r) => (
                  <label key={r.id} className="flex items-center gap-2 text-xs text-text cursor-pointer">
                    <input
                      type="radio"
                      name="create-user-role"
                      checked={newUser.roleIds[0] === r.id}
                      onChange={() => setNewUser({ ...newUser, roleIds: [r.id] })}
                    />
                    <span>{r.name}</span>
                  </label>
                ))}
              </div>
            </div>
            {isDoctorSelected && (
              <div className="grid grid-cols-2 gap-3 rounded-lg border border-border p-3">
                <p className="col-span-2 text-xs text-text-muted">
                  Doctors appear in appointment booking and the OPD queue for the selected branch.
                </p>
                <div className="col-span-2">
                  <DoctorAccessFields
                    idPrefix="create"
                    doctorType={newUser.doctorType}
                    accessAreas={newUser.accessAreas}
                    enabledModules={enabledModules}
                    onChange={(next) => setNewUser({ ...newUser, ...next })}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-text mb-1">Specialization</label>
                  <input
                    value={newUser.specialization}
                    placeholder="e.g. General Medicine"
                    onChange={(e) => setNewUser({ ...newUser, specialization: e.target.value })}
                    className="w-full px-3 py-1.5 border border-border rounded-lg text-xs bg-surface"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-text mb-1">Registration No.</label>
                  <input
                    value={newUser.licenseNumber}
                    placeholder="Medical council reg. no."
                    onChange={(e) => setNewUser({ ...newUser, licenseNumber: e.target.value })}
                    className="w-full px-3 py-1.5 border border-border rounded-lg text-xs bg-surface"
                  />
                </div>
                <div className="col-span-2">
                  <label className="block text-xs font-medium text-text mb-1">Consultation Fee (₹)</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={newUser.consultationFee}
                    placeholder="Hospital default (leave blank to use Hospital Settings)"
                    onChange={(e) => setNewUser({ ...newUser, consultationFee: e.target.value })}
                    className="w-full px-3 py-1.5 border border-border rounded-lg text-xs bg-surface"
                  />
                </div>
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setShowCreateUser(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" size="sm" disabled={creatingUser}>
                {creatingUser ? 'Creating...' : 'Create User'}
              </Button>
            </div>
          </form>
        </div>
      )}

      {/* Create / Edit Role Modal */}
      {roleModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm p-4">
          <form
            onSubmit={handleSaveRole}
            className="w-full max-w-2xl rounded-xl border border-border bg-surface p-6 shadow-xl space-y-4 max-h-[90vh] flex flex-col"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-text">
                {editingRole ? `Edit Role: ${editingRole.name}` : 'Create Hospital Role'}
              </h2>
              <Button type="button" variant="ghost" size="sm" onClick={() => setRoleModalOpen(false)}>
                <X className="w-4 h-4" />
              </Button>
            </div>

            {roleModalError && (
              <div className="rounded-lg border border-critical-border bg-critical-bg px-3 py-2 text-xs text-critical-text">
                {roleModalError}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-text mb-1">Role Name</label>
                <input
                  required
                  autoFocus
                  disabled={Boolean(editingRole?.isSystem)}
                  value={roleForm.name}
                  onChange={(e) => setRoleForm({ ...roleForm, name: e.target.value })}
                  className="w-full px-3 py-1.5 border border-border rounded-lg text-xs bg-surface disabled:opacity-60"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-text mb-1">Description</label>
                <input
                  value={roleForm.description}
                  onChange={(e) => setRoleForm({ ...roleForm, description: e.target.value })}
                  className="w-full px-3 py-1.5 border border-border rounded-lg text-xs bg-surface"
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto border border-border rounded-lg p-3 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-text">
                  Granular Permissions (filtered to your organization&apos;s approved modules)
                </div>
                <input
                  type="text"
                  value={permSearch}
                  onChange={(e) => setPermSearch(e.target.value)}
                  placeholder="Filter permissions..."
                  className="px-2.5 py-1 border border-border rounded-md text-xs bg-surface w-48"
                />
              </div>
              {loadingPerms ? (
                <div className="py-6 text-center text-xs text-text-muted">Loading permissions catalog...</div>
              ) : permissionsByCategory.length === 0 ? (
                <div className="py-6 text-center text-xs text-text-muted">
                  No permissions available for this role or module scope.
                </div>
              ) : (
                permissionsByCategory
                  .map(([category, perms]) => {
                    const q = permSearch.trim().toLowerCase();
                    const filteredPerms = q
                      ? perms.filter((p) => p.code.toLowerCase().includes(q) || category.toLowerCase().includes(q))
                      : perms;
                    return [category, filteredPerms] as const;
                  })
                  .filter(([, perms]) => perms.length > 0)
                  .map(([category, perms]) => (
                    <div key={category} className="space-y-1.5 pb-2 border-b border-border last:border-b-0">
                      <div className="text-[11px] font-bold uppercase text-text-muted">{category}</div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                        {perms.map((p) => (
                          <label key={p.id} className="flex items-center gap-2 text-xs text-text cursor-pointer">
                            <input
                              type="checkbox"
                              checked={roleForm.permissionIds.includes(p.id)}
                              onChange={(e) => {
                                const next = e.target.checked
                                  ? [...roleForm.permissionIds, p.id]
                                  : roleForm.permissionIds.filter((id) => id !== p.id);
                                setRoleForm({ ...roleForm, permissionIds: next });
                              }}
                            />
                            <span className="font-mono text-[11px]">{p.code}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  ))
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setRoleModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" size="sm" disabled={savingRole}>
                {savingRole ? 'Saving...' : 'Save Role'}
              </Button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
