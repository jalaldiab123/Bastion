import { describe, expect, it } from 'vitest';

import {
  authorizationRequestHash,
  parseAuthorizationRequestBody,
  validateAuthorizationRequest,
} from '../src/index.js';

const identity = {
  agentId: '00000000-0000-4000-8000-000000000003',
  environmentId: '00000000-0000-4000-8000-000000000002',
  organizationId: '00000000-0000-4000-8000-000000000001',
};

describe('authorization request validation', () => {
  it('accepts a strict bounded request and applies an empty attribute default', () => {
    expect(
      parseAuthorizationRequestBody(
        Buffer.from('{"schemaVersion":1,"tool":"invoice_payment","action":"create"}'),
      ),
    ).toEqual({
      action: 'create',
      attributes: {},
      schemaVersion: 1,
      tool: 'invoice_payment',
    });
  });

  it.each([
    '{"schemaVersion":1,"tool":"invoice_payment","tool":"other","action":"create"}',
    '{"schemaVersion":1,"tool":"invoice_payment","action":"create","agentId":"00000000-0000-4000-8000-000000000003"}',
    '{"schemaVersion":2,"tool":"invoice_payment","action":"create"}',
    '{"schemaVersion":1,"tool":"Invoice Payment","action":"create"}',
    '{"schemaVersion":1,"tool":"invoice_payment","action":"create","attributes":{"__proto__":true}}',
  ])('rejects unsafe JSON input', (body) => {
    expect(parseAuthorizationRequestBody(Buffer.from(body))).toBeNull();
  });

  it('rejects malformed UTF-8 and programmatic cycles or accessors', () => {
    expect(parseAuthorizationRequestBody(Uint8Array.from([0xc3, 0x28]))).toBeNull();
    const cyclic: Record<string, unknown> = {
      action: 'create',
      schemaVersion: 1,
      tool: 'invoice_payment',
    };
    cyclic.attributes = cyclic;
    expect(validateAuthorizationRequest(cyclic)).toBeNull();

    const accessor = { action: 'create', schemaVersion: 1, tool: 'invoice_payment' };
    Object.defineProperty(accessor, 'attributes', { enumerable: true, get: () => ({ amount: 1 }) });
    expect(validateAuthorizationRequest(accessor)).toBeNull();
  });

  it('hashes canonical object ordering but preserves value types and array order', () => {
    const first = validateAuthorizationRequest({
      action: 'create',
      attributes: { amount: 1, labels: ['a', 'b'] },
      schemaVersion: 1,
      tool: 'invoice_payment',
    });
    const reordered = validateAuthorizationRequest({
      action: 'create',
      attributes: { labels: ['a', 'b'], amount: 1 },
      schemaVersion: 1,
      tool: 'invoice_payment',
    });
    const changed = validateAuthorizationRequest({
      action: 'create',
      attributes: { amount: 1, labels: ['b', 'a'] },
      schemaVersion: 1,
      tool: 'invoice_payment',
    });
    expect(first).not.toBeNull();
    expect(reordered).not.toBeNull();
    expect(changed).not.toBeNull();
    if (first === null || reordered === null || changed === null) return;
    expect(authorizationRequestHash(first, identity)).toEqual(
      authorizationRequestHash(reordered, identity),
    );
    const identityWithCredentialMetadata = {
      ...identity,
      credentialId: '00000000-0000-4000-8000-000000000004',
      credentialPublicPrefix: 'safe-prefix',
    };
    expect(authorizationRequestHash(first, identity)).toEqual(
      authorizationRequestHash(first, identityWithCredentialMetadata),
    );
    expect(authorizationRequestHash(first, identity)).not.toEqual(
      authorizationRequestHash(changed, identity),
    );
  });
});
