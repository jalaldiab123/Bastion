import Link from 'next/link';
import { redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import { getPolicy, listPolicyVersions } from '@bastion/db';
import { PageHeader, StatusBadge } from '@bastion/ui';

import { currentPageSession } from '../../../../../server/page-session';
import { getWebRuntime } from '../../../../../server/runtime';

export const dynamic = 'force-dynamic';

export default async function PolicyVersionsPage({
  params,
}: Readonly<{ params: Promise<{ policyId: string }> }>) {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization === undefined || session.role === undefined)
    redirect('/onboarding');
  const actorRole = session.role;
  if (!hasPermission(actorRole, 'policy_versions:view')) redirect('/app');
  const { policyId } = await params;
  const runtime = getWebRuntime();
  const organizationId = session.activeOrganization.id;
  let policy: Awaited<ReturnType<typeof getPolicy>>;
  let versions: Awaited<ReturnType<typeof listPolicyVersions>>;
  try {
    [policy, versions] = await Promise.all([
      getPolicy(runtime.database, session, organizationId, policyId),
      listPolicyVersions(runtime.database, session, organizationId, policyId),
    ]);
  } catch {
    redirect('/app/policies');
  }

  return (
    <>
      <PageHeader
        actions={
          <Link className="button-link" href={`/app/policies/${policy.id}`}>
            Back to policy
          </Link>
        }
        eyebrow="Published version history"
        title={`${policy.displayName} versions`}
        description={
          <p>
            Published versions are read-only through service boundaries. Activating an older version
            changes the active pointer without rewriting history.
          </p>
        }
      />
      <div className="card-list">
        {versions.map((version) => (
          <section key={version.id}>
            <div className="panel-header">
              <h2>Version {version.versionNumber}</h2>
              <div className="action-row">
                <StatusBadge status={version.status} />
                {policy.activeVersionId === version.id ? (
                  <StatusBadge status="active">Active version</StatusBadge>
                ) : null}
              </div>
            </div>
            <dl className="detail-grid">
              <div>
                <dt>Draft revision</dt>
                <dd>{version.draftRevision}</dd>
              </div>
              <div>
                <dt>Created</dt>
                <dd>{version.createdAt.toLocaleString()}</dd>
              </div>
              <div>
                <dt>Published</dt>
                <dd>{version.publishedAt?.toLocaleString() ?? 'Not published'}</dd>
              </div>
            </dl>
            {version.status === 'published' && version.document !== undefined ? (
              <details>
                <summary>View published configuration</summary>
                <pre className="policy-document-readonly">
                  {JSON.stringify(version.document, null, 2)}
                </pre>
              </details>
            ) : null}
            {version.status === 'published' &&
            policy.activeVersionId !== version.id &&
            policy.status === 'active' &&
            hasPermission(actorRole, 'policy_versions:manage') ? (
              <form action="/api/control-plane/policy-versions/activate" method="post">
                <input type="hidden" name="policyId" value={policy.id} />
                <input type="hidden" name="versionId" value={version.id} />
                <button type="submit">Activate this version</button>
              </form>
            ) : null}
          </section>
        ))}
      </div>
    </>
  );
}
