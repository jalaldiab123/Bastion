import { renderToStaticMarkup } from 'react-dom/server';

import { describe, expect, it, vi } from 'vitest';

const currentPageSession = vi.fn();
const redirect = vi.fn((location: string) => {
  throw new Error(`redirect:${location}`);
});

vi.mock('../src/server/page-session', () => ({ currentPageSession }));
vi.mock('next/navigation', () => ({ redirect }));

describe('private developer integration page', () => {
  it('protects the page with the current server-side session', async () => {
    currentPageSession.mockResolvedValue(null);
    const { default: Page } = await import('../src/app/app/developer/page');
    await expect(Page()).rejects.toThrow('redirect:/login');
  });

  it('renders truthful integration and retry boundaries without credentials', async () => {
    currentPageSession.mockResolvedValue({
      activeOrganization: { id: '10000000-0000-4000-8000-000000000001' },
      displayName: 'Developer',
      role: 'viewer',
    });
    const { default: Page } = await import('../src/app/app/developer/page');
    const html = renderToStaticMarkup(await Page());
    expect(html).toContain('Connect an agent to Bastion');
    expect(html).toContain('@bastion/sdk');
    expect(html).toContain('bastion-agent-sdk');
    expect(html).toContain('never retries a customer-owned external side effect');
    expect(html).toContain('cannot provide exactly-once external execution');
    expect(html).not.toContain('bst_agent_v1.');
  });
});
