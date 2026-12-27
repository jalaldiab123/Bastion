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
  attributes = { order_eligible: true, ...attributes };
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

  it('default-denies missing, non-numeric, or non-USD amounts (eligible orders)', () => {
    for (const attributes of [
      { currency: 'USD' },
      { amount_cents: '5000', currency: 'USD' },
      { amount_cents: 5_000.5, currency: 'USD' },
      { amount_cents: 5_000, currency: 'EUR' },
      { amount_cents: 5_000 },
    ]) {
      const result = evaluate(attributes);
      expect(result.effect).toBe('deny');
    }
    // Missing amount and non-USD still default-deny (no rule matches);
    // string/fractional amounts hit the explicit non-integer deny rule.
    expect(evaluate({ currency: 'USD' }).defaulted).toBe(true);
    expect(evaluate({ amount_cents: 5_000, currency: 'EUR' }).defaulted).toBe(true);
  });

  it('does not match a different tool or action', () => {
    const result = evaluatePolicyVersions(
      {
        action: 'issue_refund',
        agentId,
        attributes: { amount_cents: 5_000, currency: 'USD', order_eligible: true },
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

  it('explicitly denies ineligible orders at allow, approval and over-limit amounts', () => {
    for (const attributes of [
      { amount_cents: 7_499, currency: 'USD', order_eligible: false },
      { amount_cents: 0, currency: 'USD', order_eligible: false },
      { amount_cents: 33_333, currency: 'USD', order_eligible: false },
      { amount_cents: 50_000, currency: 'USD', order_eligible: false },
      { amount_cents: 99_999, currency: 'USD', order_eligible: false },
    ]) {
      const result = evaluate(attributes);
      expect(result.effect).toBe('deny');
      expect(result.reasonCode).toBe('REFUND_BLOCKED');
      expect(result.defaulted).toBe(false);
    }
  });

  it.each([7_499, 0, 9_999] as const)(
    'allows eligible small refunds (novel amount %i)',
    (amountCents) => {
      const result = evaluate({ amount_cents: amountCents, currency: 'USD', order_eligible: true });
      expect(result.effect).toBe('allow');
      expect(result.reasonCode).toBe('REFUND_ALLOWED');
    },
  );

  it.each([10_001, 49_999] as const)(
    'requires approval for eligible mid refunds (novel amount %i)',
    (amountCents) => {
      const result = evaluate({ amount_cents: amountCents, currency: 'USD', order_eligible: true });
      expect(result.effect).toBe('approval_required');
      expect(result.reasonCode).toBe('REFUND_REVIEW_REQUIRED');
    },
  );

  it.each([
    { amount_cents: 5_000, currency: 'USD' },
    { amount_cents: 25_000, currency: 'USD' },
    { amount_cents: 5_000, currency: 'USD', order_eligible: 'yes' },
    { amount_cents: 5_000, currency: 'USD', order_eligible: 1 },
    { amount_cents: 5_000, currency: 'USD', order_eligible: null },
  ] as const)('default-denies absent or non-boolean eligibility: %s', (attributes) => {
    const result = evaluatePolicyVersions(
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
    expect(result.effect).toBe('deny');
    expect(result.defaulted).toBe(true);
  });

  it.each([5_000.5, 0.5, 9_999.99, 10_000.5, 50_000.5] as const)(
    'denies fractional amount_cents %s (integer cents only)',
    (amountCents) => {
      const result = evaluate({ amount_cents: amountCents, currency: 'USD', order_eligible: true });
      expect(result.effect).toBe('deny');
      expect(result.reasonCode).toBe('REFUND_BLOCKED');
    },
  );
});
