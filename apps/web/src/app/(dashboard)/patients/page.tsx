'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  DataTable,
  Button,
  Input,
  DateInput,
  Select,
  Badge,
  Dialog,
  EmptyState,
  ErrorState,
  TableSkeletonRows,
  ToastContainer,
} from '@enterprise-hms/ui';
import { formatBloodGroup } from '@/lib/validation';
import type { ToastMessage, ToastVariant } from '@enterprise-hms/ui';
import {
  UserPlus,
  AlertTriangle,
  Eye,
  Users,
  Search,
  X,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Check,
} from 'lucide-react';
import { ColumnDef } from '@tanstack/react-table';
import { patientsApi } from '@/lib/api';
import { PinLocalitySelector } from '@/components/PinCodeLookup';
import { usePermissions } from '@/lib/permissions';
import { formatDateIN, maskPhoneIN } from '@/lib/dateFormat';
import {
  BLOOD_GROUPS,
  calculateAgeFromDob,
  validatePersonName,
  validateIndianMobile,
  validateEmail,
  validatePinCode,
  validateDob,
  validateAge,
  validateAadhaar,
  validateFreeText,
  restrictDigits,
  restrictPersonName,
  focusFirstInvalidField,
} from '@/lib/validation';

interface PatientRecord {
  id: string;
  mrn: string;
  firstName: string;
  lastName: string;
  dateOfBirth: string;
  gender: string;
  mobile: string;
  email?: string;
  bloodGroup?: string;
  status: string;
  allergies?: Array<{ allergen: string }>;
  alerts?: Array<{ description: string; severity: string }>;
  createdAt: string;
}

function FieldError({ msg }: { msg?: string | null }) {
  if (!msg) return null;
  return <p className="text-xs text-critical mt-1">{msg}</p>;
}

export default function PatientsDirectoryPage() {
  const router = useRouter();
  const { can } = usePermissions();
  const [patients, setPatients] = useState<PatientRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [genderFilter, setGenderFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const limit = 20;
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const showToast = useCallback((title: string, description?: string, variant: ToastVariant = 'info') => {
    const id = `toast-${Date.now().toString(36)}-${typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID().slice(0, 6) : '0'}`;
    setToasts((prev) => [...prev, { id, title, description, variant }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5000);
  }, []);

  // Debounce server-side search query
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearchQuery(searchInput.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // Registration Modal State
  const [isRegisterOpen, setIsRegisterOpen] = useState(false);
  const [regStep, setRegStep] = useState<1 | 2 | 3 | 4>(1);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [dobMode, setDobMode] = useState<'dob' | 'age'>('dob');

  const [formData, setFormData] = useState({
    hospitalId: '',
    mrn: '',
    firstName: '',
    lastName: '',
    dateOfBirth: '',
    age: '',
    gender: 'FEMALE',
    mobile: '',
    alternatePhone: '',
    email: '',
    bloodGroup: '',
    aadhaarNumber: '',
    abhaNumber: '',
    abhaAddress: '',
    insuranceProvider: '',
    insurancePolicyNumber: '',
    address: '',
    city: '',
    state: '',
    postalCode: '',
    emergencyContactName: '',
    emergencyContactPhone: '',
    emergencyRelationship: 'SPOUSE',
    guardianName: '',
    guardianRelation: 'PARENT',
    guardianMobile: '',
    hasKnownAllergies: '' as '' | 'yes' | 'no',
    allergyDetails: '',
    confirmDuplicate: false,
    consentTreatment: false,
    consentBilling: false,
    consentFeedback: false,
  });

  const [duplicates, setDuplicates] = useState<any[]>([]);
  const [locality, setLocality] = useState('');

  const searchSeqRef = React.useRef(0);
  const searchAbortRef = React.useRef<AbortController | null>(null);
  const [debouncedSearch, setDebouncedSearch] = useState('');

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchQuery.trim()), 250);
    return () => clearTimeout(t);
  }, [searchQuery]);

  const loadPatients = useCallback(async () => {
    searchAbortRef.current?.abort();
    const controller = new AbortController();
    searchAbortRef.current = controller;
    const seq = ++searchSeqRef.current;
    try {
      setLoading(true);
      setError(null);
      const res = await patientsApi.list({
        q: debouncedSearch || undefined,
        gender: genderFilter || undefined,
        status: statusFilter || undefined,
        page,
        limit,
      });
      if (seq !== searchSeqRef.current) return;
      setPatients(res.data || []);
      setTotal(typeof res.meta?.total === 'number' ? res.meta.total : (res.data || []).length);
    } catch (err: any) {
      if (err?.name === 'AbortError' || seq !== searchSeqRef.current) return;
      setError(err.message || 'Failed to load patients directory');
    } finally {
      if (seq === searchSeqRef.current) setLoading(false);
    }
  }, [debouncedSearch, genderFilter, statusFilter, page, limit]);

  useEffect(() => {
    loadPatients();
    return () => {
      searchAbortRef.current?.abort();
    };
  }, [loadPatients]);

  const resolvedAge = useMemo(() => {
    if (dobMode === 'dob') {
      return formData.dateOfBirth ? calculateAgeFromDob(formData.dateOfBirth) : null;
    }
    const n = Number(formData.age);
    return formData.age !== '' && Number.isInteger(n) && n >= 0 && n <= 150 ? n : null;
  }, [dobMode, formData.dateOfBirth, formData.age]);

  const isMinor = resolvedAge !== null && resolvedAge < 18;

  // Duplicate detection debounced check (mobile + DOB)
  useEffect(() => {
    if (!formData.mobile || formData.mobile.length < 10) {
      setDuplicates([]);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await patientsApi.checkDuplicates({
          firstName: formData.firstName,
          lastName: formData.lastName,
          mobile: formData.mobile,
          dateOfBirth: formData.dateOfBirth || undefined,
        });
        setDuplicates(res.data || []);
      } catch {
        // Non-blocking
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [formData.firstName, formData.lastName, formData.mobile, formData.dateOfBirth]);

  const fieldErrors = useMemo(() => {
    const errs: Record<string, string | null> = {};
    errs.firstName = validatePersonName(formData.firstName, 'First name');
    errs.lastName = validatePersonName(formData.lastName, 'Last name');

    if (dobMode === 'dob') {
      errs.dateOfBirth = validateDob(formData.dateOfBirth, true);
    } else {
      errs.age = validateAge(formData.age, true);
    }

    errs.gender = !formData.gender ? 'Gender is required' : null;
    errs.mobile = validateIndianMobile(formData.mobile, 'Mobile number');
    if (formData.alternatePhone.trim()) {
      errs.alternatePhone = validateIndianMobile(formData.alternatePhone, 'Alternate phone');
    }
    errs.email = validateEmail(formData.email, false, 'Email');
    errs.aadhaarNumber = validateAadhaar(formData.aadhaarNumber, false);
    if (formData.abhaNumber.trim() && !/^\d{14}$/.test(formData.abhaNumber.replace(/[-\s]/g, ''))) {
      errs.abhaNumber = 'ABHA number must be 14 digits';
    }

    if (formData.insurancePolicyNumber.trim()) {
      errs.insurancePolicyNumber = validateFreeText(formData.insurancePolicyNumber, {
        min: 3,
        max: 60,
        required: false,
        label: 'Policy number',
      });
    }

    if (formData.address.trim()) {
      errs.address = validateFreeText(formData.address, {
        min: 10,
        max: 300,
        required: false,
        label: 'Street address',
      });
    }
    if (formData.city.trim()) {
      errs.city = validateFreeText(formData.city, {
        min: 2,
        max: 80,
        required: false,
        label: 'City',
      });
    }
    if (formData.postalCode.trim()) {
      errs.postalCode = validatePinCode(formData.postalCode, false);
    }

    if (formData.emergencyContactName.trim()) {
      errs.emergencyContactName = validatePersonName(
        formData.emergencyContactName,
        'Emergency contact name'
      );
    }
    if (formData.emergencyContactPhone.trim()) {
      errs.emergencyContactPhone = validateIndianMobile(
        formData.emergencyContactPhone,
        'Emergency contact mobile'
      );
    }

    if (formData.guardianName.trim()) {
      errs.guardianName = validatePersonName(formData.guardianName, 'Guardian name');
    }
    if (formData.guardianRelation.trim()) {
      errs.guardianRelation = validateFreeText(formData.guardianRelation, {
        min: 2,
        max: 50,
        required: false,
        label: 'Guardian relation',
      });
    }
    if (formData.guardianMobile.trim()) {
      errs.guardianMobile = validateIndianMobile(formData.guardianMobile, 'Guardian mobile');
    }

    if (formData.hasKnownAllergies === 'yes') {
      errs.allergyDetails = validateFreeText(formData.allergyDetails, {
        min: 2,
        max: 300,
        required: true,
        label: 'Allergy details',
      });
    }

    return errs;
  }, [formData, dobMode, isMinor]);

  const isFormValid = useMemo(
    () =>
      Object.values(fieldErrors).every((e) => !e) &&
      (duplicates.length === 0 || formData.confirmDuplicate),
    [fieldErrors, duplicates.length, formData.confirmDuplicate]
  );

  const markTouched = (field: string) =>
    setTouched((prev) => (prev[field] ? prev : { ...prev, [field]: true }));

  const showErr = (field: string) => (touched[field] ? fieldErrors[field] : null);

  const stepFieldsMap: Record<1 | 2 | 3 | 4, string[]> = useMemo(
    () => ({
      1: [
        'firstName',
        'lastName',
        'dateOfBirth',
        'age',
        'mobile',
        'email',
        'aadhaarNumber',
        'abhaNumber',
        'alternatePhone',
      ],
      2: ['address', 'city', 'postalCode', 'insurancePolicyNumber'],
      3: [
        'emergencyContactName',
        'emergencyContactPhone',
        'emergencyRelationship',
        ...(isMinor ? ['guardianName', 'guardianRelation', 'guardianMobile'] : []),
      ],
      4: ['hasKnownAllergies', 'allergyDetails', 'consentTreatment'],
    }),
    [isMinor]
  );

  const isStepComplete = (step: 1 | 2 | 3 | 4) =>
    stepFieldsMap[step].every((f) => !fieldErrors[f]);

  const handleNextStep = () => {
    const fields = stepFieldsMap[regStep];
    setTouched((prev) => {
      const next = { ...prev };
      fields.forEach((f) => {
        next[f] = true;
      });
      return next;
    });
    if (fields.some((f) => Boolean(fieldErrors[f]))) {
      return;
    }
    if (regStep < 4) {
      setRegStep((s) => (s + 1) as 1 | 2 | 3 | 4);
    }
  };

  const resetForm = () => {
    setRegStep(1);
    setDobMode('dob');
    setFormData({
      hospitalId: '',
      mrn: '',
      firstName: '',
      lastName: '',
      dateOfBirth: '',
      age: '',
      gender: 'FEMALE',
      mobile: '',
      alternatePhone: '',
      email: '',
      bloodGroup: '',
      aadhaarNumber: '',
      abhaNumber: '',
      abhaAddress: '',
      insuranceProvider: '',
      insurancePolicyNumber: '',
      address: '',
      city: '',
      state: '',
      postalCode: '',
      emergencyContactName: '',
      emergencyContactPhone: '',
      emergencyRelationship: 'SPOUSE',
      guardianName: '',
      guardianRelation: 'PARENT',
      guardianMobile: '',
      hasKnownAllergies: '',
      allergyDetails: '',
      confirmDuplicate: false,
      consentTreatment: false,
      consentBilling: false,
      consentFeedback: false,
    });
    setLocality('');
    setDuplicates([]);
    setTouched({});
    setFormError(null);
  };

  const handleCreatePatient = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const allTouched: Record<string, boolean> = {};
    Object.keys(fieldErrors).forEach((k) => {
      allTouched[k] = true;
    });
    setTouched(allTouched);

    if (Object.values(fieldErrors).some(Boolean)) {
      const firstBadStep = ([1, 2, 3, 4] as const).find((s) =>
        stepFieldsMap[s].some((f) => Boolean(fieldErrors[f]))
      );
      if (firstBadStep) {
        setRegStep(firstBadStep);
      }
      focusFirstInvalidField(fieldErrors);
      setFormError('Please fix the highlighted mandatory fields before registering.');
      return;
    }

    if (duplicates.length > 0 && !formData.confirmDuplicate) {
      setFormError('Possible duplicate patient found. Tick the confirmation box to proceed anyway.');
      return;
    }

    try {
      setIsSubmitting(true);
      const payload: any = {
        hospitalId: formData.hospitalId || undefined,
        mrn: formData.mrn.trim() || undefined,
        firstName: formData.firstName.trim(),
        lastName: formData.lastName.trim(),
        dateOfBirth: dobMode === 'dob' ? formData.dateOfBirth : undefined,
        age: dobMode === 'age' ? Number(formData.age) : undefined,
        gender: formData.gender,
        mobile: formData.mobile.trim(),
        alternatePhone: formData.alternatePhone.trim() || undefined,
        email: formData.email.trim(),
        bloodGroup: formData.bloodGroup || undefined,
        aadhaarNumber: formData.aadhaarNumber.trim() || undefined,
        abhaNumber: formData.abhaNumber.trim() ? formData.abhaNumber.replace(/[-\s]/g, '') : undefined,
        abhaAddress: formData.abhaAddress.trim() || undefined,
        insuranceProvider: formData.insuranceProvider.trim() || undefined,
        insurancePolicyNumber: formData.insurancePolicyNumber.trim() || undefined,
        address:
          [formData.address.trim(), locality.trim()]
            .filter((part, idx, arr) => Boolean(part) && (idx === 0 || !arr[0].toLowerCase().includes(part.toLowerCase())))
            .join(', ') || undefined,
        city: formData.city.trim() || undefined,
        state: formData.state.trim() || undefined,
        postalCode: formData.postalCode.trim() || undefined,
        emergencyContact:
          formData.emergencyContactName.trim() && formData.emergencyContactPhone.trim()
            ? {
                name: formData.emergencyContactName.trim(),
                phone: formData.emergencyContactPhone.trim(),
                relationship: formData.emergencyRelationship || 'FAMILY',
              }
            : undefined,
        guardianName: formData.guardianName.trim() || undefined,
        guardianRelation: formData.guardianRelation.trim() || undefined,
        guardianMobile: formData.guardianMobile.trim() || undefined,
        hasKnownAllergies:
          formData.hasKnownAllergies === 'yes'
            ? true
            : formData.hasKnownAllergies === 'no'
              ? false
              : undefined,
        allergyDetails: formData.hasKnownAllergies === 'yes' ? formData.allergyDetails.trim() : undefined,
        confirmDuplicate: formData.confirmDuplicate,
        dpdpConsent:
          formData.consentTreatment || formData.consentBilling || formData.consentFeedback
            ? {
                treatment: formData.consentTreatment,
                billing: formData.consentBilling,
                feedback: formData.consentFeedback,
              }
            : undefined,
      };

      const res = await patientsApi.create(payload);
      setIsRegisterOpen(false);
      resetForm();
      loadPatients();
      showToast(
        'Patient Registered',
        res.data?.mrn ? `Record ${res.data.mrn} created successfully.` : 'Patient registered successfully.',
        'success'
      );
      if (res.data?.id) {
        router.push('/patients/' + res.data.id);
      }
    } catch (err: any) {
      if (err?.code === 'DUPLICATE_PATIENT') {
        // Show the matching record so the user can open it or confirm a new registration
        try {
          const match = JSON.parse(err?.details?.[0]?.message || 'null');
          if (match?.id) setDuplicates([match]);
        } catch {}
        setFormError(`${err.message} Open the existing record, or tick the confirmation box to register anyway.`);
        return;
      }
      const detailMsg =
        Array.isArray(err?.details) && err.details.length > 0
          ? err.details.map((d: any) => `${d.field ? `${d.field}: ` : ''}${d.message}`).join(' · ')
          : null;
      setFormError(detailMsg || err.message || 'Registration failed');
    } finally {
      setIsSubmitting(false);
    }
  };

  const columns = useMemo<ColumnDef<PatientRecord>[]>(
    () => [
      {
        accessorKey: 'mrn',
        header: 'MRN',
        cell: ({ row }) => (
          <span className="font-mono text-sm font-semibold text-info-text tabular-nums">
            {row.original.mrn}
          </span>
        ),
      },
      {
        id: 'fullName',
        header: 'Patient Name',
        accessorFn: (row) => `${row.firstName} ${row.lastName}`,
        cell: ({ row }) => {
          const age = row.original.dateOfBirth ? calculateAgeFromDob(row.original.dateOfBirth) : null;
          return (
            <div>
              <Link
                href={`/patients/${row.original.id}`}
                className="font-semibold text-text hover:text-info-text transition-colors"
              >
                {row.original.firstName} {row.original.lastName}
              </Link>
              <div className="text-xs text-text-muted">
                {row.original.gender} &bull;{' '}
                {row.original.dateOfBirth
                  ? (row.original as any).isApproximateDob && age !== null
                    ? `Est. ~${age} yrs`
                    : `DOB: ${formatDateIN(row.original.dateOfBirth)}`
                  : 'DOB: Unknown'}
              </div>
            </div>
          );
        },
      },
      {
        accessorKey: 'mobile',
        header: 'Contact',
        cell: ({ row }) => (
          <div className="text-sm">
            <div className="text-text font-medium">
              {maskPhoneIN(row.original.mobile, 'Not provided')}
            </div>
            {row.original.email && (
              <div className="text-xs text-text-muted">{row.original.email}</div>
            )}
          </div>
        ),
      },
      {
        accessorKey: 'bloodGroup',
        header: 'Blood Group',
        cell: ({ row }) => (
          <Badge variant="neutral" size="sm">
            {formatBloodGroup(row.original.bloodGroup, 'Unknown')}
          </Badge>
        ),
      },
      {
        id: 'safety',
        header: 'Safety & Allergies',
        cell: ({ row }) => {
          const allergyCount = row.original.allergies?.length || 0;
          const alertCount = row.original.alerts?.length || 0;
          return (
            <div className="flex flex-wrap gap-1">
              {allergyCount > 0 && (
                <Badge variant="critical" size="sm">
                  {allergyCount} Allergy
                </Badge>
              )}
              {alertCount > 0 && (
                <Badge variant="warning" size="sm">
                  {alertCount} Alert
                </Badge>
              )}
              {allergyCount === 0 && alertCount === 0 && (
                <span className="text-xs text-text-muted">Cleared</span>
              )}
            </div>
          );
        },
      },
      {
        id: 'actions',
        header: '',
        cell: ({ row }) => (
          <div className="flex justify-end">
            <Link href={`/patients/${row.original.id}`}>
              <Button variant="ghost" size="sm">
                <Eye className="w-4 h-4 mr-1" />
                View 360
              </Button>
            </Link>
          </div>
        ),
      },
    ],
    []
  );

  const hasActiveFilters = Boolean(searchQuery || genderFilter || statusFilter);
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const clearFilters = () => {
    setSearchInput('');
    setSearchQuery('');
    setGenderFilter('');
    setStatusFilter('');
    setPage(1);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-text">
            Master Patient Index
          </h1>
          <p className="text-sm text-text-muted mt-1">
            Search, register, and manage patient health records across hospital branches.
          </p>
        </div>
        {can('patients.create') ? (
          <div className="flex items-center gap-3">
            <Button
              variant="primary"
              onClick={() => {
                resetForm();
                setIsRegisterOpen(true);
              }}
            >
              <UserPlus className="w-4 h-4 mr-2" />
              Register Patient
            </Button>
          </div>
        ) : (
          <span className="text-xs text-text-muted bg-surface-subtle border border-border px-3 py-1.5 rounded-lg">
            New patient registration is enabled for Receptionist role
          </span>
        )}
      </div>

      {/* Server-backed Search & Filter Controls */}
      <div className="bg-surface rounded-xl border border-border p-4 shadow-sm">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-6 relative">
            <label htmlFor="patient-directory-search" className="block text-xs font-medium text-text-muted mb-1">
              Search Patients
            </label>
            <div className="relative">
              <Search className="w-4 h-4 text-text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="patient-directory-search"
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    setSearchQuery(searchInput.trim());
                    setPage(1);
                  }
                }}
                placeholder="Search by MRN, name, mobile, email, or ABHA..."
                className="w-full rounded-lg border border-border bg-surface pl-9 pr-9 py-2 text-sm text-text focus:outline-none focus:ring-2 focus:ring-brand/30"
              />
              {searchInput && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => {
                    setSearchInput('');
                    setSearchQuery('');
                    setPage(1);
                  }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-muted hover:text-text"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
          <div className="md:col-span-2">
            <Select
              label="Gender"
              value={genderFilter}
              onChange={(e) => {
                setGenderFilter(e.target.value);
                setPage(1);
              }}
              options={[
                { value: '', label: 'All Genders' },
                { value: 'FEMALE', label: 'Female' },
                { value: 'MALE', label: 'Male' },
                { value: 'OTHER', label: 'Other' },
              ]}
            />
          </div>
          <div className="md:col-span-2">
            <Select
              label="Status"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              options={[
                { value: '', label: 'All Statuses' },
                { value: 'ACTIVE', label: 'Active' },
                { value: 'INACTIVE', label: 'Inactive' },
              ]}
            />
          </div>
          <div className="md:col-span-2 flex justify-end">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={clearFilters}
              disabled={!hasActiveFilters && !searchInput}
              className="w-full"
            >
              Clear Filters
            </Button>
          </div>
        </div>
      </div>

      {loading && patients.length === 0 ? (
        <div className="bg-surface p-6 rounded-xl border border-border">
          <TableSkeletonRows rows={5} cols={5} />
        </div>
      ) : error ? (
        <ErrorState title="Failed to Load Directory" message={error} onRetry={loadPatients} />
      ) : patients.length === 0 ? (
        hasActiveFilters ? (
          <EmptyState
            icon={<Search className="w-8 h-8 text-text-muted" />}
            title="No Matching Patients Found"
            description="Try adjusting your search query, MRN, phone number, or filters."
            actionLabel="Clear Search & Filters"
            onAction={clearFilters}
          />
        ) : (
          <EmptyState
            icon={<Users className="w-8 h-8 text-text-muted" />}
            title="No Patients Registered"
            description="Register a new patient to initialize their medical record number and start clinical encounters."
            actionLabel={can('patients.create') ? 'Register First Patient' : undefined}
            onAction={
              can('patients.create')
                ? () => {
                    resetForm();
                    setIsRegisterOpen(true);
                  }
                : undefined
            }
          />
        )
      ) : (
        <div className="bg-surface rounded-xl border border-border shadow-sm p-4 space-y-4">
          <DataTable
            data={patients}
            columns={columns}
            hideSearch
            hidePagination
            exportFileName="patients_directory"
          />
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-2 border-t border-border text-xs text-text-muted">
            <div>
              {total === 0 || patients.length === 0
                ? 'Showing 0 of 0 patients'
                : `Showing ${(page - 1) * limit + 1}–${(page - 1) * limit + patients.length} of ${total} patients`}
              {loading && ' (Refreshing...)'}
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1 || loading}
              >
                <ChevronLeft className="w-4 h-4 mr-1" />
                Previous
              </Button>
              <span className="px-2 font-medium text-text tabular-nums">
                Page {page} of {totalPages}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page >= totalPages || loading}
              >
                Next
                <ChevronRight className="w-4 h-4 ml-1" />
              </Button>
            </div>
          </div>
        </div>
      )}

      <Dialog
        isOpen={isRegisterOpen}
        onClose={() => setIsRegisterOpen(false)}
        title="Register New Patient"
        description="Complete demographics, address, emergency contact, and privacy consent step by step."
        maxWidth="2xl"
        className="max-w-3xl"
        footer={
          <div className="flex items-center justify-between w-full">
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsRegisterOpen(false)}
              disabled={isSubmitting}
            >
              Cancel
            </Button>
            <div className="flex items-center gap-2.5">
              {regStep > 1 && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setRegStep((s) => (s - 1) as 1 | 2 | 3 | 4)}
                  disabled={isSubmitting}
                >
                  <ChevronLeft className="w-4 h-4 mr-1" />
                  Back
                </Button>
              )}
              {regStep < 4 ? (
                <Button key="wizard-next-btn" type="button" variant="primary" onClick={handleNextStep}>
                  Next
                  <ChevronRight className="w-4 h-4 ml-1" />
                </Button>
              ) : (
                <Button
                  key="wizard-submit-btn"
                  type="button"
                  variant="primary"
                  onClick={handleCreatePatient}
                  isLoading={isSubmitting}
                  disabled={isSubmitting}
                >
                  Complete Registration
                </Button>
              )}
            </div>
          </div>
        }
      >
        {/* Rectangular 4-Step Wizard Bar */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-5">
          {(
            [
              { step: 1, label: 'Demographics & IDs' },
              { step: 2, label: 'Address & Insurance' },
              { step: 3, label: 'Emergency Contact' },
              { step: 4, label: 'Allergies & Consent' },
            ] as const
          ).map((item) => {
            const active = regStep === item.step;
            const done = regStep > item.step && isStepComplete(item.step);
            return (
              <button
                key={item.step}
                type="button"
                onClick={() => setRegStep(item.step)}
                className={`flex items-center gap-2 px-3 py-2.5 rounded-lg border text-left transition-colors ${
                  active
                    ? 'border-brand bg-brand/10 text-text'
                    : done
                    ? 'border-border bg-surface-subtle text-text hover:border-brand/50'
                    : 'border-border bg-surface text-text-muted hover:text-text'
                }`}
              >
                <span
                  className={`w-5 h-5 rounded-md text-[11px] font-bold flex items-center justify-center shrink-0 ${
                    active
                      ? 'bg-brand text-surface'
                      : done
                      ? 'bg-stable-bg text-stable-text border border-stable-border'
                      : 'bg-surface-subtle text-text-muted border border-border'
                  }`}
                >
                  {done ? <Check className="w-3 h-3" /> : item.step}
                </span>
                <span className="text-xs font-semibold truncate">{item.label}</span>
              </button>
            );
          })}
        </div>

        <form
          id="register-patient-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (regStep < 4) {
              handleNextStep();
            }
          }}
          noValidate
          className="space-y-4"
        >
          {formError && (
            <div className="p-3 rounded-lg border border-critical-border bg-critical-bg text-critical-text text-xs">
              {formError}
            </div>
          )}

          {duplicates.length > 0 && (
            <div className="p-3 bg-warning-bg border border-warning-border rounded-lg space-y-2">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-5 h-5 text-warning shrink-0 mt-0.5" />
                <div className="text-xs text-warning-text">
                  <span className="font-semibold">Possible Duplicate Record Detected:</span>
                  <div className="mt-1 space-y-1">
                    {duplicates.map((d: any) => (
                      <div key={d.id} className="font-mono flex items-center justify-between gap-2">
                        <span>
                          • {d.firstName} {d.lastName} ({d.mrn}) — Mobile: {maskPhoneIN(d.mobile)}
                        </span>
                        <Link
                          href={`/patients/${d.id}`}
                          target="_blank"
                          className="inline-flex items-center gap-1 text-info-text hover:underline font-sans font-medium shrink-0"
                        >
                          View Record <ExternalLink className="w-3 h-3" />
                        </Link>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
              <label className="flex items-center gap-2 text-xs font-medium text-warning-text">
                <input
                  type="checkbox"
                  checked={formData.confirmDuplicate}
                  onChange={(e) => setFormData({ ...formData, confirmDuplicate: e.target.checked })}
                />
                I confirm this is a different person — create anyway
              </label>
            </div>
          )}

          {regStep === 1 && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <Input
                data-field="firstName"
                label="First Name *"
                placeholder="e.g. Ananya"
                value={formData.firstName}
                onChange={(e) => {
                  const val = e.target.value.slice(0, 80);
                  setFormData({ ...formData, firstName: val });
                  if (/\d/.test(val)) markTouched('firstName');
                }}
                onBlur={() => markTouched('firstName')}
              />
              <FieldError msg={showErr('firstName')} />
            </div>
            <div>
              <Input
                data-field="lastName"
                label="Last Name *"
                placeholder="e.g. Krishnan"
                value={formData.lastName}
                onChange={(e) => {
                  const val = e.target.value.slice(0, 80);
                  setFormData({ ...formData, lastName: val });
                  if (/\d/.test(val)) markTouched('lastName');
                }}
                onBlur={() => markTouched('lastName')}
              />
              <FieldError msg={showErr('lastName')} />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs font-medium text-text">
                  {dobMode === 'dob' ? 'Date of Birth *' : 'Age (Years) *'}
                </span>
                <button
                  type="button"
                  className="text-[11px] text-info hover:underline"
                  onClick={() => setDobMode(dobMode === 'dob' ? 'age' : 'dob')}
                >
                  {dobMode === 'dob' ? 'Use Age instead' : 'Use DOB instead'}
                </button>
              </div>
              {dobMode === 'dob' ? (
                <>
                  <DateInput
                    data-field="dateOfBirth"
                    max={new Date().toISOString().slice(0, 10)}
                    value={formData.dateOfBirth}
                    error={showErr('dateOfBirth') || undefined}
                    onChange={(e) => setFormData({ ...formData, dateOfBirth: e.target.value })}
                    onBlur={() => markTouched('dateOfBirth')}
                  />
                  {resolvedAge !== null && (
                    <p className="text-[11px] text-text-muted mt-0.5">Calculated age: {resolvedAge} yrs</p>
                  )}
                </>
              ) : (
                <>
                  <input
                    data-field="age"
                    type="text"
                    inputMode="numeric"
                    maxLength={3}
                    value={formData.age}
                    onChange={(e) => setFormData({ ...formData, age: restrictDigits(e.target.value, 3) })}
                    onBlur={() => markTouched('age')}
                    placeholder="e.g. 32"
                    className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm"
                  />
                  <FieldError msg={showErr('age')} />
                </>
              )}
            </div>
            <div>
              <Select
                label="Gender *"
                value={formData.gender}
                onChange={(e) => setFormData({ ...formData, gender: e.target.value })}
                options={[
                  { value: 'FEMALE', label: 'Female' },
                  { value: 'MALE', label: 'Male' },
                  { value: 'OTHER', label: 'Other' },
                ]}
              />
              <FieldError msg={showErr('gender')} />
            </div>
            <div>
              <Select
                label="Blood Group (Optional)"
                value={formData.bloodGroup}
                onChange={(e) => setFormData({ ...formData, bloodGroup: e.target.value })}
                options={[
                  { value: '', label: 'Select blood group' },
                  ...BLOOD_GROUPS.map((bg) => ({ value: bg, label: bg })),
                ]}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <Input
                data-field="mobile"
                label="Mobile (10 digits) *"
                inputMode="numeric"
                maxLength={10}
                placeholder="9876543210"
                value={formData.mobile}
                onChange={(e) => setFormData({ ...formData, mobile: restrictDigits(e.target.value, 10) })}
                onBlur={() => markTouched('mobile')}
              />
              <FieldError msg={showErr('mobile')} />
            </div>
            <div>
              <Input
                data-field="email"
                label="Email (Optional)"
                type="email"
                autoComplete="off"
                placeholder="patient@example.org"
                value={formData.email}
                onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                onBlur={() => markTouched('email')}
              />
              <FieldError msg={showErr('email')} />
            </div>
            <div>
              <Input
                data-field="aadhaarNumber"
                label="Aadhaar (12 digits, Optional)"
                inputMode="numeric"
                maxLength={12}
                placeholder="12 digits (stored masked)"
                value={formData.aadhaarNumber}
                onChange={(e) => setFormData({ ...formData, aadhaarNumber: restrictDigits(e.target.value, 12) })}
                onBlur={() => markTouched('aadhaarNumber')}
              />
              <FieldError msg={showErr('aadhaarNumber')} />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <Input
                data-field="mrn"
                label="Existing MRN (Optional)"
                placeholder="Auto-generated if blank"
                value={formData.mrn}
                onChange={(e) => setFormData({ ...formData, mrn: e.target.value })}
              />
            </div>
            <div>
              <Input
                data-field="abhaNumber"
                label="ABHA Number (Optional)"
                inputMode="numeric"
                maxLength={14}
                placeholder="14-digit ABHA ID"
                value={formData.abhaNumber}
                onChange={(e) => setFormData({ ...formData, abhaNumber: restrictDigits(e.target.value, 14) })}
                onBlur={() => markTouched('abhaNumber')}
              />
              <FieldError msg={showErr('abhaNumber')} />
            </div>
            <div>
              <Input
                data-field="abhaAddress"
                label="ABHA Address (Optional)"
                placeholder="e.g. name@abdm"
                value={formData.abhaAddress}
                onChange={(e) => setFormData({ ...formData, abhaAddress: e.target.value })}
              />
            </div>
            <div>
              <Input
                data-field="alternatePhone"
                label="Alternate Mobile (Optional)"
                inputMode="numeric"
                maxLength={10}
                placeholder="10 digits"
                value={formData.alternatePhone}
                onChange={(e) => setFormData({ ...formData, alternatePhone: restrictDigits(e.target.value, 10) })}
                onBlur={() => markTouched('alternatePhone')}
              />
              <FieldError msg={showErr('alternatePhone')} />
            </div>
          </div>
            </div>
          )}

          {regStep === 2 && (
            <div className="space-y-3">
              <h4 className="text-xs font-semibold text-text uppercase tracking-wider">
                Address &amp; Insurance
              </h4>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="sm:col-span-2">
                <Input
                  data-field="address"
                  label="Street Address"
                  placeholder="House / Street / Landmark"
                  value={formData.address}
                  onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                  onBlur={() => markTouched('address')}
                />
                <FieldError msg={showErr('address')} />
              </div>
              <div>
                <Input
                  data-field="city"
                  label="City"
                  placeholder="Chennai"
                  value={formData.city}
                  onChange={(e) => setFormData({ ...formData, city: e.target.value })}
                  onBlur={() => markTouched('city')}
                />
                <FieldError msg={showErr('city')} />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <Input
                  data-field="postalCode"
                  label="PIN Code (6 digits)"
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="6-digit PIN code"
                  value={formData.postalCode}
                  onChange={(e) => setFormData({ ...formData, postalCode: restrictDigits(e.target.value, 6) })}
                  onBlur={() => markTouched('postalCode')}
                />
                <FieldError msg={showErr('postalCode')} />
              </div>
              <div className="sm:col-span-2">
                <PinLocalitySelector
                  pinCode={formData.postalCode}
                  locality={locality}
                  label="Area / Village / Locality (Select or enter manually)"
                  onLocalityChange={(val) => setLocality(val)}
                  onSelectLocality={(opt) => {
                    setLocality(opt.name);
                    setFormData((prev) => ({
                      ...prev,
                      city: opt.district || prev.city,
                      state: opt.state || prev.state,
                      address:
                        prev.address.trim().length > 0
                          ? prev.address
                          : [opt.name, opt.block && opt.block !== opt.district ? opt.block : '']
                              .filter(Boolean)
                              .join(', '),
                    }));
                  }}
                />
              </div>
              <div>
                <Input
                  label="Insurance Provider (Optional)"
                  placeholder="e.g. Star Health"
                  value={formData.insuranceProvider}
                  onChange={(e) => setFormData({ ...formData, insuranceProvider: e.target.value })}
                />
              </div>
              <div>
                <Input
                  data-field="insurancePolicyNumber"
                  label="Policy Number (Optional)"
                  placeholder="Policy ID"
                  value={formData.insurancePolicyNumber}
                  onChange={(e) => setFormData({ ...formData, insurancePolicyNumber: e.target.value })}
                  onBlur={() => markTouched('insurancePolicyNumber')}
                />
                <FieldError msg={showErr('insurancePolicyNumber')} />
              </div>
            </div>
          </div>
          )}

          {regStep === 3 && (
            <div className="space-y-4">
              <div className="space-y-3">
                <h4 className="text-xs font-semibold text-text uppercase tracking-wider">
                  Emergency Contact *
                </h4>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <Input
                  data-field="emergencyContactName"
                  label="Contact Name"
                  placeholder="Full name"
                  value={formData.emergencyContactName}
                  onChange={(e) =>
                    setFormData({ ...formData, emergencyContactName: restrictPersonName(e.target.value) })
                  }
                  onBlur={() => markTouched('emergencyContactName')}
                />
                <FieldError msg={showErr('emergencyContactName')} />
              </div>
              <div>
                <Input
                  data-field="emergencyContactPhone"
                  label="Contact Mobile (10 digits)"
                  inputMode="numeric"
                  maxLength={10}
                  placeholder="9876543210"
                  value={formData.emergencyContactPhone}
                  onChange={(e) =>
                    setFormData({ ...formData, emergencyContactPhone: restrictDigits(e.target.value, 10) })
                  }
                  onBlur={() => markTouched('emergencyContactPhone')}
                />
                <FieldError msg={showErr('emergencyContactPhone')} />
              </div>
              <div>
                <Select
                  label="Relationship"
                  value={formData.emergencyRelationship}
                  onChange={(e) => setFormData({ ...formData, emergencyRelationship: e.target.value })}
                  options={[
                    { value: 'SPOUSE', label: 'Spouse' },
                    { value: 'PARENT', label: 'Parent' },
                    { value: 'CHILD', label: 'Child' },
                    { value: 'SIBLING', label: 'Sibling' },
                    { value: 'GUARDIAN', label: 'Guardian' },
                    { value: 'FRIEND', label: 'Friend' },
                  ]}
                />
              </div>
            </div>
          </div>

          {isMinor && (
            <div className="space-y-3 pt-2 border-t border-border bg-surface-subtle p-3 rounded-lg">
              <h4 className="text-xs font-semibold text-text uppercase tracking-wider">
                Guardian Details (Optional — For Patients Under 18)
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <Input
                    data-field="guardianName"
                    label="Guardian Name"
                    value={formData.guardianName}
                    onChange={(e) =>
                      setFormData({ ...formData, guardianName: restrictPersonName(e.target.value) })
                    }
                    onBlur={() => markTouched('guardianName')}
                  />
                  <FieldError msg={showErr('guardianName')} />
                </div>
                <div>
                  <Input
                    data-field="guardianRelation"
                    label="Guardian Relation"
                    value={formData.guardianRelation}
                    onChange={(e) => setFormData({ ...formData, guardianRelation: e.target.value })}
                    onBlur={() => markTouched('guardianRelation')}
                  />
                  <FieldError msg={showErr('guardianRelation')} />
                </div>
                <div>
                  <Input
                    data-field="guardianMobile"
                    label="Guardian Mobile"
                    inputMode="numeric"
                    maxLength={10}
                    value={formData.guardianMobile}
                    onChange={(e) =>
                      setFormData({ ...formData, guardianMobile: restrictDigits(e.target.value, 10) })
                    }
                    onBlur={() => markTouched('guardianMobile')}
                  />
                  <FieldError msg={showErr('guardianMobile')} />
                </div>
              </div>
            </div>
          )}
            </div>
          )}

          {regStep === 4 && (
            <div className="space-y-4">
              <div className="space-y-2">
                <h4 className="text-xs font-semibold text-text uppercase tracking-wider">
                  Known Allergies Screening (Optional)
                </h4>
            <div className="flex items-center gap-6 text-sm">
              <label className="flex items-center gap-2">
                <input
                  data-field="hasKnownAllergies"
                  type="radio"
                  name="hasKnownAllergies"
                  checked={formData.hasKnownAllergies === 'no'}
                  onChange={() => {
                    markTouched('hasKnownAllergies');
                    setFormData({ ...formData, hasKnownAllergies: 'no', allergyDetails: '' });
                  }}
                />
                No known allergies
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="hasKnownAllergies"
                  checked={formData.hasKnownAllergies === 'yes'}
                  onChange={() => {
                    markTouched('hasKnownAllergies');
                    setFormData({ ...formData, hasKnownAllergies: 'yes' });
                  }}
                />
                Yes — has known allergies
              </label>
            </div>
            <FieldError msg={showErr('hasKnownAllergies')} />
            {formData.hasKnownAllergies === 'yes' && (
              <div>
                <Input
                  data-field="allergyDetails"
                  label="Allergy Details (comma-separated, e.g. Penicillin, Sulfa) *"
                  value={formData.allergyDetails}
                  onChange={(e) => setFormData({ ...formData, allergyDetails: e.target.value })}
                  onBlur={() => markTouched('allergyDetails')}
                />
                <FieldError msg={showErr('allergyDetails')} />
              </div>
            )}
          </div>

          {/* DPDP Act 2023: notice and consent, per purpose */}
          <div className="p-3 rounded-lg border border-border bg-surface-subtle space-y-2 text-xs" data-field="consentTreatment">
            <p className="font-semibold text-text">Data privacy consent (DPDP Act 2023)</p>
            <p className="text-text-muted">
              Read or explain the hospital&apos;s privacy notice to the {isMinor ? 'guardian' : 'patient'}. Their details are
              used only for the purposes ticked below and they can withdraw consent or ask for a copy, correction or
              erasure at any time.
            </p>
            <label className="flex items-start gap-2 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={formData.consentTreatment}
                onChange={(e) => {
                  markTouched('consentTreatment');
                  setFormData({ ...formData, consentTreatment: e.target.checked });
                }}
              />
              <span className="text-text">
                <strong>Treatment &amp; health records (optional)</strong> — consultation, tests, prescriptions and
                keeping the medical record.
              </span>
            </label>
            <FieldError msg={showErr('consentTreatment')} />
            <label className="flex items-start gap-2 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={formData.consentBilling}
                onChange={(e) => setFormData({ ...formData, consentBilling: e.target.checked })}
              />
              <span className="text-text">Billing &amp; insurance claims (sharing with insurer / TPA)</span>
            </label>
            <label className="flex items-start gap-2 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={formData.consentFeedback}
                onChange={(e) => setFormData({ ...formData, consentFeedback: e.target.checked })}
              />
              <span className="text-text">Feedback requests by SMS / WhatsApp after the visit</span>
            </label>
          </div>
            </div>
          )}
        </form>
      </Dialog>

      {toasts.length > 0 && (
        <ToastContainer
          toasts={toasts}
          onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
        />
      )}
    </div>
  );
}
