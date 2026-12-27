/**
 * Simulated support-refund executor demo (NO real money, NO payment provider).
 *
 * Flow, per docs/PHASE_B_ENFORCEMENT_DESIGN.md:
 *   1. Agent (agent-scoped credential) calls POST /v1/authorize for
 *      tool=support_refund, action=issue_refund.
 *   2. Agent issues a short-lived opaque execution authorization referencing
 *      that decision: POST /v1/execution-authorizations.
 *   3. Trusted executor (separate executor-scoped credential, isolated from
 *      the agent) redeems the reference presenting the exact params:
 *      POST /v1/execution-authorizations/redeem. The server re-verifies the
 *      canonical digest; altered amounts are rejected.
 *   4. Executor completes with a simulated ledger outcome:
 *      POST /v1/execution-authorizations/:id/complete.
 *
 * Prerequisites (env only, never hardcode tokens):
 *   BASTION_GATEWAY_URL, BASTION_AGENT_CREDENTIAL, BASTION_EXECUTOR_CREDENTIAL,
 *   BASTION_REFUND_DECISION_ID, BASTION_REFUND_AMOUNT_CENTS (e.g. 5000)
 * The executor credential must hold scope `executor`; the agent credential
 * scope `agent`. Neither token is printed.
 */
import { randomUUID } from 'node:crypto';

const gatewayUrl = process.env['BASTION_GATEWAY_URL'] ?? '';
const agentCredential = process.env['BASTION_AGENT_CREDENTIAL'] ?? '';
const executorCredential = process.env['BASTION_EXECUTOR_CREDENTIAL'] ?? '';
const decisionId = process.env['BASTION_REFUND_DECISION_ID'] ?? '';
const amountCents = Number(process.env['BASTION_REFUND_AMOUNT_CENTS'] ?? '5000');
if (!gatewayUrl || !agentCredential || !executorCredential || !decisionId) {
  throw new Error(
    'Set BASTION_GATEWAY_URL, BASTION_AGENT_CREDENTIAL, BASTION_EXECUTOR_CREDENTIAL, BASTION_REFUND_DECISION_ID',
  );
}
if (!Number.isInteger(amountCents) || amountCents < 0) {
  throw new Error('BASTION_REFUND_AMOUNT_CENTS must be a non-negative integer (USD cents)');
}

async function call(
  path: string,
  credential: string,
  bodyValue: unknown,
): Promise<Record<string, unknown>> {
  const response = await fetch(`${gatewayUrl.replace(/\/$/u, '')}${path}`, {
    body: JSON.stringify(bodyValue),
    headers: {
      authorization: `Bearer ${credential}`,
      'content-type': 'application/json',
      'idempotency-key': `demo-${randomUUID()}`,
    },
    method: 'POST',
  });
  const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok)
    throw new Error(`${path} failed: HTTP ${response.status} ${String(payload['error'] ?? '')}`);
  return payload;
}

const issued = await call('/v1/execution-authorizations', agentCredential, {
  authorizationDecisionId: decisionId,
  schemaVersion: 1,
});
const reference = issued['reference'];
const executionAuthorizationId = issued['executionAuthorizationId'];
if (typeof reference !== 'string' || typeof executionAuthorizationId !== 'string') {
  throw new Error('Issue response missing reference');
}

// Trusted executor: presents the exact authorized params. Server re-verifies digest.
const redeemed = await call('/v1/execution-authorizations/redeem', executorCredential, {
  action: 'issue_refund',
  attributes: { amount_cents: amountCents, currency: 'USD', order_eligible: true },
  reference,
  resourceType: 'support_refund',
  schemaVersion: 1,
  tool: 'support_refund',
});
if (redeemed['status'] !== 'redeemed') throw new Error('Redeem did not return redeemed');

// Simulate the refund in a local ledger only. No money moves.
const simulatedLedgerEntry = {
  amount_cents: amountCents,
  currency: 'USD',
  order_eligible: true,
  simulated: true as const,
};
const completed = await call(
  `/v1/execution-authorizations/${executionAuthorizationId}/complete`,
  executorCredential,
  { outcome: 'succeeded', resultCode: 'REFUND_RECORDED', schemaVersion: 1 },
);
console.log(
  JSON.stringify({
    completedStatus: completed['status'],
    executionAuthorizationId,
    simulatedLedgerEntry,
  }),
);
