/**
 * Isolated executor service (Priority 2 demo).
 *
 * A genuinely separate process that holds ONLY an executor-scoped
 * credential. The agent runtime never runs in this process and never
 * sees the credential: it hands this service a one-time reference plus
 * the exact parameters to present, and this service redeems/completes
 * them with the gateway via BastionExecutorClient.
 *
 * Surface is deliberately tiny: GET /health, POST /redeem,
 * POST /complete. Everything else (including GET /ledger) is 404.
 * Ledger durability: EXECUTOR_LEDGER_PATH (optional) makes the ledger
 * an append-only JSONL file reloaded on restart for dedupe:
 * the simulated ledger is writable only here and readable only from
 * this process (its LEDGER_ENTRY stdout line), never over HTTP. There is no authorize, issue,
 * whoami, start, or report route here; granting an authorization is the
 * agent/gateway side of the boundary, not this service's.
 *
 * Run (see README.md): `tsx service.ts` with the env contract below.
 * Imports: node:http (plus node type-only imports), @bastion/sdk, and the
 * shared synthetic trusted-records fixture (../sdk/typescript/trusted-records).
 * No web framework, no new dependencies.
 *
 * Before redeeming, presented params are rechecked against the trusted
 * records (see recheckTrustedRefundAttributes): for `issue_refund` both
 * order_id and customer_id are REQUIRED (absent either fails closed
 * before any gateway call, so the recheck cannot be skipped by omitting
 * ids). Legacy forwarding without trusted ids is preserved ONLY for
 * non-refund actions (Phase D backward compat).
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';

import {
  AuthenticationError,
  BastionError,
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

import {
  assertAmountWithinRemaining,
  assertCustomerOwnsOrder,
  getTrustedOrder,
} from '../sdk/typescript/trusted-records.js';

export const MAX_BODY_BYTES = 64 * 1024;
export const SERVICE_NAME = 'isolated-executor';
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 3200;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export class ExecutorConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExecutorConfigError';
  }
}

export type ExecutorConfig = Readonly<{
  executorCredential: string;
  gatewayUrl: string;
  host: string;
  ledgerPath?: string | undefined;
  port: number;
}>;

/**
 * Load config fail-closed from an env record (defaults to process.env).
 *
 * Only the executor credential is read for auth. This module never reads
 * any agent-scoped credential env var and never falls back to one: if
 * the executor credential is missing or empty, startup fails.
 * Error messages name the variable, never its value.
 */
export function loadConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ExecutorConfig {
  const gatewayRaw = env['BASTION_GATEWAY_URL'];
  if (gatewayRaw === undefined || gatewayRaw.trim() === '') {
    throw new ExecutorConfigError('BASTION_GATEWAY_URL is required');
  }
  let url: URL;
  try {
    url = new URL(gatewayRaw.trim());
  } catch {
    throw new ExecutorConfigError('BASTION_GATEWAY_URL is invalid');
  }
  const isLoopback = LOOPBACK_HOSTS.has(url.hostname);
  if (
    (url.protocol !== 'https:' && !(isLoopback && url.protocol === 'http:')) ||
    url.username !== '' ||
    url.password !== '' ||
    url.search !== '' ||
    url.hash !== '' ||
    url.pathname !== '/'
  ) {
    throw new ExecutorConfigError(
      'BASTION_GATEWAY_URL must be https, or http on loopback, with no path, query, or credentials',
    );
  }
  const gatewayUrl = url.origin;

  const credential = env['BASTION_EXECUTOR_CREDENTIAL'];
  if (credential === undefined || credential.trim() === '') {
    throw new ExecutorConfigError(
      'BASTION_EXECUTOR_CREDENTIAL is required (executor-scoped credential; no fallback)',
    );
  }
  if (credential.length > 256) {
    throw new ExecutorConfigError('BASTION_EXECUTOR_CREDENTIAL exceeds the maximum length');
  }

  const hostRaw = env['EXECUTOR_SERVICE_HOST'];
  const host = hostRaw === undefined || hostRaw.trim() === '' ? DEFAULT_HOST : hostRaw.trim();
  if (host.length > 253 || /\s/u.test(host)) {
    throw new ExecutorConfigError('EXECUTOR_SERVICE_HOST is invalid');
  }

  const portRaw = env['EXECUTOR_SERVICE_PORT'];
  let port = DEFAULT_PORT;
  if (portRaw !== undefined && portRaw.trim() !== '') {
    const trimmed = portRaw.trim();
    if (!/^\d+$/u.test(trimmed)) {
      throw new ExecutorConfigError('EXECUTOR_SERVICE_PORT must be an integer between 1 and 65535');
    }
    port = Number(trimmed);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new ExecutorConfigError('EXECUTOR_SERVICE_PORT must be an integer between 1 and 65535');
    }
  }

  const ledgerRaw = env['EXECUTOR_LEDGER_PATH'];
  const ledgerPath =
    ledgerRaw === undefined || ledgerRaw.trim() === '' ? undefined : ledgerRaw.trim();
  if (ledgerPath !== undefined && (ledgerPath.length > 1024 || ledgerPath.includes('\0'))) {
    throw new ExecutorConfigError('EXECUTOR_LEDGER_PATH is invalid');
  }

  return {
    executorCredential: credential,
    gatewayUrl,
    host,
    ...(ledgerPath === undefined ? {} : { ledgerPath }),
    port,
  };
}

/** Structural surface this service needs; the real SDK client satisfies it. */
export type ExecutorCallOptions = Readonly<{
  idempotencyKey?: string | undefined;
}>;

export type ExecutorClientLike = Readonly<{
  redeemExecutionAuthorization: (
    input: ExecutionAuthorizationRedeemRequest,
    options?: ExecutorCallOptions | undefined,
  ) => Promise<IdempotentResult<ExecutionAuthorizationRedeemResponse>>;
  completeExecutionAuthorization: (
    executionAuthorizationId: string,
    input: ExecutionAuthorizationCompleteRequest,
    options?: ExecutorCallOptions | undefined,
  ) => Promise<IdempotentResult<ExecutionAuthorizationCompleteResponse>>;
}>;

/**
 * Pure trusted-record recheck for redeem attributes.
 *
 * For `action === 'issue_refund'` (the refund tool bound to the trusted
 * records) BOTH `order_id` and `customer_id` are required: absent either
 * throws, so the Task 3 recheck-before-execution cannot be bypassed by
 * omitting ids from a refund redeem.
 *
 * Legacy Phase D forwarding is preserved ONLY for non-refund actions
 * carrying neither id (for example `{amount_cents, currency,
 * order_eligible}` with another action): those return without
 * rechecking and gateway digest/policy still decide. A non-refund
 * action carrying exactly one id is partial trusted binding and also
 * throws. When both ids are present (any action) the full recheck runs.
 *
 * When both ids are present it fails closed (throws) on: non-string or
 * empty ids, unknown order, customer does not own the order, non-USD
 * currency, ineligible (trusted record ineligible, or presented
 * `order_eligible` missing/mismatched), or an amount that is not a safe
 * non-negative integer within the remaining refundable balance
 * (purchaseAmountCents - alreadyRefundedCents). Agent-supplied
 * eligibility is never trusted; the trusted record decides. Handlers
 * map any throw to sanitized 400 without calling the gateway and
 * without echoing the error message.
 */
export function recheckTrustedRefundAttributes(
  attributes: Readonly<Record<string, unknown>>,
  action?: string | undefined,
): void {
  const hasOrderId = 'order_id' in attributes;
  const hasCustomerId = 'customer_id' in attributes;
  if (action === 'issue_refund') {
    if (!hasOrderId || !hasCustomerId) {
      throw new ValidationError('Trusted refund recheck failed');
    }
  } else if (!hasOrderId && !hasCustomerId) {
    return;
  } else if (!hasOrderId || !hasCustomerId) {
    throw new ValidationError('Trusted refund recheck failed');
  }
  const orderId = attributes['order_id'];
  const customerId = attributes['customer_id'];
  if (!isNonEmptyStringValue(orderId) || !isNonEmptyStringValue(customerId)) {
    throw new ValidationError('Trusted refund recheck failed');
  }
  const order = getTrustedOrder(orderId);
  assertCustomerOwnsOrder(order, customerId);
  if (attributes['currency'] !== 'USD' || order.currency !== 'USD') {
    throw new ValidationError('Trusted refund recheck failed');
  }
  if (order.order_eligible !== true || attributes['order_eligible'] !== order.order_eligible) {
    throw new ValidationError('Trusted refund recheck failed');
  }
  const amount = attributes['amount_cents'];
  if (typeof amount !== 'number') {
    throw new ValidationError('Trusted refund recheck failed');
  }
  assertAmountWithinRemaining(order, amount);
}

function isNonEmptyStringValue(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** Returns undefined when absent, null when invalid (caller sends 400). */
function parseIdempotencyKey(value: unknown): string | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim() === '' || value.length > 128) return null;
  return value;
}

export type SimulatedLedgerEntry = Readonly<{
  action: string;
  amount_cents?: number;
  at: string;
  currency?: string;
  customer_id?: string;
  executionAuthorizationId: string;
  order_id?: string;
  outcome: 'redeemed';
  refundId: string;
  simulated: true;
  tool: string;
}>;

class PayloadTooLargeError extends Error {
  constructor() {
    super('request body too large');
    this.name = 'PayloadTooLargeError';
  }
}

const ERROR_STATUS: Readonly<Record<string, number>> = {
  AuthenticationError: 401,
  ConflictError: 409,
  NotFoundError: 404,
  RateLimitError: 429,
  ValidationError: 400,
};

function mapGatewayError(err: unknown): { error: string; status: number } {
  let className: string | undefined;
  if (err instanceof AuthenticationError) className = 'AuthenticationError';
  else if (err instanceof ConflictError) className = 'ConflictError';
  else if (err instanceof NotFoundError) className = 'NotFoundError';
  else if (err instanceof RateLimitError) className = 'RateLimitError';
  else if (err instanceof ValidationError) className = 'ValidationError';
  else if (err instanceof BastionError) className = err.constructor.name;
  else if (err instanceof Error && err.name in ERROR_STATUS) className = err.name;
  if (className !== undefined && className in ERROR_STATUS) {
    return { error: className, status: ERROR_STATUS[className] as number };
  }
  if (className !== undefined && err instanceof BastionError) {
    return { error: className, status: 503 };
  }
  return { error: 'ServiceUnavailableError', status: 503 };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-length': Buffer.byteLength(payload),
    'content-type': 'application/json',
  });
  res.end(payload);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += buf.length;
    if (total > MAX_BODY_BYTES) throw new PayloadTooLargeError();
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readJsonObject(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<Record<string, unknown> | undefined> {
  let text: string;
  try {
    text = await readBody(req);
  } catch (err) {
    if (err instanceof PayloadTooLargeError) {
      sendJson(res, 413, { error: 'PayloadTooLargeError' });
      return undefined;
    }
    throw err;
  }
  if (text.trim() === '') {
    sendJson(res, 400, { error: 'ValidationError' });
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    sendJson(res, 400, { error: 'ValidationError' });
    return undefined;
  }
  if (!isPlainObject(parsed)) {
    sendJson(res, 400, { error: 'ValidationError' });
    return undefined;
  }
  return parsed;
}

function integerAmountCents(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
}

function loadLedgerFile(ledgerPath: string | undefined): SimulatedLedgerEntry[] {
  if (ledgerPath === undefined || !existsSync(ledgerPath)) return [];
  const text = readFileSync(ledgerPath, 'utf8');
  const entries: SimulatedLedgerEntry[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    const parsed = JSON.parse(trimmed) as SimulatedLedgerEntry;
    if (
      parsed !== null &&
      typeof parsed === 'object' &&
      typeof parsed.executionAuthorizationId === 'string' &&
      !entries.some((e) => e.executionAuthorizationId === parsed.executionAuthorizationId)
    ) {
      entries.push(parsed);
    }
  }
  return entries;
}

export function createExecutorServer(options: {
  client: ExecutorClientLike;
  ledgerPath?: string | undefined;
}): {
  ledger: SimulatedLedgerEntry[];
  server: Server;
} {
  const { client, ledgerPath } = options;
  // Durable when EXECUTOR_LEDGER_PATH is set (main passes it): a restarted
  // process reloads prior entries and dedupes replays instead of
  // double-recording. Without a path, in-memory only (unit tests/legacy).
  const ledger: SimulatedLedgerEntry[] = loadLedgerFile(ledgerPath);

  async function handleRedeem(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readJsonObject(req, res);
    if (body === undefined) return;
    const { reference, action, tool, resourceType, attributes, approvalContext, idempotencyKey } =
      body;
    if (
      !isNonEmptyString(reference) ||
      !isNonEmptyString(action) ||
      !isNonEmptyString(tool) ||
      !isPlainObject(attributes) ||
      (resourceType !== undefined && !isNonEmptyString(resourceType)) ||
      (approvalContext !== undefined && !isPlainObject(approvalContext))
    ) {
      sendJson(res, 400, { error: 'ValidationError' });
      return;
    }
    const parsedIdempotencyKey = parseIdempotencyKey(idempotencyKey);
    if (parsedIdempotencyKey === null) {
      sendJson(res, 400, { error: 'ValidationError' });
      return;
    }
    try {
      recheckTrustedRefundAttributes(attributes, action);
    } catch {
      sendJson(res, 400, { error: 'ValidationError' });
      return;
    }
    const input: ExecutionAuthorizationRedeemRequest = {
      action,
      attributes: attributes as ExecutionAuthorizationRedeemRequest['attributes'],
      reference,
      schemaVersion: 1,
      tool,
      ...(resourceType === undefined ? {} : { resourceType }),
      ...(approvalContext === undefined
        ? {}
        : {
            approvalContext:
              approvalContext as ExecutionAuthorizationRedeemRequest['approvalContext'],
          }),
    };
    let result: IdempotentResult<ExecutionAuthorizationRedeemResponse>;
    try {
      result = await client.redeemExecutionAuthorization(
        input,
        parsedIdempotencyKey === undefined ? undefined : { idempotencyKey: parsedIdempotencyKey },
      );
    } catch (err) {
      const mapped = mapGatewayError(err);
      sendJson(res, mapped.status, { error: mapped.error });
      return;
    }
    const { response } = result;
    const presented = response.presentedParams;
    const amountCents = integerAmountCents(presented.attributes['amount_cents']);
    const stringAttr = (key: string): string | undefined => {
      const value = presented.attributes[key];
      return typeof value === 'string' && value !== '' ? value : undefined;
    };
    const currency = stringAttr('currency');
    const customerId = stringAttr('customer_id');
    const orderId = stringAttr('order_id');
    const entry: SimulatedLedgerEntry = {
      action: presented.action,
      ...(amountCents === undefined ? {} : { amount_cents: amountCents }),
      at: new Date().toISOString(),
      ...(currency === undefined ? {} : { currency }),
      ...(customerId === undefined ? {} : { customer_id: customerId }),
      executionAuthorizationId: response.executionAuthorizationId,
      ...(orderId === undefined ? {} : { order_id: orderId }),
      outcome: 'redeemed',
      refundId: `sim-refund-${response.executionAuthorizationId}`,
      simulated: true,
      tool: presented.tool,
    };
    if (
      !ledger.some(
        (existing) => existing.executionAuthorizationId === entry.executionAuthorizationId,
      )
    ) {
      if (ledgerPath !== undefined) {
        try {
          appendFileSync(ledgerPath, `${JSON.stringify(entry)}\n`, 'utf8');
        } catch {
          sendJson(res, 503, { error: 'ServiceUnavailableError' });
          return;
        }
      }
      ledger.push(entry);
      // Executor-internal evidence line (stdout of this process only; there
      // is deliberately no HTTP ledger route for any caller to read/write).
      console.log(`LEDGER_ENTRY ${JSON.stringify(entry)}`);
    }
    sendJson(res, 200, {
      executionAuthorizationId: response.executionAuthorizationId,
      presentedParams: response.presentedParams,
      status: 'redeemed',
    });
  }

  async function handleComplete(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readJsonObject(req, res);
    if (body === undefined) return;
    const { executionAuthorizationId, outcome, resultCode, resultMetadata, idempotencyKey } = body;
    if (
      !isNonEmptyString(executionAuthorizationId) ||
      (outcome !== 'succeeded' && outcome !== 'failed') ||
      (resultCode !== undefined && !isNonEmptyString(resultCode)) ||
      (resultMetadata !== undefined && !isPlainObject(resultMetadata))
    ) {
      sendJson(res, 400, { error: 'ValidationError' });
      return;
    }
    const parsedIdempotencyKey = parseIdempotencyKey(idempotencyKey);
    if (parsedIdempotencyKey === null) {
      sendJson(res, 400, { error: 'ValidationError' });
      return;
    }
    const input: ExecutionAuthorizationCompleteRequest = {
      outcome,
      schemaVersion: 1,
      ...(resultCode === undefined ? {} : { resultCode }),
      ...(resultMetadata === undefined
        ? {}
        : {
            resultMetadata:
              resultMetadata as ExecutionAuthorizationCompleteRequest['resultMetadata'],
          }),
    };
    let result: IdempotentResult<ExecutionAuthorizationCompleteResponse>;
    try {
      result = await client.completeExecutionAuthorization(
        executionAuthorizationId,
        input,
        parsedIdempotencyKey === undefined ? undefined : { idempotencyKey: parsedIdempotencyKey },
      );
    } catch (err) {
      const mapped = mapGatewayError(err);
      sendJson(res, mapped.status, { error: mapped.error });
      return;
    }
    const { response } = result;
    sendJson(res, 200, {
      executionAuthorizationId: response.executionAuthorizationId,
      idempotentReplay: response.idempotentReplay,
      status: response.status,
    });
  }

  const server: Server = createServer((req, res) => {
    void (async (): Promise<void> => {
      try {
        const method = req.method ?? '';
        let pathname: string;
        try {
          pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
        } catch {
          req.resume();
          sendJson(res, 404, { error: 'NotFoundError' });
          return;
        }
        if (method === 'GET' && pathname === '/health') {
          req.resume();
          sendJson(res, 200, { service: SERVICE_NAME, status: 'ok' });
          return;
        }
        if (method === 'POST' && pathname === '/redeem') {
          await handleRedeem(req, res);
          return;
        }
        if (method === 'POST' && pathname === '/complete') {
          await handleComplete(req, res);
          return;
        }
        req.resume();
        sendJson(res, 404, { error: 'NotFoundError' });
      } catch {
        if (!res.headersSent && !res.writableEnded) {
          sendJson(res, 503, { error: 'ServiceUnavailableError' });
        } else if (!res.writableEnded) {
          res.end();
        }
      }
    })();
  });

  return { ledger, server };
}

export async function main(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<void> {
  const config = loadConfig(env);
  const client = new BastionExecutorClient({
    baseUrl: config.gatewayUrl,
    credential: config.executorCredential,
  });
  const { server } = createExecutorServer({
    client,
    ...(config.ledgerPath === undefined ? {} : { ledgerPath: config.ledgerPath }),
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  console.log(`${SERVICE_NAME} listening on ${config.host}:${config.port}`);
}

const entryPath = (process.argv[1] ?? '').replace(/\\/gu, '/');
const isDirectEntry =
  entryPath !== '' &&
  import.meta.url.replace(/\\/gu, '/').endsWith(entryPath) &&
  entryPath.endsWith('/service.ts');

if (isDirectEntry) {
  main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : 'failed to start';
    console.error(`${SERVICE_NAME} failed to start: ${message}`);
    process.exitCode = 1;
  });
}
