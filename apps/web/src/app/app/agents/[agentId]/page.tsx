import Link from 'next/link';
import { redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import { getAgent, listAgentCredentials, listRecentExecutionsForAgent } from '@bastion/db';
import { EmptyState, PageHeader, StatusBadge } from '@bastion/ui';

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
  const recentExecutions = hasPermission(actorRole, 'executions:view')
    ? await listRecentExecutionsForAgent(runtime.database, session, organizationId, agent.id)
    : [];
  const canDisable = hasPermission(actorRole, 'agents:disable') && agent.status === 'active';
  const canReactivate =
    hasPermission(actorRole, 'agents:reactivate') && agent.status === 'disabled';

  return (
    <>
      <PageHeader
        actions={
          <Link className="button-link" href="/app/agents">
            Back to agents
          </Link>
        }
        eyebrow="Agent identity"
        title={agent.displayName}
        description={<p>{agent.description ?? 'No agent description has been provided.'}</p>}
      />
      <dl className="detail-grid">
        <div>
          <dt>Stable key</dt>
          <dd>{agent.key}</dd>
        </div>
        <div>
          <dt>Environment</dt>
          <dd>
            {agent.environmentName} ({agent.environmentKey})
          </dd>
        </div>
        <div>
          <dt>Status</dt>
          <dd>
            <StatusBadge status={agent.status} />
          </dd>
        </div>
      </dl>
      {hasPermission(actorRole, 'history:view') ? (
        <p>
          <Link className="button-link" href={`/app/agents/${agent.id}/history`}>
            View governed agent history
          </Link>
        </p>
      ) : null}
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
          {credentials.length === 0 ? (
            <EmptyState title="No credential metadata">
              Issue a credential only when this agent is ready to authenticate.
            </EmptyState>
          ) : (
            <div className="table-shell">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Credential</th>
                    <th>Status</th>
                    <th>Created</th>
                    <th>Last used</th>
                    <th>Expires</th>
                    <th>
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {credentials.map((credential) => (
                    <tr key={credential.id}>
                      <td>
                        <span className="table-primary">{credential.label}</span>
                        <span className="table-secondary">Prefix {credential.publicPrefix}</span>
                      </td>
                      <td>
                        <StatusBadge
                          status={credential.revokedAt === null ? 'active' : 'revoked'}
                        />
                      </td>
                      <td className="timestamp">{credential.createdAt.toLocaleString()}</td>
                      <td className="timestamp">
                        {credential.lastUsedAt?.toLocaleString() ?? 'Never'}
                      </td>
                      <td className="timestamp">
                        {credential.expiresAt?.toLocaleString() ?? 'No expiration'}
                      </td>
                      <td>
                        {credential.revokedAt === null &&
                        hasPermission(actorRole, 'agent_credentials:revoke') ? (
                          <form
                            action="/api/control-plane/agent-credentials/revoke"
                            method="post"
                            className="inline-form"
                          >
                            <input type="hidden" name="agentId" value={agent.id} />
                            <input type="hidden" name="credentialId" value={credential.id} />
                            <button type="submit" className="danger">
                              Revoke
                            </button>
                          </form>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}
      {hasPermission(actorRole, 'executions:view') ? (
        <section>
          <div className="panel-header">
            <h2>Recent execution reports</h2>
            <Link href="/app/executions">View all executions</Link>
          </div>
          <p>Agent-reported lifecycle state; Bastion did not execute or verify these actions.</p>
          {recentExecutions.length === 0 ? (
            <EmptyState title="No execution reports">
              No execution has been reported for this agent.
            </EmptyState>
          ) : (
            <ul>
              {recentExecutions.map((execution) => (
                <li key={execution.executionId}>
                  <Link href={`/app/executions/${execution.executionId}`}>
                    {execution.tool} / {execution.action}
                  </Link>{' '}
                  <StatusBadge status={execution.status} /> · {execution.startedAt.toLocaleString()}
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
    </>
  );
}
