import { and, desc, eq } from 'drizzle-orm';

import type {
  AuthorizationDecisionEffect,
  AuthorizationMatchedRule,
  AuthorizationPolicySnapshotItem,
} from '@bastion/shared';
import {
  authorizationMatchedRulesSchema,
  authorizationPolicySnapshotSchema,
  DomainError,
  opaqueIdSchema,
} from '@bastion/shared';

import { authorizationPolicySnapshotHash } from './authorization.js';
import type { SessionContext } from './domain.js';
import type { DatabaseRuntime } from './index.js';
import {
  agents,
  authorizationDecisions,
  authorizationRequests,
  environments,
  executions,
} from './schema.js';
import { authorizeTenantRead } from './tenant-access.js';

export const AUTHORIZATION_DECISION_PAGE_SIZE = 25;

export type AuthorizationDecisionListItem = Readonly<{
  action: string;
  agentDisplayName: string;
  decidedAt: Date;
  decisionId: string;
  defaulted: boolean;
  effect: AuthorizationDecisionEffect;
  environmentName: string;
  reasonCode: string;
  requestId: string;
  resourceType: string | null;
  systemFailure: boolean;
  tool: string;
}>;

export type AuthorizationDecisionPage = Readonly<{
  hasNextPage: boolean;
  items: readonly AuthorizationDecisionListItem[];
  page: number;
}>;

export type AuthorizationDecisionDetail = AuthorizationDecisionListItem &
  Readonly<{
    engineVersion: string;
    executionId: string | null;
    matchedRules: readonly AuthorizationMatchedRule[];
    policySnapshot: readonly AuthorizationPolicySnapshotItem[];
  }>;

export function validateAuthorizationEvidence(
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
  if (row.policySnapshotHash.byteLength !== 32) return null;
  const matchedRules = authorizationMatchedRulesSchema.safeParse(row.matchedRules);
  const policySnapshot = authorizationPolicySnapshotSchema.safeParse(row.policySnapshot);
  if (!matchedRules.success || !policySnapshot.success) return null;
  if (
    row.evaluatedPolicyCount !== policySnapshot.data.length ||
    row.matchedRuleCount !== matchedRules.data.length ||
    !authorizationPolicySnapshotHash(policySnapshot.data).equals(row.policySnapshotHash)
  ) {
    return null;
  }
  const snapshotReferences = new Set(
    policySnapshot.data.map(
      (item) =>
        `${item.policyId}:${item.policyKey}:${item.policyVersionId}:${String(item.policyVersion)}`,
    ),
  );
  if (
    matchedRules.data.some(
      (rule) =>
        !snapshotReferences.has(
          `${rule.policyId}:${rule.policyKey}:${rule.policyVersionId}:${String(rule.policyVersion)}`,
        ),
    )
  ) {
    return null;
  }
  return {
    matchedRules: matchedRules.data.map((rule) => ({ ...rule })),
    policySnapshot: policySnapshot.data.map((item) => ({ ...item })),
  };
}

export async function listAuthorizationDecisions(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  page: number,
): Promise<AuthorizationDecisionPage> {
  return database.db.transaction(async (transaction) => {
    await authorizeTenantRead(transaction, context, organizationId, 'authorization_decisions:view');
    const rows = await transaction
      .select({
        action: authorizationRequests.action,
        agentDisplayName: agents.displayName,
        decidedAt: authorizationDecisions.decidedAt,
        decisionId: authorizationDecisions.id,
        defaulted: authorizationDecisions.defaulted,
        effect: authorizationDecisions.effect,
        environmentName: environments.name,
        executionId: executions.id,
        reasonCode: authorizationDecisions.reasonCode,
        requestId: authorizationRequests.id,
        resourceType: authorizationRequests.resourceType,
        systemFailure: authorizationDecisions.systemFailure,
        tool: authorizationRequests.tool,
      })
      .from(authorizationDecisions)
      .innerJoin(
        authorizationRequests,
        and(
          eq(authorizationRequests.organizationId, organizationId),
          eq(authorizationRequests.id, authorizationDecisions.requestId),
        ),
      )
      .innerJoin(
        agents,
        and(
          eq(agents.organizationId, organizationId),
          eq(agents.id, authorizationDecisions.agentId),
        ),
      )
      .innerJoin(
        environments,
        and(
          eq(environments.organizationId, organizationId),
          eq(environments.id, authorizationDecisions.environmentId),
        ),
      )
      .leftJoin(
        executions,
        and(
          eq(executions.organizationId, organizationId),
          eq(executions.authorizationDecisionId, authorizationDecisions.id),
        ),
      )
      .where(eq(authorizationDecisions.organizationId, organizationId))
      .orderBy(desc(authorizationDecisions.decidedAt), desc(authorizationDecisions.id))
      .limit(AUTHORIZATION_DECISION_PAGE_SIZE + 1)
      .offset((page - 1) * AUTHORIZATION_DECISION_PAGE_SIZE);
    return {
      hasNextPage: rows.length > AUTHORIZATION_DECISION_PAGE_SIZE,
      items: rows.slice(0, AUTHORIZATION_DECISION_PAGE_SIZE),
      page,
    };
  });
}

export async function getAuthorizationDecision(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  decisionId: string,
): Promise<AuthorizationDecisionDetail> {
  const parsedDecisionId = opaqueIdSchema.safeParse(decisionId);
  if (!parsedDecisionId.success) throw new DomainError('not_found');
  decisionId = parsedDecisionId.data;
  return database.db.transaction(async (transaction) => {
    await authorizeTenantRead(transaction, context, organizationId, 'authorization_decisions:view');
    const [row] = await transaction
      .select({
        action: authorizationRequests.action,
        agentDisplayName: agents.displayName,
        decidedAt: authorizationDecisions.decidedAt,
        decisionId: authorizationDecisions.id,
        defaulted: authorizationDecisions.defaulted,
        effect: authorizationDecisions.effect,
        engineVersion: authorizationDecisions.engineVersion,
        environmentName: environments.name,
        executionId: executions.id,
        evaluatedPolicyCount: authorizationDecisions.evaluatedPolicyCount,
        matchedRuleCount: authorizationDecisions.matchedRuleCount,
        matchedRules: authorizationDecisions.matchedRules,
        policySnapshot: authorizationDecisions.policySnapshot,
        policySnapshotHash: authorizationDecisions.policySnapshotHash,
        reasonCode: authorizationDecisions.reasonCode,
        requestId: authorizationRequests.id,
        resourceType: authorizationRequests.resourceType,
        systemFailure: authorizationDecisions.systemFailure,
        tool: authorizationRequests.tool,
      })
      .from(authorizationDecisions)
      .innerJoin(
        authorizationRequests,
        and(
          eq(authorizationRequests.organizationId, organizationId),
          eq(authorizationRequests.id, authorizationDecisions.requestId),
        ),
      )
      .innerJoin(
        agents,
        and(
          eq(agents.organizationId, organizationId),
          eq(agents.id, authorizationDecisions.agentId),
        ),
      )
      .innerJoin(
        environments,
        and(
          eq(environments.organizationId, organizationId),
          eq(environments.id, authorizationDecisions.environmentId),
        ),
      )
      .leftJoin(
        executions,
        and(
          eq(executions.organizationId, organizationId),
          eq(executions.authorizationDecisionId, authorizationDecisions.id),
        ),
      )
      .where(
        and(
          eq(authorizationDecisions.organizationId, organizationId),
          eq(authorizationDecisions.id, decisionId),
        ),
      )
      .limit(1);
    if (row === undefined) throw new DomainError('not_found');
    const evidence = validateAuthorizationEvidence(row);
    if (evidence === null) throw new DomainError('not_found');
    return {
      action: row.action,
      agentDisplayName: row.agentDisplayName,
      decidedAt: row.decidedAt,
      decisionId: row.decisionId,
      defaulted: row.defaulted,
      effect: row.effect,
      engineVersion: row.engineVersion,
      executionId: row.executionId,
      environmentName: row.environmentName,
      matchedRules: evidence.matchedRules,
      policySnapshot: evidence.policySnapshot,
      reasonCode: row.reasonCode,
      requestId: row.requestId,
      resourceType: row.resourceType,
      systemFailure: row.systemFailure,
      tool: row.tool,
    };
  });
}
