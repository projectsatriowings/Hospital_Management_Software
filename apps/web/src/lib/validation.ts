export * from '@enterprise-hms/types';

/**
 * Input-level character restriction helpers for web forms.
 */
export function restrictDigits(value: string, maxLength?: number): string {
  const digits = value.replace(/\D/g, '');
  return maxLength ? digits.slice(0, maxLength) : digits;
}

export function restrictPersonName(value: string, maxLength = 80): string {
  return value.replace(/[^A-Za-z0-9 .'-]/g, '').slice(0, maxLength);
}

export function restrictDecimal(value: string): string {
  const cleaned = value.replace(/[^0-9.]/g, '');
  const parts = cleaned.split('.');
  if (parts.length > 2) {
    return `${parts[0]}.${parts.slice(1).join('')}`;
  }
  if (parts[1] && parts[1].length > 2) {
    return `${parts[0]}.${parts[1].slice(0, 2)}`;
  }
  return cleaned;
}

export function restrictAlphanumericUpper(value: string, maxLength?: number): string {
  const cleaned = value.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return maxLength ? cleaned.slice(0, maxLength) : cleaned;
}

/**
 * Scrolls to and focuses the first invalid form field by data-field attribute or name/id.
 */
export function focusFirstInvalidField(errors: Record<string, string | null | undefined>) {
  if (typeof document === 'undefined') return;
  const firstKey = Object.keys(errors).find((k) => Boolean(errors[k]));
  if (!firstKey) return;
  const el =
    document.querySelector<HTMLElement>(`[data-field="${firstKey}"]`) ||
    document.querySelector<HTMLElement>(`[name="${firstKey}"]`) ||
    document.getElementById(firstKey);
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.focus();
  }
}
