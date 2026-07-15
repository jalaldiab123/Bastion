import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import { getIncident } from '@bastion/db';
import { activityPageSchema } from '@bastion/shared';
import { PageHeader, StatusBadge } from '@bastion/ui';

import { currentPageSession } from '../../../../server/page-session';
import { getWebRuntime } from '../../../../server/runtime';

export const dynamic = 'force-dynamic';

export default async function IncidentDetailPage({
  params,
  searchParams,
}: Readonly<{
  params: Promise<{ incidentId: string }>;
  searchParams: Promise<{ error?: string; page?: string }>;
}>) {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization === undefined || session.role === undefined)
    redirect('/onboarding');
  if (!hasPermission(session.role, 'incidents:view')) redirect('/app');
  const { incidentId } = await params;
  const query = await searchParams;
  const eventPage = activityPageSchema.catch(1).parse(query.page);
  let incident;
  try {
    incident = await getIncident(
      getWebRuntime().database,
      session,
      session.activeOrganization.id,
      incidentId,
      eventPage,
    );
  } catch {
    notFound();
  }
  const canManage = hasPermission(session.role, 'incidents:manage');
  return (
    <>
      <PageHeader
        actions={
          <Link className="button-link" href="/app/incidents">
            Back to incidents
          </Link>
        }
        eyebrow="Manual investigation"
        title={incident.title}
        description={<p>{incident.summary}</p>}
      />
      {query.error === undefined ? null : (
        <p role="alert">The incident operation was rejected or changed concurrently.</p>
      )}
      <section className="panel">
        <div className="panel-header">
          <h2>Current state</h2>
          <div>
            <StatusBadge status={incident.severity}>{incident.severity}</StatusBadge>{' '}
            <StatusBadge status={incident.status} />
          </div>
        </div>
        <dl className="detail-grid">
          <dt>Scope</dt>
          <dd>{incident.environmentName ?? 'Organization-wide'}</dd>
          <dt>Created by</dt>
          <dd>{incident.createdByDisplayName}</dd>
          <dt>Created</dt>
          <dd>
            <time dateTime={incident.createdAt.toISOString()}>
              {incident.createdAt.toLocaleString()}
            </time>
          </dd>
          <dt>Version</dt>
          <dd>{incident.version}</dd>
        </dl>
      </section>
      {canManage ? (
        <div className="dashboard-grid">
          <section className="panel">
            <h2>Change status</h2>
            <form action={`/api/control-plane/incidents/${incident.id}/status`} method="post">
              <input type="hidden" name="expectedVersion" value={incident.version} />
              <label htmlFor="status">Status</label>
              <select id="status" name="status" defaultValue={incident.status}>
                <option value="open">Open</option>
                <option value="investigating">Investigating</option>
                <option value="resolved">Resolved</option>
              </select>
              <button type="submit">Update status</button>
            </form>
          </section>
          <section className="panel">
            <h2>Change severity</h2>
            <form action={`/api/control-plane/incidents/${incident.id}/severity`} method="post">
              <input type="hidden" name="expectedVersion" value={incident.version} />
              <label htmlFor="severity">Severity</label>
              <select id="severity" name="severity" defaultValue={incident.severity}>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="critical">Critical</option>
              </select>
              <button type="submit">Update severity</button>
            </form>
          </section>
        </div>
      ) : null}
      {canManage ? (
        <section className="panel">
          <h2>Add investigation note</h2>
          <form action={`/api/control-plane/incidents/${incident.id}/note`} method="post">
            <input type="hidden" name="expectedVersion" value={incident.version} />
            <label htmlFor="note">Plain-text note</label>
            <textarea id="note" name="note" maxLength={2000} required rows={5} />
            <button type="submit">Append note</button>
          </form>
        </section>
      ) : null}
      {canManage ? (
        <section className="panel">
          <h2>Link governed action</h2>
          <form action={`/api/control-plane/incidents/${incident.id}/link`} method="post">
            <input type="hidden" name="expectedVersion" value={incident.version} />
            <label htmlFor="authorizationRequestId">Authorization request ID</label>
            <input id="authorizationRequestId" name="authorizationRequestId" required />
            <button type="submit">Link action</button>
          </form>
        </section>
      ) : null}
      <section className="panel">
        <h2>Linked governed actions</h2>
        {incident.linkedActions.length === 0 ? (
          <p>No governed actions linked.</p>
        ) : (
          <ul>
            {incident.linkedActions.map((action) => (
              <li key={action.authorizationRequestId}>
                <Link href={`/app/history/${action.authorizationRequestId}`}>
                  {action.agentDisplayName}: {action.tool} / {action.action}
                </Link>{' '}
                — decision {action.authorizationEffect}, execution{' '}
                {action.executionOutcome ?? 'not complete'}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="panel">
        <h2>Immutable incident history</h2>
        <ol className="timeline">
          {incident.events.map((event) => (
            <li key={event.id}>
              <strong>{event.eventType.replaceAll('_', ' ')}</strong>
              <span>by {event.actorDisplayName}</span>
              {event.note === null ? null : <p>{event.note}</p>}
              <time dateTime={event.occurredAt.toISOString()}>
                {event.occurredAt.toLocaleString()}
              </time>
            </li>
          ))}
        </ol>
        {incident.eventsHaveNextPage ? (
          <Link href={`/app/incidents/${incident.id}?page=${eventPage + 1}`}>Older events</Link>
        ) : null}
      </section>
    </>
  );
}
