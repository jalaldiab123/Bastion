import { redirect } from 'next/navigation';

import { currentPageSession } from '../../server/page-session';

export const dynamic = 'force-dynamic';

export default async function OnboardingPage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ error?: string }> }>) {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization !== undefined) redirect('/app');
  const { error } = await searchParams;

  return (
    <main>
      <p className="eyebrow">Organization onboarding</p>
      <h1>Create an organization</h1>
      <p>The creator becomes an owner and receives a default sandbox environment.</p>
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
    </main>
  );
}
