import { randomUUID } from 'node:crypto';

import { BastionClient } from '@bastion/sdk';

const client = new BastionClient({
  baseUrl: process.env['BASTION_GATEWAY_URL'] ?? '',
  credential: process.env['BASTION_AGENT_CREDENTIAL'] ?? '',
});
const authorizationKey = `example-auth-${randomUUID()}`; // Persist before the first call.
const decision = await client.authorize(
  { action: 'create', attributes: {}, schemaVersion: 1, tool: 'payments' },
  { idempotencyKey: authorizationKey },
);
if (decision.response.effect === 'deny') throw new Error('Action denied by Bastion');
if (decision.response.effect === 'approval_required') {
  const approval = await client.waitForApproval(decision.response.approval!.approvalRequestId, {
    maxWaitMs: 15 * 60_000,
  });
  if (approval.status !== 'approved') throw new Error('Action was not approved');
}

// Customer-owned tool execution happens here and is never retried by the SDK.
const started = await client.startExecution(
  { authorizationDecisionId: decision.response.decisionId, schemaVersion: 1 },
  { idempotencyKey: `example-start-${randomUUID()}` },
);
await client.reportExecutionResult(
  started.response.executionId,
  { outcome: 'succeeded', resultCode: 'EXAMPLE_OK', schemaVersion: 1 },
  { idempotencyKey: `example-result-${randomUUID()}` },
);
