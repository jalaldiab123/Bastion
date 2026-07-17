import { randomUUID } from 'node:crypto';
import { connect } from 'node:net';
import { Writable } from 'node:stream';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { issueAgentCredentialToken } from '@bastion/auth';
import type { GatewayConfig } from '@bastion/config';
import { parseAuthorizationRequestBody, type AuthorizationOperationResult } from '@bastion/db';
import { createLogger } from '@bastion/observability';

import { buildServer } from '../src/app.js';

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
  logLevel: 'info',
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

function parseSocketResponse(response: Buffer): SocketResponse {
  const separator = response.indexOf('\r\n\r\n');
  const headerText = response.subarray(0, separator).toString('latin1');
  const lines = headerText.split('\r\n');
  const status = Number(lines[0]?.split(' ')[1]);
  const headers: Record<string, string> = {};
  for (const line of lines.slice(1)) {
    const index = line.indexOf(':');
    if (index > 0) headers[line.slice(0, index).toLowerCase()] = line.slice(index + 1).trim();
  }
  return {
    body: separator < 0 ? '' : response.subarray(separator + 4).toString('utf8'),
    headers,
    status,
  };
}

async function rawRequest(port: number, request: Buffer): Promise<SocketResponse> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const socket = connect({ host: '127.0.0.1', port });
    socket.on('connect', () => socket.end(request));
    socket.on('data', (chunk: Buffer) => chunks.push(chunk));
    socket.on('end', () => resolve(parseSocketResponse(Buffer.concat(chunks))));
    socket.on('error', reject);
  });
}

describe.sequential('authorization actual-socket boundary', () => {
  const issued = issueAgentCredentialToken();
  const approvalRequestId = '10000000-0000-4000-8000-000000000001';
  const decisions = new Map<
    string,
    Readonly<{ requestHash: string; result: AuthorizationOperationResult }>
  >();
  const logLines: string[] = [];
  let port = 0;
  let rateLimited = false;
  let revoked = false;
  const destination = new Writable({
    write(chunk, _encoding, callback) {
      logLines.push(String(chunk));
      callback();
    },
  });
  const server = buildServer({
    authenticateAgent: async () => ({ authenticated: false, reason: 'invalid_credential' }),
    authorizeAgent: async ({ body, idempotencyKey, rawToken }) => {
      if (rawToken !== issued.rawToken || revoked) return { status: 'unauthenticated' };
      if (rateLimited) return { retryAfterSeconds: 1, status: 'rate_limited' };
      const parsed = parseAuthorizationRequestBody(body);
      if (parsed === null) return { status: 'invalid_request' };
      const requestHash = JSON.stringify(parsed);
      const existing = decisions.get(idempotencyKey);
      if (existing !== undefined) {
        if (existing.requestHash !== requestHash) return { status: 'conflict' };
        if (existing.result.status !== 'decided')
          throw new Error('Stored test decision is invalid');
        return {
          response: { ...existing.result.response, idempotentReplay: true },
          status: 'decided',
        };
      }
      const amount = typeof parsed.attributes.amount === 'number' ? parsed.attributes.amount : 0;
      const effect: 'allow' | 'approval_required' | 'deny' =
        parsed.action === 'unknown'
          ? 'deny'
          : amount >= 10_000
            ? 'deny'
            : amount >= 1_000
              ? 'approval_required'
              : 'allow';
      const defaulted = parsed.action === 'unknown';
      const result = {
        response: {
          ...(effect === 'approval_required'
            ? {
                approval: {
                  approvalRequestId,
                  expiresAt: '2026-07-13T01:00:00.000Z',
                  status: 'pending' as const,
                  statusPath: `/v1/approval-requests/${approvalRequestId}`,
                },
              }
            : {}),
          decidedAt: '2026-07-13T00:00:00.000Z',
          decisionId: randomUUID(),
          defaulted,
          effect,
          engineVersion: '1.0.0',
          idempotentReplay: false,
          matchedRules: [],
          reasonCode: defaulted ? 'NO_MATCHING_RULE' : `${effect.toUpperCase()}_TEST`,
          requestId: randomUUID(),
          schemaVersion: 2 as const,
          systemFailure: false,
        },
        status: 'decided' as const,
      } satisfies AuthorizationOperationResult;
      decisions.set(idempotencyKey, { requestHash, result });
      return result;
    },
    checkDatabase: async () => undefined,
    config,
    getApprovalStatus: async (requestedId, rawToken) =>
      rawToken === issued.rawToken && requestedId === approvalRequestId
        ? {
            response: {
              approvalRequestId,
              authorizationDecisionId: '20000000-0000-4000-8000-000000000001',
              authorizationRequestId: '30000000-0000-4000-8000-000000000001',
              createdAt: '2026-07-13T00:00:00.000Z',
              pendingExpiresAt: '2026-07-13T01:00:00.000Z',
              resolvedAt: null,
              schemaVersion: 1,
              status: 'pending',
              validUntil: null,
            },
            status: 'found',
          }
        : { status: 'not_found' },
    logger: createLogger(
      { environment: 'test', level: 'info', service: 'gateway-socket-test' },
      destination,
    ),
  });

  beforeAll(async () => {
    await server.listen({ host: '127.0.0.1', port: 0 });
    const address = server.server.address();
    if (address === null || typeof address === 'string')
      throw new Error('Socket address unavailable');
    port = address.port;
  });

  afterAll(async () => {
    await server.close();
  });

  function requestBody(amount: number, action = 'create'): string {
    return JSON.stringify({
      action,
      attributes: { amount, privateValue: 'socket-private-sentinel' },
      schemaVersion: 1,
      tool: 'invoice_payment',
    });
  }

  async function authorize(key: string, body: string): Promise<Response> {
    return fetch(`http://127.0.0.1:${String(port)}/v1/authorize`, {
      body,
      headers: {
        authorization: `Bearer ${issued.rawToken}`,
        'content-type': 'application/json',
        'idempotency-key': key,
      },
      method: 'POST',
    });
  }

  it('covers real-socket decisions, replay, conflicts, revocation, rate limits, and raw framing', async () => {
    for (const [key, body, effect] of [
      ['socket-allow-0001', requestBody(500), 'allow'],
      ['socket-approval-0001', requestBody(1_000), 'approval_required'],
      ['socket-deny-000001', requestBody(10_000), 'deny'],
      ['socket-default-001', requestBody(1, 'unknown'), 'deny'],
    ] as const) {
      const response = await authorize(key, body);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.json()).toMatchObject({ effect });
    }
    const status = await fetch(
      `http://127.0.0.1:${String(port)}/v1/approval-requests/${approvalRequestId}`,
      { headers: { authorization: `Bearer ${issued.rawToken}` } },
    );
    expect(status.status).toBe(200);
    expect(status.headers.get('cache-control')).toBe('no-store');
    expect(await status.json()).toMatchObject({ approvalRequestId, status: 'pending' });

    const first = await authorize('socket-replay-0001', requestBody(500));
    const firstBody = (await first.json()) as { decisionId: string; requestId: string };
    const replay = await authorize('socket-replay-0001', requestBody(500));
    expect(await replay.json()).toMatchObject({
      decisionId: firstBody.decisionId,
      idempotentReplay: true,
      requestId: firstBody.requestId,
    });
    const conflict = await authorize('socket-replay-0001', requestBody(501));
    expect(conflict.status).toBe(409);
    expect(conflict.headers.get('cache-control')).toBe('no-store');

    rateLimited = true;
    const limited = await authorize('socket-limited-001', requestBody(1));
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('1');
    rateLimited = false;
    revoked = true;
    const unauthorized = await authorize('socket-revoked-001', requestBody(1));
    expect(unauthorized.status).toBe(401);
    revoked = false;

    const body = Buffer.from(requestBody(1));
    const common = [
      'POST /v1/authorize HTTP/1.1',
      `Host: 127.0.0.1:${String(port)}`,
      'Connection: close',
      'Content-Type: application/json',
      'Idempotency-Key: socket-raw-header-01',
    ];
    const duplicateAuthorization = await rawRequest(
      port,
      Buffer.from(
        [
          ...common,
          `Authorization: Bearer ${issued.rawToken}`,
          `Authorization: Bearer ${issued.rawToken}`,
          `Content-Length: ${String(body.byteLength)}`,
          '',
          body.toString(),
        ].join('\r\n'),
      ),
    );
    expect(duplicateAuthorization.status).toBe(401);
    expect(duplicateAuthorization.headers['cache-control']).toBe('no-store');

    const duplicateIdempotency = await rawRequest(
      port,
      Buffer.from(
        [
          ...common,
          `Authorization: Bearer ${issued.rawToken}`,
          'Idempotency-Key: socket-raw-header-02',
          `Content-Length: ${String(body.byteLength)}`,
          '',
          body.toString(),
        ].join('\r\n'),
      ),
    );
    expect(duplicateIdempotency.status).toBe(400);
    expect(duplicateIdempotency.headers['cache-control']).toBe('no-store');

    const commaJoined = await rawRequest(
      port,
      Buffer.from(
        [
          ...common,
          `Authorization: Bearer ${issued.rawToken}, Bearer ${issued.rawToken}`,
          `Content-Length: ${String(body.byteLength)}`,
          '',
          body.toString(),
        ].join('\r\n'),
      ),
    );
    expect(commaJoined.status).toBe(401);

    const oversizedChunk = Buffer.alloc(32 * 1_024 + 1, 97);
    const chunked = await rawRequest(
      port,
      Buffer.concat([
        Buffer.from(
          [
            ...common,
            `Authorization: Bearer ${issued.rawToken}`,
            'Transfer-Encoding: chunked',
            '',
            `${oversizedChunk.byteLength.toString(16)}\r\n`,
          ].join('\r\n'),
        ),
        oversizedChunk,
        Buffer.from('\r\n0\r\n\r\n'),
      ]),
    );
    expect(chunked.status).toBe(400);
    expect(chunked.headers['cache-control']).toBe('no-store');

    const malformedUtf8 = await rawRequest(
      port,
      Buffer.concat([
        Buffer.from(
          [...common, `Authorization: Bearer ${issued.rawToken}`, 'Content-Length: 2', '', ''].join(
            '\r\n',
          ),
        ),
        Buffer.from([0xc3, 0x28]),
      ]),
    );
    expect(malformedUtf8.status).toBe(400);
    expect(malformedUtf8.headers['cache-control']).toBe('no-store');

    const misleadingLength = await rawRequest(
      port,
      Buffer.from(
        [...common, `Authorization: Bearer ${issued.rawToken}`, 'Content-Length: 1', '', '{}'].join(
          '\r\n',
        ),
      ),
    );
    expect(misleadingLength.status).not.toBe(200);
    expect(logLines.join('')).not.toContain(issued.rawToken);
    expect(logLines.join('')).not.toContain('socket-private-sentinel');
  });
});
