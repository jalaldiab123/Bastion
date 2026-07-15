import { renderToStaticMarkup } from 'react-dom/server';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Role } from '@bastion/shared';

const currentPageSession = vi.fn();
const getGovernedHistory = vi.fn();
const getIncident = vi.fn();
const getObservabilitySummary = vi.fn();
const listAgents = vi.fn();
const listGovernedHistory = vi.fn();
const listIncidents = vi.fn();
const listOrganizationEnvironments = vi.fn();
const listPolicies = vi.fn();
const listTelemetryDataControls = vi.fn();
const notFound = vi.fn(() => {
  throw new Error('not-found');
});
const redirect = vi.fn((location: string) => {
  throw new Error(`redirect:${location}`);
});

vi.mock('../src/server/page-session', () => ({ currentPageSession }));
vi.mock('../src/server/runtime', () => ({
  getWebRuntime: () => ({
    config: { executionStartTtlSeconds: 900 },
    database: {},
  }),
}));
vi.mock('@bastion/db', () => ({
  getGovernedHistory,
  getIncident,
  getObservabilitySummary,
  listAgents,
  listGovernedHistory,
  listIncidents,
  listOrganizationEnvironments,
  listPolicies,
  listTelemetryDataControls,
}));
vi.mock('next/navigation', () => ({ notFound, redirect }));

const organizationId = '10000000-0000-4000-8000-000000000001';
const requestId = '20000000-0000-4000-8000-000000000001';
const incidentId = '30000000-0000-4000-8000-000000000001';
const timestamp = new Date('2026-07-15T10:00:00.000Z');

function session(role: Role) {
  return {
    activeOrganization: { id: organizationId, name: 'Synthetic organization' },
    displayName: 'Synthetic operator',
    role,
    sessionId: '40000000-0000-4000-8000-000000000001',
    userId: '50000000-0000-4000-8000-000000000001',
  };
}

function historyDetail(sensitiveTelemetryRedacted = false) {
  return {
    action: 'pay',
    agentDisplayName: 'Invoice agent',
    approvalContext: sensitiveTelemetryRedacted
      ? []
      : [{ key: 'vendor', value: '<script>approval-context-sentinel</script>' }],
    approvalRequestId: null,
    approvalState: 'none' as const,
    authorizationDecisionId: '60000000-0000-4000-8000-000000000001',
    authorizationEffect: 'allow' as const,
    authorizationRequestId: requestId,
    environmentName: 'Production',
    executionId: '70000000-0000-4000-8000-000000000001',
    executionState: 'succeeded' as const,
    externalReference: sensitiveTelemetryRedacted
      ? null
      : '<img src=x onerror=external-reference-sentinel>',
    incidents: [],
    latestLifecycleAt: timestamp,
    lifecycleState: 'succeeded' as const,
    matchedRules: [],
    policyReason: 'PAYMENT_ALLOWED',
    receivedAt: timestamp,
    reportedAt: timestamp,
    resolvedAt: null,
    resourceType: 'invoice',
    resultCode: 'PAYMENT_RECORDED',
    resultMetadata: sensitiveTelemetryRedacted
      ? []
      : [{ key: 'receipt', value: '<svg onload=result-metadata-sentinel>' }],
    sensitiveTelemetryRedacted,
    startedAt: timestamp,
    tool: 'payments',
  };
}

describe('Phase 8 private pages', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentPageSession.mockResolvedValue(session('owner'));
    listAgents.mockResolvedValue([]);
    listOrganizationEnvironments.mockResolvedValue([]);
    listPolicies.mockResolvedValue([]);
    listIncidents.mockResolvedValue({ hasNextPage: false, items: [], page: 1 });
    listGovernedHistory.mockResolvedValue({
      asOf: timestamp,
      items: [],
      nextCursor: null,
    });
    getGovernedHistory.mockResolvedValue(historyDetail());
    listTelemetryDataControls.mockResolvedValue([
      {
        approvalContextAllowedKeys: ['invoice_id'],
        approvalContextBlockedKeys: [],
        approvalContextMode: 'allowlist',
        environmentId: '80000000-0000-4000-8000-000000000001',
        environmentName: 'Production',
        externalReferenceMode: 'allow_safe',
        resultMetadataAllowedKeys: ['receipt'],
        resultMetadataBlockedKeys: [],
        resultMetadataMode: 'allowlist',
        version: 1,
      },
    ]);
    getObservabilitySummary.mockResolvedValue({
      approval: { approved: 0, expired: 0, medianWaitMilliseconds: null, pending: 0, rejected: 0 },
      asOf: timestamp,
      authorizationCount: 2,
      authorizationToStartMedianMilliseconds: 120,
      daily: [{ allow: 1, approvalRequired: 0, day: '2026-07-15', deny: 1, total: 2 }],
      effects: {
        allow: { count: 1, rate: 0.5 },
        approvalRequired: { count: 0, rate: 0 },
        deny: { count: 1, rate: 0.5 },
      },
      execution: {
        failed: 0,
        medianDurationMilliseconds: 40,
        started: 1,
        startedWithoutResult: 0,
        succeeded: 1,
        successRate: 1,
      },
      recentFailures: [],
      repeatedDenials: [{ action: 'pay', count: 1, tool: 'payments' }],
      topActions: [{ action: 'pay', count: 2, tool: 'payments' }],
      topAgents: [{ agentDisplayName: 'Invoice agent', count: 2 }],
    });
    getIncident.mockResolvedValue({
      createdAt: timestamp,
      createdByDisplayName: 'Synthetic owner',
      environmentName: 'Production',
      events: [
        {
          actorDisplayName: 'Synthetic owner',
          eventType: 'note_added',
          id: '90000000-0000-4000-8000-000000000001',
          newSeverity: null,
          newStatus: null,
          note: '<script>incident-note-sentinel</script>',
          occurredAt: timestamp,
          previousSeverity: null,
          previousStatus: null,
        },
      ],
      eventsHaveNextPage: false,
      id: incidentId,
      linkedActions: [],
      resolvedAt: null,
      severity: 'high',
      status: 'investigating',
      summary: '<img src=x onerror=incident-summary-sentinel>',
      title: '<script>incident-title-sentinel</script>',
      updatedAt: timestamp,
      version: 2,
    });
  });

  it('renders bounded history and observability from tenant services', async () => {
    const { default: HistoryPage } = await import('../src/app/app/history/page');
    const historyHtml = renderToStaticMarkup(
      await HistoryPage({ searchParams: Promise.resolve({}) }),
    );
    expect(historyHtml).toContain('Governed action history');
    expect(historyHtml).toContain('agent assertions');
    const { default: ObservabilityPage } = await import('../src/app/app/observability/page');
    const observabilityHtml = renderToStaticMarkup(
      await ObservabilityPage({ searchParams: Promise.resolve({}) }),
    );
    expect(observabilityHtml).toContain('Authorization requests');
    expect(observabilityHtml).toContain('This is not live monitoring');
  });

  it('escapes sensitive telemetry and omits it entirely for restricted roles', async () => {
    const { default: HistoryDetailPage } =
      await import('../src/app/app/history/[authorizationRequestId]/page');
    const ownerHtml = renderToStaticMarkup(
      await HistoryDetailPage({ params: Promise.resolve({ authorizationRequestId: requestId }) }),
    );
    expect(ownerHtml).toContain('&lt;script&gt;approval-context-sentinel&lt;/script&gt;');
    expect(ownerHtml).not.toContain('<script>approval-context-sentinel</script>');
    expect(ownerHtml).not.toMatch(/[a-f0-9]{64}/u);

    currentPageSession.mockResolvedValue(session('operator'));
    getGovernedHistory.mockResolvedValue(historyDetail(true));
    const restrictedHtml = renderToStaticMarkup(
      await HistoryDetailPage({ params: Promise.resolve({ authorizationRequestId: requestId }) }),
    );
    expect(restrictedHtml).toContain('Your role cannot view optional sensitive telemetry');
    expect(restrictedHtml).not.toContain('approval-context-sentinel');
    expect(restrictedHtml).not.toContain('external-reference-sentinel');
  });

  it('renders incident text as escaped text and hides mutations from viewers', async () => {
    currentPageSession.mockResolvedValue(session('viewer'));
    const { default: IncidentDetailPage } =
      await import('../src/app/app/incidents/[incidentId]/page');
    const html = renderToStaticMarkup(
      await IncidentDetailPage({
        params: Promise.resolve({ incidentId }),
        searchParams: Promise.resolve({}),
      }),
    );
    expect(html).toContain('&lt;script&gt;incident-title-sentinel&lt;/script&gt;');
    expect(html).toContain('&lt;script&gt;incident-note-sentinel&lt;/script&gt;');
    expect(html).not.toContain('<script>incident-title-sentinel</script>');
    expect(html).not.toContain('Change status');
    expect(html).not.toContain('Add investigation note');
  });

  it('enforces data-control permissions on the server-rendered page', async () => {
    currentPageSession.mockResolvedValue(session('operator'));
    const { default: DataControlsPage } = await import('../src/app/app/data-controls/page');
    await expect(DataControlsPage({ searchParams: Promise.resolve({}) })).rejects.toThrow(
      'redirect:/app',
    );
    expect(listTelemetryDataControls).not.toHaveBeenCalled();

    currentPageSession.mockResolvedValue(session('security_admin'));
    const html = renderToStaticMarkup(
      await DataControlsPage({ searchParams: Promise.resolve({}) }),
    );
    expect(html).toContain('Optional telemetry data controls');
    expect(html).toContain('Built-in secret-related keys remain blocked');
  });

  it('treats foreign and nonexistent governed action IDs equivalently', async () => {
    const { default: HistoryDetailPage } =
      await import('../src/app/app/history/[authorizationRequestId]/page');
    for (const inaccessibleId of [
      'a0000000-0000-4000-8000-000000000001',
      'b0000000-0000-4000-8000-000000000001',
    ]) {
      getGovernedHistory.mockRejectedValueOnce(new Error('not found'));
      await expect(
        HistoryDetailPage({
          params: Promise.resolve({ authorizationRequestId: inaccessibleId }),
        }),
      ).rejects.toThrow('not-found');
    }
    expect(notFound).toHaveBeenCalledTimes(2);
  });
});
