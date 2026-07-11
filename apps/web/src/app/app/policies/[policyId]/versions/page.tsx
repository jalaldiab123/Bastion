import Link from 'next/link';
import { redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import { getPolicy, listPolicyVersions } from '@bastion/db';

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
      <p className="eyebrow">Immutable publication history</p>
      <h1>{policy.displayName} versions</h1>
      <p>
        <Link href={`/app/policies/${policy.id}`}>Back to policy</Link>
      </p>
      <div className="card-list">
        {versions.map((version) => (
          <section key={version.id}>
            <h2>Version {version.versionNumber}</h2>
            <p>
              Status: {version.status} · Draft revision: {version.draftRevision} · Created:{' '}
              {version.createdAt.toLocaleString()} · Published:{' '}
              {version.publishedAt?.toLocaleString() ?? 'Not published'} · Active:{' '}
              {policy.activeVersionId === version.id ? 'Yes' : 'No'}
            </p>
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
