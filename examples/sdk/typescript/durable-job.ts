import { randomUUID } from 'node:crypto';

import { BastionClient } from '@bastion/sdk';

type DurableJob = {
  approvalRequestId?: string;
  authorizationDecisionId?: string;
  authorizationIdempotencyKey: string;
  executionId?: string;
  executionStartIdempotencyKey: string;
  resultIdempotencyKey: string;
};

// Persist this record in the customer's durable job store before the first network call.
const job: DurableJob = {
  authorizationIdempotencyKey: `job-auth-${randomUUID()}`,
  executionStartIdempotencyKey: `job-start-${randomUUID()}`,
  resultIdempotencyKey: `job-result-${randomUUID()}`,
};
const client = new BastionClient({
  baseUrl: process.env['BASTION_GATEWAY_URL'] ?? '',
  credential: process.env['BASTION_AGENT_CREDENTIAL'] ?? '',
});

const authorization = await client.authorize(
  { action: 'create', schemaVersion: 1, tool: 'payments' },
  { idempotencyKey: job.authorizationIdempotencyKey },
);
job.authorizationDecisionId = authorization.response.decisionId;
if (authorization.response.approval !== undefined) {
  job.approvalRequestId = authorization.response.approval.approvalRequestId;
}
// Persist job after each state change. A retry must reuse the stored key and exact request.

if (authorization.response.effect === 'allow') {
  const execution = await client.startExecution(
    { authorizationDecisionId: authorization.response.decisionId, schemaVersion: 1 },
    { idempotencyKey: job.executionStartIdempotencyKey },
  );
  job.executionId = execution.response.executionId;
  // Persist executionId before invoking the customer-owned external tool.
}
