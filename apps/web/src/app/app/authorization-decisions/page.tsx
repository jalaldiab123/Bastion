import Link from 'next/link';
import { redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import { listAuthorizationDecisions } from '@bastion/db';
import { authorizationDecisionPageSchema } from '@bastion/shared';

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
      <p className="eyebrow">Runtime authorization evidence</p>
      <h1>Authorization Decisions</h1>
      <p>
        Recent bounded decision metadata only. Bastion does not execute tools, and this page does
        not contain request attributes or credentials.
      </p>
      <div className="card-list">
        {decisions.items.length === 0 ? <p>No authorization decisions exist.</p> : null}
        {decisions.items.map((decision) => (
          <section key={decision.decisionId}>
            <h2>{decision.effect}</h2>
            <p>
              {decision.agentDisplayName} · {decision.environmentName} · {decision.tool} /{' '}
              {decision.action}
            </p>
            <p>
              Reason: {decision.reasonCode} · Resource: {decision.resourceType ?? 'Not supplied'} ·{' '}
              <time dateTime={decision.decidedAt.toISOString()}>
                {decision.decidedAt.toLocaleString()}
              </time>
            </p>
            {decision.defaulted ? <p>Default deny</p> : null}
            {decision.systemFailure ? <p>Fail-closed system decision</p> : null}
            <Link href={`/app/authorization-decisions/${decision.decisionId}`}>View evidence</Link>
          </section>
        ))}
      </div>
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
