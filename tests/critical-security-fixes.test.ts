import crypto from 'crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  canonicalJson,
  generateEd25519KeyPair,
  issueLicense,
  verifyLicense,
  LicensePayload,
  SignedLicense,
} from '@enterprise-hms/modules';
import { isDemoLoginEnabled } from '../apps/api/src/routes/auth';

function futurePayload(): LicensePayload {
  return {
    clientId: 'client-1',
    clientName: 'Test Hospital',
    tier: 'STANDARD',
    modules: ['patients', 'opd'],
    limits: { maxUsers: 10, maxBeds: 50 },
    issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 365 * 86_400_000).toISOString(),
  };
}

describe('license signing (C1)', () => {
  const savedKey = process.env.PLATFORM_LICENSE_PUBLIC_KEY;
  afterEach(() => {
    if (savedKey === undefined) delete process.env.PLATFORM_LICENSE_PUBLIC_KEY;
    else process.env.PLATFORM_LICENSE_PUBLIC_KEY = savedKey;
  });

  it('canonicalJson includes nested keys in sorted order', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, { f: 4, e: 5 }] } })).toBe(
      '{"a":{"c":[3,{"e":5,"f":4}],"d":2},"b":1}'
    );
  });

  it('a freshly issued license verifies', () => {
    const keys = generateEd25519KeyPair();
    const signed = issueLicense(futurePayload(), keys.privateKey, keys.publicKey);
    expect(signed.sigVersion).toBe(2);
    const v = verifyLicense(signed, keys.publicKey);
    expect(v.isValid).toBe(true);
    expect(v.legacySignature).toBeFalsy();
  });

  it('rejects a license whose nested limits were edited', () => {
    const keys = generateEd25519KeyPair();
    const signed = issueLicense(futurePayload(), keys.privateKey, keys.publicKey);
    const tampered: SignedLicense = {
      ...signed,
      payload: { ...signed.payload, limits: { maxUsers: 99999, maxBeds: 99999 } },
    };
    const v = verifyLicense(tampered, keys.publicKey);
    expect(v.isValid).toBe(false);
    expect(v.error).toBe('INVALID_SIGNATURE');
  });

  it('rejects a self-signed license when the platform key is configured', () => {
    const platform = generateEd25519KeyPair();
    const attacker = generateEd25519KeyPair();
    process.env.PLATFORM_LICENSE_PUBLIC_KEY = platform.publicKey;
    // The attacker embeds their own public key in the license.
    const forged = issueLicense(futurePayload(), attacker.privateKey, attacker.publicKey);
    const v = verifyLicense(forged);
    expect(v.isValid).toBe(false);
    expect(v.error).toBe('INVALID_SIGNATURE');
  });

  it('accepts a platform-signed license using the configured key', () => {
    const platform = generateEd25519KeyPair();
    process.env.PLATFORM_LICENSE_PUBLIC_KEY = platform.publicKey;
    const signed = issueLicense(futurePayload(), platform.privateKey, '');
    expect(verifyLicense(signed).isValid).toBe(true);
  });

  it('still honours legacy licenses but flags them for re-issue', () => {
    const keys = generateEd25519KeyPair();
    const payload = futurePayload();
    const legacyBytes = Buffer.from(JSON.stringify(payload, Object.keys(payload).sort()));
    const legacy: SignedLicense = {
      payload,
      signature: crypto.sign(null, legacyBytes, keys.privateKey).toString('base64'),
      publicKey: keys.publicKey,
    };
    const v = verifyLicense(legacy, keys.publicKey);
    expect(v.isValid).toBe(true);
    expect(v.legacySignature).toBe(true);
  });
});

describe('demo login gate (C2)', () => {
  const saved = { node: process.env.NODE_ENV, demo: process.env.ENABLE_DEMO_LOGIN };
  afterEach(() => {
    process.env.NODE_ENV = saved.node;
    if (saved.demo === undefined) delete process.env.ENABLE_DEMO_LOGIN;
    else process.env.ENABLE_DEMO_LOGIN = saved.demo;
  });

  it('is off unless explicitly enabled', () => {
    process.env.NODE_ENV = 'development';
    delete process.env.ENABLE_DEMO_LOGIN;
    expect(isDemoLoginEnabled()).toBe(false);
  });

  it('is on only with ENABLE_DEMO_LOGIN=true outside production', () => {
    process.env.NODE_ENV = 'development';
    process.env.ENABLE_DEMO_LOGIN = 'true';
    expect(isDemoLoginEnabled()).toBe(true);
  });

  it('can never be enabled in production', () => {
    process.env.NODE_ENV = 'production';
    process.env.ENABLE_DEMO_LOGIN = 'true';
    expect(isDemoLoginEnabled()).toBe(false);
  });
});
