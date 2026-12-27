import { and, eq, isNull, lte, or, sql } from 'drizzle-orm';

import {
  AGENT_CREDENTIAL_VERIFIER_VERSION,
  parseAgentCredential,
  verifyAgentCredentialHash,
} from '@bastion/auth';
import type { AgentCredentialScope, AgentStatus } from '@bastion/shared';

import type { DatabaseRuntime } from './index.js';
import { agentCredentials, agents, environments, organizations } from './schema.js';
import type { TenantTransaction } from './tenant-access.js';

export const AGENT_CREDENTIAL_TOUCH_INTERVAL_MILLISECONDS = 5 * 60 * 1_000;

export type AgentIdentityContext = Readonly<{
  agentDisplayName: string;
  credentialScope: AgentCredentialScope;
  agentId: string;
  agentStatus: AgentStatus;
  credentialId: string;
  credentialPublicPrefix: string;
  environmentId: string;
  organizationId: string;
}>;

export type AgentAuthenticationResult =
  | Readonly<{ authenticated: false; reason: 'invalid_credential' | 'malformed_credential' }>
  | Readonly<{ authenticated: true; context: AgentIdentityContext }>;

const failed = (reason: 'invalid_credential' | 'malformed_credential'): AgentAuthenticationResult =>
  Object.freeze({ authenticated: false, reason });

export type AgentCredentialCandidate = Readonly<{
  agentId: string;
  credentialScope: AgentCredentialScope;
  credentialId: string;
  environmentId: string;
  organizationId: string;
}>;

export type LockedAgentCredential = Readonly<{
  context: AgentIdentityContext;
  expiresAt: Date | null;
}>;

class AgentAuthenticationRollback extends Error {}

function credentialExpiration(value: unknown): Date | null {
  if (value === null) return null;
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed;
  }
  throw new Error('Credential expiration is invalid');
}

export async function loadAgentCredentialCandidate(
  database: DatabaseRuntime,
  rawToken: string,
): Promise<AgentCredentialCandidate | null> {
  const parsed = parseAgentCredential(rawToken);
  if (parsed === null) {
    verifyAgentCredentialHash(rawToken);
    return null;
  }
  const [candidate] = await database.db
    .select({
      agentId: agentCredentials.agentId,
      credentialId: agentCredentials.id,
      credentialScope: agentCredentials.credentialScope,
      environmentId: agents.environmentId,
      organizationId: agentCredentials.organizationId,
      verifier: agentCredentials.verifier,
    })
    .from(agentCredentials)
    .innerJoin(
      agents,
      and(
        eq(agents.organizationId, agentCredentials.organizationId),
        eq(agents.id, agentCredentials.agentId),
      ),
    )
    .where(eq(agentCredentials.id, parsed.credentialId))
    .limit(1);
  if (!verifyAgentCredentialHash(rawToken, candidate?.verifier) || candidate === undefined) {
    return null;
  }
  return Object.freeze({
    agentId: candidate.agentId,
    credentialId: candidate.credentialId,
    credentialScope: candidate.credentialScope ?? 'agent',
    environmentId: candidate.environmentId,
    organizationId: candidate.organizationId,
  });
}

async function lockAgentCredential(
  transaction: TenantTransaction,
  candidate: AgentCredentialCandidate,
  rawToken: string,
): Promise<LockedAgentCredential | null> {
  const organization = await transaction.execute<{ id: string }>(
    sql`select ${organizations.id} as "id" from ${organizations} where ${organizations.id} = ${candidate.organizationId} and ${organizations.status} = 'active' for share`,
  );
  if (organization.rows.length !== 1) return null;
  const environment = await transaction.execute<{ id: string }>(
    sql`select ${environments.id} as "id" from ${environments} where ${environments.organizationId} = ${candidate.organizationId} and ${environments.id} = ${candidate.environmentId} and ${environments.status} = 'active' for share`,
  );
  if (environment.rows.length !== 1) return null;
  const agent = await transaction.execute<{
    displayName: string;
    id: string;
    status: AgentStatus;
  }>(
    sql`select ${agents.displayName} as "displayName", ${agents.id} as "id", ${agents.status} as "status" from ${agents} where ${agents.organizationId} = ${candidate.organizationId} and ${agents.environmentId} = ${candidate.environmentId} and ${agents.id} = ${candidate.agentId} and ${agents.status} = 'active' for share`,
  );
  const activeAgent = agent.rows[0];
  if (activeAgent === undefined) return null;
  const credential = await transaction.execute<{
    agentId: string;
    credentialScope: AgentCredentialScope;
    id: string;
    organizationId: string;
    publicPrefix: string;
    expiresAt: unknown;
    verifier: Buffer;
  }>(
    sql`select ${agentCredentials.agentId} as "agentId", ${agentCredentials.credentialScope} as "credentialScope", ${agentCredentials.id} as "id", ${agentCredentials.organizationId} as "organizationId", ${agentCredentials.publicPrefix} as "publicPrefix", ${agentCredentials.expiresAt} as "expiresAt", ${agentCredentials.verifier} as "verifier" from ${agentCredentials} where ${agentCredentials.id} = ${candidate.credentialId} and ${agentCredentials.organizationId} = ${candidate.organizationId} and ${agentCredentials.agentId} = ${candidate.agentId} and ${agentCredentials.verifierVersion} = ${AGENT_CREDENTIAL_VERIFIER_VERSION} and ${agentCredentials.revokedAt} is null for update`,
  );
  const activeCredential = credential.rows[0];
  if (
    activeCredential === undefined ||
    !verifyAgentCredentialHash(rawToken, activeCredential.verifier)
  ) {
    return null;
  }
  return Object.freeze({
    context: Object.freeze({
      agentDisplayName: activeAgent.displayName,
      agentId: activeAgent.id,
      credentialScope: activeCredential.credentialScope ?? 'agent',
      agentStatus: activeAgent.status,
      credentialId: activeCredential.id,
      credentialPublicPrefix: activeCredential.publicPrefix,
      environmentId: candidate.environmentId,
      organizationId: activeCredential.organizationId,
    }),
    expiresAt: credentialExpiration(activeCredential.expiresAt),
  });
}

export async function lockAgentCredentialForAuthorization(
  transaction: TenantTransaction,
  candidate: AgentCredentialCandidate,
  rawToken: string,
  expectedScope?: AgentCredentialScope,
): Promise<LockedAgentCredential | null> {
  const locked = await lockAgentCredential(transaction, candidate, rawToken);
  if (locked === null) return null;
  if (expectedScope !== undefined && locked.context.credentialScope !== expectedScope) return null;
  return locked;
}

export async function readAgentCredentialDatabaseTime(
  transaction: TenantTransaction,
): Promise<Date> {
  const clock = await transaction.execute<{ now: unknown }>(sql`select clock_timestamp() as "now"`);
  const now = credentialExpiration(clock.rows[0]?.now);
  if (now === null) throw new Error('Database clock is unavailable');
  return now;
}

export async function revalidateLockedAgentCredential(
  transaction: TenantTransaction,
  locked: LockedAgentCredential,
  now: Date,
): Promise<boolean> {
  const identity = locked.context;
  const current = await transaction.execute<{
    agentId: string;
    credentialId: string;
    credentialScope: AgentCredentialScope;
    environmentId: string;
    expiresAt: unknown;
    organizationId: string;
  }>(
    sql`select ${agents.id} as "agentId", ${agentCredentials.id} as "credentialId", ${agentCredentials.credentialScope} as "credentialScope", ${environments.id} as "environmentId", ${agentCredentials.expiresAt} as "expiresAt", ${organizations.id} as "organizationId" from ${organizations} inner join ${environments} on ${environments.organizationId} = ${organizations.id} and ${environments.id} = ${identity.environmentId} and ${environments.status} = 'active' inner join ${agents} on ${agents.organizationId} = ${organizations.id} and ${agents.environmentId} = ${environments.id} and ${agents.id} = ${identity.agentId} and ${agents.status} = 'active' inner join ${agentCredentials} on ${agentCredentials.organizationId} = ${organizations.id} and ${agentCredentials.agentId} = ${agents.id} and ${agentCredentials.id} = ${identity.credentialId} and ${agentCredentials.revokedAt} is null where ${organizations.id} = ${identity.organizationId} and ${organizations.status} = 'active'`,
  );
  const row = current.rows[0];
  if (
    row === undefined ||
    row.agentId !== identity.agentId ||
    row.credentialId !== identity.credentialId ||
    row.credentialScope !== identity.credentialScope ||
    row.environmentId !== identity.environmentId ||
    row.organizationId !== identity.organizationId
  ) {
    return false;
  }
  const expiresAt = credentialExpiration(row.expiresAt);
  if (
    (locked.expiresAt?.getTime() ?? null) !== (expiresAt?.getTime() ?? null) ||
    (expiresAt !== null && expiresAt <= now)
  ) {
    return false;
  }
  return true;
}

export async function touchLockedAgentCredential(
  transaction: TenantTransaction,
  identity: AgentIdentityContext,
  now: Date,
): Promise<void> {
  await transaction
    .update(agentCredentials)
    .set({ lastUsedAt: now })
    .where(
      and(
        eq(agentCredentials.id, identity.credentialId),
        eq(agentCredentials.organizationId, identity.organizationId),
        eq(agentCredentials.agentId, identity.agentId),
        isNull(agentCredentials.revokedAt),
        or(
          isNull(agentCredentials.lastUsedAt),
          lte(
            agentCredentials.lastUsedAt,
            new Date(now.getTime() - AGENT_CREDENTIAL_TOUCH_INTERVAL_MILLISECONDS),
          ),
        ),
      ),
    );
}

export async function authenticateAgentCredential(
  database: DatabaseRuntime,
  rawToken: string,
): Promise<AgentAuthenticationResult> {
  const parsed = parseAgentCredential(rawToken);
  if (parsed === null) {
    verifyAgentCredentialHash(rawToken);
    return failed('malformed_credential');
  }

  const candidate = await loadAgentCredentialCandidate(database, rawToken);
  if (candidate === null) return failed('invalid_credential');

  let context: AgentIdentityContext | null;
  try {
    context = await database.db.transaction(async (transaction) => {
      const locked = await lockAgentCredential(transaction, candidate, rawToken);
      if (locked === null || locked.context.credentialScope !== 'agent') return null;
      const now = await readAgentCredentialDatabaseTime(transaction);
      if (!(await revalidateLockedAgentCredential(transaction, locked, now))) {
        throw new AgentAuthenticationRollback();
      }
      await touchLockedAgentCredential(transaction, locked.context, now);
      return locked.context;
    });
  } catch (error) {
    if (error instanceof AgentAuthenticationRollback) context = null;
    else throw error;
  }

  return context === null
    ? failed('invalid_credential')
    : Object.freeze({ authenticated: true, context });
}
