'use client';

import { useState, useEffect, useCallback } from 'react';
import { authApi } from './api';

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

    authApi
      .getMe()
      .then((res: any) => {
        const d = res?.data || {};
        apply(
          Array.isArray(d.roles) ? d.roles : [],
          Array.isArray(d.permissions) ? d.permissions : []
        );
      })
      .catch(() => {
        try {
          const cached = JSON.parse(localStorage.getItem('hms_user') || '{}');
          apply(
            Array.isArray(cached.roles) ? cached.roles : [],
            Array.isArray(cached.permissions) ? cached.permissions : []
          );
        } catch {
          apply([], []);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const can = useCallback(
    (permission: string) => {
      if (!loaded) return false;
      if (
        permissions.includes('*') ||
        permissions.includes('superadmin') ||
        roles.includes('Super Admin') ||
        roles.includes('System Administrator') ||
        roles.includes('Hospital Admin')
      ) {
        return true;
      }
      if (permissions.includes(permission)) return true;
      return permissions.some(
        (p) => p.endsWith('.*') && permission.startsWith(p.slice(0, -1))
      );
    },
    [loaded, permissions, roles]
  );

  return { can, roles, permissions, loaded };
}
