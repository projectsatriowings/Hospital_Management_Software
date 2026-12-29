'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { ipdApi, housekeepingApi, authApi, patientsApi, schedulingApi, opdApi, invalidateClientGetCache } from '@/lib/api';
import type { PharmacyMedicine } from '@/lib/rxPad';
import { formatDateIN, formatTimeIN, formatDateTimeIN, maskPhoneIN } from '@/lib/dateFormat';
import { usePermissions } from '@/lib/permissions';
import { AutoSyncBadge } from '@/components/AutoSyncBadge';
import OrderTestsPanel from '@/components/OrderTestsPanel';
import { DateInput, Select, Dialog, ToastContainer } from '@enterprise-hms/ui';
import type { ToastMessage, ToastVariant } from '@enterprise-hms/ui';
import { calculateNews2, formatBloodGroup, findAllergyConflicts } from '@enterprise-hms/types';

const DISPENSING_LABELS: Record<string, string> = {
  PENDING: 'Waiting for pharmacy',
  PARTIALLY_DISPENSED: 'Partly dispensed',
  DISPENSED: 'Dispensed',
  RETURNED: 'Returned to pharmacy',
  CANCELLED: 'Request cancelled',
};

/** Why the pharmacy supply does not cover the next dose (the server makes the final check). */
function dispensingProblem(order: any): string | null {
  const supply = order?.dispensing;
  if (supply?.status === 'PENDING') return 'The pharmacy has not dispensed this medicine yet.';
  if (supply?.status === 'RETURNED') return 'This medicine was returned to the pharmacy.';
  if (supply?.status === 'CANCELLED') return 'The pharmacy request for this medicine was cancelled.';
  const doses = order?.administrations || [];
  if (!supply || doses.filter((a: any) => a.status === 'GIVEN').length < supply.coveredDoses) return null;
  const used = `All ${supply.coveredDoses} dispensed dose(s) are used.`;
  if (supply.status === 'PARTIALLY_DISPENSED') return `${used} The pharmacy has not dispensed the rest yet.`;
  const isExtraDose = !doses.some((a: any) => a.status === 'SCHEDULED' || a.status === 'DELAYED');
  if (supply.status === 'DISPENSED' && isExtraDose && supply.dispensedQuantity > 0) {
    return `${used} Request the next doses from the pharmacy first.`;
  }
  return null;
}

const EMPTY_MED_ITEM = {
  medicationName: '',
  dose: '500 mg',
  route: 'ORAL',
  frequency: 'TID',
  instructions: 'Post meals',
};

function MedicineAutocompleteInput({
  value,
  onChange,
  onSelectMedicine,
}: {
  value: string;
  onChange: (val: string) => void;
  onSelectMedicine: (med: PharmacyMedicine) => void;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [medicines, setMedicines] = useState<PharmacyMedicine[]>([]);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoading(true);
    const timer = setTimeout(() => {
      opdApi
        .searchMedicines(value.trim(), controller.signal)
        .then((res: any) => {
          setMedicines(res?.data || []);
          setLoading(false);
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setMedicines([]);
            setLoading(false);
          }
        });
    }, value.trim() ? 220 : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, value]);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  return (
    <div ref={containerRef} className="relative">
      <input
        type="text"
        value={value}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }}
        placeholder="Search pharmacy medicine or type name..."
        autoComplete="off"
        className="w-full px-3 py-2 border border-border rounded-lg text-xs bg-surface text-text"
        required
      />
      {open && (
        <div className="absolute z-30 left-0 right-0 mt-1 max-h-48 overflow-y-auto bg-surface border border-border rounded-lg shadow-lg divide-y divide-border">
          {loading && medicines.length === 0 ? (
            <div className="px-3 py-2 text-xs text-text-muted">Searching pharmacy catalog...</div>
          ) : medicines.length === 0 ? (
            <div className="px-3 py-2 text-xs text-text-muted">
              {value.trim()
                ? `No catalog match for "${value.trim()}". You can still prescribe as typed.`
                : 'No medicines found in pharmacy catalog.'}
            </div>
          ) : (
            medicines.map((med) => (
              <button
                key={med.id}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onSelectMedicine(med);
                  setOpen(false);
                }}
                className="w-full px-3 py-2 text-left hover:bg-surface-subtle flex items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-medium text-text truncate">
                    {med.name}
                    {med.strength ? ` (${med.strength})` : ''}
                  </div>
                  {(med.genericName || med.dosageForm) && (
                    <div className="text-[11px] text-text-muted truncate">
                      {[med.genericName, med.dosageForm].filter(Boolean).join(' • ')}
                    </div>
                  )}
                </div>
                <span
                  className={`shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                    med.stock > 0
                      ? 'bg-stable-bg text-stable-text'
                      : 'bg-warning-bg text-warning-text'
                  }`}
                >
                  Stock: {med.stock}
                </span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

export default function IpdChartPage() {
  const { can } = usePermissions();
  const canPrescribeMar = can('ipd.medication.create');
  const canAdministerMar = can('ipd.nursing.administer');
  const canManageDischarge = can('ipd.admissions.edit');
  const canRecordRounds = can('ipd.rounds.create');
  const canRecordNursing = can('ipd.nursing.create');
  const params = useParams();
  const id = (params?.id as string) || '';
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [admission, setAdmission] = useState<any>(null);
  const [activeTab, setActiveTab] = useState<'mar' | 'nursing' | 'intakeOutput' | 'rounds' | 'carePlans' | 'discharge'>(() => {
    if (typeof window !== 'undefined') {
      const t = new URLSearchParams(window.location.search).get('tab');
      if (t && ['mar', 'nursing', 'intakeOutput', 'rounds', 'carePlans', 'discharge'].includes(t)) {
        return t as 'mar' | 'nursing' | 'intakeOutput' | 'rounds' | 'carePlans' | 'discharge';
      }
    }
    return 'mar';
  });
  
  // Data lists
  const [assessments, setAssessments] = useState<any[]>([]);
  const [intakeOutput, setIntakeOutput] = useState<any[]>([]);
  const [rounds, setRounds] = useState<any[]>([]);
  const [carePlans, setCarePlans] = useState<any[]>([]);
  const [medOrders, setMedOrders] = useState<any[]>([]);
  const [marRecords, setMarRecords] = useState<any[]>([]);
  const [dischargeSummary, setDischargeSummary] = useState<any>(null);
  const [billingClearance, setBillingClearance] = useState<any>(null);
  const isSummarySavedAndValid = Boolean(
    dischargeSummary?.finalDiagnosis?.trim() && dischargeSummary?.hospitalCourse?.trim()
  );

  // Forms / Action States
  const [msg, setMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const showToast = (title: string, description?: string, variant: ToastVariant = 'info') => {
    const toastId = `toast-${Date.now()}-${toasts.length + 1}`;
    setToasts((prev) => [...prev, { id: toastId, title, description, variant }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== toastId));
    }, 4500);
  };

  // MAR Administer Modal
  const [administerOrder, setAdministerOrder] = useState<any>(null);
  const [marChecks, setMarChecks] = useState({
    patientVerificationChecked: false,
    medicationVerificationChecked: false,
    doseVerificationChecked: false,
    routeVerificationChecked: false,
    timeVerificationChecked: false,
  });
  const [marNotes, setMarNotes] = useState('');
  const [marStatus, setMarStatus] = useState<'GIVEN' | 'MISSED' | 'DELAYED' | 'WITHHELD'>('GIVEN');
  const [marReason, setMarReason] = useState('');
  const [marEmergencyReason, setMarEmergencyReason] = useState('');
  const [marEmergencyDoctorId, setMarEmergencyDoctorId] = useState('');
  const [emergencyDoctors, setEmergencyDoctors] = useState<any[] | null>(null);
  const notDispensed = marStatus === 'GIVEN' && administerOrder ? dispensingProblem(administerOrder) : null;
  const [marSubmitting, setMarSubmitting] = useState(false);

  // New Assessment Form
  const [showAssessmentModal, setShowAssessmentModal] = useState(false);
  const [assessmentForm, setAssessmentForm] = useState({
    generalCondition: 'STABLE',
    painScore: 0,
    mobility: 'Independent',
    fallRisk: 'Low',
    nutrition: 'Regular Diet',
    skinCondition: 'Intact',
    mentalStatus: 'Alert and Oriented',
    notes: '',
    respiratoryRate: '',
    spo2: '',
    spo2Scale: 'SCALE_1' as 'SCALE_1' | 'SCALE_2',
    bpSystolic: '',
    bpDiastolic: '',
    pulse: '',
    temperature: '',
    consciousness: 'ALERT' as 'ALERT' | 'CONFUSION' | 'VOICE' | 'PAIN' | 'UNRESPONSIVE',
    onOxygen: false,
  });

  // New Intake / Output Form
  const [showIoModal, setShowIoModal] = useState(false);
  const [ioForm, setIoForm] = useState({
    type: 'INTAKE',
    category: 'ORAL',
    amount: 250,
    unit: 'ml',
    notes: '',
  });

  // New Doctor Round Form
  const [showRoundModal, setShowRoundModal] = useState(false);
  const [roundForm, setRoundForm] = useState({
    clinicalStatus: 'IMPROVING',
    progressNote: '',
    assessment: '',
    plan: '',
  });

  // New Medication Order Form (supports multiple medicines in one submission)
  const [showMedModal, setShowMedModal] = useState(false);
  const [opdRxPreview, setOpdRxPreview] = useState<any[] | null>(null);
  const [importingOpdRx, setImportingOpdRx] = useState(false);
  const [medItems, setMedItems] = useState<Array<typeof EMPTY_MED_ITEM>>([{ ...EMPTY_MED_ITEM }]);

  // Discharge Summary Form
  const [summaryForm, setSummaryForm] = useState({
    finalDiagnosis: '',
    hospitalCourse: '',
    dischargeCondition: 'STABLE',
    medications: '',
    followUpPlan: '',
  });
  const [discharging, setDischarging] = useState(false);
  const [confirmDischargeOpen, setConfirmDischargeOpen] = useState(false);
  const dischargeLockRef = useRef(false);

  // Care Plans state
  const [canManageCarePlans, setCanManageCarePlans] = useState(true);
  const [showCarePlanModal, setShowCarePlanModal] = useState(false);
  const [savingCarePlan, setSavingCarePlan] = useState(false);
  const [updatingCarePlanItemId, setUpdatingCarePlanItemId] = useState<string | null>(null);
  const [carePlanForm, setCarePlanForm] = useState({
    problem: '',
    goal: '',
    targetDate: '',
    items: [{ intervention: '', frequency: 'Q4H' }],
  });

  const modalOpenRef = useRef(false);
  useEffect(() => {
    modalOpenRef.current = Boolean(
      administerOrder ||
        showAssessmentModal ||
        showIoModal ||
        showRoundModal ||
        showMedModal ||
        showCarePlanModal ||
        confirmDischargeOpen
    );
  }, [
    administerOrder,
    showAssessmentModal,
    showIoModal,
    showRoundModal,
    showMedModal,
    showCarePlanModal,
    confirmDischargeOpen,
  ]);

  const loadAllData = useCallback(async (silent = false) => {
    try {
      if (!silent) setLoading(true);
      else setRefreshing(true);
      const [
        admResult,
        assessResult,
        ioResult,
        roundsResult,
        carePlansResult,
        medsResult,
        marResult,
        summaryResult,
        clearResult,
      ] = await Promise.allSettled([
        ipdApi.getAdmission(id),
        ipdApi.getNursingAssessments(id),
        ipdApi.getIntakeOutput(id),
        ipdApi.getRounds(id),
        ipdApi.getCarePlans(id),
        ipdApi.getMedicationOrders(id),
        ipdApi.getMar(id),
        ipdApi.getDischargeSummary(id),
        ipdApi.getBillingClearance(id),
      ]);

      if (admResult.status === 'fulfilled' && admResult.value?.data) setAdmission(admResult.value.data);
      if (assessResult.status === 'fulfilled') setAssessments(assessResult.value?.data || []);
      if (ioResult.status === 'fulfilled') setIntakeOutput(ioResult.value?.data || []);
      if (roundsResult.status === 'fulfilled') setRounds(roundsResult.value?.data || []);
      if (carePlansResult.status === 'fulfilled') setCarePlans(carePlansResult.value?.data || []);

      authApi
        .getMe()
        .then((meRes: any) => {
          const perms: string[] = meRes?.data?.permissions || [];
          const roles: string[] = meRes?.data?.roles || [];
          const allowed =
            roles.includes('System Administrator') ||
            roles.includes('Super Admin') ||
            perms.includes('*') ||
            perms.includes('ipd.nursing.create') ||
            perms.includes('ipd.rounds.create') ||
            perms.includes('ipd.admissions.edit');
          setCanManageCarePlans(allowed);
        })
        .catch(() => {});
      if (medsResult.status === 'fulfilled') {
        setMedOrders(medsResult.value?.data || []);
      } else if (admResult.status === 'fulfilled' && Array.isArray(admResult.value?.data?.medicationOrders)) {
        setMedOrders(admResult.value.data.medicationOrders);
      }
      if (marResult.status === 'fulfilled') setMarRecords(marResult.value?.data || []);
      if (summaryResult.status === 'fulfilled') {
        const sData = summaryResult.value?.data || null;
        setDischargeSummary(sData);
        if (sData) {
          setSummaryForm({
            finalDiagnosis: sData.finalDiagnosis || '',
            hospitalCourse: sData.hospitalCourse || '',
            dischargeCondition: sData.dischargeCondition || 'STABLE',
            medications: sData.medications || '',
            followUpPlan: sData.followUpPlan || '',
          });
        }
      }
      if (clearResult.status === 'fulfilled') setBillingClearance(clearResult.value?.data || null);
      setLastUpdated(new Date());
    } catch (err: any) {
      console.error('Error loading chart data', err);
      if (!silent) setMsg({ type: 'error', text: err.message || 'Failed to load inpatient clinical chart' });
    } finally {
      if (!silent) setLoading(false);
      setRefreshing(false);
    }
  }, [id]);

  useEffect(() => {
    void loadAllData();
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible' && !modalOpenRef.current) {
        void loadAllData(true);
      }
    }, 10000);
    const onFocus = () => {
      if (!modalOpenRef.current) void loadAllData(true);
    };
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
    };
  }, [loadAllData]);

  // Doctors a nurse can name for an emergency dose; loaded only when one is needed
  useEffect(() => {
    if (!notDispensed || canPrescribeMar || emergencyDoctors) return;
    schedulingApi
      .getDoctors()
      .then((res: any) => setEmergencyDoctors(Array.isArray(res?.data) ? res.data : []))
      .catch(() => setEmergencyDoctors([]));
  }, [notDispensed, canPrescribeMar, emergencyDoctors]);

  const [requestingDosesFor, setRequestingDosesFor] = useState<string | null>(null);
  const [prnDosesTarget, setPrnDosesTarget] = useState<any>(null);
  const [prnDoseCount, setPrnDoseCount] = useState('1');
  const [prnDoseError, setPrnDoseError] = useState('');

  const submitRequestNextDoses = async (order: any, doses?: number) => {
    try {
      setRequestingDosesFor(order.id);
      const res = await ipdApi.requestNextDoses(order.id, doses);
      showToast('Next Doses Requested', res.message, 'success');
      setPrnDosesTarget(null);
      invalidateClientGetCache('/ipd');
      await loadAllData(true);
    } catch (err: any) {
      showToast('Could Not Request Doses', err?.message || 'Please try again', 'error');
      setPrnDoseError(err?.message || 'Please try again');
    } finally {
      setRequestingDosesFor(null);
    }
  };

  const handleRequestNextDoses = async (order: any, asNeeded: boolean) => {
    if (asNeeded) {
      setPrnDosesTarget(order);
      setPrnDoseCount('1');
      setPrnDoseError('');
      return;
    }
    await submitRequestNextDoses(order, undefined);
  };

  const [stopOrderTarget, setStopOrderTarget] = useState<any>(null);
  const [stopOrderReason, setStopOrderReason] = useState('');
  const [stopOrderError, setStopOrderError] = useState('');
  const [stoppingOrder, setStoppingOrder] = useState(false);

  const handleStopMedication = (order: any) => {
    setStopOrderTarget(order);
    setStopOrderReason('');
    setStopOrderError('');
  };

  const submitStopMedication = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stopOrderTarget || stoppingOrder) return;
    const reason = stopOrderReason.trim();
    if (!reason) {
      setStopOrderError('Please enter a reason for stopping this medicine.');
      return;
    }
    try {
      setStoppingOrder(true);
      setStopOrderError('');
      const res = await ipdApi.stopMedicationOrder(stopOrderTarget.id, reason);
      showToast('Medicine Stopped', res.message || `${stopOrderTarget.medicationName} stopped`, 'success');
      setStopOrderTarget(null);
      setStopOrderReason('');
      invalidateClientGetCache('/ipd');
      await loadAllData(true);
    } catch (err: any) {
      const msg = err?.message || 'Please try again';
      setStopOrderError(msg);
      showToast('Could Not Stop Medicine', msg, 'error');
    } finally {
      setStoppingOrder(false);
    }
  };

  // Handle MAR 5-Rights Administration or Skip/Withhold
  const handleAdministerMed = async (e: React.FormEvent) => {
    e.preventDefault();
    if (marStatus === 'GIVEN') {
      const marConflicts = findAllergyConflicts([administerOrder.medicationName], patientAllergies);
      if (marConflicts.length > 0 && (!marAllergyOverride || marAllergyRationale.trim().length < 5)) {
        const errorMsg = `${marConflicts[0].warning} Confirm clinical override and enter rationale (min 5 characters) before administering.`;
        setMsg({ type: 'error', text: errorMsg });
        showToast('Allergy Stop', errorMsg, 'error');
        return;
      }
      if (!marChecks.patientVerificationChecked ||
          !marChecks.medicationVerificationChecked ||
          !marChecks.doseVerificationChecked ||
          !marChecks.routeVerificationChecked ||
          !marChecks.timeVerificationChecked) {
        const errorMsg = 'All 5 Rights of Medication Administration must be checked and verified';
        setMsg({ type: 'error', text: errorMsg });
        showToast('Verification Incomplete', errorMsg, 'error');
        return;
      }
    } else if (marReason.trim().length < 3) {
      const errorMsg = `Please provide a clinical reason (at least 3 characters) when marking a dose as ${marStatus}`;
      setMsg({ type: 'error', text: errorMsg });
      showToast('Reason Required', errorMsg, 'error');
      return;
    }

    try {
      setMarSubmitting(true);
      await ipdApi.administerMar(administerOrder.targetAdministrationId || administerOrder.id, {
        status: marStatus,
        ...(marStatus === 'GIVEN' ? marChecks : { reason: marReason.trim() }),
        ...(administerOrder.isFreshDose ? { allowFreshDose: true } : {}),
        ...(marStatus === 'GIVEN' && marAllergyOverride && marAllergyRationale.trim()
          ? { overrideAllergyRationale: marAllergyRationale.trim() }
          : {}),
        ...(notDispensed
          ? {
              emergencyOverrideReason: marEmergencyReason.trim(),
              emergencyAuthorizedByDoctorId: marEmergencyDoctorId || undefined,
            }
          : {}),
        notes: marNotes,
      });
      setMarEmergencyReason('');
      setMarEmergencyDoctorId('');
      setMarAllergyOverride(false);
      setMarAllergyRationale('');
      const successMsg =
        marStatus === 'GIVEN'
          ? `Dose administered and signed for ${administerOrder.medicationName}`
          : `Dose marked ${marStatus} for ${administerOrder.medicationName}`;
      setMsg({ type: 'success', text: successMsg });
      showToast(marStatus === 'GIVEN' ? 'Medication Administered' : `Dose ${marStatus}`, successMsg, 'success');
      setAdministerOrder(null);
      setMarStatus('GIVEN');
      setMarReason('');
      setMarChecks({
        patientVerificationChecked: false,
        medicationVerificationChecked: false,
        doseVerificationChecked: false,
        routeVerificationChecked: false,
        timeVerificationChecked: false,
      });
      setMarNotes('');
      invalidateClientGetCache('/ipd');
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('hms:refresh-badges'));
      await loadAllData(true);
    } catch (err: any) {
      const errText = err.message || 'Administration check failed';
      setMsg({ type: 'error', text: errText });
      showToast('Administration Failed', errText, 'error');
    } finally {
      setMarSubmitting(false);
    }
  };

  // Add Nursing Assessment
  const [assessmentError, setAssessmentError] = useState<string | null>(null);
  const handleSaveAssessment = async (e: React.FormEvent) => {
    e.preventDefault();
    setAssessmentError(null);
    if (
      !assessmentForm.respiratoryRate.trim() ||
      !assessmentForm.spo2.trim() ||
      !assessmentForm.bpSystolic.trim() ||
      !assessmentForm.bpDiastolic.trim() ||
      !assessmentForm.pulse.trim() ||
      !assessmentForm.temperature.trim()
    ) {
      setAssessmentError('All structured vitals (RR, SpO2, Pulse, BP Systolic, BP Diastolic, and Temperature) are required before saving.');
      return;
    }
    if (Number(assessmentForm.bpSystolic) <= Number(assessmentForm.bpDiastolic)) {
      setAssessmentError('Systolic BP must be greater than Diastolic BP.');
      return;
    }
    try {
      const vitalsPayload: Record<string, any> = {};
      if (assessmentForm.respiratoryRate) vitalsPayload.respRate = Number(assessmentForm.respiratoryRate);
      if (assessmentForm.spo2) vitalsPayload.spo2 = Number(assessmentForm.spo2);
      if (assessmentForm.bpSystolic) vitalsPayload.bpSystolic = Number(assessmentForm.bpSystolic);
      if (assessmentForm.bpDiastolic) vitalsPayload.bpDiastolic = Number(assessmentForm.bpDiastolic);
      if (assessmentForm.pulse) vitalsPayload.pulse = Number(assessmentForm.pulse);
      if (assessmentForm.temperature) vitalsPayload.temperature = Number(assessmentForm.temperature);
      if (Object.keys(vitalsPayload).length > 0) {
        vitalsPayload.spo2Scale = assessmentForm.spo2Scale;
        vitalsPayload.consciousness = assessmentForm.consciousness;
        vitalsPayload.onOxygen = assessmentForm.onOxygen;
      }

      const res: any = await ipdApi.createNursingAssessment(id, {
        generalCondition: assessmentForm.generalCondition,
        painScore: Number(assessmentForm.painScore),
        mobility: assessmentForm.mobility,
        fallRisk: assessmentForm.fallRisk,
        nutrition: assessmentForm.nutrition,
        skinCondition: assessmentForm.skinCondition,
        mentalStatus: assessmentForm.mentalStatus,
        notes: assessmentForm.notes,
        ...(Object.keys(vitalsPayload).length > 0 ? { vitals: vitalsPayload } : {}),
      });
      const savedNews2 = res?.data?.news2;
      if (savedNews2 && (savedNews2.score >= 5 || savedNews2.redFlag)) {
        const alertMsg = `NEWS2 ${savedNews2.score} (${savedNews2.risk}${savedNews2.redFlag ? ' • RED FLAG' : ''}) — Clinical escalation alert triggered.`;
        setMsg({ type: 'error', text: alertMsg });
        showToast('NEWS2 Escalation Alert', savedNews2.escalationAlert || alertMsg, 'error');
      } else {
        setMsg({ type: 'success', text: 'Nursing assessment recorded' });
        showToast('Saved', 'Nursing assessment recorded', 'success');
      }
      setShowAssessmentModal(false);
      invalidateClientGetCache('/ipd');
      invalidateClientGetCache('/platform/sidebar-badges');
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('hms:refresh-badges'));
      await loadAllData(true);
    } catch (err: any) {
      setMsg({ type: 'error', text: err.message || 'Failed to save assessment' });
    }
  };

  const [isSubmittingIo, setIsSubmittingIo] = useState(false);
  // Add Intake / Output
  const handleSaveIo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingIo) return;
    try {
      setIsSubmittingIo(true);
      await ipdApi.createIntakeOutput(id, {
        ...ioForm,
        amount: Number(ioForm.amount),
      });
      setMsg({ type: 'success', text: 'Intake/Output event recorded' });
      setShowIoModal(false);
      await loadAllData();
    } catch (err: any) {
      setMsg({ type: 'error', text: err.message || 'Failed to record intake/output' });
    } finally {
      setIsSubmittingIo(false);
    }
  };

  const [isSubmittingRound, setIsSubmittingRound] = useState(false);
  // Add Doctor Round
  const handleSaveRound = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!roundForm.progressNote || isSubmittingRound) {
      setMsg({ type: 'error', text: 'Progress note is required' });
      return;
    }
    try {
      setIsSubmittingRound(true);
      await ipdApi.createRound(id, roundForm);
      setMsg({ type: 'success', text: 'Doctor round progress note recorded' });
      setShowRoundModal(false);
      setRoundForm({ clinicalStatus: 'IMPROVING', progressNote: '', assessment: '', plan: '' });
      invalidateClientGetCache('/ipd');
      await loadAllData(true);
    } catch (err: any) {
      setMsg({ type: 'error', text: err.message || 'Failed to save round note' });
    } finally {
      setIsSubmittingRound(false);
    }
  };

  const isAdmissionClosed =
    admission?.status === 'DISCHARGED' || admission?.status === 'CANCELLED' || admission?.status === 'CLOSED';

  const handleSaveCarePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingCarePlan || isAdmissionClosed) return;
    if (!carePlanForm.problem.trim() || !carePlanForm.goal.trim()) {
      setMsg({ type: 'error', text: 'Care plan problem and goal are required' });
      return;
    }
    const cleanItems = carePlanForm.items.filter(
      (it) => it.intervention.trim() && it.frequency.trim()
    );
    try {
      setSavingCarePlan(true);
      await ipdApi.createCarePlan(id, {
        problem: carePlanForm.problem.trim(),
        goal: carePlanForm.goal.trim(),
        targetDate: carePlanForm.targetDate
          ? new Date(carePlanForm.targetDate).toISOString()
          : undefined,
        items: cleanItems.length > 0 ? cleanItems : undefined,
      });
      setMsg({ type: 'success', text: 'Clinical care plan created' });
      showToast('Care Plan Created', 'Inpatient care plan saved successfully.', 'success');
      setShowCarePlanModal(false);
      setCarePlanForm({
        problem: '',
        goal: '',
        targetDate: '',
        items: [{ intervention: '', frequency: 'Q4H' }],
      });
      await loadAllData();
    } catch (err: any) {
      setMsg({ type: 'error', text: err.message || 'Failed to create care plan' });
    } finally {
      setSavingCarePlan(false);
    }
  };

  const handleUpdateCarePlanItemStatus = async (
    planId: string,
    itemId: string,
    status: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'SKIPPED'
  ) => {
    if (isAdmissionClosed || !canManageCarePlans) return;
    try {
      setUpdatingCarePlanItemId(itemId);
      await ipdApi.updateCarePlanItem(planId, itemId, status);
      setMsg({ type: 'success', text: `Care plan intervention marked ${status}` });
      await loadAllData();
    } catch (err: any) {
      setMsg({ type: 'error', text: err.message || 'Failed to update care plan item' });
    } finally {
      setUpdatingCarePlanItemId(null);
    }
  };

  const [isSubmittingMed, setIsSubmittingMed] = useState(false);
  const [medAllergyOverride, setMedAllergyOverride] = useState(false);
  const [medAllergyRationale, setMedAllergyRationale] = useState('');
  const [medModalError, setMedModalError] = useState<string | null>(null);
  const [marAllergyOverride, setMarAllergyOverride] = useState(false);
  const [marAllergyRationale, setMarAllergyRationale] = useState('');
  const [showAllergyModal, setShowAllergyModal] = useState(false);
  const [savingAllergy, setSavingAllergy] = useState(false);
  const [allergyForm, setAllergyForm] = useState({
    allergen: '',
    severity: 'HIGH',
    reaction: '',
    notes: '',
  });
  const attendingName = [admission?.attendingDoctor?.user?.firstName, admission?.attendingDoctor?.user?.lastName]
    .filter(Boolean)
    .join(' ');
  const emergencyDoctorOptions: Array<{ id: string; name: string }> = [
    ...(admission?.attendingDocId
      ? [{ id: admission.attendingDocId, name: `Dr. ${attendingName || 'Attending doctor'} (attending)` }]
      : []),
    ...(emergencyDoctors || [])
      .filter((d: any) => d.id !== admission?.attendingDocId)
      .map((d: any) => ({
        id: d.id,
        name: `Dr. ${d.user?.firstName || d.firstName || ''} ${d.user?.lastName || d.lastName || ''}`.trim(),
      })),
  ];
  const patientAllergies = (admission?.patient?.allergies || []).filter((a: any) => !a.status || a.status === 'ACTIVE');
  const medNamesForAllergyCheck = medItems.map((m) => m.medicationName.trim()).filter(Boolean);
  const liveMedAllergyConflicts =
    medNamesForAllergyCheck.length > 0
      ? findAllergyConflicts(medNamesForAllergyCheck, patientAllergies)
      : [];

  const updateMedItem = (index: number, patch: Partial<typeof EMPTY_MED_ITEM>) => {
    setMedItems((prev) => prev.map((item, idx) => (idx === index ? { ...item, ...patch } : item)));
  };

  const handleSelectCatalogMedicine = (index: number, med: PharmacyMedicine) => {
    const formUpper = (med.dosageForm || '').toUpperCase();
    const inferredRoute =
      formUpper.includes('INJ') || formUpper.includes('IV') || formUpper.includes('VIAL')
        ? 'IV'
        : formUpper.includes('CREAM') || formUpper.includes('OINT') || formUpper.includes('GEL') || formUpper.includes('TOPICAL')
        ? 'TOPICAL'
        : undefined;
    updateMedItem(index, {
      medicationName: med.name,
      ...(med.strength ? { dose: med.strength } : {}),
      ...(inferredRoute ? { route: inferredRoute } : {}),
    });
  };

  // Add Medication Order(s)
  const handleSaveMed = async (e: React.FormEvent) => {
    e.preventDefault();
    setMedModalError(null);
    if (isSubmittingMed) return;
    if (medItems.some((m) => !m.medicationName.trim())) {
      setMedModalError('Medication name is required for every row');
      return;
    }
    if (liveMedAllergyConflicts.length > 0 && (!medAllergyOverride || medAllergyRationale.trim().length < 5)) {
      setMedModalError(
        `${liveMedAllergyConflicts[0].warning} Confirm clinical override and enter rationale (min 5 characters) to proceed.`
      );
      return;
    }
    try {
      setIsSubmittingMed(true);
      const overridePayload =
        liveMedAllergyConflicts.length > 0 && medAllergyOverride
          ? { overrideAllergyRationale: medAllergyRationale.trim() }
          : {};
      const createdOrders: any[] = [];
      for (const item of medItems) {
        const medCreateRes: any = await ipdApi.createMedicationOrder(id, {
          ...item,
          medicationName: item.medicationName.trim(),
          ...overridePayload,
        });
        if (medCreateRes?.data) {
          createdOrders.push(medCreateRes.data);
        }
      }
      if (createdOrders.length > 0) {
        setMedOrders((prev) => [...createdOrders, ...prev]);
      }
      setMsg({
        type: 'success',
        text:
          medItems.length > 1
            ? `${medItems.length} medication orders placed on MAR`
            : 'Medication order placed on MAR',
      });
      showToast(
        'Medication Ordered',
        medItems.length > 1
          ? `${medItems.length} medicines added to MAR.`
          : `${medItems[0].medicationName.trim()} added to MAR.`,
        'success'
      );
      setShowMedModal(false);
      setMedItems([{ ...EMPTY_MED_ITEM }]);
      setMedAllergyOverride(false);
      setMedAllergyRationale('');
      invalidateClientGetCache('/ipd');
      await loadAllData(true);
    } catch (err: any) {
      setMedModalError(err.message || 'Failed to place order');
      setMsg({ type: 'error', text: err.message || 'Failed to place order' });
    } finally {
      setIsSubmittingMed(false);
    }
  };

  const [isSubmittingSummary, setIsSubmittingSummary] = useState(false);
  // Save Discharge Summary
  const handleSaveSummary = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageDischarge || isSubmittingSummary) return;
    try {
      setIsSubmittingSummary(true);
      await ipdApi.saveDischargeSummary(id, summaryForm);
      setMsg({ type: 'success', text: 'Discharge summary saved successfully' });
      await loadAllData();
    } catch (err: any) {
      setMsg({ type: 'error', text: err.message || 'Failed to save discharge summary' });
    } finally {
      setIsSubmittingSummary(false);
    }
  };

  // Final Discharge Action
  const handleFinalDischarge = async () => {
    if (!canManageDischarge || !isSummarySavedAndValid || discharging || dischargeLockRef.current) return;
    dischargeLockRef.current = true;
    try {
      setDischarging(true);
      const res = await ipdApi.dischargePatient(id);
      setConfirmDischargeOpen(false);
      const successText = res.message || 'Patient discharged and bed released successfully';
      setMsg({ type: 'success', text: successText });
      showToast('Patient Discharged', successText, 'success');
      await loadAllData();
    } catch (err: any) {
      const errText = err?.message || 'Discharge failed';
      setMsg({ type: 'error', text: errText });
      showToast('Discharge Blocked', errText, 'error');
    } finally {
      dischargeLockRef.current = false;
      setDischarging(false);
    }
  };

  if (loading) {
    return (
      <div className="p-12 text-center text-text-muted bg-surface rounded-xl border border-border">
        Loading Inpatient Chart & MAR...
      </div>
    );
  }

  if (!admission) {
    return (
      <div className="p-12 text-center bg-surface rounded-xl border border-border space-y-3">
        <p className="text-critical font-medium">
          {msg?.type === 'error' ? msg.text : 'Inpatient admission record not found.'}
        </p>
        <button
          type="button"
          onClick={() => void loadAllData()}
          className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-border text-text hover:bg-surface-subtle"
        >
          Retry
        </button>
      </div>
    );
  }

  const patient = admission.patient;
  const currentBedAlloc = admission.bedAllocations?.find((a: any) => a.status === 'ACTIVE');
  const bed = currentBedAlloc?.bed;

  // Calculate fluid totals
  const totalIntake = intakeOutput
    .filter((io) => io.type === 'INTAKE')
    .reduce((sum, io) => sum + (io.amount || 0), 0);
  const totalOutput = intakeOutput
    .filter((io) => io.type === 'OUTPUT')
    .reduce((sum, io) => sum + (io.amount || 0), 0);
  const netFluid = totalIntake - totalOutput;

  return (
    <div className="space-y-6">
      {/* Navigation Breadcrumb */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs text-text-muted">
          <Link href="/ipd" className="hover:text-info">IPD Command Center</Link>
          <span>/</span>
          <Link href="/ipd/admissions" className="hover:text-info">Admissions</Link>
          <span>/</span>
          <span className="text-text font-semibold">{admission.admissionNumber}</span>
        </div>
        <AutoSyncBadge
          lastUpdated={lastUpdated}
          refreshing={loading || refreshing}
          onRefresh={() => void loadAllData()}
          intervalSeconds={10}
        />
      </div>

      {/* Alert Notification */}
      {msg && (
        <div
          className={`p-3.5 rounded-lg text-xs font-medium flex justify-between items-center ${ msg.type ==='success'
              ? 'bg-stable-bg border border-stable-border text-stable-text'
              : 'bg-critical-bg border border-critical-border text-critical-text'
          }`}
        >
          <span>{msg.text}</span>
          <button onClick={() => setMsg(null)} className="font-bold text-sm">x</button>
        </div>
      )}

      {/* Persistent Clinical Patient Banner */}
      <div className="bg-surface border border-border rounded-xl p-5 shadow-sm">
        <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
          <div className="flex items-center gap-4">
            <div className="w-14 h-14 rounded-full bg-info-bg text-info-text font-bold text-xl flex items-center justify-center">
              {patient.firstName?.charAt(0)}{patient.lastName?.charAt(0)}
            </div>
            <div>
              <div className="flex items-center gap-3">
                <h1 className="text-xl font-bold text-text">
                  {patient.firstName} {patient.lastName}
                </h1>
                <span
                  className={`text-xs px-2.5 py-0.5 rounded-full font-semibold ${ admission.status ==='ADMITTED'
                      ? 'bg-stable-bg text-stable-text border border-stable-border'
                      : 'bg-surface-subtle text-text'
                  }`}
                >
                  {admission.status}
                </span>
              </div>
              <p className="text-xs text-text-muted mt-1">
                MRN: <strong className="text-text">{patient.mrn}</strong> • Sex: <strong className="text-text">{patient.gender}</strong> • Blood Group: <strong className="text-text">{formatBloodGroup(patient.bloodGroup, 'Unspecified')}</strong> • Mobile: <strong className="text-text">{maskPhoneIN(patient.mobile, 'N/A')}</strong>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-6 text-xs border-t lg:border-t-0 pt-3 lg:pt-0 border-border">
            <div>
              <p className="text-text-muted font-medium">Assigned Bed</p>
              <p className="font-bold text-text text-sm mt-0.5">
                {bed ? `${bed.bedNumber} (${bed.ward?.name || 'Ward'})` : 'Unallocated'}
              </p>
            </div>
            <div>
              <p className="text-text-muted font-medium">Admission #</p>
              <p className="font-mono font-bold text-text mt-0.5">{admission.admissionNumber}</p>
            </div>
            <div>
              <p className="text-text-muted font-medium">Admitted Date</p>
              <p className="font-semibold text-text mt-0.5">
                {formatDateIN(admission.admissionDate)}
              </p>
            </div>
            <div>
              <p className="text-text-muted font-medium">Clearance</p>
              <p className={`font-bold mt-0.5 ${billingClearance?.cleared ? 'text-stable' : 'text-warning'}`}>
                {billingClearance?.cleared
                  ? 'Cleared'
                  : billingClearance?.outstandingAmount > 0
                    ? `Pending (Rs. ${Number(billingClearance.outstandingAmount).toFixed(2)})`
                    : 'Pending'}
              </p>
            </div>
          </div>
        </div>
        <div className={`px-4 py-2.5 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2 ${
          patientAllergies.length > 0
            ? 'bg-critical-bg border-critical-border text-critical-text'
            : 'bg-surface border-border text-text-muted'
        }`}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">Allergies:</span>
            {patientAllergies.length > 0 ? (
              patientAllergies.map((a: any) => (
                <span key={a.id || a.allergen} className="inline-flex items-center px-2 py-0.5 rounded-full bg-surface/70 border border-critical-border font-medium">
                  {a.allergen}{a.severity ? ` (${a.severity})` : ''}{a.reaction ? ` — ${a.reaction}` : ''}
                </span>
              ))
            ) : (
              <span>No recorded active allergies (NKDA)</span>
            )}
          </div>
          {admission?.patientId && (
            <button
              type="button"
              onClick={() => setShowAllergyModal(true)}
              className="px-2.5 py-1 rounded border border-border bg-surface text-text font-semibold hover:bg-surface-subtle cursor-pointer"
            >
              + Record Allergy
            </button>
          )}
        </div>
      </div>

      {/* Clinical Tab Bar */}
      <div className="flex flex-wrap border-b border-border gap-1 text-sm font-medium">
        <button
          onClick={() => setActiveTab('mar')}
          className={`px-4 py-2.5 border-b-2 whitespace-nowrap transition-colors ${ activeTab ==='mar'
              ? 'border-brand text-info font-semibold'
              : 'border-transparent text-text-muted hover:text-text'
          }`}
        >
          MAR (Medication Admin)
        </button>
        <button
          onClick={() => setActiveTab('nursing')}
          className={`px-4 py-2.5 border-b-2 whitespace-nowrap transition-colors ${ activeTab ==='nursing'
              ? 'border-brand text-info font-semibold'
              : 'border-transparent text-text-muted hover:text-text'
          }`}
        >
          Nursing Assessments ({assessments.length})
        </button>
        <button
          onClick={() => setActiveTab('intakeOutput')}
          className={`px-4 py-2.5 border-b-2 whitespace-nowrap transition-colors ${ activeTab ==='intakeOutput'
              ? 'border-brand text-info font-semibold'
              : 'border-transparent text-text-muted hover:text-text'
          }`}
        >
          Intake & Output (Net: {netFluid} ml)
        </button>
        <button
          onClick={() => setActiveTab('rounds')}
          className={`px-4 py-2.5 border-b-2 whitespace-nowrap transition-colors ${ activeTab ==='rounds'
              ? 'border-brand text-info font-semibold'
              : 'border-transparent text-text-muted hover:text-text'
          }`}
        >
          Doctor Rounds ({rounds.length})
        </button>
        <button
          onClick={() => setActiveTab('carePlans')}
          className={`px-4 py-2.5 border-b-2 whitespace-nowrap transition-colors ${ activeTab ==='carePlans'
              ? 'border-brand text-info font-semibold'
              : 'border-transparent text-text-muted hover:text-text'
          }`}
        >
          Care Plans ({carePlans.length})
        </button>
        <button
          onClick={() => setActiveTab('discharge')}
          className={`px-4 py-2.5 border-b-2 whitespace-nowrap transition-colors ${ activeTab ==='discharge'
              ? 'border-brand text-info font-semibold'
              : 'border-transparent text-text-muted hover:text-text'
          }`}
        >
          Discharge & Summary
        </button>
      </div>

      {/* TAB CONTENT */}

      {/* 1. MAR (Medication Administration Record) */}
      {activeTab === 'mar' && (
        <div className="space-y-4">
          <div className="flex justify-between items-center">
            <div>
              <h2 className="text-base font-semibold text-text">Medication Administration Record (MAR)</h2>
              <p className="text-xs text-text-muted">
                Five Rights Check: Right Patient, Right Drug, Right Dose, Right Route, Right Time.
              </p>
            </div>
            {(canPrescribeMar || canAdministerMar) && admission.status !== 'REQUESTED' && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      setImportingOpdRx(true);
                      const prev = await ipdApi.previewOpdPrescriptions(id);
                      const items = Array.isArray(prev?.data) ? prev.data : [];
                      if (items.length === 0) {
                        const msgText = 'No signed or dispensed OPD prescriptions found for this patient in the last 14 days.';
                        setMsg({ type: 'error', text: msgText });
                        showToast('Nothing to Import', msgText, 'warning');
                        return;
                      }
                      setOpdRxPreview(items);
                    } catch (err: any) {
                      const errText = err?.message || 'Failed to preview OPD prescriptions';
                      setMsg({ type: 'error', text: errText });
                      showToast('Import Failed', errText, 'error');
                    } finally {
                      setImportingOpdRx(false);
                    }
                  }}
                  disabled={importingOpdRx}
                  className="px-3 py-1.5 bg-surface border border-border hover:bg-surface-subtle text-text rounded-lg text-xs font-semibold disabled:opacity-50"
                >
                  {importingOpdRx ? 'Checking OPD Rx...' : 'Import Signed OPD Rx'}
                </button>
                {canPrescribeMar && (
                <button
                  onClick={() => setShowMedModal(true)}
                  className="px-3.5 py-1.5 bg-brand hover:bg-brand-hover text-brand-foreground rounded-lg text-xs font-semibold shadow-sm"
                >
                  + Prescribe Medication Order
                </button>
                )}
              </div>
            )}
          </div>

          <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
            {(() => {
              const coreOf = (s: string) =>
                String(s || '')
                  .toLowerCase()
                  .replace(/\b\d+(\.\d+)?\s*(mg|mcg|g|gm|ml|iu|%)\b/gi, '')
                  .replace(/[^a-z0-9]+/g, ' ')
                  .trim();
              const activeOrders = medOrders.filter((o: any) => o.status === 'ACTIVE');
              const byCore = new Map<string, any[]>();
              for (const o of activeOrders) {
                const c = coreOf(o.medicationName);
                if (!c) continue;
                byCore.set(c, [...(byCore.get(c) || []), o]);
              }
              const dupGroups = Array.from(byCore.values()).filter((g) => g.length > 1);
              if (dupGroups.length === 0) return null;
              return (
                <div className="px-5 py-3 bg-warning-bg border-b border-warning-border text-warning-text text-xs font-medium">
                  <strong>Duplicate Therapy Warning:</strong> Concurrent active orders detected for{' '}
                  {dupGroups
                    .map((g) => g.map((o) => `${o.medicationName} (${o.dose} ${o.frequency})`).join(' & '))
                    .join('; ')}
                  . Verify before administering.
                </div>
              );
            })()}
            <div className="overflow-x-auto">
            <table className="w-full text-left text-sm text-text-muted">
              <thead className="bg-surface-subtle border-b border-border text-text-muted text-xs uppercase font-semibold">
                <tr>
                  <th className="px-5 py-3">Medication</th>
                  <th className="px-5 py-3">Dose & Route</th>
                  <th className="px-5 py-3">Frequency</th>
                  <th className="px-5 py-3">Administration History</th>
                  <th className="px-5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {medOrders.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-5 py-8 text-center text-text-muted text-xs">
                      No active medication orders on MAR.
                    </td>
                  </tr>
                ) : (
                  medOrders.map((order) => {
                    const admins = order.administrations || [];
                    const givenCount = admins.filter((a: any) => a.status === 'GIVEN').length;
                    const missedOrWithheldCount = admins.filter(
                      (a: any) => a.status === 'MISSED' || a.status === 'WITHHELD'
                    ).length;
                    const isPrnOrder = /\b(PRN|SOS|AS\s*NEEDED)\b/i.test(order.frequency || '');
                    const isOrderClosed =
                      order.status === 'DISCONTINUED' || order.status === 'CANCELLED' || isAdmissionClosed;
                    const pendingAdmins = isOrderClosed
                      ? []
                      : admins.filter(
                          (a: any) => a.status === 'SCHEDULED' || a.status === 'DELAYED' || a.status === 'PENDING'
                        );
                    const nowMs = Date.now();
                    const dueNowAdmins = pendingAdmins.filter(
                      (a: any) => !a.scheduledTime || new Date(a.scheduledTime).getTime() <= nowMs + 30 * 60 * 1000 || a.status === 'DELAYED'
                    );
                    const nextPending = dueNowAdmins[0] || pendingAdmins[0];
                    const recordedAdmins = admins
                      .filter((a: any) => a.actualTime || ['GIVEN', 'MISSED', 'WITHHELD'].includes(a.status))
                      .sort(
                        (a: any, b: any) =>
                          new Date(b.actualTime || b.scheduledTime || 0).getTime() -
                          new Date(a.actualTime || a.scheduledTime || 0).getTime()
                      );
                    const lastRecorded = recordedAdmins[0];
                    const lastNurseName = lastRecorded?.nurse
                      ? `${lastRecorded.nurse.firstName || ''} ${lastRecorded.nurse.lastName || ''}`.trim()
                      : '';
                    const has5RightsProof = Boolean(
                      lastRecorded?.status === 'GIVEN' &&
                        (String(lastRecorded?.notes || '').includes('5-Rights') || lastRecorded?.actualTime)
                    );
                    const canAdministerSlot =
                      canAdministerMar &&
                      order.status !== 'DISCONTINUED' &&
                      order.status !== 'CANCELLED' &&
                      admission?.status !== 'DISCHARGED' &&
                      admission?.status !== 'CANCELLED' &&
                      (Boolean(nextPending) || isPrnOrder || admins.length === 0);

                    return (
                      <tr key={order.id} className="hover:bg-surface-subtle/50">
                        <td className="px-5 py-4">
                          <p className="font-semibold text-text">{order.medicationName}</p>
                          <p className="text-xs text-text-muted">{order.instructions || 'Standard administration'}</p>
                          {DISPENSING_LABELS[order.dispensing?.status] && (
                            <p className="text-xs text-text-muted mt-0.5">
                              Pharmacy: <span className="font-semibold">{DISPENSING_LABELS[order.dispensing.status]}</span>
                              {order.dispensing.dispensedQuantity > 0 &&
                                ` (${order.dispensing.dispensedQuantity}${order.dispensing.prescribedQuantity ? ` of ${order.dispensing.prescribedQuantity}` : ''})`}
                            </p>
                          )}
                        </td>
                        <td className="px-5 py-4 text-xs font-medium text-text">
                          {order.dose} • {order.route}
                        </td>
                        <td className="px-5 py-4 text-xs font-medium text-text">
                          {order.frequency}
                        </td>
                        <td className="px-5 py-4 text-xs">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-stable-text bg-stable-bg px-2 py-0.5 rounded border border-stable-border">
                              {givenCount} doses given
                            </span>
                            {dueNowAdmins.length > 0 && (
                              <span className="font-semibold text-critical-text bg-critical-bg px-2 py-0.5 rounded border border-critical-border">
                                {dueNowAdmins.length} due now
                              </span>
                            )}
                            {missedOrWithheldCount > 0 && (
                              <span className="font-semibold text-warning-text bg-warning-bg px-2 py-0.5 rounded border border-warning-border">
                                {missedOrWithheldCount} missed/held
                              </span>
                            )}
                            {has5RightsProof && (
                              <span className="font-semibold text-info-text bg-info-bg px-2 py-0.5 rounded border border-info-border">
                                5-Rights Verified
                              </span>
                            )}
                          </div>
                          {lastRecorded && (
                            <span className="text-text-muted block mt-1">
                              Last ({lastRecorded.status}): {formatDateTimeIN(lastRecorded.actualTime || lastRecorded.scheduledTime)}
                              {lastNurseName ? ` • By ${lastNurseName}` : ''}
                            </span>
                          )}
                          {nextPending?.scheduledTime && (() => {
                            const isOverdue = new Date(nextPending.scheduledTime).getTime() < Date.now();
                            return (
                              <span className={`block mt-0.5 ${isOverdue ? 'text-critical-text font-semibold' : 'text-text-muted'}`}>
                                Next ({isOverdue ? 'OVERDUE' : nextPending.status}): {formatDateTimeIN(nextPending.scheduledTime)}
                              </span>
                            );
                          })()}
                        </td>
                        <td className="px-5 py-4 text-right">
                          {canAdministerSlot && !isAdmissionClosed ? (
                            <button
                              onClick={() => {
                                setAdministerOrder({ ...order, targetAdministrationId: nextPending?.id || order.id });
                                setMarEmergencyReason('');
                                setMarEmergencyDoctorId('');
                                setMarAllergyOverride(false);
                                setMarAllergyRationale('');
                                setMarStatus('GIVEN');
                                setMarReason('');
                                setMarNotes('');
                                setMarChecks({
                                  patientVerificationChecked: false,
                                  medicationVerificationChecked: false,
                                  doseVerificationChecked: false,
                                  routeVerificationChecked: false,
                                  timeVerificationChecked: false,
                                });
                              }}
                              className="px-3 py-1.5 bg-stable hover:bg-stable text-brand-foreground rounded-lg text-xs font-semibold shadow-sm"
                            >
                              {dueNowAdmins.length > 0 ? 'Administer Due Dose' : 'Administer Dose'}
                            </button>
                          ) : canAdministerMar &&
                            order.status !== 'DISCONTINUED' &&
                            order.status !== 'CANCELLED' &&
                            !isAdmissionClosed ? (
                            <button
                              onClick={() => {
                                setAdministerOrder({ ...order, targetAdministrationId: order.id, isFreshDose: true });
                                setMarEmergencyReason('');
                                setMarEmergencyDoctorId('');
                                setMarAllergyOverride(false);
                                setMarAllergyRationale('');
                                setMarStatus('GIVEN');
                                setMarReason('');
                                setMarNotes('');
                                setMarChecks({
                                  patientVerificationChecked: false,
                                  medicationVerificationChecked: false,
                                  doseVerificationChecked: false,
                                  routeVerificationChecked: false,
                                  timeVerificationChecked: false,
                                });
                              }}
                              className="px-3 py-1.5 bg-surface-subtle hover:bg-surface border border-border text-text rounded-lg text-xs font-semibold"
                            >
                              Administer Fresh Dose
                            </button>
                          ) : canAdministerMar && (order.status === 'DISCONTINUED' || order.status === 'CANCELLED') ? (
                            <span className="text-xs font-medium text-text-muted bg-surface-subtle border border-border px-2.5 py-1 rounded-lg">
                              {order.status === 'DISCONTINUED' ? 'Order Discontinued' : 'Order Cancelled'}
                            </span>
                          ) : canAdministerMar ? (
                            <span className="text-xs font-medium text-text-muted bg-surface-subtle border border-border px-2.5 py-1 rounded-lg">
                              Admission Closed
                            </span>
                          ) : (
                            <span className="text-xs text-text-muted">Nursing MAR</span>
                          )}
                          {(canPrescribeMar || canAdministerMar) && order.nextDosesDue && !isAdmissionClosed && (
                            <button
                              type="button"
                              disabled={requestingDosesFor !== null}
                              onClick={() => void handleRequestNextDoses(order, isPrnOrder)}
                              className="block ml-auto mt-1.5 text-xs font-semibold text-brand underline disabled:opacity-50"
                            >
                              {requestingDosesFor === order.id ? 'Requesting...' : 'Request next doses'}
                            </button>
                          )}
                          {canPrescribeMar && order.status === 'ACTIVE' && !isAdmissionClosed && (
                            <button
                              type="button"
                              onClick={() => void handleStopMedication(order)}
                              className="block ml-auto mt-1.5 text-xs font-semibold text-critical-text underline"
                            >
                              Stop medicine
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
            </div>
          </div>
        </div>
      )}

      {/* 2. Nursing Assessments */}
      {activeTab === 'nursing' && (
        <div className="space-y-4">
          <div className="flex justify-between items-center">
            <div>
              <h2 className="text-base font-semibold text-text">Nursing Assessments & Vitals</h2>
              <p className="text-xs text-text-muted">Regular shift assessments, pain scale, and fall risk tracking.</p>
            </div>
            <button
              onClick={() => setShowAssessmentModal(true)}
              className="px-3.5 py-1.5 bg-brand hover:bg-brand-hover text-brand-foreground rounded-lg text-xs font-semibold shadow-sm"
            >
              + Record Nursing Assessment
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {assessments.length === 0 ? (
              <div className="col-span-2 p-8 text-center text-text-muted bg-surface rounded-xl border border-border text-xs">
                No nursing assessments recorded for this admission yet.
              </div>
            ) : (
              assessments.map((a) => (
                <div key={a.id} className="bg-surface border border-border rounded-xl p-4 shadow-sm space-y-2">
                  <div className="flex justify-between items-start border-b border-border pb-2">
                    <div>
                      <span className="text-xs font-semibold text-text">
                        Shift Assessment
                      </span>
                      <span className="text-xs text-text-muted block">
                        {formatDateTimeIN(a.recordedAt || a.createdAt)}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {(() => {
                        const fallbackNews2 =
                          (a.news2Score === null || a.news2Score === undefined) &&
                          a.vitalSigns &&
                          typeof a.vitalSigns === 'object'
                            ? calculateNews2(a.vitalSigns)
                            : null;
                        const score = a.news2Score ?? fallbackNews2?.score ?? null;
                        const risk = a.news2Risk || fallbackNews2?.risk || 'LOW';
                        if (score === null || score === undefined) return null;
                        return (
                          <span className={`text-xs font-bold px-2 py-0.5 rounded ${
                            risk === 'HIGH' ? 'bg-critical-bg text-critical-text' :
                            risk === 'MEDIUM' ? 'bg-warning-bg text-warning-text' :
                            'bg-stable-bg text-stable-text'
                          }`}>
                            NEWS2: {score} ({risk})
                          </span>
                        );
                      })()}
                      <span className="text-xs font-bold text-info-text bg-info-bg px-2 py-0.5 rounded">
                        Pain: {a.painScore ?? 0} / 10
                      </span>
                    </div>
                  </div>

                  {(() => {
                    const effectiveRisk = a.news2Risk || (a.news2Score >= 7 ? 'HIGH' : a.news2Score >= 5 ? 'MEDIUM' : 'LOW');
                    const displayCondition =
                      effectiveRisk === 'HIGH' && (!a.generalCondition || a.generalCondition === 'STABLE')
                        ? 'Critical (High NEWS2)'
                        : effectiveRisk === 'MEDIUM' && (!a.generalCondition || a.generalCondition === 'STABLE')
                          ? 'Guarded (Medium NEWS2)'
                          : a.generalCondition || 'Stable';
                    return (
                  <div className="grid grid-cols-2 gap-2 text-xs text-text-muted">
                    <div><span className="text-text-muted">Condition:</span> {displayCondition}</div>
                    <div><span className="text-text-muted">Mobility:</span> {a.mobility || 'Independent'}</div>
                    <div><span className="text-text-muted">Fall Risk:</span> {a.fallRisk || 'Low'}</div>
                    <div><span className="text-text-muted">Mental:</span> {a.mentalStatus || 'Alert'}</div>
                  </div>
                    );
                  })()}
                  {a.news2Components && typeof a.news2Components === 'object' && (() => {
                    const NEWS2_LABELS: Record<string, string> = {
                      respRate: 'Resp. Rate',
                      spo2: 'SpO2',
                      oxygen: 'Supplemental O2',
                      onOxygen: 'Supplemental O2',
                      bpSystolic: 'Systolic BP',
                      pulse: 'Heart Rate',
                      temperature: 'Temperature',
                      consciousness: 'Consciousness',
                    };
                    return (
                    <div className="flex flex-wrap gap-1.5 pt-1 text-[10px]">
                      {Object.entries(a.news2Components).map(([k, v]: [string, any]) => (
                        <span
                          key={k}
                          className={`px-1.5 py-0.5 rounded border font-medium ${
                            Number(v) === 3
                              ? 'bg-critical-bg border-critical-border text-critical-text font-bold'
                              : 'bg-surface-subtle border-border text-text-muted'
                          }`}
                        >
                          {NEWS2_LABELS[k] || k}: {v}
                        </span>
                      ))}
                    </div>
                    );
                  })()}

                  {a.notes && (
                    <p className="text-xs text-text-muted pt-2 border-t border-border italic">
                      &quot;{a.notes}&quot;
                    </p>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* 3. Intake & Output */}
      {activeTab === 'intakeOutput' && (
        <div className="space-y-4">
          <div className="flex justify-between items-center">
            <div>
              <h2 className="text-base font-semibold text-text">Fluid Balance Chart (Intake & Output)</h2>
              <p className="text-xs text-text-muted">Total Intake: {totalIntake} ml • Total Output: {totalOutput} ml • Net: {netFluid} ml</p>
            </div>
            <button
              onClick={() => canRecordNursing && setShowIoModal(true)}
              disabled={!canRecordNursing}
              title={!canRecordNursing ? 'Restricted: Nursing or clinical role required to log intake/output' : undefined}
              className="px-3.5 py-1.5 bg-brand hover:bg-brand-hover text-brand-foreground rounded-lg text-xs font-semibold shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
            >
              + Log Intake / Output
            </button>
          </div>

          <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
            {(() => {
              const coreOf = (s: string) =>
                String(s || '')
                  .toLowerCase()
                  .replace(/\b\d+(\.\d+)?\s*(mg|mcg|g|gm|ml|iu|%)\b/gi, '')
                  .replace(/[^a-z0-9]+/g, ' ')
                  .trim();
              const activeOrders = medOrders.filter((o: any) => o.status === 'ACTIVE');
              const byCore = new Map<string, any[]>();
              for (const o of activeOrders) {
                const c = coreOf(o.medicationName);
                if (!c) continue;
                byCore.set(c, [...(byCore.get(c) || []), o]);
              }
              const dupGroups = Array.from(byCore.values()).filter((g) => g.length > 1);
              if (dupGroups.length === 0) return null;
              return (
                <div className="px-5 py-3 bg-warning-bg border-b border-warning-border text-warning-text text-xs font-medium">
                  <strong>Duplicate Therapy Warning:</strong> Concurrent active orders detected for{' '}
                  {dupGroups
                    .map((g) => g.map((o) => `${o.medicationName} (${o.dose} ${o.frequency})`).join(' & '))
                    .join('; ')}
                  . Verify before administering.
                </div>
              );
            })()}
            <div className="overflow-x-auto">
            <table className="w-full text-left text-sm text-text-muted">
              <thead className="bg-surface-subtle border-b border-border text-text-muted text-xs uppercase font-semibold">
                <tr>
                  <th className="px-5 py-3">Time</th>
                  <th className="px-5 py-3">Type</th>
                  <th className="px-5 py-3">Category</th>
                  <th className="px-5 py-3">Amount</th>
                  <th className="px-5 py-3">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border text-xs">
                {intakeOutput.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-5 py-8 text-center text-text-muted">
                      No fluid intake or output entries recorded.
                    </td>
                  </tr>
                ) : (
                  intakeOutput.map((io) => (
                    <tr key={io.id} className="hover:bg-surface-subtle/50">
                      <td className="px-5 py-3 text-text-muted font-mono">
                        {formatTimeIN(io.recordTime || io.createdAt)}
                      </td>
                      <td className="px-5 py-3 font-semibold">
                        <span className={io.type === 'INTAKE' ? 'text-stable-text' : 'text-info-text'}>
                          {io.type}
                        </span>
                      </td>
                      <td className="px-5 py-3 text-text">{io.category}</td>
                      <td className="px-5 py-3 font-bold text-text">{io.amount} {io.unit || 'ml'}</td>
                      <td className="px-5 py-3 text-text-muted">{io.notes || '—'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
            </div>
          </div>
        </div>
      )}

      {/* 4. Doctor Daily Rounds */}
      {activeTab === 'rounds' && (
        <div className="space-y-4">
          <div className="flex justify-between items-center">
            <div>
              <h2 className="text-base font-semibold text-text">Physician Daily Rounds & Progress Notes</h2>
              <p className="text-xs text-text-muted">Clinical progress notes, assessments, and daily care plans.</p>
            </div>
            <button
              onClick={() => canRecordRounds && setShowRoundModal(true)}
              disabled={!canRecordRounds}
              title={!canRecordRounds ? 'Restricted: Only attending Doctors can document clinical round notes' : undefined}
              className="px-3.5 py-1.5 bg-brand hover:bg-brand-hover text-brand-foreground rounded-lg text-xs font-semibold shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
            >
              + Document Round Note
            </button>
          </div>

          <div className="space-y-4">
            {admission?.encounterId && !isAdmissionClosed && (canRecordRounds || canPrescribeMar) && (
              <OrderTestsPanel
                patientId={admission.patientId}
                encounterId={admission.encounterId}
                doctorId={admission.attendingDocId}
                onOrderPlaced={() => void loadAllData(true)}
              />
            )}
            {rounds.length === 0 ? (
              <div className="p-8 text-center text-text-muted bg-surface rounded-xl border border-border text-xs">
                No doctor round progress notes documented yet.
              </div>
            ) : (
              rounds.map((r) => (
                <div key={r.id} className="bg-surface border border-border rounded-xl p-5 shadow-sm space-y-3">
                  <div className="flex justify-between items-center border-b border-border pb-2">
                    <div>
                      <span className="font-semibold text-sm text-text">
                        Daily Inpatient Round
                      </span>
                      <span className="text-xs text-text-muted block">
                        Documented: {formatDateTimeIN(r.roundDate || r.createdAt)}
                      </span>
                    </div>
                    <span className="text-xs font-semibold text-info-text bg-info-bg px-2 py-0.5 rounded">
                      Status: {r.clinicalStatus || 'STABLE'}
                    </span>
                  </div>

                  <div>
                    <p className="text-xs font-bold text-text">Subjective & Objective Progress:</p>
                    <p className="text-xs text-text-muted mt-1 whitespace-pre-wrap">{r.progressNote}</p>
                  </div>

                  {r.assessment && (
                    <div>
                      <p className="text-xs font-bold text-text">Clinical Assessment:</p>
                      <p className="text-xs text-text-muted mt-1">{r.assessment}</p>
                    </div>
                  )}

                  {r.plan && (
                    <div>
                      <p className="text-xs font-bold text-text">Treatment Plan:</p>
                      <p className="text-xs text-text-muted mt-1">{r.plan}</p>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* 5. Discharge Workflow & Summary */}
      {activeTab === 'discharge' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Left 2 Cols: Discharge Summary Form */}
            <div className="lg:col-span-2 bg-surface border border-border rounded-xl p-5 shadow-sm space-y-4">
              <div className="border-b border-border pb-3">
                <h3 className="text-base font-semibold text-text">Clinical Discharge Summary</h3>
                <p className="text-xs text-text-muted">Document final diagnosis, hospital course, and discharge instructions.</p>
              </div>

              {!canManageDischarge && (
                <div className="p-3 rounded-lg border border-info-border bg-info-bg/40 text-info-text text-xs">
                  View-only mode: Only the attending Doctor can save the clinical discharge summary or
                  confirm patient discharge. Nurses can document shifts in Nursing &amp; MAR.
                </div>
              )}

              <form onSubmit={handleSaveSummary} className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-text mb-1">Final Diagnosis *</label>
                  <input
                    type="text"
                    value={summaryForm.finalDiagnosis}
                    disabled={!canManageDischarge}
                    onChange={(e) => setSummaryForm({ ...summaryForm, finalDiagnosis: e.target.value })}
                    placeholder="e.g. Acute appendicitis post laparoscopic appendectomy"
                    className="w-full px-3 py-2 border border-border rounded-lg text-xs focus:ring-1 focus:ring-brand disabled:opacity-60 disabled:bg-surface-subtle"
                    required
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-text mb-1">Hospital Course & Summary *</label>
                  <textarea
                    rows={4}
                    value={summaryForm.hospitalCourse}
                    disabled={!canManageDischarge}
                    onChange={(e) => setSummaryForm({ ...summaryForm, hospitalCourse: e.target.value })}
                    placeholder="Brief summary of inpatient stay, procedures performed, response to therapy..."
                    className="w-full px-3 py-2 border border-border rounded-lg text-xs focus:ring-1 focus:ring-brand disabled:opacity-60 disabled:bg-surface-subtle"
                    required
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-text mb-1">Condition on Discharge</label>
                    <Select
                      value={summaryForm.dischargeCondition}
                      disabled={!canManageDischarge}
                      onChange={(e) => setSummaryForm({ ...summaryForm, dischargeCondition: e.target.value })}
                      className="w-full px-3 py-2 border border-border rounded-lg text-xs bg-surface disabled:opacity-60"
                    >
                      <option value="STABLE">Stable / Improved</option>
                      <option value="RECOVERED">Fully Recovered</option>
                      <option value="AGAINST_MEDICAL_ADVICE">Against Medical Advice (LAMA)</option>
                      <option value="TRANSFERRED">Transferred to Higher Center</option>
                    </Select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-text mb-1">Follow-up Plan</label>
                    <input
                      type="text"
                      value={summaryForm.followUpPlan}
                      disabled={!canManageDischarge}
                      onChange={(e) => setSummaryForm({ ...summaryForm, followUpPlan: e.target.value })}
                      placeholder="e.g. OPD review in 7 days for suture removal"
                      className="w-full px-3 py-2 border border-border rounded-lg text-xs disabled:opacity-60 disabled:bg-surface-subtle"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-text mb-1">Discharge Medications & Advice</label>
                  <textarea
                    rows={2}
                    value={summaryForm.medications}
                    disabled={!canManageDischarge}
                    onChange={(e) => setSummaryForm({ ...summaryForm, medications: e.target.value })}
                    placeholder="Prescription on discharge..."
                    className="w-full px-3 py-2 border border-border rounded-lg text-xs disabled:opacity-60 disabled:bg-surface-subtle"
                  />
                </div>

                {canManageDischarge ? (
                  <button
                    type="submit"
                    disabled={isSubmittingSummary}
                    className="px-4 py-2 bg-brand hover:bg-brand-hover text-brand-foreground rounded-lg text-xs font-semibold shadow-sm disabled:opacity-50"
                  >
                    {isSubmittingSummary ? 'Saving...' : 'Save Discharge Summary'}
                  </button>
                ) : (
                  <span
                    title="Only the attending Doctor (ipd.admissions.edit) can save the clinical discharge summary"
                    className="inline-block text-xs text-text-muted bg-surface-subtle border border-border px-3 py-1.5 rounded-lg"
                  >
                    Doctor signature required to save discharge summary
                  </span>
                )}
              </form>
            </div>

            {/* Right Col: Clearance & Discharge Authorization */}
            <div className="space-y-4">
              <div className="bg-surface border border-border rounded-xl p-5 shadow-sm space-y-4">
                <h3 className="text-base font-semibold text-text border-b border-border pb-2">
                  Discharge Authorization
                </h3>

                {/* Checklist */}
                <div className="space-y-2 text-xs">
                  <div className="flex items-start justify-between gap-3 p-2.5 rounded-lg bg-surface-subtle border border-border">
                    <span className="text-text font-medium shrink-0">Discharge Summary:</span>
                    <span className={`text-right ${dischargeSummary ? 'text-stable-text font-bold' : 'text-warning font-semibold'}`}>
                      {dischargeSummary ? 'Completed' : 'Draft / Pending'}
                    </span>
                  </div>

                  <div className="flex items-start justify-between gap-3 p-2.5 rounded-lg bg-surface-subtle border border-border">
                    <span className="text-text font-medium shrink-0">Pending MAR Doses:</span>
                    {(billingClearance?.pendingMarCount || 0) === 0 ? (
                      <span className="text-stable-text font-bold text-right">All Clear</span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setActiveTab('mar')}
                        className="text-critical-text font-bold underline cursor-pointer text-right"
                      >
                        {billingClearance.pendingMarCount} Pending Dose(s) — Open MAR
                      </button>
                    )}
                  </div>

                  <div className="flex items-start justify-between gap-3 p-2.5 rounded-lg bg-surface-subtle border border-border">
                    <span className="text-text font-medium shrink-0">Billing Clearance:</span>
                    <span className={`text-right break-words ${billingClearance?.cleared ? 'text-stable-text font-bold' : 'text-warning font-semibold'}`}>
                      {billingClearance?.cleared
                        ? 'Clearance Granted'
                        : billingClearance?.outstandingAmount > 0
                          ? `Blocked — Rs. ${Number(billingClearance.outstandingAmount).toFixed(2)} (${(billingClearance.outstandingBills || []).map((b: any) => `${b.billNumber}${b.status === 'DRAFT' ? ' [Draft]' : ''}`).filter(Boolean).join(', ') || `${billingClearance.outstandingBills?.length || 1} invoice(s)`})`
                          : 'Pending Settlement'}
                    </span>
                  </div>
                  {!billingClearance?.cleared && (
                    <div className="flex justify-end">
                      <Link href={`/billing/invoices?patientId=${admission.patientId}`} className="text-[11px] font-semibold text-brand underline">
                        Open Billing / Finalise &amp; Pay Invoice →
                      </Link>
                    </div>
                  )}

                  <div className="flex items-start justify-between gap-3 p-2.5 rounded-lg bg-surface-subtle border border-border">
                    <span className="text-text font-medium shrink-0">Terminal Bed Clean:</span>
                    <span className="text-info font-medium text-right">Auto-triggers on discharge</span>
                  </div>
                </div>

                {admission.status !== 'DISCHARGED' && admission.status !== 'CANCELLED' ? (
                  canManageDischarge ? (
                    <div className="space-y-1.5">
                      <button
                        onClick={() => setConfirmDischargeOpen(true)}
                        disabled={discharging || !isSummarySavedAndValid || (billingClearance && !billingClearance.canDischarge)}
                        title={
                          !isSummarySavedAndValid
                            ? 'Save a valid Discharge Summary (Final Diagnosis and Hospital Course) before confirming discharge'
                            : billingClearance && !billingClearance.canDischarge
                              ? (billingClearance.blockers || []).map((b: any) => b.message).join(' ')
                              : undefined
                        }
                        className="w-full py-2.5 bg-critical hover:bg-critical text-brand-foreground font-bold rounded-lg text-xs shadow-sm transition-colors disabled:opacity-50"
                      >
                        {discharging ? 'Discharging Inpatient...' : 'Confirm Patient Discharge'}
                      </button>
                      {(billingClearance?.blockers || [])
                        .filter((b: any) =>
                          ['CRITICAL_RESULTS_PENDING', 'BILLING_SYNC_FAILED', 'DISCHARGE_SUMMARY_NOT_APPROVED'].includes(b.code)
                        )
                        .map((b: any) => (
                          <p key={b.code} className="text-[11px] text-warning-text text-center">
                            {b.message}
                          </p>
                        ))}
                      {!isSummarySavedAndValid && (
                        <p className="text-[11px] text-warning-text text-center">
                          Save a valid Discharge Summary (Final Diagnosis &amp; Hospital Course) to enable confirmation.
                        </p>
                      )}
                    </div>
                  ) : (
                    <div
                      title="Only a Doctor (ipd.admissions.edit) can confirm patient discharge"
                      className="p-3 bg-surface-subtle text-text-muted text-xs rounded-lg text-center border border-border"
                    >
                      Discharge confirmation restricted to attending Doctor.
                    </div>
                  )
                ) : (
                  <div className="p-3 bg-surface-subtle text-text-muted text-xs rounded-lg text-center font-medium">
                    Patient has been discharged from inpatient care.
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 5. Clinical Care Plans */}
      {activeTab === 'carePlans' && (
        <div className="space-y-4">
          <div className="flex justify-between items-center">
            <div>
              <h2 className="text-base font-semibold text-text">Inpatient Clinical Care Plans</h2>
              <p className="text-xs text-text-muted">
                Structured multidisciplinary problems, clinical goals, and nursing/physician interventions.
              </p>
            </div>
            {canManageCarePlans && !isAdmissionClosed && (
              <button
                onClick={() => setShowCarePlanModal(true)}
                className="px-3.5 py-1.5 bg-brand hover:bg-brand-hover text-brand-foreground rounded-lg text-xs font-semibold shadow-sm"
              >
                + New Care Plan
              </button>
            )}
          </div>

          {isAdmissionClosed && (
            <div className="p-3 rounded-lg border border-border bg-surface-subtle text-xs text-text-muted">
              Admission is <strong>{admission.status}</strong>. Care plans are read-only.
            </div>
          )}

          {carePlans.length === 0 ? (
            <div className="bg-surface border border-border rounded-xl p-8 text-center text-xs text-text-muted">
              No care plans documented for this admission yet.
            </div>
          ) : (
            <div className="space-y-4">
              {carePlans.map((plan: any) => (
                <div
                  key={plan.id}
                  className="bg-surface border border-border rounded-xl p-5 shadow-sm space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border pb-3">
                    <div>
                      <h3 className="text-sm font-semibold text-text">{plan.problem}</h3>
                      <p className="text-xs text-text-muted mt-0.5">
                        Goal: <span className="text-text font-medium">{plan.goal}</span>
                      </p>
                    </div>
                    <div className="text-right text-xs space-y-1">
                      <span className="inline-block px-2 py-0.5 rounded bg-info-bg text-info-text font-semibold">
                        {plan.status}
                      </span>
                      {plan.targetDate && (
                        <p className="text-text-muted">
                          Target: {formatDateIN(plan.targetDate)}
                        </p>
                      )}
                    </div>
                  </div>

                  {plan.items?.length > 0 ? (
                    <div className="space-y-2">
                      {plan.items.map((item: any) => (
                        <div
                          key={item.id}
                          className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg border border-border bg-surface-subtle text-xs"
                        >
                          <div>
                            <p className="font-medium text-text">{item.intervention}</p>
                            <p className="text-text-muted">Frequency: {item.frequency}</p>
                          </div>
                          <Select
                            value={item.status}
                            disabled={
                              isAdmissionClosed ||
                              !canManageCarePlans ||
                              updatingCarePlanItemId === item.id
                            }
                            onChange={(e) =>
                              handleUpdateCarePlanItemStatus(
                                plan.id,
                                item.id,
                                e.target.value as any
                              )
                            }
                            className="px-2.5 py-1 border border-border rounded-lg text-xs bg-surface"
                          >
                            <option value="PENDING">PENDING</option>
                            <option value="IN_PROGRESS">IN_PROGRESS</option>
                            <option value="COMPLETED">COMPLETED</option>
                            <option value="SKIPPED">SKIPPED</option>
                          </Select>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-text-muted">No interventions added.</p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Care Plan Modal */}
      <Dialog
        isOpen={showCarePlanModal}
        onClose={() => setShowCarePlanModal(false)}
        title="Create Inpatient Care Plan"
        description="Define the clinical problem, measurable goal, and scheduled interventions."
        maxWidth="lg"
        zIndex={60}
      >
        <form onSubmit={handleSaveCarePlan} className="space-y-3">
          <div>
            <label className="block text-xs font-medium text-text mb-1">Clinical Problem *</label>
            <input
              type="text"
              value={carePlanForm.problem}
              onChange={(e) => setCarePlanForm({ ...carePlanForm, problem: e.target.value })}
              placeholder="e.g. Acute hypoxemia secondary to pneumonia"
              className="w-full px-3 py-2 border border-border rounded-lg text-xs"
              required
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-text mb-1">Care Goal *</label>
            <input
              type="text"
              value={carePlanForm.goal}
              onChange={(e) => setCarePlanForm({ ...carePlanForm, goal: e.target.value })}
              placeholder="e.g. Maintain SpO2 >= 94% on room air within 48 hours"
              className="w-full px-3 py-2 border border-border rounded-lg text-xs"
              required
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-text mb-1">Target Date (Optional)</label>
            <DateInput
              value={carePlanForm.targetDate}
              onChange={(e) => setCarePlanForm({ ...carePlanForm, targetDate: e.target.value })}
              className="text-xs"
            />
          </div>
          <div className="space-y-2 border-t border-border pt-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-text">Interventions</label>
              <button
                type="button"
                onClick={() =>
                  setCarePlanForm({
                    ...carePlanForm,
                    items: [...carePlanForm.items, { intervention: '', frequency: 'Q4H' }],
                  })
                }
                className="text-xs text-info font-semibold hover:underline"
              >
                + Add Intervention
              </button>
            </div>
            {carePlanForm.items.map((it, idx) => (
              <div key={idx} className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                <input
                  type="text"
                  value={it.intervention}
                  onChange={(e) => {
                    const next = [...carePlanForm.items];
                    next[idx] = { ...next[idx], intervention: e.target.value };
                    setCarePlanForm({ ...carePlanForm, items: next });
                  }}
                  placeholder="Intervention"
                  className="col-span-2 px-2.5 py-1.5 border border-border rounded-lg text-xs"
                />
                <input
                  type="text"
                  value={it.frequency}
                  onChange={(e) => {
                    const next = [...carePlanForm.items];
                    next[idx] = { ...next[idx], frequency: e.target.value };
                    setCarePlanForm({ ...carePlanForm, items: next });
                  }}
                  placeholder="Frequency"
                  className="px-2.5 py-1.5 border border-border rounded-lg text-xs"
                />
              </div>
            ))}
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowCarePlanModal(false)}
              className="px-3.5 py-1.5 border border-border rounded-lg text-xs font-semibold text-text"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingCarePlan}
              className="px-4 py-1.5 bg-brand hover:bg-brand-hover text-brand-foreground rounded-lg text-xs font-semibold disabled:opacity-50"
            >
              {savingCarePlan ? 'Saving...' : 'Save Care Plan'}
            </button>
          </div>
        </form>
      </Dialog>

      {/* MAR 5-Rights Administration Modal */}
      <Dialog
        isOpen={Boolean(administerOrder)}
        onClose={() => setAdministerOrder(null)}
        title="MAR 5-Rights Administration Check"
        description="Verify and check each right prior to medication administration."
        maxWidth="lg"
        zIndex={60}
      >
        {administerOrder && (
          <div className="space-y-4">
            {/* Dose Details */}
            <div className="p-3 bg-info-bg border border-info-border rounded-lg text-xs space-y-1">
              <p className="font-bold text-info-text text-sm">{administerOrder.medicationName}</p>
              <p className="text-info-text">
                Prescribed Dose: <strong>{administerOrder.dose}</strong> • Route: <strong>{administerOrder.route}</strong> • Frequency: <strong>{administerOrder.frequency}</strong>
              </p>
              <p className="text-info-text">Patient: <strong>{patient.firstName} {patient.lastName}</strong> (MRN: {patient.mrn})</p>
            </div>

            {(() => {
              const marConflicts = findAllergyConflicts([administerOrder.medicationName], patientAllergies);
              if (marConflicts.length === 0) return null;
              return (
                <div className="p-3 bg-critical-bg border border-critical-border rounded-lg text-xs text-critical-text space-y-2">
                  <p className="font-semibold">{marConflicts[0].warning}</p>
                  {marStatus === 'GIVEN' && (
                    <>
                      <label className="flex items-center gap-2 font-medium cursor-pointer">
                        <input
                          type="checkbox"
                          checked={marAllergyOverride}
                          onChange={(e) => setMarAllergyOverride(e.target.checked)}
                        />
                        <span>Override allergy stop for MAR administration (requires clinical rationale)</span>
                      </label>
                      {marAllergyOverride && (
                        <input
                          type="text"
                          value={marAllergyRationale}
                          onChange={(e) => setMarAllergyRationale(e.target.value)}
                          placeholder="Clinical override rationale (min 5 chars)..."
                          className="w-full px-2.5 py-1.5 border border-critical-border rounded bg-surface text-text text-xs"
                        />
                      )}
                    </>
                  )}
                </div>
              );
            })()}

            <form onSubmit={handleAdministerMed} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-text mb-1">MAR Action</label>
                <Select
                  value={marStatus}
                  onChange={(e) => setMarStatus(e.target.value as 'GIVEN' | 'MISSED' | 'DELAYED' | 'WITHHELD')}
                  className="w-full px-3 py-1.5 border border-border rounded-lg text-xs bg-surface"
                >
                  <option value="GIVEN">Administer Dose (GIVEN)</option>
                  <option value="DELAYED">Delayed Dose (DELAYED)</option>
                  <option value="MISSED">Skipped / Patient Refused (MISSED)</option>
                  <option value="WITHHELD">Clinically Held (WITHHELD)</option>
                </Select>
              </div>

              {marStatus === 'GIVEN' ? (
              <div className="space-y-2 border border-border rounded-lg p-3 bg-surface-subtle">
                <label className="flex items-center gap-2.5 text-xs font-medium text-text cursor-pointer">
                  <input
                    type="checkbox"
                    checked={marChecks.patientVerificationChecked}
                    onChange={(e) => setMarChecks({ ...marChecks, patientVerificationChecked: e.target.checked })}
                    className="rounded text-info"
                  />
                  <span>1. <strong>Right Patient:</strong> Identity confirmed against wristband MRN</span>
                </label>

                <label className="flex items-center gap-2.5 text-xs font-medium text-text cursor-pointer">
                  <input
                    type="checkbox"
                    checked={marChecks.medicationVerificationChecked}
                    onChange={(e) => setMarChecks({ ...marChecks, medicationVerificationChecked: e.target.checked })}
                    className="rounded text-info"
                  />
                  <span>2. <strong>Right Drug:</strong> Drug label matches order</span>
                </label>

                <label className="flex items-center gap-2.5 text-xs font-medium text-text cursor-pointer">
                  <input
                    type="checkbox"
                    checked={marChecks.doseVerificationChecked}
                    onChange={(e) => setMarChecks({ ...marChecks, doseVerificationChecked: e.target.checked })}
                    className="rounded text-info"
                  />
                  <span>3. <strong>Right Dose:</strong> Dose verified ({administerOrder.dose})</span>
                </label>

                <label className="flex items-center gap-2.5 text-xs font-medium text-text cursor-pointer">
                  <input
                    type="checkbox"
                    checked={marChecks.routeVerificationChecked}
                    onChange={(e) => setMarChecks({ ...marChecks, routeVerificationChecked: e.target.checked })}
                    className="rounded text-info"
                  />
                  <span>4. <strong>Right Route:</strong> Route verified ({administerOrder.route})</span>
                </label>

                <label className="flex items-center gap-2.5 text-xs font-medium text-text cursor-pointer">
                  <input
                    type="checkbox"
                    checked={marChecks.timeVerificationChecked}
                    onChange={(e) => setMarChecks({ ...marChecks, timeVerificationChecked: e.target.checked })}
                    className="rounded text-info"
                  />
                  <span>5. <strong>Right Time:</strong> Scheduled interval verified ({administerOrder.frequency})</span>
                </label>
              </div>
              ) : (
                <div>
                  <label className="block text-xs font-medium text-text mb-1">Reason for {marStatus} *</label>
                  <input
                    type="text"
                    value={marReason}
                    onChange={(e) => setMarReason(e.target.value)}
                    placeholder="e.g. Patient NPO / Refused / BP low..."
                    className="w-full px-3 py-1.5 border border-border rounded-lg text-xs"
                    required
                  />
                </div>
              )}

              {notDispensed && (
                <div className="p-3 bg-critical-bg border border-critical-border rounded-lg text-xs text-critical-text space-y-2">
                  <p className="font-semibold">
                    {notDispensed} Give it only in an emergency, from ward stock.
                  </p>
                  <input
                    type="text"
                    value={marEmergencyReason}
                    onChange={(e) => setMarEmergencyReason(e.target.value)}
                    placeholder="Emergency reason (min 5 chars)..."
                    className="w-full px-2.5 py-1.5 border border-critical-border rounded bg-surface text-text text-xs"
                  />
                  {!canPrescribeMar && (
                    <Select
                      aria-label="Doctor who authorised this dose"
                      value={marEmergencyDoctorId}
                      onChange={(e) => setMarEmergencyDoctorId(e.target.value)}
                      className="w-full px-3 py-1.5 border border-border rounded-lg text-xs bg-surface"
                    >
                      <option value="">Doctor who authorised this dose *</option>
                      {emergencyDoctorOptions.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </Select>
                  )}
                </div>
              )}

              {(() => {
                const coreOf = (s: string) =>
                  String(s || '')
                    .toLowerCase()
                    .replace(/\b\d+(\.\d+)?\s*(mg|mcg|g|gm|ml|iu|%)\b/gi, '')
                    .replace(/[^a-z0-9]+/g, ' ')
                    .trim();
                const curCore = coreOf(administerOrder.medicationName);
                const otherConcurrent = medOrders.filter(
                  (o: any) => o.id !== administerOrder.id && o.status === 'ACTIVE' && coreOf(o.medicationName) === curCore
                );
                const needsDupOverride = marStatus === 'GIVEN' && otherConcurrent.length > 0;
                const dupNoteMissing = needsDupOverride && marNotes.trim().length < 5;
                return (
                  <>
                    {needsDupOverride && (
                      <div className="p-2.5 rounded-lg bg-warning-bg border border-warning-border text-warning-text text-xs">
                        <strong>Duplicate Therapy Warning:</strong> Concurrent active order ({otherConcurrent.map((o: any) => `${o.medicationName} ${o.dose} ${o.frequency}`).join(', ')}) exists. Enter override rationale (min 5 chars) in Notes below to administer.
                      </div>
                    )}
                    <div>
                      <label className="block text-xs font-medium text-text mb-1">
                        {needsDupOverride ? 'Override Rationale / Administration Notes *' : 'Administration Notes (Optional)'}
                      </label>
                      <input
                        type="text"
                        value={marNotes}
                        onChange={(e) => setMarNotes(e.target.value)}
                        placeholder={needsDupOverride ? 'Enter duplicate-therapy override rationale (min 5 chars)...' : 'e.g. Tolerated well, taken with water...'}
                        className="w-full px-3 py-1.5 border border-border rounded-lg text-xs"
                        required={needsDupOverride}
                      />
                    </div>

                    <div className="flex justify-end gap-3 pt-3 border-t border-border">
                      <button
                        type="button"
                        onClick={() => setAdministerOrder(null)}
                        className="px-4 py-2 border border-border rounded-lg text-xs font-medium text-text"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={
                          marSubmitting ||
                          dupNoteMissing ||
                          (Boolean(notDispensed) &&
                            (marEmergencyReason.trim().length < 5 || (!canPrescribeMar && !marEmergencyDoctorId))) ||
                          (marStatus === 'GIVEN' &&
                            !(
                              marChecks.patientVerificationChecked &&
                              marChecks.medicationVerificationChecked &&
                              marChecks.doseVerificationChecked &&
                              marChecks.routeVerificationChecked &&
                              marChecks.timeVerificationChecked
                            ))
                        }
                        className="px-4 py-2 bg-stable hover:bg-stable text-brand-foreground rounded-lg text-xs font-semibold disabled:opacity-50 shadow-sm"
                      >
                        {marSubmitting ? 'Signing...' : 'Sign & Complete Administration'}
                      </button>
                    </div>
                  </>
                );
              })()}
            </form>
          </div>
        )}
      </Dialog>

      {/* New Medication Modal */}
      {showMedModal && (
        <div className="fixed inset-0 z-50 bg-surface/50 flex items-center justify-center p-4">
          <div className="bg-surface rounded-xl shadow-xl max-w-xl w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="border-b border-border pb-3 flex justify-between items-center">
              <h3 className="text-base font-bold text-text">Add Inpatient Medication Order</h3>
              <button
                type="button"
                onClick={() => setShowMedModal(false)}
                className="text-text-muted font-bold"
              >
                x
              </button>
            </div>
            <form onSubmit={handleSaveMed} className="space-y-3">
              {patientAllergies.length > 0 && (
                <div className="p-2.5 rounded-lg bg-critical-bg border border-critical-border text-critical-text text-xs">
                  <strong>Known Allergies:</strong>{' '}
                  {patientAllergies.map((a: any) => `${a.allergen}${a.severity ? ` (${a.severity})` : ''}`).join(', ')}
                </div>
              )}
              {liveMedAllergyConflicts.length > 0 && (
                <div role="alert" className="p-3 rounded-lg bg-critical-bg border border-critical-border text-critical-text text-xs space-y-2">
                  <p className="font-semibold">{liveMedAllergyConflicts[0].warning}</p>
                  <label className="flex items-center gap-2 font-medium cursor-pointer">
                    <input
                      type="checkbox"
                      checked={medAllergyOverride}
                      onChange={(e) => setMedAllergyOverride(e.target.checked)}
                    />
                    <span>Override allergy stop (requires clinical rationale)</span>
                  </label>
                  {medAllergyOverride && (
                    <input
                      type="text"
                      value={medAllergyRationale}
                      onChange={(e) => setMedAllergyRationale(e.target.value)}
                      placeholder="Clinical override rationale (min 5 chars)..."
                      className="w-full px-2.5 py-1.5 border border-critical-border rounded bg-surface text-text text-xs"
                    />
                  )}
                </div>
              )}
              {medModalError && (
                <div role="alert" className="p-2 rounded bg-critical-bg border border-critical-border text-critical-text text-xs">
                  {medModalError}
                </div>
              )}

              <div className="space-y-3">
                {medItems.map((item, idx) => (
                  <div
                    key={idx}
                    className="p-3 rounded-lg border border-border bg-surface-subtle/40 space-y-3"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                        Medicine #{idx + 1}
                      </span>
                      {medItems.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setMedItems((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="text-xs text-critical-text hover:underline font-medium"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-text mb-1">Medication Name *</label>
                      <MedicineAutocompleteInput
                        value={item.medicationName}
                        onChange={(val) => updateMedItem(idx, { medicationName: val })}
                        onSelectMedicine={(med) => handleSelectCatalogMedicine(idx, med)}
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-text mb-1">Dose</label>
                        <input
                          type="text"
                          value={item.dose}
                          onChange={(e) => updateMedItem(idx, { dose: e.target.value })}
                          className="w-full px-3 py-2 border border-border rounded-lg text-xs bg-surface"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-text mb-1">Route</label>
                        <Select
                          value={item.route}
                          onChange={(e) => updateMedItem(idx, { route: e.target.value })}
                          className="w-full px-3 py-2 border border-border rounded-lg text-xs bg-surface"
                        >
                          <option value="ORAL">Oral</option>
                          <option value="IV">IV Infusion / Injection</option>
                          <option value="IM">Intramuscular</option>
                          <option value="SUBCUTANEOUS">Subcutaneous</option>
                          <option value="TOPICAL">Topical</option>
                        </Select>
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-text mb-1">Frequency</label>
                        <Select
                          value={item.frequency}
                          onChange={(e) => updateMedItem(idx, { frequency: e.target.value })}
                          className="w-full px-3 py-2 border border-border rounded-lg text-xs bg-surface"
                        >
                          <option value="STAT">STAT (Immediate Once)</option>
                          <option value="QD">Once Daily (QD)</option>
                          <option value="BID">Twice Daily (BID)</option>
                          <option value="TID">Three Times Daily (TID)</option>
                          <option value="QID">Four Times Daily (QID)</option>
                          <option value="PRN">As Needed (PRN)</option>
                        </Select>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-text mb-1">Instructions</label>
                        <input
                          type="text"
                          value={item.instructions}
                          onChange={(e) => updateMedItem(idx, { instructions: e.target.value })}
                          className="w-full px-3 py-2 border border-border rounded-lg text-xs bg-surface"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex items-center justify-between pt-1">
                <button
                  type="button"
                  onClick={() => setMedItems((prev) => [...prev, { ...EMPTY_MED_ITEM }])}
                  className="px-3 py-1.5 border border-brand text-brand hover:bg-brand/10 rounded-lg text-xs font-semibold"
                >
                  + Add Medicine
                </button>
                <span className="text-[11px] text-text-muted">
                  {medItems.length} {medItems.length === 1 ? 'medicine' : 'medicines'} queued
                </span>
              </div>

              <div className="flex justify-end gap-3 pt-3 border-t border-border">
                <button
                  type="button"
                  onClick={() => setShowMedModal(false)}
                  className="px-4 py-2 border border-border rounded-lg text-xs text-text"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    isSubmittingMed ||
                    (liveMedAllergyConflicts.length > 0 && (!medAllergyOverride || medAllergyRationale.trim().length < 5))
                  }
                  className="px-4 py-2 bg-brand hover:bg-brand-hover text-brand-foreground rounded-lg text-xs font-semibold disabled:opacity-50"
                >
                  {isSubmittingMed
                    ? 'Saving...'
                    : medItems.length > 1
                    ? `Save ${medItems.length} Medication Orders`
                    : 'Save Medication Order'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Stop Medication Reason & Confirmation Modal */}
      <Dialog
        isOpen={Boolean(stopOrderTarget)}
        onClose={() => !stoppingOrder && setStopOrderTarget(null)}
        title="Stop Medication Order"
        description="Discontinue this inpatient medicine and record the clinical reason."
        maxWidth="md"
        zIndex={60}
      >
        {stopOrderTarget && (
          <form onSubmit={submitStopMedication} className="space-y-4">
            <div className="p-3 rounded-lg bg-critical-bg border border-critical-border text-xs text-critical-text space-y-1">
              <p className="font-semibold text-sm">{stopOrderTarget.medicationName}</p>
              <p>
                {stopOrderTarget.dose} • {stopOrderTarget.route} • {stopOrderTarget.frequency}
              </p>
            </div>
            {stopOrderError && (
              <div role="alert" className="p-2.5 rounded-lg bg-critical-bg border border-critical-border text-critical-text text-xs">
                {stopOrderError}
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-text mb-1">
                Reason for stopping {stopOrderTarget.medicationName} *
              </label>
              <textarea
                rows={3}
                value={stopOrderReason}
                onChange={(e) => {
                  setStopOrderReason(e.target.value);
                  if (stopOrderError) setStopOrderError('');
                }}
                placeholder="e.g. Course completed, patient improved, switched to oral therapy, adverse reaction..."
                className="w-full px-3 py-2 border border-border rounded-lg text-xs bg-surface text-text"
                autoFocus
                required
              />
            </div>
            <div className="flex justify-end gap-2.5 pt-3 border-t border-border">
              <button
                type="button"
                onClick={() => setStopOrderTarget(null)}
                disabled={stoppingOrder}
                className="px-4 py-2 border border-border rounded-lg text-xs font-medium text-text"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={stoppingOrder || !stopOrderReason.trim()}
                className="px-4 py-2 bg-critical hover:opacity-90 text-brand-foreground rounded-lg text-xs font-semibold disabled:opacity-50"
              >
                {stoppingOrder ? 'Stopping...' : 'Confirm Stop Medicine'}
              </button>
            </div>
          </form>
        )}
      </Dialog>

      {/* Request Next PRN Doses Modal */}
      <Dialog
        isOpen={Boolean(prnDosesTarget)}
        onClose={() => !requestingDosesFor && setPrnDosesTarget(null)}
        title="Request Next Doses from Pharmacy"
        description="Specify how many doses are needed from the pharmacy."
        maxWidth="sm"
        zIndex={60}
      >
        {prnDosesTarget && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const doses = Number(prnDoseCount);
              if (!Number.isInteger(doses) || doses < 1 || doses > 20) {
                setPrnDoseError('Enter a whole number from 1 to 20.');
                return;
              }
              await submitRequestNextDoses(prnDosesTarget, doses);
            }}
            className="space-y-4"
          >
            <div className="p-3 rounded-lg bg-info-bg border border-info-border text-xs text-info-text">
              <strong>{prnDosesTarget.medicationName}</strong> ({prnDosesTarget.dose} • {prnDosesTarget.frequency})
            </div>
            {prnDoseError && (
              <div role="alert" className="p-2.5 rounded-lg bg-critical-bg border border-critical-border text-critical-text text-xs">
                {prnDoseError}
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-text mb-1">
                Number of doses needed (1–20) *
              </label>
              <input
                type="number"
                min={1}
                max={20}
                step={1}
                value={prnDoseCount}
                onChange={(e) => {
                  setPrnDoseCount(e.target.value);
                  if (prnDoseError) setPrnDoseError('');
                }}
                className="w-full px-3 py-2 border border-border rounded-lg text-xs bg-surface text-text"
                autoFocus
                required
              />
            </div>
            <div className="flex justify-end gap-2.5 pt-3 border-t border-border">
              <button
                type="button"
                onClick={() => setPrnDosesTarget(null)}
                disabled={Boolean(requestingDosesFor)}
                className="px-4 py-2 border border-border rounded-lg text-xs font-medium text-text"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={Boolean(requestingDosesFor)}
                className="px-4 py-2 bg-brand hover:bg-brand-hover text-brand-foreground rounded-lg text-xs font-semibold disabled:opacity-50"
              >
                {requestingDosesFor ? 'Requesting...' : 'Request Doses'}
              </button>
            </div>
          </form>
        )}
      </Dialog>

      {/* Record Structured Allergy Modal */}
      <Dialog
        isOpen={showAllergyModal}
        onClose={() => setShowAllergyModal(false)}
        title="Record Structured Patient Allergy"
        maxWidth="md"
        zIndex={60}
      >
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!admission?.patientId || !allergyForm.allergen.trim() || savingAllergy) return;
            try {
              setSavingAllergy(true);
              await patientsApi.addAllergy(admission.patientId, {
                allergen: allergyForm.allergen.trim(),
                severity: allergyForm.severity,
                reaction: allergyForm.reaction.trim() || undefined,
                notes: allergyForm.notes.trim() || undefined,
              });
              setShowAllergyModal(false);
              setAllergyForm({ allergen: '', severity: 'HIGH', reaction: '', notes: '' });
              showToast('Allergy Recorded', 'Structured allergy added to patient chart.', 'success');
              invalidateClientGetCache('/ipd');
              await loadAllData(true);
            } catch (err: any) {
              showToast('Error', err?.message || 'Failed to record allergy', 'error');
            } finally {
              setSavingAllergy(false);
            }
          }}
          className="space-y-3"
        >
          <div>
            <label className="block text-xs font-medium text-text mb-1">Allergen *</label>
            <input
              type="text"
              required
              value={allergyForm.allergen}
              onChange={(e) => setAllergyForm({ ...allergyForm, allergen: e.target.value })}
              placeholder="e.g. Penicillin, Sulfa, NSAIDs"
              className="w-full px-3 py-2 border border-border rounded-lg text-xs"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-text mb-1">Severity *</label>
              <Select
                value={allergyForm.severity}
                onChange={(e) => setAllergyForm({ ...allergyForm, severity: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-lg text-xs bg-surface"
              >
                <option value="MILD">Mild</option>
                <option value="MODERATE">Moderate</option>
                <option value="HIGH">High / Severe</option>
                <option value="LIFE_THREATENING">Life-Threatening</option>
              </Select>
            </div>
            <div>
              <label className="block text-xs font-medium text-text mb-1">Reaction</label>
              <input
                type="text"
                value={allergyForm.reaction}
                onChange={(e) => setAllergyForm({ ...allergyForm, reaction: e.target.value })}
                placeholder="e.g. Anaphylaxis, Rash"
                className="w-full px-3 py-2 border border-border rounded-lg text-xs"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-text mb-1">Clinical Notes</label>
            <input
              type="text"
              value={allergyForm.notes}
              onChange={(e) => setAllergyForm({ ...allergyForm, notes: e.target.value })}
              placeholder="Additional context..."
              className="w-full px-3 py-2 border border-border rounded-lg text-xs"
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-border">
            <button
              type="button"
              onClick={() => setShowAllergyModal(false)}
              className="px-4 py-2 border border-border rounded-lg text-xs text-text"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingAllergy}
              className="px-4 py-2 bg-brand text-brand-foreground rounded-lg text-xs font-semibold disabled:opacity-50"
            >
              {savingAllergy ? 'Saving...' : 'Save Allergy'}
            </button>
          </div>
        </form>
      </Dialog>

      {/* New Nursing Assessment Modal */}
      {showAssessmentModal && (
        <div className="fixed inset-0 z-50 bg-surface/50 flex items-center justify-center p-4">
          <div className="bg-surface rounded-xl shadow-xl max-w-md w-full p-6 space-y-4">
            <div className="border-b border-border pb-3 flex justify-between items-center">
              <h3 className="text-base font-bold text-text">Record Nursing Assessment</h3>
              <button onClick={() => setShowAssessmentModal(false)} className="text-text-muted font-bold">x</button>
            </div>
            <form onSubmit={handleSaveAssessment} className="space-y-3">
              {assessmentError && (
                <div role="alert" className="p-2.5 rounded-lg bg-critical-bg border border-critical-border text-critical-text text-xs font-medium">
                  {assessmentError}
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-text mb-1">General Condition</label>
                  <Select
                    value={assessmentForm.generalCondition}
                    onChange={(e) => setAssessmentForm({ ...assessmentForm, generalCondition: e.target.value })}
                    className="w-full px-3 py-2 border border-border rounded-lg text-xs bg-surface"
                  >
                    <option value="STABLE">Stable</option>
                    <option value="GUARDED">Guarded</option>
                    <option value="CRITICAL">Critical</option>
                  </Select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-text mb-1">Pain Score (0-10)</label>
                  <input
                    type="number"
                    min="0"
                    max="10"
                    value={assessmentForm.painScore}
                    onChange={(e) => setAssessmentForm({ ...assessmentForm, painScore: Number(e.target.value) })}
                    className="w-full px-3 py-2 border border-border rounded-lg text-xs"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-text mb-1">Mobility</label>
                  <input
                    type="text"
                    value={assessmentForm.mobility}
                    onChange={(e) => setAssessmentForm({ ...assessmentForm, mobility: e.target.value })}
                    className="w-full px-3 py-2 border border-border rounded-lg text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-text mb-1">Fall Risk</label>
                  <Select
                    value={assessmentForm.fallRisk}
                    onChange={(e) => setAssessmentForm({ ...assessmentForm, fallRisk: e.target.value })}
                    className="w-full px-3 py-2 border border-border rounded-lg text-xs bg-surface"
                  >
                    <option value="Low">Low Risk</option>
                    <option value="Moderate">Moderate Risk</option>
                    <option value="High">High Risk</option>
                  </Select>
                </div>
              </div>
              <div className="border-t border-border pt-3 space-y-2">
                <p className="text-xs font-semibold text-text">Structured Vitals &amp; NEWS2</p>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[11px] text-text-muted mb-0.5">RR (/min) *</label>
                    <input type="number" required min="4" max="60" placeholder="Enter RR" value={assessmentForm.respiratoryRate} onChange={(e) => setAssessmentForm({ ...assessmentForm, respiratoryRate: e.target.value })} className="w-full px-2.5 py-1.5 border border-border rounded-lg text-xs" />
                  </div>
                  <div>
                    <label className="block text-[11px] text-text-muted mb-0.5">SpO2 (%) *</label>
                    <input type="number" required min="50" max="100" placeholder="Enter SpO2" value={assessmentForm.spo2} onChange={(e) => setAssessmentForm({ ...assessmentForm, spo2: e.target.value })} className="w-full px-2.5 py-1.5 border border-border rounded-lg text-xs" />
                  </div>
                  <div>
                    <label className="block text-[11px] text-text-muted mb-0.5">Pulse (bpm) *</label>
                    <input type="number" required min="20" max="250" placeholder="Enter Pulse" value={assessmentForm.pulse} onChange={(e) => setAssessmentForm({ ...assessmentForm, pulse: e.target.value })} className="w-full px-2.5 py-1.5 border border-border rounded-lg text-xs" />
                  </div>
                  <div>
                    <label className="block text-[11px] text-text-muted mb-0.5">BP Systolic *</label>
                    <input type="number" required min="40" max="300" placeholder="Enter SBP" value={assessmentForm.bpSystolic} onChange={(e) => setAssessmentForm({ ...assessmentForm, bpSystolic: e.target.value })} className="w-full px-2.5 py-1.5 border border-border rounded-lg text-xs" />
                  </div>
                  <div>
                    <label className="block text-[11px] text-text-muted mb-0.5">BP Diastolic *</label>
                    <input type="number" required min="20" max="180" placeholder="Enter DBP" value={assessmentForm.bpDiastolic} onChange={(e) => setAssessmentForm({ ...assessmentForm, bpDiastolic: e.target.value })} className="w-full px-2.5 py-1.5 border border-border rounded-lg text-xs" />
                  </div>
                  <div>
                    <label className="block text-[11px] text-text-muted mb-0.5">Temp (°C) *</label>
                    <input type="number" required step="0.1" min="25" max="45" placeholder="Enter Temp" value={assessmentForm.temperature} onChange={(e) => setAssessmentForm({ ...assessmentForm, temperature: e.target.value })} className="w-full px-2.5 py-1.5 border border-border rounded-lg text-xs" />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2 items-center pt-1">
                  <div>
                    <label className="block text-[11px] text-text-muted mb-0.5">Consciousness (AVPU)</label>
                    <Select
                      value={assessmentForm.consciousness}
                      onChange={(e) =>
                        setAssessmentForm({
                          ...assessmentForm,
                          consciousness: e.target.value as 'ALERT' | 'CONFUSION' | 'VOICE' | 'PAIN' | 'UNRESPONSIVE',
                        })
                      }
                      className="w-full px-2.5 py-1.5 border border-border rounded-lg text-xs bg-surface"
                    >
                      <option value="ALERT">Alert (A)</option>
                      <option value="CONFUSION">New Confusion (C)</option>
                      <option value="VOICE">Responds to Voice (V)</option>
                      <option value="PAIN">Responds to Pain (P)</option>
                      <option value="UNRESPONSIVE">Unresponsive (U)</option>
                    </Select>
                    <Select
                      value={assessmentForm.spo2Scale}
                      onChange={(e) =>
                        setAssessmentForm({
                          ...assessmentForm,
                          spo2Scale: e.target.value as 'SCALE_1' | 'SCALE_2',
                        })
                      }
                      className="w-full px-2.5 py-1.5 border border-border rounded-lg text-xs bg-surface mt-1.5"
                    >
                      <option value="SCALE_1">SpO2 Scale 1 (Standard)</option>
                      <option value="SCALE_2">SpO2 Scale 2 (Hypercapnic)</option>
                    </Select>
                  </div>
                  <label className="flex items-center gap-2 text-xs text-text pt-4 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={assessmentForm.onOxygen}
                      onChange={(e) => setAssessmentForm({ ...assessmentForm, onOxygen: e.target.checked })}
                    />
                    On Supplemental O2 (+2)
                  </label>
                </div>
                {(() => {
                  const hasAny =
                    assessmentForm.respiratoryRate ||
                    assessmentForm.spo2 ||
                    assessmentForm.bpSystolic ||
                    assessmentForm.pulse ||
                    assessmentForm.temperature;
                  if (!hasAny) return null;
                  const preview = calculateNews2({
                    respRate: assessmentForm.respiratoryRate ? Number(assessmentForm.respiratoryRate) : undefined,
                    spo2: assessmentForm.spo2 ? Number(assessmentForm.spo2) : undefined,
                    spo2Scale: assessmentForm.spo2Scale,
                    onOxygen: assessmentForm.onOxygen,
                    bpSystolic: assessmentForm.bpSystolic ? Number(assessmentForm.bpSystolic) : undefined,
                    pulse: assessmentForm.pulse ? Number(assessmentForm.pulse) : undefined,
                    temperature: assessmentForm.temperature ? Number(assessmentForm.temperature) : undefined,
                    consciousness: assessmentForm.consciousness,
                  });
                  return (
                    <div
                      className={`p-2.5 rounded-lg border text-xs ${
                        preview.risk === 'HIGH'
                          ? 'bg-critical-bg border-critical-border text-critical-text'
                          : preview.risk === 'MEDIUM'
                            ? 'bg-warning-bg border-warning-border text-warning-text'
                            : 'bg-stable-bg border-stable-border text-stable-text'
                      }`}
                    >
                      <div className="font-bold">
                        Live NEWS2 Preview: {preview.score} ({preview.risk}
                        {preview.redFlag ? ' • RED FLAG' : ''})
                      </div>
                      <div className="text-[11px] mt-0.5">{preview.escalationAlert}</div>
                    </div>
                  );
                })()}
              </div>
              <div>
                <label className="block text-xs font-medium text-text mb-1">Clinical Notes</label>
                <textarea
                  rows={2}
                  value={assessmentForm.notes}
                  onChange={(e) => setAssessmentForm({ ...assessmentForm, notes: e.target.value })}
                  className="w-full px-3 py-2 border border-border rounded-lg text-xs"
                />
              </div>
              <div className="flex justify-end gap-3 pt-3 border-t border-border">
                <button
                  type="button"
                  onClick={() => setShowAssessmentModal(false)}
                  className="px-4 py-2 border border-border rounded-lg text-xs text-text"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-brand hover:bg-brand-hover text-brand-foreground rounded-lg text-xs font-semibold"
                >
                  Save Assessment
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* New IO Modal */}
      {showIoModal && (
        <div className="fixed inset-0 z-50 bg-surface/50 flex items-center justify-center p-4">
          <div className="bg-surface rounded-xl shadow-xl max-w-md w-full p-6 space-y-4">
            <div className="border-b border-border pb-3 flex justify-between items-center">
              <h3 className="text-base font-bold text-text">Log Intake / Output</h3>
              <button onClick={() => setShowIoModal(false)} className="text-text-muted font-bold">x</button>
            </div>
            <form onSubmit={handleSaveIo} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-text mb-1">Type</label>
                  <Select
                    value={ioForm.type}
                    onChange={(e) => setIoForm({ ...ioForm, type: e.target.value })}
                    className="w-full px-3 py-2 border border-border rounded-lg text-xs bg-surface"
                  >
                    <option value="INTAKE">Intake</option>
                    <option value="OUTPUT">Output</option>
                  </Select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-text mb-1">Category</label>
                  <input
                    type="text"
                    value={ioForm.category}
                    onChange={(e) => setIoForm({ ...ioForm, category: e.target.value })}
                    placeholder="ORAL / IV / URINE / DRAIN"
                    className="w-full px-3 py-2 border border-border rounded-lg text-xs"
                    required
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-text mb-1">Amount (ml)</label>
                <input
                  type="number"
                  value={ioForm.amount}
                  onChange={(e) => setIoForm({ ...ioForm, amount: Number(e.target.value) })}
                  className="w-full px-3 py-2 border border-border rounded-lg text-xs"
                  required
                />
              </div>
              <div className="flex justify-end gap-3 pt-3 border-t border-border">
                <button
                  type="button"
                  onClick={() => setShowIoModal(false)}
                  className="px-4 py-2 border border-border rounded-lg text-xs text-text"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-brand hover:bg-brand-hover text-brand-foreground rounded-lg text-xs font-semibold"
                >
                  Save Entry
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* New Doctor Round Modal */}
      {showRoundModal && (
        <div className="fixed inset-0 z-50 bg-surface/50 flex items-center justify-center p-4">
          <div className="bg-surface rounded-xl shadow-xl max-w-lg w-full p-6 space-y-4">
            <div className="border-b border-border pb-3 flex justify-between items-center">
              <h3 className="text-base font-bold text-text">Document Daily Round</h3>
              <button onClick={() => setShowRoundModal(false)} className="text-text-muted font-bold">x</button>
            </div>
            <form onSubmit={handleSaveRound} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-text mb-1">Progress Notes *</label>
                <textarea
                  rows={3}
                  value={roundForm.progressNote}
                  onChange={(e) => setRoundForm({ ...roundForm, progressNote: e.target.value })}
                  placeholder="Patient reports pain subsided, afebrile, wound clean..."
                  className="w-full px-3 py-2 border border-border rounded-lg text-xs"
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-text mb-1">Clinical Assessment</label>
                <input
                  type="text"
                  value={roundForm.assessment}
                  onChange={(e) => setRoundForm({ ...roundForm, assessment: e.target.value })}
                  placeholder="Post-op Day 1, recovering smoothly"
                  className="w-full px-3 py-2 border border-border rounded-lg text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-text mb-1">Care Plan</label>
                <input
                  type="text"
                  value={roundForm.plan}
                  onChange={(e) => setRoundForm({ ...roundForm, plan: e.target.value })}
                  placeholder="Step down IV fluids, encourage ambulation"
                  className="w-full px-3 py-2 border border-border rounded-lg text-xs"
                />
              </div>
              <div className="flex justify-end gap-3 pt-3 border-t border-border">
                <button
                  type="button"
                  onClick={() => setShowRoundModal(false)}
                  className="px-4 py-2 border border-border rounded-lg text-xs text-text"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-brand hover:bg-brand-hover text-brand-foreground rounded-lg text-xs font-semibold"
                >
                  Save Progress Note
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Confirm Discharge Dialog */}
      <Dialog
        isOpen={confirmDischargeOpen}
        onClose={() => !discharging && setConfirmDischargeOpen(false)}
        title="Confirm Patient Discharge"
        description="This will finalize the admission as DISCHARGED, release the assigned bed, and create a terminal cleaning task."
      >
        <div className="space-y-4">
          {!billingClearance?.cleared && (
            <div className="p-3 rounded-lg border border-warning-border bg-warning-bg text-warning-text text-xs">
              Note: Billing clearance is currently pending. Discharge will be blocked if unpaid inpatient invoices exist.
            </div>
          )}
          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <button
              type="button"
              onClick={() => setConfirmDischargeOpen(false)}
              disabled={discharging}
              className="px-4 py-2 border border-border rounded-lg text-xs text-text disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleFinalDischarge}
              disabled={discharging}
              className="px-4 py-2 bg-critical text-brand-foreground rounded-lg text-xs font-semibold disabled:opacity-50"
            >
              {discharging ? 'Discharging...' : 'Confirm Discharge & Release Bed'}
            </button>
          </div>
        </div>
      </Dialog>

      {/* OPD Prescription Import Preview Modal */}
      <Dialog
        isOpen={Boolean(opdRxPreview)}
        onClose={() => setOpdRxPreview(null)}
        title="Import Signed OPD Prescriptions to IPD MAR"
      >
        <div className="space-y-4 text-xs">
          <p className="text-text-muted">
            Review signed/dispensed outpatient medications before adding them to the Inpatient MAR. Duplicates and allergy conflicts are flagged automatically.
          </p>
          <div className="max-h-72 overflow-y-auto divide-y divide-border border border-border rounded-lg">
            {(opdRxPreview || []).map((item: any, idx: number) => (
              <div key={idx} className="p-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-text">
                    {item.drugName} — {item.dose} ({item.frequency}, {item.route})
                  </div>
                  <div className="text-text-muted mt-0.5">
                    Rx #{item.prescriptionNumber} • {item.prescriberName}
                    {item.duration ? ` • ${item.duration}` : ''}
                  </div>
                  {item.allergyConflict && (
                    <div className="text-critical-text font-semibold mt-1">
                      Blocked: Active allergy to {item.allergyConflict}
                    </div>
                  )}
                  {item.duplicateTherapyWith && (
                    <div className="text-warning-text font-semibold mt-1">
                      Duplicate therapy warning: {item.duplicateTherapyWith} already active on MAR
                    </div>
                  )}
                </div>
                <span
                  className={`px-2 py-0.5 rounded font-semibold ${
                    item.allergyConflict
                      ? 'bg-critical-bg text-critical-text'
                      : item.exactExists
                        ? 'bg-surface-subtle text-text-muted'
                        : item.duplicateTherapyWith
                          ? 'bg-warning-bg text-warning-text'
                          : 'bg-stable-bg text-stable-text'
                  }`}
                >
                  {item.allergyConflict
                    ? 'Allergy Block'
                    : item.exactExists
                      ? 'Already on MAR'
                      : item.duplicateTherapyWith
                        ? 'Duplicate Therapy'
                        : 'Ready to Import'}
                </span>
              </div>
            ))}
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <button
              type="button"
              onClick={() => setOpdRxPreview(null)}
              className="px-4 py-2 border border-border rounded-lg text-xs text-text"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={importingOpdRx || !(opdRxPreview || []).some((i: any) => i.eligible)}
              onClick={async () => {
                try {
                  setImportingOpdRx(true);
                  const res = await ipdApi.importOpdPrescriptions(id);
                  setOpdRxPreview(null);
                  const msgText = res.message || 'Imported signed OPD prescriptions to MAR.';
                  setMsg({ type: 'success', text: msgText });
                  showToast('OPD Rx Import', msgText, 'success');
                  invalidateClientGetCache('/ipd');
                  await loadAllData(true);
                } catch (err: any) {
                  const errText = err?.message || 'Failed to import OPD prescriptions';
                  setMsg({ type: 'error', text: errText });
                  showToast('Import Failed', errText, 'error');
                } finally {
                  setImportingOpdRx(false);
                }
              }}
              className="px-4 py-2 bg-brand hover:bg-brand-hover text-brand-foreground rounded-lg text-xs font-semibold disabled:opacity-50"
            >
              {importingOpdRx ? 'Importing...' : 'Confirm Import to MAR'}
            </button>
          </div>
        </div>
      </Dialog>

      {/* Toast Notification Container (Top-Right) */}
      <ToastContainer
        toasts={toasts}
        onDismiss={(toastId) => setToasts((prev) => prev.filter((t) => t.id !== toastId))}
      />
    </div>
  );
}
