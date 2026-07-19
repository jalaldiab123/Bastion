import { BastionWordmark } from '@bastion/ui';

import { LinkTokenExchange } from '../../link-token-exchange';
import { currentPageSession } from '../../../server/page-session';

export const dynamic = 'force-dynamic';

export default async function InvitationAcceptancePage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ error?: string }> }>) {
  const { error } = await searchParams;
  const session = await currentPageSession();
  return (
    <main className="auth-shell">
      <section className="auth-card">
        <BastionWordmark />
        <LinkTokenExchange kind="invitation" />
        <p className="eyebrow">Invitation-only access</p>
        <h1>Establish your Bastion account</h1>
        <p>The invitation proves control of the exact email address it was delivered to.</p>
        {session === null ? (
          <form action="/api/auth/invitations/accept" method="post">
            <label htmlFor="displayName">Your name</label>
            <input
              autoComplete="name"
              id="displayName"
              maxLength={120}
              name="displayName"
              required
            />
            <label htmlFor="password">Create password</label>
            <input
              autoComplete="new-password"
              id="password"
              maxLength={256}
              minLength={12}
              name="password"
              required
              type="password"
            />
            <button type="submit">Accept invitation</button>
          </form>
        ) : (
          <form action="/api/auth/invitations/accept-existing" method="post">
            <p>
              Signed in as <strong>{session.normalizedEmail}</strong>. The invitation must match
              this exact verified email.
            </p>
            <button type="submit">Accept with current account</button>
          </form>
        )}
        {error === undefined ? null : <p role="alert">This invitation is invalid or expired.</p>}
      </section>
    </main>
  );
}
