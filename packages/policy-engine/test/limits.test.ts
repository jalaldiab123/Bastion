import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  evaluatePolicyVersions,
  MAX_ACTIVE_POLICY_VERSIONS,
  MAX_ATTRIBUTE_ARRAY_LENGTH,
  MAX_ATTRIBUTE_DEPTH,
  MAX_ATTRIBUTE_KEY_CHARACTERS,
  MAX_ATTRIBUTE_PROPERTIES,
  MAX_COMPARISON_ARRAY_ENTRIES,
  MAX_CONDITION_PATH_CHARACTERS,
  MAX_CONDITION_PATH_SEGMENTS,
  MAX_CONDITIONS_PER_RULE,
  MAX_MATCH_LIST_ENTRIES,
  MAX_POLICY_DESCRIPTION_CHARACTERS,
  MAX_POLICY_DOCUMENT_BYTES,
  MAX_RULES_PER_POLICY,
  MAX_SCALAR_STRING_CHARACTERS,
  MAX_SIMULATION_ATTRIBUTES_BYTES,
  parseBoundedPolicyJson,
  validatePolicyDocument,
  validateTrustedPolicyInput,
  type ActivePolicyVersion,
} from '../src/index.js';

const organizationId = randomUUID();
const environmentId = randomUUID();
const agentId = randomUUID();

function condition(overrides: Record<string, unknown> = {}) {
  return { operator: 'eq', path: 'attributes.value', value: true, ...overrides };
}

function rule(index = 0, overrides: Record<string, unknown> = {}) {
  return {
    conditions: [condition()],
    effect: 'allow',
    key: `rule-${index}`,
    match: { actions: ['create'], tools: ['payments'] },
    reasonCode: `RULE_${index}`,
    ...overrides,
  };
}

function document(rules: readonly unknown[]) {
  return { rules, schemaVersion: 1 };
}

function trustedInput(attributes: Record<string, unknown>) {
  return { action: 'create', agentId, attributes, environmentId, organizationId, tool: 'payments' };
}

function activeVersion(index: number): ActivePolicyVersion {
  return {
    document: document([]),
    environmentId,
    organizationId,
    policyId: randomUUID(),
    policyKey: `policy-${index}`,
    versionNumber: 1,
  };
}

function nestedAttributes(depth: number): Record<string, unknown> {
  let value: unknown = true;
  for (let index = depth; index > 0; index -= 1) value = { [`level${index}`]: value };
  return value as Record<string, unknown>;
}

function exactPath(): string {
  const segments = Array.from({ length: MAX_CONDITION_PATH_SEGMENTS }, (_, index) =>
    index === 0 ? `a${'x'.repeat(39)}` : `b${index}${'x'.repeat(8)}`,
  );
  const prefix = 'attributes.';
  const current = `${prefix}${segments.join('.')}`;
  const adjustment = MAX_CONDITION_PATH_CHARACTERS - current.length;
  segments[0] = `${segments[0]}${'x'.repeat(adjustment)}`;
  return `${prefix}${segments.join('.')}`;
}

describe('policy language exact limits', () => {
  it('accepts the active-version limit and rejects one beyond it', () => {
    expect(() =>
      evaluatePolicyVersions(
        trustedInput({}),
        Array.from({ length: MAX_ACTIVE_POLICY_VERSIONS }, (_, index) => activeVersion(index)),
      ),
    ).not.toThrow();
    expect(() =>
      evaluatePolicyVersions(
        trustedInput({}),
        Array.from({ length: MAX_ACTIVE_POLICY_VERSIONS + 1 }, (_, index) => activeVersion(index)),
      ),
    ).toThrowError(expect.objectContaining({ code: 'invalid_evaluation_input' }));
  });

  it('pins rule, condition, match-list, and comparison-list limits', () => {
    expect(
      validatePolicyDocument(
        document(Array.from({ length: MAX_RULES_PER_POLICY }, (_, index) => rule(index))),
      ).success,
    ).toBe(true);
    expect(
      validatePolicyDocument(
        document(Array.from({ length: MAX_RULES_PER_POLICY + 1 }, (_, index) => rule(index))),
      ).success,
    ).toBe(false);

    for (const [count, success] of [
      [MAX_CONDITIONS_PER_RULE, true],
      [MAX_CONDITIONS_PER_RULE + 1, false],
    ] as const) {
      expect(
        validatePolicyDocument(
          document([rule(0, { conditions: Array.from({ length: count }, () => condition()) })]),
        ).success,
      ).toBe(success);
    }

    for (const [count, success] of [
      [MAX_MATCH_LIST_ENTRIES, true],
      [MAX_MATCH_LIST_ENTRIES + 1, false],
    ] as const) {
      expect(
        validatePolicyDocument(
          document([
            rule(0, {
              match: {
                actions: ['create'],
                tools: Array.from({ length: count }, (_, index) => `tool-${index}`),
              },
            }),
          ]),
        ).success,
      ).toBe(success);
    }

    for (const [count, success] of [
      [MAX_COMPARISON_ARRAY_ENTRIES, true],
      [MAX_COMPARISON_ARRAY_ENTRIES + 1, false],
    ] as const) {
      expect(
        validatePolicyDocument(
          document([
            rule(0, {
              conditions: [
                condition({
                  operator: 'in',
                  value: Array.from({ length: count }, (_, index) => index),
                }),
              ],
            }),
          ]),
        ).success,
      ).toBe(success);
    }
  });

  it('pins submitted policy and simulation JSON byte limits', () => {
    for (const maximum of [MAX_POLICY_DOCUMENT_BYTES, MAX_SIMULATION_ATTRIBUTES_BYTES]) {
      const exact = `"${'x'.repeat(maximum - 2)}"`;
      expect(Buffer.byteLength(exact)).toBe(maximum);
      expect(() => parseBoundedPolicyJson(exact, maximum)).not.toThrow();
      expect(() => parseBoundedPolicyJson(`${exact} `, maximum)).toThrowError(
        expect.objectContaining({ code: 'oversized_json' }),
      );
    }
  });

  it('pins attribute property, depth, array, key, and scalar-string limits', () => {
    const exactProperties = Object.fromEntries(
      Array.from({ length: MAX_ATTRIBUTE_PROPERTIES }, (_, index) => [`p${index}`, true]),
    );
    expect(validateTrustedPolicyInput(trustedInput(exactProperties))).not.toBeNull();
    expect(
      validateTrustedPolicyInput(trustedInput({ ...exactProperties, overflow: true })),
    ).toBeNull();

    expect(
      validateTrustedPolicyInput(trustedInput(nestedAttributes(MAX_ATTRIBUTE_DEPTH))),
    ).not.toBeNull();
    expect(
      validateTrustedPolicyInput(trustedInput(nestedAttributes(MAX_ATTRIBUTE_DEPTH + 1))),
    ).toBeNull();

    expect(
      validateTrustedPolicyInput(
        trustedInput({ values: Array.from({ length: MAX_ATTRIBUTE_ARRAY_LENGTH }, () => true) }),
      ),
    ).not.toBeNull();
    expect(
      validateTrustedPolicyInput(
        trustedInput({
          values: Array.from({ length: MAX_ATTRIBUTE_ARRAY_LENGTH + 1 }, () => true),
        }),
      ),
    ).toBeNull();

    expect(
      validateTrustedPolicyInput(
        trustedInput({ [`a${'x'.repeat(MAX_ATTRIBUTE_KEY_CHARACTERS - 1)}`]: true }),
      ),
    ).not.toBeNull();
    expect(
      validateTrustedPolicyInput(
        trustedInput({ [`a${'x'.repeat(MAX_ATTRIBUTE_KEY_CHARACTERS)}`]: true }),
      ),
    ).toBeNull();

    expect(
      validateTrustedPolicyInput(trustedInput({ value: 'x'.repeat(MAX_SCALAR_STRING_CHARACTERS) })),
    ).not.toBeNull();
    expect(
      validateTrustedPolicyInput(
        trustedInput({ value: 'x'.repeat(MAX_SCALAR_STRING_CHARACTERS + 1) }),
      ),
    ).toBeNull();
  });

  it('pins condition path segment/length and description limits', () => {
    const path = exactPath();
    expect(path).toHaveLength(MAX_CONDITION_PATH_CHARACTERS);
    expect(
      validatePolicyDocument(document([rule(0, { conditions: [condition({ path })] })])).success,
    ).toBe(true);
    expect(
      validatePolicyDocument(document([rule(0, { conditions: [condition({ path: `${path}x` })] })]))
        .success,
    ).toBe(false);

    const segmentPath = `attributes.${Array.from(
      { length: MAX_CONDITION_PATH_SEGMENTS },
      (_, index) => `s${index}`,
    ).join('.')}`;
    expect(
      validatePolicyDocument(
        document([rule(0, { conditions: [condition({ path: segmentPath })] })]),
      ).success,
    ).toBe(true);
    expect(
      validatePolicyDocument(
        document([rule(0, { conditions: [condition({ path: `${segmentPath}.overflow` })] })]),
      ).success,
    ).toBe(false);

    expect(
      validatePolicyDocument(
        document([rule(0, { description: 'x'.repeat(MAX_POLICY_DESCRIPTION_CHARACTERS) })]),
      ).success,
    ).toBe(true);
    expect(
      validatePolicyDocument(
        document([rule(0, { description: 'x'.repeat(MAX_POLICY_DESCRIPTION_CHARACTERS + 1) })]),
      ).success,
    ).toBe(false);
  });
});

describe('policy scalar boundaries', () => {
  function scalarVersion(value: unknown): ActivePolicyVersion {
    return {
      ...activeVersion(999),
      document: document([
        rule(0, { conditions: [condition({ path: 'attributes.value', value })] }),
      ]),
    };
  }

  it.each([null, false, true, 0, -0, '', Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER])(
    'matches the exact scalar %j without coercion',
    (value) => {
      expect(evaluatePolicyVersions(trustedInput({ value }), [scalarVersion(value)]).effect).toBe(
        'allow',
      );
    },
  );

  it('rejects unsafe numeric values and direct undefined input', () => {
    for (const value of [
      Number.MAX_SAFE_INTEGER + 1,
      Number.MIN_SAFE_INTEGER - 1,
      Number.POSITIVE_INFINITY,
      Number.NaN,
    ]) {
      expect(
        validatePolicyDocument(document([rule(0, { conditions: [condition({ value })] })])).success,
      ).toBe(false);
      expect(validateTrustedPolicyInput(trustedInput({ value }))).toBeNull();
    }
    expect(validateTrustedPolicyInput(trustedInput({ value: undefined }))).toBeNull();
  });

  it('distinguishes missing, present null, empty arrays, and negative zero deterministically', () => {
    const nullRule = scalarVersion(null);
    expect(evaluatePolicyVersions(trustedInput({ value: null }), [nullRule]).effect).toBe('allow');
    expect(evaluatePolicyVersions(trustedInput({}), [nullRule]).defaulted).toBe(true);
    expect(validateTrustedPolicyInput(trustedInput({ values: [] }))).not.toBeNull();
    expect(
      validatePolicyDocument(
        document([
          rule(0, {
            conditions: [condition({ operator: 'in', value: [] })],
          }),
        ]),
      ).success,
    ).toBe(false);
    expect(evaluatePolicyVersions(trustedInput({ value: -0 }), [scalarVersion(0)]).effect).toBe(
      'allow',
    );
  });
});
