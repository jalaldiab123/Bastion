import { createHash, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';

import { issueAgentCredentialToken } from '@bastion/auth';
import { parseDatabaseConfig } from '@bastion/config';
import { updateTelemetryDataControlsInputSchema } from '@bastion/shared';

import {
  addIncidentNote,
  agentCredentials,
  agentAuthorizationRateLimits,
  agentExecutionWriteRateLimits,
  agents,
  approvalRequests,
  approvalResolutions,
  assertLocalDatabaseUrl,
  auditEvents,
  authorizationDecisions,
  authorizationPolicySnapshotHash,
  authorizationRequests,
  authorizeAgentAction,
  changeIncidentStatus,
  createDatabase,
  createIncident,
  enforceTelemetryDataControls,
  environments,
  executionResults,
  executions,
  getGovernedHistory,
  getIncident,
  getObservabilitySummary,
  incidentActionLinks,
  incidentEvents,
  incidents,
  linkIncidentAction,
  listGovernedHistory,
  listTelemetryDataControls,
  organizationMemberships,
  organizations,
  reportAgentExecutionResult,
  startAgentExecution,
  telemetryDataControlKeys,
  telemetryDataControls,
  updateTelemetryDataControls,
  users,
  userSessions,
  type DatabaseRuntime,
  type SessionContext,
} from '../src/index.js';

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

describe.sequential('Phase 8 governed history, incidents, and data controls', () => {
  let database: DatabaseRuntime;
  const ownerId = randomUUID();
  const operatorId = randomUUID();
  const organizationId = randomUUID();
  const environmentId = randomUUID();
  const agentId = randomUUID();
  const ownerSessionId = randomUUID();
  const operatorSessionId = randomUUID();
  const credential = issueAgentCredentialToken();
  const otherCredential = issueAgentCredentialToken();
  const otherOrganizationId = randomUUID();
  const otherEnvironmentId = randomUUID();
  const otherAgentId = randomUUID();
  const otherRequestId = randomUUID();
  const otherDecisionId = randomUUID();
  const requestIds = [randomUUID(), randomUUID()] as const;
  const decisionIds = [randomUUID(), randomUUID()] as const;
  const expiredApprovalRequestId = randomUUID();
  const expiredApprovalDecisionId = randomUUID();
  const expiredApprovalId = randomUUID();
  const expiredApprovalResolutionId = randomUUID();
  const executionId = randomUUID();
  const resultId = randomUUID();
  const now = new Date();

  async function waitForLock(fragment: string, minimum = 1): Promise<void> {
    for (let attempt = 0; attempt < 80; attempt += 1) {
      const result = await database.pool.query<{ count: number }>(
        `select count(*)::int as count
           from pg_stat_activity
          where pid <> pg_backend_pid()
            and datname = current_database()
            and wait_event_type = 'Lock'
            and query like $1`,
        [`%${fragment}%`],
      );
      if ((result.rows[0]?.count ?? 0) >= minimum) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`Expected PostgreSQL lock wait for ${fragment}`);
  }
  const activeOrganization = {
    id: organizationId,
    name: 'Phase 8 tenant',
    slug: `p8-${organizationId}`,
  } as const;

  const ownerContext: SessionContext = {
    activeOrganization,
    displayName: 'Phase 8 owner',
    normalizedEmail: `owner-${ownerId}@example.test`,
    role: 'owner',
    sessionId: ownerSessionId,
    userId: ownerId,
  };
  const operatorContext: SessionContext = {
    activeOrganization,
    displayName: 'Phase 8 operator',
    normalizedEmail: `operator-${operatorId}@example.test`,
    role: 'operator',
    sessionId: operatorSessionId,
    userId: operatorId,
  };

  beforeAll(async () => {
    const config = parseDatabaseConfig(process.env);
    assertLocalDatabaseUrl(config.databaseUrl, 'Phase 8 integration tests');
    database = createDatabase(config);
    await database.db.insert(users).values([
      {
        createdAt: now,
        displayName: 'Phase 8 owner',
        id: ownerId,
        identityProvider: 'development',
        identitySubject: `p8-owner-${ownerId}`,
        normalizedEmail: ownerContext.normalizedEmail,
        status: 'active',
        updatedAt: now,
      },
      {
        createdAt: now,
        displayName: 'Phase 8 operator',
        id: operatorId,
        identityProvider: 'development',
        identitySubject: `p8-operator-${operatorId}`,
        normalizedEmail: operatorContext.normalizedEmail,
        status: 'active',
        updatedAt: now,
      },
    ]);
    await database.db.insert(organizations).values({
      createdAt: now,
      createdByUserId: ownerId,
      id: organizationId,
      name: 'Phase 8 tenant',
      slug: `p8-${organizationId}`,
      status: 'active',
      updatedAt: now,
    });
    await database.db.insert(organizations).values({
      createdAt: now,
      createdByUserId: ownerId,
      id: otherOrganizationId,
      name: 'Other Phase 8 tenant',
      slug: `p8-other-${otherOrganizationId}`,
      status: 'active',
      updatedAt: now,
    });
    await database.db.insert(organizationMemberships).values([
      {
        createdAt: now,
        createdByUserId: ownerId,
        id: randomUUID(),
        organizationId,
        role: 'owner',
        status: 'active',
        updatedAt: now,
        userId: ownerId,
      },
      {
        createdAt: now,
        createdByUserId: ownerId,
        id: randomUUID(),
        organizationId,
        role: 'operator',
        status: 'active',
        updatedAt: now,
        userId: operatorId,
      },
      {
        createdAt: now,
        createdByUserId: ownerId,
        id: randomUUID(),
        organizationId: otherOrganizationId,
        role: 'owner',
        status: 'active',
        updatedAt: now,
        userId: ownerId,
      },
    ]);
    await database.db.insert(environments).values({
      createdAt: now,
      createdByUserId: ownerId,
      id: environmentId,
      key: `p8-${environmentId}`,
      name: `Phase 8 ${environmentId}`,
      organizationId,
      status: 'active',
      type: 'sandbox',
      updatedAt: now,
    });
    await database.db.insert(agents).values({
      createdAt: now,
      createdByUserId: ownerId,
      description: null,
      disabledAt: null,
      displayName: 'Phase 8 agent',
      environmentId,
      id: agentId,
      key: `p8-${agentId}`,
      organizationId,
      status: 'active',
      updatedAt: now,
    });
    await database.db.insert(agentCredentials).values({
      agentId,
      createdAt: now,
      createdByUserId: ownerId,
      expiresAt: null,
      id: credential.credentialId,
      label: 'Synthetic',
      lastUsedAt: null,
      organizationId,
      publicPrefix: credential.publicPrefix,
      revokedAt: null,
      revokedByUserId: null,
      verifier: credential.verifier,
      verifierVersion: 1,
    });
    await database.db.insert(environments).values({
      createdAt: now,
      createdByUserId: ownerId,
      id: otherEnvironmentId,
      key: `p8-other-${otherEnvironmentId}`,
      name: `Other Phase 8 ${otherEnvironmentId}`,
      organizationId: otherOrganizationId,
      status: 'active',
      type: 'sandbox',
      updatedAt: now,
    });
    await database.db.insert(agents).values({
      createdAt: now,
      createdByUserId: ownerId,
      description: null,
      disabledAt: null,
      displayName: 'Other Phase 8 agent',
      environmentId: otherEnvironmentId,
      id: otherAgentId,
      key: `p8-other-${otherAgentId}`,
      organizationId: otherOrganizationId,
      status: 'active',
      updatedAt: now,
    });
    await database.db.insert(agentCredentials).values({
      agentId: otherAgentId,
      createdAt: now,
      createdByUserId: ownerId,
      expiresAt: null,
      id: otherCredential.credentialId,
      label: 'Other synthetic credential',
      lastUsedAt: null,
      organizationId: otherOrganizationId,
      publicPrefix: otherCredential.publicPrefix,
      revokedAt: null,
      revokedByUserId: null,
      verifier: otherCredential.verifier,
      verifierVersion: 1,
    });
    await database.db.insert(authorizationRequests).values({
      action: 'other-safe',
      agentId: otherAgentId,
      attributesHash: digest('other-attributes'),
      credentialId: otherCredential.credentialId,
      environmentId: otherEnvironmentId,
      id: otherRequestId,
      idempotencyKeyHash: digest('other-key'),
      organizationId: otherOrganizationId,
      receivedAt: now,
      requestHash: digest('other-request'),
      resourceType: null,
      schemaVersion: 1,
      tool: 'other-tool',
    });
    await database.db.insert(authorizationDecisions).values({
      agentId: otherAgentId,
      decidedAt: now,
      defaulted: false,
      effect: 'allow',
      engineVersion: '1.0.0',
      environmentId: otherEnvironmentId,
      evaluatedPolicyCount: 0,
      evaluationDurationMicroseconds: 1,
      id: otherDecisionId,
      matchedRuleCount: 0,
      matchedRules: [],
      organizationId: otherOrganizationId,
      policySnapshot: [],
      policySnapshotHash: authorizationPolicySnapshotHash([]),
      reasonCode: 'OTHER_ALLOWED',
      requestId: otherRequestId,
      systemFailure: false,
    });
    await database.db.insert(userSessions).values([
      {
        activeOrganizationId: organizationId,
        createdAt: now,
        expiresAt: new Date(now.getTime() + 3_600_000),
        id: ownerSessionId,
        lastUsedAt: now,
        revokedAt: null,
        tokenVerifier: digest(`owner-${ownerSessionId}`).toString('hex'),
        verifierVersion: 1,
        userId: ownerId,
      },
      {
        activeOrganizationId: organizationId,
        createdAt: now,
        expiresAt: new Date(now.getTime() + 3_600_000),
        id: operatorSessionId,
        lastUsedAt: now,
        revokedAt: null,
        tokenVerifier: digest(`operator-${operatorSessionId}`).toString('hex'),
        verifierVersion: 1,
        userId: operatorId,
      },
    ]);
    for (const [index, effect] of (['deny', 'allow'] as const).entries()) {
      const receivedAt = new Date(now.getTime() - (index + 1) * 60_000);
      await database.db.insert(authorizationRequests).values({
        action: index === 0 ? 'blocked' : 'safe',
        agentId,
        attributesHash: digest(`attributes-${index}`),
        credentialId: credential.credentialId,
        environmentId,
        id: requestIds[index]!,
        idempotencyKeyHash: digest(`key-${index}`),
        organizationId,
        receivedAt,
        requestHash: digest(`request-${index}`),
        resourceType: 'invoice',
        schemaVersion: 1,
        tool: 'payments',
      });
      await database.db.insert(authorizationDecisions).values({
        agentId,
        decidedAt: receivedAt,
        defaulted: effect === 'deny',
        effect,
        engineVersion: '1.0.0',
        environmentId,
        evaluatedPolicyCount: 0,
        evaluationDurationMicroseconds: 10,
        id: decisionIds[index]!,
        matchedRuleCount: 0,
        matchedRules: [],
        organizationId,
        policySnapshot: [],
        policySnapshotHash: authorizationPolicySnapshotHash([]),
        reasonCode: effect === 'deny' ? 'DEFAULT_DENY' : 'PAYMENT_ALLOWED',
        requestId: requestIds[index]!,
        systemFailure: false,
      });
    }
    await database.db.insert(authorizationRequests).values({
      action: 'approval-expired',
      agentId,
      attributesHash: digest('expired-approval-attributes'),
      credentialId: credential.credentialId,
      environmentId,
      id: expiredApprovalRequestId,
      idempotencyKeyHash: digest('expired-approval-key'),
      organizationId,
      receivedAt: new Date(now.getTime() - 120_000),
      requestHash: digest('expired-approval-request'),
      resourceType: 'invoice',
      schemaVersion: 1,
      tool: 'payments',
    });
    await database.db.insert(authorizationDecisions).values({
      agentId,
      decidedAt: new Date(now.getTime() - 120_000),
      defaulted: false,
      effect: 'approval_required',
      engineVersion: '1.0.0',
      environmentId,
      evaluatedPolicyCount: 0,
      evaluationDurationMicroseconds: 10,
      id: expiredApprovalDecisionId,
      matchedRuleCount: 0,
      matchedRules: [],
      organizationId,
      policySnapshot: [],
      policySnapshotHash: authorizationPolicySnapshotHash([]),
      reasonCode: 'APPROVAL_REQUIRED',
      requestId: expiredApprovalRequestId,
      systemFailure: false,
    });
    await database.db.insert(approvalRequests).values({
      agentId,
      approvalContext: null,
      authorizationDecisionId: expiredApprovalDecisionId,
      authorizationRequestId: expiredApprovalRequestId,
      createdAt: new Date(now.getTime() - 120_000),
      decisionEffect: 'approval_required',
      environmentId,
      id: expiredApprovalId,
      organizationId,
      pendingExpiresAt: new Date(now.getTime() + 120_000),
      schemaVersion: 1,
    });
    await database.db.insert(approvalResolutions).values({
      approvalRequestId: expiredApprovalId,
      approvedValidUntil: new Date(now.getTime() - 30_000),
      id: expiredApprovalResolutionId,
      organizationId,
      outcome: 'approved',
      resolvedAt: new Date(now.getTime() - 60_000),
      resolvedByRole: 'owner',
      resolvedByUserId: ownerId,
      reviewerNote: null,
      schemaVersion: 1,
    });
    await database.db.insert(executions).values({
      agentId,
      approvalOutcome: null,
      approvalRequestId: null,
      approvalResolutionId: null,
      authorizationDecisionId: decisionIds[1],
      authorizationRequestId: requestIds[1],
      decisionEffect: 'allow',
      environmentId,
      externalReference: 'synthetic-reference',
      id: executionId,
      idempotencyKeyHash: digest('execution-key'),
      organizationId,
      reportingCredentialId: credential.credentialId,
      requestHash: digest('execution-request'),
      schemaVersion: 1,
      startedAt: now,
    });
    await database.db.insert(executionResults).values({
      agentId,
      environmentId,
      executionId,
      id: resultId,
      idempotencyKeyHash: digest('result-key'),
      organizationId,
      outcome: 'succeeded',
      reportedAt: new Date(now.getTime() + 1_000),
      reportingCredentialId: credential.credentialId,
      requestHash: digest('result-request'),
      resultCode: 'COMPLETED',
      resultMetadata: { customer_reference: 'synthetic' },
      schemaVersion: 1,
    });
  });

  afterAll(async () => {
    await database.db.delete(auditEvents).where(eq(auditEvents.organizationId, organizationId));
    await database.db
      .delete(incidentEvents)
      .where(eq(incidentEvents.organizationId, organizationId));
    await database.db
      .delete(incidentActionLinks)
      .where(eq(incidentActionLinks.organizationId, organizationId));
    await database.db.delete(incidents).where(eq(incidents.organizationId, organizationId));
    await database.db
      .delete(telemetryDataControlKeys)
      .where(eq(telemetryDataControlKeys.organizationId, organizationId));
    await database.db
      .delete(telemetryDataControls)
      .where(eq(telemetryDataControls.organizationId, organizationId));
    await database.db
      .delete(executionResults)
      .where(eq(executionResults.organizationId, organizationId));
    await database.db.delete(executions).where(eq(executions.organizationId, organizationId));
    await database.db
      .delete(approvalResolutions)
      .where(eq(approvalResolutions.organizationId, organizationId));
    await database.db
      .delete(approvalRequests)
      .where(eq(approvalRequests.organizationId, organizationId));
    await database.db
      .delete(authorizationDecisions)
      .where(inArray(authorizationDecisions.organizationId, [organizationId, otherOrganizationId]));
    await database.db
      .delete(authorizationRequests)
      .where(inArray(authorizationRequests.organizationId, [organizationId, otherOrganizationId]));
    await database.db
      .delete(userSessions)
      .where(inArray(userSessions.id, [ownerSessionId, operatorSessionId]));
    await database.db
      .delete(agentAuthorizationRateLimits)
      .where(eq(agentAuthorizationRateLimits.organizationId, organizationId));
    await database.db
      .delete(agentExecutionWriteRateLimits)
      .where(eq(agentExecutionWriteRateLimits.organizationId, organizationId));
    await database.db
      .delete(agentCredentials)
      .where(inArray(agentCredentials.organizationId, [organizationId, otherOrganizationId]));
    await database.db
      .delete(agents)
      .where(inArray(agents.organizationId, [organizationId, otherOrganizationId]));
    await database.db
      .delete(environments)
      .where(inArray(environments.organizationId, [organizationId, otherOrganizationId]));
    await database.db
      .delete(organizationMemberships)
      .where(
        inArray(organizationMemberships.organizationId, [organizationId, otherOrganizationId]),
      );
    await database.db
      .delete(organizations)
      .where(inArray(organizations.id, [organizationId, otherOrganizationId]));
    await database.db.delete(users).where(inArray(users.id, [ownerId, operatorId]));
    await database.close();
  });

  it('derives coherent history, observability, and server-side telemetry redaction', async () => {
    const filters = {
      start: new Date(now.getTime() - 3_600_000),
      end: new Date(now.getTime() + 3_600_000),
    };
    const history = await listGovernedHistory(database, ownerContext, organizationId, filters, 900);
    expect(history.items.map((item) => item.lifecycleState)).toEqual(
      expect.arrayContaining(['approval_start_window_expired', 'denied', 'succeeded']),
    );
    expect(history.items.every((item) => item.latestLifecycleAt instanceof Date)).toBe(true);
    const ownerDetail = await getGovernedHistory(
      database,
      ownerContext,
      organizationId,
      requestIds[1],
      900,
    );
    expect(ownerDetail.externalReference).toBe('synthetic-reference');
    expect(ownerDetail.latestLifecycleAt).toBeInstanceOf(Date);
    expect(ownerDetail.resultMetadata).toEqual([{ key: 'customer_reference', value: 'synthetic' }]);
    const operatorDetail = await getGovernedHistory(
      database,
      operatorContext,
      organizationId,
      requestIds[1],
      900,
    );
    expect(operatorDetail.sensitiveTelemetryRedacted).toBe(true);
    expect(operatorDetail.externalReference).toBeNull();
    expect(operatorDetail.resultMetadata).toEqual([]);
    const observability = await getObservabilitySummary(
      database,
      ownerContext,
      organizationId,
      filters,
    );
    expect(observability.authorizationCount).toBe(3);
    expect(observability.approval.expired).toBe(1);
    expect(observability.effects.deny.count).toBe(1);
    expect(observability.execution.succeeded).toBe(1);
    await database.db
      .update(executionResults)
      .set({ outcome: 'failed', resultCode: 'FAILED' })
      .where(eq(executionResults.id, resultId));
    try {
      const failures = await getObservabilitySummary(
        database,
        ownerContext,
        organizationId,
        filters,
      );
      expect(failures.recentFailures[0]?.occurredAt).toBeInstanceOf(Date);
    } finally {
      await database.db
        .update(executionResults)
        .set({ outcome: 'succeeded', resultCode: 'COMPLETED' })
        .where(eq(executionResults.id, resultId));
    }
  });

  it('keeps foreign governed actions opaque at both resource and active-organization boundaries', async () => {
    await expect(
      getGovernedHistory(database, ownerContext, organizationId, otherRequestId, 900),
    ).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      getGovernedHistory(database, ownerContext, organizationId, randomUUID(), 900),
    ).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      getGovernedHistory(database, ownerContext, otherOrganizationId, otherRequestId, 900),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('creates an auditable incident and preserves append-only action links', async () => {
    const incidentId = await createIncident(
      database,
      ownerContext,
      organizationId,
      {
        environmentId,
        severity: 'high',
        summary: '<script>escaped investigation</script>',
        title: 'Investigate payment action',
      },
      randomUUID(),
      now,
    );
    await addIncidentNote(
      database,
      ownerContext,
      organizationId,
      { expectedVersion: 1, incidentId, note: 'Reviewed immutable decision evidence.' },
      randomUUID(),
      new Date(now.getTime() + 1),
    );
    await linkIncidentAction(
      database,
      ownerContext,
      organizationId,
      { authorizationRequestId: requestIds[0], expectedVersion: 2, incidentId },
      randomUUID(),
      new Date(now.getTime() + 2),
    );
    await changeIncidentStatus(
      database,
      ownerContext,
      organizationId,
      { expectedVersion: 3, incidentId, status: 'investigating' },
      randomUUID(),
      new Date(now.getTime() + 3),
    );
    const detail = await getIncident(database, operatorContext, organizationId, incidentId);
    expect(detail.status).toBe('investigating');
    expect(detail.events.map((event) => event.eventType)).toEqual(
      expect.arrayContaining(['created', 'note_added', 'action_linked', 'status_changed']),
    );
    expect(detail.linkedActions).toHaveLength(1);
    await expect(
      linkIncidentAction(
        database,
        ownerContext,
        organizationId,
        { authorizationRequestId: requestIds[0], expectedVersion: 4, incidentId },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ code: 'conflict' });
  });

  it('applies normalized allowlists without logging or silently dropping client fields', async () => {
    const input = updateTelemetryDataControlsInputSchema.parse({
      approvalContextAllowedKeys: ['invoice_id'],
      approvalContextBlockedKeys: [],
      approvalContextMode: 'allowlist',
      environmentId,
      expectedVersion: 0,
      externalReferenceMode: 'reject',
      resultMetadataAllowedKeys: ['customer_reference'],
      resultMetadataBlockedKeys: ['internal_note'],
      resultMetadataMode: 'allowlist',
    });
    await updateTelemetryDataControls(
      database,
      ownerContext,
      organizationId,
      input,
      randomUUID(),
      now,
    );
    const [control] = await listTelemetryDataControls(database, ownerContext, organizationId);
    expect(control).toMatchObject({
      externalReferenceMode: 'reject',
      resultMetadataAllowedKeys: ['customer_reference'],
      version: 1,
    });
    await expect(
      database.db.transaction((transaction) =>
        enforceTelemetryDataControls(transaction, organizationId, environmentId, {
          resultMetadata: { customer_reference: 'safe' },
        }),
      ),
    ).resolves.toBeUndefined();
    await expect(
      database.db.transaction((transaction) =>
        enforceTelemetryDataControls(transaction, organizationId, environmentId, {
          resultMetadata: { token: 'blocked' },
        }),
      ),
    ).rejects.toBeInstanceOf(Error);
    await expect(
      database.db.transaction((transaction) =>
        enforceTelemetryDataControls(transaction, organizationId, environmentId, {
          externalReference: 'disallowed',
        }),
      ),
    ).rejects.toBeInstanceOf(Error);
    const settingsAudit = await database.db
      .select({ metadata: auditEvents.metadata })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.organizationId, organizationId),
          eq(auditEvents.eventType, 'data_controls.updated'),
        ),
      );
    expect(JSON.stringify(settingsAudit)).not.toContain('customer_reference');
  });

  it('preserves committed replays while applying current controls to new lifecycle writes', async () => {
    const body = new TextEncoder().encode(
      JSON.stringify({
        action: 'safe-new-action',
        approvalContext: { invoice_id: 'INV-SYNTHETIC' },
        attributes: {},
        resourceType: 'invoice',
        schemaVersion: 1,
        tool: 'payments',
      }),
    );
    const idempotencyKey = 'phase8-replay-key-0001';
    const first = await authorizeAgentAction(database, credential.rawToken, idempotencyKey, body, {
      maximumRequests: 1_000,
      windowSeconds: 60,
    });
    expect(first).toMatchObject({ status: 'decided' });

    const rejectInput = updateTelemetryDataControlsInputSchema.parse({
      approvalContextAllowedKeys: [],
      approvalContextBlockedKeys: [],
      approvalContextMode: 'reject',
      environmentId,
      expectedVersion: 1,
      externalReferenceMode: 'reject',
      resultMetadataAllowedKeys: [],
      resultMetadataBlockedKeys: [],
      resultMetadataMode: 'reject',
    });
    await updateTelemetryDataControls(
      database,
      ownerContext,
      organizationId,
      rejectInput,
      randomUUID(),
      new Date(now.getTime() + 10),
    );

    const replay = await authorizeAgentAction(database, credential.rawToken, idempotencyKey, body, {
      maximumRequests: 1_000,
      windowSeconds: 60,
    });
    expect(replay).toMatchObject({ status: 'decided', response: { idempotentReplay: true } });
    const rejected = await authorizeAgentAction(
      database,
      credential.rawToken,
      'phase8-new-key-0000001',
      body,
      { maximumRequests: 1_000, windowSeconds: 60 },
    );
    expect(rejected).toEqual({ status: 'invalid_request' });

    const blockedStart = await startAgentExecution(
      database,
      credential.rawToken,
      'phase8-start-key-0001',
      new TextEncoder().encode(
        JSON.stringify({
          authorizationDecisionId: decisionIds[0],
          externalReference: 'blocked-reference',
          schemaVersion: 1,
        }),
      ),
      { maximumRequests: 1_000, windowSeconds: 60 },
      { allowStartTtlSeconds: 900 },
    );
    expect(blockedStart).toEqual({ status: 'invalid_request' });

    const blockedResult = await reportAgentExecutionResult(
      database,
      credential.rawToken,
      executionId,
      'phase8-result-key-001',
      new TextEncoder().encode(
        JSON.stringify({
          outcome: 'failed',
          resultMetadata: { detail: 'blocked-value' },
          schemaVersion: 1,
        }),
      ),
      { maximumRequests: 1_000, windowSeconds: 60 },
    );
    expect(blockedResult).toEqual({ status: 'invalid_request' });
  });

  it('serializes genuinely concurrent incident mutations through the organization lock', async () => {
    const blocker = await database.pool.connect();
    let committed = false;
    try {
      await blocker.query('begin');
      await blocker.query('select id from organizations where id = $1 for update', [
        organizationId,
      ]);
      const status = changeIncidentStatus(
        database,
        ownerContext,
        organizationId,
        {
          expectedVersion: 4,
          incidentId: (
            await database.db
              .select({ id: incidents.id })
              .from(incidents)
              .where(eq(incidents.organizationId, organizationId))
              .limit(1)
          )[0]!.id,
          status: 'resolved',
        },
        randomUUID(),
      );
      const note = addIncidentNote(
        database,
        ownerContext,
        organizationId,
        {
          expectedVersion: 4,
          incidentId: (
            await database.db
              .select({ id: incidents.id })
              .from(incidents)
              .where(eq(incidents.organizationId, organizationId))
              .limit(1)
          )[0]!.id,
          note: 'Concurrent synthetic note.',
        },
        randomUUID(),
      );
      await waitForLock('organizations', 2);
      await blocker.query('commit');
      committed = true;
      const outcomes = await Promise.allSettled([status, note]);
      expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
      expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1);
      const [incident] = await database.db
        .select({ version: incidents.version })
        .from(incidents)
        .where(eq(incidents.organizationId, organizationId));
      expect(incident?.version).toBe(5);
    } finally {
      if (!committed) await blocker.query('rollback').catch(() => undefined);
      blocker.release();
    }
  });

  it('serializes concurrent telemetry-control revisions and commits one coherent version', async () => {
    const blocker = await database.pool.connect();
    let committed = false;
    try {
      await blocker.query('begin');
      await blocker.query('select id from organizations where id = $1 for update', [
        organizationId,
      ]);
      const base = {
        approvalContextAllowedKeys: [],
        approvalContextBlockedKeys: [],
        environmentId,
        expectedVersion: 2,
        resultMetadataAllowedKeys: [],
        resultMetadataBlockedKeys: [],
      } as const;
      const allowSafe = updateTelemetryDataControls(
        database,
        ownerContext,
        organizationId,
        updateTelemetryDataControlsInputSchema.parse({
          ...base,
          approvalContextMode: 'allow_safe',
          externalReferenceMode: 'allow_safe',
          resultMetadataMode: 'allow_safe',
        }),
        randomUUID(),
      );
      const reject = updateTelemetryDataControls(
        database,
        ownerContext,
        organizationId,
        updateTelemetryDataControlsInputSchema.parse({
          ...base,
          approvalContextMode: 'reject',
          externalReferenceMode: 'reject',
          resultMetadataMode: 'reject',
        }),
        randomUUID(),
      );
      await waitForLock('organizations', 2);
      await blocker.query('commit');
      committed = true;
      const outcomes = await Promise.allSettled([allowSafe, reject]);
      expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
      expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1);
      const [control] = await listTelemetryDataControls(database, ownerContext, organizationId);
      expect(control?.version).toBe(3);
    } finally {
      if (!committed) await blocker.query('rollback').catch(() => undefined);
      blocker.release();
    }
  });
});
