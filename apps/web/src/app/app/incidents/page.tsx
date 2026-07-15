import Link from 'next/link';
import { redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import { listIncidents } from '@bastion/db';
import { activityPageSchema } from '@bastion/shared';
import { EmptyState, PageHeader, StatusBadge } from '@bastion/ui';

import { currentPageSession } from '../../../server/page-session';
import { getWebRuntime } from '../../../server/runtime';

export const dynamic = 'force-dynamic';

export default async function IncidentsPage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ error?: string; page?: string }> }>) {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization === undefined || session.role === undefined)
    redirect('/onboarding');
  if (!hasPermission(session.role, 'incidents:view')) redirect('/app');
  const query = await searchParams;
  const page = activityPageSchema.catch(1).parse(query.page);
  const result = await listIncidents(
    getWebRuntime().database,
    session,
    session.activeOrganization.id,
    page,
  );
  return (
    <>
      <PageHeader
        actions={
          hasPermission(session.role, 'incidents:manage') ? (
            <Link className="button-link" href="/app/incidents/new">
              Create incident
            </Link>
          ) : undefined
        }
        eyebrow="Operations"
        title="Incidents"
        description={
          <p>
            Manual investigation workspaces for governed actions. Bastion does not automatically
            classify activity as malicious.
          </p>
        }
      />
      {query.error === undefined ? null : <p role="alert">The incident operation was rejected.</p>}
      {result.items.length === 0 ? (
        <EmptyState title="No incidents">
          Create an incident when a governed action needs human investigation.
        </EmptyState>
      ) : (
        <div className="table-shell">
          <table className="data-table">
            <thead>
              <tr>
                <th>Status</th>
                <th>Severity</th>
                <th>Incident</th>
                <th>Scope</th>
                <th>Updated</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {result.items.map((incident) => (
                <tr key={incident.id}>
                  <td>
                    <StatusBadge status={incident.status} />
                  </td>
                  <td>
                    <StatusBadge status={incident.severity}>{incident.severity}</StatusBadge>
                  </td>
                  <td>
                    <span className="table-primary">{incident.title}</span>
                  </td>
                  <td>{incident.environmentName ?? 'Organization-wide'}</td>
                  <td>
                    <time dateTime={incident.updatedAt.toISOString()}>
                      {incident.updatedAt.toLocaleString()}
                    </time>
                  </td>
                  <td>
                    <Link className="table-link" href={`/app/incidents/${incident.id}`}>
                      Investigate
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <nav aria-label="Incident pages" className="pagination">
        {page > 1 ? <Link href={`/app/incidents?page=${page - 1}`}>Previous</Link> : null}
        {result.hasNextPage ? <Link href={`/app/incidents?page=${page + 1}`}>Next</Link> : null}
      </nav>
    </>
  );
}
