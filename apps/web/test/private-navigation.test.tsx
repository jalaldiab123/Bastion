import { renderToStaticMarkup } from 'react-dom/server';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Role } from '@bastion/shared';

const currentPageSession = vi.fn();
const listAvailableOrganizations = vi.fn();
const listOrganizationEnvironments = vi.fn();
const redirect = vi.fn((location: string) => {
  throw new Error(`redirect:${location}`);
});

vi.mock('../src/server/page-session', () => ({ currentPageSession }));
vi.mock('../src/server/runtime', () => ({
  getWebRuntime: () => ({ config: { demoModeEnabled: true }, database: {} }),
}));
vi.mock('@bastion/db', () => ({
  DEVELOPMENT_DEMO_ORGANIZATION_ID: '60000000-0000-4000-8000-000000000001',
  listAvailableOrganizations,
  listOrganizationEnvironments,
}));
vi.mock('next/navigation', () => ({ redirect, usePathname: () => '/app' }));

function session(role: Role) {
  return {
    activeOrganization: {
      id: '10000000-0000-4000-8000-000000000001',
      name: 'Synthetic organization',
      slug: 'synthetic-organization',
    },
    displayName: 'Synthetic operator',
    role,
    sessionId: '20000000-0000-4000-8000-000000000001',
    userId: '30000000-0000-4000-8000-000000000001',
  };
}

describe('private application shell', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentPageSession.mockResolvedValue(session('owner'));
    listAvailableOrganizations.mockResolvedValue([
      { id: '10000000-0000-4000-8000-000000000001', name: 'Synthetic organization' },
    ]);
    listOrganizationEnvironments.mockResolvedValue([{ status: 'active' }, { status: 'active' }]);
  });

  it('redirects an unauthenticated request before rendering private navigation', async () => {
    currentPageSession.mockResolvedValue(null);
    const { default: Layout } = await import('../src/app/app/layout');
    await expect(Layout({ children: <p>private</p> })).rejects.toThrow('redirect:/login');
  });

  it('renders a responsive organization-scoped shell for an authorized owner', async () => {
    const { default: Layout } = await import('../src/app/app/layout');
    const html = renderToStaticMarkup(await Layout({ children: <p>private</p> }));
    expect(html).toContain('Synthetic organization');
    expect(html).toContain('Open control plane navigation');
    expect(html).toContain('Authorization decisions');
    expect(html).toContain('Executions');
    expect(html).toContain('History');
    expect(html).toContain('Observability');
    expect(html).toContain('Incidents');
    expect(html).toContain('Data controls');
    expect(html).toContain('Developer integration');
    expect(html).toContain('Policy simulator');
    expect(html).toContain('2 active environments');
    expect(html).toContain('href="/app/activity"');
    expect(html).toContain('Sign out');
  });

  it('does not expose mutation-only navigation to a viewer', async () => {
    currentPageSession.mockResolvedValue(session('viewer'));
    const { default: Layout } = await import('../src/app/app/layout');
    const html = renderToStaticMarkup(await Layout({ children: <p>private</p> }));
    expect(html).toContain('Policies');
    expect(html).toContain('Executions');
    expect(html).toContain('History');
    expect(html).toContain('Observability');
    expect(html).toContain('Incidents');
    expect(html).not.toContain('Data controls');
    expect(html).toContain('Developer integration');
    expect(html).not.toContain('Policy simulator');
    expect(html).not.toContain('href="/app/activity"');
  });
});
