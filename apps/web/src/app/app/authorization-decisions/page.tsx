import Link from 'next/link';
import { redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import { listAuthorizationDecisions } from '@bastion/db';
import { authorizationDecisionPageSchema } from '@bastion/shared';
import { EmptyState, PageHeader, StatusBadge } from '@bastion/ui';

import { currentPageSession } from '../../../server/page-session';
import { getWebRuntime } from '../../../server/runtime';

export const dynamic = 'force-dynamic';

export default async function AuthorizationDecisionsPage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ page?: string }> }>) {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization === undefined || session.role === undefined)
    redirect('/onboarding');
  if (!hasPermission(session.role, 'authorization_decisions:view')) redirect('/app');
  const query = await searchParams;
  const page = authorizationDecisionPageSchema.catch(1).parse(query.page);
  const decisions = await listAuthorizationDecisions(
    getWebRuntime().database,
    session,
    session.activeOrganization.id,
    page,
  );

  return (
    <>
      <PageHeader
        eyebrow="Operations"
        title="Authorization decisions"
        description={
          <p>
            Bounded decision metadata and policy evidence. Raw request attributes, credentials,
            idempotency keys, hashes, and policy conditions are never shown.
          </p>
        }
      />
      {decisions.items.length === 0 ? (
        <EmptyState title="No authorization decisions">
          Authenticated agent proposals will appear here after a durable decision commits.
        </EmptyState>
      ) : (
        <div className="table-shell">
          <table className="data-table">
            <thead>
              <tr>
                <th>Effect</th>
                <th>Agent</th>
                <th>Action</th>
                <th>Reason</th>
                <th>Time</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {decisions.items.map((decision) => (
                <tr key={decision.decisionId}>
                  <td>
                    <StatusBadge status={decision.effect} />
                  </td>
                  <td>
                    <span className="table-primary">{decision.agentDisplayName}</span>
                    <span className="table-secondary">{decision.environmentName}</span>
                  </td>
                  <td>
                    <span className="table-primary">
                      {decision.tool} / {decision.action}
                    </span>
                    <span className="table-secondary">
                      {decision.resourceType ?? 'No resource type'}
                    </span>
                  </td>
                  <td>
                    <span className="table-primary">{decision.reasonCode}</span>
                    {decision.defaulted ? (
                      <span className="table-secondary">Default deny</span>
                    ) : null}
                    {decision.systemFailure ? (
                      <span className="table-secondary">Fail-closed system decision</span>
                    ) : null}
                  </td>
                  <td className="timestamp">
                    <time dateTime={decision.decidedAt.toISOString()}>
                      {decision.decidedAt.toLocaleString()}
                    </time>
                  </td>
                  <td>
                    <Link
                      className="table-link"
                      href={`/app/authorization-decisions/${decision.decisionId}`}
                    >
                      View evidence
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <nav aria-label="Authorization decision pages" className="pagination">
        {decisions.page > 1 ? (
          <Link href={`/app/authorization-decisions?page=${decisions.page - 1}`}>Previous</Link>
        ) : null}
        {decisions.hasNextPage ? (
          <Link href={`/app/authorization-decisions?page=${decisions.page + 1}`}>Next</Link>
        ) : null}
      </nav>
    </>
  );
}
