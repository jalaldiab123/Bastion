import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

import { and, eq, sql } from 'drizzle-orm';

import { MAX_IDEMPOTENCY_KEY_CHARACTERS, MIN_IDEMPOTENCY_KEY_CHARACTERS } from '@bastion/auth';
import { parseBoundedPolicyJson } from '@bastion/policy-engine';
import {
  executionAuthorizationCompleteRequestSchema,
  executionAuthorizationIssueRequestSchema,
  executionAuthorizationRedeemRequestSchema,
  opaqueIdSchema,
  type ExecutionAuthorizationCompleteRequest,
  type ExecutionAuthorizationCompleteResponse,
  type ExecutionAuthorizationIssueRequest,
  type ExecutionAuthorizationIssueResponse,
  type ExecutionAuthorizationRedeemRequest,
  type ExecutionAuthorizationRedeemResponse,
  type ExecutionResultMetadata,
} from '@bastion/shared';

import {
  lockAgentCredentialForAuthorization,
  loadAgentCredentialCandidate,
  readAgentCredentialDatabaseTime,
  revalidateLockedAgentCredential,
  touchLockedAgentCredential,
  type AgentIdentityContext,
  type LockedAgentCredential,
} from './agent-authentication.js';
import { authorizationRequestHash, validateAuthorizationRequest } from './authorization.js';
import { hasDatabaseErrorCode } from './domain.js';
import { enforceTelemetryDataControls, TelemetryDataControlRejected } from './data-controls.js';
import { executionResultRequestHash, type ExecutionRateLimitConfig } from './executions.js';
import type { DatabaseRuntime } from './index.js';
import {
  agentExecutionRedeemRateLimits,
  agentExecutionWriteRateLimits,
  approvalRequests,
  approvalResolutions,
  authorizationDecisions,
  authorizationRequests,
  executionAuthorizations,
} from './schema.js';
import type { TenantTransaction } from './tenant-access.js';

export const MAX_EXECUTION_AUTHORIZATION_BODY_BYTES = 32 * 1_024;
export const EXECUTION_AUTHORIZATION_REFERENCE_TTL_SECONDS = 300;

export type ExecutionAuthorizationIssueOperationResult =
  | Readonly<{
      status: 'conflict' | 'ineligible' | 'invalid_request' | 'not_found' | 'unauthenticated';
    }>
  | Readonly<{ retryAfterSeconds: number; status: 'rate_limited' }>
  | Readonly<{ response: ExecutionAuthorizationIssueResponse; status: 'issued' }>;

export type ExecutionAuthorizationRedeemOperationResult =
  | Readonly<{
      status: 'conflict' | 'ineligible' | 'invalid_request' | 'not_found' | 'unauthenticated';
    }>
  | Readonly<{ retryAfterSeconds: number; status: 'rate_limited' }>
  | Readonly<{ response: ExecutionAuthorizationRedeemResponse; status: 'redeemed' }>;

export type ExecutionAuthorizationCompleteOperationResult =
  | Readonly<{
      status: 'conflict' | 'ineligible' | 'invalid_request' | 'not_found' | 'unauthenticated';
    }>
  | Readonly<{ retryAfterSeconds: number; status: 'rate_limited' }>
  | Readonly<{ response: ExecutionAuthorizationCompleteResponse; status: 'completed' }>;

type LockedRateLimit = Readonly<{
  created: boolean;
  requestCount: number;
  windowStartedAt: Date;
}>;

class AuthRollback extends Error {}
class IneligibleRollback extends Error {}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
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

function databaseTimestamp(value: unknown): Date {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed;
  }
  throw new Error('Database clock is unavailable');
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

function rateLimitedResult(
  rate: Readonly<{ allowed: true } | { allowed: false; retryAfterSeconds: number }>,
) {
  return rate.allowed
    ? null
    : ({ retryAfterSeconds: rate.retryAfterSeconds, status: 'rate_limited' } as const);
}

type RateTable = typeof agentExecutionWriteRateLimits | typeof agentExecutionRedeemRateLimits;

async function lockRateLimit(
  transaction: TenantTransaction,
  table: RateTable,
  identity: AgentIdentityContext,
  initialNow: Date,
): Promise<LockedRateLimit> {
  const created = await transaction
    .insert(table)
    .values({
      agentId: identity.agentId,
      credentialId: identity.credentialId,
      organizationId: identity.organizationId,
      requestCount: 1,
      updatedAt: initialNow,
      windowStartedAt: initialNow,
    })
    .onConflictDoNothing()
    .returning({ credentialId: table.credentialId });
  if (created.length === 1) {
    return { created: true, requestCount: 1, windowStartedAt: initialNow };
  }
  const bucket = await transaction.execute<{ requestCount: number; windowStartedAt: unknown }>(
    sql`select ${table.requestCount} as "requestCount", ${table.windowStartedAt} as "windowStartedAt" from ${table} where ${table.organizationId} = ${identity.organizationId} and ${table.agentId} = ${identity.agentId} and ${table.credentialId} = ${identity.credentialId} for update`,
  );
  const current = bucket.rows[0];
  if (current === undefined) throw new Error('Rate-limit bucket is unavailable');
  return {
    created: false,
    requestCount: current.requestCount,
    windowStartedAt: databaseTimestamp(current.windowStartedAt),
  };
}

async function finalizeRateLimit(
  transaction: TenantTransaction,
  table: RateTable,
  identity: AgentIdentityContext,
  config: ExecutionRateLimitConfig,
  locked: LockedRateLimit,
  now: Date,
): Promise<Readonly<{ allowed: true } | { allowed: false; retryAfterSeconds: number }>> {
  const windowEndsAt = locked.windowStartedAt.getTime() + config.windowSeconds * 1_000;
  if (locked.created || now.getTime() >= windowEndsAt) {
    await transaction
      .update(table)
      .set({ requestCount: 1, updatedAt: now, windowStartedAt: now })
      .where(
        and(
          eq(table.organizationId, identity.organizationId),
          eq(table.credentialId, identity.credentialId),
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
    .update(table)
    .set({ requestCount: locked.requestCount + 1, updatedAt: now })
    .where(
      and(
        eq(table.organizationId, identity.organizationId),
        eq(table.credentialId, identity.credentialId),
      ),
    );
  return { allowed: true };
}

async function boundary(
  transaction: TenantTransaction,
  table: RateTable,
  locked: LockedAgentCredential,
  lockedRate: LockedRateLimit,
  rateLimit: ExecutionRateLimitConfig,
) {
  const now = await readAgentCredentialDatabaseTime(transaction);
  if (!(await revalidateLockedAgentCredential(transaction, locked, now))) {
    throw new AuthRollback();
  }
  const rate = await finalizeRateLimit(
    transaction,
    table,
    locked.context,
    rateLimit,
    lockedRate,
    now,
  );
  return { now, rateLimited: rateLimitedResult(rate) } as const;
}

export function parseExecutionAuthorizationIssueBody(
  body: Uint8Array,
): ExecutionAuthorizationIssueRequest | null {
  const raw = parseJsonBody(body, MAX_EXECUTION_AUTHORIZATION_BODY_BYTES);
  if (!isPlainData(raw)) return null;
  const parsed = executionAuthorizationIssueRequestSchema.safeParse(raw);
  if (!parsed.success) return null;
  return Object.freeze({
    authorizationDecisionId: parsed.data.authorizationDecisionId,
    ...(parsed.data.externalReference === undefined
      ? {}
      : { externalReference: parsed.data.externalReference }),
    schemaVersion: 1,
  });
}

export function parseExecutionAuthorizationRedeemBody(
  body: Uint8Array,
): ExecutionAuthorizationRedeemRequest | null {
  const raw = parseJsonBody(body, MAX_EXECUTION_AUTHORIZATION_BODY_BYTES);
  if (!isPlainData(raw)) return null;
  const parsed = executionAuthorizationRedeemRequestSchema.safeParse(raw);
  if (!parsed.success) return null;
  return Object.freeze({
    action: parsed.data.action,
    ...(parsed.data.approvalContext === undefined
      ? {}
      : { approvalContext: Object.freeze({ ...parsed.data.approvalContext }) }),
    attributes: parsed.data.attributes,
    reference: parsed.data.reference,
    ...(parsed.data.resourceType === undefined ? {} : { resourceType: parsed.data.resourceType }),
    schemaVersion: 1,
    tool: parsed.data.tool,
  });
}

export function parseExecutionAuthorizationCompleteBody(
  body: Uint8Array,
): ExecutionAuthorizationCompleteRequest | null {
  const raw = parseJsonBody(body, MAX_EXECUTION_AUTHORIZATION_BODY_BYTES);
  if (!isPlainData(raw)) return null;
  const parsed = executionAuthorizationCompleteRequestSchema.safeParse(raw);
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


export async function issueExecutionAuthorization(
  database: DatabaseRuntime,
  rawToken: string,
  idempotencyKey: string,
  body: Uint8Array,
  rateLimit: ExecutionRateLimitConfig,
): Promise<ExecutionAuthorizationIssueOperationResult> {
  if (!validIdempotencyKey(idempotencyKey) || !validRateLimit(rateLimit)) {
    return { status: 'invalid_request' };
  }
  const request = parseExecutionAuthorizationIssueBody(body);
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
      const authenticatedAt = await readAgentCredentialDatabaseTime(transaction);
      if (locked.expiresAt !== null && locked.expiresAt <= authenticatedAt) {
        return { status: 'unauthenticated' } as const;
      }
      const identity = locked.context;
      await touchLockedAgentCredential(transaction, identity, authenticatedAt);
      const lockedRate = await lockRateLimit(
        transaction,
        agentExecutionWriteRateLimits,
        identity,
        authenticatedAt,
      );
      const fin = () =>
        boundary(transaction, agentExecutionWriteRateLimits, locked, lockedRate, rateLimit);

      // Idempotent replay: the plaintext reference is shown once and
      // cannot be re-derived from its stored hash, so a replayed issue
      // for the same decision is a conflict, never a second reference.
      const [existingByKey] = await transaction
        .select({
          authorizationDecisionId: executionAuthorizations.authorizationDecisionId,
          id: executionAuthorizations.id,
        })
        .from(executionAuthorizations)
        .where(
          and(
            eq(executionAuthorizations.organizationId, identity.organizationId),
            eq(executionAuthorizations.agentId, identity.agentId),
            eq(executionAuthorizations.idempotencyKeyHash, idempotencyKeyHash),
          ),
        )
        .limit(1);
      if (existingByKey !== undefined) {
        const final = await fin();
        return final.rateLimited ?? ({ status: 'conflict' } as const);
      }

      try {
        await enforceTelemetryDataControls(
          transaction,
          identity.organizationId,
          identity.environmentId,
          request.externalReference === undefined
            ? {}
            : { externalReference: request.externalReference },
        );
      } catch (error) {
        if (error instanceof TelemetryDataControlRejected) {
          await fin().catch(() => undefined);
          return { status: 'invalid_request' } as const;
        }
        throw error;
      }

      const decisionQuery = await transaction.execute<{
        allowStartValidUntil: unknown;
        decisionEffect: 'allow' | 'approval_required' | 'deny';
        decisionId: string;
        requestDigest: unknown;
        requestId: string;
      }>(
        sql`select ${authorizationDecisions.allowStartValidUntil} as "allowStartValidUntil", ${authorizationDecisions.effect} as "decisionEffect", ${authorizationDecisions.id} as "decisionId", ${authorizationRequests.requestHash} as "requestDigest", ${authorizationRequests.id} as "requestId" from ${authorizationDecisions} inner join ${authorizationRequests} on ${authorizationRequests.organizationId} = ${authorizationDecisions.organizationId} and ${authorizationRequests.environmentId} = ${authorizationDecisions.environmentId} and ${authorizationRequests.agentId} = ${authorizationDecisions.agentId} and ${authorizationRequests.id} = ${authorizationDecisions.requestId} where ${authorizationDecisions.organizationId} = ${identity.organizationId} and ${authorizationDecisions.environmentId} = ${identity.environmentId} and ${authorizationDecisions.agentId} = ${identity.agentId} and ${authorizationDecisions.id} = ${request.authorizationDecisionId} for update of ${authorizationDecisions}`,
      );
      const decision = decisionQuery.rows[0];
      if (decision === undefined) {
        const final = await fin();
        return final.rateLimited ?? ({ status: 'not_found' } as const);
      }
      const [existingForDecision] = await transaction
        .select({ id: executionAuthorizations.id })
        .from(executionAuthorizations)
        .where(
          and(
            eq(executionAuthorizations.organizationId, identity.organizationId),
            eq(executionAuthorizations.authorizationDecisionId, decision.decisionId),
          ),
        )
        .limit(1);
      if (existingForDecision !== undefined) {
        const final = await fin();
        return final.rateLimited ?? ({ status: 'conflict' } as const);
      }
      if (decision.decisionEffect === 'deny') {
        const final = await fin();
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
        if (approvalRequestId === null) {
          const final = await fin();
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
          const final = await fin();
          return final.rateLimited ?? ({ status: 'ineligible' } as const);
        }
        approvalResolutionId = approved.id;
        approvedValidUntil = databaseTimestamp(approved.approvedValidUntil);
      }

      const final = await fin();
      if (final.rateLimited !== null) return final.rateLimited;
      const now = final.now;
      let validUntil: Date;
      if (decision.decisionEffect === 'allow') {
        if (decision.allowStartValidUntil === null) throw new IneligibleRollback();
        validUntil = databaseTimestamp(decision.allowStartValidUntil);
      } else {
        if (approvedValidUntil === null) throw new IneligibleRollback();
        validUntil = approvedValidUntil;
      }
      if (validUntil <= now) throw new IneligibleRollback();
      const expiresAt = new Date(
        Math.min(
          validUntil.getTime(),
          now.getTime() + EXECUTION_AUTHORIZATION_REFERENCE_TTL_SECONDS * 1_000,
        ),
      );
      if (expiresAt <= now) throw new IneligibleRollback();

      const reference = `bastion_ref_${randomBytes(32).toString('base64url')}`;
      const authorizationId = randomUUID();
      await transaction.insert(executionAuthorizations).values({
        agentId: identity.agentId,
        approvalOutcome: decision.decisionEffect === 'approval_required' ? 'approved' : null,
        approvalRequestId,
        approvalResolutionId,
        authorizationDecisionId: decision.decisionId,
        authorizationRequestId: decision.requestId,
        createdAt: now,
        decisionEffect: decision.decisionEffect,
        environmentId: identity.environmentId,
        expiresAt,
        externalReference: request.externalReference ?? null,
        id: authorizationId,
        idempotencyKeyHash,
        issuedByCredentialId: identity.credentialId,
        organizationId: identity.organizationId,
        referenceHash: sha256(reference),
        requestDigest: Buffer.from(decision.requestDigest as Buffer),
        schemaVersion: 1,
        status: 'issued',
      });
      return {
        response: {
          authorizationDecisionId: decision.decisionId,
          authorizationRequestId: decision.requestId,
          expiresAt: expiresAt.toISOString(),
          executionAuthorizationId: authorizationId,
          externalReference: request.externalReference ?? null,
          reference,
          schemaVersion: 1,
          status: 'issued',
        },
        status: 'issued',
      } as const;
    });
  } catch (error) {
    if (error instanceof AuthRollback) return { status: 'unauthenticated' };
    if (error instanceof IneligibleRollback) return { status: 'ineligible' };
    if (hasDatabaseErrorCode(error, '23505')) return { status: 'conflict' };
    throw error;
  }
}

export async function redeemExecutionAuthorization(
  database: DatabaseRuntime,
  rawToken: string,
  idempotencyKey: string,
  body: Uint8Array,
  rateLimit: ExecutionRateLimitConfig,
): Promise<ExecutionAuthorizationRedeemOperationResult> {
  if (!validIdempotencyKey(idempotencyKey) || !validRateLimit(rateLimit)) {
    return { status: 'invalid_request' };
  }
  const request = parseExecutionAuthorizationRedeemBody(body);
  if (request === null) return { status: 'invalid_request' };
  const candidate = await loadAgentCredentialCandidate(database, rawToken);
  if (candidate === null) return { status: 'unauthenticated' };
  const idempotencyKeyHash = sha256(idempotencyKey);
  const referenceHash = sha256(request.reference);
  const validated = validateAuthorizationRequest({
    action: request.action,
    ...(request.approvalContext === undefined ? {} : { approvalContext: request.approvalContext }),
    attributes: request.attributes,
    ...(request.resourceType === undefined ? {} : { resourceType: request.resourceType }),
    schemaVersion: 1,
    tool: request.tool,
  });
  if (validated === null) return { status: 'invalid_request' };

  try {
    return await database.db.transaction(async (transaction) => {
      const locked = await lockAgentCredentialForAuthorization(
        transaction,
        candidate,
        rawToken,
        'executor',
      );
      if (locked === null) return { status: 'unauthenticated' } as const;
      const authenticatedAt = await readAgentCredentialDatabaseTime(transaction);
      if (locked.expiresAt !== null && locked.expiresAt <= authenticatedAt) {
        return { status: 'unauthenticated' } as const;
      }
      const identity = locked.context;
      await touchLockedAgentCredential(transaction, identity, authenticatedAt);
      const lockedRate = await lockRateLimit(
        transaction,
        agentExecutionRedeemRateLimits,
        identity,
        authenticatedAt,
      );
      const fin = () =>
        boundary(transaction, agentExecutionRedeemRateLimits, locked, lockedRate, rateLimit);

      const rows = await transaction.execute<{
        agentId: string;
        approvalOutcome: string | null;
        approvalRequestId: string | null;
        approvalResolutionId: string | null;
        authorizationDecisionId: string;
        authorizationRequestId: string;
        completeIdempotencyKeyHash: unknown;
        completedAt: unknown;
        decisionEffect: string;
        environmentId: string;
        executorCredentialId: string | null;
        expiresAt: unknown;
        externalReference: string | null;
        id: string;
        organizationId: string;
        presentedDigest: unknown;
        redeemIdempotencyKeyHash: unknown;
        redeemedAt: unknown;
        requestDigest: unknown;
        status: string;
      }>(
        sql`select ${executionAuthorizations.agentId} as "agentId", ${executionAuthorizations.approvalOutcome} as "approvalOutcome", ${executionAuthorizations.approvalRequestId} as "approvalRequestId", ${executionAuthorizations.approvalResolutionId} as "approvalResolutionId", ${executionAuthorizations.authorizationDecisionId} as "authorizationDecisionId", ${executionAuthorizations.authorizationRequestId} as "authorizationRequestId", ${executionAuthorizations.completeIdempotencyKeyHash} as "completeIdempotencyKeyHash", ${executionAuthorizations.completedAt} as "completedAt", ${executionAuthorizations.decisionEffect} as "decisionEffect", ${executionAuthorizations.environmentId} as "environmentId", ${executionAuthorizations.executorCredentialId} as "executorCredentialId", ${executionAuthorizations.expiresAt} as "expiresAt", ${executionAuthorizations.externalReference} as "externalReference", ${executionAuthorizations.id} as "id", ${executionAuthorizations.organizationId} as "organizationId", ${executionAuthorizations.presentedDigest} as "presentedDigest", ${executionAuthorizations.redeemIdempotencyKeyHash} as "redeemIdempotencyKeyHash", ${executionAuthorizations.redeemedAt} as "redeemedAt", ${executionAuthorizations.requestDigest} as "requestDigest", ${executionAuthorizations.status} as "status" from ${executionAuthorizations} where ${executionAuthorizations.referenceHash} = ${referenceHash} for update`,
      );
      const row = rows.rows[0];
      if (row === undefined) {
        const final = await fin();
        return final.rateLimited ?? ({ status: 'not_found' } as const);
      }
      if (
        row.organizationId !== identity.organizationId ||
        row.agentId !== identity.agentId ||
        row.environmentId !== identity.environmentId
      ) {
        const final = await fin().catch(() => null);
        return final?.rateLimited ?? ({ status: 'not_found' } as const);
      }

      const presentedDigest = authorizationRequestHash(validated, identity);
      const makeResponse = (): ExecutionAuthorizationRedeemResponse => ({
        authorizationDecisionId: row.authorizationDecisionId,
        authorizationRequestId: row.authorizationRequestId,
        canonicalRequestDigest: (row.requestDigest as Buffer).toString('hex'),
        executionAuthorizationId: row.id,
        externalReference: row.externalReference,
        presentedParams: {
          action: validated.action,
          approvalContext: validated.approvalContext ?? null,
          attributes: validated.attributes,
          resourceType: validated.resourceType ?? null,
          tool: validated.tool,
        },
        schemaVersion: 1,
        status: 'redeemed',
      });

      if (row.status !== 'issued') {
        const isReplay =
          row.presentedDigest !== null &&
          row.redeemIdempotencyKeyHash !== null &&
          sameHash(Buffer.from(row.redeemIdempotencyKeyHash as Buffer), idempotencyKeyHash) &&
          sameHash(Buffer.from(row.presentedDigest as Buffer), presentedDigest) &&
          row.executorCredentialId === identity.credentialId &&
          (row.status === 'redeemed' || row.status === 'succeeded' || row.status === 'failed');
        if (isReplay) {
          const final = await fin();
          return final.rateLimited ?? ({ response: makeResponse(), status: 'redeemed' } as const);
        }
        const final = await fin().catch(() => null);
        if (final?.rateLimited) return final.rateLimited;
        return row.status === 'expired' || row.status === 'rejected'
          ? ({ status: 'ineligible' } as const)
          : ({ status: 'conflict' } as const);
      }

      const final = await fin();
      if (final.rateLimited !== null) return final.rateLimited;
      const now = final.now;
      const expiresAt = databaseTimestamp(row.expiresAt);
      if (expiresAt <= now) {
        await transaction
          .update(executionAuthorizations)
          .set({ status: 'expired' })
          .where(eq(executionAuthorizations.id, row.id));
        return { status: 'ineligible' } as const;
      }
      const storedDigest = Buffer.from(row.requestDigest as Buffer);
      if (!sameHash(storedDigest, presentedDigest)) {
        await transaction
          .update(executionAuthorizations)
          .set({ presentedDigest, status: 'rejected' })
          .where(eq(executionAuthorizations.id, row.id));
        return { status: 'ineligible' } as const;
      }
      await transaction
        .update(executionAuthorizations)
        .set({
          executorCredentialId: identity.credentialId,
          presentedDigest,
          redeemIdempotencyKeyHash: idempotencyKeyHash,
          redeemedAt: now,
          status: 'redeemed',
        })
        .where(eq(executionAuthorizations.id, row.id));
      return { response: makeResponse(), status: 'redeemed' } as const;
    });
  } catch (error) {
    if (error instanceof AuthRollback) return { status: 'unauthenticated' };
    if (hasDatabaseErrorCode(error, '23505')) return { status: 'conflict' };
    throw error;
  }
}

export async function completeExecutionAuthorization(
  database: DatabaseRuntime,
  rawToken: string,
  idempotencyKey: string,
  executionAuthorizationId: string,
  body: Uint8Array,
  rateLimit: ExecutionRateLimitConfig,
): Promise<ExecutionAuthorizationCompleteOperationResult> {
  if (!validIdempotencyKey(idempotencyKey) || !validRateLimit(rateLimit)) {
    return { status: 'invalid_request' };
  }
  if (!opaqueIdSchema.safeParse(executionAuthorizationId).success) {
    return { status: 'invalid_request' };
  }
  const request = parseExecutionAuthorizationCompleteBody(body);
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
        'executor',
      );
      if (locked === null) return { status: 'unauthenticated' } as const;
      const authenticatedAt = await readAgentCredentialDatabaseTime(transaction);
      if (locked.expiresAt !== null && locked.expiresAt <= authenticatedAt) {
        return { status: 'unauthenticated' } as const;
      }
      const identity = locked.context;
      await touchLockedAgentCredential(transaction, identity, authenticatedAt);
      const lockedRate = await lockRateLimit(
        transaction,
        agentExecutionRedeemRateLimits,
        identity,
        authenticatedAt,
      );
      const fin = () =>
        boundary(transaction, agentExecutionRedeemRateLimits, locked, lockedRate, rateLimit);

      const rows = await transaction.execute<{
        agentId: string;
        completedAt: unknown;
        completeIdempotencyKeyHash: unknown;
        completeRequestHash: unknown;
        environmentId: string;
        executorCredentialId: string | null;
        id: string;
        organizationId: string;
        resultCode: string | null;
        resultOutcome: string | null;
        status: string;
      }>(
        sql`select ${executionAuthorizations.agentId} as "agentId", ${executionAuthorizations.completedAt} as "completedAt", ${executionAuthorizations.completeIdempotencyKeyHash} as "completeIdempotencyKeyHash", ${executionAuthorizations.completeRequestHash} as "completeRequestHash", ${executionAuthorizations.environmentId} as "environmentId", ${executionAuthorizations.executorCredentialId} as "executorCredentialId", ${executionAuthorizations.id} as "id", ${executionAuthorizations.organizationId} as "organizationId", ${executionAuthorizations.resultCode} as "resultCode", ${executionAuthorizations.resultOutcome} as "resultOutcome", ${executionAuthorizations.status} as "status" from ${executionAuthorizations} where ${executionAuthorizations.id} = ${executionAuthorizationId} for update`,
      );
      const row = rows.rows[0];
      if (row === undefined) {
        const final = await fin();
        return final.rateLimited ?? ({ status: 'not_found' } as const);
      }
      const requestHash = executionResultRequestHash(row.id, request as never, identity);
      if (row.status === 'succeeded' || row.status === 'failed') {
        const isReplay =
          row.completeIdempotencyKeyHash !== null &&
          row.completeRequestHash !== null &&
          sameHash(Buffer.from(row.completeIdempotencyKeyHash as Buffer), idempotencyKeyHash) &&
          sameHash(Buffer.from(row.completeRequestHash as Buffer), requestHash) &&
          row.executorCredentialId === identity.credentialId;
        const final = await fin().catch(() => null);
        if (final?.rateLimited) return final.rateLimited;
        if (!isReplay) return { status: 'conflict' } as const;
        return {
          response: {
            completedAt: databaseTimestamp(row.completedAt).toISOString(),
            executionAuthorizationId: row.id,
            idempotentReplay: true,
            resultCode: row.resultCode,
            schemaVersion: 1,
            status: row.resultOutcome as 'succeeded' | 'failed',
          },
          status: 'completed',
        } as const;
      }
      if (row.status !== 'redeemed') {
        const final = await fin().catch(() => null);
        return final?.rateLimited ?? ({ status: 'ineligible' } as const);
      }
      if (
        row.organizationId !== identity.organizationId ||
        row.agentId !== identity.agentId ||
        row.environmentId !== identity.environmentId ||
        row.executorCredentialId !== identity.credentialId
      ) {
        const final = await fin().catch(() => null);
        return final?.rateLimited ?? ({ status: 'not_found' } as const);
      }
      const final = await fin();
      if (final.rateLimited !== null) return final.rateLimited;
      const now = final.now;
      await transaction
        .update(executionAuthorizations)
        .set({
          completeIdempotencyKeyHash: idempotencyKeyHash,
          completeRequestHash: requestHash,
          completedAt: now,
          resultCode: request.resultCode ?? null,
          resultMetadata: (request.resultMetadata ?? null) as ExecutionResultMetadata | null,
          resultOutcome: request.outcome,
          status: request.outcome,
        })
        .where(eq(executionAuthorizations.id, row.id));
      return {
        response: {
          completedAt: now.toISOString(),
          executionAuthorizationId: row.id,
          idempotentReplay: false,
          resultCode: request.resultCode ?? null,
          schemaVersion: 1,
          status: request.outcome,
        },
        status: 'completed',
      } as const;
    });
  } catch (error) {
    if (error instanceof AuthRollback) return { status: 'unauthenticated' };
    if (hasDatabaseErrorCode(error, '23505')) return { status: 'conflict' };
    throw error;
  }
}
