import { randomUUID } from 'node:crypto';

import { and, asc, eq, isNull, sql } from 'drizzle-orm';

import { canGrantRole, canManageRole } from '@bastion/auth';
import { DomainError, type MembershipStatus, type Role } from '@bastion/shared';

import { auditEventRow, createAuditEvent } from './audit-writer.js';
import type { SessionContext } from './domain.js';
import { hasDatabaseErrorCode } from './domain.js';
import type { DatabaseRuntime } from './index.js';
import { auditEvents, organizationMemberships, users, userSessions } from './schema.js';
import { authorizeTenantMutation, authorizeTenantRead } from './tenant-access.js';

export type OrganizationMember = Readonly<{
  displayName: string;
  id: string;
  normalizedEmail: string;
  role: Role;
  status: MembershipStatus;
  userId: string;
}>;

export async function listOrganizationMembers(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
): Promise<readonly OrganizationMember[]> {
  return database.db.transaction(async (transaction) => {
    await authorizeTenantRead(transaction, context, organizationId, 'members:view');
    return transaction
      .select({
        displayName: users.displayName,
        id: organizationMemberships.id,
        normalizedEmail: users.normalizedEmail,
        role: organizationMemberships.role,
        status: organizationMemberships.status,
        userId: users.id,
      })
      .from(organizationMemberships)
      .innerJoin(users, eq(users.id, organizationMemberships.userId))
      .where(eq(organizationMemberships.organizationId, organizationId))
      .orderBy(asc(users.displayName), asc(organizationMemberships.id));
  });
}

export async function listMembershipCandidates(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  developmentIdentityAdministrationEnabled: boolean,
): Promise<readonly Readonly<{ displayName: string; id: string }>[]> {
  if (!developmentIdentityAdministrationEnabled) {
    throw new DomainError('development_auth_unavailable');
  }
  return database.db.transaction(async (transaction) => {
    await authorizeTenantRead(transaction, context, organizationId, 'members:add');
    return transaction
      .select({ displayName: users.displayName, id: users.id })
      .from(users)
      .where(
        and(
          eq(users.identityProvider, 'development'),
          eq(users.status, 'active'),
          sql`not exists (select 1 from ${organizationMemberships} where ${organizationMemberships.organizationId} = ${organizationId} and ${organizationMemberships.userId} = ${users.id})`,
        ),
      )
      .orderBy(asc(users.displayName), asc(users.id));
  });
}

async function assertOwnerCanChange(
  transaction: Parameters<Parameters<DatabaseRuntime['db']['transaction']>[0]>[0],
  organizationId: string,
): Promise<void> {
  const result = await transaction.execute<{ ownerCount: number }>(
    sql`select count(*)::int as "ownerCount" from ${organizationMemberships} where ${organizationMemberships.organizationId} = ${organizationId} and ${organizationMemberships.status} = 'active' and ${organizationMemberships.role} = 'owner'`,
  );
  if ((result.rows[0]?.ownerCount ?? 0) <= 1) throw new DomainError('last_owner');
}

export async function addOrganizationMember(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  input: Readonly<{ role: Role; userId: string }>,
  requestId: string,
  developmentIdentityAdministrationEnabled: boolean,
  now: Date = new Date(),
): Promise<string> {
  if (!developmentIdentityAdministrationEnabled) {
    throw new DomainError('development_auth_unavailable');
  }
  try {
    return await database.db.transaction(async (transaction) => {
      const { actorRole } = await authorizeTenantMutation(
        transaction,
        context,
        organizationId,
        'members:add',
        now,
      );
      if (!canGrantRole(actorRole, input.role)) throw new DomainError('forbidden');
      const target = await transaction.execute<{ id: string }>(
        sql`select ${users.id} as "id" from ${users} where ${users.id} = ${input.userId} and ${users.status} = 'active' and ${users.identityProvider} = 'development' for update`,
      );
      if (target.rows.length !== 1) throw new DomainError('not_found');
      const existing = await transaction.execute<{ status: string }>(
        sql`select ${organizationMemberships.status} as "status" from ${organizationMemberships} where ${organizationMemberships.organizationId} = ${organizationId} and ${organizationMemberships.userId} = ${input.userId} for update`,
      );
      if (existing.rows.length !== 0) throw new DomainError('conflict');

      const membershipId = randomUUID();
      await transaction.insert(organizationMemberships).values({
        createdAt: now,
        createdByUserId: context.userId,
        id: membershipId,
        organizationId,
        role: input.role,
        status: 'active',
        updatedAt: now,
        userId: input.userId,
      });
      await transaction.insert(auditEvents).values(
        auditEventRow(
          createAuditEvent({
            actorType: 'user',
            actorUserId: context.userId,
            eventType: 'membership.added',
            metadata: { role: input.role },
            now,
            organizationId,
            requestId,
            targetId: membershipId,
            targetType: 'membership',
          }),
        ),
      );
      return membershipId;
    });
  } catch (error) {
    if (hasDatabaseErrorCode(error, '23505')) throw new DomainError('conflict');
    throw error;
  }
}

export async function updateOrganizationMemberRole(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  input: Readonly<{ membershipId: string; role: Role }>,
  requestId: string,
  now: Date = new Date(),
): Promise<void> {
  await database.db.transaction(async (transaction) => {
    const { actorRole } = await authorizeTenantMutation(
      transaction,
      context,
      organizationId,
      'members:change_role',
      now,
    );
    const current = await transaction.execute<{ role: Role; status: MembershipStatus }>(
      sql`select ${organizationMemberships.role} as "role", ${organizationMemberships.status} as "status" from ${organizationMemberships} where ${organizationMemberships.organizationId} = ${organizationId} and ${organizationMemberships.id} = ${input.membershipId} for update`,
    );
    const target = current.rows[0];
    if (target === undefined) throw new DomainError('not_found');
    if (!canManageRole(actorRole, target.role) || !canGrantRole(actorRole, input.role)) {
      throw new DomainError('forbidden');
    }
    if (target.role === input.role) return;
    if (target.role === 'owner' && target.status === 'active') {
      await assertOwnerCanChange(transaction, organizationId);
    }
    await transaction
      .update(organizationMemberships)
      .set({ role: input.role, updatedAt: now })
      .where(
        and(
          eq(organizationMemberships.organizationId, organizationId),
          eq(organizationMemberships.id, input.membershipId),
        ),
      );
    await transaction.insert(auditEvents).values(
      auditEventRow(
        createAuditEvent({
          actorType: 'user',
          actorUserId: context.userId,
          eventType: 'membership.role_changed',
          metadata: { currentRole: input.role, previousRole: target.role },
          now,
          organizationId,
          requestId,
          targetId: input.membershipId,
          targetType: 'membership',
        }),
      ),
    );
  });
}

export async function updateOrganizationMemberStatus(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  input: Readonly<{ membershipId: string; status: MembershipStatus }>,
  requestId: string,
  now: Date = new Date(),
): Promise<void> {
  await database.db.transaction(async (transaction) => {
    const { actorRole } = await authorizeTenantMutation(
      transaction,
      context,
      organizationId,
      'members:change_status',
      now,
    );
    const current = await transaction.execute<{
      role: Role;
      status: MembershipStatus;
      userId: string;
    }>(
      sql`select ${organizationMemberships.role} as "role", ${organizationMemberships.status} as "status", ${organizationMemberships.userId} as "userId" from ${organizationMemberships} where ${organizationMemberships.organizationId} = ${organizationId} and ${organizationMemberships.id} = ${input.membershipId} for update`,
    );
    const target = current.rows[0];
    if (target === undefined) throw new DomainError('not_found');
    if (!canManageRole(actorRole, target.role)) throw new DomainError('forbidden');
    if (target.status === input.status) return;
    if (target.role === 'owner' && target.status === 'active' && input.status === 'inactive') {
      await assertOwnerCanChange(transaction, organizationId);
    }

    await transaction
      .update(organizationMemberships)
      .set({ status: input.status, updatedAt: now })
      .where(
        and(
          eq(organizationMemberships.organizationId, organizationId),
          eq(organizationMemberships.id, input.membershipId),
        ),
      );
    if (input.status === 'inactive') {
      await transaction
        .update(userSessions)
        .set({ activeOrganizationId: null })
        .where(
          and(
            eq(userSessions.userId, target.userId),
            eq(userSessions.activeOrganizationId, organizationId),
            isNull(userSessions.revokedAt),
          ),
        );
    }
    await transaction.insert(auditEvents).values(
      auditEventRow(
        createAuditEvent({
          actorType: 'user',
          actorUserId: context.userId,
          eventType:
            input.status === 'active' ? 'membership.reactivated' : 'membership.deactivated',
          metadata: { previousStatus: target.status, role: target.role },
          now,
          organizationId,
          requestId,
          targetId: input.membershipId,
          targetType: 'membership',
        }),
      ),
    );
  });
}
