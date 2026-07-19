'use client';

import { useState } from 'react';

export function MfaEnrollment({ initiallyEnabled }: Readonly<{ initiallyEnabled: boolean }>) {
  const [setupUri, setSetupUri] = useState<string | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<readonly string[] | null>(null);
  const [enabled, setEnabled] = useState(initiallyEnabled);
  const [error, setError] = useState(false);
  const [regenerationPassword, setRegenerationPassword] = useState('');
  const [regenerationCode, setRegenerationCode] = useState('');

  async function begin() {
    setError(false);
    const response = await fetch('/api/account/mfa/enroll', {
      body: '',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      method: 'POST',
    });
    if (!response.ok) return setError(true);
    const body = (await response.json()) as { setupUri: string };
    setSetupUri(body.setupUri);
  }

  async function confirm(formData: FormData) {
    setError(false);
    const response = await fetch('/api/account/mfa/confirm', {
      body: new URLSearchParams({ code: String(formData.get('code') ?? '') }),
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      method: 'POST',
    });
    if (!response.ok) return setError(true);
    const body = (await response.json()) as { recoveryCodes: readonly string[] };
    setSetupUri(null);
    setEnabled(true);
    setRecoveryCodes(body.recoveryCodes);
  }

  async function regenerate() {
    setError(false);
    const response = await fetch('/api/account/mfa/recovery/regenerate', {
      body: new URLSearchParams({
        currentPassword: regenerationPassword,
        mfaCode: regenerationCode,
      }),
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      method: 'POST',
    });
    if (!response.ok) return setError(true);
    const body = (await response.json()) as { recoveryCodes: readonly string[] };
    setSetupUri(null);
    setRegenerationPassword('');
    setRegenerationCode('');
    setRecoveryCodes(body.recoveryCodes);
  }

  if (recoveryCodes !== null) {
    return (
      <section className="settings-card" aria-live="polite">
        <h2>Store your recovery codes now</h2>
        <p>Each code works once. Bastion will not show this generation again.</p>
        <ul className="recovery-code-list">
          {recoveryCodes.map((code) => (
            <li key={code}>
              <code>{code}</code>
            </li>
          ))}
        </ul>
        <button type="button" onClick={() => setRecoveryCodes(null)}>
          I stored these codes
        </button>
      </section>
    );
  }
  return (
    <section className="settings-card">
      <h2>Authenticator app</h2>
      <p>Use a time-based authenticator to protect production control-plane access.</p>
      {setupUri === null ? (
        enabled ? null : (
          <button type="button" onClick={() => void begin()}>
            Set up MFA
          </button>
        )
      ) : (
        <>
          <p className="warning">This setup value is shown once. Do not share it.</p>
          <code className="one-time-secret">{setupUri}</code>
          <form action={confirm}>
            <label htmlFor="mfa-code">Six-digit confirmation code</label>
            <input
              autoComplete="one-time-code"
              id="mfa-code"
              maxLength={6}
              name="code"
              pattern="[0-9]{6}"
              required
            />
            <button type="submit">Enable MFA</button>
          </form>
        </>
      )}
      {error ? <p role="alert">The MFA operation was rejected.</p> : null}
      {setupUri === null && enabled ? (
        <div className="settings-card-nested">
          <h3>Regenerate recovery codes</h3>
          <p>Confirm your current password and an authenticator or recovery code.</p>
          <label htmlFor="recovery-regeneration-password">Current password</label>
          <input
            autoComplete="current-password"
            id="recovery-regeneration-password"
            maxLength={256}
            onChange={(event) => setRegenerationPassword(event.target.value)}
            required
            type="password"
            value={regenerationPassword}
          />
          <label htmlFor="recovery-regeneration-code">Authenticator or recovery code</label>
          <input
            autoComplete="one-time-code"
            id="recovery-regeneration-code"
            maxLength={27}
            minLength={6}
            onChange={(event) => setRegenerationCode(event.target.value)}
            required
            value={regenerationCode}
          />
          <button
            className="secondary"
            disabled={regenerationPassword.length === 0 || regenerationCode.length < 6}
            type="button"
            onClick={() => void regenerate()}
          >
            Regenerate recovery codes
          </button>
        </div>
      ) : null}
    </section>
  );
}
