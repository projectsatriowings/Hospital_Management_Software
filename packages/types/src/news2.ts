export type News2RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH';
export type News2Spo2Scale = 'SCALE_1' | 'SCALE_2';
export type News2Consciousness = 'ALERT' | 'CONFUSION' | 'VOICE' | 'PAIN' | 'UNRESPONSIVE';

export interface News2VitalsInput {
  respRate?: number | null;
  spo2?: number | null;
  spo2Scale?: News2Spo2Scale;
  onOxygen?: boolean;
  bpSystolic?: number | null;
  pulse?: number | null;
  temperature?: number | null;
  consciousness?: News2Consciousness | string | null;
}

export interface News2Result {
  score: number;
  risk: News2RiskLevel;
  redFlag: boolean;
  redFlagParameters: string[];
  escalationAlert: string;
  spo2Scale: News2Spo2Scale;
  components: Record<string, number>;
}

/**
 * Official Royal College of Physicians NEWS2 scoring function.
 * Shared across frontend live previews and backend persistence (backend always recomputes).
 */
export function calculateNews2(v: News2VitalsInput): News2Result {
  const components: Record<string, number> = {};
  const spo2Scale: News2Spo2Scale = v.spo2Scale === 'SCALE_2' ? 'SCALE_2' : 'SCALE_1';
  const onOxygen = Boolean(v.onOxygen);

  if (v.respRate !== undefined && v.respRate !== null && !Number.isNaN(Number(v.respRate))) {
    const rr = Number(v.respRate);
    components.respRate = rr <= 8 ? 3 : rr <= 11 ? 1 : rr <= 20 ? 0 : rr <= 24 ? 2 : 3;
  }

  if (v.spo2 !== undefined && v.spo2 !== null && !Number.isNaN(Number(v.spo2))) {
    const s = Number(v.spo2);
    if (spo2Scale === 'SCALE_2') {
      if (s <= 83) components.spo2 = 3;
      else if (s <= 85) components.spo2 = 2;
      else if (s <= 87) components.spo2 = 1;
      else if (s <= 92) components.spo2 = 0;
      else if (!onOxygen) components.spo2 = 0;
      else if (s <= 94) components.spo2 = 1;
      else if (s <= 96) components.spo2 = 2;
      else components.spo2 = 3;
    } else {
      components.spo2 = s <= 91 ? 3 : s <= 93 ? 2 : s <= 95 ? 1 : 0;
    }
  }

  if (onOxygen) {
    components.oxygen = 2;
  } else if (
    v.respRate !== undefined ||
    v.spo2 !== undefined ||
    v.bpSystolic !== undefined ||
    v.pulse !== undefined ||
    v.temperature !== undefined ||
    v.consciousness !== undefined
  ) {
    components.oxygen = 0;
  }

  if (v.bpSystolic !== undefined && v.bpSystolic !== null && !Number.isNaN(Number(v.bpSystolic))) {
    const bp = Number(v.bpSystolic);
    components.bpSystolic = bp <= 90 ? 3 : bp <= 100 ? 2 : bp <= 110 ? 1 : bp <= 219 ? 0 : 3;
  }

  if (v.pulse !== undefined && v.pulse !== null && !Number.isNaN(Number(v.pulse))) {
    const p = Number(v.pulse);
    components.pulse = p <= 40 ? 3 : p <= 50 ? 1 : p <= 90 ? 0 : p <= 110 ? 1 : p <= 130 ? 2 : 3;
  }

  if (v.temperature !== undefined && v.temperature !== null && !Number.isNaN(Number(v.temperature))) {
    const t = Number(v.temperature);
    components.temperature = t <= 35.0 ? 3 : t <= 36.0 ? 1 : t <= 38.0 ? 0 : t <= 39.0 ? 1 : 2;
  }

  if (v.consciousness !== undefined && v.consciousness !== null && String(v.consciousness).trim() !== '') {
    const c = String(v.consciousness).trim().toUpperCase();
    components.consciousness = c === 'ALERT' || c === 'A' ? 0 : 3;
  }

  const score = Object.values(components).reduce((a, b) => a + b, 0);
  const redFlagParameters = Object.entries(components)
    .filter(([, val]) => val === 3)
    .map(([key]) => key);
  const redFlag = redFlagParameters.length > 0;

  const risk: News2RiskLevel = score >= 7 ? 'HIGH' : score >= 5 || redFlag ? 'MEDIUM' : 'LOW';

  const escalationAlert =
    risk === 'HIGH'
      ? 'HIGH RISK (NEWS2 >= 7): Urgent clinical review by critical care / senior clinician required immediately.'
      : redFlag && score < 5
        ? `RED FLAG (single parameter = 3: ${redFlagParameters.join(', ')}): Urgent ward-based review required even though aggregate score is ${score}.`
        : risk === 'MEDIUM'
          ? 'MEDIUM RISK (NEWS2 5-6): Urgent review by ward doctor required; increase monitoring frequency.'
          : 'LOW RISK (NEWS2 0-4): Continue routine monitoring.';

  return {
    score,
    risk,
    redFlag,
    redFlagParameters,
    escalationAlert,
    spo2Scale,
    components,
  };
}
