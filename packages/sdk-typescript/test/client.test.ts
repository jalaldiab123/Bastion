import { readFile } from 'node:fs/promises';

import { describe, expect, it, vi } from 'vitest';

import { BastionClient, generateIdempotencyKey, validateIdempotencyKey } from '../src/client.js';
import {
  AuthenticationError,
  ConflictError,
  RateLimitError,
  ServiceUnavailableError,
  UnsupportedSchemaVersionError,
  ValidationError,
} from '../src/errors.js';
import {
  agentIdentityResponseSchema,
  approvalStatusResponseSchema,
  authorizationResponseSchema,
  executionResultResponseSchema,
  executionStartResponseSchema,
  executionStatusResponseSchema,
} from '../src/schemas.js';

const fixture = JSON.parse(
  await readFile(
    new URL('../../../contracts/agent-api/fixtures/agent-api.json', import.meta.url),
    'utf8',
  ),
) as Record<string, unknown>;
const credential =
  'bst_agent_v1.11111111-1111-4111-8111-111111111111.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

function jsonResponse(
  body: unknown,
  status = 200,
  headers: ConstructorParameters<typeof Headers>[0] = {},
): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'cache-control': 'no-store', 'content-type': 'application/json', ...headers },
    status,
  });
}

describe('BastionClient', () => {
  it('validates every shared response fixture', () => {
    for (const response of Object.values(
      fixture['authorizationResponses'] as Record<string, unknown>,
    )) {
      expect(authorizationResponseSchema.parse(response)).toBeDefined();
    }
    for (const response of Object.values(fixture['approvalStatuses'] as Record<string, unknown>)) {
      expect(approvalStatusResponseSchema.parse(response)).toBeDefined();
    }
    expect(
      executionStartResponseSchema.parse(
        (fixture['executionStart'] as Record<string, unknown>)['response'],
      ),
    ).toBeDefined();
    expect(
      executionResultResponseSchema.parse(
        (fixture['executionResult'] as Record<string, unknown>)['response'],
      ),
    ).toBeDefined();
    for (const response of Object.values(fixture['executionStatuses'] as Record<string, unknown>)) {
      expect(executionStatusResponseSchema.parse(response)).toBeDefined();
    }
  });

  it('retries a mutation with identical bytes and idempotency key', async () => {
    const calls: Array<{ body: string; key: string }> = [];
    const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      calls.push({
        body: new TextDecoder().decode(init?.body as Uint8Array),
        key: new Headers(init?.headers).get('idempotency-key') ?? '',
      });
      return calls.length === 1
        ? jsonResponse({ error: 'service_unavailable', requestId: 'safe', schemaVersion: 1 }, 503)
        : jsonResponse((fixture['authorization'] as Record<string, unknown>)['response']);
    });
    const client = new BastionClient({
      baseUrl: 'http://localhost:3001',
      credential,
      fetch: fetchMock as typeof fetch,
      requestTimeoutMs: 1_000,
      totalTimeoutMs: 5_000,
    });
    const result = await client.authorize(
      (fixture['authorization'] as Record<string, unknown>)['request'] as never,
      { idempotencyKey: fixture['idempotencyKey'] as string },
    );
    expect(result.idempotencyKey).toBe(fixture['idempotencyKey']);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual(calls[1]);
  });

  it('does not retry conflicts', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ error: 'idempotency_conflict', requestId: 'safe', schemaVersion: 1 }, 409),
    );
    const client = new BastionClient({
      baseUrl: 'http://127.0.0.1:3001',
      credential,
      fetch: fetchMock as typeof fetch,
    });
    await expect(
      client.authorize((fixture['authorization'] as Record<string, unknown>)['request'] as never, {
        idempotencyKey: fixture['idempotencyKey'] as string,
      }),
    ).rejects.toBeInstanceOf(ConflictError);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([
    ['authentication', AuthenticationError],
    ['conflict', ConflictError],
    ['rateLimit', RateLimitError],
    ['serviceUnavailable', ServiceUnavailableError],
    ['validation', ValidationError],
  ] as const)('maps the shared %s error fixture safely', async (name, expected) => {
    const item = (fixture['errors'] as Record<string, Record<string, unknown>>)[name];
    if (item === undefined) throw new Error('error fixture missing');
    const fetchMock = vi.fn(async () =>
      jsonResponse(item['body'], item['status'] as number, {
        ...(typeof item['retryAfter'] === 'string' ? { 'retry-after': item['retryAfter'] } : {}),
      }),
    );
    const client = new BastionClient({
      baseUrl: 'http://localhost:3001',
      credential,
      fetch: fetchMock as typeof fetch,
      maxAttempts: 1,
    });
    await expect(client.whoami()).rejects.toBeInstanceOf(expected);
  });

  it('maps authentication failures without credential leakage', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ error: 'unauthorized', requestId: 'safe', schemaVersion: 1 }, 401),
    );
    const client = new BastionClient({
      baseUrl: 'http://localhost:3001',
      credential,
      fetch: fetchMock as typeof fetch,
    });
    let thrown: unknown;
    try {
      await client.getExecutionStatus('44444444-4444-4444-8444-444444444444');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(AuthenticationError);
    expect(String(thrown)).not.toContain(credential);
  });

  it('rejects duplicate response keys and unsupported versions', async () => {
    const duplicate = vi.fn(
      async () => new Response('{"schemaVersion":2,"schemaVersion":2}', { status: 200 }),
    );
    const client = new BastionClient({
      baseUrl: 'http://localhost:3001',
      credential,
      fetch: duplicate as typeof fetch,
    });
    await expect(
      client.authorize((fixture['authorization'] as Record<string, unknown>)['request'] as never, {
        idempotencyKey: fixture['idempotencyKey'] as string,
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    const version = vi.fn(async () => jsonResponse({ schemaVersion: 3 }));
    const second = new BastionClient({
      baseUrl: 'http://localhost:3001',
      credential,
      fetch: version as typeof fetch,
    });
    await expect(
      second.authorize((fixture['authorization'] as Record<string, unknown>)['request'] as never, {
        idempotencyKey: fixture['idempotencyKey'] as string,
      }),
    ).rejects.toBeInstanceOf(UnsupportedSchemaVersionError);
  });

  it('generates bounded URL-safe idempotency keys', () => {
    const first = generateIdempotencyKey();
    const second = generateIdempotencyKey();
    expect(validateIdempotencyKey(first)).toBe(first);
    expect(first).not.toBe(second);
    expect(() => validateIdempotencyKey('short')).toThrow(ValidationError);
  });

  it('rejects insecure remote and path-bearing base URLs', () => {
    expect(() => new BastionClient({ baseUrl: 'http://gateway.example.com', credential })).toThrow(
      ValidationError,
    );
    expect(
      () => new BastionClient({ baseUrl: 'https://gateway.example.com/private', credential }),
    ).toThrow(ValidationError);
  });

  it('rejects browser use and unsafe user-agent suffixes', () => {
    vi.stubGlobal('window', {});
    expect(() => new BastionClient({ baseUrl: 'http://localhost:3001', credential })).toThrow(
      ValidationError,
    );
    vi.unstubAllGlobals();
    expect(
      () =>
        new BastionClient({
          baseUrl: 'http://localhost:3001',
          credential,
          userAgentSuffix: 'unsafe value',
        }),
    ).toThrow(ValidationError);
  });

  it('emits only bounded sanitized logger events and never serializes credentials', async () => {
    const events: unknown[] = [];
    const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      expect(new Headers(init?.headers).get('user-agent')).toBe('@bastion/sdk/0.1.0 sample/1.0');
      return jsonResponse({
        identity: {
          agentDisplayName: 'Synthetic agent',
          agentId: '33333333-3333-4333-8333-333333333333',
          agentStatus: 'active',
          credentialPublicPrefix: 'bst_agent_v1.safe',
          environmentId: '22222222-2222-4222-8222-222222222222',
          organizationId: '11111111-1111-4111-8111-111111111111',
        },
        requestId: '44444444-4444-4444-8444-444444444444',
        service: 'bastion-gateway',
        status: 'authenticated',
        timestamp: '2026-07-20T12:00:00.000Z',
      });
    });
    const client = new BastionClient({
      baseUrl: 'http://localhost:3001',
      credential,
      fetch: fetchMock as typeof fetch,
      logger: (event) => events.push(event),
      userAgentSuffix: 'sample/1.0',
    });
    expect(agentIdentityResponseSchema.parse(await client.whoami())).toBeDefined();
    expect(events).toEqual([{ attempt: 1, category: 'request_complete', status: 200 }]);
    expect(JSON.stringify({ client, events })).not.toContain(credential);
  });

  it('rejects impossible successful response combinations', () => {
    const allow = (fixture['authorizationResponses'] as Record<string, unknown>)['allow'] as Record<
      string,
      unknown
    >;
    expect(
      authorizationResponseSchema.safeParse({
        ...allow,
        approval: {
          approvalRequestId: '33333333-3333-4333-8333-333333333333',
          expiresAt: null,
          status: 'pending',
          statusPath: '/v1/approval-requests/33333333-3333-4333-8333-333333333333',
        },
      }).success,
    ).toBe(false);
    const started = (fixture['executionStatuses'] as Record<string, unknown>)['started'] as Record<
      string,
      unknown
    >;
    expect(
      executionStatusResponseSchema.safeParse({
        ...started,
        reportedAt: '2026-07-20T12:02:00.000Z',
      }).success,
    ).toBe(false);
  });
});
