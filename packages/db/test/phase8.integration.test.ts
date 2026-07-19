import { createHash, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';

import { issueAgentCredentialToken } from '@bastion/auth';
import { parseDatabaseConfig } from '@bastion/config';
import { historyCursorSchema, updateTelemetryDataControlsInputSchema } from '@bastion/shared';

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
  countActiveIncidents,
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
  let primaryIncidentId: string | undefined;

  async function insertAllowLifecycle(
    input: Readonly<{
      action: string;
      allowStartValidUntil?: Date | null;
      receivedAt: Date;
      resultDelayMilliseconds?: number;
      resultOutcome?: 'failed' | 'succeeded';
      startDelayMilliseconds?: number;
      tool: string;
    }>,
  ): Promise<Readonly<{ decisionId: string; executionId: string | null; requestId: string }>> {
    const requestId = randomUUID();
    const decisionId = randomUUID();
    await database.db.insert(authorizationRequests).values({
      action: input.action,
      agentId,
      attributesHash: digest(`attributes-${requestId}`),
      credentialId: credential.credentialId,
      environmentId,
      id: requestId,
      idempotencyKeyHash: digest(`key-${requestId}`),
      organizationId,
      receivedAt: input.receivedAt,
      requestHash: digest(`request-${requestId}`),
      resourceType: 'invoice',
      schemaVersion: 1,
      tool: input.tool,
    });
    await database.db.insert(authorizationDecisions).values({
      agentId,
      allowStartValidUntil:
        input.allowStartValidUntil === undefined
          ? new Date(input.receivedAt.getTime() + 900_000)
          : input.allowStartValidUntil,
      decidedAt: input.receivedAt,
      defaulted: false,
      effect: 'allow',
      engineVersion: '1.0.0',
      environmentId,
      evaluatedPolicyCount: 0,
      evaluationDurationMicroseconds: 1,
      id: decisionId,
      matchedRuleCount: 0,
      matchedRules: [],
      organizationId,
      policySnapshot: [],
      policySnapshotHash: authorizationPolicySnapshotHash([]),
      reasonCode: 'PHASE8_ASSURANCE_ALLOW',
      requestId,
      systemFailure: false,
    });
    if (input.startDelayMilliseconds === undefined) {
      return { decisionId, executionId: null, requestId };
    }
    const createdExecutionId = randomUUID();
    const startedAt = new Date(input.receivedAt.getTime() + input.startDelayMilliseconds);
    await database.db.insert(executions).values({
      agentId,
      approvalOutcome: null,
      approvalRequestId: null,
      approvalResolutionId: null,
      authorizationDecisionId: decisionId,
      authorizationRequestId: requestId,
      decisionEffect: 'allow',
      environmentId,
      externalReference: null,
      id: createdExecutionId,
      idempotencyKeyHash: digest(`execution-key-${requestId}`),
      organizationId,
      reportingCredentialId: credential.credentialId,
      requestHash: digest(`execution-request-${requestId}`),
      schemaVersion: 1,
      startedAt,
    });
    if (input.resultOutcome !== undefined && input.resultDelayMilliseconds !== undefined) {
      await database.db.insert(executionResults).values({
        agentId,
        environmentId,
        executionId: createdExecutionId,
        id: randomUUID(),
        idempotencyKeyHash: digest(`result-key-${requestId}`),
        organizationId,
        outcome: input.resultOutcome,
        reportedAt: new Date(startedAt.getTime() + input.resultDelayMilliseconds),
        reportingCredentialId: credential.credentialId,
        requestHash: digest(`result-request-${requestId}`),
        resultCode: input.resultOutcome === 'succeeded' ? 'COMPLETED' : 'FAILED',
        resultMetadata: null,
        schemaVersion: 1,
      });
    }
    return { decisionId, executionId: createdExecutionId, requestId };
  }

  async function setTelemetryModes(
    approvalContextMode: 'allow_safe' | 'reject',
    resultMetadataMode: 'allow_safe' | 'reject',
  ): Promise<void> {
    const current = (await listTelemetryDataControls(database, ownerContext, organizationId)).find(
      (control) => control.environmentId === environmentId,
    );
    await updateTelemetryDataControls(
      database,
      ownerContext,
      organizationId,
      updateTelemetryDataControlsInputSchema.parse({
        approvalContextAllowedKeys: [],
        approvalContextBlockedKeys: [],
        approvalContextMode,
        environmentId,
        expectedVersion: current?.version ?? 0,
        externalReferenceMode: 'allow_safe',
        resultMetadataAllowedKeys: [],
        resultMetadataBlockedKeys: [],
        resultMetadataMode,
      }),
      randomUUID(),
    );
  }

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
      allowStartValidUntil: new Date(now.getTime() + 900_000),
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
        authenticatedAt: now,
        authenticationMethod: 'development',
        clientLabel: 'Phase 8 owner test session',
        createdAt: now,
        expiresAt: new Date(now.getTime() + 3_600_000),
        id: ownerSessionId,
        idleExpiresAt: new Date(now.getTime() + 3_600_000),
        lastUsedAt: now,
        revokedAt: null,
        tokenVerifier: digest(`owner-${ownerSessionId}`).toString('hex'),
        verifierVersion: 1,
        userId: ownerId,
      },
      {
        activeOrganizationId: organizationId,
        authenticatedAt: now,
        authenticationMethod: 'development',
        clientLabel: 'Phase 8 operator test session',
        createdAt: now,
        expiresAt: new Date(now.getTime() + 3_600_000),
        id: operatorSessionId,
        idleExpiresAt: new Date(now.getTime() + 3_600_000),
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
        allowStartValidUntil: effect === 'allow' ? new Date(receivedAt.getTime() + 900_000) : null,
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
    const history = await listGovernedHistory(database, ownerContext, organizationId, filters);
    expect(history.items.map((item) => item.lifecycleState)).toEqual(
      expect.arrayContaining(['approval_start_window_expired', 'denied', 'succeeded']),
    );
    expect(history.items.every((item) => item.latestLifecycleAt instanceof Date)).toBe(true);
    const ownerDetail = await getGovernedHistory(
      database,
      ownerContext,
      organizationId,
      requestIds[1],
    );
    expect(ownerDetail.externalReference).toBe('synthetic-reference');
    expect(ownerDetail.latestLifecycleAt).toBeInstanceOf(Date);
    expect(ownerDetail.resultMetadata).toEqual([{ key: 'customer_reference', value: 'synthetic' }]);
    const operatorDetail = await getGovernedHistory(
      database,
      operatorContext,
      organizationId,
      requestIds[1],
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
      getGovernedHistory(database, ownerContext, organizationId, otherRequestId),
    ).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      getGovernedHistory(database, ownerContext, organizationId, randomUUID()),
    ).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      getGovernedHistory(database, ownerContext, otherOrganizationId, otherRequestId),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('counts every active incident beyond the bounded incident-list page', async () => {
    const rows = Array.from({ length: 31 }, (_, index) => {
      const status: 'investigating' | 'open' | 'resolved' =
        index < 14 ? 'open' : index < 27 ? 'investigating' : 'resolved';
      return {
        createdAt: new Date(now.getTime() + index),
        createdByUserId: ownerId,
        environmentId: null,
        id: randomUUID(),
        organizationId,
        resolvedAt: status === 'resolved' ? new Date(now.getTime() + index) : null,
        severity: 'low' as const,
        status,
        summary: `Synthetic aggregate incident ${index}`,
        title: `Aggregate incident ${index}`,
        updatedAt: new Date(now.getTime() + index),
        version: 1,
      };
    });
    await database.db.insert(incidents).values(rows);
    await expect(countActiveIncidents(database, ownerContext, organizationId)).resolves.toBe(27);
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
    primaryIncidentId = incidentId;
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
    if (primaryIncidentId === undefined) throw new Error('Primary incident fixture is unavailable');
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
          incidentId: primaryIncidentId,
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
          incidentId: primaryIncidentId,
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
        .where(eq(incidents.id, primaryIncidentId));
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

  it('serializes result metadata and approval context against telemetry-control updates', async () => {
    await setTelemetryModes('allow_safe', 'allow_safe');
    const resultLifecycle = await insertAllowLifecycle({
      action: 'metadata-race',
      receivedAt: new Date(),
      startDelayMilliseconds: 1,
      tool: 'telemetry_race',
    });
    if (resultLifecycle.executionId === null) throw new Error('Execution fixture is unavailable');
    const current = (await listTelemetryDataControls(database, ownerContext, organizationId)).find(
      (control) => control.environmentId === environmentId,
    );
    if (current === undefined) throw new Error('Telemetry-control fixture is unavailable');
    const rejectInput = updateTelemetryDataControlsInputSchema.parse({
      approvalContextAllowedKeys: [],
      approvalContextBlockedKeys: [],
      approvalContextMode: 'reject',
      environmentId,
      expectedVersion: current.version,
      externalReferenceMode: 'allow_safe',
      resultMetadataAllowedKeys: [],
      resultMetadataBlockedKeys: [],
      resultMetadataMode: 'reject',
    });
    const blocker = await database.pool.connect();
    try {
      await blocker.query('begin');
      await blocker.query('select id from organizations where id = $1 for update', [
        organizationId,
      ]);
      const resultWrite = reportAgentExecutionResult(
        database,
        credential.rawToken,
        resultLifecycle.executionId,
        `phase8-result-race-${randomUUID()}`,
        new TextEncoder().encode(
          JSON.stringify({
            outcome: 'succeeded',
            resultMetadata: { note: 'synthetic' },
            schemaVersion: 1,
          }),
        ),
        { maximumRequests: 1_000, windowSeconds: 60 },
      );
      const settingsWrite = updateTelemetryDataControls(
        database,
        ownerContext,
        organizationId,
        rejectInput,
        randomUUID(),
      );
      await waitForLock('organizations', 2);
      await blocker.query('commit');
      const [resultOutcome, settingsOutcome] = await Promise.all([resultWrite, settingsWrite]);
      expect(['invalid_request', 'recorded']).toContain(resultOutcome.status);
      expect(settingsOutcome).toBeUndefined();
      const storedResults = await database.db
        .select()
        .from(executionResults)
        .where(eq(executionResults.executionId, resultLifecycle.executionId));
      expect(storedResults).toHaveLength(resultOutcome.status === 'recorded' ? 1 : 0);
    } finally {
      await blocker.query('rollback').catch(() => undefined);
      blocker.release();
    }

    await setTelemetryModes('allow_safe', 'allow_safe');
    const control = (await listTelemetryDataControls(database, ownerContext, organizationId)).find(
      (item) => item.environmentId === environmentId,
    );
    if (control === undefined) throw new Error('Telemetry-control fixture is unavailable');
    const approvalReject = updateTelemetryDataControlsInputSchema.parse({
      approvalContextAllowedKeys: [],
      approvalContextBlockedKeys: [],
      approvalContextMode: 'reject',
      environmentId,
      expectedVersion: control.version,
      externalReferenceMode: 'allow_safe',
      resultMetadataAllowedKeys: [],
      resultMetadataBlockedKeys: [],
      resultMetadataMode: 'allow_safe',
    });
    const approvalBlocker = await database.pool.connect();
    const authorizationKey = `phase8-approval-context-race-${randomUUID()}`;
    const authorizationBody = new TextEncoder().encode(
      JSON.stringify({
        action: 'approval-context-race',
        approvalContext: { invoice_id: 'SYNTHETIC' },
        attributes: {},
        schemaVersion: 1,
        tool: 'telemetry_race',
      }),
    );
    try {
      await approvalBlocker.query('begin');
      await approvalBlocker.query('select id from organizations where id = $1 for update', [
        organizationId,
      ]);
      const authorization = authorizeAgentAction(
        database,
        credential.rawToken,
        authorizationKey,
        authorizationBody,
        { maximumRequests: 1_000, windowSeconds: 60 },
      );
      const settings = updateTelemetryDataControls(
        database,
        ownerContext,
        organizationId,
        approvalReject,
        randomUUID(),
      );
      await waitForLock('organizations', 2);
      await approvalBlocker.query('commit');
      const [authorizationOutcome] = await Promise.all([authorization, settings]);
      expect(['decided', 'invalid_request']).toContain(authorizationOutcome.status);
      const replay = await authorizeAgentAction(
        database,
        credential.rawToken,
        authorizationKey,
        authorizationBody,
        { maximumRequests: 1_000, windowSeconds: 60 },
      );
      if (authorizationOutcome.status === 'decided') {
        expect(replay).toMatchObject({ status: 'decided', response: { idempotentReplay: true } });
      } else {
        expect(replay).toEqual({ status: 'invalid_request' });
      }
      await expect(
        authorizeAgentAction(
          database,
          credential.rawToken,
          `phase8-approval-context-new-${randomUUID()}`,
          authorizationBody,
          { maximumRequests: 1_000, windowSeconds: 60 },
        ),
      ).resolves.toEqual({ status: 'invalid_request' });
    } finally {
      await approvalBlocker.query('rollback').catch(() => undefined);
      approvalBlocker.release();
    }
  });

  it('serializes duplicate and foreign incident-action links without cross-tenant residue', async () => {
    const duplicateIncident = await createIncident(
      database,
      ownerContext,
      organizationId,
      {
        environmentId: null,
        severity: 'medium',
        summary: 'Duplicate race',
        title: 'Duplicate link race',
      },
      randomUUID(),
    );
    const blocker = await database.pool.connect();
    try {
      await blocker.query('begin');
      await blocker.query('select id from organizations where id = $1 for update', [
        organizationId,
      ]);
      const first = linkIncidentAction(
        database,
        ownerContext,
        organizationId,
        {
          authorizationRequestId: requestIds[1],
          expectedVersion: 1,
          incidentId: duplicateIncident,
        },
        randomUUID(),
      );
      const second = linkIncidentAction(
        database,
        ownerContext,
        organizationId,
        {
          authorizationRequestId: requestIds[1],
          expectedVersion: 1,
          incidentId: duplicateIncident,
        },
        randomUUID(),
      );
      await waitForLock('organizations', 2);
      await blocker.query('commit');
      const outcomes = await Promise.allSettled([first, second]);
      expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
      expect(
        await database.db
          .select()
          .from(incidentActionLinks)
          .where(eq(incidentActionLinks.incidentId, duplicateIncident)),
      ).toHaveLength(1);
    } finally {
      await blocker.query('rollback').catch(() => undefined);
      blocker.release();
    }

    const foreignIncident = await createIncident(
      database,
      ownerContext,
      organizationId,
      {
        environmentId: null,
        severity: 'medium',
        summary: 'Foreign race',
        title: 'Foreign link race',
      },
      randomUUID(),
    );
    const foreignBlocker = await database.pool.connect();
    try {
      await foreignBlocker.query('begin');
      await foreignBlocker.query('select id from organizations where id = $1 for update', [
        organizationId,
      ]);
      const valid = linkIncidentAction(
        database,
        ownerContext,
        organizationId,
        { authorizationRequestId: requestIds[1], expectedVersion: 1, incidentId: foreignIncident },
        randomUUID(),
      );
      const foreign = linkIncidentAction(
        database,
        ownerContext,
        organizationId,
        { authorizationRequestId: otherRequestId, expectedVersion: 1, incidentId: foreignIncident },
        randomUUID(),
      );
      await waitForLock('organizations', 2);
      await foreignBlocker.query('commit');
      const outcomes = await Promise.allSettled([valid, foreign]);
      expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
      const links = await database.db
        .select({ authorizationRequestId: incidentActionLinks.authorizationRequestId })
        .from(incidentActionLinks)
        .where(eq(incidentActionLinks.incidentId, foreignIncident));
      expect(links).toEqual([{ authorizationRequestId: requestIds[1] }]);
    } finally {
      await foreignBlocker.query('rollback').catch(() => undefined);
      foreignBlocker.release();
    }
  });

  it('uses stored allow deadlines and exact inclusive time boundaries', async () => {
    const clock = await database.pool.query<{ now: Date }>('select clock_timestamp() as now');
    const boundary = clock.rows[0]?.now;
    if (boundary === undefined) throw new Error('History boundary clock is unavailable');
    const legacy = await insertAllowLifecycle({
      action: 'legacy',
      allowStartValidUntil: null,
      receivedAt: new Date(boundary.getTime() - 2_000),
      tool: 'deadline_test',
    });
    const exact = await insertAllowLifecycle({
      action: 'exact',
      allowStartValidUntil: boundary,
      receivedAt: new Date(boundary.getTime() - 1_000),
      tool: 'deadline_test',
    });
    const available = await insertAllowLifecycle({
      action: 'available',
      allowStartValidUntil: new Date(boundary.getTime() + 60_000),
      receivedAt: boundary,
      tool: 'deadline_test',
    });
    const history = await listGovernedHistory(database, ownerContext, organizationId, {
      end: boundary,
      start: new Date(boundary.getTime() - 2_000),
      tool: 'deadline_test',
    });
    const states = new Map(
      history.items.map((item) => [item.authorizationRequestId, item.lifecycleState]),
    );
    expect(states.get(legacy.requestId)).toBe('unavailable');
    expect(states.get(exact.requestId)).toBe('allow_start_window_expired');
    expect(states.get(available.requestId)).toBe('allowed_not_started');
    const summary = await getObservabilitySummary(database, ownerContext, organizationId, {
      end: boundary,
      start: new Date(boundary.getTime() - 2_000),
      tool: 'deadline_test',
    });
    expect(summary.allowLifecycle).toEqual({
      availableToStart: 1,
      expiredBeforeStart: 1,
      legacyUnavailable: 1,
    });
  });

  it('returns zero-safe metrics, exact filters, odd and even medians, and stable pages', async () => {
    const empty = await getObservabilitySummary(database, ownerContext, organizationId, {
      action: 'no_matches',
      end: new Date(Date.now() + 60_000),
      start: new Date(Date.now() - 60_000),
    });
    expect(empty.authorizationCount).toBe(0);
    expect(empty.effects.allow.rate).toBe(0);
    expect(empty.execution.successRate).toBe(0);
    expect(empty.authorizationToStartMedianMilliseconds).toBeNull();
    expect(empty.execution.medianDurationMilliseconds).toBeNull();

    const medianStart = new Date(Date.now() - 120_000);
    for (const [index, startDelay] of [1_000, 3_000, 5_000].entries()) {
      await insertAllowLifecycle({
        action: 'measure',
        receivedAt: new Date(medianStart.getTime() + index * 10_000),
        resultDelayMilliseconds: (index + 1) * 2_000,
        resultOutcome: 'succeeded',
        startDelayMilliseconds: startDelay,
        tool: 'median_test',
      });
    }
    const range = {
      end: new Date(),
      start: new Date(medianStart.getTime() - 1_000),
      tool: 'median_test',
    };
    const odd = await getObservabilitySummary(database, ownerContext, organizationId, range);
    expect(odd.authorizationToStartMedianMilliseconds).toBe(3_000);
    expect(odd.execution.medianDurationMilliseconds).toBe(4_000);
    await insertAllowLifecycle({
      action: 'measure',
      receivedAt: new Date(medianStart.getTime() + 40_000),
      resultDelayMilliseconds: 8_000,
      resultOutcome: 'succeeded',
      startDelayMilliseconds: 7_000,
      tool: 'median_test',
    });
    const even = await getObservabilitySummary(database, ownerContext, organizationId, range);
    expect(even.authorizationToStartMedianMilliseconds).toBe(4_000);
    expect(even.execution.medianDurationMilliseconds).toBe(5_000);

    for (let index = 0; index < 28; index += 1) {
      await insertAllowLifecycle({
        action: 'paginate',
        receivedAt: new Date(medianStart.getTime() - 30_000),
        tool: 'pagination_test',
      });
    }
    const first = await listGovernedHistory(database, ownerContext, organizationId, {
      action: 'paginate',
      agentId,
      end: new Date(),
      environmentId,
      start: new Date(medianStart.getTime() - 60_000),
      tool: 'pagination_test',
    });
    expect(first.items).toHaveLength(25);
    const cursor = historyCursorSchema.parse(first.nextCursor);
    const second = await listGovernedHistory(database, ownerContext, organizationId, {
      action: 'paginate',
      agentId,
      cursor,
      end: new Date(),
      environmentId,
      start: new Date(medianStart.getTime() - 60_000),
      tool: 'pagination_test',
    });
    expect(second.items).toHaveLength(3);
    expect(
      new Set([...first.items, ...second.items].map((item) => item.authorizationRequestId)).size,
    ).toBe(28);
    expect(
      await listGovernedHistory(database, ownerContext, organizationId, {
        action: 'paginate',
        agentId: randomUUID(),
        end: new Date(),
        environmentId,
        start: new Date(medianStart.getTime() - 60_000),
        tool: 'pagination_test',
      }),
    ).toMatchObject({ items: [] });
  });

  it('keeps history coherent across approval expiry and execution-result commits', async () => {
    await database.pool.query(
      `update approval_resolutions
          set approved_valid_until = clock_timestamp() + interval '1 hour'
        where organization_id = $1 and id = $2`,
      [organizationId, expiredApprovalResolutionId],
    );
    const historyBlocker = await database.pool.connect();
    try {
      await historyBlocker.query('begin');
      await historyBlocker.query('select id from organizations where id = $1 for update', [
        organizationId,
      ]);
      const pendingHistory = getGovernedHistory(
        database,
        ownerContext,
        organizationId,
        expiredApprovalRequestId,
      );
      await waitForLock('organizations');
      await historyBlocker.query(
        `update approval_resolutions
            set approved_valid_until = clock_timestamp() - interval '1 second'
          where organization_id = $1 and id = $2`,
        [organizationId, expiredApprovalResolutionId],
      );
      await historyBlocker.query('commit');
      const history = await pendingHistory;
      expect(['approval_start_window_expired', 'approved_not_started']).toContain(
        history.lifecycleState,
      );
      expect(history.executionState).toBe('none');
    } finally {
      await historyBlocker.query('rollback').catch(() => undefined);
      historyBlocker.release();
    }

    await setTelemetryModes('allow_safe', 'allow_safe');
    const lifecycle = await insertAllowLifecycle({
      action: 'history-result-race',
      receivedAt: new Date(),
      startDelayMilliseconds: 1,
      tool: 'history_race',
    });
    if (lifecycle.executionId === null) throw new Error('History execution fixture is unavailable');
    const resultBlocker = await database.pool.connect();
    try {
      await resultBlocker.query('begin');
      await resultBlocker.query('select id from organizations where id = $1 for update', [
        organizationId,
      ]);
      const historyRead = getGovernedHistory(
        database,
        ownerContext,
        organizationId,
        lifecycle.requestId,
      );
      const resultWrite = reportAgentExecutionResult(
        database,
        credential.rawToken,
        lifecycle.executionId,
        `phase8-history-result-${randomUUID()}`,
        new TextEncoder().encode(JSON.stringify({ outcome: 'succeeded', schemaVersion: 1 })),
        { maximumRequests: 1_000, windowSeconds: 60 },
      );
      await waitForLock('organizations', 2);
      await resultBlocker.query('commit');
      const [history, result] = await Promise.all([historyRead, resultWrite]);
      expect(result.status).toBe('recorded');
      expect(['started', 'succeeded']).toContain(history.lifecycleState);
      if (history.lifecycleState === 'succeeded') expect(history.reportedAt).toBeInstanceOf(Date);
      else expect(history.reportedAt).toBeNull();
    } finally {
      await resultBlocker.query('rollback').catch(() => undefined);
      resultBlocker.release();
    }
  });
});
