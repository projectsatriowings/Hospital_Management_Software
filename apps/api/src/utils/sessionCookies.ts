import { Response } from 'express';
import crypto from 'crypto';

const isProduction = () => process.env.NODE_ENV === 'production';

export function setSessionCookies(res: Response, accessToken: string, refreshToken: string) {
  const secure = isProduction();
  res.cookie('hms_access_token', accessToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    maxAge: 15 * 60 * 1000,
    path: '/',
  });
  res.cookie('hms_refresh_token', refreshToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/api/v1/auth',
  });
}

export function clearSessionCookies(res: Response) {
  const secure = isProduction();
  res.clearCookie('hms_access_token', { httpOnly: true, sameSite: 'lax', secure, path: '/' });
  res.clearCookie('hms_refresh_token', { httpOnly: true, sameSite: 'lax', secure, path: '/api/v1/auth' });
}

export function getCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

interface DownloadTicketRecord {
  tenantId: string;
  userId: string;
  resourceType: string;
  resourceId: string;
  expiresAt: number;
}

const downloadTickets = new Map<string, DownloadTicketRecord>();

export function issueDownloadTicket(params: {
  tenantId: string;
  userId: string;
  resourceType: string;
  resourceId: string;
  ttlMs?: number;
}): { ticket: string; expiresAt: string } {
  const ticket = crypto.randomBytes(24).toString('hex');
  const expiresAt = Date.now() + (params.ttlMs || 60_000);
  downloadTickets.set(ticket, {
    tenantId: params.tenantId,
    userId: params.userId,
    resourceType: params.resourceType,
    resourceId: params.resourceId,
    expiresAt,
  });

  // Opportunistic cleanup of expired tickets
  if (downloadTickets.size > 500) {
    const now = Date.now();
    for (const [k, v] of downloadTickets.entries()) {
      if (v.expiresAt < now) downloadTickets.delete(k);
    }
  }

  return { ticket, expiresAt: new Date(expiresAt).toISOString() };
}

export function consumeDownloadTicket(
  ticket: string,
  expectedResourceType: string,
  expectedResourceId: string
): { tenantId: string; userId: string } | null {
  const rec = downloadTickets.get(ticket);
  if (!rec) return null;
  downloadTickets.delete(ticket); // single-use
  if (rec.expiresAt < Date.now()) return null;
  if (rec.resourceType !== expectedResourceType || rec.resourceId !== expectedResourceId) {
    return null;
  }
  return { tenantId: rec.tenantId, userId: rec.userId };
}
