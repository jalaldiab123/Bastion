import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import { getAgent, listAgentAdministrativeHistory, listGovernedHistory } from '@bastion/db';
import { PageHeader, StatusBadge } from '@bastion/ui';

import { currentPageSession } from '../../../../../server/page-session';
import { parseHistoryFilters } from '../../../../../server/phase8-query';
import { getWebRuntime } from '../../../../../server/runtime';

export const dynamic = 'force-dynamic';

export default async function AgentHistoryPage({
  params,
}: Readonly<{ params: Promise<{ agentId: string }> }>) {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization === undefined || session.role === undefined)
    redirect('/onboarding');
  if (!hasPermission(session.role, 'history:view')) redirect('/app');
  const { agentId } = await params;
  const runtime = getWebRuntime();
  const organizationId = session.activeOrganization.id;
  let agent;
  try {
    agent = await getAgent(runtime.database, session, organizationId, agentId);
  } catch {
    notFound();
  }
  const filters = { ...parseHistoryFilters({}), agentId: agent.id };
  const [history, administrative] = await Promise.all([
    listGovernedHistory(
      runtime.database,
      session,
      organizationId,
      filters,
      runtime.config.executionStartTtlSeconds,
    ),
    listAgentAdministrativeHistory(runtime.database, session, organizationId, agent.id),
  ]);
  return (
    <>
      <PageHeader
        actions={
          <Link className="button-link" href={`/app/agents/${agent.id}`}>
            Back to agent
          </Link>
        }
        eyebrow="Agent history"
        title={agent.displayName}
        description={
          <p>
            Operational lifecycle records and administrative events that relate directly to this
            agent.
          </p>
        }
      />
      <section className="panel">
        <h2>Governed actions</h2>
        {history.items.length === 0 ? (
          <p>No governed actions in the current seven-day window.</p>
        ) : (
          <ul className="timeline">
            {history.items.map((item) => (
              <li key={item.authorizationRequestId}>
                <StatusBadge status={item.lifecycleState}>
                  {item.lifecycleState.replaceAll('_', ' ')}
                </StatusBadge>
                <Link href={`/app/history/${item.authorizationRequestId}`}>
                  {item.tool} / {item.action}
                </Link>
                <time>{item.receivedAt.toLocaleString()}</time>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="panel">
        <h2>Related administrative events</h2>
        {administrative.length === 0 ? (
          <p>No related administrative events.</p>
        ) : (
          <ol className="timeline">
            {administrative.map((item, index) => (
              <li key={`${item.eventType}:${item.occurredAt.toISOString()}:${index}`}>
                <strong>{item.eventType.replaceAll(/[._]/gu, ' ')}</strong>
                <time>{item.occurredAt.toLocaleString()}</time>
              </li>
            ))}
          </ol>
        )}
      </section>
    </>
  );
}
