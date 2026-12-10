'use client';

import { useEffect, useState } from 'react';
import { settingsApi } from '@/lib/api';

/** Hospital identity shared by every screen and printout (see API /settings/hospital-profile). */
export interface HospitalProfile {
  id: string | null;
  name: string;
  legalName: string | null;
  address: string;
  phone: string | null;
  email: string | null;
  website: string | null;
  tagline: string | null;
  brandColor: string | null;
  gstin: string | null;
  registrationNumber: string | null;
  timezone: string | null;
  currency: string | null;
}

const CHANGED_EVENT = 'hms:hospital-profile-changed';
let cached: HospitalProfile | null = null;
let inflight: Promise<HospitalProfile | null> | null = null;

export async function loadHospitalProfile(force = false): Promise<HospitalProfile | null> {
  if (cached && !force) return cached;
  if (inflight && !force) return inflight;
  inflight = settingsApi
    .getHospitalProfile()
    .then((res: any) => {
      cached = (res?.data as HospitalProfile) || null;
      return cached;
    })
    .catch(() => cached)
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** Call after the hospital's details or branding are saved so every open screen refreshes. */
export function notifyHospitalProfileChanged() {
  cached = null;
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CHANGED_EVENT));
}

/** Clear on logout / tenant switch. */
export function clearHospitalProfile() {
  cached = null;
}
if (typeof window !== 'undefined') {
  window.addEventListener('hms:session-cleared', clearHospitalProfile);
}

export function useHospitalProfile(): HospitalProfile | null {
  const [profile, setProfile] = useState<HospitalProfile | null>(cached);
  useEffect(() => {
    let alive = true;
    const refresh = (force: boolean) =>
      loadHospitalProfile(force).then((p) => {
        if (alive) setProfile(p);
      });
    refresh(false);
    const onChange = () => refresh(true);
    window.addEventListener(CHANGED_EVENT, onChange);
    return () => {
      alive = false;
      window.removeEventListener(CHANGED_EVENT, onChange);
    };
  }, []);
  return profile;
}
