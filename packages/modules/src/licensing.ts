import crypto from 'crypto';

export interface LicenseLimits {
  maxUsers?: number;
  maxBeds?: number;
  maxHospitals?: number;
  maxBranches?: number;
  users?: number;
  beds?: number;
  hospitals?: number;
  branches?: number;
}

export interface LicensePayload {
  clientId: string;
  clientName: string;
  tier?: string;
  modules: string[];
  limits: LicenseLimits;
  issuedAt: string; // ISO 8601
  expiresAt: string; // ISO 8601
  gracePeriodDays?: number; // default 14 days
}

export interface SignedLicense {
  payload: LicensePayload;
  signature: string; // base64
  publicKey: string; // SPKI PEM format or base64 DER
  /**
   * Signature format. 2 = deep canonical JSON (every nested key signed).
   * Missing/1 = legacy format, which only covered top-level keys and left
   * nested objects such as `limits` unsigned. Legacy licenses must be re-issued.
   */
  sigVersion?: number;
}

export const CURRENT_LICENSE_SIG_VERSION = 2;

/**
 * Deterministic JSON: object keys sorted recursively at every depth, so every
 * nested field (e.g. limits.maxUsers) is part of the signed bytes.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => (v === undefined ? 'null' : canonicalJson(v))).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const entries = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`);
  return `{${entries.join(',')}}`;
}

/** Legacy (v1) bytes: replacer array drops nested keys. Kept only to detect old licenses. */
function legacyCanonicalBytes(payload: LicensePayload): Buffer {
  return Buffer.from(JSON.stringify(payload, Object.keys(payload).sort()));
}

/**
 * The platform's trusted license public key. When set, the public key embedded in a
 * license is ignored, so a license signed with any other key is rejected.
 */
export function getTrustedLicensePublicKey(): string | undefined {
  const key = process.env.PLATFORM_LICENSE_PUBLIC_KEY?.replace(/\\n/g, '\n').trim();
  return key ? key : undefined;
}

export interface LicenseVerificationResult {
  isValid: boolean;
  isExpired: boolean;
  inGracePeriod: boolean;
  isReadOnly: boolean;
  readOnly: boolean; // alias for isReadOnly
  daysRemaining: number;
  graceDaysRemaining?: number;
  error?: string;
  reason?: string; // alias for error
  payload?: LicensePayload;
  /** True when the license uses the legacy signature format and must be re-issued. */
  legacySignature?: boolean;
}

/**
 * Generates an Ed25519 public/private keypair in PKCS8 / SPKI PEM format.
 */
export function generateEd25519KeyPair(): { publicKey: string; privateKey: string } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return { publicKey, privateKey };
}

/**
 * Creates and signs a license using the Ed25519 private key.
 */
export function issueLicense(
  payload: LicensePayload,
  privateKeyPem: string,
  publicKeyPem?: string
): SignedLicense {
  const canonicalData = Buffer.from(canonicalJson(payload));
  const signature = crypto.sign(null, canonicalData, privateKeyPem).toString('base64');

  return {
    payload,
    signature,
    publicKey: publicKeyPem || '',
    sigVersion: CURRENT_LICENSE_SIG_VERSION,
  };
}

/**
 * Verifies an Ed25519-signed license.
 * Enforces startup validation, expiration, and clinical safety grace periods.
 */
export function verifyLicense(
  signedLicense: SignedLicense,
  trustedPublicKeyPem?: string
): LicenseVerificationResult {
  const result = verifyLicenseCore(signedLicense, trustedPublicKeyPem);
  if ((signedLicense?.sigVersion ?? 1) < CURRENT_LICENSE_SIG_VERSION) {
    result.legacySignature = true;
  }
  return result;
}

function verifyLicenseCore(
  signedLicense: SignedLicense,
  trustedPublicKeyPem?: string
): LicenseVerificationResult {
  try {
    // Prefer the platform's trusted key. The key embedded in the license is only a
    // fallback for installs that have not configured PLATFORM_LICENSE_PUBLIC_KEY yet.
    const keyToUse = trustedPublicKeyPem || getTrustedLicensePublicKey() || signedLicense.publicKey;
    if (!keyToUse) {
      return {
        isValid: false,
        isExpired: false,
        inGracePeriod: false,
        isReadOnly: true,
        readOnly: true,
        daysRemaining: 0,
        error: 'MISSING_PUBLIC_KEY',
        reason: 'MISSING_PUBLIC_KEY',
      };
    }

    const signatureBuffer = Buffer.from(signedLicense.signature, 'base64');
    const isLegacy = (signedLicense.sigVersion ?? 1) < CURRENT_LICENSE_SIG_VERSION;
    // Legacy licenses are still honoured (so existing hospitals are not locked out),
    // but they are flagged `legacySignature` and must be re-issued: their nested
    // limits were never covered by the signature.
    const canonicalData = isLegacy
      ? legacyCanonicalBytes(signedLicense.payload)
      : Buffer.from(canonicalJson(signedLicense.payload));

    const isSignatureValid = crypto.verify(null, canonicalData, keyToUse, signatureBuffer);
    if (!isSignatureValid) {
      return {
        isValid: false,
        isExpired: false,
        inGracePeriod: false,
        isReadOnly: true,
        readOnly: true,
        daysRemaining: 0,
        error: 'INVALID_SIGNATURE',
        reason: 'INVALID_SIGNATURE',
        payload: signedLicense.payload,
      };
    }

    const now = new Date().getTime();
    const expiresAt = new Date(signedLicense.payload.expiresAt).getTime();
    const gracePeriodDays = signedLicense.payload.gracePeriodDays ?? 14;
    const gracePeriodMs = gracePeriodDays * 24 * 60 * 60 * 1000;
    const finalCutoff = expiresAt + gracePeriodMs;

    const diffDays = Math.ceil((expiresAt - now) / (1000 * 60 * 60 * 24));

    if (now <= expiresAt) {
      // Fully valid
      return {
        isValid: true,
        isExpired: false,
        inGracePeriod: false,
        isReadOnly: false,
        readOnly: false,
        daysRemaining: diffDays,
        payload: signedLicense.payload,
      };
    }

    if (now <= finalCutoff) {
      // In clinical grace period: warn heavily but keep fully active for patient care
      const graceDaysRemaining = Math.max(0, Math.ceil((finalCutoff - now) / (1000 * 60 * 60 * 24)));
      return {
        isValid: false,
        isExpired: true,
        inGracePeriod: true,
        isReadOnly: false,
        readOnly: false,
        daysRemaining: 0,
        graceDaysRemaining,
        error: 'LICENSE_EXPIRED_GRACE_PERIOD',
        reason: 'LICENSE_EXPIRED_GRACE_PERIOD',
        payload: signedLicense.payload,
      };
    }

    // Past grace period: enters READ-ONLY mode.
    // Clinical safety principle: NEVER block read access to existing patient records.
    return {
      isValid: false,
      isExpired: true,
      inGracePeriod: false,
      isReadOnly: true,
      readOnly: true,
      daysRemaining: 0,
      error: 'LICENSE_EXPIRED_READ_ONLY',
      reason: 'LICENSE_EXPIRED_READ_ONLY',
      payload: signedLicense.payload,
    };
  } catch (err: any) {
    return {
      isValid: false,
      isExpired: false,
      inGracePeriod: false,
      isReadOnly: true,
      readOnly: true,
      daysRemaining: 0,
      error: `VERIFICATION_FAILED: ${err?.message || 'Unknown error'}`,
      reason: `VERIFICATION_FAILED: ${err?.message || 'Unknown error'}`,
    };
  }
}

/**
 * LicensingService class wrapping the standalone functions as static methods.
 * Tests and application code can use either the standalone functions or LicensingService.
 */
export class LicensingService {
  static generateKeyPair = generateEd25519KeyPair;
  static issueLicense = issueLicense;
  static verifyLicense = verifyLicense;
}
