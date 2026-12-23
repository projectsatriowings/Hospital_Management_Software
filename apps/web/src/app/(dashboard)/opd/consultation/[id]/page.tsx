'use client';

import { formatDateIN, formatDateTimeIN, parseDateInputIN, maskPhoneIN } from '@/lib/dateFormat';
import React, { useState, useEffect, useCallback, useRef, use } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  PatientBanner,
  Button,
  Badge,
  DateInput,
  Input,
  Select,
  Textarea,
  Dialog,
  ErrorState,
  Skeleton,
} from '@enterprise-hms/ui';
import { calculateNews2, formatBloodGroup } from '@enterprise-hms/types';
import {
  Stethoscope,
  Activity,
  FileText,
  Pill,
  Microscope,
  CheckCircle2,
  AlertTriangle,
  Printer,
  ArrowLeft,
  Plus,
  Trash2,
  MessageCircle,
} from 'lucide-react';
import { opdApi } from '@/lib/api';
import { usePermissions } from '@/lib/permissions';
import { useHospitalProfile } from '@/lib/hospitalProfile';
import AiPrescriptionPanel from '@/components/AiPrescriptionPanel';
import { rowStatus, type AllergyConflict, type SttAlert } from '@/components/AiPrescriptionPanel';
import OrderTestsPanel from '@/components/OrderTestsPanel';
import { getMissingRxFields, rxNeedsCheck, type ParsedRxItem } from '@/lib/rxParser';
import {
  whatsAppLink,
  prescriptionWhatsAppMessage,
  feedbackWhatsAppMessage,
} from '@/lib/whatsapp';
import { useIntegrationChannels } from '@/lib/useIntegrationChannels';

export default function ConsultationWorkspacePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const resolvedParams = use(params);
  const encounterId = resolvedParams.id;
  const router = useRouter();
  const integrationChannels = useIntegrationChannels();

  const [encounter, setEncounter] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Vitals form
  const [vitals, setVitals] = useState({
    temperature: undefined as number | undefined,
    pulse: undefined as number | undefined,
    bpSystolic: undefined as number | undefined,
    bpDiastolic: undefined as number | undefined,
    respiratoryRate: undefined as number | undefined,
    spo2: undefined as number | undefined,
    spo2Scale: 'SCALE_1' as 'SCALE_1' | 'SCALE_2',
    onOxygen: false,
    consciousness: 'ALERT' as 'ALERT' | 'CONFUSION' | 'VOICE' | 'PAIN' | 'UNRESPONSIVE',
    height: undefined as number | undefined,
    weight: undefined as number | undefined,
  });

  // SOAP form
  const [soap, setSoap] = useState({
    chiefComplaint: '',
    historyOfPresent: '',
    pastMedical: '',
    pastSurgical: '',
    examinationFindings: '',
    assessmentPlan: '',
  });

  // Diagnosis form (starts clean, never pre-filled)
  const [diagnosis, setDiagnosis] = useState({
    diagnosisCode: '',
    description: '',
    type: 'PRIMARY',
  });

  // Saved vs unsaved tracking & inline feedback
  const [dirtyVitals, setDirtyVitals] = useState(false);
  const [dirtySoap, setDirtySoap] = useState(false);
  const [dirtyDiagnosis, setDirtyDiagnosis] = useState(false);
  const dirtyVitalsRef = useRef(false);
  const dirtySoapRef = useRef(false);
  useEffect(() => {
    dirtyVitalsRef.current = dirtyVitals;
  }, [dirtyVitals]);
  useEffect(() => {
    dirtySoapRef.current = dirtySoap;
  }, [dirtySoap]);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [isCloseDialogOpen, setIsCloseDialogOpen] = useState(false);
  const [confirmWithoutSubjective, setConfirmWithoutSubjective] = useState(false);
  const [closeValidationError, setCloseValidationError] = useState<string | null>(null);

  // Prescription form (starts empty — never pre-filled with hardcoded clinical data)
  const [prescriptionItems, setPrescriptionItems] = useState<ParsedRxItem[]>([]);
  const rxDraftHydratedRef = useRef(false);
  const rxDraftStorageKey = `hms_rx_draft_${encounterId}`;
  const vitalsDraftKey = `hms_vitals_draft_${encounterId}`;
  const soapDraftKey = `hms_soap_draft_${encounterId}`;

  useEffect(() => {
    if (typeof window === 'undefined' || !encounterId) return;
    try {
      const rawV = sessionStorage.getItem(vitalsDraftKey);
      if (rawV) {
        const parsed = JSON.parse(rawV);
        if (parsed && typeof parsed === 'object') {
          setVitals(parsed);
          dirtyVitalsRef.current = true;
          setDirtyVitals(true);
        }
      }
      const rawS = sessionStorage.getItem(soapDraftKey);
      if (rawS) {
        const parsedS = JSON.parse(rawS);
        if (parsedS && typeof parsedS === 'object') {
          setSoap(parsedS);
          dirtySoapRef.current = true;
          setDirtySoap(true);
        }
      }
    } catch {}
  }, [encounterId, vitalsDraftKey, soapDraftKey]);

  useEffect(() => {
    if (typeof window === 'undefined' || !encounterId) return;
    try {
      if (dirtyVitals) {
        sessionStorage.setItem(vitalsDraftKey, JSON.stringify(vitals));
      } else {
        sessionStorage.removeItem(vitalsDraftKey);
      }
    } catch {}
  }, [dirtyVitals, vitals, encounterId, vitalsDraftKey]);

  useEffect(() => {
    if (typeof window === 'undefined' || !encounterId) return;
    try {
      if (dirtySoap) {
        sessionStorage.setItem(soapDraftKey, JSON.stringify(soap));
      } else {
        sessionStorage.removeItem(soapDraftKey);
      }
    } catch {}
  }, [dirtySoap, soap, encounterId, soapDraftKey]);
  const [voiceAllergyConflicts, setVoiceAllergyConflicts] = useState<AllergyConflict[]>([]);
  const [voiceSttAlerts, setVoiceSttAlerts] = useState<SttAlert[]>([]);
  const [overrideRationale, setOverrideRationale] = useState('');
  const hospitalName = useHospitalProfile()?.name || 'our hospital';

  const [overrideAllergyAlerts, setOverrideAllergyAlerts] = useState(false);
  const [allergyConflictWarning, setAllergyConflictWarning] = useState<string | null>(null);
  const [overrideDuplicateAlerts, setOverrideDuplicateAlerts] = useState(false);
  const [duplicateWarning, setDuplicateWarning] = useState<string | null>(null);
  const [amendmentSection, setAmendmentSection] = useState<'SOAP' | 'VITALS' | 'DIAGNOSIS' | 'PRESCRIPTION' | 'GENERAL'>('GENERAL');
  const [amendmentReason, setAmendmentReason] = useState('');
  const [amendmentContent, setAmendmentContent] = useState('');
  const [savingAmendment, setSavingAmendment] = useState(false);

  // Saving states
  const [savingVitals, setSavingVitals] = useState(false);
  const [savingSoap, setSavingSoap] = useState(false);
  const [savingDiagnosis, setSavingDiagnosis] = useState(false);
  const [savingPrescription, setSavingPrescription] = useState(false);
  const [closingEncounter, setClosingEncounter] = useState(false);
  const [reopeningEncounter, setReopeningEncounter] = useState(false);

  const { can } = usePermissions();
  const canConsult = can('opd.consultation.create');
  const canRecordVitals = canConsult || can('opd.vitals.create');
  const canPrescribe = can('opd.prescriptions.create');
  const canUpdateEncounter = can('opd.consultation.update');
  const canCreateFollowUp = canConsult;

  // Follow-up state
  const [followUps, setFollowUps] = useState<any[]>([]);
  const [loadingFollowUps, setLoadingFollowUps] = useState(false);
  const [savingFollowUp, setSavingFollowUp] = useState(false);
  const [followUpError, setFollowUpError] = useState<string | null>(null);
  const [followUpSuccess, setFollowUpSuccess] = useState<string | null>(null);
  const [followUpDateError, setFollowUpDateError] = useState<string | null>(null);
  const [followUpForm, setFollowUpForm] = useState({
    followUpDate: '',
    reason: '',
    instructions: '',
    visitMode: 'IN_PERSON' as 'IN_PERSON' | 'VIDEO',
  });

  // Referral & Admission Advice & Print state
  const [printingSummary, setPrintingSummary] = useState(false);
  const [referralForm, setReferralForm] = useState({
    referralType: 'INTERNAL' as 'INTERNAL' | 'EXTERNAL',
    toExternalFacility: '',
    reason: '',
    notes: '',
  });
  const [savingReferral, setSavingReferral] = useState(false);
  const [admissionForm, setAdmissionForm] = useState({
    wardType: 'General Ward',
    priority: 'ROUTINE' as 'ROUTINE' | 'URGENT' | 'EMERGENCY',
    reason: '',
    estimatedDays: '',
    notes: '',
  });
  const [savingAdmissionAdvice, setSavingAdmissionAdvice] = useState(false);

  const loadEncounter = useCallback(async (silent = false) => {
    try {
      if (!silent) setLoading(true);
      setError(null);
      const res = await opdApi.getEncounter(encounterId);
      setEncounter(res.data);

      // Restore unsaved prescription draft across reloads while encounter remains open
      const encStatus = res.data?.status;
      const encClosed = encStatus === 'COMPLETED' || encStatus === 'CANCELLED';
      if (typeof window !== 'undefined') {
        if (encClosed) {
          try {
            window.localStorage.removeItem(rxDraftStorageKey);
          } catch {
            // ignore storage errors
          }
          rxDraftHydratedRef.current = true;
        } else if (!rxDraftHydratedRef.current) {
          rxDraftHydratedRef.current = true;
          try {
            const rawDraft = window.localStorage.getItem(rxDraftStorageKey);
            if (rawDraft) {
              const parsed = JSON.parse(rawDraft);
              if (Array.isArray(parsed) && parsed.length > 0) {
                setPrescriptionItems((prev) => (prev.length === 0 ? parsed : prev));
              }
            }
          } catch {
            // ignore corrupt draft
          }
        }
      }

      if (res.data?.patientId) {
        if (!silent) setLoadingFollowUps(true);
        opdApi
          .getFollowUps({ patientId: res.data.patientId })
          .then((fuRes: any) => setFollowUps(fuRes?.data || []))
          .catch(() => setFollowUps([]))
          .finally(() => {
            if (!silent) setLoadingFollowUps(false);
          });
      }

      if (res.data?.vitals?.[0] && !dirtyVitalsRef.current) {
        const v = res.data.vitals[0];
        setVitals({
          temperature:
            v.temperature !== undefined && v.temperature !== null
              ? Number(Number(v.temperature).toFixed(1))
              : undefined,
          pulse: v.pulse,
          bpSystolic: v.bpSystolic,
          bpDiastolic: v.bpDiastolic,
          respiratoryRate: v.respiratoryRate,
          spo2: v.spo2,
          spo2Scale: v.spo2Scale === 'SCALE_2' ? 'SCALE_2' : 'SCALE_1',
          onOxygen: Boolean(v.onOxygen),
          consciousness: v.consciousness || 'ALERT',
          height: v.height,
          weight: v.weight,
        });
        dirtyVitalsRef.current = false;
        setDirtyVitals(false);
      }

      const rawCh = res.data?.clinicalHistory;
      const ch = Array.isArray(rawCh) ? rawCh[0] || null : rawCh || null;
      const latestExam = res.data?.examinations?.[0];
      const latestPlan = (res.data?.notes || []).find(
        (n: any) => n.noteType === 'ASSESSMENT_PLAN'
      );
      if ((ch || latestExam || latestPlan) && !dirtySoapRef.current) {
        setSoap((prev) => ({
          chiefComplaint: ch?.chiefComplaint || prev.chiefComplaint || '',
          historyOfPresent: ch?.historyOfPresent || prev.historyOfPresent || '',
          pastMedical: ch?.pastMedical || prev.pastMedical || '',
          pastSurgical: ch?.pastSurgical || prev.pastSurgical || '',
          examinationFindings: latestExam?.findings || prev.examinationFindings || '',
          assessmentPlan: latestPlan?.content || prev.assessmentPlan || '',
        }));
        dirtySoapRef.current = false;
        setDirtySoap(false);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load consultation encounter');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [encounterId, rxDraftStorageKey]);

  useEffect(() => {
    loadEncounter();
  }, [loadEncounter]);

  // Persist unsaved prescription draft in localStorage until signed or encounter closed
  useEffect(() => {
    if (!rxDraftHydratedRef.current || typeof window === 'undefined') return;
    const encClosed = encounter?.status === 'COMPLETED' || encounter?.status === 'CANCELLED';
    try {
      if (encClosed || prescriptionItems.length === 0) {
        window.localStorage.removeItem(rxDraftStorageKey);
      } else {
        window.localStorage.setItem(rxDraftStorageKey, JSON.stringify(prescriptionItems));
      }
    } catch {
      // ignore storage errors
    }
  }, [prescriptionItems, encounter?.status, rxDraftStorageKey]);

  // Live drug-allergy interaction check
  useEffect(() => {
    if (!encounter?.patient?.allergies) return;
    const activeAllergens = (encounter.patient.allergies as any[])
      .filter((a) => a.status === 'ACTIVE')
      .map((a) => a.allergen.toLowerCase());

    let warning: string | null = null;
    for (const item of prescriptionItems) {
      const medName = `${item.medicationName} ${item.genericName ?? ''}`.trim().toLowerCase();
      for (const allergen of activeAllergens) {
        if (
          medName.includes(allergen) ||
          (allergen.includes('penicillin') && medName.includes('amox'))
        ) {
          warning = `CRITICAL ALLERGY CONFLICT: Patient is allergic to "${allergen}". Prescribed "${item.medicationName}" carries cross-reactivity risk!`;
          break;
        }
      }
      if (warning) break;
    }
    setAllergyConflictWarning(warning);
  }, [prescriptionItems, encounter]);

  const isClosed =
    encounter?.status === 'COMPLETED' || encounter?.status === 'CANCELLED';

  const handleSaveVitals = async () => {
    if (savingVitals || isClosed || !canRecordVitals) return;
    setFeedback(null);
    if (
      vitals.bpSystolic === undefined ||
      vitals.bpDiastolic === undefined ||
      vitals.pulse === undefined ||
      vitals.temperature === undefined ||
      vitals.spo2 === undefined ||
      vitals.respiratoryRate === undefined
    ) {
      setFeedback({
        type: 'error',
        message: 'Enter all required vitals (BP Systolic, BP Diastolic, Pulse, Temperature, SpO2, Resp. Rate) before saving.',
      });
      return;
    }
    if (vitals.temperature !== undefined && vitals.temperature > 45) {
      setFeedback({
        type: 'error',
        message: 'Temperature looks above 45 °C — please enter temperature in °C (e.g. 37.0 to 40.5).',
      });
      return;
    }
    try {
      setSavingVitals(true);
      const vitalsRes = await opdApi.recordVitals(encounterId, vitals);
      dirtyVitalsRef.current = false;
      setDirtyVitals(false);
      try { sessionStorage.removeItem(vitalsDraftKey); } catch {}
      if (vitalsRes?.data) {
        setEncounter((prev: any) =>
          prev
            ? {
                ...prev,
                vitals: [vitalsRes.data, ...(prev.vitals || [])],
                latestVitalsNews2: vitalsRes.data.news2 || prev.latestVitalsNews2,
              }
            : prev
        );
      }
      const savedNews2 = vitalsRes?.data?.news2;
      setFeedback({
        type: savedNews2?.risk === 'HIGH' ? 'error' : 'success',
        message: savedNews2
          ? `Vitals saved — NEWS2 ${savedNews2.score} (${savedNews2.risk}${savedNews2.redFlag ? ' RED FLAG' : ''}). ${savedNews2.escalationAlert}`
          : 'Vitals saved successfully.',
      });
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('hms:refresh-badges'));
      void loadEncounter(true);
    } catch (err: any) {
      setFeedback({ type: 'error', message: `Failed to save vitals: ${err.message}` });
    } finally {
      setSavingVitals(false);
    }
  };

  const handleSaveSoap = async () => {
    if (savingSoap || isClosed || !canConsult) return;
    setFeedback(null);
    if (
      !soap.chiefComplaint.trim() &&
      !soap.historyOfPresent.trim() &&
      !soap.pastMedical.trim() &&
      !soap.examinationFindings.trim() &&
      !soap.assessmentPlan.trim()
    ) {
      setFeedback({ type: 'error', message: 'Enter at least one SOAP clinical note before saving.' });
      return;
    }
    try {
      setSavingSoap(true);
      const saveRes = await opdApi.recordSoap(encounterId, soap);
      dirtySoapRef.current = false;
      setDirtySoap(false);
      try { sessionStorage.removeItem(soapDraftKey); } catch {}
      if (saveRes?.data) {
        setEncounter((prev: any) =>
          prev
            ? {
                ...prev,
                clinicalHistory: {
                  ...(prev.clinicalHistory || {}),
                  chiefComplaint: saveRes.data.chiefComplaint ?? soap.chiefComplaint,
                  historyOfPresent: saveRes.data.historyOfPresent ?? soap.historyOfPresent,
                  pastMedical: saveRes.data.pastMedical ?? soap.pastMedical,
                  pastSurgical: saveRes.data.pastSurgical ?? soap.pastSurgical,
                },
                ...(saveRes.data.examination
                  ? { examinations: [saveRes.data.examination, ...(prev.examinations || [])] }
                  : {}),
                ...(saveRes.data.planNote
                  ? { notes: [saveRes.data.planNote, ...(prev.notes || [])] }
                  : {}),
              }
            : prev
        );
      }
      setFeedback({ type: 'success', message: 'Clinical SOAP notes saved successfully.' });
      void loadEncounter(true);
    } catch (err: any) {
      setFeedback({ type: 'error', message: `Failed to save SOAP notes: ${err.message}` });
    } finally {
      setSavingSoap(false);
    }
  };

  const handleAddDiagnosis = async () => {
    if (savingDiagnosis || isClosed || !canConsult) return;
    setFeedback(null);
    if (!diagnosis.description.trim()) {
      setFeedback({ type: 'error', message: 'Diagnosis description is required.' });
      return;
    }
    try {
      setSavingDiagnosis(true);
      const diagRes = await opdApi.addDiagnosis(encounterId, {
        ...diagnosis,
        diagnosisCode: diagnosis.diagnosisCode.trim() || undefined,
        description: diagnosis.description.trim(),
      });
      if (diagRes?.data) {
        setEncounter((prev: any) =>
          prev ? { ...prev, diagnoses: [diagRes.data, ...(prev.diagnoses || [])] } : prev
        );
      }
      setDiagnosis({ diagnosisCode: '', description: '', type: 'PRIMARY' });
      setDirtyDiagnosis(false);
      setFeedback({ type: 'success', message: 'Diagnosis documented.' });
      void loadEncounter(true);
    } catch (err: any) {
      setFeedback({ type: 'error', message: `Failed to add diagnosis: ${err.message}` });
    } finally {
      setSavingDiagnosis(false);
    }
  };

  const handleCreateFollowUp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingFollowUp) return;
    setFollowUpError(null);
    setFollowUpSuccess(null);

    const normalizedFollowUpDate = parseDateInputIN(followUpForm.followUpDate);
    if (followUpDateError || !normalizedFollowUpDate) {
      setFollowUpError(followUpDateError || 'Please enter a valid follow-up date (DD/MM/YYYY or YYYY-MM-DD).');
      return;
    }
    if (!followUpForm.reason.trim()) {
      setFollowUpError('Please enter a follow-up reason.');
      return;
    }

    try {
      setSavingFollowUp(true);
      const instrText = followUpForm.instructions.trim();
      const fullInstructions =
        followUpForm.visitMode === 'VIDEO'
          ? `[Video Consultation]${instrText ? ` ${instrText}` : ''}`
          : instrText || undefined;
      await opdApi.createFollowUp(encounterId, {
        followUpDate: new Date(`${normalizedFollowUpDate}T09:00:00+05:30`).toISOString(),
        reason: followUpForm.reason.trim(),
        instructions: fullInstructions,
      });
      setFollowUpForm({ followUpDate: '', reason: '', instructions: '', visitMode: 'IN_PERSON' });
      setFollowUpSuccess(
        followUpForm.visitMode === 'VIDEO'
          ? 'Video follow-up scheduled successfully.'
          : 'Follow-up visit scheduled successfully.'
      );
      if (encounter?.patientId) {
        const fuRes = await opdApi.getFollowUps({ patientId: encounter.patientId });
        setFollowUps(fuRes?.data || []);
      }
    } catch (err: any) {
      setFollowUpError(err.message || 'Failed to schedule follow-up');
    } finally {
      setSavingFollowUp(false);
    }
  };

  const handlePrintSummary = async () => {
    if (printingSummary) return;
    const win = window.open('', '_blank', 'width=900,height=700');
    if (!win) {
      setFeedback({ type: 'error', message: 'Popup blocked. Please allow popups to print.' });
      return;
    }
    win.document.open();
    win.document.write('<p style="font-family:Arial,sans-serif;padding:24px;">Loading prescription &amp; summary...</p>');
    win.document.close();
    setPrintingSummary(true);
    try {
      const res = await opdApi.getPrintSummary(encounterId);
      const r: any = (res as any)?.printableReport || res?.data || {};
      const esc = (v: any) =>
        String(v ?? '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;');
      const rawPrescriptions =
        Array.isArray(r.prescriptions) && r.prescriptions.length > 0
          ? r.prescriptions
          : encounter?.prescriptions || [];
      const rxItemsRaw = rawPrescriptions.flatMap((p: any) =>
        Array.isArray(p?.items) ? p.items : p ? [p] : []
      );
      const seenRxKeys = new Set<string>();
      const rxItems = rxItemsRaw.filter((it: any) => {
        const key = it.id
          ? `id:${it.id}`
          : `${String(it.medicationName || it.drugName || '').toLowerCase()}|${String(it.dosage || '').toLowerCase()}|${String(it.frequency || '').toUpperCase()}`;
        if (seenRxKeys.has(key)) return false;
        seenRxKeys.add(key);
        return true;
      });
      const rxRows = rxItems
        .map((it: any, idx: number) => {
          const medLabel = `${it.medicationName || it.drugName || it.medicineName || 'Medication'}${
            it.strength && !String(it.medicationName || '').toLowerCase().includes(String(it.strength).toLowerCase())
              ? ` ${it.strength}`
              : ''
          }`;
          const timingLabel = it.timing ? String(it.timing).replace(/_/g, ' ') : '—';
          return `<tr>
            <td>${idx + 1}</td>
            <td><strong>${esc(medLabel)}</strong></td>
            <td>${esc(it.dosage || '—')}</td>
            <td>${esc(it.route || 'ORAL')}</td>
            <td>${esc(it.frequency || '—')}</td>
            <td>${esc(timingLabel)}</td>
            <td>${esc(it.duration || '—')}</td>
            <td>${esc(it.quantity ?? '—')}</td>
            <td>${esc(it.instructions || '—')}</td>
          </tr>`;
        })
        .join('');
      const diagRows = (r.diagnoses || encounter?.diagnoses || [])
        .map((d: any) => `<li>${esc(d.description)} ${d.icdCode || d.diagnosisCode ? `(${esc(d.icdCode || d.diagnosisCode)})` : ''}</li>`)
        .join('');
      const invRows = (r.investigations || encounter?.investigations?.flatMap((i: any) => i.items || []) || [])
        .map((inv: any) => `<li>${esc(inv.testName || inv.name || inv.service?.name || 'Investigation')}${inv.category ? ` [${esc(inv.category)}]` : ''}</li>`)
        .join('');
      const ch = r.clinicalHistory || savedClinicalHistory || soap;
      const latestExamFinding =
        r.examinations?.[0]?.findings || encounter?.examinations?.[0]?.findings || soap.examinationFindings || '';
      const assessmentNote =
        (r.notes || encounter?.notes || []).find((n: any) => n.noteType === 'ASSESSMENT_PLAN')?.content ||
        soap.assessmentPlan ||
        '';
      const rVitals = Array.isArray(r.vitals) ? r.vitals[0] : r.vitals;
      const v = rVitals || encounter?.vitals?.[0] || null;
      const isDraftPrint = (r.status || encounter?.status) !== 'COMPLETED';
      const computePrintNews2 = (vit: any): number | null => {
        if (!vit) return null;
        let score = 0;
        const rr = Number(vit.respiratoryRate);
        if (Number.isFinite(rr) && rr > 0) {
          if (rr <= 8 || rr >= 25) score += 3;
          else if (rr >= 21) score += 2;
          else if (rr <= 11) score += 1;
        }
        const spo2 = Number(vit.spo2);
        if (Number.isFinite(spo2) && spo2 > 0) {
          if (spo2 <= 91) score += 3;
          else if (spo2 <= 93) score += 2;
          else if (spo2 <= 95) score += 1;
        }
        const sbp = Number(vit.bpSystolic);
        if (Number.isFinite(sbp) && sbp > 0) {
          if (sbp <= 90 || sbp >= 220) score += 3;
          else if (sbp <= 100) score += 2;
          else if (sbp <= 110) score += 1;
        }
        const hr = Number(vit.pulse ?? vit.pulseRate ?? vit.heartRate);
        if (Number.isFinite(hr) && hr > 0) {
          if (hr <= 40 || hr >= 131) score += 3;
          else if (hr >= 111) score += 2;
          else if (hr <= 50 || hr >= 91) score += 1;
        }
        const temp = Number(vit.temperature);
        if (Number.isFinite(temp) && temp > 0) {
          if (temp <= 35.0) score += 3;
          else if (temp >= 39.1) score += 2;
          else if (temp <= 36.0 || temp >= 38.1) score += 1;
        }
        return score;
      };
      const printNews2 = computePrintNews2(v);
      const vitalParts = v
        ? [
            v.bpSystolic && v.bpDiastolic ? `BP ${v.bpSystolic}/${v.bpDiastolic} mmHg` : null,
            v.pulse ? `PR ${v.pulse} bpm` : null,
            v.temperature ? `Temp ${Number(v.temperature).toFixed(1)} °C` : null,
            v.spo2 ? `SpO2 ${v.spo2}%` : null,
            v.respiratoryRate ? `RR ${v.respiratoryRate}/min` : null,
            v.weight ? `Wt ${v.weight} kg` : null,
            printNews2 !== null ? `NEWS2: ${printNews2} (${printNews2 >= 7 ? 'HIGH' : printNews2 >= 5 ? 'MEDIUM' : 'LOW'})` : null,
          ].filter(Boolean)
        : [];
      const activeAllergies: string[] =
        r.patient?.allergies ||
        (encounter?.patient?.allergies || []).filter((a: any) => a.status === 'ACTIVE').map((a: any) => a.allergen);
      const nextFu = (r.followUps || followUps || [])[0];
      const clinicTitle = [r.clinic?.hospitalName || hospitalName, r.clinic?.branchName].filter(Boolean).join(' · ');
      const clinicDept = r.clinic?.department || encounter?.department?.name || 'Outpatient Department';
      const patientName = r.patient?.name || r.patientName || encounter?.patientBanner?.name || '';
      const patientMrn = r.patient?.mrn || r.mrn || encounter?.patientBanner?.mrn || '';
      const patientAge = r.patient?.age ?? encounter?.patientBanner?.age;
      const patientDemographics = [
        patientAge !== null && patientAge !== undefined ? `${patientAge} yrs` : null,
        r.patient?.gender || encounter?.patient?.gender,
        r.patient?.mobile || encounter?.patient?.mobile ? `Mob: ${r.patient?.mobile || encounter?.patient?.mobile}` : null,
        r.patient?.bloodGroup ? `BG: ${r.patient.bloodGroup}` : null,
      ]
        .filter(Boolean)
        .join(' · ');
      const doctorName =
        r.doctor?.name ||
        r.doctorName ||
        (encounter?.doctor?.user
          ? `Dr. ${encounter.doctor.user.firstName || ''} ${encounter.doctor.user.lastName || ''}`.trim()
          : 'Attending Physician');
      const doctorMeta = [
        r.doctor?.specialization || encounter?.doctor?.specialization,
        r.doctor?.licenseNumber ? `Reg: ${r.doctor.licenseNumber}` : null,
      ]
        .filter(Boolean)
        .join(' · ');
      const consultDate = r.consultationDate ? formatDateIN(new Date(r.consultationDate)) : formatDateIN(new Date());
      win.document.open();
      win.document.write(`<!doctype html><html><head><title>OPD Prescription & Summary</title>
        <style>body{font-family:Arial,sans-serif;padding:24px;color:black;font-size:12px}h1{margin:0;font-size:18px}h2{margin:14px 0 6px;font-size:13px;border-bottom:1px solid lightgray;padding-bottom:3px}.header{border-bottom:2px solid black;padding-bottom:10px;margin-bottom:12px;display:flex;justify-content:space-between;align-items:flex-end}.meta{font-size:12px;color:dimgray;background:whitesmoke;border:1px solid lightgray;padding:8px 10px;border-radius:4px;margin-bottom:12px;line-height:1.6}table{width:100%;border-collapse:collapse;margin-top:6px}th,td{border:1px solid silver;padding:6px 8px;font-size:11px;text-align:left}th{background:whitesmoke}.allergy{color:darkred;font-weight:bold;margin-top:4px}ul{margin:4px 0 8px 18px;padding:0}.sig{margin-top:28px;text-align:right;font-size:12px}</style>
        </head><body>
        ${isDraftPrint ? '<div style="background:#fef3c7;color:#92400e;border:1px solid #f59e0b;padding:6px 10px;border-radius:4px;font-weight:bold;text-align:center;margin-bottom:10px;">DRAFT — IN-PROGRESS CONSULTATION (NOT FINALIZED)</div>' : ''}
        <div class="header">
          <div>
            <h1>${esc(clinicTitle || 'OPD Consultation & Prescription')}</h1>
            <div style="color:dimgray;margin-top:2px">${esc(clinicDept)}</div>
            ${r.clinic?.address ? `<div style="color:dimgray;font-size:11px">${esc(r.clinic.address)}</div>` : ''}
            ${r.clinic?.gstin ? `<div style="color:dimgray;font-size:11px"><strong>GSTIN:</strong> ${esc(r.clinic.gstin)}</div>` : ''}
          </div>
          <div style="text-align:right">
            <strong>${esc(doctorName)}</strong>${doctorMeta ? `<div style="color:dimgray">${esc(doctorMeta)}</div>` : ''}
            <div><strong>Date:</strong> ${esc(consultDate)}</div>
            ${r.consultationFee ? `<div><strong>Consultation Fee:</strong> ₹${Number(r.consultationFee).toFixed(2)}</div>` : ''}
          </div>
        </div>
        <div class="meta">
          <div><strong>Patient:</strong> ${esc(patientName)} (${esc(patientMrn)}) ${patientDemographics ? `&nbsp;|&nbsp; ${esc(patientDemographics)}` : ''}</div>
          ${vitalParts.length > 0 ? `<div><strong>Vitals:</strong> ${esc(vitalParts.join(' · '))}</div>` : ''}
          ${activeAllergies.length > 0 ? `<div class="allergy">Known Allergies: ${esc(activeAllergies.join(', '))}</div>` : ''}
        </div>
        ${ch?.chiefComplaint || ch?.historyOfPresent || latestExamFinding || assessmentNote ? `
          <h2>Clinical Summary</h2>
          ${ch?.chiefComplaint ? `<p><strong>Chief Complaint:</strong> ${esc(ch.chiefComplaint)}</p>` : ''}
          ${ch?.historyOfPresent ? `<p><strong>History:</strong> ${esc(ch.historyOfPresent)}</p>` : ''}
          ${latestExamFinding ? `<p><strong>Examination:</strong> ${esc(latestExamFinding)}</p>` : ''}
          ${assessmentNote ? `<p><strong>Assessment &amp; Plan:</strong> ${esc(assessmentNote)}</p>` : ''}
        ` : ''}
        ${diagRows ? `<h2>Diagnoses</h2><ul>${diagRows}</ul>` : ''}
        <h2>Rx · Prescriptions</h2>
        ${rxRows ? `<table><thead><tr><th>#</th><th>Medicine</th><th>Dosage</th><th>Route</th><th>Frequency</th><th>Timing</th><th>Duration</th><th>Qty</th><th>Instructions</th></tr></thead><tbody>${rxRows}</tbody></table>` : '<p>No medicines prescribed.</p>'}
        ${invRows ? `<h2>Ordered Investigations</h2><ul>${invRows}</ul>` : ''}
        ${nextFu ? `<h2>Follow-up Plan</h2><p>Next Visit: <strong>${esc(formatDateIN(nextFu.followUpDate))}</strong>${nextFu.reason ? ` — ${esc(nextFu.reason)}` : ''}${nextFu.instructions ? ` (${esc(nextFu.instructions)})` : ''}</p>` : ''}
        <div class="sig"><div>__________________________</div><div><strong>${esc(doctorName)}</strong></div></div>
        <script>window.onload=function(){window.print();}</script></body></html>`);
      win.document.close();
    } catch (err: any) {
      const msg = err?.message || 'Failed to load printable summary';
      setFeedback({ type: 'error', message: msg });
      try {
        win.document.open();
        win.document.write(`<p style="font-family:Arial,sans-serif;padding:24px;color:firebrick;">${msg}</p>`);
        win.document.close();
      } catch {}
    } finally {
      setPrintingSummary(false);
    }
  };

  const handleCreateReferral = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingReferral || isClosed || !referralForm.reason.trim()) return;
    setSavingReferral(true);
    setFeedback(null);
    try {
      await opdApi.createReferral(encounterId, {
        referralType: referralForm.referralType,
        toExternalFacility: referralForm.toExternalFacility.trim() || undefined,
        reason: referralForm.reason.trim(),
        notes: referralForm.notes.trim() || undefined,
      });
      setReferralForm({ referralType: 'INTERNAL', toExternalFacility: '', reason: '', notes: '' });
      setFeedback({ type: 'success', message: 'Referral recorded.' });
      await loadEncounter(true);
    } catch (err: any) {
      setFeedback({ type: 'error', message: err?.message || 'Failed to record referral' });
    } finally {
      setSavingReferral(false);
    }
  };

  const handleCreateAdmissionAdvice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingAdmissionAdvice || isClosed || !admissionForm.reason.trim()) return;
    setSavingAdmissionAdvice(true);
    setFeedback(null);
    try {
      await opdApi.createAdmissionAdvice(encounterId, {
        wardType: admissionForm.wardType.trim() || 'General Ward',
        priority: admissionForm.priority,
        reason: admissionForm.reason.trim(),
        estimatedDays: admissionForm.estimatedDays ? Number(admissionForm.estimatedDays) : undefined,
        notes: admissionForm.notes.trim() || undefined,
      });
      setAdmissionForm({ wardType: 'General Ward', priority: 'ROUTINE', reason: '', estimatedDays: '', notes: '' });
      setFeedback({ type: 'success', message: 'Admission advice saved.' });
      await loadEncounter(true);
    } catch (err: any) {
      setFeedback({ type: 'error', message: err?.message || 'Failed to save admission advice' });
    } finally {
      setSavingAdmissionAdvice(false);
    }
  };

  const hasIncompleteRx = prescriptionItems.some(
    (item) => getMissingRxFields(item).length > 0
  );
  const hasUncheckedRx = prescriptionItems.some(rxNeedsCheck);

  const handleSavePrescription = async () => {
    if (savingPrescription || isClosed) return;
    setFeedback(null);
    if (prescriptionItems.length === 0) {
      setFeedback({ type: 'error', message: 'Add at least one medicine before signing.' });
      return;
    }
    if (hasIncompleteRx) {
      setFeedback({
        type: 'error',
        message: 'Please complete all required medicine fields (Name, Dosage, Route, Frequency, Duration) before signing.',
      });
      return;
    }
    if (hasUncheckedRx) {
      setFeedback({
        type: 'error',
        message: 'Some dictated medicines were not clear. Check each marked line and press "Checked, it is correct" before signing.',
      });
      return;
    }
    if ((overrideAllergyAlerts || overrideDuplicateAlerts) && overrideRationale.trim().length < 5) {
      setFeedback({
        type: 'error',
        message: 'Please enter a clinical benefit/risk rationale (at least 5 characters) for the safety override.',
      });
      return;
    }
    try {
      setSavingPrescription(true);
      setAllergyConflictWarning(null);
      setDuplicateWarning(null);
      const rxRes = await opdApi.createPrescription(encounterId, {
        items: prescriptionItems.map((item) => ({
          medicationName: item.medicationName,
          genericName: item.genericName,
          strength: item.strength || undefined,
          dosage: item.dosage,
          route: item.route || undefined,
          frequency: item.frequency,
          duration: item.duration,
          durationDays: item.durationDays,
          quantity: item.quantity,
          timing: item.timing || undefined,
          instructions: item.instructions || undefined,
        })),
        overrideAllergyAlerts,
        overrideDuplicateAlerts,
        overrideRationale:
          overrideAllergyAlerts || overrideDuplicateAlerts ? overrideRationale.trim() : undefined,
      });
      if (rxRes?.data) {
        setEncounter((prev: any) =>
          prev
            ? {
                ...prev,
                prescriptions: [
                  rxRes.data,
                  ...(prev.prescriptions || []).filter((p: any) => p.id !== rxRes.data.id),
                ],
              }
            : prev
        );
      }
      setOverrideAllergyAlerts(false);
      setOverrideDuplicateAlerts(false);
      setOverrideRationale('');
      setAllergyConflictWarning(null);
      setDuplicateWarning(null);
      setPrescriptionItems([]);
      if (typeof window !== 'undefined') {
        try {
          window.localStorage.removeItem(rxDraftStorageKey);
        } catch {
          // ignore
        }
      }
      setFeedback({ type: 'success', message: 'Prescription signed and sent to pharmacy queue.' });
      await loadEncounter(true);
    } catch (err: any) {
      if (err?.code === 'DRUG_ALLERGY_CONFLICT') {
        setAllergyConflictWarning(err.message);
      } else if (err?.code === 'DUPLICATE_MEDICATION_CONFLICT') {
        setDuplicateWarning(err.message);
      } else {
        setFeedback({ type: 'error', message: `Prescription failed: ${err.message}` });
      }
    } finally {
      setSavingPrescription(false);
    }
  };

  const handleAddAmendment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingAmendment || encounter?.status !== 'COMPLETED') return;
    setFeedback(null);
    if (amendmentReason.trim().length < 5 || amendmentContent.trim().length < 3) {
      setFeedback({
        type: 'error',
        message: 'Amendment reason (min 5 chars) and content (min 3 chars) are required.',
      });
      return;
    }
    try {
      setSavingAmendment(true);
      await opdApi.addAmendment(encounterId, {
        section: amendmentSection,
        reason: amendmentReason.trim(),
        content: amendmentContent.trim(),
      });
      setAmendmentReason('');
      setAmendmentContent('');
      setFeedback({ type: 'success', message: 'Clinical amendment recorded with audit trail.' });
      await loadEncounter(true);
    } catch (err: any) {
      setFeedback({ type: 'error', message: `Amendment failed: ${err.message}` });
    } finally {
      setSavingAmendment(false);
    }
  };

  const handleCloseEncounter = async () => {
    if (closingEncounter || isClosed) return;
    setFeedback(null);
    setCloseValidationError(null);
    const hasSubjective = Boolean(
      soap.chiefComplaint.trim() ||
        savedClinicalHistory?.chiefComplaint?.trim()
    );
    if (!hasSubjective && !confirmWithoutSubjective) {
      setCloseValidationError(
        'Subjective (Chief Complaint) is empty. Please enter Subjective notes or check the confirmation box below to complete anyway.'
      );
      return;
    }
    if (prescriptionItems.length > 0 && canPrescribe) {
      // Closing signs pending drafts by itself. Dictated medicines must never be sent that way.
      if (prescriptionItems.some((item) => item.fromVoice)) {
        setCloseValidationError(
          'Dictated medicine(s) in the E-Prescription panel are not signed yet. Check them and press "Sign & Transmit E-Prescription", or remove them, before completing.'
        );
        return;
      }
      if (hasIncompleteRx) {
        setCloseValidationError(
          'You have incomplete draft medicine(s) in the E-Prescription panel. Complete all required fields (Name, Dosage, Route, Frequency, Duration) or remove them before completing.'
        );
        return;
      }
      if ((overrideAllergyAlerts || overrideDuplicateAlerts) && overrideRationale.trim().length < 5) {
        setCloseValidationError(
          'Please enter a clinical benefit/risk rationale (at least 5 characters) for your prescription override before completing.'
        );
        return;
      }
    }
    try {
      setClosingEncounter(true);
      if (dirtyVitalsRef.current && canRecordVitals) {
        const hasAnyVital = Object.values(vitals).some((v) => v !== undefined && v !== null);
        if (hasAnyVital) {
          await opdApi.recordVitals(encounterId, vitals);
          dirtyVitalsRef.current = false;
          setDirtyVitals(false);
        }
      }
      if (dirtySoapRef.current && canConsult) {
        const hasAnySoap =
          soap.chiefComplaint.trim() ||
          soap.historyOfPresent.trim() ||
          soap.pastMedical.trim() ||
          soap.examinationFindings.trim() ||
          soap.assessmentPlan.trim();
        if (hasAnySoap) {
          await opdApi.recordSoap(encounterId, soap);
          dirtySoapRef.current = false;
          setDirtySoap(false);
        }
      }
      // Auto-sign & transmit any pending draft prescription items instead of discarding them on encounter close
      if (prescriptionItems.length > 0 && canPrescribe) {
        try {
          const rxRes = await opdApi.createPrescription(encounterId, {
            items: prescriptionItems.map((item) => ({
              medicationName: item.medicationName,
              strength: item.strength || undefined,
              dosage: item.dosage,
              route: item.route || undefined,
              frequency: item.frequency,
              duration: item.duration,
              durationDays: item.durationDays,
              quantity: item.quantity,
              timing: item.timing || undefined,
              instructions: item.instructions || undefined,
            })),
            overrideAllergyAlerts,
            overrideDuplicateAlerts,
            overrideRationale:
              overrideAllergyAlerts || overrideDuplicateAlerts ? overrideRationale.trim() : undefined,
          });
          if (rxRes?.data) {
            setEncounter((prev: any) =>
              prev
                ? {
                    ...prev,
                    prescriptions: [
                      rxRes.data,
                      ...(prev.prescriptions || []).filter((p: any) => p.id !== rxRes.data.id),
                    ],
                  }
                : prev
            );
          }
          setPrescriptionItems([]);
          setOverrideAllergyAlerts(false);
          setOverrideDuplicateAlerts(false);
          setOverrideRationale('');
          if (typeof window !== 'undefined') {
            try {
              window.localStorage.removeItem(rxDraftStorageKey);
            } catch {
              // ignore
            }
          }
        } catch (rxErr: any) {
          if (rxErr?.code === 'DRUG_ALLERGY_CONFLICT') {
            setAllergyConflictWarning(rxErr.message);
          } else if (rxErr?.code === 'DUPLICATE_MEDICATION_CONFLICT') {
            setDuplicateWarning(rxErr.message);
          }
          setCloseValidationError(rxErr?.message || 'Could not sign draft prescription before completing consultation.');
          return;
        }
      }
      const closeRes = await opdApi.closeEncounter(encounterId);
      if (closeRes?.data) {
        setEncounter((prev: any) =>
          prev ? { ...prev, ...closeRes.data, status: closeRes.data.status || 'COMPLETED' } : prev
        );
      }
      setIsCloseDialogOpen(false);
      setFeedback({
        type: 'success',
        message: 'Encounter completed and locked. Consultation charges captured.',
      });
      await loadEncounter(true);
    } catch (err: any) {
      setIsCloseDialogOpen(false);
      setFeedback({ type: 'error', message: `Failed to close encounter: ${err.message}` });
    } finally {
      setClosingEncounter(false);
    }
  };

  const handleReopenEncounter = async () => {
    if (reopeningEncounter || encounter?.status !== 'COMPLETED') return;
    setFeedback(null);
    try {
      setReopeningEncounter(true);
      const res = await opdApi.reopenEncounter(encounterId, 'Reopened by clinician from consultation workspace');
      if (res?.data) {
        setEncounter((prev: any) => (prev ? { ...prev, ...res.data, status: 'IN_PROGRESS' } : prev));
      }
      setFeedback({ type: 'success', message: 'Consultation reopened. Clinical editing is unlocked.' });
      await loadEncounter(true);
    } catch (err: any) {
      setFeedback({ type: 'error', message: `Failed to reopen encounter: ${err.message}` });
    } finally {
      setReopeningEncounter(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <Skeleton height={120} className="w-full" />
        <Skeleton height={200} className="w-full" />
      </div>
    );
  }

  if (error || !encounter) {
    return (
      <ErrorState
        title="Consultation Record Unavailable"
        message={error || 'Could not load encounter'}
        onRetry={loadEncounter}
      />
    );
  }

  const rawClinicalHistory = encounter.clinicalHistory;
  const savedClinicalHistory = Array.isArray(rawClinicalHistory)
    ? rawClinicalHistory[0] || null
    : rawClinicalHistory || null;
  const hasSavedSoap = Boolean(
    savedClinicalHistory &&
      (savedClinicalHistory.chiefComplaint ||
        savedClinicalHistory.historyOfPresent ||
        savedClinicalHistory.pastMedical ||
        savedClinicalHistory.pastSurgical)
  );

  const pb = encounter.patientBanner;
  const resolvedPatientName =
    pb?.name && !pb.name.includes('${')
      ? pb.name
      : `${encounter.patient?.firstName || ''} ${encounter.patient?.lastName || ''}`.trim();
  const bannerData = pb
    ? {
        id: pb.id || pb.patientId || encounter.patientId,
        mrn: pb.mrn,
        name: resolvedPatientName,
        gender: pb.gender,
        ageYears: pb.age,
        mobile: maskPhoneIN(pb.mobile || encounter.patient?.mobile, '') || undefined,
        bloodGroup:
          formatBloodGroup(
            pb.bloodGroup && pb.bloodGroup !== 'Unknown'
              ? pb.bloodGroup
              : encounter.patient?.bloodGroup,
            'Unknown'
          ),
        allergyStatus: pb.allergyStatus || encounter.patient?.allergyStatus || 'NOT_ASSESSED',
        allergies: (pb.allergies || []).map((sub: string) => ({
          substance: sub,
          severity: 'moderate' as const,
        })),
        alerts: (pb.alerts || []).map((msg: string) => ({
          message: msg,
          level: 'critical' as const,
        })),
      }
    : null;

  return (
    <div className="space-y-6">
      {/* Top Navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href={`/patients/${encounter.patientId}`}
          className="inline-flex items-center text-sm font-medium text-text-muted hover:text-text"
        >
          <ArrowLeft className="w-4 h-4 mr-1.5" />
          Back to Patient 360
        </Link>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={handlePrintSummary} isLoading={printingSummary}>
            <Printer className="w-4 h-4 mr-1.5" />
            Print Rx / Summary
          </Button>
          <Badge
            variant={
              encounter.status === 'COMPLETED'
                ? 'stable'
                : encounter.status === 'CANCELLED'
                ? 'critical'
                : 'warning'
            }
          >
            Consultation {encounter.status}
          </Badge>
          {canUpdateEncounter && encounter.status === 'COMPLETED' && (
            <Button
              variant="outline"
              size="sm"
              onClick={handleReopenEncounter}
              isLoading={reopeningEncounter}
              disabled={reopeningEncounter}
            >
              Reopen Consultation
            </Button>
          )}
          {canUpdateEncounter && (
            <Button
              variant="primary"
              onClick={() => {
                setIsCloseDialogOpen(true);
                loadEncounter(true);
              }}
              isLoading={closingEncounter}
              disabled={isClosed || closingEncounter}
            >
              <CheckCircle2 className="w-4 h-4 mr-1.5" />
              {isClosed ? `Encounter ${encounter.status}` : 'Complete & Close Encounter'}
            </Button>
          )}
        </div>
      </div>

      {!canConsult && (
        <div className="flex items-center gap-2 px-4 py-3 rounded-xl border border-info-border bg-info-bg/50 text-xs text-info-text">
          <Stethoscope className="w-4 h-4 shrink-0" />
          <span>
            {canRecordVitals
              ? 'Triage / Vitals view — you can record and save patient vitals. SOAP notes, diagnoses, prescriptions, and closing consultations require a Doctor role.'
              : 'Supervisory read-only view — recording vitals, SOAP notes, diagnoses, prescriptions, and closing consultations require an authorised clinical role.'}
          </span>
        </div>
      )}

      {isClosed && (
        <div className="flex items-center gap-2 px-4 py-3 rounded-xl border border-border bg-surface-subtle text-xs text-text-muted">
          <CheckCircle2 className="w-4 h-4 text-stable shrink-0" />
          <span>
            This encounter is <strong className="text-text">{encounter.status}</strong> and locked from further clinical edits.
          </span>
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
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-xs font-medium underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Persistent Patient Banner */}
      {bannerData && (
        <PatientBanner
          patient={bannerData}
          className="shadow-sm"
        />
      )}

      {/* Grid: Left Column Clinical Data, Right Column Orders & Prescriptions */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Column (2 Cols) */}
        <div className="lg:col-span-2 space-y-6">
          {/* Vitals Form Card */}
          <div className="bg-surface p-5 rounded-xl border border-border shadow-sm space-y-4">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div className="flex items-center gap-2">
                <h3 className="font-bold text-text text-sm flex items-center gap-2">
                  <Activity className="w-4 h-4 text-info" />
                  Vital Signs &amp; Anthropometry
                </h3>
                {dirtyVitals ? (
                  <Badge variant="warning">Unsaved</Badge>
                ) : encounter.vitals?.length > 0 ? (
                  <Badge variant="stable">Saved</Badge>
                ) : null}
              </div>
              {canRecordVitals && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleSaveVitals}
                  isLoading={savingVitals}
                  disabled={isClosed || savingVitals}
                >
                  Save Vitals
                </Button>
              )}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
              <Input
                label="BP Systolic (mmHg)"
                type="number"
                disabled={isClosed}
                value={vitals.bpSystolic ?? ''}
                onChange={(e) => {
                  setDirtyVitals(true);
                  setVitals({ ...vitals, bpSystolic: e.target.value ? Number(e.target.value) : undefined });
                }}
              />
              <Input
                label="BP Diastolic (mmHg)"
                type="number"
                disabled={isClosed}
                value={vitals.bpDiastolic ?? ''}
                onChange={(e) => {
                  setDirtyVitals(true);
                  setVitals({ ...vitals, bpDiastolic: e.target.value ? Number(e.target.value) : undefined });
                }}
              />
              <Input
                label="Pulse Rate (bpm)"
                type="number"
                disabled={isClosed}
                value={vitals.pulse ?? ''}
                onChange={(e) => {
                  setDirtyVitals(true);
                  setVitals({ ...vitals, pulse: e.target.value ? Number(e.target.value) : undefined });
                }}
              />
              <div>
                <Input
                  label="Temperature (°C) *"
                  type="number"
                  step="0.1"
                  disabled={isClosed || !canRecordVitals}
                  value={vitals.temperature ?? ''}
                  onChange={(e) => {
                    setDirtyVitals(true);
                    setVitals({ ...vitals, temperature: e.target.value ? Number(e.target.value) : undefined });
                  }}
                />
                {vitals.temperature !== undefined && (
                  <p className="text-[11px] text-text-muted mt-1 tabular-nums">
                    {vitals.temperature > 45
                      ? 'Warning: value > 45 — use °C (e.g. 38.5 °C)'
                      : `≈ ${((vitals.temperature * 9) / 5 + 32).toFixed(1)} °F`}
                  </p>
                )}
              </div>
              <Input
                label="SpO2 (%)"
                type="number"
                disabled={isClosed}
                value={vitals.spo2 ?? ''}
                onChange={(e) => {
                  setDirtyVitals(true);
                  setVitals({ ...vitals, spo2: e.target.value ? Number(e.target.value) : undefined });
                }}
              />
              <Input
                label="Resp. Rate (/min)"
                type="number"
                disabled={isClosed}
                value={vitals.respiratoryRate ?? ''}
                onChange={(e) => {
                  setDirtyVitals(true);
                  setVitals({
                    ...vitals,
                    respiratoryRate: e.target.value ? Number(e.target.value) : undefined,
                  });
                }}
              />
              <Input
                label="Height (cm)"
                type="number"
                disabled={isClosed}
                value={vitals.height ?? ''}
                onChange={(e) => {
                  setDirtyVitals(true);
                  setVitals({ ...vitals, height: e.target.value ? Number(e.target.value) : undefined });
                }}
              />
              <Input
                label="Weight (kg)"
                type="number"
                disabled={isClosed}
                value={vitals.weight ?? ''}
                onChange={(e) => {
                  setDirtyVitals(true);
                  setVitals({ ...vitals, weight: e.target.value ? Number(e.target.value) : undefined });
                }}
              />
              <Select
                label="SpO2 Scale"
                disabled={isClosed}
                value={vitals.spo2Scale}
                onChange={(e) => {
                  setDirtyVitals(true);
                  setVitals({ ...vitals, spo2Scale: e.target.value as 'SCALE_1' | 'SCALE_2' });
                }}
                options={[
                  { value: 'SCALE_1', label: 'Scale 1 (Standard)' },
                  { value: 'SCALE_2', label: 'Scale 2 (Hypercapnic)' },
                ]}
              />
              <Select
                label="Consciousness (AVPU)"
                disabled={isClosed}
                value={vitals.consciousness}
                onChange={(e) => {
                  setDirtyVitals(true);
                  setVitals({ ...vitals, consciousness: e.target.value as any });
                }}
                options={[
                  { value: 'ALERT', label: 'Alert (A)' },
                  { value: 'CONFUSION', label: 'New Confusion (C)' },
                  { value: 'VOICE', label: 'Voice (V)' },
                  { value: 'PAIN', label: 'Pain (P)' },
                  { value: 'UNRESPONSIVE', label: 'Unresponsive (U)' },
                ]}
              />
              <label className="flex items-center gap-2 text-xs text-text pt-6 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={isClosed}
                  checked={vitals.onOxygen}
                  onChange={(e) => {
                    setDirtyVitals(true);
                    setVitals({ ...vitals, onOxygen: e.target.checked });
                  }}
                />
                Supplemental O2 (+2)
              </label>
            </div>
            {(() => {
              const hasAny =
                vitals.respiratoryRate !== undefined ||
                vitals.spo2 !== undefined ||
                vitals.bpSystolic !== undefined ||
                vitals.pulse !== undefined ||
                vitals.temperature !== undefined;
              const hasInvalidRange =
                (vitals.respiratoryRate !== undefined && (Number(vitals.respiratoryRate) < 4 || Number(vitals.respiratoryRate) > 80)) ||
                (vitals.spo2 !== undefined && (Number(vitals.spo2) < 30 || Number(vitals.spo2) > 100)) ||
                (vitals.bpSystolic !== undefined && (Number(vitals.bpSystolic) < 30 || Number(vitals.bpSystolic) > 350)) ||
                (vitals.bpDiastolic !== undefined && (Number(vitals.bpDiastolic) < 20 || Number(vitals.bpDiastolic) > 250)) ||
                (vitals.pulse !== undefined && (Number(vitals.pulse) < 20 || Number(vitals.pulse) > 300)) ||
                (vitals.temperature !== undefined && (Number(vitals.temperature) < 25 || Number(vitals.temperature) > 45));
              if (hasInvalidRange) {
                return (
                  <div className="mt-4 p-3 rounded-lg border border-critical-border bg-critical-bg text-critical-text text-xs font-medium">
                    Check vitals — one or more entered values are outside valid clinical range (RR 4–80, SpO2 30–100%, BP 30–350 / 20–250, Pulse 20–300, Temp 25–45 °C).
                  </div>
                );
              }
              const liveOpdNews2 = hasAny
                ? calculateNews2({
                    respRate: vitals.respiratoryRate,
                    spo2: vitals.spo2,
                    spo2Scale: vitals.spo2Scale,
                    onOxygen: vitals.onOxygen,
                    bpSystolic: vitals.bpSystolic,
                    pulse: vitals.pulse,
                    temperature: vitals.temperature,
                    consciousness: vitals.consciousness,
                  })
                : encounter.latestVitalsNews2 || null;
              if (!liveOpdNews2) return null;
              return (
                <div
                  className={`mt-4 p-3 rounded-lg border text-xs flex flex-wrap items-center justify-between gap-2 ${
                    liveOpdNews2.risk === 'HIGH'
                      ? 'bg-critical-bg border-critical-border text-critical-text'
                      : liveOpdNews2.risk === 'MEDIUM'
                        ? 'bg-warning-bg border-warning-border text-warning-text'
                        : 'bg-stable-bg border-stable-border text-stable-text'
                  }`}
                >
                  <div>
                    <span className="font-bold">
                      NEWS2 Score: {liveOpdNews2.score} ({liveOpdNews2.risk}
                      {liveOpdNews2.redFlag ? ' • RED FLAG' : ''})
                    </span>
                    <span className="ml-2">{liveOpdNews2.escalationAlert}</span>
                  </div>
                </div>
              );
            })()}
          </div>

          {/* SOAP Clinical Notes Card */}
          <div className="bg-surface p-5 rounded-xl border border-border shadow-sm space-y-4">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div className="flex items-center gap-2">
                <h3 className="font-bold text-text text-sm flex items-center gap-2">
                  <FileText className="w-4 h-4 text-info" />
                  SOAP Consultation Workspace
                </h3>
                {dirtySoap ? (
                  <Badge variant="warning">Unsaved</Badge>
                ) : encounter.clinicalHistory ? (
                  <Badge variant="stable">Saved</Badge>
                ) : null}
              </div>
              {canConsult && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleSaveSoap}
                  isLoading={savingSoap}
                  disabled={isClosed || savingSoap}
                >
                  Save Notes
                </Button>
              )}
            </div>

            <div className="space-y-4">
              <Textarea
                label="Subjective: Chief Complaint & Symptoms"
                placeholder="Patient presents with persistent cough and fever for 3 days..."
                disabled={isClosed || !canConsult}
                value={soap.chiefComplaint}
                onChange={(e) => {
                  dirtySoapRef.current = true;
                  setDirtySoap(true);
                  setSoap({ ...soap, chiefComplaint: e.target.value });
                }}
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Textarea
                  label="History of Present Illness"
                  placeholder="Onset, duration, severity..."
                  disabled={isClosed || !canConsult}
                  value={soap.historyOfPresent}
                  onChange={(e) => {
                    dirtySoapRef.current = true;
                    setDirtySoap(true);
                    setSoap({ ...soap, historyOfPresent: e.target.value });
                  }}
                />
                <Textarea
                  label="Past Medical / Surgical History"
                  placeholder="Relevant chronic conditions or surgeries..."
                  disabled={isClosed || !canConsult}
                  value={soap.pastMedical}
                  onChange={(e) => {
                    dirtySoapRef.current = true;
                    setDirtySoap(true);
                    setSoap({ ...soap, pastMedical: e.target.value });
                  }}
                />
              </div>
              <Textarea
                label="Objective: Physical Examination Findings"
                placeholder="Chest clear on auscultation. Pharyngeal congestion noted..."
                disabled={isClosed || !canConsult}
                value={soap.examinationFindings}
                onChange={(e) => {
                  dirtySoapRef.current = true;
                  setDirtySoap(true);
                  setSoap({ ...soap, examinationFindings: e.target.value });
                }}
              />
              <Textarea
                label="Assessment & Clinical Management Plan"
                placeholder="Acute upper respiratory tract infection. Advised rest, hydration, and symptomatic pharmacotherapy..."
                disabled={isClosed || !canConsult}
                value={soap.assessmentPlan}
                onChange={(e) => {
                  dirtySoapRef.current = true;
                  setDirtySoap(true);
                  setSoap({ ...soap, assessmentPlan: e.target.value });
                }}
              />
            </div>
          </div>

          {/* Lab and scan orders for this visit */}
          {encounter?.patientId && !isClosed && (
            <OrderTestsPanel
              patientId={encounter.patientId}
              encounterId={encounterId}
              doctorId={encounter.doctorId}
              onOrderPlaced={() => loadEncounter(true)}
            />
          )}
        </div>

        {/* Right Column: Diagnoses, Prescriptions & Follow-up (1 Col) */}
        <div className="lg:col-span-1 space-y-6">
          {/* ICD-10 Diagnoses Card */}
          <div className="bg-surface p-5 rounded-xl border border-border shadow-sm space-y-4">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <h3 className="font-bold text-text text-sm flex items-center gap-2">
                <Stethoscope className="w-4 h-4 text-info" />
                ICD-10 Diagnoses
              </h3>
            </div>

            {encounter.diagnoses?.length > 0 && (
              <div className="space-y-1.5">
                {encounter.diagnoses.map((d: any) => (
                  <div
                    key={d.id}
                    className="p-2.5 bg-surface-subtle border border-border rounded-lg text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono font-bold text-info-text">
                        {d.diagnosisCode}
                      </span>
                      <Badge variant="neutral">{d.type}</Badge>
                    </div>
                    <p className="text-text mt-1 font-medium">{d.description}</p>
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-3 pt-2">
              <Input
                label="ICD Code"
                placeholder="e.g. J06.9"
                disabled={isClosed}
                value={diagnosis.diagnosisCode}
                onChange={(e) => {
                  setDirtyDiagnosis(true);
                  setDiagnosis({ ...diagnosis, diagnosisCode: e.target.value });
                }}
              />
              <Input
                label="Diagnosis Description"
                placeholder="e.g. Acute upper respiratory infection"
                disabled={isClosed}
                value={diagnosis.description}
                onChange={(e) => {
                  setDirtyDiagnosis(true);
                  setDiagnosis({ ...diagnosis, description: e.target.value });
                }}
              />
              {canConsult && (
                <Button
                  variant="outline"
                  size="sm"
                  className="w-full"
                  onClick={handleAddDiagnosis}
                  isLoading={savingDiagnosis}
                  disabled={isClosed || savingDiagnosis}
                >
                  + Add Diagnosis
                </Button>
              )}
            </div>
          </div>

          {/* E-Prescribing & Allergy Check Card */}
          <div className="bg-surface p-5 rounded-xl border border-border shadow-sm space-y-4">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <h3 className="font-bold text-text text-sm flex items-center gap-2">
                <Pill className="w-4 h-4 text-info" />
                E-Prescription &amp; Pharmacy Hook
              </h3>
              {canPrescribe && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isClosed}
                  onClick={() =>
                    setPrescriptionItems((prev) => [
                      ...prev,
                      {
                        medicationName: '',
                        strength: '',
                        dosage: '',
                        route: '',
                        frequency: '',
                        duration: '',
                        timing: '',
                        instructions: '',
                      },
                    ])
                  }
                >
                  <Plus className="w-3.5 h-3.5 mr-1" />
                  Add Medicine
                </Button>
              )}
            </div>

            {/* Allergy Conflict Alert Box */}
            {allergyConflictWarning && (
              <div className="p-3 bg-critical-bg border border-critical-border rounded-xl space-y-2">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-5 h-5 text-critical shrink-0 mt-0.5" />
                  <p className="text-xs font-semibold text-critical-text">
                    {allergyConflictWarning}
                  </p>
                </div>
                <label className="flex items-center gap-2 text-xs text-critical-text cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={overrideAllergyAlerts}
                    onChange={(e) => setOverrideAllergyAlerts(e.target.checked)}
                    className="rounded border-critical-border text-critical focus:ring-critical"
                  />
                  <span>Clinician override with informed benefit/risk rationale</span>
                </label>
                {overrideAllergyAlerts && (
                  <Textarea
                    label="Clinical Benefit / Risk Rationale *"
                    placeholder="Document why this medication is required despite the documented allergy..."
                    value={overrideRationale}
                    onChange={(e) => setOverrideRationale(e.target.value)}
                    rows={2}
                  />
                )}
              </div>
            )}

            {/* Duplicate Medication Alert Box */}
            {duplicateWarning && (
              <div className="p-3 bg-warning-bg border border-warning-border rounded-xl space-y-2">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-5 h-5 text-warning shrink-0 mt-0.5" />
                  <p className="text-xs font-semibold text-warning-text">{duplicateWarning}</p>
                </div>
                <label className="flex items-center gap-2 text-xs text-warning-text cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={overrideDuplicateAlerts}
                    onChange={(e) => setOverrideDuplicateAlerts(e.target.checked)}
                    className="rounded border-warning-border text-warning focus:ring-warning"
                  />
                  <span>Clinician override duplicate medication warning with rationale</span>
                </label>
                {overrideDuplicateAlerts && !allergyConflictWarning && (
                  <Textarea
                    label="Clinical Override Rationale *"
                    placeholder="Document why duplicate therapy is clinically required..."
                    value={overrideRationale}
                    onChange={(e) => setOverrideRationale(e.target.value)}
                    rows={2}
                  />
                )}
              </div>
            )}

            {/* AI Prescription Assistant (voice dictation + photo to Rx) */}
            <AiPrescriptionPanel
              encounterId={encounterId}
              initialVoiceConsent={encounter?.voiceConsent ?? null}
              disabled={isClosed || !canPrescribe}
              onItemsParsed={(parsed: ParsedRxItem[]) => {
                setPrescriptionItems((prev) => [...prev, ...parsed]);
              }}
              onAllergyConflicts={(conflicts, alerts) => {
                setVoiceAllergyConflicts(conflicts);
                setVoiceSttAlerts(alerts);
              }}
            />

            {/* Items List */}
            <div className="space-y-3">
              {prescriptionItems.length === 0 ? (
                <div className="p-4 text-center text-xs text-text-muted border border-dashed border-border rounded-lg">
                  No medicines added yet. Use voice dictation above or click &ldquo;+ Add Medicine&rdquo;.
                </div>
              ) : (
                prescriptionItems.map((item, idx) => {
                  const missing = getMissingRxFields(item);
                  const status = rowStatus(item, voiceAllergyConflicts, voiceSttAlerts);
                  const statusConfig: Record<string, { bg: string; border: string; badge: string; label: string }> = {
                    green: { bg: 'bg-success-bg/20', border: 'border-success-border', badge: 'success', label: 'Complete' },
                    amber: { bg: 'bg-warning-bg/30', border: 'border-warning-border', badge: 'warning', label: 'Incomplete' },
                    red: { bg: 'bg-critical-bg/20', border: 'border-critical-border', badge: 'critical', label: 'Clinical Alert' },
                  };
                  const cfg = statusConfig[status];
                  return (
                    <div
                      key={idx}
                      className={`p-3 border rounded-lg space-y-2 text-xs ${cfg.bg} ${cfg.border}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-text">Medicine #{idx + 1}</span>
                        <div className="flex items-center gap-1.5">
                          <Badge variant={cfg.badge as any} size="sm">
                            {rxNeedsCheck(item) && status !== 'red' ? 'Please check' : cfg.label}:{' '}
                            {missing.length > 0 ? missing.join(', ') : 'All fields present'}
                          </Badge>
                          {status === 'red' && (
                            <AlertTriangle className="w-3 h-3 text-critical" />
                          )}
                          <button
                            type="button"
                            disabled={isClosed}
                            aria-label={`Remove medicine ${idx + 1}`}
                            onClick={() =>
                              setPrescriptionItems((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="p-1 text-text-muted hover:text-critical disabled:opacity-40"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {rxNeedsCheck(item) && (
                        <div role="alert" className="p-2 rounded-lg bg-warning-bg border border-warning-border text-warning-text space-y-2">
                          <p>
                            <span className="font-semibold">Please check:</span> {item.reviewReasons!.join('; ')}
                            {item.heard ? ` (heard: "${item.heard}")` : ''}
                          </p>
                          {item.suggestions && item.suggestions.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span>Did you mean</span>
                              {item.suggestions.map((s) => (
                                <button
                                  key={s.medicationName}
                                  type="button"
                                  disabled={isClosed}
                                  title={s.genericName}
                                  className="px-2 py-1 rounded border border-border bg-surface text-text hover:bg-surface-subtle disabled:opacity-40"
                                  onClick={() =>
                                    setPrescriptionItems((prev) =>
                                      prev.map((p, i) =>
                                        i === idx ? { ...p, medicationName: s.medicationName, genericName: s.genericName } : p
                                      )
                                    )
                                  }
                                >
                                  {s.medicationName}
                                </button>
                              ))}
                            </div>
                          )}
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={isClosed || missing.length > 0}
                            title={missing.length > 0 ? 'Complete the missing fields first' : undefined}
                            onClick={() =>
                              setPrescriptionItems((prev) =>
                                prev.map((p, i) => (i === idx ? { ...p, reviewReasons: undefined, suggestions: undefined } : p))
                              )
                            }
                          >
                            Checked, it is correct
                          </Button>
                        </div>
                      )}

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <div className="sm:col-span-2">
                          <Input
                            label="Medication Name *"
                            disabled={isClosed}
                            placeholder="e.g. Paracetamol"
                            value={item.medicationName}
                            onChange={(e) => {
                              const updated = [...prescriptionItems];
                              // the generic belonged to the old name
                              updated[idx] = { ...updated[idx], medicationName: e.target.value, genericName: undefined };
                              setPrescriptionItems(updated);
                            }}
                          />
                        </div>
                        <Input
                          label="Strength"
                          placeholder="e.g. 500mg"
                          value={item.strength || ''}
                          onChange={(e) => {
                            const updated = [...prescriptionItems];
                            updated[idx] = { ...updated[idx], strength: e.target.value };
                            setPrescriptionItems(updated);
                          }}
                        />
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                        <Input
                          label="Dosage *"
                          placeholder="e.g. 1 tablet"
                          value={item.dosage}
                          onChange={(e) => {
                            const updated = [...prescriptionItems];
                            updated[idx] = { ...updated[idx], dosage: e.target.value };
                            setPrescriptionItems(updated);
                          }}
                        />
                        <Select
                          label="Route *"
                          value={item.route}
                          onChange={(e) => {
                            const updated = [...prescriptionItems];
                            updated[idx] = { ...updated[idx], route: e.target.value };
                            setPrescriptionItems(updated);
                          }}
                          options={[
                            { value: '', label: 'Select route' },
                            { value: 'ORAL', label: 'Oral' },
                            { value: 'IV', label: 'IV' },
                            { value: 'IM', label: 'IM' },
                            { value: 'TOPICAL', label: 'Topical' },
                            { value: 'INHALATION', label: 'Inhalation' },
                            { value: 'SUBLINGUAL', label: 'Sublingual' },
                            { value: 'OTHER', label: 'Other' },
                          ]}
                        />
                        <Input
                          label="Frequency *"
                          placeholder="e.g. 1-0-1 (Twice Daily)"
                          value={item.frequency}
                          onChange={(e) => {
                            const updated = [...prescriptionItems];
                            updated[idx] = { ...updated[idx], frequency: e.target.value };
                            setPrescriptionItems(updated);
                          }}
                        />
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                        <Input
                          label="Duration *"
                          placeholder="e.g. 5 days"
                          value={item.duration}
                          onChange={(e) => {
                            const updated = [...prescriptionItems];
                            updated[idx] = { ...updated[idx], duration: e.target.value };
                            setPrescriptionItems(updated);
                          }}
                        />
                        <Input
                          label="Quantity"
                          type="number"
                          placeholder="e.g. 10"
                          value={item.quantity !== undefined ? String(item.quantity) : ''}
                          onChange={(e) => {
                            const updated = [...prescriptionItems];
                            const v = e.target.value;
                            updated[idx] = {
                              ...updated[idx],
                              quantity: v ? parseInt(v, 10) : undefined,
                            };
                            setPrescriptionItems(updated);
                          }}
                        />
                        <Select
                          label="Food Timing"
                          value={item.timing || ''}
                          onChange={(e) => {
                            const updated = [...prescriptionItems];
                            updated[idx] = { ...updated[idx], timing: e.target.value as any };
                            setPrescriptionItems(updated);
                          }}
                          options={[
                            { value: '', label: 'Select timing' },
                            { value: 'BEFORE_FOOD', label: 'Before Food' },
                            { value: 'AFTER_FOOD', label: 'After Food' },
                            { value: 'WITH_FOOD', label: 'With Food' },
                          ]}
                        />
                      </div>

                      <Input
                        label="Additional Instructions"
                        placeholder="e.g. If fever, with warm water"
                        value={item.instructions || ''}
                        onChange={(e) => {
                          const updated = [...prescriptionItems];
                          updated[idx] = { ...updated[idx], instructions: e.target.value };
                          setPrescriptionItems(updated);
                        }}
                      />
                    </div>
                  );
                })
              )}

              {canPrescribe ? (
                <Button
                  variant="primary"
                  size="sm"
                  className="w-full"
                  onClick={handleSavePrescription}
                  isLoading={savingPrescription}
                  disabled={
                    isClosed ||
                    savingPrescription ||
                    prescriptionItems.length === 0 ||
                    hasIncompleteRx ||
                    hasUncheckedRx ||
                    (Boolean(allergyConflictWarning) &&
                      (!overrideAllergyAlerts || overrideRationale.trim().length < 5)) ||
                    (Boolean(duplicateWarning) &&
                      (!overrideDuplicateAlerts || overrideRationale.trim().length < 5))
                  }
                  title={
                    (Boolean(allergyConflictWarning) && (!overrideAllergyAlerts || overrideRationale.trim().length < 5)) ||
                    (Boolean(duplicateWarning) && (!overrideDuplicateAlerts || overrideRationale.trim().length < 5))
                      ? 'Confirm clinical override checkbox and enter rationale (min 5 chars) to sign'
                      : hasUncheckedRx
                        ? 'Check each marked medicine first'
                        : undefined
                  }
                >
                  Sign &amp; Transmit E-Prescription
                </Button>
              ) : (
                <p className="text-xs text-text-muted">
                  Signing e-prescriptions requires the Doctor role.
                </p>
              )}

              {integrationChannels.whatsapp &&
                !hasUncheckedRx &&
                whatsAppLink(
                  encounter.patient?.mobile,
                  prescriptionWhatsAppMessage(
                    `${encounter.patient?.firstName || ''} ${encounter.patient?.lastName || ''}`.trim(),
                    prescriptionItems
                  )
                ) && (
                <a
                  href={whatsAppLink(
                    encounter.patient?.mobile,
                    prescriptionWhatsAppMessage(
                      `${encounter.patient?.firstName || ''} ${encounter.patient?.lastName || ''}`.trim(),
                      prescriptionItems
                    )
                  )!}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-center gap-1.5 w-full px-3 py-2 rounded-lg border border-border text-xs font-semibold text-text hover:bg-surface-subtle"
                  title="Send prescription summary on WhatsApp (free)"
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  Send Prescription on WhatsApp
                </a>
              )}

              {integrationChannels.whatsapp &&
                encounter.patient?.id &&
                whatsAppLink(
                  encounter.patient?.mobile,
                  feedbackWhatsAppMessage(
                    `${encounter.patient?.firstName || ''} ${encounter.patient?.lastName || ''}`.trim(),
                    hospitalName,
                    `${typeof window !== 'undefined' ? window.location.origin : ''}/feedback/${encounter.patient.id}`
                  )
                ) && (
                  <a
                    href={whatsAppLink(
                      encounter.patient?.mobile,
                      feedbackWhatsAppMessage(
                        `${encounter.patient?.firstName || ''} ${encounter.patient?.lastName || ''}`.trim(),
                        hospitalName,
                        `${typeof window !== 'undefined' ? window.location.origin : ''}/feedback/${encounter.patient.id}`
                      )
                    )!}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center justify-center gap-1.5 w-full px-3 py-2 rounded-lg border border-border text-xs font-semibold text-text hover:bg-surface-subtle"
                    title="Send feedback link on WhatsApp (free)"
                  >
                    <MessageCircle className="w-3.5 h-3.5" />
                    Send Feedback Link on WhatsApp
                  </a>
                )}

              {(encounter.prescriptions || []).length > 0 && (
                <div className="pt-3 border-t border-border space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-text uppercase tracking-wide">
                      Signed Prescriptions ({encounter.prescriptions.length})
                    </span>
                  </div>
                  <div className="space-y-2 max-h-56 overflow-y-auto">
                    {encounter.prescriptions.map((rx: any) => (
                      <div key={rx.id} className="p-2.5 rounded-lg bg-surface-subtle border border-border text-xs space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-semibold text-text">
                            {rx.prescriptionNumber || rx.id.slice(0, 8)}
                          </span>
                          <Badge variant={rx.status === 'DISPENSED' ? 'stable' : 'warning'} size="sm">
                            {rx.status}
                          </Badge>
                        </div>
                        <ul className="space-y-0.5 text-text-muted">
                          {(rx.items || []).map((it: any) => (
                            <li key={it.id}>
                              <span className="font-medium text-text">{it.medicationName}</span>
                              {it.strength ? ` ${it.strength}` : ''}
                              {it.dosage ? ` · ${it.dosage}` : ''}
                              {it.frequency ? ` · ${it.frequency}` : ''}
                              {it.duration ? ` · ${it.duration}` : ''}
                              {it.quantity ? ` (Qty ${it.quantity})` : ''}
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Follow-up Scheduling & History */}
          {encounter.status === 'COMPLETED' && (
            <div className="bg-surface border border-border rounded-xl p-5 shadow-sm space-y-4">
              <div className="flex items-center justify-between border-b border-border pb-2">
                <h3 className="text-sm font-semibold text-text">Clinical Amendments &amp; Addenda</h3>
                <Badge variant="neutral">
                  {(encounter.notes || []).filter((n: any) => n.noteType === 'AMENDMENT').length}
                </Badge>
              </div>
              {(encounter.notes || []).filter((n: any) => n.noteType === 'AMENDMENT').length > 0 && (
                <div className="space-y-2 max-h-40 overflow-y-auto">
                  {(encounter.notes || [])
                    .filter((n: any) => n.noteType === 'AMENDMENT')
                    .map((n: any) => (
                      <div key={n.id} className="p-2.5 rounded-lg border border-border bg-surface-subtle text-xs space-y-1">
                        <div className="text-text">{n.content}</div>
                        <div className="text-[11px] text-text-muted">
                          {formatDateTimeIN(n.createdAt)}
                        </div>
                      </div>
                    ))}
                </div>
              )}
              <form onSubmit={handleAddAmendment} className="space-y-2.5">
                <Select
                  label="Section"
                  value={amendmentSection}
                  onChange={(e) => setAmendmentSection(e.target.value as any)}
                  options={[
                    { value: 'GENERAL', label: 'General' },
                    { value: 'SOAP', label: 'SOAP Notes' },
                    { value: 'VITALS', label: 'Vitals' },
                    { value: 'DIAGNOSIS', label: 'Diagnosis' },
                    { value: 'PRESCRIPTION', label: 'Prescription' },
                  ]}
                />
                <Input
                  label="Amendment Reason *"
                  placeholder="e.g. Clarifying allergy history after family call"
                  value={amendmentReason}
                  onChange={(e) => setAmendmentReason(e.target.value)}
                  required
                />
                <Textarea
                  label="Addendum Content *"
                  placeholder="Enter clinical addendum (original signed record remains immutable)..."
                  value={amendmentContent}
                  onChange={(e) => setAmendmentContent(e.target.value)}
                  rows={2}
                />
                <Button type="submit" variant="outline" size="sm" className="w-full" isLoading={savingAmendment} disabled={!canUpdateEncounter}>
                  Append Clinical Amendment
                </Button>
              </form>
            </div>
          )}

          {/* Follow-up Scheduling & History */}
            <div className="bg-surface border border-border rounded-xl p-5 shadow-sm space-y-4">
              <div className="flex items-center justify-between border-b border-border pb-2">
                <h3 className="text-sm font-semibold text-text">OPD Follow-Up Plan &amp; History</h3>
                <Badge variant="neutral">{followUps.length}</Badge>
              </div>

              {followUpError && (
                <div className="p-2.5 rounded-lg bg-critical/10 border border-critical/30 text-xs text-critical">
                  {followUpError}
                </div>
              )}
              {followUpSuccess && (
                <div className="p-2.5 rounded-lg bg-stable/10 border border-stable/30 text-xs text-stable">
                  {followUpSuccess}
                </div>
              )}

              {canCreateFollowUp ? (
                <form onSubmit={handleCreateFollowUp} className="space-y-3">
                  <Select
                    label="Visit Mode"
                    value={followUpForm.visitMode}
                    onChange={(e) =>
                      setFollowUpForm((prev) => ({
                        ...prev,
                        visitMode: e.target.value as 'IN_PERSON' | 'VIDEO',
                      }))
                    }
                    options={[
                      { value: 'IN_PERSON', label: 'In-Person Follow-Up' },
                      { value: 'VIDEO', label: 'Video Consultation' },
                    ]}
                  />
                  <DateInput
                    label="Follow-up Date"
                    value={followUpForm.followUpDate}
                    error={followUpDateError || undefined}
                    onValidationChange={(state) => setFollowUpDateError(state.valid ? null : state.error)}
                    onChange={(e) =>
                      setFollowUpForm((prev) => ({ ...prev, followUpDate: e.target.value }))
                    }
                    required
                  />
                  <Input
                    label="Reason for Follow-up"
                    placeholder="e.g. Blood pressure & medication review"
                    value={followUpForm.reason}
                    onChange={(e) =>
                      setFollowUpForm((prev) => ({ ...prev, reason: e.target.value }))
                    }
                    required
                  />
                  <Textarea
                    label="Patient Instructions (Optional)"
                    placeholder="e.g. Bring fasting blood sugar report"
                    value={followUpForm.instructions}
                    onChange={(e) =>
                      setFollowUpForm((prev) => ({ ...prev, instructions: e.target.value }))
                    }
                  />
                  <Button
                    type="submit"
                    variant="secondary"
                    size="sm"
                    className="w-full"
                    isLoading={savingFollowUp}
                    disabled={savingFollowUp}
                  >
                    Schedule Follow-Up
                  </Button>
                </form>
              ) : (
                <p className="text-xs text-text-muted">
                  You have read-only access to follow-up history.
                </p>
              )}

              <div className="space-y-2 pt-2 border-t border-border">
                <h4 className="text-xs font-semibold text-text-muted uppercase tracking-wider">
                  Scheduled Follow-Ups
                </h4>
                {loadingFollowUps ? (
                  <p className="text-xs text-text-muted">Loading follow-ups...</p>
                ) : followUps.length === 0 ? (
                  <p className="text-xs text-text-muted">No follow-ups scheduled for this patient yet.</p>
                ) : (
                  <div className="space-y-2 max-h-52 overflow-y-auto">
                    {followUps.map((fu: any) => (
                      <div
                        key={fu.id}
                        className="p-2.5 rounded-lg border border-border bg-surface-subtle text-xs space-y-1"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-text">
                            {formatDateIN(fu.followUpDate)}
                          </span>
                          <Badge variant={fu.status === 'COMPLETED' ? 'stable' : 'info'}>
                            {fu.status}
                          </Badge>
                        </div>
                        {fu.reason && <p className="text-text">{fu.reason}</p>}
                        {fu.instructions && (
                          <p className="text-text-muted">{fu.instructions}</p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Lab & Radiology Results Visibility */}
            <div className="bg-surface border border-border rounded-xl p-5 shadow-sm space-y-3">
              <h2 className="text-sm font-bold text-text">Ordered Investigations &amp; Results</h2>
              {(!encounter.investigations || encounter.investigations.length === 0) ? (
                <p className="text-xs text-text-muted">No lab or radiology orders yet for this encounter.</p>
              ) : (
                <div className="space-y-3">
                  {encounter.investigations.flatMap((ord: any) => ord.items || []).map((item: any) => (
                    <div key={item.id} className="p-3 rounded-lg border border-border bg-surface-subtle/50 text-xs space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-text">{item.testName} ({item.category})</span>
                        <Badge variant={item.status === 'COMPLETED' || item.status === 'VERIFIED' ? 'stable' : 'info'}>
                          {item.status}
                        </Badge>
                      </div>
                      {item.labSample?.results?.length > 0 && (
                        <div className="space-y-1 pt-1 border-t border-border/60">
                          {item.labSample.results.map((r: any) => (
                            <div key={r.id} className="flex items-center justify-between">
                              <span className="text-text-muted">{r.parameter?.name || r.parameterName}</span>
                              <span className="font-mono font-medium text-text">
                                {r.value} {r.unit || ''} {r.referenceRange ? `(${r.referenceRange})` : ''} [{r.flag}]
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                      {item.radiologyStudy?.report && (
                        <div className="pt-1 border-t border-border/60 space-y-0.5">
                          <div><strong className="text-text">Findings:</strong> {item.radiologyStudy.report.findings}</div>
                          <div><strong className="text-text">Impression:</strong> {item.radiologyStudy.report.impression}</div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Referral & Admission Advice */}
            {canConsult && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <form onSubmit={handleCreateReferral} className="bg-surface border border-border rounded-xl p-4 shadow-sm space-y-3">
                  <h3 className="text-sm font-bold text-text">Specialist Referral</h3>
                  <Select
                    label="Referral Type"
                    value={referralForm.referralType}
                    onChange={(e) => setReferralForm((p) => ({ ...p, referralType: e.target.value as 'INTERNAL' | 'EXTERNAL' }))}
                    disabled={isClosed}
                    options={[
                      { value: 'INTERNAL', label: 'Internal Department / Specialist' },
                      { value: 'EXTERNAL', label: 'External Hospital / Facility' },
                    ]}
                  />
                  {referralForm.referralType === 'EXTERNAL' && (
                    <Input
                      label="External Facility"
                      value={referralForm.toExternalFacility}
                      onChange={(e) => setReferralForm((p) => ({ ...p, toExternalFacility: e.target.value }))}
                      disabled={isClosed}
                      placeholder="e.g. City Heart Institute"
                    />
                  )}
                  <Input
                    label="Referral Reason *"
                    value={referralForm.reason}
                    onChange={(e) => setReferralForm((p) => ({ ...p, reason: e.target.value }))}
                    disabled={isClosed}
                    placeholder="Reason for referral"
                    required
                  />
                  <Button type="submit" size="sm" variant="outline" isLoading={savingReferral} disabled={isClosed || savingReferral}>
                    Save Referral
                  </Button>
                  {encounter.referrals?.length > 0 && (
                    <div className="pt-2 border-t border-border space-y-1 text-xs">
                      {encounter.referrals.map((refItem: any) => (
                        <div key={refItem.id} className="text-text-muted">
                          <strong className="text-text">{refItem.referralType}</strong>: {refItem.reason}
                        </div>
                      ))}
                    </div>
                  )}
                </form>

                <form onSubmit={handleCreateAdmissionAdvice} className="bg-surface border border-border rounded-xl p-4 shadow-sm space-y-3">
                  <h3 className="text-sm font-bold text-text">IPD Admission Advice</h3>
                  <div className="grid grid-cols-2 gap-2">
                    <Input
                      label="Ward Type"
                      value={admissionForm.wardType}
                      onChange={(e) => setAdmissionForm((p) => ({ ...p, wardType: e.target.value }))}
                      disabled={isClosed}
                    />
                    <Select
                      label="Priority"
                      value={admissionForm.priority}
                      onChange={(e) => setAdmissionForm((p) => ({ ...p, priority: e.target.value as any }))}
                      disabled={isClosed}
                      options={[
                        { value: 'ROUTINE', label: 'Routine' },
                        { value: 'URGENT', label: 'Urgent' },
                        { value: 'EMERGENCY', label: 'Emergency' },
                      ]}
                    />
                  </div>
                  <Input
                    label="Admission Reason *"
                    value={admissionForm.reason}
                    onChange={(e) => setAdmissionForm((p) => ({ ...p, reason: e.target.value }))}
                    disabled={isClosed}
                    placeholder="Clinical indication for admission"
                    required
                  />
                  <Button type="submit" size="sm" variant="outline" isLoading={savingAdmissionAdvice} disabled={isClosed || savingAdmissionAdvice}>
                    Record Admission Advice
                  </Button>
                  {(encounter.notes || []).filter((n: any) => n.noteType === 'ADMISSION_ADVICE').map((n: any) => (
                    <div key={n.id} className="pt-2 border-t border-border text-xs text-text-muted">
                      {n.content}
                    </div>
                  ))}
                </form>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Encounter Completion Confirmation Dialog */}
      <Dialog
        isOpen={isCloseDialogOpen}
        onClose={() => setIsCloseDialogOpen(false)}
        title="Complete &amp; Close Encounter"
        description="Review the recorded clinical summary before locking this consultation."
      >
        <div className="space-y-4 text-xs">
          <div className="grid grid-cols-2 gap-3 p-3 rounded-lg border border-border bg-surface-subtle">
            <div>
              <span className="text-text-muted">Vitals Recorded:</span>{' '}
              <strong className="text-text">{encounter.vitals?.length || 0}</strong>
            </div>
            <div>
              <span className="text-text-muted">SOAP Notes:</span>{' '}
              <strong className="text-text">{hasSavedSoap ? 'Saved' : 'Not saved'}</strong>
            </div>
            <div>
              <span className="text-text-muted">Diagnoses:</span>{' '}
              <strong className="text-text">{encounter.diagnoses?.length || 0}</strong>
            </div>
            <div>
              <span className="text-text-muted">Prescriptions:</span>{' '}
              <strong className="text-text">{encounter.prescriptions?.length || 0}</strong>
            </div>
          </div>

          {(dirtyVitals || dirtySoap || dirtyDiagnosis || prescriptionItems.length > 0) && (
            <div className="p-2.5 rounded-lg bg-warning-bg border border-warning-border text-warning-text">
              You have unsaved changes in the form. Save them first if you want them included before locking.
            </div>
          )}

          {(!encounter.diagnoses?.length || !hasSavedSoap) && (
            <div className="p-2.5 rounded-lg bg-surface-subtle border border-border text-text-muted">
              Note: { !hasSavedSoap ? 'SOAP notes ' : '' }{ !encounter.diagnoses?.length ? 'ICD-10 diagnosis ' : '' }not yet recorded. You may still complete the encounter if clinically appropriate.
            </div>
          )}

          {!soap.chiefComplaint.trim() && !savedClinicalHistory?.chiefComplaint?.trim() && (
            <label className="flex items-start gap-2 p-2.5 rounded-lg bg-warning-bg border border-warning-border text-warning-text cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={confirmWithoutSubjective}
                onChange={(e) => {
                  setConfirmWithoutSubjective(e.target.checked);
                  if (e.target.checked) setCloseValidationError(null);
                }}
              />
              <span>Confirm completing this consultation without a Subjective / Chief Complaint note.</span>
            </label>
          )}

          {closeValidationError && (
            <div className="p-2.5 rounded-lg bg-critical-bg border border-critical-border text-critical-text">
              {closeValidationError}
            </div>
          )}

          <p className="text-text-muted">
            Completing this encounter will lock clinical editing, mark the linked appointment/queue token as COMPLETED, and capture the outpatient consultation charge.
          </p>

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setIsCloseDialogOpen(false)}
              disabled={closingEncounter}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={handleCloseEncounter}
              isLoading={closingEncounter}
              disabled={closingEncounter || isClosed}
            >
              Confirm &amp; Complete
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
