import { describe, it, expect, vi } from 'vitest';
import { restrictPersonName } from '../apps/web/src/lib/validation';
import { CsvImportService } from '../apps/api/src/services/csv-import';
import {
  MODULE_CATALOG,
  FOUNDATION_MODULE,
  COMPANION_MODULES,
  ModuleResolver,
  getCanonicalCatalog,
} from '@enterprise-hms/modules';

describe('Phase 3 Admin, Platform, Settings, Counts & Import Fixes', () => {
  it('1. restrictPersonName strips digits to match backend PERSON_NAME_REGEX', () => {
    expect(restrictPersonName('Dr. Ravi123 Kumar!')).toBe('Dr. Ravi Kumar');
    expect(restrictPersonName("O'Connor-Smith Jr.")).toBe("O'Connor-Smith Jr.");
  });

  it('2. Module catalog counts reconcile cleanly (1 foundation + 25 catalog = 26 resolver; + 3 companion = 29 canonical)', () => {
    const resolver = new ModuleResolver();
    expect(FOUNDATION_MODULE.id).toBe('foundation');
    expect(Object.keys(MODULE_CATALOG).length).toBe(25);
    expect(resolver.getAllModules().length).toBe(26);
    expect(Object.keys(COMPANION_MODULES).length).toBe(3);
    expect(getCanonicalCatalog().length).toBe(29);
  });

  it('3. CsvImportService.commitImport executes inside $transaction and scopes patient lookup by tenantId', async () => {
    const service = new CsvImportService();
    const txMock = {
      patient: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: 'p-1' }),
        update: vi.fn(),
      },
    };
    const prismaMock = {
      $transaction: vi.fn(async (cb: any) => cb(txMock)),
    };

    const count = await service.commitImport(
      prismaMock,
      'tenant-123',
      'hosp-123',
      'patients',
      [
        {
          mrn: 'MRN-001',
          firstName: 'Asha',
          lastName: 'Devi',
          gender: 'FEMALE',
          dateOfBirth: '1990-01-01',
          mobile: '9876543210',
        },
      ]
    );

    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    expect(txMock.patient.findFirst).toHaveBeenCalledWith({
      where: { tenantId: 'tenant-123', mrn: 'MRN-001' },
      select: { id: true },
    });
    expect(txMock.patient.create).toHaveBeenCalledTimes(1);
    expect(count).toBe(1);
  });
});
