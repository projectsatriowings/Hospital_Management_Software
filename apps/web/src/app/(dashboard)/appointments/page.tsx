'use client';
import { VitalsWorkflowPanel } from '@/components/vitals/VitalsWorkflowPanel';

import React, { useState, useEffect, useMemo, useCallback, useRef, Suspense } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
  DataTable,
  Button,
  DateInput,
  Input,
  Select,
  Badge,
  Dialog,
  EmptyState,
  ErrorState,
  TableSkeletonRows,
  ToastContainer,
} from '@enterprise-hms/ui';
import type { ToastMessage, ToastVariant } from '@enterprise-hms/ui';
import {
  Calendar,
  Clock,
  RotateCcw,
  UserCheck,
  XCircle,
  Eye,
  LayoutList,
  CalendarDays,
  AlertTriangle,
  CheckCircle2,
} from 'lucide-react';
import { ColumnDef } from '@tanstack/react-table';
import { authApi, schedulingApi, patientsApi, branchesApi, invalidateClientGetCache } from '@/lib/api';
import { usePermissions } from '@/lib/permissions';
import { validateDateRange } from '@/lib/validation';
import { formatDateIN, formatTimeIN, parseDateInputIN } from '@/lib/dateFormat';
import { PatientPicker, SelectedPatient } from '@/components/PatientPicker';
import { DoctorAvailabilityDialog } from '@/components/DoctorAvailabilityDialog';

interface AppointmentRecord {
  id: string;
  patientId: string;
  doctorId: string;
  departmentId: string;
  branchId: string;
  appointmentDate: string;
  startTime: string;
  endTime: string;
  type: string;
  status: string;
  reason?: string;
  notes?: string;
  patient: {
    id: string;
    mrn: string;
    firstName: string;
    lastName: string;
    mobile?: string;
  };
  doctor: {
    id: string;
    specialization?: string;
    user: {
      firstName: string;
      lastName: string;
    };
  };
  department?: {
    name: string;
  };
  branch?: {
    name: string;
  };
  queues?: Array<{
    id: string;
    queueNumber: string;
    status: string;
  }>;
}

interface SlotItem {
  startTime: string;
  endTime: string;
  status: 'AVAILABLE' | 'BOOKED' | 'OVERBOOKING_AVAILABLE';
  bookedCount: number;
  isAvailable?: boolean;
  isPast?: boolean;
}

// Calendar date in hospital IST timezone
function localDateStr(d: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

function currentIstHm(offsetMins = 5): string {
  const d = new Date(Date.now() + offsetMins * 60_000);
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
}

function isSlotSelectable(s: SlotItem): boolean {
  return s.isAvailable !== false && s.status !== 'BOOKED' && !s.isPast;
}

function toLocalIso(dateStr: string, hm: string): string {
  const d = new Date(`${dateStr}T${hm}:00+05:30`);
  return Number.isNaN(d.getTime()) ? `${dateStr}T${hm}:00.000Z` : d.toISOString();
}

function hasPerm(perms: string[], roles: string[], target: string): boolean {
  if (
    roles.includes('System Administrator') ||
    roles.includes('Super Admin') ||
    perms.includes('*')
  ) {
    return true;
  }
  const prefix = target.split('.')[0];
  return perms.includes(target) || perms.includes(`${prefix}.*`);
}

function AppointmentsContent() {
  const searchParams = useSearchParams();
  const preselectedPatientId = searchParams.get('patientId');

  const [appointments, setAppointments] = useState<AppointmentRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
    nextHref?: string;
    nextLabel?: string;
  } | null>(null);

  // Permissions (hydrated synchronously from session and refreshed from /auth/me)
  const { can } = usePermissions();
  const canCreate = can('scheduling.appointments.create');
  const canUpdate = can('scheduling.appointments.update');
  const canCheckIn = can('scheduling.queue.manage');
  const canManageSchedules = can('scheduling.schedules.manage');
  const [isAvailabilityOpen, setIsAvailabilityOpen] = useState(false);
  const [slotMessage, setSlotMessage] = useState<string | null>(null);
  const [mastersLoaded, setMastersLoaded] = useState(false);

  // View & Filters
  const [viewMode, setViewMode] = useState<'list' | 'calendar'>('list');
  const [dateFilter, setDateFilter] = useState('');
  const [dateFilterError, setDateFilterError] = useState<string | null>(null);
  const [bookDateError, setBookDateError] = useState<string | null>(null);
  const [rescheduleDateError, setRescheduleDateError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState(() => searchParams.get('status') || '');
  const [doctorFilter, setDoctorFilter] = useState('');
  const [branchFilter, setBranchFilter] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [searchFilter, setSearchFilter] = useState('');

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearchFilter(searchInput.trim());
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // Modals
  const [isBookOpen, setIsBookOpen] = useState(false);
  const [isRescheduleOpen, setIsRescheduleOpen] = useState(false);
  const [isCancelOpen, setIsCancelOpen] = useState(false);
  const [isDetailOpen, setIsDetailOpen] = useState(false);
  const [selectedAppointment, setSelectedAppointment] = useState<AppointmentRecord | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);

  // Dynamic clinical masters
  const [doctorsList, setDoctorsList] = useState<
    Array<{ id: string; name: string; departmentId?: string; branchId?: string }>
  >([]);
  const [departmentsList, setDepartmentsList] = useState<Array<{ id: string; name: string; code?: string; branchId?: string }>>([]);
  const [branchesList, setBranchesList] = useState<Array<{ id: string; displayName: string }>>([]);

  // Slots for booking & rescheduling
  const [bookSlots, setBookSlots] = useState<SlotItem[]>([]);
  const [loadingBookSlots, setLoadingBookSlots] = useState(false);
  const [bookStartHm, setBookStartHm] = useState(() => currentIstHm(5));
  const [bookEndHm, setBookEndHm] = useState(() => currentIstHm(20));

  const [rescheduleSlots, setRescheduleSlots] = useState<SlotItem[]>([]);
  const [loadingRescheduleSlots, setLoadingRescheduleSlots] = useState(false);

  // Forms
  const [selectedPatient, setSelectedPatient] = useState<SelectedPatient | null>(null);
  const todayStr = localDateStr();
  const [bookForm, setBookForm] = useState({
    patientId: preselectedPatientId || '',
    doctorId: '',
    departmentId: '',
    branchId: '',
    appointmentDate: todayStr,
    startTime: `${todayStr}T09:00:00.000Z`,
    endTime: `${todayStr}T09:15:00.000Z`,
    type: 'NEW',
    reason: '',
  });

  const [rescheduleDate, setRescheduleDate] = useState(todayStr);
  const [rescheduleStartTime, setRescheduleStartTime] = useState('');
  const [rescheduleEndTime, setRescheduleEndTime] = useState('');
  const [rescheduleStartHm, setRescheduleStartHm] = useState('10:00');
  const [rescheduleEndHm, setRescheduleEndHm] = useState('10:15');
  const [rescheduleReason, setRescheduleReason] = useState('');

  const [cancelReason, setCancelReason] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [checkingInId, setCheckingInId] = useState<string | null>(null);
  const checkInLockRef = useRef(false);
  const loadSeqRef = useRef(0);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const showToast = useCallback((title: string, description?: string, variant: ToastVariant = 'info') => {
    const id = `toast-${Date.now().toString(36)}-${typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID().slice(0, 6) : '0'}`;
    setToasts((prev) => [...prev, { id, title, description, variant }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [isDoctorOnly, setIsDoctorOnly] = useState(false);

  useEffect(() => {
    authApi
      .getMe()
      .then((res: any) => {
        // Role names are stored with spaces ("Hospital Admin")
        const upperRoles = (res?.data?.roles || []).map((r: string) => String(r).toUpperCase().replace(/\s+/g, '_'));
        setIsDoctorOnly(
          upperRoles.includes('DOCTOR') &&
            !upperRoles.includes('HOSPITAL_ADMIN') &&
            !upperRoles.includes('SYSTEM_ADMINISTRATOR') &&
            !upperRoles.includes('SUPER_ADMIN') &&
            !upperRoles.includes('RECEPTIONIST')
        );
      })
      .catch(() => {});
  }, []);
  const [availabilityModal, setAvailabilityModal] = useState<{ apt: AppointmentRecord; data: any } | null>(null);
  const [doctorLeaves, setDoctorLeaves] = useState<any[]>([]);

  useEffect(() => {
    schedulingApi
      .getDoctorLeaves()
      .then((res: any) => setDoctorLeaves(res?.data || []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    async function loadMasters() {
      try {
        const [docsRes, deptsRes, branchesRes] = await Promise.all([
          schedulingApi.getDoctors().catch(() => ({ data: [] })),
          schedulingApi.getDepartments().catch(() => ({ data: [] })),
          branchesApi.getAllowedBranches().catch(() => ({ data: [] })),
        ]);
        if (docsRes?.data) setDoctorsList(docsRes.data);
        if (deptsRes?.data) setDepartmentsList(deptsRes.data);
        if (branchesRes?.data) setBranchesList(branchesRes.data);

        const firstDoc = docsRes?.data?.[0];
        const depts: Array<{ id: string; name: string; code?: string; branchId?: string }> = deptsRes?.data || [];
        const genMed =
          depts.find((d) => String(d.code || '').toUpperCase() === 'GEN') ||
          depts.find((d) => String(d.name || '').toLowerCase().includes('general medicine'));
        setBookForm((prev) => ({
          ...prev,
          doctorId: prev.doctorId || firstDoc?.id || '',
          departmentId: prev.departmentId || firstDoc?.departmentId || genMed?.id || depts[0]?.id || '',
          branchId: prev.branchId || firstDoc?.branchId || branchesRes?.data?.[0]?.id || '',
        }));
      } catch {
      } finally {
        setMastersLoaded(true);
      }
    }
    loadMasters();
  }, []);

  useEffect(() => {
    if (!preselectedPatientId) return;
    let active = true;
    setBookForm((prev) => ({ ...prev, patientId: preselectedPatientId }));
    setIsBookOpen(true);
    patientsApi
      .get(preselectedPatientId)
      .then((res) => {
        if (!active) return;
        if (res?.data) {
          setSelectedPatient(res.data);
          setBookForm((prev) => ({ ...prev, patientId: res.data.id }));
        }
      })
      .catch((err: any) => {
        if (!active) return;
        setModalError(err?.message || 'Could not load preselected patient details. You can search below.');
      });
    return () => {
      active = false;
    };
  }, [preselectedPatientId]);

  // Fetch available slots when booking modal is open and doctor/date changes
  useEffect(() => {
    if (!isBookOpen || !bookForm.doctorId) return;
    const normalizedDate = parseDateInputIN(bookForm.appointmentDate);
    if (!bookForm.appointmentDate || !normalizedDate) {
      setLoadingBookSlots(false);
      setBookSlots([]);
      setBookForm((prev) =>
        prev.startTime || prev.endTime ? { ...prev, startTime: '', endTime: '' } : prev
      );
      setSlotMessage(
        bookDateError ||
          (bookForm.appointmentDate
            ? 'Enter a valid date (DD/MM/YYYY).'
            : 'Enter an appointment date (DD/MM/YYYY) to view slots.')
      );
      return;
    }
    let active = true;
    setLoadingBookSlots(true);
    setBookSlots([]);
    setBookForm((prev) =>
      prev.startTime || prev.endTime ? { ...prev, startTime: '', endTime: '' } : prev
    );
    setSlotMessage(null);
    schedulingApi
      .getSlots(bookForm.doctorId, normalizedDate, bookForm.branchId || undefined)
      .then((res: any) => {
        if (!active) return;
        const slots: SlotItem[] = res?.data || [];
        setBookSlots(slots);
        setSlotMessage(
          slots.length === 0
            ? res?.message || 'No slots are available on this date.'
            : slots.some(isSlotSelectable)
            ? null
            : 'All slots for this date are taken or already past.'
        );
        const firstAvailable = slots.find(isSlotSelectable);
        setBookForm((prev) => ({
          ...prev,
          startTime: firstAvailable?.startTime || '',
          endTime: firstAvailable?.endTime || '',
        }));
      })
      .catch(() => {
        if (active) {
          setBookSlots([]);
          setSlotMessage('Could not load slots. Please try again.');
        }
      })
      .finally(() => {
        if (active) setLoadingBookSlots(false);
      });
    return () => {
      active = false;
    };
  }, [isBookOpen, bookForm.doctorId, bookForm.appointmentDate, bookForm.branchId, bookDateError]);

  // Fetch slots for reschedule modal
  useEffect(() => {
    if (!isRescheduleOpen || !selectedAppointment?.doctorId) return;
    const normalizedDate = parseDateInputIN(rescheduleDate);
    if (!rescheduleDate || !normalizedDate) {
      setLoadingRescheduleSlots(false);
      setRescheduleSlots([]);
      setRescheduleStartTime('');
      setRescheduleEndTime('');
      return;
    }
    let active = true;
    setLoadingRescheduleSlots(true);
    setRescheduleSlots([]);
    setRescheduleStartTime('');
    setRescheduleEndTime('');
    schedulingApi
      .getSlots(
        selectedAppointment.doctorId,
        normalizedDate,
        selectedAppointment.branchId || undefined
      )
      .then((res: any) => {
        if (!active) return;
        const slots: SlotItem[] = res?.data || [];
        setRescheduleSlots(slots);
        const currentMatch = slots.find(
          (s) => s.startTime === selectedAppointment.startTime && isSlotSelectable(s)
        );
        const firstAvail = currentMatch || slots.find(isSlotSelectable);
        setRescheduleStartTime(firstAvail?.startTime || '');
        setRescheduleEndTime(firstAvail?.endTime || '');
      })
      .catch(() => {
        if (active) setRescheduleSlots([]);
      })
      .finally(() => {
        if (active) setLoadingRescheduleSlots(false);
      });
    return () => {
      active = false;
    };
  }, [isRescheduleOpen, selectedAppointment, rescheduleDate]);

  const loadAbortRef = React.useRef<AbortController | null>(null);

  const loadAppointments = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    loadAbortRef.current?.abort();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    loadAbortRef.current = controller;
    try {
      setLoading(true);
      setError(null);
      const res = await schedulingApi.getAppointments({
        date: dateFilter || undefined,
        status: statusFilter || undefined,
        doctorId: doctorFilter || undefined,
        branchId: branchFilter || undefined,
        search: searchFilter || undefined,
      });
      if (seq !== loadSeqRef.current || controller?.signal.aborted) return;
      setAppointments(res.data || []);
    } catch (err: any) {
      if (seq !== loadSeqRef.current || controller?.signal.aborted) return;
      setError(err.message || 'Failed to load appointments');
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [dateFilter, statusFilter, doctorFilter, branchFilter, searchFilter]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadAppointments();
    }, dateFilter ? 180 : 0);
    return () => clearTimeout(timer);
  }, [loadAppointments, dateFilter]);

  const handleBook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setModalError(null);

    const patientId = selectedPatient?.id || bookForm.patientId;
    if (!patientId) {
      setModalError('Please search and select an authorized patient.');
      return;
    }
    if (!bookForm.doctorId || !bookForm.departmentId || !bookForm.branchId) {
      setModalError('Branch, department, and doctor are required.');
      return;
    }

    const normalizedBookDate = parseDateInputIN(bookForm.appointmentDate);
    if (bookDateError || !normalizedBookDate) {
      setModalError(bookDateError || 'Please enter a valid appointment date (DD/MM/YYYY).');
      return;
    }

    const hasSelectableSlot = bookSlots.some(isSlotSelectable);
    if (bookSlots.length === 0 && bookForm.type !== 'WALK_IN') {
      setModalError(slotMessage || 'No slots are available on this date. Choose another date.');
      return;
    }
    if (bookSlots.length > 0 && (bookForm.type !== 'WALK_IN' || hasSelectableSlot)) {
      if (bookForm.type !== 'WALK_IN' || bookForm.startTime) {
        const chosenSlot = bookSlots.find((s) => s.startTime === bookForm.startTime);
        if (!chosenSlot || !isSlotSelectable(chosenSlot)) {
          setModalError('Please select an available consultation slot.');
          return;
        }
      }
    }

    const useCustomWalkInTime = bookForm.type === 'WALK_IN' && !bookForm.startTime;
    const startIso =
      bookSlots.length > 0 && !useCustomWalkInTime
        ? bookForm.startTime
        : toLocalIso(normalizedBookDate, bookStartHm);
    const endIso =
      bookSlots.length > 0 && !useCustomWalkInTime
        ? bookForm.endTime
        : toLocalIso(normalizedBookDate, bookEndHm);

    if (localDateStr(new Date(startIso)) !== normalizedBookDate) {
      setModalError('Selected time slot does not match the chosen appointment date. Please pick a slot for that date.');
      return;
    }

    const rangeErr = validateDateRange(startIso, endIso);
    if (rangeErr) {
      setModalError(rangeErr);
      return;
    }
    if (
      bookForm.type !== 'WALK_IN' &&
      new Date(startIso).getTime() < Date.now() - 5 * 60 * 1000
    ) {
      setModalError('Appointment date/time cannot be in the past.');
      return;
    }

    try {
      setIsSubmitting(true);
      const bookRes = await schedulingApi.bookAppointment({
        patientId,
        doctorId: bookForm.doctorId,
        departmentId: bookForm.departmentId,
        branchId: bookForm.branchId,
        appointmentDate: normalizedBookDate,
        startTime: startIso,
        endTime: endIso,
        type: bookForm.type,
        reason: bookForm.reason.trim() || undefined,
      });

      const createdAppt = bookRes?.data;
      if (createdAppt?.id) {
        setAppointments((prev) => [createdAppt, ...prev.filter((a) => a.id !== createdAppt.id)]);
      }

      setIsBookOpen(false);
      setSelectedPatient(null);
      setBookForm((prev) => ({ ...prev, patientId: '', reason: '' }));
      if (preselectedPatientId && typeof window !== 'undefined') {
        window.history.replaceState(null, '', window.location.pathname);
      }
      setFeedback({ type: 'success', message: 'Appointment booked successfully.' });
      showToast('Appointment booked', 'Appointment booked successfully.', 'success');
      invalidateClientGetCache('/scheduling');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('hms:refresh-badges'));
      }
      void loadAppointments();
    } catch (err: any) {
      setModalError(err.message || 'Booking failed. Please check slot availability.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCheckIn = useCallback(
    async (apt: AppointmentRecord) => {
      if (checkInLockRef.current || checkingInId) return;
      checkInLockRef.current = true;
      setFeedback(null);
      try {
        setCheckingInId(apt.id);
        const res = await schedulingApi.checkIn(apt.id);
        const payload: any = res?.data || {};
        const updatedAppt = payload.appointment;
        const queueEntry = payload.queue || payload;
        const tokenNumber = queueEntry?.queueNumber || payload.queueNumber;
        const nextStatus = updatedAppt?.status || 'ARRIVED';

        setAppointments((prev) =>
          prev.map((a) =>
            a.id === apt.id
              ? {
                  ...a,
                  status: nextStatus,
                  queues: queueEntry?.queueNumber ? [queueEntry] : a.queues,
                }
              : a
          )
        );
        setCheckingInId(null);
        const msg = `Checked in ${apt.patient?.firstName || 'patient'}! Queue Token: ${tokenNumber || 'Issued'}`;
        setFeedback({ type: 'success', message: msg, nextHref: '/queue', nextLabel: 'Open Queue Board →' });
        showToast('Patient checked in', msg, 'success');
        invalidateClientGetCache('/scheduling');
        invalidateClientGetCache('/analytics');
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new Event('hms:refresh-badges'));
        }
        void loadAppointments();
      } catch (err: any) {
        const msg = `Check-in failed: ${err?.message || 'Unable to check in patient'}`;
        setFeedback({ type: 'error', message: msg });
        showToast('Check-in failed', err?.message || 'Please retry.', 'error');
      } finally {
        checkInLockRef.current = false;
        setCheckingInId(null);
      }
    },
    [checkingInId, loadAppointments, showToast]
  );

  const handleCheckAvailability = useCallback(async (apt: AppointmentRecord) => {
    setFeedback(null);
    try {
      const res = await schedulingApi.checkAppointmentAvailability(apt.id);
      setAvailabilityModal({ apt, data: res?.data });
    } catch (err: any) {
      setFeedback({ type: 'error', message: `Availability check failed: ${err.message}` });
    }
  }, []);

  const handleConfirm = useCallback(
    async (apt: AppointmentRecord) => {
      if (confirmingId) return;
      setFeedback(null);
      try {
        setConfirmingId(apt.id);
        const res = await schedulingApi.confirmAppointment(apt.id);
        const token = res.data?.queue?.queueNumber;
        setAppointments((prev) =>
          prev.map((a) => (a.id === apt.id ? { ...a, status: res.data?.appointment?.status || 'CONFIRMED' } : a))
        );
        setFeedback({
          type: 'success',
          message: token
            ? `Confirmed ${apt.patient?.firstName || 'patient'}! Token: ${token}`
            : `Confirmed ${apt.patient?.firstName || 'patient'}!`,
        });
        void loadAppointments();
      } catch (err: any) {
        setFeedback({ type: 'error', message: `Confirmation failed: ${err.message}` });
      } finally {
        setConfirmingId(null);
      }
    },
    [confirmingId, loadAppointments]
  );

  const [rejectTarget, setRejectTarget] = useState<AppointmentRecord | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectError, setRejectError] = useState('');

  const handleReject = useCallback((apt: AppointmentRecord) => {
    setRejectTarget(apt);
    setRejectReason('');
    setRejectError('');
  }, []);

  const submitReject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectTarget) return;
    const reason = rejectReason.trim();
    if (!reason) {
      setRejectError('Please enter a rejection reason.');
      return;
    }
    setFeedback(null);
    setRejectError('');
    try {
      setConfirmingId(rejectTarget.id);
      await schedulingApi.rejectAppointment(rejectTarget.id, reason);
      setFeedback({ type: 'success', message: 'Appointment request rejected.' });
      setRejectTarget(null);
      setRejectReason('');
      await loadAppointments();
    } catch (err: any) {
      setRejectError(`Rejection failed: ${err.message}`);
      setFeedback({ type: 'error', message: `Rejection failed: ${err.message}` });
    } finally {
      setConfirmingId(null);
    }
  };

  const openReschedule = useCallback((apt: AppointmentRecord) => {
    const d = apt.appointmentDate
      ? new Date(apt.appointmentDate).toISOString().slice(0, 10)
      : localDateStr();
    setSelectedAppointment(apt);
    setRescheduleDate(d);
    setRescheduleStartTime(apt.startTime);
    setRescheduleEndTime(apt.endTime);
    setRescheduleReason('');
    setModalError(null);
    setIsRescheduleOpen(true);
  }, []);

  const handleReschedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedAppointment || isSubmitting) return;
    setModalError(null);

    const normalizedReschedDate = parseDateInputIN(rescheduleDate);
    if (rescheduleDateError || !normalizedReschedDate) {
      setModalError(rescheduleDateError || 'Please enter a valid reschedule date (DD/MM/YYYY).');
      return;
    }

    if (rescheduleSlots.length === 0 && selectedAppointment.type !== 'WALK_IN') {
      setModalError('No slots are available on this date. Choose another date.');
      return;
    }
    if (rescheduleSlots.length > 0) {
      const chosenSlot = rescheduleSlots.find((s) => s.startTime === rescheduleStartTime);
      if (!chosenSlot || !isSlotSelectable(chosenSlot)) {
        setModalError('Please select an available consultation slot.');
        return;
      }
    }

    const newStart =
      rescheduleSlots.length > 0
        ? rescheduleStartTime
        : toLocalIso(normalizedReschedDate, rescheduleStartHm);
    const newEnd =
      rescheduleSlots.length > 0
        ? rescheduleEndTime
        : toLocalIso(normalizedReschedDate, rescheduleEndHm);

    if (localDateStr(new Date(newStart)) !== normalizedReschedDate) {
      setModalError('Selected time slot does not match the chosen reschedule date.');
      return;
    }

    const rangeErr = validateDateRange(newStart, newEnd);
    if (rangeErr) {
      setModalError(rangeErr);
      return;
    }
    if (new Date(newStart).getTime() < Date.now() - 5 * 60 * 1000) {
      setModalError('Rescheduled date/time cannot be in the past.');
      return;
    }

    try {
      setIsSubmitting(true);
      await schedulingApi.rescheduleAppointment(selectedAppointment.id, {
        newDate: normalizedReschedDate,
        newStartTime: newStart,
        newEndTime: newEnd,
        reason: rescheduleReason.trim() || undefined,
      });
      setIsRescheduleOpen(false);
      setFeedback({ type: 'success', message: 'Appointment rescheduled successfully.' });
      await loadAppointments();
    } catch (err: any) {
      setModalError(err.message || 'Reschedule failed');
    } finally {
      setIsSubmitting(false);
    }
  };

  const openCancel = useCallback((apt: AppointmentRecord) => {
    setSelectedAppointment(apt);
    setCancelReason('');
    setModalError(null);
    setIsCancelOpen(true);
  }, []);

  const handleCancel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedAppointment || isSubmitting) return;
    setModalError(null);
    if (cancelReason.trim().length < 3) {
      setModalError('Please enter a cancellation reason (at least 3 characters).');
      return;
    }
    try {
      setIsSubmitting(true);
      await schedulingApi.cancelAppointment(selectedAppointment.id, cancelReason.trim());
      setIsCancelOpen(false);
      setFeedback({ type: 'success', message: 'Appointment cancelled.' });
      await loadAppointments();
    } catch (err: any) {
      setModalError(err.message || 'Cancellation failed');
    } finally {
      setIsSubmitting(false);
    }
  };

  const statusVariant = (s: string): 'stable' | 'warning' | 'critical' | 'neutral' => {
    if (s === 'ARRIVED' || s === 'COMPLETED') return 'stable';
    if (s === 'IN_CONSULTATION') return 'warning';
    if (s === 'CANCELLED' || s === 'NO_SHOW') return 'critical';
    return 'neutral';
  };

  const groupedByDate = useMemo(() => {
    const groups = new Map<string, AppointmentRecord[]>();
    for (const apt of appointments) {
      const key = new Date(apt.appointmentDate).toISOString().slice(0, 10);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(apt);
    }
    return Array.from(groups.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [appointments]);

  const columns = useMemo<ColumnDef<AppointmentRecord>[]>(
    () => [
      {
        accessorKey: 'appointmentDate',
        header: 'Date & Time',
        cell: ({ row }) => (
          <div>
            <div className="font-semibold text-text tabular-nums">
              {formatDateIN(row.original.appointmentDate)}
            </div>
            <div className="text-xs text-text-muted tabular-nums">
              {formatTimeIN(row.original.startTime)}
              {' – '}
              {formatTimeIN(row.original.endTime)}
            </div>
          </div>
        ),
      },
      {
        header: 'Patient Details',
        cell: ({ row }) => (
          <div>
            <Link
              href={`/patients/${row.original.patient?.id}`}
              className="font-medium text-text hover:text-info-text hover:underline"
            >
              {row.original.patient?.firstName} {row.original.patient?.lastName}
            </Link>
            <p className="text-xs text-text-muted font-mono tabular-nums">
              MRN: {row.original.patient?.mrn}
            </p>
          </div>
        ),
      },
      {
        header: 'Doctor & Department',
        cell: ({ row }) => (
          <div>
            <div className="font-medium text-text">
              Dr. {row.original.doctor?.user?.firstName} {row.original.doctor?.user?.lastName}
            </div>
            <div className="text-xs text-text-muted">
              {row.original.department?.name || 'General OPD'}
            </div>
          </div>
        ),
      },
      {
        accessorKey: 'type',
        header: 'Type',
        cell: ({ row }) => <Badge variant="neutral">{row.original.type}</Badge>,
      },
      {
        accessorKey: 'status',
        header: 'Status',
        cell: ({ row }) => (
          <div className="flex items-center gap-1.5">
            <Badge variant={statusVariant(row.original.status)}>{row.original.status}</Badge>
            {row.original.queues?.[0]?.queueNumber && (
              <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-brand/10 text-brand border border-brand/20">
                {row.original.queues[0].queueNumber}
              </span>
            )}
          </div>
        ),
      },
      {
        id: 'actions',
        header: () => <span className="text-right block">Actions</span>,
        cell: ({ row }) => {
          const apt = row.original;
          const canModify =
            canUpdate &&
            apt.status !== 'CANCELLED' &&
            apt.status !== 'COMPLETED' &&
            apt.status !== 'NO_SHOW' &&
            apt.status !== 'IN_CONSULTATION';
          return (
            <div className="flex items-center justify-end gap-1.5 whitespace-nowrap">
              <Button
                variant="ghost"
                size="sm"
                title="View Details"
                onClick={() => {
                  setSelectedAppointment(apt);
                  setIsDetailOpen(true);
                }}
              >
                <Eye className="w-3.5 h-3.5" />
              </Button>
              {canUpdate && apt.status === 'REQUESTED' && (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => handleCheckAvailability(apt)}
                  >
                    Check Availability
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    isLoading={confirmingId === apt.id}
                    disabled={confirmingId !== null}
                    onClick={() => handleConfirm(apt)}
                  >
                    Confirm
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={confirmingId !== null}
                    onClick={() => handleReject(apt)}
                    className="text-critical hover:text-critical-text hover:bg-critical-bg"
                  >
                    Reject
                  </Button>
                </>
              )}
              {canCheckIn && ['SCHEDULED', 'CONFIRMED', 'RESCHEDULED'].includes(apt.status) && (() => {
                const apptDateIst = apt.appointmentDate
                  ? new Date(apt.appointmentDate).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
                  : '';
                const isFuture = Boolean(apptDateIst && apptDateIst > todayStr);
                return (
                  <Button
                    variant="primary"
                    size="sm"
                    className="whitespace-nowrap shrink-0"
                    isLoading={checkingInId === apt.id}
                    disabled={checkingInId !== null || isFuture}
                    title={isFuture ? `Check-in allowed on ${formatDateIN(apt.appointmentDate)}` : undefined}
                    onClick={() => handleCheckIn(apt)}
                  >
                    <UserCheck className="w-3.5 h-3.5 mr-1 shrink-0" />
                    Check In
                  </Button>
                );
              })()}
              {canModify && (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    title="Reschedule"
                    onClick={() => openReschedule(apt)}
                  >
                    <RotateCcw className="w-3.5 h-3.5 mr-1" />
                    Reschedule
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    title="Cancel Appointment"
                    onClick={() => openCancel(apt)}
                    className="text-critical hover:text-critical-text hover:bg-critical-bg"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                  </Button>
                </>
              )}
            </div>
          );
        },
      },
    ],
    [canCheckIn, canUpdate, checkingInId, confirmingId, handleCheckIn, handleConfirm, handleReject, openCancel, openReschedule]
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-text">
            Appointments &amp; Doctor Schedules
          </h1>
          <p className="text-sm text-text-muted mt-1">
            Book visits, inspect live slot availability, and check in patients to the OPD queue.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-border bg-surface p-0.5">
            <button
              type="button"
              onClick={() => setViewMode('list')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium ${
                viewMode === 'list' ? 'bg-brand text-brand-foreground' : 'text-text-muted hover:text-text'
              }`}
            >
              <LayoutList className="w-3.5 h-3.5" />
              List
            </button>
            <button
              type="button"
              onClick={() => setViewMode('calendar')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium ${
                viewMode === 'calendar' ? 'bg-brand text-brand-foreground' : 'text-text-muted hover:text-text'
              }`}
            >
              <CalendarDays className="w-3.5 h-3.5" />
              Calendar
            </button>
          </div>
          <Link href="/queue">
            <Button variant="outline" size="sm">
              <Clock className="w-4 h-4 mr-1.5" />
              Live Queue Board
            </Button>
          </Link>
          {doctorsList.length > 0 && (
            <Button variant="outline" size="sm" onClick={() => setIsAvailabilityOpen(true)}>
              <CalendarDays className="w-4 h-4 mr-1.5" />
              Doctor Availability
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            disabled={!canCreate}
            title={!canCreate ? 'Restricted: Only Receptionist or Doctor roles can book appointments' : undefined}
            onClick={() => {
              if (!canCreate) return;
              setModalError(null);
              setIsBookOpen(true);
            }}
          >
            <Calendar className="w-4 h-4 mr-1.5" />
            Book Appointment
          </Button>
        </div>
      </div>

      {/* Feedback Banner */}
      {doctorLeaves.length > 0 && (
        <div className="rounded-xl border border-warning-border bg-warning-bg/60 px-4 py-3 text-xs text-warning-text">
          <div className="font-semibold mb-1">Doctor Leave Reports (Upcoming)</div>
          <div className="flex flex-wrap gap-3">
            {doctorLeaves.map((lv) => (
              <span key={lv.id} className="inline-flex items-center gap-1.5 bg-surface/80 px-2.5 py-1 rounded-md border border-border">
                <span className="font-medium text-text">{lv.doctorName}</span>
                <span>
                  ({formatDateIN(lv.startDate)} – {formatDateIN(lv.endDate)})
                </span>
                <span className="uppercase font-semibold">[{lv.status}]</span>
              </span>
            ))}
          </div>
        </div>
      )}

      {feedback && (
        <div
          className={`flex items-center justify-between gap-3 px-4 py-3 rounded-xl border text-sm ${
            feedback.type === 'success'
              ? 'bg-stable-bg border-stable-border text-stable-text'
              : 'bg-critical-bg border-critical-border text-critical-text'
          }`}
        >
          <div className="flex items-center gap-2">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span>{feedback.message}</span>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            {feedback.nextHref && (
              <Link
                href={feedback.nextHref}
                className="inline-flex items-center px-3 py-1 rounded-lg bg-brand text-brand-foreground text-xs font-semibold hover:bg-brand-hover"
              >
                {feedback.nextLabel || 'Next Step →'}
              </Link>
            )}
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="text-xs font-medium underline"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {doctorsList.length === 0 && mastersLoaded && (
        <div className="flex items-start gap-2 px-4 py-3 rounded-xl border border-warning-border bg-warning-bg text-sm text-warning-text">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            No doctors are set up yet, so appointments cannot be booked. Add a user with the{' '}
            <strong>Doctor</strong> role in{' '}
            <Link href="/users" className="underline font-medium">
              Users &amp; Roles
            </Link>
            .
          </span>
        </div>
      )}

      {/* Filter Bar */}
      <div className="p-4 bg-surface border border-border rounded-xl shadow-sm grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
        <Input
          label="Search"
          type="text"
          placeholder="Name, MRN, phone, doctor..."
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
        />
        <DateInput
          label="Date"
          value={dateFilter}
          error={dateFilterError || undefined}
          onChange={(e) => setDateFilter(e.target.value)}
          onValidationChange={(state) => setDateFilterError(state.valid ? null : state.error)}
        />
        <Select
          label="Status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          options={[
            { value: '', label: 'All Statuses' },
            { value: 'REQUESTED', label: 'Requested (Pending)' },
            { value: 'SCHEDULED', label: 'Scheduled' },
            { value: 'CONFIRMED', label: 'Confirmed' },
            { value: 'RESCHEDULE_REQUESTED', label: 'Reschedule Requested' },
            { value: 'REJECTED', label: 'Rejected' },
            { value: 'ARRIVED', label: 'Arrived (Checked In)' },
            { value: 'IN_CONSULTATION', label: 'In Consultation' },
            { value: 'COMPLETED', label: 'Completed' },
            { value: 'CANCELLED', label: 'Cancelled' },
            { value: 'NO_SHOW', label: 'No Show' },
          ]}
        />
        {!isDoctorOnly && (
          <Select
            label="Doctor"
            value={doctorFilter}
            onChange={(e) => setDoctorFilter(e.target.value)}
            options={[
              { value: '', label: 'All Doctors' },
              ...doctorsList.map((d) => ({ value: d.id, label: d.name })),
            ]}
          />
        )}
        <Select
          label="Branch"
          value={branchFilter}
          onChange={(e) => setBranchFilter(e.target.value)}
          options={[
            { value: '', label: 'All Branches' },
            ...branchesList.map((b) => ({ value: b.id, label: b.displayName })),
          ]}
        />
        <div className="flex items-center gap-2">
          {(dateFilter || statusFilter || doctorFilter || branchFilter || searchInput) && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setSearchInput('');
                setDateFilter('');
                setDateFilterError(null);
                setStatusFilter('');
                setDoctorFilter('');
                setBranchFilter('');
              }}
            >
              Clear Filters
            </Button>
          )}
        </div>
      </div>

      {/* Appointments Content */}
      {loading && appointments.length === 0 ? (
        <div className="bg-surface p-6 rounded-xl border border-border">
          <TableSkeletonRows rows={5} cols={5} />
        </div>
      ) : error ? (
        <ErrorState
          title="Appointments Error"
          message={error}
          onRetry={loadAppointments}
        />
      ) : appointments.length === 0 ? (
        <EmptyState
          icon={<Calendar className="w-8 h-8 text-text-muted" />}
          title="No Appointments Found"
          description="There are no scheduled patient appointments matching the current filters."
          actionLabel={canCreate ? 'Book New Appointment' : undefined}
          onAction={canCreate ? () => setIsBookOpen(true) : undefined}
        />
      ) : viewMode === 'list' ? (
        <div className="bg-surface rounded-xl border border-border shadow-sm p-4">
          <DataTable
            data={appointments}
            columns={columns}
            hideSearch
            searchPlaceholder="Search by patient, doctor, or department..."
            exportFileName="appointments_schedule"
          />
        </div>
      ) : (
        <div className="space-y-4">
          {groupedByDate.map(([dateKey, items]) => (
            <div key={dateKey} className="bg-surface border border-border rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between border-b border-border pb-2">
                <h3 className="font-semibold text-sm text-text">
                  {formatDateIN(`${dateKey}T00:00:00Z`)}
                </h3>
                <Badge variant="neutral">{items.length} visits</Badge>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {items.map((apt) => (
                  <div
                    key={apt.id}
                    className="rounded-lg border border-border bg-surface-subtle/40 p-3 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-text tabular-nums">
                        {formatTimeIN(apt.startTime)}
                        {' – '}
                        {formatTimeIN(apt.endTime)}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Badge variant={statusVariant(apt.status)}>{apt.status}</Badge>
                        {apt.queues?.[0]?.queueNumber && (
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-brand/10 text-brand border border-brand/20">
                            {apt.queues[0].queueNumber}
                          </span>
                        )}
                      </div>
                    </div>
                    <div>
                      <Link
                        href={`/patients/${apt.patient?.id}`}
                        className="font-semibold text-sm text-text hover:underline"
                      >
                        {apt.patient?.firstName} {apt.patient?.lastName}
                      </Link>
                      <div className="text-xs text-text-muted">
                        Dr. {apt.doctor?.user?.firstName} {apt.doctor?.user?.lastName} •{' '}
                        {apt.department?.name || 'OPD'}
                      </div>
                    </div>
                    <div className="flex items-center justify-end gap-1.5 pt-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setSelectedAppointment(apt);
                          setIsDetailOpen(true);
                        }}
                      >
                        Details
                      </Button>
                      {canUpdate && apt.status === 'REQUESTED' && (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => handleCheckAvailability(apt)}
                  >
                    Check Availability
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    isLoading={confirmingId === apt.id}
                    disabled={confirmingId !== null}
                    onClick={() => handleConfirm(apt)}
                  >
                    Confirm
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={confirmingId !== null}
                    onClick={() => handleReject(apt)}
                    className="text-critical hover:text-critical-text hover:bg-critical-bg"
                  >
                    Reject
                  </Button>
                </>
              )}
              {canCheckIn && ['SCHEDULED', 'CONFIRMED', 'RESCHEDULED'].includes(apt.status) && (
                <Button
                  variant="primary"
                  size="sm"
                  className="whitespace-nowrap shrink-0"
                  isLoading={checkingInId === apt.id}
                  disabled={
                    checkingInId !== null ||
                    Boolean(
                      apt.appointmentDate &&
                        new Date(apt.appointmentDate).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) >
                          todayStr
                    )
                  }
                  title={
                    apt.appointmentDate &&
                    new Date(apt.appointmentDate).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) > todayStr
                      ? `Check-in allowed on ${formatDateIN(apt.appointmentDate)}`
                      : undefined
                  }
                  onClick={() => handleCheckIn(apt)}
                >
                  Check In
                </Button>
              )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Book Appointment Modal */}
      <Dialog
        isOpen={isBookOpen}
        onClose={() => {
          setIsBookOpen(false);
          if (preselectedPatientId && typeof window !== 'undefined') {
            window.history.replaceState(null, '', window.location.pathname);
          }
        }}
        title="Book Patient Appointment"
        description="Select patient MRN, doctor, and available slot."
        bodyOverflowVisible
      >
        <form onSubmit={handleBook} className="space-y-4">
          {modalError && (
            <div className="p-2.5 rounded-lg bg-critical-bg border border-critical-border text-xs text-critical-text">
              {modalError}
            </div>
          )}
          {(() => {
            const pid = selectedPatient?.id || bookForm.patientId;
            const existingSameDay =
              pid && bookForm.doctorId && bookForm.appointmentDate
                ? appointments.find(
                    (a) =>
                      a.patientId === pid &&
                      a.doctorId === bookForm.doctorId &&
                      a.status !== 'CANCELLED' &&
                      a.status !== 'NO_SHOW' &&
                      new Date(a.appointmentDate).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) ===
                        bookForm.appointmentDate
                  )
                : null;
            return existingSameDay ? (
              <div className="p-2.5 rounded-lg bg-warning-bg border border-warning-border text-xs text-warning-text">
                Warning: This patient already has an appointment with this doctor on{' '}
                {bookForm.appointmentDate} at{' '}
                {formatTimeIN(existingSameDay.startTime)}.
              </div>
            ) : null;
          })()}
          <PatientPicker
            label="Patient"
            required
            selectedPatient={selectedPatient}
            onSelect={(p) => {
              setSelectedPatient(p);
              setBookForm((prev) => ({ ...prev, patientId: p?.id || '' }));
            }}
          />
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Select
              label="Branch"
              required
              value={bookForm.branchId}
              onChange={(e) => setBookForm({ ...bookForm, branchId: e.target.value })}
              options={branchesList.map((b) => ({ value: b.id, label: b.displayName }))}
            />
            <Select
              label="Department"
              required
              value={bookForm.departmentId}
              onChange={(e) => {
                const deptId = e.target.value;
                setBookForm((prev) => {
                  const docStillValid = doctorsList.some(
                    (d) => d.id === prev.doctorId && (!d.departmentId || d.departmentId === deptId)
                  );
                  const firstInDept = doctorsList.find((d) => !d.departmentId || d.departmentId === deptId);
                  return {
                    ...prev,
                    departmentId: deptId,
                    doctorId: docStillValid ? prev.doctorId : firstInDept?.id || '',
                  };
                });
              }}
              options={departmentsList
                .filter((d: any) => !bookForm.branchId || !d.branchId || d.branchId === bookForm.branchId)
                .map((d) => ({ value: d.id, label: d.name }))}
            />
            <Select
              label="Doctor"
              required
              value={bookForm.doctorId}
              onChange={(e) => {
                const docId = e.target.value;
                const found = doctorsList.find((d) => d.id === docId);
                setBookForm((prev) => ({
                  ...prev,
                  doctorId: docId,
                  departmentId: found?.departmentId || prev.departmentId,
                  branchId: found?.branchId || prev.branchId,
                }));
              }}
              options={doctorsList
                .filter(
                  (d) =>
                    (!bookForm.departmentId || !d.departmentId || d.departmentId === bookForm.departmentId) &&
                    (!bookForm.branchId || !d.branchId || d.branchId === bookForm.branchId)
                )
                .map((d) => ({ value: d.id, label: d.name }))}
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <DateInput
              label="Appointment Date"
              required
              min={bookForm.type === 'WALK_IN' ? undefined : todayStr}
              value={bookForm.appointmentDate}
              error={bookDateError || undefined}
              onValidationChange={(state) => setBookDateError(state.valid ? null : state.error)}
              onChange={(e) => {
                const nextDate = e.target.value;
                setBookForm((prev) => ({
                  ...prev,
                  appointmentDate: nextDate,
                  startTime: '',
                  endTime: '',
                }));
              }}
            />
            <Select
              label="Visit Type"
              value={bookForm.type}
              onChange={(e) => setBookForm({ ...bookForm, type: e.target.value })}
              options={[
                { value: 'NEW', label: 'New Consultation' },
                { value: 'FOLLOW_UP', label: 'Follow-Up Visit' },
                { value: 'VIDEO', label: 'Video Consultation' },
                { value: 'PROCEDURE', label: 'Clinical Procedure' },
                { value: 'WALK_IN', label: 'Walk-In Priority' },
              ]}
            />
          </div>

          {/* Slot Picker */}
          <div className="space-y-2">
            <label className="text-xs font-semibold text-text">Time Slot</label>
            {loadingBookSlots ? (
              <p className="text-xs text-text-muted">Checking doctor schedule slots...</p>
            ) : bookSlots.length > 0 && (bookForm.type !== 'WALK_IN' || bookSlots.some(isSlotSelectable)) ? (
              <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 max-h-40 overflow-y-auto p-1">
                {bookSlots.map((slot) => {
                  const isSelected = bookForm.startTime === slot.startTime;
                  const disabled = !isSlotSelectable(slot);
                  return (
                    <button
                      key={slot.startTime}
                      type="button"
                      disabled={disabled}
                      title={
                        slot.isPast
                          ? 'Time has passed'
                          : slot.status === 'BOOKED'
                          ? 'Fully booked'
                          : slot.status === 'OVERBOOKING_AVAILABLE'
                          ? `${slot.bookedCount} already booked (overbook)`
                          : 'Available'
                      }
                      onClick={() =>
                        setBookForm((prev) => ({
                          ...prev,
                          startTime: slot.startTime,
                          endTime: slot.endTime,
                        }))
                      }
                      className={`px-2 py-1.5 rounded-lg border text-xs font-mono transition-colors ${
                        disabled
                          ? 'opacity-40 cursor-not-allowed bg-surface-subtle border-border text-text-muted'
                          : isSelected
                          ? 'bg-brand text-brand-foreground border-brand font-semibold'
                          : slot.status === 'OVERBOOKING_AVAILABLE'
                          ? 'bg-warning-bg border-warning-border text-warning-text hover:opacity-90'
                          : 'bg-surface border-border text-text hover:bg-surface-subtle'
                      }`}
                    >
                      {formatTimeIN(slot.startTime)}
                    </button>
                  );
                })}
              </div>
            ) : bookForm.type !== 'WALK_IN' ? (
              <p className="text-xs text-warning-text p-3 rounded-lg border border-warning-border bg-warning-bg">
                {slotMessage || 'No slots are available on this date.'} Choose another date.
              </p>
            ) : (
              <div className="grid grid-cols-2 gap-3 p-3 rounded-lg border border-border bg-surface-subtle/40">
                {slotMessage && <p className="col-span-2 text-xs text-text-muted">{slotMessage}</p>}
                <Input
                  label="Start Time"
                  type="time"
                  required
                  value={bookStartHm}
                  onChange={(e) => setBookStartHm(e.target.value)}
                />
                <Input
                  label="End Time"
                  type="time"
                  required
                  value={bookEndHm}
                  onChange={(e) => setBookEndHm(e.target.value)}
                />
              </div>
            )}
          </div>

          {bookSlots.length > 0 && slotMessage && (
            <p className="text-xs text-warning-text">{slotMessage}</p>
          )}
          <Input
            label="Reason for Visit"
            placeholder="e.g. Hypertension review, persistent cough"
            value={bookForm.reason}
            onChange={(e) => setBookForm({ ...bookForm, reason: e.target.value })}
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setIsBookOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" isLoading={isSubmitting} disabled={isSubmitting}>
              Confirm Booking
            </Button>
          </div>
        </form>
      </Dialog>

      <DoctorAvailabilityDialog
        isOpen={isAvailabilityOpen}
        onClose={() => setIsAvailabilityOpen(false)}
        doctors={doctorsList}
        initialDoctorId={doctorFilter || undefined}
      />

      {/* Appointment Details Modal */}
      <Dialog
        isOpen={isDetailOpen}
        onClose={() => setIsDetailOpen(false)}
        title="Appointment Details"
        description={
          selectedAppointment
            ? `${selectedAppointment.patient?.firstName} ${selectedAppointment.patient?.lastName} (${selectedAppointment.patient?.mrn})`
            : ''
        }
      >
        {selectedAppointment && (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <div className="text-text-muted">Date</div>
                <div className="font-semibold text-text">
                  {formatDateIN(selectedAppointment.appointmentDate)}
                </div>
              </div>
              <div>
                <div className="text-text-muted">Time</div>
                <div className="font-semibold text-text tabular-nums">
                  {formatTimeIN(selectedAppointment.startTime)}
                  {' – '}
                  {formatTimeIN(selectedAppointment.endTime)}
                </div>
              </div>
              <div>
                <div className="text-text-muted">Doctor</div>
                <div className="font-semibold text-text">
                  Dr. {selectedAppointment.doctor?.user?.firstName}{' '}
                  {selectedAppointment.doctor?.user?.lastName}
                </div>
              </div>
              <div>
                <div className="text-text-muted">Department</div>
                <div className="font-semibold text-text">
                  {selectedAppointment.department?.name || 'General OPD'}
                </div>
              </div>
              <div>
                <div className="text-text-muted">Visit Type</div>
                <Badge variant="neutral">{selectedAppointment.type}</Badge>
              </div>
              <div>
                <div className="text-text-muted">Status</div>
                <Badge variant={statusVariant(selectedAppointment.status)}>
                  {selectedAppointment.status}
                </Badge>
              </div>
            </div>
            {selectedAppointment.reason && (
              <div>
                <div className="text-text-muted">Reason</div>
                <div className="text-text mt-0.5">{selectedAppointment.reason}</div>
              </div>
            )}
            {selectedAppointment.notes && (
              <div>
                <div className="text-text-muted">Notes</div>
                <div className="text-text mt-0.5">{selectedAppointment.notes}</div>
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2 border-t border-border">
              <Button variant="outline" size="sm" onClick={() => setIsDetailOpen(false)}>
                Close
              </Button>
            </div>
          </div>
        )}
      </Dialog>

      {/* Reschedule Modal */}
      <Dialog
        isOpen={isRescheduleOpen}
        onClose={() => setIsRescheduleOpen(false)}
        title="Reschedule Appointment"
        description="Select a new date and time slot for this consultation."
      >
        <form onSubmit={handleReschedule} className="space-y-4">
          {modalError && (
            <div className="p-2.5 rounded-lg bg-critical-bg border border-critical-border text-xs text-critical-text">
              {modalError}
            </div>
          )}
          {(() => {
            const pid = selectedAppointment?.patientId;
            const docId = selectedAppointment?.doctorId;
            const existingSameDay =
              pid && docId && rescheduleDate
                ? appointments.find(
                    (a) =>
                      a.id !== selectedAppointment?.id &&
                      a.patientId === pid &&
                      a.doctorId === docId &&
                      a.status !== 'CANCELLED' &&
                      a.status !== 'NO_SHOW' &&
                      new Date(a.appointmentDate).toISOString().slice(0, 10) === rescheduleDate
                  )
                : null;
            return existingSameDay ? (
              <div className="p-2.5 rounded-lg bg-warning-bg border border-warning-border text-xs text-warning-text">
                Warning: This patient already has an appointment with this doctor on{' '}
                {formatDateIN(existingSameDay.appointmentDate)} at{' '}
                {formatTimeIN(existingSameDay.startTime)}.
              </div>
            ) : null;
          })()}
          <DateInput
            label="New Date"
            required
            value={rescheduleDate}
            error={rescheduleDateError || undefined}
            onValidationChange={(state) => setRescheduleDateError(state.valid ? null : state.error)}
            onChange={(e) => {
              setRescheduleDate(e.target.value);
              setRescheduleStartTime('');
              setRescheduleEndTime('');
            }}
          />
          {loadingRescheduleSlots ? (
            <p className="text-xs text-text-muted">Loading available slots...</p>
          ) : rescheduleSlots.length > 0 ? (
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 max-h-36 overflow-y-auto p-1">
              {rescheduleSlots.map((slot) => {
                const isSelected = rescheduleStartTime === slot.startTime;
                const disabled = !isSlotSelectable(slot);
                return (
                  <button
                    key={slot.startTime}
                    type="button"
                    disabled={disabled}
                    onClick={() => {
                      setRescheduleStartTime(slot.startTime);
                      setRescheduleEndTime(slot.endTime);
                    }}
                    className={`px-2 py-1.5 rounded-lg border text-xs font-mono ${
                      disabled
                        ? 'opacity-40 cursor-not-allowed bg-surface-subtle border-border text-text-muted'
                        : isSelected
                        ? 'bg-brand text-brand-foreground border-brand font-semibold'
                        : 'bg-surface border-border text-text hover:bg-surface-subtle'
                    }`}
                  >
                    {formatTimeIN(slot.startTime)}
                  </button>
                );
              })}
            </div>
          ) : selectedAppointment?.type !== 'WALK_IN' ? (
            <p className="text-xs text-warning-text p-3 rounded-lg border border-warning-border bg-warning-bg">
              No slots are available on this date. Choose another date.
            </p>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <Input
                label="Start Time"
                type="time"
                required
                value={rescheduleStartHm}
                onChange={(e) => setRescheduleStartHm(e.target.value)}
              />
              <Input
                label="End Time"
                type="time"
                required
                value={rescheduleEndHm}
                onChange={(e) => setRescheduleEndHm(e.target.value)}
              />
            </div>
          )}
          <Input
            label="Reason (optional)"
            placeholder="e.g. Patient requested afternoon slot"
            value={rescheduleReason}
            onChange={(e) => setRescheduleReason(e.target.value)}
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setIsRescheduleOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" isLoading={isSubmitting} disabled={isSubmitting}>
              Save Reschedule
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Cancel Modal */}
      <Dialog
        isOpen={isCancelOpen}
        onClose={() => setIsCancelOpen(false)}
        title="Cancel Appointment"
        description="Document reason for cancellation for clinical audit."
      >
        <form onSubmit={handleCancel} className="space-y-4">
          {modalError && (
            <div className="p-2.5 rounded-lg bg-critical-bg border border-critical-border text-xs text-critical-text">
              {modalError}
            </div>
          )}
          <Input
            label="Cancellation Reason"
            required
            placeholder="e.g. Patient requested cancellation, doctor emergency"
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setIsCancelOpen(false)}>
              Back
            </Button>
            <Button type="submit" variant="destructive" isLoading={isSubmitting} disabled={isSubmitting}>
              Confirm Cancellation
            </Button>
          </div>
        </form>
      </Dialog>

      {toasts.length > 0 && (
        <ToastContainer
          toasts={toasts}
          onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
        />
      )}
      {availabilityModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-text/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-border bg-surface p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-text">Doctor Availability Check</h3>
              <button
                type="button"
                onClick={() => setAvailabilityModal(null)}
                className="text-xs text-text-muted hover:text-text"
              >
                Close
              </button>
            </div>
            <div className="rounded-lg bg-surface-subtle p-3 text-xs space-y-1.5">
              <div>
                <span className="text-text-muted">Patient:</span>{' '}
                <span className="font-semibold text-text">
                  {availabilityModal.apt.patient?.firstName} {availabilityModal.apt.patient?.lastName}
                </span>
              </div>
              <div>
                <span className="text-text-muted">Doctor:</span>{' '}
                <span className="font-semibold text-text">{availabilityModal.data?.doctorName}</span>
              </div>
              <div>
                <span className="text-text-muted">Date:</span>{' '}
                <span className="font-medium text-text">{availabilityModal.data?.date}</span>
              </div>
              <div>
                <span className="text-text-muted">Status:</span>{' '}
                <span
                  className={`font-semibold ${
                    availabilityModal.data?.availabilityStatus === 'AVAILABLE'
                      ? 'text-success-text'
                      : 'text-critical-text'
                  }`}
                >
                  {availabilityModal.data?.availabilityStatus}
                </span>
              </div>
              <div className="text-text-muted">{availabilityModal.data?.reason}</div>
              {Array.isArray(availabilityModal.data?.sessions) && availabilityModal.data.sessions.length > 0 && (
                <div>
                  <span className="text-text-muted">Doctor Schedule:</span>{' '}
                  <span className="font-medium text-text">
                    {availabilityModal.data.sessions
                      .map((s: any) => `${s.startTime}–${s.endTime} (${s.slotDuration || 15}m)`)
                      .join(', ')}
                  </span>
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="outline" size="sm" onClick={() => setAvailabilityModal(null)}>
                Close
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  const apt = availabilityModal.apt;
                  setAvailabilityModal(null);
                  openReschedule(apt);
                }}
              >
                Reschedule
              </Button>
              {availabilityModal.data?.availabilityStatus === 'AVAILABLE' && (
                <Button
                  variant="primary"
                  size="sm"
                  isLoading={confirmingId === availabilityModal.apt.id}
                  disabled={confirmingId !== null}
                  onClick={async () => {
                    const apt = availabilityModal.apt;
                    setAvailabilityModal(null);
                    await handleConfirm(apt);
                  }}
                >
                  Confirm Appointment
                </Button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Reject Appointment Reason & Confirmation Modal */}
      <Dialog
        isOpen={Boolean(rejectTarget)}
        onClose={() => confirmingId !== rejectTarget?.id && setRejectTarget(null)}
        title="Reject Appointment Request"
        description="Provide a clear reason for rejecting this appointment request."
        maxWidth="md"
      >
        {rejectTarget && (
          <form onSubmit={submitReject} className="space-y-4">
            <div className="p-3 rounded-lg bg-critical-bg border border-critical-border text-xs text-critical-text">
              <strong>
                {rejectTarget.patient?.firstName} {rejectTarget.patient?.lastName}
              </strong>{' '}
              {rejectTarget.patient?.mrn ? `(${rejectTarget.patient.mrn})` : ''}
            </div>
            {rejectError && (
              <div role="alert" className="p-2.5 rounded-lg bg-critical-bg border border-critical-border text-critical-text text-xs">
                {rejectError}
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-text mb-1">
                Rejection Reason *
              </label>
              <textarea
                rows={3}
                value={rejectReason}
                onChange={(e) => {
                  setRejectReason(e.target.value);
                  if (rejectError) setRejectError('');
                }}
                placeholder="Enter rejection reason..."
                className="w-full px-3 py-2 border border-border rounded-lg text-xs bg-surface text-text"
                autoFocus
                required
              />
            </div>
            <div className="flex justify-end gap-2.5 pt-3 border-t border-border">
              <Button
                type="button"
                variant="outline"
                onClick={() => setRejectTarget(null)}
                disabled={confirmingId === rejectTarget.id}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="destructive"
                disabled={confirmingId === rejectTarget.id || !rejectReason.trim()}
              >
                {confirmingId === rejectTarget.id ? 'Rejecting...' : 'Confirm Rejection'}
              </Button>
            </div>
          </form>
        )}
      </Dialog>
    </div>
  );
}

export default function AppointmentsPage() {
  return (
    <Suspense
      fallback={
        <div className="p-6 bg-surface rounded-xl border border-border">
          <TableSkeletonRows rows={5} cols={5} />
        </div>
      }
    >
      <AppointmentsContent />
      <div className="mt-6">
        <VitalsWorkflowPanel mode="RECEPTIONIST" />
      </div>
    </Suspense>
  );
}
