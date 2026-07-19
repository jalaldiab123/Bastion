import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';

import { argon2id, hash as argonHash, needsRehash, verify as argonVerify } from 'argon2';

import { opaqueIdSchema } from '@bastion/shared';

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 256;
export const ARGON2_PARAMETERS = Object.freeze({
  hashLength: 32,
  memoryCost: 65_536,
  parallelism: 4,
  timeCost: 3,
  type: argon2id,
});

const TOKEN_SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/u;
const TOKEN_PREFIXES = Object.freeze({
  invitation: 'bst_i1',
  mfa_challenge: 'bst_m1',
  password_reset: 'bst_r1',
  verification: 'bst_v1',
});
const RECOVERY_CODE_PATTERN = /^[A-Z2-7]{13}-[A-Z2-7]{13}$/u;
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const TOTP_CODE_PATTERN = /^\d{6}$/u;
const DUMMY_TOKEN_VERIFIER = createHash('sha256')
  .update('bastion-missing-human-auth-token')
  .digest();
let dummyPasswordHash: Promise<string> | undefined;

export type HumanTokenKind = keyof typeof TOKEN_PREFIXES;
export type IssuedHumanToken = Readonly<{
  id: string;
  rawToken: string;
  verifier: Buffer;
}>;
export type ParsedHumanToken = Readonly<{ id: string; kind: HumanTokenKind }>;
export type MfaEncryptionKey = Readonly<{ id: string; key: Buffer }>;
export type EncryptedTotpSecret = Readonly<{
  authenticationTag: Buffer;
  ciphertext: Buffer;
  keyId: string;
  nonce: Buffer;
  version: 1;
}>;

export function validatePassword(password: string): boolean {
  return password.length >= PASSWORD_MIN_LENGTH && password.length <= PASSWORD_MAX_LENGTH;
}

export async function hashPassword(password: string): Promise<string> {
  if (!validatePassword(password)) throw new Error('Invalid password');
  return argonHash(password, ARGON2_PARAMETERS);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  if (password.length > PASSWORD_MAX_LENGTH) return false;
  try {
    return await argonVerify(passwordHash, password);
  } catch {
    return false;
  }
}

export function passwordNeedsRehash(passwordHash: string): boolean {
  try {
    return needsRehash(passwordHash, ARGON2_PARAMETERS);
  } catch {
    return true;
  }
}

export async function performDummyPasswordVerification(password: string): Promise<void> {
  dummyPasswordHash ??= argonHash(randomBytes(32), ARGON2_PARAMETERS);
  await verifyPassword(await dummyPasswordHash, password.slice(0, PASSWORD_MAX_LENGTH));
}

export function issueHumanToken(kind: HumanTokenKind): IssuedHumanToken {
  const id = randomUUID();
  const rawToken = `${TOKEN_PREFIXES[kind]}.${id}.${randomBytes(32).toString('base64url')}`;
  return Object.freeze({ id, rawToken, verifier: hashHumanToken(rawToken) });
}

export function hashHumanToken(rawToken: string): Buffer {
  return createHash('sha256').update(rawToken).digest();
}

export function parseHumanToken(
  rawToken: string,
  expectedKind?: HumanTokenKind,
): ParsedHumanToken | null {
  if (rawToken.length > 128) return null;
  const parts = rawToken.split('.');
  if (parts.length !== 3 || !TOKEN_SECRET_PATTERN.test(parts[2] ?? '')) return null;
  const kind = (Object.entries(TOKEN_PREFIXES) as [HumanTokenKind, string][]).find(
    ([, prefix]) => prefix === parts[0],
  )?.[0];
  if (kind === undefined || (expectedKind !== undefined && kind !== expectedKind)) return null;
  const id = opaqueIdSchema.safeParse(parts[1]);
  return id.success ? Object.freeze({ id: id.data, kind }) : null;
}

export function verifyHumanToken(rawToken: string, storedVerifier?: Buffer): boolean {
  const supplied = hashHumanToken(rawToken);
  const stored = storedVerifier?.length === 32 ? storedVerifier : DUMMY_TOKEN_VERIFIER;
  return timingSafeEqual(supplied, stored) && storedVerifier?.length === 32;
}

export function deriveAuthenticationRateKey(secret: Buffer, scope: string, value: string): Buffer {
  if (secret.length !== 32) throw new Error('Invalid authentication rate key');
  return createHmac('sha256', secret).update(`bastion-auth-rate-v1\0${scope}\0${value}`).digest();
}

export function generateTotpSecret(): Buffer {
  return randomBytes(20);
}

export function encodeBase32(value: Buffer): string {
  let bits = 0;
  let accumulator = 0;
  let encoded = '';
  for (const byte of value) {
    accumulator = (accumulator << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      encoded += BASE32_ALPHABET[(accumulator >>> bits) & 31];
    }
  }
  if (bits > 0) encoded += BASE32_ALPHABET[(accumulator << (5 - bits)) & 31];
  return encoded;
}

export function totpSetupUri(secret: Buffer, normalizedEmail: string): string {
  const label = encodeURIComponent(`Bastion:${normalizedEmail}`);
  const parameters = new URLSearchParams({
    algorithm: 'SHA1',
    digits: '6',
    issuer: 'Bastion',
    period: '30',
    secret: encodeBase32(secret),
  });
  return `otpauth://totp/${label}?${parameters.toString()}`;
}

export function totpStep(now: Date): number {
  return Math.floor(now.getTime() / 30_000);
}

export function totpCode(secret: Buffer, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', secret).update(counter).digest();
  const offset = (digest[19] ?? 0) & 0x0f;
  const binary =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    ((digest[offset + 1] ?? 0) << 16) |
    ((digest[offset + 2] ?? 0) << 8) |
    (digest[offset + 3] ?? 0);
  return String(binary % 1_000_000).padStart(6, '0');
}

export function verifyTotpCode(
  secret: Buffer,
  code: string,
  now: Date,
  lastAcceptedStep: number | null,
): number | null {
  if (!TOTP_CODE_PATTERN.test(code)) return null;
  const currentStep = totpStep(now);
  for (const step of [currentStep - 1, currentStep, currentStep + 1]) {
    const expected = Buffer.from(totpCode(secret, step));
    const supplied = Buffer.from(code);
    if (expected.length === supplied.length && timingSafeEqual(expected, supplied)) {
      return lastAcceptedStep !== null && step <= lastAcceptedStep ? null : step;
    }
  }
  return null;
}

export function encryptTotpSecret(
  secret: Buffer,
  key: MfaEncryptionKey,
  userId: string,
): EncryptedTotpSecret {
  if (key.key.length !== 32) throw new Error('Invalid MFA encryption key');
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key.key, nonce);
  cipher.setAAD(Buffer.from(`bastion-mfa-v1\0${userId}`));
  const ciphertext = Buffer.concat([cipher.update(secret), cipher.final()]);
  return Object.freeze({
    authenticationTag: cipher.getAuthTag(),
    ciphertext,
    keyId: key.id,
    nonce,
    version: 1,
  });
}

export function decryptTotpSecret(
  envelope: EncryptedTotpSecret,
  key: MfaEncryptionKey,
  userId: string,
): Buffer {
  if (envelope.version !== 1 || key.id !== envelope.keyId || key.key.length !== 32) {
    throw new Error('Invalid MFA encryption envelope');
  }
  const decipher = createDecipheriv('aes-256-gcm', key.key, envelope.nonce);
  decipher.setAAD(Buffer.from(`bastion-mfa-v1\0${userId}`));
  decipher.setAuthTag(envelope.authenticationTag);
  return Buffer.concat([decipher.update(envelope.ciphertext), decipher.final()]);
}

export function generateRecoveryCodes(count = 10): readonly string[] {
  if (!Number.isInteger(count) || count < 1 || count > 20) throw new Error('Invalid code count');
  return Object.freeze(
    Array.from({ length: count }, () => {
      const value = encodeBase32(randomBytes(16));
      return `${value.slice(0, 13)}-${value.slice(13, 26)}`;
    }),
  );
}

export function hashRecoveryCode(code: string): Buffer {
  return createHash('sha256').update(`bastion-recovery-v1\0${code}`).digest();
}

export function isRecoveryCode(value: string): boolean {
  return RECOVERY_CODE_PATTERN.test(value);
}

export function safeClientLabel(userAgent: string | null): string {
  if (userAgent === null) return 'Unknown client';
  const bounded = userAgent.slice(0, 512);
  const browser = /Edg\//u.test(bounded)
    ? 'Edge'
    : /Firefox\//u.test(bounded)
      ? 'Firefox'
      : /Chrome\//u.test(bounded)
        ? 'Chrome'
        : /Safari\//u.test(bounded)
          ? 'Safari'
          : 'Other browser';
  const device = /Mobile|Android|iPhone|iPad/u.test(bounded) ? 'mobile' : 'desktop';
  return `${browser} on ${device}`;
}
