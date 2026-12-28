'use client';

import React, { useEffect, useState, useCallback } from 'react';
import { request as apiFetch } from '@/lib/api';

type Mode = 'RECEPTIONIST' | 'NURSE' | 'DOCTOR' | 'ADMIN';

interface VitalsWorkflowPanelProps {
  mode: Mode;
  branchId?: string;
  departmentId?: string;
  patientId?: string;
}

const STATUS_BADGE: Record<string, string> = {
  UNASSIGNED: 'bg-warning-bg text-warning-text border-warning-border',
  NURSE_ASSIGNED: 'bg-info-bg text-info-text border-info-border',
  VITALS_PENDING: 'bg-warning-bg text-warning-text border-warning-border',
  VITALS_IN_PROGRESS: 'bg-info-bg text-info-text border-info-border',
  HANDOVER_PENDING: 'bg-warning-bg text-warning-text border-warning-border',
  VITALS_COMPLETED: 'bg-stable-bg text-stable-text border-stable-border',
  DOCTOR_REVIEWED: 'bg-stable-bg text-stable-text border-stable-border',
};

export function VitalsWorkflowPanel({ mode, branchId, departmentId, patientId }: VitalsWorkflowPanelProps) {
  const [assessments, setAssessments] = useState<any[]>([]);
  const [nurses, setNurses] = useState<any[]>([]);
  const [customFields, setCustomFields] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [monthFilter, setMonthFilter] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Modals
  const [assignTarget, setAssignTarget] = useState<any | null>(null);
  const [selectedNurseId, setSelectedNurseId] = useState('');
  const [assignReason, setAssignReason] = useState('');

  const [vitalsTarget, setVitalsTarget] = useState<any | null>(null);
  const [vitalsMode, setVitalsMode] = useState<'PAPER' | 'DIGITAL'>('DIGITAL');
  const [vitalsForm, setVitalsForm] = useState<any>({
    bpSystolic: '',
    bpDiastolic: '',
    pulseRate: '',
    heartRate: '',
    temperature: '',
    temperatureUnit: 'C',
    spo2: '',
    respiratoryRate: '',
    heightCm: '',
    weightKg: '',
    chiefComplaints: '',
    nurseNotes: '',
    collectedByName: '',
    collectionAt: '',
    customVitalsJson: {},
  });

  const [handoverTarget, setHandoverTarget] = useState<any | null>(null);
  const [handoverNurseId, setHandoverNurseId] = useState('');
  const [handoverReason, setHandoverReason] = useState('');

  const [auditTarget, setAuditTarget] = useState<any | null>(null);

  // Admin config state
  const [newField, setNewField] = useState({
    key: '',
    label: '',
    fieldType: 'NUMBER',
    unit: '',
    minValue: '',
    maxValue: '',
    referenceRange: '',
    optionsText: '',
    isRequired: false,
    sortOrder: 0,
  });

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const fieldsRes = await apiFetch<any>('/vitals-assessments/config/fields?includeInactive=' + (mode === 'ADMIN' ? 'true' : 'false'));
      setCustomFields(fieldsRes.data || []);

      if (mode !== 'ADMIN') {
        const params = new URLSearchParams();
        if (branchId) params.set('branchId', branchId);
        if (departmentId) params.set('departmentId', departmentId);
        if (patientId) params.set('patientId', patientId);
        if (search.trim()) params.set('search', search.trim());

        const [assRes, nurseRes] = await Promise.all([
          apiFetch<any>(`/vitals-assessments?${params.toString()}`),
          apiFetch<any>(`/vitals-assessments/nurses/eligible?${params.toString()}`),
        ]);
        setAssessments(assRes.data || []);
        setNurses(nurseRes.data || []);
      }
    } catch (e: any) {
      setError(e?.message || 'Failed to load vitals workflow data');
    } finally {
      setLoading(false);
    }
  }, [mode, branchId, departmentId, patientId, search]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const openVitalsModal = (item: any, entryType: 'PAPER' | 'DIGITAL') => {
    setVitalsTarget(item);
    setVitalsMode(entryType);
    setVitalsForm({
      bpSystolic: item.bpSystolic ?? '',
      bpDiastolic: item.bpDiastolic ?? '',
      pulseRate: item.pulseRate ?? '',
      heartRate: item.heartRate ?? '',
      temperature: item.temperature ?? '',
      temperatureUnit: item.temperatureUnit || 'C',
      spo2: item.spo2 ?? '',
      respiratoryRate: item.respiratoryRate ?? '',
      heightCm: item.heightCm ?? '',
      weightKg: item.weightKg ?? '',
      chiefComplaints: item.chiefComplaints ?? '',
      nurseNotes: item.nurseNotes ?? '',
      collectedByName: item.collectedByName ?? '',
      collectionAt: item.collectionAt ? new Date(item.collectionAt).toISOString().slice(0, 16) : new Date().toISOString().slice(0, 16),
      customVitalsJson: item.customVitalsJson || {},
    });
  };

  const handleAssignSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assignTarget || !selectedNurseId) return;
    try {
      await apiFetch('/vitals-assessments/assign', {
        method: 'POST',
        body: JSON.stringify({
          assessmentId: assignTarget.id,
          nurseId: selectedNurseId,
          reason: assignReason || undefined,
        }),
      });
      setSuccessMsg('Nurse assigned successfully.');
      setAssignTarget(null);
      setAssignReason('');
      loadData();
    } catch (e: any) {
      setError(e?.message || 'Failed to assign nurse');
    }
  };

  const [vitalsFieldErrors, setVitalsFieldErrors] = useState<Record<string, string>>({});

  const validateVitalsFields = (submit: boolean): Record<string, string> => {
    const errs: Record<string, string> = {};
    if (vitalsMode === 'PAPER') {
      const name = (vitalsForm.collectedByName || '').trim();
      if (!name || name.length < 2) {
        errs.collectedByName = 'Nurse name is required (min 2 characters).';
      }
      if (vitalsForm.collectionAt) {
        const dt = new Date(vitalsForm.collectionAt);
        if (Number.isNaN(dt.getTime())) {
          errs.collectionAt = 'Enter a valid collection date & time.';
        } else if (dt.getTime() > Date.now() + 5 * 60 * 1000) {
          errs.collectionAt = 'Collection date & time cannot be in the future.';
        }
      }
    }

    const checkNum = (
      key: string,
      label: string,
      min: number,
      max: number,
      integerOnly = false
    ): number | null => {
      const raw = String((vitalsForm as any)[key] ?? '').trim();
      if (!raw) return null;
      const n = Number(raw);
      if (Number.isNaN(n) || !Number.isFinite(n)) {
        errs[key] = `${label} must be a valid number.`;
        return null;
      }
      if (integerOnly && !Number.isInteger(n)) {
        errs[key] = `${label} must be a whole number.`;
        return null;
      }
      if (n < min || n > max) {
        errs[key] = `${label} must be between ${min} and ${max}.`;
        return null;
      }
      return n;
    };

    const sys = checkNum('bpSystolic', 'BP Systolic', 30, 350, true);
    const dia = checkNum('bpDiastolic', 'BP Diastolic', 20, 250, true);
    if (sys !== null && dia !== null && sys <= dia) {
      errs.bpSystolic = 'BP Systolic must be greater than BP Diastolic.';
    }
    checkNum('pulseRate', 'Pulse Rate', 20, 300, true);
    checkNum('heartRate', 'Heart Rate', 20, 300, true);
    if (vitalsForm.temperatureUnit === 'F') {
      checkNum('temperature', 'Temperature (°F)', 77, 115);
    } else {
      checkNum('temperature', 'Temperature (°C)', 25, 45);
    }
    checkNum('spo2', 'SpO2 (%)', 30, 100);
    checkNum('respiratoryRate', 'Respiratory Rate', 4, 80, true);
    checkNum('heightCm', 'Height (cm)', 20, 300);
    checkNum('weightKg', 'Weight (kg)', 0.5, 500);

    if ((vitalsForm.chiefComplaints || '').length > 4000) {
      errs.chiefComplaints = 'Chief complaints cannot exceed 4000 characters.';
    }
    if ((vitalsForm.nurseNotes || '').length > 4000) {
      errs.nurseNotes = 'Nurse notes cannot exceed 4000 characters.';
    }

    for (const cf of customFields) {
      const val = vitalsForm.customVitalsJson?.[cf.key];
      const str = val === undefined || val === null ? '' : String(val).trim();
      if (cf.isRequired && !str) {
        errs[`custom_${cf.key}`] = `${cf.label} is required.`;
      } else if (cf.fieldType === 'NUMBER' && str) {
        const n = Number(str);
        if (Number.isNaN(n)) {
          errs[`custom_${cf.key}`] = `${cf.label} must be numeric.`;
        } else {
          if (cf.minValue != null && n < cf.minValue) {
            errs[`custom_${cf.key}`] = `${cf.label} must be >= ${cf.minValue}.`;
          }
          if (cf.maxValue != null && n > cf.maxValue) {
            errs[`custom_${cf.key}`] = `${cf.label} must be <= ${cf.maxValue}.`;
          }
        }
      }
    }

    if (submit) {
      const hasAnyValue = [
        vitalsForm.bpSystolic,
        vitalsForm.bpDiastolic,
        vitalsForm.pulseRate,
        vitalsForm.heartRate,
        vitalsForm.temperature,
        vitalsForm.spo2,
        vitalsForm.respiratoryRate,
        vitalsForm.heightCm,
        vitalsForm.weightKg,
        vitalsForm.chiefComplaints,
        vitalsForm.nurseNotes,
      ].some((v) => String(v ?? '').trim() !== '');
      if (!hasAnyValue) {
        errs._form = 'Enter at least one vital sign or clinical note before submitting.';
      }
    }

    return errs;
  };

  const handleVitalsSubmit = async (submit: boolean) => {
    if (!vitalsTarget) return;
    setError(null);
    const errs = validateVitalsFields(submit);
    setVitalsFieldErrors(errs);
    if (Object.keys(errs).length > 0) {
      const firstMsg = Object.values(errs)[0];
      setError(firstMsg);
      return;
    }
    try {
      const payload: any = {
        assessmentId: vitalsTarget.id,
        bpSystolic: vitalsForm.bpSystolic !== '' ? Number(vitalsForm.bpSystolic) : null,
        bpDiastolic: vitalsForm.bpDiastolic !== '' ? Number(vitalsForm.bpDiastolic) : null,
        pulseRate: vitalsForm.pulseRate !== '' ? Number(vitalsForm.pulseRate) : null,
        heartRate: vitalsForm.heartRate !== '' ? Number(vitalsForm.heartRate) : null,
        temperature: vitalsForm.temperature !== '' ? Number(vitalsForm.temperature) : null,
        temperatureUnit: vitalsForm.temperatureUnit,
        spo2: vitalsForm.spo2 !== '' ? Number(vitalsForm.spo2) : null,
        respiratoryRate: vitalsForm.respiratoryRate !== '' ? Number(vitalsForm.respiratoryRate) : null,
        heightCm: vitalsForm.heightCm !== '' ? Number(vitalsForm.heightCm) : null,
        weightKg: vitalsForm.weightKg !== '' ? Number(vitalsForm.weightKg) : null,
        chiefComplaints: vitalsForm.chiefComplaints || null,
        nurseNotes: vitalsForm.nurseNotes || null,
        customVitalsJson: vitalsForm.customVitalsJson,
        submit,
      };

      if (vitalsMode === 'PAPER') {
        payload.collectedByName = vitalsForm.collectedByName;
        payload.collectionAt = vitalsForm.collectionAt ? new Date(vitalsForm.collectionAt).toISOString() : undefined;
        await apiFetch('/vitals-assessments/paper-entry', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch('/vitals-assessments/digital-entry', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }

      setSuccessMsg(submit ? 'Assessment submitted.' : 'Draft saved.');
      setVitalsTarget(null);
      loadData();
    } catch (e: any) {
      setError(e?.message || 'Failed to save vitals');
    }
  };

  const handleHandoverSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!handoverTarget || !handoverNurseId || !handoverReason.trim()) return;
    try {
      await apiFetch(`/vitals-assessments/${handoverTarget.id}/handover`, {
        method: 'POST',
        body: JSON.stringify({ toNurseId: handoverNurseId, reason: handoverReason }),
      });
      setSuccessMsg('Handover initiated.');
      setHandoverTarget(null);
      setHandoverReason('');
      loadData();
    } catch (e: any) {
      setError(e?.message || 'Failed to initiate handover');
    }
  };

  const handleAcceptHandover = async (id: string) => {
    try {
      await apiFetch(`/vitals-assessments/${id}/handover/accept`, { method: 'POST' });
      setSuccessMsg('Handover accepted.');
      loadData();
    } catch (e: any) {
      setError(e?.message || 'Failed to accept handover');
    }
  };

  const handleDoctorReview = async (id: string) => {
    try {
      await apiFetch(`/vitals-assessments/${id}/doctor-review`, { method: 'POST' });
      setSuccessMsg('Assessment marked as reviewed.');
      loadData();
    } catch (e: any) {
      setError(e?.message || 'Failed to mark reviewed');
    }
  };

  const handleCreateField = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/vitals-assessments/config/fields', {
        method: 'POST',
        body: JSON.stringify({
          key: newField.key.trim(),
          label: newField.label.trim(),
          fieldType: newField.fieldType,
          unit: newField.unit || null,
          minValue: newField.minValue !== '' ? Number(newField.minValue) : null,
          maxValue: newField.maxValue !== '' ? Number(newField.maxValue) : null,
          referenceRange: newField.referenceRange || null,
          optionsJson:
            newField.fieldType === 'DROPDOWN' && newField.optionsText
              ? newField.optionsText.split(',').map((s) => s.trim()).filter(Boolean)
              : null,
          isRequired: newField.isRequired,
          sortOrder: Number(newField.sortOrder) || 0,
        }),
      });
      setSuccessMsg('Custom vital field added.');
      setNewField({
        key: '',
        label: '',
        fieldType: 'NUMBER',
        unit: '',
        minValue: '',
        maxValue: '',
        referenceRange: '',
        optionsText: '',
        isRequired: false,
        sortOrder: 0,
      });
      loadData();
    } catch (e: any) {
      setError(e?.message || 'Failed to add custom vital field');
    }
  };

  const handleToggleField = async (field: any) => {
    try {
      await apiFetch(`/vitals-assessments/config/fields/${field.id}`, {
        method: 'PUT',
        body: JSON.stringify({ isActive: !field.isActive }),
      });
      loadData();
    } catch (e: any) {
      setError(e?.message || 'Failed to update field');
    }
  };

  if (mode === 'ADMIN') {
    return (
      <div className="rounded-xl border border-border bg-surface p-5 shadow-sm space-y-5">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-base font-semibold text-text">Dynamic Custom Vitals Configuration</h3>
            <p className="text-xs text-text-muted">
              Active fields appear automatically in Nurse Digital Entry and Receptionist Paper Entry. Reference ranges are informational only.
            </p>
          </div>
        </div>

        {error && <div className="rounded-md bg-critical-bg p-3 text-xs text-critical-text">{error}</div>}
        {successMsg && <div className="rounded-md bg-stable-bg p-3 text-xs text-stable-text">{successMsg}</div>}

        <form onSubmit={handleCreateField} className="grid grid-cols-1 md:grid-cols-4 gap-3 bg-surface-subtle p-4 rounded-lg border border-border">
          <input
            required
            placeholder="Key (e.g. blood_sugar)"
            value={newField.key}
            onChange={(e) => setNewField({ ...newField, key: e.target.value })}
            className="rounded-md border border-border px-3 py-1.5 text-sm"
          />
          <input
            required
            placeholder="Label (e.g. Blood Sugar)"
            value={newField.label}
            onChange={(e) => setNewField({ ...newField, label: e.target.value })}
            className="rounded-md border border-border px-3 py-1.5 text-sm"
          />
          <select
            value={newField.fieldType}
            onChange={(e) => setNewField({ ...newField, fieldType: e.target.value })}
            className="rounded-md border border-border px-3 py-1.5 text-sm"
          >
            <option value="NUMBER">Number</option>
            <option value="TEXT">Text</option>
            <option value="DROPDOWN">Dropdown</option>
            <option value="BOOLEAN">Boolean</option>
            <option value="DATE">Date</option>
          </select>
          <input
            placeholder="Unit (e.g. mg/dL)"
            value={newField.unit}
            onChange={(e) => setNewField({ ...newField, unit: e.target.value })}
            className="rounded-md border border-border px-3 py-1.5 text-sm"
          />
          <input
            placeholder="Min value"
            type="number"
            value={newField.minValue}
            onChange={(e) => setNewField({ ...newField, minValue: e.target.value })}
            className="rounded-md border border-border px-3 py-1.5 text-sm"
          />
          <input
            placeholder="Max value"
            type="number"
            value={newField.maxValue}
            onChange={(e) => setNewField({ ...newField, maxValue: e.target.value })}
            className="rounded-md border border-border px-3 py-1.5 text-sm"
          />
          <input
            placeholder="Reference range (e.g. 70-110)"
            value={newField.referenceRange}
            onChange={(e) => setNewField({ ...newField, referenceRange: e.target.value })}
            className="rounded-md border border-border px-3 py-1.5 text-sm"
          />
          {newField.fieldType === 'DROPDOWN' && (
            <input
              placeholder="Options (comma-separated)"
              value={newField.optionsText}
              onChange={(e) => setNewField({ ...newField, optionsText: e.target.value })}
              className="rounded-md border border-border px-3 py-1.5 text-sm"
            />
          )}
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-1.5 text-xs text-text-muted">
              <input
                type="checkbox"
                checked={newField.isRequired}
                onChange={(e) => setNewField({ ...newField, isRequired: e.target.checked })}
              />
              Required
            </label>
            <button
              type="submit"
              className="rounded-md bg-brand px-3 py-1.5 text-xs font-medium text-brand-foreground hover:bg-brand-hover"
            >
              Add Vital Field
            </button>
          </div>
        </form>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-surface-subtle text-text-muted">
              <tr>
                <th className="p-2.5">Label</th>
                <th className="p-2.5">Key</th>
                <th className="p-2.5">Type</th>
                <th className="p-2.5">Unit / Range</th>
                <th className="p-2.5">Status</th>
                <th className="p-2.5">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {customFields.map((f) => (
                <tr key={f.id}>
                  <td className="p-2.5 font-medium text-text">{f.label}</td>
                  <td className="p-2.5 text-text-muted">{f.key}</td>
                  <td className="p-2.5">{f.fieldType}</td>
                  <td className="p-2.5">{[f.unit, f.referenceRange].filter(Boolean).join(' · ') || '—'}</td>
                  <td className="p-2.5">
                    <span className={`px-2 py-0.5 rounded-full text-[11px] ${f.isActive ? 'bg-stable-bg text-stable-text' : 'bg-surface-subtle text-text-muted'}`}>
                      {f.isActive ? 'Active' : 'Disabled'}
                    </span>
                  </td>
                  <td className="p-2.5">
                    <button
                      onClick={() => handleToggleField(f)}
                      className="text-brand hover:underline"
                    >
                      {f.isActive ? 'Disable' : 'Enable'}
                    </button>
                  </td>
                </tr>
              ))}
              {customFields.length === 0 && (
                <tr>
                  <td colSpan={6} className="p-4 text-center text-text-muted">
                    No custom vital fields configured yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-border bg-surface p-4 shadow-sm space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-text">
            {mode === 'RECEPTIONIST' && 'Patient Assessment Tracking'}
            {mode === 'NURSE' && 'Nurse Vitals & Handover Queue'}
            {mode === 'DOCTOR' && 'Patient Vitals & Nurse Assessments'}
          </h3>
          <p className="text-xs text-text-muted">
            {mode === 'RECEPTIONIST' && 'Track nurse assignments, paper/digital vitals, and handover status.'}
            {mode === 'NURSE' && 'Record digital vitals, save drafts, submit assessments, or hand over to another nurse.'}
            {mode === 'DOCTOR' && 'Review nurse-collected vitals, custom fields, and handover history.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="month"
            value={monthFilter}
            onChange={(e) => setMonthFilter(e.target.value)}
            title="Filter by month"
            className="rounded-md border border-border px-2.5 py-1.5 text-xs"
          />
          {monthFilter && (
            <button
              onClick={() => setMonthFilter('')}
              className="rounded-md border border-border px-2 py-1.5 text-xs text-text-muted hover:bg-surface-subtle"
            >
              All Months
            </button>
          )}
          <input
            type="text"
            placeholder="Search patient, ID, or token..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="rounded-md border border-border px-3 py-1.5 text-xs w-56"
          />
          <button
            onClick={loadData}
            className="rounded-md border border-border px-3 py-1.5 text-xs font-medium text-text-muted hover:bg-surface-subtle"
          >
            Refresh
          </button>
        </div>
      </div>

      {error && <div className="rounded-md bg-critical-bg p-2.5 text-xs text-critical-text">{error}</div>}
      {successMsg && <div className="rounded-md bg-stable-bg p-2.5 text-xs text-stable-text">{successMsg}</div>}

      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-surface-subtle text-text-muted">
            <tr>
              <th className="p-2.5">Patient / ID</th>
              <th className="p-2.5">Token / Dept</th>
              <th className="p-2.5">Doctor</th>
              <th className="p-2.5">Assigned Nurse</th>
              <th className="p-2.5">Method</th>
              <th className="p-2.5">Status</th>
              <th className="p-2.5">Vitals Summary</th>
              <th className="p-2.5 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {loading && (
              <tr>
                <td colSpan={8} className="p-4 text-center text-text-muted">Loading assessments...</td>
              </tr>
            )}
            {!loading && assessments.length === 0 && (
              <tr>
                <td colSpan={8} className="p-4 text-center text-text-muted">No assessments found.</td>
              </tr>
            )}
            {!loading &&
              assessments
                .filter((item) => {
                  if (!monthFilter) return true;
                  const dt = item.collectionAt || item.createdAt;
                  return dt ? new Date(dt).toISOString().slice(0, 7) === monthFilter : false;
                })
                .map((item) => (
                <tr key={item.id} className={item.isEmergency ? 'bg-critical-bg' : ''}>
                  <td className="p-2.5">
                    <div className="font-medium text-text">
                      {item.patient ? `${item.patient.firstName} ${item.patient.lastName}` : item.patientId}
                      {item.isEmergency && (
                        <span className="ml-1.5 rounded bg-critical px-1.5 py-0.5 text-[10px] font-semibold text-brand-foreground">
                          ER {item.emergencyPriority}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-text-muted">{item.patient?.mrn || item.patient?.uhid || '—'}</div>
                  </td>
                  <td className="p-2.5">
                    <div className="font-medium text-text">{item.tokenNumber || '—'}</div>
                    <div className="text-[11px] text-text-muted">{item.department?.name || '—'}</div>
                  </td>
                  <td className="p-2.5 text-text-muted">{item.assignedDoctor?.name || '—'}</td>
                  <td className="p-2.5 text-text-muted">
                    {item.assignedNurse?.name || <span className="text-warning-text">Unassigned</span>}
                  </td>
                  <td className="p-2.5">{item.entryMethod || '—'}</td>
                  <td className="p-2.5">
                    <span className={`inline-block rounded-full border px-2 py-0.5 text-[11px] font-medium ${STATUS_BADGE[item.status] || 'bg-surface-subtle text-text-muted'}`}>
                      {item.status}
                    </span>
                  </td>
                  <td className="p-2.5 text-[11px] text-text-muted">
                    {item.bpSystolic ? `BP ${item.bpSystolic}/${item.bpDiastolic} · ` : ''}
                    {item.pulseRate ? `PR ${item.pulseRate} · ` : ''}
                    {item.temperature ? `T ${item.temperature}°${item.temperatureUnit || 'C'} · ` : ''}
                    {item.spo2 ? `SpO2 ${item.spo2}%` : ''}
                    {!item.bpSystolic && !item.pulseRate && !item.temperature && !item.spo2 && '—'}
                  </td>
                  <td className="p-2.5 text-right space-x-2 whitespace-nowrap">
                    {mode === 'RECEPTIONIST' && (
                      <>
                        <button
                          onClick={() => {
                            setAssignTarget(item);
                            setSelectedNurseId(item.assignedNurseId || '');
                          }}
                          className="rounded bg-info-bg px-2 py-1 text-[11px] font-medium text-info-text hover:bg-info-bg"
                        >
                          {item.assignedNurseId ? 'Reassign' : 'Assign Nurse'}
                        </button>
                        <button
                          onClick={() => openVitalsModal(item, 'PAPER')}
                          className="rounded bg-stable-bg px-2 py-1 text-[11px] font-medium text-stable-text hover:bg-stable-bg"
                        >
                          Paper Vitals
                        </button>
                      </>
                    )}
                    {mode === 'NURSE' && (
                      <>
                        {item.status === 'HANDOVER_PENDING' && (
                          <button
                            onClick={() => handleAcceptHandover(item.id)}
                            className="rounded bg-warning px-2 py-1 text-[11px] font-medium text-brand-foreground hover:bg-warning"
                          >
                            Accept Handover
                          </button>
                        )}
                        <button
                          onClick={() => openVitalsModal(item, 'DIGITAL')}
                          className="rounded bg-brand px-2 py-1 text-[11px] font-medium text-brand-foreground hover:bg-brand-hover"
                        >
                          Record Vitals
                        </button>
                        {item.status !== 'VITALS_COMPLETED' && item.status !== 'DOCTOR_REVIEWED' && (
                          <button
                            onClick={() => setHandoverTarget(item)}
                            className="rounded bg-surface-subtle px-2 py-1 text-[11px] font-medium text-text-muted hover:bg-surface-subtle"
                          >
                            Handover
                          </button>
                        )}
                      </>
                    )}
                    {mode === 'DOCTOR' && item.status === 'VITALS_COMPLETED' && (
                      <button
                        onClick={() => handleDoctorReview(item.id)}
                        className="rounded bg-brand px-2 py-1 text-[11px] font-medium text-brand-foreground hover:bg-brand-hover"
                      >
                        Mark Reviewed
                      </button>
                    )}
                    <button
                      onClick={() => setAuditTarget(item)}
                      className="rounded border border-border px-2 py-1 text-[11px] text-text-muted hover:bg-surface-subtle"
                    >
                      History
                    </button>
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>

      {/* Assign / Reassign Nurse Modal */}
      {assignTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-text/40 p-4">
          <form onSubmit={handleAssignSubmit} className="w-full max-w-md rounded-xl bg-surface p-5 shadow-xl space-y-4">
            <h4 className="text-sm font-semibold text-text">
              {assignTarget.assignedNurseId ? 'Reassign Nurse' : 'Assign Nurse'}
            </h4>
            <div>
              <label className="block text-xs font-medium text-text-muted mb-1">Eligible Nurses</label>
              <select
                required
                value={selectedNurseId}
                onChange={(e) => setSelectedNurseId(e.target.value)}
                className="w-full rounded-md border border-border px-3 py-2 text-sm"
              >
                <option value="">Select a nurse...</option>
                {nurses.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.fullName} (Active: {n.activeWorkload})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-text-muted mb-1">Reason (optional for initial, recommended for reassign)</label>
              <input
                value={assignReason}
                onChange={(e) => setAssignReason(e.target.value)}
                placeholder="Reason..."
                className="w-full rounded-md border border-border px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setAssignTarget(null)} className="rounded-md border px-3 py-1.5 text-xs">
                Cancel
              </button>
              <button type="submit" className="rounded-md bg-brand px-3 py-1.5 text-xs font-medium text-brand-foreground">
                Save Assignment
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Paper / Digital Vitals Entry Modal */}
      {vitalsTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-text/40 p-4 overflow-y-auto">
          <div className="w-full max-w-2xl rounded-xl bg-surface p-5 shadow-xl space-y-4 my-8">
            <h4 className="text-sm font-semibold text-text">
              {vitalsMode === 'PAPER' ? 'Paper-Based Vitals Entry' : 'Digital Nurse Vitals Entry'} —{' '}
              {vitalsTarget.patient ? `${vitalsTarget.patient.firstName} ${vitalsTarget.patient.lastName}` : ''}
            </h4>

            {error && (
              <div className="rounded-lg border border-critical-border bg-critical-bg px-3 py-2 text-xs text-critical-text">
                {error}
              </div>
            )}

              {vitalsMode === 'PAPER' && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 bg-warning-bg p-3 rounded-lg border border-warning-border">
                <div>
                  <label className="block text-xs font-medium text-text-muted mb-1">Collected By (Actual Nurse Name) *</label>
                  <input
                    required
                    value={vitalsForm.collectedByName}
                    onChange={(e) => {
                      setVitalsForm({ ...vitalsForm, collectedByName: e.target.value });
                      setVitalsFieldErrors((prev) => ({ ...prev, collectedByName: '' }));
                    }}
                    placeholder="e.g. Nurse Priya"
                    className={`w-full rounded-md border px-3 py-1.5 text-sm bg-surface ${vitalsFieldErrors.collectedByName ? 'border-critical-border' : 'border-border'}`}
                  />
                  {vitalsFieldErrors.collectedByName && (
                    <p className="text-[11px] text-critical-text mt-0.5">{vitalsFieldErrors.collectedByName}</p>
                  )}
                </div>
                <div>
                  <label className="block text-xs font-medium text-text-muted mb-1">Collection Date & Time</label>
                  <input
                    type="datetime-local"
                    value={vitalsForm.collectionAt}
                    onChange={(e) => {
                      setVitalsForm({ ...vitalsForm, collectionAt: e.target.value });
                      setVitalsFieldErrors((prev) => ({ ...prev, collectionAt: '' }));
                    }}
                    className={`w-full rounded-md border px-3 py-1.5 text-sm bg-surface ${vitalsFieldErrors.collectionAt ? 'border-critical-border' : 'border-border'}`}
                  />
                  {vitalsFieldErrors.collectionAt && (
                    <p className="text-[11px] text-critical-text mt-0.5">{vitalsFieldErrors.collectionAt}</p>
                  )}
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] text-text-muted">BP Systolic (mmHg) [30–350]</label>
                <input
                  type="text"
                  inputMode="numeric"
                  value={vitalsForm.bpSystolic}
                  onChange={(e) => {
                    const v = e.target.value.replace(/[^0-9]/g, '');
                    setVitalsForm({ ...vitalsForm, bpSystolic: v });
                    setVitalsFieldErrors((prev) => ({ ...prev, bpSystolic: '' }));
                  }}
                  placeholder="e.g. 120"
                  className={`w-full rounded border px-2.5 py-1.5 text-sm ${vitalsFieldErrors.bpSystolic ? 'border-critical-border' : ''}`}
                />
                {vitalsFieldErrors.bpSystolic && <p className="text-[10px] text-critical-text mt-0.5">{vitalsFieldErrors.bpSystolic}</p>}
              </div>
              <div>
                <label className="block text-[11px] text-text-muted">BP Diastolic (mmHg) [20–250]</label>
                <input
                  type="text"
                  inputMode="numeric"
                  value={vitalsForm.bpDiastolic}
                  onChange={(e) => {
                    const v = e.target.value.replace(/[^0-9]/g, '');
                    setVitalsForm({ ...vitalsForm, bpDiastolic: v });
                    setVitalsFieldErrors((prev) => ({ ...prev, bpDiastolic: '' }));
                  }}
                  placeholder="e.g. 80"
                  className={`w-full rounded border px-2.5 py-1.5 text-sm ${vitalsFieldErrors.bpDiastolic ? 'border-critical-border' : ''}`}
                />
                {vitalsFieldErrors.bpDiastolic && <p className="text-[10px] text-critical-text mt-0.5">{vitalsFieldErrors.bpDiastolic}</p>}
              </div>
              <div>
                <label className="block text-[11px] text-text-muted">Pulse Rate (bpm) [20–300]</label>
                <input
                  type="text"
                  inputMode="numeric"
                  value={vitalsForm.pulseRate}
                  onChange={(e) => {
                    const v = e.target.value.replace(/[^0-9]/g, '');
                    setVitalsForm({ ...vitalsForm, pulseRate: v });
                    setVitalsFieldErrors((prev) => ({ ...prev, pulseRate: '' }));
                  }}
                  placeholder="e.g. 76"
                  className={`w-full rounded border px-2.5 py-1.5 text-sm ${vitalsFieldErrors.pulseRate ? 'border-critical-border' : ''}`}
                />
                {vitalsFieldErrors.pulseRate && <p className="text-[10px] text-critical-text mt-0.5">{vitalsFieldErrors.pulseRate}</p>}
              </div>
              <div>
                <label className="block text-[11px] text-text-muted">Heart Rate (bpm) [20–300]</label>
                <input
                  type="text"
                  inputMode="numeric"
                  value={vitalsForm.heartRate}
                  onChange={(e) => {
                    const v = e.target.value.replace(/[^0-9]/g, '');
                    setVitalsForm({ ...vitalsForm, heartRate: v });
                    setVitalsFieldErrors((prev) => ({ ...prev, heartRate: '' }));
                  }}
                  placeholder="e.g. 76"
                  className={`w-full rounded border px-2.5 py-1.5 text-sm ${vitalsFieldErrors.heartRate ? 'border-critical-border' : ''}`}
                />
                {vitalsFieldErrors.heartRate && <p className="text-[10px] text-critical-text mt-0.5">{vitalsFieldErrors.heartRate}</p>}
              </div>
              <div>
                <label className="block text-[11px] text-text-muted">
                  Temperature (°{vitalsForm.temperatureUnit}) [{vitalsForm.temperatureUnit === 'F' ? '77–115' : '25–45'}]
                </label>
                <div className="flex gap-1">
                  <input
                    type="text"
                    inputMode="decimal"
                    value={vitalsForm.temperature}
                    onChange={(e) => {
                      const v = e.target.value.replace(/[^0-9.]/g, '');
                      setVitalsForm({ ...vitalsForm, temperature: v });
                      setVitalsFieldErrors((prev) => ({ ...prev, temperature: '' }));
                    }}
                    placeholder={vitalsForm.temperatureUnit === 'F' ? '98.6' : '37.0'}
                    className={`w-full rounded border px-2.5 py-1.5 text-sm ${vitalsFieldErrors.temperature ? 'border-critical-border' : ''}`}
                  />
                  <select
                    value={vitalsForm.temperatureUnit}
                    onChange={(e) => {
                      setVitalsForm({ ...vitalsForm, temperatureUnit: e.target.value });
                      setVitalsFieldErrors((prev) => ({ ...prev, temperature: '' }));
                    }}
                    className="rounded border px-1.5 text-xs"
                  >
                    <option value="C">°C</option>
                    <option value="F">°F</option>
                  </select>
                </div>
                {vitalsFieldErrors.temperature && <p className="text-[10px] text-critical-text mt-0.5">{vitalsFieldErrors.temperature}</p>}
              </div>
              <div>
                <label className="block text-[11px] text-text-muted">SpO2 (%) [30–100]</label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={vitalsForm.spo2}
                  onChange={(e) => {
                    const v = e.target.value.replace(/[^0-9.]/g, '');
                    setVitalsForm({ ...vitalsForm, spo2: v });
                    setVitalsFieldErrors((prev) => ({ ...prev, spo2: '' }));
                  }}
                  placeholder="e.g. 98"
                  className={`w-full rounded border px-2.5 py-1.5 text-sm ${vitalsFieldErrors.spo2 ? 'border-critical-border' : ''}`}
                />
                {vitalsFieldErrors.spo2 && <p className="text-[10px] text-critical-text mt-0.5">{vitalsFieldErrors.spo2}</p>}
              </div>
              <div>
                <label className="block text-[11px] text-text-muted">Respiratory Rate [4–80]</label>
                <input
                  type="text"
                  inputMode="numeric"
                  value={vitalsForm.respiratoryRate}
                  onChange={(e) => {
                    const v = e.target.value.replace(/[^0-9]/g, '');
                    setVitalsForm({ ...vitalsForm, respiratoryRate: v });
                    setVitalsFieldErrors((prev) => ({ ...prev, respiratoryRate: '' }));
                  }}
                  placeholder="e.g. 16"
                  className={`w-full rounded border px-2.5 py-1.5 text-sm ${vitalsFieldErrors.respiratoryRate ? 'border-critical-border' : ''}`}
                />
                {vitalsFieldErrors.respiratoryRate && <p className="text-[10px] text-critical-text mt-0.5">{vitalsFieldErrors.respiratoryRate}</p>}
              </div>
              <div>
                <label className="block text-[11px] text-text-muted">Height (cm) [20–300]</label>
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="e.g. 165"
                  value={vitalsForm.heightCm}
                  onChange={(e) => {
                    const v = e.target.value.replace(/[^0-9.]/g, '');
                    setVitalsForm({ ...vitalsForm, heightCm: v });
                    setVitalsFieldErrors((prev) => ({ ...prev, heightCm: '' }));
                  }}
                  className={`w-full rounded border px-2.5 py-1.5 text-sm ${vitalsFieldErrors.heightCm ? 'border-critical-border' : ''}`}
                />
                {vitalsFieldErrors.heightCm && <p className="text-[10px] text-critical-text mt-0.5">{vitalsFieldErrors.heightCm}</p>}
              </div>
              <div>
                <label className="block text-[11px] text-text-muted">Weight (kg) [0.5–500]</label>
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="e.g. 62.5"
                  value={vitalsForm.weightKg}
                  onChange={(e) => {
                    const v = e.target.value.replace(/[^0-9.]/g, '');
                    setVitalsForm({ ...vitalsForm, weightKg: v });
                    setVitalsFieldErrors((prev) => ({ ...prev, weightKg: '' }));
                  }}
                  className={`w-full rounded border px-2.5 py-1.5 text-sm ${vitalsFieldErrors.weightKg ? 'border-critical-border' : ''}`}
                />
                {vitalsFieldErrors.weightKg && <p className="text-[10px] text-critical-text mt-0.5">{vitalsFieldErrors.weightKg}</p>}
              </div>
            </div>

            {customFields.length > 0 && (
              <div className="border-t pt-3">
                <div className="text-xs font-semibold text-text-muted mb-2">Custom Vitals</div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  {customFields.map((cf) => (
                    <div key={cf.id}>
                      <label className="block text-[11px] text-text-muted">
                        {cf.label} {cf.unit ? `(${cf.unit})` : ''} {cf.isRequired ? '*' : ''}
                      </label>
                      {cf.fieldType === 'DROPDOWN' ? (
                        <select
                          value={vitalsForm.customVitalsJson?.[cf.key] ?? ''}
                          onChange={(e) =>
                            setVitalsForm({
                              ...vitalsForm,
                              customVitalsJson: { ...vitalsForm.customVitalsJson, [cf.key]: e.target.value },
                            })
                          }
                          className="w-full rounded border px-2.5 py-1.5 text-sm"
                        >
                          <option value="">Select...</option>
                          {(cf.optionsJson || []).map((opt: string) => (
                            <option key={opt} value={opt}>{opt}</option>
                          ))}
                        </select>
                      ) : cf.fieldType === 'BOOLEAN' ? (
                        <input
                          type="checkbox"
                          checked={Boolean(vitalsForm.customVitalsJson?.[cf.key])}
                          onChange={(e) =>
                            setVitalsForm({
                              ...vitalsForm,
                              customVitalsJson: { ...vitalsForm.customVitalsJson, [cf.key]: e.target.checked },
                            })
                          }
                        />
                      ) : (
                        <input
                          type={cf.fieldType === 'NUMBER' ? 'number' : cf.fieldType === 'DATE' ? 'date' : 'text'}
                          value={vitalsForm.customVitalsJson?.[cf.key] ?? ''}
                          onChange={(e) =>
                            setVitalsForm({
                              ...vitalsForm,
                              customVitalsJson: { ...vitalsForm.customVitalsJson, [cf.key]: e.target.value },
                            })
                          }
                          className="w-full rounded border px-2.5 py-1.5 text-sm"
                        />
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] text-text-muted">Chief Complaints / Symptoms</label>
                <textarea rows={2} value={vitalsForm.chiefComplaints} onChange={(e) => setVitalsForm({ ...vitalsForm, chiefComplaints: e.target.value })} className="w-full rounded border px-2.5 py-1.5 text-sm" />
              </div>
              <div>
                <label className="block text-[11px] text-text-muted">Nurse Notes</label>
                <textarea rows={2} value={vitalsForm.nurseNotes} onChange={(e) => setVitalsForm({ ...vitalsForm, nurseNotes: e.target.value })} className="w-full rounded border px-2.5 py-1.5 text-sm" />
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setVitalsTarget(null)} className="rounded-md border px-3 py-1.5 text-xs">
                Cancel
              </button>
              <button type="button" onClick={() => handleVitalsSubmit(false)} className="rounded-md border border-brand px-3 py-1.5 text-xs font-medium text-brand">
                Save Draft
              </button>
              <button type="button" onClick={() => handleVitalsSubmit(true)} className="rounded-md bg-brand px-3 py-1.5 text-xs font-medium text-brand-foreground">
                Submit Assessment
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Handover Modal */}
      {handoverTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-text/40 p-4">
          <form onSubmit={handleHandoverSubmit} className="w-full max-w-md rounded-xl bg-surface p-5 shadow-xl space-y-4">
            <h4 className="text-sm font-semibold text-text">Initiate Nurse-to-Nurse Handover</h4>
            <div>
              <label className="block text-xs font-medium text-text-muted mb-1">Handover To Nurse</label>
              <select
                required
                value={handoverNurseId}
                onChange={(e) => setHandoverNurseId(e.target.value)}
                className="w-full rounded-md border border-border px-3 py-2 text-sm"
              >
                <option value="">Select eligible nurse...</option>
                {nurses.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.fullName} (Active: {n.activeWorkload})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-text-muted mb-1">Handover Reason *</label>
              <textarea
                required
                rows={2}
                value={handoverReason}
                onChange={(e) => setHandoverReason(e.target.value)}
                placeholder="Shift change, emergency, etc."
                className="w-full rounded-md border border-border px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setHandoverTarget(null)} className="rounded-md border px-3 py-1.5 text-xs">
                Cancel
              </button>
              <button type="submit" className="rounded-md bg-warning px-3 py-1.5 text-xs font-medium text-brand-foreground">
                Send Handover
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Audit History Modal */}
      {auditTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-text/40 p-4">
          <div className="w-full max-w-lg rounded-xl bg-surface p-5 shadow-xl space-y-3 max-h-[80vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-semibold text-text">Assessment Audit & Handover History</h4>
              <button onClick={() => setAuditTarget(null)} className="text-xs text-text-muted hover:text-text">Close</button>
            </div>
            <div className="text-xs text-text-muted space-y-1 bg-surface-subtle p-3 rounded">
              <div><strong>Method:</strong> {auditTarget.entryMethod || '—'} · <strong>Status:</strong> {auditTarget.status}</div>
              <div><strong>Collected By:</strong> {auditTarget.collectedByName || '—'} {auditTarget.collectionAt ? `(${new Date(auditTarget.collectionAt).toLocaleString()})` : ''}</div>
              <div><strong>Entered By:</strong> {auditTarget.enteredByName || '—'} {auditTarget.entryAt ? `(${new Date(auditTarget.entryAt).toLocaleString()})` : ''}</div>
              <div><strong>Submitted By:</strong> {auditTarget.submittedByName || '—'}</div>
            </div>
            <div className="rounded border border-border p-3 text-xs space-y-2 bg-surface">
              <div className="font-semibold text-text">Recorded Vitals & Notes</div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-text-muted">
                <div><strong>BP:</strong> {auditTarget.bpSystolic ?? '—'}/{auditTarget.bpDiastolic ?? '—'} mmHg</div>
                <div><strong>Pulse:</strong> {auditTarget.pulseRate ?? '—'} bpm</div>
                <div><strong>Heart Rate:</strong> {auditTarget.heartRate ?? '—'} bpm</div>
                <div><strong>Temp:</strong> {auditTarget.temperature ?? '—'} °{auditTarget.temperatureUnit || 'C'}</div>
                <div><strong>SpO2:</strong> {auditTarget.spo2 ?? '—'} %</div>
                <div><strong>Resp. Rate:</strong> {auditTarget.respiratoryRate ?? '—'} /min</div>
                <div><strong>Height:</strong> {auditTarget.heightCm ?? '—'} cm</div>
                <div><strong>Weight:</strong> {auditTarget.weightKg ?? '—'} kg</div>
              </div>
              {auditTarget.customVitalsJson && Object.keys(auditTarget.customVitalsJson).length > 0 && (
                <div className="pt-1 border-t border-border">
                  <strong>Custom Vitals:</strong>{' '}
                  {Object.entries(auditTarget.customVitalsJson).map(([k, v]) => `${k}: ${String(v)}`).join(' · ')}
                </div>
              )}
              {auditTarget.chiefComplaints && (
                <div className="pt-1 border-t border-border"><strong>Symptoms / Complaints:</strong> {auditTarget.chiefComplaints}</div>
              )}
              {auditTarget.nurseNotes && (
                <div className="pt-1 border-t border-border"><strong>Nurse Notes:</strong> {auditTarget.nurseNotes}</div>
              )}
            </div>
            <div className="space-y-2">
              {(auditTarget.auditLogs || []).map((log: any) => (
                <div key={log.id} className="rounded border border-border p-2.5 text-xs">
                  <div className="flex justify-between font-medium text-text">
                    <span>{log.action} ({log.actorRole || 'Staff'})</span>
                    <span className="text-text-muted">{new Date(log.createdAt).toLocaleString()}</span>
                  </div>
                  {log.reason && <div className="text-text-muted mt-1">{log.reason}</div>}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

