import { describe, expect, it } from 'vitest';

import { executionResultRequestSchema } from '@bastion/shared';

import {
  executionResultRequestHash,
  executionStartRequestHash,
  MAX_EXECUTION_RESULT_BODY_BYTES,
  MAX_EXECUTION_START_BODY_BYTES,
  parseExecutionResultBody,
  parseExecutionStartBody,
  validateStoredExecutionMetadata,
} from '../src/executions.js';

const identity = {
  agentId: '00000000-0000-4000-8000-000000000003',
  environmentId: '00000000-0000-4000-8000-000000000002',
  organizationId: '00000000-0000-4000-8000-000000000001',
};
const decisionId = '00000000-0000-4000-8000-000000000004';

function bytes(value: string): Buffer {
  return Buffer.from(value, 'utf8');
}

describe('execution request parsing', () => {
  it('normalizes a bounded start request and produces a stable credential-independent hash', () => {
    const request = parseExecutionStartBody(
      bytes(
        JSON.stringify({
          authorizationDecisionId: decisionId,
          externalReference: '  invoice-é  '.normalize('NFD'),
          schemaVersion: 1,
        }),
      ),
    );
    expect(request).toEqual({
      authorizationDecisionId: decisionId,
      externalReference: 'invoice-é',
      schemaVersion: 1,
    });
    expect(executionStartRequestHash(request!, identity)).toHaveLength(32);
    expect(executionStartRequestHash(request!, identity)).toEqual(
      executionStartRequestHash(request!, { ...identity }),
    );
  });

  it('rejects duplicate keys, controls, empty references, trailing data, and malformed UTF-8', () => {
    expect(
      parseExecutionStartBody(
        bytes(`{"schemaVersion":1,"authorizationDecisionId":"${decisionId}","schemaVersion":1}`),
      ),
    ).toBeNull();
    expect(
      parseExecutionStartBody(
        bytes(
          JSON.stringify({
            authorizationDecisionId: decisionId,
            externalReference: ' ',
            schemaVersion: 1,
          }),
        ),
      ),
    ).toBeNull();
    expect(parseExecutionStartBody(bytes('{}{}'))).toBeNull();
    expect(parseExecutionStartBody(Buffer.from([0xc3, 0x28]))).toBeNull();
    expect(parseExecutionStartBody(new Uint8Array(MAX_EXECUTION_START_BODY_BYTES + 1))).toBeNull();
  });

  it('accepts safe flat result metadata and normalizes an empty object away', () => {
    expect(
      parseExecutionResultBody(
        bytes(
          JSON.stringify({
            outcome: 'succeeded',
            resultCode: 'PAYMENT_RECORDED',
            resultMetadata: { attempts: 1, confirmed: true, note: 'synthetic', value: null },
            schemaVersion: 1,
          }),
        ),
      ),
    ).toEqual({
      outcome: 'succeeded',
      resultCode: 'PAYMENT_RECORDED',
      resultMetadata: { attempts: 1, confirmed: true, note: 'synthetic', value: null },
      schemaVersion: 1,
    });
    expect(
      parseExecutionResultBody(
        bytes(JSON.stringify({ outcome: 'failed', resultMetadata: {}, schemaVersion: 1 })),
      ),
    ).toEqual({ outcome: 'failed', schemaVersion: 1 });
  });

  it('accepts the documented resultMetadata contract and rejects the metadata alias', () => {
    const documented = {
      outcome: 'succeeded',
      resultCode: 'PAYMENT_SIMULATED',
      resultMetadata: { attempt: 1, sandbox: true },
      schemaVersion: 1,
    };
    expect(executionResultRequestSchema.safeParse(documented).success).toBe(true);
    expect(parseExecutionResultBody(bytes(JSON.stringify(documented)))).toEqual(documented);
    const unsupportedAlias = {
      outcome: 'succeeded',
      resultCode: 'PAYMENT_SIMULATED',
      metadata: { attempt: 1, sandbox: true },
      schemaVersion: 1,
    };
    expect(executionResultRequestSchema.safeParse(unsupportedAlias).success).toBe(false);
    expect(parseExecutionResultBody(bytes(JSON.stringify(unsupportedAlias)))).toBeNull();
  });

  it('rejects nested, oversized, dangerous, noncanonical, and unsafe metadata', () => {
    for (const resultMetadata of [
      { nested: { value: true } },
      { array: [] },
      { unsafe: Number.MAX_SAFE_INTEGER + 1 },
      Object.fromEntries(Array.from({ length: 17 }, (_, index) => [`k${index}`, index])),
      { key: 'x'.repeat(257) },
    ]) {
      expect(
        parseExecutionResultBody(
          bytes(JSON.stringify({ outcome: 'failed', resultMetadata, schemaVersion: 1 })),
        ),
      ).toBeNull();
    }
    expect(
      parseExecutionResultBody(
        bytes(JSON.stringify({ outcome: 'failed', resultCode: 'lowercase', schemaVersion: 1 })),
      ),
    ).toBeNull();
    expect(
      parseExecutionResultBody(new Uint8Array(MAX_EXECUTION_RESULT_BODY_BYTES + 1)),
    ).toBeNull();
  });

  it('rejects programmatic prototypes, accessors, cycles, and dangerous keys', () => {
    const polluted = Object.create({ inherited: true }) as Record<string, unknown>;
    polluted.safe = true;
    expect(validateStoredExecutionMetadata(polluted)).toBeNull();
    const accessor: Record<string, unknown> = {};
    Object.defineProperty(accessor, 'secret', { enumerable: true, get: () => 'value' });
    expect(validateStoredExecutionMetadata(accessor)).toBeNull();
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    expect(validateStoredExecutionMetadata(cycle)).toBeNull();
    const dangerous = Object.create(null) as Record<string, unknown>;
    Object.defineProperty(dangerous, '__proto__', { enumerable: true, value: 'unsafe' });
    expect(validateStoredExecutionMetadata(dangerous)).toBeNull();
  });

  it('binds result hashes to execution, payload, and trusted tenant identity', () => {
    const request = { outcome: 'succeeded' as const, schemaVersion: 1 as const };
    const first = executionResultRequestHash(decisionId, request, identity);
    expect(first).toHaveLength(32);
    expect(first).not.toEqual(
      executionResultRequestHash('00000000-0000-4000-8000-000000000005', request, identity),
    );
    expect(first).not.toEqual(
      executionResultRequestHash(decisionId, { outcome: 'failed', schemaVersion: 1 }, identity),
    );
  });
});
