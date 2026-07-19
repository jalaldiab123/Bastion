import { BastionWordmark } from '@bastion/ui';

import { LinkTokenExchange } from '../link-token-exchange';

export const dynamic = 'force-dynamic';

export default async function ResetPasswordPage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ error?: string }> }>) {
  const { error } = await searchParams;
  return (
    <main className="auth-shell">
      <section className="auth-card">
        <BastionWordmark />
        <LinkTokenExchange kind="password_reset" />
        <p className="eyebrow">Account recovery</p>
        <h1>Choose a new password</h1>
        <p>Use at least 12 characters. Bastion never truncates or normalizes your password.</p>
        <form action="/api/auth/password/reset" method="post">
          <label htmlFor="password">New password</label>
          <input
            autoComplete="new-password"
            id="password"
            maxLength={256}
            minLength={12}
            name="password"
            required
            type="password"
          />
          <button type="submit">Reset password and revoke sessions</button>
        </form>
        {error === undefined ? null : (
          <p role="alert">This reset challenge is invalid or expired.</p>
        )}
      </section>
    </main>
  );
}
