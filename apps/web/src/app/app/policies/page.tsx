import Link from 'next/link';
import { redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import { listOrganizationEnvironments, listPolicies } from '@bastion/db';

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
      <p className="eyebrow">Deterministic authorization configuration</p>
      <h1>Policies</h1>
      <p>
        Draft and publish bounded policy documents. Runtime authorization requests are not part of
        this phase.
      </p>
      {query.error === undefined ? null : (
        <p role="alert">
          {query.error === 'stale_revision'
            ? 'The draft changed in another request. Reload before saving.'
            : 'The policy operation was rejected.'}
        </p>
      )}
      {hasPermission(session.role, 'policies:simulate') ? (
        <p>
          <Link href="/app/policies/simulator">Open policy simulator</Link>
        </p>
      ) : null}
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
      <div className="card-list">
        {items.length === 0 ? <p>No policies exist in this organization.</p> : null}
        {items.map((policy) => (
          <section key={policy.id}>
            <h2>{policy.displayName}</h2>
            <p>
              Key: {policy.key} · Environment: {policy.environmentName} · Status: {policy.status} ·
              Active version: {policy.activeVersionNumber ?? 'None'}
            </p>
            <Link href={`/app/policies/${policy.id}`}>Manage policy</Link>
          </section>
        ))}
      </div>
    </>
  );
}
