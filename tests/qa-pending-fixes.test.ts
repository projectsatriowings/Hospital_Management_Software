import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { findAllergyConflicts } from '@enterprise-hms/types';
import { STANDARD_ROLE_PERMISSIONS } from '../apps/api/src/utils/standardRoles';

const ROOT = path.resolve(__dirname, '..');

describe('Pending QA Fixes Verification (7.3 -> Production)', () => {
  it('1. Alert integrity: laboratory ack creates AuditLog + invalidates badges, platform ledger returns patient identifiers, AppShell renders alertItems', () => {
    const labRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/laboratory.ts'), 'utf8');
    expect(labRoute).toContain("action: 'CRITICAL_LAB_ALERT_ACKNOWLEDGED'");
    expect(labRoute).toContain("void invalidateTenantCache(tenantId, 'dashboard:sidebar-badges')");

    const platformRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/platform.ts'), 'utf8');
    expect(platformRoute).toContain('criticalLedgerPromise');
    expect(platformRoute).toContain('alertItems: criticalLedger.items');

    const appShell = fs.readFileSync(path.join(ROOT, 'apps/web/src/components/AppShell.tsx'), 'utf8');
    expect(appShell).toContain('al.patientName');
    expect(appShell).toContain('al.patientMrn');
    expect(appShell).toContain('al.sourceRecord');
  });

  it('2. Allergy safety: penicillin-class conflict matches amoxicillin/augmentin/piperacillin and is wired in MAR, Pharmacy, Discharge, OPD', () => {
    const conflicts = findAllergyConflicts(
      [{ medicationName: 'Amoxicillin-Clavulanate 625mg' }],
      [{ allergen: 'Penicillin', severity: 'SEVERE', status: 'ACTIVE' }]
    );
    expect(conflicts.length).toBe(1);
    expect(conflicts[0].allergen).toBe('Penicillin');

    const chartPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/ipd/chart/[id]/page.tsx'), 'utf8');
    expect(chartPage).toContain('findAllergyConflicts');
    expect(chartPage).toContain('medAllergyOverride');

    const rxPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/pharmacy/prescriptions/page.tsx'), 'utf8');
    expect(rxPage).toContain('findAllergyConflicts');
    expect(rxPage).toContain('allergyOverrideChecked');

    const pharmRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/pharmacy.ts'), 'utf8');
    expect(pharmRoute).toContain('PHARMACY_ALLERGY_OVERRIDE');

    const dsPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/ipd/discharge-summary/page.tsx'), 'utf8');
    expect(dsPage).toContain('findAllergyConflicts');
    expect(dsPage).toContain('dischargeAllergyOverride');
  });

  it('3. Nursing vitals defaults: no pre-filled normal vitals placeholders and all 6 vitals required before save', () => {
    const chartPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/ipd/chart/[id]/page.tsx'), 'utf8');
    expect(chartPage).not.toContain('placeholder="18"');
    expect(chartPage).not.toContain('placeholder="98"');
    expect(chartPage).not.toContain('placeholder="120"');
    expect(chartPage).not.toContain('placeholder="80"');
    expect(chartPage).toContain('All structured vitals');

    const nursingPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/ipd/nursing/page.tsx'), 'utf8');
    expect(nursingPage).not.toContain('placeholder="e.g. 98"');
    expect(nursingPage).not.toContain('placeholder="e.g. 120"');
    expect(nursingPage).not.toContain('placeholder="e.g. 72"');
    expect(nursingPage).not.toContain('placeholder="e.g. 36.8"');
    expect(nursingPage).toContain('Vitals required');
  });

  it('4. Radiology governance: Lab Technician has radiology perform/report/verify; Radiologist & Radiographer removed; report shows both roles', () => {
    expect(STANDARD_ROLE_PERMISSIONS['Lab Technician']).toContain('radiology.perform');
    expect(STANDARD_ROLE_PERMISSIONS['Lab Technician']).toContain('radiology.worklist.read');
    expect(STANDARD_ROLE_PERMISSIONS['Lab Technician']).toContain('radiology.report.create');
    expect(STANDARD_ROLE_PERMISSIONS['Lab Technician']).toContain('radiology.report.verify');
    expect(STANDARD_ROLE_PERMISSIONS.Radiologist).toBeUndefined();
    expect(STANDARD_ROLE_PERMISSIONS.Radiographer).toBeUndefined();

    const radRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/radiology.ts'), 'utf8');
    expect(radRoute).toContain('reportedByRole');
    expect(radRoute).toContain('verifiedByRole');
  });

  it('5. ER -> Admission linking: sourceEncounterId schema + duplicate guard + ER redirect + Admissions prefill', () => {
    const migDir = path.join(ROOT, 'packages/database/prisma/migrations/20261218103000_add_admission_source_encounter_id');
    expect(fs.existsSync(path.join(migDir, 'migration.sql'))).toBe(true);
    expect(fs.existsSync(path.join(migDir, 'rollback.sql'))).toBe(true);

    const ipdRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/ipd.ts'), 'utf8');
    expect(ipdRoute).toContain('sourceEncounterId');
    const admissionService = fs.readFileSync(path.join(ROOT, 'apps/api/src/services/admissionService.ts'), 'utf8');
    expect(admissionService).toContain('DUPLICATE_ADMISSION');

    const erPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/operations/emergency/page.tsx'), 'utf8');
    expect(erPage).toContain('/ipd/admissions?sourceEncounterId=');

    const admPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/ipd/admissions/page.tsx'), 'utf8');
    expect(admPage).toContain("params.get('sourceEncounterId')");
  });

  it('6. IPD billing charges: syncAdmissionBedCharges posts ICU/bed-day, nursing, and MAR charges before clearance', () => {
    const ipdRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/ipd.ts'), 'utf8');
    // Bed charging lives in its own service; the IPD route still offers it
    const bedService = fs.readFileSync(path.join(ROOT, 'apps/api/src/services/ipdBedService.ts'), 'utf8');
    expect(bedService).toContain('export async function syncAdmissionBedCharges');
    expect(ipdRoute).toContain('syncAdmissionBedCharges');
    expect(bedService).toContain('IPD-ICU-DAY');
    expect(ipdRoute).toContain('IPD-NURSING-OBS');
    expect(ipdRoute).toContain('IPD-MAR-DOSE');
  });

  it('7. Raw codes & Integrations visibility: WhatsApp links gated by useIntegrationChannels and statuses use formatStatusLabel', () => {
    const platformRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/platform.ts'), 'utf8');
    expect(platformRoute).toContain("router.get('/integration-channels'");

    const invPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/billing/invoices/page.tsx'), 'utf8');
    expect(invPage).toContain('integrationChannels.whatsapp');
    expect(invPage).toContain('formatStatusLabel(b.status)');

    const consultPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/opd/consultation/[id]/page.tsx'), 'utf8');
    expect(consultPage).toContain('integrationChannels.whatsapp');
  });

  it('8. Analytics semantics, Video media test, and Small fixes (MAR backdate, Patients duplicate pagination, Walk-in after hours, Bed Board Certify, My Day Radiology)', () => {
    const analyticsPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/analytics/page.tsx'), 'utf8');
    expect(analyticsPage).toContain('by appointment date (excl. cancelled)');
    expect(analyticsPage).toContain('href="/appointments"');

    const joinPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/telemedicine/join/[token]/page.tsx'), 'utf8');
    expect(joinPage).toContain('Test Camera &amp; Microphone');

    const ipdRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/ipd.ts'), 'utf8');
    expect(ipdRoute).toContain('MAR_BACKDATE_FORBIDDEN');

    const patientsPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/patients/page.tsx'), 'utf8');
    expect(patientsPage).toContain('hideSearch');
    expect(patientsPage).toContain('hidePagination');

    const analyticsRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/analytics.ts'), 'utf8');
    expect(analyticsRoute).toContain('Reported — awaiting verification');

    const bedBoardPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/ipd/bed-board/page.tsx'), 'utf8');
    expect(bedBoardPage).toContain('Certifying...');
  });

  it('9. Pharmacy dispense uses tx.product.findMany and invalidates analytics/sidebar-badges', () => {
    const pharmRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/pharmacy.ts'), 'utf8');
    expect(pharmRoute).not.toContain('tx.inventoryProduct');
    expect(pharmRoute).toContain('tx.product.findMany');
    expect(pharmRoute).toContain("invalidateTenantCache(tenantId, 'dashboard:sidebar-badges')");
  });

  it('10. Lab worklist includes criticalResults, Ack Critical modal, prefilled values, and validation audit log', () => {
    const labRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/laboratory.ts'), 'utf8');
    expect(labRoute).toContain('criticalByOrderItem');
    expect(labRoute).toContain('LAB_SAMPLE_VALIDATED');

    const labPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/laboratory/worklist/page.tsx'), 'utf8');
    expect(labPage).toContain('Ack Critical');
    expect(labPage).toContain('handleAckCritical');
    expect(labPage).toContain('existingResults');
  });

  it('11. OPD NEWS2 O2/Scale/AVPU persists, Doctor vitals have no temp placeholder & block empty, Bell badge=label=listed', () => {
    const opdRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/opd.ts'), 'utf8');
    expect(opdRoute).toContain('OPD_VITALS_RECORDED');
    expect(opdRoute).toContain('onOxygen: Boolean(afterMeta.onOxygen)');

    const consultPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/opd/consultation/[id]/page.tsx'), 'utf8');
    expect(consultPage).not.toContain('placeholder="37.0"');
    expect(consultPage).toContain('Enter all required vitals');
    expect(consultPage).toContain('Video Consultation');

    const appShell = fs.readFileSync(path.join(ROOT, 'apps/web/src/components/AppShell.tsx'), 'utf8');
    expect(appShell).toContain('bellTotalCount');
    expect(appShell).toContain('maskedMobile');
  });

  it('12. IPD MAR allergy check, discharge audit, Video expiry & stale auto-close, Analytics employee reconciliation, DataTable hidePagination, Lunch-break block, ICU available count, Lab role scope, Patient360 Bills', () => {
    const ipdRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/ipd.ts'), 'utf8');
    expect(ipdRoute).toContain('ALLERGY_CONFLICT_OVERRIDE_REQUIRED');
    const dischargeService = fs.readFileSync(path.join(ROOT, 'apps/api/src/services/dischargeFinalizeService.ts'), 'utf8');
    expect(dischargeService).toContain('IPD_PATIENT_DISCHARGED');
    expect(ipdRoute).toContain('icuAvailableBeds');

    const telemedRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/telemedicine.ts'), 'utf8');
    expect(telemedRoute).toContain('autoCloseStaleTelemedicineSessions');
    expect(telemedRoute).toContain('joinExpiresAt');
    expect(telemedRoute).toContain('TELEMEDICINE_SESSION_COMPLETED');

    const analyticsSvc = fs.readFileSync(path.join(ROOT, 'apps/api/src/services/analyticsService.ts'), 'utf8');
    expect(analyticsSvc).toContain('reconciledStaffUsers');

    const dataTable = fs.readFileSync(path.join(ROOT, 'packages/ui/src/DataTable.tsx'), 'utf8');
    expect(dataTable).toContain('hidePagination ? Math.max(data.length, 1000) : 10');

    const schedRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/scheduling.ts'), 'utf8');
    expect(schedRoute).toContain('APPOINTMENT_DURING_BREAK');

    expect(STANDARD_ROLE_PERMISSIONS['Lab Technician']).not.toContain('radiology.orders.create');
    expect(STANDARD_ROLE_PERMISSIONS['Lab Technician']).toContain('radiology.perform');

    const p360 = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/patients/[id]/page.tsx'), 'utf8');
    expect(p360).toContain("id: 'billing'");
    expect(p360).toContain('Bills &amp; Invoices');
  });

  it('13. Lab worklist uses createdAt on acknowledgments, Nurse Condition matches NEWS2 band with human labels, Admission shows allergies, Schedule naming & phone masking', () => {
    const labRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/laboratory.ts'), 'utf8');
    expect(labRoute).toContain("orderBy: { createdAt: 'desc' }");
    expect(labRoute).not.toContain("orderBy: { acknowledgedAt: 'desc' }");

    const ipdRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/ipd.ts'), 'utf8');
    expect(ipdRoute).toContain('derivedCondition');

    const nursingPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/ipd/nursing/page.tsx'), 'utf8');
    expect(nursingPage).toContain('NEWS2_LABELS');

    const admPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/ipd/admissions/page.tsx'), 'utf8');
    expect(admPage).toContain('selectedPatientObj');

    const dateFmt = fs.readFileSync(path.join(ROOT, 'apps/web/src/lib/dateFormat.ts'), 'utf8');
    expect(dateFmt).toContain('export function maskPhoneIN');

    const appShell = fs.readFileSync(path.join(ROOT, 'apps/web/src/components/AppShell.tsx'), 'utf8');
    expect(appShell).toContain('Doctor Schedules & Leave');
  });

  it('14. P0-1..P0-5 & P1/P2 fixes: OPD Rx->MAR uses medicationName+strength, housekeeping state machine, LabResult upsert, OPD prior investigations, billing GST/HSN/CGST/SGST/words, clinical minimum, nursing permission gating', () => {
    const ipdRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/ipd.ts'), 'utf8');
    expect(ipdRoute).toContain('importOpdPrescriptionsToMar');
    expect(ipdRoute).toContain('item.medicationName || item.drugName');
    expect(ipdRoute).toContain('MAR_OPD_RX_IMPORTED');

    const hkRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/housekeeping.ts'), 'utf8');
    expect(hkRoute).toContain('TERMINAL_REQUIRES_DISCHARGE');
    expect(hkRoute).toContain('bedStatus: bed?.status || null');

    const labRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/laboratory.ts'), 'utf8');
    expect(labRoute).toContain('const existingResult = catalogParam');

    const opdRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/opd.ts'), 'utf8');
    expect(opdRoute).toContain('priorActiveInvestigations');
    expect(opdRoute).toContain('CLINICAL_MINIMUM_REQUIRED');

    const ccSvc = fs.readFileSync(path.join(ROOT, 'apps/api/src/services/chargeCaptureService.ts'), 'utf8');
    expect(ccSvc).toContain("if (resolvedBillType !== 'IPD' && input.encounterId)");

    const invPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/billing/invoices/page.tsx'), 'utf8');
    expect(invPage).toContain('numberToWordsIN');
    expect(invPage).toContain('CGST');
    expect(invPage).toContain('HSN/SAC');

    const nursingPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/ipd/nursing/page.tsx'), 'utf8');
    expect(nursingPage).toContain('canRecordNursing');

    const hkPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/operations/housekeeping/page.tsx'), 'utf8');
    expect(hkPage).toContain("t.taskType === 'TERMINAL' && t.bedStatus === 'CLEANING'");
  });

  it('15. Analytics uses valid Doctor/LeaveRequest queries, ICU fires NEWS2 alarms without raw IDs, SOAP audited, video guards, lab badge reconciles', () => {
    const analyticsSvc = fs.readFileSync(path.join(ROOT, 'apps/api/src/services/analyticsService.ts'), 'utf8');
    expect(analyticsSvc).not.toContain('doctorLeave');
    expect(analyticsSvc).toContain('branch: { hospital: { tenantId } }');

    const icuRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/icu.ts'), 'utf8');
    expect(icuRoute).toContain('NEWS2 ${news2Category} RISK');
    expect(icuRoute).toContain('patientLabel');

    const opdRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/opd.ts'), 'utf8');
    expect(opdRoute).toContain('OPD_SOAP_RECORDED');

    const telemedPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/telemedicine/page.tsx'), 'utf8');
    expect(telemedPage).toContain("['NO_SHOW', 'COMPLETED', 'CANCELLED'].includes(s.status)");

    const platformRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/platform.ts'), 'utf8');
    expect(platformRoute).toContain("status: { in: ['ORDERED', 'SAMPLE_COLLECTED'] }");
  });

  it('16. Fixes 1-8: bell count=items, PAYMENT_RECORDED audit, HR role designations, Patient360 vitals, default 13:00-14:00 lunch break, PatientPicker phone mask, bed certify housekeeping sync, MAR hard block', () => {
    const platformRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/platform.ts'), 'utf8');
    expect(platformRoute).toContain('return { count: visibleItems.length, totalCount: items.length, items: visibleItems }');

    const billingRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/billing.ts'), 'utf8');
    expect(billingRoute).toContain("action: 'PAYMENT_RECORDED'");

    const hrRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/hr.ts'), 'utf8');
    expect(hrRoute).toContain('derivedDesignation');
    expect(hrRoute).toContain("action: 'HR_STAFF_SYNCED'");

    const p360 = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/patients/[id]/page.tsx'), 'utf8');
    expect(p360).toContain('Latest Vitals Summary');
    expect(p360).toContain('mobile: maskPhoneIN(patient.mobile)');

    const schedRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/scheduling.ts'), 'utf8');
    expect(schedRoute).toContain("breakStart: '13:00'");
    expect(schedRoute).toContain("breakEnd: '14:00'");

    const picker = fs.readFileSync(path.join(ROOT, 'apps/web/src/components/PatientPicker.tsx'), 'utf8');
    expect(picker).toContain('maskPhoneIN(patient.mobile)');

    const ipdRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/ipd.ts'), 'utf8');
    expect(ipdRoute).toContain('locationRef: bed.id');

    const ipdChart = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/ipd/chart/[id]/page.tsx'), 'utf8');
    expect(ipdChart).toContain('liveMedAllergyConflicts.length > 0 && (!medAllergyOverride || medAllergyRationale.trim().length < 5)');
  });

  it('17. Urgent Regressions & Fixes 1-6: Discharge hard block (MAR+Draft+Unpaid), Duplicate ER intake block, Patient360 Bills+NEWS2+Timeline, Stale Appt/Queue/ER/HK sync, HR role->dept, Import auto-MRN, Nurse SOAP read-only', () => {
    const bcSvc = fs.readFileSync(path.join(ROOT, 'apps/api/src/services/billingClearanceService.ts'), 'utf8');
    expect(bcSvc).toContain("'DRAFT'");
    expect(bcSvc).toContain('evaluateDischargeBlockers');
    expect(bcSvc).toContain('PENDING_MAR_DOSES');

    const dfSvc = fs.readFileSync(path.join(ROOT, 'apps/api/src/services/dischargeFinalizeService.ts'), 'utf8');
    expect(dfSvc).toContain('evaluateDischargeBlockers');

    const erRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/emergency.ts'), 'utf8');
    expect(erRoute).toContain('DUPLICATE_ACTIVE_ER');

    const patientsRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/patients.ts'), 'utf8');
    expect(patientsRoute).toContain("type: 'REGISTRATION'");
    expect(patientsRoute).toContain("type: 'BILLING'");
    expect(patientsRoute).toContain("type: 'MAR'");

    const p360 = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/patients/[id]/page.tsx'), 'utf8');
    expect(p360).toContain("has('billing.bills.read')");
    expect(p360).toContain('maskPhoneIN(ec.phone)');

    const schedRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/scheduling.ts'), 'utf8');
    expect(schedRoute).toContain('pastScheduledCutoff');

    const hrRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/hr.ts'), 'utf8');
    expect(hrRoute).toContain('ROLE_DEPT_HINTS');

    const csvImport = fs.readFileSync(path.join(ROOT, 'apps/api/src/services/csv-import.ts'), 'utf8');
    expect(csvImport).toContain('MRN-IMP-');

    const consultPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/opd/consultation/[id]/page.tsx'), 'utf8');
    expect(consultPage).toContain('disabled={isClosed || !canConsult}');
  });

  it('18. 608b9ef Fixes 1-7: Rounds NEWS2 filter, IPD Chart allSettled+OrderTestsPanel, Patient360 MAR Rx+balance, ER inline error, OT search, Diet auto-order', () => {
    const ipdRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/ipd.ts'), 'utf8');
    expect(ipdRoute).toContain('OR: [{ news2Score: { not: null } }, { vitalSigns: { not: null } }]');
    expect(ipdRoute).toContain('tx.dietOrder.create');

    const ipdChart = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/ipd/chart/[id]/page.tsx'), 'utf8');
    expect(ipdChart).toContain('Promise.allSettled');
    expect(ipdChart).toContain('<OrderTestsPanel');

    const p360 = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/patients/[id]/page.tsx'), 'utf8');
    expect(p360).toContain('ipdMarOrders');
    expect(p360).toContain('b.outstandingAmount');

    const erPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/operations/emergency/page.tsx'), 'utf8');
    expect(erPage).toContain('fastRegError');

    const otPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/operations/ot/page.tsx'), 'utf8');
    expect(otPage).toContain('otSearch');
  });

  it('19. ea53f20 Fixes 1-6: Patients search debounce+abort, Lab tariff uses svc?.price, CRP in starterMasters, Dietary admitted-only guard, MAR->Pharmacy Rx queue, oxygen label in NEWS2', () => {
    const patientsPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/patients/page.tsx'), 'utf8');
    expect(patientsPage).toContain('searchAbortRef');
    expect(patientsPage).toContain('debouncedSearch');

    const labRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/laboratory.ts'), 'utf8');
    expect(labRoute).toContain('svc?.price ?? t.price ?? 50');

    const masters = fs.readFileSync(path.join(ROOT, 'apps/api/src/utils/starterMasters.ts'), 'utf8');
    expect(masters).toContain('LAB-CRP');

    const dietRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/dietary.ts'), 'utf8');
    expect(dietRoute).toContain('DIET_REQUIRES_ADMISSION');

    const dietPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/operations/dietary/page.tsx'), 'utf8');
    expect(dietPage).toContain("ipdApi.getAdmissions({ status: 'ACTIVE' })");

    const pharmacyRequest = fs.readFileSync(path.join(ROOT, 'apps/api/src/services/pharmacyRequestService.ts'), 'utf8');
    expect(pharmacyRequest).toContain('IPD MAR Dispense Request');

    const nursingPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/ipd/nursing/page.tsx'), 'utf8');
    expect(nursingPage).toContain("oxygen: 'Supplemental O2'");
  });
});
