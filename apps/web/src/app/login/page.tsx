import { redirect } from 'next/navigation';

import { listDevelopmentIdentities } from '@bastion/db';
import { BastionWordmark } from '@bastion/ui';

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
    <main className="auth-shell">
      <div className="auth-card">
        <div className="auth-card__brand">
          <BastionWordmark />
        </div>
        <p className="eyebrow">Private control plane</p>
        <h1>Sign in to Bastion</h1>
        <p>
          Operate agent identities, policy, approvals, governed history, incidents, and telemetry
          controls from one tenant-scoped workspace.
        </p>
        {runtime.config.humanAuthenticationMode === 'password' ? (
          <>
            <p className="auth-note">Invitation-only access for Bastion customer organizations.</p>
            <form action="/api/auth/password/login" method="post">
              <label htmlFor="email">Work email</label>
              <input autoComplete="username" id="email" name="email" required type="email" />
              <label htmlFor="password">Password</label>
              <input
                autoComplete="current-password"
                id="password"
                maxLength={256}
                name="password"
                required
                type="password"
              />
              <button type="submit">Sign in securely</button>
            </form>
            <a className="text-link" href="/forgot-password">
              Forgot your password?
            </a>
          </>
        ) : runtime.config.developmentAuthEnabled ? (
          <>
            <p className="warning" role="status">
              Development-only authentication. This is not production login.
            </p>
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
              <button type="submit">Continue to control plane</button>
            </form>
          </>
        ) : (
          <p>Authentication is not available in this environment.</p>
        )}
        {error !== undefined ? (
          <p role="alert">Sign-in failed. Check the selection and retry.</p>
        ) : null}
      </div>
      {runtime.config.demoModeEnabled ? (
        <aside className="demo-entry-card">
          <div className="demo-entry-card__glow" />
          <p className="eyebrow">Guided local workspace</p>
          <h2>Explore the Bastion demo</h2>
          <p>
            Enter a synthetic enterprise workspace with the complete governed lifecycle backed by
            local PostgreSQL data.
          </p>
          <ul>
            <li>Northstar Labs — Demo</li>
            <li>Production, staging, and sandbox controls</li>
            <li>History, observability, and manual incident examples</li>
            <li>No real credentials or customer data</li>
          </ul>
          <form action="/api/auth/development/demo" method="post">
            <input name="intent" type="hidden" value="enter_demo" />
            <button className="button-demo" type="submit">
              Enter demo workspace
            </button>
          </form>
          <small>Available only while explicit local demo mode is enabled.</small>
        </aside>
      ) : null}
    </main>
  );
}
