import { and, desc, eq, gte, lt, lte, or, sql, type SQL } from 'drizzle-orm';

import { hasPermission } from '@bastion/auth';
import {
  approvalContextSchema,
  DomainError,
  encodeHistoryCursor,
  HISTORY_PAGE_SIZE,
  opaqueIdSchema,
  type ApprovalEffectiveStatus,
  type AuthorizationDecisionEffect,
  type AuthorizationMatchedRule,
  type GovernedLifecycleState,
} from '@bastion/shared';

import { validateAuthorizationEvidence } from './authorization-read.js';
import type { SessionContext } from './domain.js';
import { validateStoredExecutionMetadata } from './executions.js';
import type { DatabaseRuntime } from './index.js';
import {
  agents,
  approvalRequests,
  approvalResolutions,
  auditEvents,
  authorizationDecisions,
  authorizationRequests,
  environments,
  executionResults,
  executions,
  incidentActionLinks,
  incidents,
} from './schema.js';
import { authorizeTenantRead } from './tenant-access.js';

export type HistoryApprovalState = ApprovalEffectiveStatus | 'none' | 'unavailable';
export type HistoryExecutionState = 'failed' | 'none' | 'started' | 'succeeded';

export type HistoryFilters = Readonly<{
  action?: string;
  agentId?: string;
  approvalState?: HistoryApprovalState;
  authorizationEffect?: AuthorizationDecisionEffect;
  cursor?: Readonly<{ id: string; receivedAt: Date }>;
  end: Date;
  environmentId?: string;
  executionOutcome?: HistoryExecutionState;
  incidentLinked?: boolean;
  lifecycleState?: GovernedLifecycleState;
  policyId?: string;
  start: Date;
  tool?: string;
}>;

export type GovernedHistoryListItem = Readonly<{
  action: string;
  agentDisplayName: string;
  approvalState: HistoryApprovalState;
  authorizationEffect: AuthorizationDecisionEffect;
  authorizationRequestId: string;
  environmentName: string;
  executionState: HistoryExecutionState;
  incidentLinked: boolean;
  latestLifecycleAt: Date;
  lifecycleState: GovernedLifecycleState;
  policyReason: string;
  receivedAt: Date;
  resourceType: string | null;
  tool: string;
}>;

export type GovernedHistoryPage = Readonly<{
  asOf: Date;
  items: readonly GovernedHistoryListItem[];
  nextCursor: string | null;
}>;

function databaseTimestamp(value: unknown): Date {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed;
  }
  throw new Error('Database time is unavailable');
}

const approvalStateExpression = (now: Date) => sql<HistoryApprovalState>`case
  when ${authorizationDecisions.effect} <> 'approval_required' then 'none'
  when ${approvalRequests.id} is null then 'unavailable'
  when ${approvalResolutions.outcome} = 'rejected' then 'rejected'
  when ${approvalResolutions.outcome} = 'approved' and ${approvalResolutions.approvedValidUntil} > ${now} then 'approved'
  when ${approvalResolutions.outcome} = 'approved' then 'expired'
  when ${approvalRequests.pendingExpiresAt} <= ${now} then 'expired'
  else 'pending' end`;

const executionStateExpression = sql<HistoryExecutionState>`case
  when ${executionResults.outcome} = 'succeeded' then 'succeeded'
  when ${executionResults.outcome} = 'failed' then 'failed'
  when ${executions.id} is not null then 'started'
  else 'none' end`;

const lifecycleExpression = (now: Date, allowTtlSeconds: number) =>
  sql<GovernedLifecycleState>`case
    when ${executionResults.outcome} = 'succeeded' then 'succeeded'
    when ${executionResults.outcome} = 'failed' then 'failed'
    when ${executions.id} is not null then 'started'
    when ${authorizationDecisions.effect} = 'deny' then 'denied'
    when ${authorizationDecisions.effect} = 'approval_required' and ${approvalRequests.id} is null then 'unavailable'
    when ${approvalResolutions.outcome} = 'rejected' then 'approval_rejected'
    when ${approvalResolutions.outcome} = 'approved' and ${approvalResolutions.approvedValidUntil} <= ${now} then 'approval_start_window_expired'
    when ${approvalResolutions.outcome} = 'approved' then 'approved_not_started'
    when ${approvalRequests.pendingExpiresAt} <= ${now} then 'approval_expired'
    when ${authorizationDecisions.effect} = 'approval_required' then 'awaiting_approval'
    when ${authorizationDecisions.effect} = 'allow' and ${authorizationDecisions.decidedAt} + (${allowTtlSeconds} * interval '1 second') <= ${now} then 'allow_start_window_expired'
    when ${authorizationDecisions.effect} = 'allow' then 'allowed_not_started'
    else 'unavailable' end`;

const latestLifecycleExpression = sql<Date>`greatest(
  ${authorizationRequests.receivedAt},
  ${authorizationDecisions.decidedAt},
  coalesce(${approvalRequests.createdAt}, ${authorizationRequests.receivedAt}),
  coalesce(${approvalResolutions.resolvedAt}, ${authorizationRequests.receivedAt}),
  coalesce(${executions.startedAt}, ${authorizationRequests.receivedAt}),
  coalesce(${executionResults.reportedAt}, ${authorizationRequests.receivedAt})
)`;

const incidentLinkedExpression = (organizationId: string) => sql<boolean>`exists (
  select 1 from ${incidentActionLinks}
  where ${incidentActionLinks.organizationId} = ${organizationId}
    and ${incidentActionLinks.authorizationRequestId} = ${authorizationRequests.id}
)`;

function historyConditions(
  organizationId: string,
  filters: HistoryFilters,
  now: Date,
  allowTtlSeconds: number,
): SQL[] {
  const conditions: SQL[] = [
    eq(authorizationRequests.organizationId, organizationId),
    gte(authorizationRequests.receivedAt, filters.start),
    lte(authorizationRequests.receivedAt, filters.end),
  ];
  if (filters.agentId !== undefined)
    conditions.push(eq(authorizationRequests.agentId, filters.agentId));
  if (filters.environmentId !== undefined)
    conditions.push(eq(authorizationRequests.environmentId, filters.environmentId));
  if (filters.tool !== undefined) conditions.push(eq(authorizationRequests.tool, filters.tool));
  if (filters.action !== undefined)
    conditions.push(eq(authorizationRequests.action, filters.action));
  if (filters.authorizationEffect !== undefined)
    conditions.push(eq(authorizationDecisions.effect, filters.authorizationEffect));
  if (filters.approvalState !== undefined)
    conditions.push(sql`${approvalStateExpression(now)} = ${filters.approvalState}`);
  if (filters.executionOutcome !== undefined)
    conditions.push(sql`${executionStateExpression} = ${filters.executionOutcome}`);
  if (filters.lifecycleState !== undefined)
    conditions.push(sql`${lifecycleExpression(now, allowTtlSeconds)} = ${filters.lifecycleState}`);
  if (filters.incidentLinked !== undefined)
    conditions.push(sql`${incidentLinkedExpression(organizationId)} = ${filters.incidentLinked}`);
  if (filters.policyId !== undefined) {
    conditions.push(
      sql`${authorizationDecisions.policySnapshot} @> ${JSON.stringify([{ policyId: filters.policyId }])}::jsonb`,
    );
  }
  if (filters.cursor !== undefined) {
    conditions.push(
      or(
        lt(authorizationRequests.receivedAt, filters.cursor.receivedAt),
        and(
          eq(authorizationRequests.receivedAt, filters.cursor.receivedAt),
          lt(authorizationRequests.id, filters.cursor.id),
        ),
      )!,
    );
  }
  return conditions;
}

export async function listGovernedHistory(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  filters: HistoryFilters,
  allowTtlSeconds: number,
): Promise<GovernedHistoryPage> {
  return database.db.transaction(
    async (transaction) => {
      await authorizeTenantRead(transaction, context, organizationId, 'history:view');
      const time = await transaction.execute<{ now: unknown }>(
        sql`select clock_timestamp() as "now"`,
      );
      const now = databaseTimestamp(time.rows[0]?.now);
      const rows = await transaction
        .select({
          action: authorizationRequests.action,
          agentDisplayName: agents.displayName,
          approvalState: approvalStateExpression(now),
          authorizationEffect: authorizationDecisions.effect,
          authorizationRequestId: authorizationRequests.id,
          environmentName: environments.name,
          executionState: executionStateExpression,
          incidentLinked: incidentLinkedExpression(organizationId),
          latestLifecycleAt: latestLifecycleExpression,
          lifecycleState: lifecycleExpression(now, allowTtlSeconds),
          policyReason: authorizationDecisions.reasonCode,
          receivedAt: authorizationRequests.receivedAt,
          resourceType: authorizationRequests.resourceType,
          tool: authorizationRequests.tool,
        })
        .from(authorizationRequests)
        .innerJoin(
          authorizationDecisions,
          and(
            eq(authorizationDecisions.organizationId, organizationId),
            eq(authorizationDecisions.requestId, authorizationRequests.id),
          ),
        )
        .innerJoin(
          agents,
          and(
            eq(agents.organizationId, organizationId),
            eq(agents.id, authorizationRequests.agentId),
          ),
        )
        .innerJoin(
          environments,
          and(
            eq(environments.organizationId, organizationId),
            eq(environments.id, authorizationRequests.environmentId),
          ),
        )
        .leftJoin(
          approvalRequests,
          and(
            eq(approvalRequests.organizationId, organizationId),
            eq(approvalRequests.authorizationRequestId, authorizationRequests.id),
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
            eq(executions.authorizationRequestId, authorizationRequests.id),
          ),
        )
        .leftJoin(
          executionResults,
          and(
            eq(executionResults.organizationId, organizationId),
            eq(executionResults.executionId, executions.id),
          ),
        )
        .where(and(...historyConditions(organizationId, filters, now, allowTtlSeconds)))
        .orderBy(desc(authorizationRequests.receivedAt), desc(authorizationRequests.id))
        .limit(HISTORY_PAGE_SIZE + 1);
      const items = rows.slice(0, HISTORY_PAGE_SIZE).map((row) => ({
        ...row,
        latestLifecycleAt: databaseTimestamp(row.latestLifecycleAt),
      }));
      const last = items.at(-1);
      return {
        asOf: now,
        items,
        nextCursor:
          rows.length > HISTORY_PAGE_SIZE && last !== undefined
            ? encodeHistoryCursor({ id: last.authorizationRequestId, receivedAt: last.receivedAt })
            : null,
      };
    },
    { isolationLevel: 'repeatable read' },
  );
}

export type GovernedHistoryDetail = GovernedHistoryListItem &
  Readonly<{
    approvalContext: readonly Readonly<{ key: string; value: boolean | number | string | null }>[];
    approvalRequestId: string | null;
    approvedValidUntil: Date | null;
    authorizationDecisionId: string;
    executionId: string | null;
    externalReference: string | null;
    incidents: readonly Readonly<{ id: string; severity: string; status: string; title: string }>[];
    matchedRules: readonly AuthorizationMatchedRule[];
    pendingExpiresAt: Date | null;
    reportedAt: Date | null;
    resolvedAt: Date | null;
    resultCode: string | null;
    resultMetadata: readonly Readonly<{ key: string; value: boolean | number | string | null }>[];
    sensitiveTelemetryRedacted: boolean;
    startedAt: Date | null;
  }>;

export async function getGovernedHistory(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  authorizationRequestId: string,
  allowTtlSeconds: number,
): Promise<GovernedHistoryDetail> {
  const parsed = opaqueIdSchema.safeParse(authorizationRequestId);
  if (!parsed.success) throw new DomainError('not_found');
  return database.db.transaction(
    async (transaction) => {
      const { actorRole } = await authorizeTenantRead(
        transaction,
        context,
        organizationId,
        'history:view',
      );
      const mayViewSensitive = hasPermission(actorRole, 'sensitive_telemetry:view');
      const time = await transaction.execute<{ now: unknown }>(
        sql`select clock_timestamp() as "now"`,
      );
      const now = databaseTimestamp(time.rows[0]?.now);
      const sensitiveSelection = mayViewSensitive
        ? {
            approvalContext: approvalRequests.approvalContext,
            externalReference: executions.externalReference,
            resultMetadata: executionResults.resultMetadata,
          }
        : {};
      const [row] = await transaction
        .select({
          action: authorizationRequests.action,
          agentDisplayName: agents.displayName,
          approvalRequestId: approvalRequests.id,
          approvalState: approvalStateExpression(now),
          approvedValidUntil: approvalResolutions.approvedValidUntil,
          authorizationDecisionId: authorizationDecisions.id,
          authorizationEffect: authorizationDecisions.effect,
          authorizationRequestId: authorizationRequests.id,
          environmentName: environments.name,
          evaluatedPolicyCount: authorizationDecisions.evaluatedPolicyCount,
          executionId: executions.id,
          executionState: executionStateExpression,
          incidentLinked: incidentLinkedExpression(organizationId),
          latestLifecycleAt: latestLifecycleExpression,
          lifecycleState: lifecycleExpression(now, allowTtlSeconds),
          matchedRuleCount: authorizationDecisions.matchedRuleCount,
          matchedRules: authorizationDecisions.matchedRules,
          pendingExpiresAt: approvalRequests.pendingExpiresAt,
          policyReason: authorizationDecisions.reasonCode,
          policySnapshot: authorizationDecisions.policySnapshot,
          policySnapshotHash: authorizationDecisions.policySnapshotHash,
          receivedAt: authorizationRequests.receivedAt,
          reportedAt: executionResults.reportedAt,
          resolvedAt: approvalResolutions.resolvedAt,
          resourceType: authorizationRequests.resourceType,
          resultCode: executionResults.resultCode,
          startedAt: executions.startedAt,
          tool: authorizationRequests.tool,
          ...sensitiveSelection,
        })
        .from(authorizationRequests)
        .innerJoin(
          authorizationDecisions,
          and(
            eq(authorizationDecisions.organizationId, organizationId),
            eq(authorizationDecisions.requestId, authorizationRequests.id),
          ),
        )
        .innerJoin(
          agents,
          and(
            eq(agents.organizationId, organizationId),
            eq(agents.id, authorizationRequests.agentId),
          ),
        )
        .innerJoin(
          environments,
          and(
            eq(environments.organizationId, organizationId),
            eq(environments.id, authorizationRequests.environmentId),
          ),
        )
        .leftJoin(
          approvalRequests,
          and(
            eq(approvalRequests.organizationId, organizationId),
            eq(approvalRequests.authorizationRequestId, authorizationRequests.id),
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
            eq(executions.authorizationRequestId, authorizationRequests.id),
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
            eq(authorizationRequests.organizationId, organizationId),
            eq(authorizationRequests.id, parsed.data),
          ),
        )
        .limit(1);
      if (row === undefined) throw new DomainError('not_found');
      const evidence = validateAuthorizationEvidence(row);
      if (evidence === null) throw new DomainError('not_found');
      let approvalContext: GovernedHistoryDetail['approvalContext'] = [];
      let resultMetadata: GovernedHistoryDetail['resultMetadata'] = [];
      let externalReference: string | null = null;
      if (mayViewSensitive) {
        if (
          !('approvalContext' in row) ||
          !('resultMetadata' in row) ||
          !('externalReference' in row)
        ) {
          throw new DomainError('not_found');
        }
        if (row.approvalContext !== null) {
          const validated = approvalContextSchema.safeParse(row.approvalContext);
          if (!validated.success) throw new DomainError('not_found');
          approvalContext = Object.keys(validated.data)
            .sort()
            .map((key) => ({ key, value: validated.data[key] ?? null }));
        }
        if (row.resultMetadata !== null) {
          const validated = validateStoredExecutionMetadata(row.resultMetadata);
          if (validated === null) throw new DomainError('not_found');
          resultMetadata = Object.keys(validated)
            .sort()
            .map((key) => ({ key, value: validated[key] ?? null }));
        }
        externalReference = row.externalReference;
      }
      const linkedIncidents = await transaction
        .select({
          id: incidents.id,
          severity: incidents.severity,
          status: incidents.status,
          title: incidents.title,
        })
        .from(incidentActionLinks)
        .innerJoin(
          incidents,
          and(
            eq(incidents.organizationId, organizationId),
            eq(incidents.id, incidentActionLinks.incidentId),
          ),
        )
        .where(
          and(
            eq(incidentActionLinks.organizationId, organizationId),
            eq(incidentActionLinks.authorizationRequestId, parsed.data),
          ),
        )
        .orderBy(desc(incidents.updatedAt), desc(incidents.id));
      return {
        action: row.action,
        agentDisplayName: row.agentDisplayName,
        approvalContext,
        approvalRequestId: row.approvalRequestId,
        approvalState: row.approvalState,
        approvedValidUntil: row.approvedValidUntil,
        authorizationDecisionId: row.authorizationDecisionId,
        authorizationEffect: row.authorizationEffect,
        authorizationRequestId: row.authorizationRequestId,
        environmentName: row.environmentName,
        executionId: row.executionId,
        executionState: row.executionState,
        externalReference,
        incidentLinked: row.incidentLinked,
        incidents: linkedIncidents,
        latestLifecycleAt: databaseTimestamp(row.latestLifecycleAt),
        lifecycleState: row.lifecycleState,
        matchedRules: evidence.matchedRules,
        pendingExpiresAt: row.pendingExpiresAt,
        policyReason: row.policyReason,
        receivedAt: row.receivedAt,
        reportedAt: row.reportedAt,
        resolvedAt: row.resolvedAt,
        resourceType: row.resourceType,
        resultCode: row.resultCode,
        resultMetadata,
        sensitiveTelemetryRedacted: !mayViewSensitive,
        startedAt: row.startedAt,
        tool: row.tool,
      };
    },
    { isolationLevel: 'repeatable read' },
  );
}

export async function listAgentAdministrativeHistory(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  agentId: string,
): Promise<readonly Readonly<{ eventType: string; occurredAt: Date }>[]> {
  const parsed = opaqueIdSchema.safeParse(agentId);
  if (!parsed.success) throw new DomainError('not_found');
  return database.db.transaction(async (transaction) => {
    await authorizeTenantRead(transaction, context, organizationId, 'history:view');
    const [agent] = await transaction
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.organizationId, organizationId), eq(agents.id, parsed.data)))
      .limit(1);
    if (agent === undefined) throw new DomainError('not_found');
    return transaction
      .select({ eventType: auditEvents.eventType, occurredAt: auditEvents.occurredAt })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.organizationId, organizationId),
          or(
            and(eq(auditEvents.targetType, 'agent'), eq(auditEvents.targetId, parsed.data)),
            and(
              eq(auditEvents.targetType, 'agent_credential'),
              sql`${auditEvents.metadata}->>'agentId' = ${parsed.data}`,
            ),
          ),
        ),
      )
      .orderBy(desc(auditEvents.occurredAt), desc(auditEvents.eventId))
      .limit(25);
  });
}
