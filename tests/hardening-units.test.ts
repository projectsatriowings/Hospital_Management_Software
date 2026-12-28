import { describe, it, expect } from 'vitest';
import {
  parsePrismaSchema,
  validateSchemaCoverage,
} from '../scripts/check-prisma-fk-coverage';
import { computePreliminaryAcuityIndicator } from '../apps/api/src/routes/icu';
import { createBillWithUniqueNumber } from '../apps/api/src/services/chargeCaptureService';

describe('Security & Clinical Hardening Unit Tests', () => {
  describe('1. Prisma FK & Relation Coverage Checker', () => {
    it('parses multiline @relation declarations and detects missing/stale policies', () => {
      const fixtureSchema = `
model Tenant {
  id String @id
  patients Patient[]
}
model User {
  id String @id
  tenantId String
  tenant Tenant @relation(fields: [tenantId], references: [id])
}
model Patient {
  id String @id
  tenantId String
  createdById String
  tenant Tenant @relation(fields: [tenantId], references: [id])
  createdBy User @relation(
    name: "PatientCreator",
    fields: [
      createdById
    ],
    references: [
      id
    ]
  )
}
`;
      const models = parsePrismaSchema(fixtureSchema);
      const patientModel = models.find((m) => m.name === 'Patient');
      expect(patientModel).toBeDefined();
      expect(patientModel!.fkRelations).toEqual([
        { fkField: 'tenantId', targetModel: 'Tenant' },
        { fkField: 'createdById', targetModel: 'User' },
      ]);

      // Missing createdById FK policy -> fails with actionable error
      const failRes = validateSchemaCoverage({
        models,
        fkPolicies: {
          User: { tenantId: 'Tenant' },
          Patient: { tenantId: 'Tenant', bogusField: 'User' },
        },
        relationTargets: {
          Tenant: { patients: 'Patient' },
          User: { tenant: 'Tenant' },
          Patient: { tenant: 'Tenant', createdBy: 'User' },
        },
        parentOwnershipPath: {},
        globalModels: new Set(['Tenant']),
      });
      expect(failRes.passed).toBe(false);
      expect(failRes.errors.some((e) => e.includes('Patient.createdById'))).toBe(true);
      expect(failRes.errors.some((e) => e.includes('Stale MODEL_FK_POLICIES entry: Patient.bogusField'))).toBe(true);

      // Complete coverage -> passes
      const passRes = validateSchemaCoverage({
        models,
        fkPolicies: {
          User: { tenantId: 'Tenant' },
          Patient: { tenantId: 'Tenant', createdById: 'User' },
        },
        relationTargets: {
          Tenant: { patients: 'Patient' },
          User: { tenant: 'Tenant' },
          Patient: { tenant: 'Tenant', createdBy: 'User' },
        },
        parentOwnershipPath: {},
        globalModels: new Set(['Tenant']),
      });
      expect(passRes.passed).toBe(true);
    });
  });

  describe('2. ICU Preliminary Acuity Indicator Boundaries & Missing Inputs', () => {
    it('returns non-SOFA indicator with missingDomains when vitals are omitted', () => {
      const res = computePreliminaryAcuityIndicator(undefined, undefined);
      expect(res.preliminaryAcuityIndicator.isValidatedSofa).toBe(false);
      expect(res.preliminaryAcuityIndicator.disclaimer).toContain('NOT a validated SOFA score');
      expect(res.preliminaryAcuityIndicator.score).toBe(0);
      expect(res.preliminaryAcuityIndicator.riskCategory).toBe('LOW');
      expect(res.preliminaryAcuityIndicator.assessedDomains).toEqual([]);
      expect(res.preliminaryAcuityIndicator.missingDomains).toEqual([
        'respirationProxy',
        'cardiovascularProxy',
        'neurological',
        'coagulation',
        'renal',
        'hepatic',
      ]);
      expect(res.criticalAlarms).toEqual([]);
    });

    it('scores all boundaries accurately and triggers bedside alarms', () => {
      const highRes = computePreliminaryAcuityIndicator(
        {
          heartRate: 135,
          bpSystolic: 80,
          bpDiastolic: 45, // MAP = 56.67 < 65 (+2)
          spo2: 88, // < 90 (+2)
          respRate: 38,
          gcs: 5, // < 6 (+4)
          platelets: 18, // < 20 (+4)
          creatinine: 5.2, // >= 5 (+4)
          bilirubin: 12.5, // >= 12 (+4)
        },
        { fio2: 0.85, peakPressure: 38 } // fio2 > 0.8 (+1)
      );
      expect(highRes.preliminaryAcuityIndicator.score).toBe(21);
      expect(highRes.preliminaryAcuityIndicator.riskCategory).toBe('CRITICAL');
      expect(highRes.preliminaryAcuityIndicator.missingDomains).toEqual([]);
      expect(highRes.criticalAlarms).toHaveLength(7);

      // Moderate boundary (MAP 68 -> +1, GCS 13 -> +1, platelets 110 -> +1, creatinine 1.5 -> +1)
      const modRes = computePreliminaryAcuityIndicator({
        bpSystolic: 92,
        bpDiastolic: 56, // MAP = 68 (65..69 -> +1)
        gcs: 13,
        platelets: 110,
        creatinine: 1.5,
      });
      expect(modRes.preliminaryAcuityIndicator.score).toBe(4);
      expect(modRes.preliminaryAcuityIndicator.riskCategory).toBe('MODERATE');
      expect(modRes.preliminaryAcuityIndicator.missingDomains).toEqual([
        'respirationProxy',
        'hepatic',
      ]);
    });

    it('moves the badge Low -> Moderate -> High -> Critical as bedside vitals worsen', () => {
      const cat = (v: any) => computePreliminaryAcuityIndicator(v).preliminaryAcuityIndicator.riskCategory;
      expect(cat({ heartRate: 96, bpSystolic: 118, bpDiastolic: 76, spo2: 96, respRate: 18, temperature: 37.4, gcs: 15 })).toBe('LOW');
      expect(cat({ heartRate: 112, bpSystolic: 104, bpDiastolic: 70, spo2: 94, respRate: 22, temperature: 37.6, gcs: 15 })).toBe('MODERATE');
      expect(cat({ heartRate: 118, bpSystolic: 98, bpDiastolic: 62, spo2: 93, respRate: 23, temperature: 38.4, gcs: 15 })).toBe('HIGH');
      expect(cat({ heartRate: 135, bpSystolic: 82, bpDiastolic: 50, spo2: 86, respRate: 30, temperature: 39.4, gcs: 10 })).toBe('CRITICAL');
    });
  });

  describe('3. Collision-Safe Bill Number Generation', () => {
    it('retries on billNumber P2002 collision and produces unique sequential numbers', async () => {
      const issued = new Set<string>();
      let createCalls = 0;

      const mockClient = {
        bill: {
          findFirst: async () => ({ billNumber: 'INV-20261208-0005' }),
          create: async ({ data }: any) => {
            createCalls++;
            if (createCalls === 1) {
              const err: any = new Error('Unique constraint failed');
              err.code = 'P2002';
              err.meta = { target: ['billNumber'] };
              throw err;
            }
            issued.add(data.billNumber);
            return { id: `bill-${createCalls}`, ...data };
          },
        },
      };

      const bill = await createBillWithUniqueNumber(mockClient, {
        tenantId: 't1',
        hospitalId: 'h1',
        branchId: 'b1',
        patientId: 'p1',
        chargeCode: 'OPD-01',
        description: 'Consult',
        quantity: 1,
        unitPrice: 500,
        sourceModule: 'OPD',
        createdById: 'u1',
      });

      expect(createCalls).toBe(2);
      expect(bill.billNumber).toMatch(/^INV-\d{8}-0007(-[0-9A-F]{4})?$/);
    });

    it('retries on P2002 with meta.target: ["bill_number"] and produces unique number', async () => {
      let createCalls = 0;
      const mockClient = {
        bill: {
          findFirst: async () => ({ billNumber: 'INV-20261208-0005' }),
          create: async ({ data }: any) => {
            createCalls++;
            if (createCalls === 1) {
              const err: any = new Error('Unique constraint failed');
              err.code = 'P2002';
              err.meta = { target: ['bill_number'] };
              throw err;
            }
            return { id: `bill-${createCalls}`, ...data };
          },
        },
      };

      const bill = await createBillWithUniqueNumber(mockClient, {
        tenantId: 't1',
        hospitalId: 'h1',
        branchId: 'b1',
        patientId: 'p1',
        chargeCode: 'OPD-01',
        description: 'Consult',
        quantity: 1,
        unitPrice: 500,
        sourceModule: 'OPD',
        createdById: 'u1',
      });

      expect(createCalls).toBe(2);
      expect(bill.billNumber).toMatch(/^INV-\d{8}-0007(-[0-9A-F]{4})?$/);
    });

    it('immediately propagates P2002 for unrelated, missing, empty, or malformed targets without retrying', async () => {
      const baseInput = {
        tenantId: 't1',
        hospitalId: 'h1',
        branchId: 'b1',
        patientId: 'p1',
        chargeCode: 'OPD-01',
        description: 'Consult',
        quantity: 1,
        unitPrice: 500,
        sourceModule: 'OPD' as const,
        createdById: 'u1',
      };

      const cases: Array<{ label: string; meta: any }> = [
        { label: 'unrelated target ["patientId"]', meta: { target: ['patientId'] } },
        { label: 'missing meta.target', meta: {} },
        { label: 'null meta.target', meta: { target: null } },
        { label: 'empty target []', meta: { target: [] } },
        { label: 'malformed target object', meta: { target: { invalid: true } } },
      ];

      for (const tc of cases) {
        let createCalls = 0;
        const mockClient = {
          bill: {
            findFirst: async () => null,
            create: async () => {
              createCalls++;
              const err: any = new Error(`P2002 ${tc.label}`);
              err.code = 'P2002';
              err.meta = tc.meta;
              throw err;
            },
          },
        };

        await expect(createBillWithUniqueNumber(mockClient, baseInput)).rejects.toThrow(
          `P2002 ${tc.label}`
        );
        expect(createCalls).toBe(1);
      }
    });

    it('immediately propagates P2003 without retrying', async () => {
      let createCalls = 0;
      const mockClient = {
        bill: {
          findFirst: async () => null,
          create: async () => {
            createCalls++;
            const err: any = new Error('Foreign key constraint failed');
            err.code = 'P2003';
            throw err;
          },
        },
      };

      await expect(
        createBillWithUniqueNumber(mockClient, {
          tenantId: 't1',
          hospitalId: 'h1',
          branchId: 'b1',
          patientId: 'p1',
          chargeCode: 'OPD-01',
          description: 'Consult',
          quantity: 1,
          unitPrice: 500,
          sourceModule: 'OPD',
          createdById: 'u1',
        })
      ).rejects.toThrow('Foreign key constraint failed');
      expect(createCalls).toBe(1);
    });

    it('propagates final error when billNumber collision retries are exhausted', async () => {
      let createCalls = 0;
      const mockClient = {
        bill: {
          findFirst: async () => null,
          create: async () => {
            createCalls++;
            const err: any = new Error('Persistent billNumber collision');
            err.code = 'P2002';
            err.meta = { target: ['billNumber'] };
            throw err;
          },
        },
      };

      await expect(
        createBillWithUniqueNumber(mockClient, {
          tenantId: 't1',
          hospitalId: 'h1',
          branchId: 'b1',
          patientId: 'p1',
          chargeCode: 'OPD-01',
          description: 'Consult',
          quantity: 1,
          unitPrice: 500,
          sourceModule: 'OPD',
          createdById: 'u1',
        })
      ).rejects.toThrow('Persistent billNumber collision');
      expect(createCalls).toBe(8);
    });

    it('handles concurrent Promise.all invocations without duplicate billNumbers', async () => {
      const existing = new Set<string>();
      const mockClient = {
        bill: {
          findFirst: async () => {
            const arr = Array.from(existing).sort();
            return arr.length > 0 ? { billNumber: arr[arr.length - 1] } : null;
          },
          create: async ({ data }: any) => {
            // Simulate async race window where multiple callers read same max sequence
            await new Promise((r) => setTimeout(r, 5));
            if (existing.has(data.billNumber)) {
              const err: any = new Error('Unique constraint failed');
              err.code = 'P2002';
              err.meta = { target: ['billNumber'] };
              throw err;
            }
            existing.add(data.billNumber);
            return { id: data.billNumber, ...data };
          },
        },
      };

      const baseInput = {
        tenantId: 't1',
        hospitalId: 'h1',
        branchId: 'b1',
        patientId: 'p1',
        chargeCode: 'OPD-01',
        description: 'Consult',
        quantity: 1,
        unitPrice: 500,
        sourceModule: 'OPD' as const,
        createdById: 'u1',
      };

      const results = await Promise.all(
        Array.from({ length: 5 }, () => createBillWithUniqueNumber(mockClient, baseInput))
      );
      const numbers = results.map((r) => r.billNumber);
      expect(new Set(numbers).size).toBe(5);
    });
  });
});
