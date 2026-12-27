import { createHash, randomUUID } from 'node:crypto';

import { and, desc, eq, sql } from 'drizzle-orm';

import { hasPermission } from '@bastion/auth';

import {
  approvalContextSchema,
  approvalResolutionNoteSchema,
  authorizationMatchedRulesSchema,
  authorizationPolicySnapshotSchema,
  DomainError,
  opaqueIdSchema,
  type ApprovalContext,
  type ApprovalEffectiveStatus,
  type ApprovalResolutionOutcome,
  type ApprovalStatusResponse,
  type AuthorizationMatchedRule,
  type AuthorizationPolicySnapshotItem,
  type AuthorizationResponseApproval,
  type Role,
} from '@bastion/shared';

import {
  loadAgentCredentialCandidate,
  lockAgentCredentialForAuthorization,
  readAgentCredentialDatabaseTime,
  revalidateLockedAgentCredential,
  touchLockedAgentCredential,
  type AgentIdentityContext,
} from './agent-authentication.js';
import { hasDatabaseErrorCode, type SessionContext } from './domain.js';
import type { DatabaseRuntime } from './index.js';
import {
  agentApprovalStatusRateLimits,
  agents,
  approvalRequests,
  approvalResolutions,
  authorizationDecisions,
  authorizationRequests,
  environments,
  executions,
  users,
} from './schema.js';
import {
  authorizeTenantMutation,
  authorizeTenantRead,
  type TenantTransaction,
} from './tenant-access.js';

export const APPROVAL_PAGE_SIZE = 25;

export class LegacyApprovalUnavailableError extends Error {
  constructor() {
    super('Legacy approval workflow is unavailable');
    this.name = 'LegacyApprovalUnavailableError';
  }
}

export type ApprovalStatusRateLimitConfig = Readonly<{
  maximumRequests: number;
  windowSeconds: number;
}>;

type LockedApprovalStatusRateLimit = Readonly<{
  created: boolean;
  requestCount: number;
  windowStartedAt: Date;
}>;

class ApprovalStatusAuthenticationRollback extends Error {}

type ApprovalLifecycleRow = Readonly<{
  approvalRequestId: string;
  approvedValidUntil: Date | null;
  authorizationDecisionId: string;
  authorizationRequestId: string;
  createdAt: Date;
  outcome: ApprovalResolutionOutcome | null;
  pendingExpiresAt: Date;
  resolvedAt: Date | null;
}>;

export type ApprovalListItem = Readonly<{
  action: string;
  agentDisplayName: string;
  approvalRequestId: string;
  createdAt: Date;
  environmentName: string;
  pendingExpiresAt: Date;
  reasonCode: string;
  resourceType: string | null;
  status: ApprovalEffectiveStatus;
  tool: string;
}>;

export type ApprovalPage = Readonly<{
  hasNextPage: boolean;
  items: readonly ApprovalListItem[];
  page: number;
  status: ApprovalEffectiveStatus | undefined;
}>;

export type ApprovalDetail = ApprovalListItem &
  Readonly<{
    approvedValidUntil: Date | null;
    authorizationDecisionId: string;
    authorizationRequestId: string;
    context: readonly Readonly<{ key: string; value: boolean | number | string | null }>[];
    executionId: string | null;
    matchedRules: readonly AuthorizationMatchedRule[];
    policySnapshot: readonly AuthorizationPolicySnapshotItem[];
    resolvedAt: Date | null;
    resolvedByDisplayName: string | null;
    resolvedByRole: Role | null;
    reviewerNote: string | null;
    sensitiveTelemetryRedacted: boolean;
  }>;

export type ApprovalStatusOperationResult =
  | Readonly<{ status: 'invalid_request' }>
  | Readonly<{ status: 'not_found' }>
  | Readonly<{ retryAfterSeconds: number; status: 'rate_limited' }>
  | Readonly<{ response: ApprovalStatusResponse; status: 'found' }>
  | Readonly<{ status: 'unauthenticated' }>;

export function databaseTimestamp(value: unknown): Date {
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

function deriveEffectiveStatus(row: ApprovalLifecycleRow, now: Date): ApprovalEffectiveStatus {
  if (row.outcome === 'rejected') return 'rejected';
  if (row.outcome === 'approved') {
    return row.approvedValidUntil !== null && row.approvedValidUntil > now ? 'approved' : 'expired';
  }
  return row.pendingExpiresAt > now ? 'pending' : 'expired';
}

function statusExpiry(row: ApprovalLifecycleRow, status: ApprovalEffectiveStatus): Date | null {
  if (status === 'approved' || (status === 'expired' && row.outcome === 'approved')) {
    return row.approvedValidUntil;
  }
  if (status === 'pending' || (status === 'expired' && row.outcome === null)) {
    return row.pendingExpiresAt;
  }
  return null;
}

function lifecycleResponse(row: ApprovalLifecycleRow, now: Date): ApprovalStatusResponse {
  const status = deriveEffectiveStatus(row, now);
  return Object.freeze({
    approvalRequestId: row.approvalRequestId,
    authorizationDecisionId: row.authorizationDecisionId,
    authorizationRequestId: row.authorizationRequestId,
    createdAt: row.createdAt.toISOString(),
    pendingExpiresAt: row.pendingExpiresAt.toISOString(),
    ...(status === 'rejected' ? { reasonCode: 'REJECTED_BY_HUMAN' as const } : {}),
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    schemaVersion: 1,
    status,
    validUntil: row.approvedValidUntil?.toISOString() ?? null,
  });
}

function summaryResponse(row: ApprovalLifecycleRow, now: Date): AuthorizationResponseApproval {
  const status = deriveEffectiveStatus(row, now);
  return Object.freeze({
    approvalRequestId: row.approvalRequestId,
    expiresAt: statusExpiry(row, status)?.toISOString() ?? null,
    status,
    statusPath: `/v1/approval-requests/${row.approvalRequestId}`,
  });
}

function assertPendingTtl(seconds: number): void {
  if (!Number.isInteger(seconds) || seconds < 300 || seconds > 604_800) {
    throw new Error('Approval pending TTL is invalid');
  }
}

function assertValidityTtl(seconds: number): void {
  if (!Number.isInteger(seconds) || seconds < 60 || seconds > 86_400) {
    throw new DomainError('invalid_input');
  }
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(Reflect.get(value, key))}`)
      .join(',')}}`;
  }
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new Error('Stored approval evidence is invalid');
  return encoded;
}

function validateApprovalEvidence(
  row: Readonly<{
    evaluatedPolicyCount: number;
    matchedRuleCount: number;
    matchedRules: unknown;
    policySnapshot: unknown;
    policySnapshotHash: Buffer;
  }>,
): Readonly<{
  matchedRules: readonly AuthorizationMatchedRule[];
  policySnapshot: readonly AuthorizationPolicySnapshotItem[];
}> | null {
  const matchedRules = authorizationMatchedRulesSchema.safeParse(row.matchedRules);
  const policySnapshot = authorizationPolicySnapshotSchema.safeParse(row.policySnapshot);
  if (
    !matchedRules.success ||
    !policySnapshot.success ||
    row.policySnapshotHash.byteLength !== 32
  ) {
    return null;
  }
  const hash = createHash('sha256').update(canonicalJson(policySnapshot.data), 'utf8').digest();
  if (
    row.evaluatedPolicyCount !== policySnapshot.data.length ||
    row.matchedRuleCount !== matchedRules.data.length ||
    !hash.equals(row.policySnapshotHash)
  ) {
    return null;
  }
  const references = new Set(
    policySnapshot.data.map(
      (item) =>
        `${item.policyId}:${item.policyKey}:${item.policyVersionId}:${String(item.policyVersion)}`,
    ),
  );
  if (
    matchedRules.data.some(
      (rule) =>
        !references.has(
          `${rule.policyId}:${rule.policyKey}:${rule.policyVersionId}:${String(rule.policyVersion)}`,
        ),
    )
  ) {
    return null;
  }
  return { matchedRules: matchedRules.data, policySnapshot: policySnapshot.data };
}

export async function createApprovalRequestForDecision(
  transaction: TenantTransaction,
  input: Readonly<{
    agentId: string;
    approvalContext: ApprovalContext | undefined;
    authorizationDecisionId: string;
    authorizationRequestId: string;
    createdAt: Date;
    environmentId: string;
    organizationId: string;
    pendingTtlSeconds: number;
  }>,
): Promise<AuthorizationResponseApproval> {
  assertPendingTtl(input.pendingTtlSeconds);
  const approvalRequestId = randomUUID();
  const pendingExpiresAt = new Date(input.createdAt.getTime() + input.pendingTtlSeconds * 1_000);
  await transaction.insert(approvalRequests).values({
    agentId: input.agentId,
    approvalContext: input.approvalContext ?? null,
    authorizationDecisionId: input.authorizationDecisionId,
    authorizationRequestId: input.authorizationRequestId,
    createdAt: input.createdAt,
    decisionEffect: 'approval_required',
    environmentId: input.environmentId,
    id: approvalRequestId,
    organizationId: input.organizationId,
    pendingExpiresAt,
    schemaVersion: 1,
  });
  return summaryResponse(
    {
      approvalRequestId,
      approvedValidUntil: null,
      authorizationDecisionId: input.authorizationDecisionId,
      authorizationRequestId: input.authorizationRequestId,
      createdAt: input.createdAt,
      outcome: null,
      pendingExpiresAt,
      resolvedAt: null,
    },
    input.createdAt,
  );
}

async function loadLifecycleByDecision(
  transaction: TenantTransaction,
  organizationId: string,
  agentId: string,
  authorizationDecisionId: string,
): Promise<ApprovalLifecycleRow | null> {
  const [row] = await transaction
    .select({
      approvalRequestId: approvalRequests.id,
      approvedValidUntil: approvalResolutions.approvedValidUntil,
      authorizationDecisionId: approvalRequests.authorizationDecisionId,
      authorizationRequestId: approvalRequests.authorizationRequestId,
      createdAt: approvalRequests.createdAt,
      outcome: approvalResolutions.outcome,
      pendingExpiresAt: approvalRequests.pendingExpiresAt,
      resolvedAt: approvalResolutions.resolvedAt,
    })
    .from(approvalRequests)
    .leftJoin(
      approvalResolutions,
      and(
        eq(approvalResolutions.organizationId, organizationId),
        eq(approvalResolutions.approvalRequestId, approvalRequests.id),
      ),
    )
    .where(
      and(
        eq(approvalRequests.organizationId, organizationId),
        eq(approvalRequests.agentId, agentId),
        eq(approvalRequests.authorizationDecisionId, authorizationDecisionId),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function loadApprovalSummaryForDecision(
  transaction: TenantTransaction,
  organizationId: string,
  agentId: string,
  authorizationDecisionId: string,
): Promise<AuthorizationResponseApproval> {
  const row = await loadLifecycleByDecision(
    transaction,
    organizationId,
    agentId,
    authorizationDecisionId,
  );
  if (row === null) throw new LegacyApprovalUnavailableError();
  return summaryResponse(row, await readDatabaseTime(transaction));
}

function effectiveStatusSql(now: Date) {
  return sql<ApprovalEffectiveStatus>`case
    when ${approvalResolutions.outcome} = 'rejected' then 'rejected'
    when ${approvalResolutions.outcome} = 'approved' and ${approvalResolutions.approvedValidUntil} > ${now} then 'approved'
    when ${approvalResolutions.outcome} = 'approved' then 'expired'
    when ${approvalRequests.pendingExpiresAt} > ${now} then 'pending'
    else 'expired'
  end`;
}

export async function listApprovalRequests(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  page: number,
  status?: ApprovalEffectiveStatus,
): Promise<ApprovalPage> {
  return database.db.transaction(async (transaction) => {
    await authorizeTenantRead(transaction, context, organizationId, 'approvals:view');
    const now = await readDatabaseTime(transaction);
    const effectiveStatus = effectiveStatusSql(now);
    const rows = await transaction
      .select({
        action: authorizationRequests.action,
        agentDisplayName: agents.displayName,
        approvalRequestId: approvalRequests.id,
        createdAt: approvalRequests.createdAt,
        environmentName: environments.name,
        executionId: executions.id,
        pendingExpiresAt: approvalRequests.pendingExpiresAt,
        reasonCode: authorizationDecisions.reasonCode,
        resourceType: authorizationRequests.resourceType,
        status: effectiveStatus,
        tool: authorizationRequests.tool,
      })
      .from(approvalRequests)
      .innerJoin(
        authorizationDecisions,
        and(
          eq(authorizationDecisions.organizationId, organizationId),
          eq(authorizationDecisions.id, approvalRequests.authorizationDecisionId),
        ),
      )
      .innerJoin(
        authorizationRequests,
        and(
          eq(authorizationRequests.organizationId, organizationId),
          eq(authorizationRequests.id, approvalRequests.authorizationRequestId),
        ),
      )
      .innerJoin(
        agents,
        and(eq(agents.organizationId, organizationId), eq(agents.id, approvalRequests.agentId)),
      )
      .innerJoin(
        environments,
        and(
          eq(environments.organizationId, organizationId),
          eq(environments.id, approvalRequests.environmentId),
        ),
      )
      .leftJoin(
        approvalResolutions,
        and(
          eq(approvalResolutions.organizationId, organizationId),
          eq(approvalResolutions.approvalRequestId, approvalRequests.id),
        ),
      )
      .leftJoin(
        executions,
        and(
          eq(executions.organizationId, organizationId),
          eq(executions.approvalRequestId, approvalRequests.id),
        ),
      )
      .where(
        and(
          eq(approvalRequests.organizationId, organizationId),
          status === undefined ? undefined : sql`${effectiveStatus} = ${status}`,
        ),
      )
      .orderBy(desc(approvalRequests.createdAt), desc(approvalRequests.id))
      .limit(APPROVAL_PAGE_SIZE + 1)
      .offset((page - 1) * APPROVAL_PAGE_SIZE);
    return {
      hasNextPage: rows.length > APPROVAL_PAGE_SIZE,
      items: rows.slice(0, APPROVAL_PAGE_SIZE),
      page,
      status,
    };
  });
}

export async function getApprovalRequest(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  approvalRequestId: string,
): Promise<ApprovalDetail> {
  const parsedId = opaqueIdSchema.safeParse(approvalRequestId);
  if (!parsedId.success) throw new DomainError('not_found');
  return database.db.transaction(async (transaction) => {
    const { actorRole } = await authorizeTenantRead(
      transaction,
      context,
      organizationId,
      'approvals:view',
    );
    const mayViewSensitive = hasPermission(actorRole, 'sensitive_telemetry:view');
    const now = await readDatabaseTime(transaction);
    const [row] = await transaction
      .select({
        action: authorizationRequests.action,
        agentDisplayName: agents.displayName,
        ...(mayViewSensitive ? { approvalContext: approvalRequests.approvalContext } : {}),
        approvalRequestId: approvalRequests.id,
        approvedValidUntil: approvalResolutions.approvedValidUntil,
        authorizationDecisionId: approvalRequests.authorizationDecisionId,
        authorizationRequestId: approvalRequests.authorizationRequestId,
        createdAt: approvalRequests.createdAt,
        environmentName: environments.name,
        executionId: executions.id,
        evaluatedPolicyCount: authorizationDecisions.evaluatedPolicyCount,
        matchedRuleCount: authorizationDecisions.matchedRuleCount,
        matchedRules: authorizationDecisions.matchedRules,
        outcome: approvalResolutions.outcome,
        pendingExpiresAt: approvalRequests.pendingExpiresAt,
        policySnapshot: authorizationDecisions.policySnapshot,
        policySnapshotHash: authorizationDecisions.policySnapshotHash,
        reasonCode: authorizationDecisions.reasonCode,
        resolvedAt: approvalResolutions.resolvedAt,
        resolvedByRole: approvalResolutions.resolvedByRole,
        resolvedByUserId: approvalResolutions.resolvedByUserId,
        reviewerNote: approvalResolutions.reviewerNote,
        resourceType: authorizationRequests.resourceType,
        tool: authorizationRequests.tool,
      })
      .from(approvalRequests)
      .innerJoin(
        authorizationDecisions,
        and(
          eq(authorizationDecisions.organizationId, organizationId),
          eq(authorizationDecisions.id, approvalRequests.authorizationDecisionId),
        ),
      )
      .innerJoin(
        authorizationRequests,
        and(
          eq(authorizationRequests.organizationId, organizationId),
          eq(authorizationRequests.id, approvalRequests.authorizationRequestId),
        ),
      )
      .innerJoin(
        agents,
        and(eq(agents.organizationId, organizationId), eq(agents.id, approvalRequests.agentId)),
      )
      .innerJoin(
        environments,
        and(
          eq(environments.organizationId, organizationId),
          eq(environments.id, approvalRequests.environmentId),
        ),
      )
      .leftJoin(
        approvalResolutions,
        and(
          eq(approvalResolutions.organizationId, organizationId),
          eq(approvalResolutions.approvalRequestId, approvalRequests.id),
        ),
      )
      .leftJoin(
        executions,
        and(
          eq(executions.organizationId, organizationId),
          eq(executions.approvalRequestId, approvalRequests.id),
        ),
      )
      .where(
        and(
          eq(approvalRequests.organizationId, organizationId),
          eq(approvalRequests.id, parsedId.data),
        ),
      )
      .limit(1);
    if (row === undefined) throw new DomainError('not_found');
    const storedContext = 'approvalContext' in row ? row.approvalContext : null;
    const contextResult =
      storedContext === null
        ? { success: true as const, data: {} satisfies ApprovalContext }
        : approvalContextSchema.safeParse(storedContext);
    const evidence = validateApprovalEvidence(row);
    if (!contextResult.success || evidence === null) throw new DomainError('not_found');
    const lifecycle: ApprovalLifecycleRow = {
      approvalRequestId: row.approvalRequestId,
      approvedValidUntil: row.approvedValidUntil,
      authorizationDecisionId: row.authorizationDecisionId,
      authorizationRequestId: row.authorizationRequestId,
      createdAt: row.createdAt,
      outcome: row.outcome,
      pendingExpiresAt: row.pendingExpiresAt,
      resolvedAt: row.resolvedAt,
    };
    let resolvedByDisplayName: string | null = null;
    if (row.resolvedByUserId !== null) {
      const [resolver] = await transaction
        .select({ displayName: users.displayName })
        .from(users)
        .where(eq(users.id, row.resolvedByUserId))
        .limit(1);
      if (resolver === undefined) throw new DomainError('not_found');
      resolvedByDisplayName = resolver.displayName;
    }
    return {
      action: row.action,
      agentDisplayName: row.agentDisplayName,
      approvalRequestId: row.approvalRequestId,
      approvedValidUntil: row.approvedValidUntil,
      authorizationDecisionId: row.authorizationDecisionId,
      authorizationRequestId: row.authorizationRequestId,
      context: Object.keys(contextResult.data)
        .sort()
        .map((key) => ({ key, value: contextResult.data[key] ?? null })),
      createdAt: row.createdAt,
      environmentName: row.environmentName,
      executionId: row.executionId,
      matchedRules: evidence.matchedRules,
      pendingExpiresAt: row.pendingExpiresAt,
      policySnapshot: evidence.policySnapshot,
      reasonCode: row.reasonCode,
      resolvedAt: row.resolvedAt,
      resolvedByDisplayName,
      resolvedByRole: row.resolvedByRole,
      reviewerNote: row.reviewerNote,
      resourceType: row.resourceType,
      status: deriveEffectiveStatus(lifecycle, now),
      sensitiveTelemetryRedacted: !mayViewSensitive,
      tool: row.tool,
    };
  });
}

export async function resolveApprovalRequest(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  approvalRequestId: string,
  outcome: ApprovalResolutionOutcome,
  reviewerNote: string | null,
  approvedValidityTtlSeconds: number,
): Promise<void> {
  const parsedId = opaqueIdSchema.safeParse(approvalRequestId);
  const parsedNote = approvalResolutionNoteSchema.safeParse(reviewerNote);
  if (!parsedId.success || !parsedNote.success) throw new DomainError('invalid_input');
  assertValidityTtl(approvedValidityTtlSeconds);
  try {
    await database.db.transaction(async (transaction) => {
      const { actorRole } = await authorizeTenantMutation(
        transaction,
        context,
        organizationId,
        'approvals:decide',
        new Date(),
      );
      const [candidate] = await transaction
        .select({
          agentId: approvalRequests.agentId,
          environmentId: approvalRequests.environmentId,
        })
        .from(approvalRequests)
        .where(
          and(
            eq(approvalRequests.organizationId, organizationId),
            eq(approvalRequests.id, parsedId.data),
          ),
        )
        .limit(1);
      if (candidate === undefined) throw new DomainError('not_found');
      const environment = await transaction.execute<{ id: string; status: string }>(
        sql`select ${environments.id} as "id", ${environments.status} as "status" from ${environments} where ${environments.organizationId} = ${organizationId} and ${environments.id} = ${candidate.environmentId} for update`,
      );
      const agent = await transaction.execute<{ id: string; status: string }>(
        sql`select ${agents.id} as "id", ${agents.status} as "status" from ${agents} where ${agents.organizationId} = ${organizationId} and ${agents.environmentId} = ${candidate.environmentId} and ${agents.id} = ${candidate.agentId} for update`,
      );
      const locked = await transaction.execute<{
        agentId: string;
        authorizationDecisionId: string;
        authorizationRequestId: string;
        createdAt: unknown;
        environmentId: string;
        id: string;
        pendingExpiresAt: unknown;
      }>(
        sql`select ${approvalRequests.id} as "id", ${approvalRequests.agentId} as "agentId", ${approvalRequests.environmentId} as "environmentId", ${approvalRequests.authorizationRequestId} as "authorizationRequestId", ${approvalRequests.authorizationDecisionId} as "authorizationDecisionId", ${approvalRequests.createdAt} as "createdAt", ${approvalRequests.pendingExpiresAt} as "pendingExpiresAt" from ${approvalRequests} where ${approvalRequests.organizationId} = ${organizationId} and ${approvalRequests.id} = ${parsedId.data} for update`,
      );
      const request = locked.rows[0];
      if (
        request === undefined ||
        request.agentId !== candidate.agentId ||
        request.environmentId !== candidate.environmentId
      ) {
        throw new DomainError('not_found');
      }
      const existing = await transaction.execute<{ id: string }>(
        sql`select ${approvalResolutions.id} as "id" from ${approvalResolutions} where ${approvalResolutions.organizationId} = ${organizationId} and ${approvalResolutions.approvalRequestId} = ${parsedId.data} for update`,
      );
      const now = await readDatabaseTime(transaction);
      const pendingExpiresAt = databaseTimestamp(request.pendingExpiresAt);
      if (existing.rows.length !== 0 || pendingExpiresAt <= now) {
        throw new DomainError('conflict');
      }
      if (
        outcome === 'approved' &&
        (environment.rows[0]?.status !== 'active' || agent.rows[0]?.status !== 'active')
      ) {
        throw new DomainError('conflict');
      }
      await transaction.insert(approvalResolutions).values({
        approvalRequestId: parsedId.data,
        approvedValidUntil:
          outcome === 'approved'
            ? new Date(now.getTime() + approvedValidityTtlSeconds * 1_000)
            : null,
        id: randomUUID(),
        organizationId,
        outcome,
        resolvedAt: now,
        resolvedByRole: actorRole,
        resolvedByUserId: context.userId,
        reviewerNote: parsedNote.data,
        schemaVersion: 1,
      });
    });
  } catch (error) {
    if (hasDatabaseErrorCode(error, '23505')) throw new DomainError('conflict');
    throw error;
  }
}

async function lockApprovalStatusRateLimit(
  transaction: TenantTransaction,
  identity: AgentIdentityContext,
  initialNow: Date,
): Promise<LockedApprovalStatusRateLimit> {
  const created = await transaction
    .insert(agentApprovalStatusRateLimits)
    .values({
      agentId: identity.agentId,
      credentialId: identity.credentialId,
      organizationId: identity.organizationId,
      requestCount: 1,
      updatedAt: initialNow,
      windowStartedAt: initialNow,
    })
    .onConflictDoNothing()
    .returning({ credentialId: agentApprovalStatusRateLimits.credentialId });
  if (created.length === 1) {
    return { created: true, requestCount: 1, windowStartedAt: initialNow };
  }
  const bucket = await transaction.execute<{ requestCount: number; windowStartedAt: unknown }>(
    sql`select ${agentApprovalStatusRateLimits.requestCount} as "requestCount", ${agentApprovalStatusRateLimits.windowStartedAt} as "windowStartedAt" from ${agentApprovalStatusRateLimits} where ${agentApprovalStatusRateLimits.organizationId} = ${identity.organizationId} and ${agentApprovalStatusRateLimits.agentId} = ${identity.agentId} and ${agentApprovalStatusRateLimits.credentialId} = ${identity.credentialId} for update`,
  );
  const current = bucket.rows[0];
  if (current === undefined) throw new Error('Approval status rate-limit bucket is unavailable');
  return {
    created: false,
    requestCount: current.requestCount,
    windowStartedAt: databaseTimestamp(current.windowStartedAt),
  };
}

async function finalizeApprovalStatusRateLimit(
  transaction: TenantTransaction,
  identity: AgentIdentityContext,
  config: ApprovalStatusRateLimitConfig,
  locked: LockedApprovalStatusRateLimit,
  now: Date,
): Promise<Readonly<{ allowed: true } | { allowed: false; retryAfterSeconds: number }>> {
  const windowEndsAt = locked.windowStartedAt.getTime() + config.windowSeconds * 1_000;
  if (locked.created) {
    await transaction
      .update(agentApprovalStatusRateLimits)
      .set({ requestCount: 1, updatedAt: now, windowStartedAt: now })
      .where(
        and(
          eq(agentApprovalStatusRateLimits.organizationId, identity.organizationId),
          eq(agentApprovalStatusRateLimits.credentialId, identity.credentialId),
        ),
      );
    return { allowed: true };
  }
  if (now.getTime() >= windowEndsAt) {
    await transaction
      .update(agentApprovalStatusRateLimits)
      .set({ requestCount: 1, updatedAt: now, windowStartedAt: now })
      .where(
        and(
          eq(agentApprovalStatusRateLimits.organizationId, identity.organizationId),
          eq(agentApprovalStatusRateLimits.credentialId, identity.credentialId),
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
    .update(agentApprovalStatusRateLimits)
    .set({ requestCount: locked.requestCount + 1, updatedAt: now })
    .where(
      and(
        eq(agentApprovalStatusRateLimits.organizationId, identity.organizationId),
        eq(agentApprovalStatusRateLimits.credentialId, identity.credentialId),
      ),
    );
  return { allowed: true };
}

export async function getAgentApprovalStatus(
  database: DatabaseRuntime,
  rawToken: string,
  approvalRequestId: string,
  rateLimit: ApprovalStatusRateLimitConfig,
): Promise<ApprovalStatusOperationResult> {
  const parsedId = opaqueIdSchema.safeParse(approvalRequestId);
  if (
    !parsedId.success ||
    !Number.isInteger(rateLimit.maximumRequests) ||
    rateLimit.maximumRequests < 1 ||
    rateLimit.maximumRequests > 1_000 ||
    !Number.isInteger(rateLimit.windowSeconds) ||
    rateLimit.windowSeconds < 1 ||
    rateLimit.windowSeconds > 3_600
  ) {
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
      const authenticatedAt = await readAgentCredentialDatabaseTime(transaction);
      if (locked.expiresAt !== null && locked.expiresAt <= authenticatedAt) {
        return { status: 'unauthenticated' } as const;
      }
      const identity = locked.context;
      await touchLockedAgentCredential(transaction, identity, authenticatedAt);
      const lockedRate = await lockApprovalStatusRateLimit(transaction, identity, authenticatedAt);
      const lifecycle = await transaction.execute<{
        approvalRequestId: string;
        approvedValidUntil: unknown;
        authorizationDecisionId: string;
        authorizationRequestId: string;
        createdAt: Date;
        outcome: ApprovalResolutionOutcome | null;
        pendingExpiresAt: Date;
        resolvedAt: Date | null;
      }>(
        sql`select ${approvalRequests.id} as "approvalRequestId", ${approvalResolutions.approvedValidUntil} as "approvedValidUntil", ${approvalRequests.authorizationDecisionId} as "authorizationDecisionId", ${approvalRequests.authorizationRequestId} as "authorizationRequestId", ${approvalRequests.createdAt} as "createdAt", ${approvalResolutions.outcome} as "outcome", ${approvalRequests.pendingExpiresAt} as "pendingExpiresAt", ${approvalResolutions.resolvedAt} as "resolvedAt" from ${approvalRequests} left join ${approvalResolutions} on ${approvalResolutions.organizationId} = ${identity.organizationId} and ${approvalResolutions.approvalRequestId} = ${approvalRequests.id} where ${approvalRequests.organizationId} = ${identity.organizationId} and ${approvalRequests.environmentId} = ${identity.environmentId} and ${approvalRequests.agentId} = ${identity.agentId} and ${approvalRequests.id} = ${parsedId.data} for share of ${approvalRequests}`,
      );
      const now = await readAgentCredentialDatabaseTime(transaction);
      if (!(await revalidateLockedAgentCredential(transaction, locked, now))) {
        throw new ApprovalStatusAuthenticationRollback();
      }
      const rate = await finalizeApprovalStatusRateLimit(
        transaction,
        identity,
        rateLimit,
        lockedRate,
        now,
      );
      if (!rate.allowed) {
        return { retryAfterSeconds: rate.retryAfterSeconds, status: 'rate_limited' } as const;
      }
      await touchLockedAgentCredential(transaction, identity, now);
      const row = lifecycle.rows[0];
      if (row === undefined) return { status: 'not_found' } as const;
      return {
        response: lifecycleResponse(
          {
            ...row,
            approvedValidUntil:
              row.approvedValidUntil === null ? null : databaseTimestamp(row.approvedValidUntil),
            createdAt: databaseTimestamp(row.createdAt),
            pendingExpiresAt: databaseTimestamp(row.pendingExpiresAt),
            resolvedAt: row.resolvedAt === null ? null : databaseTimestamp(row.resolvedAt),
          },
          now,
        ),
        status: 'found',
      } as const;
    });
  } catch (error) {
    if (error instanceof ApprovalStatusAuthenticationRollback) {
      return { status: 'unauthenticated' };
    }
    throw error;
  }
}
