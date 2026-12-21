'use client';

import React, { useEffect, useState } from 'react';
import { Dialog } from '@enterprise-hms/ui';

function isVisibleFocusable(el: HTMLElement): boolean {
  if ((el as HTMLInputElement).disabled) return false;
  if ((el as HTMLInputElement).readOnly) return false;
  if (el.getAttribute('aria-hidden') === 'true') return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden') return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function getFormFields(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]), select, textarea'
    )
  ).filter(isVisibleFocusable);
}

export function KeyboardShortcutsModal({
  isOpen,
  onClose,
}: {
  isOpen: boolean;
  onClose: () => void;
}) {
  return (
    <Dialog isOpen={isOpen} onClose={onClose} title="Keyboard Shortcuts" maxWidth="md" zIndex={100}>
      <div className="space-y-2 text-xs">
        {[
          ['Enter / Shift + Enter', 'Next / Previous field (submits on last field)'],
          ['Ctrl + Enter / Ctrl + S', 'Save, Submit, or Advance wizard step'],
          ['Alt + ← / Alt + →', 'Previous / Next step in onboarding wizard'],
          ['Alt + N', 'Open Add / Create / New / Register form'],
          ['/', 'Focus search bar on current page'],
          ['Ctrl + K', 'Open Command Palette (dashboard)'],
          ['Esc', 'Close active modal, menu, or drawer'],
          ['? or Ctrl + /', 'Show / hide this shortcuts guide'],
        ].map(([keys, desc]) => (
          <div key={keys} className="flex items-center justify-between gap-3 py-1.5 border-b border-border/40 last:border-0">
            <span className="text-text-muted">{desc}</span>
            <kbd className="shrink-0 px-2 py-0.5 rounded border border-border bg-surface-subtle font-mono text-[11px] text-text">
              {keys}
            </kbd>
          </div>
        ))}
      </div>
    </Dialog>
  );
}

export function useGlobalKeyboardNavigation() {
  const [isShortcutsOpen, setIsShortcutsOpen] = useState(false);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase() || '';
      const inputType = (target as HTMLInputElement | null)?.type?.toLowerCase() || '';
      const isTypingTarget =
        tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(target?.isContentEditable);

      // Ctrl+Enter / Cmd+Enter or Ctrl+S / Cmd+S -> Submit active form or wizard/dialog primary action
      if ((e.ctrlKey || e.metaKey) && (e.key === 'Enter' || e.key.toLowerCase() === 's')) {
        const activeForm =
          target?.closest('form') || document.querySelector<HTMLFormElement>('form:not([data-no-shortcut])');
        const activeWizard = target?.closest('[data-enter-next="true"]') as HTMLElement | null;
        if (activeForm) {
          e.preventDefault();
          activeForm.requestSubmit();
          return;
        }
        if (activeWizard) {
          const primaryBtn = activeWizard.querySelector<HTMLButtonElement>(
            'button[data-primary-action="true"]:not([disabled]), button[type="submit"]:not([disabled])'
          );
          if (primaryBtn) {
            e.preventDefault();
            primaryBtn.click();
            return;
          }
        }
      }

      // Enter / Shift+Enter inside multi-field form or [data-enter-next="true"] -> move focus between fields
      if (
        e.key === 'Enter' &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !e.defaultPrevented &&
        (tag === 'input' || tag === 'select') &&
        inputType !== 'search' &&
        inputType !== 'submit' &&
        inputType !== 'button' &&
        inputType !== 'checkbox' &&
        inputType !== 'radio' &&
        target
      ) {
        const container =
          (target.closest('[data-enter-next="true"]') as HTMLElement | null) ||
          (target.closest('form') as HTMLElement | null);
        if (container && container.getAttribute('data-no-enter-next') !== 'true') {
          const fields = getFormFields(container);
          if (fields.length >= 2) {
            const idx = fields.indexOf(target);
            if (e.shiftKey) {
              if (idx > 0) {
                e.preventDefault();
                const prev = fields[idx - 1];
                prev.focus();
                if (prev instanceof HTMLInputElement && typeof prev.select === 'function' && prev.type !== 'date') {
                  prev.select();
                }
                return;
              }
            } else if (idx >= 0 && idx < fields.length - 1) {
              e.preventDefault();
              const next = fields[idx + 1];
              next.focus();
              if (next instanceof HTMLInputElement && typeof next.select === 'function' && next.type !== 'date') {
                next.select();
              }
              return;
            } else if (idx === fields.length - 1) {
              const primaryBtn = container.querySelector<HTMLButtonElement>(
                'button[data-primary-action="true"]:not([disabled]), button[type="submit"]:not([disabled])'
              );
              if (primaryBtn) {
                e.preventDefault();
                primaryBtn.click();
                return;
              }
            }
          }
        }
      }

      // '/' -> Focus page search input when not already typing
      if (e.key === '/' && !isTypingTarget && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const searchEl = Array.from(
          document.querySelectorAll<HTMLInputElement>('main input[type="search"], main input[placeholder*="Search" i]')
        ).find(isVisibleFocusable);
        if (searchEl) {
          e.preventDefault();
          searchEl.focus();
          searchEl.select();
          return;
        }
      }

      // '?' (outside inputs) or Ctrl+/ (anywhere) -> Toggle Keyboard Shortcuts Help
      if (
        (e.key === '?' && !isTypingTarget && !e.ctrlKey && !e.metaKey && !e.altKey) ||
        ((e.ctrlKey || e.metaKey) && e.key === '/')
      ) {
        e.preventDefault();
        setIsShortcutsOpen((prev) => !prev);
        return;
      }

      // Alt+N -> Click primary "+ Add / New / Create / Register" button on the page
      if (e.altKey && e.key.toLowerCase() === 'n' && !e.ctrlKey && !e.metaKey) {
        const modalOpen = document.querySelector('[role="dialog"], .fixed.inset-0.z-50');
        if (!modalOpen) {
          const candidates = Array.from(document.querySelectorAll<HTMLElement>('main button, main a')).filter(
            isVisibleFocusable
          );
          const createBtn = candidates.find((el) =>
            /^\s*(\+\s*)?(add|create|new|register)\b/i.test(el.textContent || '')
          );
          if (createBtn) {
            e.preventDefault();
            createBtn.click();
            return;
          }
        }
      }

      // Escape -> close shortcuts modal or blur search
      if (e.key === 'Escape') {
        if (isShortcutsOpen) {
          setIsShortcutsOpen(false);
          return;
        }
        if (tag === 'input' && inputType === 'search') {
          target?.blur();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isShortcutsOpen]);

  return { isShortcutsOpen, setIsShortcutsOpen };
}
