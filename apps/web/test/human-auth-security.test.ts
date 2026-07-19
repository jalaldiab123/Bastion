import { describe, expect, it } from 'vitest';

import { parseHumanAuthConfig, parseWebConfig } from '@bastion/config';

import * as changePasswordRoute from '../src/app/api/account/password/change/route.js';
import * as confirmMfaRoute from '../src/app/api/account/mfa/confirm/route.js';
import * as enrollMfaRoute from '../src/app/api/account/mfa/enroll/route.js';
import * as regenerateRecoveryRoute from '../src/app/api/account/mfa/recovery/regenerate/route.js';
import * as removeMfaRoute from '../src/app/api/account/mfa/remove/route.js';
import * as revokeOthersRoute from '../src/app/api/account/sessions/revoke-others/route.js';
import * as revokeSessionRoute from '../src/app/api/account/sessions/revoke/route.js';
import * as invitationAcceptRoute from '../src/app/api/auth/invitations/accept/route.js';
import * as mfaCompleteRoute from '../src/app/api/auth/mfa/complete/route.js';
import * as forgotPasswordRoute from '../src/app/api/auth/password/forgot/route.js';
import * as passwordLoginRoute from '../src/app/api/auth/password/login/route.js';
import * as resetPasswordRoute from '../src/app/api/auth/password/reset/route.js';
import * as tokenExchangeRoute from '../src/app/api/auth/token-exchange/route.js';
import * as createInvitationRoute from '../src/app/api/control-plane/invitations/create/route.js';
import * as resendInvitationRoute from '../src/app/api/control-plane/invitations/resend/route.js';
import * as revokeInvitationRoute from '../src/app/api/control-plane/invitations/revoke/route.js';
import {
  authenticationRateKeys,
  challengeCookieOptions,
  NO_STORE_HEADERS,
} from '../src/server/human-auth-http.js';
import {
  invitationCreateSchema,
  mfaChallengeSchema,
  passwordLoginSchema,
  tokenExchangeSchema,
} from '../src/server/human-auth-schemas.js';

const rateSecret = Buffer.alloc(32, 37).toString('base64url');
const webConfig = parseWebConfig({
  DEV_AUTH_ENABLED: 'false',
  HUMAN_AUTH_MODE: 'password',
  LOG_LEVEL: 'info',
  NODE_ENV: 'test',
  PORT: '3000',
  TRUSTED_PROXY_CIDRS: 'none',
  WEB_ORIGIN: 'http://127.0.0.1:3000',
});
const authConfig = parseHumanAuthConfig({
  AUTH_RATE_LIMIT_SECRET: rateSecret,
  HUMAN_AUTH_MODE: 'password',
  MFA_ENCRYPTION_ACTIVE_KEY_ID: 'test',
  MFA_ENCRYPTION_KEYS: `test:${Buffer.alloc(32, 38).toString('base64url')}`,
});

describe('production human authentication HTTP boundaries', () => {
  it('exports POST only for every state-changing authentication route', () => {
    for (const route of [
      changePasswordRoute,
      confirmMfaRoute,
      enrollMfaRoute,
      regenerateRecoveryRoute,
      removeMfaRoute,
      revokeOthersRoute,
      revokeSessionRoute,
      invitationAcceptRoute,
      mfaCompleteRoute,
      forgotPasswordRoute,
      passwordLoginRoute,
      resetPasswordRoute,
      tokenExchangeRoute,
      createInvitationRoute,
      resendInvitationRoute,
      revokeInvitationRoute,
    ]) {
      expect(route.POST).toBeTypeOf('function');
      expect('GET' in route).toBe(false);
    }
  });

  it('keeps challenge cookies scoped, HttpOnly, SameSite Lax, and secure in production', () => {
    expect(challengeCookieOptions('production', '/mfa', 300)).toEqual({
      httpOnly: true,
      maxAge: 300,
      path: '/mfa',
      sameSite: 'lax',
      secure: true,
    });
    expect(NO_STORE_HEADERS).toEqual({
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    });
  });

  it('does not trust forwarded client identity without configured proxy trust', () => {
    const first = authenticationRateKeys(
      new Request('http://127.0.0.1/login', { headers: { 'x-forwarded-for': '203.0.113.10' } }),
      webConfig,
      authConfig,
      'person@example.test',
    );
    const second = authenticationRateKeys(
      new Request('http://127.0.0.1/login', { headers: { 'x-forwarded-for': '198.51.100.20' } }),
      webConfig,
      authConfig,
      'person@example.test',
    );
    expect(first.network).toEqual(second.network);
    expect(first.account).toHaveLength(32);
    expect(first.account.toString('hex')).not.toContain('person');
  });

  it('keeps authentication payload schemas strict and bounded', () => {
    expect(
      passwordLoginSchema.safeParse({ email: 'person@example.test', password: 'a'.repeat(256) })
        .success,
    ).toBe(true);
    expect(
      passwordLoginSchema.safeParse({
        email: 'person@example.test',
        extra: 'rejected',
        password: 'valid password value',
      }).success,
    ).toBe(false);
    expect(mfaChallengeSchema.safeParse({ code: 'A'.repeat(27) }).success).toBe(true);
    expect(mfaChallengeSchema.safeParse({ code: 'A'.repeat(28) }).success).toBe(false);
    expect(
      tokenExchangeSchema.safeParse({ kind: 'invitation', token: 'x'.repeat(128) }).success,
    ).toBe(true);
    expect(
      tokenExchangeSchema.safeParse({ kind: 'invitation', token: 'x'.repeat(129) }).success,
    ).toBe(false);
    expect(
      invitationCreateSchema.safeParse({
        email: 'person@example.test',
        role: 'owner',
        unauthorizedRole: 'owner',
      }).success,
    ).toBe(false);
  });
});
