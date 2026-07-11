import { and, eq, isNull, lte, or, sql } from 'drizzle-orm';

import {
  AGENT_CREDENTIAL_VERIFIER_VERSION,
  parseAgentCredential,
  verifyAgentCredentialHash,
} from '@bastion/auth';
import type { AgentStatus } from '@bastion/shared';

import type { DatabaseRuntime } from './index.js';
import { agentCredentials, agents, environments, organizations } from './schema.js';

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

  const [candidate] = await database.db
    .select({
      agentId: agentCredentials.agentId,
      organizationId: agentCredentials.organizationId,
      verifier: agentCredentials.verifier,
    })
    .from(agentCredentials)
    .where(eq(agentCredentials.id, parsed.credentialId))
    .limit(1);

  if (!verifyAgentCredentialHash(rawToken, candidate?.verifier)) {
    return failed('invalid_credential');
  }
  if (candidate === undefined) return failed('invalid_credential');

  const context = await database.db.transaction(async (transaction) => {
    const organization = await transaction.execute<{ id: string }>(
      sql`select ${organizations.id} as "id" from ${organizations} where ${organizations.id} = ${candidate.organizationId} and ${organizations.status} = 'active' for share`,
    );
    if (organization.rows.length !== 1) return null;

    const agentCandidate = await transaction.execute<{ environmentId: string }>(
      sql`select ${agents.environmentId} as "environmentId" from ${agents} where ${agents.organizationId} = ${candidate.organizationId} and ${agents.id} = ${candidate.agentId}`,
    );
    const environmentId = agentCandidate.rows[0]?.environmentId;
    if (environmentId === undefined) return null;

    const environment = await transaction.execute<{ id: string }>(
      sql`select ${environments.id} as "id" from ${environments} where ${environments.organizationId} = ${candidate.organizationId} and ${environments.id} = ${environmentId} and ${environments.status} = 'active' for share`,
    );
    if (environment.rows.length !== 1) return null;

    const agent = await transaction.execute<{
      displayName: string;
      id: string;
      status: AgentStatus;
    }>(
      sql`select ${agents.displayName} as "displayName", ${agents.id} as "id", ${agents.status} as "status" from ${agents} where ${agents.organizationId} = ${candidate.organizationId} and ${agents.environmentId} = ${environmentId} and ${agents.id} = ${candidate.agentId} and ${agents.status} = 'active' for share`,
    );
    const activeAgent = agent.rows[0];
    if (activeAgent === undefined) return null;

    const credential = await transaction.execute<{
      agentId: string;
      id: string;
      organizationId: string;
      publicPrefix: string;
      verifier: Buffer;
    }>(
      sql`select ${agentCredentials.agentId} as "agentId", ${agentCredentials.id} as "id", ${agentCredentials.organizationId} as "organizationId", ${agentCredentials.publicPrefix} as "publicPrefix", ${agentCredentials.verifier} as "verifier" from ${agentCredentials} where ${agentCredentials.id} = ${parsed.credentialId} and ${agentCredentials.organizationId} = ${candidate.organizationId} and ${agentCredentials.agentId} = ${candidate.agentId} and ${agentCredentials.verifierVersion} = ${AGENT_CREDENTIAL_VERIFIER_VERSION} and ${agentCredentials.revokedAt} is null and (${agentCredentials.expiresAt} is null or ${agentCredentials.expiresAt} > ${now}) for update`,
    );
    const activeCredential = credential.rows[0];
    if (
      activeCredential === undefined ||
      !verifyAgentCredentialHash(rawToken, activeCredential.verifier)
    ) {
      return null;
    }

    await transaction
      .update(agentCredentials)
      .set({ lastUsedAt: now })
      .where(
        and(
          eq(agentCredentials.id, activeCredential.id),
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

    return Object.freeze({
      agentDisplayName: activeAgent.displayName,
      agentId: activeAgent.id,
      agentStatus: activeAgent.status,
      credentialId: activeCredential.id,
      credentialPublicPrefix: activeCredential.publicPrefix,
      environmentId,
      organizationId: activeCredential.organizationId,
    });
  });

  return context === null
    ? failed('invalid_credential')
    : Object.freeze({ authenticated: true, context });
}
