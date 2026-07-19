import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

import { opaqueIdSchema, type UserStatus } from '@bastion/shared';

export * from './permissions.js';
export * from './agent-credentials.js';
export * from './human-auth.js';

export const SESSION_COOKIE_NAME = 'bastion_session';
export const SESSION_TTL_MILLISECONDS = 8 * 60 * 60 * 1_000;
export const SESSION_IDLE_TTL_MILLISECONDS = 30 * 60 * 1_000;
export const SESSION_TOUCH_INTERVAL_MILLISECONDS = 5 * 60 * 1_000;
export const SESSION_TOKEN_VERSION = 'bst_s1';
const SESSION_SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/u;
const DUMMY_VERIFIER = createHash('sha256').update('bastion-missing-session').digest('hex');

export type VerifiedHumanIdentity = Readonly<{
  displayName: string;
  normalizedEmail: string;
  provider: string;
  subject: string;
  userId: string;
  userStatus: UserStatus;
}>;

export interface HumanIdentityAdapter {
  authenticate(normalizedEmail: string): Promise<VerifiedHumanIdentity | null>;
}

export type IssuedSessionToken = Readonly<{
  rawToken: string;
  sessionId: string;
  verifier: string;
}>;

export type ParsedSessionToken = Readonly<{
  sessionId: string;
}>;

export type SessionCookieOptions = Readonly<{
  httpOnly: true;
  maxAge: number;
  path: '/';
  sameSite: 'lax';
  secure: boolean;
}>;

export function hashSessionToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

export function issueSessionToken(): IssuedSessionToken {
  const sessionId = randomUUID();
  const secret = randomBytes(32).toString('base64url');
  const rawToken = `${SESSION_TOKEN_VERSION}.${sessionId}.${secret}`;
  return Object.freeze({ rawToken, sessionId, verifier: hashSessionToken(rawToken) });
}

export function parseSessionToken(rawToken: string): ParsedSessionToken | null {
  if (rawToken.length > 128) return null;
  const parts = rawToken.split('.');
  if (parts.length !== 3 || parts[0] !== SESSION_TOKEN_VERSION) return null;
  const sessionId = opaqueIdSchema.safeParse(parts[1]);
  if (!sessionId.success || !SESSION_SECRET_PATTERN.test(parts[2] ?? '')) return null;
  return Object.freeze({ sessionId: sessionId.data });
}

function verifierBuffer(verifier: string): Buffer {
  return /^[a-f0-9]{64}$/u.test(verifier) ? Buffer.from(verifier, 'hex') : Buffer.alloc(32);
}

export function verifySessionToken(rawToken: string, storedVerifier?: string): boolean {
  const supplied = verifierBuffer(hashSessionToken(rawToken));
  const stored = verifierBuffer(storedVerifier ?? DUMMY_VERIFIER);
  return timingSafeEqual(supplied, stored) && storedVerifier !== undefined;
}

export function sessionCookieOptions(
  environment: 'development' | 'test' | 'production',
): SessionCookieOptions {
  return Object.freeze({
    httpOnly: true,
    maxAge: SESSION_TTL_MILLISECONDS / 1_000,
    path: '/',
    sameSite: 'lax',
    secure: environment === 'production',
  });
}

export function clearedSessionCookieOptions(
  environment: 'development' | 'test' | 'production',
): SessionCookieOptions {
  return Object.freeze({ ...sessionCookieOptions(environment), maxAge: 0 });
}

export function isAllowedMutationOrigin(origin: string | null, expectedOrigin: string): boolean {
  if (origin === null) return false;
  try {
    return new URL(origin).origin === new URL(expectedOrigin).origin && origin === expectedOrigin;
  } catch {
    return false;
  }
}
