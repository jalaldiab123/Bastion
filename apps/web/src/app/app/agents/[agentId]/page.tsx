import Link from 'next/link';
import { redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import { getAgent, listAgentCredentials } from '@bastion/db';

import { currentPageSession } from '../../../../server/page-session';
import { getWebRuntime } from '../../../../server/runtime';
import { CredentialIssuer } from '../credential-issuer';

export const dynamic = 'force-dynamic';

export default async function AgentDetailPage({
  params,
}: Readonly<{ params: Promise<{ agentId: string }> }>) {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization === undefined || session.role === undefined)
    redirect('/onboarding');
  const actorRole = session.role;
  const { agentId } = await params;
  const organizationId = session.activeOrganization.id;
  const runtime = getWebRuntime();
  let agent: Awaited<ReturnType<typeof getAgent>>;
  try {
    agent = await getAgent(runtime.database, session, organizationId, agentId);
  } catch {
    redirect('/app/agents');
  }
  const canViewCredentials = hasPermission(actorRole, 'agent_credentials:view');
  const credentials = canViewCredentials
    ? await listAgentCredentials(runtime.database, session, organizationId, agent.id)
    : [];
  const canDisable = hasPermission(actorRole, 'agents:disable') && agent.status === 'active';
  const canReactivate =
    hasPermission(actorRole, 'agents:reactivate') && agent.status === 'disabled';

  return (
    <>
      <p className="eyebrow">Machine identity administration</p>
      <h1>{agent.displayName}</h1>
      <p>
        Stable key: {agent.key} · Environment: {agent.environmentName} ({agent.environmentKey}) ·
        Status: {agent.status}
      </p>
      {agent.description === null ? null : <p>{agent.description}</p>}
      <p>
        <Link href="/app/agents">Back to agents</Link>
      </p>
      {hasPermission(actorRole, 'agents:update') ? (
        <section>
          <h2>Agent metadata</h2>
          <form action="/api/control-plane/agents/update" method="post">
            <input type="hidden" name="agentId" value={agent.id} />
            <label htmlFor="agentDetailName">Display name</label>
            <input
              id="agentDetailName"
              name="displayName"
              defaultValue={agent.displayName}
              maxLength={120}
              required
            />
            <label htmlFor="agentDetailDescription">Description</label>
            <textarea
              id="agentDetailDescription"
              name="description"
              defaultValue={agent.description ?? ''}
              maxLength={500}
            />
            <button type="submit">Update metadata</button>
          </form>
        </section>
      ) : null}
      {canDisable || canReactivate ? (
        <section>
          <h2>Agent status</h2>
          <form action="/api/control-plane/agents/status" method="post">
            <input type="hidden" name="agentId" value={agent.id} />
            <input type="hidden" name="status" value={canDisable ? 'disabled' : 'active'} />
            <button type="submit" className="secondary">
              {canDisable ? 'Disable agent and revoke credentials' : 'Reactivate agent'}
            </button>
          </form>
        </section>
      ) : null}
      {hasPermission(actorRole, 'agent_credentials:issue') && agent.status === 'active' ? (
        <CredentialIssuer agentId={agent.id} />
      ) : null}
      {canViewCredentials ? (
        <section>
          <h2>Credential metadata</h2>
          <p>Complete credentials are never shown here after issuance.</p>
          <div className="card-list">
            {credentials.length === 0 ? <p>No credentials have been issued.</p> : null}
            {credentials.map((credential) => (
              <article key={credential.id}>
                <h3>{credential.label}</h3>
                <p>Prefix: {credential.publicPrefix}</p>
                <p>
                  Created: {credential.createdAt.toLocaleString()} · Last used:{' '}
                  {credential.lastUsedAt?.toLocaleString() ?? 'Never'} · Expires:{' '}
                  {credential.expiresAt?.toLocaleString() ?? 'No expiration'} · Status:{' '}
                  {credential.revokedAt === null ? 'Active' : 'Revoked'}
                </p>
                {credential.revokedAt === null &&
                hasPermission(actorRole, 'agent_credentials:revoke') ? (
                  <form action="/api/control-plane/agent-credentials/revoke" method="post">
                    <input type="hidden" name="agentId" value={agent.id} />
                    <input type="hidden" name="credentialId" value={credential.id} />
                    <button type="submit" className="secondary">
                      Revoke credential
                    </button>
                  </form>
                ) : null}
              </article>
            ))}
          </div>
        </section>
      ) : null}
    </>
  );
}
