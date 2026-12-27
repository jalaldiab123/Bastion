import { describe, expect, it, vi } from 'vitest';

import type { GatewayConfig } from '@bastion/config';
import { issueAgentCredentialToken } from '@bastion/auth';
import {
  IncompletePolicySnapshotError,
  type AgentAuthenticationResult,
  type ApprovalStatusOperationResult,
  type AuthorizationOperationResult,
} from '@bastion/db';
import { createLogger } from '@bastion/observability';

import { buildServer, MAX_URL_CHARACTERS } from '../src/app.js';
import { createServiceLifecycle } from '../src/lifecycle.js';

const config: GatewayConfig = Object.freeze({
  approvalPendingTtlSeconds: 3_600,
  approvalStatusRateLimitRequests: 120,
  approvalStatusRateLimitWindowSeconds: 60,
  authorizationRateLimitRequests: 60,
  authorizationRateLimitWindowSeconds: 60,
  deploymentEnvironment: 'test',
  executionStartTtlSeconds: 900,
  executionStatusRateLimitRequests: 120,
  executionStatusRateLimitWindowSeconds: 60,
  executionWriteRateLimitRequests: 60,
  executionWriteRateLimitWindowSeconds: 60,
  environment: 'test',
  host: '127.0.0.1',
  logLevel: 'silent',
  port: 3001,
  requestTimeoutMs: 10_000,
  shutdownGracePeriodMs: 15_000,
  trustedProxyCidrs: Object.freeze([]),
});

function makeServer(
  checkDatabase: () => Promise<void>,
  authenticateAgent: (rawToken: string) => Promise<AgentAuthenticationResult> = vi
    .fn()
    .mockResolvedValue({ authenticated: false, reason: 'invalid_credential' }),
  authorizeAgent: (input: {
    body: Uint8Array;
    idempotencyKey: string;
    rawToken: string;
  }) => Promise<AuthorizationOperationResult> = vi
    .fn()
    .mockResolvedValue({ status: 'unauthenticated' }),
  getApprovalStatus: (
    approvalRequestId: string,
    rawToken: string,
  ) => Promise<ApprovalStatusOperationResult> = vi.fn().mockResolvedValue({ status: 'not_found' }),
) {
  return buildServer({
    authenticateAgent,
    authorizeAgent,
    checkDatabase,
    config,
    getApprovalStatus,
    logger: createLogger({ environment: 'test', level: 'silent', service: 'gateway-test' }),
  });
}

describe('gateway server', () => {
  it('constructs without opening a listening port and reports liveness', async () => {
    const server = makeServer(vi.fn().mockResolvedValue(undefined));
    const response = await server.inject({ method: 'GET', url: '/health/live' });

    expect(server.server.listening).toBe(false);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ service: 'bastion-gateway', status: 'live' });
    expect(new Date(response.json().timestamp).toISOString()).toBe(response.json().timestamp);
    await server.close();
  });

  it('fails readiness and new work after shutdown begins while keeping liveness available', async () => {
    const lifecycle = createServiceLifecycle();
    const server = buildServer({
      authenticateAgent: async () => ({ authenticated: false, reason: 'invalid_credential' }),
      authorizeAgent: async () => ({ status: 'unauthenticated' }),
      checkDatabase: async () => undefined,
      config,
      getApprovalStatus: async () => ({ status: 'not_found' }),
      lifecycle,
      logger: createLogger({ environment: 'test', level: 'silent', service: 'gateway-test' }),
    });
    lifecycle.beginShutdown();

    expect((await server.inject({ method: 'GET', url: '/health/live' })).statusCode).toBe(200);
    expect((await server.inject({ method: 'GET', url: '/health/ready' })).statusCode).toBe(503);
    expect((await server.inject({ method: 'GET', url: '/v1/agent/whoami' })).statusCode).toBe(503);
    await server.close();
  });

  it('enforces the configured production host, no-browser-CORS policy, and security headers', async () => {
    const server = buildServer({
      authenticateAgent: async () => ({ authenticated: false, reason: 'invalid_credential' }),
      authorizeAgent: async () => ({ status: 'unauthenticated' }),
      checkDatabase: async () => undefined,
      config: {
        ...config,
        deploymentEnvironment: 'staging',
        environment: 'production',
        gatewayOrigin: 'https://api.bastion.example',
      },
      getApprovalStatus: async () => ({ status: 'not_found' }),
      logger: createLogger({ environment: 'test', level: 'silent', service: 'gateway-test' }),
    });

    const accepted = await server.inject({
      headers: { host: 'api.bastion.example' },
      method: 'GET',
      url: '/health/live',
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.headers['strict-transport-security']).toContain('max-age=31536000');
    expect(accepted.headers['content-security-policy']).toContain("default-src 'none'");
    expect(accepted.headers['cache-control']).toBe('no-store');

    const wrongHost = await server.inject({
      headers: { host: 'attacker.example' },
      method: 'GET',
      url: '/health/live',
    });
    const browserOrigin = await server.inject({
      headers: { host: 'api.bastion.example', origin: 'https://app.bastion.example' },
      method: 'GET',
      url: '/health/live',
    });
    expect(wrongHost.statusCode).toBe(400);
    expect(browserOrigin.statusCode).toBe(403);
    expect(JSON.stringify(wrongHost.json())).not.toContain('attacker.example');
    await server.close();
  });

  it('reports readiness when PostgreSQL is available', async () => {
    const server = makeServer(vi.fn().mockResolvedValue(undefined));
    const response = await server.inject({ method: 'GET', url: '/health/ready' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      dependencies: { postgres: 'up' },
      service: 'bastion-gateway',
      status: 'ready',
    });
    await server.close();
  });

  it('fails readiness safely without leaking database errors', async () => {
    const server = makeServer(vi.fn().mockRejectedValue(new Error('database-password-sentinel')));
    const response = await server.inject({ method: 'GET', url: '/health/ready' });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({
      dependencies: { postgres: 'down' },
      service: 'bastion-gateway',
      status: 'not_ready',
    });
    expect(response.body).not.toContain('database-password-sentinel');
    await server.close();
  });

  it('propagates only valid request IDs and generates replacements otherwise', async () => {
    const server = makeServer(vi.fn().mockResolvedValue(undefined));
    const propagated = await server.inject({
      headers: { 'x-request-id': 'safe-request-id_123' },
      method: 'GET',
      url: '/health/live',
    });
    const replaced = await server.inject({
      headers: { 'x-request-id': 'unsafe request id' },
      method: 'GET',
      url: '/health/live',
    });

    expect(propagated.headers['x-request-id']).toBe('safe-request-id_123');
    expect(replaced.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/u);
    await server.close();
  });

  it('rejects URLs over the initial limit', async () => {
    const server = makeServer(vi.fn().mockResolvedValue(undefined));
    const response = await server.inject({
      method: 'GET',
      url: `/${'a'.repeat(MAX_URL_CHARACTERS)}`,
    });

    expect(response.statusCode).toBe(414);
    expect(response.json()).toMatchObject({ service: 'bastion-gateway', status: 'error' });
    await server.close();
  });

  it('returns a generic not-found response', async () => {
    const server = makeServer(vi.fn().mockResolvedValue(undefined));
    const response = await server.inject({ method: 'GET', url: '/not-a-business-endpoint' });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ service: 'bastion-gateway', status: 'not_found' });
    await server.close();
  });

  it('returns a durable decision contract without reflecting request attributes', async () => {
    const issued = issueAgentCredentialToken();
    const authorizeAgent = vi.fn().mockResolvedValue({
      response: {
        decidedAt: '2026-01-01T00:00:00.000Z',
        decisionId: '20000000-0000-4000-8000-000000000001',
        defaulted: false,
        effect: 'allow',
        engineVersion: '1.0.0',
        idempotentReplay: false,
        matchedRules: [],
        reasonCode: 'LOW_AMOUNT_ALLOWED',
        requestId: '30000000-0000-4000-8000-000000000001',
        schemaVersion: 2,
        systemFailure: false,
      },
      status: 'decided',
    } satisfies AuthorizationOperationResult);
    const server = makeServer(vi.fn().mockResolvedValue(undefined), undefined, authorizeAgent);
    const response = await server.inject({
      headers: {
        authorization: `Bearer ${issued.rawToken}`,
        'content-type': 'application/json',
        'idempotency-key': 'authorization-test-0001',
      },
      method: 'POST',
      payload: Buffer.from(
        '{"schemaVersion":1,"tool":"invoice_payment","action":"create","attributes":{"private":"attribute-sentinel"}}',
      ),
      url: '/v1/authorize',
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toMatchObject({ effect: 'allow', schemaVersion: 2 });
    expect(response.body).not.toContain('attribute-sentinel');
    expect(authorizeAgent).toHaveBeenCalledOnce();
    expect(authorizeAgent.mock.calls[0]?.[0]).toMatchObject({
      idempotencyKey: 'authorization-test-0001',
      rawToken: issued.rawToken,
    });
    await server.close();
  });

  it('returns schema v2 approval metadata without internal hashes or context', async () => {
    const issued = issueAgentCredentialToken();
    const approvalRequestId = '21000000-0000-4000-8000-000000000001';
    const server = makeServer(
      vi.fn().mockResolvedValue(undefined),
      undefined,
      vi.fn().mockResolvedValue({
        response: {
          approval: {
            approvalRequestId,
            expiresAt: '2026-01-01T01:00:00.000Z',
            status: 'pending',
            statusPath: `/v1/approval-requests/${approvalRequestId}`,
          },
          decidedAt: '2026-01-01T00:00:00.000Z',
          decisionId: '22000000-0000-4000-8000-000000000001',
          defaulted: false,
          effect: 'approval_required',
          engineVersion: '1.0.0',
          idempotentReplay: false,
          matchedRules: [],
          reasonCode: 'PAYMENT_REVIEW_REQUIRED',
          requestId: '23000000-0000-4000-8000-000000000001',
          schemaVersion: 2,
          systemFailure: false,
        },
        status: 'decided',
      } satisfies AuthorizationOperationResult),
    );
    const response = await server.inject({
      headers: {
        authorization: `Bearer ${issued.rawToken}`,
        'content-type': 'application/json',
        'idempotency-key': 'phase6-approval-response',
      },
      method: 'POST',
      payload: Buffer.from(
        '{"schemaVersion":1,"tool":"invoice_payment","action":"create","approvalContext":{"private":"context-sentinel"}}',
      ),
      url: '/v1/authorize',
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toMatchObject({
      approval: { approvalRequestId, status: 'pending' },
      effect: 'approval_required',
      schemaVersion: 2,
    });
    expect(response.body).not.toContain('context-sentinel');
    expect(response.body).not.toContain('Hash');
    await server.close();
  });

  it.each([
    [{}, 401, 'unauthorized'],
    [{ authorization: 'Basic synthetic' }, 401, 'unauthorized'],
    [{ authorization: 'Bearer malformed' }, 401, 'unauthorized'],
  ])(
    'rejects missing or malformed authorization uniformly',
    async (partialHeaders, code, error) => {
      const server = makeServer(vi.fn().mockResolvedValue(undefined));
      const response = await server.inject({
        headers: {
          'content-type': 'application/json',
          'idempotency-key': 'authorization-test-0002',
          ...partialHeaders,
        },
        method: 'POST',
        payload: Buffer.from('{"schemaVersion":1,"tool":"invoice_payment","action":"create"}'),
        url: '/v1/authorize',
      });
      expect(response.statusCode).toBe(code);
      expect(response.json()).toMatchObject({ error, schemaVersion: 1 });
      expect(response.headers['cache-control']).toBe('no-store');
      await server.close();
    },
  );

  it.each([
    [{ status: 'invalid_request' } as const, 400, 'invalid_request'],
    [{ status: 'conflict' } as const, 409, 'idempotency_conflict'],
    [{ retryAfterSeconds: 7, status: 'rate_limited' } as const, 429, 'rate_limited'],
  ])('maps service outcomes to safe HTTP errors', async (result, code, error) => {
    const issued = issueAgentCredentialToken();
    const server = makeServer(
      vi.fn().mockResolvedValue(undefined),
      undefined,
      vi.fn().mockResolvedValue(result),
    );
    const response = await server.inject({
      headers: {
        authorization: `Bearer ${issued.rawToken}`,
        'content-type': 'application/json',
        'idempotency-key': 'authorization-test-0003',
      },
      method: 'POST',
      payload: Buffer.from('{"schemaVersion":1,"tool":"invoice_payment","action":"create"}'),
      url: '/v1/authorize',
    });
    expect(response.statusCode).toBe(code);
    expect(response.json()).toMatchObject({ error, schemaVersion: 1 });
    if (code === 429) expect(response.headers['retry-after']).toBe('7');
    await server.close();
  });

  it('rejects every unsupported authorization method with the same no-store contract', async () => {
    const server = makeServer(vi.fn().mockResolvedValue(undefined));
    for (const method of ['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE'] as const) {
      const response = await server.inject({ method: method as 'GET', url: '/v1/authorize' });
      expect(response.statusCode, method).toBe(405);
      expect(response.headers.allow, method).toBe('POST');
      expect(response.headers['cache-control'], method).toBe('no-store');
      if (method !== 'HEAD') {
        expect(response.json(), method).toMatchObject({
          service: 'bastion-gateway',
          status: 'error',
        });
      }
    }
    await server.close();
  });

  it('rejects wrong content types, missing idempotency, and oversized bodies', async () => {
    const issued = issueAgentCredentialToken();
    const server = makeServer(vi.fn().mockResolvedValue(undefined));
    const contentType = await server.inject({
      headers: {
        authorization: `Bearer ${issued.rawToken}`,
        'content-type': 'application/json; charset=utf-8',
        'idempotency-key': 'authorization-test-0004',
      },
      method: 'POST',
      payload: '{}',
      url: '/v1/authorize',
    });
    const missingKey = await server.inject({
      headers: {
        authorization: `Bearer ${issued.rawToken}`,
        'content-type': 'application/json',
      },
      method: 'POST',
      payload: '{}',
      url: '/v1/authorize',
    });
    const oversized = await server.inject({
      headers: {
        authorization: `Bearer ${issued.rawToken}`,
        'content-type': 'application/json',
        'idempotency-key': 'authorization-test-0005',
      },
      method: 'POST',
      payload: Buffer.alloc(32 * 1_024 + 1, 97),
      url: '/v1/authorize',
    });
    expect(contentType.statusCode).toBe(400);
    expect(missingKey.statusCode).toBe(400);
    expect(oversized.statusCode).toBe(400);
    await server.close();
  });

  it('accepts exactly the authorization byte limit at the transport boundary', async () => {
    const issued = issueAgentCredentialToken();
    const authorizeAgent = vi.fn().mockResolvedValue({ status: 'invalid_request' });
    const server = makeServer(vi.fn().mockResolvedValue(undefined), undefined, authorizeAgent);
    const response = await server.inject({
      headers: {
        authorization: `Bearer ${issued.rawToken}`,
        'content-type': 'application/json',
        'idempotency-key': 'authorization-limit-0001',
      },
      method: 'POST',
      payload: Buffer.alloc(32 * 1_024, 32),
      url: '/v1/authorize',
    });
    expect(response.statusCode).toBe(400);
    expect(authorizeAgent).toHaveBeenCalledOnce();
    expect(authorizeAgent.mock.calls[0]?.[0].body).toHaveLength(32 * 1_024);
    await server.close();
  });

  it('returns a sanitized 503 when authorization persistence fails', async () => {
    const issued = issueAgentCredentialToken();
    const server = makeServer(
      vi.fn().mockResolvedValue(undefined),
      undefined,
      vi.fn().mockRejectedValue(new Error('postgresql://secret:secret@database/private')),
    );
    const response = await server.inject({
      headers: {
        authorization: `Bearer ${issued.rawToken}`,
        'content-type': 'application/json',
        'idempotency-key': 'authorization-test-0006',
      },
      method: 'POST',
      payload: Buffer.from('{"schemaVersion":1,"tool":"invoice_payment","action":"create"}'),
      url: '/v1/authorize',
    });
    expect(response.statusCode).toBe(503);
    expect(response.body).not.toContain('postgresql');
    expect(response.body).not.toContain('secret');
    await server.close();
  });

  it('returns a sanitized no-store 503 for an incomplete policy snapshot', async () => {
    const issued = issueAgentCredentialToken();
    const server = makeServer(
      vi.fn().mockResolvedValue(undefined),
      undefined,
      vi.fn().mockRejectedValue(new IncompletePolicySnapshotError()),
    );
    const response = await server.inject({
      headers: {
        authorization: `Bearer ${issued.rawToken}`,
        'content-type': 'application/json',
        'idempotency-key': 'authorization-overflow-0001',
      },
      method: 'POST',
      payload: Buffer.from('{"schemaVersion":1,"tool":"invoice_payment","action":"create"}'),
      url: '/v1/authorize',
    });
    expect(response.statusCode).toBe(503);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toMatchObject({ error: 'service_unavailable', schemaVersion: 1 });
    expect(response.body).not.toContain('snapshot');
    expect(response.body).not.toContain('policy');
    await server.close();
  });

  it('returns safe authenticated agent identity from the injected verifier', async () => {
    const issued = issueAgentCredentialToken();
    const authenticateAgent = vi.fn().mockResolvedValue({
      authenticated: true,
      context: {
        agentDisplayName: 'Synthetic agent',
        agentId: '20000000-0000-4000-8000-000000000001',
        agentStatus: 'active',
        credentialId: issued.credentialId,
        credentialScope: 'agent',
        credentialPublicPrefix: issued.publicPrefix,
        environmentId: '30000000-0000-4000-8000-000000000001',
        organizationId: '40000000-0000-4000-8000-000000000001',
      },
    } satisfies AgentAuthenticationResult);
    const server = makeServer(vi.fn().mockResolvedValue(undefined), authenticateAgent);
    const response = await server.inject({
      headers: { authorization: `Bearer ${issued.rawToken}` },
      method: 'GET',
      url: '/v1/agent/whoami',
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toMatchObject({
      identity: {
        agentId: '20000000-0000-4000-8000-000000000001',
        credentialPublicPrefix: issued.publicPrefix,
      },
      status: 'authenticated',
    });
    expect(response.body).not.toContain(issued.rawToken);
    expect(authenticateAgent).toHaveBeenCalledWith(issued.rawToken);
    await server.close();
  });

  it.each([{}, { authorization: 'Basic synthetic' }, { authorization: 'Bearer malformed' }])(
    'returns one generic 401 for malformed authentication',
    async (headers) => {
      const server = makeServer(vi.fn().mockResolvedValue(undefined));
      const response = await server.inject({ headers, method: 'GET', url: '/v1/agent/whoami' });

      expect(response.statusCode).toBe(401);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.json()).toMatchObject({ service: 'bastion-gateway', status: 'unauthorized' });
      expect(response.body).not.toContain('credential');
      await server.close();
    },
  );

  it('maps approval status lifecycle, authentication, rate limits, and failures safely', async () => {
    const issued = issueAgentCredentialToken();
    const approvalRequestId = '24000000-0000-4000-8000-000000000001';
    const found = {
      response: {
        approvalRequestId,
        authorizationDecisionId: '25000000-0000-4000-8000-000000000001',
        authorizationRequestId: '26000000-0000-4000-8000-000000000001',
        createdAt: '2026-01-01T00:00:00.000Z',
        pendingExpiresAt: '2026-01-01T01:00:00.000Z',
        resolvedAt: null,
        schemaVersion: 1,
        status: 'pending',
        validUntil: null,
      },
      status: 'found',
    } satisfies ApprovalStatusOperationResult;
    const cases: readonly [ApprovalStatusOperationResult, number, string | undefined][] = [
      [found, 200, undefined],
      [{ status: 'invalid_request' }, 400, 'invalid_request'],
      [{ status: 'unauthenticated' }, 401, 'unauthorized'],
      [{ status: 'not_found' }, 404, 'not_found'],
      [{ retryAfterSeconds: 9, status: 'rate_limited' }, 429, 'rate_limited'],
    ];
    for (const [result, statusCode, error] of cases) {
      const service = vi.fn().mockResolvedValue(result);
      const server = makeServer(
        vi.fn().mockResolvedValue(undefined),
        undefined,
        undefined,
        service,
      );
      const response = await server.inject({
        headers: { authorization: `Bearer ${issued.rawToken}` },
        method: 'GET',
        url: `/v1/approval-requests/${approvalRequestId}`,
      });
      expect(response.statusCode).toBe(statusCode);
      expect(response.headers['cache-control']).toBe('no-store');
      if (error === undefined) expect(response.json()).toEqual(found.response);
      else expect(response.json()).toMatchObject({ error, schemaVersion: 1 });
      if (statusCode === 429) expect(response.headers['retry-after']).toBe('9');
      expect(service).toHaveBeenCalledWith(approvalRequestId, issued.rawToken);
      await server.close();
    }

    const server = makeServer(
      vi.fn().mockResolvedValue(undefined),
      undefined,
      undefined,
      vi.fn().mockRejectedValue(new Error('postgresql://private-sentinel')),
    );
    const unavailable = await server.inject({
      headers: { authorization: `Bearer ${issued.rawToken}` },
      method: 'GET',
      url: `/v1/approval-requests/${approvalRequestId}`,
    });
    expect(unavailable.statusCode).toBe(503);
    expect(unavailable.body).not.toContain('private-sentinel');
    await server.close();
  });

  it('rejects malformed status authentication and every unsupported method', async () => {
    const approvalRequestId = '27000000-0000-4000-8000-000000000001';
    const service = vi.fn();
    const server = makeServer(vi.fn().mockResolvedValue(undefined), undefined, undefined, service);
    const unauthorized = await server.inject({
      method: 'GET',
      url: `/v1/approval-requests/${approvalRequestId}`,
    });
    expect(unauthorized.statusCode).toBe(401);
    expect(unauthorized.headers['cache-control']).toBe('no-store');
    expect(service).not.toHaveBeenCalled();
    for (const method of ['HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE'] as const) {
      const response = await server.inject({
        method: method as 'GET',
        url: `/v1/approval-requests/${approvalRequestId}`,
      });
      expect(response.statusCode, method).toBe(405);
      expect(response.headers.allow, method).toBe('GET');
      expect(response.headers['cache-control'], method).toBe('no-store');
    }
    await server.close();
  });
});
