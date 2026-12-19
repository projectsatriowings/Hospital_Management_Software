/**
 * The single source of a hospital's identity for screens and printouts: the hospital record
 * (set at onboarding, edited in Hospital Master), with the optional "Display name" override
 * from Hospital Settings. Every printout and screen should read it from here.
 */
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

const profileCache = new Map<string, { value: HospitalProfile; expiresAt: number }>();
const PROFILE_TTL_MS = 30_000;

export function invalidateHospitalProfileCache(tenantId?: string) {
  if (!tenantId) {
    profileCache.clear();
    return;
  }
  for (const key of profileCache.keys()) {
    if (key.startsWith(`${tenantId}:`)) profileCache.delete(key);
  }
}

export async function getHospitalProfile(req: any): Promise<HospitalProfile> {
  const cacheKey = `${req.tenantId || ''}:${req.hospitalId || 'default'}`;
  if (process.env.NODE_ENV !== 'test') {
    const cached = profileCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
  }

  const db = req.prismaTenant;
  const hospital = req.hospitalId
    ? await db.hospital.findFirst({ where: { id: req.hospitalId } })
    : await db.hospital.findFirst({ where: { tenantId: req.tenantId }, orderBy: { createdAt: 'asc' } });

  // Branding entered in Hospital Settings (display name, address, phone...) overrides the record.
  const rows: Array<{ key: string; value: string }> = hospital
    ? await db.hospitalSetting
        .findMany({ where: { hospitalId: hospital.id, key: { startsWith: 'hospital.' } }, select: { key: true, value: true } })
        .catch(() => [])
    : [];
  const brand = (k: string) => (rows.find((r) => r.key === `hospital.${k}`)?.value || '').trim() || null;

  const recordAddress = hospital
    ? [hospital.address, hospital.city, hospital.state, hospital.postalCode].filter(Boolean).join(', ')
    : '';

  const profile: HospitalProfile = {
    id: hospital?.id ?? null,
    name: brand('displayName') || hospital?.name || 'Hospital',
    legalName: hospital?.legalName || hospital?.legalEntityName || null,
    address: brand('address') || recordAddress,
    phone: brand('phone') || hospital?.phone || null,
    email: brand('email') || hospital?.email || null,
    tagline: brand('tagline'),
    brandColor: brand('brandColor'),
    website: hospital?.website || null,
    gstin: hospital?.gstin || null,
    registrationNumber: hospital?.registrationNumber || null,
    timezone: hospital?.timezone || null,
    currency: hospital?.currency || null,
  };

  if (process.env.NODE_ENV !== 'test') {
    profileCache.set(cacheKey, { value: profile, expiresAt: Date.now() + PROFILE_TTL_MS });
  }
  return profile;
}
