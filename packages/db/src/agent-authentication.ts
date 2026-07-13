import { and, eq, isNull, lte, or, sql } from 'drizzle-orm';

import {
  AGENT_CREDENTIAL_VERIFIER_VERSION,
  parseAgentCredential,
  verifyAgentCredentialHash,
} from '@bastion/auth';
import type { AgentStatus } from '@bastion/shared';

import type { DatabaseRuntime } from './index.js';
import { agentCredentials, agents, environments, organizations } from './schema.js';
import type { TenantTransaction } from './tenant-access.js';

export const AGENT_CREDENTIAL_TOUCH_INTERVAL_MILLISECONDS = 5 * 60 * 1_000;

export type AgentIdentityContext = Readonly<{
  agentDisplayName: string;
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
  credentialId: string;
  environmentId: string;
  organizationId: string;
}>;

export type LockedAgentCredential = Readonly<{
  context: AgentIdentityContext;
  expiresAt: Date | null;
}>;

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
    id: string;
    organizationId: string;
    publicPrefix: string;
    expiresAt: unknown;
    verifier: Buffer;
  }>(
    sql`select ${agentCredentials.agentId} as "agentId", ${agentCredentials.id} as "id", ${agentCredentials.organizationId} as "organizationId", ${agentCredentials.publicPrefix} as "publicPrefix", ${agentCredentials.expiresAt} as "expiresAt", ${agentCredentials.verifier} as "verifier" from ${agentCredentials} where ${agentCredentials.id} = ${candidate.credentialId} and ${agentCredentials.organizationId} = ${candidate.organizationId} and ${agentCredentials.agentId} = ${candidate.agentId} and ${agentCredentials.verifierVersion} = ${AGENT_CREDENTIAL_VERIFIER_VERSION} and ${agentCredentials.revokedAt} is null for update`,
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
): Promise<LockedAgentCredential | null> {
  return lockAgentCredential(transaction, candidate, rawToken);
}

export async function lockVerifiedAgentCredential(
  transaction: TenantTransaction,
  candidate: AgentCredentialCandidate,
  rawToken: string,
  now: Date,
): Promise<AgentIdentityContext | null> {
  const locked = await lockAgentCredential(transaction, candidate, rawToken);
  if (locked === null || (locked.expiresAt !== null && locked.expiresAt <= now)) return null;
  return locked.context;
}

export async function authenticateAgentCredential(
  database: DatabaseRuntime,
  rawToken: string,
  now: Date = new Date(),
): Promise<AgentAuthenticationResult> {
  const parsed = parseAgentCredential(rawToken);
  if (parsed === null) {
    verifyAgentCredentialHash(rawToken);
    return failed('malformed_credential');
  }

  const candidate = await loadAgentCredentialCandidate(database, rawToken);
  if (candidate === null) return failed('invalid_credential');

  const context = await database.db.transaction(async (transaction) => {
    const activeCredential = await lockVerifiedAgentCredential(
      transaction,
      candidate,
      rawToken,
      now,
    );
    if (activeCredential === null) return null;

    await transaction
      .update(agentCredentials)
      .set({ lastUsedAt: now })
      .where(
        and(
          eq(agentCredentials.id, activeCredential.credentialId),
          eq(agentCredentials.organizationId, activeCredential.organizationId),
          eq(agentCredentials.agentId, activeCredential.agentId),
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

    return activeCredential;
  });

  return context === null
    ? failed('invalid_credential')
    : Object.freeze({ authenticated: true, context });
}
