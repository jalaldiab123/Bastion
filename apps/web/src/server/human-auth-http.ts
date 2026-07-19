import { isIP } from 'node:net';

import { deriveAuthenticationRateKey } from '@bastion/auth';
import type { HumanAuthConfig, NodeEnvironment, WebConfig } from '@bastion/config';

export const MFA_CHALLENGE_COOKIE_NAME = 'bastion_mfa_challenge';
export const INVITATION_CHALLENGE_COOKIE_NAME = 'bastion_invitation_challenge';
export const RESET_CHALLENGE_COOKIE_NAME = 'bastion_reset_challenge';
export const VERIFICATION_CHALLENGE_COOKIE_NAME = 'bastion_verification_challenge';

export function challengeCookieOptions(
  environment: NodeEnvironment,
  path: '/invitations' | '/mfa' | '/reset-password' | '/verify-email',
  maxAge: number,
) {
  return Object.freeze({
    httpOnly: true as const,
    maxAge,
    path,
    sameSite: 'lax' as const,
    secure: environment === 'production',
  });
}

function networkIdentity(request: Request, config: WebConfig): string {
  if (config.trustedProxyCidrs.length === 0) return 'direct-client';
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded === null || forwarded.length > 256 || forwarded.includes(','))
    return 'proxy-client';
  const candidate = forwarded.trim();
  return isIP(candidate) === 0 ? 'proxy-client' : candidate;
}

function requiredRateSecret(config: HumanAuthConfig): Buffer {
  if (config.rateLimitSecret === undefined) throw new Error('Authentication rate key unavailable');
  return config.rateLimitSecret;
}

export function authenticationRateKeys(
  request: Request,
  webConfig: WebConfig,
  authConfig: HumanAuthConfig,
  accountValue: string,
): Readonly<{ account: Buffer; network: Buffer }> {
  const secret = requiredRateSecret(authConfig);
  return Object.freeze({
    account: deriveAuthenticationRateKey(secret, 'account', accountValue),
    network: deriveAuthenticationRateKey(secret, 'network', networkIdentity(request, webConfig)),
  });
}

export function challengeRateKey(authConfig: HumanAuthConfig, challengeId: string): Buffer {
  return deriveAuthenticationRateKey(requiredRateSecret(authConfig), 'challenge', challengeId);
}

export function invitationManageRateKey(
  authConfig: HumanAuthConfig,
  organizationId: string,
  userId: string,
): Buffer {
  return deriveAuthenticationRateKey(
    requiredRateSecret(authConfig),
    'invitation-manage',
    `${organizationId}:${userId}`,
  );
}

export const NO_STORE_HEADERS = Object.freeze({
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
});
