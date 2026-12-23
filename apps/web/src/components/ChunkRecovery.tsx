'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';

const RELOAD_GUARD_KEY = 'hms_chunk_reload_at';
const RELOAD_TARGET_KEY = 'hms_chunk_reload_target';
const RELOAD_COOLDOWN_MS = 20_000;
const VERSION_POLL_INTERVAL_MS = 60_000;

export function isChunkLoadError(err: unknown): boolean {
  if (!err) return false;
  const name = typeof err === 'object' && err !== null && 'name' in err ? String((err as any).name) : '';
  const msg =
    typeof err === 'string'
      ? err
      : typeof err === 'object' && err !== null && 'message' in err
        ? String((err as any).message)
        : '';
  const combined = `${name} ${msg}`.toLowerCase();
  return (
    combined.includes('chunkloaderror') ||
    combined.includes('loading chunk') ||
    combined.includes('failed to load chunk') ||
    combined.includes('loading css chunk') ||
    combined.includes('failed to fetch dynamically imported module') ||
    combined.includes('error loading dynamically imported module') ||
    combined.includes('importing a module script failed') ||
    combined.includes('failed to fetch rsc payload') ||
    combined.includes("unexpected token '<'") ||
    combined.includes('an unexpected response was received from the server')
  );
}

function isNextStaticAssetError(event: Event): boolean {
  const target = event.target;
  if (!target || typeof target !== 'object') return false;
  const tagName = 'tagName' in target ? String((target as HTMLElement).tagName || '').toUpperCase() : '';
  if (tagName === 'SCRIPT') {
    const src = (target as HTMLScriptElement).src || '';
    return src.includes('/_next/static/');
  }
  if (tagName === 'LINK') {
    const href = (target as HTMLLinkElement).href || '';
    return href.includes('/_next/static/');
  }
  return false;
}

export function triggerChunkHardReload(targetCommit?: string, force = false): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const now = Date.now();
    const lastReload = Number(sessionStorage.getItem(RELOAD_GUARD_KEY) || 0);
    const lastTarget = sessionStorage.getItem(RELOAD_TARGET_KEY) || '';
    const isNewTarget = Boolean(targetCommit && targetCommit !== lastTarget);
    if (!force && !isNewTarget && lastReload && now - lastReload < RELOAD_COOLDOWN_MS) {
      return false;
    }
    sessionStorage.setItem(RELOAD_GUARD_KEY, String(now));
    if (targetCommit) {
      sessionStorage.setItem(RELOAD_TARGET_KEY, targetCommit);
    }
    const url = new URL(window.location.href);
    url.searchParams.set('_hms_v', targetCommit || String(now));
    window.location.replace(url.toString());
    return true;
  } catch {
    window.location.reload();
    return true;
  }
}

export function ChunkRecovery() {
  const pathname = usePathname();

  useEffect(() => {
    const clientCommit = (process.env.NEXT_PUBLIC_BUILD_COMMIT || '').trim();

    // Strip cache-bust query param cleanly after a recovery reload
    try {
      const current = new URL(window.location.href);
      if (current.searchParams.has('_hms_v')) {
        current.searchParams.delete('_hms_v');
        const cleaned = `${current.pathname}${current.search}${current.hash}`;
        window.history.replaceState(window.history.state, '', cleaned || '/');
      }
    } catch {
      // ignore
    }

    const onError = (event: Event) => {
      if (isNextStaticAssetError(event)) {
        triggerChunkHardReload();
        return;
      }
      const errEvent = event as ErrorEvent;
      if (isChunkLoadError(errEvent.error || errEvent.message)) {
        triggerChunkHardReload();
      }
    };

    const onRejection = (event: PromiseRejectionEvent) => {
      if (isChunkLoadError(event.reason)) {
        triggerChunkHardReload();
      }
    };

    // Never auto-reload on version mismatch in development, and never repeat-reload for the same targetCommit
    const isDev = process.env.NODE_ENV !== 'production';
    let checking = false;
    const checkServerBuild = async () => {
      if (isDev || checking || !clientCommit || clientCommit === 'dev' || clientCommit === 'unknown') return;
      checking = true;
      try {
        const res = await fetch('/api/v1/version', { cache: 'no-store' });
        if (!res.ok) return;
        const data = await res.json().catch(() => null);
        const serverCommit = String(data?.commit || '').trim();
        const isDev = process.env.NODE_ENV !== 'production';
        const alreadyReloadedForTarget = sessionStorage.getItem(RELOAD_TARGET_KEY) === serverCommit;
        const activeTag = document.activeElement?.tagName?.toUpperCase();
        const isTyping = activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT';
        const isInVideoCall = Boolean(document.querySelector('[data-call-state]'));
        if (
          !isDev &&
          serverCommit &&
          serverCommit !== 'unknown' &&
          serverCommit !== 'dev' &&
          serverCommit !== clientCommit &&
          !alreadyReloadedForTarget &&
          !isTyping &&
          !isInVideoCall
        ) {
          triggerChunkHardReload(serverCommit);
        }
      } catch {
        // ignore transient offline checks
      } finally {
        checking = false;
      }
    };

    const onFocus = () => {
      if (document.visibilityState === 'visible') {
        void checkServerBuild();
      }
    };

    window.addEventListener('error', onError, true);
    window.addEventListener('unhandledrejection', onRejection);
    document.addEventListener('visibilitychange', onFocus);
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void checkServerBuild();
      }
    }, VERSION_POLL_INTERVAL_MS);

    void checkServerBuild();

    return () => {
      window.removeEventListener('error', onError, true);
      window.removeEventListener('unhandledrejection', onRejection);
      document.removeEventListener('visibilitychange', onFocus);
      window.clearInterval(intervalId);
    };
  }, []);

  return null;
}
