import { describe, it, expect } from 'vitest';
import { csvImportService } from '../apps/api/src/services/csv-import';

describe('Import Commit Guard, Header-Only CSV & Validation', () => {
  it('returns totalRows=0 and validRows=0 for header-only CSV so commit cannot be enabled', () => {
    const headerOnly = 'mrn,firstName,lastName,gender,dateOfBirth,mobile,email,bloodGroup\n';
    const report = csvImportService.validateCsv('patients', headerOnly);
    expect(report.totalRows).toBe(0);
    expect(report.validRows).toBe(0);
    expect(report.invalidRows).toBe(0);
    expect(report.errors).toHaveLength(0);
    // Commit guard condition mirrored from settings/import/page.tsx:
    const canCommit = report.validRows > 0 && report.invalidRows === 0;
    expect(canCommit).toBe(false);
  });

  it('blocks commit when any row fails validation and allows when validRows > 0 and invalidRows === 0', () => {
    const invalidCsv =
      'mrn,firstName,lastName,gender,dateOfBirth,mobile,email,bloodGroup\n' +
      'MRN-1,Asha,Rao,FEMALE,1990-05-10,9876543210,asha@example.com,O_POSITIVE\n' +
      'X,Bad,,UNKNOWN,bad-date,12,bad-email,\n';
    const badReport = csvImportService.validateCsv('patients', invalidCsv);
    expect(badReport.totalRows).toBe(2);
    expect(badReport.validRows).toBe(1);
    expect(badReport.invalidRows).toBe(1);
    expect(badReport.validRows > 0 && badReport.invalidRows === 0).toBe(false);

    const validCsv =
      'mrn,firstName,lastName,gender,dateOfBirth,mobile,email,bloodGroup\n' +
      'MRN-1,Asha,Rao,FEMALE,1990-05-10,9876543210,asha@example.com,O_POSITIVE\n';
    const goodReport = csvImportService.validateCsv('patients', validCsv);
    expect(goodReport.totalRows).toBe(1);
    expect(goodReport.validRows).toBe(1);
    expect(goodReport.invalidRows).toBe(0);
    expect(goodReport.validRows > 0 && goodReport.invalidRows === 0).toBe(true);
  });
});
