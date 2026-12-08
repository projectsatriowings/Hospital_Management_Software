import { Response } from 'express';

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

export function getTrustedOrigins(hostHeader?: string): Set<string> {
  const allowed = new Set<string>();
  const corsRaw = process.env.CORS_ORIGIN || '';
  for (const entry of corsRaw.split(',')) {
    const trimmed = entry.trim();
    if (!trimmed || trimmed === '*') continue;
    try {
      allowed.add(new URL(trimmed).origin);
    } catch {
      // ignore invalid URL
    }
  }
  if (hostHeader) {
    allowed.add(`http://${hostHeader}`);
    allowed.add(`https://${hostHeader}`);
  }
  if (process.env.NODE_ENV !== 'production') {
    allowed.add('http://localhost:3000');
    allowed.add('http://127.0.0.1:3000');
    allowed.add('http://localhost:5024');
  }
  return allowed;
}

export function isTrustedOrigin(
  originHeader: string | undefined,
  hostHeader: string | undefined
): boolean {
  if (!originHeader) return false;
  try {
    const parsedOrigin = new URL(originHeader).origin;
    const trusted = getTrustedOrigins(hostHeader);
    return trusted.has(parsedOrigin);
  } catch {
    return false;
  }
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
