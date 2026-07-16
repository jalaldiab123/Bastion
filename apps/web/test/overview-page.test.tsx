import { renderToStaticMarkup } from 'react-dom/server';

import { beforeEach, describe, expect, it, vi } from 'vitest';

const currentPageSession = vi.fn();
const countActiveIncidents = vi.fn();
const getObservabilitySummary = vi.fn();
const listAgents = vi.fn();
const listApprovalRequests = vi.fn();
const listAuthorizationDecisions = vi.fn();
const listGovernedHistory = vi.fn();
const listOrganizationEnvironments = vi.fn();
const listPolicies = vi.fn();
const redirect = vi.fn((location: string) => {
  throw new Error(`redirect:${location}`);
});

vi.mock('../src/server/page-session', () => ({ currentPageSession }));
vi.mock('../src/server/runtime', () => ({
  getWebRuntime: () => ({ config: { executionStartTtlSeconds: 900 }, database: {} }),
}));
vi.mock('@bastion/db', () => ({
  countActiveIncidents,
  getObservabilitySummary,
  listAgents,
  listApprovalRequests,
  listAuthorizationDecisions,
  listGovernedHistory,
  listOrganizationEnvironments,
  listPolicies,
}));
vi.mock('next/navigation', () => ({ redirect }));

const organizationId = '10000000-0000-4000-8000-000000000001';

describe('private organization overview', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentPageSession.mockResolvedValue({
      activeOrganization: { id: organizationId, name: 'Synthetic organization', slug: 'synthetic' },
      displayName: 'Synthetic owner',
      role: 'owner',
      sessionId: '20000000-0000-4000-8000-000000000001',
      userId: '30000000-0000-4000-8000-000000000001',
    });
    listAgents.mockResolvedValue([{ status: 'active' }, { status: 'disabled' }]);
    listOrganizationEnvironments.mockResolvedValue([{ status: 'active' }]);
    listPolicies.mockResolvedValue([{ status: 'active' }]);
    listApprovalRequests.mockResolvedValue({ hasNextPage: false, items: [], page: 1 });
    listAuthorizationDecisions.mockResolvedValue({ hasNextPage: false, items: [], page: 1 });
    countActiveIncidents.mockResolvedValue(31);
    listGovernedHistory.mockResolvedValue({
      asOf: new Date('2026-07-15T10:00:00.000Z'),
      items: [],
      nextCursor: null,
    });
    getObservabilitySummary.mockResolvedValue({
      approval: { approved: 0, expired: 0, medianWaitMilliseconds: null, pending: 0, rejected: 0 },
      asOf: new Date('2026-07-15T10:00:00.000Z'),
      authorizationCount: 0,
      authorizationToStartMedianMilliseconds: null,
      daily: [],
      effects: {
        allow: { count: 0, rate: 0 },
        approvalRequired: { count: 0, rate: 0 },
        deny: { count: 0, rate: 0 },
      },
      execution: {
        failed: 0,
        medianDurationMilliseconds: null,
        started: 0,
        startedWithoutResult: 0,
        succeeded: 0,
        successRate: 0,
      },
      recentFailures: [],
      repeatedDenials: [],
      topActions: [],
      topAgents: [],
    });
  });

  it('loads every dashboard value through the trusted active organization scope', async () => {
    const { default: OverviewPage } = await import('../src/app/app/page');
    const html = renderToStaticMarkup(await OverviewPage({ searchParams: Promise.resolve({}) }));
    for (const scopedCall of [
      listAgents,
      listOrganizationEnvironments,
      listPolicies,
      listAuthorizationDecisions,
      listApprovalRequests,
      getObservabilitySummary,
      countActiveIncidents,
      listGovernedHistory,
    ]) {
      expect(scopedCall.mock.calls[0]?.slice(0, 3)).toEqual([
        {},
        expect.objectContaining({ role: 'owner' }),
        organizationId,
      ]);
    }
    expect(html).toContain('Active agents');
    expect(html).toContain('Pending approvals');
    expect(html).toContain('Recent decision mix');
    expect(html).toContain('Recent governed actions');
    expect(html).toContain('Execution success');
    expect(html).toContain('>31<');
    expect(html).toContain('No authorization decisions');
  });

  it('redirects before querying when no authenticated session exists', async () => {
    currentPageSession.mockResolvedValue(null);
    const { default: OverviewPage } = await import('../src/app/app/page');
    await expect(OverviewPage({ searchParams: Promise.resolve({}) })).rejects.toThrow(
      'redirect:/login',
    );
    expect(listAgents).not.toHaveBeenCalled();
  });
});
