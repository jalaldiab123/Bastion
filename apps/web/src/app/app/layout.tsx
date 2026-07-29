import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';

import { hasPermission } from '@bastion/auth';
import {
  DEVELOPMENT_DEMO_ORGANIZATION_ID,
  listAvailableOrganizations,
  listOrganizationEnvironments,
} from '@bastion/db';
import { BastionWordmark, Icon, StatusBadge } from '@bastion/ui';

import { currentPageSession } from '../../server/page-session';
import { getWebRuntime } from '../../server/runtime';
import { AppNavigation, type NavigationGroup } from './app-navigation';

export const dynamic = 'force-dynamic';

export default async function ControlPlaneLayout({ children }: Readonly<{ children: ReactNode }>) {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization === undefined || session.role === undefined)
    redirect('/onboarding');
  const runtime = getWebRuntime();
  const [organizations, environments] = await Promise.all([
    listAvailableOrganizations(runtime.database, session),
    listOrganizationEnvironments(runtime.database, session, session.activeOrganization.id),
  ]);
  const activeEnvironmentCount = environments.filter(
    (environment) => environment.status === 'active',
  ).length;
  const isDemoWorkspace =
    runtime.config.demoModeEnabled &&
    session.activeOrganization.id === DEVELOPMENT_DEMO_ORGANIZATION_ID;
  const navigationGroups: NavigationGroup[] = [
    {
      label: 'Overview',
      items: [{ href: '/app', icon: 'overview', label: 'Organization overview' }],
    },
    {
      label: 'Operations',
      items: [
        ...(hasPermission(session.role, 'history:view')
          ? [{ href: '/app/history', icon: 'history' as const, label: 'History' }]
          : []),
        ...(hasPermission(session.role, 'observability:view')
          ? [
              {
                href: '/app/observability',
                icon: 'observability' as const,
                label: 'Observability',
              },
            ]
          : []),
        ...(hasPermission(session.role, 'authorization_decisions:view')
          ? [
              {
                href: '/app/authorization-decisions',
                icon: 'decisions' as const,
                label: 'Authorization decisions',
              },
            ]
          : []),
        ...(hasPermission(session.role, 'approvals:view')
          ? [{ href: '/app/approvals', icon: 'approvals' as const, label: 'Approvals' }]
          : []),
        ...(hasPermission(session.role, 'executions:view')
          ? [{ href: '/app/executions', icon: 'executions' as const, label: 'Executions' }]
          : []),
        ...(hasPermission(session.role, 'incidents:view')
          ? [{ href: '/app/incidents', icon: 'incidents' as const, label: 'Incidents' }]
          : []),
      ],
    },
    {
      label: 'Control',
      items: [
        { href: '/app/agents', icon: 'agents', label: 'Agents' },
        ...(hasPermission(session.role, 'policies:view')
          ? [{ href: '/app/policies', icon: 'policies' as const, label: 'Policies' }]
          : []),
        ...(hasPermission(session.role, 'policies:simulate')
          ? [
              {
                href: '/app/policies/simulator',
                icon: 'activity' as const,
                label: 'Policy simulator',
              },
            ]
          : []),
        { href: '/app/environments', icon: 'environments', label: 'Environments' },
        ...(hasPermission(session.role, 'data_controls:view')
          ? [{ href: '/app/data-controls', icon: 'lock' as const, label: 'Data controls' }]
          : []),
        { href: '/app/developer', icon: 'activity', label: 'Developer integration' },
      ],
    },
    {
      label: 'Organization',
      items: [
        { href: '/app/members', icon: 'members', label: 'Members' },
        ...(hasPermission(session.role, 'activity:view')
          ? [{ href: '/app/activity', icon: 'activity' as const, label: 'Activity' }]
          : []),
      ],
    },
  ];

  return (
    <div className="app-shell">
      <aside className="app-sidebar">
        <Link aria-label="Bastion overview" className="app-sidebar__logo" href="/app">
          <BastionWordmark />
        </Link>
        <div className="organization-context">
          <span>Active organization</span>
          <strong>{session.activeOrganization.name}</strong>
          <StatusBadge status="active">{session.role.replaceAll('_', ' ')}</StatusBadge>
          {isDemoWorkspace ? <StatusBadge status="draft">Demo workspace</StatusBadge> : null}
        </div>
        <AppNavigation groups={navigationGroups} />
        <div className="app-sidebar__footer">
          <Link className="current-user" href="/account/security">
            <span aria-hidden="true">{session.displayName.slice(0, 1).toUpperCase()}</span>
            <div>
              <strong>{session.displayName}</strong>
              <small>{session.role.replaceAll('_', ' ')}</small>
            </div>
          </Link>
          <form action="/api/auth/logout" method="post">
            <button className="button-icon" title="Sign out" type="submit">
              <span className="sr-only">Sign out</span>↗
            </button>
          </form>
        </div>
      </aside>
      <div className="app-workspace">
        <header className="app-topbar">
          <details className="mobile-app-navigation">
            <summary aria-label="Open control plane navigation">
              <Icon name="menu" />
            </summary>
            <div>
              <AppNavigation groups={navigationGroups} />
            </div>
          </details>
          <Link className="mobile-app-logo" href="/app">
            <BastionWordmark />
          </Link>
          <div className="runtime-context" aria-label="Active control context">
            {isDemoWorkspace ? <span className="demo-mode-pill">Demo mode</span> : null}
            <span className="environment-count">
              <span aria-hidden="true" />
              {activeEnvironmentCount} active environment{activeEnvironmentCount === 1 ? '' : 's'}
            </span>
          </div>
          <form
            action="/api/control-plane/organizations/switch"
            className="organization-switcher"
            method="post"
          >
            <label htmlFor="organizationId">Organization</label>
            <select
              defaultValue={session.activeOrganization.id}
              id="organizationId"
              name="organizationId"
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
        <main className="app-content">{children}</main>
      </div>
    </div>
  );
}
