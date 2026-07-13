import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

import { opaqueIdSchema } from '@bastion/shared';

export const AGENT_CREDENTIAL_VERSION = 'bst_agent_v1';
export const AGENT_CREDENTIAL_VERIFIER_VERSION = 1;
export const AGENT_CREDENTIAL_SECRET_BYTES = 32;
export const AGENT_CREDENTIAL_TOKEN_CHARACTERS = 93;
export const MAX_AUTHORIZATION_HEADER_CHARACTERS = 128;
export const MIN_IDEMPOTENCY_KEY_CHARACTERS = 16;
export const MAX_IDEMPOTENCY_KEY_CHARACTERS = 128;

const SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/u;
const DUMMY_AGENT_CREDENTIAL_VERIFIER = createHash('sha256')
  .update('bastion-missing-agent-credential-v1')
  .digest();

export type IssuedAgentCredential = Readonly<{
  credentialId: string;
  publicPrefix: string;
  rawToken: string;
  verifier: Buffer;
}>;

export type ParsedAgentCredential = Readonly<{
  credentialId: string;
}>;

export function hashAgentCredential(rawToken: string): Buffer {
  return createHash('sha256').update(rawToken, 'utf8').digest();
}

export function issueAgentCredentialToken(): IssuedAgentCredential {
  const credentialId = randomUUID();
  const secret = randomBytes(AGENT_CREDENTIAL_SECRET_BYTES).toString('base64url');
  const publicPrefix = `${AGENT_CREDENTIAL_VERSION}.${credentialId}`;
  const rawToken = `${publicPrefix}.${secret}`;
  return Object.freeze({
    credentialId,
    publicPrefix,
    rawToken,
    verifier: hashAgentCredential(rawToken),
  });
}

export function parseAgentCredential(rawToken: string): ParsedAgentCredential | null {
  if (rawToken.length !== AGENT_CREDENTIAL_TOKEN_CHARACTERS) return null;
  if (!/^[\x21-\x7e]+$/u.test(rawToken)) return null;
  const parts = rawToken.split('.');
  if (parts.length !== 3 || parts[0] !== AGENT_CREDENTIAL_VERSION) return null;

  const credentialId = opaqueIdSchema.safeParse(parts[1]);
  if (!credentialId.success || credentialId.data !== parts[1]) return null;

  const secret = parts[2] ?? '';
  if (!SECRET_PATTERN.test(secret)) return null;
  const decoded = Buffer.from(secret, 'base64url');
  if (
    decoded.byteLength !== AGENT_CREDENTIAL_SECRET_BYTES ||
    decoded.toString('base64url') !== secret
  ) {
    return null;
  }

  return Object.freeze({ credentialId: credentialId.data });
}

export function agentCredentialFromRawHeaders(rawHeaders: readonly string[]): string | null {
  const values: string[] = [];
  for (let index = 0; index < rawHeaders.length; index += 2) {
    const name = rawHeaders[index];
    const value = rawHeaders[index + 1];
    if (name?.toLowerCase() === 'authorization' && value !== undefined) values.push(value);
  }
  if (values.length !== 1) return null;
  const authorization = values[0] ?? '';
  if (authorization.length > MAX_AUTHORIZATION_HEADER_CHARACTERS) return null;
  if (!authorization.startsWith('Bearer ')) return null;
  const rawToken = authorization.slice('Bearer '.length);
  return parseAgentCredential(rawToken) === null ? null : rawToken;
}

export function idempotencyKeyFromRawHeaders(rawHeaders: readonly string[]): string | null {
  const values: string[] = [];
  for (let index = 0; index < rawHeaders.length; index += 2) {
    const name = rawHeaders[index];
    const value = rawHeaders[index + 1];
    if (name?.toLowerCase() === 'idempotency-key' && value !== undefined) values.push(value);
  }
  if (values.length !== 1) return null;
  const value = values[0] ?? '';
  return value.length >= MIN_IDEMPOTENCY_KEY_CHARACTERS &&
    value.length <= MAX_IDEMPOTENCY_KEY_CHARACTERS &&
    /^[A-Za-z0-9._:-]+$/u.test(value)
    ? value
    : null;
}

export function verifyAgentCredentialHash(rawToken: string, storedVerifier?: Uint8Array): boolean {
  const supplied = hashAgentCredential(rawToken);
  const validStoredLength = storedVerifier?.byteLength === 32;
  const stored = validStoredLength ? Buffer.from(storedVerifier) : DUMMY_AGENT_CREDENTIAL_VERIFIER;
  return timingSafeEqual(supplied, stored) && validStoredLength;
}
