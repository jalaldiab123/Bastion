import { redirect } from 'next/navigation';

import { listAvailableOrganizations } from '@bastion/db';
import { BastionWordmark } from '@bastion/ui';

import { currentPageSession } from '../../server/page-session';
import { getWebRuntime } from '../../server/runtime';

export const dynamic = 'force-dynamic';

export default async function OnboardingPage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ error?: string }> }>) {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization !== undefined) redirect('/app');
  const organizations = await listAvailableOrganizations(getWebRuntime().database, session);
  const { error } = await searchParams;

  return (
    <main className="auth-shell">
      <div className="auth-card">
        <div className="auth-card__brand">
          <BastionWordmark />
        </div>
        <p className="eyebrow">Organization onboarding</p>
        <h1>Set up your control plane</h1>
        <p>The creator becomes an owner and receives a default sandbox environment.</p>
        {organizations.length > 0 ? (
          <section>
            <h2>Open an existing organization</h2>
            <form action="/api/control-plane/organizations/switch" method="post">
              <label htmlFor="organizationId">Organization</label>
              <select id="organizationId" name="organizationId" required>
                <option value="">Select an organization</option>
                {organizations.map((organization) => (
                  <option key={organization.id} value={organization.id}>
                    {organization.name}
                  </option>
                ))}
              </select>
              <button type="submit">Open organization</button>
            </form>
          </section>
        ) : null}
        <h2>Create another organization</h2>
        <form action="/api/control-plane/organizations" method="post">
          <label htmlFor="name">Organization name</label>
          <input id="name" name="name" minLength={2} maxLength={120} required />
          <label htmlFor="slug">Organization slug</label>
          <input id="slug" name="slug" minLength={3} maxLength={63} pattern="[a-z0-9-]+" required />
          <button type="submit">Create organization</button>
        </form>
        {error !== undefined ? <p role="alert">Organization creation failed safely.</p> : null}
        <form action="/api/auth/logout" method="post">
          <button type="submit" className="secondary">
            Sign out
          </button>
        </form>
      </div>
    </main>
  );
}
