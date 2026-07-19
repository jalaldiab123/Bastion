import { sql } from 'drizzle-orm';

import { isRole, requirePermission, type ControlPlanePermission } from '@bastion/auth';
import { DomainError, type Role } from '@bastion/shared';

import type { SessionContext } from './domain.js';
import type { DatabaseRuntime } from './index.js';
import { organizationMemberships, organizations, users, userSessions } from './schema.js';

export type TenantTransaction = Parameters<Parameters<DatabaseRuntime['db']['transaction']>[0]>[0];

export type AuthorizedTenant = Readonly<{
  actorRole: Role;
  organizationId: string;
}>;

type LockedHumanSession = Readonly<{
  expiresAt: Date | string;
  idleExpiresAt: Date | string;
  revokedAt: Date | null;
}>;

async function databaseNow(transaction: TenantTransaction): Promise<Date> {
  const result = await transaction.execute<{ now: Date }>(sql`select clock_timestamp() as "now"`);
  const value = result.rows[0]?.now;
  const now = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(now.getTime())) throw new Error('database time unavailable');
  return now;
}

function requireCurrentSession(session: LockedHumanSession | undefined, now: Date): void {
  const expiresAt =
    session === undefined
      ? null
      : session.expiresAt instanceof Date
        ? session.expiresAt
        : new Date(session.expiresAt);
  const idleExpiresAt =
    session === undefined
      ? null
      : session.idleExpiresAt instanceof Date
        ? session.idleExpiresAt
        : new Date(session.idleExpiresAt);
  if (
    session === undefined ||
    session.revokedAt !== null ||
    expiresAt === null ||
    idleExpiresAt === null ||
    !Number.isFinite(expiresAt.getTime()) ||
    !Number.isFinite(idleExpiresAt.getTime()) ||
    expiresAt <= now ||
    idleExpiresAt <= now
  ) {
    throw new DomainError('unauthenticated');
  }
}

function requireActiveOrganizationContext(context: SessionContext, organizationId: string): void {
  if (context.activeOrganization?.id !== organizationId || context.role === undefined) {
    throw new DomainError('not_found');
  }
}

export async function authorizeTenantRead(
  transaction: TenantTransaction,
  context: SessionContext,
  organizationId: string,
  permission: ControlPlanePermission,
  _now: Date = new Date(),
): Promise<AuthorizedTenant> {
  void _now;
  requireActiveOrganizationContext(context, organizationId);
  const scope = await transaction.execute<{ role: string }>(
    sql`select ${organizationMemberships.role} as "role" from ${organizations} inner join ${organizationMemberships} on ${organizationMemberships.organizationId} = ${organizations.id} and ${organizationMemberships.userId} = ${context.userId} and ${organizationMemberships.status} = 'active' where ${organizations.id} = ${organizationId} and ${organizations.status} = 'active' for share of ${organizations}, ${organizationMemberships}`,
  );
  const actorRole = scope.rows[0]?.role;
  if (actorRole === undefined || !isRole(actorRole)) throw new DomainError('not_found');
  const activeSession = await transaction.execute<LockedHumanSession>(
    sql`select ${userSessions.expiresAt} as "expiresAt", ${userSessions.idleExpiresAt} as "idleExpiresAt", ${userSessions.revokedAt} as "revokedAt" from ${users} inner join ${userSessions} on ${userSessions.userId} = ${users.id} where ${users.id} = ${context.userId} and ${users.status} = 'active' and ${userSessions.id} = ${context.sessionId} and ${userSessions.activeOrganizationId} = ${organizationId} for share of ${users}, ${userSessions}`,
  );
  requireCurrentSession(activeSession.rows[0], await databaseNow(transaction));
  requirePermission(actorRole, permission);
  return { actorRole, organizationId };
}

export async function authorizeTenantMutation(
  transaction: TenantTransaction,
  context: SessionContext,
  organizationId: string,
  permission: ControlPlanePermission,
  _now: Date,
): Promise<AuthorizedTenant> {
  void _now;
  requireActiveOrganizationContext(context, organizationId);

  // The organization row is the common serialization point for every tenant mutation.
  const scope = await transaction.execute<{ id: string; role: string }>(
    sql`select ${organizations.id} as "id", ${organizationMemberships.role} as "role" from ${organizations} inner join ${organizationMemberships} on ${organizationMemberships.organizationId} = ${organizations.id} and ${organizationMemberships.userId} = ${context.userId} and ${organizationMemberships.status} = 'active' where ${organizations.id} = ${organizationId} and ${organizations.status} = 'active' for update of ${organizations}, ${organizationMemberships}`,
  );
  const actorRole = scope.rows[0]?.role;
  if (actorRole === undefined || !isRole(actorRole)) throw new DomainError('not_found');

  const user = await transaction.execute<{ id: string }>(
    sql`select ${users.id} as "id" from ${users} where ${users.id} = ${context.userId} and ${users.status} = 'active' for update`,
  );
  if (user.rows.length !== 1) throw new DomainError('unauthenticated');

  const session = await transaction.execute<LockedHumanSession>(
    sql`select ${userSessions.expiresAt} as "expiresAt", ${userSessions.idleExpiresAt} as "idleExpiresAt", ${userSessions.revokedAt} as "revokedAt" from ${userSessions} where ${userSessions.id} = ${context.sessionId} and ${userSessions.userId} = ${context.userId} and ${userSessions.activeOrganizationId} = ${organizationId} for update`,
  );
  requireCurrentSession(session.rows[0], await databaseNow(transaction));

  requirePermission(actorRole, permission);
  return { actorRole, organizationId };
}
