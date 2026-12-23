import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import QRCode from 'qrcode';
import { prisma } from '@enterprise-hms/database';
import { AppError } from '../utils/errors';
import { decryptIntegrationSecrets, encryptIntegrationSecrets } from '../utils/tenantIntegrations';
import { getJwtSecret } from './authService';

const STEP_SECONDS = 30;
const RECOVERY_CODE_COUNT = 8;
const CHALLENGE_ISSUER = 'enterprise-hms-mfa';
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function toBase32(buf: Buffer): string {
  let bits = '';
  for (const byte of buf) bits += byte.toString(2).padStart(8, '0');
  return (bits.match(/.{1,5}/g) || []).map((b) => BASE32[parseInt(b.padEnd(5, '0'), 2)]).join('');
}

function fromBase32(text: string): Buffer {
  const bits = [...text].map((c) => BASE32.indexOf(c).toString(2).padStart(5, '0')).join('');
  return Buffer.from((bits.match(/.{8}/g) || []).map((b) => parseInt(b, 2)));
}

export function currentStep(): number {
  return Math.floor(Date.now() / 1000 / STEP_SECONDS);
}

/** Six-digit authenticator code for one 30-second step (RFC 6238, SHA-1). */
export function totpCode(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = crypto.createHmac('sha1', fromBase32(secret)).update(counter).digest();
  const offset = mac[mac.length - 1] & 0xf;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

function hashRecoveryCode(code: string): string {
  return crypto.createHash('sha256').update(code).digest('hex');
}

export async function isMfaEnabled(userId: string): Promise<boolean> {
  const row = await prisma.userMfa.findUnique({ where: { userId }, select: { enabledAt: true } });
  return Boolean(row?.enabledAt);
}

export async function getMfaStatus(userId: string) {
  const row = await prisma.userMfa.findUnique({ where: { userId } });
  return {
    enabled: Boolean(row?.enabledAt),
    enabledAt: row?.enabledAt ?? null,
    recoveryCodesLeft: row?.enabledAt ? row.recoveryCodeHashes.length : 0,
  };
}

/** Creates a new key to scan. Login does not ask for a code until enableMfa confirms the app works. */
export async function startMfaSetup(userId: string, email: string) {
  if (await isMfaEnabled(userId)) {
    throw AppError.conflict('Two-step login is already on. Turn it off first to set up a new phone.');
  }
  const secret = toBase32(crypto.randomBytes(20));
  const secretEncrypted = encryptIntegrationSecrets({ secret });
  await prisma.userMfa.upsert({
    where: { userId },
    create: { userId, secretEncrypted },
    update: { secretEncrypted, enabledAt: null, lastUsedStep: 0, recoveryCodeHashes: [] },
  });
  const label = encodeURIComponent(`Atriowings HMS:${email}`);
  const otpauthUrl = `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent('Atriowings HMS')}`;
  return {
    setupKey: (secret.match(/.{1,4}/g) || []).join(' '),
    qrImage: await QRCode.toDataURL(otpauthUrl, { width: 220, margin: 1 }),
  };
}

/** Checks an authenticator code and uses it up, so the same code never works twice. */
async function consumeAuthenticatorCode(userId: string, code: string): Promise<boolean> {
  const row = await prisma.userMfa.findUnique({ where: { userId } });
  const secret = row ? decryptIntegrationSecrets(row.secretEncrypted).secret : undefined;
  if (!row || !secret) return false;

  const now = currentStep();
  // One step either side allows for a phone clock that is slightly off
  for (const step of [now, now - 1, now + 1]) {
    if (step <= row.lastUsedStep) continue;
    if (!crypto.timingSafeEqual(Buffer.from(totpCode(secret, step)), Buffer.from(code))) continue;
    const used = await prisma.userMfa.updateMany({
      where: { userId, lastUsedStep: { lt: step } },
      data: { lastUsedStep: step },
    });
    return used.count === 1;
  }
  return false;
}

async function consumeRecoveryCode(userId: string, code: string): Promise<boolean> {
  const row = await prisma.userMfa.findUnique({ where: { userId } });
  const hash = hashRecoveryCode(code);
  if (!row?.recoveryCodeHashes.includes(hash)) return false;
  const used = await prisma.userMfa.updateMany({
    where: { userId, recoveryCodeHashes: { equals: row.recoveryCodeHashes } },
    data: { recoveryCodeHashes: row.recoveryCodeHashes.filter((h) => h !== hash) },
  });
  return used.count === 1;
}

/** Accepts the 6-digit code from the app, or one of the one-time recovery codes. */
export async function verifyMfaCode(userId: string, rawCode: string): Promise<boolean> {
  const code = rawCode.replace(/[\s-]/g, '').toLowerCase();
  if (/^\d{6}$/.test(code)) return consumeAuthenticatorCode(userId, code);
  if (/^[0-9a-f]{10}$/.test(code)) return consumeRecoveryCode(userId, code);
  return false;
}

/** Turns two-step login on and returns the recovery codes. They are shown once and stored only as hashes. */
export async function enableMfa(userId: string): Promise<string[]> {
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () => crypto.randomBytes(5).toString('hex'));
  await prisma.userMfa.update({
    where: { userId },
    data: { enabledAt: new Date(), recoveryCodeHashes: codes.map(hashRecoveryCode) },
  });
  return codes.map((c) => `${c.slice(0, 5)}-${c.slice(5)}`);
}

export async function removeMfa(userId: string): Promise<boolean> {
  const removed = await prisma.userMfa.deleteMany({ where: { userId } });
  return removed.count > 0;
}

/**
 * Proof that the password step passed, valid for five minutes. It has its own issuer, so it is
 * never accepted as an access token.
 */
export function createMfaChallenge(user: { id: string; tokenVersion: number }): string {
  return jwt.sign({ tokenVersion: user.tokenVersion }, getJwtSecret(), {
    expiresIn: '5m',
    issuer: CHALLENGE_ISSUER,
    subject: user.id,
  });
}

export function readMfaChallenge(token: string): { userId: string; tokenVersion: number } {
  try {
    const payload = jwt.verify(token, getJwtSecret(), { issuer: CHALLENGE_ISSUER }) as jwt.JwtPayload;
    return { userId: String(payload.sub), tokenVersion: Number(payload.tokenVersion) };
  } catch {
    throw AppError.unauthorized('This login step has expired. Please sign in again.', 'MFA_CHALLENGE_EXPIRED');
  }
}
