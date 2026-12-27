import { randomUUID } from 'node:crypto';

import { and, asc, eq, isNull, sql } from 'drizzle-orm';

import { AGENT_CREDENTIAL_VERIFIER_VERSION, issueAgentCredentialToken } from '@bastion/auth';
import {
  createAgentInputSchema,
  DomainError,
  issueAgentCredentialInputSchema,
  updateAgentInputSchema,
  type AgentCredentialScope,
  type AgentStatus,
} from '@bastion/shared';

import { auditEventRow, createAuditEvent } from './audit-writer.js';
import type { SessionContext } from './domain.js';
import { hasDatabaseErrorCode } from './domain.js';
import type { DatabaseRuntime } from './index.js';
import { agentCredentials, agents, auditEvents, environments } from './schema.js';
import {
  authorizeTenantMutation,
  authorizeTenantRead,
  type TenantTransaction,
} from './tenant-access.js';

export const MAX_AGENT_CREDENTIAL_LIFETIME_MILLISECONDS = 365 * 24 * 60 * 60 * 1_000;

export type OrganizationAgent = Readonly<{
  createdAt: Date;
  description: string | null;
  disabledAt: Date | null;
  displayName: string;
  environmentId: string;
  environmentKey: string;
  environmentName: string;
  id: string;
  key: string;
  status: AgentStatus;
  updatedAt: Date;
}>;

export type AgentCredentialMetadata = Readonly<{
  createdAt: Date;
  credentialScope: AgentCredentialScope;
  expiresAt: Date | null;
  id: string;
  label: string;
  lastUsedAt: Date | null;
  publicPrefix: string;
  revokedAt: Date | null;
}>;

export type IssuedAgentCredentialResult = Readonly<{
  credential: AgentCredentialMetadata;
  rawToken: string;
}>;

function invalidInput(): never {
  throw new DomainError('invalid_input');
}

async function lockAgentForMutation(
  transaction: TenantTransaction,
  organizationId: string,
  agentId: string,
): Promise<
  Readonly<{
    description: string | null;
    displayName: string;
    environmentId: string;
    status: AgentStatus;
  }>
> {
  const candidate = await transaction.execute<{ environmentId: string }>(
    sql`select ${agents.environmentId} as "environmentId" from ${agents} where ${agents.organizationId} = ${organizationId} and ${agents.id} = ${agentId}`,
  );
  const environmentId = candidate.rows[0]?.environmentId;
  if (environmentId === undefined) throw new DomainError('not_found');

  await transaction.execute(
    sql`select ${environments.id} from ${environments} where ${environments.organizationId} = ${organizationId} and ${environments.id} = ${environmentId} for update`,
  );
  const result = await transaction.execute<{
    description: string | null;
    displayName: string;
    environmentId: string;
    status: AgentStatus;
  }>(
    sql`select ${agents.description} as "description", ${agents.displayName} as "displayName", ${agents.environmentId} as "environmentId", ${agents.status} as "status" from ${agents} where ${agents.organizationId} = ${organizationId} and ${agents.id} = ${agentId} for update`,
  );
  const agent = result.rows[0];
  if (agent === undefined) throw new DomainError('not_found');
  return agent;
}

export async function listAgents(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
): Promise<readonly OrganizationAgent[]> {
  return database.db.transaction(async (transaction) => {
    await authorizeTenantRead(transaction, context, organizationId, 'agents:view');
    return transaction
      .select({
        createdAt: agents.createdAt,
        description: agents.description,
        disabledAt: agents.disabledAt,
        displayName: agents.displayName,
        environmentId: agents.environmentId,
        environmentKey: environments.key,
        environmentName: environments.name,
        id: agents.id,
        key: agents.key,
        status: agents.status,
        updatedAt: agents.updatedAt,
      })
      .from(agents)
      .innerJoin(
        environments,
        and(
          eq(environments.organizationId, organizationId),
          eq(environments.id, agents.environmentId),
        ),
      )
      .where(eq(agents.organizationId, organizationId))
      .orderBy(asc(environments.name), asc(agents.displayName), asc(agents.id));
  });
}

export async function getAgent(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  agentId: string,
): Promise<OrganizationAgent> {
  return database.db.transaction(async (transaction) => {
    await authorizeTenantRead(transaction, context, organizationId, 'agents:view');
    const [agent] = await transaction
      .select({
        createdAt: agents.createdAt,
        description: agents.description,
        disabledAt: agents.disabledAt,
        displayName: agents.displayName,
        environmentId: agents.environmentId,
        environmentKey: environments.key,
        environmentName: environments.name,
        id: agents.id,
        key: agents.key,
        status: agents.status,
        updatedAt: agents.updatedAt,
      })
      .from(agents)
      .innerJoin(
        environments,
        and(
          eq(environments.organizationId, organizationId),
          eq(environments.id, agents.environmentId),
        ),
      )
      .where(and(eq(agents.organizationId, organizationId), eq(agents.id, agentId)))
      .limit(1);
    if (agent === undefined) throw new DomainError('not_found');
    return agent;
  });
}

export async function createAgent(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  rawInput: Readonly<{
    description: string | null;
    displayName: string;
    environmentId: string;
    key: string;
  }>,
  requestId: string,
  now: Date = new Date(),
): Promise<string> {
  const parsed = createAgentInputSchema.safeParse(rawInput);
  if (!parsed.success) return invalidInput();
  const input = parsed.data;
  try {
    return await database.db.transaction(async (transaction) => {
      await authorizeTenantMutation(transaction, context, organizationId, 'agents:create', now);
      const environment = await transaction.execute<{ id: string }>(
        sql`select ${environments.id} as "id" from ${environments} where ${environments.organizationId} = ${organizationId} and ${environments.id} = ${input.environmentId} and ${environments.status} = 'active' for update`,
      );
      if (environment.rows.length !== 1) throw new DomainError('not_found');

      const agentId = randomUUID();
      await transaction.insert(agents).values({
        createdAt: now,
        createdByUserId: context.userId,
        description: input.description,
        disabledAt: null,
        displayName: input.displayName,
        environmentId: input.environmentId,
        id: agentId,
        key: input.key,
        organizationId,
        status: 'active',
        updatedAt: now,
      });
      await transaction.insert(auditEvents).values(
        auditEventRow(
          createAuditEvent({
            actorType: 'user',
            actorUserId: context.userId,
            eventType: 'agent.created',
            metadata: { environmentId: input.environmentId },
            now,
            organizationId,
            requestId,
            targetId: agentId,
            targetType: 'agent',
          }),
        ),
      );
      return agentId;
    });
  } catch (error) {
    if (hasDatabaseErrorCode(error, '23505')) throw new DomainError('conflict');
    throw error;
  }
}

export async function updateAgent(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  rawInput: Readonly<{ agentId: string; description: string | null; displayName: string }>,
  requestId: string,
  now: Date = new Date(),
): Promise<void> {
  const parsed = updateAgentInputSchema.safeParse(rawInput);
  if (!parsed.success) return invalidInput();
  const input = parsed.data;
  await database.db.transaction(async (transaction) => {
    await authorizeTenantMutation(transaction, context, organizationId, 'agents:update', now);
    const current = await lockAgentForMutation(transaction, organizationId, input.agentId);
    const displayNameChanged = current.displayName !== input.displayName;
    const descriptionChanged = current.description !== input.description;
    if (!displayNameChanged && !descriptionChanged) return;

    await transaction
      .update(agents)
      .set({ description: input.description, displayName: input.displayName, updatedAt: now })
      .where(and(eq(agents.organizationId, organizationId), eq(agents.id, input.agentId)));
    await transaction.insert(auditEvents).values(
      auditEventRow(
        createAuditEvent({
          actorType: 'user',
          actorUserId: context.userId,
          eventType: 'agent.updated',
          metadata: { descriptionChanged, displayNameChanged },
          now,
          organizationId,
          requestId,
          targetId: input.agentId,
          targetType: 'agent',
        }),
      ),
    );
  });
}

export async function disableAgent(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  agentId: string,
  requestId: string,
  now: Date = new Date(),
): Promise<void> {
  await database.db.transaction(async (transaction) => {
    await authorizeTenantMutation(transaction, context, organizationId, 'agents:disable', now);
    const current = await lockAgentForMutation(transaction, organizationId, agentId);
    if (current.status === 'disabled') return;

    const revoked = await transaction
      .update(agentCredentials)
      .set({ revokedAt: now, revokedByUserId: context.userId })
      .where(
        and(
          eq(agentCredentials.organizationId, organizationId),
          eq(agentCredentials.agentId, agentId),
          isNull(agentCredentials.revokedAt),
        ),
      )
      .returning({ id: agentCredentials.id });
    await transaction
      .update(agents)
      .set({ disabledAt: now, status: 'disabled', updatedAt: now })
      .where(and(eq(agents.organizationId, organizationId), eq(agents.id, agentId)));
    await transaction.insert(auditEvents).values(
      auditEventRow(
        createAuditEvent({
          actorType: 'user',
          actorUserId: context.userId,
          eventType: 'agent.disabled',
          metadata: { previousStatus: current.status, revokedCount: revoked.length },
          now,
          organizationId,
          requestId,
          targetId: agentId,
          targetType: 'agent',
        }),
      ),
    );
  });
}

export async function reactivateAgent(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  agentId: string,
  requestId: string,
  now: Date = new Date(),
): Promise<void> {
  await database.db.transaction(async (transaction) => {
    await authorizeTenantMutation(transaction, context, organizationId, 'agents:reactivate', now);
    const current = await lockAgentForMutation(transaction, organizationId, agentId);
    if (current.status === 'active') return;
    const environment = await transaction.execute<{ id: string }>(
      sql`select ${environments.id} as "id" from ${environments} where ${environments.organizationId} = ${organizationId} and ${environments.id} = ${current.environmentId} and ${environments.status} = 'active' for update`,
    );
    if (environment.rows.length !== 1) throw new DomainError('not_found');

    await transaction
      .update(agents)
      .set({ disabledAt: null, status: 'active', updatedAt: now })
      .where(and(eq(agents.organizationId, organizationId), eq(agents.id, agentId)));
    await transaction.insert(auditEvents).values(
      auditEventRow(
        createAuditEvent({
          actorType: 'user',
          actorUserId: context.userId,
          eventType: 'agent.reactivated',
          metadata: { previousStatus: current.status },
          now,
          organizationId,
          requestId,
          targetId: agentId,
          targetType: 'agent',
        }),
      ),
    );
  });
}

export async function listAgentCredentials(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  agentId: string,
): Promise<readonly AgentCredentialMetadata[]> {
  return database.db.transaction(async (transaction) => {
    await authorizeTenantRead(transaction, context, organizationId, 'agent_credentials:view');
    const [agent] = await transaction
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.organizationId, organizationId), eq(agents.id, agentId)))
      .limit(1);
    if (agent === undefined) throw new DomainError('not_found');
    return transaction
      .select({
        createdAt: agentCredentials.createdAt,
        credentialScope: agentCredentials.credentialScope,
        expiresAt: agentCredentials.expiresAt,
        id: agentCredentials.id,
        label: agentCredentials.label,
        lastUsedAt: agentCredentials.lastUsedAt,
        publicPrefix: agentCredentials.publicPrefix,
        revokedAt: agentCredentials.revokedAt,
      })
      .from(agentCredentials)
      .where(
        and(
          eq(agentCredentials.organizationId, organizationId),
          eq(agentCredentials.agentId, agentId),
        ),
      )
      .orderBy(asc(agentCredentials.createdAt), asc(agentCredentials.id));
  });
}

export async function issueAgentCredential(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  rawInput: Readonly<{
    agentId: string;
    credentialScope?: AgentCredentialScope;
    expiresAt: Date | null;
    label: string;
  }>,
  requestId: string,
  now: Date = new Date(),
): Promise<IssuedAgentCredentialResult> {
  const parsed = issueAgentCredentialInputSchema.safeParse(rawInput);
  if (!parsed.success) return invalidInput();
  const input = parsed.data;
  if (
    input.expiresAt !== null &&
    (input.expiresAt <= now ||
      input.expiresAt.getTime() > now.getTime() + MAX_AGENT_CREDENTIAL_LIFETIME_MILLISECONDS)
  ) {
    return invalidInput();
  }
  const issued = issueAgentCredentialToken();
  try {
    return await database.db.transaction(async (transaction) => {
      await authorizeTenantMutation(
        transaction,
        context,
        organizationId,
        'agent_credentials:issue',
        now,
      );
      const agent = await lockAgentForMutation(transaction, organizationId, input.agentId);
      if (agent.status !== 'active') throw new DomainError('not_found');
      const environment = await transaction.execute<{ id: string }>(
        sql`select ${environments.id} as "id" from ${environments} where ${environments.organizationId} = ${organizationId} and ${environments.id} = ${agent.environmentId} and ${environments.status} = 'active' for update`,
      );
      if (environment.rows.length !== 1) throw new DomainError('not_found');

      await transaction.insert(agentCredentials).values({
        agentId: input.agentId,
        createdAt: now,
        credentialScope: input.credentialScope,
        createdByUserId: context.userId,
        expiresAt: input.expiresAt,
        id: issued.credentialId,
        label: input.label,
        lastUsedAt: null,
        organizationId,
        publicPrefix: issued.publicPrefix,
        revokedAt: null,
        revokedByUserId: null,
        verifier: issued.verifier,
        verifierVersion: AGENT_CREDENTIAL_VERIFIER_VERSION,
      });
      await transaction.insert(auditEvents).values(
        auditEventRow(
          createAuditEvent({
            actorType: 'user',
            actorUserId: context.userId,
            eventType: 'agent.credential_issued',
            metadata: {
              agentId: input.agentId,
              expiresAt: input.expiresAt?.toISOString() ?? null,
              publicPrefix: issued.publicPrefix,
            },
            now,
            organizationId,
            requestId,
            targetId: issued.credentialId,
            targetType: 'agent_credential',
          }),
        ),
      );
      return {
        credential: {
          createdAt: now,
          credentialScope: input.credentialScope,
          expiresAt: input.expiresAt,
          id: issued.credentialId,
          label: input.label,
          lastUsedAt: null,
          publicPrefix: issued.publicPrefix,
          revokedAt: null,
        },
        rawToken: issued.rawToken,
      };
    });
  } catch (error) {
    if (hasDatabaseErrorCode(error, '23505')) throw new DomainError('conflict');
    throw error;
  }
}

export async function revokeAgentCredential(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  agentId: string,
  credentialId: string,
  requestId: string,
  now: Date = new Date(),
): Promise<void> {
  await database.db.transaction(async (transaction) => {
    await authorizeTenantMutation(
      transaction,
      context,
      organizationId,
      'agent_credentials:revoke',
      now,
    );
    await lockAgentForMutation(transaction, organizationId, agentId);
    const credential = await transaction.execute<{ publicPrefix: string; revokedAt: Date | null }>(
      sql`select ${agentCredentials.publicPrefix} as "publicPrefix", ${agentCredentials.revokedAt} as "revokedAt" from ${agentCredentials} where ${agentCredentials.organizationId} = ${organizationId} and ${agentCredentials.agentId} = ${agentId} and ${agentCredentials.id} = ${credentialId} for update`,
    );
    const current = credential.rows[0];
    if (current === undefined) throw new DomainError('not_found');
    if (current.revokedAt !== null) return;

    await transaction
      .update(agentCredentials)
      .set({ revokedAt: now, revokedByUserId: context.userId })
      .where(
        and(
          eq(agentCredentials.organizationId, organizationId),
          eq(agentCredentials.agentId, agentId),
          eq(agentCredentials.id, credentialId),
          isNull(agentCredentials.revokedAt),
        ),
      );
    await transaction.insert(auditEvents).values(
      auditEventRow(
        createAuditEvent({
          actorType: 'user',
          actorUserId: context.userId,
          eventType: 'agent.credential_revoked',
          metadata: { agentId, publicPrefix: current.publicPrefix },
          now,
          organizationId,
          requestId,
          targetId: credentialId,
          targetType: 'agent_credential',
        }),
      ),
    );
  });
}
