import { and, desc, eq } from 'drizzle-orm';

import { hasPermission } from '@bastion/auth';

import {
  DomainError,
  opaqueIdSchema,
  type AuthorizationMatchedRule,
  type ExecutionResultMetadata,
  type ExecutionStatus,
} from '@bastion/shared';

import { validateAuthorizationEvidence } from './authorization-read.js';
import type { SessionContext } from './domain.js';
import { validateStoredExecutionMetadata } from './executions.js';
import type { DatabaseRuntime } from './index.js';
import {
  agents,
  approvalRequests,
  authorizationDecisions,
  authorizationRequests,
  environments,
  executionResults,
  executions,
} from './schema.js';
import { authorizeTenantRead } from './tenant-access.js';

export const EXECUTION_PAGE_SIZE = 25;

export type ExecutionListItem = Readonly<{
  action: string;
  agentDisplayName: string;
  authorizationDecisionId: string;
  executionId: string;
  environmentName: string;
  externalReference: string | null;
  reportedAt: Date | null;
  resultCode: string | null;
  startedAt: Date;
  status: ExecutionStatus;
  sensitiveTelemetryRedacted: boolean;
  tool: string;
}>;

export type ExecutionPage = Readonly<{
  hasNextPage: boolean;
  items: readonly ExecutionListItem[];
  page: number;
}>;

export type ExecutionDetail = ExecutionListItem &
  Readonly<{
    agentId: string;
    approvalRequestId: string | null;
    authorizationRequestId: string;
    matchedRules: readonly AuthorizationMatchedRule[];
    resourceType: string | null;
    resultMetadata: readonly Readonly<{ key: string; value: boolean | number | string | null }>[];
  }>;

function status(outcome: 'failed' | 'succeeded' | null): ExecutionStatus {
  return outcome ?? 'started';
}

export async function listExecutions(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  page: number,
): Promise<ExecutionPage> {
  return database.db.transaction(async (transaction) => {
    const { actorRole } = await authorizeTenantRead(
      transaction,
      context,
      organizationId,
      'executions:view',
    );
    const mayViewSensitive = hasPermission(actorRole, 'sensitive_telemetry:view');
    const rows = await transaction
      .select({
        action: authorizationRequests.action,
        agentDisplayName: agents.displayName,
        authorizationDecisionId: executions.authorizationDecisionId,
        executionId: executions.id,
        environmentName: environments.name,
        ...(mayViewSensitive ? { externalReference: executions.externalReference } : {}),
        outcome: executionResults.outcome,
        reportedAt: executionResults.reportedAt,
        resultCode: executionResults.resultCode,
        startedAt: executions.startedAt,
        tool: authorizationRequests.tool,
      })
      .from(executions)
      .innerJoin(
        authorizationRequests,
        and(
          eq(authorizationRequests.organizationId, organizationId),
          eq(authorizationRequests.id, executions.authorizationRequestId),
        ),
      )
      .innerJoin(
        agents,
        and(eq(agents.organizationId, organizationId), eq(agents.id, executions.agentId)),
      )
      .innerJoin(
        environments,
        and(
          eq(environments.organizationId, organizationId),
          eq(environments.id, executions.environmentId),
        ),
      )
      .leftJoin(
        executionResults,
        and(
          eq(executionResults.organizationId, organizationId),
          eq(executionResults.executionId, executions.id),
        ),
      )
      .where(eq(executions.organizationId, organizationId))
      .orderBy(desc(executions.startedAt), desc(executions.id))
      .limit(EXECUTION_PAGE_SIZE + 1)
      .offset((page - 1) * EXECUTION_PAGE_SIZE);
    return {
      hasNextPage: rows.length > EXECUTION_PAGE_SIZE,
      items: rows.slice(0, EXECUTION_PAGE_SIZE).map((row) => ({
        action: row.action,
        agentDisplayName: row.agentDisplayName,
        authorizationDecisionId: row.authorizationDecisionId,
        executionId: row.executionId,
        environmentName: row.environmentName,
        externalReference: 'externalReference' in row ? row.externalReference : null,
        reportedAt: row.reportedAt,
        resultCode: row.resultCode,
        startedAt: row.startedAt,
        status: status(row.outcome),
        sensitiveTelemetryRedacted: !mayViewSensitive,
        tool: row.tool,
      })),
      page,
    };
  });
}

export async function getExecution(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  executionId: string,
): Promise<ExecutionDetail> {
  const parsedExecutionId = opaqueIdSchema.safeParse(executionId);
  if (!parsedExecutionId.success) throw new DomainError('not_found');
  return database.db.transaction(async (transaction) => {
    const { actorRole } = await authorizeTenantRead(
      transaction,
      context,
      organizationId,
      'executions:view',
    );
    const mayViewSensitive = hasPermission(actorRole, 'sensitive_telemetry:view');
    const [row] = await transaction
      .select({
        action: authorizationRequests.action,
        agentDisplayName: agents.displayName,
        agentId: executions.agentId,
        approvalRequestId: approvalRequests.id,
        authorizationDecisionId: executions.authorizationDecisionId,
        authorizationRequestId: executions.authorizationRequestId,
        environmentName: environments.name,
        evaluatedPolicyCount: authorizationDecisions.evaluatedPolicyCount,
        executionId: executions.id,
        ...(mayViewSensitive ? { externalReference: executions.externalReference } : {}),
        matchedRuleCount: authorizationDecisions.matchedRuleCount,
        matchedRules: authorizationDecisions.matchedRules,
        outcome: executionResults.outcome,
        policySnapshot: authorizationDecisions.policySnapshot,
        policySnapshotHash: authorizationDecisions.policySnapshotHash,
        reportedAt: executionResults.reportedAt,
        resourceType: authorizationRequests.resourceType,
        resultCode: executionResults.resultCode,
        ...(mayViewSensitive ? { resultMetadata: executionResults.resultMetadata } : {}),
        startedAt: executions.startedAt,
        tool: authorizationRequests.tool,
      })
      .from(executions)
      .innerJoin(
        authorizationRequests,
        and(
          eq(authorizationRequests.organizationId, organizationId),
          eq(authorizationRequests.id, executions.authorizationRequestId),
        ),
      )
      .innerJoin(
        authorizationDecisions,
        and(
          eq(authorizationDecisions.organizationId, organizationId),
          eq(authorizationDecisions.id, executions.authorizationDecisionId),
        ),
      )
      .innerJoin(
        agents,
        and(eq(agents.organizationId, organizationId), eq(agents.id, executions.agentId)),
      )
      .innerJoin(
        environments,
        and(
          eq(environments.organizationId, organizationId),
          eq(environments.id, executions.environmentId),
        ),
      )
      .leftJoin(
        approvalRequests,
        and(
          eq(approvalRequests.organizationId, organizationId),
          eq(approvalRequests.id, executions.approvalRequestId),
        ),
      )
      .leftJoin(
        executionResults,
        and(
          eq(executionResults.organizationId, organizationId),
          eq(executionResults.executionId, executions.id),
        ),
      )
      .where(
        and(
          eq(executions.organizationId, organizationId),
          eq(executions.id, parsedExecutionId.data),
        ),
      )
      .limit(1);
    if (row === undefined) throw new DomainError('not_found');
    const evidence = validateAuthorizationEvidence(row);
    if (evidence === null) throw new DomainError('not_found');
    let metadata: ExecutionResultMetadata = {};
    const storedMetadata = 'resultMetadata' in row ? row.resultMetadata : null;
    if (storedMetadata !== null) {
      const validated = validateStoredExecutionMetadata(storedMetadata);
      if (validated === null) throw new DomainError('not_found');
      metadata = validated;
    }
    return {
      action: row.action,
      agentDisplayName: row.agentDisplayName,
      agentId: row.agentId,
      approvalRequestId: row.approvalRequestId,
      authorizationDecisionId: row.authorizationDecisionId,
      authorizationRequestId: row.authorizationRequestId,
      environmentName: row.environmentName,
      executionId: row.executionId,
      externalReference: 'externalReference' in row ? row.externalReference : null,
      matchedRules: evidence.matchedRules,
      reportedAt: row.reportedAt,
      resourceType: row.resourceType,
      resultCode: row.resultCode,
      resultMetadata: Object.keys(metadata)
        .sort()
        .map((key) => ({ key, value: metadata[key] ?? null })),
      startedAt: row.startedAt,
      status: status(row.outcome),
      sensitiveTelemetryRedacted: !mayViewSensitive,
      tool: row.tool,
    };
  });
}

export async function listRecentExecutionsForAgent(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  agentId: string,
  limit = 5,
): Promise<readonly ExecutionListItem[]> {
  const parsedAgentId = opaqueIdSchema.safeParse(agentId);
  if (!parsedAgentId.success || !Number.isInteger(limit) || limit < 1 || limit > 10) {
    throw new DomainError('not_found');
  }
  return database.db.transaction(async (transaction) => {
    const { actorRole } = await authorizeTenantRead(
      transaction,
      context,
      organizationId,
      'executions:view',
    );
    const mayViewSensitive = hasPermission(actorRole, 'sensitive_telemetry:view');
    const rows = await transaction
      .select({
        action: authorizationRequests.action,
        agentDisplayName: agents.displayName,
        authorizationDecisionId: executions.authorizationDecisionId,
        executionId: executions.id,
        environmentName: environments.name,
        ...(mayViewSensitive ? { externalReference: executions.externalReference } : {}),
        outcome: executionResults.outcome,
        reportedAt: executionResults.reportedAt,
        resultCode: executionResults.resultCode,
        startedAt: executions.startedAt,
        tool: authorizationRequests.tool,
      })
      .from(executions)
      .innerJoin(
        authorizationRequests,
        and(
          eq(authorizationRequests.organizationId, organizationId),
          eq(authorizationRequests.id, executions.authorizationRequestId),
        ),
      )
      .innerJoin(
        agents,
        and(eq(agents.organizationId, organizationId), eq(agents.id, executions.agentId)),
      )
      .innerJoin(
        environments,
        and(
          eq(environments.organizationId, organizationId),
          eq(environments.id, executions.environmentId),
        ),
      )
      .leftJoin(
        executionResults,
        and(
          eq(executionResults.organizationId, organizationId),
          eq(executionResults.executionId, executions.id),
        ),
      )
      .where(
        and(
          eq(executions.organizationId, organizationId),
          eq(executions.agentId, parsedAgentId.data),
        ),
      )
      .orderBy(desc(executions.startedAt), desc(executions.id))
      .limit(limit);
    return rows.map((row) => ({
      action: row.action,
      agentDisplayName: row.agentDisplayName,
      authorizationDecisionId: row.authorizationDecisionId,
      executionId: row.executionId,
      environmentName: row.environmentName,
      externalReference: 'externalReference' in row ? row.externalReference : null,
      reportedAt: row.reportedAt,
      resultCode: row.resultCode,
      startedAt: row.startedAt,
      status: status(row.outcome),
      sensitiveTelemetryRedacted: !mayViewSensitive,
      tool: row.tool,
    }));
  });
}
