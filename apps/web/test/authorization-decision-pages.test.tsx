import { renderToStaticMarkup } from 'react-dom/server';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Role } from '@bastion/shared';

const currentPageSession = vi.fn();
const getAuthorizationDecision = vi.fn();
const listAuthorizationDecisions = vi.fn();
const notFound = vi.fn(() => {
  throw new Error('not-found');
});
const redirect = vi.fn((location: string) => {
  throw new Error(`redirect:${location}`);
});

vi.mock('../src/server/page-session', () => ({ currentPageSession }));
vi.mock('../src/server/runtime', () => ({ getWebRuntime: () => ({ database: {} }) }));
vi.mock('@bastion/db', () => ({ getAuthorizationDecision, listAuthorizationDecisions }));
vi.mock('next/navigation', () => ({ notFound, redirect }));

const organizationId = '10000000-0000-4000-8000-000000000001';
const decisionId = '20000000-0000-4000-8000-000000000001';
const requestId = '30000000-0000-4000-8000-000000000001';
const policyId = '40000000-0000-4000-8000-000000000001';
const versionId = '50000000-0000-4000-8000-000000000001';
const evidenceHash = 'a'.repeat(64);

function session(role: Role) {
  return {
    activeOrganization: { id: organizationId, name: 'Synthetic organization' },
    displayName: 'Synthetic reviewer',
    role,
    sessionId: '60000000-0000-4000-8000-000000000001',
    userId: '70000000-0000-4000-8000-000000000001',
  };
}

function detail() {
  return {
    action: 'create',
    agentDisplayName: 'Synthetic agent',
    arbitraryEvidenceJson: '{"private":"arbitrary-json-sentinel"}',
    credential: 'credential-sentinel',
    decidedAt: new Date('2026-07-12T12:00:00.000Z'),
    decisionId,
    defaulted: false,
    effect: 'allow' as const,
    engineVersion: '1.0.0',
    environmentName: 'Sandbox',
    executionId: null,
    idempotencyKey: 'idempotency-key-sentinel',
    matchedRules: [
      {
        effect: 'allow' as const,
        policyId,
        policyKey: 'payment-controls',
        policyVersion: 1,
        policyVersionId: versionId,
        reasonCode: 'PAYMENT_ALLOWED',
        ruleKey: 'allow-payment',
      },
    ],
    policySnapshot: [
      {
        documentHash: evidenceHash,
        policyId,
        policyKey: 'payment-controls',
        policyVersion: 1,
        policyVersionId: versionId,
      },
    ],
    privateAttributes: 'attribute-sentinel',
    reasonCode: 'PAYMENT_ALLOWED',
    requestId,
    resourceType: 'invoice',
    systemFailure: false,
    tool: 'invoice_payment',
  };
}

describe('authorization decision pages', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentPageSession.mockResolvedValue(session('owner'));
    getAuthorizationDecision.mockResolvedValue(detail());
    listAuthorizationDecisions.mockResolvedValue({ hasNextPage: false, items: [], page: 1 });
  });

  it.each(['owner', 'admin', 'security_admin', 'operator', 'viewer'] as const)(
    'renders bounded decision evidence for active %s users without sensitive values',
    async (role) => {
      currentPageSession.mockResolvedValue(session(role));
      const { default: DecisionPage } =
        await import('../src/app/app/authorization-decisions/[decisionId]/page');
      const html = renderToStaticMarkup(
        await DecisionPage({ params: Promise.resolve({ decisionId }) }),
      );
      expect(html).toContain('payment-controls');
      expect(html).toContain('allow-payment');
      expect(html).not.toMatch(/[a-f0-9]{64}/u);
      for (const sentinel of [
        'attribute-sentinel',
        'credential-sentinel',
        'idempotency-key-sentinel',
        'arbitrary-json-sentinel',
      ]) {
        expect(html).not.toContain(sentinel);
      }
    },
  );

  it('redirects inactive identities and stale organization membership safely', async () => {
    const { default: DecisionPage } =
      await import('../src/app/app/authorization-decisions/[decisionId]/page');
    currentPageSession.mockResolvedValue(null);
    await expect(DecisionPage({ params: Promise.resolve({ decisionId }) })).rejects.toThrow(
      'redirect:/login',
    );
    currentPageSession.mockResolvedValue({ ...session('viewer'), activeOrganization: undefined });
    await expect(DecisionPage({ params: Promise.resolve({ decisionId }) })).rejects.toThrow(
      'redirect:/onboarding',
    );
  });

  it('makes foreign and nonexistent decisions equivalent at the page boundary', async () => {
    const { default: DecisionPage } =
      await import('../src/app/app/authorization-decisions/[decisionId]/page');
    for (const inaccessibleId of [
      '80000000-0000-4000-8000-000000000001',
      '90000000-0000-4000-8000-000000000001',
    ]) {
      getAuthorizationDecision.mockRejectedValueOnce(new Error('not found'));
      await expect(
        DecisionPage({ params: Promise.resolve({ decisionId: inaccessibleId }) }),
      ).rejects.toThrow('not-found');
    }
    expect(notFound).toHaveBeenCalledTimes(2);
  });

  it('keeps list pagination bounded and internal', async () => {
    listAuthorizationDecisions.mockResolvedValue({
      hasNextPage: true,
      items: [{ ...detail(), matchedRules: undefined, policySnapshot: undefined }],
      page: 100,
    });
    const { default: DecisionsPage } = await import('../src/app/app/authorization-decisions/page');
    const html = renderToStaticMarkup(
      await DecisionsPage({ searchParams: Promise.resolve({ page: '1000' }) }),
    );
    expect(listAuthorizationDecisions).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ role: 'owner' }),
      organizationId,
      1,
    );
    expect(html).not.toMatch(/[a-f0-9]{64}/u);
    expect(html).not.toContain('attribute-sentinel');
  });
});
