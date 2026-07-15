import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import { getApprovalRequest } from '@bastion/db';
import { PageHeader, StatusBadge } from '@bastion/ui';

import { currentPageSession } from '../../../../server/page-session';
import { getWebRuntime } from '../../../../server/runtime';

export const dynamic = 'force-dynamic';

function displayContextValue(value: boolean | number | string | null): string {
  if (value === null) return 'null';
  return String(value);
}

export default async function ApprovalDetailPage({
  params,
}: Readonly<{ params: Promise<{ approvalRequestId: string }> }>) {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization === undefined || session.role === undefined)
    redirect('/onboarding');
  if (!hasPermission(session.role, 'approvals:view')) redirect('/app');
  const { approvalRequestId } = await params;
  let approval;
  try {
    approval = await getApprovalRequest(
      getWebRuntime().database,
      session,
      session.activeOrganization.id,
      approvalRequestId,
    );
  } catch {
    notFound();
  }
  const canDecide =
    approval.status === 'pending' && hasPermission(session.role, 'approvals:decide');

  return (
    <>
      <PageHeader
        actions={
          <Link className="button-link" href="/app/approvals">
            Back to approvals
          </Link>
        }
        eyebrow="Exact review record"
        title="Approval request"
        description={
          <p>
            Review the bounded action context and policy evidence before recording one final human
            decision.
          </p>
        }
      />
      <section className="panel">
        <div className="panel-header">
          <h2>Request state</h2>
          <StatusBadge status={approval.status}>{approval.status}</StatusBadge>
        </div>
        <dl className="detail-grid">
          <dt>Approval request ID</dt>
          <dd>{approval.approvalRequestId}</dd>
          <dt>Authorization request ID</dt>
          <dd>{approval.authorizationRequestId}</dd>
          <dt>Authorization decision ID</dt>
          <dd>{approval.authorizationDecisionId}</dd>
          <dt>Agent</dt>
          <dd>{approval.agentDisplayName}</dd>
          <dt>Environment</dt>
          <dd>{approval.environmentName}</dd>
          <dt>Tool and action</dt>
          <dd>
            {approval.tool} / {approval.action}
          </dd>
          <dt>Resource type</dt>
          <dd>{approval.resourceType ?? 'Not supplied'}</dd>
          <dt>Reason</dt>
          <dd>{approval.reasonCode}</dd>
          <dt>Created</dt>
          <dd>{approval.createdAt.toLocaleString()}</dd>
          <dt>Pending expiry</dt>
          <dd>{approval.pendingExpiresAt.toLocaleString()}</dd>
          <dt>Resolved</dt>
          <dd>{approval.resolvedAt?.toLocaleString() ?? 'Not resolved'}</dd>
          <dt>Approved validity</dt>
          <dd>{approval.approvedValidUntil?.toLocaleString() ?? 'Not applicable'}</dd>
          <dt>Resolver</dt>
          <dd>
            {approval.resolvedByDisplayName === null
              ? 'Not resolved'
              : `${approval.resolvedByDisplayName} · ${approval.resolvedByRole ?? 'unknown role'}`}
          </dd>
          <dt>Execution report</dt>
          <dd>
            {approval.executionId === null ? (
              'Not started'
            ) : (
              <Link href={`/app/executions/${approval.executionId}`}>{approval.executionId}</Link>
            )}
          </dd>
        </dl>
      </section>
      <section className="panel">
        <h2>Review context</h2>
        <p>This is untrusted display-only context and was not used for policy evaluation.</p>
        {approval.sensitiveTelemetryRedacted ? (
          <p>Optional approval context is redacted for this role.</p>
        ) : approval.context.length === 0 ? (
          <p>No optional approval context was supplied.</p>
        ) : (
          <dl className="detail-grid">
            {approval.context.map((item) => (
              <div key={item.key}>
                <dt>{item.key}</dt>
                <dd>{displayContextValue(item.value)}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>
      <section>
        <h2>Matched rules</h2>
        {approval.matchedRules.length === 0 ? <p>No matched rule evidence exists.</p> : null}
        <ul>
          {approval.matchedRules.map((rule) => (
            <li key={`${rule.policyVersionId}:${rule.ruleKey}`}>
              {rule.policyKey} v{rule.policyVersion} / {rule.ruleKey}: {rule.effect} (
              {rule.reasonCode})
            </li>
          ))}
        </ul>
      </section>
      {approval.reviewerNote === null ? null : (
        <section>
          <h2>Reviewer note</h2>
          <p>{approval.reviewerNote}</p>
        </section>
      )}
      {canDecide ? (
        <section className="panel">
          <h2>Resolve request</h2>
          <p className="notice">
            Approval records a human decision. Bastion does not execute the action or issue an
            execution grant. Resolution is final.
          </p>
          <form
            action={`/api/control-plane/approvals/${approval.approvalRequestId}/approve`}
            method="post"
          >
            <label htmlFor="approveReviewerNote">Optional reviewer note</label>
            <textarea id="approveReviewerNote" name="reviewerNote" maxLength={500} />
            <button type="submit">Approve for bounded validity</button>
          </form>
          <form
            action={`/api/control-plane/approvals/${approval.approvalRequestId}/reject`}
            method="post"
          >
            <label htmlFor="rejectReviewerNote">Optional reviewer note</label>
            <textarea id="rejectReviewerNote" name="reviewerNote" maxLength={500} />
            <button type="submit" className="danger">
              Reject
            </button>
          </form>
        </section>
      ) : null}
    </>
  );
}
