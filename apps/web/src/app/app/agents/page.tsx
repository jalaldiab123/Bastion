import Link from 'next/link';
import { redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import { listAgents, listOrganizationEnvironments } from '@bastion/db';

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
      <p className="eyebrow">Machine identity administration</p>
      <h1>Agents</h1>
      <p>Each registration belongs to exactly one organization and one environment.</p>
      {error !== undefined ? <p role="alert">The agent operation was rejected.</p> : null}
      {hasPermission(session.role, 'agents:create') ? (
        <section>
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
      <div className="card-list">
        {agents.length === 0 ? <p>No agents are registered in this organization.</p> : null}
        {agents.map((agent) => (
          <section key={agent.id}>
            <h2>{agent.displayName}</h2>
            <p>
              Key: {agent.key} · Environment: {agent.environmentName} · Status: {agent.status}
            </p>
            <Link href={`/app/agents/${agent.id}`}>Manage agent</Link>
          </section>
        ))}
      </div>
    </>
  );
}
