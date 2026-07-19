import { BastionWordmark } from '@bastion/ui';

export const dynamic = 'force-dynamic';

export default async function ForgotPasswordPage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ sent?: string }> }>) {
  const { sent } = await searchParams;
  return (
    <main className="auth-shell">
      <section className="auth-card">
        <BastionWordmark />
        <p className="eyebrow">Account recovery</p>
        <h1>Reset your password</h1>
        <p>
          Enter your work email. If it belongs to an eligible Bastion account, we’ll send a one-time
          reset link.
        </p>
        <form action="/api/auth/password/forgot" method="post">
          <label htmlFor="email">Work email</label>
          <input autoComplete="email" id="email" name="email" required type="email" />
          <button type="submit">Send reset link</button>
        </form>
        {sent === undefined ? null : (
          <p role="status">If the account is eligible, a reset message has been sent.</p>
        )}
        <a className="text-link" href="/login">
          Return to sign in
        </a>
      </section>
    </main>
  );
}
