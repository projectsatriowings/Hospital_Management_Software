import { describe, it, expect, beforeAll } from 'vitest';
import { createIpdHospital, IpdHospital } from './helpers/ipdHospital';

const T = 120_000;
const SUMMARY = { finalDiagnosis: 'Typhoid fever', hospitalCourse: 'Treated with antibiotics and recovered', dischargeCondition: 'STABLE' };

describe('IPD Stage 1: running bill, advance, settlement and discharge', () => {
  let h: IpdHospital;
  let wardId: string;

  beforeAll(async () => {
    h = await createIpdHospital('dis');
    wardId = (await h.newWard('GENERAL')).id;
  }, T);

  const admitWithBed = async () => {
    const bedId = await h.newBed(wardId, 'REGULAR', 1000);
    return { bedId, admission: await h.admit((await h.newPatient()).id, bedId) };
  };
  const codes = (res: any) => (res.body.data?.blockers || res.body.error?.blockers || []).map((b: any) => b.code);
  const clearanceOf = (id: string) => h.doctor.call('get', `/ipd/admissions/${id}/billing-clearance`);
  const discharge = (id: string, body: object = {}, who = h.doctor) => who.call('post', `/ipd/admissions/${id}/discharge`, body);
  const saveSummary = async (admissionId: string, who = h.doctor, extra: object = {}) => {
    const res = await who.call('post', '/discharge-summaries', { admissionId, ...SUMMARY, ...extra });
    if (res.status >= 300) throw new Error(JSON.stringify(res.body));
    return res.body.data.id as string;
  };

  it('Scenario A + H: care, plan, summary, approval, settlement, discharge, bed cleaning', async () => {
    const { bedId, admission } = await admitWithBed();
    const care: Array<[string, any]> = [
      ['round', await h.doctor.call('post', `/ipd/admissions/${admission.id}/rounds`, { progressNote: 'Improving', plan: 'Continue' })],
      ['vitals', await h.nurse.call('post', `/ipd/admissions/${admission.id}/nursing-assessments`, {
        vitals: { respRate: 16, spo2: 98, onOxygen: false, bpSystolic: 120, bpDiastolic: 80, pulse: 76, temperature: 36.8, consciousness: 'ALERT' },
      })],
      ['note', await h.nurse.call('post', `/ipd/admissions/${admission.id}/nursing-notes`, { observation: 'Comfortable' })],
      ['plan', await h.doctor.call('post', `/ipd/admissions/${admission.id}/discharge-plan`, { status: 'PLANNED', instructions: 'Home tomorrow' })],
    ];
    for (const [what, res] of care) expect(res.status, `${what}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
    const assessment = await h.prisma.nursingAssessment.findFirst({ where: { admissionId: admission.id, news2Score: { not: null } } });
    expect(assessment!.news2Score).toBe(0);

    // Nothing is ready yet
    const early = await discharge(admission.id);
    expect(early.status).toBe(400);
    expect(codes(early)).toEqual(expect.arrayContaining(['BILLING_CLEARANCE_REQUIRED', 'DISCHARGE_SUMMARY_INCOMPLETE']));
    expect((await h.prisma.bed.findUnique({ where: { id: bedId } }))!.status).toBe('OCCUPIED');

    const summaryId = await saveSummary(admission.id, h.nurse);
    const byNurse = await h.nurse.call('post', `/discharge-summaries/${summaryId}/approve`, {});
    expect(byNurse.status).toBe(403);
    const byDoctor = await h.doctor.call('post', `/discharge-summaries/${summaryId}/approve`, {});
    expect(byDoctor.status, JSON.stringify(byDoctor.body)).toBe(200);

    expect(codes(await clearanceOf(admission.id))).toEqual(['BILLING_CLEARANCE_REQUIRED']);
    await h.settle(admission.encounterId);
    const clear = await clearanceOf(admission.id);
    expect(clear.body.data.cleared, JSON.stringify(clear.body.data)).toBe(true);

    const done = await discharge(admission.id);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const after = await h.prisma.admission.findUnique({
      where: { id: admission.id },
      include: { encounter: true, bedAllocations: true, dischargePlan: true, dischargeSummary: true, doctorRounds: true },
    });
    expect(after!.status).toBe('DISCHARGED');
    expect(after!.actualDischargeDate).toBeTruthy();
    expect(after!.encounter.status).toBe('COMPLETED');
    expect(after!.bedAllocations.map((a) => a.status)).toEqual(['RELEASED']);
    expect(after!.dischargePlan!.status).toBe('COMPLETED');
    expect(after!.dischargeSummary!.isLocked).toBe(true);
    expect(after!.doctorRounds).toHaveLength(1);
    expect((await h.prisma.bed.findUnique({ where: { id: bedId } }))!.status).toBe('CLEANING');
    const task = await h.prisma.housekeepingTask.findFirst({ where: { locationRef: bedId, taskType: 'TERMINAL' } });
    await h.nurse.call('patch', `/housekeeping/tasks/${task!.id}/complete`);
    expect((await h.prisma.bed.findUnique({ where: { id: bedId } }))!.status).toBe('AVAILABLE');

    // A closed stay takes no more changes
    expect((await discharge(admission.id)).status).toBe(409);
    const late = await h.doctor.call('post', `/ipd/admissions/${admission.id}/rounds`, { progressNote: 'Too late' });
    expect(late.status).toBeGreaterThanOrEqual(400);
    const pdf = await h.doctor.call('get', `/discharge-summaries/${summaryId}/pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
  }, T);

  it('an approved summary cannot be overwritten through either address, only amended by a doctor', async () => {
    const { admission } = await admitWithBed();
    const summaryId = await saveSummary(admission.id);
    await h.doctor.call('post', `/discharge-summaries/${summaryId}/approve`, {});
    const legacy = await h.doctor.call('post', `/ipd/admissions/${admission.id}/discharge-summary`, {
      finalDiagnosis: 'Changed', hospitalCourse: 'Changed',
    });
    expect(legacy.status).toBe(409);
    expect(legacy.body.error.code).toBe('DISCHARGE_SUMMARY_LOCKED');
    const modern = await h.doctor.call('post', '/discharge-summaries', { admissionId: admission.id, ...SUMMARY, finalDiagnosis: 'Changed' });
    expect(modern.status).toBe(409);
    const kept = await h.prisma.dischargeSummary.findUnique({ where: { id: summaryId } });
    expect(kept!.finalDiagnosis).toBe(SUMMARY.finalDiagnosis);
    const nurse = await h.nurse.call('post', `/discharge-summaries/${summaryId}/amend`, { reason: 'Correct it', finalDiagnosis: 'X' });
    expect(nurse.status).toBe(403);
  }, T);

  it('Scenario I: office staff can neither approve nor discharge, even with the edit permission', async () => {
    const { admission } = await admitWithBed();
    const summaryId = await saveSummary(admission.id);
    const office = await h.login('Office', ['ipd.admissions.read', 'ipd.admissions.edit']);
    const approve = await office.call('post', `/discharge-summaries/${summaryId}/approve`, {});
    expect(approve.status).toBe(403);
    expect(approve.body.error.code).toBe('DOCTOR_APPROVAL_REQUIRED');
    await h.settle(admission.encounterId);
    const res = await discharge(admission.id, {}, office);
    expect(codes(res)).toEqual(['DISCHARGE_SUMMARY_NOT_APPROVED']);
    const forced = await discharge(admission.id, { overridePolicyReason: 'Please just discharge' }, office);
    expect(forced.status).toBeGreaterThanOrEqual(400);
    for (const who of [h.nurse, h.reception]) expect((await discharge(admission.id, {}, who)).status).toBe(403);
    expect((await h.prisma.admission.findUnique({ where: { id: admission.id } }))!.status).toBe('ADMITTED');
  }, T);

  it('pending medicine doses block the discharge until they are recorded', async () => {
    const { admission } = await admitWithBed();
    const order = await h.doctor.call('post', `/ipd/admissions/${admission.id}/medication-orders`, {
      medicationName: 'Paracetamol 650mg', dose: '650mg', frequency: 'OD',
    });
    await saveSummary(admission.id);
    await h.settle(admission.encounterId);
    expect(codes(await discharge(admission.id))).toContain('PENDING_MAR_DOSES');
    const missed = await h.nurse.call('post', `/ipd/mar/${order.body.data.id}/administer`, { status: 'MISSED', reason: 'Going home' });
    expect(missed.status, JSON.stringify(missed.body)).toBe(201);
    const done = await discharge(admission.id);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    // Nothing can be dispensed for a patient who has left
    expect((await h.prisma.prescription.findUnique({ where: { id: order.body.data.id } }))!.status).toBe('CANCELLED');
  }, T);

  it('two discharge clicks at once discharge the patient once', async () => {
    const { bedId, admission } = await admitWithBed();
    await saveSummary(admission.id);
    await h.settle(admission.encounterId);
    const results = await Promise.all([discharge(admission.id), discharge(admission.id)]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await h.prisma.housekeepingTask.count({ where: { locationRef: bedId, taskType: 'TERMINAL' } })).toBe(1);
  }, T);

  it('a transfer at the same moment as the discharge never leaves a bed occupied', async () => {
    const { bedId, admission } = await admitWithBed();
    await saveSummary(admission.id);
    await h.settle(admission.encounterId);
    const toBedId = await h.newBed(wardId, 'REGULAR', 1000);
    const [done] = await Promise.all([
      discharge(admission.id),
      h.doctor.call('post', `/ipd/admissions/${admission.id}/transfer`, { toBedId, reason: 'Same moment' }),
    ]);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(await h.prisma.bedAllocation.count({ where: { admissionId: admission.id, status: 'ACTIVE' } })).toBe(0);
    expect(await h.prisma.bed.count({ where: { id: { in: [bedId, toBedId] }, status: 'OCCUPIED' } })).toBe(0);
  }, T);

  it('Scenario G: many services make one correct bill, paid by advance and then cash', async () => {
    const { admission } = await admitWithBed();
    const lab = () =>
      h.doctor.call('post', '/laboratory/orders', {
        patientId: admission.patientId, doctorId: h.doctorId, tests: [{ testName: 'CBC', price: 300 }], idempotencyKey: `g-${admission.id}`,
      });
    await lab();
    await lab();
    await h.doctor.call('post', '/radiology/orders', { patientId: admission.patientId, items: [{ testName: 'USG Abdomen', price: 900 }] });
    const lines = await h.billLines(admission.encounterId);
    expect(lines.reduce((s, l) => s + l.lineTotal, 0)).toBe(1000 + 300 + 900);
    expect(new Set(lines.map((l) => `${l.sourceModule}:${l.sourceRefId}`)).size).toBe(lines.length);
    const bills = await h.prisma.bill.findMany({ where: { encounterId: admission.encounterId, status: { not: 'CANCELLED' } } });
    expect(bills.reduce((s, b) => s + b.grossTotal, 0)).toBe(2200);
    expect(await h.prisma.bill.count({ where: { patientId: admission.patientId, encounterId: { not: admission.encounterId } } })).toBe(0);

    const advance = await h.billing.call('post', '/billing/advances', { patientId: admission.patientId, amount: 1500, paymentMethod: 'CASH' });
    expect(advance.status, JSON.stringify(advance.body)).toBe(201);
    let left = 1500;
    for (const bill of bills) {
      if (bill.status === 'DRAFT') {
        expect((await h.billing.call('post', `/billing/bills/${bill.id}/finalize`)).status).toBe(200);
      }
      const amount = Math.min(left, bill.grossTotal);
      if (!amount) continue;
      const used = await h.billing.call('post', `/billing/bills/${bill.id}/apply-advance`, { amount });
      expect(used.status, JSON.stringify(used.body)).toBe(201);
      left -= amount;
    }
    expect(left).toBe(0);
    const due = async () =>
      (await h.prisma.bill.findMany({ where: { encounterId: admission.encounterId, status: { not: 'CANCELLED' } } })).reduce(
        (s, b) => s + (b.outstandingAmount || 0), 0
      );
    expect(await due()).toBe(700);
    const blocked = await clearanceOf(admission.id);
    expect(codes(blocked)).toContain('BILLING_CLEARANCE_REQUIRED');
    await h.settle(admission.encounterId);
    expect(await due()).toBe(0);
    await saveSummary(admission.id);
    expect((await discharge(admission.id)).status).toBe(200);
    // Payment history stays complete
    const paid = await h.prisma.payment.findMany({ where: { patientId: admission.patientId, paymentType: { not: 'ADVANCE' } } });
    expect(paid.reduce((s, p) => s + p.amount, 0)).toBe(2200);
  }, T);

  it('keeps the discharge type and lets a doctor sign and discharge in one step', async () => {
    const { admission } = await admitWithBed();
    const id = await saveSummary(admission.id, h.doctor, { dischargeType: 'LAMA' });
    await h.settle(admission.encounterId);
    const other = (await admitWithBed()).admission;
    const otherRx = await h.prisma.prescription.create({
      data: {
        tenantId: h.tenantId, encounterId: other.encounterId, patientId: other.patientId, doctorId: h.doctorId,
        status: 'ACTIVE',
      },
    });
    expect((await discharge(admission.id)).status).toBe(200);
    // This patient had no medicines; another patient's prescription stays open
    expect((await h.prisma.prescription.findUnique({ where: { id: otherRx.id } }))!.status).toBe('ACTIVE');
    const summary = await h.prisma.dischargeSummary.findUnique({ where: { id }, include: { approvals: true } });
    expect(summary).toMatchObject({ dischargeType: 'LAMA', isLocked: true, approvedById: h.doctor.userId });
    expect(summary!.approvals.some((a) => a.action === 'APPROVED')).toBe(true);
  }, T);

  it('vitals taken in the outpatient form for an admitted patient reach the ward chart', async () => {
    const { admission } = await admitWithBed();
    const opd = await h.prisma.encounter.create({
      data: {
        tenantId: h.tenantId, hospitalId: h.hospitalId, branchId: h.branchId, departmentId: h.departmentId,
        doctorId: h.doctorId, patientId: admission.patientId, type: 'OPD', status: 'IN_PROGRESS',
      },
    });
    const res = await h.doctor.call('post', `/opd/encounters/${opd.id}/vitals`, {
      bpSystolic: 120, bpDiastolic: 80, pulse: 76, temperature: 36.8, spo2: 98, respiratoryRate: 16,
    });
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    expect(await h.prisma.nursingAssessment.count({ where: { admissionId: admission.id } })).toBe(1);
  }, T);
});
