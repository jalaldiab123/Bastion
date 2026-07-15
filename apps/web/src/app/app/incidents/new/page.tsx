import Link from 'next/link';
import { redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import { listOrganizationEnvironments } from '@bastion/db';
import { PageHeader } from '@bastion/ui';

import { currentPageSession } from '../../../../server/page-session';
import { getWebRuntime } from '../../../../server/runtime';

export const dynamic = 'force-dynamic';

export default async function NewIncidentPage() {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization === undefined || session.role === undefined)
    redirect('/onboarding');
  if (!hasPermission(session.role, 'incidents:manage')) redirect('/app/incidents');
  const environments = await listOrganizationEnvironments(
    getWebRuntime().database,
    session,
    session.activeOrganization.id,
  );
  return (
    <>
      <PageHeader
        actions={<Link href="/app/incidents">Cancel</Link>}
        eyebrow="Manual investigation"
        title="Create incident"
        description={
          <p>
            Record a bounded, tenant-scoped investigation. Summaries and notes may contain sensitive
            business context.
          </p>
        }
      />
      <section className="panel">
        <form action="/api/control-plane/incidents/create" method="post">
          <label htmlFor="title">Title</label>
          <input id="title" name="title" minLength={3} maxLength={160} required />
          <label htmlFor="summary">Summary</label>
          <textarea id="summary" name="summary" maxLength={4000} required rows={8} />
          <label htmlFor="severity">Severity</label>
          <select id="severity" name="severity" defaultValue="medium">
            <option value="low">Low</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
            <option value="critical">Critical</option>
          </select>
          <label htmlFor="environmentId">Environment scope</label>
          <select id="environmentId" name="environmentId" defaultValue="">
            <option value="">Organization-wide</option>
            {environments.map((environment) => (
              <option key={environment.id} value={environment.id}>
                {environment.name}
              </option>
            ))}
          </select>
          <button type="submit">Create incident</button>
        </form>
      </section>
    </>
  );
}
