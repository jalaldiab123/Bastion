import { redirect } from 'next/navigation';

import { listDevelopmentIdentities } from '@bastion/db';

import { currentPageSession } from '../../server/page-session';
import { getWebRuntime } from '../../server/runtime';

export const dynamic = 'force-dynamic';

export default async function LoginPage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ error?: string }> }>) {
  const runtime = getWebRuntime();
  const session = await currentPageSession();
  if (session !== null) redirect(session.activeOrganization ? '/app' : '/onboarding');
  const identities = runtime.config.developmentAuthEnabled
    ? await listDevelopmentIdentities(runtime.database)
    : [];
  const { error } = await searchParams;

  return (
    <main>
      <p className="eyebrow">Development identity</p>
      <h1>Sign in to Bastion</h1>
      <p className="warning" role="status">
        Development-only authentication. This is not enterprise identity or production login.
      </p>
      {!runtime.config.developmentAuthEnabled ? (
        <p>Development authentication is disabled.</p>
      ) : (
        <form action="/api/auth/development/login" method="post">
          <label htmlFor="email">Synthetic development user</label>
          <select id="email" name="email" required>
            <option value="">Select a user</option>
            {identities.map((identity) => (
              <option key={identity.userId} value={identity.normalizedEmail}>
                {identity.displayName} ({identity.normalizedEmail})
              </option>
            ))}
          </select>
          <button type="submit">Sign in</button>
        </form>
      )}
      {error !== undefined ? (
        <p role="alert">Sign-in failed. Check the selection and retry.</p>
      ) : null}
    </main>
  );
}
