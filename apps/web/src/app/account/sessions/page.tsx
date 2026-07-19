import Link from 'next/link';
import { redirect } from 'next/navigation';

import { listHumanSessions } from '@bastion/db';
import { BastionWordmark, PageHeader, StatusBadge } from '@bastion/ui';

import { currentPageSession } from '../../../server/page-session';
import { getWebRuntime } from '../../../server/runtime';

export const dynamic = 'force-dynamic';

export default async function AccountSessionsPage() {
  const context = await currentPageSession();
  if (context === null) redirect('/login');
  const sessions = await listHumanSessions(getWebRuntime().database, context);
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
        title="Sessions"
        description={
          <p>
            Review safe client labels and revoke access. Network addresses and user-agent strings
            are not exposed.
          </p>
        }
      />
      <form action="/api/account/sessions/revoke-others" method="post">
        <button className="danger" type="submit">
          Revoke all other sessions
        </button>
      </form>
      <div className="table-shell">
        <table className="data-table">
          <thead>
            <tr>
              <th>Client</th>
              <th>Authentication</th>
              <th>Last used</th>
              <th>Status</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {sessions.map((session) => (
              <tr key={session.id}>
                <td>{session.clientLabel}</td>
                <td>{session.authenticationMethod.replaceAll('_', ' ')}</td>
                <td>{session.lastUsedAt.toISOString()}</td>
                <td>
                  <StatusBadge status={session.revokedAt === null ? 'active' : 'revoked'}>
                    {session.current
                      ? 'Current'
                      : session.revokedAt === null
                        ? 'Active'
                        : 'Revoked'}
                  </StatusBadge>
                </td>
                <td>
                  {session.revokedAt === null && !session.current ? (
                    <form action="/api/account/sessions/revoke" method="post">
                      <input name="sessionId" type="hidden" value={session.id} />
                      <button type="submit">Revoke</button>
                    </form>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </main>
  );
}
