import type { NextFunction, Request, Response } from 'express';
import type { UserRole, UserStatus } from '@prisma/client';
import { getEnv } from '../config/env';
import { prisma } from '../lib/db';
import { sha256Hex } from '../utils/crypto';
import { forbidden, unauthorized } from '../utils/errors';

export interface AuthContext {
  userId: string;
  email: string;
  displayName: string;
  role: UserRole;
  status: UserStatus;
  totpEnabled: boolean;
  sessionId: string;
  csrfTokenHash: string;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

export const IDLE_TIMEOUT_MS = 30 * 60 * 1000;
export const ABSOLUTE_SESSION_MS = 24 * 60 * 60 * 1000;

export const getSessionCookieName = (): string =>
  process.env.NODE_ENV === 'production' ? '__Host-rw_session' : 'rw_session';

export const getPreAuthCsrfCookieName = (): string =>
  process.env.NODE_ENV === 'production' ? '__Host-rw_csrf_pre' : 'rw_csrf_pre';

export async function attachSessionMiddleware(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const token = req.cookies?.[getSessionCookieName()] as string | undefined;
    if (!token || typeof token !== 'string' || token.length < 16) {
      next();
      return;
    }

    const now = new Date();
    const session = await prisma.session.findUnique({
      where: { tokenHash: sha256Hex(token) },
      include: {
        user: {
          select: { id: true, email: true, displayName: true, role: true, status: true, totpEnabled: true },
        },
      },
    });

    if (
      !session ||
      session.revokedAt !== null ||
      session.expiresAt <= now ||
      session.idleExpiresAt <= now ||
      session.user.status !== 'ACTIVE'
    ) {
      next();
      return;
    }

    if (now.getTime() - session.lastSeenAt.getTime() >= 60_000) {
      const nextIdle = new Date(Math.min(now.getTime() + IDLE_TIMEOUT_MS, session.expiresAt.getTime()));
      await prisma.session.update({
        where: { id: session.id },
        data: { lastSeenAt: now, idleExpiresAt: nextIdle },
      });
    }

    req.auth = {
      userId: session.user.id,
      email: session.user.email,
      displayName: session.user.displayName,
      role: session.user.role,
      status: session.user.status,
      totpEnabled: session.user.totpEnabled,
      sessionId: session.id,
      csrfTokenHash: session.csrfTokenHash,
    };
    next();
  } catch (err) {
    next(err);
  }
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  if (!req.auth) {
    next(unauthorized('Authentication required'));
    return;
  }
  next();
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (!req.auth) {
    next(unauthorized('Authentication required'));
    return;
  }
  if (req.auth.role !== 'ADMIN') {
    next(forbidden('Administrator access required'));
    return;
  }
  if (getEnv().ADMIN_REQUIRE_MFA && !req.auth.totpEnabled) {
    next(forbidden('MFA enrollment required for administrator access'));
    return;
  }
  next();
}
