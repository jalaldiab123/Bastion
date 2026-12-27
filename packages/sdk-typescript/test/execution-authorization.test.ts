import { describe, expect, it, vi } from 'vitest';

import { BastionClient, BastionExecutorClient } from '../src/client.js';
import {
  AuthenticationError,
  ConflictError,
  TransportError,
  UnsupportedSchemaVersionError,
  ValidationError,
} from '../src/errors.js';

const agentCredential = 'bst_agent_test_credential_value_0001';
const executorCredential = 'bst_executor_test_credential_value_0002';
const decisionId = '11111111-1111-4111-8111-111111111111';
const authorizationRequestId = '22222222-2222-4222-8222-222222222222';
const executionAuthorizationId = '33333333-3333-4333-8333-333333333333';
const reference = 'bastion_ref_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_';
const digest = 'a'.repeat(64);
const issueKey = 'issue-key-0000000000000001';
const redeemKey = 'redeem-key-000000000000001';
const completeKey = 'complete-key-00000000001';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    headers: {
      'cache-control': 'no-store',
      'content-type': 'application/json',
    },
    status,
  });
}

const issueResponse = {
  authorizationDecisionId: decisionId,
  authorizationRequestId,
  expiresAt: '2026-07-20T12:05:00.000Z',
  executionAuthorizationId,
  externalReference: null,
  reference,
  schemaVersion: 1,
  status: 'issued',
};
const redeemResponse = {
  authorizationDecisionId: decisionId,
  authorizationRequestId,
  canonicalRequestDigest: digest,
  executionAuthorizationId,
  externalReference: null,
  presentedParams: {
    action: 'issue_refund',
    approvalContext: null,
    attributes: { amount_cents: 5000, currency: 'USD', order_eligible: true },
    resourceType: 'support_refund',
    tool: 'support_refund',
  },
  schemaVersion: 1,
  status: 'redeemed',
};
const completeResponse = {
  completedAt: '2026-07-20T12:06:00.000Z',
  executionAuthorizationId,
  idempotentReplay: false,
  resultCode: 'REFUND_RECORDED',
  schemaVersion: 1,
  status: 'succeeded',
};

type Call = {
  auth: string | null;
  body: unknown;
  key: string | null;
  path: string;
};
function recorder(handler: (call: Call, n: number) => Response) {
  const calls: Call[] = [];
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof URL ? input : new URL(String(input));
    const headers = new Headers(init?.headers);
    const call: Call = {
      auth: headers.get('authorization'),
      body: init?.body ? JSON.parse(new TextDecoder().decode(init.body as Uint8Array)) : null,
      key: headers.get('idempotency-key'),
      path: url.pathname,
    };
    calls.push(call);
    return handler(call, calls.length);
  });
  return { calls, fetchMock };
}
function opts(fetchMock: unknown, credential: string) {
  return {
    baseUrl: 'http://localhost:3001',
    credential,
    fetch: fetchMock as typeof fetch,
    maxAttempts: 1,
    requestTimeoutMs: 1_000,
    totalTimeoutMs: 5_000,
  };
}

describe('execution authorizations (Phase D)', () => {
  it('happy issue (agent) then redeem+complete (executor) with paths, credentials, idempotency keys', async () => {
    const { calls, fetchMock } = recorder((call) =>
      call.path === '/v1/execution-authorizations'
        ? jsonResponse(issueResponse)
        : call.path === '/v1/execution-authorizations/redeem'
          ? jsonResponse(redeemResponse)
          : jsonResponse(completeResponse),
    );
    const agent = new BastionClient(opts(fetchMock, agentCredential));
    const executor = new BastionExecutorClient(opts(fetchMock, executorCredential));

    const issued = await agent.issueExecutionAuthorization(
      { authorizationDecisionId: decisionId, schemaVersion: 1 },
      { idempotencyKey: issueKey },
    );
    expect(issued).toEqual({
      idempotencyKey: issueKey,
      response: issueResponse,
    });

    const redeemed = await executor.redeemExecutionAuthorization(
      {
        action: 'issue_refund',
        attributes: {
          amount_cents: 5000,
          currency: 'USD',
          order_eligible: true,
        },
        reference,
        resourceType: 'support_refund',
        schemaVersion: 1,
        tool: 'support_refund',
      },
      { idempotencyKey: redeemKey },
    );
    expect(redeemed).toEqual({
      idempotencyKey: redeemKey,
      response: redeemResponse,
    });

    const completed = await executor.completeExecutionAuthorization(
      executionAuthorizationId,
      { outcome: 'succeeded', resultCode: 'REFUND_RECORDED', schemaVersion: 1 },
      { idempotencyKey: completeKey },
    );
    expect(completed).toEqual({
      idempotencyKey: completeKey,
      response: completeResponse,
    });

    expect(calls.map((c) => c.path)).toEqual([
      '/v1/execution-authorizations',
      '/v1/execution-authorizations/redeem',
      `/v1/execution-authorizations/${executionAuthorizationId}/complete`,
    ]);
    expect(calls[0]?.auth).toBe(`Bearer ${agentCredential}`);
    expect(calls[1]?.auth).toBe(`Bearer ${executorCredential}`);
    expect(calls[2]?.auth).toBe(`Bearer ${executorCredential}`);
    expect([calls[0]?.key, calls[1]?.key, calls[2]?.key]).toEqual([
      issueKey,
      redeemKey,
      completeKey,
    ]);
    expect(calls[1]?.body).toMatchObject({ reference, tool: 'support_refund' });
  });

  it('scope separation: agent has no redeem/complete, executor has no authorize/issue/whoami/report', () => {
    const { fetchMock } = recorder(() => jsonResponse(issueResponse));
    const agent = new BastionClient(opts(fetchMock, agentCredential));
    const executor = new BastionExecutorClient(opts(fetchMock, executorCredential));
    expect('redeemExecutionAuthorization' in agent).toBe(false);
    expect('completeExecutionAuthorization' in agent).toBe(false);
    expect('redeemExecutionAuthorization' in BastionClient.prototype).toBe(false);
    expect('completeExecutionAuthorization' in BastionClient.prototype).toBe(false);
    expect(typeof agent.issueExecutionAuthorization).toBe('function');
    for (const name of [
      'authorize',
      'issueExecutionAuthorization',
      'whoami',
      'getApprovalStatus',
      'waitForApproval',
      'startExecution',
      'reportExecutionResult',
      'getExecutionStatus',
    ]) {
      expect(name in executor).toBe(false);
      expect(name in BastionExecutorClient.prototype).toBe(false);
    }
    expect(typeof executor.redeemExecutionAuthorization).toBe('function');
    expect(typeof executor.completeExecutionAuthorization).toBe('function');
    expect(Object.getPrototypeOf(executor)).toBe(BastionExecutorClient.prototype);
    expect(executor instanceof BastionClient).toBe(false);
  });

  it('altered/ineligible 409 maps to ConflictError without credential leakage', async () => {
    const { fetchMock } = recorder(() =>
      jsonResponse({ error: 'conflict', requestId: 'safe', schemaVersion: 1 }, 409),
    );
    const executor = new BastionExecutorClient(opts(fetchMock, executorCredential));
    let thrown: unknown;
    try {
      await executor.redeemExecutionAuthorization({
        action: 'issue_refund',
        attributes: {
          amount_cents: 9999,
          currency: 'USD',
          order_eligible: false,
        },
        reference,
        schemaVersion: 1,
        tool: 'support_refund',
      });
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(ConflictError);
    expect(String(thrown)).not.toContain(executorCredential);
    expect(String(thrown)).not.toContain(reference);
  });

  it('wrong-scope 401 maps to AuthenticationError', async () => {
    const { fetchMock } = recorder(() =>
      jsonResponse({ error: 'unauthenticated', requestId: 'safe', schemaVersion: 1 }, 401),
    );
    const agent = new BastionClient(opts(fetchMock, agentCredential));
    await expect(
      agent.issueExecutionAuthorization({
        authorizationDecisionId: decisionId,
        schemaVersion: 1,
      }),
    ).rejects.toBeInstanceOf(AuthenticationError);
  });

  it('validation errors throw ValidationError with zero fetch calls', async () => {
    const { calls, fetchMock } = recorder(() => jsonResponse(issueResponse));
    const executor = new BastionExecutorClient(opts(fetchMock, executorCredential));
    const agent = new BastionClient(opts(fetchMock, agentCredential));
    await expect(
      executor.redeemExecutionAuthorization({
        action: 'issue_refund',
        attributes: { amount_cents: 5000 },
        reference: 'too-short',
        schemaVersion: 1,
        tool: 'support_refund',
      } as never),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      agent.issueExecutionAuthorization({
        authorizationDecisionId: 'not-a-uuid',
        schemaVersion: 1,
      } as never),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      executor.completeExecutionAuthorization(executionAuthorizationId, {
        outcome: 'maybe',
        schemaVersion: 1,
      } as never),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      executor.completeExecutionAuthorization('not-a-uuid', {
        outcome: 'failed',
        schemaVersion: 1,
      }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(calls).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('network throw exhausts retries and fails closed with TransportError (same key/bytes)', async () => {
    const bodies: string[] = [];
    const keys: Array<string | null> = [];
    const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      bodies.push(new TextDecoder().decode(init?.body as Uint8Array));
      keys.push(new Headers(init?.headers).get('idempotency-key'));
      throw new TypeError('fetch failed');
    });
    const executor = new BastionExecutorClient({
      baseUrl: 'http://localhost:3001',
      credential: executorCredential,
      fetch: fetchMock as typeof fetch,
      maxAttempts: 3,
      requestTimeoutMs: 1_000,
      totalTimeoutMs: 10_000,
    });
    let thrown: unknown;
    try {
      await executor.redeemExecutionAuthorization(
        {
          action: 'issue_refund',
          attributes: {
            amount_cents: 5000,
            currency: 'USD',
            order_eligible: true,
          },
          reference,
          schemaVersion: 1,
          tool: 'support_refund',
        },
        { idempotencyKey: redeemKey },
      );
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(TransportError);
    expect(String(thrown)).not.toContain(executorCredential);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(new Set(bodies).size).toBe(1);
    expect(new Set(keys)).toEqual(new Set([redeemKey]));
  });

  it('unsupported response schemaVersion throws UnsupportedSchemaVersionError', async () => {
    const { fetchMock } = recorder(() => jsonResponse({ ...issueResponse, schemaVersion: 2 }));
    const agent = new BastionClient(opts(fetchMock, agentCredential));
    await expect(
      agent.issueExecutionAuthorization({
        authorizationDecisionId: decisionId,
        schemaVersion: 1,
      }),
    ).rejects.toBeInstanceOf(UnsupportedSchemaVersionError);
  });
});
