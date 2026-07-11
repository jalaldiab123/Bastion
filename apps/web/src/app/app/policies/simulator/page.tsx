import Link from 'next/link';
import { redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import { listAgents, listOrganizationEnvironments } from '@bastion/db';

import { currentPageSession } from '../../../../server/page-session';
import { getWebRuntime } from '../../../../server/runtime';
import { PolicySimulator } from './simulator';

export const dynamic = 'force-dynamic';

export default async function PolicySimulatorPage() {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization === undefined || session.role === undefined)
    redirect('/onboarding');
  if (!hasPermission(session.role, 'policies:simulate')) redirect('/app/policies');
  const runtime = getWebRuntime();
  const organizationId = session.activeOrganization.id;
  const [agents, environments] = await Promise.all([
    listAgents(runtime.database, session, organizationId),
    listOrganizationEnvironments(runtime.database, session, organizationId),
  ]);

  return (
    <>
      <p className="eyebrow">Side-effect-free analysis</p>
      <h1>Policy simulator</h1>
      <p>
        Policy simulation — no action was executed. It evaluates currently active published versions
        and does not create a runtime authorization decision or approval.
      </p>
      <p>
        <Link href="/app/policies">Back to policies</Link>
      </p>
      <PolicySimulator
        agents={agents
          .filter((agent) => agent.status === 'active')
          .map((agent) => ({ id: agent.id, label: `${agent.displayName} (${agent.key})` }))}
        environments={environments
          .filter((environment) => environment.status === 'active')
          .map((environment) => ({
            id: environment.id,
            label: `${environment.name} (${environment.key})`,
          }))}
      />
    </>
  );
}
