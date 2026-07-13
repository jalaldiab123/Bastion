import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import { getApprovalRequest } from '@bastion/db';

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
      <p className="eyebrow">Exact immutable authorization review</p>
      <h1>Approval Request</h1>
      <p>
        <Link href="/app/approvals">Back to approvals</Link>
      </p>
      <section>
        <h2>{approval.status}</h2>
        <dl>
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
        </dl>
      </section>
      <section>
        <h2>Review context</h2>
        <p>This is untrusted display-only context and was not used for policy evaluation.</p>
        {approval.context.length === 0 ? <p>No optional approval context was supplied.</p> : null}
        <dl>
          {approval.context.map((item) => (
            <div key={item.key}>
              <dt>{item.key}</dt>
              <dd>{displayContextValue(item.value)}</dd>
            </div>
          ))}
        </dl>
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
        <section>
          <h2>Resolve request</h2>
          <p>Resolution is final. It does not execute the action or issue an execution grant.</p>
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
            <button type="submit" className="secondary">
              Reject
            </button>
          </form>
        </section>
      ) : null}
    </>
  );
}
