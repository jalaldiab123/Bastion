import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';

import { hasPermission } from '@bastion/auth';
import { listAvailableOrganizations } from '@bastion/db';

import { currentPageSession } from '../../server/page-session';
import { getWebRuntime } from '../../server/runtime';

export const dynamic = 'force-dynamic';

export default async function ControlPlaneLayout({ children }: Readonly<{ children: ReactNode }>) {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization === undefined || session.role === undefined)
    redirect('/onboarding');
  const organizations = await listAvailableOrganizations(getWebRuntime().database, session);

  return (
    <div className="app-shell">
      <header className="app-header">
        <div>
          <p className="eyebrow">Bastion control plane</p>
          <strong>{session.displayName}</strong> · {session.role}
        </div>
        <form
          action="/api/control-plane/organizations/switch"
          method="post"
          className="inline-form"
        >
          <label htmlFor="organizationId">Active organization</label>
          <select
            id="organizationId"
            name="organizationId"
            defaultValue={session.activeOrganization.id}
            required
          >
            {organizations.map((organization) => (
              <option key={organization.id} value={organization.id}>
                {organization.name}
              </option>
            ))}
          </select>
          <button type="submit">Switch</button>
        </form>
      </header>
      <nav aria-label="Control plane">
        <Link href="/app">Organization</Link>
        <Link href="/app/members">Members</Link>
        <Link href="/app/environments">Environments</Link>
        <Link href="/app/agents">Agents</Link>
        {hasPermission(session.role, 'policies:view') ? (
          <Link href="/app/policies">Policies</Link>
        ) : null}
        {hasPermission(session.role, 'authorization_decisions:view') ? (
          <Link href="/app/authorization-decisions">Authorization Decisions</Link>
        ) : null}
        {hasPermission(session.role, 'approvals:view') ? (
          <Link href="/app/approvals">Approvals</Link>
        ) : null}
        {hasPermission(session.role, 'activity:view') ? (
          <Link href="/app/activity">Administrative Activity</Link>
        ) : null}
      </nav>
      <main>{children}</main>
      <footer>
        <form action="/api/auth/logout" method="post" className="inline-form">
          <button type="submit" className="secondary">
            Sign out
          </button>
        </form>
      </footer>
    </div>
  );
}
