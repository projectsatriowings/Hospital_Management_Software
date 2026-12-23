import React, {
  forwardRef,
  InputHTMLAttributes,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { Calendar } from 'lucide-react';
import { cn } from './utils';

export interface DateValidationState {
  rawValue: string;
  isoValue: string;
  valid: boolean;
  error: string | null;
}

export interface DateInputProps
  extends Omit<
    InputHTMLAttributes<HTMLInputElement>,
    'type' | 'value' | 'onChange' | 'defaultValue' | 'min' | 'max'
  > {
  label?: string;
  helperText?: string;
  error?: string;
  value?: string;
  min?: string;
  max?: string;
  onChange?: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onValidationChange?: (state: DateValidationState) => void;
}

/** Convert YYYY-MM-DD (or ISO prefix) to dd/MM/yyyy for display. */
export function isoToDdMmYyyy(value?: string | null): string {
  if (!value) return '';
  const match = String(value).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return '';
  return `${match[3]}/${match[2]}/${match[1]}`;
}

/** Parse and strictly validate a dd/MM/yyyy (or d/M/yyyy) string, returning YYYY-MM-DD or null. */
export function parseDdMmYyyyToIso(display: string): string | null {
  const match = display.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!match) return null;
  const dd = Number(match[1]);
  const mm = Number(match[2]);
  const yyyy = Number(match[3]);
  if (yyyy < 1900 || yyyy > 2100 || mm < 1 || mm > 12 || dd < 1 || dd > 31) {
    return null;
  }
  const d = new Date(Date.UTC(yyyy, mm - 1, dd));
  if (
    d.getUTCFullYear() !== yyyy ||
    d.getUTCMonth() !== mm - 1 ||
    d.getUTCDate() !== dd
  ) {
    return null;
  }
  return `${String(yyyy).padStart(4, '0')}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
}

export function maskDdMmYyyy(raw: string): string {
  const normalized = raw.replace(/-/g, '/');
  // Preserve explicit slash entry (e.g. "5/1/2026" or "19/12") while allowing continuous digit typing past month
  if (normalized.includes('/')) {
    const cleaned = normalized.replace(/[^0-9/]/g, '');
    const parts = cleaned.split('/');
    if (parts.length === 1) {
      const digits = parts[0].slice(0, 8);
      if (digits.length <= 2) return digits;
      if (digits.length <= 4) return `${digits.slice(0, 2)}/${digits.slice(2)}`;
      return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
    }
    const p0 = (parts[0] || '').slice(0, 2);
    const rawMonth = parts[1] || '';
    const p1 = rawMonth.slice(0, 2);
    if (parts.length === 2) {
      if (rawMonth.length > 2) {
        const overflow = rawMonth.slice(2, 6);
        return `${p0}/${p1}/${overflow}`;
      }
      return `${p0}/${p1}`;
    }
    const p2 = parts.slice(2).join('').slice(0, 4);
    return `${p0}/${p1}/${p2}`;
  }
  const digits = normalized.replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
}

function emitSyntheticChange(
  onChange: ((e: React.ChangeEvent<HTMLInputElement>) => void) | undefined,
  nextValue: string,
  name?: string,
  inputEl?: HTMLInputElement | null
) {
  if (!onChange) return;
  const target = {
    value: nextValue,
    name: name ?? inputEl?.name ?? '',
    id: inputEl?.id ?? '',
    type: inputEl?.type ?? 'text',
  } as unknown as HTMLInputElement;
  const event = {
    target,
    currentTarget: target,
    type: 'change',
    bubbles: true,
    cancelable: false,
    preventDefault: () => {},
    stopPropagation: () => {},
  } as unknown as React.ChangeEvent<HTMLInputElement>;
  onChange(event);
}

export const DateInput = forwardRef<HTMLInputElement, DateInputProps>(
  (
    {
      className,
      id: customId,
      name,
      label,
      helperText,
      error,
      required,
      disabled,
      value,
      min,
      max,
      placeholder = 'dd/mm/yyyy',
      onChange,
      onBlur,
      onValidationChange,
      ...props
    },
    ref
  ) => {
    const generatedId = useId();
    const id = customId || generatedId;
    const errorId = `${id}-error`;
    const helperId = `${id}-helper`;

    const visibleInputRef = useRef<HTMLInputElement | null>(null);
    const pickerRef = useRef<HTMLInputElement | null>(null);
    const partialTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const normalizedIso = (() => {
      if (!value) return '';
      const m = String(value).trim().match(/^(\d{4}-\d{2}-\d{2})/);
      return m ? m[1] : '';
    })();

    const [display, setDisplay] = useState<string>(() => isoToDdMmYyyy(normalizedIso));
    const [internalError, setInternalError] = useState<string | null>(null);
    const lastEmittedIsoRef = useRef<string>(normalizedIso);

    useEffect(() => {
      return () => {
        if (partialTimerRef.current) clearTimeout(partialTimerRef.current);
      };
    }, []);

    useEffect(() => {
      if (normalizedIso === lastEmittedIsoRef.current) {
        const isFocused =
          typeof document !== 'undefined' && visibleInputRef.current && document.activeElement === visibleInputRef.current;
        if (!normalizedIso && !isFocused && display !== '') {
          if (partialTimerRef.current) clearTimeout(partialTimerRef.current);
          setDisplay('');
          setInternalError(null);
          onValidationChange?.({ rawValue: '', isoValue: '', valid: true, error: null });
        }
        return;
      }
      if (partialTimerRef.current) clearTimeout(partialTimerRef.current);
      lastEmittedIsoRef.current = normalizedIso;
      const formatted = isoToDdMmYyyy(normalizedIso);
      setDisplay(formatted);
      if (normalizedIso) {
        setInternalError(null);
        onValidationChange?.({ rawValue: formatted, isoValue: normalizedIso, valid: true, error: null });
      } else {
        setInternalError(null);
        onValidationChange?.({ rawValue: '', isoValue: '', valid: true, error: null });
      }
    }, [normalizedIso]);

    const minIso = min ? min.slice(0, 10) : undefined;
    const maxIso = max ? max.slice(0, 10) : undefined;

    const validateRange = (iso: string): string | null => {
      if (minIso && iso < minIso) {
        return `Date must be on or after ${isoToDdMmYyyy(minIso)}`;
      }
      if (maxIso && iso > maxIso) {
        return `Date must be on or before ${isoToDdMmYyyy(maxIso)}`;
      }
      return null;
    };

    const emitValue = (iso: string) => {
      if (iso === lastEmittedIsoRef.current && iso === normalizedIso) return;
      lastEmittedIsoRef.current = iso;
      emitSyntheticChange(onChange, iso, name, visibleInputRef.current);
    };

    const evaluateCompleteOrPartial = (text: string, showPartialErrorNow: boolean) => {
      if (partialTimerRef.current) clearTimeout(partialTimerRef.current);

      if (text.trim() === '') {
        setInternalError(null);
        onValidationChange?.({ rawValue: '', isoValue: '', valid: true, error: null });
        emitValue('');
        return;
      }

      const completeRegex = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
      if (completeRegex.test(text.trim())) {
        const iso = parseDdMmYyyyToIso(text);
        if (!iso) {
          const msg = 'Enter a valid date (dd/mm/yyyy)';
          setInternalError(msg);
          onValidationChange?.({ rawValue: text, isoValue: '', valid: false, error: msg });
          emitValue('');
          return;
        }
        const rangeErr = validateRange(iso);
        if (rangeErr) {
          setInternalError(rangeErr);
          onValidationChange?.({ rawValue: text, isoValue: iso, valid: false, error: rangeErr });
          emitValue(iso);
          return;
        }
        setInternalError(null);
        onValidationChange?.({ rawValue: text, isoValue: iso, valid: true, error: null });
        emitValue(iso);
        return;
      }

      const incompleteMsg = 'Enter complete date (dd/mm/yyyy)';
      if (showPartialErrorNow) {
        emitValue('');
        setInternalError(incompleteMsg);
        onValidationChange?.({ rawValue: text, isoValue: '', valid: false, error: incompleteMsg });
      } else {
        setInternalError(null);
        onValidationChange?.({ rawValue: text, isoValue: '', valid: false, error: null });
        partialTimerRef.current = setTimeout(() => {
          setInternalError(incompleteMsg);
          onValidationChange?.({ rawValue: text, isoValue: '', valid: false, error: incompleteMsg });
        }, 800);
      }
    };

    const handleTextChange = (e: React.ChangeEvent<HTMLInputElement>) => {
      const raw = e.target.value.trim();
      const isoPaste = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      const masked = isoPaste ? `${isoPaste[3]}/${isoPaste[2]}/${isoPaste[1]}` : maskDdMmYyyy(raw);
      setDisplay(masked);
      evaluateCompleteOrPartial(masked, false);
    };

    const handleBlur = (e: React.FocusEvent<HTMLInputElement>) => {
      evaluateCompleteOrPartial(display, true);
      onBlur?.(e);
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter' && display.trim() !== '') {
        evaluateCompleteOrPartial(display, true);
      }
      props.onKeyDown?.(e);
    };

    const openPicker = () => {
      if (disabled) return;
      const el = pickerRef.current as (HTMLInputElement & { showPicker?: () => void }) | null;
      if (!el) return;
      try {
        if (typeof el.showPicker === 'function') {
          el.showPicker();
        } else {
          el.click();
        }
      } catch {
        el.click();
      }
    };

    const effectiveError = error || internalError || undefined;

    return (
      <div className="w-full space-y-1">
        {label && (
          <label htmlFor={id} className="block text-xs font-semibold text-text">
            {label}
            {required && (
              <span className="text-critical ml-1" aria-hidden="true">
                *
              </span>
            )}
          </label>
        )}
        <div className="relative flex items-center">
          <input
            ref={(node) => {
              visibleInputRef.current = node;
              if (typeof ref === 'function') ref(node);
              else if (ref) (ref as React.MutableRefObject<HTMLInputElement | null>).current = node;
            }}
            id={id}
            name={name}
            type="text"
            inputMode="numeric"
            maxLength={10}
            required={required}
            disabled={disabled}
            placeholder={placeholder}
            value={display}
            onChange={handleTextChange}
            onBlur={handleBlur}
            onKeyDown={handleKeyDown}
            aria-invalid={Boolean(effectiveError)}
            aria-describedby={
              effectiveError ? errorId : helperText ? helperId : undefined
            }
            className={cn(
              'w-full text-sm rounded-md border bg-surface px-3 py-2 pr-9 text-text placeholder:text-subtle transition-colors font-mono',
              'focus:outline-none focus:ring-2 focus:ring-ring focus:border-brand',
              'disabled:bg-surface-subtle disabled:text-muted disabled:cursor-not-allowed',
              effectiveError
                ? 'border-critical focus:ring-critical focus:border-critical'
                : 'border-border',
              className
            )}
            {...props}
          />
          <button
            type="button"
            tabIndex={-1}
            disabled={disabled}
            onClick={openPicker}
            aria-label="Open calendar"
            className="absolute right-2.5 p-1 text-muted hover:text-text disabled:opacity-40 cursor-pointer"
          >
            <Calendar className="w-4 h-4" aria-hidden="true" />
          </button>
          <input
            ref={pickerRef}
            type="date"
            lang="en-IN"
            tabIndex={-1}
            aria-hidden="true"
            disabled={disabled}
            value={normalizedIso}
            min={minIso}
            max={maxIso}
            onChange={(e) => {
              const iso = e.target.value;
              const rangeErr = iso ? validateRange(iso) : null;
              const formatted = isoToDdMmYyyy(iso);
              setDisplay(formatted);
              setInternalError(rangeErr);
              onValidationChange?.({
                rawValue: formatted,
                isoValue: rangeErr ? '' : iso,
                valid: !rangeErr,
                error: rangeErr,
              });
              emitValue(rangeErr ? '' : iso);
            }}
            className="sr-only pointer-events-none"
          />
        </div>
        {effectiveError ? (
          <p id={errorId} role="alert" className="text-xs text-critical-text font-medium">
            {effectiveError}
          </p>
        ) : helperText ? (
          <p id={helperId} className="text-xs text-muted">
            {helperText}
          </p>
        ) : null}
      </div>
    );
  }
);

DateInput.displayName = 'DateInput';
