import { BastionWordmark } from '@bastion/ui';

import { LinkTokenExchange } from '../link-token-exchange';

export default function VerifyEmailPage() {
  return (
    <main className="auth-shell">
      <section className="auth-card">
        <BastionWordmark />
        <LinkTokenExchange kind="verification" />
        <p className="eyebrow">Email verification</p>
        <h1>Verify your email</h1>
        <p>
          Your one-time link is being exchanged securely. No token is retained in this page URL.
        </p>
        <form action="/api/auth/email/verify" method="post">
          <button type="submit">Complete email verification</button>
        </form>
      </section>
    </main>
  );
}
