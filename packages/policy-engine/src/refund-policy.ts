import type { PolicyDocument } from './types.js';

/**
 * Synthetic support-refund reference policy (no real money).
 * Amounts are integer USD cents in `attributes.amount_cents`.
 * < $100 (10000c) auto-allow, $100-$500 approval, > $500 deny.
 * Negative amounts explicitly deny. Non-USD or missing/non-numeric
 * amounts match no allow rule and default-deny in the evaluator.
 */
export const SUPPORT_REFUND_POLICY: PolicyDocument = {
  rules: [
    {
      conditions: [{ operator: 'lt', path: 'attributes.amount_cents', value: 0 }],
      effect: 'deny',
      key: 'deny-refund-negative-amount',
      match: { actions: ['issue_refund'], tools: ['support_refund'] },
      reasonCode: 'REFUND_BLOCKED',
    },
    {
      conditions: [
        { operator: 'eq', path: 'attributes.currency', value: 'USD' },
        { operator: 'gt', path: 'attributes.amount_cents', value: 50_000 },
      ],
      effect: 'deny',
      key: 'deny-refund-over-limit',
      match: { actions: ['issue_refund'], tools: ['support_refund'] },
      reasonCode: 'REFUND_BLOCKED',
    },
    {
      conditions: [
        { operator: 'eq', path: 'attributes.currency', value: 'USD' },
        { operator: 'gte', path: 'attributes.amount_cents', value: 10_000 },
        { operator: 'lte', path: 'attributes.amount_cents', value: 50_000 },
      ],
      effect: 'approval_required',
      key: 'review-refund-mid-amount',
      match: { actions: ['issue_refund'], tools: ['support_refund'] },
      reasonCode: 'REFUND_REVIEW_REQUIRED',
    },
    {
      conditions: [
        { operator: 'eq', path: 'attributes.currency', value: 'USD' },
        { operator: 'gte', path: 'attributes.amount_cents', value: 0 },
        { operator: 'lt', path: 'attributes.amount_cents', value: 10_000 },
      ],
      effect: 'allow',
      key: 'allow-refund-under-limit',
      match: { actions: ['issue_refund'], tools: ['support_refund'] },
      reasonCode: 'REFUND_ALLOWED',
    },
  ],
  schemaVersion: 1,
};
