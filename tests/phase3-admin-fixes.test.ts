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
import { getExecutiveOverview, getFinancialAnalytics } from '../apps/api/src/services/analyticsService';

describe('Stage 3 Admin, Platform, Settings, Counts & Import Fixes', () => {
  it('1. restrictPersonName strips digits to match backend PERSON_NAME_REGEX', () => {
    expect(restrictPersonName('Dr. Ravi123 Kumar!')).toBe('Dr. Ravi Kumar');
    expect(restrictPersonName("O'Connor-Smith Jr.")).toBe("O'Connor-Smith Jr.");
  });

  it('2. Module catalog counts reconcile cleanly (1 foundation + 25 catalog = 26 resolver; + 3 companion = 29 canonical)', () => {
    const resolver = new ModuleResolver();
    expect(FOUNDATION_MODULE.id).toBe('foundation');
    expect(Object.keys(MODULE_CATALOG).length).toBe(25);
    const enabledCompanions = COMPANION_MODULES.filter((c) => c.status === 'ENABLED').length;
    expect(resolver.getAllModules().length).toBe(26 + enabledCompanions);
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

  it('4. getExecutiveOverview and getFinancialAnalytics scope patient, appointment, and revenue queries by departmentId', async () => {
    const patientCount = vi.fn().mockResolvedValue(0);
    const appointmentCount = vi.fn().mockResolvedValue(0);
    const billAggregate = vi.fn().mockResolvedValue({ _sum: { grossTotal: 0, paidAmount: 0, totalDiscount: 0 } });
    const billFindMany = vi.fn().mockResolvedValue([]);
    const prismaTenantMock: any = {
      patient: { count: patientCount },
      appointment: { count: appointmentCount },
      encounter: { count: vi.fn().mockResolvedValue(0), findMany: vi.fn().mockResolvedValue([]) },
      admission: { count: vi.fn().mockResolvedValue(0), findMany: vi.fn().mockResolvedValue([]) },
      bed: { count: vi.fn().mockResolvedValue(0) },
      bill: { aggregate: billAggregate, findMany: billFindMany },
      refund: { aggregate: vi.fn().mockResolvedValue({ _sum: { amount: 0 } }), findMany: vi.fn().mockResolvedValue([]) },
      payment: { aggregate: vi.fn().mockResolvedValue({ _sum: { amount: 0 } }), findMany: vi.fn().mockResolvedValue([]) },
      claim: { aggregate: vi.fn().mockResolvedValue({ _sum: { claimedAmount: 0, approvedAmount: 0 } }), findMany: vi.fn().mockResolvedValue([]) },
      claimSettlement: { findMany: vi.fn().mockResolvedValue([]) },
      user: { count: vi.fn().mockResolvedValue(0) },
      housekeepingTask: { count: vi.fn().mockResolvedValue(0) },
      inventoryBatch: { findMany: vi.fn().mockResolvedValue([]) },
      product: { findMany: vi.fn().mockResolvedValue([]) },
      purchaseRequest: { count: vi.fn().mockResolvedValue(0) },
      purchaseOrder: { count: vi.fn().mockResolvedValue(0) },
      employee: { count: vi.fn().mockResolvedValue(0) },
      attendance: { count: vi.fn().mockResolvedValue(0) },
      leaveRequest: { count: vi.fn().mockResolvedValue(0) },
      payslip: { aggregate: vi.fn().mockResolvedValue({ _sum: { netPay: 0 } }) },
      queue: { findMany: vi.fn().mockResolvedValue([]) },
      investigationOrder: { findMany: vi.fn().mockResolvedValue([]) },
      department: { findMany: vi.fn().mockResolvedValue([]) },
      systemSetting: { findMany: vi.fn().mockResolvedValue([]) },
      journalLine: { findMany: vi.fn().mockResolvedValue([]) },
    };

    const exec = await getExecutiveOverview(prismaTenantMock, 't-1', { departmentId: 'dept-gen' });
    expect(exec.hospitalOverview.totalRegisteredPatients).toBe(0);
    expect(exec.financialOverview.totalBilledRevenue).toBe(0);
    expect(patientCount).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: expect.arrayContaining([
            { appointments: { some: { departmentId: 'dept-gen' } } },
          ]),
        }),
      })
    );
    expect(billFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          encounter: { departmentId: 'dept-gen' },
        }),
      })
    );

    await getFinancialAnalytics(prismaTenantMock, 't-1', { departmentId: 'dept-gen' });
    expect(billFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          encounter: { departmentId: 'dept-gen' },
        }),
      })
    );
  });

  it('5. CsvImportService.validateCsv flags duplicate primary keys within the CSV', () => {
    const service = new CsvImportService();
    const csv = [
      'mrn,firstName,lastName,gender,dateOfBirth,mobile',
      'MRN-100,Asha,Devi,FEMALE,1990-01-01,9876543210',
      'MRN-100,Ravi,Kumar,MALE,1991-02-02,9876543211',
    ].join('\n');
    const report = service.validateCsv('patients', csv);
    expect(report.totalRows).toBe(2);
    expect(report.validRows).toBe(1);
    expect(report.invalidRows).toBe(1);
    expect(report.errors.some((e) => e.row === 3 && e.field === 'mrn' && /Duplicate/i.test(e.message))).toBe(true);
  });
});
