import { describe, expect, it, vi } from 'vitest';

import { issueAgentCredentialToken } from '@bastion/auth';
import type { GatewayConfig } from '@bastion/config';
import {
  MAX_EXECUTION_RESULT_BODY_BYTES,
  MAX_EXECUTION_START_BODY_BYTES,
  type ExecutionResultOperationResult,
  type ExecutionStartOperationResult,
  type ExecutionStatusOperationResult,
} from '@bastion/db';
import { createLogger } from '@bastion/observability';

import { buildServer } from '../src/app.js';

const config: GatewayConfig = Object.freeze({
  approvalPendingTtlSeconds: 3_600,
  approvalStatusRateLimitRequests: 120,
  approvalStatusRateLimitWindowSeconds: 60,
  authorizationRateLimitRequests: 60,
  authorizationRateLimitWindowSeconds: 60,
  deploymentEnvironment: 'test',
  environment: 'test',
  executionStartTtlSeconds: 900,
  executionStatusRateLimitRequests: 120,
  executionStatusRateLimitWindowSeconds: 60,
  executionWriteRateLimitRequests: 60,
  executionWriteRateLimitWindowSeconds: 60,
  host: '127.0.0.1',
  logLevel: 'silent',
  port: 3001,
  requestTimeoutMs: 10_000,
  shutdownGracePeriodMs: 15_000,
  trustedProxyCidrs: Object.freeze([]),
});

const executionId = '10000000-0000-4000-8000-000000000001';
const decisionId = '20000000-0000-4000-8000-000000000001';
const requestId = '30000000-0000-4000-8000-000000000001';

function serverWith(options: {
  get?: () => Promise<ExecutionStatusOperationResult>;
  result?: () => Promise<ExecutionResultOperationResult>;
  start?: () => Promise<ExecutionStartOperationResult>;
}) {
  return buildServer({
    authenticateAgent: async () => ({ authenticated: false, reason: 'invalid_credential' }),
    authorizeAgent: async () => ({ status: 'unauthenticated' }),
    checkDatabase: async () => undefined,
    config,
    getApprovalStatus: async () => ({ status: 'not_found' }),
    getExecutionStatus: options.get ?? (async () => ({ status: 'not_found' })),
    logger: createLogger({ environment: 'test', level: 'silent', service: 'execution-test' }),
    reportExecutionResult: options.result ?? (async () => ({ status: 'not_found' })),
    startExecution: options.start ?? (async () => ({ status: 'not_found' })),
  });
}

describe('execution gateway routes', () => {
  it('returns minimal no-store start, result, and status contracts', async () => {
    const issued = issueAgentCredentialToken();
    const start = vi.fn().mockResolvedValue({
      response: {
        authorizationDecisionId: decisionId,
        authorizationRequestId: requestId,
        executionId,
        idempotentReplay: false,
        schemaVersion: 1,
        startedAt: '2026-01-01T00:00:00.000Z',
        status: 'started',
      },
      status: 'started',
    } satisfies ExecutionStartOperationResult);
    const result = vi.fn().mockResolvedValue({
      response: {
        executionId,
        idempotentReplay: false,
        reportedAt: '2026-01-01T00:01:00.000Z',
        resultCode: 'PAYMENT_RECORDED',
        schemaVersion: 1,
        startedAt: '2026-01-01T00:00:00.000Z',
        status: 'succeeded',
      },
      status: 'recorded',
    } satisfies ExecutionResultOperationResult);
    const get = vi.fn().mockResolvedValue({
      response: {
        authorizationDecisionId: decisionId,
        authorizationRequestId: requestId,
        executionId,
        reportedAt: '2026-01-01T00:01:00.000Z',
        resultCode: 'PAYMENT_RECORDED',
        schemaVersion: 1,
        startedAt: '2026-01-01T00:00:00.000Z',
        status: 'succeeded',
      },
      status: 'found',
    } satisfies ExecutionStatusOperationResult);
    const server = serverWith({ get, result, start });
    const headers = {
      authorization: `Bearer ${issued.rawToken}`,
      'content-type': 'application/json',
      'idempotency-key': 'execution-idempotency-0001',
    };
    const started = await server.inject({
      headers,
      method: 'POST',
      payload: JSON.stringify({ authorizationDecisionId: decisionId, schemaVersion: 1 }),
      url: '/v1/executions',
    });
    const recorded = await server.inject({
      headers: { ...headers, 'idempotency-key': 'execution-result-000001' },
      method: 'POST',
      payload: JSON.stringify({ outcome: 'succeeded', schemaVersion: 1 }),
      url: `/v1/executions/${executionId}/result`,
    });
    const status = await server.inject({
      headers: { authorization: `Bearer ${issued.rawToken}` },
      method: 'GET',
      url: `/v1/executions/${executionId}`,
    });
    expect(started.statusCode).toBe(200);
    expect(recorded.statusCode).toBe(200);
    expect(status.statusCode).toBe(200);
    for (const response of [started, recorded, status]) {
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.body).not.toContain(issued.rawToken);
      expect(response.body).not.toContain('idempotency');
    }
    expect(start).toHaveBeenCalledOnce();
    expect(result).toHaveBeenCalledOnce();
    expect(get).toHaveBeenCalledWith(executionId, issued.rawToken);
    await server.close();
  });

  it.each([
    [{ status: 'invalid_request' } as const, 400],
    [{ status: 'unauthenticated' } as const, 401],
    [{ status: 'not_found' } as const, 404],
    [{ status: 'conflict' } as const, 409],
    [{ status: 'ineligible' } as const, 409],
    [{ retryAfterSeconds: 8, status: 'rate_limited' } as const, 429],
  ])('maps start failure %j safely', async (serviceResult, expectedStatus) => {
    const issued = issueAgentCredentialToken();
    const server = serverWith({ start: vi.fn().mockResolvedValue(serviceResult) });
    const response = await server.inject({
      headers: {
        authorization: `Bearer ${issued.rawToken}`,
        'content-type': 'application/json',
        'idempotency-key': 'execution-failure-0001',
      },
      method: 'POST',
      payload: JSON.stringify({ authorizationDecisionId: decisionId, schemaVersion: 1 }),
      url: '/v1/executions',
    });
    expect(response.statusCode).toBe(expectedStatus);
    expect(response.headers['cache-control']).toBe('no-store');
    if (expectedStatus === 429) expect(response.headers['retry-after']).toBe('8');
    expect(response.body).not.toContain('postgres');
    await server.close();
  });

  it('rejects malformed authentication before calling the service', async () => {
    const start = vi.fn();
    const server = serverWith({ start });
    const response = await server.inject({
      headers: {
        authorization: 'Bearer malformed',
        'content-type': 'application/json',
        'idempotency-key': 'execution-auth-000001',
      },
      method: 'POST',
      payload: '{}',
      url: '/v1/executions',
    });
    expect(response.statusCode).toBe(401);
    expect(start).not.toHaveBeenCalled();
    await server.close();
  });

  it('requires literal JSON, one idempotency key, and the operation body limits', async () => {
    const issued = issueAgentCredentialToken();
    const start = vi.fn().mockResolvedValue({ status: 'invalid_request' });
    const result = vi.fn().mockResolvedValue({ status: 'invalid_request' });
    const server = serverWith({ result, start });
    const base = {
      authorization: `Bearer ${issued.rawToken}`,
      'idempotency-key': 'execution-headers-0001',
    };
    const wrongType = await server.inject({
      headers: { ...base, 'content-type': 'application/json; charset=utf-8' },
      method: 'POST',
      payload: '{}',
      url: '/v1/executions',
    });
    const oversizedStart = await server.inject({
      headers: { ...base, 'content-type': 'application/json' },
      method: 'POST',
      payload: Buffer.alloc(MAX_EXECUTION_START_BODY_BYTES + 1, 32),
      url: '/v1/executions',
    });
    const exactStart = await server.inject({
      headers: { ...base, 'content-type': 'application/json' },
      method: 'POST',
      payload: Buffer.alloc(MAX_EXECUTION_START_BODY_BYTES, 32),
      url: '/v1/executions',
    });
    const oversizedResult = await server.inject({
      headers: {
        ...base,
        'content-type': 'application/json',
        'idempotency-key': 'execution-result-limit1',
      },
      method: 'POST',
      payload: Buffer.alloc(MAX_EXECUTION_RESULT_BODY_BYTES + 1, 32),
      url: `/v1/executions/${executionId}/result`,
    });
    expect(wrongType.statusCode).toBe(400);
    expect(oversizedStart.statusCode).toBe(400);
    expect(exactStart.statusCode).toBe(400);
    expect(oversizedResult.statusCode).toBe(400);
    expect(start).toHaveBeenCalledOnce();
    expect(start.mock.calls[0]?.[0].body).toHaveLength(MAX_EXECUTION_START_BODY_BYTES);
    expect(result).not.toHaveBeenCalled();
    await server.close();
  });

  it('returns sanitized no-store 503 responses', async () => {
    const issued = issueAgentCredentialToken();
    const server = serverWith({
      start: vi.fn().mockRejectedValue(new Error('postgresql://secret@private/result-metadata')),
    });
    const response = await server.inject({
      headers: {
        authorization: `Bearer ${issued.rawToken}`,
        'content-type': 'application/json',
        'idempotency-key': 'execution-unavailable01',
      },
      method: 'POST',
      payload: JSON.stringify({ authorizationDecisionId: decisionId, schemaVersion: 1 }),
      url: '/v1/executions',
    });
    expect(response.statusCode).toBe(503);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).not.toContain('secret');
    expect(response.body).not.toContain('postgresql');
    await server.close();
  });

  it('rejects every unsupported execution method with fixed allow headers', async () => {
    const server = serverWith({});
    for (const [url, allowed, methods] of [
      ['/v1/executions', 'POST', ['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE']],
      [
        `/v1/executions/${executionId}/result`,
        'POST',
        ['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE'],
      ],
      [
        `/v1/executions/${executionId}`,
        'GET',
        ['HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE'],
      ],
    ] as const) {
      for (const method of methods) {
        const response = await server.inject({ method: method as 'GET', url });
        expect(response.statusCode, `${method} ${url}`).toBe(405);
        expect(response.headers.allow).toBe(allowed);
        expect(response.headers['cache-control']).toBe('no-store');
      }
    }
    await server.close();
  });
});
