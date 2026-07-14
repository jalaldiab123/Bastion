import { redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import { listOrganizationEnvironments } from '@bastion/db';
import { PageHeader, StatusBadge } from '@bastion/ui';

import { currentPageSession } from '../../../server/page-session';
import { getWebRuntime } from '../../../server/runtime';

export const dynamic = 'force-dynamic';

export default async function EnvironmentsPage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ error?: string }> }>) {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization === undefined || session.role === undefined)
    redirect('/onboarding');
  const actorRole = session.role;
  const environments = await listOrganizationEnvironments(
    getWebRuntime().database,
    session,
    session.activeOrganization.id,
  );
  const { error } = await searchParams;

  return (
    <>
      <PageHeader
        eyebrow="Control"
        title="Environments"
        description={
          <p>
            Separate sandbox, staging, production, and custom contexts within the active
            organization.
          </p>
        }
      />
      {error !== undefined ? <p role="alert">The environment operation was rejected.</p> : null}
      {hasPermission(actorRole, 'environments:create') ? (
        <section>
          <h2>Create environment</h2>
          <form action="/api/control-plane/environments/create" method="post">
            <label htmlFor="environmentName">Display name</label>
            <input id="environmentName" name="name" maxLength={120} required />
            <label htmlFor="environmentKey">Stable key</label>
            <input
              id="environmentKey"
              name="key"
              minLength={2}
              maxLength={63}
              pattern="[a-z0-9-]+"
              required
            />
            <label htmlFor="environmentType">Type</label>
            <select id="environmentType" name="type" defaultValue="sandbox" required>
              <option value="sandbox">sandbox</option>
              <option value="staging">staging</option>
              <option value="production">production</option>
              <option value="custom">custom</option>
            </select>
            <button type="submit">Create environment</button>
          </form>
        </section>
      ) : null}
      <div className="table-shell">
        <table className="data-table">
          <thead>
            <tr>
              <th>Environment</th>
              <th>Type</th>
              <th>Status</th>
              <th>Administration</th>
            </tr>
          </thead>
          <tbody>
            {environments.map((environment) => (
              <tr key={environment.id}>
                <td>
                  <span className="table-primary">{environment.name}</span>
                  <span className="table-secondary">{environment.key}</span>
                </td>
                <td>{environment.type}</td>
                <td>
                  <StatusBadge status={environment.status} />
                </td>
                <td>
                  {hasPermission(actorRole, 'environments:update') ? (
                    <form
                      action="/api/control-plane/environments/update"
                      method="post"
                      className="inline-form"
                    >
                      <input type="hidden" name="environmentId" value={environment.id} />
                      <label htmlFor={`environment-${environment.id}`}>Display name</label>
                      <input
                        id={`environment-${environment.id}`}
                        name="name"
                        defaultValue={environment.name}
                        maxLength={120}
                        required
                      />
                      <button type="submit">Save name</button>
                    </form>
                  ) : null}
                  {hasPermission(actorRole, 'environments:change_status') ? (
                    <form
                      action="/api/control-plane/environments/status"
                      method="post"
                      className="inline-form"
                    >
                      <input type="hidden" name="environmentId" value={environment.id} />
                      <input
                        type="hidden"
                        name="status"
                        value={environment.status === 'active' ? 'disabled' : 'active'}
                      />
                      <button
                        type="submit"
                        className={environment.status === 'active' ? 'danger' : 'secondary'}
                      >
                        {environment.status === 'active'
                          ? 'Disable environment'
                          : 'Reactivate environment'}
                      </button>
                    </form>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
