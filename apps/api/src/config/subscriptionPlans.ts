export type SubscriptionPlanId = 'STANDARD' | 'PREMIUM' | 'CUSTOM';

export interface SubscriptionPlanConfig {
  id: SubscriptionPlanId;
  name: string;
  tagline: string;
  description: string;
  allowAdditionalBranches: boolean;
  defaultLimits: {
    maxBranches: number;
    maxUsers: number;
    maxBeds: number;
    storageGb: number;
  };
  /** Modules included by default when this plan is selected (empty for CUSTOM). */
  modules: string[];
  /** Base monthly price in INR (0 for CUSTOM / configurable). */
  pricePerMonth: number;
  yearlyPrice?: number;
  setupFee?: number;
  isActive?: boolean;
}

export const SUBSCRIPTION_PLANS: Record<SubscriptionPlanId, SubscriptionPlanConfig> = {
  STANDARD: {
    id: 'STANDARD',
    name: 'Standard',
    tagline: 'Single-branch essential HMS',
    description: 'Basic HMS modules only. Single branch (Main Branch included); additional branch creation is disabled.',
    allowAdditionalBranches: false,
    defaultLimits: {
      maxBranches: 1,
      maxUsers: 10,
      maxBeds: 30,
      storageGb: 10,
    },
    modules: [
      'foundation',
      'patients',
      'appointments',
      'opd',
      'ipd',
      'laboratory',
      'pharmacy',
      'inventory',
      'billing',
      'housekeeping',
    ],
    pricePerMonth: 4999,
  },
  PREMIUM: {
    id: 'PREMIUM',
    name: 'Premium',
    tagline: 'Multi-branch advanced HMS',
    description: 'Standard + advanced clinical & operational modules. Main branch plus limited additional branches.',
    allowAdditionalBranches: true,
    defaultLimits: {
      maxBranches: 3,
      maxUsers: 50,
      maxBeds: 150,
      storageGb: 50,
    },
    modules: [
      'foundation',
      'patients',
      'appointments',
      'opd',
      'ipd',
      'emergency',
      'icu',
      'ot',
      'laboratory',
      'radiology',
      'pharmacy',
      'inventory',
      'billing',
      'insurance',
      'blood_bank',
      'diet_kitchen',
      'housekeeping',
      'ambulance',
      'analytics',
      'crm',
      'patient_portal',
      'telemedicine',
    ],
    pricePerMonth: 12999,
  },
  CUSTOM: {
    id: 'CUSTOM',
    name: 'Custom',
    tagline: 'Tailored modules & enterprise limits',
    description: 'Select individual modules and configure custom branch, user, bed, storage limits, and pricing.',
    allowAdditionalBranches: true,
    defaultLimits: {
      maxBranches: 5,
      maxUsers: 100,
      maxBeds: 200,
      storageGb: 100,
    },
    modules: [],
    pricePerMonth: 0,
  },
};

export function getSubscriptionPlan(planId?: string | null): SubscriptionPlanConfig {
  const key = String(planId || 'STANDARD').toUpperCase() as SubscriptionPlanId;
  return SUBSCRIPTION_PLANS[key] || SUBSCRIPTION_PLANS.STANDARD;
}
