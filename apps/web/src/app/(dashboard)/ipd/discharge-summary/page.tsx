'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  FileText,
  Search,
  Plus,
  Edit3,
  Eye,
  Printer,
  Download,
  CheckCircle2,
  Send,
  Trash2,
  RefreshCw,
} from 'lucide-react';
import { dischargeSummaryApi } from '@/lib/api';
import { formatDateIN, formatDateTimeIN } from '@/lib/dateFormat';
import { findAllergyConflicts } from '@enterprise-hms/types';
import { useHospitalProfile } from '@/lib/hospitalProfile';
import { usePermissions } from '@/lib/permissions';
import { Badge, Button, DateInput, Dialog, EmptyState, ErrorState, Input, Select, Textarea, ToastContainer } from '@enterprise-hms/ui';
import type { ToastMessage, ToastVariant } from '@enterprise-hms/ui';

const CATEGORIES = [
  { key: 'all', label: 'All Discharges' },
  { key: 'not_started', label: 'Not Started' },
  { key: 'ready', label: 'Ready for Discharge' },
  { key: 'draft', label: 'Draft' },
  { key: 'pending_approval', label: 'Pending Approval' },
  { key: 'completed', label: 'Completed' },
] as const;

const DISCHARGE_TYPES = [
  { value: 'NORMAL', label: 'Normal Discharge' },
  { value: 'DISCHARGE_ON_REQUEST', label: 'Discharge on Request' },
  { value: 'LAMA', label: 'LAMA / DAMA' },
  { value: 'REFERRED', label: 'Referred / Transferred' },
  { value: 'ABSCONDED', label: 'Absconded' },
  { value: 'DEATH', label: 'Death' },
];

function calcAge(dob?: string) {
  if (!dob) return '—';
  const diff = Date.now() - new Date(dob).getTime();
  return `${Math.max(0, Math.floor(diff / (365.25 * 24 * 60 * 60 * 1000)))}y`;
}

function statusBadge(status: string) {
  switch (status) {
    case 'COMPLETED':
    case 'AMENDED':
      return <Badge variant="stable" size="sm">{status}</Badge>;
    case 'PENDING_APPROVAL':
      return <Badge variant="warning" size="sm">PENDING APPROVAL</Badge>;
    case 'DRAFT':
      return <Badge variant="info" size="sm">DRAFT</Badge>;
    case 'READY':
      return <Badge variant="warning" size="sm">READY</Badge>;
    default:
      return <Badge variant="neutral" size="sm">NOT STARTED</Badge>;
  }
}

function toIstDateTimeLocal(d: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || '00';
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
}

function istLocalToUtcIso(value?: string): string | undefined {
  if (!value) return undefined;
  if (/Z$|[+-]\d{2}:\d{2}$/.test(value)) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
  }
  const normalized = value.length === 16 ? `${value}:00+05:30` : `${value}+05:30`;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

export default function DischargeSummaryPage() {
  const hospitalProfile = useHospitalProfile();
  const [category, setCategory] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [counts, setCounts] = useState({ all: 0, not_started: 0, ready: 0, draft: 0, pending_approval: 0, completed: 0 });
  const [items, setItems] = useState<any[]>([]);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [finalizingId, setFinalizingId] = useState<string | null>(null);
  const fetchSeqRef = useRef(0);

  const pushToast = useCallback((variant: ToastVariant, title: string, description?: string) => {
    const id = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}`;
    setToasts((prev) => [...prev, { id, variant, title, description }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  // Editor modal state
  const [editorOpen, setEditorOpen] = useState(false);
  const [prefillData, setPrefillData] = useState<any | null>(null);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState<any>({});
  const [formErrors, setFormErrors] = useState<{
    dischargeDate?: string;
    finalDiagnosis?: string;
    hospitalCourse?: string;
    dischargeCondition?: string;
  }>({});
  const [medications, setMedications] = useState<any[]>([]);
  const [dischargeAllergyOverride, setDischargeAllergyOverride] = useState(false);
  const [dischargeAllergyRationale, setDischargeAllergyRationale] = useState('');

  // Preview / Print modal
  const [previewRow, setPreviewRow] = useState<any | null>(null);

  // Confirm / Amend dialog
  const [amendTarget, setAmendTarget] = useState<any | null>(null);
  const [amendReason, setAmendReason] = useState('');

  const fetchList = useCallback(async () => {
    const seq = ++fetchSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res: any = await dischargeSummaryApi.list({
        category,
        search: search.trim() || undefined,
        fromDate: fromDate || undefined,
        toDate: toDate || undefined,
      });
      if (seq !== fetchSeqRef.current) return;
      setCounts(res.data?.counts || { all: 0, not_started: 0, ready: 0, draft: 0, pending_approval: 0, completed: 0 });
      setItems(res.data?.items || []);
    } catch (err: any) {
      if (seq !== fetchSeqRef.current) return;
      setError(err?.message || 'Failed to load discharge summaries');
    } finally {
      if (seq === fetchSeqRef.current) {
        setLoading(false);
      }
    }
  }, [category, search, fromDate, toDate]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchList();
    }, search.trim() ? 250 : 0);
    return () => clearTimeout(timer);
  }, [fetchList, search]);

  const openEditor = async (admissionId: string) => {
    setError(null);
    setNotice(null);
    const activeAllergies = (prefillData?.allergies || []).filter((a: any) => !a.status || a.status === 'ACTIVE');
    const dsConflicts = findAllergyConflicts(medications, activeAllergies);
    if (dsConflicts.length > 0 && (!dischargeAllergyOverride || dischargeAllergyRationale.trim().length < 5)) {
      setError(
        `${dsConflicts[0].warning} Confirm allergy override and enter rationale (min 5 chars) before saving.`
      );
      return;
    }
    setFormErrors({});
    try {
      const res: any = await dischargeSummaryApi.prefill(admissionId);
      const data = res.data;
      setPrefillData(data);
      const existing = data.existingSummary;
      const adm = data.admission;
      const roundNotes = (data.doctorRounds || []).map((r: any) => `${r.roundTime ? formatDateIN(r.roundTime, '') : ''}: ${r.notes || r.assessment || ''}`).filter(Boolean).join('\n');
      const procNotes = (data.procedures || []).map((p: any) => p.procedureName || p.name).filter(Boolean).join(', ');
      const labNotes = (data.labSamples || []).map((l: any) => `${l.orderItem?.testName || l.sampleId}: Verified`).join('; ');
      const radNotes = (data.radStudies || []).map((r: any) => `${r.orderItem?.testName || r.studyNumber}: ${r.report?.impression || 'Verified'}`).join('; ');
      const allergyText = (data.allergies || []).map((a: any) => `${a.allergen} (${a.severity || 'Recorded'})`).join(', ');

      setForm({
        id: existing?.id || null,
        admissionId: adm.id,
        status: existing?.status || 'DRAFT',
        isLocked: Boolean(existing?.isLocked),
        dischargeType: existing?.dischargeType || 'NORMAL',
        dischargeDate: existing?.dischargeDate ? toIstDateTimeLocal(new Date(existing.dischargeDate)) : toIstDateTimeLocal(),
        chiefComplaints: existing?.chiefComplaints || adm.reason || '',
        historyOfPresentIllness: existing?.historyOfPresentIllness || '',
        pastMedicalHistory: existing?.pastMedicalHistory || '',
        pastSurgicalHistory: existing?.pastSurgicalHistory || '',
        knownAllergies: existing?.knownAllergies || allergyText || 'No known allergies',
        clinicalExamFindings: existing?.clinicalExamFindings || '',
        provisionalDiagnosis: existing?.provisionalDiagnosis || '',
        finalDiagnosis: existing?.finalDiagnosis || '',
        primaryDiagnosis: existing?.primaryDiagnosis || '',
        secondaryDiagnosis: existing?.secondaryDiagnosis || '',
        comorbidities: existing?.comorbidities || '',
        reasonForAdmission: existing?.reasonForAdmission || adm.reason || '',
        treatmentProvided: existing?.treatmentProvided || '',
        proceduresPerformed: existing?.proceduresPerformed || procNotes || '',
        doctorProgressNotes: existing?.doctorProgressNotes || roundNotes || '',
        hospitalCourse: existing?.hospitalCourse || '',
        responseToTreatment: existing?.responseToTreatment || '',
        complications: existing?.complications || '',
        investigationResults: existing?.investigationResults || [labNotes, radNotes].filter(Boolean).join('\n') || '',
        dischargeCondition: existing?.dischargeCondition || 'STABLE',
        vitalSigns: existing?.vitalSigns || '',
        clinicalStatus: existing?.clinicalStatus || '',
        mobilityStatus: existing?.mobilityStatus || '',
        woundStatus: existing?.woundStatus || '',
        typeSpecificNotes: existing?.typeSpecificNotes || '',
        acknowledgementBy: existing?.acknowledgementBy || '',
        referredHospital: existing?.referredHospital || '',
        referralReason: existing?.referralReason || '',
        causeOfDeath: existing?.causeOfDeath || '',
        policeIntimated: Boolean(existing?.policeIntimated),
        preparedByName: existing?.preparedByName || '',
        doctorRegNumber: existing?.doctorRegNumber || '',
        doctorSignature: existing?.doctorSignature || `Dr. ${adm.attendingDoctor?.user?.firstName || ''} ${adm.attendingDoctor?.user?.lastName || ''}`.trim(),
        dietInstructions: existing?.instructions?.dietInstructions || '',
        activityRestrictions: existing?.instructions?.activityRestrictions || '',
        woundCareInstructions: existing?.instructions?.woundCareInstructions || '',
        medicationInstructions: existing?.instructions?.medicationInstructions || '',
        precautions: existing?.instructions?.precautions || '',
        emergencyInstructions: existing?.instructions?.emergencyInstructions || '',
        followUpDate: existing?.followUp?.followUpDate ? new Date(existing.followUp.followUpDate).toISOString().slice(0, 10) : '',
        followUpDoctor: existing?.followUp?.doctorName || `Dr. ${adm.attendingDoctor?.user?.firstName || ''} ${adm.attendingDoctor?.user?.lastName || ''}`.trim(),
        followUpDepartment: existing?.followUp?.departmentName || adm.department?.name || '',
        additionalInvestigations: existing?.followUp?.additionalInvestigations || '',
        followUpInstructions: existing?.followUp?.instructions || '',
      });

      if (existing?.medicationItems?.length > 0) {
        setMedications(existing.medicationItems);
      } else if (data.medicationOrders?.length > 0) {
        setMedications(
          data.medicationOrders.map((m: any) => ({
            medicineName: m.medicationName || m.drugName || '',
            dosage: m.dosage || '1 tab',
            frequency: m.frequency || 'OD',
            route: m.route || 'Oral',
            duration: m.duration || '5 days',
            instructions: m.instructions || '',
          }))
        );
      } else {
        setMedications([]);
      }

      setEditorOpen(true);
    } catch (err: any) {
      setError(err?.message || 'Failed to load admission details');
    }
  };

  const { can } = usePermissions();
  const canSaveDraft = can('ipd.admissions.edit') || can('ipd.rounds.create') || can('ipd.nursing.create');
  const canApproveOrFinalize = can('ipd.admissions.edit') || can('ipd.rounds.create');

  const handleSaveDraft = async () => {
    if (!canSaveDraft) {
      setError('You do not have permission to edit discharge summaries.');
      return;
    }
    setError(null);
    const errs: {
      dischargeDate?: string;
      finalDiagnosis?: string;
      hospitalCourse?: string;
      dischargeCondition?: string;
    } = {};
    const utcDischargeIso = istLocalToUtcIso(form.dischargeDate);
    if (!utcDischargeIso) {
      errs.dischargeDate = 'Valid discharge date and time is required';
    } else if (
      prefillData?.admission?.admissionDate &&
      new Date(utcDischargeIso).getTime() < new Date(prefillData.admission.admissionDate).getTime()
    ) {
      errs.dischargeDate = 'Discharge date and time cannot be earlier than admission date and time';
    }
    if (!(form.finalDiagnosis || form.primaryDiagnosis || '').trim()) {
      errs.finalDiagnosis = 'Final diagnosis is required';
    }
    if (!(form.hospitalCourse || '').trim()) {
      errs.hospitalCourse = 'Hospital course is required';
    }
    if (!(form.dischargeCondition || '').trim()) {
      errs.dischargeCondition = 'General condition at discharge is required';
    }
    if (Object.keys(errs).length > 0) {
      setFormErrors(errs);
      return;
    }
    const activeAllergies = (prefillData?.allergies || []).filter((a: any) => !a.status || a.status === 'ACTIVE');
    const dsConflicts = findAllergyConflicts(medications, activeAllergies);
    if (dsConflicts.length > 0 && (!dischargeAllergyOverride || dischargeAllergyRationale.trim().length < 5)) {
      setError(
        `${dsConflicts[0].warning} Confirm allergy override and enter rationale (min 5 chars) before saving.`
      );
      return;
    }
    setFormErrors({});
    setSaving(true);
    try {
      const payload = {
        ...form,
        dischargeDate: utcDischargeIso,
        medications,
        instructions: {
          dietInstructions: form.dietInstructions,
          activityRestrictions: form.activityRestrictions,
          woundCareInstructions: form.woundCareInstructions,
          medicationInstructions: form.medicationInstructions,
          precautions: form.precautions,
          emergencyInstructions: form.emergencyInstructions,
        },
        followUp: {
          followUpDate: form.followUpDate || undefined,
          doctorName: form.followUpDoctor,
          departmentName: form.followUpDepartment,
          additionalInvestigations: form.additionalInvestigations,
          instructions: form.followUpInstructions,
        },
      };
      const res: any = await dischargeSummaryApi.saveDraft(payload);
      setForm((prev: any) => ({ ...prev, id: res.data?.id, status: res.data?.status || 'DRAFT' }));
      setItems((prev) =>
        prev.map((item) =>
          item.admissionId === form.admissionId
            ? {
                ...item,
                summaryStatus: res.data?.status || 'DRAFT',
                summary: res.data || { id: res.data?.id, status: 'DRAFT' },
              }
            : item
        )
      );
      setNotice('Discharge summary saved as draft.');
      pushToast('success', 'Draft saved', 'Discharge summary saved as draft.');
      await fetchList();
    } catch (err: any) {
      const msg = err?.message || 'Failed to save draft';
      setError(msg);
      pushToast('error', 'Save failed', msg);
    } finally {
      setSaving(false);
    }
  };

  const handleSubmitForApproval = async (id: string) => {
    setError(null);
    try {
      await dischargeSummaryApi.submit(id);
      setItems((prev) =>
        prev.map((item) =>
          item.summary?.id === id
            ? { ...item, summaryStatus: 'PENDING_APPROVAL', summary: { ...item.summary, status: 'PENDING_APPROVAL' } }
            : item
        )
      );
      setNotice('Submitted for doctor approval.');
      pushToast('success', 'Submitted for approval', 'Discharge summary submitted for doctor review.');
      setEditorOpen(false);
      void fetchList();
    } catch (err: any) {
      const msg = err?.message || 'Failed to submit for approval';
      setError(msg);
      pushToast('error', 'Submit failed', msg);
    }
  };

  const handleApprove = async (id: string) => {
    setError(null);
    try {
      await dischargeSummaryApi.approve(id, {
        doctorRegNumber: form.doctorRegNumber,
        doctorSignature: form.doctorSignature,
      });
      setItems((prev) =>
        prev.map((item) =>
          item.summary?.id === id
            ? { ...item, summaryStatus: 'COMPLETED', summary: { ...item.summary, status: 'COMPLETED', isLocked: true } }
            : item
        )
      );
      setNotice('Discharge summary approved & finalized.');
      pushToast('success', 'Summary approved', 'Discharge summary approved & locked.');
      setEditorOpen(false);
      void fetchList();
    } catch (err: any) {
      const msg = err?.message || 'Failed to approve summary';
      setError(msg);
      pushToast('error', 'Approval failed', msg);
    }
  };

  const handleFinalizeDischarge = async (id: string) => {
    if (finalizingId) return;
    setError(null);
    setFinalizingId(id);
    try {
      const res: any = await dischargeSummaryApi.finalizeDischarge(id);
      setItems((prev) =>
        prev.map((item) => (item.summary?.id === id ? { ...item, admissionStatus: 'DISCHARGED' } : item))
      );
      const msg = res?.alreadyDischarged ? 'Patient is already discharged.' : 'Patient discharged and bed released.';
      setNotice(msg);
      pushToast('success', 'Discharge finalized', msg);
      setEditorOpen(false);
      setPreviewRow(null);
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('hms:refresh-badges'));
      void fetchList();
    } catch (err: any) {
      const msg = err?.message || 'Failed to finalize patient discharge';
      setError(msg);
      pushToast('error', 'Finalize failed', msg);
    } finally {
      setFinalizingId(null);
    }
  };

  const handleAmend = async () => {
    if (!amendTarget || amendReason.trim().length < 5) return;
    try {
      await dischargeSummaryApi.amend(amendTarget.id, { amendmentReason: amendReason.trim() });
      setAmendTarget(null);
      setAmendReason('');
      setNotice('Amendment recorded.');
      await fetchList();
    } catch (err: any) {
      setError(err?.message || 'Failed to record amendment');
    }
  };

  const handleDownloadPdf = async (id: string, admissionNumber: string) => {
    const token =
      (typeof window !== 'undefined' &&
        (localStorage.getItem('hms_access_token') || sessionStorage.getItem('hms_access_token'))) ||
      '';
    const res = await fetch(dischargeSummaryApi.downloadPdfUrl(id), {
      credentials: 'include',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) {
      setError('Failed to download PDF');
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Discharge-Summary-${admissionNumber}.pdf`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const adm = prefillData?.admission;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
        <div>
          <div className="flex items-center gap-2">
            <FileText className="w-6 h-6 text-brand" />
            <h1 className="text-2xl font-bold text-text tracking-tight">Discharge Summary</h1>
          </div>
          <p className="text-text-muted text-sm mt-1">
            Clinical discharge summaries, medication reconciliation, approvals, and A4 printable reports.
          </p>
        </div>
        <Button variant="secondary" onClick={fetchList} disabled={loading}>
          <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-critical-bg border border-critical-border text-critical-text text-xs font-medium">
          {error}
        </div>
      )}
      {notice && (
        <div className="p-3 rounded-lg bg-stable-bg border border-stable-border text-stable-text text-xs font-medium">
          {notice}
        </div>
      )}

      {/* Status Category Tabs with Counts */}
      <div className="flex flex-wrap gap-2">
        {CATEGORIES.map((c) => {
          const count = (counts as any)[c.key] ?? 0;
          const active = category === c.key;
          return (
            <button
              key={c.key}
              onClick={() => setCategory(c.key)}
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold border transition ${
                active
                  ? 'bg-brand text-brand-foreground border-brand'
                  : 'bg-surface text-text border-border hover:bg-surface-subtle'
              }`}
            >
              {c.label} ({loading && items.length === 0 ? '...' : error ? '—' : count})
            </button>
          );
        })}
      </div>

      {/* Filters */}
      <div className="bg-surface border border-border rounded-xl p-4 grid grid-cols-1 md:grid-cols-4 gap-3">
        <div className="md:col-span-2 relative">
          <Search className="w-4 h-4 text-text-muted absolute left-3 top-2.5" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void fetchList();
            }}
            placeholder="Search by Patient Name, UHID/MRN, or IP Admission No..."
            className="pl-9 pr-20"
          />
          {loading && items.length > 0 && (
            <span className="absolute right-3 top-2.5 text-[11px] text-text-muted">Searching...</span>
          )}
        </div>
        <DateInput
          placeholder="From (dd/mm/yyyy)"
          value={fromDate}
          onChange={(e) => setFromDate(e.target.value)}
        />
        <DateInput
          placeholder="To (dd/mm/yyyy)"
          value={toDate}
          onChange={(e) => setToDate(e.target.value)}
        />
      </div>

      {/* Patient Table */}
      {loading && items.length === 0 ? (
        <div className="bg-surface border border-border rounded-xl p-6 text-sm text-text-muted">Loading discharge summaries...</div>
      ) : error && items.length === 0 ? (
        <ErrorState title="Failed to Load Discharge Records" message={error} onRetry={fetchList} />
      ) : items.length === 0 ? (
        <EmptyState
          title="No Discharge Records Found"
          description={search.trim() ? `No inpatient admissions match "${search.trim()}".` : 'No inpatient admissions match the selected status or filters.'}
        />
      ) : (
        <div className="bg-surface border border-border rounded-xl overflow-hidden shadow-sm">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-text-muted">
              <thead className="bg-surface-subtle border-b border-border uppercase text-[11px] font-semibold tracking-wide text-text-muted">
                <tr>
                  <th className="px-4 py-3">Patient</th>
                  <th className="px-4 py-3">Admission &amp; Ward</th>
                  <th className="px-4 py-3">Admission / Discharge</th>
                  <th className="px-4 py-3">Doctor &amp; Type</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {items.map((row) => (
                  <tr key={row.admissionId} className="hover:bg-surface-subtle/60 align-middle">
                    <td className="px-4 py-3.5">
                      <div className="font-semibold text-text">
                        {row.patient?.firstName} {row.patient?.lastName}
                      </div>
                      <div className="mt-0.5 flex items-center gap-2 text-[11px] text-text-muted">
                        <span className="font-mono">{row.patient?.mrn}</span>
                        <span>•</span>
                        <span>{calcAge(row.patient?.dateOfBirth)} / {row.patient?.gender || '—'}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3.5">
                      <div className="font-mono font-medium text-text">{row.admissionNumber}</div>
                      <div className="mt-0.5 text-[11px] text-text-muted">{row.wardBed || '—'}</div>
                    </td>
                    <td className="px-4 py-3.5 whitespace-nowrap">
                      <div className="text-text">
                        <span className="text-text-muted">Adm: </span>
                        {formatDateIN(row.admissionDate)}
                      </div>
                      <div className="mt-0.5 text-[11px] text-text-muted">
                        <span>Dis: </span>
                        {row.dischargeDate ? formatDateIN(row.dischargeDate) : '—'}
                      </div>
                    </td>
                    <td className="px-4 py-3.5">
                      <div className="font-medium text-text">
                        Dr. {row.attendingDoctor?.user?.firstName} {row.attendingDoctor?.user?.lastName}
                      </div>
                      <div className="mt-0.5 text-[11px] text-text-muted">{row.dischargeType}</div>
                    </td>
                    <td className="px-4 py-3.5 whitespace-nowrap">{statusBadge(row.summaryStatus)}</td>
                    <td className="px-4 py-3.5 text-right">
                      <div className="flex justify-end gap-1.5 flex-wrap">
                        {!row.summary ? (
                          canSaveDraft ? (
                            <Button size="sm" onClick={() => openEditor(row.admissionId)}>
                              <Plus className="w-3.5 h-3.5 mr-1" />
                              Create Summary
                            </Button>
                          ) : (
                            <Button size="sm" variant="outline" onClick={() => openEditor(row.admissionId)}>
                              <Eye className="w-3.5 h-3.5 mr-1" />
                              View
                            </Button>
                          )
                        ) : (
                          <>
                            <Button size="sm" variant="outline" onClick={() => setPreviewRow(row)}>
                              <Eye className="w-3.5 h-3.5 mr-1" />
                              Preview
                            </Button>
                            {!row.summary.isLocked && canSaveDraft && (
                              <Button size="sm" variant="secondary" onClick={() => openEditor(row.admissionId)}>
                                <Edit3 className="w-3.5 h-3.5 mr-1" />
                                Edit Draft
                              </Button>
                            )}
                            {row.summary.status === 'DRAFT' && canApproveOrFinalize && (
                              <Button size="sm" onClick={() => handleSubmitForApproval(row.summary.id)}>
                                <Send className="w-3.5 h-3.5 mr-1" />
                                Submit
                              </Button>
                            )}
                            {row.summary.status === 'PENDING_APPROVAL' && canApproveOrFinalize && (
                              <Button size="sm" onClick={() => handleApprove(row.summary.id)}>
                                <CheckCircle2 className="w-3.5 h-3.5 mr-1" />
                                Approve
                              </Button>
                            )}
                            {(row.summary.status === 'COMPLETED' || row.summary.status === 'AMENDED') && (
                              <>
                                <Button size="sm" variant="outline" onClick={() => handleDownloadPdf(row.summary.id, row.admissionNumber)}>
                                  <Download className="w-3.5 h-3.5 mr-1" />
                                  PDF
                                </Button>
                                {row.admissionStatus !== 'DISCHARGED' && row.admissionStatus !== 'CLOSED' && row.admissionStatus !== 'CANCELLED' && canApproveOrFinalize && (
                                  <Button
                                    size="sm"
                                    disabled={
                                      finalizingId === row.summary.id ||
                                      !row.summary.finalDiagnosis?.trim() ||
                                      !row.summary.hospitalCourse?.trim()
                                    }
                                    title={
                                      !row.summary.finalDiagnosis?.trim() || !row.summary.hospitalCourse?.trim()
                                        ? 'Save a valid Final Diagnosis and Hospital Course before finalizing discharge'
                                        : undefined
                                    }
                                    onClick={() => handleFinalizeDischarge(row.summary.id)}
                                  >
                                    {finalizingId === row.summary.id ? 'Finalizing...' : 'Finalize Discharge'}
                                  </Button>
                                )}
                              </>
                            )}
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Create / Edit Discharge Summary Modal */}
      <Dialog
        isOpen={editorOpen}
        onClose={() => setEditorOpen(false)}
        title={form.isLocked ? 'View Finalized Discharge Summary' : 'Discharge Summary'}
      >
        <div className="space-y-5 max-h-[78vh] overflow-y-auto pr-1 text-xs">
          {error && (
            <div className="p-2.5 rounded-lg bg-critical-bg border border-critical-border text-critical-text text-xs font-medium">
              {error}
            </div>
          )}
          {!canSaveDraft && !form.isLocked && (
            <div className="p-2.5 rounded-lg bg-surface-subtle border border-border text-text-muted text-xs">
              Read-only view: only clinicians (Doctors / Nurses) can draft or edit clinical discharge summaries.
            </div>
          )}
          {/* A. Patient & Admission Details */}
          {adm && (
            <div className="bg-surface-subtle border border-border rounded-lg p-3 grid grid-cols-2 sm:grid-cols-3 gap-2">
              <div><span className="text-text-muted">UHID/MRN:</span> <span className="font-mono font-semibold">{adm.patient?.mrn}</span></div>
              <div><span className="text-text-muted">Patient:</span> <span className="font-semibold">{adm.patient?.firstName} {adm.patient?.lastName}</span></div>
              <div><span className="text-text-muted">Age/Gender:</span> {calcAge(adm.patient?.dateOfBirth)} / {adm.patient?.gender}</div>
              <div><span className="text-text-muted">Admission No:</span> <span className="font-mono">{adm.admissionNumber}</span></div>
              <div><span className="text-text-muted">Admitted:</span> {formatDateTimeIN(adm.admissionDate)}</div>
              <div><span className="text-text-muted">Consultant:</span> Dr. {adm.attendingDoctor?.user?.firstName} {adm.attendingDoctor?.user?.lastName}</div>
            </div>
          )}

          {/* Discharge Type & Date */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Select
              label="Discharge Type"
              value={form.dischargeType || 'NORMAL'}
              onChange={(e) => setForm({ ...form, dischargeType: e.target.value })}
              options={DISCHARGE_TYPES}
              disabled={form.isLocked}
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <DateInput
                label="Discharge Date (dd/mm/yyyy) *"
                value={String(form.dischargeDate || '').slice(0, 10)}
                min={adm?.admissionDate ? toIstDateTimeLocal(new Date(adm.admissionDate)).slice(0, 10) : undefined}
                error={formErrors.dischargeDate}
                onChange={(e) => {
                  const datePart = e.target.value;
                  const timePart = String(form.dischargeDate || '').slice(11, 16) || '12:00';
                  setForm({ ...form, dischargeDate: datePart ? `${datePart}T${timePart}` : '' });
                  if (formErrors.dischargeDate) setFormErrors((prev) => ({ ...prev, dischargeDate: undefined }));
                }}
                disabled={form.isLocked}
              />
              <Input
                label="Discharge Time (IST) *"
                type="time"
                value={String(form.dischargeDate || '').slice(11, 16) || '12:00'}
                onChange={(e) => {
                  const datePart = String(form.dischargeDate || '').slice(0, 10) || toIstDateTimeLocal().slice(0, 10);
                  const timePart = e.target.value || '12:00';
                  setForm({ ...form, dischargeDate: `${datePart}T${timePart}` });
                  if (formErrors.dischargeDate) setFormErrors((prev) => ({ ...prev, dischargeDate: undefined }));
                }}
                disabled={form.isLocked}
              />
            </div>
          </div>

          {/* Type-specific documentation */}
          {(form.dischargeType === 'LAMA' || form.dischargeType === 'DISCHARGE_ON_REQUEST') && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 rounded-lg bg-warning-bg border border-warning-border">
              <Input
                label="Acknowledgement By (Patient / Attendant)"
                value={form.acknowledgementBy || ''}
                onChange={(e) => setForm({ ...form, acknowledgementBy: e.target.value })}
                disabled={form.isLocked}
              />
              <Input
                label="Risk Explained / Reason Notes"
                value={form.typeSpecificNotes || ''}
                onChange={(e) => setForm({ ...form, typeSpecificNotes: e.target.value })}
                disabled={form.isLocked}
              />
            </div>
          )}

          {form.dischargeType === 'REFERRED' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 rounded-lg bg-info-bg border border-info-border">
              <Input
                label="Referred Hospital"
                value={form.referredHospital || ''}
                onChange={(e) => setForm({ ...form, referredHospital: e.target.value })}
                disabled={form.isLocked}
              />
              <Input
                label="Reason for Referral"
                value={form.referralReason || ''}
                onChange={(e) => setForm({ ...form, referralReason: e.target.value })}
                disabled={form.isLocked}
              />
            </div>
          )}

          {form.dischargeType === 'DEATH' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 rounded-lg bg-critical-bg border border-critical-border">
              <Input
                label="Cause of Death"
                value={form.causeOfDeath || ''}
                onChange={(e) => setForm({ ...form, causeOfDeath: e.target.value })}
                disabled={form.isLocked}
              />
              <label className="flex items-center gap-2 pt-5 font-medium">
                <input
                  type="checkbox"
                  checked={Boolean(form.policeIntimated)}
                  onChange={(e) => setForm({ ...form, policeIntimated: e.target.checked })}
                  disabled={form.isLocked}
                />
                Police / MLC Intimated
              </label>
            </div>
          )}

          {/* B. Clinical Information */}
          <div className="space-y-3 border-t border-border pt-3">
            <h4 className="font-bold text-text uppercase">B. Clinical Information</h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Textarea label="Chief Complaints" rows={2} value={form.chiefComplaints || ''} onChange={(e) => setForm({ ...form, chiefComplaints: e.target.value })} disabled={form.isLocked} />
              <Textarea label="Known Allergies" rows={2} value={form.knownAllergies || ''} onChange={(e) => setForm({ ...form, knownAllergies: e.target.value })} disabled={form.isLocked} />
              <Textarea label="History of Present Illness" rows={2} value={form.historyOfPresentIllness || ''} onChange={(e) => setForm({ ...form, historyOfPresentIllness: e.target.value })} disabled={form.isLocked} />
              <Textarea label="Clinical Examination Findings" rows={2} value={form.clinicalExamFindings || ''} onChange={(e) => setForm({ ...form, clinicalExamFindings: e.target.value })} disabled={form.isLocked} />
              <Input label="Provisional Diagnosis" value={form.provisionalDiagnosis || ''} onChange={(e) => setForm({ ...form, provisionalDiagnosis: e.target.value })} disabled={form.isLocked} />
              <Input
                label="Final Diagnosis *"
                value={form.finalDiagnosis || ''}
                error={formErrors.finalDiagnosis}
                onChange={(e) => {
                  setForm({ ...form, finalDiagnosis: e.target.value });
                  if (formErrors.finalDiagnosis) setFormErrors((prev) => ({ ...prev, finalDiagnosis: undefined }));
                }}
                disabled={form.isLocked}
                required
              />
              <Input label="Primary Diagnosis" value={form.primaryDiagnosis || ''} onChange={(e) => setForm({ ...form, primaryDiagnosis: e.target.value })} disabled={form.isLocked} />
              <Input label="Comorbidities" value={form.comorbidities || ''} onChange={(e) => setForm({ ...form, comorbidities: e.target.value })} disabled={form.isLocked} />
            </div>
          </div>

          {/* C. Treatment & Hospital Course */}
          <div className="space-y-3 border-t border-border pt-3">
            <h4 className="font-bold text-text uppercase">C. Treatment & Hospital Course</h4>
            <Textarea
              label="Hospital Course *"
              rows={3}
              value={form.hospitalCourse || ''}
              error={formErrors.hospitalCourse}
              onChange={(e) => {
                setForm({ ...form, hospitalCourse: e.target.value });
                if (formErrors.hospitalCourse) setFormErrors((prev) => ({ ...prev, hospitalCourse: undefined }));
              }}
              disabled={form.isLocked}
              required
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Textarea label="Treatment Provided" rows={2} value={form.treatmentProvided || ''} onChange={(e) => setForm({ ...form, treatmentProvided: e.target.value })} disabled={form.isLocked} />
              <Textarea label="Procedures / Surgeries Performed" rows={2} value={form.proceduresPerformed || ''} onChange={(e) => setForm({ ...form, proceduresPerformed: e.target.value })} disabled={form.isLocked} />
              <Textarea label="Investigation Results (Labs & Radiology)" rows={2} value={form.investigationResults || ''} onChange={(e) => setForm({ ...form, investigationResults: e.target.value })} disabled={form.isLocked} />
              <Textarea label="Complications During Stay" rows={2} value={form.complications || ''} onChange={(e) => setForm({ ...form, complications: e.target.value })} disabled={form.isLocked} />
            </div>
          </div>

          {/* D. Discharge Medications */}
          <div className="space-y-2 border-t border-border pt-3">
            {(prefillData?.allergies || []).length > 0 && (
              <div className="p-2.5 rounded-lg bg-critical-bg border border-critical-border text-critical-text text-xs space-y-2">
                <div>
                  <strong>Active Patient Allergies:</strong>{' '}
                  {(prefillData.allergies || [])
                    .map((a: any) => `${a.allergen}${a.severity ? ` (${a.severity})` : ''}`)
                    .join(', ')}
                </div>
                {(() => {
                  const dsConflicts = findAllergyConflicts(medications, prefillData.allergies || []);
                  if (dsConflicts.length === 0) return null;
                  return (
                    <>
                      <p className="font-semibold">{dsConflicts[0].warning}</p>
                      <label className="flex items-center gap-2 font-medium cursor-pointer">
                        <input
                          type="checkbox"
                          checked={dischargeAllergyOverride}
                          onChange={(e) => setDischargeAllergyOverride(e.target.checked)}
                        />
                        <span>Override allergy alert for discharge medicines</span>
                      </label>
                      {dischargeAllergyOverride && (
                        <input
                          type="text"
                          value={dischargeAllergyRationale}
                          onChange={(e) => setDischargeAllergyRationale(e.target.value)}
                          placeholder="Clinical override rationale (min 5 chars)..."
                          className="w-full px-2.5 py-1.5 border border-critical-border rounded bg-surface text-text text-xs"
                        />
                      )}
                    </>
                  );
                })()}
              </div>
            )}
            <div className="flex items-center justify-between">
              <h4 className="font-bold text-text uppercase">D. Discharge Medications</h4>
              {!form.isLocked && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setMedications([
                      ...medications,
                      { medicineName: '', dosage: '', frequency: 'OD', route: 'Oral', duration: '5 days', instructions: '' },
                    ])
                  }
                >
                  <Plus className="w-3.5 h-3.5 mr-1" />
                  Add Medicine
                </Button>
              )}
            </div>
            {medications.map((m, idx) => (
              <div key={idx} className="grid grid-cols-2 sm:grid-cols-6 gap-2 items-end bg-surface-subtle p-2 rounded border border-border">
                <Input label="Medicine" value={m.medicineName} onChange={(e) => { const next = [...medications]; next[idx].medicineName = e.target.value; setMedications(next); }} disabled={form.isLocked} />
                <Input label="Dosage" value={m.dosage} onChange={(e) => { const next = [...medications]; next[idx].dosage = e.target.value; setMedications(next); }} disabled={form.isLocked} />
                <Input label="Frequency" value={m.frequency} onChange={(e) => { const next = [...medications]; next[idx].frequency = e.target.value; setMedications(next); }} disabled={form.isLocked} />
                <Input label="Route" value={m.route} onChange={(e) => { const next = [...medications]; next[idx].route = e.target.value; setMedications(next); }} disabled={form.isLocked} />
                <Input label="Duration" value={m.duration} onChange={(e) => { const next = [...medications]; next[idx].duration = e.target.value; setMedications(next); }} disabled={form.isLocked} />
                <div className="flex gap-1">
                  <Input label="Notes" value={m.instructions || ''} onChange={(e) => { const next = [...medications]; next[idx].instructions = e.target.value; setMedications(next); }} disabled={form.isLocked} />
                  {!form.isLocked && (
                    <Button size="sm" variant="outline" onClick={() => setMedications(medications.filter((_, i) => i !== idx))}>
                      <Trash2 className="w-3.5 h-3.5 text-critical" />
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>

          {/* E. Condition at Discharge & F. Instructions */}
          <div className="space-y-3 border-t border-border pt-3">
            <h4 className="font-bold text-text uppercase">E. Condition at Discharge & F. Instructions</h4>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <Input
                label="General Condition *"
                value={form.dischargeCondition || ''}
                error={formErrors.dischargeCondition}
                onChange={(e) => {
                  setForm({ ...form, dischargeCondition: e.target.value });
                  if (formErrors.dischargeCondition) setFormErrors((prev) => ({ ...prev, dischargeCondition: undefined }));
                }}
                disabled={form.isLocked}
                required
              />
              <Input label="Vital Signs" value={form.vitalSigns || ''} onChange={(e) => setForm({ ...form, vitalSigns: e.target.value })} disabled={form.isLocked} />
              <Input label="Mobility Status" value={form.mobilityStatus || ''} onChange={(e) => setForm({ ...form, mobilityStatus: e.target.value })} disabled={form.isLocked} />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Textarea label="Diet Instructions" rows={2} value={form.dietInstructions || ''} onChange={(e) => setForm({ ...form, dietInstructions: e.target.value })} disabled={form.isLocked} />
              <Textarea label="Activity Restrictions" rows={2} value={form.activityRestrictions || ''} onChange={(e) => setForm({ ...form, activityRestrictions: e.target.value })} disabled={form.isLocked} />
              <Textarea label="Precautions / Warning Signs" rows={2} value={form.precautions || ''} onChange={(e) => setForm({ ...form, precautions: e.target.value })} disabled={form.isLocked} />
              <Textarea label="Emergency Instructions" rows={2} value={form.emergencyInstructions || ''} onChange={(e) => setForm({ ...form, emergencyInstructions: e.target.value })} disabled={form.isLocked} />
            </div>
          </div>

          {/* G. Follow-up & H. Doctor Authorization */}
          <div className="space-y-3 border-t border-border pt-3">
            <h4 className="font-bold text-text uppercase">G. Follow-up & H. Doctor Authorization</h4>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <DateInput label="Follow-up Date" value={form.followUpDate || ''} onChange={(e) => setForm({ ...form, followUpDate: e.target.value })} disabled={form.isLocked} />
              <Input label="Follow-up Doctor" value={form.followUpDoctor || ''} onChange={(e) => setForm({ ...form, followUpDoctor: e.target.value })} disabled={form.isLocked} />
              <Input label="Department" value={form.followUpDepartment || ''} onChange={(e) => setForm({ ...form, followUpDepartment: e.target.value })} disabled={form.isLocked} />
              <Input label="Doctor Reg. Number" value={form.doctorRegNumber || ''} onChange={(e) => setForm({ ...form, doctorRegNumber: e.target.value })} disabled={form.isLocked} />
              <Input label="Doctor Signature" value={form.doctorSignature || ''} onChange={(e) => setForm({ ...form, doctorSignature: e.target.value })} disabled={form.isLocked} />
            </div>
          </div>

          {/* Footer Actions */}
          <div className="flex justify-end gap-2 pt-3 border-t border-border">
            <Button variant="outline" onClick={() => setEditorOpen(false)}>Close</Button>
            {!form.isLocked && canSaveDraft && (
              <>
                <Button variant="secondary" onClick={handleSaveDraft} disabled={saving}>
                  {saving ? 'Saving...' : 'Save Draft'}
                </Button>
                {form.id && form.status === 'DRAFT' && canApproveOrFinalize && (
                  <Button onClick={() => handleSubmitForApproval(form.id)}>Submit for Approval</Button>
                )}
                {form.id && form.status === 'PENDING_APPROVAL' && canApproveOrFinalize && (
                  <Button onClick={() => handleApprove(form.id)}>Approve & Finalize</Button>
                )}
              </>
            )}
          </div>
        </div>
      </Dialog>

      {/* A4 Print / Preview Modal */}
      <Dialog
        isOpen={Boolean(previewRow)}
        onClose={() => setPreviewRow(null)}
        title="A4 Discharge Summary Preview"
      >
        {previewRow?.summary && (
          <div className="space-y-4 text-xs max-h-[78vh] overflow-y-auto">
            <div className="border border-border rounded-lg p-6 bg-surface text-text space-y-4 print:border-0">
              <div className="text-center border-b pb-3">
                <p className="text-xs font-semibold text-brand uppercase tracking-wider">
                  {hospitalProfile?.name || 'Hospital'}
                </p>
                {(hospitalProfile?.address || hospitalProfile?.phone || hospitalProfile?.email) && (
                  <p className="text-[11px] text-text-muted">
                    {[hospitalProfile?.address, hospitalProfile?.phone ? `Tel: ${hospitalProfile.phone}` : null, hospitalProfile?.email]
                      .filter(Boolean)
                      .join(' | ')}
                  </p>
                )}
                <h2 className="text-lg font-bold uppercase mt-1">Hospital Discharge Summary</h2>
                <p className="text-[11px] text-text-muted">
                  IP Admission: {previewRow.admissionNumber} | Type: {previewRow.dischargeType}
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 text-[11px] bg-surface-subtle p-3.5 rounded-lg border border-border">
                <div className="flex justify-between gap-2"><span className="text-text-muted">Patient:</span><span className="font-semibold text-text text-right">{previewRow.patient?.firstName} {previewRow.patient?.lastName}</span></div>
                <div className="flex justify-between gap-2"><span className="text-text-muted">UHID / MRN:</span><span className="font-mono font-semibold text-text text-right">{previewRow.patient?.mrn}</span></div>
                <div className="flex justify-between gap-2"><span className="text-text-muted">Age / Gender:</span><span className="text-text text-right">{calcAge(previewRow.patient?.dateOfBirth)} / {previewRow.patient?.gender}</span></div>
                <div className="flex justify-between gap-2"><span className="text-text-muted">Ward / Bed:</span><span className="text-text text-right">{previewRow.wardBed}</span></div>
                <div className="flex justify-between gap-2"><span className="text-text-muted">Admitted:</span><span className="text-text text-right">{formatDateTimeIN(previewRow.admissionDate)}</span></div>
                <div className="flex justify-between gap-2"><span className="text-text-muted">{previewRow.admissionStatus === 'DISCHARGED' ? 'Discharged:' : 'Planned Discharge:'}</span><span className="text-text text-right">{(previewRow.summary.dischargeDate || previewRow.dischargeDate) ? formatDateTimeIN(previewRow.summary.dischargeDate || previewRow.dischargeDate) : '—'}</span></div>
                <div className="flex justify-between gap-2 sm:col-span-2 pt-1 border-t border-border/60"><span className="text-text-muted">Attending Consultant:</span><span className="font-semibold text-text text-right">Dr. {previewRow.attendingDoctor?.user?.firstName} {previewRow.attendingDoctor?.user?.lastName}</span></div>
              </div>
              {previewRow.summary.chiefComplaints && (
                <div><strong>Chief Complaints:</strong><p className="mt-0.5 whitespace-pre-line">{previewRow.summary.chiefComplaints}</p></div>
              )}
              {previewRow.summary.historyOfPresentIllness && (
                <div><strong>History of Present Illness:</strong><p className="mt-0.5 whitespace-pre-line">{previewRow.summary.historyOfPresentIllness}</p></div>
              )}
              {previewRow.summary.knownAllergies && (
                <div><strong>Known Allergies:</strong><p className="mt-0.5">{previewRow.summary.knownAllergies}</p></div>
              )}
              <div><strong>Final Diagnosis:</strong><p className="mt-0.5">{previewRow.summary.finalDiagnosis}</p></div>
              {previewRow.summary.proceduresPerformed && (
                <div><strong>Procedures Performed:</strong><p className="mt-0.5 whitespace-pre-line">{previewRow.summary.proceduresPerformed}</p></div>
              )}
              <div><strong>Hospital Course:</strong><p className="mt-0.5 whitespace-pre-line">{previewRow.summary.hospitalCourse}</p></div>
              {previewRow.summary.investigationResults && (
                <div><strong>Investigation Results:</strong><p className="mt-0.5 whitespace-pre-line">{previewRow.summary.investigationResults}</p></div>
              )}
              <div><strong>Condition at Discharge:</strong><p className="mt-0.5">{previewRow.summary.dischargeCondition}</p></div>
              {previewRow.summary.vitalSigns && (
                <div><strong>Vitals / Clinical Status at Discharge:</strong><p className="mt-0.5">{previewRow.summary.vitalSigns}</p></div>
              )}
              {previewRow.summary.followUp?.followUpDate && (
                <div>
                  <strong>Follow-Up Plan:</strong>
                  <p className="mt-0.5">
                    {formatDateIN(previewRow.summary.followUp.followUpDate)}
                    {previewRow.summary.followUp.doctorName ? ` — ${previewRow.summary.followUp.doctorName}` : ''}
                    {previewRow.summary.followUp.instructions ? ` (${previewRow.summary.followUp.instructions})` : ''}
                  </p>
                </div>
              )}
              {previewRow.summary.medicationItems?.length > 0 && (
                <div>
                  <strong>Discharge Medications:</strong>
                  <table className="w-full mt-1 border border-border-strong text-[11px]">
                    <thead className="bg-surface-subtle">
                      <tr>
                        <th className="border p-1 text-left">Medicine</th>
                        <th className="border p-1 text-left">Dosage</th>
                        <th className="border p-1 text-left">Frequency</th>
                        <th className="border p-1 text-left">Route</th>
                        <th className="border p-1 text-left">Duration</th>
                      </tr>
                    </thead>
                    <tbody>
                      {previewRow.summary.medicationItems.map((m: any) => (
                        <tr key={m.id}>
                          <td className="border p-1">{m.medicineName}</td>
                          <td className="border p-1">{m.dosage}</td>
                          <td className="border p-1">{m.frequency}</td>
                          <td className="border p-1">{m.route}</td>
                          <td className="border p-1">{m.duration}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {previewRow.billingSummary && (
                <div className="bg-surface-subtle p-3.5 rounded-lg border border-border text-[11px] space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <strong className="text-text">Final Bill &amp; Dues Summary</strong>
                    {previewRow.billingSummary.billNumbers?.length > 0 && (
                      <span className="font-mono text-text-muted">
                        Invoices: {previewRow.billingSummary.billNumbers.join(', ')}
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-3 gap-3 pt-1 border-t border-border/60">
                    <div>
                      <span className="block text-text-muted">Total Billed</span>
                      <span className="font-semibold text-text">₹{(previewRow.billingSummary.totalBilled || 0).toFixed(2)}</span>
                    </div>
                    <div>
                      <span className="block text-text-muted">Paid</span>
                      <span className="font-semibold text-stable-text">₹{(previewRow.billingSummary.totalPaid || 0).toFixed(2)}</span>
                    </div>
                    <div>
                      <span className="block text-text-muted">Outstanding Due</span>
                      <span className="font-semibold text-text">₹{(previewRow.billingSummary.outstandingDue || 0).toFixed(2)}</span>
                    </div>
                  </div>
                </div>
              )}
              <div className="pt-4 border-t flex justify-between text-[11px]">
                <span>Status: {previewRow.summary.status}</span>
                <span>
                  Authorized: {previewRow.summary.doctorSignature || `Dr. ${previewRow.attendingDoctor?.user?.firstName || ''} ${previewRow.attendingDoctor?.user?.lastName || ''}`.trim()}
                  {previewRow.summary.doctorRegNumber ? ` (Reg: ${previewRow.summary.doctorRegNumber})` : ''}
                </span>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => window.print()}>
                <Printer className="w-4 h-4 mr-1" />
                Print A4
              </Button>
              <Button onClick={() => handleDownloadPdf(previewRow.summary.id, previewRow.admissionNumber)}>
                <Download className="w-4 h-4 mr-1" />
                Download PDF
              </Button>
            </div>
          </div>
        )}
      </Dialog>

      {/* Amendment Dialog */}
      <Dialog
        isOpen={Boolean(amendTarget)}
        onClose={() => setAmendTarget(null)}
        title="Amend Finalized Discharge Summary"
      >
        <div className="space-y-3 text-xs">
          <Textarea
            label="Amendment Reason *"
            value={amendReason}
            onChange={(e) => setAmendReason(e.target.value)}
            placeholder="Describe the reason for amending this finalized summary..."
            rows={3}
          />
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setAmendTarget(null)}>Cancel</Button>
            <Button onClick={handleAmend} disabled={amendReason.trim().length < 5}>Record Amendment</Button>
          </div>
        </div>
      </Dialog>
      <ToastContainer toasts={toasts} onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))} />
    </div>
  );
}
