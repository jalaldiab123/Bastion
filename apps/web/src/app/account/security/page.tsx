import Link from 'next/link';
import { redirect } from 'next/navigation';

import { BastionWordmark, PageHeader } from '@bastion/ui';

import { currentPageSession } from '../../../server/page-session';
import { MfaEnrollment } from './security-client';

export const dynamic = 'force-dynamic';

export default async function AccountSecurityPage() {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  return (
    <main className="account-shell">
      <header className="account-header">
        <Link href="/app">
          <BastionWordmark />
        </Link>
        <Link href="/app">Return to control plane</Link>
      </header>
      <PageHeader
        eyebrow="Personal account"
        title="Security"
        description={
          <p>Manage your password, multi-factor authentication, recovery, and active sessions.</p>
        }
      />
      {session.authenticationMethod === 'development' ? (
        <p className="warning">
          Production account security is unavailable for development identities.
        </p>
      ) : (
        <>
          <section className="settings-card">
            <h2>Change password</h2>
            <form action="/api/account/password/change" method="post">
              <label htmlFor="currentPassword">Current password</label>
              <input
                autoComplete="current-password"
                id="currentPassword"
                maxLength={256}
                name="currentPassword"
                required
                type="password"
              />
              <label htmlFor="newPassword">New password</label>
              <input
                autoComplete="new-password"
                id="newPassword"
                maxLength={256}
                minLength={12}
                name="newPassword"
                required
                type="password"
              />
              <label htmlFor="password-change-mfa-code">
                Authenticator or recovery code (required when MFA is enabled)
              </label>
              <input
                autoComplete="one-time-code"
                id="password-change-mfa-code"
                maxLength={27}
                name="mfaCode"
              />
              <button type="submit">Change password and rotate session</button>
            </form>
          </section>
          <MfaEnrollment initiallyEnabled={session.mfaVerifiedAt instanceof Date} />
          <section className="settings-card">
            <h2>Disable MFA</h2>
            <p>
              Confirm your current password and an authenticator or recovery code. Bastion revokes
              every other session.
            </p>
            <form action="/api/account/mfa/remove" method="post">
              <label htmlFor="mfa-remove-password">Current password</label>
              <input
                autoComplete="current-password"
                id="mfa-remove-password"
                maxLength={256}
                name="currentPassword"
                required
                type="password"
              />
              <label htmlFor="mfa-remove-code">Authenticator or recovery code</label>
              <input
                autoComplete="one-time-code"
                id="mfa-remove-code"
                maxLength={27}
                minLength={6}
                name="mfaCode"
                required
              />
              <button className="danger" type="submit">
                Disable MFA
              </button>
            </form>
          </section>
        </>
      )}
      <Link href="/account/sessions">Review active sessions</Link>
    </main>
  );
}
