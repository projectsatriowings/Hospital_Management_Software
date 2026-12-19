'use client';

import { useState, useEffect, useCallback } from 'react';
import { fetchSharedMe, hasPermission } from './permissions';

export function useUserPermissions() {
  const [permissions, setPermissions] = useState<string[]>([]);
  const [roles, setRoles] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const apply = (r: string[], p: string[]) => {
      if (cancelled) return;
      setRoles(r);
      setPermissions(p);
      setLoaded(true);
    };

    try {
      const cached = JSON.parse(localStorage.getItem('hms_user') || '{}');
      if (Array.isArray(cached.roles) || Array.isArray(cached.permissions)) {
        setRoles(Array.isArray(cached.roles) ? cached.roles : []);
        setPermissions(Array.isArray(cached.permissions) ? cached.permissions : []);
      }
    } catch {}

    fetchSharedMe().then((me) => {
      if (me) {
        apply(me.roles, me.permissions);
      } else {
        try {
          const cached = JSON.parse(localStorage.getItem('hms_user') || '{}');
          apply(
            Array.isArray(cached.roles) ? cached.roles : [],
            Array.isArray(cached.permissions) ? cached.permissions : []
          );
        } catch {
          apply([], []);
        }
      }
    });

    return () => {
      cancelled = true;
    };
  }, []);

  // Strictly match backend permission rules: Hospital Admin is administrative only and
  // does NOT get clinical write wildcard permissions.
  const can = useCallback(
    (permission: string) => {
      if (!loaded) return false;
      return hasPermission({ roles, permissions }, permission);
    },
    [loaded, permissions, roles]
  );

  return { can, roles, permissions, loaded };
}
