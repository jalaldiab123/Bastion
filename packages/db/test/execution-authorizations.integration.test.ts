import { createHash, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { issueAgentCredentialToken } from '@bastion/auth';
import { parseDatabaseConfig } from '@bastion/config';

import {
  agentCredentials,
  agents,
  approvalRequests,
  approvalResolutions,
  assertLocalDatabaseUrl,
  authorizationAttributesHash,
  authorizationDecisions,
  authorizationPolicySnapshotHash,
  authorizationRequestHash,
  authorizationRequests,
  authorizeAgentAction,
  completeExecutionAuthorization,
  createDatabase,
  environments,
  issueExecutionAuthorization,
  organizationMemberships,
  organizations,
  redeemExecutionAuthorization,
  startAgentExecution,
  users,
  userSessions,
  validateAuthorizationRequest,
  type DatabaseRuntime,
} from '../src/index.js';

const rateLimit = { maximumRequests: 1_000, windowSeconds: 60 } as const;

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

function body(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(value));
}

describe.sequential('Phase C execution authorization enforcement', () => {
  let database: DatabaseRuntime;
  const userId = randomUUID();
  const organizationId = randomUUID();
  const environmentId = randomUUID();
  const agentId = randomUUID();
  const membershipId = randomUUID();
  const sessionId = randomUUID();
  const agentCred = issueAgentCredentialToken();
  const executorCred = issueAgentCredentialToken();

  const otherUserId = randomUUID();
  const otherOrganizationId = randomUUID();
  const otherEnvironmentId = randomUUID();
  const otherAgentId = randomUUID();
  const otherMembershipId = randomUUID();
  const otherExecutorCred = issueAgentCredentialToken();

  const secondAgentId = randomUUID();
  const secondExecutorCred = issueAgentCredentialToken();

  const refundAttributes = { amount_cents: 5_000, currency: 'USD', order_eligible: true } as const;

  async function createDecision(
    effect: 'allow' | 'approval_required' | 'deny',
    options: Readonly<{
      attributes?: Readonly<Record<string, unknown>>;
      organization?: 'other' | 'primary';
      approved?: boolean;
    }> = {},
  ): Promise<Readonly<{ decisionId: string; requestId: string }>> {
    const other = options.organization === 'other';
    const scope = other
      ? {
          agentId: otherAgentId,
          credentialId: otherExecutorCred.credentialId,
          environmentId: otherEnvironmentId,
          organizationId: otherOrganizationId,
          userId: otherUserId,
        }
      : { agentId, credentialId: agentCred.credentialId, environmentId, organizationId, userId };
    const attributes = options.attributes ?? refundAttributes;
    const validated = validateAuthorizationRequest({
      action: 'issue_refund',
      attributes,
      resourceType: 'support_refund',
      schemaVersion: 1,
      tool: 'support_refund',
    });
    if (validated === null) throw new Error('fixture validation failed');
    const decidedAt = new Date();
    const requestId = randomUUID();
    const decisionId = randomUUID();
    await database.db.insert(authorizationRequests).values({
      action: 'issue_refund',
      agentId: scope.agentId,
      attributesHash: authorizationAttributesHash(validated.attributes),
      credentialId: scope.credentialId,
      environmentId: scope.environmentId,
      id: requestId,
      idempotencyKeyHash: digest(`authorization-${requestId}`),
      organizationId: scope.organizationId,
      receivedAt: decidedAt,
      requestHash: authorizationRequestHash(validated, scope),
      resourceType: 'support_refund',
      schemaVersion: 1,
      tool: 'support_refund',
    });
    await database.db.insert(authorizationDecisions).values({
      agentId: scope.agentId,
      allowStartValidUntil: effect === 'allow' ? new Date(decidedAt.getTime() + 900_000) : null,
      decidedAt,
      defaulted: effect === 'deny',
      effect,
      engineVersion: '1.0.0',
      environmentId: scope.environmentId,
      evaluatedPolicyCount: 0,
      evaluationDurationMicroseconds: 1,
      id: decisionId,
      matchedRuleCount: 0,
      matchedRules: [],
      organizationId: scope.organizationId,
      policySnapshot: [],
      policySnapshotHash: authorizationPolicySnapshotHash([]),
      reasonCode: effect === 'deny' ? 'DEFAULT_DENY' : 'REFUND_TEST',
      requestId,
      systemFailure: false,
    });
    if (effect === 'approval_required') {
      const approvalRequestId = randomUUID();
      await database.db.insert(approvalRequests).values({
        agentId: scope.agentId,
        approvalContext: null,
        authorizationDecisionId: decisionId,
        authorizationRequestId: requestId,
        createdAt: decidedAt,
        decisionEffect: 'approval_required',
        environmentId: scope.environmentId,
        id: approvalRequestId,
        organizationId: scope.organizationId,
        pendingExpiresAt: new Date(decidedAt.getTime() + 3_600_000),
        schemaVersion: 1,
      });
      await database.db.insert(approvalResolutions).values({
        approvalRequestId,
        approvedValidUntil:
          options.approved === false ? null : new Date(decidedAt.getTime() + 3_600_000),
        id: randomUUID(),
        organizationId: scope.organizationId,
        outcome: options.approved === false ? 'rejected' : 'approved',
        resolvedAt: decidedAt,
        resolvedByRole: 'owner',
        resolvedByUserId: scope.userId,
        reviewerNote: null,
        schemaVersion: 1,
      });
    }
    return { decisionId, requestId };
  }

  function redeemBody(reference: string, amountCents: number): Buffer {
    return body({
      action: 'issue_refund',
      attributes: { amount_cents: amountCents, currency: 'USD', order_eligible: true },
      reference,
      resourceType: 'support_refund',
      schemaVersion: 1,
      tool: 'support_refund',
    });
  }

  beforeAll(async () => {
    const config = parseDatabaseConfig(process.env);
    assertLocalDatabaseUrl(config.databaseUrl, 'Phase C integration tests');
    database = createDatabase(config);
    const now = new Date();
    await database.db.insert(users).values([
      {
        createdAt: now,
        displayName: 'Phase C owner',
        id: userId,
        identityProvider: 'development',
        identitySubject: `phasec-${userId}`,
        normalizedEmail: `phasec-${userId}@example.test`,
        status: 'active',
        updatedAt: now,
      },
      {
        createdAt: now,
        displayName: 'Other Phase C owner',
        id: otherUserId,
        identityProvider: 'development',
        identitySubject: `phasec-${otherUserId}`,
        normalizedEmail: `phasec-${otherUserId}@example.test`,
        status: 'active',
        updatedAt: now,
      },
    ]);
    await database.db.insert(organizations).values([
      {
        createdAt: now,
        createdByUserId: userId,
        id: organizationId,
        name: 'Phase C org',
        slug: `phasec-${organizationId}`,
        status: 'active',
        updatedAt: now,
      },
      {
        createdAt: now,
        createdByUserId: otherUserId,
        id: otherOrganizationId,
        name: 'Other Phase C org',
        slug: `phasec-${otherOrganizationId}`,
        status: 'active',
        updatedAt: now,
      },
    ]);
    await database.db.insert(organizationMemberships).values([
      {
        createdAt: now,
        createdByUserId: userId,
        id: membershipId,
        organizationId,
        role: 'owner',
        status: 'active',
        updatedAt: now,
        userId,
      },
      {
        createdAt: now,
        createdByUserId: otherUserId,
        id: otherMembershipId,
        organizationId: otherOrganizationId,
        role: 'owner',
        status: 'active',
        updatedAt: now,
        userId: otherUserId,
      },
    ]);
    await database.db.insert(environments).values([
      {
        createdAt: now,
        createdByUserId: userId,
        id: environmentId,
        key: 'phasec-sandbox',
        name: 'Phase C sandbox',
        organizationId,
        status: 'active',
        type: 'sandbox',
        updatedAt: now,
      },
      {
        createdAt: now,
        createdByUserId: otherUserId,
        id: otherEnvironmentId,
        key: 'phasec-sandbox',
        name: 'Other Phase C sandbox',
        organizationId: otherOrganizationId,
        status: 'active',
        type: 'sandbox',
        updatedAt: now,
      },
    ]);
    await database.db.insert(agents).values([
      {
        createdAt: now,
        createdByUserId: userId,
        description: null,
        disabledAt: null,
        displayName: 'Phase C agent',
        environmentId,
        id: agentId,
        key: 'phasec-agent',
        organizationId,
        status: 'active',
        updatedAt: now,
      },
      {
        createdAt: now,
        createdByUserId: otherUserId,
        description: null,
        disabledAt: null,
        displayName: 'Other Phase C agent',
        environmentId: otherEnvironmentId,
        id: otherAgentId,
        key: 'phasec-agent',
        organizationId: otherOrganizationId,
        status: 'active',
        updatedAt: now,
      },
    ]);
    await database.db.insert(agentCredentials).values([
      {
        agentId,
        createdAt: now,
        createdByUserId: userId,
        credentialScope: 'agent',
        expiresAt: null,
        id: agentCred.credentialId,
        label: 'agent',
        lastUsedAt: null,
        organizationId,
        publicPrefix: agentCred.publicPrefix,
        revokedAt: null,
        revokedByUserId: null,
        verifier: agentCred.verifier,
        verifierVersion: 1,
      },
      {
        agentId,
        createdAt: now,
        createdByUserId: userId,
        credentialScope: 'executor',
        expiresAt: null,
        id: executorCred.credentialId,
        label: 'executor',
        lastUsedAt: null,
        organizationId,
        publicPrefix: executorCred.publicPrefix,
        revokedAt: null,
        revokedByUserId: null,
        verifier: executorCred.verifier,
        verifierVersion: 1,
      },
      {
        agentId: otherAgentId,
        createdAt: now,
        createdByUserId: otherUserId,
        credentialScope: 'executor',
        expiresAt: null,
        id: otherExecutorCred.credentialId,
        label: 'other executor',
        lastUsedAt: null,
        organizationId: otherOrganizationId,
        publicPrefix: otherExecutorCred.publicPrefix,
        revokedAt: null,
        revokedByUserId: null,
        verifier: otherExecutorCred.verifier,
        verifierVersion: 1,
      },
    ]);
    await database.db.insert(agents).values({
      createdAt: now,
      createdByUserId: userId,
      description: null,
      disabledAt: null,
      displayName: 'Phase C second agent',
      environmentId,
      id: secondAgentId,
      key: 'phasec-second-agent',
      organizationId,
      status: 'active',
      updatedAt: now,
    });
    await database.db.insert(agentCredentials).values({
      agentId: secondAgentId,
      createdAt: now,
      createdByUserId: userId,
      credentialScope: 'executor',
      expiresAt: null,
      id: secondExecutorCred.credentialId,
      label: 'second executor',
      lastUsedAt: null,
      organizationId,
      publicPrefix: secondExecutorCred.publicPrefix,
      revokedAt: null,
      revokedByUserId: null,
      verifier: secondExecutorCred.verifier,
      verifierVersion: 1,
    });
    await database.db.insert(userSessions).values({
      activeOrganizationId: organizationId,
      authenticatedAt: now,
      authenticationMethod: 'development',
      clientLabel: 'Phase C',
      createdAt: now,
      expiresAt: new Date(now.getTime() + 3_600_000),
      id: sessionId,
      idleExpiresAt: new Date(now.getTime() + 3_600_000),
      lastUsedAt: now,
      revokedAt: null,
      tokenVerifier: digest(sessionId).toString('hex'),
      userId,
      verifierVersion: 1,
    });
  });

  afterAll(async () => {
    for (const scopedOrganizationId of [organizationId, otherOrganizationId]) {
      for (const statement of [
        'delete from execution_authorizations where organization_id = $1',
        'delete from agent_execution_redeem_rate_limits where organization_id = $1',
        'delete from execution_results where organization_id = $1',
        'delete from executions where organization_id = $1',
        'delete from agent_execution_status_rate_limits where organization_id = $1',
        'delete from agent_execution_write_rate_limits where organization_id = $1',
        'delete from approval_resolutions where organization_id = $1',
        'delete from approval_requests where organization_id = $1',
        'delete from authorization_decisions where organization_id = $1',
        'delete from authorization_requests where organization_id = $1',
        'delete from agent_credentials where organization_id = $1',
        'delete from agents where organization_id = $1',
        'delete from environments where organization_id = $1',
        'delete from user_sessions where active_organization_id = $1',
        'delete from organization_memberships where organization_id = $1',
        'delete from organizations where id = $1',
      ]) {
        await database.pool.query(statement, [scopedOrganizationId]);
      }
    }
    await database.pool.query('delete from users where id = any($1::uuid[])', [
      [userId, otherUserId],
    ]);
    await database.close();
  });

  it('happy path: allow issue -> executor redeem exact params -> complete succeeded', async () => {
    const decision = await createDecision('allow');
    const issued = await issueExecutionAuthorization(
      database,
      agentCred.rawToken,
      'phasec-issue-happy-1',
      body({ authorizationDecisionId: decision.decisionId, schemaVersion: 1 }),
      rateLimit,
    );
    expect(issued.status).toBe('issued');
    if (issued.status !== 'issued') return;
    expect(issued.response.reference.startsWith('bastion_ref_')).toBe(true);
    const redeemed = await redeemExecutionAuthorization(
      database,
      executorCred.rawToken,
      'phasec-redeem-happy-1',
      redeemBody(issued.response.reference, 5_000),
      rateLimit,
    );
    expect(redeemed.status).toBe('redeemed');
    if (redeemed.status !== 'redeemed') return;
    expect(redeemed.response.presentedParams.attributes).toEqual({
      amount_cents: 5_000,
      currency: 'USD',
      order_eligible: true,
    });
    const completed = await completeExecutionAuthorization(
      database,
      executorCred.rawToken,
      'phasec-complete-happy-1',
      issued.response.executionAuthorizationId,
      body({ outcome: 'succeeded', resultCode: 'REFUND_RECORDED', schemaVersion: 1 }),
      rateLimit,
    );
    expect(completed.status).toBe('completed');
    if (completed.status === 'completed') expect(completed.response.status).toBe('succeeded');
  });

  it('approval_required happy path: approved resolution can issue and redeem', async () => {
    const decision = await createDecision('approval_required', {
      attributes: { amount_cents: 25_000, currency: 'USD', order_eligible: true },
    });
    const issued = await issueExecutionAuthorization(
      database,
      agentCred.rawToken,
      'phasec-issue-appr-1',
      body({ authorizationDecisionId: decision.decisionId, schemaVersion: 1 }),
      rateLimit,
    );
    expect(issued.status).toBe('issued');
    if (issued.status !== 'issued') return;
    const redeemed = await redeemExecutionAuthorization(
      database,
      executorCred.rawToken,
      'phasec-redeem-appr-1',
      redeemBody(issued.response.reference, 25_000),
      rateLimit,
    );
    expect(redeemed.status).toBe('redeemed');
  });

  it('deny decision cannot issue', async () => {
    const decision = await createDecision('deny');
    const issued = await issueExecutionAuthorization(
      database,
      agentCred.rawToken,
      'phasec-issue-deny-1',
      body({ authorizationDecisionId: decision.decisionId, schemaVersion: 1 }),
      rateLimit,
    );
    expect(issued.status).toBe('ineligible');
  });

  it('altered amount on redeem is rejected ineligible and row becomes rejected', async () => {
    const decision = await createDecision('allow');
    const issued = await issueExecutionAuthorization(
      database,
      agentCred.rawToken,
      'phasec-issue-alter-1',
      body({ authorizationDecisionId: decision.decisionId, schemaVersion: 1 }),
      rateLimit,
    );
    expect(issued.status).toBe('issued');
    if (issued.status !== 'issued') return;
    const redeemed = await redeemExecutionAuthorization(
      database,
      executorCred.rawToken,
      'phasec-redeem-alter-1',
      redeemBody(issued.response.reference, 9_999),
      rateLimit,
    );
    expect(redeemed.status).toBe('ineligible');
    const row = (
      await database.pool.query<{ status: string }>(
        'select status from execution_authorizations where id = $1',
        [issued.response.executionAuthorizationId],
      )
    ).rows[0];
    expect(row?.status).toBe('rejected');
    const retry = await redeemExecutionAuthorization(
      database,
      executorCred.rawToken,
      'phasec-redeem-alter-2',
      redeemBody(issued.response.reference, 5_000),
      rateLimit,
    );
    expect(retry.status).toBe('ineligible');
  });

  it('expired reference cannot redeem', async () => {
    const decision = await createDecision('allow');
    const issued = await issueExecutionAuthorization(
      database,
      agentCred.rawToken,
      'phasec-issue-exp-1',
      body({ authorizationDecisionId: decision.decisionId, schemaVersion: 1 }),
      rateLimit,
    );
    expect(issued.status).toBe('issued');
    if (issued.status !== 'issued') return;
    await database.pool.query(
      "update execution_authorizations set created_at = clock_timestamp() - interval '10 minutes', expires_at = clock_timestamp() - interval '9 minutes' where id = $1",
      [issued.response.executionAuthorizationId],
    );
    const redeemed = await redeemExecutionAuthorization(
      database,
      executorCred.rawToken,
      'phasec-redeem-exp-1',
      redeemBody(issued.response.reference, 5_000),
      rateLimit,
    );
    expect(redeemed.status).toBe('ineligible');
    const row = (
      await database.pool.query<{ status: string }>(
        'select status from execution_authorizations where id = $1',
        [issued.response.executionAuthorizationId],
      )
    ).rows[0];
    expect(row?.status).toBe('expired');
  });

  it('replay: same idempotency+params replays, different idempotency conflicts', async () => {
    const decision = await createDecision('allow');
    const issued = await issueExecutionAuthorization(
      database,
      agentCred.rawToken,
      'phasec-issue-replay-1',
      body({ authorizationDecisionId: decision.decisionId, schemaVersion: 1 }),
      rateLimit,
    );
    expect(issued.status).toBe('issued');
    if (issued.status !== 'issued') return;
    const first = await redeemExecutionAuthorization(
      database,
      executorCred.rawToken,
      'phasec-redeem-replay-1',
      redeemBody(issued.response.reference, 5_000),
      rateLimit,
    );
    expect(first.status).toBe('redeemed');
    const replay = await redeemExecutionAuthorization(
      database,
      executorCred.rawToken,
      'phasec-redeem-replay-1',
      redeemBody(issued.response.reference, 5_000),
      rateLimit,
    );
    expect(replay.status).toBe('redeemed');
    const conflict = await redeemExecutionAuthorization(
      database,
      executorCred.rawToken,
      'phasec-redeem-replay-2',
      redeemBody(issued.response.reference, 5_000),
      rateLimit,
    );
    expect(conflict.status).toBe('conflict');
  });

  it('concurrent redemption: exactly one wins', async () => {
    const decision = await createDecision('allow');
    const issued = await issueExecutionAuthorization(
      database,
      agentCred.rawToken,
      'phasec-issue-conc-1',
      body({ authorizationDecisionId: decision.decisionId, schemaVersion: 1 }),
      rateLimit,
    );
    expect(issued.status).toBe('issued');
    if (issued.status !== 'issued') return;
    const results = await Promise.all([
      redeemExecutionAuthorization(
        database,
        executorCred.rawToken,
        'phasec-redeem-conc-a',
        redeemBody(issued.response.reference, 5_000),
        rateLimit,
      ),
      redeemExecutionAuthorization(
        database,
        executorCred.rawToken,
        'phasec-redeem-conc-b',
        redeemBody(issued.response.reference, 5_000),
        rateLimit,
      ),
    ]);
    expect(results.filter((r) => r.status === 'redeemed')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'conflict')).toHaveLength(1);
  });

  it('wrong tenant executor gets not_found, agent credential cannot redeem', async () => {
    const decision = await createDecision('allow');
    const issued = await issueExecutionAuthorization(
      database,
      agentCred.rawToken,
      'phasec-issue-wrong-1',
      body({ authorizationDecisionId: decision.decisionId, schemaVersion: 1 }),
      rateLimit,
    );
    expect(issued.status).toBe('issued');
    if (issued.status !== 'issued') return;
    const wrongTenant = await redeemExecutionAuthorization(
      database,
      otherExecutorCred.rawToken,
      'phasec-redeem-wrong-1',
      redeemBody(issued.response.reference, 5_000),
      rateLimit,
    );
    expect(wrongTenant.status).toBe('not_found');
    const agentRedeem = await redeemExecutionAuthorization(
      database,
      agentCred.rawToken,
      'phasec-redeem-wrong-2',
      redeemBody(issued.response.reference, 5_000),
      rateLimit,
    );
    expect(agentRedeem.status).toBe('unauthenticated');
    const agentComplete = await completeExecutionAuthorization(
      database,
      agentCred.rawToken,
      'phasec-complete-wrong-1',
      issued.response.executionAuthorizationId,
      body({ outcome: 'succeeded', schemaVersion: 1 }),
      rateLimit,
    );
    expect(agentComplete.status).toBe('unauthenticated');
  });

  it('executor credential cannot authorize, issue, or start legacy execution', async () => {
    const decision = await createDecision('allow');
    const execIssue = await issueExecutionAuthorization(
      database,
      executorCred.rawToken,
      'phasec-issue-exec-1',
      body({ authorizationDecisionId: decision.decisionId, schemaVersion: 1 }),
      rateLimit,
    );
    expect(execIssue.status).toBe('unauthenticated');
    const execAuthorize = await authorizeAgentAction(
      database,
      executorCred.rawToken,
      'phasec-authz-exec-1',
      body({
        action: 'issue_refund',
        attributes: refundAttributes,
        resourceType: 'support_refund',
        schemaVersion: 1,
        tool: 'support_refund',
      }),
      rateLimit,
    );
    expect(execAuthorize.status).toBe('unauthenticated');
    const execStart = await startAgentExecution(
      database,
      executorCred.rawToken,
      'phasec-start-exec-1',
      body({ authorizationDecisionId: decision.decisionId, schemaVersion: 1 }),
      rateLimit,
      { allowStartTtlSeconds: 900 },
    );
    expect(execStart.status).toBe('unauthenticated');
  });

  it('agent cannot complete a redeemed authorization (only redeeming executor)', async () => {
    const decision = await createDecision('allow');
    const issued = await issueExecutionAuthorization(
      database,
      agentCred.rawToken,
      'phasec-issue-ac-1',
      body({ authorizationDecisionId: decision.decisionId, schemaVersion: 1 }),
      rateLimit,
    );
    expect(issued.status).toBe('issued');
    if (issued.status !== 'issued') return;
    const redeemed = await redeemExecutionAuthorization(
      database,
      executorCred.rawToken,
      'phasec-redeem-ac-1',
      redeemBody(issued.response.reference, 5_000),
      rateLimit,
    );
    expect(redeemed.status).toBe('redeemed');
    const agentComplete = await completeExecutionAuthorization(
      database,
      agentCred.rawToken,
      'phasec-complete-ac-1',
      issued.response.executionAuthorizationId,
      body({ outcome: 'succeeded', schemaVersion: 1 }),
      rateLimit,
    );
    expect(agentComplete.status).toBe('unauthenticated');
    const otherComplete = await completeExecutionAuthorization(
      database,
      otherExecutorCred.rawToken,
      'phasec-complete-ac-2',
      issued.response.executionAuthorizationId,
      body({ outcome: 'succeeded', schemaVersion: 1 }),
      rateLimit,
    );
    expect(otherComplete.status).toBe('not_found');
  });
  it('wrong agent within same tenant executor gets not_found on redeem', async () => {
    const decision = await createDecision('allow');
    const issued = await issueExecutionAuthorization(
      database,
      agentCred.rawToken,
      'phasec-issue-wrongagent-1',
      body({ authorizationDecisionId: decision.decisionId, schemaVersion: 1 }),
      rateLimit,
    );
    expect(issued.status).toBe('issued');
    if (issued.status !== 'issued') return;
    const result = await redeemExecutionAuthorization(
      database,
      secondExecutorCred.rawToken,
      'phasec-redeem-wrongagent-1',
      redeemBody(issued.response.reference, 5_000),
      rateLimit,
    );
    expect(result.status).toBe('not_found');
  });
});
