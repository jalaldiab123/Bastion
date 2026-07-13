import Link from 'next/link';
import { redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import { listApprovalRequests } from '@bastion/db';
import { approvalPageSchema, approvalStatusFilterSchema } from '@bastion/shared';

import { currentPageSession } from '../../../server/page-session';
import { getWebRuntime } from '../../../server/runtime';

export const dynamic = 'force-dynamic';

export default async function ApprovalsPage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ page?: string; status?: string }> }>) {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization === undefined || session.role === undefined)
    redirect('/onboarding');
  if (!hasPermission(session.role, 'approvals:view')) redirect('/app');
  const query = await searchParams;
  const page = approvalPageSchema.catch(1).parse(query.page);
  const parsedStatus = approvalStatusFilterSchema.safeParse(query.status);
  const status = parsedStatus.success ? parsedStatus.data : undefined;
  const approvals = await listApprovalRequests(
    getWebRuntime().database,
    session,
    session.activeOrganization.id,
    page,
    status,
  );
  const pageHref = (nextPage: number) => {
    const parameters = new URLSearchParams({ page: String(nextPage) });
    if (status !== undefined) parameters.set('status', status);
    return `/app/approvals?${parameters.toString()}`;
  };

  return (
    <>
      <p className="eyebrow">Human review workflow</p>
      <h1>Approvals</h1>
      <p>
        Approval is informational workflow state only. Bastion does not execute tools or issue
        execution permits.
      </p>
      <nav aria-label="Approval status filters" className="pagination">
        <Link href="/app/approvals">All</Link>
        {(['pending', 'approved', 'rejected', 'expired'] as const).map((value) => (
          <Link key={value} href={`/app/approvals?status=${value}`}>
            {value}
          </Link>
        ))}
      </nav>
      <div className="card-list">
        {approvals.items.length === 0 ? <p>No approval requests match this view.</p> : null}
        {approvals.items.map((approval) => (
          <section key={approval.approvalRequestId}>
            <h2>{approval.status}</h2>
            <p>
              {approval.agentDisplayName} · {approval.environmentName} · {approval.tool} /{' '}
              {approval.action}
            </p>
            <p>
              Reason: {approval.reasonCode} · Resource: {approval.resourceType ?? 'Not supplied'}
            </p>
            <p>
              Created{' '}
              <time dateTime={approval.createdAt.toISOString()}>
                {approval.createdAt.toLocaleString()}
              </time>{' '}
              · Pending until{' '}
              <time dateTime={approval.pendingExpiresAt.toISOString()}>
                {approval.pendingExpiresAt.toLocaleString()}
              </time>
            </p>
            <Link href={`/app/approvals/${approval.approvalRequestId}`}>Review approval</Link>
          </section>
        ))}
      </div>
      <nav aria-label="Approval pages" className="pagination">
        {approvals.page > 1 ? <Link href={pageHref(approvals.page - 1)}>Previous</Link> : null}
        {approvals.hasNextPage ? <Link href={pageHref(approvals.page + 1)}>Next</Link> : null}
      </nav>
    </>
  );
}
