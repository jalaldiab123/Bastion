import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';

import { and, eq, sql } from 'drizzle-orm';

import {
  evaluatePolicyVersions,
  MAX_ACTIVE_POLICY_VERSIONS,
  parseBoundedPolicyJson,
  POLICY_ENGINE_VERSION,
  validateTrustedPolicyInput,
  verifyPolicyDocumentHash,
  type ActivePolicyVersion,
  type PolicyEvaluationResult,
} from '@bastion/policy-engine';
import {
  authorizationMatchedRulesSchema,
  authorizationRequestSchema,
  type AuthorizationDecisionResponse,
  type AuthorizationMatchedRule,
  type AuthorizationPolicySnapshotItem,
  type AuthorizationRequestInput,
} from '@bastion/shared';

import {
  lockAgentCredentialForAuthorization,
  loadAgentCredentialCandidate,
  readAgentCredentialDatabaseTime,
  revalidateLockedAgentCredential,
  touchLockedAgentCredential,
  type AgentIdentityContext,
} from './agent-authentication.js';
import { createApprovalRequestForDecision, loadApprovalSummaryForDecision } from './approvals.js';
import { enforceTelemetryDataControls, TelemetryDataControlRejected } from './data-controls.js';
import type { DatabaseRuntime } from './index.js';
import {
  agentAuthorizationRateLimits,
  authorizationDecisions,
  authorizationRequests,
  policies,
  policyVersions,
} from './schema.js';
import type { TenantTransaction } from './tenant-access.js';

export const MAX_AUTHORIZATION_BODY_BYTES = 32 * 1_024;
export const MAX_AUTHORIZATION_MATCHED_RULES = 1_024;

const VALIDATION_ORGANIZATION_ID = '00000000-0000-4000-8000-000000000001';
const VALIDATION_ENVIRONMENT_ID = '00000000-0000-4000-8000-000000000002';
const VALIDATION_AGENT_ID = '00000000-0000-4000-8000-000000000003';

export type AuthorizationRateLimitConfig = Readonly<{
  maximumRequests: number;
  windowSeconds: number;
}>;

export class IncompletePolicySnapshotError extends Error {
  constructor() {
    super('Applicable policy snapshot is incomplete');
    this.name = 'IncompletePolicySnapshotError';
  }
}

type AuthorizationTestHooks = Readonly<{
  afterRequestReserved?: () => Promise<void> | void;
  beforeCommit?: () => Promise<void> | void;
  beforeApprovalInsert?: () => Promise<void> | void;
}>;

export type ApprovalCreationConfig = Readonly<{
  allowStartTtlSeconds?: number;
  pendingTtlSeconds: number;
}>;

type LockedAuthorizationRateLimit = Readonly<{
  created: boolean;
  requestCount: number;
  windowStartedAt: Date;
}>;

class AuthorizationAuthenticationRollback extends Error {}
class AuthorizationRateLimitRollback extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super('Authorization rate limit reached');
  }
}

export type AuthorizationOperationResult =
  | Readonly<{ status: 'conflict' }>
  | Readonly<{ status: 'decided'; response: AuthorizationDecisionResponse }>
  | Readonly<{ status: 'invalid_request' }>
  | Readonly<{ retryAfterSeconds: number; status: 'rate_limited' }>
  | Readonly<{ status: 'unauthenticated' }>;

type StoredDecision = Readonly<{
  decidedAt: Date;
  decisionId: string;
  defaulted: boolean;
  effect: 'allow' | 'approval_required' | 'deny';
  engineVersion: string;
  matchedRules: readonly AuthorizationMatchedRule[];
  policySnapshotHash: Buffer;
  reasonCode: string;
  requestId: string;
  systemFailure: boolean;
}>;

type ActivePolicyRow = Readonly<{
  document: unknown;
  documentHash: Buffer;
  environmentId: string;
  organizationId: string;
  policyId: string;
  policyKey: string;
  policyVersion: number;
  policyVersionId: string;
}>;

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(Reflect.get(value, key))}`)
      .join(',')}}`;
  }
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new Error('Canonical authorization value is invalid');
  return encoded;
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function hashJson(value: unknown): Buffer {
  return sha256(canonicalJson(value));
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

export function parseAuthorizationRequestBody(body: Uint8Array): AuthorizationRequestInput | null {
  if (body.byteLength > MAX_AUTHORIZATION_BODY_BYTES) return null;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(body);
  } catch {
    return null;
  }
  let raw: unknown;
  try {
    raw = parseBoundedPolicyJson(text, MAX_AUTHORIZATION_BODY_BYTES);
  } catch {
    return null;
  }
  return validateAuthorizationRequest(raw);
}

export function validateAuthorizationRequest(raw: unknown): AuthorizationRequestInput | null {
  if (!isPlainData(raw)) return null;
  const parsed = authorizationRequestSchema.safeParse(raw);
  if (!parsed.success) return null;
  const trusted = validateTrustedPolicyInput({
    action: parsed.data.action,
    agentId: VALIDATION_AGENT_ID,
    attributes: parsed.data.attributes,
    environmentId: VALIDATION_ENVIRONMENT_ID,
    organizationId: VALIDATION_ORGANIZATION_ID,
    ...(parsed.data.resourceType === undefined ? {} : { resourceType: parsed.data.resourceType }),
    tool: parsed.data.tool,
  });
  if (trusted === null) return null;
  return Object.freeze({
    action: trusted.action,
    ...(parsed.data.approvalContext === undefined
      ? {}
      : { approvalContext: Object.freeze({ ...parsed.data.approvalContext }) }),
    attributes: trusted.attributes,
    ...(trusted.resourceType === undefined ? {} : { resourceType: trusted.resourceType }),
    schemaVersion: 1,
    tool: trusted.tool,
  });
}

export function authorizationRequestHash(
  request: AuthorizationRequestInput,
  identity: Readonly<{ agentId: string; environmentId: string; organizationId: string }>,
): Buffer {
  return hashJson({
    action: request.action,
    approvalContext: request.approvalContext ?? null,
    attributes: request.attributes,
    identity: {
      agentId: identity.agentId,
      environmentId: identity.environmentId,
      organizationId: identity.organizationId,
    },
    resourceType: request.resourceType ?? null,
    schemaVersion: request.schemaVersion,
    tool: request.tool,
  });
}

export function authorizationAttributesHash(attributes: Readonly<Record<string, unknown>>): Buffer {
  return hashJson(attributes);
}

export function authorizationPolicySnapshotHash(
  snapshot: readonly AuthorizationPolicySnapshotItem[],
): Buffer {
  return hashJson(snapshot);
}

function sameHash(left: Buffer, right: Buffer): boolean {
  return left.byteLength === 32 && right.byteLength === 32 && timingSafeEqual(left, right);
}

function databaseTimestamp(value: unknown): Date {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed;
  }
  throw new Error('Database clock is unavailable');
}

async function lockAuthorizationRateLimit(
  transaction: TenantTransaction,
  identity: AgentIdentityContext,
  initialNow: Date,
): Promise<LockedAuthorizationRateLimit> {
  const created = await transaction
    .insert(agentAuthorizationRateLimits)
    .values({
      agentId: identity.agentId,
      credentialId: identity.credentialId,
      organizationId: identity.organizationId,
      requestCount: 1,
      updatedAt: initialNow,
      windowStartedAt: initialNow,
    })
    .onConflictDoNothing()
    .returning({ credentialId: agentAuthorizationRateLimits.credentialId });
  if (created.length === 1) {
    return { created: true, requestCount: 1, windowStartedAt: initialNow };
  }
  const bucket = await transaction.execute<{ requestCount: number; windowStartedAt: unknown }>(
    sql`select ${agentAuthorizationRateLimits.requestCount} as "requestCount", ${agentAuthorizationRateLimits.windowStartedAt} as "windowStartedAt" from ${agentAuthorizationRateLimits} where ${agentAuthorizationRateLimits.organizationId} = ${identity.organizationId} and ${agentAuthorizationRateLimits.agentId} = ${identity.agentId} and ${agentAuthorizationRateLimits.credentialId} = ${identity.credentialId} for update`,
  );
  const current = bucket.rows[0];
  if (current === undefined) throw new Error('Rate-limit bucket is unavailable');
  return {
    created: false,
    requestCount: current.requestCount,
    windowStartedAt: databaseTimestamp(current.windowStartedAt),
  };
}

async function finalizeAuthorizationRateLimit(
  transaction: TenantTransaction,
  identity: AgentIdentityContext,
  config: AuthorizationRateLimitConfig,
  locked: LockedAuthorizationRateLimit,
  now: Date,
): Promise<Readonly<{ allowed: true } | { allowed: false; retryAfterSeconds: number }>> {
  const windowMilliseconds = config.windowSeconds * 1_000;
  const windowEndsAt = locked.windowStartedAt.getTime() + windowMilliseconds;
  if (locked.created) {
    await transaction
      .update(agentAuthorizationRateLimits)
      .set({ requestCount: 1, updatedAt: now, windowStartedAt: now })
      .where(
        and(
          eq(agentAuthorizationRateLimits.organizationId, identity.organizationId),
          eq(agentAuthorizationRateLimits.credentialId, identity.credentialId),
        ),
      );
    return { allowed: true };
  }
  if (now.getTime() >= windowEndsAt) {
    await transaction
      .update(agentAuthorizationRateLimits)
      .set({ requestCount: 1, updatedAt: now, windowStartedAt: now })
      .where(
        and(
          eq(agentAuthorizationRateLimits.organizationId, identity.organizationId),
          eq(agentAuthorizationRateLimits.credentialId, identity.credentialId),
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
    .update(agentAuthorizationRateLimits)
    .set({ requestCount: locked.requestCount + 1, updatedAt: now })
    .where(
      and(
        eq(agentAuthorizationRateLimits.organizationId, identity.organizationId),
        eq(agentAuthorizationRateLimits.credentialId, identity.credentialId),
      ),
    );
  return { allowed: true };
}

async function loadStoredDecision(
  transaction: TenantTransaction,
  organizationId: string,
  agentId: string,
  requestId: string,
): Promise<StoredDecision> {
  const [decision] = await transaction
    .select({
      decidedAt: authorizationDecisions.decidedAt,
      decisionId: authorizationDecisions.id,
      defaulted: authorizationDecisions.defaulted,
      effect: authorizationDecisions.effect,
      engineVersion: authorizationDecisions.engineVersion,
      matchedRules: authorizationDecisions.matchedRules,
      policySnapshotHash: authorizationDecisions.policySnapshotHash,
      reasonCode: authorizationDecisions.reasonCode,
      requestId: authorizationDecisions.requestId,
      systemFailure: authorizationDecisions.systemFailure,
    })
    .from(authorizationDecisions)
    .where(
      and(
        eq(authorizationDecisions.organizationId, organizationId),
        eq(authorizationDecisions.agentId, agentId),
        eq(authorizationDecisions.requestId, requestId),
      ),
    )
    .limit(1);
  if (decision === undefined || decision.policySnapshotHash.byteLength !== 32) {
    throw new Error('Stored authorization decision is unavailable');
  }
  const matchedRules = authorizationMatchedRulesSchema.safeParse(decision.matchedRules);
  if (!matchedRules.success) throw new Error('Stored authorization decision is unavailable');
  return { ...decision, matchedRules: matchedRules.data };
}

function responseFromStored(
  decision: StoredDecision,
  replay: boolean,
  approval?: AuthorizationDecisionResponse['approval'],
): AuthorizationDecisionResponse {
  return Object.freeze({
    ...(approval === undefined ? {} : { approval }),
    decidedAt: decision.decidedAt.toISOString(),
    decisionId: decision.decisionId,
    defaulted: decision.defaulted,
    effect: decision.effect,
    engineVersion: decision.engineVersion,
    idempotentReplay: replay,
    matchedRules: Object.freeze(decision.matchedRules.map((rule) => Object.freeze({ ...rule }))),
    reasonCode: decision.reasonCode,
    requestId: decision.requestId,
    schemaVersion: 2,
    systemFailure: decision.systemFailure,
  });
}

async function loadActivePolicies(
  transaction: TenantTransaction,
  organizationId: string,
  environmentId: string,
): Promise<readonly ActivePolicyRow[]> {
  return transaction
    .select({
      document: policyVersions.document,
      documentHash: policyVersions.documentHash,
      environmentId: policies.environmentId,
      organizationId: policies.organizationId,
      policyId: policies.id,
      policyKey: policies.key,
      policyVersion: policyVersions.versionNumber,
      policyVersionId: policyVersions.id,
    })
    .from(policies)
    .innerJoin(
      policyVersions,
      and(
        eq(policyVersions.organizationId, organizationId),
        eq(policyVersions.policyId, policies.id),
        eq(policyVersions.id, policies.activeVersionId),
        eq(policyVersions.status, 'published'),
      ),
    )
    .where(
      and(
        eq(policies.organizationId, organizationId),
        eq(policies.environmentId, environmentId),
        eq(policies.status, 'active'),
      ),
    )
    .orderBy(policies.key, policies.id)
    .limit(MAX_ACTIVE_POLICY_VERSIONS + 1);
}

function evaluateSnapshot(
  rows: readonly ActivePolicyRow[],
  request: AuthorizationRequestInput,
  identity: Readonly<{ agentId: string; environmentId: string; organizationId: string }>,
): Readonly<{
  evaluation: PolicyEvaluationResult;
  matchedRules: readonly AuthorizationMatchedRule[];
  snapshot: readonly AuthorizationPolicySnapshotItem[];
  systemFailure: boolean;
}> {
  if (rows.length > MAX_ACTIVE_POLICY_VERSIONS) {
    throw new IncompletePolicySnapshotError();
  }
  const snapshot = rows.map((row) =>
    Object.freeze({
      documentHash: row.documentHash.toString('hex'),
      policyId: row.policyId,
      policyKey: row.policyKey,
      policyVersion: row.policyVersion,
      policyVersionId: row.policyVersionId,
    }),
  );
  try {
    const versions: ActivePolicyVersion[] = rows.map((row) => {
      if (!verifyPolicyDocumentHash(row.document, row.documentHash.toString('hex'))) {
        throw new Error('Invalid policy content integrity');
      }
      return {
        document: row.document,
        environmentId: row.environmentId,
        organizationId: row.organizationId,
        policyId: row.policyId,
        policyKey: row.policyKey,
        versionNumber: row.policyVersion,
      };
    });
    const evaluation = evaluatePolicyVersions(
      {
        action: request.action,
        agentId: identity.agentId,
        attributes: request.attributes,
        environmentId: identity.environmentId,
        organizationId: identity.organizationId,
        ...(request.resourceType === undefined ? {} : { resourceType: request.resourceType }),
        tool: request.tool,
      },
      versions,
    );
    const references = new Map(
      snapshot.map((item) => [`${item.policyId}:${item.policyVersion}`, item.policyVersionId]),
    );
    const matchedRules = evaluation.matchedRules.map((rule) => {
      const policyVersionId = references.get(`${rule.policyId}:${rule.policyVersion}`);
      if (policyVersionId === undefined) throw new Error('Policy evidence is inconsistent');
      return Object.freeze({ ...rule, policyVersionId });
    });
    if (matchedRules.length > MAX_AUTHORIZATION_MATCHED_RULES) {
      throw new Error('Policy evidence is oversized');
    }
    return { evaluation, matchedRules, snapshot, systemFailure: false };
  } catch {
    return {
      evaluation: {
        defaulted: false,
        effect: 'deny',
        engineVersion: POLICY_ENGINE_VERSION,
        matchedRules: [],
        reasonCode: 'POLICY_EVALUATION_FAILED',
        schemaVersion: 1,
      },
      matchedRules: [],
      snapshot,
      systemFailure: true,
    };
  }
}

async function authorizeAgentActionInternal(
  database: DatabaseRuntime,
  rawToken: string,
  idempotencyKey: string,
  body: Uint8Array,
  rateLimit: AuthorizationRateLimitConfig,
  approvalConfig: ApprovalCreationConfig,
  testHooks: AuthorizationTestHooks = {},
): Promise<AuthorizationOperationResult> {
  const allowStartTtlSeconds = approvalConfig.allowStartTtlSeconds ?? 900;
  if (
    !Number.isInteger(rateLimit.maximumRequests) ||
    rateLimit.maximumRequests < 1 ||
    rateLimit.maximumRequests > 1_000 ||
    !Number.isInteger(rateLimit.windowSeconds) ||
    rateLimit.windowSeconds < 1 ||
    rateLimit.windowSeconds > 3_600 ||
    !Number.isInteger(approvalConfig.pendingTtlSeconds) ||
    approvalConfig.pendingTtlSeconds < 300 ||
    approvalConfig.pendingTtlSeconds > 604_800 ||
    !Number.isInteger(allowStartTtlSeconds) ||
    allowStartTtlSeconds < 60 ||
    allowStartTtlSeconds > 86_400 ||
    idempotencyKey.length < 16 ||
    idempotencyKey.length > 128 ||
    !/^[A-Za-z0-9._:-]+$/u.test(idempotencyKey)
  ) {
    return { status: 'invalid_request' };
  }
  const request = parseAuthorizationRequestBody(body);
  if (request === null) return { status: 'invalid_request' };
  const candidate = await loadAgentCredentialCandidate(database, rawToken);
  if (candidate === null) return { status: 'unauthenticated' };
  const idempotencyKeyHash = sha256(idempotencyKey);

  try {
    return await database.db.transaction(async (transaction) => {
      const lockedCredential = await lockAgentCredentialForAuthorization(
        transaction,
        candidate,
        rawToken,
        'agent',
      );
      if (lockedCredential === null) return { status: 'unauthenticated' } as const;
      const authenticatedAt = await readAgentCredentialDatabaseTime(transaction);
      if (lockedCredential.expiresAt !== null && lockedCredential.expiresAt <= authenticatedAt) {
        return { status: 'unauthenticated' } as const;
      }
      const identity = lockedCredential.context;
      await touchLockedAgentCredential(transaction, identity, authenticatedAt);

      const finalizeIdentity = async (lockedRate?: LockedAuthorizationRateLimit) => {
        const now = await readAgentCredentialDatabaseTime(transaction);
        if (!(await revalidateLockedAgentCredential(transaction, lockedCredential, now))) {
          throw new AuthorizationAuthenticationRollback();
        }
        await touchLockedAgentCredential(transaction, identity, now);
        if (lockedRate !== undefined) {
          const rate = await finalizeAuthorizationRateLimit(
            transaction,
            identity,
            rateLimit,
            lockedRate,
            now,
          );
          if (!rate.allowed) throw new AuthorizationRateLimitRollback(rate.retryAfterSeconds);
        }
        return now;
      };

      const requestHash = authorizationRequestHash(request, identity);
      const attributesHash = authorizationAttributesHash(request.attributes);
      const [committedReplay] = await transaction
        .select({ id: authorizationRequests.id, requestHash: authorizationRequests.requestHash })
        .from(authorizationRequests)
        .where(
          and(
            eq(authorizationRequests.organizationId, identity.organizationId),
            eq(authorizationRequests.agentId, identity.agentId),
            eq(authorizationRequests.idempotencyKeyHash, idempotencyKeyHash),
          ),
        )
        .limit(1);
      if (committedReplay !== undefined) {
        const lockedRate = await lockAuthorizationRateLimit(transaction, identity, authenticatedAt);
        const decision = await loadStoredDecision(
          transaction,
          identity.organizationId,
          identity.agentId,
          committedReplay.id,
        );
        const approval =
          decision.effect === 'approval_required'
            ? await loadApprovalSummaryForDecision(
                transaction,
                identity.organizationId,
                identity.agentId,
                decision.decisionId,
              )
            : undefined;
        await finalizeIdentity(lockedRate);
        if (!sameHash(committedReplay.requestHash, requestHash)) {
          return { status: 'conflict' } as const;
        }
        return {
          response: responseFromStored(decision, true, approval),
          status: 'decided',
        } as const;
      }

      try {
        await enforceTelemetryDataControls(
          transaction,
          identity.organizationId,
          identity.environmentId,
          request.approvalContext === undefined ? {} : { approvalContext: request.approvalContext },
        );
      } catch (error) {
        if (error instanceof TelemetryDataControlRejected) {
          await finalizeIdentity();
          return { status: 'invalid_request' } as const;
        }
        throw error;
      }

      const lockedRate = await lockAuthorizationRateLimit(transaction, identity, authenticatedAt);
      const requestId = randomUUID();
      const inserted = await transaction
        .insert(authorizationRequests)
        .values({
          action: request.action,
          agentId: identity.agentId,
          attributesHash,
          credentialId: identity.credentialId,
          environmentId: identity.environmentId,
          id: requestId,
          idempotencyKeyHash,
          organizationId: identity.organizationId,
          receivedAt: authenticatedAt,
          requestHash,
          resourceType: request.resourceType ?? null,
          schemaVersion: 1,
          tool: request.tool,
        })
        .onConflictDoNothing()
        .returning({ id: authorizationRequests.id });

      if (inserted.length === 0) {
        const [existing] = await transaction
          .select({ id: authorizationRequests.id, requestHash: authorizationRequests.requestHash })
          .from(authorizationRequests)
          .where(
            and(
              eq(authorizationRequests.organizationId, identity.organizationId),
              eq(authorizationRequests.agentId, identity.agentId),
              eq(authorizationRequests.idempotencyKeyHash, idempotencyKeyHash),
            ),
          )
          .limit(1);
        if (existing === undefined) throw new Error('Idempotency reservation is unavailable');
        const decision = await loadStoredDecision(
          transaction,
          identity.organizationId,
          identity.agentId,
          existing.id,
        );
        const approval =
          decision.effect === 'approval_required'
            ? await loadApprovalSummaryForDecision(
                transaction,
                identity.organizationId,
                identity.agentId,
                decision.decisionId,
              )
            : undefined;
        await finalizeIdentity(lockedRate);
        if (!sameHash(existing.requestHash, requestHash)) return { status: 'conflict' } as const;
        return {
          response: responseFromStored(decision, true, approval),
          status: 'decided',
        } as const;
      }
      await testHooks.afterRequestReserved?.();

      const rows = await loadActivePolicies(
        transaction,
        identity.organizationId,
        identity.environmentId,
      );
      const startedAt = process.hrtime.bigint();
      const evaluated = evaluateSnapshot(rows, request, identity);
      const duration = Number((process.hrtime.bigint() - startedAt) / 1_000n);
      const evaluationDurationMicroseconds = Math.max(0, Math.min(2_147_483_647, duration));
      const snapshotHash = authorizationPolicySnapshotHash(evaluated.snapshot);
      const decisionId = randomUUID();
      const decidedAt = await finalizeIdentity(lockedRate);
      await transaction
        .update(authorizationRequests)
        .set({ receivedAt: decidedAt })
        .where(
          and(
            eq(authorizationRequests.organizationId, identity.organizationId),
            eq(authorizationRequests.id, requestId),
          ),
        );
      await transaction.insert(authorizationDecisions).values({
        agentId: identity.agentId,
        allowStartValidUntil:
          evaluated.evaluation.effect === 'allow'
            ? new Date(decidedAt.getTime() + allowStartTtlSeconds * 1_000)
            : null,
        decidedAt,
        defaulted: evaluated.evaluation.defaulted,
        effect: evaluated.evaluation.effect,
        engineVersion: evaluated.evaluation.engineVersion,
        environmentId: identity.environmentId,
        evaluatedPolicyCount: evaluated.snapshot.length,
        evaluationDurationMicroseconds,
        id: decisionId,
        matchedRuleCount: evaluated.matchedRules.length,
        matchedRules: evaluated.matchedRules,
        organizationId: identity.organizationId,
        policySnapshot: evaluated.snapshot,
        policySnapshotHash: snapshotHash,
        reasonCode: evaluated.evaluation.reasonCode,
        requestId,
        systemFailure: evaluated.systemFailure,
      });
      let approval: AuthorizationDecisionResponse['approval'];
      if (evaluated.evaluation.effect === 'approval_required') {
        await testHooks.beforeApprovalInsert?.();
        approval = await createApprovalRequestForDecision(transaction, {
          agentId: identity.agentId,
          approvalContext: request.approvalContext,
          authorizationDecisionId: decisionId,
          authorizationRequestId: requestId,
          createdAt: decidedAt,
          environmentId: identity.environmentId,
          organizationId: identity.organizationId,
          pendingTtlSeconds: approvalConfig.pendingTtlSeconds,
        });
      }
      await testHooks.beforeCommit?.();
      return {
        response: responseFromStored(
          {
            decidedAt,
            decisionId,
            defaulted: evaluated.evaluation.defaulted,
            effect: evaluated.evaluation.effect,
            engineVersion: evaluated.evaluation.engineVersion,
            matchedRules: evaluated.matchedRules,
            policySnapshotHash: snapshotHash,
            reasonCode: evaluated.evaluation.reasonCode,
            requestId,
            systemFailure: evaluated.systemFailure,
          },
          false,
          approval,
        ),
        status: 'decided',
      } as const;
    });
  } catch (error) {
    if (error instanceof AuthorizationAuthenticationRollback) {
      return { status: 'unauthenticated' };
    }
    if (error instanceof AuthorizationRateLimitRollback) {
      return { retryAfterSeconds: error.retryAfterSeconds, status: 'rate_limited' };
    }
    throw error;
  }
}

export function authorizeAgentAction(
  database: DatabaseRuntime,
  rawToken: string,
  idempotencyKey: string,
  body: Uint8Array,
  rateLimit: AuthorizationRateLimitConfig,
  approvalConfig: ApprovalCreationConfig = { pendingTtlSeconds: 3_600 },
): Promise<AuthorizationOperationResult> {
  return authorizeAgentActionInternal(
    database,
    rawToken,
    idempotencyKey,
    body,
    rateLimit,
    approvalConfig,
  );
}

/** @internal Explicit test-only fault boundary; not exported from the package entry point. */
export function authorizeAgentActionForTest(
  database: DatabaseRuntime,
  rawToken: string,
  idempotencyKey: string,
  body: Uint8Array,
  rateLimit: AuthorizationRateLimitConfig,
  testHooks: AuthorizationTestHooks,
  approvalConfig: ApprovalCreationConfig = { pendingTtlSeconds: 3_600 },
): Promise<AuthorizationOperationResult> {
  return authorizeAgentActionInternal(
    database,
    rawToken,
    idempotencyKey,
    body,
    rateLimit,
    approvalConfig,
    testHooks,
  );
}
