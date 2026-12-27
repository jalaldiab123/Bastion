import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { evaluatePolicyVersions, type ActivePolicyVersion } from '../src/index.js';

const organizationId = randomUUID();
const environmentId = randomUUID();
const agentId = randomUUID();

const input = {
  action: 'create_payment',
  agentId,
  attributes: {
    amount: 2_000,
    approved: true,
    currency: 'USD',
    nullable: null,
    vendor: { status: 'approved' },
  },
  environmentId,
  organizationId,
  resourceType: 'invoice',
  tool: 'payments',
};

function version(
  policyKey: string,
  effect: 'allow' | 'approval_required' | 'deny',
  conditions: readonly Record<string, unknown>[],
  overrides: Partial<ActivePolicyVersion> = {},
): ActivePolicyVersion {
  return {
    document: {
      rules: [
        {
          conditions,
          effect,
          key: `${policyKey}-rule`,
          match: {
            actions: ['create_payment'],
            agentIds: [],
            resourceTypes: ['invoice'],
            tools: ['payments'],
          },
          reasonCode: `${effect.toUpperCase()}_REASON`,
        },
      ],
      schemaVersion: 1,
    },
    environmentId,
    organizationId,
    policyId: randomUUID(),
    policyKey,
    versionNumber: 1,
    ...overrides,
  };
}

describe('deterministic policy evaluation', () => {
  it.each([
    ['eq', 'attributes.currency', 'USD', true],
    ['neq', 'attributes.currency', 'EUR', true],
    ['in', 'attributes.currency', ['EUR', 'USD'], true],
    ['not_in', 'attributes.currency', ['EUR'], true],
    ['lt', 'attributes.amount', 3_000, true],
    ['lte', 'attributes.amount', 2_000, true],
    ['gt', 'attributes.amount', 1_000, true],
    ['gte', 'attributes.amount', 2_000, true],
    ['integer', 'attributes.amount', undefined, true],
    ['not_integer', 'attributes.amount', undefined, false],
    ['exists', 'attributes.nullable', undefined, true],
    ['not_exists', 'attributes.missing', undefined, true],
    ['eq', 'attributes.amount', '2000', false],
    ['neq', 'attributes.missing', 'anything', false],
  ])('implements %s without coercion', (operator, path, value, matches) => {
    const condition = value === undefined ? { operator, path } : { operator, path, value };
    const result = evaluatePolicyVersions(input, [version('operator-test', 'allow', [condition])]);
    expect(result.effect).toBe(matches ? 'allow' : 'deny');
    expect(result.defaulted).toBe(!matches);
  });

  it('requires exact scope and logical AND across conditions', () => {
    const scoped = version('scope-test', 'allow', [
      { operator: 'eq', path: 'attributes.currency', value: 'USD' },
      { operator: 'eq', path: 'attributes.approved', value: true },
    ]);
    expect(evaluatePolicyVersions(input, [scoped]).effect).toBe('allow');
    expect(evaluatePolicyVersions({ ...input, action: 'delete_payment' }, [scoped]).defaulted).toBe(
      true,
    );
    expect(
      evaluatePolicyVersions({ ...input, agentId: randomUUID() }, [
        version('agent-test', 'allow', [], {
          document: {
            schemaVersion: 1,
            rules: [
              {
                conditions: [],
                effect: 'allow',
                key: 'agent-rule',
                match: {
                  actions: ['create_payment'],
                  agentIds: [agentId],
                  tools: ['payments'],
                },
                reasonCode: 'AGENT_ALLOWED',
              },
            ],
          },
        }),
      ]).defaulted,
    ).toBe(true);
  });

  it('applies precedence, evaluates every rule, and orders evidence deterministically', () => {
    const policies = [
      version('z-allow', 'allow', []),
      version('a-approval', 'approval_required', []),
      version('m-deny', 'deny', []),
    ];
    const forward = evaluatePolicyVersions(input, policies);
    const reverse = evaluatePolicyVersions(input, [...policies].reverse());
    expect(forward).toEqual(reverse);
    expect(forward.effect).toBe('deny');
    expect(forward.reasonCode).toBe('DENY_REASON');
    expect(forward.matchedRules.map((item) => item.policyKey)).toEqual([
      'a-approval',
      'm-deny',
      'z-allow',
    ]);
  });

  it('selects the winning reason stably and does not mutate input', () => {
    const snapshot = structuredClone(input);
    const policies = [version('z-deny', 'deny', []), version('a-deny', 'deny', [])];
    const result = evaluatePolicyVersions(input, policies);
    expect(result.reasonCode).toBe('DENY_REASON');
    expect(result.matchedRules[0]?.policyKey).toBe('a-deny');
    expect(input).toEqual(snapshot);
    expect(evaluatePolicyVersions(input, policies)).toEqual(result);
  });

  it('returns explicit default deny when no rule matches', () => {
    expect(evaluatePolicyVersions(input, [])).toMatchObject({
      defaulted: true,
      effect: 'deny',
      matchedRules: [],
      reasonCode: 'NO_MATCHING_RULE',
    });
  });

  it('fails closed for malformed or duplicate active policy identity', () => {
    const candidate = version('identity-check', 'allow', []);
    expect(() =>
      evaluatePolicyVersions(input, [{ ...candidate, policyId: 'not-a-uuid' }]),
    ).toThrowError(expect.objectContaining({ code: 'invalid_active_policy_identity' }));
    expect(() => evaluatePolicyVersions(input, [candidate, candidate])).toThrowError(
      expect.objectContaining({ code: 'duplicate_active_policy_version' }),
    );
    expect(() => evaluatePolicyVersions(input, [{ ...candidate, versionNumber: 0 }])).toThrowError(
      expect.objectContaining({ code: 'invalid_active_policy_identity' }),
    );
  });
});
