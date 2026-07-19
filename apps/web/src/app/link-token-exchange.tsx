'use client';

import { useEffect, useState } from 'react';

export function LinkTokenExchange({
  kind,
}: Readonly<{ kind: 'invitation' | 'password_reset' | 'verification' }>) {
  const [state, setState] = useState<'invalid' | 'working'>('working');

  useEffect(() => {
    const token = window.location.hash.slice(1);
    if (token.length === 0) {
      void Promise.resolve().then(() => setState('invalid'));
      return;
    }
    window.history.replaceState(null, '', window.location.pathname);
    void fetch('/api/auth/token-exchange', {
      body: JSON.stringify({ kind, token }),
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    })
      .then(async (response) => {
        if (!response.ok) throw new Error('exchange rejected');
        const body = (await response.json()) as { redirectTo: string };
        window.location.replace(body.redirectTo);
      })
      .catch(() => setState('invalid'));
  }, [kind]);

  return state === 'working' ? (
    <p role="status">Securing your one-time link…</p>
  ) : (
    <p role="alert">This link is invalid or has expired.</p>
  );
}
