import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  MAX_CONDITIONS_PER_RULE,
  MAX_POLICY_DOCUMENT_BYTES,
  MAX_RULES_PER_POLICY,
  parseBoundedPolicyJson,
  PolicyJsonError,
  validatePolicyDocument,
  validateTrustedPolicyInput,
} from '../src/index.js';

const condition = { operator: 'eq', path: 'attributes.currency', value: 'USD' } as const;

function rule(overrides: Record<string, unknown> = {}) {
  return {
    conditions: [condition],
    effect: 'allow',
    key: 'allow-payment',
    match: { actions: ['create_payment'], tools: ['payments'] },
    reasonCode: 'PAYMENT_ALLOWED',
    ...overrides,
  };
}

describe('policy document validation', () => {
  it('accepts the bounded versioned declarative format and freezes it', () => {
    const result = validatePolicyDocument({ rules: [rule()], schemaVersion: 1 });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(Object.isFrozen(result.data)).toBe(true);
    expect(Object.isFrozen(result.data.rules)).toBe(true);
  });

  it('rejects accessor-backed policy input without executing customer code', () => {
    const document = {
      get rules() {
        throw new Error('must not execute');
      },
      schemaVersion: 1,
    };
    expect(() => validatePolicyDocument(document)).not.toThrow();
    expect(validatePolicyDocument(document).success).toBe(false);
  });

  it.each([
    { rules: [], schemaVersion: 2 },
    { rules: [rule({ effect: 'require_approval' })], schemaVersion: 1 },
    { rules: [rule({ reasonCode: 'not-normalized' })], schemaVersion: 1 },
    { rules: [rule({ match: { actions: ['*'], tools: ['payments'] } })], schemaVersion: 1 },
    { rules: [rule({ extra: 'rejected' })], schemaVersion: 1 },
    {
      rules: [rule({ conditions: [{ operator: 'eq', path: 'organizationId', value: 'x' }] })],
      schemaVersion: 1,
    },
    {
      rules: [rule({ conditions: [{ operator: 'gt', path: 'attributes.amount', value: '10' }] })],
      schemaVersion: 1,
    },
    {
      rules: [
        rule({ conditions: [{ operator: 'exists', path: 'attributes.amount', value: true }] }),
      ],
      schemaVersion: 1,
    },
    {
      rules: [
        rule({ conditions: [{ operator: 'in', path: 'attributes.amount', value: [1, '1'] }] }),
      ],
      schemaVersion: 1,
    },
    {
      rules: [rule({ conditions: [{ operator: 'in', path: 'attributes.amount', value: [[1]] }] })],
      schemaVersion: 1,
    },
  ])('rejects unsupported or ambiguous policy shape %#', (document) => {
    expect(validatePolicyDocument(document).success).toBe(false);
  });

  it('rejects duplicate keys and configured match values', () => {
    expect(
      validatePolicyDocument({ rules: [rule(), rule({ effect: 'deny' })], schemaVersion: 1 })
        .success,
    ).toBe(false);
    expect(
      validatePolicyDocument({
        rules: [rule({ match: { actions: ['create_payment'], tools: ['payments', 'payments'] } })],
        schemaVersion: 1,
      }).success,
    ).toBe(false);
  });

  it('enforces rule, condition, and document byte limits', () => {
    expect(
      validatePolicyDocument({
        rules: Array.from({ length: MAX_RULES_PER_POLICY + 1 }, (_, index) =>
          rule({ key: `rule-${index}` }),
        ),
        schemaVersion: 1,
      }).success,
    ).toBe(false);
    expect(
      validatePolicyDocument({
        rules: [
          rule({
            conditions: Array.from({ length: MAX_CONDITIONS_PER_RULE + 1 }, () => condition),
          }),
        ],
        schemaVersion: 1,
      }).success,
    ).toBe(false);
    expect(() => parseBoundedPolicyJson(`"${'x'.repeat(MAX_POLICY_DOCUMENT_BYTES)}"`)).toThrow(
      PolicyJsonError,
    );
  });

  it('rejects duplicate JSON object keys before JSON.parse can discard them', () => {
    expect(() => parseBoundedPolicyJson('{"schemaVersion":1,"rules":[],"rules":[]}')).toThrowError(
      expect.objectContaining({ code: 'duplicate_key' }),
    );
    expect(() => parseBoundedPolicyJson('{"schemaVersion":1,,"rules":[]}')).toThrowError(
      expect.objectContaining({ code: 'invalid_json' }),
    );
  });

  it('rejects deeply nested JSON before recursive parsing can exhaust the stack', () => {
    const deeplyNested = `${'['.repeat(18)}null${']'.repeat(18)}`;
    expect(() => parseBoundedPolicyJson(deeplyNested)).toThrowError(
      expect.objectContaining({ code: 'invalid_json' }),
    );
  });

  it('rejects dangerous, excessive, non-finite, nested-array, and inherited attributes', () => {
    const base = {
      action: 'create_payment',
      agentId: randomUUID(),
      environmentId: randomUUID(),
      organizationId: randomUUID(),
      tool: 'payments',
    };
    expect(
      validateTrustedPolicyInput({
        ...base,
        attributes: JSON.parse('{"__proto__":{"polluted":true}}') as unknown,
      }),
    ).toBeNull();
    expect(
      validateTrustedPolicyInput({ ...base, attributes: { amount: Number.POSITIVE_INFINITY } }),
    ).toBeNull();
    expect(
      validateTrustedPolicyInput({ ...base, attributes: { labels: [['nested']] } }),
    ).toBeNull();
    expect(
      validateTrustedPolicyInput({ ...base, attributes: Object.create({ inherited: true }) }),
    ).toBeNull();
    const getterInput = {
      ...base,
      get attributes() {
        throw new Error('must not execute');
      },
    };
    expect(() => validateTrustedPolicyInput(getterInput)).not.toThrow();
    expect(validateTrustedPolicyInput(getterInput)).toBeNull();
  });
});
