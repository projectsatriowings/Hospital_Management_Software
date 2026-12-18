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
}

/** Convert YYYY-MM-DD (or ISO prefix) to dd/MM/yyyy for display. */
export function isoToDdMmYyyy(value?: string | null): string {
  if (!value) return '';
  const match = String(value).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return '';
  return `${match[3]}/${match[2]}/${match[1]}`;
}

/** Parse and strictly validate a dd/MM/yyyy string, returning YYYY-MM-DD or null. */
export function parseDdMmYyyyToIso(display: string): string | null {
  const match = display.trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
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

function maskDdMmYyyy(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 8);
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

    const normalizedIso = (() => {
      if (!value) return '';
      const m = String(value).trim().match(/^(\d{4}-\d{2}-\d{2})/);
      return m ? m[1] : '';
    })();

    const [display, setDisplay] = useState<string>(() => isoToDdMmYyyy(normalizedIso));
    const [internalError, setInternalError] = useState<string | null>(null);
    const lastEmittedIsoRef = useRef<string>(normalizedIso);

    useEffect(() => {
      if (normalizedIso === lastEmittedIsoRef.current) {
        return;
      }
      lastEmittedIsoRef.current = normalizedIso;
      setDisplay(isoToDdMmYyyy(normalizedIso));
      if (normalizedIso) {
        setInternalError(null);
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

    const handleTextChange = (e: React.ChangeEvent<HTMLInputElement>) => {
      const raw = e.target.value.trim();
      // Allow direct paste/typing of YYYY-MM-DD (e.g. 1990-12-16)
      const isoPaste = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      const masked = isoPaste ? `${isoPaste[3]}/${isoPaste[2]}/${isoPaste[1]}` : maskDdMmYyyy(raw);
      setDisplay(masked);

      if (masked === '') {
        setInternalError(null);
        emitValue('');
        return;
      }

      if (masked.length === 10) {
        const iso = parseDdMmYyyyToIso(masked);
        if (!iso) {
          setInternalError('Enter a valid date (dd/mm/yyyy)');
          emitValue('');
          return;
        }
        const rangeErr = validateRange(iso);
        if (rangeErr) {
          setInternalError(rangeErr);
          emitValue('');
          return;
        }
        setInternalError(null);
        emitValue(iso);
      } else {
        setInternalError(null);
        // Clear any stale parent date while user is mid-edit so old default isn't silently submitted
        if (lastEmittedIsoRef.current !== '') {
          emitValue('');
        }
      }
    };

    const handleBlur = (e: React.FocusEvent<HTMLInputElement>) => {
      if (display.trim() !== '') {
        const iso = parseDdMmYyyyToIso(display);
        if (!iso) {
          setInternalError('Enter a valid date (dd/mm/yyyy)');
          emitValue('');
        } else {
          const rangeErr = validateRange(iso);
          setInternalError(rangeErr);
          emitValue(rangeErr ? '' : iso);
        }
      } else {
        setInternalError(null);
      }
      onBlur?.(e);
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
              setDisplay(isoToDdMmYyyy(iso));
              setInternalError(iso ? validateRange(iso) : null);
              emitSyntheticChange(onChange, iso, name, visibleInputRef.current);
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
