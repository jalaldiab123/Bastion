import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  agentCredentialFromRawHeaders,
  AGENT_CREDENTIAL_SECRET_BYTES,
  AGENT_CREDENTIAL_TOKEN_CHARACTERS,
  hashAgentCredential,
  idempotencyKeyFromRawHeaders,
  issueAgentCredentialToken,
  parseAgentCredential,
  verifyAgentCredentialHash,
} from '../src/index.js';

describe('agent credential primitives', () => {
  it('issues a versioned credential with 256 bits of canonical base64url entropy', () => {
    const issued = issueAgentCredentialToken();
    expect(issued.rawToken).toHaveLength(AGENT_CREDENTIAL_TOKEN_CHARACTERS);
    expect(issued.rawToken).toMatch(/^bst_agent_v1\.[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/u);
    expect(parseAgentCredential(issued.rawToken)).toEqual({ credentialId: issued.credentialId });
    expect(Buffer.from(issued.rawToken.split('.')[2] ?? '', 'base64url')).toHaveLength(
      AGENT_CREDENTIAL_SECRET_BYTES,
    );
    expect(issued.verifier).toEqual(hashAgentCredential(issued.rawToken));
    expect(issued.verifier).toHaveLength(32);
    expect(issued.rawToken).not.toContain(issued.verifier.toString('hex'));
  });

  it('accepts exactly one bounded canonical idempotency key', () => {
    const key = 'request-key-0001';
    expect(idempotencyKeyFromRawHeaders(['Idempotency-Key', key])).toBe(key);
    expect(idempotencyKeyFromRawHeaders([])).toBeNull();
    expect(idempotencyKeyFromRawHeaders(['Idempotency-Key', 'short'])).toBeNull();
    expect(idempotencyKeyFromRawHeaders(['Idempotency-Key', 'contains whitespace'])).toBeNull();
    expect(idempotencyKeyFromRawHeaders(['Idempotency-Key', 'x'.repeat(129)])).toBeNull();
    expect(
      idempotencyKeyFromRawHeaders(['Idempotency-Key', key, 'idempotency-key', 'request-key-0002']),
    ).toBeNull();
  });

  it.each([
    '',
    'bst_agent_v2.00000000-0000-4000-8000-000000000000.secret',
    `bst_agent_v1.${randomUUID()}`,
    `bst_agent_v1.${randomUUID()}.short`,
    `bst_agent_v1.${randomUUID()}.${'a'.repeat(43)}.extra`,
    `bst_agent_v1.${randomUUID().toUpperCase()}.${'a'.repeat(43)}`,
    ` bst_agent_v1.${randomUUID()}.${'a'.repeat(43)}`,
    `bst_agent_v1.${randomUUID()}.${'a'.repeat(42)}=`,
    `bst_agent_v1.${randomUUID()}.${'é'.repeat(43)}`,
    `bst_agent_v1.${randomUUID()}.${'a'.repeat(42)}\n`,
    'x'.repeat(512),
  ])('rejects malformed credential %s', (value) => {
    expect(parseAgentCredential(value)).toBeNull();
  });

  it('accepts exactly one canonical Bearer header and rejects ambiguous alternatives', () => {
    const issued = issueAgentCredentialToken();
    expect(agentCredentialFromRawHeaders(['Authorization', `Bearer ${issued.rawToken}`])).toBe(
      issued.rawToken,
    );
    expect(agentCredentialFromRawHeaders([])).toBeNull();
    expect(
      agentCredentialFromRawHeaders(['Authorization', `bearer ${issued.rawToken}`]),
    ).toBeNull();
    expect(
      agentCredentialFromRawHeaders([
        'Authorization',
        `Bearer ${issued.rawToken}`,
        'authorization',
        `Bearer ${issued.rawToken}`,
      ]),
    ).toBeNull();
    expect(
      agentCredentialFromRawHeaders([
        'Authorization',
        `Bearer ${issued.rawToken}, Bearer ${issued.rawToken}`,
      ]),
    ).toBeNull();
  });

  it('uses equal-length comparisons and a dummy verifier for missing rows', () => {
    const issued = issueAgentCredentialToken();
    const parts = issued.rawToken.split('.');
    const secret = parts[2] ?? '';
    const alteredSecret = `${secret.startsWith('a') ? 'b' : 'a'}${secret.slice(1)}`;
    const alteredToken = `${parts[0]}.${parts[1]}.${alteredSecret}`;
    expect(verifyAgentCredentialHash(issued.rawToken, issued.verifier)).toBe(true);
    expect(verifyAgentCredentialHash(alteredToken, issued.verifier)).toBe(false);
    expect(verifyAgentCredentialHash(issued.rawToken)).toBe(false);
    expect(verifyAgentCredentialHash(issued.rawToken, Buffer.alloc(31))).toBe(false);
  });
});
