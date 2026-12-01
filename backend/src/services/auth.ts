import type { Response } from 'express';
import { getEnv } from '../config/env';
import { prisma } from '../lib/db';
import {
  decryptSecret,
  encryptSecret,
  generateOpaqueToken,
  hashPassword,
  sha256Hex,
  verifyPassword,
} from '../utils/crypto';
import { conflict, forbidden, unauthorized } from '../utils/errors';
import { generateBase32Secret, verifyTotpCodeWithStep } from '../utils/totp';
import { ABSOLUTE_SESSION_MS, getSessionCookieName, IDLE_TIMEOUT_MS } from '../middleware/auth';

const DUMMY_ARGON2_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

// shortcut: in-memory TOTP replay/pending maps; upgrade to Redis SET NX EX for multi-instance prod
const pendingTotp = new Map<string, { encrypted: string; expiresAt: number }>();
const usedTotpSteps = new Map<string, number>();

function consumeTotpStep(userId: string, step: number): boolean {
  const now = Date.now();
  for (const [k, exp] of usedTotpSteps) if (exp <= now) usedTotpSteps.delete(k);
  const key = `${userId}:${step}`;
  if (usedTotpSteps.has(key)) return false;
  usedTotpSteps.set(key, now + 120_000);
  return true;
}

export async function createUserSession(userId: string, res: Response): Promise<{ csrfToken: string }> {
  const rawSession = generateOpaqueToken(32);
  const rawCsrf = generateOpaqueToken(32);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ABSOLUTE_SESSION_MS);
  const idleExpiresAt = new Date(now.getTime() + IDLE_TIMEOUT_MS);

  await prisma.session.create({
    data: {
      userId,
      tokenHash: sha256Hex(rawSession),
      csrfTokenHash: sha256Hex(rawCsrf),
      expiresAt,
      idleExpiresAt,
    },
  });

  res.cookie(getSessionCookieName(), rawSession, {
    httpOnly: true,
    sameSite: 'lax',
    secure: getEnv().NODE_ENV === 'production',
    path: '/',
    expires: expiresAt,
  });
  return { csrfToken: rawCsrf };
}

export async function registerUser(params: { email: string; password: string; displayName: string }) {
  const email = params.email.trim().toLowerCase();
  if (await prisma.user.findUnique({ where: { email } })) {
    throw conflict('An account with this email already exists');
  }
  const passwordHash = await hashPassword(params.password);
  return prisma.user.create({
    data: { email, passwordHash, displayName: params.displayName, role: 'USER', status: 'ACTIVE' },
    select: { id: true, email: true, displayName: true, role: true, totpEnabled: true, createdAt: true },
  });
}

export async function loginUser(
  params: { email: string; password: string; totpCode?: string },
  res: Response,
) {
  const env = getEnv();
  const user = await prisma.user.findUnique({ where: { email: params.email.trim().toLowerCase() } });
  // Always run Argon2 verification so missing accounts take the same time as wrong passwords.
  const validPassword = await verifyPassword(user?.passwordHash ?? DUMMY_ARGON2_HASH, params.password);

  if (!user || user.status !== 'ACTIVE' || !validPassword) {
    throw unauthorized('Invalid email or password');
  }

  if (user.role === 'ADMIN' && (env.ADMIN_REQUIRE_MFA || user.totpEnabled)) {
    if (!user.totpEnabled || !user.totpSecretEncrypted) {
      throw forbidden('Administrator MFA enrollment required');
    }
    const secret = decryptSecret(user.totpSecretEncrypted, env.ADMIN_MFA_ENCRYPTION_KEY);
    const check = params.totpCode ? verifyTotpCodeWithStep(secret, params.totpCode) : null;
    if (!check?.valid || check.step === null || !consumeTotpStep(user.id, check.step)) {
      throw unauthorized('Invalid email, password, or authentication code');
    }
  }

  const { csrfToken } = await createUserSession(user.id, res);
  return {
    user: { id: user.id, email: user.email, displayName: user.displayName, role: user.role, totpEnabled: user.totpEnabled },
    csrfToken,
  };
}

export async function enrollTotp(userId: string) {
  const secret = generateBase32Secret(20);
  const encrypted = encryptSecret(secret, getEnv().ADMIN_MFA_ENCRYPTION_KEY);
  pendingTotp.set(userId, { encrypted, expiresAt: Date.now() + 600_000 });
  return { secret };
}

export async function confirmTotpEnrollment(userId: string, totpCode: string) {
  const pending = pendingTotp.get(userId);
  if (!pending || pending.expiresAt <= Date.now()) throw unauthorized('MFA setup expired; restart enrollment');
  const secret = decryptSecret(pending.encrypted, getEnv().ADMIN_MFA_ENCRYPTION_KEY);
  const check = verifyTotpCodeWithStep(secret, totpCode);
  if (!check.valid || check.step === null || !consumeTotpStep(userId, check.step)) {
    throw unauthorized('Invalid authentication code');
  }
  pendingTotp.delete(userId);
  await prisma.user.update({ where: { id: userId }, data: { totpSecretEncrypted: pending.encrypted, totpEnabled: true } });
}
