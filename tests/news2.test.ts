import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { calculateNews2 } from '@enterprise-hms/types';

const ROOT = path.resolve(__dirname, '..');

describe('Official NEWS2 Clinical Scoring', () => {
  it('scores the QA evidence case (RR 26, SpO2 92% room air, pulse 115) as 7 HIGH with escalation alert', () => {
    const res = calculateNews2({
      respRate: 26,
      spo2: 92,
      spo2Scale: 'SCALE_1',
      onOxygen: false,
      pulse: 115,
    });

    expect(res.components.respRate).toBe(3);
    expect(res.components.spo2).toBe(2);
    expect(res.components.oxygen).toBe(0);
    expect(res.components.pulse).toBe(2);
    expect(res.score).toBe(7);
    expect(res.risk).toBe('HIGH');
    expect(res.redFlag).toBe(true);
    expect(res.redFlagParameters).toContain('respRate');
    expect(res.escalationAlert).toMatch(/HIGH RISK/i);
  });

  it('scores every Respiration Rate band boundary accurately', () => {
    expect(calculateNews2({ respRate: 8 }).components.respRate).toBe(3);
    expect(calculateNews2({ respRate: 9 }).components.respRate).toBe(1);
    expect(calculateNews2({ respRate: 11 }).components.respRate).toBe(1);
    expect(calculateNews2({ respRate: 12 }).components.respRate).toBe(0);
    expect(calculateNews2({ respRate: 20 }).components.respRate).toBe(0);
    expect(calculateNews2({ respRate: 21 }).components.respRate).toBe(2);
    expect(calculateNews2({ respRate: 24 }).components.respRate).toBe(2);
    expect(calculateNews2({ respRate: 25 }).components.respRate).toBe(3);
  });

  it('scores every SpO2 Scale 1 band boundary accurately', () => {
    expect(calculateNews2({ spo2: 91, spo2Scale: 'SCALE_1' }).components.spo2).toBe(3);
    expect(calculateNews2({ spo2: 92, spo2Scale: 'SCALE_1' }).components.spo2).toBe(2);
    expect(calculateNews2({ spo2: 93, spo2Scale: 'SCALE_1' }).components.spo2).toBe(2);
    expect(calculateNews2({ spo2: 94, spo2Scale: 'SCALE_1' }).components.spo2).toBe(1);
    expect(calculateNews2({ spo2: 95, spo2Scale: 'SCALE_1' }).components.spo2).toBe(1);
    expect(calculateNews2({ spo2: 96, spo2Scale: 'SCALE_1' }).components.spo2).toBe(0);
  });

  it('scores every SpO2 Scale 2 (hypercapnic) band boundary on room air vs O2', () => {
    expect(calculateNews2({ spo2: 83, spo2Scale: 'SCALE_2', onOxygen: false }).components.spo2).toBe(3);
    expect(calculateNews2({ spo2: 84, spo2Scale: 'SCALE_2', onOxygen: false }).components.spo2).toBe(2);
    expect(calculateNews2({ spo2: 85, spo2Scale: 'SCALE_2', onOxygen: false }).components.spo2).toBe(2);
    expect(calculateNews2({ spo2: 86, spo2Scale: 'SCALE_2', onOxygen: false }).components.spo2).toBe(1);
    expect(calculateNews2({ spo2: 87, spo2Scale: 'SCALE_2', onOxygen: false }).components.spo2).toBe(1);
    expect(calculateNews2({ spo2: 88, spo2Scale: 'SCALE_2', onOxygen: false }).components.spo2).toBe(0);
    expect(calculateNews2({ spo2: 92, spo2Scale: 'SCALE_2', onOxygen: false }).components.spo2).toBe(0);
    expect(calculateNews2({ spo2: 93, spo2Scale: 'SCALE_2', onOxygen: false }).components.spo2).toBe(0);
    expect(calculateNews2({ spo2: 98, spo2Scale: 'SCALE_2', onOxygen: false }).components.spo2).toBe(0);

    // Supplemental O2 (+2) + Scale 2 hyperoxia penalties
    const o2_93 = calculateNews2({ spo2: 93, spo2Scale: 'SCALE_2', onOxygen: true });
    expect(o2_93.components.spo2).toBe(1);
    expect(o2_93.components.oxygen).toBe(2);
    expect(calculateNews2({ spo2: 94, spo2Scale: 'SCALE_2', onOxygen: true }).components.spo2).toBe(1);
    expect(calculateNews2({ spo2: 95, spo2Scale: 'SCALE_2', onOxygen: true }).components.spo2).toBe(2);
    expect(calculateNews2({ spo2: 96, spo2Scale: 'SCALE_2', onOxygen: true }).components.spo2).toBe(2);
    expect(calculateNews2({ spo2: 97, spo2Scale: 'SCALE_2', onOxygen: true }).components.spo2).toBe(3);
  });

  it('scores every Systolic BP, Pulse, Temperature, and Consciousness boundary accurately', () => {
    // Systolic BP
    expect(calculateNews2({ bpSystolic: 90 }).components.bpSystolic).toBe(3);
    expect(calculateNews2({ bpSystolic: 91 }).components.bpSystolic).toBe(2);
    expect(calculateNews2({ bpSystolic: 100 }).components.bpSystolic).toBe(2);
    expect(calculateNews2({ bpSystolic: 101 }).components.bpSystolic).toBe(1);
    expect(calculateNews2({ bpSystolic: 110 }).components.bpSystolic).toBe(1);
    expect(calculateNews2({ bpSystolic: 111 }).components.bpSystolic).toBe(0);
    expect(calculateNews2({ bpSystolic: 219 }).components.bpSystolic).toBe(0);
    expect(calculateNews2({ bpSystolic: 220 }).components.bpSystolic).toBe(3);

    // Pulse
    expect(calculateNews2({ pulse: 40 }).components.pulse).toBe(3);
    expect(calculateNews2({ pulse: 41 }).components.pulse).toBe(1);
    expect(calculateNews2({ pulse: 50 }).components.pulse).toBe(1);
    expect(calculateNews2({ pulse: 51 }).components.pulse).toBe(0);
    expect(calculateNews2({ pulse: 90 }).components.pulse).toBe(0);
    expect(calculateNews2({ pulse: 91 }).components.pulse).toBe(1);
    expect(calculateNews2({ pulse: 110 }).components.pulse).toBe(1);
    expect(calculateNews2({ pulse: 111 }).components.pulse).toBe(2);
    expect(calculateNews2({ pulse: 130 }).components.pulse).toBe(2);
    expect(calculateNews2({ pulse: 131 }).components.pulse).toBe(3);

    // Temperature
    expect(calculateNews2({ temperature: 35.0 }).components.temperature).toBe(3);
    expect(calculateNews2({ temperature: 35.1 }).components.temperature).toBe(1);
    expect(calculateNews2({ temperature: 36.0 }).components.temperature).toBe(1);
    expect(calculateNews2({ temperature: 36.1 }).components.temperature).toBe(0);
    expect(calculateNews2({ temperature: 38.0 }).components.temperature).toBe(0);
    expect(calculateNews2({ temperature: 38.1 }).components.temperature).toBe(1);
    expect(calculateNews2({ temperature: 39.0 }).components.temperature).toBe(1);
    expect(calculateNews2({ temperature: 39.1 }).components.temperature).toBe(2);

    // Consciousness (ACVPU)
    expect(calculateNews2({ consciousness: 'ALERT' }).components.consciousness).toBe(0);
    expect(calculateNews2({ consciousness: 'CONFUSION' }).components.consciousness).toBe(3);
    expect(calculateNews2({ consciousness: 'VOICE' }).components.consciousness).toBe(3);
    expect(calculateNews2({ consciousness: 'PAIN' }).components.consciousness).toBe(3);
    expect(calculateNews2({ consciousness: 'UNRESPONSIVE' }).components.consciousness).toBe(3);
    expect(calculateNews2({ consciousness: 'CVPU' }).components.consciousness).toBe(3);
  });

  it('triggers red-flag MEDIUM escalation when total is <= 4 but any single parameter scores 3', () => {
    const low = calculateNews2({ respRate: 16, spo2: 98, bpSystolic: 120, pulse: 72, temperature: 37.0, consciousness: 'ALERT' });
    expect(low.score).toBe(0);
    expect(low.risk).toBe('LOW');
    expect(low.redFlag).toBe(false);

    const singleThree = calculateNews2({ respRate: 16, spo2: 98, bpSystolic: 120, pulse: 72, temperature: 37.0, consciousness: 'CONFUSION' });
    expect(singleThree.score).toBe(3);
    expect(singleThree.risk).toBe('MEDIUM');
    expect(singleThree.redFlag).toBe(true);
    expect(singleThree.redFlagParameters).toEqual(['consciousness']);
    expect(singleThree.escalationAlert).toMatch(/RED FLAG/i);
  });

  it('ignores empty/whitespace string metrics instead of coercing to 0 (+3 red flag)', () => {
    const emptyStrings = calculateNews2({
      respRate: '' as any,
      spo2: '  ' as any,
      bpSystolic: '' as any,
      pulse: '' as any,
      temperature: '' as any,
      consciousness: 'ALERT',
    });
    expect(emptyStrings.components.bpSystolic).toBeUndefined();
    expect(emptyStrings.components.respRate).toBeUndefined();
    expect(emptyStrings.components.spo2).toBeUndefined();
    expect(emptyStrings.components.pulse).toBeUndefined();
    expect(emptyStrings.components.temperature).toBeUndefined();
    expect(emptyStrings.score).toBe(0);
    expect(emptyStrings.risk).toBe('LOW');
    expect(emptyStrings.redFlag).toBe(false);
  });
});

describe('Doctor Rounds & NEWS2 Auto-Resolution Contracts', () => {
  it('Doctor Rounds page displays latestNews2 score/risk/time and explicit No NEWS2 yet empty state', () => {
    const roundsUi = fs.readFileSync(
      path.join(ROOT, 'apps/web/src/app/(dashboard)/ipd/rounds/page.tsx'),
      'utf8'
    );
    expect(roundsUi).toContain('adm.latestNews2');
    expect(roundsUi).toContain('NEWS2: {adm.latestNews2.news2Score}');
    expect(roundsUi).toContain('formatDateTimeIN(adm.latestNews2.createdAt)');
    expect(roundsUi).toContain('No NEWS2 yet');
  });

  it('NEWS2 alert service resolves only NEWS2 alerts and supersedes prior patient notifications', () => {
    const svc = fs.readFileSync(
      path.join(ROOT, 'apps/api/src/services/news2AlertService.ts'),
      'utf8'
    );
    expect(svc).toContain("await notificationService.resolveByPatientId(tenantId, patientId, 'NEWS2')");
    const resolveFn = svc.slice(svc.indexOf('export async function resolveNormalizedNews2Alerts'));
    expect(resolveFn).toContain("description: { contains: 'NEWS2', mode: 'insensitive' }");
    expect(resolveFn).not.toContain("alertType: 'CLINICAL', severity: 'HIGH'");
  });

  it('sidebar-badges reconciles pre-existing stale NEWS2 alerts where latest assessment is < 7', () => {
    const platformRoute = fs.readFileSync(
      path.join(ROOT, 'apps/api/src/routes/platform.ts'),
      'utf8'
    );
    expect(platformRoute).toContain('stalePatientIds');
    expect(platformRoute).toContain("latest.score < 7 && String(latest.risk || '').toUpperCase() !== 'HIGH'");
    expect(platformRoute).toContain("notificationService.resolveByPatientId(tenantId, pid, 'NEWS2')");
  });
});
