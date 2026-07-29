import type { BastionClient, AuthorizationRequest } from '@bastion/sdk';

export async function runGovernedTool<T>(
  client: BastionClient,
  request: AuthorizationRequest,
  keys: Readonly<{ authorization: string; result: string; start: string }>,
  invokeCustomerToolOnce: () => Promise<T>,
): Promise<T> {
  const authorization = await client.authorize(request, {
    idempotencyKey: keys.authorization,
  });
  if (authorization.response.effect === 'deny') throw new Error('Action denied by Bastion');
  if (authorization.response.effect === 'approval_required') {
    const approvalReference = authorization.response.approval;
    if (approvalReference === undefined) throw new Error('Invalid approval response');
    const approval = await client.waitForApproval(approvalReference.approvalRequestId, {
      maxWaitMs: 15 * 60_000,
    });
    if (approval.status !== 'approved') throw new Error('Action was not approved');
  }
  const execution = await client.startExecution(
    { authorizationDecisionId: authorization.response.decisionId, schemaVersion: 1 },
    { idempotencyKey: keys.start },
  );
  try {
    // This customer callback is invoked once and is never automatically retried.
    const value = await invokeCustomerToolOnce();
    await client.reportExecutionResult(
      execution.response.executionId,
      { outcome: 'succeeded', resultCode: 'CUSTOMER_TOOL_OK', schemaVersion: 1 },
      { idempotencyKey: keys.result },
    );
    return value;
  } catch (error) {
    await client.reportExecutionResult(
      execution.response.executionId,
      { outcome: 'failed', resultCode: 'CUSTOMER_TOOL_FAILED', schemaVersion: 1 },
      { idempotencyKey: keys.result },
    );
    throw error;
  }
}

// Crash windows remain: a committed authorization response may be lost; execution start may
// commit before the tool runs; the tool may finish before result reporting. Bastion idempotency
// protects Bastion records, not the customer-owned external side effect.
