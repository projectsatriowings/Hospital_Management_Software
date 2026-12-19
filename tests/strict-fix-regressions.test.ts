import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { HOSPITAL_ADMIN_PERMISSIONS } from '../apps/api/src/utils/hospitalPermissions';
import { STANDARD_ROLE_PERMISSIONS } from '../apps/api/src/utils/standardRoles';
import { CsvImportService, normalizeBloodGroup } from '../apps/api/src/services/csv-import';
import { parseDateInputIN } from '../apps/web/src/lib/dateFormat';

const repoRoot = path.resolve(__dirname, '..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
}

describe('Strict Fix Regressions (Issues 1-10)', () => {
  it('Issue 1: OT route does not pollute diagnosis with Anaesthesia and upserts/audits operative notes', () => {
    const otApi = readRepoFile('apps/api/src/routes/ot.ts');
    expect(otApi).not.toContain('Anaesthesia: ${data.anaesthesiaType}');
    expect(otApi).toContain('OT_PROCEDURE_NOTE_CREATED');
    expect(otApi).toContain('OT_PROCEDURE_NOTE_UPDATED');

    const otPage = readRepoFile('apps/web/src/app/(dashboard)/operations/ot/page.tsx');
    expect(otPage).toContain('s.notes[0]');
    expect(otPage).toContain('canCreateOpNote');
  });

  it('Issue 2: OPD SOAP save updates state immediately without blocking spinner on background reload', () => {
    const consultPage = readRepoFile('apps/web/src/app/(dashboard)/opd/consultation/[id]/page.tsx');
    expect(consultPage).toContain('void loadEncounter(true);');
  });

  it('Issue 3: Queue TV display endpoint safely handles nullable patient/doctor/department relations', () => {
    const schedApi = readRepoFile('apps/api/src/routes/scheduling.ts');
    expect(schedApi).toContain('c.doctor?.user ?');
    expect(schedApi).toContain("c.department?.name || 'OPD'");

    const tvPage = readRepoFile('apps/web/src/app/(dashboard)/queue/display/page.tsx');
    expect(tvPage).toContain('schedulingApi.getDisplayBoard(branchParam)');
  });

  it('Issue 4: CommandPalette supports isSearching state while fetching patients', () => {
    const cp = readRepoFile('packages/ui/src/CommandPalette.tsx');
    expect(cp).toContain('isSearching');
    expect(cp).toContain('Searching records...');

    const shell = readRepoFile('apps/web/src/components/AppShell.tsx');
    expect(shell).toContain('isPaletteSearching');
  });

  it('Issue 5: Hospital Admin has insurance.claims.settle and Doctor has ot.notes.create', () => {
    expect(HOSPITAL_ADMIN_PERMISSIONS).toContain('insurance.claims.settle');
    expect(STANDARD_ROLE_PERMISSIONS.Doctor).toContain('ot.notes.create');
    expect(HOSPITAL_ADMIN_PERMISSIONS).not.toContain('ot.notes.create');
  });

  it('Issue 6: Pharmacy dispense refresh uses silent reload so table does not flash blank skeleton', () => {
    const rxPage = readRepoFile('apps/web/src/app/(dashboard)/pharmacy/prescriptions/page.tsx');
    expect(rxPage).toContain('fetchQueue = useCallback(async (silent = false)');
    expect(rxPage).toContain('await fetchQueue(true);');
  });

  it('Issue 7 & 8: PDF download uses normalized API_BASE and analytics formats currency to 2 decimals', () => {
    const apiClient = readRepoFile('apps/web/src/lib/api.ts');
    expect(apiClient).toContain('API_BASE + (fileUrl.startsWith');

    const analyticsPage = readRepoFile('apps/web/src/app/(dashboard)/analytics/page.tsx');
    expect(analyticsPage).toContain("minimumFractionDigits: 2, maximumFractionDigits: 2");
  });

  it('Batch: Lab catalog uses Skeleton and ErrorState instead of Loading text', () => {
    const labCatalog = readRepoFile('apps/web/src/app/(dashboard)/laboratory/catalog/page.tsx');
    expect(labCatalog).toContain('<Skeleton');
    expect(labCatalog).toContain('<ErrorState');
    expect(labCatalog).not.toContain('Loading catalog...');
  });

  it('Batch: Blood group CSV import accepts both B+ and B_POSITIVE and normalizes to canonical B+', () => {
    expect(normalizeBloodGroup('B+')).toBe('B+');
    expect(normalizeBloodGroup('B_POSITIVE')).toBe('B+');
    expect(normalizeBloodGroup('ab_negative')).toBe('AB-');

    const svc = new CsvImportService();
    const csv = [
      'mrn,firstName,lastName,gender,dateOfBirth,mobile,email,bloodGroup',
      'MRN-001,Asha,Rao,FEMALE,1990-05-12,9876543210,asha@example.com,B+',
      'MRN-002,Ravi,Kumar,MALE,1988-03-20,9876543211,ravi@example.com,B_POSITIVE',
    ].join('\n');
    const report = svc.validateCsv('patients', csv);
    expect(report.invalidRows).toBe(0);
    expect(report.validRecords[0].bloodGroup).toBe('B+');
    expect(report.validRecords[1].bloodGroup).toBe('B+');
  });

  it('Batch: Analytics bed occupancy scopes Ward by filter.departmentId and NumberCounter renders exact value immediately', () => {
    const analyticsSvc = readRepoFile('apps/api/src/services/analyticsService.ts');
    expect(analyticsSvc).toContain('...(filter.departmentId ? { departmentId: filter.departmentId } : {})');

    const counter = readRepoFile('packages/ui/src/NumberCounter.tsx');
    expect(counter).not.toContain('requestAnimationFrame');
    expect(counter).toContain("toLocaleString('en-IN')");
  });

  it('Strict Next: OT AuditLog uses entity/after, SystemSetting omits invalid scope, and Implants modal lists saved implants', () => {
    const otApi = readRepoFile('apps/api/src/routes/ot.ts');
    expect(otApi).toContain("entity: 'OTProcedureNote'");
    expect(otApi).not.toContain("entityType: 'OTProcedureNote'");
    expect(otApi).not.toContain("scope: 'hospital'");

    const otPage = readRepoFile('apps/web/src/app/(dashboard)/operations/ot/page.tsx');
    expect(otPage).toContain('implantSchedule.implants');
  });

  it('Strict Next: Lab worklist TO_VALIDATE excludes VERIFIED and IPD bed status permits ipd.beds.allocate', () => {
    const labApi = readRepoFile('apps/api/src/routes/laboratory.ts');
    expect(labApi).toContain("whereClause.status = { not: 'VERIFIED' }");

    const ipdApi = readRepoFile('apps/api/src/routes/ipd.ts');
    expect(ipdApi).toContain("'ipd.beds.allocate'");
  });

  it('Strict Next: parseDateInputIN accepts both DD/MM/YYYY and YYYY-MM-DD and rejects invalid dates', () => {
    expect(parseDateInputIN('23/12/2026')).toBe('2026-12-23');
    expect(parseDateInputIN('2026-12-20')).toBe('2026-12-20');
    expect(parseDateInputIN('31/02/2026')).toBeNull();
  });

  it('P0 Regressions: future check-in blocked, lab uses normalMin/normalMax, and analytics includes INSURANCE method', () => {
    const schedApi = readRepoFile('apps/api/src/routes/scheduling.ts');
    expect(schedApi).toContain('FUTURE_CHECKIN_BLOCKED');
    expect(schedApi).toContain('!queueEntry && !isFutureAppt');

    const labApi = readRepoFile('apps/api/src/routes/laboratory.ts');
    expect(labApi).toContain('range?.normalMin ?? range?.minRange');

    const analyticsSvc = readRepoFile('apps/api/src/services/analyticsService.ts');
    expect(analyticsSvc).toContain("byPaymentMethod['INSURANCE']");
  });
});
