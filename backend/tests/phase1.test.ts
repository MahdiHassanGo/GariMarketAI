import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { resetEnvCacheForTest, validateEnv } from '../src/config/env';
import { computePropertyCosts } from '../src/services/cost';
import {
  constantTimeEqualHex,
  decryptSecret,
  encryptSecret,
  hashPassword,
  sha256Hex,
  verifyPassword,
} from '../src/utils/crypto';
import { redactPiiAndSecrets } from '../src/utils/redact';
import { generateBase32Secret, generateTotpCode, verifyTotpCodeWithStep } from '../src/utils/totp';

const baseEnv: NodeJS.ProcessEnv = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://asif@localhost:5432/rentwise_learn?schema=public',
  SESSION_SECRET: 'test-session-secret-with-at-least-32-characters',
  CSRF_SECRET: 'test-csrf-secret-with-at-least-32-characters-xx',
  ADMIN_MFA_ENCRYPTION_KEY: 'test-mfa-encryption-key-with-at-least-32-chars',
  CORS_ORIGIN: 'http://localhost:3000',
};

describe('Phase 1: Financial Engine, Crypto, Env & HTTP Security', () => {
  beforeAll(() => {
    Object.assign(process.env, baseEnv);
    resetEnvCacheForTest();
  });

  it('computes integer paisa totals and preserves null missing fields', () => {
    const complete = computePropertyCosts({
      currency: 'BDT',
      monthlyRent: 2_500_000,
      serviceCharge: 350_000,
      estimatedMonthlyUtilities: 200_000,
      securityDeposit: 5_000_000,
      oneTimeFee: 0,
    });
    expect(complete.totalMonthlyCost).toBe(3_050_000);
    expect(complete.estimatedMoveInCost).toBe(7_850_000);
    expect(complete.isIncompleteMonthlyEstimate).toBe(false);

    const incomplete = computePropertyCosts({
      currency: 'BDT',
      monthlyRent: 2_500_000,
      serviceCharge: null,
      estimatedMonthlyUtilities: 200_000,
      securityDeposit: null,
      oneTimeFee: null,
    });
    expect(incomplete.totalMonthlyCost).toBeNull();
    expect(incomplete.estimatedMoveInCost).toBeNull();
    expect(incomplete.missingCostFields).toEqual(['serviceCharge', 'securityDeposit', 'oneTimeFee']);
  });

  it('fails closed on unsafe production configuration', () => {
    expect(() =>
      validateEnv({ ...baseEnv, NODE_ENV: 'production', AI_MODE: 'mock', ADMIN_REQUIRE_MFA: 'true' }),
    ).toThrow(/AI_MODE=mock/);

    expect(() =>
      validateEnv({
        ...baseEnv,
        NODE_ENV: 'production',
        AI_MODE: 'live',
        EMBEDDING_PROVIDER: 'local_minilm',
        ADMIN_REQUIRE_MFA: 'false',
      }),
    ).toThrow(/ADMIN_REQUIRE_MFA=true/);

    expect(() => validateEnv({ ...baseEnv, CORS_ORIGIN: '*' })).toThrow(/never contain "\*"/);
  });

  it('hashes with Argon2id, encrypts with AES-256-GCM, and verifies RFC 6238 TOTP', async () => {
    const pwHash = await hashPassword('CorrectHorseBattery99!');
    expect(pwHash.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(pwHash, 'CorrectHorseBattery99!')).toBe(true);
    expect(await verifyPassword(pwHash, 'wrong-password')).toBe(false);

    const secret = generateBase32Secret();
    const encrypted = encryptSecret(secret, baseEnv.ADMIN_MFA_ENCRYPTION_KEY!);
    expect(encrypted).not.toContain(secret);
    expect(decryptSecret(encrypted, baseEnv.ADMIN_MFA_ENCRYPTION_KEY!)).toBe(secret);

    const now = 1_700_000_000_000;
    const code = generateTotpCode(secret, now);
    expect(verifyTotpCodeWithStep(secret, code, now + 29_000).valid).toBe(true);
    expect(constantTimeEqualHex(sha256Hex('abc'), sha256Hex('abc'))).toBe(true);
  });

  it('redacts emails, phones, and API secrets without harming rent prices', () => {
    const scrubbed = redactPiiAndSecrets(
      'Budget BDT 35,000; contact user@example.com or +880 1711-223344 with key sk-proj-1234567890abcdef',
    );
    expect(scrubbed).toBe(
      'Budget BDT 35,000; contact [REDACTED_EMAIL] or [REDACTED_PHONE] with key [REDACTED_SECRET]',
    );
  });

  it('enforces CSRF, strict schema mass-assignment protection, and body limits', async () => {
    const app = createApp();

    const health = await request(app).get('/api/v1/health');
    expect(health.status).toBe(200);
    expect(health.headers['x-powered-by']).toBeUndefined();
    expect(health.headers['content-security-policy']).toContain("default-src 'none'");

    const noCsrf = await request(app).post('/api/v1/auth/register').send({});
    expect(noCsrf.status).toBe(403);

    const csrfRes = await request(app).get('/api/v1/auth/csrf');
    const setCookie = csrfRes.headers['set-cookie'];
    const rawCookie = Array.isArray(setCookie) ? setCookie[0] : setCookie;
    const cookie = (rawCookie ?? '').split(';')[0]!;
    const csrfToken = csrfRes.body.data.csrfToken as string;

    const massAssign = await request(app)
      .post('/api/v1/auth/register')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrfToken)
      .send({
        email: 'attacker@example.com',
        password: 'ValidStrongPassword123',
        displayName: 'Attacker',
        role: 'ADMIN',
      });
    expect(massAssign.status).toBe(400);
    expect(massAssign.body.error.code).toBe('VALIDATION_ERROR');

    const badJson = await request(app)
      .post('/api/v1/auth/register')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrfToken)
      .set('Content-Type', 'application/json')
      .send('{"broken":');
    expect(badJson.status).toBe(400);

    const tooLarge = await request(app)
      .post('/api/v1/auth/register')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrfToken)
      .send({ padding: 'x'.repeat(70 * 1024) });
    expect(tooLarge.status).toBe(413);

    const meUnauth = await request(app).get('/api/v1/auth/me');
    expect(meUnauth.status).toBe(401);
  });
});
