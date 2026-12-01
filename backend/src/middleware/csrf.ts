import type { NextFunction, Request, Response } from 'express';
import { getEnv } from '../config/env';
import { constantTimeEqualHex, generateOpaqueToken, hmacSha256Hex, sha256Hex } from '../utils/crypto';
import { forbidden } from '../utils/errors';
import { getPreAuthCsrfCookieName } from './auth';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function isAllowedOrigin(origin: string, env: ReturnType<typeof getEnv>): boolean {
  if (env.allowedOrigins.includes(origin)) return true;
  if (env.NODE_ENV !== 'development') return false;
  try {
    const u = new URL(origin);
    return u.protocol === 'http:' && /^(?:localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)$/.test(u.hostname);
  } catch {
    return false;
  }
}

export function issuePreAuthCsrfCookie(res: Response): string {
  const env = getEnv();
  const rawToken = generateOpaqueToken(32);
  res.cookie(getPreAuthCsrfCookieName(), hmacSha256Hex(env.CSRF_SECRET, rawToken), {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.NODE_ENV === 'production',
    path: '/',
    maxAge: 2 * 60 * 60 * 1000,
  });
  return rawToken;
}

export function csrfProtection(req: Request, _res: Response, next: NextFunction): void {
  if (SAFE_METHODS.has(req.method)) {
    next();
    return;
  }

  const env = getEnv();
  const origin = req.header('origin');
  const referer = req.header('referer');
  if (origin && !isAllowedOrigin(origin, env)) {
    next(forbidden('CSRF origin check failed'));
    return;
  }
  if (!origin && referer) {
    try {
      if (!isAllowedOrigin(new URL(referer).origin, env)) {
        next(forbidden('CSRF referer check failed'));
        return;
      }
    } catch {
      next(forbidden('Invalid referer header'));
      return;
    }
  }

  const headerToken = req.header('x-csrf-token');
  if (!headerToken || headerToken.length < 16) {
    next(forbidden('Missing or invalid X-CSRF-Token header'));
    return;
  }

  if (req.auth) {
    if (!constantTimeEqualHex(req.auth.csrfTokenHash, sha256Hex(headerToken))) {
      next(forbidden('CSRF token mismatch'));
      return;
    }
    next();
    return;
  }

  const preCookieHash = req.cookies?.[getPreAuthCsrfCookieName()] as string | undefined;
  if (!preCookieHash) {
    next(forbidden('Missing pre-auth CSRF cookie; fetch /api/v1/auth/csrf first'));
    return;
  }
  if (!constantTimeEqualHex(preCookieHash, hmacSha256Hex(env.CSRF_SECRET, headerToken))) {
    next(forbidden('Pre-auth CSRF token mismatch'));
    return;
  }
  next();
}
