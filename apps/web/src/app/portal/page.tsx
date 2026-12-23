'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  ShieldCheck,
  Calendar,
  FileText,
  IndianRupee,
  LogOut,
  User,
  HeartPulse,
  Pill,
  AlertTriangle,
  Plus,
  XCircle,
  LayoutDashboard,
  Clock,
  Phone,
  Mail,
  MapPin,
  Eye,
  EyeOff,
  CheckCircle2,
  HelpCircle,
  Stethoscope,
  Download,
} from 'lucide-react';
import { patientPortalApi } from '@/lib/api';
import { Button, Badge, DateInput, Input, Select } from '@enterprise-hms/ui';
import { GuideTour, showGuide } from '@/components/GuideTour';
import { PORTAL_END, PORTAL_GUIDES, PORTAL_START } from '@/lib/tour/portalGuides';

const GUIDE_CONTEXT = { can: () => true, overview: false, isAdmin: false };

type PortalTab = 'overview' | 'profile' | 'appointments' | 'history' | 'reports' | 'billing';

interface HospitalBranch {
  id: string;
  name: string;
  code: string;
}

function addMinutesToClock(clock: string, minutes: number): string {
  const [hStr, mStr] = clock.split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  if (Number.isNaN(h) || Number.isNaN(m)) return clock;
  const total = Math.min(h * 60 + m + minutes, 23 * 60 + 59);
  const nh = String(Math.floor(total / 60)).padStart(2, '0');
  const nm = String(total % 60).padStart(2, '0');
  return `${nh}:${nm}`;
}

function PortalRadiologyImage({
  image,
  portalToken,
}: {
  image: { id: string; fileName: string; mimeType: string };
  portalToken: string;
}) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let url: string | null = null;
    const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1';

    fetch(`${base}/patient-portal/me/radiology-images/${encodeURIComponent(image.id)}`, {
      headers: { Authorization: `Bearer ${portalToken}` },
    })
      .then((res) => {
        if (!res.ok) throw new Error('Failed to load image');
        return res.blob();
      })
      .then((blob) => {
        if (!active) return;
        url = URL.createObjectURL(blob);
        setObjectUrl(url);
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [image.id, portalToken]);

  if (failed) {
    return <span className="text-[11px] text-text-muted">Unable to load {image.fileName}</span>;
  }
  if (!objectUrl) {
    return <span className="text-[11px] text-text-muted">Loading {image.fileName}...</span>;
  }

  if (image.mimeType?.startsWith('image/')) {
    return (
      <div className="space-y-1">
        <img
          src={objectUrl}
          alt={image.fileName}
          onClick={() => window.open(objectUrl, '_blank')}
          className="max-h-64 rounded-lg border border-border object-contain bg-surface-subtle cursor-pointer hover:opacity-95"
          title="Click to open full size"
        />
        <p className="text-[11px] text-text-muted">{image.fileName}</p>
      </div>
    );
  }

  return (
    <a
      href={objectUrl}
      target="_blank"
      rel="noreferrer"
      download={image.fileName}
      className="inline-flex items-center gap-1.5 text-xs font-medium text-brand hover:underline"
    >
      <FileText className="w-3.5 h-3.5" />
      {image.fileName}
    </a>
  );
}

export default function PatientPortalPage() {
  const [mode, setMode] = useState<'login' | 'register' | 'activate'>('login');
  const [portalToken, setPortalToken] = useState<string | null>(null);
  const [dashboard, setDashboard] = useState<any | null>(null);
  const [bookingOptions, setBookingOptions] = useState<{
    branches: any[];
    departments: any[];
    doctors: any[];
  }>({ branches: [], departments: [], doctors: [] });
  const [activeTab, setActiveTab] = useState<PortalTab>('overview');
  const [loading, setLoading] = useState(false);
  const [restoring, setRestoring] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [tenantCode, setTenantCode] = useState('');
  const [hospitalName, setHospitalName] = useState<string | null>(null);
  const [portalEnabled, setPortalEnabled] = useState<boolean>(true);
  const [hospitalLocked, setHospitalLocked] = useState(false);
  const [verifyingHospital, setVerifyingHospital] = useState(false);
  const [branches, setBranches] = useState<HospitalBranch[]>([]);
  const [branchId, setBranchId] = useState('');
  const [hospitals, setHospitals] = useState<Array<{ tenantCode: string; hospitalName: string }>>([]);

  const [identifier, setIdentifier] = useState('');
  const [mrnInput, setMrnInput] = useState('');
  const [dobInput, setDobInput] = useState('');
  const [genderInput, setGenderInput] = useState<'FEMALE' | 'MALE' | 'OTHER'>('FEMALE');
  const [fullName, setFullName] = useState('');
  const [mobile, setMobile] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Appointment booking form
  const [showBookForm, setShowBookForm] = useState(false);
  const [bookForm, setBookForm] = useState({
    branchId: '',
    departmentId: '',
    doctorId: '',
    appointmentDate: new Date(Date.now() + 86400_000).toISOString().split('T')[0],
    startClock: '10:00',
    endClock: '10:15',
    selectedStartTime: '',
    selectedEndTime: '',
    reason: '',
  });
  const [portalSlots, setPortalSlots] = useState<any[]>([]);
  const [portalSlotsMsg, setPortalSlotsMsg] = useState<string | null>(null);
  const [loadingPortalSlots, setLoadingPortalSlots] = useState(false);
  const [bookingBusy, setBookingBusy] = useState(false);

  const [supportSubject, setSupportSubject] = useState('');
  const [supportDesc, setSupportDesc] = useState('');
  const [supportBusy, setSupportBusy] = useState(false);

  // Patient-uploaded medical documents state
  const [portalDocs, setPortalDocs] = useState<any[]>([]);
  const [docForm, setDocForm] = useState({
    documentName: '',
    documentType: 'Previous Medical Reports',
    documentDate: new Date().toISOString().slice(0, 10),
    description: '',
  });
  const [docFile, setDocFile] = useState<File | null>(null);
  const [docUploading, setDocUploading] = useState(false);
  const [docFeedback, setDocFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadDashboard = useCallback(async (token: string) => {
    const [dashRes, optRes, docsRes] = await Promise.all([
      patientPortalApi.getDashboard(token),
      patientPortalApi
        .getBookingOptions(token)
        .catch(() => ({ data: { branches: [], departments: [], doctors: [] } })),
      patientPortalApi
        .listDocuments(token)
        .catch(() => ({ data: { documents: [] } })),
    ]);
    setDashboard(dashRes.data || null);
    setPortalDocs(docsRes?.data?.documents || []);
    const opts = optRes.data || { branches: [], departments: [], doctors: [] };
    setBookingOptions(opts);
    setBookForm((prev) => {
      if (prev.branchId && prev.departmentId && prev.doctorId) return prev;
      const firstBranchId = prev.branchId || opts.branches?.[0]?.id || '';
      const branchDepts = (opts.departments || []).filter(
        (d: any) => !firstBranchId || d.branchId === firstBranchId
      );
      const firstDeptId = prev.departmentId || branchDepts[0]?.id || opts.departments?.[0]?.id || '';
      const matchingDoc =
        (opts.doctors || []).find(
          (d: any) =>
            (!firstBranchId || d.branchId === firstBranchId) &&
            (!firstDeptId || !d.departmentId || d.departmentId === firstDeptId)
        ) ||
        (opts.doctors || []).find((d: any) => !firstBranchId || d.branchId === firstBranchId) ||
        opts.doctors?.[0];

      return {
        ...prev,
        branchId: firstBranchId,
        departmentId: matchingDoc?.departmentId || firstDeptId,
        doctorId: matchingDoc?.id || '',
      };
    });
  }, []);

  const lookupHospital = useCallback(async (code?: string) => {
    const clean = (code || '').trim();
    if (code !== undefined) setVerifyingHospital(true);
    try {
      const res = await patientPortalApi.getHospitalInfo(clean || undefined);
      if (!res.data?.tenantCode) {
        setHospitalName(null);
        setPortalEnabled(true);
        setBranches([]);
        setBranchId('');
        if (clean) setError(`Hospital code "${clean}" could not be verified.`);
        return;
      }
      const fetchedBranches: HospitalBranch[] = res.data.branches || [];
      setTenantCode((prev) => (prev.trim().toUpperCase() === res.data.tenantCode.toUpperCase() ? prev : res.data.tenantCode));
      setHospitalName(res.data.hospitalName || null);
      setPortalEnabled(res.data.patientPortalEnabled !== false);
      setBranches(fetchedBranches);
      setBranchId(fetchedBranches.length === 1 ? fetchedBranches[0].id : '');
      if (clean) setError(null);
    } catch (err: any) {
      if (clean) {
        setHospitalName(null);
        setPortalEnabled(true);
        setBranches([]);
        setBranchId('');
        setError(err?.message || 'Unable to verify hospital code');
      }
    } finally {
      if (code !== undefined) setVerifyingHospital(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
    const pathCode =
      typeof window !== 'undefined' && window.location.pathname.startsWith('/hospital=')
        ? decodeURIComponent(window.location.pathname.slice('/hospital='.length)).trim()
        : '';
    const urlCode = params?.get('hospital') || params?.get('tenant') || pathCode || undefined;

    (async () => {
      try {
        if (!urlCode) {
          const listRes = await patientPortalApi.listHospitals().catch(() => ({ data: [] }));
          if (!cancelled) setHospitals(listRes.data || []);
        }
        const res = await patientPortalApi.getHospitalInfo(urlCode || undefined);
        if (cancelled || !res.data?.tenantCode) return;
        const resolvedCode = res.data.tenantCode;
        const fetchedBranches: HospitalBranch[] = res.data.branches || [];
        setTenantCode(resolvedCode);
        setHospitalName(res.data.hospitalName || null);
        setPortalEnabled(res.data.patientPortalEnabled !== false);
        setHospitalLocked(Boolean(urlCode));
        setBranches(fetchedBranches);
        if (fetchedBranches.length === 1) {
          setBranchId(fetchedBranches[0].id);
        }
      } catch {
        // Ignore if no hospital is resolved yet
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const saved = sessionStorage.getItem('hms_portal_token');
    if (!saved) {
      setRestoring(false);
      return;
    }
    setPortalToken(saved);
    loadDashboard(saved)
      .catch(() => {
        sessionStorage.removeItem('hms_portal_token');
        setPortalToken(null);
      })
      .finally(() => setRestoring(false));
  }, [loadDashboard]);

  const handleAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setNotice(null);
    try {
      if (mode !== 'login' && !tenantCode.trim()) {
        setError('Please enter your Hospital Code (e.g. QAHMS-01).');
        setLoading(false);
        return;
      }
      if (mode === 'register' && branches.length > 1 && !branchId) {
        setError('Please select a branch');
        setLoading(false);
        return;
      }
      if (mode === 'register' && !dobInput) {
        setError('Please enter your Date of Birth (DD/MM/YYYY)');
        setLoading(false);
        return;
      }
      const res =
        mode === 'register'
          ? await patientPortalApi.register({
            tenantCode: tenantCode.trim(),
            fullName: fullName.trim(),
            branchId: branchId || undefined,
            mobile: mobile.trim(),
            email: email.trim(),
            dateOfBirth: dobInput,
            gender: genderInput,
            password,
          })
          : mode === 'activate'
          ? await patientPortalApi.activate({
            tenantCode: tenantCode.trim(),
            mrn: mrnInput.trim(),
            mobile: mobile.trim(),
            dateOfBirth: dobInput,
            password,
          })
          : await patientPortalApi.login({
            ...(tenantCode.trim() ? { tenantCode: tenantCode.trim() } : {}),
            identifier: identifier.trim(),
            password,
          });
      const token = res.data?.token;
      if (token) {
        if (typeof window !== 'undefined') {
          sessionStorage.setItem('hms_portal_token', token);
        }
        setPassword('');
        setShowPassword(false);
        setPortalToken(token);
        await loadDashboard(token);
      }
    } catch (err: any) {
      setError(err?.message || 'Authentication failed');
    } finally {
      setLoading(false);
    }
  };

  const filteredDepts = bookingOptions.departments.filter(
    (d) => !bookForm.branchId || d.branchId === bookForm.branchId
  );
  const filteredDoctors = bookingOptions.doctors.filter(
    (doc) =>
      (!bookForm.branchId || doc.branchId === bookForm.branchId) &&
      (!bookForm.departmentId || !doc.departmentId || doc.departmentId === bookForm.departmentId)
  );

  useEffect(() => {
    if (!showBookForm || !portalToken || !bookForm.doctorId || !bookForm.appointmentDate) {
      setPortalSlots([]);
      setPortalSlotsMsg(null);
      return;
    }
    let active = true;
    setLoadingPortalSlots(true);
    setPortalSlotsMsg(null);
    patientPortalApi
      .getSlots(portalToken, bookForm.doctorId, bookForm.appointmentDate)
      .then((res: any) => {
        if (!active) return;
        const list: any[] = res?.data || [];
        setPortalSlots(list);
        setPortalSlotsMsg(res?.message || null);
        const firstAvail = list.find((s) => s.isAvailable);
        setBookForm((prev) => ({
          ...prev,
          selectedStartTime: firstAvail?.startTime || '',
          selectedEndTime: firstAvail?.endTime || '',
        }));
      })
      .catch(() => {
        if (active) setPortalSlots([]);
      })
      .finally(() => {
        if (active) setLoadingPortalSlots(false);
      });
    return () => {
      active = false;
    };
  }, [showBookForm, portalToken, bookForm.doctorId, bookForm.appointmentDate]);

  const handleBookAppointment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!portalToken) return;
    setError(null);
    setNotice(null);

    const effectiveBranchId = bookForm.branchId || bookingOptions.branches[0]?.id || '';
    const effectiveDeptId =
      bookForm.departmentId || filteredDepts[0]?.id || bookingOptions.departments[0]?.id || '';
    const effectiveDoctorId =
      bookForm.doctorId || filteredDoctors[0]?.id || bookingOptions.doctors[0]?.id || '';

    if (!effectiveBranchId || !effectiveDeptId || !effectiveDoctorId) {
      setError('Please select a valid Branch, Department, and Doctor.');
      return;
    }
    if (!bookForm.appointmentDate) {
      setError('Please select an appointment date.');
      return;
    }

    let startIso = bookForm.selectedStartTime;
    let endIso = bookForm.selectedEndTime;
    if (!startIso || !endIso) {
      if (portalSlots.length > 0) {
        setError('Please select an available time slot.');
        return;
      }
      const start = new Date(`${bookForm.appointmentDate}T${bookForm.startClock}:00`);
      const end = new Date(`${bookForm.appointmentDate}T${bookForm.endClock}:00`);
      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end.getTime() <= start.getTime()) {
        setError('Please select a valid appointment slot.');
        return;
      }
      startIso = start.toISOString();
      endIso = end.toISOString();
    }

    setBookingBusy(true);
    try {
      await patientPortalApi.bookAppointment(portalToken, {
        branchId: effectiveBranchId,
        departmentId: effectiveDeptId,
        doctorId: effectiveDoctorId,
        appointmentDate: bookForm.appointmentDate,
        startTime: startIso,
        endTime: endIso,
        reason: bookForm.reason.trim() || undefined,
      });
      setShowBookForm(false);
      setBookForm((prev) => ({ ...prev, reason: '' }));
      setNotice('Appointment booked successfully.');
      await loadDashboard(portalToken);
    } catch (err: any) {
      setError(err?.message || 'Failed to book appointment');
    } finally {
      setBookingBusy(false);
    }
  };

  const handleCancelAppointment = async (appointmentId: string) => {
    if (!portalToken) return;
    setError(null);
    setNotice(null);
    try {
      await patientPortalApi.cancelAppointment(portalToken, appointmentId);
      setNotice('Appointment cancelled.');
      await loadDashboard(portalToken);
    } catch (err: any) {
      setError(err?.message || 'Failed to cancel appointment');
    }
  };

  const handleWithdrawConsent = async (consentId: string) => {
    if (!portalToken) return;
    setError(null);
    setNotice(null);
    try {
      await patientPortalApi.withdrawConsent(portalToken, consentId);
      setNotice('Consent withdrawn.');
      await loadDashboard(portalToken);
    } catch (err: any) {
      setError(err?.message || 'Failed to withdraw consent');
    }
  };

  const handleSupport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!portalToken) return;
    setError(null);
    setNotice(null);
    setSupportBusy(true);
    try {
      await patientPortalApi.submitSupportRequest(portalToken, {
        category: 'GENERAL',
        subject: supportSubject.trim(),
        description: supportDesc.trim(),
      });
      setSupportSubject('');
      setSupportDesc('');
      setNotice('Support request submitted to hospital administration.');
    } catch (err: any) {
      setError(err?.message || 'Failed to submit support request');
    } finally {
      setSupportBusy(false);
    }
  };

  const handleSignOut = () => {
    if (typeof window !== 'undefined') {
      sessionStorage.removeItem('hms_portal_token');
    }
    setPortalToken(null);
    setDashboard(null);
    setPassword('');
    setShowPassword(false);
    setDobInput('');
    setMrnInput('');
    setError(null);
    setNotice(null);
  };

  useEffect(() => {
    setPassword('');
    setShowPassword(false);
  }, [mode]);

  if (restoring) {
    return (
      <div className="min-h-screen bg-surface-subtle flex items-center justify-center p-6 text-sm text-text-muted">
        Loading Patient Portal...
      </div>
    );
  }

  if (!portalToken || !dashboard) {
    return (
      <div className="min-h-screen bg-surface-subtle flex items-center justify-center p-4">
        <div className="bg-surface border border-border rounded-2xl max-w-md w-full p-6 shadow-sm space-y-5">
          <div className="flex items-center gap-2 text-brand">
            <ShieldCheck className="w-6 h-6" />
            <div>
              <h1 className="text-xl font-bold text-text">Patient Self-Service Portal</h1>
              {hospitalName && <p className="text-xs text-text-muted">{hospitalName}</p>}
            </div>
          </div>

          <div className="flex gap-2 border-b border-border pb-3">
            <Button
              size="sm"
              variant={mode === 'login' ? 'primary' : 'outline'}
              onClick={() => {
                setMode('login');
                setError(null);
              }}
            >
              Sign In
            </Button>
            <Button
              size="sm"
              variant={mode === 'register' ? 'primary' : 'outline'}
              onClick={() => {
                setMode('register');
                setError(null);
              }}
            >
              Create Account
            </Button>
            <Button
              size="sm"
              variant={mode === 'activate' ? 'primary' : 'outline'}
              onClick={() => {
                setMode('activate');
                setError(null);
              }}
            >
              Activate MRN
            </Button>
          </div>

          {!portalEnabled && hospitalName && (
            <div className="p-3 rounded-lg bg-warning-bg border border-warning-border text-warning-text text-xs font-medium">
              Patient Self-Service Portal is currently disabled for <strong>{hospitalName}</strong> ({tenantCode}). Ask Platform Admin to enable <code className="font-mono">patient_portal</code> in Module Management to allow patient activation &amp; login.
            </div>
          )}

          {error && (
            <div className="p-3 rounded-lg bg-critical-bg border border-critical-border text-critical-text text-xs font-medium">
              {error}
            </div>
          )}

          <form onSubmit={handleAuth} className="space-y-3">
            {mode === 'activate' ? (
              <>
                <p className="text-[11px] text-text-muted">
                  Already registered at the hospital reception? Enter your MRN, registered mobile, and date of birth to set your portal password.
                </p>
                <div>
                  <label className="block text-xs font-semibold text-text mb-1">Medical Record Number (MRN) *</label>
                  <Input
                    value={mrnInput}
                    onChange={(e) => setMrnInput(e.target.value)}
                    placeholder="e.g. MRN-20261214-437443"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-text mb-1">Registered Mobile Number *</label>
                  <Input
                    type="tel"
                    value={mobile}
                    onChange={(e) => setMobile(e.target.value)}
                    placeholder="10-digit mobile registered at reception"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-text mb-1">Date of Birth *</label>
                  <Input
                    type="date"
                    value={dobInput}
                    onChange={(e) => setDobInput(e.target.value)}
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-text mb-1">Set Portal Password *</label>
                  <div className="relative">
                    <Input
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Minimum 8 characters"
                      minLength={8}
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-text-muted hover:text-text cursor-pointer"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
              </>
            ) : mode === 'register' ? (
              <>
                <div>
                  <label className="block text-xs font-semibold text-text mb-1">Patient Name *</label>
                  <Input
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Enter your full name"
                    required
                  />
                </div>
                {branches.length > 1 && (
                  <Select
                    label="Select Branch *"
                    value={branchId}
                    onChange={(e) => setBranchId(e.target.value)}
                    options={[
                      { value: '', label: 'Choose a branch...' },
                      ...branches.map((b) => ({ value: b.id, label: b.name })),
                    ]}
                    required
                  />
                )}
                <div>
                  <label className="block text-xs font-semibold text-text mb-1">Mobile Number *</label>
                  <Input
                    type="tel"
                    value={mobile}
                    onChange={(e) => setMobile(e.target.value)}
                    placeholder="10-digit mobile number"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-text mb-1">Email *</label>
                  <Input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    required
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-text mb-1">Date of Birth (DD/MM/YYYY) *</label>
                    <DateInput
                      value={dobInput}
                      max={new Date().toISOString().slice(0, 10)}
                      onChange={(e) => setDobInput(e.target.value)}
                      required
                    />
                  </div>
                  <Select
                    label="Gender *"
                    value={genderInput}
                    onChange={(e) => setGenderInput(e.target.value as 'FEMALE' | 'MALE' | 'OTHER')}
                    options={[
                      { value: 'FEMALE', label: 'Female' },
                      { value: 'MALE', label: 'Male' },
                      { value: 'OTHER', label: 'Other' },
                    ]}
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-text mb-1">Create Password *</label>
                  <div className="relative">
                    <Input
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Minimum 8 characters"
                      minLength={8}
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-text-muted hover:text-text cursor-pointer"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <>
                <div>
                  <label className="block text-xs font-semibold text-text mb-1">Email, Mobile, or MRN *</label>
                  <Input
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="e.g. you@example.com or MRN-10001"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-text mb-1">Password *</label>
                  <div className="relative">
                    <Input
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-text-muted hover:text-text cursor-pointer"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
              </>
            )}

            <Button type="submit" className="w-full" disabled={loading || (Boolean(hospitalName) && !portalEnabled)}>
              {loading
                ? 'Please wait...'
                : mode === 'register'
                ? 'Create Account'
                : mode === 'activate'
                ? 'Verify & Activate Portal'
                : 'Sign In'}
            </Button>
          </form>
        </div>
      </div>
    );
  }

  const patient = dashboard.patient || {};
  const appointments: any[] = dashboard.appointments || [];
  const upcomingAppointments = appointments.filter((a) =>
    ['SCHEDULED', 'CHECKED_IN', 'IN_CONSULTATION'].includes(a.status)
  );
  const totalReports = (dashboard.verifiedLabs?.length || 0) + (dashboard.verifiedRadiology?.length || 0);
  const outstandingTotal = (dashboard.bills || []).reduce(
    (sum: number, b: any) => sum + Number(b.outstandingAmount || 0),
    0
  );

  const navItems: { id: PortalTab; label: string; icon: React.ComponentType<{ className?: string }>; count?: number }[] = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'profile', label: 'Profile & Allergies', icon: User },
    { id: 'appointments', label: 'Appointments', icon: Calendar, count: appointments.length },
    { id: 'history', label: 'Medical History', icon: HeartPulse, count: dashboard.encounters?.length || 0 },
    { id: 'reports', label: 'Lab & Radiology', icon: FileText, count: totalReports },
    { id: 'billing', label: 'Bills & Privacy', icon: IndianRupee, count: dashboard.bills?.length || 0 },
  ];

  return (
    <div className="min-h-screen bg-surface-subtle flex flex-col">
      <GuideTour
        ready={Boolean(portalToken && dashboard)}
        route={`/portal#${activeTab}`}
        home="/portal#overview"
        start={PORTAL_START}
        end={PORTAL_END}
        pages={PORTAL_GUIDES}
        context={GUIDE_CONTEXT}
        mayOpen={() => true}
        goTo={(route) => setActiveTab(route.split('#')[1] as PortalTab)}
        load={async () => (await patientPortalApi.guide(portalToken!)).data}
        save={async (event) => (await patientPortalApi.guide(portalToken!, event)).data.first}
        wholeScreen
      />
      {/* Top Portal Header */}
      <header className="bg-surface border-b border-border sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-brand text-brand-foreground flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-bold text-text truncate">
                {patient.firstName} {patient.lastName}
              </div>
              <div className="text-[11px] text-text-muted font-mono truncate">
                {patient.mrn} · {patient.bloodGroup || 'Blood Group N/A'} · {patient.gender || 'N/A'}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                setActiveTab('appointments');
                setShowBookForm(true);
              }}
            >
              <Plus className="w-4 h-4 mr-1" />
              Book Appointment
            </Button>
            <Button variant="outline" size="sm" onClick={() => showGuide('all')} aria-label="Guide">
              <HelpCircle className="w-4 h-4 sm:mr-1" />
              <span className="hidden sm:inline">Guide</span>
            </Button>
            <Button variant="outline" size="sm" onClick={handleSignOut}>
              <LogOut className="w-4 h-4 mr-1" />
              Sign Out
            </Button>
          </div>
        </div>
      </header>

      <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 flex-1 grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Navigation */}
        <aside className="lg:col-span-3 space-y-2">
          <div className="bg-surface border border-border rounded-xl p-2 flex lg:flex-col gap-1 overflow-x-auto">
            {navItems.map(({ id, label, icon: Icon, count }) => {
              const active = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTab(id)}
                  className={`flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${active
                      ? 'bg-brand text-brand-foreground'
                      : 'text-text-muted hover:bg-surface-subtle hover:text-text'
                    }`}
                >
                  <span className="flex items-center gap-2">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{label}</span>
                  </span>
                  {count !== undefined && (
                    <span
                      className={`px-1.5 py-0.5 rounded-full text-[10px] font-semibold ${active ? 'bg-brand-foreground/20 text-brand-foreground' : 'bg-surface-subtle text-text-muted'
                        }`}
                    >
                      {count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="hidden lg:block bg-surface border border-border rounded-xl p-4 space-y-2 text-xs">
            <div className="font-semibold text-text">Patient Summary</div>
            <div className="flex items-center gap-2 text-text-muted">
              <Phone className="w-3.5 h-3.5 shrink-0" />
              <span>{patient.mobile || 'No mobile'}</span>
            </div>
            <div className="flex items-center gap-2 text-text-muted">
              <Mail className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{patient.email || 'No email'}</span>
            </div>
            <div className="flex items-start gap-2 text-text-muted">
              <MapPin className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>
                {[patient.city, patient.state].filter(Boolean).join(', ') || 'Address on file'}
              </span>
            </div>
          </div>
        </aside>

        {/* Main Portal Content */}
        <main className="lg:col-span-9 space-y-5">
          {error && (
            <div className="p-3.5 rounded-xl bg-critical-bg border border-critical-border text-critical-text text-xs font-medium flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
          {notice && (
            <div className="p-3.5 rounded-xl bg-stable-bg border border-border text-stable-text text-xs font-medium flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{notice}</span>
            </div>
          )}

          {/* Overview Tab */}
          {activeTab === 'overview' && (
            <div className="space-y-5">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <button
                  type="button"
                  onClick={() => setActiveTab('appointments')}
                  className="bg-surface border border-border rounded-xl p-4 text-left hover:border-brand/50 transition-colors cursor-pointer"
                >
                  <div className="text-[11px] text-text-muted">Upcoming Visits</div>
                  <div className="text-2xl font-bold text-text mt-1">{upcomingAppointments.length}</div>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('history')}
                  className="bg-surface border border-border rounded-xl p-4 text-left hover:border-brand/50 transition-colors cursor-pointer"
                >
                  <div className="text-[11px] text-text-muted">Prescriptions</div>
                  <div className="text-2xl font-bold text-text mt-1">{dashboard.prescriptions?.length || 0}</div>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('reports')}
                  className="bg-surface border border-border rounded-xl p-4 text-left hover:border-brand/50 transition-colors cursor-pointer"
                >
                  <div className="text-[11px] text-text-muted">Verified Reports</div>
                  <div className="text-2xl font-bold text-text mt-1">{totalReports}</div>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('billing')}
                  className="bg-surface border border-border rounded-xl p-4 text-left hover:border-brand/50 transition-colors cursor-pointer"
                >
                  <div className="text-[11px] text-text-muted">Balance Due</div>
                  <div className="text-2xl font-bold text-text mt-1">₹{outstandingTotal.toFixed(0)}</div>
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="bg-surface border border-border rounded-xl p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-sm font-bold text-text">
                      <Calendar className="w-4 h-4 text-brand" />
                      Recent &amp; Upcoming Appointments
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveTab('appointments')}
                      className="text-xs font-medium text-brand hover:underline cursor-pointer"
                    >
                      View all
                    </button>
                  </div>
                  {appointments.length === 0 ? (
                    <p className="text-xs text-text-muted">No appointments yet. Book your next visit anytime.</p>
                  ) : (
                    <div className="space-y-2">
                      {appointments.slice(0, 3).map((a: any) => (
                        <div key={a.id} className="p-3 rounded-lg border border-border bg-surface-subtle text-xs flex items-center justify-between gap-2">
                          <div>
                            <div className="font-semibold text-text">
                              {new Date(a.appointmentDate).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })} ·{' '}
                              {a.startTime ? new Date(a.startTime).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' }) : ''}
                            </div>
                            <div className="text-text-muted">
                              {a.doctor?.user ? `Dr. ${a.doctor.user.firstName} ${a.doctor.user.lastName}` : 'Doctor'} · {a.department?.name || 'General'}
                            </div>
                          </div>
                          <Badge variant={a.status === 'CANCELLED' ? 'critical' : 'stable'} size="sm">
                            {a.status}
                          </Badge>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="bg-surface border border-border rounded-xl p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-sm font-bold text-text">
                      <AlertTriangle className="w-4 h-4 text-warning" />
                      Allergies &amp; Medical Alerts
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveTab('profile')}
                      className="text-xs font-medium text-brand hover:underline cursor-pointer"
                    >
                      Profile
                    </button>
                  </div>
                  {(dashboard.allergies || []).length === 0 ? (
                    <p className="text-xs text-text-muted">No known allergies recorded on file.</p>
                  ) : (
                    <div className="space-y-2">
                      {dashboard.allergies.map((al: any) => (
                        <div
                          key={al.id}
                          className="text-xs border border-border rounded-lg p-2.5 flex items-center justify-between"
                        >
                          <div>
                            <div className="font-semibold text-text">{al.allergen}</div>
                            <div className="text-text-muted">{al.reaction || 'Reaction not specified'}</div>
                          </div>
                          <Badge variant={al.severity === 'SEVERE' ? 'critical' : 'warning'} size="sm">
                            {al.severity}
                          </Badge>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Profile & Allergies Tab */}
          {activeTab === 'profile' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="bg-surface border border-border rounded-xl p-5 space-y-4">
                <div className="flex items-center gap-2 text-sm font-bold text-text">
                  <User className="w-4 h-4 text-brand" />
                  Personal &amp; Contact Details
                </div>
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <span className="text-text-muted">Full Name</span>
                    <div className="font-semibold text-text mt-0.5">
                      {patient.firstName} {patient.lastName}
                    </div>
                  </div>
                  <div>
                    <span className="text-text-muted">Date of Birth</span>
                    <div className="font-semibold text-text mt-0.5">
                      {patient.dateOfBirth ? new Date(patient.dateOfBirth).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'N/A'}
                    </div>
                  </div>
                  <div>
                    <span className="text-text-muted">Mobile</span>
                    <div className="font-semibold text-text mt-0.5">{patient.mobile || 'N/A'}</div>
                  </div>
                  <div>
                    <span className="text-text-muted">Email</span>
                    <div className="font-semibold text-text mt-0.5">{patient.email || 'Not recorded'}</div>
                  </div>
                  <div className="col-span-2">
                    <span className="text-text-muted">Address</span>
                    <div className="font-semibold text-text mt-0.5">
                      {[patient.address, patient.city, patient.state, patient.postalCode]
                        .filter(Boolean)
                        .join(', ') || 'Not recorded'}
                    </div>
                  </div>
                </div>

                {(patient.emergencyContacts || []).length > 0 && (
                  <div className="border-t border-border pt-3 space-y-1.5">
                    <div className="text-xs font-semibold text-text">Emergency Contacts</div>
                    {patient.emergencyContacts.map((ec: any) => (
                      <div key={ec.id} className="text-xs text-text-muted">
                        {ec.name} ({ec.relationship}) — {ec.phone}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="bg-surface border border-border rounded-xl p-5 space-y-3">
                <div className="flex items-center gap-2 text-sm font-bold text-text">
                  <AlertTriangle className="w-4 h-4 text-warning" />
                  Recorded Allergies ({dashboard.allergies?.length || 0})
                </div>
                {(dashboard.allergies || []).length === 0 ? (
                  <p className="text-xs text-text-muted">No known allergies recorded.</p>
                ) : (
                  <div className="space-y-2">
                    {dashboard.allergies.map((al: any) => (
                      <div
                        key={al.id}
                        className="text-xs border border-border rounded-lg p-3 flex items-center justify-between"
                      >
                        <div>
                          <div className="font-semibold text-text">{al.allergen}</div>
                          <div className="text-text-muted">{al.reaction || 'Reaction not specified'}</div>
                        </div>
                        <Badge variant={al.severity === 'SEVERE' ? 'critical' : 'warning'} size="sm">
                          {al.severity}
                        </Badge>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Appointments Tab */}
          {activeTab === 'appointments' && (
            <div className="space-y-4">
              {showBookForm && (
                <form
                  onSubmit={handleBookAppointment}
                  className="bg-surface border border-border rounded-xl p-5 space-y-4 shadow-xs"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Stethoscope className="w-4 h-4 text-brand" />
                      <h2 className="text-sm font-bold text-text">Book New Appointment</h2>
                    </div>
                    <Button type="button" variant="ghost" size="sm" onClick={() => setShowBookForm(false)}>
                      Close
                    </Button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <Select
                      label="Branch *"
                      value={bookForm.branchId}
                      onChange={(e: any) => {
                        const nextBranchId = e.target.value;
                        const nextDepts = bookingOptions.departments.filter((d) => d.branchId === nextBranchId);
                        const nextDeptId = nextDepts[0]?.id || '';
                        const nextDoc =
                          bookingOptions.doctors.find(
                            (doc) => doc.branchId === nextBranchId && (!nextDeptId || doc.departmentId === nextDeptId)
                          ) || bookingOptions.doctors.find((doc) => doc.branchId === nextBranchId);
                        setBookForm({
                          ...bookForm,
                          branchId: nextBranchId,
                          departmentId: nextDeptId,
                          doctorId: nextDoc?.id || '',
                        });
                      }}
                      options={bookingOptions.branches.map((b) => ({ value: b.id, label: b.name }))}
                      required
                    />
                    <Select
                      label="Department *"
                      value={bookForm.departmentId}
                      onChange={(e: any) => {
                        const nextDeptId = e.target.value;
                        const nextDoc = bookingOptions.doctors.find(
                          (doc) =>
                            (!bookForm.branchId || doc.branchId === bookForm.branchId) &&
                            (!nextDeptId || !doc.departmentId || doc.departmentId === nextDeptId)
                        );
                        setBookForm({
                          ...bookForm,
                          departmentId: nextDeptId,
                          doctorId: nextDoc?.id || '',
                        });
                      }}
                      options={filteredDepts.map((d) => ({ value: d.id, label: d.name }))}
                      required
                    />
                    <Select
                      label="Doctor *"
                      value={bookForm.doctorId}
                      onChange={(e: any) => setBookForm({ ...bookForm, doctorId: e.target.value })}
                      options={filteredDoctors.map((doc) => ({
                        value: doc.id,
                        label: `${doc.name}${doc.specialization ? ` (${doc.specialization})` : ''}`,
                      }))}
                      required
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <Input
                      label="Date *"
                      type="date"
                      min={new Date().toISOString().split('T')[0]}
                      value={bookForm.appointmentDate}
                      onChange={(e) => setBookForm({ ...bookForm, appointmentDate: e.target.value })}
                      required
                    />
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-semibold text-text mb-1">
                        Available Slots (IST) *
                      </label>
                      {loadingPortalSlots ? (
                        <div className="text-xs text-text-muted py-2">Loading doctor slots...</div>
                      ) : portalSlots.length === 0 ? (
                        <div className="text-xs text-warning-text bg-warning-bg border border-warning-border rounded-lg p-2.5">
                          {portalSlotsMsg || 'No slots available for this doctor on the selected date.'}
                        </div>
                      ) : (
                        <div className="grid grid-cols-3 sm:grid-cols-4 gap-1.5 max-h-40 overflow-y-auto p-1 border border-border rounded-lg">
                          {portalSlots.map((slot) => {
                            const selected = bookForm.selectedStartTime === slot.startTime;
                            const label = new Date(slot.startTime).toLocaleTimeString('en-IN', {
                              timeZone: 'Asia/Kolkata',
                              hour: '2-digit',
                              minute: '2-digit',
                              hour12: true,
                            });
                            return (
                              <button
                                key={slot.startTime}
                                type="button"
                                disabled={!slot.isAvailable}
                                onClick={() =>
                                  setBookForm((prev) => ({
                                    ...prev,
                                    selectedStartTime: slot.startTime,
                                    selectedEndTime: slot.endTime,
                                  }))
                                }
                                className={`px-2 py-1.5 rounded text-xs font-mono border transition-colors ${
                                  selected
                                    ? 'bg-brand text-brand-foreground border-brand font-semibold'
                                    : slot.isAvailable
                                      ? 'bg-surface border-border text-text hover:border-brand'
                                      : 'bg-surface-subtle border-border text-text-muted opacity-50 cursor-not-allowed line-through'
                                }`}
                              >
                                {label}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                  <Input
                    label="Reason for Visit"
                    value={bookForm.reason}
                    onChange={(e) => setBookForm({ ...bookForm, reason: e.target.value })}
                    placeholder="e.g. Routine follow-up or consultation"
                  />
                  <div className="flex justify-end gap-2">
                    <Button type="button" variant="outline" size="sm" onClick={() => setShowBookForm(false)}>
                      Cancel
                    </Button>
                    <Button type="submit" size="sm" isLoading={bookingBusy}>
                      Confirm Appointment
                    </Button>
                  </div>
                </form>
              )}

              <div className="bg-surface border border-border rounded-xl p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-sm font-bold text-text">
                    <Calendar className="w-4 h-4 text-brand" />
                    Your Appointments ({appointments.length})
                  </div>
                  {!showBookForm && (
                    <Button size="sm" onClick={() => setShowBookForm(true)}>
                      <Plus className="w-4 h-4 mr-1" />
                      New Appointment
                    </Button>
                  )}
                </div>
                {appointments.length === 0 ? (
                  <p className="text-xs text-text-muted">No appointments found.</p>
                ) : (
                  <div className="space-y-2.5">
                    {appointments.map((a: any) => (
                      <div
                        key={a.id}
                        className="text-xs border border-border rounded-lg p-3.5 flex flex-wrap items-center justify-between gap-3 hover:bg-surface-subtle/50"
                      >
                        <div className="space-y-0.5">
                          <div className="font-semibold text-text flex items-center gap-2">
                            <Clock className="w-3.5 h-3.5 text-brand" />
                            <span>
                              {new Date(a.appointmentDate).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })} ·{' '}
                              {a.startTime
                                ? new Date(a.startTime).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })
                                : ''}
                            </span>
                            {a.doctor?.user && (
                              <span>
                                — Dr. {a.doctor.user.firstName} {a.doctor.user.lastName}
                              </span>
                            )}
                          </div>
                          <div className="text-text-muted">
                            {a.department?.name || 'General'} {a.branch?.name ? `· ${a.branch.name}` : ''}
                            {a.reason ? ` · ${a.reason}` : ''}
                          </div>
                        </div>
                        <div className="shrink-0 flex items-center justify-end gap-2.5 min-w-[220px]">
                          {a.queues?.[0]?.queueNumber && (
                            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-brand/10 text-brand border border-brand/20 whitespace-nowrap">
                              Token: {a.queues[0].queueNumber}
                            </span>
                          )}
                          <Badge
                            variant={
                              a.status === 'CANCELLED' || a.status === 'REJECTED'
                                ? 'critical'
                                : a.status === 'CONFIRMED' || a.status === 'ARRIVED' || a.status === 'COMPLETED'
                                ? 'stable'
                                : a.status === 'REQUESTED' || a.status === 'RESCHEDULE_REQUESTED'
                                ? 'warning'
                                : 'info'
                            }
                            size="sm"
                          >
                            {a.status}
                          </Badge>
                          {a.status === 'SCHEDULED' && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => handleCancelAppointment(a.id)}
                            >
                              <XCircle className="w-3.5 h-3.5 mr-1" />
                              Cancel
                            </Button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Medical History & Prescriptions Tab */}
          {activeTab === 'history' && (
            <div className="space-y-4">
              <div className="bg-surface border border-border rounded-xl p-5 space-y-3">
                <div className="flex items-center gap-2 text-sm font-bold text-text">
                  <HeartPulse className="w-4 h-4 text-brand" />
                  Clinical Encounters &amp; Diagnoses ({dashboard.encounters?.length || 0})
                </div>
                {(dashboard.encounters || []).length === 0 ? (
                  <p className="text-xs text-text-muted">No clinical encounters recorded yet.</p>
                ) : (
                  <div className="space-y-3">
                    {dashboard.encounters.map((enc: any) => {
                      const vitals = enc.vitals?.[0];
                      const hist = enc.clinicalHistory;
                      return (
                        <div key={enc.id} className="border border-border rounded-lg p-3.5 text-xs space-y-2">
                          <div className="flex items-center justify-between">
                            <div className="font-semibold text-text">
                              {new Date(enc.startTime).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })} · {enc.type}
                              {enc.doctor?.user
                                ? ` — Dr. ${enc.doctor.user.firstName} ${enc.doctor.user.lastName}`
                                : ''}
                            </div>
                            <Badge variant="neutral" size="sm">
                              {enc.status}
                            </Badge>
                          </div>
                          {hist?.chiefComplaint && (
                            <div>
                              <span className="text-text-muted">Chief Complaint:</span> {hist.chiefComplaint}
                            </div>
                          )}
                          {hist?.pastMedical && (
                            <div>
                              <span className="text-text-muted">Past Medical History:</span> {hist.pastMedical}
                            </div>
                          )}
                          {(enc.diagnoses || []).length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                              {enc.diagnoses.map((d: any) => (
                                <Badge key={d.id} variant="info" size="sm">
                                  {d.diagnosisCode ? `${d.diagnosisCode}: ` : ''}
                                  {d.description}
                                </Badge>
                              ))}
                            </div>
                          )}
                          {vitals && (
                            <div className="text-text-muted font-mono bg-surface-subtle rounded-md px-2.5 py-1.5">
                              Vitals: BP {vitals.bpSystolic || '-'}/{vitals.bpDiastolic || '-'} · Pulse{' '}
                              {vitals.pulse || '-'} · Temp {vitals.temperature ? `${Number(vitals.temperature).toFixed(1)} °C` : '-'} · SpO2 {vitals.spo2 || '-'}%
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="bg-surface border border-border rounded-xl p-5 space-y-3">
                <div className="flex items-center gap-2 text-sm font-bold text-text">
                  <Calendar className="w-4 h-4 text-brand" />
                  Follow-Up Plans ({dashboard.followUps?.length || 0})
                </div>
                {(dashboard.followUps || []).length === 0 ? (
                  <p className="text-xs text-text-muted">No follow-up visits scheduled.</p>
                ) : (
                  <div className="space-y-2">
                    {dashboard.followUps.map((fu: any) => (
                      <div key={fu.id} className="border border-border rounded-lg p-3 text-xs flex justify-between items-center gap-2">
                        <div>
                          <div className="font-semibold text-text">
                            {new Date(fu.followUpDate).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}
                            {fu.doctor?.user ? ` — Dr. ${fu.doctor.user.firstName} ${fu.doctor.user.lastName}` : ''}
                          </div>
                          {fu.reason && <div className="text-text-muted">{fu.reason}</div>}
                          {fu.instructions && <div className="text-[11px] text-text-muted">{fu.instructions}</div>}
                        </div>
                        <Badge variant={fu.status === 'COMPLETED' ? 'stable' : 'info'} size="sm">
                          {fu.status}
                        </Badge>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="bg-surface border border-border rounded-xl p-5 space-y-3">
                <div className="flex items-center gap-2 text-sm font-bold text-text">
                  <FileText className="w-4 h-4 text-brand" />
                  Inpatient Admissions &amp; Discharge Summaries ({dashboard.admissions?.length || 0})
                </div>
                {(dashboard.admissions || []).length === 0 ? (
                  <p className="text-xs text-text-muted">No inpatient admissions recorded.</p>
                ) : (
                  <div className="space-y-3">
                    {dashboard.admissions.map((adm: any) => {
                      const activeBed = (adm.bedAllocations || [])[0]?.bed;
                      const ds = adm.dischargeSummary;
                      return (
                        <div key={adm.id} className="border border-border rounded-lg p-3.5 text-xs space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-text">
                              {adm.admissionNumber} · Admitted{' '}
                              {new Date(adm.admissionDate).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}
                              {activeBed ? ` · ${activeBed.ward?.name || ''} ${activeBed.bedNumber}` : ''}
                            </span>
                            <Badge variant={adm.status === 'DISCHARGED' ? 'stable' : 'info'} size="sm">
                              {adm.status}
                            </Badge>
                          </div>
                          {ds && (
                            <div className="bg-surface-subtle rounded-md p-2.5 space-y-1 border border-border">
                              <div className="font-semibold text-text">
                                Discharge Summary ({ds.summaryNumber || ds.status})
                              </div>
                              {ds.finalDiagnosis && (
                                <div><span className="text-text-muted">Final Diagnosis:</span> {ds.finalDiagnosis}</div>
                              )}
                              {ds.hospitalCourse && (
                                <div><span className="text-text-muted">Hospital Course:</span> {ds.hospitalCourse}</div>
                              )}
                              {ds.medications && (
                                <div><span className="text-text-muted">Discharge Medications:</span> {ds.medications}</div>
                              )}
                              {ds.followUpPlan && (
                                <div><span className="text-text-muted">Follow-Up Plan:</span> {ds.followUpPlan}</div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Prescriptions & Medications */}
              <div className="bg-surface border border-border rounded-xl p-5 space-y-3">
                <div className="flex items-center gap-2 text-sm font-bold text-text">
                  <Pill className="w-4 h-4 text-brand" />
                  Prescriptions &amp; Medications ({dashboard.prescriptions?.length || 0})
                </div>
                {(dashboard.prescriptions || []).length === 0 ? (
                  <p className="text-xs text-text-muted">No prescriptions recorded yet.</p>
                ) : (
                  <div className="space-y-3">
                    {dashboard.prescriptions.map((rx: any) => (
                      <div key={rx.id} className="border border-border rounded-lg p-3.5 text-xs space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-text">
                            {new Date(rx.createdAt).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}
                            {rx.doctor?.user
                              ? ` — Dr. ${rx.doctor.user.firstName} ${rx.doctor.user.lastName}`
                              : ''}
                          </span>
                          <Badge variant="neutral" size="sm">
                            {rx.status}
                          </Badge>
                        </div>
                        <div className="space-y-1">
                          {(rx.items || []).map((item: any) => (
                            <div key={item.id} className="text-text-muted">
                              <span className="font-medium text-text">{item.medicationName}</span> — {item.dosage},{' '}
                              {item.frequency} {item.duration ? `(${item.duration})` : ''}
                              {item.instructions ? ` · ${item.instructions}` : ''}
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Reports Tab */}
          {activeTab === 'reports' && (
            <div className="space-y-4">
              <div className="bg-surface border border-border rounded-xl p-5 space-y-3">
                <div className="flex items-center gap-2 text-sm font-bold text-text">
                  <FileText className="w-4 h-4 text-brand" />
                  Verified Laboratory Reports ({dashboard.verifiedLabs?.length || 0})
                </div>
                {(dashboard.verifiedLabs || []).length === 0 ? (
                  <p className="text-xs text-text-muted">No verified laboratory reports available.</p>
                ) : (
                  <div className="space-y-3">
                    {dashboard.verifiedLabs.map((l: any) => (
                      <div key={l.id} className="border border-border rounded-lg p-3.5 text-xs space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-text">{l.orderItem?.testName || l.sampleId}</span>
                          <div className="flex items-center gap-2">
                            {l.reportFile && portalToken && (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={async () => {
                                  const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1';
                                  const res = await fetch(`${base}/patient-portal/me/lab-reports/${encodeURIComponent(l.id)}/file`, {
                                    headers: { Authorization: `Bearer ${portalToken}` },
                                  });
                                  if (!res.ok) return;
                                  const blob = await res.blob();
                                  const url = URL.createObjectURL(blob);
                                  const a = document.createElement('a');
                                  a.href = url;
                                  a.download = l.reportFile.fileName || `lab-report-${l.sampleId}.pdf`;
                                  a.click();
                                  URL.revokeObjectURL(url);
                                }}
                              >
                                Download Report
                              </Button>
                            )}
                            <Badge variant="stable" size="sm">
                              VERIFIED
                            </Badge>
                          </div>
                        </div>
                        {(l.results || []).map((r: any) => {
                          const flag = r.flag || 'NORMAL';
                          const flagVariant =
                            flag.includes('CRITICAL')
                              ? 'critical'
                              : flag === 'LOW' || flag === 'HIGH'
                                ? 'warning'
                                : 'stable';
                          return (
                            <div
                              key={r.id}
                              className="flex flex-wrap items-center justify-between gap-2 text-text-muted border-t border-border pt-1.5"
                            >
                              <span>{r.parameterName || 'Parameter'}</span>
                              <div className="flex items-center gap-2">
                                <span className="font-mono text-text">
                                  {r.resultValue ?? r.value} {r.unit || ''}{' '}
                                  {r.referenceRange ? `(Ref: ${r.referenceRange})` : ''}
                                </span>
                                <Badge variant={flagVariant} size="sm">
                                  {flag}
                                </Badge>
                              </div>
                            </div>
                          );
                        })}
                        {(l.verifiedByName || l.verifiedAt) && (
                          <div className="text-[11px] text-text-muted pt-1 border-t border-border flex justify-between">
                            <span>Verified by: {l.verifiedByName || 'Pathologist'}</span>
                            <span>
                              {l.verifiedAt
                                ? new Date(l.verifiedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })
                                : ''}
                            </span>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="bg-surface border border-border rounded-xl p-5 space-y-3">
                <div className="flex items-center gap-2 text-sm font-bold text-text">
                  <FileText className="w-4 h-4 text-brand" />
                  Verified Radiology Reports ({dashboard.verifiedRadiology?.length || 0})
                </div>
                {(dashboard.verifiedRadiology || []).length === 0 ? (
                  <p className="text-xs text-text-muted">No verified radiology reports available.</p>
                ) : (
                  <div className="space-y-3">
                    {dashboard.verifiedRadiology.map((rad: any) => (
                      <div key={rad.id} className="border border-border rounded-lg p-3.5 text-xs space-y-1.5">
                        <div className="flex items-center justify-between">
                          <div>
                            <span className="font-semibold text-text">
                              {rad.orderItem?.testName || rad.studyNumber}
                            </span>
                            {(rad.hospitalName || rad.report?.reportedAt) && (
                              <div className="text-[11px] text-text-muted">
                                {rad.hospitalName ? `${rad.hospitalName} · ` : ''}
                                {rad.report?.reportedAt
                                  ? new Date(rad.report.reportedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })
                                  : ''}
                              </div>
                            )}
                          </div>
                          <Badge variant="stable" size="sm">
                            VERIFIED
                          </Badge>
                        </div>
                        {rad.report?.findings && (
                          <div>
                            <span className="text-text-muted">Findings:</span> {rad.report.findings}
                          </div>
                        )}
                        {rad.report?.impression && (
                          <div>
                            <span className="text-text-muted">Impression:</span> {rad.report.impression}
                          </div>
                        )}
                        {Array.isArray(rad.images) && rad.images.length > 0 && portalToken && (
                          <div className="pt-2 space-y-2 border-t border-border">
                            <span className="text-text-muted font-medium block">Uploaded Images:</span>
                            <div className="flex flex-wrap gap-3">
                              {rad.images.map((img: any) => (
                                <PortalRadiologyImage key={img.id} image={img} portalToken={portalToken} />
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Patient Self-Uploaded Medical Documents */}
              <div className="bg-surface border border-border rounded-xl p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-bold text-text">
                    <FileText className="w-4 h-4 text-brand" />
                    My Uploaded Medical Documents ({portalDocs.length})
                  </div>
                </div>
                <p className="text-xs text-text-muted">
                  Upload previous reports, external prescriptions, or scans (PDF, JPG, PNG, DOC, DOCX up to 10 MB) so your treating doctor can review them.
                </p>

                {docFeedback && (
                  <div
                    className={`p-2.5 rounded-lg text-xs border ${
                      docFeedback.type === 'error'
                        ? 'bg-critical-bg border-critical-border text-critical-text'
                        : 'bg-stable-bg border-stable-border text-stable-text'
                    }`}
                  >
                    {docFeedback.text}
                  </div>
                )}

                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!portalToken || !docFile || !docForm.documentName.trim() || docUploading) return;
                    setDocUploading(true);
                    setDocFeedback(null);
                    try {
                      const fd = new FormData();
                      fd.append('file', docFile);
                      fd.append('documentName', docForm.documentName.trim());
                      fd.append('documentType', docForm.documentType);
                      if (docForm.documentDate) fd.append('documentDate', docForm.documentDate);
                      if (docForm.description.trim()) fd.append('description', docForm.description.trim());
                      await patientPortalApi.uploadDocument(portalToken, fd);
                      setDocForm({
                        documentName: '',
                        documentType: 'Previous Medical Reports',
                        documentDate: new Date().toISOString().slice(0, 10),
                        description: '',
                      });
                      setDocFile(null);
                      setDocFeedback({ type: 'success', text: 'Medical document uploaded successfully.' });
                      await loadDashboard(portalToken);
                    } catch (err: any) {
                      setDocFeedback({ type: 'error', text: err?.message || 'Failed to upload document' });
                    } finally {
                      setDocUploading(false);
                    }
                  }}
                  className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 rounded-lg bg-surface-subtle/50 border border-border"
                >
                  <div>
                    <label className="block text-xs font-semibold text-text mb-1">Document Name *</label>
                    <Input
                      required
                      value={docForm.documentName}
                      onChange={(e) => setDocForm((p) => ({ ...p, documentName: e.target.value }))}
                      placeholder="e.g. Outside Blood Test Report"
                    />
                  </div>
                  <Select
                    label="Document Type *"
                    value={docForm.documentType}
                    onChange={(e) => setDocForm((p) => ({ ...p, documentType: e.target.value }))}
                    options={[
                      { value: 'Previous Medical Reports', label: 'Previous Medical Reports' },
                      { value: 'External Prescriptions', label: 'External Prescriptions' },
                      { value: 'Blood Test Reports', label: 'Lab / Blood Test Report' },
                      { value: 'Other Imaging Reports', label: 'X-Ray / Scan / Imaging Report' },
                      { value: 'Insurance Documents', label: 'Insurance Document' },
                      { value: 'Other Supporting Documents', label: 'Other Medical Document' },
                    ]}
                  />
                  <div>
                    <label className="block text-xs font-semibold text-text mb-1">Document Date</label>
                    <DateInput
                      value={docForm.documentDate}
                      max={new Date().toISOString().slice(0, 10)}
                      onChange={(e) => setDocForm((p) => ({ ...p, documentDate: e.target.value }))}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-text mb-1">Attach File * (max 10 MB)</label>
                    <input
                      type="file"
                      accept=".pdf,.jpg,.jpeg,.png,.doc,.docx"
                      required
                      onChange={(e) => setDocFile(e.target.files?.[0] || null)}
                      className="w-full text-xs border border-border rounded-md px-2.5 py-1.5 bg-surface text-text"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold text-text mb-1">Notes (Optional)</label>
                    <Input
                      value={docForm.description}
                      onChange={(e) => setDocForm((p) => ({ ...p, description: e.target.value }))}
                      placeholder="Brief note for your doctor..."
                    />
                  </div>
                  <div className="sm:col-span-2 flex justify-end">
                    <Button type="submit" size="sm" isLoading={docUploading} disabled={docUploading || !docFile}>
                      Upload Document
                    </Button>
                  </div>
                </form>

                {portalDocs.length === 0 ? (
                  <p className="text-xs text-text-muted">No uploaded documents yet.</p>
                ) : (
                  <div className="space-y-2">
                    {portalDocs.map((d: any) => (
                      <div
                        key={d.id}
                        className="text-xs border border-border rounded-lg p-3 flex flex-wrap items-center justify-between gap-2"
                      >
                        <div>
                          <div className="font-semibold text-text">{d.documentName}</div>
                          <div className="text-text-muted">
                            {d.documentType} ·{' '}
                            {new Date(d.documentDate || d.createdAt).toLocaleDateString('en-IN', {
                              timeZone: 'Asia/Kolkata',
                            })}{' '}
                            · {d.fileName}
                          </div>
                        </div>
                        {portalToken && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => patientPortalApi.downloadDocument(portalToken, d.id, d.fileName)}
                          >
                            <Download className="w-3.5 h-3.5 mr-1" />
                            Download
                          </Button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Billing, Privacy & Support Tab */}
          {activeTab === 'billing' && (
            <div className="space-y-4">
              <div className="bg-surface border border-border rounded-xl p-5 space-y-3">
                <div className="flex items-center gap-2 text-sm font-bold text-text">
                  <IndianRupee className="w-4 h-4 text-brand" />
                  Bills &amp; Invoices ({dashboard.bills?.length || 0})
                </div>
                {(dashboard.bills || []).length === 0 ? (
                  <p className="text-xs text-text-muted">No bills found.</p>
                ) : (
                  <div className="space-y-2">
                    {dashboard.bills.map((b: any) => (
                      <div
                        key={b.id}
                        className="text-xs border border-border rounded-lg p-3.5 flex flex-wrap items-center justify-between gap-2"
                      >
                        <div>
                          <div className="font-mono font-semibold text-text">{b.billNumber}</div>
                          <div className="text-text-muted">
                            {new Date(b.billDate).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })} · Total: ₹
                            {Number(b.grossTotal || 0).toFixed(2)} · Paid: ₹
                            {Number(b.paidAmount || 0).toFixed(2)}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <Badge variant={b.status === 'PAID' ? 'stable' : 'warning'} size="sm">
                            {b.status}
                          </Badge>
                          <span className="font-mono font-bold text-text">
                            Due: ₹{Number(b.outstandingAmount || 0).toFixed(2)}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="bg-surface border border-border rounded-xl p-5 space-y-3">
                <div className="flex items-center gap-2 text-sm font-bold text-text">
                  <ShieldCheck className="w-4 h-4 text-brand" />
                  Privacy &amp; DPDP Consents
                </div>
                {(dashboard.consents || []).length === 0 ? (
                  <p className="text-xs text-text-muted">No consent records found.</p>
                ) : (
                  <div className="space-y-2">
                    {dashboard.consents.map((c: any) => (
                      <div
                        key={c.id}
                        className="text-xs border border-border rounded-lg p-3.5 flex items-center justify-between gap-2"
                      >
                        <div>
                          <div className="font-semibold text-text">
                            {c.purpose || c.consentType || 'Data Consent'}
                          </div>
                          <div className="text-text-muted">
                            Granted: {new Date(c.grantedAt).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <Badge variant={c.status === 'WITHDRAWN' ? 'neutral' : 'stable'} size="sm">
                            {c.status}
                          </Badge>
                          {c.status !== 'WITHDRAWN' && (
                            <Button variant="outline" size="sm" onClick={() => handleWithdrawConsent(c.id)}>
                              Withdraw
                            </Button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <form onSubmit={handleSupport} className="bg-surface border border-border rounded-xl p-5 space-y-3">
                <div className="flex items-center gap-2 text-sm font-bold text-text">
                  <HelpCircle className="w-4 h-4 text-brand" />
                  Submit Support / Record Correction Request
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <Input
                    label="Subject *"
                    value={supportSubject}
                    onChange={(e) => setSupportSubject(e.target.value)}
                    placeholder="e.g. Update phone number or request report"
                    required
                  />
                  <Input
                    label="Details *"
                    value={supportDesc}
                    onChange={(e) => setSupportDesc(e.target.value)}
                    placeholder="Describe your request"
                    required
                  />
                </div>
                <div className="flex justify-end">
                  <Button type="submit" size="sm" isLoading={supportBusy}>
                    Submit Request
                  </Button>
                </div>
              </form>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
