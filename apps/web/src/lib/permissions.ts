'use client';

import { useEffect, useState } from 'react';
import { authApi } from '@/lib/api';

type Me = { roles: string[]; permissions: string[] };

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
  if (me.permissions.includes('*')) return true;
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
 * Starts from the cached login and refreshes from the server once.
 */
export function usePermissions() {
  const [me, setMe] = useState<Me>(() => ({ roles: [], permissions: [] }));
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setMe(readCachedUser());
    authApi
      .getMe()
      .then((res: any) => {
        if (res?.data) setMe({ roles: res.data.roles || [], permissions: res.data.permissions || [] });
      })
      .catch(() => null)
      .finally(() => setReady(true));
  }, []);
  return { can: (key: string) => hasPermission(me, key), roles: me.roles, ready };
}
