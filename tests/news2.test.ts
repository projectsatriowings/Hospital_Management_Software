import { describe, it, expect } from 'vitest';
import { calculateNews2 } from '../packages/types/src/news2';

describe('RCP NEWS2 Scoring Unit Tests (All Parameter Boundaries + Combined Cases)', () => {
  it('scores Respiratory Rate boundaries accurately', () => {
    expect(calculateNews2({ respRate: 8 }).components.respRate).toBe(3);
    expect(calculateNews2({ respRate: 9 }).components.respRate).toBe(1);
    expect(calculateNews2({ respRate: 11 }).components.respRate).toBe(1);
    expect(calculateNews2({ respRate: 12 }).components.respRate).toBe(0);
    expect(calculateNews2({ respRate: 20 }).components.respRate).toBe(0);
    expect(calculateNews2({ respRate: 21 }).components.respRate).toBe(2);
    expect(calculateNews2({ respRate: 24 }).components.respRate).toBe(2);
    expect(calculateNews2({ respRate: 25 }).components.respRate).toBe(3);
  });

  it('scores SpO2 Scale 1 and Scale 2 boundaries accurately', () => {
    expect(calculateNews2({ spo2: 91, spo2Scale: 'SCALE_1' }).components.spo2).toBe(3);
    expect(calculateNews2({ spo2: 92, spo2Scale: 'SCALE_1' }).components.spo2).toBe(2);
    expect(calculateNews2({ spo2: 93, spo2Scale: 'SCALE_1' }).components.spo2).toBe(2);
    expect(calculateNews2({ spo2: 94, spo2Scale: 'SCALE_1' }).components.spo2).toBe(1);
    expect(calculateNews2({ spo2: 95, spo2Scale: 'SCALE_1' }).components.spo2).toBe(1);
    expect(calculateNews2({ spo2: 96, spo2Scale: 'SCALE_1' }).components.spo2).toBe(0);

    expect(calculateNews2({ spo2: 83, spo2Scale: 'SCALE_2', onOxygen: true }).components.spo2).toBe(3);
    expect(calculateNews2({ spo2: 85, spo2Scale: 'SCALE_2', onOxygen: true }).components.spo2).toBe(2);
    expect(calculateNews2({ spo2: 87, spo2Scale: 'SCALE_2', onOxygen: true }).components.spo2).toBe(1);
    expect(calculateNews2({ spo2: 90, spo2Scale: 'SCALE_2', onOxygen: true }).components.spo2).toBe(0);
    expect(calculateNews2({ spo2: 95, spo2Scale: 'SCALE_2', onOxygen: false }).components.spo2).toBe(0);
    expect(calculateNews2({ spo2: 94, spo2Scale: 'SCALE_2', onOxygen: true }).components.spo2).toBe(1);
    expect(calculateNews2({ spo2: 96, spo2Scale: 'SCALE_2', onOxygen: true }).components.spo2).toBe(2);
    expect(calculateNews2({ spo2: 98, spo2Scale: 'SCALE_2', onOxygen: true }).components.spo2).toBe(3);
  });

  it('scores Air/O2, SBP, Pulse, Temperature, and Consciousness boundaries accurately', () => {
    expect(calculateNews2({ bpSystolic: 90 }).components.bpSystolic).toBe(3);
    expect(calculateNews2({ bpSystolic: 100 }).components.bpSystolic).toBe(2);
    expect(calculateNews2({ bpSystolic: 110 }).components.bpSystolic).toBe(1);
    expect(calculateNews2({ bpSystolic: 120 }).components.bpSystolic).toBe(0);
    expect(calculateNews2({ bpSystolic: 220 }).components.bpSystolic).toBe(3);

    expect(calculateNews2({ pulse: 40 }).components.pulse).toBe(3);
    expect(calculateNews2({ pulse: 50 }).components.pulse).toBe(1);
    expect(calculateNews2({ pulse: 72 }).components.pulse).toBe(0);
    expect(calculateNews2({ pulse: 110 }).components.pulse).toBe(1);
    expect(calculateNews2({ pulse: 130 }).components.pulse).toBe(2);
    expect(calculateNews2({ pulse: 131 }).components.pulse).toBe(3);

    expect(calculateNews2({ temperature: 35.0 }).components.temperature).toBe(3);
    expect(calculateNews2({ temperature: 35.5 }).components.temperature).toBe(1);
    expect(calculateNews2({ temperature: 37.0 }).components.temperature).toBe(0);
    expect(calculateNews2({ temperature: 38.6 }).components.temperature).toBe(1);
    expect(calculateNews2({ temperature: 39.2 }).components.temperature).toBe(2);

    expect(calculateNews2({ consciousness: 'ALERT' }).components.consciousness).toBe(0);
    expect(calculateNews2({ consciousness: 'CONFUSION' }).components.consciousness).toBe(3);
    expect(calculateNews2({ onOxygen: true }).components.oxygen).toBe(2);
  });

  it('verifies 10 combined clinical scenarios including red-flag single parameter 3 and HIGH >= 7', () => {
    const cases: Array<[Parameters<typeof calculateNews2>[0], number, 'LOW' | 'MEDIUM' | 'HIGH', boolean]> = [
      [{ respRate: 16, spo2: 98, onOxygen: false, bpSystolic: 120, pulse: 72, temperature: 37.0, consciousness: 'ALERT' }, 0, 'LOW', false],
      [{ respRate: 24, spo2: 93, onOxygen: false, bpSystolic: 100, pulse: 115, temperature: 38.6, consciousness: 'ALERT' }, 9, 'HIGH', false],
      [{ respRate: 24, spo2: 93, onOxygen: false, bpSystolic: 105, pulse: 115, temperature: 38.6, consciousness: 'ALERT' }, 8, 'HIGH', false],
      [{ respRate: 18, spo2: 97, onOxygen: false, bpSystolic: 122, pulse: 75, temperature: 37.1, consciousness: 'CONFUSION' }, 3, 'MEDIUM', true],
      [{ respRate: 22, spo2: 94, onOxygen: true, bpSystolic: 118, pulse: 95, temperature: 37.2, consciousness: 'ALERT' }, 6, 'MEDIUM', false],
      [{ respRate: 26, spo2: 90, onOxygen: true, bpSystolic: 88, pulse: 135, temperature: 39.2, consciousness: 'VOICE' }, 19, 'HIGH', true],
      [{ respRate: 10, spo2: 95, onOxygen: false, bpSystolic: 108, pulse: 48, temperature: 35.8, consciousness: 'ALERT' }, 5, 'MEDIUM', false],
      [{ respRate: 8, spo2: 96, onOxygen: false, bpSystolic: 120, pulse: 70, temperature: 36.8, consciousness: 'ALERT' }, 3, 'MEDIUM', true],
      [{ respRate: 19, spo2: 92, spo2Scale: 'SCALE_2', onOxygen: false, bpSystolic: 115, pulse: 80, temperature: 36.5, consciousness: 'ALERT' }, 0, 'LOW', false],
      [{ respRate: 20, spo2: 94, spo2Scale: 'SCALE_2', onOxygen: true, bpSystolic: 115, pulse: 80, temperature: 36.5, consciousness: 'ALERT' }, 3, 'LOW', false],
    ];
    for (const [input, expScore, expRisk, expRed] of cases) {
      const res = calculateNews2(input);
      expect(res.score).toBe(expScore);
      expect(res.risk).toBe(expRisk);
      expect(res.redFlag).toBe(expRed);
    }
  });
});
