import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import {
  AuthenticationError,
  BastionExecutorClient,
  ConflictError,
  NotFoundError,
  RateLimitError,
  ValidationError,
} from '@bastion/sdk';
import type {
  ExecutionAuthorizationCompleteRequest,
  ExecutionAuthorizationCompleteResponse,
  ExecutionAuthorizationRedeemRequest,
  ExecutionAuthorizationRedeemResponse,
  IdempotentResult,
} from '@bastion/sdk';

import { createExecutorServer, loadConfig, recheckTrustedRefundAttributes } from './service.js';
import type { ExecutorCallOptions, ExecutorClientLike } from './service.js';

const EXECUTOR_ID = '11111111-1111-4111-8111-111111111111';
const REFERENCE = 'test-reference-token-0123456789abcdef-SECRETREF';
const CREDENTIAL = 'executor-credential-SECRETVALUE-for-tests';
const GATEWAY = 'http://127.0.0.1:3101';

type RedeemCall = ExecutionAuthorizationRedeemRequest;
type CompleteCall = Readonly<{
  executionAuthorizationId: string;
  input: ExecutionAuthorizationCompleteRequest;
  options?: ExecutorCallOptions | undefined;
}>;

function redeemResult(): IdempotentResult<ExecutionAuthorizationRedeemResponse> {
  return {
    idempotencyKey: 'test-idempotency-key-0123456789',
    response: {
      authorizationDecisionId: '22222222-2222-4222-8222-222222222222',
      authorizationRequestId: '33333333-3333-4333-8333-333333333333',
      canonicalRequestDigest: 'a'.repeat(64),
      executionAuthorizationId: EXECUTOR_ID,
      externalReference: null,
      presentedParams: {
        action: 'issue_refund',
        approvalContext: null,
        attributes: { amount_cents: 4500, currency: 'USD', order_eligible: true },
        resourceType: 'support_refund',
        tool: 'support_refund',
      },
      schemaVersion: 1,
      status: 'redeemed',
    },
  };
}

function completeResult(): IdempotentResult<ExecutionAuthorizationCompleteResponse> {
  return {
    idempotencyKey: 'test-idempotency-key-0123456789',
    response: {
      completedAt: '2026-12-28T00:00:00.000Z',
      executionAuthorizationId: EXECUTOR_ID,
      idempotentReplay: false,
      resultCode: 'REFUND_RECORDED',
      schemaVersion: 1,
      status: 'succeeded',
    },
  };
}

class StubExecutorClient implements ExecutorClientLike {
  readonly completeCalls: CompleteCall[] = [];
  readonly redeemCalls: RedeemCall[] = [];
  readonly redeemOptions: Array<ExecutorCallOptions | undefined> = [];
  completeError: unknown;
  redeemError: unknown;

  async redeemExecutionAuthorization(
    input: ExecutionAuthorizationRedeemRequest,
    options?: ExecutorCallOptions | undefined,
  ): Promise<IdempotentResult<ExecutionAuthorizationRedeemResponse>> {
    this.redeemCalls.push(input);
    this.redeemOptions.push(options);
    if (this.redeemError !== undefined) throw this.redeemError;
    return redeemResult();
  }

  async completeExecutionAuthorization(
    executionAuthorizationId: string,
    input: ExecutionAuthorizationCompleteRequest,
    options?: ExecutorCallOptions | undefined,
  ): Promise<IdempotentResult<ExecutionAuthorizationCompleteResponse>> {
    this.completeCalls.push({ executionAuthorizationId, input, options });
    if (this.completeError !== undefined) throw this.completeError;
    return completeResult();
  }
}

const running: Array<{ baseUrl: string; close: () => Promise<void> }> = [];

async function startService(client: StubExecutorClient) {
  const { ledger, server } = createExecutorServer({ client });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const entry = {
    baseUrl,
    close: (): Promise<void> =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
  running.push(entry);
  return { baseUrl, ledger };
}

afterEach(async () => {
  while (running.length > 0) {
    const entry = running.pop();
    if (entry !== undefined) await entry.close();
  }
});

async function postJson(
  baseUrl: string,
  path: string,
  body: unknown,
): Promise<{ body: Record<string, unknown>; status: number; text: string }> {
  const response = await fetch(`${baseUrl}${path}`, {
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  });
  const text = await response.text();
  return { body: JSON.parse(text) as Record<string, unknown>, status: response.status, text };
}

const here = dirname(fileURLToPath(import.meta.url));

describe('loadConfig (fail closed, executor credential only)', () => {
  it('throws when BASTION_EXECUTOR_CREDENTIAL is missing or empty', () => {
    expect(() => loadConfig({ BASTION_GATEWAY_URL: GATEWAY })).toThrow(
      /BASTION_EXECUTOR_CREDENTIAL/,
    );
    expect(() =>
      loadConfig({ BASTION_GATEWAY_URL: GATEWAY, BASTION_EXECUTOR_CREDENTIAL: '   ' }),
    ).toThrow(/BASTION_EXECUTOR_CREDENTIAL/);
  });

  it('still fails when only an agent credential is set (no fallback)', () => {
    const agentOnly: Record<string, string | undefined> = {
      BASTION_GATEWAY_URL: GATEWAY,
    };
    agentOnly['BASTION_AGENT' + '_CREDENTIAL'] = 'some-agent-credential-value';
    expect(() => loadConfig(agentOnly)).toThrow(/BASTION_EXECUTOR_CREDENTIAL/);
  });

  it('throws when the gateway URL is missing or not loopback-https safe', () => {
    expect(() => loadConfig({ BASTION_EXECUTOR_CREDENTIAL: CREDENTIAL })).toThrow(
      /BASTION_GATEWAY_URL/,
    );
    expect(() =>
      loadConfig({
        BASTION_EXECUTOR_CREDENTIAL: CREDENTIAL,
        BASTION_GATEWAY_URL: 'http://example.com:3101',
      }),
    ).toThrow(/BASTION_GATEWAY_URL/);
    expect(() =>
      loadConfig({
        BASTION_EXECUTOR_CREDENTIAL: CREDENTIAL,
        BASTION_GATEWAY_URL: 'http://127.0.0.1:3101/api',
      }),
    ).toThrow(/BASTION_GATEWAY_URL/);
  });

  it('applies host/port defaults and rejects a bad port', () => {
    const config = loadConfig({
      BASTION_EXECUTOR_CREDENTIAL: CREDENTIAL,
      BASTION_GATEWAY_URL: GATEWAY,
    });
    expect(config.host).toBe('127.0.0.1');
    expect(config.port).toBe(3200);
    expect(config.gatewayUrl).toBe(GATEWAY);
    expect(() =>
      loadConfig({
        BASTION_EXECUTOR_CREDENTIAL: CREDENTIAL,
        BASTION_GATEWAY_URL: GATEWAY,
        EXECUTOR_SERVICE_PORT: '3200abc',
      }),
    ).toThrow(/EXECUTOR_SERVICE_PORT/);
    expect(() =>
      loadConfig({
        BASTION_EXECUTOR_CREDENTIAL: CREDENTIAL,
        BASTION_GATEWAY_URL: GATEWAY,
        EXECUTOR_SERVICE_PORT: '0',
      }),
    ).toThrow(/EXECUTOR_SERVICE_PORT/);
  });

  it('error messages never contain credential values', () => {
    let message = '';
    try {
      loadConfig({
        BASTION_EXECUTOR_CREDENTIAL: CREDENTIAL,
        BASTION_GATEWAY_URL: 'not a url',
      });
    } catch (err) {
      message = err instanceof Error ? err.message : '';
    }
    expect(message).not.toContain(CREDENTIAL);
  });
});

describe('service source isolation', () => {
  it('reads no agent credential env var and imports only node:http/node:fs + @bastion/sdk + trusted-records', () => {
    const source = readFileSync(join(here, 'service.ts'), 'utf8');
    expect(source).not.toContain('BASTION_AGENT' + '_CREDENTIAL');
    expect(source).not.toMatch(/\bBastionClient\b/);
    const imports = [...source.matchAll(/from '([^']+)'/gu)].map((m) => m[1]);
    for (const specifier of imports) {
      expect(
        specifier === 'node:http' ||
          specifier === 'node:fs' ||
          specifier === '@bastion/sdk' ||
          specifier === '../sdk/typescript/trusted-records.js',
      ).toBe(true);
    }
    expect(source).toContain('BastionExecutorClient');
  });

  it('real BastionExecutorClient exposes redeem/complete only, no agent methods', () => {
    const client = new BastionExecutorClient({ baseUrl: GATEWAY, credential: CREDENTIAL });
    const surface = client as unknown as Record<string, unknown>;
    expect(typeof surface['redeemExecutionAuthorization']).toBe('function');
    expect(typeof surface['completeExecutionAuthorization']).toBe('function');
    for (const forbidden of [
      'authorize',
      'issueExecutionAuthorization',
      'whoami',
      'startExecution',
      'reportExecutionResult',
      'getApprovalStatus',
      'waitForApproval',
      'getExecutionStatus',
    ]) {
      expect(forbidden in client).toBe(false);
    }
  });
});

describe('HTTP surface', () => {
  it('GET /health returns the fixed body without credential info', async () => {
    const stub = new StubExecutorClient();
    const { baseUrl } = await startService(stub);
    const response = await fetch(`${baseUrl}/health`);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      service: 'isolated-executor',
      status: 'ok',
    });
  });

  it('unknown and forbidden routes are 404 safe JSON', async () => {
    const stub = new StubExecutorClient();
    const { baseUrl } = await startService(stub);
    const probes: Array<{ method: string; path: string }> = [
      { method: 'GET', path: '/authorize' },
      { method: 'POST', path: '/authorize' },
      { method: 'POST', path: '/issue' },
      { method: 'GET', path: '/whoami' },
      { method: 'POST', path: '/start' },
      { method: 'POST', path: '/report' },
      { method: 'GET', path: '/redeem' },
      { method: 'POST', path: '/health' },
      { method: 'GET', path: '/unknown' },
      { method: 'POST', path: '/redeem/anything' },
    ];
    for (const probe of probes) {
      const response = await fetch(`${baseUrl}${probe.path}`, { method: probe.method });
      expect(response.status, `${probe.method} ${probe.path}`).toBe(404);
      await expect(response.json()).resolves.toEqual({ error: 'NotFoundError' });
    }
    expect(stub.redeemCalls).toHaveLength(0);
    expect(stub.completeCalls).toHaveLength(0);
  });

  it('redeem forwards exact params (with schemaVersion injected) and sanitizes the response', async () => {
    const stub = new StubExecutorClient();
    const { baseUrl, ledger } = await startService(stub);
    const result = await postJson(baseUrl, '/redeem', {
      action: 'issue_refund',
      attributes: {
        amount_cents: 4500,
        currency: 'USD',
        customer_id: 'cust-alice',
        order_eligible: true,
        order_id: 'order-1001',
      },
      reference: REFERENCE,
      resourceType: 'support_refund',
      tool: 'support_refund',
    });
    expect(result.status).toBe(200);
    expect(stub.redeemCalls).toEqual([
      {
        action: 'issue_refund',
        attributes: {
          amount_cents: 4500,
          currency: 'USD',
          customer_id: 'cust-alice',
          order_eligible: true,
          order_id: 'order-1001',
        },
        reference: REFERENCE,
        resourceType: 'support_refund',
        schemaVersion: 1,
        tool: 'support_refund',
      },
    ]);
    expect(result.body).toEqual({
      executionAuthorizationId: EXECUTOR_ID,
      presentedParams: {
        action: 'issue_refund',
        approvalContext: null,
        attributes: { amount_cents: 4500, currency: 'USD', order_eligible: true },
        resourceType: 'support_refund',
        tool: 'support_refund',
      },
      status: 'redeemed',
    });
    expect(result.text).not.toContain(REFERENCE);
    expect(result.text).not.toContain(CREDENTIAL);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({
      action: 'issue_refund',
      amount_cents: 4500,
      executionAuthorizationId: EXECUTOR_ID,
      simulated: true,
      tool: 'support_refund',
    });
    expect(typeof ledger[0]?.at).toBe('string');
  });

  it('complete forwards (id, input) and returns sanitized fields', async () => {
    const stub = new StubExecutorClient();
    const { baseUrl } = await startService(stub);
    const result = await postJson(baseUrl, '/complete', {
      executionAuthorizationId: EXECUTOR_ID,
      outcome: 'succeeded',
      resultCode: 'REFUND_RECORDED',
    });
    expect(result.status).toBe(200);
    expect(stub.completeCalls).toEqual([
      {
        executionAuthorizationId: EXECUTOR_ID,
        input: { outcome: 'succeeded', resultCode: 'REFUND_RECORDED', schemaVersion: 1 },
      },
    ]);
    expect(result.body).toEqual({
      executionAuthorizationId: EXECUTOR_ID,
      idempotentReplay: false,
      status: 'succeeded',
    });
  });

  it('missing fields are 400 without calling the gateway client', async () => {
    const stub = new StubExecutorClient();
    const { baseUrl } = await startService(stub);
    const badRedeem = await postJson(baseUrl, '/redeem', { action: 'issue_refund' });
    expect(badRedeem.status).toBe(400);
    expect(badRedeem.body).toEqual({ error: 'ValidationError' });
    const badComplete = await postJson(baseUrl, '/complete', { outcome: 'succeeded' });
    expect(badComplete.status).toBe(400);
    const badOutcome = await postJson(baseUrl, '/complete', {
      executionAuthorizationId: EXECUTOR_ID,
      outcome: 'maybe',
    });
    expect(badOutcome.status).toBe(400);
    expect(stub.redeemCalls).toHaveLength(0);
    expect(stub.completeCalls).toHaveLength(0);
  });

  it('invalid JSON and non-object bodies are 400, oversize bodies are 413', async () => {
    const stub = new StubExecutorClient();
    const { baseUrl } = await startService(stub);
    const invalid = await postJson(baseUrl, '/redeem', '{not json');
    expect(invalid.status).toBe(400);
    const arrayBody = await postJson(baseUrl, '/redeem', '[1,2,3]');
    expect(arrayBody.status).toBe(400);
    const oversize = await postJson(baseUrl, '/redeem', 'x'.repeat(70 * 1024));
    expect(oversize.status).toBe(413);
    expect(stub.redeemCalls).toHaveLength(0);
  });
});

describe('gateway error mapping (safe bodies, no echo)', () => {
  it.each([
    ['ConflictError', () => new ConflictError('altered params'), 409],
    ['AuthenticationError', () => new AuthenticationError('bad scope'), 401],
    ['ValidationError', () => new ValidationError('invalid'), 400],
    ['NotFoundError', () => new NotFoundError('unknown reference'), 404],
    ['RateLimitError', () => new RateLimitError('slow down'), 429],
  ])(
    '%s -> %i with body {error: class name} and no reference echo',
    async (_name, make, status) => {
      const stub = new StubExecutorClient();
      stub.redeemError = make();
      const { baseUrl } = await startService(stub);
      const result = await postJson(baseUrl, '/redeem', {
        action: 'issue_refund',
        attributes: {
          amount_cents: 4500,
          currency: 'USD',
          customer_id: 'cust-alice',
          order_eligible: true,
          order_id: 'order-1001',
        },
        reference: REFERENCE,
        tool: 'support_refund',
      });
      expect(result.status).toBe(status);
      expect(result.body).toEqual({ error: _name });
      expect(result.text).not.toContain(REFERENCE);
      expect(result.text).not.toContain(CREDENTIAL);
    },
  );

  it('unexpected gateway errors map to 503 ServiceUnavailableError', async () => {
    const stub = new StubExecutorClient();
    stub.completeError = new Error(`boom ${REFERENCE}`);
    const { baseUrl } = await startService(stub);
    const result = await postJson(baseUrl, '/complete', {
      executionAuthorizationId: EXECUTOR_ID,
      outcome: 'failed',
    });
    expect(result.status).toBe(503);
    expect(result.body).toEqual({ error: 'ServiceUnavailableError' });
    expect(result.text).not.toContain(REFERENCE);
  });
});

describe('trusted-record recheck (before gateway, ADR2)', () => {
  const redeemBody = (attributes: Record<string, unknown>) => ({
    action: 'issue_refund',
    attributes,
    reference: REFERENCE,
    resourceType: 'support_refund',
    tool: 'support_refund',
  });

  it.each([
    [
      'wrong customer',
      {
        amount_cents: 4500,
        currency: 'USD',
        customer_id: 'cust-bob',
        order_eligible: true,
        order_id: 'order-3002',
      },
    ],
    [
      'amount exceeds remaining refundable (order-3001: $80-$50=$30 left, asks $45)',
      {
        amount_cents: 4500,
        currency: 'USD',
        customer_id: 'cust-alice',
        order_eligible: true,
        order_id: 'order-3001',
      },
    ],
    [
      'ineligible order (order-2002)',
      {
        amount_cents: 1000,
        currency: 'USD',
        customer_id: 'cust-bob',
        order_eligible: false,
        order_id: 'order-2002',
      },
    ],
    [
      'presented eligibility contradicts trusted record',
      {
        amount_cents: 4500,
        currency: 'USD',
        customer_id: 'cust-alice',
        order_eligible: false,
        order_id: 'order-1001',
      },
    ],
    [
      'unknown order',
      {
        amount_cents: 4500,
        currency: 'USD',
        customer_id: 'cust-alice',
        order_eligible: true,
        order_id: 'order-9999',
      },
    ],
    [
      'non-USD currency',
      {
        amount_cents: 4500,
        currency: 'EUR',
        customer_id: 'cust-alice',
        order_eligible: true,
        order_id: 'order-1001',
      },
    ],
    [
      'fractional amount',
      {
        amount_cents: 4500.5,
        currency: 'USD',
        customer_id: 'cust-alice',
        order_eligible: true,
        order_id: 'order-1001',
      },
    ],
  ])('rejects %s with 400 and does not call the gateway client', async (_label, attributes) => {
    const stub = new StubExecutorClient();
    const { baseUrl } = await startService(stub);
    const result = await postJson(baseUrl, '/redeem', redeemBody(attributes));
    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: 'ValidationError' });
    expect(result.text).not.toContain(REFERENCE);
    expect(stub.redeemCalls).toHaveLength(0);
  });

  it('forwards a valid trusted refund (order-1001 cust-alice $45) to the gateway', async () => {
    const stub = new StubExecutorClient();
    const { baseUrl } = await startService(stub);
    const result = await postJson(
      baseUrl,
      '/redeem',
      redeemBody({
        amount_cents: 4500,
        currency: 'USD',
        customer_id: 'cust-alice',
        order_eligible: true,
        order_id: 'order-1001',
      }),
    );
    expect(result.status).toBe(200);
    expect(stub.redeemCalls).toHaveLength(1);
    expect(stub.redeemCalls[0]?.attributes).toMatchObject({
      customer_id: 'cust-alice',
      order_id: 'order-1001',
    });
  });

  it('pure helper: non-refund legacy without ids skips recheck, issue_refund without ids throws', () => {
    expect(() =>
      recheckTrustedRefundAttributes(
        { amount_cents: 4500, currency: 'USD', order_eligible: true },
        'pay_invoice',
      ),
    ).not.toThrow();
    expect(() =>
      recheckTrustedRefundAttributes(
        { amount_cents: 4500, currency: 'USD', order_eligible: true },
        'issue_refund',
      ),
    ).toThrow();
    expect(() =>
      recheckTrustedRefundAttributes({
        amount_cents: 4500,
        currency: 'USD',
        customer_id: 'cust-bob',
        order_eligible: true,
        order_id: 'order-1001',
      }),
    ).toThrow();
  });
});

describe('idempotency passthrough and ledger dedupe (ADR3)', () => {
  const KEY = 'executor-redeem-key-0123456789abcd';

  it('forwards idempotencyKey exactly on redeem and complete', async () => {
    const stub = new StubExecutorClient();
    const { baseUrl } = await startService(stub);
    const redeemed = await postJson(baseUrl, '/redeem', {
      action: 'issue_refund',
      attributes: {
        amount_cents: 4500,
        currency: 'USD',
        customer_id: 'cust-alice',
        order_eligible: true,
        order_id: 'order-1001',
      },
      idempotencyKey: KEY,
      reference: REFERENCE,
      tool: 'support_refund',
    });
    expect(redeemed.status).toBe(200);
    expect(stub.redeemOptions).toEqual([{ idempotencyKey: KEY }]);
    const completed = await postJson(baseUrl, '/complete', {
      executionAuthorizationId: EXECUTOR_ID,
      idempotencyKey: KEY,
      outcome: 'succeeded',
    });
    expect(completed.status).toBe(200);
    expect(stub.completeCalls[0]?.options).toEqual({ idempotencyKey: KEY });
  });

  it.each([
    ['empty', ''],
    ['whitespace', '   '],
    ['too long', 'k'.repeat(129)],
    ['non-string', 42],
  ])('rejects invalid idempotencyKey (%s) with 400 and no gateway call', async (_label, key) => {
    const stub = new StubExecutorClient();
    const { baseUrl } = await startService(stub);
    const redeemed = await postJson(baseUrl, '/redeem', {
      action: 'issue_refund',
      attributes: { amount_cents: 4500 },
      idempotencyKey: key,
      reference: REFERENCE,
      tool: 'support_refund',
    });
    expect(redeemed.status).toBe(400);
    const completed = await postJson(baseUrl, '/complete', {
      executionAuthorizationId: EXECUTOR_ID,
      idempotencyKey: key,
      outcome: 'succeeded',
    });
    expect(completed.status).toBe(400);
    expect(stub.redeemCalls).toHaveLength(0);
    expect(stub.completeCalls).toHaveLength(0);
  });

  it('dedupes the simulated ledger on replay for the same executionAuthorizationId', async () => {
    const stub = new StubExecutorClient();
    const { baseUrl, ledger } = await startService(stub);
    const body = {
      action: 'issue_refund',
      attributes: {
        amount_cents: 4500,
        currency: 'USD',
        customer_id: 'cust-alice',
        order_eligible: true,
        order_id: 'order-1001',
      },
      idempotencyKey: KEY,
      reference: REFERENCE,
      tool: 'support_refund',
    };
    expect((await postJson(baseUrl, '/redeem', body)).status).toBe(200);
    expect((await postJson(baseUrl, '/redeem', body)).status).toBe(200);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]?.executionAuthorizationId).toBe(EXECUTOR_ID);
  });

  it('durable ledger reloads after restart and dedupes a replayed redeem', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bastion-executor-ledger-'));
    const ledgerPath = join(dir, 'ledger.jsonl');
    try {
      const first = createExecutorServer({ client: new StubExecutorClient(), ledgerPath });
      await new Promise<void>((resolve) => {
        first.server.listen(0, '127.0.0.1', resolve);
      });
      const port1 = (first.server.address() as AddressInfo).port;
      const body = {
        action: 'issue_refund',
        attributes: {
          amount_cents: 4500,
          currency: 'USD',
          customer_id: 'cust-alice',
          order_eligible: true,
          order_id: 'order-1001',
        },
        idempotencyKey: KEY,
        reference: REFERENCE,
        tool: 'support_refund',
      };
      expect((await postJson(`http://127.0.0.1:${port1}`, '/redeem', body)).status).toBe(200);
      expect(first.ledger).toHaveLength(1);
      await new Promise<void>((resolve) => {
        first.server.close(() => resolve());
      });
      const second = createExecutorServer({ client: new StubExecutorClient(), ledgerPath });
      await new Promise<void>((resolve) => {
        second.server.listen(0, '127.0.0.1', resolve);
      });
      const port2 = (second.server.address() as AddressInfo).port;
      expect(second.ledger).toHaveLength(1);
      expect((await postJson(`http://127.0.0.1:${port2}`, '/redeem', body)).status).toBe(200);
      expect(second.ledger).toHaveLength(1);
      await new Promise<void>((resolve) => {
        second.server.close(() => resolve());
      });
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  it('complete without redeem forwards to gateway, maps errors, and creates no ledger entry', async () => {
    const stub = new StubExecutorClient();
    stub.completeError = new ConflictError('not redeemed');
    const { baseUrl, ledger } = await startService(stub);
    const failed = await postJson(baseUrl, '/complete', {
      executionAuthorizationId: EXECUTOR_ID,
      outcome: 'succeeded',
    });
    expect(failed.status).toBe(409);
    expect(failed.body).toEqual({ error: 'ConflictError' });
    expect(stub.completeCalls).toHaveLength(1);
    expect(ledger).toHaveLength(0);

    const okStub = new StubExecutorClient();
    const second = await startService(okStub);
    const ok = await postJson(second.baseUrl, '/complete', {
      executionAuthorizationId: EXECUTOR_ID,
      outcome: 'failed',
    });
    expect(ok.status).toBe(200);
    expect(second.ledger).toHaveLength(0);
  });
});

describe('issue_refund requires trusted ids (gap 4: no recheck bypass)', () => {
  it.each([
    [
      'missing order_id',
      { amount_cents: 4500, currency: 'USD', customer_id: 'cust-alice', order_eligible: true },
    ],
    [
      'missing customer_id',
      { amount_cents: 4500, currency: 'USD', order_eligible: true, order_id: 'order-1001' },
    ],
    ['missing both ids', { amount_cents: 4500, currency: 'USD', order_eligible: true }],
  ])('issue_refund %s -> 400 with zero gateway calls', async (_label, attributes) => {
    const stub = new StubExecutorClient();
    const { baseUrl } = await startService(stub);
    const result = await postJson(baseUrl, '/redeem', {
      action: 'issue_refund',
      attributes,
      reference: REFERENCE,
      tool: 'support_refund',
    });
    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: 'ValidationError' });
    expect(result.text).not.toContain(REFERENCE);
    expect(stub.redeemCalls).toHaveLength(0);
  });

  it('non-refund legacy attributes without ids still forward (Phase D compat)', async () => {
    const stub = new StubExecutorClient();
    const { baseUrl } = await startService(stub);
    const result = await postJson(baseUrl, '/redeem', {
      action: 'pay_invoice',
      attributes: { amount_cents: 4500, currency: 'USD', order_eligible: true },
      reference: REFERENCE,
      tool: 'invoice_payment',
    });
    expect(result.status).toBe(200);
    expect(stub.redeemCalls).toHaveLength(1);
    expect(stub.redeemCalls[0]?.action).toBe('pay_invoice');
  });
});
