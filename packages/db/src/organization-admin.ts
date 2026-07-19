import { and, eq, sql } from 'drizzle-orm';

import { isRole, requirePermission } from '@bastion/auth';
import { DomainError } from '@bastion/shared';

import { auditEventRow, createAuditEvent } from './audit-writer.js';
import type { SessionContext } from './domain.js';
import type { DatabaseRuntime } from './index.js';
import {
  auditEvents,
  organizationMemberships,
  organizations,
  users,
  userSessions,
} from './schema.js';
import { authorizeTenantMutation } from './tenant-access.js';

export type OrganizationChoice = Readonly<{ id: string; name: string; slug: string }>;

function databaseDate(value: Date | string): Date {
  const parsed = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(parsed.getTime())) throw new Error('invalid database timestamp');
  return parsed;
}

export async function listAvailableOrganizations(
  database: DatabaseRuntime,
  context: SessionContext,
  _now: Date = new Date(),
): Promise<readonly OrganizationChoice[]> {
  void _now;
  return database.db.transaction(async (transaction) => {
    const activeSession = await transaction.execute<{
      expiresAt: Date | string;
      idleExpiresAt: Date | string;
      revokedAt: Date | null;
    }>(
      sql`select ${userSessions.expiresAt} as "expiresAt", ${userSessions.idleExpiresAt} as "idleExpiresAt", ${userSessions.revokedAt} as "revokedAt" from ${users} inner join ${userSessions} on ${userSessions.userId} = ${users.id} where ${users.id} = ${context.userId} and ${users.status} = 'active' and ${userSessions.id} = ${context.sessionId} for share of ${users}, ${userSessions}`,
    );
    const databaseTimestamp = (
      await transaction.execute<{ now: Date | string }>(sql`select clock_timestamp() as "now"`)
    ).rows[0]?.now;
    const session = activeSession.rows[0];
    const currentTime =
      databaseTimestamp === undefined ? undefined : databaseDate(databaseTimestamp);
    if (
      currentTime === undefined ||
      session === undefined ||
      session.revokedAt !== null ||
      databaseDate(session.expiresAt) <= currentTime ||
      databaseDate(session.idleExpiresAt) <= currentTime
    ) {
      throw new DomainError('unauthenticated');
    }
    return transaction
      .select({ id: organizations.id, name: organizations.name, slug: organizations.slug })
      .from(organizations)
      .innerJoin(
        organizationMemberships,
        and(
          eq(organizationMemberships.organizationId, organizations.id),
          eq(organizationMemberships.userId, context.userId),
          eq(organizationMemberships.status, 'active'),
        ),
      )
      .where(eq(organizations.status, 'active'))
      .orderBy(organizations.name, organizations.id);
  });
}

export async function switchActiveOrganization(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  requestId: string,
  _now: Date = new Date(),
): Promise<void> {
  void _now;
  await database.db.transaction(async (transaction) => {
    const scope = await transaction.execute<{ id: string; role: string }>(
      sql`select ${organizations.id} as "id", ${organizationMemberships.role} as "role" from ${organizations} inner join ${organizationMemberships} on ${organizationMemberships.organizationId} = ${organizations.id} and ${organizationMemberships.userId} = ${context.userId} and ${organizationMemberships.status} = 'active' where ${organizations.id} = ${organizationId} and ${organizations.status} = 'active' for update of ${organizations}, ${organizationMemberships}`,
    );
    const role = scope.rows[0]?.role;
    if (role === undefined || !isRole(role)) throw new DomainError('not_found');
    const user = await transaction.execute<{ id: string }>(
      sql`select ${users.id} as "id" from ${users} where ${users.id} = ${context.userId} and ${users.status} = 'active' for update`,
    );
    if (user.rows.length !== 1) throw new DomainError('unauthenticated');
    const session = await transaction.execute<{
      activeOrganizationId: string | null;
      expiresAt: Date | string;
      idleExpiresAt: Date | string;
      revokedAt: Date | null;
    }>(
      sql`select ${userSessions.activeOrganizationId} as "activeOrganizationId", ${userSessions.expiresAt} as "expiresAt", ${userSessions.idleExpiresAt} as "idleExpiresAt", ${userSessions.revokedAt} as "revokedAt" from ${userSessions} where ${userSessions.id} = ${context.sessionId} and ${userSessions.userId} = ${context.userId} for update`,
    );
    const databaseTimestamp = (
      await transaction.execute<{ now: Date | string }>(sql`select clock_timestamp() as "now"`)
    ).rows[0]?.now;
    const sessionRow = session.rows[0];
    const now = databaseTimestamp === undefined ? undefined : databaseDate(databaseTimestamp);
    if (
      now === undefined ||
      sessionRow === undefined ||
      sessionRow.revokedAt !== null ||
      databaseDate(sessionRow.expiresAt) <= now ||
      databaseDate(sessionRow.idleExpiresAt) <= now
    ) {
      throw new DomainError('unauthenticated');
    }
    requirePermission(role, 'organization:switch');
    if (sessionRow.activeOrganizationId === organizationId) return;

    await transaction
      .update(userSessions)
      .set({ activeOrganizationId: organizationId, lastUsedAt: now })
      .where(eq(userSessions.id, context.sessionId));
    await transaction.insert(auditEvents).values(
      auditEventRow(
        createAuditEvent({
          actorType: 'user',
          actorUserId: context.userId,
          eventType: 'session.active_organization_changed',
          now,
          organizationId,
          requestId,
          targetId: context.sessionId,
          targetType: 'session',
        }),
      ),
    );
  });
}

export async function updateOrganizationName(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  name: string,
  requestId: string,
  now: Date = new Date(),
): Promise<void> {
  await database.db.transaction(async (transaction) => {
    await authorizeTenantMutation(transaction, context, organizationId, 'organization:update', now);
    const [current] = await transaction
      .select({ name: organizations.name })
      .from(organizations)
      .where(eq(organizations.id, organizationId))
      .limit(1);
    if (current === undefined) throw new DomainError('not_found');
    if (current.name === name) return;
    await transaction
      .update(organizations)
      .set({ name, updatedAt: now })
      .where(eq(organizations.id, organizationId));
    await transaction.insert(auditEvents).values(
      auditEventRow(
        createAuditEvent({
          actorType: 'user',
          actorUserId: context.userId,
          eventType: 'organization.updated',
          metadata: { changedField: 'display_name' },
          now,
          organizationId,
          requestId,
          targetId: organizationId,
          targetType: 'organization',
        }),
      ),
    );
  });
}
