import { redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';

import { currentPageSession } from '../../server/page-session';

export const dynamic = 'force-dynamic';

export default async function OrganizationPage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ error?: string }> }>) {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization === undefined || session.role === undefined)
    redirect('/onboarding');
  const { error } = await searchParams;

  return (
    <>
      <p className="eyebrow">Development control plane</p>
      <h1>{session.activeOrganization.name}</h1>
      <p>Organization slug: {session.activeOrganization.slug}</p>
      {error !== undefined ? <p role="alert">The organization operation was rejected.</p> : null}
      <section>
        <h2>Organization settings</h2>
        {hasPermission(session.role, 'organization:update') ? (
          <form action="/api/control-plane/organizations/update" method="post">
            <label htmlFor="name">Display name</label>
            <input
              id="name"
              name="name"
              defaultValue={session.activeOrganization.name}
              minLength={2}
              maxLength={120}
              required
            />
            <button type="submit">Update organization</button>
          </form>
        ) : (
          <p>Your role has read-only access to organization settings.</p>
        )}
      </section>
      <p className="warning">
        Checkpoint 2B development build. Agent functionality is not present.
      </p>
    </>
  );
}
