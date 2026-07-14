import Link from 'next/link';
import { redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import { listAgents, listOrganizationEnvironments } from '@bastion/db';
import { EmptyState, PageHeader, StatusBadge } from '@bastion/ui';

import { currentPageSession } from '../../../server/page-session';
import { getWebRuntime } from '../../../server/runtime';

export const dynamic = 'force-dynamic';

export default async function AgentsPage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ error?: string }> }>) {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization === undefined || session.role === undefined)
    redirect('/onboarding');
  const organizationId = session.activeOrganization.id;
  const runtime = getWebRuntime();
  const [agents, environments] = await Promise.all([
    listAgents(runtime.database, session, organizationId),
    listOrganizationEnvironments(runtime.database, session, organizationId),
  ]);
  const { error } = await searchParams;

  return (
    <>
      <PageHeader
        eyebrow="Operations"
        title="Agents"
        description={
          <p>
            Environment-bound machine identities with revocable credentials and explicit lifecycle
            controls.
          </p>
        }
      />
      {error !== undefined ? <p role="alert">The agent operation was rejected.</p> : null}
      {hasPermission(session.role, 'agents:create') ? (
        <section className="panel">
          <h2>Register agent</h2>
          <form action="/api/control-plane/agents/create" method="post">
            <label htmlFor="agentDisplayName">Display name</label>
            <input id="agentDisplayName" name="displayName" maxLength={120} required />
            <label htmlFor="agentKey">Stable key</label>
            <input
              id="agentKey"
              name="key"
              minLength={3}
              maxLength={63}
              pattern="[a-z0-9-]+"
              required
            />
            <label htmlFor="agentEnvironment">Environment</label>
            <select id="agentEnvironment" name="environmentId" required>
              <option value="">Select an active environment</option>
              {environments
                .filter((environment) => environment.status === 'active')
                .map((environment) => (
                  <option key={environment.id} value={environment.id}>
                    {environment.name} ({environment.key})
                  </option>
                ))}
            </select>
            <label htmlFor="agentDescription">Description (optional)</label>
            <textarea id="agentDescription" name="description" maxLength={500} />
            <button type="submit">Register agent</button>
          </form>
        </section>
      ) : null}
      {agents.length === 0 ? (
        <EmptyState title="No agents registered">
          Register an agent when an environment is ready to receive proposals.
        </EmptyState>
      ) : (
        <div className="table-shell">
          <table className="data-table">
            <thead>
              <tr>
                <th>Agent</th>
                <th>Environment</th>
                <th>Status</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {agents.map((agent) => (
                <tr key={agent.id}>
                  <td>
                    <span className="table-primary">{agent.displayName}</span>
                    <span className="table-secondary">{agent.key}</span>
                  </td>
                  <td>{agent.environmentName}</td>
                  <td>
                    <StatusBadge status={agent.status} />
                  </td>
                  <td>
                    <Link className="table-link" href={`/app/agents/${agent.id}`}>
                      Manage agent
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
