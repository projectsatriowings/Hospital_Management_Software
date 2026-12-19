'use client';

import { useEffect, useState } from 'react';
import { authApi } from './api';

type Me = { roles: string[]; permissions: string[] };

let cachedMePromise: Promise<Me | null> | null = null;
let cachedMeValue: { data: Me; fetchedAt: number } | null = null;
const ME_CACHE_TTL_MS = 30_000;

export function clearCachedMe() {
  cachedMePromise = null;
  cachedMeValue = null;
}

if (typeof window !== 'undefined') {
  window.addEventListener('hms:session-cleared', clearCachedMe);
}

export async function fetchSharedMe(): Promise<Me | null> {
  if (cachedMeValue && Date.now() - cachedMeValue.fetchedAt < ME_CACHE_TTL_MS) {
    return cachedMeValue.data;
  }
  if (!cachedMePromise) {
    cachedMePromise = authApi
      .getMe()
      .then((res: any) => {
        const d = res?.data;
        if (!d) return null;
        const me: Me = {
          roles: Array.isArray(d.roles) ? d.roles : [],
          permissions: Array.isArray(d.permissions) ? d.permissions : [],
        };
        cachedMeValue = { data: me, fetchedAt: Date.now() };
        return me;
      })
      .catch(() => null)
      .finally(() => {
        cachedMePromise = null;
      });
  }
  return cachedMePromise;
}

function readCachedUser(): Me {
  try {
    const raw = typeof window !== 'undefined' ? localStorage.getItem('hms_user') : null;
    const u = raw ? JSON.parse(raw) : null;
    return { roles: u?.roles || [], permissions: u?.permissions || [] };
  } catch {
    return { roles: [], permissions: [] };
  }
}

/** True when the user holds the permission (or `*`, or `prefix.*`). Matches the API's check. */
export function hasPermission(me: Me, key: string): boolean {
  if (me.permissions.includes('*') || me.permissions.includes('superadmin')) return true;
  if (me.roles.includes('Super Admin') || me.roles.includes('System Administrator')) return true;
  if (me.permissions.includes(key)) return true;
  const parts = key.split('.');
  for (let i = parts.length - 1; i > 0; i--) {
    if (me.permissions.includes(`${parts.slice(0, i).join('.')}.*`)) return true;
  }
  return false;
}

/**
 * Returns a `can(key)` function for hiding buttons the user is not allowed to use.
 * Starts from the cached login and refreshes from the server once (shared across widgets).
 */
export function usePermissions() {
  const [me, setMe] = useState<Me>(() => ({ roles: [], permissions: [] }));
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setMe(readCachedUser());
    fetchSharedMe()
      .then((fresh) => {
        if (!cancelled && fresh) setMe(fresh);
      })
      .finally(() => {
        if (!cancelled) setReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return { can: (key: string) => hasPermission(me, key), roles: me.roles, permissions: me.permissions, ready };
}
