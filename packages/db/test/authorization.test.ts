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
  function contextAtCanonicalBytes(target: number): Record<string, string> {
    const context = Object.fromEntries(
      Array.from({ length: 15 }, (_, index) => [
        `key${String(index).padStart(2, '0')}`,
        'x'.repeat(256),
      ]),
    );
    for (let length = 0; length <= 256; length += 1) {
      const candidate = { ...context, key15: 'x'.repeat(length) };
      if (Buffer.byteLength(JSON.stringify(candidate), 'utf8') === target) return candidate;
    }
    throw new Error('Unable to construct an exact approval-context boundary');
  }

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

  it('accepts only bounded flat approval context and includes it in request equality', () => {
    const atLimit = Object.fromEntries(
      Array.from({ length: 16 }, (_, index) => [`field_${String(index)}`, index]),
    );
    const accepted = validateAuthorizationRequest({
      action: 'create',
      approvalContext: atLimit,
      schemaVersion: 1,
      tool: 'invoice_payment',
    });
    expect(accepted?.approvalContext).toEqual(atLimit);

    for (const rejected of [
      { ...atLimit, field_16: true },
      { nested: { secret: 'not-allowed' } },
      { list: ['not-allowed'] },
      { constructor: 'not-allowed' },
      { value: Number.POSITIVE_INFINITY },
      { value: 'x'.repeat(257) },
    ]) {
      expect(
        validateAuthorizationRequest({
          action: 'create',
          approvalContext: rejected,
          schemaVersion: 1,
          tool: 'invoice_payment',
        }),
      ).toBeNull();
    }

    if (accepted === null) return;
    const changed = validateAuthorizationRequest({
      ...accepted,
      approvalContext: { ...atLimit, field_0: 99 },
    });
    expect(changed).not.toBeNull();
    if (changed !== null) {
      expect(authorizationRequestHash(accepted, identity)).not.toEqual(
        authorizationRequestHash(changed, identity),
      );
    }
  });

  it('rejects duplicate or malformed approval context without echoing submitted data', () => {
    const duplicate =
      '{"schemaVersion":1,"tool":"invoice_payment","action":"create","approvalContext":{"vendor":"first","vendor":"sentinel-second"}}';
    expect(parseAuthorizationRequestBody(Buffer.from(duplicate))).toBeNull();
    expect(
      parseAuthorizationRequestBody(
        Buffer.from(
          '{"schemaVersion":1,"tool":"invoice_payment","action":"create","approvalContext":{"url":"https://example.test/path","html":"<script>sentinel</script>"}}',
        ),
      ),
    ).not.toBeNull();
    expect(parseAuthorizationRequestBody(Uint8Array.from([0xc3, 0x28]))).toBeNull();
  });

  it('accepts exactly 4 KiB of canonical context and rejects one byte beyond', () => {
    const atLimit = contextAtCanonicalBytes(4 * 1_024);
    const beyond = { ...atLimit, key15: `${atLimit.key15}x` };
    expect(
      validateAuthorizationRequest({
        action: 'create',
        approvalContext: atLimit,
        schemaVersion: 1,
        tool: 'invoice_payment',
      }),
    ).not.toBeNull();
    expect(
      validateAuthorizationRequest({
        action: 'create',
        approvalContext: beyond,
        schemaVersion: 1,
        tool: 'invoice_payment',
      }),
    ).toBeNull();
  });
});
