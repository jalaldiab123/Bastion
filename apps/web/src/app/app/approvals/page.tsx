import Link from 'next/link';
import { redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import { listApprovalRequests } from '@bastion/db';
import { approvalPageSchema, approvalStatusFilterSchema } from '@bastion/shared';
import { EmptyState, PageHeader, StatusBadge } from '@bastion/ui';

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
      <PageHeader
        eyebrow="Operations"
        title="Approvals"
        description={
          <p>
            Approval is informational workflow state only. Bastion does not execute tools or issue
            execution permits.
          </p>
        }
      />
      <nav aria-label="Approval status filters" className="pagination">
        <Link href="/app/approvals">All</Link>
        {(['pending', 'approved', 'rejected', 'expired'] as const).map((value) => (
          <Link key={value} href={`/app/approvals?status=${value}`}>
            {value}
          </Link>
        ))}
      </nav>
      {approvals.items.length === 0 ? (
        <EmptyState title="No matching approval requests">
          The selected queue is currently clear.
        </EmptyState>
      ) : (
        <div className="table-shell">
          <table className="data-table">
            <thead>
              <tr>
                <th>Status</th>
                <th>Agent</th>
                <th>Proposed action</th>
                <th>Reason</th>
                <th>Pending expiry</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {approvals.items.map((approval) => (
                <tr key={approval.approvalRequestId}>
                  <td>
                    <StatusBadge status={approval.status} />
                  </td>
                  <td>
                    <span className="table-primary">{approval.agentDisplayName}</span>
                    <span className="table-secondary">{approval.environmentName}</span>
                  </td>
                  <td>
                    <span className="table-primary">
                      {approval.tool} / {approval.action}
                    </span>
                    <span className="table-secondary">
                      {approval.resourceType ?? 'No resource type'}
                    </span>
                  </td>
                  <td>{approval.reasonCode}</td>
                  <td className="timestamp">
                    <time dateTime={approval.pendingExpiresAt.toISOString()}>
                      {approval.pendingExpiresAt.toLocaleString()}
                    </time>
                  </td>
                  <td>
                    <Link
                      className="table-link"
                      href={`/app/approvals/${approval.approvalRequestId}`}
                    >
                      Review approval
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <nav aria-label="Approval pages" className="pagination">
        {approvals.page > 1 ? <Link href={pageHref(approvals.page - 1)}>Previous</Link> : null}
        {approvals.hasNextPage ? <Link href={pageHref(approvals.page + 1)}>Next</Link> : null}
      </nav>
    </>
  );
}
