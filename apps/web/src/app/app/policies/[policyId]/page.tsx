import Link from 'next/link';
import { redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import { getPolicy, getPolicyDraft } from '@bastion/db';
import { PageHeader, StatusBadge } from '@bastion/ui';

import { currentPageSession } from '../../../../server/page-session';
import { getWebRuntime } from '../../../../server/runtime';

export const dynamic = 'force-dynamic';

export default async function PolicyDetailPage({
  params,
}: Readonly<{ params: Promise<{ policyId: string }> }>) {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization === undefined || session.role === undefined)
    redirect('/onboarding');
  if (!hasPermission(session.role, 'policies:view')) redirect('/app');
  const { policyId } = await params;
  const runtime = getWebRuntime();
  const organizationId = session.activeOrganization.id;
  let policy: Awaited<ReturnType<typeof getPolicy>>;
  try {
    policy = await getPolicy(runtime.database, session, organizationId, policyId);
  } catch {
    redirect('/app/policies');
  }
  const draft = hasPermission(session.role, 'policy_drafts:manage')
    ? await getPolicyDraft(runtime.database, session, organizationId, policy.id)
    : null;

  return (
    <>
      <PageHeader
        actions={
          <>
            <Link className="button-link button--secondary" href="/app/policies">
              Back to policies
            </Link>
            <Link className="button-link" href={`/app/policies/${policy.id}/versions`}>
              Version history
            </Link>
          </>
        }
        eyebrow="Policy administration"
        title={policy.displayName}
        description={<p>{policy.description ?? 'No policy description has been provided.'}</p>}
      />
      <dl className="detail-grid">
        <div>
          <dt>Stable key</dt>
          <dd>{policy.key}</dd>
        </div>
        <div>
          <dt>Environment</dt>
          <dd>
            {policy.environmentName} ({policy.environmentKey})
          </dd>
        </div>
        <div>
          <dt>Status</dt>
          <dd>
            <StatusBadge status={policy.status} />
          </dd>
        </div>
        <div>
          <dt>Active version</dt>
          <dd>{policy.activeVersionNumber ?? 'None published'}</dd>
        </div>
      </dl>
      {hasPermission(session.role, 'policies:update') ? (
        <section>
          <h2>Policy metadata</h2>
          <form action="/api/control-plane/policies/update" method="post">
            <input type="hidden" name="policyId" value={policy.id} />
            <label htmlFor="policyDetailName">Display name</label>
            <input
              id="policyDetailName"
              name="displayName"
              defaultValue={policy.displayName}
              maxLength={120}
              required
            />
            <label htmlFor="policyDetailDescription">Description</label>
            <textarea
              id="policyDetailDescription"
              name="description"
              defaultValue={policy.description ?? ''}
              maxLength={500}
            />
            <button type="submit">Update metadata</button>
          </form>
        </section>
      ) : null}
      {hasPermission(session.role, 'policies:change_status') ? (
        <section>
          <h2>Policy status</h2>
          <form action="/api/control-plane/policies/status" method="post">
            <input type="hidden" name="policyId" value={policy.id} />
            <input
              type="hidden"
              name="status"
              value={policy.status === 'active' ? 'archived' : 'active'}
            />
            <button type="submit" className={policy.status === 'active' ? 'danger' : 'secondary'}>
              {policy.status === 'active' ? 'Archive policy' : 'Reactivate policy'}
            </button>
          </form>
        </section>
      ) : null}
      {draft === null &&
      policy.status === 'active' &&
      hasPermission(session.role, 'policy_drafts:manage') ? (
        <section>
          <h2>New draft</h2>
          <form action="/api/control-plane/policy-versions/draft" method="post">
            <input type="hidden" name="policyId" value={policy.id} />
            <button type="submit">Create draft from active version</button>
          </form>
        </section>
      ) : null}
      {draft !== null &&
      policy.status === 'active' &&
      hasPermission(session.role, 'policy_drafts:manage') ? (
        <section>
          <h2>Edit draft version {draft.versionNumber}</h2>
          <p className="notice">
            Revision {draft.draftRevision}. Saving validates and canonicalizes the document. Only
            the documented bounded policy language is accepted.
          </p>
          <form action="/api/control-plane/policy-versions/update" method="post">
            <input type="hidden" name="policyId" value={policy.id} />
            <input type="hidden" name="versionId" value={draft.id} />
            <input type="hidden" name="expectedRevision" value={draft.draftRevision} />
            <label htmlFor="policyDocument">Policy document JSON</label>
            <textarea
              id="policyDocument"
              className="policy-document"
              name="document"
              defaultValue={JSON.stringify(draft.document, null, 2)}
              maxLength={131_072}
              spellCheck={false}
              required
            />
            <button type="submit">Validate and save draft</button>
          </form>
          {hasPermission(session.role, 'policy_versions:manage') ? (
            <form action="/api/control-plane/policy-versions/publish" method="post">
              <input type="hidden" name="policyId" value={policy.id} />
              <input type="hidden" name="versionId" value={draft.id} />
              <input type="hidden" name="expectedRevision" value={draft.draftRevision} />
              <button type="submit">Publish and activate version {draft.versionNumber}</button>
            </form>
          ) : null}
        </section>
      ) : null}
    </>
  );
}
