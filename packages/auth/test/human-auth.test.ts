import { describe, expect, it } from 'vitest';

import {
  decryptTotpSecret,
  deriveAuthenticationRateKey,
  encryptTotpSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  hashPassword,
  hashRecoveryCode,
  issueHumanToken,
  parseHumanToken,
  passwordNeedsRehash,
  safeClientLabel,
  totpCode,
  validatePassword,
  verifyHumanToken,
  verifyPassword,
  verifyTotpCode,
} from '../src/human-auth.js';

describe('production human authentication primitives', () => {
  it('enforces password boundaries without normalization or truncation', async () => {
    expect(validatePassword('x'.repeat(11))).toBe(false);
    expect(validatePassword('x'.repeat(12))).toBe(true);
    expect(validatePassword('x'.repeat(256))).toBe(true);
    expect(validatePassword('x'.repeat(257))).toBe(false);
    const password = ' twelve chars ';
    const hash = await hashPassword(password);
    expect(hash).toMatch(/^\$argon2id\$/u);
    expect(await verifyPassword(hash, password)).toBe(true);
    expect(await verifyPassword(hash, password.trim())).toBe(false);
    expect(await verifyPassword(hash, `${password}x`)).toBe(false);
    expect(passwordNeedsRehash(hash)).toBe(false);
  });

  it('issues canonical 256-bit verifier-only one-time tokens', () => {
    for (const kind of ['invitation', 'mfa_challenge', 'password_reset', 'verification'] as const) {
      const issued = issueHumanToken(kind);
      expect(issued.verifier).toHaveLength(32);
      expect(parseHumanToken(issued.rawToken, kind)).toEqual({ id: issued.id, kind });
      expect(verifyHumanToken(issued.rawToken, issued.verifier)).toBe(true);
      expect(verifyHumanToken(`${issued.rawToken}x`, issued.verifier)).toBe(false);
      expect(parseHumanToken(` ${issued.rawToken}`, kind)).toBeNull();
      expect(parseHumanToken(issued.rawToken.replaceAll('.', '..'), kind)).toBeNull();
      expect(parseHumanToken(`${issued.rawToken}=`, kind)).toBeNull();
    }
    expect(verifyHumanToken('missing')).toBe(false);
  });

  it('implements RFC 6238 timing, bounded skew, and replay prevention', () => {
    const secret = Buffer.from('12345678901234567890');
    expect(totpCode(secret, 1)).toBe('287082');
    const now = new Date(59_000);
    const acceptedStep = verifyTotpCode(secret, '287082', now, null);
    expect(acceptedStep).toBe(1);
    expect(verifyTotpCode(secret, '287082', now, acceptedStep)).toBeNull();
    expect(verifyTotpCode(secret, '000000', now, null)).toBeNull();
  });

  it('binds AES-GCM MFA envelopes to the exact user and key', () => {
    const key = { id: 'primary', key: Buffer.alloc(32, 7) };
    const secret = generateTotpSecret();
    const envelope = encryptTotpSecret(secret, key, '11111111-1111-4111-8111-111111111111');
    expect(envelope.nonce).toHaveLength(12);
    expect(envelope.authenticationTag).toHaveLength(16);
    expect(decryptTotpSecret(envelope, key, '11111111-1111-4111-8111-111111111111')).toEqual(
      secret,
    );
    expect(() =>
      decryptTotpSecret(envelope, key, '22222222-2222-4222-8222-222222222222'),
    ).toThrow();
    expect(() =>
      decryptTotpSecret(
        envelope,
        { id: 'other', key: key.key },
        '11111111-1111-4111-8111-111111111111',
      ),
    ).toThrow();
  });

  it('generates one-time recovery material and fixed privacy digests', () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(codes.length);
    for (const code of codes) {
      expect(code).toMatch(/^[A-Z2-7]{13}-[A-Z2-7]{13}$/u);
      expect(hashRecoveryCode(code)).toHaveLength(32);
    }
  });

  it('domain-separates rate keys and derives only bounded client labels', () => {
    const secret = Buffer.alloc(32, 9);
    expect(deriveAuthenticationRateKey(secret, 'account', 'user@example.test')).toHaveLength(32);
    expect(deriveAuthenticationRateKey(secret, 'account', 'value')).not.toEqual(
      deriveAuthenticationRateKey(secret, 'network', 'value'),
    );
    expect(safeClientLabel(null)).toBe('Unknown client');
    expect(safeClientLabel('Mozilla/5.0 Chrome/120 Mobile')).toBe('Chrome on mobile');
    expect(safeClientLabel('Mozilla/5.0 Firefox/120')).toBe('Firefox on desktop');
  });
});
