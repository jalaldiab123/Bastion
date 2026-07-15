import Link from 'next/link';
import { redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import { listExecutions } from '@bastion/db';
import { executionPageSchema } from '@bastion/shared';
import { EmptyState, PageHeader, StatusBadge } from '@bastion/ui';

import { currentPageSession } from '../../../server/page-session';
import { getWebRuntime } from '../../../server/runtime';

export const dynamic = 'force-dynamic';

export default async function ExecutionsPage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ page?: string }> }>) {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization === undefined || session.role === undefined)
    redirect('/onboarding');
  if (!hasPermission(session.role, 'executions:view')) redirect('/app');
  const query = await searchParams;
  const page = executionPageSchema.catch(1).parse(query.page);
  const executions = await listExecutions(
    getWebRuntime().database,
    session,
    session.activeOrganization.id,
    page,
  );

  return (
    <>
      <PageHeader
        eyebrow="Operations"
        title="Executions"
        description={
          <p>
            Execution status is reported by the agent. Bastion did not execute or independently
            verify the action.
          </p>
        }
      />
      {executions.items.length === 0 ? (
        <EmptyState title="No execution reports">
          Eligible agents can report a started execution after a committed authorization decision.
        </EmptyState>
      ) : (
        <div className="table-shell">
          <table className="data-table">
            <thead>
              <tr>
                <th>Status</th>
                <th>Agent</th>
                <th>Action</th>
                <th>External reference</th>
                <th>Started</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {executions.items.map((execution) => (
                <tr key={execution.executionId}>
                  <td>
                    <StatusBadge status={execution.status} />
                  </td>
                  <td>
                    <span className="table-primary">{execution.agentDisplayName}</span>
                    <span className="table-secondary">{execution.environmentName}</span>
                  </td>
                  <td>
                    <span className="table-primary">
                      {execution.tool} / {execution.action}
                    </span>
                    <span className="table-secondary">
                      {execution.resultCode ?? 'No result code'}
                    </span>
                  </td>
                  <td>
                    {execution.sensitiveTelemetryRedacted
                      ? 'Redacted for this role'
                      : (execution.externalReference ?? 'Not supplied')}
                  </td>
                  <td className="timestamp">
                    <time dateTime={execution.startedAt.toISOString()}>
                      {execution.startedAt.toLocaleString()}
                    </time>
                  </td>
                  <td>
                    <Link className="table-link" href={`/app/executions/${execution.executionId}`}>
                      View execution
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <nav aria-label="Execution pages" className="pagination">
        {executions.page > 1 ? (
          <Link href={`/app/executions?page=${executions.page - 1}`}>Previous</Link>
        ) : null}
        {executions.hasNextPage ? (
          <Link href={`/app/executions?page=${executions.page + 1}`}>Next</Link>
        ) : null}
      </nav>
    </>
  );
}
