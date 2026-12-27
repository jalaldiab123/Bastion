/**
 * Simulated support-refund executor demo (NO real money, NO payment provider).
 *
 * Flow, per docs/PHASE_B_ENFORCEMENT_DESIGN.md:
 *   1. Agent (agent-scoped credential) authorizes tool=support_refund,
 *      action=issue_refund (outside this demo; decision id is supplied via env).
 *   2. Agent issues a short-lived opaque execution authorization referencing
 *      that decision via BastionClient.issueExecutionAuthorization.
 *   3. Trusted executor (separate executor-scoped credential, isolated from
 *      the agent) redeems the reference presenting the exact params via
 *      BastionExecutorClient.redeemExecutionAuthorization. The server
 *      re-verifies the canonical digest; altered amounts are rejected.
 *   4. Executor completes with a simulated ledger outcome via
 *      BastionExecutorClient.completeExecutionAuthorization.
 *
 * Prerequisites (env only, never hardcode tokens):
 *   BASTION_GATEWAY_URL, BASTION_AGENT_CREDENTIAL, BASTION_EXECUTOR_CREDENTIAL,
 *   BASTION_REFUND_DECISION_ID, BASTION_REFUND_AMOUNT_CENTS (e.g. 5000)
 * The executor credential must hold scope `executor`; the agent credential
 * scope `agent`. Neither token is printed.
 */
import { BastionClient, BastionExecutorClient } from '@bastion/sdk';

const gatewayUrl = (process.env['BASTION_GATEWAY_URL'] ?? '').replace(/\/+$/u, '');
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

const agent = new BastionClient({
  baseUrl: gatewayUrl,
  credential: agentCredential,
});
const issued = await agent.issueExecutionAuthorization({
  authorizationDecisionId: decisionId,
  schemaVersion: 1,
});
const { executionAuthorizationId, reference } = issued.response;

// Trusted executor: presents the exact authorized params. Server re-verifies digest.
const executor = new BastionExecutorClient({
  baseUrl: gatewayUrl,
  credential: executorCredential,
});
const redeemed = await executor.redeemExecutionAuthorization({
  action: 'issue_refund',
  attributes: {
    amount_cents: amountCents,
    currency: 'USD',
    order_eligible: true,
  },
  reference,
  resourceType: 'support_refund',
  schemaVersion: 1,
  tool: 'support_refund',
});
if (redeemed.response.status !== 'redeemed') throw new Error('Redeem did not return redeemed');

// Simulate the refund in a local ledger only. No money moves.
const simulatedLedgerEntry = {
  amount_cents: amountCents,
  currency: 'USD',
  order_eligible: true,
  simulated: true as const,
};
const completed = await executor.completeExecutionAuthorization(executionAuthorizationId, {
  outcome: 'succeeded',
  resultCode: 'REFUND_RECORDED',
  schemaVersion: 1,
});
console.log(
  JSON.stringify({
    completedStatus: completed.response.status,
    executionAuthorizationId,
    simulatedLedgerEntry,
  }),
);
