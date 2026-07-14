import { renderToStaticMarkup } from 'react-dom/server';

import { beforeEach, describe, expect, it, vi } from 'vitest';

const currentPageSession = vi.fn();
const listDevelopmentIdentities = vi.fn();
const runtime = {
  config: { demoModeEnabled: false, developmentAuthEnabled: true },
  database: {},
};

vi.mock('../src/server/page-session', () => ({ currentPageSession }));
vi.mock('../src/server/runtime', () => ({ getWebRuntime: () => runtime }));
vi.mock('@bastion/db', () => ({ listDevelopmentIdentities }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));

describe('private demo entry', () => {
  beforeEach(() => {
    currentPageSession.mockResolvedValue(null);
    listDevelopmentIdentities.mockResolvedValue([]);
    runtime.config.demoModeEnabled = false;
  });

  it('is hidden by default', async () => {
    const { default: LoginPage } = await import('../src/app/login/page');
    const html = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({}) }));
    expect(html).not.toContain('Enter demo workspace');
  });

  it('renders a clearly synthetic local entry only when explicitly enabled', async () => {
    runtime.config.demoModeEnabled = true;
    const { default: LoginPage } = await import('../src/app/login/page');
    const html = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain('Explore the Bastion demo');
    expect(html).toContain('Northstar Labs — Demo');
    expect(html).toContain('action="/api/auth/development/demo"');
    expect(html).toContain('No real credentials or customer data');
  });
});
