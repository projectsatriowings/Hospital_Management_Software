import { z } from 'zod';

// ==========================================
// SHARED REGEX PATTERNS & CONSTANTS
// ==========================================

export const PERSON_NAME_REGEX = /^[A-Za-z .'-]{2,80}$/;
export const ORG_NAME_REGEX = /^[A-Za-z0-9 .,'&()/-]{2,120}$/;
export const INDIAN_MOBILE_REGEX = /^[6-9]\d{9}$/;
export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const PIN_CODE_REGEX = /^\d{6}$/;
export const GSTIN_REGEX = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const PAN_REGEX = /^[A-Z]{5}\d{4}[A-Z]$/;
export const IFSC_REGEX = /^[A-Z]{4}0[A-Z0-9]{6}$/;
export const AADHAAR_REGEX = /^\d{12}$/;
export const BANK_ACCOUNT_REGEX = /^\d{9,18}$/;

export const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'O+', 'O-', 'AB+', 'AB-'] as const;
export type BloodGroup = (typeof BLOOD_GROUPS)[number];

const LEGACY_BLOOD_GROUP_MAP: Record<string, BloodGroup> = {
  A_POSITIVE: 'A+',
  A_POS: 'A+',
  'A POSITIVE': 'A+',
  'A+': 'A+',
  A_NEGATIVE: 'A-',
  A_NEG: 'A-',
  'A NEGATIVE': 'A-',
  'A-': 'A-',
  B_POSITIVE: 'B+',
  B_POS: 'B+',
  'B POSITIVE': 'B+',
  'B+': 'B+',
  B_NEGATIVE: 'B-',
  B_NEG: 'B-',
  'B NEGATIVE': 'B-',
  'B-': 'B-',
  AB_POSITIVE: 'AB+',
  AB_POS: 'AB+',
  'AB POSITIVE': 'AB+',
  'AB+': 'AB+',
  AB_NEGATIVE: 'AB-',
  AB_NEG: 'AB-',
  'AB NEGATIVE': 'AB-',
  'AB-': 'AB-',
  O_POSITIVE: 'O+',
  O_POS: 'O+',
  'O POSITIVE': 'O+',
  'O+': 'O+',
  O_NEGATIVE: 'O-',
  O_NEG: 'O-',
  'O NEGATIVE': 'O-',
  'O-': 'O-',
};

/**
 * Normalizes legacy enum-style blood groups (e.g. `B_POSITIVE` -> `B+`).
 * Returns `fallback` (default `''`) for empty/unknown values.
 */
export function formatBloodGroup(value: unknown, fallback = ''): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  const upper = trimmed.toUpperCase().replace(/\s*([+-])$/, '$1');
  if (upper === 'UNKNOWN' || upper === 'UNSPECIFIED' || upper === 'N/A') return fallback;
  return LEGACY_BLOOD_GROUP_MAP[upper] || trimmed;
}

// ==========================================
// SANITIZATION & NORMALIZATION HELPERS
// ==========================================

/**
 * Strips <script> blocks, HTML tags, and trims surrounding whitespace.
 */
export function sanitizeText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/<[^>]*>/g, '')
    .trim();
}

/**
 * Strips spaces, dashes, leading +91 or leading 0 before validating Indian mobile numbers.
 */
export function normalizeIndianMobile(value: unknown): string {
  if (typeof value !== 'string') return '';
  let cleaned = value.replace(/[\s()-]/g, '');
  if (cleaned.startsWith('+91')) {
    cleaned = cleaned.slice(3);
  } else if (cleaned.startsWith('91') && cleaned.length === 12) {
    cleaned = cleaned.slice(2);
  }
  if (cleaned.startsWith('0') && cleaned.length > 10) {
    cleaned = cleaned.replace(/^0+/, '');
  }
  return cleaned;
}

export function normalizeEmail(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.trim().toLowerCase();
}

export function maskAadhaar(value: unknown): string {
  if (typeof value !== 'string') return '';
  const digits = value.replace(/\D/g, '');
  if (digits.length !== 12) return 'XXXX-XXXX-XXXX';
  return `XXXX-XXXX-${digits.slice(-4)}`;
}

export function calculateAgeFromDob(dob: string | Date): number | null {
  const date = dob instanceof Date ? dob : new Date(dob);
  if (Number.isNaN(date.getTime())) return null;
  const now = new Date();
  if (date > now) return null;
  let age = now.getFullYear() - date.getFullYear();
  const m = now.getMonth() - date.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < date.getDate())) {
    age--;
  }
  return age >= 0 ? age : null;
}

export function isFutureDate(value: string | Date): boolean {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return false;
  return date.getTime() > Date.now();
}

// ==========================================
// PURE VALIDATION FUNCTIONS (UI + API)
// Return null when valid, or an English error message when invalid.
// ==========================================

export function validatePersonName(value: string, label = 'Name'): string | null {
  const v = sanitizeText(value);
  if (!v) return `${label} is required`;
  if (/\d/.test(v)) return `${label} cannot contain numbers`;
  if (!PERSON_NAME_REGEX.test(v)) {
    return `${label} must be 2-80 letters (spaces, dots, apostrophes, hyphens only)`;
  }
  return null;
}

export function validateOrgName(value: string, label = 'Organization name'): string | null {
  const v = sanitizeText(value);
  if (!v) return `${label} is required`;
  if (!ORG_NAME_REGEX.test(v)) {
    return `${label} must be 2-120 characters (letters, numbers, spaces, ., -, &, /, parentheses)`;
  }
  return null;
}

export function validateIndianMobile(value: string, label = 'Phone number'): string | null {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return `${label} is required`;
  if (/[A-Za-z]/.test(raw)) return `${label} cannot contain letters`;
  const normalized = normalizeIndianMobile(raw);
  if (!INDIAN_MOBILE_REGEX.test(normalized)) {
    return `${label} must be 10 digits starting with 6-9`;
  }
  return null;
}

export function validateEmail(value: string, required = true, label = 'Email'): string | null {
  const v = normalizeEmail(value);
  if (!v) return required ? `${label} is required` : null;
  if (!EMAIL_REGEX.test(v)) return `Enter a valid ${label.toLowerCase()}`;
  return null;
}

export function validatePinCode(value: string, required = true): string | null {
  const v = typeof value === 'string' ? value.trim() : '';
  if (!v) return required ? 'PIN code is required' : null;
  if (!PIN_CODE_REGEX.test(v)) return 'PIN code must be exactly 6 digits';
  return null;
}

export function validateGstin(value: string, required = true): string | null {
  const v = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!v) return required ? 'GSTIN is required' : null;
  if (!GSTIN_REGEX.test(v)) return 'GSTIN format is wrong (15 characters, e.g. 33AABCU9603R1ZM)';
  return null;
}

export function validatePan(value: string, required = true): string | null {
  const v = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!v) return required ? 'PAN is required' : null;
  if (!PAN_REGEX.test(v)) return 'PAN format is wrong (10 characters, e.g. AABCU9603R)';
  return null;
}

export function validateIfsc(value: string, required = true): string | null {
  const v = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!v) return required ? 'IFSC code is required' : null;
  if (!IFSC_REGEX.test(v)) return 'IFSC format is wrong (11 characters, e.g. SBIN0001234)';
  return null;
}

export function validateAadhaar(value: string, required = false): string | null {
  const v = typeof value === 'string' ? value.replace(/\s+/g, '') : '';
  if (!v) return required ? 'Aadhaar number is required' : null;
  if (!AADHAAR_REGEX.test(v)) return 'Aadhaar must be exactly 12 digits';
  return null;
}

export function validateBankAccount(value: string, required = true): string | null {
  const v = typeof value === 'string' ? value.trim() : '';
  if (!v) return required ? 'Account number is required' : null;
  if (!BANK_ACCOUNT_REGEX.test(v)) return 'Account number must be 9-18 digits';
  return null;
}

export function validateMoney(value: unknown, required = true, label = 'Amount'): string | null {
  if (value === undefined || value === null || value === '') {
    return required ? `${label} is required` : null;
  }
  const str = String(value).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(str)) {
    return `${label} must be a valid non-negative amount (max 2 decimals)`;
  }
  const num = Number(str);
  if (!Number.isFinite(num) || num < 0) {
    return `${label} cannot be negative`;
  }
  return null;
}

export function validateQuantity(value: unknown, min = 0, required = true, label = 'Quantity'): string | null {
  if (value === undefined || value === null || value === '') {
    return required ? `${label} is required` : null;
  }
  const str = String(value).trim();
  if (!/^\d+$/.test(str)) {
    return `${label} must be a whole number`;
  }
  const num = Number(str);
  if (num < min) {
    return `${label} must be at least ${min}`;
  }
  return null;
}

export function validatePercentage(value: unknown, required = true, label = 'Percentage'): string | null {
  if (value === undefined || value === null || value === '') {
    return required ? `${label} is required` : null;
  }
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0 || num > 100) {
    return `${label} must be between 0 and 100`;
  }
  return null;
}

export function validateAge(value: unknown, required = true): string | null {
  if (value === undefined || value === null || value === '') {
    return required ? 'Age is required' : null;
  }
  const str = String(value).trim();
  if (!/^\d+$/.test(str)) return 'Age must be a whole number';
  const num = Number(str);
  if (num < 0 || num > 150) return 'Age must be between 0 and 150';
  return null;
}

export function validateDob(value: string, required = true): string | null {
  const v = typeof value === 'string' ? value.trim() : '';
  if (!v) return required ? 'Date of birth is required' : null;
  const date = new Date(v);
  if (Number.isNaN(date.getTime())) return 'Enter a valid date of birth';
  if (date.getTime() > Date.now()) return 'Date of birth cannot be in the future';
  const age = calculateAgeFromDob(date);
  if (age === null || age > 150) return 'Date of birth is out of valid range';
  return null;
}

export function validateDateRange(start: string | Date, end: string | Date): string | null {
  const s = start instanceof Date ? start : new Date(start);
  const e = end instanceof Date ? end : new Date(end);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return 'Invalid date range';
  if (e.getTime() < s.getTime()) return 'End date/time must be on or after start date/time';
  return null;
}

export function validateFreeText(
  value: string,
  opts: { min?: number; max?: number; required?: boolean; label?: string } = {}
): string | null {
  const { min = 0, max = 500, required = false, label = 'This field' } = opts;
  const v = sanitizeText(value);
  if (!v) return required ? `${label} is required` : null;
  if (min > 0 && v.length < min) return `${label} must be at least ${min} characters`;
  if (v.length > max) return `${label} must be at most ${max} characters`;
  return null;
}

export function validateEstablishedYear(value: unknown, required = false): string | null {
  if (value === undefined || value === null || value === '') {
    return required ? 'Established year is required' : null;
  }
  const str = String(value).trim();
  if (!/^\d{4}$/.test(str)) return 'Established year must be a 4-digit year';
  const year = Number(str);
  const currentYear = new Date().getFullYear();
  if (year < 1800 || year > currentYear) {
    return `Established year must be between 1800 and ${currentYear}`;
  }
  return null;
}

// ==========================================
// ZOD SCHEMA BUILDERS (API)
// ==========================================

export const personNameSchema = (label = 'Name') =>
  z
    .string({ required_error: `${label} is required` })
    .transform((v) => sanitizeText(v))
    .refine((v) => v.length > 0, { message: `${label} is required` })
    .refine((v) => !/\d/.test(v), { message: `${label} cannot contain numbers` })
    .refine((v) => PERSON_NAME_REGEX.test(v), {
      message: `${label} must be 2-80 letters (spaces, dots, apostrophes, hyphens only)`,
    });

export const orgNameSchema = (label = 'Organization name') =>
  z
    .string({ required_error: `${label} is required` })
    .transform((v) => sanitizeText(v))
    .refine((v) => v.length > 0, { message: `${label} is required` })
    .refine((v) => ORG_NAME_REGEX.test(v), {
      message: `${label} must be 2-120 characters (letters, numbers, spaces, ., -, &, /, parentheses)`,
    });

export const indianMobileSchema = (label = 'Phone number') =>
  z
    .string({ required_error: `${label} is required` })
    .refine((v) => v.trim().length > 0, { message: `${label} is required` })
    .refine((v) => !/[A-Za-z]/.test(v), { message: `${label} cannot contain letters` })
    .transform((v) => normalizeIndianMobile(v))
    .refine((v) => INDIAN_MOBILE_REGEX.test(v), {
      message: `${label} must be 10 digits starting with 6-9`,
    });

export const emailSchema = (label = 'Email') =>
  z
    .string({ required_error: `${label} is required` })
    .transform((v) => normalizeEmail(v))
    .refine((v) => v.length > 0, { message: `${label} is required` })
    .refine((v) => EMAIL_REGEX.test(v), { message: `Enter a valid ${label.toLowerCase()}` });

export const optionalEmailSchema = (label = 'Email') =>
  z
    .string()
    .optional()
    .nullable()
    .transform((v) => (v ? normalizeEmail(v) : ''))
    .refine((v) => !v || EMAIL_REGEX.test(v), { message: `Enter a valid ${label.toLowerCase()}` });

export const pinCodeSchema = (label = 'PIN code') =>
  z
    .string({ required_error: `${label} is required` })
    .transform((v) => v.trim())
    .refine((v) => PIN_CODE_REGEX.test(v), { message: `${label} must be exactly 6 digits` });

export const gstinSchema = z
  .string()
  .transform((v) => v.trim().toUpperCase())
  .refine((v) => GSTIN_REGEX.test(v), {
    message: 'GSTIN format is wrong (15 characters, e.g. 33AABCU9603R1ZM)',
  });

export const panSchema = z
  .string({ required_error: 'PAN is required' })
  .transform((v) => v.trim().toUpperCase())
  .refine((v) => PAN_REGEX.test(v), {
    message: 'PAN format is wrong (10 characters, e.g. AABCU9603R)',
  });

export const ifscSchema = z
  .string()
  .transform((v) => v.trim().toUpperCase())
  .refine((v) => IFSC_REGEX.test(v), {
    message: 'IFSC format is wrong (11 characters, e.g. SBIN0001234)',
  });

export const aadhaarSchema = z
  .string()
  .transform((v) => v.replace(/\s+/g, ''))
  .refine((v) => AADHAAR_REGEX.test(v), {
    message: 'Aadhaar must be exactly 12 digits',
  });

export const bankAccountSchema = z
  .string()
  .transform((v) => v.trim())
  .refine((v) => BANK_ACCOUNT_REGEX.test(v), {
    message: 'Account number must be 9-18 digits',
  });

export const moneySchema = (label = 'Amount') =>
  z.coerce
    .number({ invalid_type_error: `${label} must be a valid number` })
    .refine((v) => Number.isFinite(v) && v >= 0, { message: `${label} must be 0 or greater` })
    .refine((v) => Math.abs(Math.round((v + Number.EPSILON) * 100) - v * 100) < 1e-6, {
      message: `${label} can have at most 2 decimal places`,
    });

export const quantitySchema = (min = 0, label = 'Quantity') =>
  z.coerce
    .number({ invalid_type_error: `${label} must be a whole number` })
    .int({ message: `${label} must be a whole number` })
    .min(min, { message: `${label} must be at least ${min}` });

export const percentageSchema = (label = 'Percentage') =>
  z.coerce
    .number({ invalid_type_error: `${label} must be a number` })
    .min(0, { message: `${label} must be between 0 and 100` })
    .max(100, { message: `${label} must be between 0 and 100` });

export const ageSchema = z.coerce
  .number({ invalid_type_error: 'Age must be a whole number' })
  .int({ message: 'Age must be a whole number' })
  .min(0, { message: 'Age must be between 0 and 150' })
  .max(150, { message: 'Age must be between 0 and 150' });

export const dobSchema = z
  .string({ required_error: 'Date of birth is required' })
  .refine((v) => !Number.isNaN(new Date(v).getTime()), { message: 'Enter a valid date of birth' })
  .refine((v) => !isFutureDate(v), { message: 'Date of birth cannot be in the future' })
  .refine((v) => {
    const age = calculateAgeFromDob(v);
    return age !== null && age <= 150;
  }, { message: 'Date of birth is out of valid range' });

export const freeTextSchema = (min = 0, max = 500, label = 'Text') =>
  z
    .string()
    .transform((v) => sanitizeText(v))
    .refine((v) => (min > 0 ? v.length >= min : true), {
      message: `${label} must be at least ${min} characters`,
    })
    .refine((v) => v.length <= max, {
      message: `${label} must be at most ${max} characters`,
    });

const ALLERGY_CROSS_REACTIVITY: Record<string, string[]> = {
  penicillin: ['amoxicillin', 'amox', 'ampicillin', 'augmentin', 'penicillin', 'piperacillin', 'tazobactam', 'cloxacillin', 'dicloxacillin', 'nafcillin', 'oxacillin'],
  sulfa: ['sulfamethoxazole', 'cotrimoxazole', 'bactrim', 'septran', 'septra', 'sulfadiazine', 'sulfasalazine'],
  nsaid: ['ibuprofen', 'aspirin', 'naproxen', 'diclofenac', 'ketorolac', 'aceclofenac', 'piroxicam'],
  cephalosporin: ['cephalexin', 'cefixime', 'cefuroxime', 'ceftriaxone', 'cefotaxime', 'cefepime', 'cefdinir', 'cefazolin'],
  fluoroquinolone: ['ciprofloxacin', 'levofloxacin', 'ofloxacin', 'moxifloxacin'],
};

export interface AllergyConflictMatch {
  medicationName: string;
  allergen: string;
  severity: string;
  reaction: string;
  warning: string;
}

export function findAllergyConflicts(
  medications: Array<string | { medicationName?: string | null; medicineName?: string | null; drugName?: string | null }>,
  allergies: Array<string | { allergen?: string | null; severity?: string | null; reaction?: string | null; status?: string | null }>
): AllergyConflictMatch[] {
  const conflicts: AllergyConflictMatch[] = [];
  const activeAllergies = (allergies || []).filter((a) => {
    if (typeof a === 'string') return a.trim().length > 0;
    return Boolean(a?.allergen?.trim()) && (!a.status || a.status === 'ACTIVE');
  });

  for (const med of medications || []) {
    const medName = (
      typeof med === 'string' ? med : med?.medicationName || med?.medicineName || med?.drugName || ''
    ).trim();
    if (!medName) continue;
    const medLower = medName.toLowerCase();

    for (const allergy of activeAllergies) {
      const allergen = typeof allergy === 'string' ? allergy.trim() : (allergy.allergen || '').trim();
      if (!allergen) continue;
      const allergenLower = allergen.toLowerCase();
      const severity = typeof allergy === 'string' ? 'MODERATE' : allergy.severity || 'MODERATE';
      const reaction = typeof allergy === 'string' ? 'Hypersensitivity' : allergy.reaction || 'Hypersensitivity';

      const directMatch = medLower.includes(allergenLower) || allergenLower.includes(medLower);
      let crossMatch = false;
      for (const [classKey, drugs] of Object.entries(ALLERGY_CROSS_REACTIVITY)) {
        if (allergenLower.includes(classKey) || drugs.some((d) => allergenLower.includes(d))) {
          if (drugs.some((d) => medLower.includes(d))) {
            crossMatch = true;
            break;
          }
        }
      }

      if (directMatch || crossMatch) {
        conflicts.push({
          medicationName: medName,
          allergen,
          severity,
          reaction,
          warning: `ALLERGY ALERT: Patient has documented ${severity} allergy to "${allergen}" which conflicts with "${medName}".`,
        });
      }
    }
  }

  return conflicts;
}
