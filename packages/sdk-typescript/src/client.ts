import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';

import type { ZodType } from 'zod';

import {
  AuthenticationError,
  ConflictError,
  NotFoundError,
  RateLimitError,
  ServiceUnavailableError,
  TimeoutError,
  TransportError,
  UnexpectedResponseError,
  UnsupportedSchemaVersionError,
  ValidationError,
} from './errors.js';
import type { BastionError } from './errors.js';
import { encodeCanonicalJson, readBoundedJson } from './json.js';
import {
  agentIdentityResponseSchema,
  approvalStatusResponseSchema,
  authorizationRequestSchema,
  authorizationResponseSchema,
  errorResponseSchema,
  executionResultRequestSchema,
  executionResultResponseSchema,
  executionStartRequestSchema,
  executionStartResponseSchema,
  executionAuthorizationCompleteResponseSchema,
  executionAuthorizationCompleteRequestSchema,
  executionAuthorizationIssueResponseSchema,
  executionAuthorizationIssueRequestSchema,
  executionAuthorizationRedeemResponseSchema,
  executionAuthorizationRedeemRequestSchema,
  executionStatusResponseSchema,
} from './schemas.js';
import type {
  AgentIdentityResponse,
  ApprovalStatusResponse,
  AuthorizationRequest,
  AuthorizationResponse,
  ExecutionResultRequest,
  ExecutionResultResponse,
  ExecutionStartRequest,
  ExecutionStartResponse,
  ExecutionAuthorizationCompleteRequest,
  ExecutionAuthorizationCompleteResponse,
  ExecutionAuthorizationIssueRequest,
  ExecutionAuthorizationIssueResponse,
  ExecutionAuthorizationRedeemRequest,
  ExecutionAuthorizationRedeemResponse,
  ExecutionStatusResponse,
  IdempotentResult,
  SdkLogEvent,
  WaitForApprovalOptions,
} from './types.js';

const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{16,128}$/u;
const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);

export type BastionClientOptions = Readonly<{
  baseUrl: string;
  credential: string;
  fetch?: typeof fetch | undefined;
  logger?: ((event: SdkLogEvent) => void) | undefined;
  maxAttempts?: number | undefined;
  requestTimeoutMs?: number | undefined;
  totalTimeoutMs?: number | undefined;
  userAgentSuffix?: string | undefined;
}>;

type RequestOptions<T> = Readonly<{
  body?: Uint8Array | undefined;
  idempotencyKey?: string | undefined;
  method: 'GET' | 'POST';
  path: string;
  responseSchema: ZodType<T>;
  responseSchemaVersion?: number | undefined;
  signal?: AbortSignal | undefined;
}>;

export function generateIdempotencyKey(): string {
  return `bst_${randomBytes(24).toString('base64url')}`;
}

export function validateIdempotencyKey(value: string): string {
  if (!IDEMPOTENCY_KEY.test(value)) throw new ValidationError('Invalid idempotency key');
  return value;
}

class Transport {
  readonly #baseUrl: URL;
  readonly #credential: string;
  readonly #fetch: typeof fetch;
  readonly #maxAttempts: number;
  readonly #requestTimeoutMs: number;
  readonly #totalTimeoutMs: number;
  readonly #logger: ((event: SdkLogEvent) => void) | undefined;
  readonly #userAgent: string;

  constructor(options: BastionClientOptions) {
    if (Reflect.has(globalThis, 'window')) {
      throw new ValidationError('The Bastion SDK is restricted to server runtimes');
    }
    this.#baseUrl = parseBaseUrl(options.baseUrl);
    if (options.credential.length < 1 || options.credential.length > 256) {
      throw new ValidationError('Invalid credential configuration');
    }
    this.#credential = options.credential;
    this.#fetch = options.fetch ?? globalThis.fetch;
    if (typeof this.#fetch !== 'function') {
      throw new ValidationError('A server fetch implementation is required');
    }
    this.#logger = options.logger;
    this.#userAgent = parseUserAgent(options.userAgentSuffix);
    this.#maxAttempts = boundedInteger(options.maxAttempts ?? 3, 1, 8, 'maxAttempts');
    this.#requestTimeoutMs = boundedInteger(
      options.requestTimeoutMs ?? 10_000,
      100,
      120_000,
      'requestTimeoutMs',
    );
    this.#totalTimeoutMs = boundedInteger(
      options.totalTimeoutMs ?? 30_000,
      this.#requestTimeoutMs,
      300_000,
      'totalTimeoutMs',
    );
  }

  async request<T>(options: RequestOptions<T>): Promise<T> {
    const started = performance.now();
    let lastCause: unknown;
    for (let attempt = 1; attempt <= this.#maxAttempts; attempt += 1) {
      const remaining = this.#totalTimeoutMs - (performance.now() - started);
      if (remaining <= 0) throw new TimeoutError('Bastion request timed out');
      const timeoutSignal = AbortSignal.timeout(Math.min(this.#requestTimeoutMs, remaining));
      const signal =
        options.signal === undefined
          ? timeoutSignal
          : AbortSignal.any([options.signal, timeoutSignal]);
      let response: Response;
      try {
        response = await this.#fetch(new URL(options.path, this.#baseUrl), {
          ...(options.body === undefined ? {} : { body: options.body }),
          headers: {
            accept: 'application/json',
            authorization: `Bearer ${this.#credential}`,
            ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
            ...(options.idempotencyKey === undefined
              ? {}
              : { 'idempotency-key': options.idempotencyKey }),
            'user-agent': this.#userAgent,
          },
          method: options.method,
          redirect: 'manual',
          signal,
        });
      } catch (cause) {
        if (options.signal?.aborted === true) throw new TimeoutError('Bastion request cancelled');
        lastCause = cause;
        if (attempt < this.#maxAttempts) {
          this.#log({ attempt, category: 'retry' });
          await this.#retryDelay(started, retryDelay(attempt), options.signal);
          continue;
        }
        if (timeoutSignal.aborted) throw new TimeoutError('Bastion request timed out', { cause });
        throw new TransportError('Bastion transport failed', { cause });
      }
      if (response.status >= 300 && response.status < 400) {
        throw new UnexpectedResponseError('Bastion redirects are not accepted', {
          status: response.status,
        });
      }
      if (RETRYABLE_STATUSES.has(response.status) && attempt < this.#maxAttempts) {
        await response.body?.cancel();
        this.#log({ attempt, category: 'retry', status: response.status });
        await this.#retryDelay(
          started,
          retryDelay(attempt, response.headers.get('retry-after')),
          options.signal,
        );
        continue;
      }
      const payload = await readBoundedJson(response);
      if (!response.ok) throw mapHttpError(response, payload);
      if (options.responseSchemaVersion !== undefined) {
        const found = schemaVersion(payload);
        if (found !== options.responseSchemaVersion) {
          throw new UnsupportedSchemaVersionError('Unsupported Bastion response schema version', {
            status: response.status,
          });
        }
      }
      const parsed = options.responseSchema.safeParse(payload);
      if (!parsed.success) {
        throw new UnexpectedResponseError('Bastion returned an invalid response', {
          status: response.status,
        });
      }
      this.#log({
        attempt,
        category: 'request_complete',
        status: response.status,
      });
      return parsed.data;
    }
    throw new TransportError('Bastion transport failed', { cause: lastCause });
  }

  async #retryDelay(started: number, requested: number, signal?: AbortSignal): Promise<void> {
    const remaining = this.#totalTimeoutMs - (performance.now() - started);
    if (remaining <= 0) throw new TimeoutError('Bastion request timed out');
    await delay(Math.min(requested, remaining), signal);
    if (performance.now() - started >= this.#totalTimeoutMs) {
      throw new TimeoutError('Bastion request timed out');
    }
  }

  #log(event: SdkLogEvent): void {
    try {
      this.#logger?.(Object.freeze({ ...event }));
    } catch {
      // Application logging must never affect request correctness.
    }
  }
}

export type BastionExecutorClientOptions = BastionClientOptions;

export class BastionClient {
  readonly #transport: Transport;

  constructor(options: BastionClientOptions) {
    this.#transport = new Transport(options);
  }

  async whoami(
    options: Readonly<{ signal?: AbortSignal | undefined }> = {},
  ): Promise<AgentIdentityResponse> {
    return this.#transport.request({
      method: 'GET',
      path: '/v1/agent/whoami',
      responseSchema: agentIdentityResponseSchema,
      signal: options.signal,
    });
  }

  async authorize(
    input: AuthorizationRequest,
    options: Readonly<{
      idempotencyKey?: string | undefined;
      signal?: AbortSignal | undefined;
    }> = {},
  ): Promise<IdempotentResult<AuthorizationResponse>> {
    const parsed = authorizationRequestSchema.safeParse(input);
    if (!parsed.success) throw new ValidationError('Invalid authorization request');
    const key = validateIdempotencyKey(options.idempotencyKey ?? generateIdempotencyKey());
    const response = await this.#transport.request({
      body: encodeCanonicalJson(parsed.data),
      idempotencyKey: key,
      method: 'POST',
      path: '/v1/authorize',
      responseSchema: authorizationResponseSchema,
      responseSchemaVersion: 2,
      signal: options.signal,
    });
    return { idempotencyKey: key, response };
  }

  async getApprovalStatus(
    approvalRequestId: string,
    options: Readonly<{ signal?: AbortSignal | undefined }> = {},
  ): Promise<ApprovalStatusResponse> {
    return this.#transport.request({
      method: 'GET',
      path: `/v1/approval-requests/${encodeUuid(approvalRequestId)}`,
      responseSchema: approvalStatusResponseSchema,
      responseSchemaVersion: 1,
      signal: options.signal,
    });
  }

  async waitForApproval(
    approvalRequestId: string,
    options: WaitForApprovalOptions,
  ): Promise<ApprovalStatusResponse> {
    const maxWaitMs = boundedInteger(options.maxWaitMs, 1, 86_400_000, 'maxWaitMs');
    const interval = boundedInteger(options.pollIntervalMs ?? 500, 100, 60_000, 'pollIntervalMs');
    const maximumInterval = boundedInteger(
      options.maxPollIntervalMs ?? 5_000,
      interval,
      60_000,
      'maxPollIntervalMs',
    );
    const started = performance.now();
    let attempt = 0;
    for (;;) {
      const response = await this.getApprovalStatus(approvalRequestId, {
        signal: options.signal,
      });
      if (response.status !== 'pending') return response;
      const remaining = maxWaitMs - (performance.now() - started);
      if (remaining <= 0) throw new TimeoutError('Approval wait timed out');
      attempt += 1;
      const bounded = Math.min(interval * 2 ** (attempt - 1), maximumInterval);
      const wait = Math.floor(bounded / 2 + Math.random() * (bounded / 2));
      await delay(Math.min(wait, remaining), options.signal);
    }
  }

  async startExecution(
    input: ExecutionStartRequest,
    options: Readonly<{
      idempotencyKey?: string | undefined;
      signal?: AbortSignal | undefined;
    }> = {},
  ): Promise<IdempotentResult<ExecutionStartResponse>> {
    const parsed = executionStartRequestSchema.safeParse(input);
    if (!parsed.success) throw new ValidationError('Invalid execution start request');
    const key = validateIdempotencyKey(options.idempotencyKey ?? generateIdempotencyKey());
    const response = await this.#transport.request({
      body: encodeCanonicalJson(parsed.data),
      idempotencyKey: key,
      method: 'POST',
      path: '/v1/executions',
      responseSchema: executionStartResponseSchema,
      responseSchemaVersion: 1,
      signal: options.signal,
    });
    return { idempotencyKey: key, response };
  }

  async reportExecutionResult(
    executionId: string,
    input: ExecutionResultRequest,
    options: Readonly<{
      idempotencyKey?: string | undefined;
      signal?: AbortSignal | undefined;
    }> = {},
  ): Promise<IdempotentResult<ExecutionResultResponse>> {
    const parsed = executionResultRequestSchema.safeParse(input);
    if (!parsed.success) throw new ValidationError('Invalid execution result request');
    const key = validateIdempotencyKey(options.idempotencyKey ?? generateIdempotencyKey());
    const response = await this.#transport.request({
      body: encodeCanonicalJson(parsed.data),
      idempotencyKey: key,
      method: 'POST',
      path: `/v1/executions/${encodeUuid(executionId)}/result`,
      responseSchema: executionResultResponseSchema,
      responseSchemaVersion: 1,
      signal: options.signal,
    });
    return { idempotencyKey: key, response };
  }

  async issueExecutionAuthorization(
    input: ExecutionAuthorizationIssueRequest,
    options: Readonly<{
      idempotencyKey?: string | undefined;
      signal?: AbortSignal | undefined;
    }> = {},
  ): Promise<IdempotentResult<ExecutionAuthorizationIssueResponse>> {
    const parsed = executionAuthorizationIssueRequestSchema.safeParse(input);
    if (!parsed.success) throw new ValidationError('Invalid execution authorization issue request');
    const key = validateIdempotencyKey(options.idempotencyKey ?? generateIdempotencyKey());
    const response = await this.#transport.request({
      body: encodeCanonicalJson(parsed.data),
      idempotencyKey: key,
      method: 'POST',
      path: '/v1/execution-authorizations',
      responseSchema: executionAuthorizationIssueResponseSchema,
      responseSchemaVersion: 1,
      signal: options.signal,
    });
    return { idempotencyKey: key, response };
  }

  async getExecutionStatus(
    executionId: string,
    options: Readonly<{ signal?: AbortSignal | undefined }> = {},
  ): Promise<ExecutionStatusResponse> {
    return this.#transport.request({
      method: 'GET',
      path: `/v1/executions/${encodeUuid(executionId)}`,
      responseSchema: executionStatusResponseSchema,
      responseSchemaVersion: 1,
      signal: options.signal,
    });
  }
}

/**
 * Trusted server-side executor client. Deliberately standalone (not a
 * subclass of BastionClient) so agent methods cannot leak onto it.
 * Only redeem and complete are exposed; scope is enforced server-side
 * by the executor-scoped credential.
 */
export class BastionExecutorClient {
  readonly #transport: Transport;

  constructor(options: BastionExecutorClientOptions) {
    this.#transport = new Transport(options);
  }

  async redeemExecutionAuthorization(
    input: ExecutionAuthorizationRedeemRequest,
    options: Readonly<{
      idempotencyKey?: string | undefined;
      signal?: AbortSignal | undefined;
    }> = {},
  ): Promise<IdempotentResult<ExecutionAuthorizationRedeemResponse>> {
    const parsed = executionAuthorizationRedeemRequestSchema.safeParse(input);
    if (!parsed.success)
      throw new ValidationError('Invalid execution authorization redeem request');
    const key = validateIdempotencyKey(options.idempotencyKey ?? generateIdempotencyKey());
    const response = await this.#transport.request({
      body: encodeCanonicalJson(parsed.data),
      idempotencyKey: key,
      method: 'POST',
      path: '/v1/execution-authorizations/redeem',
      responseSchema: executionAuthorizationRedeemResponseSchema,
      responseSchemaVersion: 1,
      signal: options.signal,
    });
    return { idempotencyKey: key, response };
  }

  async completeExecutionAuthorization(
    executionAuthorizationId: string,
    input: ExecutionAuthorizationCompleteRequest,
    options: Readonly<{
      idempotencyKey?: string | undefined;
      signal?: AbortSignal | undefined;
    }> = {},
  ): Promise<IdempotentResult<ExecutionAuthorizationCompleteResponse>> {
    const parsed = executionAuthorizationCompleteRequestSchema.safeParse(input);
    if (!parsed.success)
      throw new ValidationError('Invalid execution authorization complete request');
    const key = validateIdempotencyKey(options.idempotencyKey ?? generateIdempotencyKey());
    const response = await this.#transport.request({
      body: encodeCanonicalJson(parsed.data),
      idempotencyKey: key,
      method: 'POST',
      path: `/v1/execution-authorizations/${encodeUuid(executionAuthorizationId)}/complete`,
      responseSchema: executionAuthorizationCompleteResponseSchema,
      responseSchemaVersion: 1,
      signal: options.signal,
    });
    return { idempotencyKey: key, response };
  }
}

function parseBaseUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch (cause) {
    throw new ValidationError('Invalid Bastion base URL', { cause });
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  ) {
    throw new ValidationError('Invalid Bastion base URL');
  }
  return url;
}

function boundedInteger(value: number, minimum: number, maximum: number, name: string): number {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new ValidationError(`Invalid ${name}`);
  }
  return value;
}

function parseUserAgent(suffix: string | undefined): string {
  if (suffix === undefined) return '@bastion/sdk/0.1.0';
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/u.test(suffix)) {
    throw new ValidationError('Invalid userAgentSuffix');
  }
  return `@bastion/sdk/0.1.0 ${suffix}`;
}

function encodeUuid(value: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value)) {
    throw new ValidationError('Invalid resource identifier');
  }
  return encodeURIComponent(value);
}

function schemaVersion(payload: unknown): unknown {
  return typeof payload === 'object' && payload !== null && !Array.isArray(payload)
    ? Reflect.get(payload, 'schemaVersion')
    : undefined;
}

function mapHttpError(response: Response, payload: unknown): BastionError {
  const parsed = errorResponseSchema.safeParse(payload);
  const requestId = parsed.success ? parsed.data.requestId : undefined;
  const options = {
    requestId,
    retryAfterSeconds: parseRetryAfter(response.headers.get('retry-after')),
    status: response.status,
  };
  if (response.status === 400) return new ValidationError('Bastion rejected the request', options);
  if (response.status === 401)
    return new AuthenticationError('Bastion authentication failed', options);
  if (response.status === 404) return new NotFoundError('Bastion resource was not found', options);
  if (response.status === 409) return new ConflictError('Bastion request conflicted', options);
  if (response.status === 429) return new RateLimitError('Bastion rate limit exceeded', options);
  if ([502, 503, 504].includes(response.status)) {
    return new ServiceUnavailableError('Bastion service is unavailable', options);
  }
  return new UnexpectedResponseError('Bastion returned an unexpected response', options);
}

function parseRetryAfter(value: string | null): number | undefined {
  if (value === null || !/^\d{1,6}$/u.test(value)) return undefined;
  return Math.min(Number(value), 300);
}

function retryDelay(attempt: number, retryAfter: string | null = null): number {
  const seconds = parseRetryAfter(retryAfter);
  if (seconds !== undefined) return seconds * 1_000;
  const base = Math.min(250 * 2 ** (attempt - 1), 2_000);
  return Math.floor(base / 2 + Math.random() * (base / 2));
}

async function delay(milliseconds: number, signal?: AbortSignal): Promise<void> {
  if (milliseconds <= 0) return;
  await new Promise<void>((resolve, reject) => {
    const done = () => {
      signal?.removeEventListener('abort', abort);
      resolve();
    };
    const timer = setTimeout(done, milliseconds);
    const abort = () => {
      clearTimeout(timer);
      reject(new TimeoutError('Bastion request cancelled'));
    };
    if (signal?.aborted === true) abort();
    else signal?.addEventListener('abort', abort, { once: true });
  });
}
