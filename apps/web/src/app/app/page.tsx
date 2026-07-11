import { redirect } from 'next/navigation';

import { currentPageSession } from '../../server/page-session';

export const dynamic = 'force-dynamic';

export default async function OrganizationPage() {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization === undefined) redirect('/onboarding');

  return (
    <main>
      <p className="eyebrow">Development control plane</p>
      <h1>{session.activeOrganization.name}</h1>
      <p>
        Signed in as {session.displayName}. Current role: {session.role}.
      </p>
      <section>
        <h2>Checkpoint 2A</h2>
        <p>Identity, session, organization ownership, and the default sandbox are active.</p>
        <p>Membership and environment administration arrive only after Checkpoint 2B approval.</p>
      </section>
      <form action="/api/auth/logout" method="post">
        <button type="submit">Sign out</button>
      </form>
    </main>
  );
}
