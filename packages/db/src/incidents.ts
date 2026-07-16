import { randomUUID } from 'node:crypto';

import { and, desc, eq, sql } from 'drizzle-orm';

import {
  DomainError,
  type IncidentEventType,
  type IncidentSeverity,
  type IncidentStatus,
} from '@bastion/shared';

import { auditEventRow, createAuditEvent } from './audit-writer.js';
import { hasDatabaseErrorCode, type SessionContext } from './domain.js';
import type { DatabaseRuntime } from './index.js';
import {
  agents,
  auditEvents,
  authorizationDecisions,
  authorizationRequests,
  environments,
  executionResults,
  executions,
  incidentActionLinks,
  incidentEvents,
  incidents,
  users,
} from './schema.js';
import {
  authorizeTenantMutation,
  authorizeTenantRead,
  type TenantTransaction,
} from './tenant-access.js';

export const INCIDENT_PAGE_SIZE = 25;
export const INCIDENT_EVENT_PAGE_SIZE = 50;
export const INCIDENT_ACTION_LIMIT = 100;

export type IncidentListItem = Readonly<{
  createdAt: Date;
  environmentName: string | null;
  id: string;
  severity: IncidentSeverity;
  status: IncidentStatus;
  title: string;
  updatedAt: Date;
  version: number;
}>;

export type IncidentEventItem = Readonly<{
  actorDisplayName: string;
  authorizationRequestId: string | null;
  eventType: IncidentEventType;
  id: string;
  newSeverity: IncidentSeverity | null;
  newStatus: IncidentStatus | null;
  note: string | null;
  occurredAt: Date;
  previousSeverity: IncidentSeverity | null;
  previousStatus: IncidentStatus | null;
}>;

export type IncidentLinkedAction = Readonly<{
  action: string;
  agentDisplayName: string;
  authorizationEffect: 'allow' | 'approval_required' | 'deny';
  authorizationRequestId: string;
  executionOutcome: 'failed' | 'succeeded' | null;
  linkedAt: Date;
  tool: string;
}>;

export type IncidentDetail = IncidentListItem &
  Readonly<{
    createdByDisplayName: string;
    events: readonly IncidentEventItem[];
    eventsHaveNextPage: boolean;
    linkedActions: readonly IncidentLinkedAction[];
    resolvedAt: Date | null;
    summary: string;
  }>;

export async function countActiveIncidents(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
): Promise<number> {
  return database.db.transaction(async (transaction) => {
    await authorizeTenantRead(transaction, context, organizationId, 'incidents:view');
    const result = await transaction.execute<{ count: string }>(
      sql`select count(*)::text as "count" from ${incidents} where ${incidents.organizationId} = ${organizationId} and ${incidents.status} in ('open', 'investigating')`,
    );
    const value = Number(result.rows[0]?.count ?? 0);
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error('Incident count is unavailable');
    }
    return value;
  });
}

async function lockIncident(
  transaction: TenantTransaction,
  organizationId: string,
  incidentId: string,
) {
  const rows = await transaction.execute<{
    environmentId: string | null;
    severity: IncidentSeverity;
    status: IncidentStatus;
    version: number;
  }>(
    sql`select ${incidents.environmentId} as "environmentId", ${incidents.severity} as "severity", ${incidents.status} as "status", ${incidents.version} as "version" from ${incidents} where ${incidents.organizationId} = ${organizationId} and ${incidents.id} = ${incidentId} for update`,
  );
  const incident = rows.rows[0];
  if (incident === undefined) throw new DomainError('not_found');
  return incident;
}

function requireVersion(actual: number, expected: number): void {
  if (actual !== expected) throw new DomainError('stale_revision');
}

function statusTransitionAllowed(current: IncidentStatus, next: IncidentStatus): boolean {
  if (current === next) return false;
  if (current === 'open') return next === 'investigating' || next === 'resolved';
  if (current === 'investigating') return next === 'open' || next === 'resolved';
  return next === 'investigating';
}

async function appendIncidentEvent(
  transaction: TenantTransaction,
  input: Readonly<{
    actorUserId: string;
    authorizationRequestId?: string;
    eventType: IncidentEventType;
    incidentId: string;
    newSeverity?: IncidentSeverity;
    newStatus?: IncidentStatus;
    note?: string;
    now: Date;
    organizationId: string;
    previousSeverity?: IncidentSeverity;
    previousStatus?: IncidentStatus;
  }>,
): Promise<string> {
  const id = randomUUID();
  await transaction.insert(incidentEvents).values({
    actorUserId: input.actorUserId,
    authorizationRequestId: input.authorizationRequestId ?? null,
    eventType: input.eventType,
    id,
    incidentId: input.incidentId,
    newSeverity: input.newSeverity ?? null,
    newStatus: input.newStatus ?? null,
    note: input.note ?? null,
    occurredAt: input.now,
    organizationId: input.organizationId,
    previousSeverity: input.previousSeverity ?? null,
    previousStatus: input.previousStatus ?? null,
  });
  return id;
}

export async function listIncidents(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  page: number,
): Promise<Readonly<{ hasNextPage: boolean; items: readonly IncidentListItem[]; page: number }>> {
  return database.db.transaction(async (transaction) => {
    await authorizeTenantRead(transaction, context, organizationId, 'incidents:view');
    const rows = await transaction
      .select({
        createdAt: incidents.createdAt,
        environmentName: environments.name,
        id: incidents.id,
        severity: incidents.severity,
        status: incidents.status,
        title: incidents.title,
        updatedAt: incidents.updatedAt,
        version: incidents.version,
      })
      .from(incidents)
      .leftJoin(
        environments,
        and(
          eq(environments.organizationId, organizationId),
          eq(environments.id, incidents.environmentId),
        ),
      )
      .where(eq(incidents.organizationId, organizationId))
      .orderBy(desc(incidents.updatedAt), desc(incidents.id))
      .limit(INCIDENT_PAGE_SIZE + 1)
      .offset((page - 1) * INCIDENT_PAGE_SIZE);
    return {
      hasNextPage: rows.length > INCIDENT_PAGE_SIZE,
      items: rows.slice(0, INCIDENT_PAGE_SIZE),
      page,
    };
  });
}

export async function getIncident(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  incidentId: string,
  eventPage = 1,
): Promise<IncidentDetail> {
  return database.db.transaction(async (transaction) => {
    await authorizeTenantRead(transaction, context, organizationId, 'incidents:view');
    const [incident] = await transaction
      .select({
        createdAt: incidents.createdAt,
        createdByDisplayName: users.displayName,
        environmentName: environments.name,
        id: incidents.id,
        resolvedAt: incidents.resolvedAt,
        severity: incidents.severity,
        status: incidents.status,
        summary: incidents.summary,
        title: incidents.title,
        updatedAt: incidents.updatedAt,
        version: incidents.version,
      })
      .from(incidents)
      .innerJoin(users, eq(users.id, incidents.createdByUserId))
      .leftJoin(
        environments,
        and(
          eq(environments.organizationId, organizationId),
          eq(environments.id, incidents.environmentId),
        ),
      )
      .where(and(eq(incidents.organizationId, organizationId), eq(incidents.id, incidentId)))
      .limit(1);
    if (incident === undefined) throw new DomainError('not_found');
    const [events, links] = await Promise.all([
      transaction
        .select({
          actorDisplayName: users.displayName,
          authorizationRequestId: incidentEvents.authorizationRequestId,
          eventType: incidentEvents.eventType,
          id: incidentEvents.id,
          newSeverity: incidentEvents.newSeverity,
          newStatus: incidentEvents.newStatus,
          note: incidentEvents.note,
          occurredAt: incidentEvents.occurredAt,
          previousSeverity: incidentEvents.previousSeverity,
          previousStatus: incidentEvents.previousStatus,
        })
        .from(incidentEvents)
        .innerJoin(users, eq(users.id, incidentEvents.actorUserId))
        .where(
          and(
            eq(incidentEvents.organizationId, organizationId),
            eq(incidentEvents.incidentId, incidentId),
          ),
        )
        .orderBy(desc(incidentEvents.occurredAt), desc(incidentEvents.id))
        .limit(INCIDENT_EVENT_PAGE_SIZE + 1)
        .offset((eventPage - 1) * INCIDENT_EVENT_PAGE_SIZE),
      transaction
        .select({
          action: authorizationRequests.action,
          agentDisplayName: agents.displayName,
          authorizationEffect: authorizationDecisions.effect,
          authorizationRequestId: incidentActionLinks.authorizationRequestId,
          executionOutcome: executionResults.outcome,
          linkedAt: incidentActionLinks.linkedAt,
          tool: authorizationRequests.tool,
        })
        .from(incidentActionLinks)
        .innerJoin(
          authorizationRequests,
          and(
            eq(authorizationRequests.organizationId, organizationId),
            eq(authorizationRequests.id, incidentActionLinks.authorizationRequestId),
          ),
        )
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
            eq(incidentActionLinks.organizationId, organizationId),
            eq(incidentActionLinks.incidentId, incidentId),
          ),
        )
        .orderBy(
          desc(incidentActionLinks.linkedAt),
          desc(incidentActionLinks.authorizationRequestId),
        ),
    ]);
    return {
      ...incident,
      events: events.slice(0, INCIDENT_EVENT_PAGE_SIZE),
      eventsHaveNextPage: events.length > INCIDENT_EVENT_PAGE_SIZE,
      linkedActions: links,
    };
  });
}

export async function createIncident(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  input: Readonly<{
    environmentId: string | null;
    severity: IncidentSeverity;
    summary: string;
    title: string;
  }>,
  requestId: string,
  now = new Date(),
): Promise<string> {
  return database.db.transaction(async (transaction) => {
    await authorizeTenantMutation(transaction, context, organizationId, 'incidents:manage', now);
    if (input.environmentId !== null) {
      const [environment] = await transaction
        .select({ id: environments.id })
        .from(environments)
        .where(
          and(
            eq(environments.organizationId, organizationId),
            eq(environments.id, input.environmentId),
          ),
        )
        .limit(1);
      if (environment === undefined) throw new DomainError('not_found');
    }
    const incidentId = randomUUID();
    await transaction.insert(incidents).values({
      createdAt: now,
      createdByUserId: context.userId,
      environmentId: input.environmentId,
      id: incidentId,
      organizationId,
      resolvedAt: null,
      severity: input.severity,
      status: 'open',
      summary: input.summary,
      title: input.title,
      updatedAt: now,
      version: 1,
    });
    await appendIncidentEvent(transaction, {
      actorUserId: context.userId,
      eventType: 'created',
      incidentId,
      now,
      organizationId,
    });
    await transaction.insert(auditEvents).values(
      auditEventRow(
        createAuditEvent({
          actorType: 'user',
          actorUserId: context.userId,
          eventType: 'incident.created',
          metadata: { environmentScoped: input.environmentId !== null, severity: input.severity },
          now,
          organizationId,
          requestId,
          targetId: incidentId,
          targetType: 'incident',
        }),
      ),
    );
    return incidentId;
  });
}

async function updateIncidentVersion(
  transaction: TenantTransaction,
  organizationId: string,
  incidentId: string,
  version: number,
  now: Date,
): Promise<void> {
  await transaction
    .update(incidents)
    .set({ updatedAt: now, version: version + 1 })
    .where(and(eq(incidents.organizationId, organizationId), eq(incidents.id, incidentId)));
}

export async function addIncidentNote(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  input: Readonly<{ expectedVersion: number; incidentId: string; note: string }>,
  requestId: string,
  now = new Date(),
): Promise<void> {
  await database.db.transaction(async (transaction) => {
    await authorizeTenantMutation(transaction, context, organizationId, 'incidents:manage', now);
    const incident = await lockIncident(transaction, organizationId, input.incidentId);
    requireVersion(incident.version, input.expectedVersion);
    const eventId = await appendIncidentEvent(transaction, {
      actorUserId: context.userId,
      eventType: 'note_added',
      incidentId: input.incidentId,
      note: input.note,
      now,
      organizationId,
    });
    await updateIncidentVersion(
      transaction,
      organizationId,
      input.incidentId,
      incident.version,
      now,
    );
    await transaction.insert(auditEvents).values(
      auditEventRow(
        createAuditEvent({
          actorType: 'user',
          actorUserId: context.userId,
          eventType: 'incident.note_added',
          metadata: { incidentEventId: eventId },
          now,
          organizationId,
          requestId,
          targetId: input.incidentId,
          targetType: 'incident',
        }),
      ),
    );
  });
}

export async function changeIncidentStatus(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  input: Readonly<{ expectedVersion: number; incidentId: string; status: IncidentStatus }>,
  requestId: string,
  now = new Date(),
): Promise<void> {
  await database.db.transaction(async (transaction) => {
    await authorizeTenantMutation(transaction, context, organizationId, 'incidents:manage', now);
    const incident = await lockIncident(transaction, organizationId, input.incidentId);
    requireVersion(incident.version, input.expectedVersion);
    if (!statusTransitionAllowed(incident.status, input.status)) throw new DomainError('conflict');
    await transaction
      .update(incidents)
      .set({
        resolvedAt: input.status === 'resolved' ? now : null,
        status: input.status,
        updatedAt: now,
        version: incident.version + 1,
      })
      .where(and(eq(incidents.organizationId, organizationId), eq(incidents.id, input.incidentId)));
    await appendIncidentEvent(transaction, {
      actorUserId: context.userId,
      eventType: 'status_changed',
      incidentId: input.incidentId,
      newStatus: input.status,
      now,
      organizationId,
      previousStatus: incident.status,
    });
    await transaction.insert(auditEvents).values(
      auditEventRow(
        createAuditEvent({
          actorType: 'user',
          actorUserId: context.userId,
          eventType: 'incident.status_changed',
          metadata: { newStatus: input.status, previousStatus: incident.status },
          now,
          organizationId,
          requestId,
          targetId: input.incidentId,
          targetType: 'incident',
        }),
      ),
    );
  });
}

export async function changeIncidentSeverity(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  input: Readonly<{ expectedVersion: number; incidentId: string; severity: IncidentSeverity }>,
  requestId: string,
  now = new Date(),
): Promise<void> {
  await database.db.transaction(async (transaction) => {
    await authorizeTenantMutation(transaction, context, organizationId, 'incidents:manage', now);
    const incident = await lockIncident(transaction, organizationId, input.incidentId);
    requireVersion(incident.version, input.expectedVersion);
    if (incident.severity === input.severity) throw new DomainError('conflict');
    await transaction
      .update(incidents)
      .set({ severity: input.severity, updatedAt: now, version: incident.version + 1 })
      .where(and(eq(incidents.organizationId, organizationId), eq(incidents.id, input.incidentId)));
    await appendIncidentEvent(transaction, {
      actorUserId: context.userId,
      eventType: 'severity_changed',
      incidentId: input.incidentId,
      newSeverity: input.severity,
      now,
      organizationId,
      previousSeverity: incident.severity,
    });
    await transaction.insert(auditEvents).values(
      auditEventRow(
        createAuditEvent({
          actorType: 'user',
          actorUserId: context.userId,
          eventType: 'incident.severity_changed',
          metadata: { newSeverity: input.severity, previousSeverity: incident.severity },
          now,
          organizationId,
          requestId,
          targetId: input.incidentId,
          targetType: 'incident',
        }),
      ),
    );
  });
}

export async function linkIncidentAction(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  input: Readonly<{
    authorizationRequestId: string;
    expectedVersion: number;
    incidentId: string;
  }>,
  requestId: string,
  now = new Date(),
): Promise<void> {
  try {
    await database.db.transaction(async (transaction) => {
      await authorizeTenantMutation(transaction, context, organizationId, 'incidents:manage', now);
      const incident = await lockIncident(transaction, organizationId, input.incidentId);
      requireVersion(incident.version, input.expectedVersion);
      const action = await transaction.execute<{ environmentId: string }>(
        sql`select ${authorizationRequests.environmentId} as "environmentId" from ${authorizationRequests} where ${authorizationRequests.organizationId} = ${organizationId} and ${authorizationRequests.id} = ${input.authorizationRequestId} for share`,
      );
      const actionRow = action.rows[0];
      if (
        actionRow === undefined ||
        (incident.environmentId !== null && incident.environmentId !== actionRow.environmentId)
      ) {
        throw new DomainError('not_found');
      }
      const count = await transaction.execute<{ count: string }>(
        sql`select count(*)::text as "count" from ${incidentActionLinks} where ${incidentActionLinks.organizationId} = ${organizationId} and ${incidentActionLinks.incidentId} = ${input.incidentId}`,
      );
      if (Number(count.rows[0]?.count ?? '0') >= INCIDENT_ACTION_LIMIT) {
        throw new DomainError('conflict');
      }
      await transaction.insert(incidentActionLinks).values({
        authorizationRequestId: input.authorizationRequestId,
        incidentId: input.incidentId,
        linkedAt: now,
        linkedByUserId: context.userId,
        organizationId,
      });
      const eventId = await appendIncidentEvent(transaction, {
        actorUserId: context.userId,
        authorizationRequestId: input.authorizationRequestId,
        eventType: 'action_linked',
        incidentId: input.incidentId,
        now,
        organizationId,
      });
      await updateIncidentVersion(
        transaction,
        organizationId,
        input.incidentId,
        incident.version,
        now,
      );
      await transaction.insert(auditEvents).values(
        auditEventRow(
          createAuditEvent({
            actorType: 'user',
            actorUserId: context.userId,
            eventType: 'incident.action_linked',
            metadata: {
              governedActionId: input.authorizationRequestId,
              incidentEventId: eventId,
            },
            now,
            organizationId,
            requestId,
            targetId: input.incidentId,
            targetType: 'incident',
          }),
        ),
      );
    });
  } catch (error) {
    if (hasDatabaseErrorCode(error, '23505')) throw new DomainError('conflict');
    throw error;
  }
}
