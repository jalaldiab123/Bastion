import { createHash, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';

import { issueAgentCredentialToken } from '@bastion/auth';
import { parseDatabaseConfig } from '@bastion/config';

import {
  agentCredentials,
  agentExecutionStatusRateLimits,
  agentExecutionWriteRateLimits,
  agents,
  approvalRequests,
  approvalResolutions,
  assertLocalDatabaseUrl,
  authorizationDecisions,
  authorizationPolicySnapshotHash,
  authorizationRequests,
  createDatabase,
  environments,
  executionResults,
  executions,
  getAgentExecutionStatus,
  getExecution,
  listExecutions,
  organizationMemberships,
  organizations,
  reportAgentExecutionResult,
  startAgentExecution,
  users,
  userSessions,
  type DatabaseRuntime,
} from '../src/index.js';
import {
  reportAgentExecutionResultForTest,
  startAgentExecutionForTest,
} from '../src/executions.js';

const rateLimit = { maximumRequests: 1_000, windowSeconds: 60 } as const;
const startConfig = { allowStartTtlSeconds: 900 } as const;

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release } as const;
}

describe.sequential('Phase 7 execution reporting integration', () => {
  let database: DatabaseRuntime;
  const userId = randomUUID();
  const organizationId = randomUUID();
  const environmentId = randomUUID();
  const agentId = randomUUID();
  const membershipId = randomUUID();
  const sessionId = randomUUID();
  const credential = issueAgentCredentialToken();
  const rotatedCredential = issueAgentCredentialToken();

  const otherUserId = randomUUID();
  const otherOrganizationId = randomUUID();
  const otherEnvironmentId = randomUUID();
  const otherAgentId = randomUUID();
  const otherMembershipId = randomUUID();
  const otherCredential = issueAgentCredentialToken();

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

  beforeAll(async () => {
    const config = parseDatabaseConfig(process.env);
    assertLocalDatabaseUrl(config.databaseUrl, 'Phase 7 integration tests');
    database = createDatabase(config);
    const now = new Date();
    await database.db.insert(users).values([
      {
        createdAt: now,
        displayName: 'Phase 7 owner',
        id: userId,
        identityProvider: 'development',
        identitySubject: `phase7-${userId}`,
        normalizedEmail: `phase7-${userId}@example.test`,
        status: 'active',
        updatedAt: now,
      },
      {
        createdAt: now,
        displayName: 'Other Phase 7 owner',
        id: otherUserId,
        identityProvider: 'development',
        identitySubject: `phase7-${otherUserId}`,
        normalizedEmail: `phase7-${otherUserId}@example.test`,
        status: 'active',
        updatedAt: now,
      },
    ]);
    await database.db.insert(organizations).values([
      {
        createdAt: now,
        createdByUserId: userId,
        id: organizationId,
        name: 'Phase 7 organization',
        slug: `phase7-${organizationId}`,
        status: 'active',
        updatedAt: now,
      },
      {
        createdAt: now,
        createdByUserId: otherUserId,
        id: otherOrganizationId,
        name: 'Other Phase 7 organization',
        slug: `phase7-${otherOrganizationId}`,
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
        key: 'phase7-sandbox',
        name: 'Phase 7 sandbox',
        organizationId,
        status: 'active',
        type: 'sandbox',
        updatedAt: now,
      },
      {
        createdAt: now,
        createdByUserId: otherUserId,
        id: otherEnvironmentId,
        key: 'phase7-sandbox',
        name: 'Phase 7 sandbox',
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
        displayName: 'Phase 7 agent',
        environmentId,
        id: agentId,
        key: 'phase7-agent',
        organizationId,
        status: 'active',
        updatedAt: now,
      },
      {
        createdAt: now,
        createdByUserId: otherUserId,
        description: null,
        disabledAt: null,
        displayName: 'Other Phase 7 agent',
        environmentId: otherEnvironmentId,
        id: otherAgentId,
        key: 'phase7-agent',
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
        expiresAt: null,
        id: credential.credentialId,
        label: 'Phase 7 primary',
        lastUsedAt: null,
        organizationId,
        publicPrefix: credential.publicPrefix,
        revokedAt: null,
        revokedByUserId: null,
        verifier: credential.verifier,
        verifierVersion: 1,
      },
      {
        agentId,
        createdAt: now,
        createdByUserId: userId,
        expiresAt: null,
        id: rotatedCredential.credentialId,
        label: 'Phase 7 rotated',
        lastUsedAt: null,
        organizationId,
        publicPrefix: rotatedCredential.publicPrefix,
        revokedAt: null,
        revokedByUserId: null,
        verifier: rotatedCredential.verifier,
        verifierVersion: 1,
      },
      {
        agentId: otherAgentId,
        createdAt: now,
        createdByUserId: otherUserId,
        expiresAt: null,
        id: otherCredential.credentialId,
        label: 'Other Phase 7 credential',
        lastUsedAt: null,
        organizationId: otherOrganizationId,
        publicPrefix: otherCredential.publicPrefix,
        revokedAt: null,
        revokedByUserId: null,
        verifier: otherCredential.verifier,
        verifierVersion: 1,
      },
    ]);
    await database.db.insert(userSessions).values({
      activeOrganizationId: organizationId,
      authenticatedAt: now,
      authenticationMethod: 'development',
      clientLabel: 'Phase 7 test session',
      createdAt: now,
      expiresAt: new Date(now.getTime() + 60 * 60 * 1_000),
      id: sessionId,
      idleExpiresAt: new Date(now.getTime() + 60 * 60 * 1_000),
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

  async function createDecision(
    effect: 'allow' | 'approval_required' | 'deny',
    options: Readonly<{
      allowStartValidUntil?: Date | null;
      approvedUntil?: Date;
      decidedAt?: Date;
      organization?: 'other' | 'primary';
      resolution?: 'approved' | 'none' | 'rejected';
    }> = {},
  ): Promise<
    Readonly<{ approvalRequestId: string | null; decisionId: string; requestId: string }>
  > {
    const other = options.organization === 'other';
    const scope = other
      ? {
          agentId: otherAgentId,
          credentialId: otherCredential.credentialId,
          environmentId: otherEnvironmentId,
          organizationId: otherOrganizationId,
          userId: otherUserId,
        }
      : {
          agentId,
          credentialId: credential.credentialId,
          environmentId,
          organizationId,
          userId,
        };
    const decidedAt = options.decidedAt ?? new Date();
    const requestId = randomUUID();
    const decisionId = randomUUID();
    await database.db.insert(authorizationRequests).values({
      action: 'create',
      agentId: scope.agentId,
      attributesHash: digest(`attributes-${requestId}`),
      credentialId: scope.credentialId,
      environmentId: scope.environmentId,
      id: requestId,
      idempotencyKeyHash: digest(`authorization-${requestId}`),
      organizationId: scope.organizationId,
      receivedAt: decidedAt,
      requestHash: digest(`request-${requestId}`),
      resourceType: 'invoice',
      schemaVersion: 1,
      tool: 'invoice_payment',
    });
    await database.db.insert(authorizationDecisions).values({
      agentId: scope.agentId,
      allowStartValidUntil:
        effect === 'allow'
          ? options.allowStartValidUntil === undefined
            ? new Date(decidedAt.getTime() + startConfig.allowStartTtlSeconds * 1_000)
            : options.allowStartValidUntil
          : null,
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
      reasonCode: effect === 'deny' ? 'DEFAULT_DENY' : 'PHASE7_TEST_DECISION',
      requestId,
      systemFailure: false,
    });
    if (effect !== 'approval_required') {
      return { approvalRequestId: null, decisionId, requestId };
    }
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
      pendingExpiresAt: new Date(decidedAt.getTime() + 60 * 60 * 1_000),
      schemaVersion: 1,
    });
    const resolution = options.resolution ?? 'approved';
    if (resolution !== 'none') {
      await database.db.insert(approvalResolutions).values({
        approvalRequestId,
        approvedValidUntil:
          resolution === 'approved'
            ? (options.approvedUntil ?? new Date(Date.now() + 60 * 60 * 1_000))
            : null,
        id: randomUUID(),
        organizationId: scope.organizationId,
        outcome: resolution,
        resolvedAt: decidedAt,
        resolvedByRole: 'owner',
        resolvedByUserId: scope.userId,
        reviewerNote: null,
        schemaVersion: 1,
      });
    }
    return { approvalRequestId, decisionId, requestId };
  }

  function startBody(decisionId: string, externalReference = 'synthetic-reference'): Buffer {
    return Buffer.from(
      JSON.stringify({ authorizationDecisionId: decisionId, externalReference, schemaVersion: 1 }),
    );
  }

  async function makeCredentialExpireSoon(credentialId: string): Promise<Date> {
    const result = await database.pool.query<{ expiresAt: Date }>(
      `update agent_credentials
          set expires_at = clock_timestamp() + interval '1200 milliseconds',
              last_used_at = null
        where organization_id = $1 and id = $2
      returning expires_at as "expiresAt"`,
      [organizationId, credentialId],
    );
    const expiresAt = result.rows[0]?.expiresAt;
    if (expiresAt === undefined) throw new Error('Expiring credential fixture is unavailable');
    return expiresAt;
  }

  async function waitUntilDatabaseTimePasses(moment: Date): Promise<void> {
    for (let attempt = 0; attempt < 120; attempt += 1) {
      const result = await database.pool.query<{ expired: boolean }>(
        'select clock_timestamp() >= $1::timestamptz as expired',
        [moment],
      );
      if (result.rows[0]?.expired === true) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('PostgreSQL time did not pass the expected boundary');
  }

  async function restoreCredential(credentialId: string): Promise<void> {
    await database.pool.query(
      'update agent_credentials set expires_at = null, last_used_at = null where organization_id = $1 and id = $2',
      [organizationId, credentialId],
    );
  }

  async function expectCredentialSideEffectsRolledBack(
    credentialId: string,
    bucket: 'status' | 'write',
  ): Promise<void> {
    const table =
      bucket === 'status'
        ? 'agent_execution_status_rate_limits'
        : 'agent_execution_write_rate_limits';
    const rate = await database.pool.query<{ count: string }>(
      `select count(*)::text as count from ${table} where organization_id = $1 and credential_id = $2`,
      [organizationId, credentialId],
    );
    expect(rate.rows[0]?.count).toBe('0');
    const usage = await database.pool.query<{ lastUsedAt: Date | null }>(
      'select last_used_at as "lastUsedAt" from agent_credentials where organization_id = $1 and id = $2',
      [organizationId, credentialId],
    );
    expect(usage.rows[0]?.lastUsedAt).toBeNull();
  }

  it('commits one allow execution, replays it, records one result, and returns status', async () => {
    const decision = await createDecision('allow');
    const key = `phase7-start-${randomUUID()}`;
    const started = await startAgentExecution(
      database,
      credential.rawToken,
      key,
      startBody(decision.decisionId),
      rateLimit,
      startConfig,
    );
    expect(started.status).toBe('started');
    if (started.status !== 'started') throw new Error('Execution did not start');
    expect(started.response.idempotentReplay).toBe(false);
    const replay = await startAgentExecution(
      database,
      rotatedCredential.rawToken,
      key,
      startBody(decision.decisionId),
      rateLimit,
      startConfig,
    );
    expect(replay).toMatchObject({ response: { idempotentReplay: true }, status: 'started' });
    expect(
      await startAgentExecution(
        database,
        credential.rawToken,
        key,
        startBody(decision.decisionId, 'changed'),
        rateLimit,
        startConfig,
      ),
    ).toEqual({ status: 'conflict' });
    expect(
      await startAgentExecution(
        database,
        credential.rawToken,
        `phase7-other-key-${randomUUID()}`,
        startBody(decision.decisionId),
        rateLimit,
        startConfig,
      ),
    ).toEqual({ status: 'conflict' });

    const resultKey = `phase7-result-${randomUUID()}`;
    const resultBody = Buffer.from(
      JSON.stringify({
        outcome: 'succeeded',
        resultCode: 'SYNTHETIC_SUCCESS',
        resultMetadata: { attempt: 1, recorded: true },
        schemaVersion: 1,
      }),
    );
    const recorded = await reportAgentExecutionResult(
      database,
      rotatedCredential.rawToken,
      started.response.executionId,
      resultKey,
      resultBody,
      rateLimit,
    );
    expect(recorded).toMatchObject({
      response: { idempotentReplay: false, status: 'succeeded' },
      status: 'recorded',
    });
    const resultReplay = await reportAgentExecutionResult(
      database,
      credential.rawToken,
      started.response.executionId,
      resultKey,
      resultBody,
      rateLimit,
    );
    expect(resultReplay).toMatchObject({
      response: { idempotentReplay: true },
      status: 'recorded',
    });
    const status = await getAgentExecutionStatus(
      database,
      credential.rawToken,
      started.response.executionId,
      rateLimit,
    );
    expect(status).toMatchObject({ response: { status: 'succeeded' }, status: 'found' });
    const rows = await database.db
      .select()
      .from(executionResults)
      .where(eq(executionResults.executionId, started.response.executionId));
    expect(rows).toHaveLength(1);
  });

  it('fails closed for deny, expired allow, and unresolved or invalid approvals', async () => {
    const cases = [
      await createDecision('deny'),
      await createDecision('allow', { decidedAt: new Date(Date.now() - 20 * 60 * 1_000) }),
      await createDecision('approval_required', { resolution: 'none' }),
      await createDecision('approval_required', { resolution: 'rejected' }),
      await createDecision('approval_required', {
        approvedUntil: new Date(Date.now() - 1_000),
        decidedAt: new Date(Date.now() - 60_000),
      }),
    ];
    for (const decision of cases) {
      const result = await startAgentExecution(
        database,
        credential.rawToken,
        `phase7-ineligible-${randomUUID()}`,
        startBody(decision.decisionId),
        rateLimit,
        startConfig,
      );
      expect(result).toEqual({ status: 'ineligible' });
    }
    const stored = await database.pool.query<{ count: string }>(
      'select count(*)::text as count from executions where authorization_decision_id = any($1::uuid[])',
      [cases.map((value) => value.decisionId)],
    );
    expect(stored.rows[0]?.count).toBe('0');
  });

  it('binds an approval-backed execution to the exact approved resolution', async () => {
    const decision = await createDecision('approval_required');
    const started = await startAgentExecution(
      database,
      credential.rawToken,
      `phase7-approved-${randomUUID()}`,
      startBody(decision.decisionId),
      rateLimit,
      startConfig,
    );
    expect(started.status).toBe('started');
    const [stored] = await database.db
      .select({
        approvalOutcome: executions.approvalOutcome,
        approvalRequestId: executions.approvalRequestId,
        approvalResolutionId: executions.approvalResolutionId,
      })
      .from(executions)
      .where(eq(executions.authorizationDecisionId, decision.decisionId));
    expect(stored).toMatchObject({
      approvalOutcome: 'approved',
      approvalRequestId: decision.approvalRequestId,
    });
    expect(stored?.approvalResolutionId).toMatch(/^[0-9a-f-]{36}$/u);
  });

  it('provides tenant-scoped human reads without exposing foreign execution IDs', async () => {
    const context = {
      activeOrganization: { id: organizationId, name: 'Phase 7 organization', slug: 'phase7' },
      displayName: 'Phase 7 owner',
      normalizedEmail: `phase7-${userId}@example.test`,
      role: 'owner' as const,
      sessionId,
      userId,
    };
    const page = await listExecutions(database, context, organizationId, 1);
    expect(page.items.length).toBeGreaterThan(0);
    const localExecution = page.items[0];
    if (localExecution === undefined) throw new Error('Execution list is empty');
    expect(
      await getExecution(database, context, organizationId, localExecution.executionId),
    ).toMatchObject({
      executionId: localExecution.executionId,
    });
    const foreignDecision = await createDecision('allow', { organization: 'other' });
    const foreignStart = await startAgentExecution(
      database,
      otherCredential.rawToken,
      `phase7-human-foreign-${randomUUID()}`,
      startBody(foreignDecision.decisionId),
      rateLimit,
      startConfig,
    );
    if (foreignStart.status !== 'started') throw new Error('Foreign fixture did not start');
    await expect(
      getExecution(database, context, organizationId, foreignStart.response.executionId),
    ).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      getExecution(database, context, organizationId, randomUUID()),
    ).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('returns the same not-found behavior for foreign and nonexistent resources', async () => {
    const foreign = await createDecision('allow', { organization: 'other' });
    const foreignStart = await startAgentExecution(
      database,
      credential.rawToken,
      `phase7-foreign-${randomUUID()}`,
      startBody(foreign.decisionId),
      rateLimit,
      startConfig,
    );
    const missingStart = await startAgentExecution(
      database,
      credential.rawToken,
      `phase7-missing-${randomUUID()}`,
      startBody(randomUUID()),
      rateLimit,
      startConfig,
    );
    expect(foreignStart).toEqual({ status: 'not_found' });
    expect(missingStart).toEqual({ status: 'not_found' });

    const otherStarted = await startAgentExecution(
      database,
      otherCredential.rawToken,
      `phase7-other-start-${randomUUID()}`,
      startBody(foreign.decisionId),
      rateLimit,
      startConfig,
    );
    if (otherStarted.status !== 'started') throw new Error('Other execution did not start');
    expect(
      await getAgentExecutionStatus(
        database,
        credential.rawToken,
        otherStarted.response.executionId,
        rateLimit,
      ),
    ).toEqual({ status: 'not_found' });
    expect(
      await getAgentExecutionStatus(database, credential.rawToken, randomUUID(), rateLimit),
    ).toEqual({ status: 'not_found' });
  });

  it('rolls back start and result rows on injected failures and permits safe retry', async () => {
    const decision = await createDecision('allow');
    const startKey = `phase7-rollback-${randomUUID()}`;
    await expect(
      startAgentExecutionForTest(
        database,
        credential.rawToken,
        startKey,
        startBody(decision.decisionId),
        rateLimit,
        startConfig,
        { beforeCommit: () => Promise.reject(new Error('synthetic start rollback')) },
      ),
    ).rejects.toThrow('synthetic start rollback');
    expect(
      await database.db
        .select()
        .from(executions)
        .where(eq(executions.authorizationDecisionId, decision.decisionId)),
    ).toHaveLength(0);
    const retry = await startAgentExecution(
      database,
      credential.rawToken,
      startKey,
      startBody(decision.decisionId),
      rateLimit,
      startConfig,
    );
    if (retry.status !== 'started') throw new Error('Start retry failed');
    const resultKey = `phase7-result-rollback-${randomUUID()}`;
    const resultBody = Buffer.from(JSON.stringify({ outcome: 'failed', schemaVersion: 1 }));
    await expect(
      reportAgentExecutionResultForTest(
        database,
        credential.rawToken,
        retry.response.executionId,
        resultKey,
        resultBody,
        rateLimit,
        { beforeCommit: () => Promise.reject(new Error('synthetic result rollback')) },
      ),
    ).rejects.toThrow('synthetic result rollback');
    expect(
      await database.db
        .select()
        .from(executionResults)
        .where(eq(executionResults.executionId, retry.response.executionId)),
    ).toHaveLength(0);
    expect(
      await reportAgentExecutionResult(
        database,
        rotatedCredential.rawToken,
        retry.response.executionId,
        resultKey,
        resultBody,
        rateLimit,
      ),
    ).toMatchObject({ status: 'recorded' });
  });

  it('uses durable per-credential write and status buckets', async () => {
    await database.db
      .delete(agentExecutionWriteRateLimits)
      .where(eq(agentExecutionWriteRateLimits.credentialId, credential.credentialId));
    await database.db
      .delete(agentExecutionStatusRateLimits)
      .where(eq(agentExecutionStatusRateLimits.credentialId, credential.credentialId));
    const firstDecision = await createDecision('allow');
    const first = await startAgentExecution(
      database,
      credential.rawToken,
      `phase7-rate-first-${randomUUID()}`,
      startBody(firstDecision.decisionId),
      { maximumRequests: 1, windowSeconds: 60 },
      startConfig,
    );
    if (first.status !== 'started') throw new Error('Rate test start failed');
    const secondDecision = await createDecision('allow');
    expect(
      await startAgentExecution(
        database,
        credential.rawToken,
        `phase7-rate-second-${randomUUID()}`,
        startBody(secondDecision.decisionId),
        { maximumRequests: 1, windowSeconds: 60 },
        startConfig,
      ),
    ).toMatchObject({ status: 'rate_limited' });
    expect(
      await getAgentExecutionStatus(database, credential.rawToken, first.response.executionId, {
        maximumRequests: 1,
        windowSeconds: 60,
      }),
    ).toMatchObject({ status: 'found' });
    expect(
      await getAgentExecutionStatus(database, credential.rawToken, first.response.executionId, {
        maximumRequests: 1,
        windowSeconds: 60,
      }),
    ).toMatchObject({ status: 'rate_limited' });
  });

  it('waits on the real agent lock and fails closed when disable wins', async () => {
    await database.db
      .delete(agentExecutionWriteRateLimits)
      .where(eq(agentExecutionWriteRateLimits.credentialId, rotatedCredential.credentialId));
    const decision = await createDecision('allow');
    const blocker = await database.pool.connect();
    try {
      await blocker.query('begin');
      await blocker.query(
        'select id from agents where organization_id = $1 and id = $2 for update',
        [organizationId, agentId],
      );
      const pending = startAgentExecution(
        database,
        rotatedCredential.rawToken,
        `phase7-agent-lock-${randomUUID()}`,
        startBody(decision.decisionId),
        rateLimit,
        startConfig,
      );
      let waiting = false;
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const locks = await database.pool.query<{ waiting: boolean }>(
          `select exists (
             select 1 from pg_stat_activity
             where datname = current_database()
               and wait_event_type = 'Lock'
               and query like '%from "agents"%for share%'
           ) as waiting`,
        );
        waiting = locks.rows[0]?.waiting ?? false;
        if (waiting) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(waiting).toBe(true);
      await blocker.query(
        "update agents set status = 'disabled', disabled_at = clock_timestamp(), updated_at = clock_timestamp() where organization_id = $1 and id = $2",
        [organizationId, agentId],
      );
      await blocker.query('commit');
      expect(await pending).toEqual({ status: 'unauthenticated' });
      expect(
        await database.db
          .select()
          .from(executions)
          .where(eq(executions.authorizationDecisionId, decision.decisionId)),
      ).toHaveLength(0);
    } finally {
      await blocker.query('rollback').catch(() => undefined);
      blocker.release();
      await database.pool.query(
        "update agents set status = 'active', disabled_at = null, updated_at = clock_timestamp() where organization_id = $1 and id = $2",
        [organizationId, agentId],
      );
    }
  });

  it('revalidates organization, environment, and credential state after real lock waits', async () => {
    const cases = [
      {
        fragment: 'from "organizations"',
        lock: ['select id from organizations where id = $1 for update', [organizationId]] as const,
        mutate: [
          "update organizations set status = 'disabled', updated_at = clock_timestamp() where id = $1",
          [organizationId],
        ] as const,
        restore: [
          "update organizations set status = 'active', updated_at = clock_timestamp() where id = $1",
          [organizationId],
        ] as const,
      },
      {
        fragment: 'from "environments"',
        lock: [
          'select id from environments where organization_id = $1 and id = $2 for update',
          [organizationId, environmentId],
        ] as const,
        mutate: [
          "update environments set status = 'disabled', updated_at = clock_timestamp() where organization_id = $1 and id = $2",
          [organizationId, environmentId],
        ] as const,
        restore: [
          "update environments set status = 'active', updated_at = clock_timestamp() where organization_id = $1 and id = $2",
          [organizationId, environmentId],
        ] as const,
      },
      {
        fragment: 'from "agent_credentials"',
        lock: [
          'select id from agent_credentials where organization_id = $1 and id = $2 for update',
          [organizationId, rotatedCredential.credentialId],
        ] as const,
        mutate: [
          'update agent_credentials set revoked_at = clock_timestamp(), revoked_by_user_id = $3 where organization_id = $1 and id = $2',
          [organizationId, rotatedCredential.credentialId, userId],
        ] as const,
        restore: [
          'update agent_credentials set revoked_at = null, revoked_by_user_id = null where organization_id = $1 and id = $2',
          [organizationId, rotatedCredential.credentialId],
        ] as const,
      },
    ];

    for (const testCase of cases) {
      const decision = await createDecision('allow');
      const blocker = await database.pool.connect();
      try {
        await blocker.query('begin');
        await blocker.query(testCase.lock[0], [...testCase.lock[1]]);
        const pending = startAgentExecution(
          database,
          rotatedCredential.rawToken,
          `phase7-identity-lock-${randomUUID()}`,
          startBody(decision.decisionId),
          rateLimit,
          startConfig,
        );
        await waitForLock(testCase.fragment);
        await blocker.query(testCase.mutate[0], [...testCase.mutate[1]]);
        await blocker.query('commit');
        expect(await pending).toEqual({ status: 'unauthenticated' });
        expect(
          await database.db
            .select()
            .from(executions)
            .where(eq(executions.authorizationDecisionId, decision.decisionId)),
        ).toHaveLength(0);
      } finally {
        await blocker.query('rollback').catch(() => undefined);
        blocker.release();
        await database.pool.query(testCase.restore[0], [...testCase.restore[1]]);
      }
    }
  });

  it('rolls back execution start when a credential expires behind decision and approval locks', async () => {
    const cases = [
      {
        decision: await createDecision('allow'),
        fragment: 'from "authorization_decisions"',
      },
      {
        decision: await createDecision('approval_required'),
        fragment: 'from "approval_resolutions"',
      },
    ];

    for (const testCase of cases) {
      const blocker = await database.pool.connect();
      try {
        await database.db
          .delete(agentExecutionWriteRateLimits)
          .where(eq(agentExecutionWriteRateLimits.credentialId, rotatedCredential.credentialId));
        await blocker.query('begin');
        if (testCase.decision.approvalRequestId === null) {
          await blocker.query(
            'select id from authorization_decisions where organization_id = $1 and id = $2 for update',
            [organizationId, testCase.decision.decisionId],
          );
        } else {
          await blocker.query(
            'select id from approval_resolutions where organization_id = $1 and approval_request_id = $2 for update',
            [organizationId, testCase.decision.approvalRequestId],
          );
        }
        const expiresAt = await makeCredentialExpireSoon(rotatedCredential.credentialId);
        const pending = startAgentExecution(
          database,
          rotatedCredential.rawToken,
          `phase7-late-expiry-start-${randomUUID()}`,
          startBody(testCase.decision.decisionId),
          rateLimit,
          startConfig,
        );
        await waitForLock(testCase.fragment);
        await waitUntilDatabaseTimePasses(expiresAt);
        await blocker.query('commit');
        expect(await pending).toEqual({ status: 'unauthenticated' });
        expect(
          await database.db
            .select()
            .from(executions)
            .where(eq(executions.authorizationDecisionId, testCase.decision.decisionId)),
        ).toHaveLength(0);
        await expectCredentialSideEffectsRolledBack(rotatedCredential.credentialId, 'write');
      } finally {
        await blocker.query('rollback').catch(() => undefined);
        blocker.release();
        await restoreCredential(rotatedCredential.credentialId);
      }
    }
  });

  it('rolls back terminal reporting when a credential expires behind the execution lock', async () => {
    const decision = await createDecision('allow');
    const started = await startAgentExecution(
      database,
      credential.rawToken,
      `phase7-late-result-start-${randomUUID()}`,
      startBody(decision.decisionId),
      rateLimit,
      startConfig,
    );
    if (started.status !== 'started') throw new Error('Late result fixture did not start');
    const blocker = await database.pool.connect();
    try {
      await database.db
        .delete(agentExecutionWriteRateLimits)
        .where(eq(agentExecutionWriteRateLimits.credentialId, rotatedCredential.credentialId));
      await blocker.query('begin');
      await blocker.query(
        'select id from executions where organization_id = $1 and id = $2 for update',
        [organizationId, started.response.executionId],
      );
      const expiresAt = await makeCredentialExpireSoon(rotatedCredential.credentialId);
      const pending = reportAgentExecutionResult(
        database,
        rotatedCredential.rawToken,
        started.response.executionId,
        `phase7-late-result-${randomUUID()}`,
        Buffer.from(JSON.stringify({ outcome: 'succeeded', schemaVersion: 1 })),
        rateLimit,
      );
      await waitForLock('from "executions"');
      await waitUntilDatabaseTimePasses(expiresAt);
      await blocker.query('commit');
      expect(await pending).toEqual({ status: 'unauthenticated' });
      expect(
        await database.db
          .select()
          .from(executionResults)
          .where(eq(executionResults.executionId, started.response.executionId)),
      ).toHaveLength(0);
      await expectCredentialSideEffectsRolledBack(rotatedCredential.credentialId, 'write');
    } finally {
      await blocker.query('rollback').catch(() => undefined);
      blocker.release();
      await restoreCredential(rotatedCredential.credentialId);
    }
  });

  it('rolls back status polling when a credential expires behind the execution lock', async () => {
    const decision = await createDecision('allow');
    const started = await startAgentExecution(
      database,
      credential.rawToken,
      `phase7-late-status-start-${randomUUID()}`,
      startBody(decision.decisionId),
      rateLimit,
      startConfig,
    );
    if (started.status !== 'started') throw new Error('Late status fixture did not start');
    const blocker = await database.pool.connect();
    try {
      await database.db
        .delete(agentExecutionStatusRateLimits)
        .where(eq(agentExecutionStatusRateLimits.credentialId, rotatedCredential.credentialId));
      await blocker.query('begin');
      await blocker.query(
        'select id from executions where organization_id = $1 and id = $2 for update',
        [organizationId, started.response.executionId],
      );
      const expiresAt = await makeCredentialExpireSoon(rotatedCredential.credentialId);
      const pending = getAgentExecutionStatus(
        database,
        rotatedCredential.rawToken,
        started.response.executionId,
        rateLimit,
      );
      await waitForLock('from "executions"');
      await waitUntilDatabaseTimePasses(expiresAt);
      await blocker.query('commit');
      expect(await pending).toEqual({ status: 'unauthenticated' });
      await expectCredentialSideEffectsRolledBack(rotatedCredential.credentialId, 'status');
    } finally {
      await blocker.query('rollback').catch(() => undefined);
      blocker.release();
      await restoreCredential(rotatedCredential.credentialId);
    }
  });

  it('uses post-lock PostgreSQL time when allow validity expires behind the decision lock', async () => {
    await database.db
      .delete(agentExecutionWriteRateLimits)
      .where(eq(agentExecutionWriteRateLimits.credentialId, rotatedCredential.credentialId));
    const clock = await database.pool.query<{ now: Date }>('select clock_timestamp() as now');
    const decidedAt = new Date((clock.rows[0]?.now.getTime() ?? 0) - 59_000);
    const deadline = new Date(decidedAt.getTime() + 60_000);
    const decision = await createDecision('allow', {
      allowStartValidUntil: deadline,
      decidedAt,
    });
    const blocker = await database.pool.connect();
    try {
      await blocker.query('begin');
      await blocker.query(
        'select id from authorization_decisions where organization_id = $1 and id = $2 for update',
        [organizationId, decision.decisionId],
      );
      const pending = startAgentExecution(
        database,
        rotatedCredential.rawToken,
        `phase7-allow-expiry-${randomUUID()}`,
        startBody(decision.decisionId),
        rateLimit,
        { allowStartTtlSeconds: 60 },
      );
      await waitForLock('from "authorization_decisions"');
      await waitUntilDatabaseTimePasses(deadline);
      await blocker.query('commit');
      expect(await pending).toEqual({ status: 'ineligible' });
      expect(
        await database.db
          .select()
          .from(executions)
          .where(eq(executions.authorizationDecisionId, decision.decisionId)),
      ).toHaveLength(0);
      const rate = await database.db
        .select()
        .from(agentExecutionWriteRateLimits)
        .where(eq(agentExecutionWriteRateLimits.credentialId, rotatedCredential.credentialId));
      expect(rate).toHaveLength(0);
    } finally {
      await blocker.query('rollback').catch(() => undefined);
      blocker.release();
    }
  });

  it('uses the stored allow deadline even when runtime configuration changes', async () => {
    const clock = await database.pool.query<{ now: Date }>('select clock_timestamp() as now');
    const current = clock.rows[0]?.now;
    if (current === undefined) throw new Error('Stored deadline fixture clock is unavailable');
    const expired = await createDecision('allow', {
      allowStartValidUntil: new Date(current.getTime() - 1),
      decidedAt: new Date(current.getTime() - 30_000),
    });
    await expect(
      startAgentExecution(
        database,
        credential.rawToken,
        `phase7-stored-expired-${randomUUID()}`,
        startBody(expired.decisionId),
        rateLimit,
        { allowStartTtlSeconds: 86_400 },
      ),
    ).resolves.toEqual({ status: 'ineligible' });

    const available = await createDecision('allow', {
      allowStartValidUntil: new Date(current.getTime() + 60_000),
      decidedAt: new Date(current.getTime() - 30_000),
    });
    await expect(
      startAgentExecution(
        database,
        credential.rawToken,
        `phase7-stored-available-${randomUUID()}`,
        startBody(available.decisionId),
        rateLimit,
        { allowStartTtlSeconds: 60 },
      ),
    ).resolves.toMatchObject({ status: 'started' });

    const legacy = await createDecision('allow', {
      allowStartValidUntil: null,
      decidedAt: current,
    });
    await expect(
      startAgentExecution(
        database,
        credential.rawToken,
        `phase7-stored-legacy-${randomUUID()}`,
        startBody(legacy.decisionId),
        rateLimit,
        { allowStartTtlSeconds: 86_400 },
      ),
    ).resolves.toEqual({ status: 'ineligible' });
  });

  it('serializes start-first and approval-first resolution races coherently', async () => {
    const startFirst = await createDecision('approval_required', { resolution: 'none' });
    if (startFirst.approvalRequestId === null)
      throw new Error('Pending approval fixture is missing');
    const reachedApproval = deferred();
    const releaseStart = deferred();
    const rejectedStart = startAgentExecutionForTest(
      database,
      credential.rawToken,
      `phase7-start-before-approval-${randomUUID()}`,
      startBody(startFirst.decisionId),
      rateLimit,
      startConfig,
      {
        afterApprovalLock: async () => {
          reachedApproval.release();
          await releaseStart.promise;
        },
      },
    );
    await reachedApproval.promise;
    const laterApprover = await database.pool.connect();
    const laterResolutionId = randomUUID();
    try {
      await laterApprover.query('begin');
      const waitingApprovalLock = laterApprover.query(
        'select id from approval_requests where organization_id = $1 and id = $2 for update',
        [organizationId, startFirst.approvalRequestId],
      );
      await waitForLock('from approval_requests');
      releaseStart.release();
      expect(await rejectedStart).toEqual({ status: 'ineligible' });
      await waitingApprovalLock;
      await laterApprover.query(
        `insert into approval_resolutions
           (approval_request_id, approved_valid_until, id, organization_id, outcome, resolved_at,
            resolving_role_snapshot, resolved_by_user_id, reviewer_note, schema_version)
         values ($1, clock_timestamp() + interval '1 hour', $2, $3, 'approved', clock_timestamp(),
                 'owner', $4, null, 1)`,
        [startFirst.approvalRequestId, laterResolutionId, organizationId, userId],
      );
      await laterApprover.query('commit');
      expect(
        await database.db
          .select()
          .from(executions)
          .where(eq(executions.authorizationDecisionId, startFirst.decisionId)),
      ).toHaveLength(0);
    } finally {
      releaseStart.release();
      await laterApprover.query('rollback').catch(() => undefined);
      laterApprover.release();
    }

    const approvalFirst = await createDecision('approval_required', { resolution: 'none' });
    if (approvalFirst.approvalRequestId === null)
      throw new Error('Approval-first fixture is missing');
    const firstApprover = await database.pool.connect();
    const firstResolutionId = randomUUID();
    try {
      await firstApprover.query('begin');
      await firstApprover.query(
        'select id from approval_requests where organization_id = $1 and id = $2 for update',
        [organizationId, approvalFirst.approvalRequestId],
      );
      await firstApprover.query(
        `insert into approval_resolutions
           (approval_request_id, approved_valid_until, id, organization_id, outcome, resolved_at,
            resolving_role_snapshot, resolved_by_user_id, reviewer_note, schema_version)
         values ($1, clock_timestamp() + interval '1 hour', $2, $3, 'approved', clock_timestamp(),
                 'owner', $4, null, 1)`,
        [approvalFirst.approvalRequestId, firstResolutionId, organizationId, userId],
      );
      const approvedStart = startAgentExecution(
        database,
        rotatedCredential.rawToken,
        `phase7-approval-before-start-${randomUUID()}`,
        startBody(approvalFirst.decisionId),
        rateLimit,
        startConfig,
      );
      await waitForLock('from "approval_requests"');
      await firstApprover.query('commit');
      const started = await approvedStart;
      expect(started.status).toBe('started');
      const [stored] = await database.db
        .select({
          approvalRequestId: executions.approvalRequestId,
          approvalResolutionId: executions.approvalResolutionId,
        })
        .from(executions)
        .where(eq(executions.authorizationDecisionId, approvalFirst.decisionId));
      expect(stored).toEqual({
        approvalRequestId: approvalFirst.approvalRequestId,
        approvalResolutionId: firstResolutionId,
      });
    } finally {
      await firstApprover.query('rollback').catch(() => undefined);
      firstApprover.release();
    }
  });

  it('checks approval validity using fresh PostgreSQL time after the approval lock', async () => {
    const approvedUntil = new Date(Date.now() + 1_000);
    const decision = await createDecision('approval_required', { approvedUntil });
    if (decision.approvalRequestId === null) throw new Error('Approval fixture is missing');
    const blocker = await database.pool.connect();
    try {
      await blocker.query('begin');
      await blocker.query(
        'select id from approval_resolutions where organization_id = $1 and approval_request_id = $2 for update',
        [organizationId, decision.approvalRequestId],
      );
      const pending = startAgentExecution(
        database,
        credential.rawToken,
        `phase7-approval-expiry-${randomUUID()}`,
        startBody(decision.decisionId),
        rateLimit,
        startConfig,
      );
      await waitForLock('from "approval_resolutions"');
      const clock = await blocker.query<{ now: Date }>('select clock_timestamp() as now');
      const waitMilliseconds = Math.max(
        0,
        approvedUntil.getTime() - (clock.rows[0]?.now.getTime() ?? 0) + 100,
      );
      await new Promise((resolve) => setTimeout(resolve, waitMilliseconds));
      await blocker.query('commit');
      expect(await pending).toEqual({ status: 'ineligible' });
      expect(
        await database.db
          .select()
          .from(executions)
          .where(eq(executions.authorizationDecisionId, decision.decisionId)),
      ).toHaveLength(0);
    } finally {
      await blocker.query('rollback').catch(() => undefined);
      blocker.release();
    }
  });

  it('serializes identical, conflicting, and different-key concurrent starts', async () => {
    async function race(
      firstKey: string,
      secondKey: string,
      firstReference: string,
      secondReference: string,
    ) {
      const decision = await createDecision('allow');
      const reached = deferred();
      const release = deferred();
      const first = startAgentExecutionForTest(
        database,
        credential.rawToken,
        firstKey,
        startBody(decision.decisionId, firstReference),
        rateLimit,
        startConfig,
        {
          afterDecisionLock: async () => {
            reached.release();
            await release.promise;
          },
        },
      );
      await reached.promise;
      const second = startAgentExecution(
        database,
        rotatedCredential.rawToken,
        secondKey,
        startBody(decision.decisionId, secondReference),
        rateLimit,
        startConfig,
      );
      try {
        await waitForLock('from "authorization_decisions"');
      } finally {
        release.release();
      }
      return Promise.all([first, second]);
    }

    const identicalKey = `phase7-concurrent-start-${randomUUID()}`;
    const identical = await race(identicalKey, identicalKey, 'identical', 'identical');
    expect(identical.map((result) => result.status)).toEqual(['started', 'started']);
    expect(
      identical.flatMap((result) =>
        result.status === 'started' ? [result.response.idempotentReplay] : [],
      ),
    ).toEqual([false, true]);

    const conflictingKey = `phase7-concurrent-conflict-${randomUUID()}`;
    const conflicting = await race(conflictingKey, conflictingKey, 'first', 'second');
    expect(conflicting.map((result) => result.status)).toEqual(['started', 'conflict']);

    const differentKeys = await race(
      `phase7-concurrent-first-${randomUUID()}`,
      `phase7-concurrent-second-${randomUUID()}`,
      'same-decision',
      'same-decision',
    );
    expect(differentKeys.map((result) => result.status)).toEqual(['started', 'conflict']);
  });

  it('serializes identical, conflicting, and different-key concurrent terminal results', async () => {
    async function race(
      firstKey: string,
      secondKey: string,
      firstOutcome: 'failed' | 'succeeded',
      secondOutcome: 'failed' | 'succeeded',
    ) {
      const decision = await createDecision('allow');
      const started = await startAgentExecution(
        database,
        credential.rawToken,
        `phase7-result-start-${randomUUID()}`,
        startBody(decision.decisionId),
        rateLimit,
        startConfig,
      );
      if (started.status !== 'started') throw new Error('Result race fixture did not start');
      const reached = deferred();
      const release = deferred();
      const first = reportAgentExecutionResultForTest(
        database,
        credential.rawToken,
        started.response.executionId,
        firstKey,
        Buffer.from(JSON.stringify({ outcome: firstOutcome, schemaVersion: 1 })),
        rateLimit,
        {
          afterExecutionLock: async () => {
            reached.release();
            await release.promise;
          },
        },
      );
      await reached.promise;
      const second = reportAgentExecutionResult(
        database,
        rotatedCredential.rawToken,
        started.response.executionId,
        secondKey,
        Buffer.from(JSON.stringify({ outcome: secondOutcome, schemaVersion: 1 })),
        rateLimit,
      );
      try {
        await waitForLock('from "executions"');
      } finally {
        release.release();
      }
      return Promise.all([first, second]);
    }

    const identicalKey = `phase7-concurrent-result-${randomUUID()}`;
    const identical = await race(identicalKey, identicalKey, 'succeeded', 'succeeded');
    expect(identical.map((result) => result.status)).toEqual(['recorded', 'recorded']);
    expect(
      identical.flatMap((result) =>
        result.status === 'recorded' ? [result.response.idempotentReplay] : [],
      ),
    ).toEqual([false, true]);

    const conflictingKey = `phase7-result-conflict-${randomUUID()}`;
    const conflicting = await race(conflictingKey, conflictingKey, 'succeeded', 'failed');
    expect(conflicting.map((result) => result.status)).toEqual(['recorded', 'conflict']);

    const differentKeys = await race(
      `phase7-result-first-${randomUUID()}`,
      `phase7-result-second-${randomUUID()}`,
      'failed',
      'failed',
    );
    expect(differentKeys.map((result) => result.status)).toEqual(['recorded', 'conflict']);
  });

  it('uses fresh database time after a blocked rate bucket and serializes capacity', async () => {
    await database.db
      .delete(agentExecutionWriteRateLimits)
      .where(eq(agentExecutionWriteRateLimits.credentialId, credential.credentialId));
    const now = new Date();
    await database.db.insert(agentExecutionWriteRateLimits).values({
      agentId,
      credentialId: credential.credentialId,
      organizationId,
      requestCount: 1,
      updatedAt: now,
      windowStartedAt: now,
    });
    const boundaryDecision = await createDecision('allow');
    const bucketBlocker = await database.pool.connect();
    try {
      await bucketBlocker.query('begin');
      await bucketBlocker.query(
        'select credential_id from agent_execution_write_rate_limits where organization_id = $1 and credential_id = $2 for update',
        [organizationId, credential.credentialId],
      );
      const pending = startAgentExecution(
        database,
        credential.rawToken,
        `phase7-rate-boundary-${randomUUID()}`,
        startBody(boundaryDecision.decisionId),
        { maximumRequests: 1, windowSeconds: 1 },
        startConfig,
      );
      await waitForLock('from "agent_execution_write_rate_limits"');
      await new Promise((resolve) => setTimeout(resolve, 1_100));
      await bucketBlocker.query('commit');
      expect(await pending).toMatchObject({ status: 'started' });
    } finally {
      await bucketBlocker.query('rollback').catch(() => undefined);
      bucketBlocker.release();
    }

    await database.db
      .delete(agentExecutionWriteRateLimits)
      .where(eq(agentExecutionWriteRateLimits.credentialId, credential.credentialId));
    const firstDecision = await createDecision('allow');
    const secondDecision = await createDecision('allow');
    const credentialBlocker = await database.pool.connect();
    try {
      await credentialBlocker.query('begin');
      await credentialBlocker.query(
        'select id from agent_credentials where organization_id = $1 and id = $2 for update',
        [organizationId, credential.credentialId],
      );
      const pending = [firstDecision, secondDecision].map((decision) =>
        startAgentExecution(
          database,
          credential.rawToken,
          `phase7-rate-concurrent-${randomUUID()}`,
          startBody(decision.decisionId),
          { maximumRequests: 1, windowSeconds: 60 },
          startConfig,
        ),
      );
      await waitForLock('from "agent_credentials"', 2);
      await credentialBlocker.query('commit');
      const outcomes = (await Promise.all(pending)).map((result) => result.status).sort();
      expect(outcomes).toEqual(['rate_limited', 'started']);
      const [bucket] = await database.db
        .select({ requestCount: agentExecutionWriteRateLimits.requestCount })
        .from(agentExecutionWriteRateLimits)
        .where(eq(agentExecutionWriteRateLimits.credentialId, credential.credentialId));
      expect(bucket?.requestCount).toBe(1);
    } finally {
      await credentialBlocker.query('rollback').catch(() => undefined);
      credentialBlocker.release();
    }
  });

  it('blocks terminal reporting when current agent state is disabled before its lock', async () => {
    const decision = await createDecision('allow');
    const started = await startAgentExecution(
      database,
      credential.rawToken,
      `phase7-result-disable-start-${randomUUID()}`,
      startBody(decision.decisionId),
      rateLimit,
      startConfig,
    );
    if (started.status !== 'started') throw new Error('Result disable fixture did not start');
    const blocker = await database.pool.connect();
    try {
      await blocker.query('begin');
      await blocker.query(
        'select id from agents where organization_id = $1 and id = $2 for update',
        [organizationId, agentId],
      );
      const pending = reportAgentExecutionResult(
        database,
        credential.rawToken,
        started.response.executionId,
        `phase7-result-disable-${randomUUID()}`,
        Buffer.from(JSON.stringify({ outcome: 'failed', schemaVersion: 1 })),
        rateLimit,
      );
      await waitForLock('from "agents"');
      await blocker.query(
        "update agents set status = 'disabled', disabled_at = clock_timestamp(), updated_at = clock_timestamp() where organization_id = $1 and id = $2",
        [organizationId, agentId],
      );
      await blocker.query('commit');
      expect(await pending).toEqual({ status: 'unauthenticated' });
      expect(
        await database.db
          .select()
          .from(executionResults)
          .where(eq(executionResults.executionId, started.response.executionId)),
      ).toHaveLength(0);
    } finally {
      await blocker.query('rollback').catch(() => undefined);
      blocker.release();
      await database.pool.query(
        "update agents set status = 'active', disabled_at = null, updated_at = clock_timestamp() where organization_id = $1 and id = $2",
        [organizationId, agentId],
      );
    }
  });
});
