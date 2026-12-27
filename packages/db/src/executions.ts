import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';

import { and, eq, isNull, lte, or, sql } from 'drizzle-orm';

import { MAX_IDEMPOTENCY_KEY_CHARACTERS, MIN_IDEMPOTENCY_KEY_CHARACTERS } from '@bastion/auth';
import { parseBoundedPolicyJson } from '@bastion/policy-engine';
import {
  executionResultMetadataSchema,
  executionResultRequestSchema,
  executionStartRequestSchema,
  opaqueIdSchema,
  type ExecutionResultMetadata,
  type ExecutionResultRequest,
  type ExecutionResultResponse,
  type ExecutionStartRequest,
  type ExecutionStartResponse,
  type ExecutionStatusResponse,
} from '@bastion/shared';

import {
  AGENT_CREDENTIAL_TOUCH_INTERVAL_MILLISECONDS,
  lockAgentCredentialForAuthorization,
  loadAgentCredentialCandidate,
  type AgentIdentityContext,
  type LockedAgentCredential,
} from './agent-authentication.js';
import { hasDatabaseErrorCode } from './domain.js';
import { enforceTelemetryDataControls, TelemetryDataControlRejected } from './data-controls.js';
import type { DatabaseRuntime } from './index.js';
import {
  agentCredentials,
  agentExecutionStatusRateLimits,
  agentExecutionWriteRateLimits,
  agents,
  approvalRequests,
  approvalResolutions,
  authorizationDecisions,
  authorizationRequests,
  environments,
  executionResults,
  executions,
  organizations,
} from './schema.js';
import type { TenantTransaction } from './tenant-access.js';

export const MAX_EXECUTION_START_BODY_BYTES = 4 * 1_024;
export const MAX_EXECUTION_RESULT_BODY_BYTES = 8 * 1_024;

export type ExecutionRateLimitConfig = Readonly<{
  maximumRequests: number;
  windowSeconds: number;
}>;

export type ExecutionStartConfig = Readonly<{ allowStartTtlSeconds: number }>;

export type ExecutionStartOperationResult =
  | Readonly<{
      status: 'conflict' | 'ineligible' | 'invalid_request' | 'not_found' | 'unauthenticated';
    }>
  | Readonly<{ retryAfterSeconds: number; status: 'rate_limited' }>
  | Readonly<{ response: ExecutionStartResponse; status: 'started' }>;

export type ExecutionResultOperationResult =
  | Readonly<{ status: 'conflict' | 'invalid_request' | 'not_found' | 'unauthenticated' }>
  | Readonly<{ retryAfterSeconds: number; status: 'rate_limited' }>
  | Readonly<{ response: ExecutionResultResponse; status: 'recorded' }>;

export type ExecutionStatusOperationResult =
  | Readonly<{ status: 'invalid_request' | 'not_found' | 'unauthenticated' }>
  | Readonly<{ retryAfterSeconds: number; status: 'rate_limited' }>
  | Readonly<{ response: ExecutionStatusResponse; status: 'found' }>;

type ExecutionTestHooks = Readonly<{
  afterApprovalLock?: () => Promise<void> | void;
  afterDecisionLock?: () => Promise<void> | void;
  afterExecutionLock?: () => Promise<void> | void;
  beforeCommit?: () => Promise<void> | void;
}>;

type LockedExecutionRateLimit = Readonly<{
  created: boolean;
  requestCount: number;
  windowStartedAt: Date;
}>;

class ExecutionAuthenticationRollback extends Error {}
class ExecutionIneligibleRollback extends Error {}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(Reflect.get(value, key))}`)
      .join(',')}}`;
  }
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new Error('Canonical execution value is invalid');
  return encoded;
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function hashJson(value: unknown): Buffer {
  return sha256(canonicalJson(value));
}

function sameHash(left: Buffer, right: Buffer): boolean {
  return left.byteLength === 32 && right.byteLength === 32 && timingSafeEqual(left, right);
}

function isPlainData(value: unknown, seen = new Set<object>()): boolean {
  if (value === null || typeof value !== 'object') return true;
  if (seen.has(value)) return false;
  seen.add(value);
  if (!Array.isArray(value)) {
    const prototype = Object.getPrototypeOf(value) as unknown;
    if (prototype !== Object.prototype && prototype !== null) return false;
  }
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') return false;
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') return false;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || descriptor.get !== undefined || descriptor.set !== undefined) {
      return false;
    }
    if (!isPlainData(descriptor.value, seen)) return false;
  }
  seen.delete(value);
  return true;
}

function parseJsonBody(body: Uint8Array, maximumBytes: number): unknown | null {
  if (body.byteLength > maximumBytes) return null;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(body);
  } catch {
    return null;
  }
  try {
    return parseBoundedPolicyJson(text, maximumBytes);
  } catch {
    return null;
  }
}

export function parseExecutionStartBody(body: Uint8Array): ExecutionStartRequest | null {
  const raw = parseJsonBody(body, MAX_EXECUTION_START_BODY_BYTES);
  if (!isPlainData(raw)) return null;
  const parsed = executionStartRequestSchema.safeParse(raw);
  if (!parsed.success) return null;
  return Object.freeze({
    authorizationDecisionId: parsed.data.authorizationDecisionId,
    ...(parsed.data.externalReference === undefined
      ? {}
      : { externalReference: parsed.data.externalReference }),
    schemaVersion: 1,
  });
}

export function parseExecutionResultBody(body: Uint8Array): ExecutionResultRequest | null {
  const raw = parseJsonBody(body, MAX_EXECUTION_RESULT_BODY_BYTES);
  if (!isPlainData(raw)) return null;
  const parsed = executionResultRequestSchema.safeParse(raw);
  if (!parsed.success) return null;
  const metadata = parsed.data.resultMetadata;
  return Object.freeze({
    outcome: parsed.data.outcome,
    ...(parsed.data.resultCode === undefined ? {} : { resultCode: parsed.data.resultCode }),
    ...(metadata === undefined || Object.keys(metadata).length === 0
      ? {}
      : { resultMetadata: Object.freeze({ ...metadata }) }),
    schemaVersion: 1,
  });
}

export function executionStartRequestHash(
  request: ExecutionStartRequest,
  identity: Pick<AgentIdentityContext, 'agentId' | 'environmentId' | 'organizationId'>,
): Buffer {
  return hashJson({
    authorizationDecisionId: request.authorizationDecisionId,
    externalReference: request.externalReference ?? null,
    identity: {
      agentId: identity.agentId,
      environmentId: identity.environmentId,
      organizationId: identity.organizationId,
    },
    schemaVersion: request.schemaVersion,
  });
}

export function executionResultRequestHash(
  executionId: string,
  request: ExecutionResultRequest,
  identity: Pick<AgentIdentityContext, 'agentId' | 'environmentId' | 'organizationId'>,
): Buffer {
  return hashJson({
    executionId,
    identity: {
      agentId: identity.agentId,
      environmentId: identity.environmentId,
      organizationId: identity.organizationId,
    },
    outcome: request.outcome,
    resultCode: request.resultCode ?? null,
    resultMetadata: request.resultMetadata ?? null,
    schemaVersion: request.schemaVersion,
  });
}

function databaseTimestamp(value: unknown): Date {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed;
  }
  throw new Error('Database clock is unavailable');
}

async function readDatabaseTime(transaction: TenantTransaction): Promise<Date> {
  const clock = await transaction.execute<{ now: unknown }>(sql`select clock_timestamp() as "now"`);
  return databaseTimestamp(clock.rows[0]?.now);
}

function validRateLimit(config: ExecutionRateLimitConfig): boolean {
  return (
    Number.isInteger(config.maximumRequests) &&
    config.maximumRequests >= 1 &&
    config.maximumRequests <= 1_000 &&
    Number.isInteger(config.windowSeconds) &&
    config.windowSeconds >= 1 &&
    config.windowSeconds <= 3_600
  );
}

function validIdempotencyKey(value: string): boolean {
  return (
    value.length >= MIN_IDEMPOTENCY_KEY_CHARACTERS &&
    value.length <= MAX_IDEMPOTENCY_KEY_CHARACTERS &&
    /^[A-Za-z0-9._:-]+$/u.test(value)
  );
}

async function touchCredential(
  transaction: TenantTransaction,
  identity: AgentIdentityContext,
  now: Date,
): Promise<void> {
  await transaction
    .update(agentCredentials)
    .set({ lastUsedAt: now })
    .where(
      and(
        eq(agentCredentials.id, identity.credentialId),
        eq(agentCredentials.organizationId, identity.organizationId),
        eq(agentCredentials.agentId, identity.agentId),
        isNull(agentCredentials.revokedAt),
        or(
          isNull(agentCredentials.lastUsedAt),
          lte(
            agentCredentials.lastUsedAt,
            new Date(now.getTime() - AGENT_CREDENTIAL_TOUCH_INTERVAL_MILLISECONDS),
          ),
        ),
      ),
    );
}

async function lockWriteRateLimit(
  transaction: TenantTransaction,
  identity: AgentIdentityContext,
  initialNow: Date,
): Promise<LockedExecutionRateLimit> {
  const created = await transaction
    .insert(agentExecutionWriteRateLimits)
    .values({
      agentId: identity.agentId,
      credentialId: identity.credentialId,
      organizationId: identity.organizationId,
      requestCount: 1,
      updatedAt: initialNow,
      windowStartedAt: initialNow,
    })
    .onConflictDoNothing()
    .returning({ credentialId: agentExecutionWriteRateLimits.credentialId });
  if (created.length === 1) {
    return { created: true, requestCount: 1, windowStartedAt: initialNow };
  }
  const bucket = await transaction.execute<{ requestCount: number; windowStartedAt: unknown }>(
    sql`select ${agentExecutionWriteRateLimits.requestCount} as "requestCount", ${agentExecutionWriteRateLimits.windowStartedAt} as "windowStartedAt" from ${agentExecutionWriteRateLimits} where ${agentExecutionWriteRateLimits.organizationId} = ${identity.organizationId} and ${agentExecutionWriteRateLimits.agentId} = ${identity.agentId} and ${agentExecutionWriteRateLimits.credentialId} = ${identity.credentialId} for update`,
  );
  const current = bucket.rows[0];
  if (current === undefined) throw new Error('Execution write rate-limit bucket is unavailable');
  return {
    created: false,
    requestCount: current.requestCount,
    windowStartedAt: databaseTimestamp(current.windowStartedAt),
  };
}

async function finalizeWriteRateLimit(
  transaction: TenantTransaction,
  identity: AgentIdentityContext,
  config: ExecutionRateLimitConfig,
  locked: LockedExecutionRateLimit,
  now: Date,
): Promise<Readonly<{ allowed: true } | { allowed: false; retryAfterSeconds: number }>> {
  const windowEndsAt = locked.windowStartedAt.getTime() + config.windowSeconds * 1_000;
  if (locked.created) {
    await transaction
      .update(agentExecutionWriteRateLimits)
      .set({ requestCount: 1, updatedAt: now, windowStartedAt: now })
      .where(
        and(
          eq(agentExecutionWriteRateLimits.organizationId, identity.organizationId),
          eq(agentExecutionWriteRateLimits.credentialId, identity.credentialId),
        ),
      );
    return { allowed: true };
  }
  if (now.getTime() >= windowEndsAt) {
    await transaction
      .update(agentExecutionWriteRateLimits)
      .set({ requestCount: 1, updatedAt: now, windowStartedAt: now })
      .where(
        and(
          eq(agentExecutionWriteRateLimits.organizationId, identity.organizationId),
          eq(agentExecutionWriteRateLimits.credentialId, identity.credentialId),
        ),
      );
    return { allowed: true };
  }
  if (locked.requestCount >= config.maximumRequests) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((windowEndsAt - now.getTime()) / 1_000)),
    };
  }
  await transaction
    .update(agentExecutionWriteRateLimits)
    .set({ requestCount: locked.requestCount + 1, updatedAt: now })
    .where(
      and(
        eq(agentExecutionWriteRateLimits.organizationId, identity.organizationId),
        eq(agentExecutionWriteRateLimits.credentialId, identity.credentialId),
      ),
    );
  return { allowed: true };
}

async function lockStatusRateLimit(
  transaction: TenantTransaction,
  identity: AgentIdentityContext,
  initialNow: Date,
): Promise<LockedExecutionRateLimit> {
  const created = await transaction
    .insert(agentExecutionStatusRateLimits)
    .values({
      agentId: identity.agentId,
      credentialId: identity.credentialId,
      organizationId: identity.organizationId,
      requestCount: 1,
      updatedAt: initialNow,
      windowStartedAt: initialNow,
    })
    .onConflictDoNothing()
    .returning({ credentialId: agentExecutionStatusRateLimits.credentialId });
  if (created.length === 1) {
    return { created: true, requestCount: 1, windowStartedAt: initialNow };
  }
  const bucket = await transaction.execute<{ requestCount: number; windowStartedAt: unknown }>(
    sql`select ${agentExecutionStatusRateLimits.requestCount} as "requestCount", ${agentExecutionStatusRateLimits.windowStartedAt} as "windowStartedAt" from ${agentExecutionStatusRateLimits} where ${agentExecutionStatusRateLimits.organizationId} = ${identity.organizationId} and ${agentExecutionStatusRateLimits.agentId} = ${identity.agentId} and ${agentExecutionStatusRateLimits.credentialId} = ${identity.credentialId} for update`,
  );
  const current = bucket.rows[0];
  if (current === undefined) throw new Error('Execution status rate-limit bucket is unavailable');
  return {
    created: false,
    requestCount: current.requestCount,
    windowStartedAt: databaseTimestamp(current.windowStartedAt),
  };
}

async function finalizeStatusRateLimit(
  transaction: TenantTransaction,
  identity: AgentIdentityContext,
  config: ExecutionRateLimitConfig,
  locked: LockedExecutionRateLimit,
  now: Date,
): Promise<Readonly<{ allowed: true } | { allowed: false; retryAfterSeconds: number }>> {
  const windowEndsAt = locked.windowStartedAt.getTime() + config.windowSeconds * 1_000;
  if (locked.created) {
    await transaction
      .update(agentExecutionStatusRateLimits)
      .set({ requestCount: 1, updatedAt: now, windowStartedAt: now })
      .where(
        and(
          eq(agentExecutionStatusRateLimits.organizationId, identity.organizationId),
          eq(agentExecutionStatusRateLimits.credentialId, identity.credentialId),
        ),
      );
    return { allowed: true };
  }
  if (now.getTime() >= windowEndsAt) {
    await transaction
      .update(agentExecutionStatusRateLimits)
      .set({ requestCount: 1, updatedAt: now, windowStartedAt: now })
      .where(
        and(
          eq(agentExecutionStatusRateLimits.organizationId, identity.organizationId),
          eq(agentExecutionStatusRateLimits.credentialId, identity.credentialId),
        ),
      );
    return { allowed: true };
  }
  if (locked.requestCount >= config.maximumRequests) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((windowEndsAt - now.getTime()) / 1_000)),
    };
  }
  await transaction
    .update(agentExecutionStatusRateLimits)
    .set({ requestCount: locked.requestCount + 1, updatedAt: now })
    .where(
      and(
        eq(agentExecutionStatusRateLimits.organizationId, identity.organizationId),
        eq(agentExecutionStatusRateLimits.credentialId, identity.credentialId),
      ),
    );
  return { allowed: true };
}

async function revalidateLockedExecutionIdentity(
  transaction: TenantTransaction,
  locked: LockedAgentCredential,
  now: Date,
): Promise<void> {
  const identity = locked.context;
  const current = await transaction.execute<{
    agentId: string;
    credentialId: string;
    credentialScope: string;
    environmentId: string;
    expiresAt: unknown;
    organizationId: string;
  }>(
    sql`select ${agents.id} as "agentId", ${agentCredentials.id} as "credentialId", ${agentCredentials.credentialScope} as "credentialScope", ${environments.id} as "environmentId", ${agentCredentials.expiresAt} as "expiresAt", ${organizations.id} as "organizationId" from ${organizations} inner join ${environments} on ${environments.organizationId} = ${organizations.id} and ${environments.id} = ${identity.environmentId} and ${environments.status} = 'active' inner join ${agents} on ${agents.organizationId} = ${organizations.id} and ${agents.environmentId} = ${environments.id} and ${agents.id} = ${identity.agentId} and ${agents.status} = 'active' inner join ${agentCredentials} on ${agentCredentials.organizationId} = ${organizations.id} and ${agentCredentials.agentId} = ${agents.id} and ${agentCredentials.id} = ${identity.credentialId} and ${agentCredentials.revokedAt} is null where ${organizations.id} = ${identity.organizationId} and ${organizations.status} = 'active'`,
  );
  const row = current.rows[0];
  if (
    row === undefined ||
    row.agentId !== identity.agentId ||
    row.credentialId !== identity.credentialId ||
    row.credentialScope !== identity.credentialScope ||
    row.environmentId !== identity.environmentId ||
    row.organizationId !== identity.organizationId
  ) {
    throw new ExecutionAuthenticationRollback();
  }
  const expiresAt = row.expiresAt === null ? null : databaseTimestamp(row.expiresAt);
  if (
    (locked.expiresAt?.getTime() ?? null) !== (expiresAt?.getTime() ?? null) ||
    (expiresAt !== null && expiresAt <= now)
  ) {
    throw new ExecutionAuthenticationRollback();
  }
}

function rateLimitedResult(
  rate: Readonly<{ allowed: true } | { allowed: false; retryAfterSeconds: number }>,
) {
  return rate.allowed
    ? null
    : ({ retryAfterSeconds: rate.retryAfterSeconds, status: 'rate_limited' } as const);
}

function startResponse(
  row: Readonly<{
    authorizationDecisionId: string;
    authorizationRequestId: string;
    id: string;
    startedAt: Date;
  }>,
  replay: boolean,
): ExecutionStartResponse {
  return Object.freeze({
    authorizationDecisionId: row.authorizationDecisionId,
    authorizationRequestId: row.authorizationRequestId,
    executionId: row.id,
    idempotentReplay: replay,
    schemaVersion: 1,
    startedAt: row.startedAt.toISOString(),
    status: 'started',
  });
}

function resultResponse(
  row: Readonly<{
    executionId: string;
    outcome: 'failed' | 'succeeded';
    reportedAt: Date;
    resultCode: string | null;
    startedAt: Date;
  }>,
  replay: boolean,
): ExecutionResultResponse {
  return Object.freeze({
    executionId: row.executionId,
    idempotentReplay: replay,
    reportedAt: row.reportedAt.toISOString(),
    resultCode: row.resultCode,
    schemaVersion: 1,
    startedAt: row.startedAt.toISOString(),
    status: row.outcome,
  });
}

async function existingStartByIdempotency(
  transaction: TenantTransaction,
  identity: AgentIdentityContext,
  idempotencyKeyHash: Buffer,
): Promise<
  | Readonly<{
      authorizationDecisionId: string;
      authorizationRequestId: string;
      id: string;
      requestHash: Buffer;
      startedAt: Date;
    }>
  | undefined
> {
  const [row] = await transaction
    .select({
      authorizationDecisionId: executions.authorizationDecisionId,
      authorizationRequestId: executions.authorizationRequestId,
      id: executions.id,
      requestHash: executions.requestHash,
      startedAt: executions.startedAt,
    })
    .from(executions)
    .where(
      and(
        eq(executions.organizationId, identity.organizationId),
        eq(executions.agentId, identity.agentId),
        eq(executions.idempotencyKeyHash, idempotencyKeyHash),
      ),
    )
    .limit(1);
  return row;
}

async function startAgentExecutionInternal(
  database: DatabaseRuntime,
  rawToken: string,
  idempotencyKey: string,
  body: Uint8Array,
  rateLimit: ExecutionRateLimitConfig,
  config: ExecutionStartConfig,
  hooks: ExecutionTestHooks = {},
): Promise<ExecutionStartOperationResult> {
  if (
    !validIdempotencyKey(idempotencyKey) ||
    !validRateLimit(rateLimit) ||
    !Number.isInteger(config.allowStartTtlSeconds) ||
    config.allowStartTtlSeconds < 60 ||
    config.allowStartTtlSeconds > 86_400
  ) {
    return { status: 'invalid_request' };
  }
  const request = parseExecutionStartBody(body);
  if (request === null) return { status: 'invalid_request' };
  const candidate = await loadAgentCredentialCandidate(database, rawToken);
  if (candidate === null) return { status: 'unauthenticated' };
  const idempotencyKeyHash = sha256(idempotencyKey);

  try {
    return await database.db.transaction(async (transaction) => {
      const locked = await lockAgentCredentialForAuthorization(
        transaction,
        candidate,
        rawToken,
        'agent',
      );
      if (locked === null) return { status: 'unauthenticated' } as const;
      const authenticatedAt = await readDatabaseTime(transaction);
      if (locked.expiresAt !== null && locked.expiresAt <= authenticatedAt) {
        return { status: 'unauthenticated' } as const;
      }
      const identity = locked.context;
      await touchCredential(transaction, identity, authenticatedAt);
      const requestHash = executionStartRequestHash(request, identity);
      const replay = await existingStartByIdempotency(transaction, identity, idempotencyKeyHash);
      if (replay !== undefined) {
        const lockedRate = await lockWriteRateLimit(transaction, identity, authenticatedAt);
        const now = await readDatabaseTime(transaction);
        await revalidateLockedExecutionIdentity(transaction, locked, now);
        const rate = await finalizeWriteRateLimit(
          transaction,
          identity,
          rateLimit,
          lockedRate,
          now,
        );
        const limited = rateLimitedResult(rate);
        if (limited !== null) return limited;
        return sameHash(replay.requestHash, requestHash)
          ? ({ response: startResponse(replay, true), status: 'started' } as const)
          : ({ status: 'conflict' } as const);
      }
      await enforceTelemetryDataControls(
        transaction,
        identity.organizationId,
        identity.environmentId,
        request.externalReference === undefined
          ? {}
          : { externalReference: request.externalReference },
      );
      const lockedRate = await lockWriteRateLimit(transaction, identity, authenticatedAt);
      const finalizeBoundary = async () => {
        const now = await readDatabaseTime(transaction);
        await revalidateLockedExecutionIdentity(transaction, locked, now);
        const rate = await finalizeWriteRateLimit(
          transaction,
          identity,
          rateLimit,
          lockedRate,
          now,
        );
        return { now, rateLimited: rateLimitedResult(rate) } as const;
      };
      const decisionQuery = await transaction.execute<{
        allowStartValidUntil: unknown;
        decisionEffect: 'allow' | 'approval_required' | 'deny';
        decisionId: string;
        requestId: string;
      }>(
        sql`select ${authorizationDecisions.allowStartValidUntil} as "allowStartValidUntil", ${authorizationDecisions.effect} as "decisionEffect", ${authorizationDecisions.id} as "decisionId", ${authorizationRequests.id} as "requestId" from ${authorizationDecisions} inner join ${authorizationRequests} on ${authorizationRequests.organizationId} = ${authorizationDecisions.organizationId} and ${authorizationRequests.environmentId} = ${authorizationDecisions.environmentId} and ${authorizationRequests.agentId} = ${authorizationDecisions.agentId} and ${authorizationRequests.id} = ${authorizationDecisions.requestId} where ${authorizationDecisions.organizationId} = ${identity.organizationId} and ${authorizationDecisions.environmentId} = ${identity.environmentId} and ${authorizationDecisions.agentId} = ${identity.agentId} and ${authorizationDecisions.id} = ${request.authorizationDecisionId} for update of ${authorizationDecisions}`,
      );
      const decision = decisionQuery.rows[0];
      if (decision === undefined) {
        const final = await finalizeBoundary();
        return final.rateLimited ?? ({ status: 'not_found' } as const);
      }
      await hooks.afterDecisionLock?.();

      const racedReplay = await existingStartByIdempotency(
        transaction,
        identity,
        idempotencyKeyHash,
      );
      if (racedReplay !== undefined) {
        const final = await finalizeBoundary();
        if (final.rateLimited !== null) return final.rateLimited;
        return sameHash(racedReplay.requestHash, requestHash)
          ? ({ response: startResponse(racedReplay, true), status: 'started' } as const)
          : ({ status: 'conflict' } as const);
      }
      const [existingForDecision] = await transaction
        .select({ id: executions.id })
        .from(executions)
        .where(
          and(
            eq(executions.organizationId, identity.organizationId),
            eq(executions.authorizationDecisionId, decision.decisionId),
          ),
        )
        .limit(1);
      if (existingForDecision !== undefined) {
        const final = await finalizeBoundary();
        return final.rateLimited ?? ({ status: 'conflict' } as const);
      }
      if (decision.decisionEffect === 'deny') {
        const final = await finalizeBoundary();
        return final.rateLimited ?? ({ status: 'ineligible' } as const);
      }

      let approvalRequestId: string | null = null;
      let approvalResolutionId: string | null = null;
      let approvedValidUntil: Date | null = null;
      if (decision.decisionEffect === 'approval_required') {
        const approval = await transaction.execute<{ id: string }>(
          sql`select ${approvalRequests.id} as "id" from ${approvalRequests} where ${approvalRequests.organizationId} = ${identity.organizationId} and ${approvalRequests.environmentId} = ${identity.environmentId} and ${approvalRequests.agentId} = ${identity.agentId} and ${approvalRequests.authorizationRequestId} = ${decision.requestId} and ${approvalRequests.authorizationDecisionId} = ${decision.decisionId} for update`,
        );
        approvalRequestId = approval.rows[0]?.id ?? null;
        await hooks.afterApprovalLock?.();
        if (approvalRequestId === null) {
          const final = await finalizeBoundary();
          return final.rateLimited ?? ({ status: 'ineligible' } as const);
        }
        const resolution = await transaction.execute<{
          approvedValidUntil: unknown;
          id: string;
          outcome: 'approved' | 'rejected';
        }>(
          sql`select ${approvalResolutions.id} as "id", ${approvalResolutions.outcome} as "outcome", ${approvalResolutions.approvedValidUntil} as "approvedValidUntil" from ${approvalResolutions} where ${approvalResolutions.organizationId} = ${identity.organizationId} and ${approvalResolutions.approvalRequestId} = ${approvalRequestId} for update`,
        );
        const approved = resolution.rows[0];
        if (approved === undefined || approved.outcome !== 'approved') {
          const final = await finalizeBoundary();
          return final.rateLimited ?? ({ status: 'ineligible' } as const);
        }
        approvalResolutionId = approved.id;
        approvedValidUntil = databaseTimestamp(approved.approvedValidUntil);
      }

      const final = await finalizeBoundary();
      if (final.rateLimited !== null) return final.rateLimited;
      const startedAt = final.now;
      if (approvedValidUntil !== null && approvedValidUntil <= startedAt) {
        throw new ExecutionIneligibleRollback();
      }
      if (
        decision.decisionEffect === 'allow' &&
        (decision.allowStartValidUntil === null ||
          databaseTimestamp(decision.allowStartValidUntil) <= startedAt)
      ) {
        throw new ExecutionIneligibleRollback();
      }
      const execution = {
        authorizationDecisionId: decision.decisionId,
        authorizationRequestId: decision.requestId,
        id: randomUUID(),
        startedAt,
      };
      await transaction.insert(executions).values({
        agentId: identity.agentId,
        approvalOutcome: decision.decisionEffect === 'approval_required' ? 'approved' : null,
        approvalRequestId,
        approvalResolutionId,
        authorizationDecisionId: execution.authorizationDecisionId,
        authorizationRequestId: execution.authorizationRequestId,
        decisionEffect: decision.decisionEffect,
        environmentId: identity.environmentId,
        externalReference: request.externalReference ?? null,
        id: execution.id,
        idempotencyKeyHash,
        organizationId: identity.organizationId,
        reportingCredentialId: identity.credentialId,
        requestHash,
        schemaVersion: 1,
        startedAt,
      });
      await hooks.beforeCommit?.();
      return { response: startResponse(execution, false), status: 'started' } as const;
    });
  } catch (error) {
    if (error instanceof TelemetryDataControlRejected) return { status: 'invalid_request' };
    if (error instanceof ExecutionAuthenticationRollback) return { status: 'unauthenticated' };
    if (error instanceof ExecutionIneligibleRollback) return { status: 'ineligible' };
    if (hasDatabaseErrorCode(error, '23505')) return { status: 'conflict' };
    throw error;
  }
}

export function startAgentExecution(
  database: DatabaseRuntime,
  rawToken: string,
  idempotencyKey: string,
  body: Uint8Array,
  rateLimit: ExecutionRateLimitConfig,
  config: ExecutionStartConfig,
): Promise<ExecutionStartOperationResult> {
  return startAgentExecutionInternal(database, rawToken, idempotencyKey, body, rateLimit, config);
}

/** @internal Explicit test-only fault and lock boundary. */
export function startAgentExecutionForTest(
  database: DatabaseRuntime,
  rawToken: string,
  idempotencyKey: string,
  body: Uint8Array,
  rateLimit: ExecutionRateLimitConfig,
  config: ExecutionStartConfig,
  hooks: ExecutionTestHooks,
): Promise<ExecutionStartOperationResult> {
  return startAgentExecutionInternal(
    database,
    rawToken,
    idempotencyKey,
    body,
    rateLimit,
    config,
    hooks,
  );
}

async function existingResultByIdempotency(
  transaction: TenantTransaction,
  identity: AgentIdentityContext,
  idempotencyKeyHash: Buffer,
): Promise<
  | Readonly<{
      executionId: string;
      outcome: 'failed' | 'succeeded';
      reportedAt: Date;
      requestHash: Buffer;
      resultCode: string | null;
      startedAt: Date;
    }>
  | undefined
> {
  const [row] = await transaction
    .select({
      executionId: executionResults.executionId,
      outcome: executionResults.outcome,
      reportedAt: executionResults.reportedAt,
      requestHash: executionResults.requestHash,
      resultCode: executionResults.resultCode,
      startedAt: executions.startedAt,
    })
    .from(executionResults)
    .innerJoin(
      executions,
      and(
        eq(executions.organizationId, identity.organizationId),
        eq(executions.agentId, identity.agentId),
        eq(executions.id, executionResults.executionId),
      ),
    )
    .where(
      and(
        eq(executionResults.organizationId, identity.organizationId),
        eq(executionResults.agentId, identity.agentId),
        eq(executionResults.idempotencyKeyHash, idempotencyKeyHash),
      ),
    )
    .limit(1);
  return row;
}

async function reportAgentExecutionResultInternal(
  database: DatabaseRuntime,
  rawToken: string,
  executionId: string,
  idempotencyKey: string,
  body: Uint8Array,
  rateLimit: ExecutionRateLimitConfig,
  hooks: ExecutionTestHooks = {},
): Promise<ExecutionResultOperationResult> {
  const parsedExecutionId = opaqueIdSchema.safeParse(executionId);
  if (
    !parsedExecutionId.success ||
    !validIdempotencyKey(idempotencyKey) ||
    !validRateLimit(rateLimit)
  ) {
    return { status: 'invalid_request' };
  }
  const request = parseExecutionResultBody(body);
  if (request === null) return { status: 'invalid_request' };
  const candidate = await loadAgentCredentialCandidate(database, rawToken);
  if (candidate === null) return { status: 'unauthenticated' };
  const idempotencyKeyHash = sha256(idempotencyKey);
  try {
    return await database.db.transaction(async (transaction) => {
      const locked = await lockAgentCredentialForAuthorization(
        transaction,
        candidate,
        rawToken,
        'agent',
      );
      if (locked === null) return { status: 'unauthenticated' } as const;
      const authenticatedAt = await readDatabaseTime(transaction);
      if (locked.expiresAt !== null && locked.expiresAt <= authenticatedAt) {
        return { status: 'unauthenticated' } as const;
      }
      const identity = locked.context;
      await touchCredential(transaction, identity, authenticatedAt);
      const requestHash = executionResultRequestHash(parsedExecutionId.data, request, identity);
      const replay = await existingResultByIdempotency(transaction, identity, idempotencyKeyHash);
      if (replay !== undefined) {
        const lockedRate = await lockWriteRateLimit(transaction, identity, authenticatedAt);
        const now = await readDatabaseTime(transaction);
        await revalidateLockedExecutionIdentity(transaction, locked, now);
        const rate = await finalizeWriteRateLimit(
          transaction,
          identity,
          rateLimit,
          lockedRate,
          now,
        );
        const limited = rateLimitedResult(rate);
        if (limited !== null) return limited;
        return sameHash(replay.requestHash, requestHash)
          ? ({ response: resultResponse(replay, true), status: 'recorded' } as const)
          : ({ status: 'conflict' } as const);
      }
      await enforceTelemetryDataControls(
        transaction,
        identity.organizationId,
        identity.environmentId,
        request.resultMetadata === undefined ? {} : { resultMetadata: request.resultMetadata },
      );
      const lockedRate = await lockWriteRateLimit(transaction, identity, authenticatedAt);
      const finalizeBoundary = async () => {
        const now = await readDatabaseTime(transaction);
        await revalidateLockedExecutionIdentity(transaction, locked, now);
        const rate = await finalizeWriteRateLimit(
          transaction,
          identity,
          rateLimit,
          lockedRate,
          now,
        );
        return { now, rateLimited: rateLimitedResult(rate) } as const;
      };
      const lockedExecution = await transaction.execute<{ id: string; startedAt: unknown }>(
        sql`select ${executions.id} as "id", ${executions.startedAt} as "startedAt" from ${executions} where ${executions.organizationId} = ${identity.organizationId} and ${executions.environmentId} = ${identity.environmentId} and ${executions.agentId} = ${identity.agentId} and ${executions.id} = ${parsedExecutionId.data} for update`,
      );
      const execution = lockedExecution.rows[0];
      if (execution === undefined) {
        const final = await finalizeBoundary();
        return final.rateLimited ?? ({ status: 'not_found' } as const);
      }
      await hooks.afterExecutionLock?.();
      const racedReplay = await existingResultByIdempotency(
        transaction,
        identity,
        idempotencyKeyHash,
      );
      if (racedReplay !== undefined) {
        const final = await finalizeBoundary();
        if (final.rateLimited !== null) return final.rateLimited;
        return sameHash(racedReplay.requestHash, requestHash)
          ? ({ response: resultResponse(racedReplay, true), status: 'recorded' } as const)
          : ({ status: 'conflict' } as const);
      }
      const [existingForExecution] = await transaction
        .select({ id: executionResults.id })
        .from(executionResults)
        .where(
          and(
            eq(executionResults.organizationId, identity.organizationId),
            eq(executionResults.executionId, execution.id),
          ),
        )
        .limit(1);
      if (existingForExecution !== undefined) {
        const final = await finalizeBoundary();
        return final.rateLimited ?? ({ status: 'conflict' } as const);
      }
      const final = await finalizeBoundary();
      if (final.rateLimited !== null) return final.rateLimited;
      const reportedAt = final.now;
      const stored = {
        executionId: execution.id,
        outcome: request.outcome,
        reportedAt,
        resultCode: request.resultCode ?? null,
        startedAt: databaseTimestamp(execution.startedAt),
      };
      await transaction.insert(executionResults).values({
        agentId: identity.agentId,
        environmentId: identity.environmentId,
        executionId: execution.id,
        id: randomUUID(),
        idempotencyKeyHash,
        organizationId: identity.organizationId,
        outcome: request.outcome,
        reportedAt,
        reportingCredentialId: identity.credentialId,
        requestHash,
        resultCode: request.resultCode ?? null,
        resultMetadata: (request.resultMetadata as ExecutionResultMetadata | undefined) ?? null,
        schemaVersion: 1,
      });
      await hooks.beforeCommit?.();
      return { response: resultResponse(stored, false), status: 'recorded' } as const;
    });
  } catch (error) {
    if (error instanceof TelemetryDataControlRejected) return { status: 'invalid_request' };
    if (error instanceof ExecutionAuthenticationRollback) return { status: 'unauthenticated' };
    if (hasDatabaseErrorCode(error, '23505')) return { status: 'conflict' };
    throw error;
  }
}

export function reportAgentExecutionResult(
  database: DatabaseRuntime,
  rawToken: string,
  executionId: string,
  idempotencyKey: string,
  body: Uint8Array,
  rateLimit: ExecutionRateLimitConfig,
): Promise<ExecutionResultOperationResult> {
  return reportAgentExecutionResultInternal(
    database,
    rawToken,
    executionId,
    idempotencyKey,
    body,
    rateLimit,
  );
}

/** @internal Explicit test-only fault and lock boundary. */
export function reportAgentExecutionResultForTest(
  database: DatabaseRuntime,
  rawToken: string,
  executionId: string,
  idempotencyKey: string,
  body: Uint8Array,
  rateLimit: ExecutionRateLimitConfig,
  hooks: ExecutionTestHooks,
): Promise<ExecutionResultOperationResult> {
  return reportAgentExecutionResultInternal(
    database,
    rawToken,
    executionId,
    idempotencyKey,
    body,
    rateLimit,
    hooks,
  );
}

export async function getAgentExecutionStatus(
  database: DatabaseRuntime,
  rawToken: string,
  executionId: string,
  rateLimit: ExecutionRateLimitConfig,
): Promise<ExecutionStatusOperationResult> {
  const parsedExecutionId = opaqueIdSchema.safeParse(executionId);
  if (!parsedExecutionId.success || !validRateLimit(rateLimit)) {
    return { status: 'invalid_request' };
  }
  const candidate = await loadAgentCredentialCandidate(database, rawToken);
  if (candidate === null) return { status: 'unauthenticated' };
  try {
    return await database.db.transaction(async (transaction) => {
      const locked = await lockAgentCredentialForAuthorization(
        transaction,
        candidate,
        rawToken,
        'agent',
      );
      if (locked === null) return { status: 'unauthenticated' } as const;
      const authenticatedAt = await readDatabaseTime(transaction);
      if (locked.expiresAt !== null && locked.expiresAt <= authenticatedAt) {
        return { status: 'unauthenticated' } as const;
      }
      const identity = locked.context;
      await touchCredential(transaction, identity, authenticatedAt);
      const lockedRate = await lockStatusRateLimit(transaction, identity, authenticatedAt);
      const executionQuery = await transaction.execute<{
        authorizationDecisionId: string;
        authorizationRequestId: string;
        id: string;
        startedAt: unknown;
      }>(
        sql`select ${executions.authorizationDecisionId} as "authorizationDecisionId", ${executions.authorizationRequestId} as "authorizationRequestId", ${executions.id} as "id", ${executions.startedAt} as "startedAt" from ${executions} where ${executions.organizationId} = ${identity.organizationId} and ${executions.environmentId} = ${identity.environmentId} and ${executions.agentId} = ${identity.agentId} and ${executions.id} = ${parsedExecutionId.data} for share`,
      );
      const execution = executionQuery.rows[0];
      let result:
        | Readonly<{
            outcome: 'failed' | 'succeeded';
            reportedAt: Date;
            resultCode: string | null;
          }>
        | undefined;
      if (execution !== undefined) {
        const resultQuery = await transaction.execute<{
          outcome: 'failed' | 'succeeded';
          reportedAt: Date;
          resultCode: string | null;
        }>(
          sql`select ${executionResults.outcome} as "outcome", ${executionResults.reportedAt} as "reportedAt", ${executionResults.resultCode} as "resultCode" from ${executionResults} where ${executionResults.organizationId} = ${identity.organizationId} and ${executionResults.agentId} = ${identity.agentId} and ${executionResults.executionId} = ${execution.id} for share`,
        );
        result = resultQuery.rows[0];
      }
      const finalNow = await readDatabaseTime(transaction);
      await revalidateLockedExecutionIdentity(transaction, locked, finalNow);
      const rate = await finalizeStatusRateLimit(
        transaction,
        identity,
        rateLimit,
        lockedRate,
        finalNow,
      );
      const limited = rateLimitedResult(rate);
      if (limited !== null) return limited;
      if (execution === undefined) return { status: 'not_found' } as const;
      return {
        response: Object.freeze({
          authorizationDecisionId: execution.authorizationDecisionId,
          authorizationRequestId: execution.authorizationRequestId,
          executionId: execution.id,
          reportedAt:
            result === undefined ? null : databaseTimestamp(result.reportedAt).toISOString(),
          resultCode: result?.resultCode ?? null,
          schemaVersion: 1,
          startedAt: databaseTimestamp(execution.startedAt).toISOString(),
          status: result?.outcome ?? 'started',
        }),
        status: 'found',
      } as const;
    });
  } catch (error) {
    if (error instanceof ExecutionAuthenticationRollback) return { status: 'unauthenticated' };
    throw error;
  }
}

export function validateStoredExecutionMetadata(value: unknown): ExecutionResultMetadata | null {
  if (!isPlainData(value)) return null;
  const parsed = executionResultMetadataSchema.safeParse(value);
  return parsed.success ? Object.freeze({ ...parsed.data }) : null;
}
