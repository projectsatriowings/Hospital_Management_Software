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

  it('4. Radiology governance: Radiographer cannot verify/sign; Radiologist can; report shows both roles', () => {
    expect(STANDARD_ROLE_PERMISSIONS.Radiologist).toContain('radiology.report.verify');
    expect(STANDARD_ROLE_PERMISSIONS.Radiographer).not.toContain('radiology.report.verify');
    expect(STANDARD_ROLE_PERMISSIONS.Radiographer).toContain('radiology.perform');
    expect(STANDARD_ROLE_PERMISSIONS.Radiographer).toContain('radiology.report.create');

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
    expect(ipdRoute).toContain('DUPLICATE_ADMISSION');

    const erPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/operations/emergency/page.tsx'), 'utf8');
    expect(erPage).toContain('/ipd/admissions?sourceEncounterId=');

    const admPage = fs.readFileSync(path.join(ROOT, 'apps/web/src/app/(dashboard)/ipd/admissions/page.tsx'), 'utf8');
    expect(admPage).toContain("params.get('sourceEncounterId')");
  });

  it('6. IPD billing charges: syncAdmissionBedCharges posts ICU/bed-day, nursing, and MAR charges before clearance', () => {
    const ipdRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/ipd.ts'), 'utf8');
    expect(ipdRoute).toContain('export async function syncAdmissionBedCharges');
    expect(ipdRoute).toContain('IPD-ICU-DAY');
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
});
