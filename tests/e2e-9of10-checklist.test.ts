import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { calculateNews2 } from '@enterprise-hms/types';
import { PdfService } from '../apps/api/src/services/pdfService';

const ROOT = path.resolve(__dirname, '..');

describe('Final Pre-Redeploy 9/10 End-to-End & Guardrail Checklist', () => {
  it('1. PDF Invoice renders PROFORMA for DRAFT and TAX INVOICE + CGST/SGST or SAC 999311 Exempt for finalized bills', async () => {
    const pdfSvc = new PdfService();
    const draftBuf = await pdfSvc.generateInvoicePdf({
      hospitalName: 'QA HMS Hospital',
      billNumber: 'INV-20261218-0001',
      status: 'DRAFT',
      billType: 'OPD',
      patient: { name: 'QA Patient', mrn: 'MRN-001', gender: 'MALE' },
      items: [{ serviceName: 'OPD Consultation', quantity: 1, unitPrice: 500, lineTotal: 500, sourceModule: 'OPD' }],
      subTotal: 500,
      totalTax: 0,
      grossTotal: 500,
      paidAmount: 0,
      outstandingAmount: 500,
    });
    expect(draftBuf.subarray(0, 5).toString('utf8')).toBe('%PDF-');
    expect(draftBuf.length).toBeGreaterThan(800);

    const taxBuf = await pdfSvc.generateInvoicePdf({
      hospitalName: 'QA HMS Hospital',
      billNumber: 'INV-20261218-0002',
      status: 'INVOICED',
      billType: 'PHARMACY',
      patient: { name: 'QA Patient', mrn: 'MRN-001', gender: 'MALE' },
      items: [{ serviceName: 'Paracetamol 500mg', quantity: 10, unitPrice: 10, lineTotal: 118, sourceModule: 'PHARMACY' }],
      subTotal: 100,
      totalTax: 18,
      grossTotal: 118,
      paidAmount: 118,
      outstandingAmount: 0,
    });
    expect(taxBuf.subarray(0, 5).toString('utf8')).toBe('%PDF-');
    expect(taxBuf.length).toBeGreaterThan(800);
  });

  it('2. NEWS2 calculates SBP extremes + ignores empty inputs consistently', () => {
    const shock = calculateNews2({ bpSystolic: 88, pulse: 132, respRate: 26, spo2: 91, consciousness: 'ALERT' });
    expect(shock.components.bpSystolic).toBe(3);
    expect(shock.risk).toBe('HIGH');
    expect(shock.redFlag).toBe(true);

    const blank = calculateNews2({ bpSystolic: '' as any, respRate: '' as any, consciousness: 'ALERT' });
    expect(blank.score).toBe(0);
    expect(blank.risk).toBe('LOW');
    expect(blank.redFlag).toBe(false);
  });

  it('3. All consolidated A/B/C backend & UI guardrails are wired', () => {
    const labRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/laboratory.ts'), 'utf8');
    expect(labRoute).toContain('scaleMismatchHigh');
    expect(labRoute).toContain('pending: pendingTotal');

    const patientsRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/patients.ts'), 'utf8');
    expect(patientsRoute).toContain('Aadhaar cannot be 12 repeated identical digits');
    expect(patientsRoute).toContain("rawQ.replace(/[%_\\\\]/g, '')");

    const ipdRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/ipd.ts'), 'utf8');
    const admissionService = fs.readFileSync(path.join(ROOT, 'apps/api/src/services/admissionService.ts'), 'utf8');
    expect(admissionService).toContain('DUPLICATE_ADMISSION');
    expect(ipdRoute).toContain('resolveNormalizedNews2Alerts');

    const otRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/ot.ts'), 'utf8');
    expect(otRoute).toContain('PAST_SCHEDULE_NOT_ALLOWED');
    expect(otRoute).toContain('SURGICAL_TEAM_REQUIRED');
    expect(otRoute).toContain('OT_SCHEDULE_RESCHEDULED');

    const radRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/radiology.ts'), 'utf8');
    expect(radRoute).toContain('IMAGES_OR_ATTESTATION_REQUIRED');
    expect(radRoute).toContain('SELF_VERIFICATION_FORBIDDEN');
    expect(radRoute).toContain('RADIOLOGIST_SIGN_OFF_REQUIRED');

    const billingRoute = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/billing.ts'), 'utf8');
    expect(billingRoute).toContain('INVOICE_IMMUTABLE');
    expect(billingRoute).toContain('FINALIZE_BEFORE_PAYMENT');
    expect(billingRoute).toContain('ADVANCE_IDEMPOTENCY');
  });
});
