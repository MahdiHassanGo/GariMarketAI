import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { prisma } from '../lib/db';
import { requireAuth } from '../middleware/auth';
import { csrfProtection, issuePreAuthCsrfCookie } from '../middleware/csrf';
import { validateBody } from '../middleware/validate';
import { loginSchema, mfaVerifySchema, registerSchema } from '../schemas/auth';
import {
  confirmTotpEnrollment,
  createUserSession,
  enrollTotp,
  loginUser,
  registerUser,
} from '../services/auth';
import { generateOpaqueToken, sha256Hex } from '../utils/crypto';

export function createAuthRouter(): Router {
  const router = Router();
  const isTest = process.env.NODE_ENV === 'test';
  const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: isTest ? 500 : 10, legacyHeaders: false });

  router.get('/csrf', async (req, res, next) => {
    try {
      if (req.auth) {
        const fresh = generateOpaqueToken(32);
        await prisma.session.update({ where: { id: req.auth.sessionId }, data: { csrfTokenHash: sha256Hex(fresh) } });
        res.json({ data: { csrfToken: fresh } });
        return;
      }
      res.json({ data: { csrfToken: issuePreAuthCsrfCookie(res) } });
    } catch (err) {
      next(err);
    }
  });

  router.get('/me', requireAuth, (req, res) => {
    res.json({ data: { user: req.auth } });
  });

  router.post('/register', authLimiter, csrfProtection, validateBody(registerSchema), async (req, res, next) => {
    try {
      const user = await registerUser(req.body);
      const { csrfToken } = await createUserSession(user.id, res);
      res.status(201).json({ data: { user, csrfToken } });
    } catch (err) {
      next(err);
    }
  });

  router.post('/login', authLimiter, csrfProtection, validateBody(loginSchema), async (req, res, next) => {
    try {
      const result = await loginUser(req.body, res);
      res.json({ data: result });
    } catch (err) {
      next(err);
    }
  });

  router.post('/mfa/enroll', requireAuth, csrfProtection, async (req, res, next) => {
    try {
      res.json({ data: await enrollTotp(req.auth!.userId) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/mfa/verify', requireAuth, csrfProtection, validateBody(mfaVerifySchema), async (req, res, next) => {
    try {
      await confirmTotpEnrollment(req.auth!.userId, req.body.totpCode);
      res.json({ data: { totpEnabled: true } });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
