import { z } from 'zod';

const COMMON_WEAK_PASSWORDS = new Set([
  'password1234',
  '123456789012',
  'qwertyuiop12',
  'rentwise1234',
  'admin1234567',
]);

export const emailSchema = z.string().trim().toLowerCase().email('Valid email required').max(254);

export const passwordSchema = z
  .string()
  .min(12, 'Password must be at least 12 characters')
  .max(128)
  .refine((pwd) => !COMMON_WEAK_PASSWORDS.has(pwd.toLowerCase()), 'Password is too common');

export const registerSchema = z
  .object({
    email: emailSchema,
    password: passwordSchema,
    displayName: z.string().trim().min(2).max(60),
  })
  .strict();

export const loginSchema = z
  .object({
    email: emailSchema,
    password: z.string().min(1).max(128),
    totpCode: z.string().trim().regex(/^\d{6}$/, 'TOTP code must be 6 digits').optional(),
  })
  .strict();

export const mfaVerifySchema = z
  .object({
    totpCode: z.string().trim().regex(/^\d{6}$/, 'TOTP code must be 6 digits'),
  })
  .strict();
