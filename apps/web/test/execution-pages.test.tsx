import { renderToStaticMarkup } from 'react-dom/server';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Role } from '@bastion/shared';

const currentPageSession = vi.fn();
const getExecution = vi.fn();
const listExecutions = vi.fn();
const notFound = vi.fn(() => {
  throw new Error('not-found');
});
const redirect = vi.fn((location: string) => {
  throw new Error(`redirect:${location}`);
});

vi.mock('../src/server/page-session', () => ({ currentPageSession }));
vi.mock('../src/server/runtime', () => ({ getWebRuntime: () => ({ database: {} }) }));
vi.mock('@bastion/db', () => ({ getExecution, listExecutions }));
vi.mock('next/navigation', () => ({ notFound, redirect }));

const organizationId = '10000000-0000-4000-8000-000000000001';
const executionId = '20000000-0000-4000-8000-000000000001';

function session(role: Role) {
  return {
    activeOrganization: { id: organizationId, name: 'Synthetic organization' },
    displayName: 'Synthetic reviewer',
    role,
    sessionId: '30000000-0000-4000-8000-000000000001',
    userId: '40000000-0000-4000-8000-000000000001',
  };
}

function detail(sensitiveTelemetryRedacted = false) {
  return {
    action: 'create',
    agentDisplayName: 'Synthetic agent',
    agentId: '50000000-0000-4000-8000-000000000001',
    approvalRequestId: '60000000-0000-4000-8000-000000000001',
    authorizationDecisionId: '70000000-0000-4000-8000-000000000001',
    authorizationRequestId: '80000000-0000-4000-8000-000000000001',
    credential: 'credential-sentinel',
    environmentName: 'Sandbox',
    executionId,
    externalReference: '<script>external-reference-sentinel</script>',
    hash: 'a'.repeat(64),
    idempotencyKey: 'idempotency-key-sentinel',
    matchedRules: [
      {
        effect: 'allow' as const,
        policyId: '90000000-0000-4000-8000-000000000001',
        policyKey: 'payment-controls',
        policyVersion: 2,
        policyVersionId: 'a0000000-0000-4000-8000-000000000001',
        reasonCode: 'PAYMENT_ALLOWED',
        ruleKey: 'allow-payment',
      },
    ],
    rawJson: '{"unsafe":"arbitrary-json-sentinel"}',
    reportedAt: new Date('2026-07-15T10:01:00.000Z'),
    resourceType: 'invoice',
    resultCode: 'PAYMENT_RECORDED',
    resultMetadata: [{ key: 'receipt', value: '<img src=x onerror=metadata-sentinel>' }],
    sensitiveTelemetryRedacted,
    startedAt: new Date('2026-07-15T10:00:00.000Z'),
    status: 'succeeded' as const,
    tool: 'invoice_payment',
  };
}

describe('execution pages', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentPageSession.mockResolvedValue(session('owner'));
    getExecution.mockResolvedValue(detail());
    listExecutions.mockResolvedValue({ hasNextPage: false, items: [], page: 1 });
  });

  it.each(['owner', 'admin', 'security_admin', 'operator', 'viewer'] as const)(
    'renders safe execution evidence for active %s users',
    async (role) => {
      currentPageSession.mockResolvedValue(session(role));
      const restricted = role === 'operator' || role === 'viewer';
      getExecution.mockResolvedValue(detail(restricted));
      const { default: ExecutionPage } =
        await import('../src/app/app/executions/[executionId]/page');
      const html = renderToStaticMarkup(
        await ExecutionPage({ params: Promise.resolve({ executionId }) }),
      );
      expect(html).toContain('Execution status is reported by the agent');
      if (restricted) {
        expect(html).toContain('Optional telemetry is redacted for this role');
        expect(html).not.toContain('external-reference-sentinel');
        expect(html).not.toContain('metadata-sentinel');
      } else {
        expect(html).toContain('&lt;script&gt;external-reference-sentinel&lt;/script&gt;');
        expect(html).not.toContain('<script>external-reference-sentinel</script>');
        expect(html).toContain('&lt;img src=x onerror=metadata-sentinel&gt;');
        expect(html).not.toContain('<img src=x onerror=metadata-sentinel>');
      }
      expect(html).not.toMatch(/[a-f0-9]{64}/u);
      for (const sentinel of [
        'credential-sentinel',
        'idempotency-key-sentinel',
        'arbitrary-json-sentinel',
      ]) {
        expect(html).not.toContain(sentinel);
      }
    },
  );

  it('redirects inactive identities and treats foreign and nonexistent IDs equivalently', async () => {
    const { default: ExecutionPage } = await import('../src/app/app/executions/[executionId]/page');
    currentPageSession.mockResolvedValue(null);
    await expect(ExecutionPage({ params: Promise.resolve({ executionId }) })).rejects.toThrow(
      'redirect:/login',
    );
    currentPageSession.mockResolvedValue(session('viewer'));
    for (const inaccessibleId of [
      'b0000000-0000-4000-8000-000000000001',
      'c0000000-0000-4000-8000-000000000001',
    ]) {
      getExecution.mockRejectedValueOnce(new Error('not found'));
      await expect(
        ExecutionPage({ params: Promise.resolve({ executionId: inaccessibleId }) }),
      ).rejects.toThrow('not-found');
    }
    expect(notFound).toHaveBeenCalledTimes(2);
  });

  it('bounds list pagination and keeps runtime evidence out of administrative activity', async () => {
    listExecutions.mockResolvedValue({
      hasNextPage: true,
      items: [detail()],
      page: 1,
    });
    const { default: ExecutionsPage } = await import('../src/app/app/executions/page');
    const html = renderToStaticMarkup(
      await ExecutionsPage({ searchParams: Promise.resolve({ page: '1000' }) }),
    );
    expect(listExecutions).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ role: 'owner' }),
      organizationId,
      1,
    );
    expect(html).toContain('Execution status is reported by the agent');
    expect(html).not.toContain('credential-sentinel');
  });
});
