import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  evaluatePolicyVersions,
  SUPPORT_REFUND_POLICY,
  type ActivePolicyVersion,
} from '../src/index.js';

const organizationId = randomUUID();
const environmentId = randomUUID();
const agentId = randomUUID();

function version(policyKey = 'support-refund'): ActivePolicyVersion {
  return {
    document: SUPPORT_REFUND_POLICY,
    environmentId,
    organizationId,
    policyId: randomUUID(),
    policyKey,
    versionNumber: 1,
  };
}

function evaluate(attributes: Record<string, unknown>) {
  return evaluatePolicyVersions(
    {
      action: 'issue_refund',
      agentId,
      attributes,
      environmentId,
      organizationId,
      resourceType: 'support_ticket',
      tool: 'support_refund',
    },
    [version()],
  );
}

describe('synthetic support refund thresholds', () => {
  it.each([
    [0, 'allow', 'REFUND_ALLOWED'],
    [9_999, 'allow', 'REFUND_ALLOWED'],
    [10_000, 'approval_required', 'REFUND_REVIEW_REQUIRED'],
    [50_000, 'approval_required', 'REFUND_REVIEW_REQUIRED'],
    [50_001, 'deny', 'REFUND_BLOCKED'],
    [1_000_000, 'deny', 'REFUND_BLOCKED'],
  ] as const)('amount_cents %i -> %s', (amountCents, effect, reasonCode) => {
    const result = evaluate({ amount_cents: amountCents, currency: 'USD' });
    expect(result.effect).toBe(effect);
    expect(result.reasonCode).toBe(reasonCode);
    expect(result.defaulted).toBe(false);
  });

  it.each([-500, -1] as const)('negative amount_cents %i denies (never allows)', (amountCents) => {
    const result = evaluate({ amount_cents: amountCents, currency: 'USD' });
    expect(result.effect).toBe('deny');
    expect(result.reasonCode).toBe('REFUND_BLOCKED');
  });

  it('default-denies missing, non-numeric, or non-USD amounts', () => {
    for (const attributes of [
      { currency: 'USD' },
      { amount_cents: '5000', currency: 'USD' },
      { amount_cents: 5_000, currency: 'EUR' },
      { amount_cents: 5_000 },
    ]) {
      const result = evaluate(attributes);
      expect(result.effect).toBe('deny');
      expect(result.defaulted).toBe(true);
    }
  });

  it('does not match a different tool or action', () => {
    const result = evaluatePolicyVersions(
      {
        action: 'issue_refund',
        agentId,
        attributes: { amount_cents: 5_000, currency: 'USD' },
        environmentId,
        organizationId,
        resourceType: 'support_ticket',
        tool: 'invoice_payment',
      },
      [version()],
    );
    expect(result.effect).toBe('deny');
    expect(result.defaulted).toBe(true);
  });
});
