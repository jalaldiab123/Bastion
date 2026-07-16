import { sql, type SQL } from 'drizzle-orm';

import type { SessionContext } from './domain.js';
import type { DatabaseRuntime } from './index.js';
import {
  agents,
  approvalRequests,
  approvalResolutions,
  authorizationDecisions,
  authorizationRequests,
  executionResults,
  executions,
} from './schema.js';
import { authorizeTenantRead } from './tenant-access.js';

export type ObservabilityFilters = Readonly<{
  action?: string;
  agentId?: string;
  end: Date;
  environmentId?: string;
  start: Date;
  tool?: string;
}>;

export type ObservabilityMetric = Readonly<{ count: number; rate: number }>;
export type ObservabilitySummary = Readonly<{
  approval: Readonly<{
    approved: number;
    expired: number;
    medianWaitMilliseconds: number | null;
    pending: number;
    rejected: number;
  }>;
  allowLifecycle: Readonly<{
    availableToStart: number;
    expiredBeforeStart: number;
    legacyUnavailable: number;
  }>;
  asOf: Date;
  authorizationCount: number;
  authorizationToStartMedianMilliseconds: number | null;
  daily: readonly Readonly<{
    allow: number;
    approvalRequired: number;
    day: string;
    deny: number;
    total: number;
  }>[];
  effects: Readonly<{
    allow: ObservabilityMetric;
    approvalRequired: ObservabilityMetric;
    deny: ObservabilityMetric;
  }>;
  execution: Readonly<{
    failed: number;
    medianDurationMilliseconds: number | null;
    started: number;
    startedWithoutResult: number;
    succeeded: number;
    successRate: number;
  }>;
  recentFailures: readonly Readonly<{
    action: string;
    agentDisplayName: string;
    authorizationRequestId: string;
    occurredAt: Date;
    tool: string;
  }>[];
  repeatedDenials: readonly Readonly<{ action: string; count: number; tool: string }>[];
  topActions: readonly Readonly<{ action: string; count: number; tool: string }>[];
  topAgents: readonly Readonly<{ agentDisplayName: string; count: number }>[];
}>;

function filterSql(organizationId: string, filters: ObservabilityFilters): SQL {
  const parts: SQL[] = [
    sql`${authorizationRequests.organizationId} = ${organizationId}`,
    sql`${authorizationRequests.receivedAt} >= ${filters.start}`,
    sql`${authorizationRequests.receivedAt} <= ${filters.end}`,
  ];
  if (filters.environmentId !== undefined)
    parts.push(sql`${authorizationRequests.environmentId} = ${filters.environmentId}`);
  if (filters.agentId !== undefined)
    parts.push(sql`${authorizationRequests.agentId} = ${filters.agentId}`);
  if (filters.tool !== undefined) parts.push(sql`${authorizationRequests.tool} = ${filters.tool}`);
  if (filters.action !== undefined)
    parts.push(sql`${authorizationRequests.action} = ${filters.action}`);
  return sql.join(parts, sql` and `);
}

function numeric(value: unknown): number {
  const number = Number(value ?? 0);
  return Number.isFinite(number) ? number : 0;
}

function nullableNumeric(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function rate(count: number, total: number): number {
  return total === 0 ? 0 : count / total;
}

function databaseTimestamp(value: unknown): Date {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed;
  }
  throw new Error('Database time is unavailable');
}

export async function getObservabilitySummary(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  filters: ObservabilityFilters,
): Promise<ObservabilitySummary> {
  return database.db.transaction(
    async (transaction) => {
      await authorizeTenantRead(transaction, context, organizationId, 'observability:view');
      const time = await transaction.execute<{ now: unknown }>(
        sql`select clock_timestamp() as "now"`,
      );
      const now = databaseTimestamp(time.rows[0]?.now);
      const where = filterSql(organizationId, filters);
      const cohort = sql`from ${authorizationRequests}
        inner join ${authorizationDecisions} on ${authorizationDecisions.organizationId} = ${organizationId} and ${authorizationDecisions.requestId} = ${authorizationRequests.id}
        left join ${approvalRequests} on ${approvalRequests.organizationId} = ${organizationId} and ${approvalRequests.authorizationRequestId} = ${authorizationRequests.id}
        left join ${approvalResolutions} on ${approvalResolutions.organizationId} = ${organizationId} and ${approvalResolutions.approvalRequestId} = ${approvalRequests.id}
        left join ${executions} on ${executions.organizationId} = ${organizationId} and ${executions.authorizationRequestId} = ${authorizationRequests.id}
        left join ${executionResults} on ${executionResults.organizationId} = ${organizationId} and ${executionResults.executionId} = ${executions.id}
        where ${where}`;
      const summaryResult = await transaction.execute<{
        allowAvailableCount: string;
        allowCount: string;
        allowExpiredCount: string;
        allowLegacyUnavailableCount: string;
        approvalCount: string;
        approvedCount: string;
        approvalWaitMedian: string | null;
        authorizationToStartMedian: string | null;
        denyCount: string;
        executionDurationMedian: string | null;
        expiredCount: string;
        failedCount: string;
        pendingCount: string;
        rejectedCount: string;
        startedCount: string;
        startedWithoutResultCount: string;
        succeededCount: string;
        totalCount: string;
      }>(sql`select
            count(*)::text as "totalCount",
            count(*) filter (where ${authorizationDecisions.effect} = 'allow')::text as "allowCount",
            count(*) filter (where ${authorizationDecisions.effect} = 'allow' and ${executions.id} is null and ${authorizationDecisions.allowStartValidUntil} > ${now})::text as "allowAvailableCount",
            count(*) filter (where ${authorizationDecisions.effect} = 'allow' and ${executions.id} is null and ${authorizationDecisions.allowStartValidUntil} <= ${now})::text as "allowExpiredCount",
            count(*) filter (where ${authorizationDecisions.effect} = 'allow' and ${executions.id} is null and ${authorizationDecisions.allowStartValidUntil} is null)::text as "allowLegacyUnavailableCount",
            count(*) filter (where ${authorizationDecisions.effect} = 'deny')::text as "denyCount",
            count(*) filter (where ${authorizationDecisions.effect} = 'approval_required')::text as "approvalCount",
            count(*) filter (where ${approvalResolutions.outcome} = 'approved' and ${approvalResolutions.approvedValidUntil} > ${now})::text as "approvedCount",
            count(*) filter (where ${approvalResolutions.outcome} = 'rejected')::text as "rejectedCount",
            count(*) filter (where ${approvalRequests.id} is not null and ${approvalResolutions.id} is null and ${approvalRequests.pendingExpiresAt} > ${now})::text as "pendingCount",
            count(*) filter (where (${approvalRequests.id} is not null and ${approvalResolutions.id} is null and ${approvalRequests.pendingExpiresAt} <= ${now}) or (${approvalResolutions.outcome} = 'approved' and ${approvalResolutions.approvedValidUntil} <= ${now}))::text as "expiredCount",
            count(*) filter (where ${executions.id} is not null)::text as "startedCount",
            count(*) filter (where ${executions.id} is not null and ${executionResults.id} is null)::text as "startedWithoutResultCount",
            count(*) filter (where ${executionResults.outcome} = 'succeeded')::text as "succeededCount",
            count(*) filter (where ${executionResults.outcome} = 'failed')::text as "failedCount",
            percentile_cont(0.5) within group (order by extract(epoch from (${approvalResolutions.resolvedAt} - ${approvalRequests.createdAt})) * 1000) filter (where ${approvalResolutions.id} is not null)::text as "approvalWaitMedian",
            percentile_cont(0.5) within group (order by extract(epoch from (${executions.startedAt} - ${authorizationRequests.receivedAt})) * 1000) filter (where ${executions.id} is not null)::text as "authorizationToStartMedian",
            percentile_cont(0.5) within group (order by extract(epoch from (${executionResults.reportedAt} - ${executions.startedAt})) * 1000) filter (where ${executionResults.id} is not null)::text as "executionDurationMedian"
            ${cohort}`);
      const dailyResult = await transaction.execute<{
        allow: string;
        approvalRequired: string;
        day: string;
        deny: string;
        total: string;
      }>(sql`select to_char(date_trunc('day', ${authorizationRequests.receivedAt} at time zone 'UTC'), 'YYYY-MM-DD') as "day",
            count(*)::text as "total",
            count(*) filter (where ${authorizationDecisions.effect} = 'allow')::text as "allow",
            count(*) filter (where ${authorizationDecisions.effect} = 'deny')::text as "deny",
            count(*) filter (where ${authorizationDecisions.effect} = 'approval_required')::text as "approvalRequired"
            ${cohort}
            group by date_trunc('day', ${authorizationRequests.receivedAt} at time zone 'UTC')
            order by date_trunc('day', ${authorizationRequests.receivedAt} at time zone 'UTC') asc
            limit 90`);
      const agentResult = await transaction.execute<{
        agentDisplayName: string;
        count: string;
      }>(sql`select ${agents.displayName} as "agentDisplayName", count(*)::text as "count"
            from ${authorizationRequests}
            inner join ${agents} on ${agents.organizationId} = ${organizationId} and ${agents.id} = ${authorizationRequests.agentId}
            where ${where}
            group by ${agents.id}, ${agents.displayName}
            order by count(*) desc, ${agents.displayName} asc
            limit 10`);
      const actionResult = await transaction.execute<{
        action: string;
        count: string;
        tool: string;
      }>(sql`select ${authorizationRequests.tool} as "tool", ${authorizationRequests.action} as "action", count(*)::text as "count"
            from ${authorizationRequests} where ${where}
            group by ${authorizationRequests.tool}, ${authorizationRequests.action}
            order by count(*) desc, ${authorizationRequests.tool} asc, ${authorizationRequests.action} asc
            limit 10`);
      const denialResult = await transaction.execute<{
        action: string;
        count: string;
        tool: string;
      }>(sql`select ${authorizationRequests.tool} as "tool", ${authorizationRequests.action} as "action", count(*)::text as "count"
            from ${authorizationRequests}
            inner join ${authorizationDecisions} on ${authorizationDecisions.organizationId} = ${organizationId} and ${authorizationDecisions.requestId} = ${authorizationRequests.id}
            where ${where} and ${authorizationDecisions.effect} = 'deny'
            group by ${authorizationRequests.tool}, ${authorizationRequests.action}
            order by count(*) desc, ${authorizationRequests.tool} asc, ${authorizationRequests.action} asc
            limit 10`);
      const failureResult = await transaction.execute<{
        action: string;
        agentDisplayName: string;
        authorizationRequestId: string;
        occurredAt: Date;
        tool: string;
      }>(sql`select ${authorizationRequests.id} as "authorizationRequestId", ${authorizationRequests.tool} as "tool", ${authorizationRequests.action} as "action", ${agents.displayName} as "agentDisplayName", ${executionResults.reportedAt} as "occurredAt"
            from ${authorizationRequests}
            inner join ${agents} on ${agents.organizationId} = ${organizationId} and ${agents.id} = ${authorizationRequests.agentId}
            inner join ${executions} on ${executions.organizationId} = ${organizationId} and ${executions.authorizationRequestId} = ${authorizationRequests.id}
            inner join ${executionResults} on ${executionResults.organizationId} = ${organizationId} and ${executionResults.executionId} = ${executions.id} and ${executionResults.outcome} = 'failed'
            where ${where}
            order by ${executionResults.reportedAt} desc, ${executionResults.id} desc
            limit 10`);
      const summary = summaryResult.rows[0];
      if (summary === undefined) throw new Error('Observability summary is unavailable');
      const total = numeric(summary.totalCount);
      const allow = numeric(summary.allowCount);
      const deny = numeric(summary.denyCount);
      const approvalRequired = numeric(summary.approvalCount);
      const succeeded = numeric(summary.succeededCount);
      const failed = numeric(summary.failedCount);
      return {
        allowLifecycle: {
          availableToStart: numeric(summary.allowAvailableCount),
          expiredBeforeStart: numeric(summary.allowExpiredCount),
          legacyUnavailable: numeric(summary.allowLegacyUnavailableCount),
        },
        approval: {
          approved: numeric(summary.approvedCount),
          expired: numeric(summary.expiredCount),
          medianWaitMilliseconds: nullableNumeric(summary.approvalWaitMedian),
          pending: numeric(summary.pendingCount),
          rejected: numeric(summary.rejectedCount),
        },
        asOf: now,
        authorizationCount: total,
        authorizationToStartMedianMilliseconds: nullableNumeric(summary.authorizationToStartMedian),
        daily: dailyResult.rows.map((row) => ({
          allow: numeric(row.allow),
          approvalRequired: numeric(row.approvalRequired),
          day: row.day,
          deny: numeric(row.deny),
          total: numeric(row.total),
        })),
        effects: {
          allow: { count: allow, rate: rate(allow, total) },
          approvalRequired: { count: approvalRequired, rate: rate(approvalRequired, total) },
          deny: { count: deny, rate: rate(deny, total) },
        },
        execution: {
          failed,
          medianDurationMilliseconds: nullableNumeric(summary.executionDurationMedian),
          started: numeric(summary.startedCount),
          startedWithoutResult: numeric(summary.startedWithoutResultCount),
          succeeded,
          successRate: rate(succeeded, succeeded + failed),
        },
        recentFailures: failureResult.rows.map((row) => ({
          ...row,
          occurredAt: databaseTimestamp(row.occurredAt),
        })),
        repeatedDenials: denialResult.rows.map((row) => ({ ...row, count: numeric(row.count) })),
        topActions: actionResult.rows.map((row) => ({ ...row, count: numeric(row.count) })),
        topAgents: agentResult.rows.map((row) => ({ ...row, count: numeric(row.count) })),
      };
    },
    { isolationLevel: 'repeatable read' },
  );
}
