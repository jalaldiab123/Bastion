import { renderToStaticMarkup } from 'react-dom/server';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Role } from '@bastion/shared';

const currentPageSession = vi.fn();
const getApprovalRequest = vi.fn();
const listApprovalRequests = vi.fn();
const notFound = vi.fn(() => {
  throw new Error('not-found');
});
const redirect = vi.fn((location: string) => {
  throw new Error(`redirect:${location}`);
});

vi.mock('../src/server/page-session', () => ({ currentPageSession }));
vi.mock('../src/server/runtime', () => ({ getWebRuntime: () => ({ database: {} }) }));
vi.mock('@bastion/db', () => ({ getApprovalRequest, listApprovalRequests }));
vi.mock('next/navigation', () => ({ notFound, redirect }));

const organizationId = '10000000-0000-4000-8000-000000000001';
const approvalRequestId = '20000000-0000-4000-8000-000000000001';

function session(role: Role) {
  return {
    activeOrganization: { id: organizationId, name: 'Synthetic organization' },
    displayName: 'Synthetic reviewer',
    role,
    sessionId: '30000000-0000-4000-8000-000000000001',
    userId: '40000000-0000-4000-8000-000000000001',
  };
}

function detail(
  status: 'approved' | 'expired' | 'pending' | 'rejected' = 'pending',
  sensitiveTelemetryRedacted = false,
) {
  return {
    action: 'create',
    agentDisplayName: 'Synthetic agent',
    approvalRequestId,
    approvedValidUntil: null,
    authorizationDecisionId: '50000000-0000-4000-8000-000000000001',
    authorizationRequestId: '60000000-0000-4000-8000-000000000001',
    context: [
      { key: 'vendor', value: '<script>context-sentinel</script>' },
      { key: 'amount', value: 1250 },
    ],
    createdAt: new Date('2026-07-13T10:00:00.000Z'),
    credential: 'credential-sentinel',
    environmentName: 'Sandbox',
    executionId: null,
    idempotencyKey: 'idempotency-sentinel',
    matchedRules: [
      {
        effect: 'approval_required' as const,
        policyId: '70000000-0000-4000-8000-000000000001',
        policyKey: 'payment-controls',
        policyVersion: 1,
        policyVersionId: '80000000-0000-4000-8000-000000000001',
        reasonCode: 'PAYMENT_REVIEW_REQUIRED',
        ruleKey: 'review-payment',
      },
    ],
    pendingExpiresAt: new Date('2026-07-13T11:00:00.000Z'),
    policySnapshot: [],
    rawAttributes: 'attribute-sentinel',
    reasonCode: 'PAYMENT_REVIEW_REQUIRED',
    resolvedAt: null,
    resolvedByDisplayName: null,
    resolvedByRole: null,
    reviewerNote: null,
    resourceType: 'invoice',
    status,
    sensitiveTelemetryRedacted,
    tool: 'invoice_payment',
  };
}

describe('approval pages', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentPageSession.mockResolvedValue(session('owner'));
    getApprovalRequest.mockResolvedValue(detail());
    listApprovalRequests.mockResolvedValue({ hasNextPage: false, items: [], page: 1 });
  });

  it.each(['owner', 'admin', 'security_admin', 'operator'] as const)(
    'renders bounded review actions for %s without execution authority or hidden sensitive state',
    async (role) => {
      currentPageSession.mockResolvedValue(session(role));
      const restricted = role === 'operator';
      getApprovalRequest.mockResolvedValue(detail('pending', restricted));
      const { default: ApprovalPage } =
        await import('../src/app/app/approvals/[approvalRequestId]/page');
      const html = renderToStaticMarkup(
        await ApprovalPage({ params: Promise.resolve({ approvalRequestId }) }),
      );
      expect(html).toContain('Exact review record');
      expect(html).not.toContain('immutable');
      expect(html).toContain('Approve for bounded validity');
      expect(html).toContain('does not execute the action or issue an execution grant');
      if (restricted) {
        expect(html).toContain('Optional approval context is redacted for this role');
        expect(html).not.toContain('context-sentinel');
      } else {
        expect(html).toContain('&lt;script&gt;context-sentinel&lt;/script&gt;');
        expect(html).not.toContain('<script>context-sentinel</script>');
      }
      expect(html).not.toContain('credential-sentinel');
      expect(html).not.toContain('idempotency-sentinel');
      expect(html).not.toContain('attribute-sentinel');
    },
  );

  it('lets viewers review but never renders resolution controls', async () => {
    currentPageSession.mockResolvedValue(session('viewer'));
    getApprovalRequest.mockResolvedValue(detail('pending', true));
    const { default: ApprovalPage } =
      await import('../src/app/app/approvals/[approvalRequestId]/page');
    const html = renderToStaticMarkup(
      await ApprovalPage({ params: Promise.resolve({ approvalRequestId }) }),
    );
    expect(html).toContain('Review context');
    expect(html).toContain('Optional approval context is redacted for this role');
    expect(html).not.toContain('Approve for bounded validity');
    expect(html).not.toContain('Reject</button>');
  });

  it('does not render resolution controls after the request leaves pending state', async () => {
    getApprovalRequest.mockResolvedValue(detail('expired'));
    const { default: ApprovalPage } =
      await import('../src/app/app/approvals/[approvalRequestId]/page');
    const html = renderToStaticMarkup(
      await ApprovalPage({ params: Promise.resolve({ approvalRequestId }) }),
    );
    expect(html).toContain('expired');
    expect(html).not.toContain('Approve for bounded validity');
  });

  it('redirects stale sessions and makes foreign and nonexistent IDs equivalent', async () => {
    const { default: ApprovalPage } =
      await import('../src/app/app/approvals/[approvalRequestId]/page');
    currentPageSession.mockResolvedValue(null);
    await expect(ApprovalPage({ params: Promise.resolve({ approvalRequestId }) })).rejects.toThrow(
      'redirect:/login',
    );
    currentPageSession.mockResolvedValue(session('owner'));
    for (const inaccessibleId of [
      '90000000-0000-4000-8000-000000000001',
      'a0000000-0000-4000-8000-000000000001',
    ]) {
      getApprovalRequest.mockRejectedValueOnce(new Error('not found'));
      await expect(
        ApprovalPage({ params: Promise.resolve({ approvalRequestId: inaccessibleId }) }),
      ).rejects.toThrow('not-found');
    }
    expect(notFound).toHaveBeenCalledTimes(2);
  });

  it('bounds list pagination and status filters', async () => {
    const { default: ApprovalsPage } = await import('../src/app/app/approvals/page');
    const html = renderToStaticMarkup(
      await ApprovalsPage({
        searchParams: Promise.resolve({ page: '1000', status: 'not-a-status' }),
      }),
    );
    expect(listApprovalRequests).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ role: 'owner' }),
      organizationId,
      1,
      undefined,
    );
    expect(html).toContain('Approval is informational workflow state only');
  });
});
