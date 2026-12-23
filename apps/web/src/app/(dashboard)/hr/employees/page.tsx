'use client';

import { formatDateIN, formatTimeIN } from '@/lib/dateFormat';
import React, { useState, useEffect, useCallback } from 'react';
import {
  Users,
  Award,
  CalendarCheck,
  CalendarDays,
  Banknote,
  Search,
  Filter,
  Plus,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Clock,
  RefreshCw,
  Eye,
  FileCheck,
  ShieldAlert,
} from 'lucide-react';
import { hrApi, departmentsApi } from '@/lib/api';
import { validatePersonName, validateEmail } from '@/lib/validation';
import { Button, DateInput, Dialog, Select, Skeleton } from '@enterprise-hms/ui';

export default function HumanResourcesDashboard() {
  const [activeTab, setActiveTab] = useState<'employees' | 'credentials' | 'attendance' | 'leave' | 'payroll'>('employees');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  // Shown once after registering a staff member; the server keeps only its hash
  const [newLogin, setNewLogin] = useState<{ name: string; email: string; password: string } | null>(null);
  const [isSubmittingModal, setIsSubmittingModal] = useState(false);

  // Data states
  const [employees, setEmployees] = useState<any[]>([]);
  const [staffMeta, setStaffMeta] = useState<{ activeStaffCount: number; unlinkedStaffCount: number }>({
    activeStaffCount: 0,
    unlinkedStaffCount: 0,
  });
  const [syncingStaff, setSyncingStaff] = useState(false);
  const [departments, setDepartments] = useState<any[]>([]);
  const [credentials, setCredentials] = useState<any[]>([]);
  const [attendance, setAttendance] = useState<any[]>([]);
  const [leaveRequests, setLeaveRequests] = useState<any[]>([]);
  const [payrollPeriods, setPayrollPeriods] = useState<any[]>([]);
  const [payslips, setPayslips] = useState<any[]>([]);

  // Search & Filter
  const [searchQuery, setSearchQuery] = useState('');
  const [complianceFilter, setComplianceFilter] = useState('ALL');

  // Modals
  const [isAddEmployeeOpen, setIsAddEmployeeOpen] = useState(false);
  const [isAddCredentialOpen, setIsAddCredentialOpen] = useState(false);
  const [isLogAttendanceOpen, setIsLogAttendanceOpen] = useState(false);
  const [isRequestLeaveOpen, setIsRequestLeaveOpen] = useState(false);
  const [isRunPayrollOpen, setIsRunPayrollOpen] = useState(false);

  // Form states
  const [employeeForm, setEmployeeForm] = useState({
    firstName: '',
    lastName: '',
    email: '',
    employeeCode: '',
    departmentId: '',
    designation: 'Staff Physician',
    dateOfJoining: new Date().toISOString().split('T')[0],
  });

  const [credentialForm, setCredentialForm] = useState({
    employeeId: '',
    credentialType: 'LICENSE',
    credentialNumber: '',
    issuingAuthority: 'National Medical Commission',
    validFrom: new Date().toISOString().split('T')[0],
    validTo: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
  });

  const [attendanceForm, setAttendanceForm] = useState({
    employeeId: '',
    date: new Date().toISOString().split('T')[0],
    checkInTime: '08:00',
    checkOutTime: '17:00',
    status: 'PRESENT',
  });

  const [leaveForm, setLeaveForm] = useState({
    employeeId: '',
    leaveType: 'CASUAL',
    startDate: new Date().toISOString().split('T')[0],
    endDate: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
    reason: 'Personal medical leave',
  });

  const [payrollForm, setPayrollForm] = useState({
    month: new Date().getMonth() + 1,
    year: new Date().getFullYear(),
  });

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);

      const [empRes, credRes, attRes, leaveRes, payPerRes, deptRes] = await Promise.all([
        hrApi.getEmployees(),
        hrApi.getCredentials(),
        hrApi.getAttendance(),
        hrApi.getLeaveRequests(),
        hrApi.getPayrollPeriods(),
        departmentsApi.getDepartments().catch(() => ({ data: [] })),
      ]);

      setEmployees(empRes.data || []);
      setStaffMeta({
        activeStaffCount: Number(empRes?.meta?.activeStaffCount || 0),
        unlinkedStaffCount: Number(empRes?.meta?.unlinkedStaffCount || 0),
      });
      setCredentials(credRes.data || []);
      setAttendance(attRes.data || []);
      setLeaveRequests(leaveRes.data || []);
      setPayrollPeriods(payPerRes.data || []);
      setDepartments(deptRes.data || []);

      if (payPerRes.data && payPerRes.data.length > 0) {
        const slipRes = await hrApi.getPayslips({ periodId: payPerRes.data[0].id });
        setPayslips(slipRes.data || []);
      }
    } catch (err: any) {
      console.error('Failed to load HR data:', err);
      setError(err?.message || 'Failed to load Human Resources data.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleSyncStaff = async () => {
    if (syncingStaff) return;
    try {
      setSyncingStaff(true);
      const res = await hrApi.syncEmployeesFromStaff();
      await loadData();
      setNotice({
        type: 'success',
        text: res?.message || 'Active hospital staff synced into HR Employee profiles.',
      });
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Failed to sync staff into HR' });
    } finally {
      setSyncingStaff(false);
    }
  };

  // Handle Add Employee
  const handleCreateEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingModal) return;
    setModalError(null);
    setNotice(null);
    const err =
      validatePersonName(employeeForm.firstName, 'First name') ||
      validatePersonName(employeeForm.lastName, 'Last name') ||
      (employeeForm.email ? validateEmail(employeeForm.email, false, 'Email') : null);
    if (err) {
      setModalError(err);
      return;
    }
    try {
      setIsSubmittingModal(true);
      const res = await hrApi.createEmployee({
        firstName: employeeForm.firstName.trim(),
        lastName: employeeForm.lastName.trim(),
        email: employeeForm.email.trim(),
        employeeCode: employeeForm.employeeCode.trim() || undefined,
        departmentId: employeeForm.departmentId || undefined,
        designation: employeeForm.designation.trim(),
        joiningDate: employeeForm.dateOfJoining,
      });
      setIsAddEmployeeOpen(false);
      if (res?.data?.temporaryPassword) {
        setNewLogin({
          name: `${employeeForm.firstName} ${employeeForm.lastName}`.trim(),
          email: res.data.user?.email || employeeForm.email.trim(),
          password: res.data.temporaryPassword,
        });
      }
      setEmployeeForm({
        firstName: '',
        lastName: '',
        email: '',
        employeeCode: '',
        departmentId: '',
        designation: 'Staff Physician',
        dateOfJoining: new Date().toISOString().split('T')[0],
      });
      await loadData();
      setNotice({
        type: 'success',
        text: res?.message || 'Employee profile created and added to directory.',
      });
    } catch (err: any) {
      const msg = err?.message || err?.response?.data?.error?.message || 'Error creating employee profile';
      setModalError(msg);
    } finally {
      setIsSubmittingModal(false);
    }
  };

  // Handle Add Credential
  const handleAddCredential = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingModal) return;
    setModalError(null);
    if (!credentialForm.employeeId) {
      setModalError('Please select an employee');
      return;
    }
    try {
      setIsSubmittingModal(true);
      await hrApi.addCredential(credentialForm.employeeId, {
        credentialType: credentialForm.credentialType,
        registrationNumber: credentialForm.credentialNumber,
        authority: credentialForm.issuingAuthority,
        issueDate: credentialForm.validFrom,
        expiryDate: credentialForm.validTo,
      });
      setIsAddCredentialOpen(false);
      await loadData();
      setNotice({ type: 'success', text: 'Credential recorded successfully.' });
    } catch (err: any) {
      setModalError(err?.message || err?.response?.data?.error?.message || 'Error recording credential');
    } finally {
      setIsSubmittingModal(false);
    }
  };

  // Handle Log Attendance
  const handleLogAttendance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingModal) return;
    setModalError(null);
    if (!attendanceForm.employeeId) {
      setModalError('Please select an employee');
      return;
    }
    try {
      setIsSubmittingModal(true);
      const checkInDateTime = `${attendanceForm.date}T${attendanceForm.checkInTime}:00Z`;
      const checkOutDateTime = attendanceForm.checkOutTime ? `${attendanceForm.date}T${attendanceForm.checkOutTime}:00Z` : undefined;
      await hrApi.logAttendance({
        employeeId: attendanceForm.employeeId,
        date: attendanceForm.date,
        checkIn: checkInDateTime,
        checkOut: checkOutDateTime,
        status: attendanceForm.status,
      });
      setIsLogAttendanceOpen(false);
      await loadData();
      setNotice({ type: 'success', text: 'Attendance log saved.' });
    } catch (err: any) {
      setModalError(err?.message || err?.response?.data?.error?.message || 'Error logging biometric attendance');
    } finally {
      setIsSubmittingModal(false);
    }
  };

  // Handle Submit Leave
  const handleSubmitLeave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingModal) return;
    setModalError(null);
    if (!leaveForm.employeeId) {
      setModalError('Please select an employee');
      return;
    }
    try {
      setIsSubmittingModal(true);
      await hrApi.submitLeave(leaveForm);
      setIsRequestLeaveOpen(false);
      await loadData();
      setNotice({ type: 'success', text: 'Leave request submitted.' });
    } catch (err: any) {
      setModalError(err?.message || err?.response?.data?.error?.message || 'Error submitting leave request');
    } finally {
      setIsSubmittingModal(false);
    }
  };

  // Handle Review Leave
  const handleReviewLeave = async (id: string, status: 'APPROVED' | 'REJECTED') => {
    try {
      setNotice(null);
      await hrApi.reviewLeave(id, { status, reviewNotes: `Reviewed and ${status.toLowerCase()} by HR Desk` });
      await loadData();
      setNotice({ type: 'success', text: `Leave request ${status.toLowerCase()}.` });
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || err?.response?.data?.error?.message || 'Error updating leave status' });
    }
  };

  // Handle Run Payroll
  const handleRunPayroll = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingModal) return;
    setModalError(null);
    try {
      setIsSubmittingModal(true);
      await hrApi.runPayroll(payrollForm);
      setIsRunPayrollOpen(false);
      await loadData();
      setNotice({ type: 'success', text: `Payroll processed for ${payrollForm.month}/${payrollForm.year}.` });
    } catch (err: any) {
      setModalError(err?.message || err?.response?.data?.error?.message || 'Error processing payroll cycle');
    } finally {
      setIsSubmittingModal(false);
    }
  };

  // Metrics calculation
  const totalEmployees = employees.length;
  const criticalCredentials = credentials.filter(c => c.isExpiringSoon || c.isExpired).length;
  const presentToday = attendance.filter(a => a.status === 'PRESENT').length;
  const pendingLeaves = leaveRequests.filter(l => l.status === 'PENDING').length;

  const filteredEmployees = employees.filter(e => {
    const fullName = `${e.user?.firstName || ''} ${e.user?.lastName || ''}`.toLowerCase();
    const code = (e.employeeCode || '').toLowerCase();
    const dept = (e.department?.name || e.designation || '').toLowerCase();
    const q = searchQuery.toLowerCase();
    return fullName.includes(q) || code.includes(q) || dept.includes(q);
  });

  const filteredCredentials = credentials.filter(c => {
    if (complianceFilter === 'EXPIRING') return c.isExpiringSoon;
    if (complianceFilter === 'EXPIRED') return c.isExpired;
    if (complianceFilter === 'VALID') return !c.isExpiringSoon && !c.isExpired;
    return true;
  });

  return (
    <div className="space-y-6">
      {/* Top Banner */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-text">Human Resources & Workforce Management</h1>
          <p className="text-sm text-text-muted mt-1">
            Clinical staff credential compliance, biometric duty logs, leaves, and payroll processing.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={loadData}
            disabled={loading}
            className="flex items-center gap-2 px-3 py-2 text-sm font-medium text-text bg-surface border border-border rounded-lg hover:bg-surface-subtle"
          >
            <RefreshCw className={`w-4 h-4 ${loading ?'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            onClick={() => {
              setModalError(null);
              setIsAddEmployeeOpen(true);
            }}
            className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-brand-foreground bg-brand rounded-lg hover:bg-brand-hover shadow-sm"
          >
            <Plus className="w-4 h-4" />
            Add Staff Member
          </button>
        </div>
      </div>

      {notice && (
        <div
          role="status"
          className={`p-3 rounded-xl border text-sm flex items-center justify-between gap-3 ${
            notice.type === 'error'
              ? 'bg-critical-bg border-critical-border text-critical-text'
              : 'bg-stable-bg border-stable-border text-stable-text'
          }`}
        >
          <span>{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} className="text-xs font-semibold underline">
            Dismiss
          </button>
        </div>
      )}

      {/* KPI Stats Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 bg-surface border border-border rounded-xl shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-medium text-text-muted uppercase">Active Workforce</p>
            {loading ? <Skeleton className="h-8 w-14 mt-1.5" /> : <p className="text-2xl font-bold text-text mt-1">{totalEmployees}</p>}
            <p className="text-xs text-text-muted mt-1">Registered hospital personnel</p>
          </div>
          <div className="p-3 bg-surface-subtle text-brand rounded-lg">
            <Users className="w-6 h-6" />
          </div>
        </div>

        <div className="p-4 bg-surface border border-border rounded-xl shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-medium text-text-muted uppercase">License Expiry Alerts</p>
            {loading ? <Skeleton className="h-8 w-14 mt-1.5" /> : <p className="text-2xl font-bold text-warning mt-1">{criticalCredentials}</p>}
            <p className="text-xs text-warning mt-1">Expiring within 90 days / Expired</p>
          </div>
          <div className="p-3 bg-warning-bg text-warning rounded-lg">
            <ShieldAlert className="w-6 h-6" />
          </div>
        </div>

        <div className="p-4 bg-surface border border-border rounded-xl shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-medium text-text-muted uppercase">Present Today</p>
            {loading ? <Skeleton className="h-8 w-14 mt-1.5" /> : <p className="text-2xl font-bold text-stable mt-1">{presentToday}</p>}
            <p className="text-xs text-text-muted mt-1">Biometric clock-ins verified</p>
          </div>
          <div className="p-3 bg-stable-bg text-stable rounded-lg">
            <CalendarCheck className="w-6 h-6" />
          </div>
        </div>

        <div className="p-4 bg-surface border border-border rounded-xl shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-medium text-text-muted uppercase">Pending Leave Requests</p>
            {loading ? <Skeleton className="h-8 w-14 mt-1.5" /> : <p className="text-2xl font-bold text-info mt-1">{pendingLeaves}</p>}
            <p className="text-xs text-text-muted mt-1">Awaiting department approval</p>
          </div>
          <div className="p-3 bg-info-bg text-info rounded-lg">
            <CalendarDays className="w-6 h-6" />
          </div>
        </div>
      </div>

      {/* Main Tabs Navigation */}
      <div className="border-b border-border bg-surface rounded-t-xl px-4 pt-3">
        <div className="flex space-x-6">
          <button
            onClick={() => setActiveTab('employees')}
            className={`pb-3 text-sm font-semibold border-b-2 flex items-center gap-2 ${ activeTab ==='employees'
                ? 'border-brand text-brand'
                : 'border-transparent text-text-muted hover:text-text'
            }`}
          >
            <Users className="w-4 h-4" />
            Staff Directory ({employees.length})
          </button>
          <button
            onClick={() => setActiveTab('credentials')}
            className={`pb-3 text-sm font-semibold border-b-2 flex items-center gap-2 ${ activeTab ==='credentials'
                ? 'border-brand text-brand'
                : 'border-transparent text-text-muted hover:text-text'
            }`}
          >
            <Award className="w-4 h-4" />
            Credentials Compliance
            {criticalCredentials > 0 && (
              <span className="px-2 py-0.5 text-xs bg-warning-bg text-warning-text rounded-full font-bold">
                {criticalCredentials}
              </span>
            )}
          </button>
          <button
            onClick={() => setActiveTab('attendance')}
            className={`pb-3 text-sm font-semibold border-b-2 flex items-center gap-2 ${ activeTab ==='attendance'
                ? 'border-brand text-brand'
                : 'border-transparent text-text-muted hover:text-text'
            }`}
          >
            <CalendarCheck className="w-4 h-4" />
            Biometric Attendance
          </button>
          <button
            onClick={() => setActiveTab('leave')}
            className={`pb-3 text-sm font-semibold border-b-2 flex items-center gap-2 ${ activeTab ==='leave'
                ? 'border-brand text-brand'
                : 'border-transparent text-text-muted hover:text-text'
            }`}
          >
            <CalendarDays className="w-4 h-4" />
            Leave Approvals
            {pendingLeaves > 0 && (
              <span className="px-2 py-0.5 text-xs bg-info-bg text-info-text rounded-full font-bold">
                {pendingLeaves}
              </span>
            )}
          </button>
          <button
            onClick={() => setActiveTab('payroll')}
            className={`pb-3 text-sm font-semibold border-b-2 flex items-center gap-2 ${ activeTab ==='payroll'
                ? 'border-brand text-brand'
                : 'border-transparent text-text-muted hover:text-text'
            }`}
          >
            <Banknote className="w-4 h-4" />
            Payroll & Payslips
          </button>
        </div>
      </div>

      {/* Error state */}
      {error && (
        <div className="p-4 bg-critical-bg border border-critical-border rounded-xl text-critical-text flex items-center justify-between">
          <div className="flex items-center gap-3">
            <AlertTriangle className="w-5 h-5 text-critical" />
            <span className="text-sm font-medium">{error}</span>
          </div>
          <button onClick={loadData} className="px-3 py-1 bg-critical-bg hover:bg-critical-bg text-critical-text rounded text-xs font-semibold">
            Retry
          </button>
        </div>
      )}

      {/* TAB 1: EMPLOYEES */}
      {activeTab === 'employees' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row gap-3 justify-between items-center bg-surface p-3 border border-border rounded-xl">
            <div className="relative w-full sm:w-80">
              <Search className="w-4 h-4 text-text-muted absolute left-3 top-3" />
              <input
                type="text"
                placeholder="Search staff by name, code or designation..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-3 py-1.5 text-sm border border-border rounded-lg focus:outline-none focus:ring-2 focus:ring-brand"
              />
            </div>
            <div className="text-xs text-text-muted flex items-center gap-3">
              <span>
                {loading && employees.length === 0 ? (
                  'Loading HR profiles…'
                ) : (
                  <>
                    Showing {filteredEmployees.length} of {employees.length} HR profiles
                    {staffMeta.activeStaffCount > 0 ? ` · ${staffMeta.activeStaffCount} active hospital staff` : ''}
                  </>
                )}
              </span>
              {staffMeta.unlinkedStaffCount > 0 && (
                <button
                  type="button"
                  disabled={syncingStaff}
                  onClick={handleSyncStaff}
                  className="px-2.5 py-1 bg-brand hover:bg-brand-hover text-brand-foreground rounded-lg font-semibold text-xs disabled:opacity-50"
                >
                  {syncingStaff ? 'Syncing...' : `Sync Active Staff (${staffMeta.unlinkedStaffCount})`}
                </button>
              )}
            </div>
          </div>

          <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
            <table className="w-full text-left text-sm text-text-muted">
              <thead className="bg-surface-subtle border-b border-border text-text-muted uppercase text-xs font-semibold">
                <tr>
                  <th className="px-6 py-4">Employee Code</th>
                  <th className="px-6 py-4">Full Name</th>
                  <th className="px-6 py-4">Department / Specialty</th>
                  <th className="px-6 py-4">Designation</th>
                  <th className="px-6 py-4">Joining Date</th>
                  <th className="px-6 py-4">Credentials</th>
                  <th className="px-6 py-4">Work Status</th>
                  <th className="px-6 py-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {loading ? (
                  <tr>
                    <td colSpan={6} className="px-6 py-12 text-center text-text-muted">
                      <RefreshCw className="w-6 h-6 animate-spin mx-auto mb-2 text-brand" />
                      Loading staff master...
                    </td>
                  </tr>
                ) : filteredEmployees.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-6 py-12 text-center text-text-muted">
                      No employees match your search criteria.
                    </td>
                  </tr>
                ) : (
                  filteredEmployees.map((emp) => (
                    <tr key={emp.id} className="hover:bg-surface-subtle/80">
                      <td className="px-6 py-4 font-mono font-medium text-text">{emp.employeeCode}</td>
                      <td className="px-6 py-4">
                        <div className="font-medium text-text">
                          {emp.user?.firstName} {emp.user?.lastName}
                        </div>
                        <div className="text-xs text-text-muted">{emp.user?.email}</div>
                      </td>
                      <td className="px-6 py-4">{emp.department?.name || 'General Clinical'}</td>
                      <td className="px-6 py-4">{emp.designation || 'Specialist'}</td>
                      <td className="px-6 py-4 text-xs">
                        {emp.joiningDate ? (
                          new Date(emp.joiningDate).toLocaleDateString('en-IN')
                        ) : (
                          <span className="text-warning-text font-medium">Not recorded</span>
                        )}
                      </td>
                      <td className="px-6 py-4 text-xs">
                        {Array.isArray(emp.credentials) && emp.credentials.length > 0 ? (
                          <span className="text-stable-text font-medium">{emp.credentials.length} on file</span>
                        ) : (
                          <span className="inline-flex px-2 py-0.5 rounded bg-warning-bg text-warning-text border border-warning-border font-medium">
                            Missing Credential
                          </span>
                        )}
                      </td>
                      <td className="px-6 py-4">
                        <span className={`px-2.5 py-1 rounded-full text-xs font-medium ${ emp.status ==='ACTIVE' ? 'bg-stable-bg text-stable-text' : 'bg-surface-subtle text-text'
                        }`}>
                          {emp.status}
                        </span>
                      </td>
                      <td className="px-6 py-4 text-right">
                        <button
                          onClick={() => {
                            setCredentialForm((prev) => ({ ...prev, employeeId: emp.id }));
                            setIsAddCredentialOpen(true);
                          }}
                          className="px-2.5 py-1 text-xs font-medium text-brand hover:bg-surface-subtle rounded"
                        >
                          + Add Credential
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: CREDENTIALS COMPLIANCE */}
      {activeTab === 'credentials' && (
        <div className="space-y-4">
          <div className="flex justify-between items-center bg-surface p-3 border border-border rounded-xl">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-text-muted uppercase">Compliance Filter:</span>
              <button
                onClick={() => setComplianceFilter('ALL')}
                className={`px-3 py-1 text-xs rounded-lg font-medium ${complianceFilter ==='ALL' ? 'bg-brand text-brand-foreground' : 'bg-surface-subtle text-text'}`}
              >
                All ({credentials.length})
              </button>
              <button
                onClick={() => setComplianceFilter('EXPIRING')}
                className={`px-3 py-1 text-xs rounded-lg font-medium ${complianceFilter ==='EXPIRING' ? 'bg-warning text-brand-foreground' : 'bg-surface-subtle text-text'}`}
              >
                Expiring &lt;90d
              </button>
              <button
                onClick={() => setComplianceFilter('EXPIRED')}
                className={`px-3 py-1 text-xs rounded-lg font-medium ${complianceFilter ==='EXPIRED' ? 'bg-critical text-brand-foreground' : 'bg-surface-subtle text-text'}`}
              >
                Expired
              </button>
              <button
                onClick={() => setComplianceFilter('VALID')}
                className={`px-3 py-1 text-xs rounded-lg font-medium ${complianceFilter ==='VALID' ? 'bg-stable text-brand-foreground' : 'bg-surface-subtle text-text'}`}
              >
                Fully Compliant
              </button>
            </div>
            <button
              onClick={() => setIsAddCredentialOpen(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-brand-foreground bg-brand rounded-lg hover:bg-brand-hover"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Credential
            </button>
          </div>

          <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
            <table className="w-full text-left text-sm text-text-muted">
              <thead className="bg-surface-subtle border-b border-border text-text-muted uppercase text-xs font-semibold">
                <tr>
                  <th className="px-6 py-4">Staff Member</th>
                  <th className="px-6 py-4">Credential Type</th>
                  <th className="px-6 py-4">License / Reg Number</th>
                  <th className="px-6 py-4">Issuing Authority</th>
                  <th className="px-6 py-4">Valid Until</th>
                  <th className="px-6 py-4">Compliance Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filteredCredentials.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-6 py-12 text-center text-text-muted">
                      No clinical credentials recorded matching this filter.
                    </td>
                  </tr>
                ) : (
                  filteredCredentials.map((cred) => (
                    <tr key={cred.id} className="hover:bg-surface-subtle/80">
                      <td className="px-6 py-4 font-medium text-text">
                        {cred.employeeName || `${cred.employee?.user?.firstName || ''} ${cred.employee?.user?.lastName || ''}`.trim() || '—'}
                        <span className="block text-xs font-normal text-text-muted font-mono">
                          {cred.employeeCode || cred.employee?.employeeCode}
                        </span>
                      </td>
                      <td className="px-6 py-4 font-semibold text-text">{cred.credentialType}</td>
                      <td className="px-6 py-4 font-mono text-text">{cred.registrationNumber || cred.credentialNumber || '—'}</td>
                      <td className="px-6 py-4">{cred.authority || cred.issuingAuthority || '—'}</td>
                      <td className="px-6 py-4 font-medium">
                        {cred.expiryDate || cred.validTo ? formatDateIN(cred.expiryDate || cred.validTo) : '—'}
                        {cred.daysUntilExpiry !== undefined && (
                          <span className="block text-xs text-text-muted font-normal">
                            {cred.daysUntilExpiry > 0 ? `${cred.daysUntilExpiry} days left` : 'Expired'}
                          </span>
                        )}
                      </td>
                      <td className="px-6 py-4">
                        {cred.isExpired ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-critical-bg text-critical-text">
                            <XCircle className="w-3.5 h-3.5" /> EXPIRED
                          </span>
                        ) : cred.isExpiringSoon ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-warning-bg text-warning-text">
                            <AlertTriangle className="w-3.5 h-3.5" /> EXPIRING SOON
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-stable-bg text-stable-text">
                            <CheckCircle2 className="w-3.5 h-3.5" /> VALID
                          </span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: ATTENDANCE */}
      {activeTab === 'attendance' && (
        <div className="space-y-4">
          <div className="flex justify-between items-center bg-surface p-3 border border-border rounded-xl">
            <div className="text-sm font-medium text-text">
              Biometric Clock-in Records & Shift Presence
            </div>
            <button
              onClick={() => setIsLogAttendanceOpen(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-brand-foreground bg-brand rounded-lg hover:bg-brand-hover"
            >
              <Plus className="w-3.5 h-3.5" />
              Log Biometric Punch
            </button>
          </div>

          <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
            <table className="w-full text-left text-sm text-text-muted">
              <thead className="bg-surface-subtle border-b border-border text-text-muted uppercase text-xs font-semibold">
                <tr>
                  <th className="px-6 py-4">Staff Member</th>
                  <th className="px-6 py-4">Date</th>
                  <th className="px-6 py-4">Check-In</th>
                  <th className="px-6 py-4">Check-Out</th>
                  <th className="px-6 py-4">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {attendance.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-6 py-12 text-center text-text-muted">
                      No attendance records logged for this cycle.
                    </td>
                  </tr>
                ) : (
                  attendance.map((att) => (
                    <tr key={att.id} className="hover:bg-surface-subtle/80">
                      <td className="px-6 py-4 font-medium text-text">
                        {att.employee?.user?.firstName} {att.employee?.user?.lastName}
                        <span className="block text-xs font-normal text-text-muted font-mono">
                          {att.employee?.employeeCode}
                        </span>
                      </td>
                      <td className="px-6 py-4">{formatDateIN(att.date)}</td>
                      <td className="px-6 py-4 font-mono text-stable-text">
                        {att.checkIn || att.checkInTime ? formatTimeIN(att.checkIn || att.checkInTime) : '—'}
                      </td>
                      <td className="px-6 py-4 font-mono text-text">
                        {att.checkOut || att.checkOutTime ? formatTimeIN(att.checkOut || att.checkOutTime) : 'Active'}
                      </td>
                      <td className="px-6 py-4">
                        <span className={`px-2.5 py-1 rounded-full text-xs font-medium ${ att.status ==='PRESENT' ? 'bg-stable-bg text-stable-text' :
                          att.status === 'LATE' ? 'bg-warning-bg text-warning-text' :
                          att.status === 'HALF_DAY' ? 'bg-info-bg text-info-text' :
                          'bg-critical-bg text-critical-text'
                        }`}>
                          {att.status}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: LEAVE REQUESTS */}
      {activeTab === 'leave' && (
        <div className="space-y-4">
          <div className="flex justify-between items-center bg-surface p-3 border border-border rounded-xl">
            <div className="text-sm font-medium text-text">
              Staff Leave Approvals & Absence Tracking
            </div>
            <button
              onClick={() => setIsRequestLeaveOpen(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-brand-foreground bg-brand rounded-lg hover:bg-brand-hover"
            >
              <Plus className="w-3.5 h-3.5" />
              Request Leave
            </button>
          </div>

          <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
            <table className="w-full text-left text-sm text-text-muted">
              <thead className="bg-surface-subtle border-b border-border text-text-muted uppercase text-xs font-semibold">
                <tr>
                  <th className="px-6 py-4">Staff Member</th>
                  <th className="px-6 py-4">Leave Type</th>
                  <th className="px-6 py-4">Duration</th>
                  <th className="px-6 py-4">Reason</th>
                  <th className="px-6 py-4">Status</th>
                  <th className="px-6 py-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {leaveRequests.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-6 py-12 text-center text-text-muted">
                      No leave applications submitted.
                    </td>
                  </tr>
                ) : (
                  leaveRequests.map((req) => (
                    <tr key={req.id} className="hover:bg-surface-subtle/80">
                      <td className="px-6 py-4 font-medium text-text">
                        {req.employee?.user?.firstName} {req.employee?.user?.lastName}
                        <span className="block text-xs font-normal text-text-muted font-mono">
                          {req.employee?.employeeCode}
                        </span>
                      </td>
                      <td className="px-6 py-4 font-semibold text-text">{req.leaveType}</td>
                      <td className="px-6 py-4 text-xs font-medium">
                        {formatDateIN(req.startDate)} &rarr; {formatDateIN(req.endDate)}
                      </td>
                      <td className="px-6 py-4 text-text-muted max-w-xs truncate">{req.reason || '—'}</td>
                      <td className="px-6 py-4">
                        <span className={`px-2.5 py-1 rounded-full text-xs font-medium ${ req.status ==='APPROVED' ? 'bg-stable-bg text-stable-text' :
                          req.status === 'REJECTED' ? 'bg-critical-bg text-critical-text' :
                          'bg-warning-bg text-warning-text'
                        }`}>
                          {req.status}
                        </span>
                      </td>
                      <td className="px-6 py-4 text-right">
                        {req.status === 'PENDING' && (
                          <div className="flex items-center justify-end gap-2">
                            <button
                              onClick={() => handleReviewLeave(req.id, 'APPROVED')}
                              className="px-2.5 py-1 text-xs font-medium text-stable-text bg-stable-bg hover:bg-stable-bg rounded"
                            >
                              Approve
                            </button>
                            <button
                              onClick={() => handleReviewLeave(req.id, 'REJECTED')}
                              className="px-2.5 py-1 text-xs font-medium text-critical-text bg-critical-bg hover:bg-critical-bg rounded"
                            >
                              Reject
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: PAYROLL */}
      {activeTab === 'payroll' && (
        <div className="space-y-6">
          <div className="flex justify-between items-center bg-surface p-4 border border-border rounded-xl">
            <div>
              <h2 className="text-base font-bold text-text">Hospital Payroll Processing</h2>
              <p className="text-xs text-text-muted">Calculate monthly salaries, deductions, and generate payslips</p>
            </div>
            <button
              onClick={() => setIsRunPayrollOpen(true)}
              className="flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-brand-foreground bg-brand rounded-lg hover:bg-brand-hover shadow-sm"
            >
              <Banknote className="w-4 h-4" />
              Run Payroll Cycle
            </button>
          </div>

          {/* Payroll Periods List */}
          <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
            <div className="p-4 border-b border-border font-semibold text-sm text-text">
              Processed Payroll Cycles
            </div>
            <div className="overflow-x-auto">
            <table className="w-full text-left text-sm text-text-muted">
              <thead className="bg-surface-subtle border-b border-border text-text-muted uppercase text-xs font-semibold">
                <tr>
                  <th className="px-6 py-4">Period</th>
                  <th className="px-6 py-4">Total Gross</th>
                  <th className="px-6 py-4">Total Deductions</th>
                  <th className="px-6 py-4">Net Payout</th>
                  <th className="px-6 py-4">Status</th>
                  <th className="px-6 py-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {payrollPeriods.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-6 py-12 text-center text-text-muted">
                      No payroll cycles processed yet. Click &quot;Run Payroll Cycle&quot; to calculate this month.
                    </td>
                  </tr>
                ) : (
                  payrollPeriods.map((period) => (
                    <tr key={period.id} className="hover:bg-surface-subtle/80">
                      <td className="px-6 py-4 font-bold text-text">
                        Month {period.month} / {period.year}
                      </td>
                      <td className="px-6 py-4 font-mono font-medium">₹{Number(period.totalGross).toLocaleString()}</td>
                      <td className="px-6 py-4 font-mono text-critical">₹{Number(period.totalDeductions).toLocaleString()}</td>
                      <td className="px-6 py-4 font-mono font-bold text-stable">₹{Number(period.totalNet).toLocaleString()}</td>
                      <td className="px-6 py-4">
                        <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-stable-bg text-stable-text">
                          {period.status}
                        </span>
                      </td>
                      <td className="px-6 py-4 text-right space-x-2">
                        {period.status === 'FINALIZED' && (
                          <button
                            type="button"
                            onClick={async () => {
                              await hrApi.approvePayrollPeriod(period.id);
                              loadData();
                            }}
                            className="px-2.5 py-1 text-xs font-semibold rounded bg-surface-subtle text-text hover:bg-surface-raised border border-border"
                          >
                            Approve
                          </button>
                        )}
                        {period.status === 'APPROVED' && (
                          <button
                            type="button"
                            onClick={async () => {
                              await hrApi.payPayrollPeriod(period.id, `BANK-${period.year}-${period.month}`);
                              loadData();
                            }}
                            className="px-2.5 py-1 text-xs font-semibold rounded bg-brand text-brand-foreground hover:bg-brand-hover"
                          >
                            Mark Paid
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
            </div>
          </div>

          {/* Payslips table */}
          {payslips.length > 0 && (
            <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
              <div className="p-4 border-b border-border font-semibold text-sm text-text">
                Generated Employee Payslips
              </div>
              <div className="overflow-x-auto">
              <table className="w-full text-left text-sm text-text-muted">
                <thead className="bg-surface-subtle border-b border-border text-text-muted uppercase text-xs font-semibold">
                  <tr>
                    <th className="px-6 py-4">Employee</th>
                    <th className="px-6 py-4">Basic Pay</th>
                    <th className="px-6 py-4">Allowances</th>
                    <th className="px-6 py-4">Deductions</th>
                    <th className="px-6 py-4">Net Salary</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {payslips.map((slip) => (
                    <tr key={slip.id} className="hover:bg-surface-subtle/80">
                      <td className="px-6 py-4 font-medium text-text">
                        {slip.employee?.user?.firstName} {slip.employee?.user?.lastName}
                        <span className="block text-xs font-normal text-text-muted font-mono">
                          {slip.employee?.employeeCode}
                        </span>
                      </td>
                      <td className="px-6 py-4 font-mono">₹{Number(slip.basicPay ?? slip.basicSalary ?? 0).toLocaleString()}</td>
                      <td className="px-6 py-4 font-mono text-stable">+₹{Number(slip.totalAllowances ?? slip.allowances ?? 0).toLocaleString()}</td>
                      <td className="px-6 py-4 font-mono text-critical">-₹{Number(slip.totalDeductions ?? slip.deductions ?? 0).toLocaleString()}</td>
                      <td className="px-6 py-4 font-mono font-bold text-text">₹{Number(slip.netPay ?? slip.netSalary ?? 0).toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* NEW STAFF LOGIN (shown once) */}
      <Dialog
        isOpen={Boolean(newLogin)}
        onClose={() => setNewLogin(null)}
        title="Login for the new staff member"
        maxWidth="sm"
        footer={
          <Button type="button" variant="primary" size="sm" onClick={() => setNewLogin(null)}>
            I have noted it
          </Button>
        }
      >
        {newLogin && (
          <div className="space-y-3 text-sm text-text">
            <p>
              Give this temporary password to {newLogin.name}. It will not be shown again. They choose their own
              password at the first login.
            </p>
            <dl className="rounded-lg border border-border bg-surface-subtle p-3 space-y-2">
              <div>
                <dt className="text-xs text-text-muted">Email</dt>
                <dd className="break-all">{newLogin.email}</dd>
              </div>
              <div>
                <dt className="text-xs text-text-muted">Temporary password</dt>
                <dd className="font-mono text-base select-all">{newLogin.password}</dd>
              </div>
            </dl>
            <p className="text-xs text-text-muted">
              A role must still be given in Users &amp; Roles before they can open any screen.
            </p>
          </div>
        )}
      </Dialog>

      {/* MODAL 1: ADD EMPLOYEE */}
      {isAddEmployeeOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-4">
          <div className="bg-surface rounded-xl shadow-xl w-full max-w-md p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <h2 className="text-lg font-bold text-text">Register Staff Member</h2>
            <form onSubmit={handleCreateEmployee} className="space-y-3">
              {modalError && (
                <div className="p-2.5 rounded-lg bg-critical-bg border border-critical-border text-critical-text text-xs">
                  {modalError}
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-text">First Name</label>
                  <input
                    type="text"
                    required
                    value={employeeForm.firstName}
                    onChange={(e) => setEmployeeForm({ ...employeeForm, firstName: e.target.value })}
                    className="w-full px-3 py-1.5 text-sm border rounded-lg focus:ring-2 focus:ring-brand"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-text">Last Name</label>
                  <input
                    type="text"
                    required
                    value={employeeForm.lastName}
                    onChange={(e) => setEmployeeForm({ ...employeeForm, lastName: e.target.value })}
                    className="w-full px-3 py-1.5 text-sm border rounded-lg focus:ring-2 focus:ring-brand"
                  />
                </div>
              </div>

              <div>
                <label className="text-xs font-semibold text-text">Work Email</label>
                <input
                  type="email"
                  required
                  value={employeeForm.email}
                  onChange={(e) => setEmployeeForm({ ...employeeForm, email: e.target.value })}
                  className="w-full px-3 py-1.5 text-sm border rounded-lg focus:ring-2 focus:ring-brand"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-text">Department</label>
                  <select
                    value={employeeForm.departmentId}
                    onChange={(e) => setEmployeeForm({ ...employeeForm, departmentId: e.target.value })}
                    className="w-full px-3 py-1.5 text-sm border rounded-lg focus:ring-2 focus:ring-brand bg-surface text-text"
                  >
                    <option value="">General / Unassigned</option>
                    {departments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-xs font-semibold text-text">Designation</label>
                  <input
                    type="text"
                    required
                    value={employeeForm.designation}
                    onChange={(e) => setEmployeeForm({ ...employeeForm, designation: e.target.value })}
                    className="w-full px-3 py-1.5 text-sm border rounded-lg focus:ring-2 focus:ring-brand"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={isSubmittingModal}
                  onClick={() => setIsAddEmployeeOpen(false)}
                  className="px-4 py-2 text-sm text-text-muted hover:bg-surface-subtle rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingModal}
                  className="px-4 py-2 text-sm font-semibold text-brand-foreground bg-brand hover:bg-brand-hover rounded-lg shadow disabled:opacity-50"
                >
                  {isSubmittingModal ? 'Saving...' : 'Save Profile'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: ADD CREDENTIAL */}
      {isAddCredentialOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-4">
          <div className="bg-surface rounded-xl shadow-xl w-full max-w-md p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <h2 className="text-lg font-bold text-text">Record Professional Credential</h2>
            <form onSubmit={handleAddCredential} className="space-y-3">
              <div>
                <label className="text-xs font-semibold text-text">Staff Member</label>
                <Select
                  required
                  value={credentialForm.employeeId}
                  onChange={(e) => setCredentialForm({ ...credentialForm, employeeId: e.target.value })}
                  className="w-full px-3 py-1.5 text-sm border rounded-lg focus:ring-2 focus:ring-brand"
                >
                  <option value="">Select Employee...</option>
                  {employees.map((emp) => (
                    <option key={emp.id} value={emp.id}>
                      {emp.user?.firstName} {emp.user?.lastName} ({emp.employeeCode})
                    </option>
                  ))}
                </Select>
              </div>

              <div>
                <label className="text-xs font-semibold text-text">Credential Type</label>
                <Select
                  value={credentialForm.credentialType}
                  onChange={(e) => setCredentialForm({ ...credentialForm, credentialType: e.target.value })}
                  className="w-full px-3 py-1.5 text-sm border rounded-lg focus:ring-2 focus:ring-brand"
                >
                  <option value="LICENSE">State Medical License (MD/MBBS)</option>
                  <option value="REGISTRATION">Nursing Board Registration (RN)</option>
                  <option value="DEGREE">Academic / Clinical Degree</option>
                  <option value="BOARD_CERTIFICATION">Specialty Board Certification</option>
                  <option value="BLS_ACLS">ACLS / BLS Certificate</option>
                </Select>
              </div>

              <div>
                <label className="text-xs font-semibold text-text">License / Registration Number</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. MED-2024-99881"
                  value={credentialForm.credentialNumber}
                  onChange={(e) => setCredentialForm({ ...credentialForm, credentialNumber: e.target.value })}
                  className="w-full px-3 py-1.5 text-sm border rounded-lg focus:ring-2 focus:ring-brand"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-text">Issuing Authority</label>
                <input
                  type="text"
                  required
                  value={credentialForm.issuingAuthority}
                  onChange={(e) => setCredentialForm({ ...credentialForm, issuingAuthority: e.target.value })}
                  className="w-full px-3 py-1.5 text-sm border rounded-lg focus:ring-2 focus:ring-brand"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-text">Valid From</label>
                  <DateInput
                    required
                    value={credentialForm.validFrom}
                    onChange={(e) => setCredentialForm({ ...credentialForm, validFrom: e.target.value })}
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-text">Valid Until (Expiry)</label>
                  <DateInput
                    required
                    value={credentialForm.validTo}
                    onChange={(e) => setCredentialForm({ ...credentialForm, validTo: e.target.value })}
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsAddCredentialOpen(false)}
                  className="px-4 py-2 text-sm text-text-muted hover:bg-surface-subtle rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-sm font-semibold text-brand-foreground bg-brand hover:bg-brand-hover rounded-lg shadow"
                >
                  Save Credential
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 3: LOG ATTENDANCE */}
      {isLogAttendanceOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-4">
          <div className="bg-surface rounded-xl shadow-xl w-full max-w-md p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <h2 className="text-lg font-bold text-text">Biometric Clock-in Manual Entry</h2>
            <form onSubmit={handleLogAttendance} className="space-y-3">
              <div>
                <label className="text-xs font-semibold text-text">Staff Member</label>
                <Select
                  required
                  value={attendanceForm.employeeId}
                  onChange={(e) => setAttendanceForm({ ...attendanceForm, employeeId: e.target.value })}
                  className="w-full px-3 py-1.5 text-sm border rounded-lg focus:ring-2 focus:ring-brand"
                >
                  <option value="">Select Employee...</option>
                  {employees.map((emp) => (
                    <option key={emp.id} value={emp.id}>
                      {emp.user?.firstName} {emp.user?.lastName} ({emp.employeeCode})
                    </option>
                  ))}
                </Select>
              </div>

              <div>
                <label className="text-xs font-semibold text-text">Date</label>
                <DateInput
                  required
                  value={attendanceForm.date}
                  onChange={(e) => setAttendanceForm({ ...attendanceForm, date: e.target.value })}
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-text">Check-In Time</label>
                  <input
                    type="time"
                    required
                    value={attendanceForm.checkInTime}
                    onChange={(e) => setAttendanceForm({ ...attendanceForm, checkInTime: e.target.value })}
                    className="w-full px-3 py-1.5 text-sm border rounded-lg"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-text">Check-Out Time</label>
                  <input
                    type="time"
                    value={attendanceForm.checkOutTime}
                    onChange={(e) => setAttendanceForm({ ...attendanceForm, checkOutTime: e.target.value })}
                    className="w-full px-3 py-1.5 text-sm border rounded-lg"
                  />
                </div>
              </div>

              <div>
                <label className="text-xs font-semibold text-text">Status</label>
                <Select
                  value={attendanceForm.status}
                  onChange={(e) => setAttendanceForm({ ...attendanceForm, status: e.target.value })}
                  className="w-full px-3 py-1.5 text-sm border rounded-lg"
                >
                  <option value="PRESENT">PRESENT</option>
                  <option value="LATE">LATE</option>
                  <option value="HALF_DAY">HALF_DAY</option>
                  <option value="ABSENT">ABSENT</option>
                </Select>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsLogAttendanceOpen(false)}
                  className="px-4 py-2 text-sm text-text-muted hover:bg-surface-subtle rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-sm font-semibold text-brand-foreground bg-brand hover:bg-brand-hover rounded-lg shadow"
                >
                  Log Punch
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 4: REQUEST LEAVE */}
      {isRequestLeaveOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-4">
          <div className="bg-surface rounded-xl shadow-xl w-full max-w-md p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <h2 className="text-lg font-bold text-text">Submit Leave Application</h2>
            <form onSubmit={handleSubmitLeave} className="space-y-3">
              <div>
                <label className="text-xs font-semibold text-text">Staff Member</label>
                <Select
                  required
                  value={leaveForm.employeeId}
                  onChange={(e) => setLeaveForm({ ...leaveForm, employeeId: e.target.value })}
                  className="w-full px-3 py-1.5 text-sm border rounded-lg"
                >
                  <option value="">Select Employee...</option>
                  {employees.map((emp) => (
                    <option key={emp.id} value={emp.id}>
                      {emp.user?.firstName} {emp.user?.lastName} ({emp.employeeCode})
                    </option>
                  ))}
                </Select>
              </div>

              <div>
                <label className="text-xs font-semibold text-text">Leave Type</label>
                <Select
                  value={leaveForm.leaveType}
                  onChange={(e) => setLeaveForm({ ...leaveForm, leaveType: e.target.value })}
                  className="w-full px-3 py-1.5 text-sm border rounded-lg"
                >
                  <option value="CASUAL">Casual Leave</option>
                  <option value="SICK">Medical / Sick Leave</option>
                  <option value="EARNED">Earned / Privilege Leave</option>
                  <option value="MATERNITY">Maternity Leave</option>
                  <option value="COMPENSATORY">Compensatory Off</option>
                </Select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-text">Start Date</label>
                  <DateInput
                    required
                    value={leaveForm.startDate}
                    onChange={(e) => setLeaveForm({ ...leaveForm, startDate: e.target.value })}
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-text">End Date</label>
                  <DateInput
                    required
                    value={leaveForm.endDate}
                    onChange={(e) => setLeaveForm({ ...leaveForm, endDate: e.target.value })}
                  />
                </div>
              </div>

              <div>
                <label className="text-xs font-semibold text-text">Reason</label>
                <textarea
                  rows={2}
                  value={leaveForm.reason}
                  onChange={(e) => setLeaveForm({ ...leaveForm, reason: e.target.value })}
                  className="w-full px-3 py-1.5 text-sm border rounded-lg"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsRequestLeaveOpen(false)}
                  className="px-4 py-2 text-sm text-text-muted hover:bg-surface-subtle rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-sm font-semibold text-brand-foreground bg-brand hover:bg-brand-hover rounded-lg shadow"
                >
                  Submit Application
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 5: RUN PAYROLL */}
      {isRunPayrollOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-4">
          <div className="bg-surface rounded-xl shadow-xl w-full max-w-sm p-6 space-y-4">
            <h2 className="text-lg font-bold text-text">Run Payroll Processing</h2>
            <p className="text-xs text-text-muted">
              This will calculate salaries for all active employees based on duty attendance, generate payslips, and record payroll period liabilities.
            </p>
            <form onSubmit={handleRunPayroll} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-text">Month</label>
                  <input
                    type="number"
                    min="1"
                    max="12"
                    required
                    value={payrollForm.month}
                    onChange={(e) => setPayrollForm({ ...payrollForm, month: parseInt(e.target.value, 10) })}
                    className="w-full px-3 py-1.5 text-sm border rounded-lg"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-text">Year</label>
                  <input
                    type="number"
                    min="2020"
                    max="2030"
                    required
                    value={payrollForm.year}
                    onChange={(e) => setPayrollForm({ ...payrollForm, year: parseInt(e.target.value, 10) })}
                    className="w-full px-3 py-1.5 text-sm border rounded-lg"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsRunPayrollOpen(false)}
                  className="px-4 py-2 text-sm text-text-muted hover:bg-surface-subtle rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-sm font-semibold text-brand-foreground bg-brand hover:bg-brand-hover rounded-lg shadow"
                >
                  Execute Payroll
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
