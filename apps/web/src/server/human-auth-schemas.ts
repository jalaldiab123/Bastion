import { z } from 'zod';

import {
  displayNameSchema,
  normalizedEmailSchema,
  opaqueIdSchema,
  roleSchema,
} from '@bastion/shared';

const passwordSchema = z.string().min(12).max(256);

export const passwordLoginSchema = z
  .object({ email: normalizedEmailSchema, password: z.string().max(256) })
  .strict();
export const mfaChallengeSchema = z.object({ code: z.string().min(6).max(27) }).strict();
export const invitationAcceptanceSchema = z
  .object({ displayName: displayNameSchema, password: passwordSchema })
  .strict();
export const forgotPasswordSchema = z.object({ email: normalizedEmailSchema }).strict();
export const resetPasswordSchema = z.object({ password: passwordSchema }).strict();
export const tokenExchangeSchema = z
  .object({
    kind: z.enum(['invitation', 'password_reset', 'verification']),
    token: z.string().min(1).max(128),
  })
  .strict();
export const invitationCreateSchema = z
  .object({ email: normalizedEmailSchema, role: roleSchema })
  .strict();
export const invitationIdSchema = z.object({ invitationId: opaqueIdSchema }).strict();
export const mfaConfirmSchema = z.object({ code: z.string().regex(/^\d{6}$/u) }).strict();
export const sensitiveMfaActionSchema = z
  .object({
    currentPassword: z.string().max(256),
    mfaCode: z.string().min(6).max(27),
  })
  .strict();
export const sessionIdSchema = z.object({ sessionId: opaqueIdSchema }).strict();
