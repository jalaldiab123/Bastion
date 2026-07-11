import { randomUUID } from 'node:crypto';

import { and, asc, eq } from 'drizzle-orm';

import { DomainError, type EnvironmentStatus, type EnvironmentType } from '@bastion/shared';

import { auditEventRow, createAuditEvent } from './audit-writer.js';
import type { SessionContext } from './domain.js';
import { hasDatabaseErrorCode } from './domain.js';
import type { DatabaseRuntime } from './index.js';
import { auditEvents, environments } from './schema.js';
import { authorizeTenantMutation, authorizeTenantRead } from './tenant-access.js';

export type OrganizationEnvironment = Readonly<{
  id: string;
  key: string;
  name: string;
  status: EnvironmentStatus;
  type: EnvironmentType;
}>;

export async function listOrganizationEnvironments(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
): Promise<readonly OrganizationEnvironment[]> {
  return database.db.transaction(async (transaction) => {
    await authorizeTenantRead(transaction, context, organizationId, 'environments:view');
    return transaction
      .select({
        id: environments.id,
        key: environments.key,
        name: environments.name,
        status: environments.status,
        type: environments.type,
      })
      .from(environments)
      .where(eq(environments.organizationId, organizationId))
      .orderBy(asc(environments.name), asc(environments.id));
  });
}

export async function createOrganizationEnvironment(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  input: Readonly<{ key: string; name: string; type: EnvironmentType }>,
  requestId: string,
  now: Date = new Date(),
): Promise<string> {
  try {
    return await database.db.transaction(async (transaction) => {
      await authorizeTenantMutation(
        transaction,
        context,
        organizationId,
        'environments:create',
        now,
      );
      const environmentId = randomUUID();
      await transaction.insert(environments).values({
        createdAt: now,
        createdByUserId: context.userId,
        id: environmentId,
        key: input.key,
        name: input.name,
        organizationId,
        status: 'active',
        type: input.type,
        updatedAt: now,
      });
      await transaction.insert(auditEvents).values(
        auditEventRow(
          createAuditEvent({
            actorType: 'user',
            actorUserId: context.userId,
            eventType: 'environment.created',
            metadata: { environmentType: input.type },
            now,
            organizationId,
            requestId,
            targetId: environmentId,
            targetType: 'environment',
          }),
        ),
      );
      return environmentId;
    });
  } catch (error) {
    if (hasDatabaseErrorCode(error, '23505')) throw new DomainError('conflict');
    throw error;
  }
}

export async function updateOrganizationEnvironment(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  input: Readonly<{ environmentId: string; name: string }>,
  requestId: string,
  now: Date = new Date(),
): Promise<void> {
  try {
    await database.db.transaction(async (transaction) => {
      await authorizeTenantMutation(
        transaction,
        context,
        organizationId,
        'environments:update',
        now,
      );
      const [current] = await transaction
        .select({ name: environments.name })
        .from(environments)
        .where(
          and(
            eq(environments.organizationId, organizationId),
            eq(environments.id, input.environmentId),
          ),
        )
        .limit(1);
      if (current === undefined) throw new DomainError('not_found');
      if (current.name === input.name) return;
      await transaction
        .update(environments)
        .set({ name: input.name, updatedAt: now })
        .where(
          and(
            eq(environments.organizationId, organizationId),
            eq(environments.id, input.environmentId),
          ),
        );
      await transaction.insert(auditEvents).values(
        auditEventRow(
          createAuditEvent({
            actorType: 'user',
            actorUserId: context.userId,
            eventType: 'environment.updated',
            metadata: { changedField: 'display_name' },
            now,
            organizationId,
            requestId,
            targetId: input.environmentId,
            targetType: 'environment',
          }),
        ),
      );
    });
  } catch (error) {
    if (hasDatabaseErrorCode(error, '23505')) throw new DomainError('conflict');
    throw error;
  }
}

export async function updateOrganizationEnvironmentStatus(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  input: Readonly<{ environmentId: string; status: EnvironmentStatus }>,
  requestId: string,
  now: Date = new Date(),
): Promise<void> {
  await database.db.transaction(async (transaction) => {
    await authorizeTenantMutation(
      transaction,
      context,
      organizationId,
      'environments:change_status',
      now,
    );
    const [current] = await transaction
      .select({ status: environments.status, type: environments.type })
      .from(environments)
      .where(
        and(
          eq(environments.organizationId, organizationId),
          eq(environments.id, input.environmentId),
        ),
      )
      .limit(1);
    if (current === undefined) throw new DomainError('not_found');
    if (current.status === input.status) return;
    await transaction
      .update(environments)
      .set({ status: input.status, updatedAt: now })
      .where(
        and(
          eq(environments.organizationId, organizationId),
          eq(environments.id, input.environmentId),
        ),
      );
    await transaction.insert(auditEvents).values(
      auditEventRow(
        createAuditEvent({
          actorType: 'user',
          actorUserId: context.userId,
          eventType: input.status === 'active' ? 'environment.reactivated' : 'environment.disabled',
          metadata: { environmentType: current.type, previousStatus: current.status },
          now,
          organizationId,
          requestId,
          targetId: input.environmentId,
          targetType: 'environment',
        }),
      ),
    );
  });
}
