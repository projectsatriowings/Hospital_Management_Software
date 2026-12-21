'use client';
import { VitalsWorkflowPanel } from '@/components/vitals/VitalsWorkflowPanel';

import React, { useState, useEffect, useCallback, use } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  PatientBanner,
  Button,
  Badge,
  Tabs,
  Dialog,
  DateInput,
  Input,
  Select,
  Textarea,
  ErrorState,
  Skeleton,
  EmptyState,
  ToastContainer,
} from '@enterprise-hms/ui';
import type { ToastMessage, ToastVariant } from '@enterprise-hms/ui';
import {
  Calendar,
  Stethoscope,
  AlertTriangle,
  FileText,
  ShieldAlert,
  GitMerge,
  Pencil,
  Plus,
  Clock,
  CheckCircle2,
  FilePlus,
  ArrowRight,
  User,
  Trash2,
  Download,
  ExternalLink,
  UploadCloud,
  File,
  X,
  BedDouble,
  Pill,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { patientsApi, opdApi, schedulingApi, ipdApi, authApi, billingApi } from '@/lib/api';
import { formatDateIN, formatStatusLabel, maskPhoneIN } from '@/lib/dateFormat';
import PatientEmrPanel from '@/components/PatientEmrPanel';
import {
  BLOOD_GROUPS,
  formatBloodGroup,
  calculateAgeFromDob,
  validatePersonName,
  validateIndianMobile,
  validateEmail,
  validatePinCode,
  validateDob,
  validateFreeText,
  restrictDigits,
  restrictPersonName,
} from '@/lib/validation';

let toastSeq = 0;

export default function PatientDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const resolvedParams = use(params);
  const patientId = resolvedParams.id;
  const router = useRouter();

  const [patient, setPatient] = useState<any>(null);
  const [timeline, setTimeline] = useState<any[]>([]);
  const [timelineError, setTimelineError] = useState<string | null>(null);
  const [admissions, setAdmissions] = useState<any[]>([]);
  const [admissionsError, setAdmissionsError] = useState<string | null>(null);
  const [admissionsErrorKind, setAdmissionsErrorKind] = useState<'forbidden' | 'error' | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Active tab
  const [activeTab, setActiveTab] = useState('overview');
  // EMR summary is loaded the first time one of its tabs is opened
  const [emr, setEmr] = useState<any>(null);
  const [emrLoading, setEmrLoading] = useState(false);
  const [emrError, setEmrError] = useState<string | null>(null);
  const emrAttemptedForRef = React.useRef<string | null>(null);
  useEffect(() => {
    emrAttemptedForRef.current = null;
  }, [patientId]);
  useEffect(() => {
    if (!['history', 'reports', 'treatment'].includes(activeTab) || emr || emrAttemptedForRef.current === patientId) {
      return;
    }
    emrAttemptedForRef.current = patientId;
    setEmrLoading(true);
    setEmrError(null);
    patientsApi
      .getEmr(patientId)
      .then((res: any) => setEmr(res?.data || null))
      .catch((err: any) => setEmrError(err?.message || 'Could not load the medical record'))
      .finally(() => setEmrLoading(false));
  }, [activeTab, emr, patientId]);

  // Modals state
  const [isAddAllergyOpen, setIsAddAllergyOpen] = useState(false);
  const [isAddAlertOpen, setIsAddAlertOpen] = useState(false);
  const [isAddDocOpen, setIsAddDocOpen] = useState(false);
  const [isMergeOpen, setIsMergeOpen] = useState(false);
  const [isStartingEncounter, setIsStartingEncounter] = useState(false);
  const [isDoctorSelectOpen, setIsDoctorSelectOpen] = useState(false);
  const [selectedDoctorId, setSelectedDoctorId] = useState('');
  const [activeDoctors, setActiveDoctors] = useState<any[]>([]);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const showToast = (title: string, description?: string, variant: ToastVariant = 'info') => {
    const id = `toast-${Date.now().toString(36)}-${++toastSeq}`;
    setToasts((prev) => [...prev, { id, title, description, variant }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5000);
  };

  // What this user may do here, and which modules the hospital has
  const [access, setAccess] = useState<{
    loaded: boolean;
    modules: string[];
    canConsult: boolean;
    canBook: boolean;
    canUpdatePatient: boolean;
    canMergePatient: boolean;
    canReadIpd: boolean;
    canReadOpd: boolean;
    canReadReports: boolean;
    canReadClinicalHistory: boolean;
    canReadAppointments: boolean;
    canReadBilling: boolean;
    userId?: string;
  }>({
    loaded: false,
    modules: [],
    canConsult: false,
    canBook: false,
    canUpdatePatient: false,
    canMergePatient: false,
    canReadIpd: false,
    canReadOpd: false,
    canReadReports: false,
    canReadClinicalHistory: false,
    canReadAppointments: false,
    canReadBilling: false,
  });
  const [patientBills, setPatientBills] = useState<any[]>([]);
  const [billsLoading, setBillsLoading] = useState(false);
  const [billsLoaded, setBillsLoaded] = useState(false);

  useEffect(() => {
    Promise.all([authApi.getMe().catch(() => null), authApi.getCapabilities().catch(() => null)]).then(
      ([me, cap]: any[]) => {
        const perms: string[] = me?.data?.permissions || [];
        const roles: string[] = me?.data?.roles || [];
        const modules: string[] = Array.isArray(cap?.data?.enabledModules) ? cap.data.enabledModules : [];
        const has = (p: string) =>
          perms.includes('*') ||
          roles.includes('Super Admin') ||
          roles.includes('System Administrator') ||
          perms.includes(p);
        const canReadOpd = modules.includes('opd') && has('opd.consultation.read');
        const canReadIpd = modules.includes('ipd') && has('ipd.admissions.read');
        const canReadReports =
          (modules.includes('laboratory') && (has('laboratory.results.read') || has('laboratory.worklist.read'))) ||
          (modules.includes('radiology') && has('radiology.worklist.read'));
        setAccess({
          loaded: true,
          modules,
          canConsult: modules.includes('opd') && has('opd.consultation.create'),
          canBook: modules.includes('scheduling') && has('scheduling.appointments.create'),
          canUpdatePatient: has('patients.update'),
          canMergePatient: has('patients.merge'),
          canReadIpd,
          canReadOpd,
          canReadReports,
          canReadClinicalHistory: canReadOpd || canReadIpd || canReadReports || has('*'),
          canReadAppointments: modules.includes('scheduling') && has('scheduling.appointments.read'),
          canReadBilling: modules.includes('billing') && (has('billing.bills.read') || has('billing.payments.read')),
          userId: me?.data?.id,
        });
      }
    );
  }, []);
  const ipdEnabled = access.canReadIpd;

  useEffect(() => {
    if (activeTab !== 'billing' || !access.canReadBilling || billsLoaded || !patientId) return;
    let cancelled = false;
    setBillsLoading(true);
    billingApi
      .getBills({ patientId, limit: 50 })
      .then((res: any) => {
        if (cancelled) return;
        setPatientBills(Array.isArray(res?.data) ? res.data : []);
        setBillsLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setBillsLoaded(true);
      })
      .finally(() => {
        if (!cancelled) setBillsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeTab, access.canReadBilling, billsLoaded, patientId]);

  useEffect(() => {
    schedulingApi.getDoctors().then((res) => {
      if (res?.data && res.data.length > 0) {
        setActiveDoctors(res.data);
        // A doctor starting a consultation is usually consulting themselves
        const own = access.userId ? res.data.find((d: any) => d.userId === access.userId) : undefined;
        setSelectedDoctorId((own || res.data[0]).id);
      }
    }).catch(() => {});
  }, [access.userId]);

  // Form states
  const [allergyForm, setAllergyForm] = useState({
    allergen: '',
    severity: 'MODERATE',
    reaction: '',
    notes: '',
  });

  const [alertForm, setAlertForm] = useState({
    description: '',
    severity: 'HIGH',
    alertType: 'CLINICAL',
  });

  // Document upload state
  const [docFile, setDocFile] = useState<File | null>(null);
  const [docFilePreview, setDocFilePreview] = useState<string | null>(null);
  const [docUploading, setDocUploading] = useState(false);
  const [docUploadProgress, setDocUploadProgress] = useState<number>(0);
  const [docUploadError, setDocUploadError] = useState<string | null>(null);
  const [docDeleteTarget, setDocDeleteTarget] = useState<any | null>(null);
  const [docDeleting, setDocDeleting] = useState(false);

  const [docForm, setDocForm] = useState({
    title: '',
    documentType: 'ID_PROOF',
  });

  const [isEditOpen, setIsEditOpen] = useState(false);
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [editFieldErrors, setEditFieldErrors] = useState<Record<string, string | null>>({});
  const [editEmergencyContacts, setEditEmergencyContacts] = useState<
    Array<{ id?: string; name: string; relationship: string; phone: string }>
  >([]);
  const [removeEmergencyContactIds, setRemoveEmergencyContactIds] = useState<string[]>([]);
  const [editIdentifiers, setEditIdentifiers] = useState<
    Array<{ id?: string; type: string; value: string; issuedBy: string }>
  >([]);
  const [removeIdentifierIds, setRemoveIdentifierIds] = useState<string[]>([]);
  const [editForm, setEditForm] = useState({
    firstName: '',
    lastName: '',
    gender: 'MALE',
    dateOfBirth: '',
    bloodGroup: '',
    maritalStatus: '',
    preferredLanguage: '',
    mobile: '',
    alternatePhone: '',
    email: '',
    address: '',
    city: '',
    state: '',
    postalCode: '',
    abhaNumber: '',
    abhaAddress: '',
    insuranceProvider: '',
    insurancePolicyNumber: '',
    status: 'ACTIVE',
  });

  const openEditPatient = () => {
    if (!patient) return;
    setEditError(null);
    setEditFieldErrors({});
    setEditEmergencyContacts(
      (patient.emergencyContacts || []).map((ec: any) => ({
        id: ec.id,
        name: ec.name || '',
        relationship: ec.relationship || 'SPOUSE',
        phone: ec.phone || '',
      }))
    );
    setRemoveEmergencyContactIds([]);
    setEditIdentifiers(
      (patient.identifiers || []).map((ident: any) => ({
        id: ident.id,
        type: ident.type || '',
        value: ident.value || '',
        issuedBy: ident.issuedBy || '',
      }))
    );
    setRemoveIdentifierIds([]);
    setEditForm({
      firstName: patient.firstName || '',
      lastName: patient.lastName || '',
      gender: patient.gender || 'UNKNOWN',
      dateOfBirth: patient.dateOfBirth
        ? new Date(patient.dateOfBirth).toISOString().slice(0, 10)
        : '',
      bloodGroup: formatBloodGroup(patient.bloodGroup),
      maritalStatus: patient.maritalStatus || '',
      preferredLanguage: patient.preferredLanguage || '',
      mobile: patient.mobile && patient.mobile !== '0000000000' ? patient.mobile : '',
      alternatePhone: patient.alternatePhone || '',
      email: patient.email || '',
      address: patient.address || '',
      city: patient.city || '',
      state: patient.state || '',
      postalCode: patient.postalCode || '',
      abhaNumber: patient.abhaNumber || '',
      abhaAddress: patient.abhaAddress || '',
      insuranceProvider: patient.insuranceProvider || '',
      insurancePolicyNumber: patient.insurancePolicyNumber || '',
      status: patient.status || 'ACTIVE',
    });
    setIsEditOpen(true);
  };

  const handleSaveEditPatient = async () => {
    if (!patient) return;
    setEditError(null);
    const errs: Record<string, string | null> = {
      firstName: validatePersonName(editForm.firstName, 'First name'),
      lastName: validatePersonName(editForm.lastName, 'Last name'),
      dateOfBirth: validateDob(editForm.dateOfBirth, true),
      mobile: validateIndianMobile(editForm.mobile, 'Mobile number'),
      alternatePhone: editForm.alternatePhone.trim()
        ? validateIndianMobile(editForm.alternatePhone, 'Alternate phone')
        : null,
      email: validateEmail(editForm.email, false, 'Email'),
      address: validateFreeText(editForm.address, {
        min: 10,
        max: 300,
        required: true,
        label: 'Street address',
      }),
      city: validateFreeText(editForm.city, {
        min: 2,
        max: 80,
        required: true,
        label: 'City',
      }),
      postalCode: validatePinCode(editForm.postalCode, true),
      abhaNumber:
        editForm.abhaNumber.trim() && !/^\d{14}$/.test(editForm.abhaNumber.replace(/[-\s]/g, ''))
          ? 'ABHA number must be 14 digits'
          : null,
      insurancePolicyNumber:
        editForm.insuranceProvider.trim() && editForm.insurancePolicyNumber.trim().length < 3
          ? 'Policy number is required when insurance provider is set'
          : null,
    };

    setEditFieldErrors(errs);
    if (Object.values(errs).some(Boolean)) {
      setEditError('Please fix the highlighted validation errors before saving.');
      return;
    }

    for (let i = 0; i < editEmergencyContacts.length; i++) {
      const ec = editEmergencyContacts[i];
      const ecErr =
        validatePersonName(ec.name, `Emergency contact #${i + 1} name`) ||
        validateIndianMobile(ec.phone, `Emergency contact #${i + 1} mobile`) ||
        validateFreeText(ec.relationship, {
          min: 2,
          max: 50,
          required: true,
          label: `Emergency contact #${i + 1} relation`,
        });
      if (ecErr) {
        setEditError(ecErr);
        return;
      }
    }

    for (let i = 0; i < editIdentifiers.length; i++) {
      const ident = editIdentifiers[i];
      const identErr =
        validateFreeText(ident.type, {
          min: 2,
          max: 50,
          required: true,
          label: `Identifier #${i + 1} type`,
        }) ||
        validateFreeText(ident.value, {
          min: 2,
          max: 100,
          required: true,
          label: `Identifier #${i + 1} value`,
        });
      if (identErr) {
        setEditError(identErr);
        return;
      }
    }

    try {
      setIsSavingEdit(true);
      await patientsApi.update(patient.id, {
        firstName: editForm.firstName.trim(),
        lastName: editForm.lastName.trim(),
        gender: editForm.gender,
        dateOfBirth: editForm.dateOfBirth || undefined,
        bloodGroup: editForm.bloodGroup || null,
        maritalStatus: editForm.maritalStatus.trim() || undefined,
        preferredLanguage: editForm.preferredLanguage.trim() || undefined,
        mobile: editForm.mobile.trim(),
        alternatePhone: editForm.alternatePhone.trim() || undefined,
        email: editForm.email.trim() || undefined,
        address: editForm.address.trim(),
        city: editForm.city.trim(),
        state: editForm.state.trim() || undefined,
        postalCode: editForm.postalCode.trim(),
        abhaNumber: editForm.abhaNumber.trim() ? editForm.abhaNumber.replace(/[-\s]/g, '') : undefined,
        abhaAddress: editForm.abhaAddress.trim() || undefined,
        insuranceProvider: editForm.insuranceProvider.trim() || undefined,
        insurancePolicyNumber: editForm.insurancePolicyNumber.trim() || undefined,
        status: editForm.status,
        emergencyContacts: editEmergencyContacts.map((ec) => ({
          ...(ec.id ? { id: ec.id } : {}),
          name: ec.name.trim(),
          relationship: ec.relationship.trim(),
          phone: ec.phone.trim(),
        })),
        ...(removeEmergencyContactIds.length > 0 ? { removeEmergencyContactIds } : {}),
        identifiers: editIdentifiers.map((ident) => ({
          ...(ident.id ? { id: ident.id } : {}),
          type: ident.type.trim(),
          value: ident.value.trim(),
          issuedBy: ident.issuedBy.trim() || undefined,
        })),
        ...(removeIdentifierIds.length > 0 ? { removeIdentifierIds } : {}),
      });
      setIsEditOpen(false);
      showToast('Success', 'Patient details updated', 'success');
      loadPatientData();
    } catch (err: any) {
      setEditError(err.message || 'Failed to update patient');
      showToast('Failed to update patient', err.message, 'error');
    } finally {
      setIsSavingEdit(false);
    }
  };

  const [mergeForm, setMergeForm] = useState({
    targetPatientMrn: '',
    reason: 'Duplicate patient record identified during intake',
  });
  const [mergeSearchQuery, setMergeSearchQuery] = useState('');
  const [mergeCandidates, setMergeCandidates] = useState<any[]>([]);
  const [mergeSearching, setMergeSearching] = useState(false);
  const [mergeTargetPatient, setMergeTargetPatient] = useState<any | null>(null);
  const [mergeConfirmed, setMergeConfirmed] = useState(false);
  const [isMerging, setIsMerging] = useState(false);
  const [mergeError, setMergeError] = useState<string | null>(null);
  const [mergeResult, setMergeResult] = useState<{ message: string; targetId: string } | null>(null);
  const [isNkdaConfirmOpen, setIsNkdaConfirmOpen] = useState(false);
  const [isConfirmingNkda, setIsConfirmingNkda] = useState(false);

  const loadPatientData = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      setTimelineError(null);
      setAdmissionsError(null);
      setAdmissionsErrorKind(null);

      const [pSettled, tSettled, admSettled] = await Promise.allSettled([
        patientsApi.get(patientId),
        patientsApi.getTimeline(patientId),
        // Skip the IPD call for hospitals without the IPD module
        !ipdEnabled ? Promise.resolve({ data: [] }) : ipdApi.getAdmissions({ patientId }),
      ]);

      if (pSettled.status === 'rejected') {
        throw pSettled.reason;
      }
      setPatient(pSettled.value.data);

      if (tSettled.status === 'fulfilled') {
        setTimeline(tSettled.value.data || []);
      } else {
        setTimeline([]);
        setTimelineError(tSettled.reason?.message || 'Unable to load clinical timeline.');
      }

      if (admSettled.status === 'fulfilled') {
        setAdmissions(admSettled.value?.data || []);
        setAdmissionsErrorKind(null);
      } else {
        setAdmissions([]);
        const err = admSettled.reason;
        if (err?.code === 'MODULE_NOT_ENABLED') {
          setAdmissionsErrorKind(null);
          setAdmissionsError(null);
        } else if (err?.status === 403) {
          setAdmissionsErrorKind('forbidden');
          setAdmissionsError(
            err?.message || 'You do not have permission to view IPD admissions for this patient.'
          );
        } else {
          setAdmissionsErrorKind('error');
          setAdmissionsError(err?.message || 'Unable to load IPD admissions.');
        }
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load patient record');
    } finally {
      setLoading(false);
    }
  }, [patientId, access.loaded, ipdEnabled]);

  useEffect(() => {
    if (access.loaded) loadPatientData();
  }, [loadPatientData, access.loaded]);

  const handleAddAllergy = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await patientsApi.addAllergy(patientId, allergyForm);
      setIsAddAllergyOpen(false);
      setAllergyForm({ allergen: '', severity: 'MODERATE', reaction: '', notes: '' });
      loadPatientData();
      showToast('Allergy Recorded', 'Allergy has been documented successfully.', 'success');
    } catch (err: any) {
      showToast('Error', err.message, 'error');
    }
  };

  const handleAddAlert = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await patientsApi.addAlert(patientId, alertForm);
      setIsAddAlertOpen(false);
      setAlertForm({ description: '', severity: 'HIGH', alertType: 'CLINICAL' });
      loadPatientData();
      showToast('Alert Added', 'Clinical alert has been logged successfully.', 'success');
    } catch (err: any) {
      showToast('Error', err.message, 'error');
    }
  };

  const handleFileSelect = (file: File | null) => {
    setDocUploadError(null);
    if (!file) {
      setDocFile(null);
      setDocFilePreview(null);
      return;
    }

    const allowedMimes = ['application/pdf', 'image/jpeg', 'image/png'];
    const maxSizeBytes = 10 * 1024 * 1024; // 10 MB

    if (!allowedMimes.includes(file.type.toLowerCase()) && !file.name.match(/\.(pdf|jpe?g|png)$/i)) {
      setDocUploadError('Invalid file type. Only PDF, JPG, and PNG files up to 10 MB are permitted.');
      return;
    }

    if (file.size > maxSizeBytes) {
      setDocUploadError(`File exceeds maximum permitted size of 10 MB (selected: ${(file.size / (1024 * 1024)).toFixed(1)} MB).`);
      return;
    }

    setDocFile(file);
    if (!docForm.title) {
      const nameWithoutExt = file.name.replace(/\.[^/.]+$/, '');
      setDocForm((prev) => ({ ...prev, title: nameWithoutExt }));
    }

    if (file.type.startsWith('image/')) {
      const reader = new FileReader();
      reader.onload = (e) => setDocFilePreview(e.target?.result as string);
      reader.readAsDataURL(file);
    } else {
      setDocFilePreview(null);
    }
  };

  const handleAddDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!docFile) {
      setDocUploadError('Please choose or drop a file to upload.');
      return;
    }

    try {
      setDocUploading(true);
      setDocUploadProgress(20);
      setDocUploadError(null);

      // Step 1: Upload multipart file to server
      setDocUploadProgress(50);
      const uploadRes = await patientsApi.uploadDocumentMultipart(docFile);
      setDocUploadProgress(85);

      const uploadedData = uploadRes.data;
      const fileUrl = uploadedData.fileUrl || `/api/v1/platform/files/download/${encodeURIComponent(uploadedData.key)}`;

      // Step 2: Register patient document
      await patientsApi.addDocument(patientId, {
        title: docForm.title.trim(),
        documentType: docForm.documentType,
        fileUrl,
        fileSize: uploadedData.sizeBytes || docFile.size,
        mimeType: uploadedData.mimeType || docFile.type,
      });

      setDocUploadProgress(100);
      setIsAddDocOpen(false);
      setDocFile(null);
      setDocFilePreview(null);
      setDocForm({
        title: '',
        documentType: 'ID_PROOF',
      });
      loadPatientData();
      showToast('Document Uploaded', 'Document was securely uploaded and attached.', 'success');
    } catch (err: any) {
      setDocUploadError(err.message || 'File upload failed');
      showToast('Upload Failed', err.message || 'Could not upload document', 'error');
    } finally {
      setDocUploading(false);
      setDocUploadProgress(0);
    }
  };

  const handleConfirmRemoveDoc = async () => {
    if (!docDeleteTarget) return;
    try {
      setDocDeleting(true);
      await patientsApi.removeDocument(patientId, docDeleteTarget.id);
      showToast('Document Removed', `"${docDeleteTarget.title}" was soft-deleted and logged to the audit log.`, 'success');
      setDocDeleteTarget(null);
      loadPatientData();
    } catch (err: any) {
      showToast('Deletion Failed', err.message || 'Could not remove document', 'error');
    } finally {
      setDocDeleting(false);
    }
  };

  const openMergeModal = () => {
    setMergeForm({
      targetPatientMrn: '',
      reason: 'Duplicate patient record identified during intake',
    });
    setMergeSearchQuery('');
    setMergeCandidates([]);
    setMergeTargetPatient(null);
    setMergeConfirmed(false);
    setMergeError(null);
    setMergeResult(null);
    setIsMergeOpen(true);
  };

  const handleSearchMergeTarget = async (queryText: string) => {
    setMergeSearchQuery(queryText);
    setMergeError(null);
    const trimmed = queryText.trim();
    if (trimmed.length < 2) {
      setMergeCandidates([]);
      return;
    }
    try {
      setMergeSearching(true);
      const res = await patientsApi.list({ q: trimmed, limit: 10 });
      const candidates = (res.data || []).filter(
        (p: any) => p.id !== patient?.id && !p.mergedIntoPatientId
      );
      setMergeCandidates(candidates);
    } catch (err: any) {
      setMergeError(err.message || 'Failed to search candidate target patients');
    } finally {
      setMergeSearching(false);
    }
  };

  const handleMerge = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!patient || isMerging) return;
    setMergeError(null);

    if (!mergeTargetPatient) {
      setMergeError('Please search and select a target primary patient record first.');
      return;
    }
    if (mergeTargetPatient.id === patient.id) {
      setMergeError('Source and target patient cannot be the same record.');
      return;
    }
    if (!mergeForm.reason.trim()) {
      setMergeError('Please enter a clinical/audit reason for merging these records.');
      return;
    }
    if (!mergeConfirmed) {
      setMergeError('Please tick the confirmation checkbox before executing the merge.');
      return;
    }

    try {
      setIsMerging(true);
      const res = await patientsApi.merge({
        sourcePatientId: patient.id,
        targetPatientId: mergeTargetPatient.id,
        reason: mergeForm.reason.trim(),
      });

      const msg =
        res.message ||
        `Patient ${patient.mrn} successfully merged into ${mergeTargetPatient.mrn}.`;
      setMergeResult({ message: msg, targetId: mergeTargetPatient.id });
      showToast('Patient Records Merged', msg, 'success');
    } catch (err: any) {
      const msg = err.message || 'Merge failed';
      setMergeError(msg);
      showToast('Merge Failed', msg, 'error');
    } finally {
      setIsMerging(false);
    }
  };

  const handleConfirmNkda = async () => {
    try {
      setIsConfirmingNkda(true);
      await patientsApi.confirmNKDA(patientId);
      setIsNkdaConfirmOpen(false);
      showToast('NKDA Confirmed', 'No Known Drug Allergies status recorded.', 'success');
      loadPatientData();
    } catch (err: any) {
      showToast('Error', err.message || 'Failed to confirm NKDA', 'error');
    } finally {
      setIsConfirmingNkda(false);
    }
  };

  const handleStartConsultation = async () => {
    if (!selectedDoctorId) {
      showToast('Validation Error', 'Please select a doctor to start the consultation.', 'error');
      return;
    }

    const chosenDoctor = activeDoctors.find((d) => d.id === selectedDoctorId);
    try {
      setIsStartingEncounter(true);
      const res = await opdApi.startEncounter({
        patientId: patient.id,
        doctorId: selectedDoctorId,
        branchId: chosenDoctor?.branchId || patient.branchId,
        departmentId: chosenDoctor?.departmentId || patient.departmentId,
        type: 'OPD',
      });

      if (res.data?.id) {
        setIsDoctorSelectOpen(false);
        showToast('Success', 'Consultation started', 'success');
        router.push(`/opd/consultation/${res.data.id}`);
      }
    } catch (err: any) {
      showToast('Failed to start consultation', err.message, 'error');
    } finally {
      setIsStartingEncounter(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <Skeleton height={120} className="w-full" />
        <Skeleton height={24} className="w-1/3" />
        <Skeleton height={200} className="w-full" />
      </div>
    );
  }

  if (error || !patient) {
    return (
      <ErrorState
        title="Patient Record Unavailable"
        message={error || 'Could not find requested patient'}
        onRetry={loadPatientData}
      />
    );
  }

  const age = calculateAgeFromDob(patient.dateOfBirth) ?? 0;
  const patientPrescriptions = (patient.encounters || []).flatMap((enc: any) =>
    (enc.prescriptions || []).map((rx: any) => ({
      ...rx,
      encounterId: enc.id,
      encounterDate: enc.startTime,
      doctorName: enc.doctor?.user
        ? `Dr. ${enc.doctor.user.firstName} ${enc.doctor.user.lastName}`
        : 'Attending Doctor',
    }))
  );
  const activeAllergies = (patient.allergies || [])
    .filter((a: any) => a.status === 'ACTIVE')
    .map((a: any) => a.allergen);
  const activeAlerts = (patient.alerts || [])
    .filter((al: any) => al.isActive)
    .map((al: any) => al.description);

  const bannerData = {
    id: patient.id,
    mrn: patient.mrn,
    name: `${patient.firstName} ${patient.lastName}`,
    gender: patient.gender,
    ageYears: age,
    bloodGroup: formatBloodGroup(patient.bloodGroup) || undefined,
    mobile: maskPhoneIN(patient.mobile),
    allergyStatus: patient.allergyStatus,
    allergies: (patient.allergies || [])
      .filter((a: any) => a.status === 'ACTIVE')
      .map((a: any) => ({
        id: a.id,
        substance: a.allergen,
        severity: (a.severity ? a.severity.toLowerCase() : 'moderate') as 'mild' | 'moderate' | 'severe',
      })),
    alerts: (patient.alerts || [])
      .filter((al: any) => al.isActive)
      .map((al: any) => ({
        id: al.id,
        message: al.description,
        level: (al.severity === 'HIGH' ? 'critical' : al.severity === 'MEDIUM' ? 'warning' : 'info') as 'critical' | 'warning' | 'info',
      })),
  };

  return (
    <div className="space-y-6">
      {/* Merged Patient Notice */}
      {patient.mergedIntoPatientId && (
        <div className="p-4 bg-warning-bg border border-warning-border rounded-xl flex items-center justify-between">
          <div className="flex items-center gap-3">
            <GitMerge className="w-5 h-5 text-warning" />
            <div>
              <p className="font-semibold text-warning-text text-sm">
                This record has been merged into a primary patient record.
              </p>
              <p className="text-xs text-warning-text">
                All clinical records and appointments have been moved.
              </p>
            </div>
          </div>
          <Link href={`/patients/${patient.mergedIntoPatientId}`}>
            <Button variant="outline" size="sm">
              View Active Record <ArrowRight className="w-4 h-4 ml-1" />
            </Button>
          </Link>
        </div>
      )}

      {/* Persistent Patient Banner */}
      <PatientBanner
        patient={bannerData}
        className="shadow-sm"
        onConfirmNKDA={() => setIsNkdaConfirmOpen(true)}
      />

      {(() => {
        const vitalEv = timeline.find((e: any) => e.details?.vitals);
        const latestV =
          vitalEv?.details?.vitals ||
          patient.encounters?.find((e: any) => e.vitals?.length > 0)?.vitals?.[0] ||
          null;
        const news2Alert = (patient.alerts || []).find(
          (al: any) => al.isActive && String(al.description || '').toUpperCase().includes('NEWS2')
        );
        const news2Score = latestV?.news2Score ?? null;
        const news2Risk = latestV?.news2Risk || (news2Score != null ? (news2Score >= 7 ? 'HIGH' : news2Score >= 5 ? 'MEDIUM' : 'LOW') : null);
        if (!latestV && !news2Alert) return null;
        return (
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-xl border border-border bg-surface text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-semibold text-text">Latest Vitals:</span>
              {latestV ? (
                <>
                  <span>BP <strong>{latestV.bpSystolic ?? '—'}/{latestV.bpDiastolic ?? '—'}</strong> mmHg</span>
                  <span>Pulse <strong>{latestV.pulse ?? latestV.heartRate ?? '—'}</strong> bpm</span>
                  <span>Temp <strong>{latestV.temperature ?? '—'}</strong> °C</span>
                  <span>SpO2 <strong>{latestV.spo2 ?? '—'}</strong>%</span>
                  <span>RR <strong>{latestV.respiratoryRate ?? latestV.respRate ?? '—'}</strong>/min</span>
                </>
              ) : (
                <span className="text-text-muted">Recorded in clinical alert</span>
              )}
            </div>
            {(news2Score != null || news2Alert) && (
              <Badge variant={news2Risk === 'HIGH' || news2Alert?.severity === 'HIGH' ? 'critical' : news2Risk === 'MEDIUM' ? 'warning' : 'stable'} size="sm">
                {news2Score != null ? `NEWS2 ${news2Score} (${formatStatusLabel(news2Risk || 'LOW')})` : news2Alert.description}
              </Badge>
            )}
          </div>
        );
      })()}

      {/* Quick Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 p-4 bg-surface border border-border rounded-xl shadow-sm">
        <div className="flex items-center gap-2">
          {access.canConsult && (
            <Button
              variant="primary"
              onClick={() => setIsDoctorSelectOpen(true)}
              isLoading={isStartingEncounter}
            >
              <Stethoscope className="w-4 h-4 mr-2" />
              Start OPD Consultation
            </Button>
          )}
          {access.canBook && (
            <Link href={`/appointments?patientId=${patient.id}`}>
              <Button variant={access.canConsult ? 'outline' : 'primary'}>
                <Calendar className="w-4 h-4 mr-2" />
                Schedule Appointment
              </Button>
            </Link>
          )}
          {access.loaded && !access.canConsult && !access.canBook && !access.canUpdatePatient && (
            <span className="text-xs text-text-muted">
              Supervisory view — Doctors start consultations; Receptionists register or update demographics.
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {access.canUpdatePatient && (
            <>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setIsAddAllergyOpen(true)}
                aria-label="Add Patient Allergy"
                title="Document a new allergy for this patient"
                className="bg-warning/15 text-warning-text hover:bg-warning/25 hover:text-warning-text border border-transparent hover:border-warning/30 font-medium"
              >
                <ShieldAlert className="w-4 h-4 mr-1 text-warning" aria-hidden="true" />
                Allergy
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setIsAddAlertOpen(true)}
                aria-label="Add Clinical Alert"
                title="Add a critical clinical alert"
                className="bg-critical/15 text-critical-text hover:bg-critical/25 hover:text-critical-text border border-transparent hover:border-critical/30 font-medium"
              >
                <AlertTriangle className="w-4 h-4 mr-1 text-critical" aria-hidden="true" />
                Alert
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setIsAddDocOpen(true)}
                aria-label="Upload Document"
                title="Upload a new patient document"
                className="bg-info/15 text-info-text hover:bg-info/25 hover:text-info-text border border-transparent hover:border-info/30 font-medium"
              >
                <FilePlus className="w-4 h-4 mr-1 text-info" aria-hidden="true" />
                Document
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={openEditPatient}
                className="text-text-muted"
              >
                <Pencil className="w-3.5 h-3.5 mr-1" />
                Edit Patient
              </Button>
            </>
          )}
          {access.canMergePatient && !patient.mergedIntoPatientId && (
            <Button
              variant="ghost"
              size="sm"
              onClick={openMergeModal}
              className="text-text-muted"
            >
              <GitMerge className="w-3.5 h-3.5 mr-1" />
              Merge Record
            </Button>
          )}
        </div>
      </div>

      {/* 360 Tabs */}
      <div className="bg-surface border border-border rounded-xl p-5 shadow-sm space-y-6">
        <Tabs
          tabs={[
            { id: 'overview', label: 'Demographics & IDs' },
            ...(access.canReadClinicalHistory ? [{ id: 'history', label: 'Medical History' }] : []),
            ...(access.canReadOpd ? [{ id: 'encounters', label: 'Consultations & Encounters', count: patient.encounters?.length }] : []),
            ...(access.canReadIpd ? [{ id: 'admissions', label: 'IPD Admissions', count: admissions.length }] : []),
            ...(access.canReadOpd || access.canReadIpd ? [{ id: 'prescriptions', label: 'Prescriptions', count: patientPrescriptions.length + admissions.reduce((s: number, a: any) => s + (a.medicationOrders?.length || 0), 0) }] : []),
            ...(access.canReadReports ? [{ id: 'reports', label: 'Lab & Scan Reports' }] : []),
            ...(access.canReadOpd ? [{ id: 'treatment', label: 'Treatment & Follow-ups' }] : []),
            ...(access.canReadClinicalHistory ? [{ id: 'timeline', label: 'Clinical Timeline', count: timeline.length }] : []),
            ...(access.canReadAppointments ? [{ id: 'appointments', label: 'Appointments', count: patient.appointments?.length }] : []),
            ...(access.canReadBilling ? [{ id: 'billing', label: 'Bills & Invoices', count: billsLoaded ? patientBills.length : undefined }] : []),
            { id: 'safety', label: 'Allergies & Clinical Alerts', count: activeAllergies.length + activeAlerts.length },
            { id: 'documents', label: 'Documents & Consent', count: (patient.documents?.length || 0) + (patient.consents?.length || 0) },
          ]}
          activeTab={activeTab}
          onChange={setActiveTab}
        />

        {(activeTab === 'history' || activeTab === 'reports' || activeTab === 'treatment') && (
          <PatientEmrPanel emr={emr} view={activeTab as 'history' | 'reports' | 'treatment'} loading={emrLoading} error={emrError} />
        )}

        {activeTab === 'billing' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h4 className="font-semibold text-sm text-text">Patient Bills &amp; Invoices</h4>
              <Link href={`/billing/invoices?patientId=${patientId}`}>
                <Button variant="outline" size="sm">Open in Billing</Button>
              </Link>
            </div>
            {billsLoading ? (
              <div className="space-y-2">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </div>
            ) : patientBills.length === 0 ? (
              <EmptyState title="No invoices found" description="No billing invoices have been generated for this patient yet." />
            ) : (
              <div className="overflow-x-auto border border-border rounded-lg">
                <table className="w-full text-left text-xs">
                  <thead className="bg-surface-subtle text-text-muted uppercase">
                    <tr>
                      <th className="px-4 py-2.5">Invoice #</th>
                      <th className="px-4 py-2.5">Date</th>
                      <th className="px-4 py-2.5 text-right">Total</th>
                      <th className="px-4 py-2.5 text-right">Paid</th>
                      <th className="px-4 py-2.5 text-right">Balance Due</th>
                      <th className="px-4 py-2.5">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {patientBills.map((b: any) => {
                      const totalAmt = Number(b.netAmount ?? b.grossTotal ?? 0);
                      const paidAmt = Number(b.paidAmount ?? 0);
                      const balAmt = Number(b.balanceDue ?? b.outstandingAmount ?? Math.max(0, totalAmt - paidAmt));
                      return (
                      <tr key={b.id} className="hover:bg-surface-subtle/50">
                        <td className="px-4 py-2.5 font-mono font-semibold text-text">
                          {b.invoiceNumber || b.billNumber || 'Invoice'}
                        </td>
                        <td className="px-4 py-2.5 text-text-muted">{formatDateIN(b.billDate || b.createdAt)}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums">₹{totalAmt.toFixed(2)}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums text-stable-text">₹{paidAmt.toFixed(2)}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums font-semibold text-critical-text">₹{balAmt.toFixed(2)}</td>
                        <td className="px-4 py-2.5">
                          <Badge variant={b.status === 'PAID' ? 'stable' : b.status === 'PARTIALLY_PAID' ? 'warning' : 'info'} size="sm">
                            {formatStatusLabel(b.status)}
                          </Badge>
                        </td>
                      </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Tab 0: Demographics & Identifiers */}
        {activeTab === 'overview' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="p-4 rounded-xl border border-border bg-surface-subtle space-y-3">
              <h4 className="font-semibold text-sm text-text flex items-center gap-2">
                <User className="w-4 h-4 text-info" />
                Demographics &amp; Identifiers
              </h4>
              <dl className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <dt className="text-text-muted">Full Name</dt>
                  <dd className="font-semibold text-text mt-0.5">
                    {[patient.firstName, patient.middleName, patient.lastName].filter(Boolean).join(' ')}
                  </dd>
                </div>
                <div>
                  <dt className="text-text-muted">MRN</dt>
                  <dd className="font-mono font-semibold text-info-text mt-0.5">{patient.mrn}</dd>
                </div>
                <div>
                  <dt className="text-text-muted">Date of Birth</dt>
                  <dd className="font-medium text-text mt-0.5">
                    {!patient.dateOfBirth ? (
                      <span className="text-warning-text">Unknown / Not recorded</span>
                    ) : patient.isApproximateDob ? (
                      <span>
                        Estimated (~{calculateAgeFromDob(patient.dateOfBirth) ?? '?'} yrs)
                      </span>
                    ) : (
                      formatDateIN(patient.dateOfBirth)
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-text-muted">Gender / Blood Group</dt>
                  <dd className="font-medium text-text mt-0.5">
                    {patient.gender === 'UNKNOWN' ? 'Unknown' : patient.gender} &bull; {formatBloodGroup(patient.bloodGroup, 'Unknown')}
                  </dd>
                </div>
                <div>
                  <dt className="text-text-muted">ABHA Number</dt>
                  <dd className="font-mono text-text mt-0.5">{patient.abhaNumber || 'Not linked'}</dd>
                </div>
                <div>
                  <dt className="text-text-muted">ABHA Address</dt>
                  <dd className="text-text mt-0.5">{patient.abhaAddress || 'Not linked'}</dd>
                </div>
                <div>
                  <dt className="text-text-muted">Aadhaar (Masked)</dt>
                  <dd className="font-mono text-text mt-0.5">{patient.aadhaarNumber || 'Not provided'}</dd>
                </div>
                <div>
                  <dt className="text-text-muted">Insurance</dt>
                  <dd className="text-text mt-0.5">
                    {patient.insuranceProvider
                      ? `${patient.insuranceProvider}${patient.insurancePolicyNumber ? ` (${patient.insurancePolicyNumber})` : ''}`
                      : 'Self-pay / None'}
                  </dd>
                </div>
              </dl>
              {patient.identifiers?.length > 0 && (
                <div className="pt-2 border-t border-border">
                  <p className="text-[11px] font-semibold text-text-muted uppercase mb-1.5">Additional Identifiers</p>
                  <div className="flex flex-wrap gap-2">
                    {patient.identifiers.map((ident: any) => (
                      <Badge key={ident.id} variant="neutral" size="sm">
                        {ident.type}: {ident.value}
                      </Badge>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="p-4 rounded-xl border border-border bg-surface-subtle space-y-4">
              <div>
                <h4 className="font-semibold text-sm text-text mb-2">Contact &amp; Address</h4>
                <dl className="grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <dt className="text-text-muted">Primary Mobile</dt>
                    <dd className="font-semibold text-text mt-0.5">
                      {patient.mobile && patient.mobile !== '0000000000' ? (
                        maskPhoneIN(patient.mobile)
                      ) : (
                        <span className="text-warning-text font-normal">Not provided (Unknown)</span>
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-text-muted">Alternate Phone</dt>
                    <dd className="text-text mt-0.5">{patient.alternatePhone || '-'}</dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-text-muted">Email</dt>
                    <dd className="text-text mt-0.5">{patient.email || '-'}</dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-text-muted">Address</dt>
                    <dd className="text-text mt-0.5">
                      {[patient.address, patient.city, patient.state, patient.postalCode].filter(Boolean).join(', ') || '-'}
                    </dd>
                  </div>
                </dl>
              </div>

              <div className="pt-3 border-t border-border">
                <h4 className="font-semibold text-sm text-text mb-2">Emergency Contact &amp; Guardian</h4>
                {patient.emergencyContacts?.length > 0 ? (
                  <div className="space-y-1.5 text-xs">
                    {patient.emergencyContacts.map((ec: any) => (
                      <div key={ec.id} className="flex items-center justify-between bg-surface p-2 rounded-lg border border-border">
                        <div>
                          <span className="font-semibold text-text">{ec.name}</span>
                          <span className="text-text-muted ml-2">({ec.relationship})</span>
                        </div>
                        <span className="font-mono text-text">{maskPhoneIN(ec.phone)}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-text-muted">No emergency contact recorded.</p>
                )}
                {patient.guardianName && (
                  <p className="text-xs text-text-muted mt-2">
                    Guardian: <span className="font-medium text-text">{patient.guardianName}</span> ({patient.guardianRelation}) &bull; {patient.guardianMobile}
                  </p>
                )}
              </div>
            </div>
            {(() => {
              const latestVitalEvent = timeline.find((e: any) => e.details?.vitals);
              const latestV =
                latestVitalEvent?.details?.vitals ||
                patient.encounters?.find((e: any) => e.vitals?.length > 0)?.vitals?.[0] ||
                null;
              return (
                <div className="md:col-span-2 p-4 rounded-xl border border-border bg-surface-subtle space-y-2">
                  <div className="flex items-center justify-between">
                    <h4 className="font-semibold text-sm text-text">Latest Vitals Summary</h4>
                    {latestVitalEvent?.date && (
                      <span className="text-xs text-text-muted tabular-nums">
                        {formatDateIN(latestVitalEvent.date)}
                      </span>
                    )}
                  </div>
                  {latestV ? (
                    <div className="grid grid-cols-2 sm:grid-cols-6 gap-3 text-xs">
                      <div><span className="text-text-muted block">BP</span><strong>{latestV.bpSystolic ?? '—'}/{latestV.bpDiastolic ?? '—'} mmHg</strong></div>
                      <div><span className="text-text-muted block">Pulse</span><strong>{latestV.pulse ?? latestV.heartRate ?? '—'} bpm</strong></div>
                      <div><span className="text-text-muted block">Temp</span><strong>{latestV.temperature ?? '—'} °C</strong></div>
                      <div><span className="text-text-muted block">SpO2</span><strong>{latestV.spo2 ?? '—'}%</strong></div>
                      <div><span className="text-text-muted block">Resp. Rate</span><strong>{latestV.respiratoryRate ?? latestV.respRate ?? '—'} /min</strong></div>
                      <div><span className="text-text-muted block">NEWS2</span><strong>{latestV.news2Score != null ? `${latestV.news2Score} (${formatStatusLabel(latestV.news2Risk || 'LOW')})` : '—'}</strong></div>
                    </div>
                  ) : (
                    <p className="text-xs text-text-muted">No vitals recorded yet for this patient.</p>
                  )}
                </div>
              );
            })()}
          </div>
        )}

        {/* Tab 1: Encounters */}
        {activeTab === 'encounters' && (
          <div className="space-y-4">
            {patient.encounters?.length === 0 ? (
              <EmptyState
                icon={<Stethoscope className="w-6 h-6" />}
                title="No Clinical Encounters Recorded"
                description="Start an outpatient consultation to capture SOAP notes, vitals, ICD diagnoses, and prescriptions."
                actionLabel={access.canConsult ? 'Start Consultation' : undefined}
                onAction={access.canConsult ? () => setIsDoctorSelectOpen(true) : undefined}
              />
            ) : (
              <div className="divide-y divide-border">
                {patient.encounters.map((enc: any) => (
                  <div
                    key={enc.id}
                    className="py-4 flex items-center justify-between hover:bg-surface-subtle/50 px-2 rounded-lg transition-colors"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-text text-sm">
                          {enc.type} Consultation
                        </span>
                        <Badge
                          variant={
                            enc.status === 'COMPLETED'
                              ? 'stable'
                              : enc.status === 'IN_PROGRESS'
                              ? 'warning'
                              : 'neutral'
                          }
                        >
                          {enc.status}
                        </Badge>
                      </div>
                      <p className="text-xs text-text-muted mt-1">
                        Doctor: Dr. {enc.doctor?.user?.firstName} {enc.doctor?.user?.lastName} • Date: {formatDateIN(enc.startTime)}
                      </p>
                      {enc.diagnoses?.length > 0 && (
                        <div className="flex items-center gap-1.5 mt-2">
                          <span className="text-xs font-medium text-text-muted">Diagnosis:</span>
                          {enc.diagnoses.map((d: any) => (
                            <Badge key={d.id} variant="neutral">
                              {d.diagnosisCode ? `${d.diagnosisCode} - ` : ''}{d.description}
                            </Badge>
                          ))}
                        </div>
                      )}
                    </div>
                    <Link href={`/opd/consultation/${enc.id}`}>
                      <Button variant="outline" size="sm">
                        Open Workspace <ArrowRight className="w-3.5 h-3.5 ml-1" />
                      </Button>
                    </Link>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Tab 1b: IPD Admissions */}
        {activeTab === 'admissions' && (
          <div className="space-y-3">
            {admissionsError ? (
              admissionsErrorKind === 'forbidden' ? (
                <div className="p-4 rounded-xl border border-warning-border bg-warning-bg text-warning-text text-sm flex items-start gap-3">
                  <ShieldAlert className="w-5 h-5 text-warning shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold">Permission Required</p>
                    <p className="text-xs mt-1">{admissionsError}</p>
                  </div>
                </div>
              ) : (
                <ErrorState
                  title="Failed to Load IPD Admissions"
                  message={admissionsError}
                  onRetry={loadPatientData}
                />
              )
            ) : admissions.length === 0 ? (
              <EmptyState
                icon={<BedDouble className="w-6 h-6" />}
                title="No Inpatient Admissions"
                description="This patient has no recorded IPD admissions."
              />
            ) : (
              <div className="divide-y divide-border">
                {admissions.map((adm: any) => (
                  <div key={adm.id} className="py-3 flex items-center justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-text text-sm">
                          {adm.admissionNumber || 'IPD Admission'}
                        </span>
                        <Badge variant={adm.status === 'ADMITTED' ? 'warning' : adm.status === 'DISCHARGED' ? 'stable' : 'neutral'}>
                          {adm.status}
                        </Badge>
                      </div>
                      <p className="text-xs text-text-muted mt-1">
                        Admitted: {formatDateIN(adm.admissionDate || adm.createdAt)}
                        {adm.dischargeDate ? ` • Discharged: ${formatDateIN(adm.dischargeDate)}` : ''}
                        {adm.reason ? ` • ${adm.reason}` : ''}
                      </p>
                    </div>
                    <Link href={`/ipd/chart/${adm.id}`}>
                      <Button variant="outline" size="sm">
                        Open IPD Chart <ArrowRight className="w-3.5 h-3.5 ml-1" />
                      </Button>
                    </Link>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Tab 1c: Prescriptions */}
        {activeTab === 'prescriptions' && (() => {
          const ipdMarOrders = admissions.flatMap((adm: any) =>
            (adm.medicationOrders || []).map((mo: any) => ({
              id: `mar-${mo.id}`,
              doctorName: mo.doctor?.user ? `Dr. ${mo.doctor.user.firstName} ${mo.doctor.user.lastName}` : 'Attending Doctor',
              status: mo.status,
              createdAt: mo.createdAt,
              notes: `IPD MAR (${adm.admissionNumber})`,
              items: [
                {
                  id: mo.id,
                  medicationName: mo.medicationName,
                  dosage: mo.dose,
                  frequency: mo.frequency,
                  duration: 'Inpatient MAR',
                },
              ],
            }))
          );
          const combinedRx = [...patientPrescriptions, ...ipdMarOrders];
          return (
          <div className="space-y-3">
            {combinedRx.length === 0 ? (
              <EmptyState
                icon={<Pill className="w-6 h-6" />}
                title="No Prescriptions Recorded"
                description="Prescriptions written during OPD or IPD encounters will appear here."
              />
            ) : (
              <div className="divide-y divide-border">
                {combinedRx.map((rx: any) => (
                  <div key={rx.id} className="py-3 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                    <div className="space-y-1.5 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-text text-sm">
                          {rx.doctorName}
                        </span>
                        <Badge variant={rx.status === 'DISPENSED' ? 'stable' : rx.status === 'PARTIALLY_DISPENSED' ? 'warning' : 'neutral'}>
                          {formatStatusLabel(rx.status || 'ISSUED')}
                        </Badge>
                      </div>
                      <p className="text-xs text-text-muted">
                        Date: {formatDateIN(rx.createdAt || rx.encounterDate)}
                        {rx.notes ? ` • ${rx.notes}` : ''}
                      </p>
                      {(rx.items || []).length > 0 && (
                        <ul className="mt-1.5 space-y-1 text-xs text-text bg-surface-subtle/60 border border-border rounded-lg p-2.5">
                          {(rx.items || []).map((it: any) => (
                            <li key={it.id} className="flex flex-wrap items-center gap-x-2">
                              <span className="font-medium text-text">
                                {it.medicationName}
                                {it.strength && !String(it.medicationName || '').toLowerCase().includes(String(it.strength).toLowerCase())
                                  ? ` ${it.strength}`
                                  : ''}
                              </span>
                              <span className="text-text-muted">
                                {[it.dosage, it.route, it.frequency, it.duration].filter(Boolean).join(' · ')}
                                {it.quantity ? ` (Qty ${it.quantity})` : ''}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                    {rx.encounterId && (
                      <Link href={`/opd/consultation/${rx.encounterId}`}>
                        <Button variant="outline" size="sm">
                          View Encounter <ArrowRight className="w-3.5 h-3.5 ml-1" />
                        </Button>
                      </Link>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
          );
        })()}

        {/* Tab 2: Timeline */}
        {activeTab === 'timeline' && (
          <div className="space-y-4">
            {timelineError ? (
              <ErrorState
                title="Clinical Timeline Unavailable"
                message={timelineError}
                onRetry={loadPatientData}
              />
            ) : timeline.length === 0 ? (
              <p className="text-sm text-text-muted py-6 text-center">No timeline events recorded yet.</p>
            ) : (
              <div className="relative pl-6 border-l-2 border-border space-y-6">
                {timeline.map((event: any, idx: number) => (
                  <div key={idx} className="relative">
                    <div className="absolute -left-[31px] top-1 w-3.5 h-3.5 rounded-full bg-brand border-2 border-border shadow-sm" />
                    <div className="bg-surface-subtle p-3.5 rounded-lg border border-border">
                      <div className="flex items-center justify-between text-xs text-text-muted mb-1">
                        <span className="font-semibold text-text">
                          {String(event.title || '').replace(/_/g, ' ')}
                        </span>
                        <span className="tabular-nums">{formatDateIN(event.date)}</span>
                      </div>
                      {event.details?.diagnoses?.length > 0 && (
                        <p className="text-xs text-text-muted">
                          Diagnoses: {event.details.diagnoses.join(', ')}
                        </p>
                      )}
                      {event.details?.vitals && (
                        <p className="text-xs text-text-muted mt-1">
                          Vitals: BP {event.details.vitals.bpSystolic}/{event.details.vitals.bpDiastolic} mmHg • Pulse {event.details.vitals.pulse} bpm
                        </p>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Tab 3: Appointments */}
        {activeTab === 'appointments' && (
          <div className="space-y-3">
            {patient.appointments?.length === 0 ? (
              <EmptyState
                icon={<Calendar className="w-6 h-6" />}
                title="No Appointments Scheduled"
                description="Book a new OPD or follow-up appointment with a hospital physician."
                actionLabel="Book Appointment"
                onAction={() => router.push(`/appointments?patientId=${patient.id}`)}
              />
            ) : (
              <div className="divide-y divide-border">
                {patient.appointments.map((apt: any) => (
                  <div key={apt.id} className="py-3 flex items-center justify-between">
                    <div>
                      <span className="font-medium text-text text-sm">
                        Dr. {apt.doctor?.user?.firstName} {apt.doctor?.user?.lastName}
                      </span>
                      <p className="text-xs text-text-muted">
                        {formatDateIN(apt.appointmentDate)} • {apt.type} • Status: {apt.status}
                      </p>
                    </div>
                    <Badge variant={apt.status === 'ARRIVED' ? 'stable' : 'neutral'}>
                      {apt.status}
                    </Badge>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Tab 4: Allergies & Alerts */}
        {activeTab === 'safety' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* Allergies Card */}
            <div className="p-4 border border-warning-border bg-warning-bg/40 rounded-xl space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="font-semibold text-sm text-warning-text flex items-center gap-1.5">
                  <ShieldAlert className="w-4 h-4 text-warning" />
                  Known Allergies
                </h4>
                <Button variant="outline" size="sm" onClick={() => setIsAddAllergyOpen(true)}>
                  + Add
                </Button>
              </div>
              {patient.allergies?.length === 0 ? (
                <p className="text-xs text-text-muted">No known allergies documented (NKA).</p>
              ) : (
                <div className="space-y-2">
                  {patient.allergies.map((alg: any) => (
                    <div key={alg.id} className="bg-surface p-2.5 rounded-lg border border-warning-border text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-text">{alg.allergen}</span>
                        <Badge variant="warning">{alg.severity}</Badge>
                      </div>
                      {alg.reaction && <p className="text-text-muted mt-1">Reaction: {alg.reaction}</p>}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Alerts Card */}
            <div className="p-4 border border-critical-border bg-critical-bg/40 rounded-xl space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="font-semibold text-sm text-critical-text flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-critical" />
                  Clinical & Safety Alerts
                </h4>
                <Button variant="outline" size="sm" onClick={() => setIsAddAlertOpen(true)}>
                  + Add
                </Button>
              </div>
              {patient.alerts?.length === 0 ? (
                <p className="text-xs text-text-muted">No active clinical alerts.</p>
              ) : (
                <div className="space-y-2">
                  {patient.alerts.map((alt: any) => (
                    <div
                      key={alt.id}
                      className={`bg-surface p-2.5 rounded-lg border text-xs ${
                        alt.isActive ? 'border-critical-border' : 'border-border opacity-70'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-text">{alt.description}</span>
                        <div className="flex items-center gap-1.5">
                          <Badge variant={alt.isActive ? 'critical' : 'neutral'}>
                            {alt.isActive ? alt.severity : 'RESOLVED'}
                          </Badge>
                          {alt.isActive && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={async () => {
                                try {
                                  await patientsApi.resolveAlert(patientId, alt.id);
                                  await loadPatientData();
                                } catch (err: any) {
                                  alert(err?.message || 'Failed to resolve alert');
                                }
                              }}
                            >
                              Resolve
                            </Button>
                          )}
                        </div>
                      </div>
                      <p className="text-text-muted mt-0.5">{alt.alertType} Alert</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Tab 5: Documents & Consent */}
        {activeTab === 'documents' && (
          <div className="space-y-4">
            <div className="flex justify-between items-center">
              <div>
                <h4 className="font-semibold text-sm text-text">Patient Documents & Consent Records</h4>
                <p className="text-xs text-text-muted">Attached records, identification proofs, and clinical files with verifiable audit trail.</p>
              </div>
              <Button variant="primary" size="sm" onClick={() => setIsAddDocOpen(true)}>
                <FilePlus className="w-4 h-4 mr-1.5" />
                Upload Document
              </Button>
            </div>

            {(!patient.documents || patient.documents.length === 0) ? (
              <EmptyState
                icon={<FileText className="w-6 h-6" />}
                title="No Documents Uploaded"
                description="Securely upload identification proofs, prior diagnostic reports, lab sheets, or consent forms."
                actionLabel="Upload First Document"
                onAction={() => setIsAddDocOpen(true)}
              />
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {patient.documents.map((doc: any) => {
                  const formatBytes = (bytes?: number) => {
                    if (!bytes) return 'Unknown size';
                    if (bytes < 1024) return `${bytes} B`;
                    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
                    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
                  };

                  const isImage = doc.mimeType?.startsWith('image/') || doc.fileUrl?.match(/\.(jpe?g|png)$/i);
                  const isPdf = doc.mimeType === 'application/pdf' || doc.fileUrl?.match(/\.pdf$/i);

                  return (
                    <div
                      key={doc.id}
                      className="p-4 border border-border rounded-xl bg-surface hover:border-border-strong transition-all flex flex-col justify-between space-y-3 shadow-xs"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-start gap-3 min-w-0">
                          <div className="w-10 h-10 rounded-lg bg-primary-bg/20 text-primary flex items-center justify-center shrink-0">
                            {isPdf ? (
                              <FileText className="w-5 h-5 text-critical" />
                            ) : isImage ? (
                              <File className="w-5 h-5 text-accent" />
                            ) : (
                              <FileText className="w-5 h-5 text-info-text" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <h5 className="font-semibold text-sm text-text truncate" title={doc.title}>
                              {doc.title}
                            </h5>
                            <div className="flex items-center gap-2 mt-0.5 text-xs text-text-muted">
                              <Badge variant="neutral" size="sm">
                                {doc.documentType?.replace(/_/g, ' ') || 'DOCUMENT'}
                              </Badge>
                              <span>•</span>
                              <span>{formatBytes(doc.fileSize)}</span>
                            </div>
                            <p className="text-[11px] text-text-muted mt-1">
                              Uploaded {formatDateIN(doc.uploadedAt)}
                              {doc.uploadedBy && ` by ${doc.uploadedBy.firstName || ''} ${doc.uploadedBy.lastName || ''}`.trim()}
                            </p>
                          </div>
                        </div>
                      </div>

                      <div className="pt-2 border-t border-border/60 flex items-center justify-between text-xs">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await patientsApi.downloadDocument(doc.fileUrl, doc.title || 'document', true);
                              } catch (err: any) {
                                showToast('View Failed', err.message || 'Could not load document preview', 'error');
                              }
                            }}
                            className="inline-flex items-center gap-1 text-primary hover:underline font-medium cursor-pointer"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            View
                          </button>
                          <span className="text-text-muted">•</span>
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                const ext = doc.mimeType === 'application/pdf' ? '.pdf' : doc.mimeType?.includes('png') ? '.png' : doc.mimeType?.includes('jpeg') ? '.jpg' : '';
                                const downloadName = (doc.title?.trim() || 'patient_document') + (doc.title?.includes('.') ? '' : ext);
                                await patientsApi.downloadDocument(doc.fileUrl, downloadName, false);
                                showToast('Download Started', 'Your document is downloading.', 'success');
                              } catch (err: any) {
                                showToast('Download Failed', err.message || 'Could not download file', 'error');
                              }
                            }}
                            className="inline-flex items-center gap-1 text-text-muted hover:text-text font-medium cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                            Download
                          </button>
                        </div>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="text-critical hover:bg-critical/10 hover:text-critical h-7 px-2"
                          onClick={() => setDocDeleteTarget(doc)}
                        >
                          <Trash2 className="w-3.5 h-3.5 mr-1" />
                          Remove
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {patient.consents?.length > 0 && (
              <div className="pt-4 border-t border-border space-y-2">
                <h5 className="font-semibold text-xs text-text-muted uppercase tracking-wider">
                  Signed Consent Records ({patient.consents.length})
                </h5>
                <div className="divide-y divide-border border border-border rounded-xl bg-surface-subtle">
                  {patient.consents.map((c: any) => (
                    <div key={c.id} className="p-3 flex items-center justify-between text-xs">
                      <div>
                        <span className="font-semibold text-text">{c.consentType?.replace(/_/g, ' ')}</span>
                        {c.witnessName && <span className="text-text-muted ml-2">• Witness: {c.witnessName}</span>}
                        {c.notes && <p className="text-text-muted mt-0.5">{c.notes}</p>}
                      </div>
                      <span className="text-text-muted tabular-nums">
                        {formatDateIN(c.signedAt || c.createdAt)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Add Allergy Modal */}
      <Dialog
        isOpen={isAddAllergyOpen}
        onClose={() => setIsAddAllergyOpen(false)}
        title="Document Patient Allergy"
        description="Records an adverse drug or substance allergy visible on all clinical workspaces."
      >
        <form onSubmit={handleAddAllergy} className="space-y-4">
          <Input
            label="Allergen Name"
            required
            placeholder="e.g. Penicillin, Sulfa, Aspirin"
            value={allergyForm.allergen}
            onChange={(e) => setAllergyForm({ ...allergyForm, allergen: e.target.value })}
          />
          <Select
            label="Severity"
            value={allergyForm.severity}
            onChange={(e) => setAllergyForm({ ...allergyForm, severity: e.target.value })}
            options={[
              { value: 'MILD', label: 'Mild (Rash, localized pruritus)' },
              { value: 'MODERATE', label: 'Moderate (Urticaria, facial swelling)' },
              { value: 'SEVERE', label: 'Severe / Anaphylaxis (Life-threatening)' },
            ]}
          />
          <Input
            label="Observed Reaction"
            placeholder="e.g. Urticaria, Bronchospasm"
            value={allergyForm.reaction}
            onChange={(e) => setAllergyForm({ ...allergyForm, reaction: e.target.value })}
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setIsAddAllergyOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary">
              Save Allergy
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Add Alert Modal */}
      <Dialog
        isOpen={isAddAlertOpen}
        onClose={() => setIsAddAlertOpen(false)}
        title="Add Clinical Alert"
        description="Creates a high-visibility alert banner for clinicians (e.g. Fall Risk, Blood Thinners)."
      >
        <form onSubmit={handleAddAlert} className="space-y-4">
          <Input
            label="Alert Description"
            required
            placeholder="e.g. High Fall Risk, On Warfarin"
            value={alertForm.description}
            onChange={(e) => setAlertForm({ ...alertForm, description: e.target.value })}
          />
          <Select
            label="Severity"
            value={alertForm.severity}
            onChange={(e) => setAlertForm({ ...alertForm, severity: e.target.value })}
            options={[
              { value: 'HIGH', label: 'High Priority (Critical Clinical Alert)' },
              { value: 'MEDIUM', label: 'Medium Priority' },
              { value: 'LOW', label: 'Low Priority (Administrative Alert)' },
            ]}
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setIsAddAlertOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary">
              Save Alert
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Add Document Modal */}
      <Dialog
        isOpen={isAddDocOpen}
        onClose={() => {
          if (!docUploading) {
            setIsAddDocOpen(false);
            setDocFile(null);
            setDocFilePreview(null);
            setDocUploadError(null);
          }
        }}
        title="Upload Patient Document"
        description="Attach medical diagnostic records, identification proofs, or signed consent agreements."
      >
        <form onSubmit={handleAddDoc} className="space-y-4">
          <Input
            label="Document Title"
            required
            placeholder="e.g. Brain MRI Report, National ID Copy"
            value={docForm.title}
            onChange={(e) => setDocForm({ ...docForm, title: e.target.value })}
            disabled={docUploading}
          />
          <Select
            label="Document Type"
            value={docForm.documentType}
            onChange={(e) => setDocForm({ ...docForm, documentType: e.target.value })}
            disabled={docUploading}
            options={[
              { value: 'ID_PROOF', label: 'National ID / Passport / Driver License' },
              { value: 'INSURANCE_CARD', label: 'Insurance Card / Policy Document' },
              { value: 'MEDICAL_RECORD', label: 'External Diagnostic / Clinical Record' },
              { value: 'CONSENT_FORM', label: 'Signed Consent Form' },
            ]}
          />

          {/* Drag & Drop File Zone */}
          <div className="space-y-2">
            <label className="block text-xs font-medium text-text">
              File Attachment <span className="text-critical">*</span>
            </label>
            <div
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (e.dataTransfer.files && e.dataTransfer.files[0]) {
                  handleFileSelect(e.dataTransfer.files[0]);
                }
              }}
              className={`border-2 border-dashed rounded-xl p-5 text-center transition-all ${
                docFile
                  ? 'border-primary/50 bg-primary-bg/10'
                  : 'border-border hover:border-primary/40 bg-surface-subtle'
              }`}
            >
              {!docFile ? (
                <div className="space-y-2 flex flex-col items-center">
                  <div className="w-10 h-10 rounded-full bg-surface border border-border flex items-center justify-center text-text-muted">
                    <UploadCloud className="w-5 h-5 text-primary" />
                  </div>
                  <div>
                    <label
                      htmlFor="patient-doc-file-input"
                      className="cursor-pointer text-sm font-semibold text-primary hover:underline"
                    >
                      Choose a file
                    </label>
                    <span className="text-sm text-text-muted"> or drag & drop here</span>
                  </div>
                  <p className="text-[11px] text-text-muted">
                    Supported formats: PDF, JPG, PNG (Max 10 MB). Scanned for integrity.
                  </p>
                  <input
                    id="patient-doc-file-input"
                    type="file"
                    className="hidden"
                    accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                    onChange={(e) => {
                      if (e.target.files && e.target.files[0]) {
                        handleFileSelect(e.target.files[0]);
                      }
                    }}
                    disabled={docUploading}
                  />
                </div>
              ) : (
                <div className="flex items-center justify-between gap-3 text-left">
                  <div className="flex items-center gap-3 min-w-0">
                    {docFilePreview ? (
                      <img
                        src={docFilePreview}
                        alt="Preview"
                        className="w-12 h-12 object-cover rounded-lg border border-border"
                      />
                    ) : (
                      <div className="w-12 h-12 rounded-lg bg-surface border border-border flex items-center justify-center text-text-muted shrink-0">
                        <FileText className="w-6 h-6 text-critical" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-text truncate">{docFile.name}</p>
                      <p className="text-[11px] text-text-muted">
                        {(docFile.size / 1024).toFixed(1)} KB • {docFile.type || 'Document'}
                      </p>
                    </div>
                  </div>
                  {!docUploading && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => handleFileSelect(null)}
                      className="text-text-muted hover:text-critical h-8 w-8 p-0"
                    >
                      <X className="w-4 h-4" />
                    </Button>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Progress bar */}
          {docUploading && (
            <div className="space-y-1.5 pt-1">
              <div className="flex justify-between text-xs text-text-muted">
                <span>Uploading & verifying file...</span>
                <span>{docUploadProgress}%</span>
              </div>
              <div className="w-full bg-border rounded-full h-1.5 overflow-hidden">
                <div
                  className="bg-primary h-1.5 rounded-full transition-all duration-300"
                  style={{ width: `${docUploadProgress}%` }}
                />
              </div>
            </div>
          )}

          {/* Error Banner */}
          {docUploadError && (
            <div className="p-3 bg-critical-bg border border-critical-border rounded-lg text-xs text-critical-text flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-critical shrink-0 mt-0.5" />
              <span>{docUploadError}</span>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              disabled={docUploading}
              onClick={() => {
                setIsAddDocOpen(false);
                setDocFile(null);
                setDocFilePreview(null);
                setDocUploadError(null);
              }}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={!docFile || docUploading || !docForm.title.trim()}
              isLoading={docUploading}
            >
              Upload & Attach
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Remove Document Confirmation Modal */}
      <Dialog
        isOpen={Boolean(docDeleteTarget)}
        onClose={() => !docDeleting && setDocDeleteTarget(null)}
        title="Remove Patient Document"
        description="Soft-deletes this document record and creates a permanent entry in the compliance audit log."
      >
        <div className="space-y-4">
          <div className="p-3 bg-critical-bg border border-critical-border rounded-lg text-xs text-critical-text">
            <p className="font-semibold">Confirm Document Soft-Deletion:</p>
            <p className="mt-1">
              Are you sure you want to remove &quot;{docDeleteTarget?.title}&quot;? The file will be archived and hidden from clinical views.
            </p>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              disabled={docDeleting}
              onClick={() => setDocDeleteTarget(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              isLoading={docDeleting}
              onClick={handleConfirmRemoveDoc}
            >
              Remove Document
            </Button>
          </div>
        </div>
      </Dialog>

      {/* Patient Merge Modal */}
      <Dialog
        isOpen={isMergeOpen}
        onClose={() => !isMerging && setIsMergeOpen(false)}
        title="Merge Duplicate Patient Record"
        description="Permanently moves all clinical encounters, appointments, prescriptions, admissions, allergies, alerts, and documents into a primary patient record."
        maxWidth="2xl"
      >
        {mergeResult ? (
          <div className="space-y-4">
            <div className="p-4 bg-stable-bg border border-stable-border rounded-xl text-xs text-stable-text flex items-start gap-3">
              <CheckCircle2 className="w-5 h-5 text-stable shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold text-sm">Merge Completed Successfully</p>
                <p className="mt-1">{mergeResult.message}</p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setIsMergeOpen(false);
                  loadPatientData();
                }}
              >
                Stay Here
              </Button>
              <Button
                type="button"
                variant="primary"
                onClick={() => {
                  setIsMergeOpen(false);
                  router.push(`/patients/${mergeResult.targetId}`);
                }}
              >
                Open Primary Record <ArrowRight className="w-4 h-4 ml-1" />
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleMerge} className="space-y-4">
            {mergeError && (
              <div className="p-3 bg-critical-bg border border-critical-border rounded-lg text-xs text-critical-text flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-critical shrink-0 mt-0.5" />
                <span>{mergeError}</span>
              </div>
            )}

            <div className="p-3 bg-warning-bg border border-warning-border rounded-lg text-xs text-warning-text">
              <p className="font-semibold">Irreversible Clinical Merge Action:</p>
              <p className="mt-1">
                Source record <span className="font-mono font-semibold">{patient.mrn}</span> will be archived and marked as merged. All clinical history will be transferred to the selected target record.
              </p>
            </div>

            <div>
              <label htmlFor="merge-target-search" className="block text-xs font-medium text-text mb-1">
                Search Target Primary Patient (by MRN, Name, or Mobile) *
              </label>
              <div className="relative">
                <Search className="w-4 h-4 text-text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="merge-target-search"
                  type="text"
                  value={mergeSearchQuery}
                  onChange={(e) => handleSearchMergeTarget(e.target.value)}
                  placeholder="Type at least 2 characters (e.g. MRN, name, or 10-digit mobile)..."
                  disabled={isMerging}
                  className="w-full rounded-lg border border-border bg-surface pl-9 pr-3 py-2 text-sm text-text"
                />
              </div>
              {mergeSearching && (
                <p className="text-[11px] text-text-muted mt-1">Searching active patients...</p>
              )}
              {mergeCandidates.length > 0 && (
                <div className="mt-2 max-h-40 overflow-y-auto border border-border rounded-lg divide-y divide-border bg-surface">
                  {mergeCandidates.map((cand: any) => (
                    <button
                      key={cand.id}
                      type="button"
                      onClick={() => {
                        setMergeTargetPatient(cand);
                        setMergeForm((prev) => ({ ...prev, targetPatientMrn: cand.mrn }));
                        setMergeConfirmed(false);
                        setMergeError(null);
                      }}
                      className={`w-full text-left px-3 py-2 text-xs hover:bg-surface-subtle transition-colors flex items-center justify-between ${
                        mergeTargetPatient?.id === cand.id ? 'bg-info-bg/40 font-semibold' : ''
                      }`}
                    >
                      <div>
                        <span className="text-text">{cand.firstName} {cand.lastName}</span>
                        <span className="ml-2 font-mono text-info-text">{cand.mrn}</span>
                      </div>
                      <span className="text-text-muted">{maskPhoneIN(cand.mobile)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Side-by-Side Source vs Target Comparison */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="p-3 rounded-lg border border-critical-border bg-critical-bg/30 text-xs space-y-1">
                <p className="font-semibold text-critical-text uppercase text-[10px]">
                  Source Record (Will Be Archived)
                </p>
                <p className="font-bold text-text">{patient.firstName} {patient.lastName}</p>
                <p className="font-mono text-text-muted">{patient.mrn}</p>
                <p className="text-text-muted">
                  {patient.gender} &bull; {maskPhoneIN(patient.mobile)}
                </p>
                <p className="text-text-muted">
                  DOB: {formatDateIN(patient.dateOfBirth, '-')}
                </p>
              </div>
              <div className="p-3 rounded-lg border border-stable-border bg-stable-bg/30 text-xs space-y-1">
                <p className="font-semibold text-stable-text uppercase text-[10px]">
                  Target Primary Record (Remains Active)
                </p>
                {mergeTargetPatient ? (
                  <>
                    <p className="font-bold text-text">{mergeTargetPatient.firstName} {mergeTargetPatient.lastName}</p>
                    <p className="font-mono text-info-text">{mergeTargetPatient.mrn}</p>
                    <p className="text-text-muted">
                      {mergeTargetPatient.gender} &bull; {maskPhoneIN(mergeTargetPatient.mobile)}
                    </p>
                    <p className="text-text-muted">
                      DOB: {formatDateIN(mergeTargetPatient.dateOfBirth, '-')}
                    </p>
                  </>
                ) : (
                  <p className="text-text-muted italic py-3">Select a target patient from the search above.</p>
                )}
              </div>
            </div>

            <Textarea
              label="Merge Justification / Audit Reason *"
              required
              disabled={isMerging}
              value={mergeForm.reason}
              onChange={(e) => setMergeForm({ ...mergeForm, reason: e.target.value })}
            />

            <label className="flex items-start gap-2 text-xs text-text">
              <input
                type="checkbox"
                checked={mergeConfirmed}
                disabled={isMerging || !mergeTargetPatient}
                onChange={(e) => setMergeConfirmed(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                I confirm this irreversible merge of <span className="font-mono font-semibold">{patient.mrn}</span> into{' '}
                <span className="font-mono font-semibold">{mergeTargetPatient?.mrn || '...'}</span>.
              </span>
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" disabled={isMerging} onClick={() => setIsMergeOpen(false)}>
                Cancel
              </Button>
              <Button
                type="submit"
                variant="destructive"
                isLoading={isMerging}
                disabled={isMerging || !mergeTargetPatient || !mergeConfirmed || !mergeForm.reason.trim()}
              >
                Confirm Record Merge
              </Button>
            </div>
          </form>
        )}
      </Dialog>

      {/* Edit Patient Modal */}
      <Dialog
        isOpen={isEditOpen}
        onClose={() => !isSavingEdit && setIsEditOpen(false)}
        title="Edit Patient Details"
        description="Update patient demographics, contact details, address, and identifiers."
        maxWidth="2xl"
      >
        <div className="space-y-4">
          {editError && (
            <div className="p-3 rounded-lg border border-critical-border bg-critical-bg text-critical-text text-xs">
              {editError}
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <Input
                label="First Name *"
                value={editForm.firstName}
                onChange={(e) => {
                  const val = e.target.value.slice(0, 80);
                  setEditForm({ ...editForm, firstName: val });
                  setEditFieldErrors((prev) => ({ ...prev, firstName: validatePersonName(val, 'First name') }));
                }}
              />
              {editFieldErrors.firstName && <p className="text-xs text-critical mt-1">{editFieldErrors.firstName}</p>}
            </div>
            <div>
              <Input
                label="Last Name *"
                value={editForm.lastName}
                onChange={(e) => {
                  const val = e.target.value.slice(0, 80);
                  setEditForm({ ...editForm, lastName: val });
                  setEditFieldErrors((prev) => ({ ...prev, lastName: validatePersonName(val, 'Last name') }));
                }}
              />
              {editFieldErrors.lastName && <p className="text-xs text-critical mt-1">{editFieldErrors.lastName}</p>}
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
            <div>
              <DateInput
                label="Date of Birth *"
                max={new Date().toISOString().slice(0, 10)}
                value={editForm.dateOfBirth}
                onChange={(e) => setEditForm({ ...editForm, dateOfBirth: e.target.value })}
              />
              {editFieldErrors.dateOfBirth && <p className="text-xs text-critical mt-1">{editFieldErrors.dateOfBirth}</p>}
            </div>
            <Select
              label="Gender *"
              options={[
                { value: 'MALE', label: 'Male' },
                { value: 'FEMALE', label: 'Female' },
                { value: 'OTHER', label: 'Other' },
                { value: 'UNKNOWN', label: 'Unknown' },
              ]}
              value={editForm.gender}
              onChange={(e) => setEditForm({ ...editForm, gender: e.target.value })}
            />
            <Select
              label="Blood Group"
              options={[
                { value: '', label: 'Not set' },
                ...BLOOD_GROUPS.map((bg) => ({ value: bg, label: bg })),
              ]}
              value={editForm.bloodGroup}
              onChange={(e) => setEditForm({ ...editForm, bloodGroup: e.target.value })}
            />
            <Select
              label="Record Status"
              options={[
                { value: 'ACTIVE', label: 'Active' },
                { value: 'INACTIVE', label: 'Inactive' },
              ]}
              value={editForm.status}
              onChange={(e) => setEditForm({ ...editForm, status: e.target.value })}
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <Input
                label="Mobile Phone *"
                inputMode="numeric"
                maxLength={10}
                value={editForm.mobile}
                onChange={(e) => setEditForm({ ...editForm, mobile: restrictDigits(e.target.value, 10) })}
              />
              {editFieldErrors.mobile && <p className="text-xs text-critical mt-1">{editFieldErrors.mobile}</p>}
            </div>
            <div>
              <Input
                label="Alternate Phone"
                inputMode="numeric"
                maxLength={10}
                value={editForm.alternatePhone}
                onChange={(e) => setEditForm({ ...editForm, alternatePhone: restrictDigits(e.target.value, 10) })}
              />
              {editFieldErrors.alternatePhone && <p className="text-xs text-critical mt-1">{editFieldErrors.alternatePhone}</p>}
            </div>
            <div>
              <Input
                label="Email Address"
                type="email"
                value={editForm.email}
                onChange={(e) => setEditForm({ ...editForm, email: e.target.value })}
              />
              {editFieldErrors.email && <p className="text-xs text-critical mt-1">{editFieldErrors.email}</p>}
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
            <div className="sm:col-span-2">
              <Input
                label="Street Address *"
                value={editForm.address}
                onChange={(e) => setEditForm({ ...editForm, address: e.target.value })}
              />
              {editFieldErrors.address && <p className="text-xs text-critical mt-1">{editFieldErrors.address}</p>}
            </div>
            <div>
              <Input
                label="City *"
                value={editForm.city}
                onChange={(e) => setEditForm({ ...editForm, city: e.target.value })}
              />
              {editFieldErrors.city && <p className="text-xs text-critical mt-1">{editFieldErrors.city}</p>}
            </div>
            <div>
              <Input
                label="PIN Code *"
                inputMode="numeric"
                maxLength={6}
                value={editForm.postalCode}
                onChange={(e) => setEditForm({ ...editForm, postalCode: restrictDigits(e.target.value, 6) })}
              />
              {editFieldErrors.postalCode && <p className="text-xs text-critical mt-1">{editFieldErrors.postalCode}</p>}
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
            <div>
              <Input
                label="ABHA Number"
                inputMode="numeric"
                maxLength={14}
                value={editForm.abhaNumber}
                onChange={(e) => setEditForm({ ...editForm, abhaNumber: restrictDigits(e.target.value, 14) })}
              />
              {editFieldErrors.abhaNumber && <p className="text-xs text-critical mt-1">{editFieldErrors.abhaNumber}</p>}
            </div>
            <div>
              <Input
                label="ABHA Address"
                value={editForm.abhaAddress}
                onChange={(e) => setEditForm({ ...editForm, abhaAddress: e.target.value })}
              />
            </div>
            <div>
              <Input
                label="Insurance Provider"
                value={editForm.insuranceProvider}
                onChange={(e) => setEditForm({ ...editForm, insuranceProvider: e.target.value })}
              />
            </div>
            <div>
              <Input
                label="Policy Number"
                value={editForm.insurancePolicyNumber}
                onChange={(e) => setEditForm({ ...editForm, insurancePolicyNumber: e.target.value })}
              />
              {editFieldErrors.insurancePolicyNumber && (
                <p className="text-xs text-critical mt-1">{editFieldErrors.insurancePolicyNumber}</p>
              )}
            </div>
          </div>

          {/* Emergency Contacts Child Records */}
          <div className="pt-3 border-t border-border space-y-2">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-semibold text-text uppercase tracking-wider">
                Emergency Contacts
              </h4>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  setEditEmergencyContacts((prev) => [
                    ...prev,
                    { name: '', relationship: 'SPOUSE', phone: '' },
                  ])
                }
              >
                <Plus className="w-3.5 h-3.5 mr-1" /> Add Contact
              </Button>
            </div>
            {editEmergencyContacts.length === 0 ? (
              <p className="text-xs text-text-muted">No emergency contacts.</p>
            ) : (
              <div className="space-y-2">
                {editEmergencyContacts.map((ec, idx) => (
                  <div key={ec.id || `new-ec-${idx}`} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end bg-surface-subtle p-2.5 rounded-lg border border-border">
                    <div className="sm:col-span-4">
                      <Input
                        label="Name *"
                        value={ec.name}
                        onChange={(e) => {
                          const val = restrictPersonName(e.target.value);
                          setEditEmergencyContacts((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, name: val } : item))
                          );
                        }}
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <Input
                        label="Relation *"
                        value={ec.relationship}
                        onChange={(e) => {
                          const val = e.target.value;
                          setEditEmergencyContacts((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, relationship: val } : item))
                          );
                        }}
                      />
                    </div>
                    <div className="sm:col-span-4">
                      <Input
                        label="Mobile *"
                        inputMode="numeric"
                        maxLength={10}
                        value={ec.phone}
                        onChange={(e) => {
                          const val = restrictDigits(e.target.value, 10);
                          setEditEmergencyContacts((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, phone: val } : item))
                          );
                        }}
                      />
                    </div>
                    <div className="sm:col-span-1 flex justify-end">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label="Remove emergency contact"
                        onClick={() => {
                          if (ec.id) {
                            setRemoveEmergencyContactIds((prev) => [...prev, ec.id!]);
                          }
                          setEditEmergencyContacts((prev) => prev.filter((_, i) => i !== idx));
                        }}
                        className="text-critical hover:bg-critical/10 h-9 w-9 p-0"
                      >
                        <Trash2 className="w-4 h-4" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Additional Identifiers Child Records */}
          <div className="pt-3 border-t border-border space-y-2">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-semibold text-text uppercase tracking-wider">
                Additional Identifiers
              </h4>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  setEditIdentifiers((prev) => [
                    ...prev,
                    { type: 'PASSPORT', value: '', issuedBy: '' },
                  ])
                }
              >
                <Plus className="w-3.5 h-3.5 mr-1" /> Add Identifier
              </Button>
            </div>
            {editIdentifiers.length === 0 ? (
              <p className="text-xs text-text-muted">No additional identifiers.</p>
            ) : (
              <div className="space-y-2">
                {editIdentifiers.map((ident, idx) => (
                  <div key={ident.id || `new-id-${idx}`} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end bg-surface-subtle p-2.5 rounded-lg border border-border">
                    <div className="sm:col-span-3">
                      <Input
                        label="Type *"
                        placeholder="e.g. PASSPORT"
                        value={ident.type}
                        onChange={(e) => {
                          const val = e.target.value;
                          setEditIdentifiers((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, type: val } : item))
                          );
                        }}
                      />
                    </div>
                    <div className="sm:col-span-5">
                      <Input
                        label="Value *"
                        value={ident.value}
                        onChange={(e) => {
                          const val = e.target.value;
                          setEditIdentifiers((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, value: val } : item))
                          );
                        }}
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <Input
                        label="Issued By"
                        value={ident.issuedBy}
                        onChange={(e) => {
                          const val = e.target.value;
                          setEditIdentifiers((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, issuedBy: val } : item))
                          );
                        }}
                      />
                    </div>
                    <div className="sm:col-span-1 flex justify-end">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label="Remove identifier"
                        onClick={() => {
                          if (ident.id) {
                            setRemoveIdentifierIds((prev) => [...prev, ident.id!]);
                          }
                          setEditIdentifiers((prev) => prev.filter((_, i) => i !== idx));
                        }}
                        className="text-critical hover:bg-critical/10 h-9 w-9 p-0"
                      >
                        <Trash2 className="w-4 h-4" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="flex justify-end gap-2 pt-4">
            <Button variant="outline" disabled={isSavingEdit} onClick={() => setIsEditOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={handleSaveEditPatient}
              isLoading={isSavingEdit}
              disabled={isSavingEdit}
            >
              Save Changes
            </Button>
          </div>
        </div>
      </Dialog>

      {/* NKDA Confirmation Modal */}
      <Dialog
        isOpen={isNkdaConfirmOpen}
        onClose={() => !isConfirmingNkda && setIsNkdaConfirmOpen(false)}
        title="Confirm No Known Drug Allergies (NKDA)"
        description="Updates the patient allergy screening status to NKDA_CONFIRMED and logs a clinical alert."
      >
        <div className="space-y-4">
          <div className="p-3 bg-info-bg border border-info-border rounded-lg text-xs text-info-text flex items-start gap-2.5">
            <ShieldCheck className="w-5 h-5 text-info shrink-0 mt-0.5" />
            <span>
              Confirm that <span className="font-semibold">{patient.firstName} {patient.lastName}</span> ({patient.mrn}) has no known drug allergies.
            </span>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" disabled={isConfirmingNkda} onClick={() => setIsNkdaConfirmOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" isLoading={isConfirmingNkda} onClick={handleConfirmNkda}>
              Confirm NKDA
            </Button>
          </div>
        </div>
      </Dialog>

      {/* Select Doctor Modal */}
      <Dialog
        isOpen={isDoctorSelectOpen}
        onClose={() => setIsDoctorSelectOpen(false)}
        title="Start OPD Consultation"
        description="Select the attending physician for this encounter."
      >
        <div className="space-y-4">
          <Select
            label="Attending Doctor"
            options={activeDoctors.map((d: any) => ({
              value: d.id,
              label: `${d.name}${d.specialization ? ` (${d.specialization})` : ''}`,
            }))}
            value={selectedDoctorId}
            onChange={(e) => setSelectedDoctorId(e.target.value)}
          />
          <div className="flex justify-end gap-2 pt-4">
            <Button variant="outline" onClick={() => setIsDoctorSelectOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={handleStartConsultation}
              isLoading={isStartingEncounter}
              disabled={!selectedDoctorId}
            >
              Start Encounter
            </Button>
          </div>
        </div>
      </Dialog>

      {patient?.id && (
        <div className="mt-6">
          <VitalsWorkflowPanel mode="DOCTOR" patientId={patient.id} />
        </div>
      )}

      {toasts.length > 0 && (
        <ToastContainer
          toasts={toasts}
          onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
        />
      )}
    </div>
  );
}
