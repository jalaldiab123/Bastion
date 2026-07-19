import { redirect } from 'next/navigation';

import { BastionWordmark } from '@bastion/ui';

import { currentPageSession } from '../../../server/page-session';

export const dynamic = 'force-dynamic';

export default async function MfaChallengePage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ error?: string }> }>) {
  if ((await currentPageSession()) !== null) redirect('/app');
  const { error } = await searchParams;
  return (
    <main className="auth-shell">
      <section className="auth-card">
        <BastionWordmark />
        <p className="eyebrow">Multi-factor authentication</p>
        <h1>Verify it’s you</h1>
        <p>Enter the six-digit code from your authenticator, or a one-time recovery code.</p>
        <form action="/api/auth/mfa/complete" method="post">
          <label htmlFor="code">Authentication or recovery code</label>
          <input autoComplete="one-time-code" id="code" maxLength={27} name="code" required />
          <button type="submit">Complete sign in</button>
        </form>
        {error === undefined ? null : <p role="alert">The code or challenge was not accepted.</p>}
      </section>
    </main>
  );
}
