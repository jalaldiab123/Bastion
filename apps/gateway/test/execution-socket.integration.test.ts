import { connect } from 'node:net';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { issueAgentCredentialToken } from '@bastion/auth';
import type { GatewayConfig } from '@bastion/config';
import { parseExecutionStartBody, type ExecutionStartOperationResult } from '@bastion/db';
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

type SocketResponse = Readonly<{
  body: string;
  headers: Readonly<Record<string, string>>;
  status: number;
}>;

function parseResponse(raw: Buffer): SocketResponse {
  const separator = raw.indexOf('\r\n\r\n');
  const headerLines = raw.subarray(0, separator).toString('latin1').split('\r\n');
  const headers: Record<string, string> = {};
  for (const line of headerLines.slice(1)) {
    const index = line.indexOf(':');
    if (index > 0) headers[line.slice(0, index).toLowerCase()] = line.slice(index + 1).trim();
  }
  return {
    body: raw.subarray(separator + 4).toString('utf8'),
    headers,
    status: Number(headerLines[0]?.split(' ')[1]),
  };
}

async function sendRaw(port: number, request: Buffer | string): Promise<SocketResponse> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const socket = connect({ host: '127.0.0.1', port }, () => socket.end(request));
    socket.on('data', (chunk: Buffer) => chunks.push(chunk));
    socket.on('error', reject);
    socket.on('end', () => resolve(parseResponse(Buffer.concat(chunks))));
  });
}

describe('execution routes through a real Fastify socket', () => {
  const issued = issueAgentCredentialToken();
  const executionId = '10000000-0000-4000-8000-000000000001';
  const decisionId = '20000000-0000-4000-8000-000000000001';
  const requestId = '30000000-0000-4000-8000-000000000001';
  const startExecution = vi.fn(
    async ({ body }: Readonly<{ body: Uint8Array }>): Promise<ExecutionStartOperationResult> =>
      parseExecutionStartBody(body) === null
        ? { status: 'invalid_request' }
        : {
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
          },
  );
  const reportExecutionResult = vi.fn(async () => ({
    response: {
      executionId,
      idempotentReplay: false,
      reportedAt: '2026-01-01T00:01:00.000Z',
      resultCode: 'SOCKET_SUCCEEDED',
      schemaVersion: 1 as const,
      startedAt: '2026-01-01T00:00:00.000Z',
      status: 'succeeded' as const,
    },
    status: 'recorded' as const,
  }));
  const getExecutionStatus = vi.fn(async () => ({
    response: {
      authorizationDecisionId: decisionId,
      authorizationRequestId: requestId,
      executionId,
      reportedAt: '2026-01-01T00:01:00.000Z',
      resultCode: 'SOCKET_SUCCEEDED',
      schemaVersion: 1 as const,
      startedAt: '2026-01-01T00:00:00.000Z',
      status: 'succeeded' as const,
    },
    status: 'found' as const,
  }));
  const server = buildServer({
    authenticateAgent: async () => ({ authenticated: false, reason: 'invalid_credential' }),
    authorizeAgent: async () => ({ status: 'unauthenticated' }),
    checkDatabase: async () => undefined,
    config,
    getApprovalStatus: async () => ({ status: 'not_found' }),
    getExecutionStatus,
    logger: createLogger({ environment: 'test', level: 'silent', service: 'socket-test' }),
    reportExecutionResult,
    startExecution,
  });
  let port = 0;

  beforeAll(async () => {
    await server.listen({ host: '127.0.0.1', port: 0 });
    const address = server.server.address();
    if (address === null || typeof address === 'string') throw new Error('Socket unavailable');
    port = address.port;
  });

  afterAll(async () => server.close());

  it('accepts one exact header set and returns a no-store minimal response', async () => {
    const body = JSON.stringify({ authorizationDecisionId: decisionId, schemaVersion: 1 });
    const response = await sendRaw(
      port,
      `POST /v1/executions HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${issued.rawToken}\r\nIdempotency-Key: socket-execution-0001\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
    );
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).not.toContain(issued.rawToken);
    expect(startExecution).toHaveBeenCalledOnce();
  });

  it('completes result reporting and status retrieval through real sockets', async () => {
    const resultBody = JSON.stringify({
      outcome: 'succeeded',
      resultCode: 'SOCKET_SUCCEEDED',
      schemaVersion: 1,
    });
    const reported = await sendRaw(
      port,
      `POST /v1/executions/${executionId}/result HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${issued.rawToken}\r\nIdempotency-Key: socket-result-0000001\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(resultBody)}\r\nConnection: close\r\n\r\n${resultBody}`,
    );
    expect(reported.status).toBe(200);
    expect(reported.headers['cache-control']).toBe('no-store');
    expect(JSON.parse(reported.body)).toMatchObject({
      executionId,
      status: 'succeeded',
    });

    const status = await sendRaw(
      port,
      `GET /v1/executions/${executionId} HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${issued.rawToken}\r\nConnection: close\r\n\r\n`,
    );
    expect(status.status).toBe(200);
    expect(status.headers['cache-control']).toBe('no-store');
    expect(JSON.parse(status.body)).toMatchObject({ executionId, status: 'succeeded' });
    expect(reportExecutionResult).toHaveBeenCalledOnce();
    expect(getExecutionStatus).toHaveBeenCalledOnce();
  });

  it('rejects duplicate and comma-joined identity headers before the service', async () => {
    for (const headers of [
      `Authorization: Bearer ${issued.rawToken}\r\nAuthorization: Bearer ${issued.rawToken}`,
      `Authorization: Bearer ${issued.rawToken}, Bearer ${issued.rawToken}`,
      `Authorization: Bearer ${issued.rawToken}\r\nIdempotency-Key: socket-duplicate-0001\r\nIdempotency-Key: socket-duplicate-0001`,
    ]) {
      const response = await sendRaw(
        port,
        `POST /v1/executions HTTP/1.1\r\nHost: localhost\r\n${headers}\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`,
      );
      expect([400, 401]).toContain(response.status);
      expect(response.headers['cache-control']).toBe('no-store');
    }
    expect(startExecution).toHaveBeenCalledOnce();
  });

  it('rejects chunked overflow and malformed UTF-8 safely', async () => {
    const chunk = Buffer.alloc(4 * 1_024 + 1, 32);
    const prefix = Buffer.from(
      `POST /v1/executions HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer ${issued.rawToken}\r\nIdempotency-Key: socket-overflow-0001\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n${chunk.byteLength.toString(16)}\r\n`,
    );
    const overflow = await sendRaw(
      port,
      Buffer.concat([prefix, chunk, Buffer.from('\r\n0\r\n\r\n')]),
    );
    expect(overflow.status).toBe(400);
    expect(overflow.headers['cache-control']).toBe('no-store');

    const invalid = Buffer.from([0xc3, 0x28]);
    const malformed = await sendRaw(
      port,
      Buffer.concat([
        Buffer.from(
          `POST /v1/executions HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer ${issued.rawToken}\r\nIdempotency-Key: socket-utf8-0000001\r\nContent-Type: application/json\r\nContent-Length: ${invalid.byteLength}\r\nConnection: close\r\n\r\n`,
        ),
        invalid,
      ]),
    );
    expect(malformed.status).toBe(400);
    expect(malformed.headers['cache-control']).toBe('no-store');
    expect(startExecution).toHaveBeenCalledTimes(2);
  });
});
