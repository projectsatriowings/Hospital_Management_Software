import { Request, Response } from 'express';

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

/**
 * Explicit trusted origins from configuration (never trusts arbitrary request Host headers).
 */
export function getTrustedOrigins(): Set<string> {
  const allowed = new Set<string>();
  const rawList = [process.env.CORS_ORIGIN || '', process.env.TRUSTED_ORIGINS || ''].join(',');
  for (const entry of rawList.split(',')) {
    const trimmed = entry.trim();
    if (!trimmed || trimmed === '*') continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        allowed.add(parsed.origin);
      }
    } catch {
      // ignore invalid URL
    }
  }
  if (!isProduction()) {
    allowed.add('http://localhost:3000');
    allowed.add('http://127.0.0.1:3000');
    allowed.add('http://localhost:5024');
    allowed.add('http://127.0.0.1:5024');
  }
  return allowed;
}

export function isTrustedOrigin(originOrRefererHeader: string | undefined): boolean {
  if (!originOrRefererHeader) return false;
  try {
    const parsed = new URL(originOrRefererHeader);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return getTrustedOrigins().has(parsed.origin);
  } catch {
    return false;
  }
}

/**
 * Determines whether a request originates from a browser context (which must use
 * HttpOnly cookies exclusively and never receive tokens in JSON responses).
 */
export function isBrowserSessionRequest(req: Request): boolean {
  if (
    req.headers.origin ||
    req.headers.referer ||
    req.headers['sec-fetch-site'] ||
    req.headers['sec-fetch-mode'] ||
    req.headers['x-requested-with'] === 'XMLHttpRequest' ||
    req.headers.cookie
  ) {
    return true;
  }
  return false;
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
