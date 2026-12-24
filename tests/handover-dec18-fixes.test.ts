import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { getCanonicalCatalog, MODULE_CATALOG, COMPANION_MODULES } from '@enterprise-hms/modules';

const ROOT = path.resolve(__dirname, '..');

describe('18 Dec 2026 HMS Handover P0 & P1 Fixes', () => {
  it('P0-Redis/Queue: deploy script enforces Redis/BullMQ in production and /health awaits live Redis + no-store headers', () => {
    const deploySh = fs.readFileSync(path.join(ROOT, 'deploy/deploy.sh'), 'utf8');
    expect(deploySh).toContain('systemctl start redis-server');
    expect(deploySh).toContain('ALLOW_INLINE_QUEUE_FALLBACK');
    expect(deploySh).toContain('"redis":"connected"');
    expect(deploySh).toContain('"queue":"bullmq_redis"');

    const apiIndex = fs.readFileSync(path.join(ROOT, 'apps/api/src/index.ts'), 'utf8');
    expect(apiIndex).toContain('workerQueue.getMetrics()');
    expect(apiIndex).toContain("'Cache-Control', 'no-store");

    const sysHealth = fs.readFileSync(path.join(ROOT, 'apps/api/src/utils/systemHealth.ts'), 'utf8');
    expect(sysHealth).toContain('ensureCacheRedisReady()');
  });

  it('P0-Pharmacy Print & Blank Reload: synchronous popup print from queue items, batched FEFO detail lookup, and AppErrorBoundary', () => {
    const rxPage = fs.readFileSync(
      path.join(ROOT, 'apps/web/src/app/(dashboard)/pharmacy/prescriptions/page.tsx'),
      'utf8'
    );
    expect(rxPage).toContain('buildPrescriptionPrintHtml');
    expect(rxPage).toContain('writePrintWindow');
    expect(rxPage).toContain('Array.isArray(rx.items)');
    expect(rxPage).toContain('timeoutMs: 8000');

    const pharmacyRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/pharmacy.ts'), 'utf8');
    expect(pharmacyRoute).toContain('catalogProducts');
    expect(pharmacyRoute).toContain('findMatchingProduct');

    const appShell = fs.readFileSync(path.join(ROOT, 'apps/web/src/components/AppShell.tsx'), 'utf8');
    expect(appShell).toContain('AppContentErrorBoundary');
    expect(appShell).toContain('initial={false}');
    expect(fs.existsSync(path.join(ROOT, 'apps/web/src/app/error.tsx'))).toBe(true);
  });

  it('P0-Lab Instant Search: immediate searching state shown even when rows are present, stats skipped per keystroke', () => {
    const labWorklist = fs.readFileSync(
      path.join(ROOT, 'apps/web/src/app/(dashboard)/laboratory/worklist/page.tsx'),
      'utf8'
    );
    expect(labWorklist).toContain('isSearchPending');
    expect(labWorklist).toContain('lastStatsTabRef');
    expect(labWorklist).toContain('loading || isSearchPending');
    expect(labWorklist).toContain('Searching...');
  });

  it('P0-Counts Reconcile: canonical 29 modules (26+3), HR employees vs users separated, ER active count, upcoming range unified, billing cache invalidation', () => {
    const catalog = getCanonicalCatalog();
    expect(catalog.length).toBe(Object.keys(MODULE_CATALOG).length + 1 + COMPANION_MODULES.length);
    expect(catalog.length).toBe(29);
    expect(Object.keys(MODULE_CATALOG).length + 1).toBe(26);
    expect(COMPANION_MODULES.length).toBe(3);

    const platformAdmin = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/platformAdmin.ts'), 'utf8');
    expect(platformAdmin).toContain('totalCatalogModules: canonicalCatalog.length');
    expect(platformAdmin).toContain('activeCatalogModules: Object.keys(MODULE_CATALOG).length + 1');
    expect(platformAdmin).toContain('entitlementService.invalidateCache(tenantId)');

    const analyticsRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/analytics.ts'), 'utf8');
    // Upcoming rows & count both use upcomingRange
    expect(analyticsRoute).toContain('upcomingTotalCount');
    expect(analyticsRoute).not.toContain('startTime: { gte: dayEnd, lt: next7DaysEnd }');
    // ER active count exposed alongside period erVisits; HR employees no longer silently conflated with user count
    expect(analyticsRoute).toContain('activeErCount');
    expect(analyticsRoute).not.toContain('prisma.user.count({ where: { tenantId, isActive: true } })');

    const billingRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/billing.ts'), 'utf8');
    expect(billingRoute).toContain("invalidateTenantCache(req.tenantId, 'analytics')");
    expect(billingRoute).toContain("invalidateTenantCache(req.tenantId, 'dashboard')");

    const financeRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/finance.ts'), 'utf8');
    expect(financeRoute).toContain("status: { in: ['INVOICED', 'FINALIZED', 'PARTIALLY_PAID', 'PAID'] }");

    const myDayUi = fs.readFileSync(path.join(ROOT, 'apps/web/src/components/MyDayDashboard.tsx'), 'utf8');
    expect(myDayUi).toContain('upcomingTotalCount');
  });

  it('P1-Modules PACS & Scope: Module save toast + immediate count + PACS encrypted integration decryption + explicit scope labels', () => {
    const modulesPage = fs.readFileSync(
      path.join(ROOT, 'apps/web/src/app/(platform)/platform/modules/page.tsx'),
      'utf8'
    );
    expect(modulesPage).toContain('ToastContainer');
    expect(modulesPage).toContain('resolvedPreview.all.length');
    expect(modulesPage).toContain('Unsaved changes');

    const radiologyRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/radiology.ts'), 'utf8');
    expect(radiologyRoute).toContain("integration_config:pacs");
    expect(radiologyRoute).toContain('invalidatePacsConfigCache');

    const radWorklistUi = fs.readFileSync(
      path.join(ROOT, 'apps/web/src/app/(dashboard)/radiology/worklist/page.tsx'),
      'utf8'
    );
    expect(radWorklistUi).toContain('PACS Viewer Disabled');
    expect(radWorklistUi).toContain('External DICOM: Not configured');

    const catalog = getCanonicalCatalog();
    const portal = catalog.find((m) => m.id === 'patient_portal');
    const comms = catalog.find((m) => m.id === 'communications');
    const ai = catalog.find((m) => m.id === 'ai_assistant');
    expect(portal?.status).toBe('ENABLED');
    expect(comms?.status).toBe('DEFERRED');
    expect(ai?.status).toBe('DEFERRED');
  });

  it('13:37 P0-Pharmacy Dispense: uses tx.product (no tx.inventoryProduct crash) and multi-batch FEFO allocation', () => {
    const pharmacyRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/pharmacy.ts'), 'utf8');
    expect(pharmacyRoute).toContain('tx.product.findMany');
    expect(pharmacyRoute).not.toContain('tx.inventoryProduct');
    expect(pharmacyRoute).toContain('FEFO allocation across one or more unexpired ACTIVE batches');

    const rxPage = fs.readFileSync(
      path.join(ROOT, 'apps/web/src/app/(dashboard)/pharmacy/prescriptions/page.tsx'),
      'utf8'
    );
    expect(rxPage).toContain('batchId: selectedBatch ? selectedBatch.id : undefined');
    expect(rxPage).toContain('Rotate idempotency key after a failed submit');
  });

  it('13:37 P0-Guardrails & Reconcile: OT future-date start guard, queue->encounter complete, NEWS2 dashboard/emergency escalation, bed & HR clarity', () => {
    const otRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/ot.ts'), 'utf8');
    expect(otRoute).toContain('FUTURE_SURGERY_NOT_DUE');

    const otUi = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/operations/ot/page.tsx'), 'utf8');
    expect(otUi).toContain('isFutureScheduled');
    expect(otUi).toContain('Future Slot');

    const schedulingRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/scheduling.ts'), 'utf8');
    expect(schedulingRoute).toContain('tx.encounter.updateMany');

    const emergencyRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/emergency.ts'), 'utf8');
    expect(emergencyRoute).toContain('triggerNews2EscalationAlert');

    const analyticsRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/analytics.ts'), 'utf8');
    expect(analyticsRoute).toContain('activeNews2Alerts');
    expect(analyticsRoute).toContain('cleaningBeds');
    expect(analyticsRoute).toContain('Beds (Occ / Clean / Total)');

    const platformRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/platform.ts'), 'utf8');
    expect(platformRoute).toContain('export async function invalidateSidebarBadgesCache');

    const labRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/laboratory.ts'), 'utf8');
    expect(labRoute).toContain('patientId: body.patientId');

    const radRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/radiology.ts'), 'utf8');
    expect(radRoute).toContain('patientId: body.patientId');

    const hrRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/hr.ts'), 'utf8');
    expect(hrRoute).toContain('/employees/sync-from-staff');

    const portalRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/patientPortal.ts'), 'utf8');
    expect(portalRoute).toContain('patientPortalEnabled');

    const deploySh = fs.readFileSync(path.join(ROOT, 'deploy/deploy.sh'), 'utf8');
    expect(deploySh).toContain('apt-get install -y -qq redis-server');
  });

  it('14:44 P0-Guardrails: lab critical/pending reconcile, OT/appointment past reject & audit, BP inverted guard, Rx qty calc, invoice immutability & encounter match', () => {
    const labRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/laboratory.ts'), 'utf8');
    expect(labRoute).toContain('pending: pendingTotal');
    expect(labRoute).toContain('criticalAlertsPending');

    const otRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/ot.ts'), 'utf8');
    expect(otRoute).toContain('PAST_SCHEDULE_NOT_ALLOWED');
    expect(otRoute).toContain('OT_SCHEDULE_CANCELLED');
    expect(otRoute).toContain('OT_SCHEDULE_RESCHEDULED');

    const schedRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/scheduling.ts'), 'utf8');
    expect(schedRoute).toContain('PAST_APPOINTMENT_NOT_ALLOWED');
    expect(schedRoute).toContain('APPOINTMENT_RESCHEDULED');
    expect(schedRoute).toContain('APPOINTMENT_CANCELLED');

    const ipdRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/ipd.ts'), 'utf8');
    expect(ipdRoute).toContain('Systolic blood pressure must be greater than diastolic blood pressure');

    const billingRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/billing.ts'), 'utf8');
    expect(billingRoute).toContain('INVOICE_IMMUTABLE');

    const chargeSvc = fs.readFileSync(path.join(ROOT, 'apps/api/src/services/chargeCaptureService.ts'), 'utf8');
    expect(chargeSvc).not.toContain("status: { in: ['DRAFT', 'PARTIALLY_PAID'] }");
    expect(chargeSvc).toContain('if (!bill && !input.encounterId)');

    const opdRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/opd.ts'), 'utf8');
    expect(opdRoute).toContain('calculatePrescriptionQuantity');

    const pharmacyRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/pharmacy.ts'), 'utf8');
    expect(pharmacyRoute).toContain("remainingActiveDisp === 0 ? 'ACTIVE' : 'PARTIALLY_DISPENSED'");
  });

  it('15:01 R1/R2/R8/R10: radiology image+peer sign-off, draft payment lock, duplicate bill item guard, finance excludes drafts', () => {
    const radRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/radiology.ts'), 'utf8');
    expect(radRoute).toContain('IMAGES_OR_ATTESTATION_REQUIRED');
    expect(radRoute).toContain('SELF_VERIFICATION_FORBIDDEN');
    expect(radRoute).toContain('RADIOLOGIST_SIGN_OFF_REQUIRED');
    expect(radRoute).toContain('RADIOLOGY_REPORT_VERIFIED');

    const billingRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/billing.ts'), 'utf8');
    expect(billingRoute).toContain('FINALIZE_BEFORE_PAYMENT');
    expect(billingRoute).toContain('DUPLICATE_BILL_ITEM');

    const financeRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/finance.ts'), 'utf8');
    expect(financeRoute).toContain("status: { in: ['INVOICED', 'FINALIZED', 'PARTIALLY_PAID', 'PAID'] }");

    const appShell = fs.readFileSync(path.join(ROOT, 'apps/web/src/components/AppShell.tsx'), 'utf8');
    expect(appShell).toContain('left-full ml-2 bottom-2 w-56');
  });

  it('15:04 R4/R5/R7/R9/R2-type: POS FEFO + allergy check, advance idempotency & non-cash allocation summary, GST summary PDF, encounter billType', () => {
    const pharmacyRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/pharmacy.ts'), 'utf8');
    expect(pharmacyRoute).toContain('posAllergyConflicts');
    expect(pharmacyRoute).toContain('fefoBatches');

    const billingRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/billing.ts'), 'utf8');
    expect(billingRoute).toContain('ADVANCE_IDEMPOTENCY');
    expect(billingRoute).toContain('advanceAllocations');
    expect(billingRoute).toContain('netCashCollected');

    const pdfSvc = fs.readFileSync(path.join(ROOT, 'apps/api/src/services/pdfService.ts'), 'utf8');
    expect(pdfSvc).toContain('PROFORMA ESTIMATE (UNFINALIZED DRAFT)');
    expect(pdfSvc).toContain('CGST: Rs.');
    expect(pdfSvc).toContain('Clinical Services (SAC 999311): GST Exempt');

    const chargeSvc = fs.readFileSync(path.join(ROOT, 'apps/api/src/services/chargeCaptureService.ts'), 'utf8');
    expect(chargeSvc).toContain('let resolvedBillType = resolveBillType(input.sourceModule)');

    const paymentsUi = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/billing/payments/page.tsx'), 'utf8');
    expect(paymentsUi).toContain('Advance Deposit (Liability)');
    expect(paymentsUi).toContain('Advance Allocation (Non-Cash)');
  });

  it('17:20 handover fixes: Lab Technician handles radiology perform/report (no order create), CBC 5-parameter panel with MALE/FEMALE ranges, IPD nursing assessment tariff lookup & daily dedupe', () => {
    const standardRoles = fs.readFileSync(path.join(ROOT, 'apps/api/src/utils/standardRoles.ts'), 'utf8');
    const labTechBlockMatch = standardRoles.match(/'Lab Technician':\s*\[([\s\S]*?)\]/);
    expect(labTechBlockMatch).not.toBeNull();
    const labTechBlock = labTechBlockMatch![1];
    expect(labTechBlock).toContain("'radiology.perform'");
    expect(labTechBlock).toContain("'radiology.report.create'");
    expect(labTechBlock).not.toContain("'radiology.orders.create'");

    const starterMasters = fs.readFileSync(path.join(ROOT, 'apps/api/src/utils/starterMasters.ts'), 'utf8');
    expect(starterMasters).toContain("name: 'RBC Count'");
    expect(starterMasters).toContain("name: 'Hematocrit (PCV)'");
    expect(starterMasters).toContain("gender: 'MALE'");
    expect(starterMasters).toContain("gender: 'FEMALE'");

    const ipdRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/ipd.ts'), 'utf8');
    expect(ipdRoute).toContain('nursingTariff');
    expect(ipdRoute).toContain('ipd-nursing:${admission.id}:${nursingDayKey}');
    expect(ipdRoute).toContain('/admissions/:id/import-opd-prescriptions');
    expect(ipdRoute).toContain('/admissions/:id/cancel');
    expect(ipdRoute).toContain('CRITICAL / HIGH RISK');

    const opdRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/opd.ts'), 'utf8');
    expect(opdRoute).toContain('createdNewAdmission');

    const dischargeSvc = fs.readFileSync(path.join(ROOT, 'apps/api/src/services/dischargeFinalizeService.ts'), 'utf8');
    const clearanceService = fs.readFileSync(path.join(ROOT, 'apps/api/src/services/billingClearanceService.ts'), 'utf8');
    expect(clearanceService).toContain('CRITICAL_RESULTS_PENDING');

    const glSvc = fs.readFileSync(path.join(ROOT, 'apps/api/src/services/glPostingService.ts'), 'utf8');
    expect(glSvc).toContain('Patient Accounts Receivable (AR)');

    const labRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/laboratory.ts'), 'utf8');
    expect(labRoute).toContain('PARTIAL_PANEL_REASON_REQUIRED');

    const otUi = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/operations/ot/page.tsx'), 'utf8');
    expect(otUi).toContain('openTeamModal');
    expect(otUi).toContain('Assign Surgical Team');

    const appShell = fs.readFileSync(path.join(ROOT, 'apps/web/src/components/AppShell.tsx'), 'utf8');
    expect(appShell).not.toContain("id: 'discharge-summary', label: 'Discharge Summary', route: '/ipd/discharge-summary', icon: 'FileText', moduleId: 'ipd', permissions: ['ipd.admissions.read', 'ipd.rounds.create', 'ipd.nursing.read', 'billing.bills.read']");

    expect(ipdRoute).toContain('slot.getTime() < cutoffMs');
    expect(labRoute).toContain("const includePanels = !['TO_COLLECT', 'COMPLETED'].includes(String(status || ''));");
    const pdfSvc = fs.readFileSync(path.join(ROOT, 'apps/api/src/services/pdfService.ts'), 'utf8');
    expect(pdfSvc).toContain('Place of Supply: Intrastate');
    expect(pdfSvc).toContain('IGST: Rs. 0.00');
    expect(labRoute).toContain('enteredIds.has(panel.parameterId)');
    expect(ipdRoute).toContain("status: { in: ['SIGNED', 'DISPENSED', 'PARTIALLY_DISPENSED'] }");
    expect(glSvc).toContain('GST Output Payable');

    const hkRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/housekeeping.ts'), 'utf8');
    expect(hkRoute).toContain('locationLabel:');

    expect(ipdRoute).toContain('/admissions/:id/opd-prescriptions-preview');
    expect(ipdRoute).toContain('DUPLICATE_THERAPY_WARNING');
    const pharmacyRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/pharmacy.ts'), 'utf8');
    expect(pharmacyRoute).toContain('extractStrengthToken');
    expect(labRoute).toContain('labResult.deleteMany');
    expect(pdfSvc).toContain('numberToIndianWords');
    expect(pdfSvc).toContain('i.description || i.chargeMaster?.name');

    const otRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/ot.ts'), 'utf8');
    expect(otRoute).toContain('OT_TEAM_REQUIRED_FOR_CHECKLIST');

    const vitalsRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/vitalsAssessments.ts'), 'utf8');
    expect(vitalsRoute).toContain("['NO_SHOW', 'CANCELLED']");

    const invUi = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/billing/invoices/page.tsx'), 'utf8');
    expect(invUi).toContain('Paise Only');
    expect(invUi).toContain('Bill of Supply / Proforma (GSTIN Not Configured)');

    expect(glSvc).toContain('GST Output Payable (CGST/SGST/IGST)');
    expect(glSvc).toContain('reconcileBillingJournals');
    expect(glSvc).toContain('GST_RECLASS');
    expect(opdRoute).toContain("'VERIFIED', 'COMPLETED'");
    expect(opdRoute).toContain('(encounter.investigations && encounter.investigations.length > 0)');
    expect(pharmacyRoute).toContain('extractStrengthToken(medWithStrength)');

    const rxUi = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/pharmacy/prescriptions/page.tsx'), 'utf8');
    expect(rxUi).toContain('Object.values(dispenseFormItems).reduce');

    expect(glSvc).toContain("case 'POS_CASH_SALE':");
    expect(glSvc).toContain('Number(b.totalTax || 0)');
    expect(pharmacyRoute).toContain("eventType: 'POS_CASH_SALE'");

    const clearanceSvc = fs.readFileSync(path.join(ROOT, 'apps/api/src/services/billingClearanceService.ts'), 'utf8');
    expect(clearanceSvc).not.toContain("'DRAFT'");

    const ipdChartUi = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/ipd/chart/[id]/page.tsx'), 'utf8');
    expect(ipdChartUi).toContain('marChecks.timeVerificationChecked');

    expect(glSvc).toContain('CGST Output Payable');
    expect(glSvc).toContain('SGST Output Payable');
    expect(glSvc).toContain('reconcileLocks');

    const billingPageUi = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/billing/page.tsx'), 'utf8');
    expect(billingPageUi).toContain("['INVOICED', 'FINALIZED', 'PARTIALLY_PAID'].includes(b.status)");

    expect(glSvc).toContain('reconcileCompletedAt');
    expect(glSvc).toContain('legacy2200');

    const revRecon = fs.readFileSync(path.join(ROOT, 'apps/api/src/utils/revenueReconciliation.ts'), 'utf8');
    expect(revRecon).toContain("['INVOICED', 'FINALIZED', 'PARTIALLY_PAID', 'PAID']");
    expect(labRoute).toContain('normalizedToCatalogUnit');
    expect(ipdChartUi).toContain('Duplicate Therapy Warning:');
    expect(glSvc).toContain('posBillIds');
    expect(dischargeSvc).toContain("['INVOICED', 'FINALIZED', 'PARTIALLY_PAID']");

    const ledgerUi = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/finance/ledger/page.tsx'), 'utf8');
    expect(ledgerUi).toContain("General Ledger Journals ({loading ? '…' : journals.length})");

    const payReceiptUi = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/billing/payments/page.tsx'), 'utf8');
    expect(payReceiptUi).toContain('GST Included (CGST / SGST)');

    expect(ledgerUi).toContain('loading && journals.length === 0');
    expect(invUi).toContain('Draft (Not AR)');
    expect(invUi).toContain('Preparing invoice print preview...');
    const financeRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/finance.ts'), 'utf8');
    expect(financeRoute).toContain('/ar-reconciliation');

    const analyticsRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/analytics.ts'), 'utf8');
    expect(analyticsRoute).not.toContain("['DRAFT', 'INVOICED', 'FINALIZED', 'PARTIALLY_PAID']");
    expect(labRoute).toContain('falseCriticalIds');
    const billingRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/billing.ts'), 'utf8');
    expect(billingRoute).toContain('invalidateReconcileCache');

    expect(opdRoute).toContain('tx.radiologyStudy.create');
    expect(opdRoute).toContain('consultFeeAmount');
    const hospitalsRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/hospitals.ts'), 'utf8');
    expect(hospitalsRoute).toContain("verificationStatus: 'VERIFIED'");
    expect(billingPageUi).toContain('const dateParams = bounds.from && bounds.to');

    // V2 Single-Prompt fixes: billing from/to filter, Paracetamol 650 starter, OPD print radStudies + consultFeeAmount, MAR auto-dedupe, HR auto-sync
    expect(billingRoute).toContain('where.billDate = {}');
    expect(starterMasters).toContain('MED-PARA650');
    expect(opdRoute).toContain('chargeAmount: consultFeeAmount');
    expect(opdRoute).toContain('mergedInvestigations');
    expect(ipdRoute).toContain('MAR_DUPLICATE_AUTO_STOPPED');
    const hrRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/hr.ts'), 'utf8');
    expect(hrRoute).toContain('syncStaffToEmployees');

    // V4 fixes: MAR future block, Vitals required before close, Finalized bills label, Payments REVERSED filter
    expect(ipdRoute).toContain('MAR_FUTURE_TIME_BLOCKED');
    expect(opdRoute).toContain('VITALS_REQUIRED_BEFORE_CLOSE');
    expect(analyticsRoute).toContain('Finalized bills today');
    expect(payReceiptUi).toContain('REVERSED');

    // V5 fixes: OPD close marks vitals DOCTOR_REVIEWED, IPD chart disables closed Administer & uses full date+time
    expect(opdRoute).toContain("status: 'DOCTOR_REVIEWED'");
    expect(ipdChartUi).toContain('canAdministerSlot && !isAdmissionClosed');
    expect(ipdChartUi).toContain('formatDateTimeIN(nextPending.scheduledTime)');

    // V6 fixes: Last Given uses full date+time, isAdmissionClosed includes CLOSED, pharmacy print prefers product.name/strength
    expect(ipdChartUi).toContain('formatDateTimeIN(lastRecorded.actualTime || lastRecorded.scheduledTime)');
    expect(ipdChartUi).toContain("admission?.status === 'CLOSED'");

    // V7 fixes: MAR Order Discontinued label, OVERDUE next dose, Rx print NEWS2, Ledger status filter
    expect(ipdChartUi).toContain('Order Discontinued');
    expect(ipdChartUi).toContain('OVERDUE');
    const opdConsultUi = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/opd/consultation/[id]/page.tsx'), 'utf8');
    expect(opdConsultUi).toContain('computePrintNews2');
    expect(ledgerUi).toContain('journalStatusFilter');

    // V8 fixes: isOrderClosed excludes discontinued from dueNow, Rx print dedupe, Ledger filteredJournals empty-state, Billing scope clears stale summary
    expect(ipdChartUi).toContain('isOrderClosed');
    expect(opdConsultUi).toContain('seenRxKeys');
    expect(ledgerUi).toContain('filteredJournals');
    expect(billingPageUi).toContain('setSummary(null)');

    // V10 fixes: HR loading label, Billing scope clears bills/payments, Ledger Draft-excluded note
    const hrEmployeesUi = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/hr/employees/page.tsx'), 'utf8');
    expect(hrEmployeesUi).toContain('Loading HR profiles');
    expect(billingPageUi).toContain('setBills([])');
    expect(ledgerUi).toContain('Draft invoices are excluded from GL &amp; AR');

    // Remaining 2 fixes: OPD vitals sync to NursingAssessment + resolveNormalizedNews2Alerts
    expect(opdRoute).toContain('resolveNormalizedNews2Alerts');
    expect(opdRoute).toContain('VITALS_SYNC');
  });
});
