import { PresetDef } from './types';
import { defaultResolver } from './resolver';

export const BUILTIN_PRESETS: Record<string, PresetDef> = {
  'patients-only': {
    id: 'patients-only',
    name: 'Patient Records Only',
    description: 'Patient registration and medical records only',
    modules: ['patients'],
  },
  'pharmacy-er': {
    id: 'pharmacy-er',
    name: 'Pharmacy & Emergency',
    description: 'Emergency department with pharmacy and stock',
    modules: ['emergency', 'pharmacy'],
  },
  'opd-clinic': {
    id: 'opd-clinic',
    name: 'OPD Clinic',
    description: 'Doctor consultations, appointments, queue, video visits and billing',
    modules: ['opd', 'scheduling', 'telemedicine', 'billing', 'hr', 'analytics', 'patient_portal'],
  },
  'small-clinic': {
    id: 'small-clinic',
    name: 'Small Clinic',
    description: 'One doctor and one front desk: appointments, consultations, medicines, stock and billing',
    modules: [
      'patients',
      'scheduling',
      'opd',
      'telemedicine',
      'pharmacy',
      'inventory',
      'billing',
      'analytics',
      'patient_portal',
    ],
  },
  'diagnostic-centre': {
    id: 'diagnostic-centre',
    name: 'Diagnostic Centre',
    description: 'Lab tests, scans, reports and billing',
    modules: ['laboratory', 'radiology', 'billing', 'hr', 'analytics'],
  },
  'hospital-standard': {
    id: 'hospital-standard',
    name: 'Standard Hospital',
    description: 'OPD, wards, emergency, pharmacy, lab, scans, billing and insurance',
    modules: [
      'patients',
      'scheduling',
      'opd',
      'emergency',
      'ipd',
      'pharmacy',
      'inventory',
      'laboratory',
      'radiology',
      'billing',
      'insurance',
      'housekeeping',
      'crm',
      'patient_portal',
    ],
  },
  'full-enterprise': {
    id: 'full-enterprise',
    name: 'All Modules',
    description: 'Every module, for large multi-specialty hospitals',
    modules: [
      'patients',
      'scheduling',
      'telemedicine',
      'opd',
      'emergency',
      'ipd',
      'icu',
      'ot',
      'laboratory',
      'radiology',
      'pharmacy',
      'inventory',
      'procurement',
      'billing',
      'insurance',
      'bloodbank',
      'cssd',
      'dietary',
      'housekeeping',
      'ambulance',
      'hr',
      'finance',
      'assets',
      'crm',
      'analytics',
      'patient_portal',
    ],
  },
};

export const EDITION_PRESETS = BUILTIN_PRESETS;

export function getPreset(presetId: string): PresetDef | undefined {
  return BUILTIN_PRESETS[presetId];
}

export function listPresets(): PresetDef[] {
  return Object.values(BUILTIN_PRESETS);
}

export function resolvePresetModules(presetId: string): {
  enabled: string[];
  autoEnabled: string[];
  missing: string[];
} {
  const preset = getPreset(presetId);
  if (!preset) {
    throw new Error(`Preset "\${presetId}" not found`);
  }
  return defaultResolver.resolveDependencies(preset.modules);
}
