'use client';

import { useState, type FormEvent } from 'react';

type IssuanceResponse = Readonly<{
  credential?: string;
  error?: string;
  metadata?: Readonly<{ label: string; publicPrefix: string }>;
}>;

export function CredentialIssuer({ agentId }: Readonly<{ agentId: string }>) {
  const [issued, setIssued] = useState<IssuanceResponse | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setPending(true);
    setFailed(false);
    setIssued(null);
    try {
      const form = new FormData(event.currentTarget);
      const body = new URLSearchParams();
      for (const [key, value] of form.entries()) {
        if (typeof value === 'string') body.append(key, value);
      }
      const response = await fetch('/api/control-plane/agent-credentials/issue', {
        body,
        cache: 'no-store',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        method: 'POST',
        redirect: 'error',
      });
      const payload = (await response.json()) as IssuanceResponse;
      if (!response.ok || payload.credential === undefined) {
        setFailed(true);
        return;
      }
      event.currentTarget.reset();
      setIssued(payload);
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <section>
      <h2>Issue credential</h2>
      <p>The complete credential is shown once and cannot be retrieved later.</p>
      <form onSubmit={(event) => void submit(event)} autoComplete="off">
        <input type="hidden" name="agentId" value={agentId} />
        <label htmlFor="credentialLabel">Label</label>
        <input id="credentialLabel" name="label" maxLength={120} required />
        <label htmlFor="credentialExpiration">Expiration (optional RFC3339)</label>
        <input id="credentialExpiration" name="expiresAt" placeholder="2027-01-01T00:00:00Z" />
        <button type="submit" disabled={pending}>
          {pending ? 'Issuing…' : 'Issue credential'}
        </button>
      </form>
      {failed ? <p role="alert">Credential issuance was rejected.</p> : null}
      {issued?.credential === undefined ? null : (
        <div className="credential-reveal" role="status">
          <h3>Copy this credential now</h3>
          <p className="warning">It will disappear when cleared or when you leave this page.</p>
          <code>{issued.credential}</code>
          <div className="inline-form">
            <button
              type="button"
              onClick={() => void navigator.clipboard.writeText(issued.credential ?? '')}
            >
              Copy credential
            </button>
            <button type="button" className="secondary" onClick={() => setIssued(null)}>
              Clear credential
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
