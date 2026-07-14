import Link from 'next/link';
import { redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import { listOrganizationEnvironments, listPolicies } from '@bastion/db';
import { EmptyState, PageHeader, StatusBadge } from '@bastion/ui';

import { currentPageSession } from '../../../server/page-session';
import { getWebRuntime } from '../../../server/runtime';

export const dynamic = 'force-dynamic';

export default async function PoliciesPage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ error?: string }> }>) {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization === undefined || session.role === undefined)
    redirect('/onboarding');
  if (!hasPermission(session.role, 'policies:view')) redirect('/app');
  const runtime = getWebRuntime();
  const organizationId = session.activeOrganization.id;
  const [items, environments, query] = await Promise.all([
    listPolicies(runtime.database, session, organizationId),
    listOrganizationEnvironments(runtime.database, session, organizationId),
    searchParams,
  ]);

  return (
    <>
      <PageHeader
        actions={
          hasPermission(session.role, 'policies:simulate') ? (
            <Link className="button-link" href="/app/policies/simulator">
              Open simulator
            </Link>
          ) : undefined
        }
        eyebrow="Control"
        title="Policies"
        description={
          <p>Draft, validate, publish, and activate deterministic authorization configuration.</p>
        }
      />
      {query.error === undefined ? null : (
        <p role="alert">
          {query.error === 'stale_revision'
            ? 'The draft changed in another request. Reload before saving.'
            : 'The policy operation was rejected.'}
        </p>
      )}
      {hasPermission(session.role, 'policies:create') ? (
        <section>
          <h2>Create policy</h2>
          <form action="/api/control-plane/policies/create" method="post">
            <label htmlFor="policyDisplayName">Display name</label>
            <input id="policyDisplayName" name="displayName" maxLength={120} required />
            <label htmlFor="policyKey">Stable key</label>
            <input id="policyKey" name="key" minLength={3} maxLength={63} required />
            <label htmlFor="policyEnvironment">Environment</label>
            <select id="policyEnvironment" name="environmentId" required>
              <option value="">Select an active environment</option>
              {environments
                .filter((environment) => environment.status === 'active')
                .map((environment) => (
                  <option key={environment.id} value={environment.id}>
                    {environment.name} ({environment.key})
                  </option>
                ))}
            </select>
            <label htmlFor="policyDescription">Description (optional)</label>
            <textarea id="policyDescription" name="description" maxLength={500} />
            <button type="submit">Create policy and draft</button>
          </form>
        </section>
      ) : null}
      {items.length === 0 ? (
        <EmptyState title="No policies configured">
          Create a bounded draft for an active environment when ready.
        </EmptyState>
      ) : (
        <div className="table-shell">
          <table className="data-table">
            <thead>
              <tr>
                <th>Policy</th>
                <th>Environment</th>
                <th>Status</th>
                <th>Active version</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((policy) => (
                <tr key={policy.id}>
                  <td>
                    <span className="table-primary">{policy.displayName}</span>
                    <span className="table-secondary">{policy.key}</span>
                  </td>
                  <td>{policy.environmentName}</td>
                  <td>
                    <StatusBadge status={policy.status} />
                  </td>
                  <td>
                    {policy.activeVersionNumber === null ||
                    policy.activeVersionNumber === undefined ? (
                      <StatusBadge status="draft">No published version</StatusBadge>
                    ) : (
                      `Version ${policy.activeVersionNumber}`
                    )}
                  </td>
                  <td>
                    <Link className="table-link" href={`/app/policies/${policy.id}`}>
                      Manage policy
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
