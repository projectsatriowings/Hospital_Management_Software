'use client';

import * as React from 'react';
import { ThemeProvider as NextThemesProvider } from 'next-themes';

export function ThemeProvider({
  children,
  ...props
}: React.ComponentProps<typeof NextThemesProvider>) {
  React.useEffect(() => {
    const EXCLUDED_TYPES = new Set([
      'password',
      'email',
      'number',
      'date',
      'time',
      'datetime-local',
      'month',
      'week',
      'color',
      'range',
      'file',
      'checkbox',
      'radio',
      'hidden',
      'url',
    ]);

    const handleInput = (e: Event) => {
      const target = e.target;
      if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
        return;
      }
      if (target.readOnly || target.disabled) return;
      if (target.dataset.preserveCase === 'true') return;

      if (target instanceof HTMLInputElement) {
        const type = (target.type || 'text').toLowerCase();
        if (EXCLUDED_TYPES.has(type)) return;
        const ac = (target.autocomplete || '').toLowerCase();
        const id = (target.id || '').toLowerCase();
        const name = (target.name || '').toLowerCase();
        const placeholder = (target.placeholder || '').toLowerCase();
        if (
          ac === 'current-password' ||
          ac === 'new-password' ||
          id.includes('password') ||
          name.includes('password') ||
          placeholder.includes('password') ||
          placeholder.includes('@')
        ) {
          return;
        }
      }

      const val = target.value;
      const upper = val.toUpperCase();
      if (val === upper) return;

      const start = target.selectionStart;
      const end = target.selectionEnd;
      // Use the native prototype setter so React's _valueTracker still detects the change and fires onChange.
      const proto =
        target instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
      const nativeValueSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (nativeValueSetter) {
        nativeValueSetter.call(target, upper);
      } else {
        target.value = upper;
      }
      if (start !== null && end !== null) {
        try {
          target.setSelectionRange(start, end);
        } catch {
          // Ignore selection errors on unsupported input types
        }
      }
    };

    document.addEventListener('input', handleInput, true);
    return () => document.removeEventListener('input', handleInput, true);
  }, []);

  return (
    <NextThemesProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
      {...props}
    >
      {children}
    </NextThemesProvider>
  );
}
