import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import { and, count, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { issueSessionToken } from '@bastion/auth';
import { parseDatabaseConfig } from '@bastion/config';
import { hashPolicyDocument, type PolicyDocument } from '@bastion/policy-engine';
import type { DomainError } from '@bastion/shared';

import {
  agentAuthorizationRateLimits,
  agentApprovalStatusRateLimits,
  agentCredentials,
  agents,
  approvalRequests,
  approvalResolutions,
  activatePolicyVersion,
  assertLocalDatabaseUrl,
  archivePolicy,
  auditEvents,
  authorizationDecisions,
  authorizationRequests,
  authorizeAgentAction,
  createAgent,
  createDatabase,
  createDevelopmentSession,
  createOrganization,
  createPolicy,
  createPolicyDraft,
  disableAgent,
  environments,
  getAuthorizationDecision,
  getPolicyDraft,
  issueAgentCredential,
  IncompletePolicySnapshotError,
  listAuthorizationDecisions,
  organizationMemberships,
  organizations,
  policies,
  policyVersions,
  publishPolicyVersion,
  resolveSession,
  revokeAgentCredential,
  updatePolicyDraft,
  updateOrganizationEnvironmentStatus,
  userSessions,
  users,
  type DatabaseRuntime,
  type AuthorizationOperationResult,
  type SessionContext,
} from '../src/index.js';
import { authorizeAgentActionForTest } from '../src/authorization.js';

const POLICY_DOCUMENT = JSON.stringify({
  rules: [
    {
      conditions: [{ operator: 'gte', path: 'attributes.amount', value: 10000 }],
      effect: 'deny',
      key: 'large-payment-deny',
      match: { actions: ['create'], tools: ['invoice_payment'] },
      reasonCode: 'LARGE_PAYMENT_DENIED',
    },
    {
      conditions: [{ operator: 'gte', path: 'attributes.amount', value: 1000 }],
      effect: 'approval_required',
      key: 'payment-review',
      match: { actions: ['create'], tools: ['invoice_payment'] },
      reasonCode: 'PAYMENT_REVIEW_REQUIRED',
    },
    {
      conditions: [{ operator: 'lt', path: 'attributes.amount', value: 1000 }],
      effect: 'allow',
      key: 'small-payment-allow',
      match: { actions: ['create'], tools: ['invoice_payment'] },
      reasonCode: 'SMALL_PAYMENT_ALLOWED',
    },
  ],
  schemaVersion: 1,
});

const DENY_POLICY_DOCUMENT = JSON.stringify({
  rules: [
    {
      conditions: [],
      effect: 'deny',
      key: 'deny-all-payments',
      match: { actions: ['create'], tools: ['invoice_payment'] },
      reasonCode: 'PAYMENTS_DENIED',
    },
  ],
  schemaVersion: 1,
});

const rateLimit = { maximumRequests: 100, windowSeconds: 60 } as const;

describe.sequential('Phase 5 authorization gateway persistence', () => {
  let database: DatabaseRuntime;
  const organizationIds: string[] = [];
  const sessionIds: string[] = [];
  const userIds: string[] = [];

  function requestBody(amount: number, action = 'create'): Buffer {
    return Buffer.from(
      JSON.stringify({
        action,
        attributes: { amount, privateInvoiceDescription: 'not-persisted-sentinel' },
        resourceType: 'invoice',
        schemaVersion: 1,
        tool: 'invoice_payment',
      }),
    );
  }

  async function createTenant(label: string): Promise<{
    agentId: string;
    context: SessionContext;
    environmentId: string;
    organizationId: string;
    rawCredential: string;
  }> {
    const userId = randomUUID();
    userIds.push(userId);
    const now = new Date();
    const identity = {
      displayName: `Phase 5 ${label}`,
      normalizedEmail: `${userId}@example.test`,
      provider: 'development',
      subject: userId,
      userId,
      userStatus: 'active' as const,
    };
    await database.db.insert(users).values({
      createdAt: now,
      displayName: identity.displayName,
      id: userId,
      identityProvider: identity.provider,
      identitySubject: identity.subject,
      normalizedEmail: identity.normalizedEmail,
      status: 'active',
      updatedAt: now,
    });
    const session = issueSessionToken();
    sessionIds.push(session.sessionId);
    await createDevelopmentSession(database, identity, session, `phase5-session-${randomUUID()}`);
    const initial = await resolveSession(database, session.rawToken);
    if (initial === null) throw new Error('Synthetic session failed');
    const created = await createOrganization(
      database,
      initial,
      { name: `Phase 5 ${label}`, slug: `phase5-${label.slice(0, 12)}-${randomUUID()}` },
      `phase5-organization-${randomUUID()}`,
    );
    organizationIds.push(created.organizationId);
    const context = await resolveSession(database, session.rawToken);
    if (context?.activeOrganization === undefined) throw new Error('Synthetic tenant failed');
    const agentId = await createAgent(
      database,
      context,
      created.organizationId,
      {
        description: 'Phase 5 runtime agent',
        displayName: `Phase 5 agent ${label}`,
        environmentId: created.environmentId,
        key: `phase5-agent-${label}`,
      },
      `phase5-agent-${randomUUID()}`,
    );
    const credential = await issueAgentCredential(
      database,
      context,
      created.organizationId,
      { agentId, expiresAt: null, label: 'Phase 5 runtime credential' },
      `phase5-credential-${randomUUID()}`,
    );
    return {
      agentId,
      context,
      environmentId: created.environmentId,
      organizationId: created.organizationId,
      rawCredential: credential.rawToken,
    };
  }

  async function publishPolicy(tenant: Awaited<ReturnType<typeof createTenant>>) {
    const policyId = await createPolicy(
      database,
      tenant.context,
      tenant.organizationId,
      {
        description: null,
        displayName: 'Invoice controls',
        environmentId: tenant.environmentId,
        key: `invoice-controls-${randomUUID()}`,
      },
      `phase5-policy-${randomUUID()}`,
    );
    const draft = await getPolicyDraft(database, tenant.context, tenant.organizationId, policyId);
    if (draft === null) throw new Error('Draft unavailable');
    const revision = await updatePolicyDraft(
      database,
      tenant.context,
      tenant.organizationId,
      {
        document: POLICY_DOCUMENT,
        expectedRevision: draft.draftRevision,
        policyId,
        versionId: draft.id,
      },
      `phase5-policy-update-${randomUUID()}`,
    );
    await publishPolicyVersion(
      database,
      tenant.context,
      tenant.organizationId,
      policyId,
      draft.id,
      revision,
      `phase5-policy-publish-${randomUUID()}`,
    );
    return { policyId, versionId: draft.id };
  }

  async function raceBehindOrganizationLock(
    organizationId: string,
    operations: readonly (() => Promise<unknown>)[],
  ): Promise<PromiseSettledResult<unknown>[]> {
    const blocker = await database.pool.connect();
    let committed = false;
    try {
      await blocker.query('begin');
      await blocker.query('select id from organizations where id = $1 for update', [
        organizationId,
      ]);
      const pending = operations.map((operation) => operation());
      let blocked = false;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const waiting = await database.pool.query<{ waiting: number }>(
          `select count(*)::int as waiting
             from pg_stat_activity
            where datname = current_database()
              and wait_event_type = 'Lock'
              and (query like '%from "organizations"%for share%'
                   or query like '%from "organizations"%for update%')`,
        );
        if ((waiting.rows[0]?.waiting ?? 0) >= operations.length) {
          blocked = true;
          break;
        }
        await delay(10);
      }
      expect(blocked).toBe(true);
      await blocker.query('commit');
      committed = true;
      return await Promise.allSettled(pending);
    } finally {
      if (!committed) await blocker.query('rollback').catch(() => undefined);
      blocker.release();
    }
  }

  function fulfilledValues<T>(results: readonly PromiseSettledResult<unknown>[]): T[] {
    expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
    return results.map((result) => {
      if (result.status === 'rejected') throw result.reason;
      return result.value as T;
    });
  }

  beforeAll(() => {
    const config = parseDatabaseConfig(process.env);
    assertLocalDatabaseUrl(config.databaseUrl, 'Phase 5 integration tests');
    database = createDatabase(config);
  });

  afterAll(async () => {
    if (organizationIds.length > 0) {
      await database.db
        .delete(approvalResolutions)
        .where(inArray(approvalResolutions.organizationId, organizationIds));
      await database.db
        .delete(approvalRequests)
        .where(inArray(approvalRequests.organizationId, organizationIds));
      await database.db
        .delete(authorizationDecisions)
        .where(inArray(authorizationDecisions.organizationId, organizationIds));
      await database.db
        .delete(authorizationRequests)
        .where(inArray(authorizationRequests.organizationId, organizationIds));
      await database.db
        .delete(agentAuthorizationRateLimits)
        .where(inArray(agentAuthorizationRateLimits.organizationId, organizationIds));
      await database.db
        .delete(agentApprovalStatusRateLimits)
        .where(inArray(agentApprovalStatusRateLimits.organizationId, organizationIds));
      await database.db
        .delete(auditEvents)
        .where(inArray(auditEvents.organizationId, organizationIds));
      await database.db
        .update(policies)
        .set({ activeVersionId: null })
        .where(inArray(policies.organizationId, organizationIds));
      await database.db
        .delete(policyVersions)
        .where(inArray(policyVersions.organizationId, organizationIds));
      await database.db.delete(policies).where(inArray(policies.organizationId, organizationIds));
      await database.db
        .delete(agentCredentials)
        .where(inArray(agentCredentials.organizationId, organizationIds));
      await database.db.delete(agents).where(inArray(agents.organizationId, organizationIds));
    }
    if (sessionIds.length > 0) {
      await database.db.delete(userSessions).where(inArray(userSessions.id, sessionIds));
    }
    if (userIds.length > 0) {
      await database.db.delete(auditEvents).where(inArray(auditEvents.actorUserId, userIds));
    }
    if (organizationIds.length > 0) {
      await database.db
        .delete(environments)
        .where(inArray(environments.organizationId, organizationIds));
      await database.db
        .delete(organizationMemberships)
        .where(inArray(organizationMemberships.organizationId, organizationIds));
      await database.db.delete(organizations).where(inArray(organizations.id, organizationIds));
    }
    if (userIds.length > 0) await database.db.delete(users).where(inArray(users.id, userIds));
    await database.close();
  });

  it('persists all effects, defaults closed, and never persists request attributes', async () => {
    const tenant = await createTenant('effects');
    await publishPolicy(tenant);
    const results = await Promise.all([
      authorizeAgentAction(
        database,
        tenant.rawCredential,
        'phase5-effect-allow',
        requestBody(500),
        rateLimit,
      ),
      authorizeAgentAction(
        database,
        tenant.rawCredential,
        'phase5-effect-review',
        requestBody(1000),
        rateLimit,
      ),
      authorizeAgentAction(
        database,
        tenant.rawCredential,
        'phase5-effect-deny',
        requestBody(10000),
        rateLimit,
      ),
      authorizeAgentAction(
        database,
        tenant.rawCredential,
        'phase5-effect-default',
        requestBody(1, 'unknown'),
        rateLimit,
      ),
    ]);
    expect(
      results.map((result) =>
        result.status === 'decided' ? result.response.effect : result.status,
      ),
    ).toEqual(['allow', 'approval_required', 'deny', 'deny']);
    expect(results[3]).toMatchObject({
      response: { defaulted: true, reasonCode: 'NO_MATCHING_RULE' },
      status: 'decided',
    });
    const stored = await database.db
      .select({ attributesHash: authorizationRequests.attributesHash })
      .from(authorizationRequests)
      .where(eq(authorizationRequests.organizationId, tenant.organizationId));
    expect(stored).toHaveLength(4);
    expect(stored.every((row) => row.attributesHash.byteLength === 32)).toBe(true);
    const columns = await database.pool.query<{ column_name: string }>(
      `select column_name from information_schema.columns where table_schema = 'public' and table_name in ('authorization_requests', 'authorization_decisions')`,
    );
    expect(columns.rows.map((row) => row.column_name)).not.toContain('attributes');
  });

  it('replays an identical request exactly and conflicts on changed content', async () => {
    const tenant = await createTenant('idempotency');
    const { policyId } = await publishPolicy(tenant);
    const key = 'phase5-idempotency-key';
    const first = await authorizeAgentAction(
      database,
      tenant.rawCredential,
      key,
      requestBody(500),
      rateLimit,
    );
    await archivePolicy(
      database,
      tenant.context,
      tenant.organizationId,
      policyId,
      `phase5-archive-${randomUUID()}`,
    );
    const replacement = await issueAgentCredential(
      database,
      tenant.context,
      tenant.organizationId,
      { agentId: tenant.agentId, expiresAt: null, label: 'Replacement credential' },
      `phase5-rotate-${randomUUID()}`,
    );
    const replay = await authorizeAgentAction(
      database,
      replacement.rawToken,
      key,
      requestBody(500),
      rateLimit,
    );
    const conflict = await authorizeAgentAction(
      database,
      tenant.rawCredential,
      key,
      requestBody(501),
      rateLimit,
    );
    expect(first).toMatchObject({ response: { idempotentReplay: false }, status: 'decided' });
    expect(replay).toMatchObject({ response: { idempotentReplay: true }, status: 'decided' });
    if (first.status !== 'decided' || replay.status !== 'decided') return;
    expect(replay.response).toEqual({ ...first.response, idempotentReplay: true });
    expect(conflict).toEqual({ status: 'conflict' });
    const [requests] = await database.db
      .select({ value: count() })
      .from(authorizationRequests)
      .where(eq(authorizationRequests.organizationId, tenant.organizationId));
    expect(requests?.value).toBe(1);
  });

  it('serializes concurrent identical requests to one request and decision', async () => {
    const tenant = await createTenant('concurrent');
    await publishPolicy(tenant);
    const calls = fulfilledValues<AuthorizationOperationResult>(
      await raceBehindOrganizationLock(tenant.organizationId, [
        () =>
          authorizeAgentAction(
            database,
            tenant.rawCredential,
            'phase5-concurrent-key',
            requestBody(500),
            rateLimit,
          ),
        () =>
          authorizeAgentAction(
            database,
            tenant.rawCredential,
            'phase5-concurrent-key',
            requestBody(500),
            rateLimit,
          ),
      ]),
    );
    expect(calls.every((call) => call.status === 'decided')).toBe(true);
    expect(
      calls
        .map((call) => (call.status === 'decided' ? call.response.idempotentReplay : null))
        .sort(),
    ).toEqual([false, true]);
    const rows = await database.pool.query<{ decisions: number; requests: number }>(
      `select
         (select count(*)::int from authorization_requests where organization_id = $1) as requests,
         (select count(*)::int from authorization_decisions where organization_id = $1) as decisions`,
      [tenant.organizationId],
    );
    expect(rows.rows[0]).toEqual({ decisions: 1, requests: 1 });
  });

  it('allows only one body to claim a concurrently reused idempotency key', async () => {
    const tenant = await createTenant('concurrent-conflict');
    const calls = fulfilledValues<AuthorizationOperationResult>(
      await raceBehindOrganizationLock(tenant.organizationId, [
        () =>
          authorizeAgentAction(
            database,
            tenant.rawCredential,
            'phase5-conflicting-key',
            requestBody(500),
            rateLimit,
          ),
        () =>
          authorizeAgentAction(
            database,
            tenant.rawCredential,
            'phase5-conflicting-key',
            requestBody(501),
            rateLimit,
          ),
      ]),
    );
    expect(calls.map((call) => call.status).sort()).toEqual(['conflict', 'decided']);
    const [requests] = await database.db
      .select({ value: count() })
      .from(authorizationRequests)
      .where(eq(authorizationRequests.organizationId, tenant.organizationId));
    expect(requests?.value).toBe(1);
  });

  it('observes coherent published versions while publication and activation serialize', async () => {
    const tenant = await createTenant('policy-races');
    const initial = await publishPolicy(tenant);
    await createPolicyDraft(
      database,
      tenant.context,
      tenant.organizationId,
      initial.policyId,
      `phase5-new-draft-${randomUUID()}`,
    );
    const draft = await getPolicyDraft(
      database,
      tenant.context,
      tenant.organizationId,
      initial.policyId,
    );
    if (draft === null) throw new Error('New draft unavailable');
    const revision = await updatePolicyDraft(
      database,
      tenant.context,
      tenant.organizationId,
      {
        document: DENY_POLICY_DOCUMENT,
        expectedRevision: draft.draftRevision,
        policyId: initial.policyId,
        versionId: draft.id,
      },
      `phase5-new-draft-update-${randomUUID()}`,
    );
    const publishRace = fulfilledValues<unknown>(
      await raceBehindOrganizationLock(tenant.organizationId, [
        () =>
          authorizeAgentAction(
            database,
            tenant.rawCredential,
            'phase5-publish-race-key',
            requestBody(500),
            rateLimit,
          ),
        () =>
          publishPolicyVersion(
            database,
            tenant.context,
            tenant.organizationId,
            initial.policyId,
            draft.id,
            revision,
            `phase5-race-publish-${randomUUID()}`,
          ),
      ]),
    );
    const publishRaceDecision = publishRace[0] as AuthorizationOperationResult;
    expect(publishRaceDecision.status).toBe('decided');
    if (publishRaceDecision.status !== 'decided') return;
    expect(['allow', 'deny']).toContain(publishRaceDecision.response.effect);
    expect(publishRaceDecision.response.systemFailure).toBe(false);
    const [publishedEvidence] = await database.db
      .select({ policySnapshot: authorizationDecisions.policySnapshot })
      .from(authorizationDecisions)
      .where(eq(authorizationDecisions.id, publishRaceDecision.response.decisionId));
    expect(publishedEvidence?.policySnapshot).toHaveLength(1);
    expect([initial.versionId, draft.id]).toContain(
      publishedEvidence?.policySnapshot[0]?.policyVersionId,
    );

    const activationRace = fulfilledValues<unknown>(
      await raceBehindOrganizationLock(tenant.organizationId, [
        () =>
          authorizeAgentAction(
            database,
            tenant.rawCredential,
            'phase5-activation-race-key',
            requestBody(500),
            rateLimit,
          ),
        () =>
          activatePolicyVersion(
            database,
            tenant.context,
            tenant.organizationId,
            initial.policyId,
            initial.versionId,
            `phase5-race-activate-${randomUUID()}`,
          ),
      ]),
    );
    const activationRaceDecision = activationRace[0] as AuthorizationOperationResult;
    expect(activationRaceDecision.status).toBe('decided');
    if (activationRaceDecision.status !== 'decided') return;
    expect(['allow', 'deny']).toContain(activationRaceDecision.response.effect);
    expect(activationRaceDecision.response.systemFailure).toBe(false);
    const [activationEvidence] = await database.db
      .select({ policySnapshot: authorizationDecisions.policySnapshot })
      .from(authorizationDecisions)
      .where(eq(authorizationDecisions.id, activationRaceDecision.response.decisionId));
    expect(activationEvidence?.policySnapshot).toHaveLength(1);
    expect([initial.versionId, draft.id]).toContain(
      activationEvidence?.policySnapshot[0]?.policyVersionId,
    );
  });

  it('enforces the exact credential rate limit and recovers in a new window', async () => {
    const tenant = await createTenant('rate');
    const limited = { maximumRequests: 2, windowSeconds: 60 } as const;
    await expect(
      authorizeAgentAction(
        database,
        tenant.rawCredential,
        'phase5-rate-key-01',
        requestBody(1),
        limited,
      ),
    ).resolves.toMatchObject({ status: 'decided' });
    await expect(
      authorizeAgentAction(
        database,
        tenant.rawCredential,
        'phase5-rate-key-02',
        requestBody(1),
        limited,
      ),
    ).resolves.toMatchObject({ status: 'decided' });
    await expect(
      authorizeAgentAction(
        database,
        tenant.rawCredential,
        'phase5-rate-key-03',
        requestBody(1),
        limited,
      ),
    ).resolves.toMatchObject({ retryAfterSeconds: expect.any(Number), status: 'rate_limited' });
    await database.db
      .update(agentAuthorizationRateLimits)
      .set({ windowStartedAt: new Date(Date.now() - 61_000) })
      .where(eq(agentAuthorizationRateLimits.organizationId, tenant.organizationId));
    await expect(
      authorizeAgentAction(
        database,
        tenant.rawCredential,
        'phase5-rate-key-04',
        requestBody(1),
        limited,
      ),
    ).resolves.toMatchObject({ status: 'decided' });
  });

  it('serializes concurrent rate-limit increments at the exact configured capacity', async () => {
    const tenant = await createTenant('concurrent-rate');
    const limited = { maximumRequests: 3, windowSeconds: 60 } as const;
    const calls = fulfilledValues<AuthorizationOperationResult>(
      await raceBehindOrganizationLock(
        tenant.organizationId,
        Array.from(
          { length: 5 },
          (_, index) => () =>
            authorizeAgentAction(
              database,
              tenant.rawCredential,
              `phase5-concurrent-rate-${String(index).padStart(2, '0')}`,
              requestBody(index),
              limited,
            ),
        ),
      ),
    );
    expect(calls.filter((call) => call.status === 'decided')).toHaveLength(3);
    expect(calls.filter((call) => call.status === 'rate_limited')).toHaveLength(2);
    const [decisions] = await database.db
      .select({ value: count() })
      .from(authorizationDecisions)
      .where(eq(authorizationDecisions.organizationId, tenant.organizationId));
    expect(decisions?.value).toBe(3);
  });

  it('serializes authorization against credential, agent, and environment deactivation', async () => {
    const credentialTenant = await createTenant('revoke-race');
    const [credential] = await database.db
      .select({ id: agentCredentials.id })
      .from(agentCredentials)
      .where(eq(agentCredentials.organizationId, credentialTenant.organizationId));
    if (credential === undefined) throw new Error('Credential missing');
    const credentialRace = fulfilledValues<unknown>(
      await raceBehindOrganizationLock(credentialTenant.organizationId, [
        () =>
          authorizeAgentAction(
            database,
            credentialTenant.rawCredential,
            'phase5-revoke-race-key',
            requestBody(1),
            rateLimit,
          ),
        () =>
          revokeAgentCredential(
            database,
            credentialTenant.context,
            credentialTenant.organizationId,
            credentialTenant.agentId,
            credential.id,
            `phase5-revoke-race-${randomUUID()}`,
          ),
      ]),
    );
    expect(['decided', 'unauthenticated']).toContain(
      (credentialRace[0] as AuthorizationOperationResult).status,
    );
    await expect(
      authorizeAgentAction(
        database,
        credentialTenant.rawCredential,
        'phase5-after-revoke-race',
        requestBody(1),
        rateLimit,
      ),
    ).resolves.toEqual({ status: 'unauthenticated' });

    const agentTenant = await createTenant('disable-agent-race');
    const agentRace = fulfilledValues<unknown>(
      await raceBehindOrganizationLock(agentTenant.organizationId, [
        () =>
          authorizeAgentAction(
            database,
            agentTenant.rawCredential,
            'phase5-agent-race-key',
            requestBody(1),
            rateLimit,
          ),
        () =>
          disableAgent(
            database,
            agentTenant.context,
            agentTenant.organizationId,
            agentTenant.agentId,
            `phase5-agent-disable-${randomUUID()}`,
          ),
      ]),
    );
    expect(['decided', 'unauthenticated']).toContain(
      (agentRace[0] as AuthorizationOperationResult).status,
    );
    await expect(
      authorizeAgentAction(
        database,
        agentTenant.rawCredential,
        'phase5-after-agent-disable',
        requestBody(1),
        rateLimit,
      ),
    ).resolves.toEqual({ status: 'unauthenticated' });

    const environmentTenant = await createTenant('disable-environment-race');
    const environmentRace = fulfilledValues<unknown>(
      await raceBehindOrganizationLock(environmentTenant.organizationId, [
        () =>
          authorizeAgentAction(
            database,
            environmentTenant.rawCredential,
            'phase5-environment-race-key',
            requestBody(1),
            rateLimit,
          ),
        () =>
          updateOrganizationEnvironmentStatus(
            database,
            environmentTenant.context,
            environmentTenant.organizationId,
            { environmentId: environmentTenant.environmentId, status: 'disabled' },
            `phase5-environment-disable-${randomUUID()}`,
          ),
      ]),
    );
    expect(['decided', 'unauthenticated']).toContain(
      (environmentRace[0] as AuthorizationOperationResult).status,
    );
    await expect(
      authorizeAgentAction(
        database,
        environmentTenant.rawCredential,
        'phase5-after-environment-disable',
        requestBody(1),
        rateLimit,
      ),
    ).resolves.toEqual({ status: 'unauthenticated' });
  });

  it('rejects revoked credentials and scopes human decision reads to the active tenant', async () => {
    const tenantA = await createTenant('tenant-a');
    const tenantB = await createTenant('tenant-b');
    const decision = await authorizeAgentAction(
      database,
      tenantB.rawCredential,
      'phase5-tenant-b-key',
      requestBody(1),
      rateLimit,
    );
    if (decision.status !== 'decided') throw new Error('Decision creation failed');
    await expect(
      listAuthorizationDecisions(database, tenantA.context, tenantA.organizationId, 1),
    ).resolves.toMatchObject({ items: [] });
    await expect(
      getAuthorizationDecision(
        database,
        tenantA.context,
        tenantA.organizationId,
        decision.response.decisionId,
      ),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    await expect(
      getAuthorizationDecision(
        database,
        tenantA.context,
        tenantB.organizationId,
        decision.response.decisionId,
      ),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);

    const [credential] = await database.db
      .select({ id: agentCredentials.id })
      .from(agentCredentials)
      .where(
        and(
          eq(agentCredentials.organizationId, tenantA.organizationId),
          eq(agentCredentials.agentId, tenantA.agentId),
        ),
      );
    if (credential === undefined) throw new Error('Credential missing');
    await revokeAgentCredential(
      database,
      tenantA.context,
      tenantA.organizationId,
      tenantA.agentId,
      credential.id,
      `phase5-revoke-${randomUUID()}`,
    );
    await expect(
      authorizeAgentAction(
        database,
        tenantA.rawCredential,
        'phase5-after-revoke',
        requestBody(1),
        rateLimit,
      ),
    ).resolves.toEqual({ status: 'unauthenticated' });
  });

  it('authorizes every active role and rejects disabled, removed, or revoked human access', async () => {
    const tenant = await createTenant('decision-rbac');
    await authorizeAgentAction(
      database,
      tenant.rawCredential,
      'phase5-decision-rbac-key',
      requestBody(1),
      rateLimit,
    );
    for (const role of ['owner', 'admin', 'security_admin', 'operator', 'viewer'] as const) {
      await database.db
        .update(organizationMemberships)
        .set({ role })
        .where(
          and(
            eq(organizationMemberships.organizationId, tenant.organizationId),
            eq(organizationMemberships.userId, tenant.context.userId),
          ),
        );
      await expect(
        listAuthorizationDecisions(database, tenant.context, tenant.organizationId, 1),
      ).resolves.toMatchObject({ items: [expect.objectContaining({ effect: 'deny' })] });
    }

    await database.db
      .update(users)
      .set({ status: 'disabled' })
      .where(eq(users.id, tenant.context.userId));
    await expect(
      listAuthorizationDecisions(database, tenant.context, tenant.organizationId, 1),
    ).rejects.toMatchObject({ code: 'unauthenticated' });
    await database.db
      .update(users)
      .set({ status: 'active' })
      .where(eq(users.id, tenant.context.userId));

    await database.db
      .update(organizationMemberships)
      .set({ status: 'inactive' })
      .where(
        and(
          eq(organizationMemberships.organizationId, tenant.organizationId),
          eq(organizationMemberships.userId, tenant.context.userId),
        ),
      );
    await expect(
      listAuthorizationDecisions(database, tenant.context, tenant.organizationId, 1),
    ).rejects.toMatchObject({ code: 'not_found' });
    await database.db
      .update(organizationMemberships)
      .set({ role: 'owner', status: 'active' })
      .where(
        and(
          eq(organizationMemberships.organizationId, tenant.organizationId),
          eq(organizationMemberships.userId, tenant.context.userId),
        ),
      );

    await database.db
      .update(userSessions)
      .set({ revokedAt: new Date(), revokedReason: 'user_revoked' })
      .where(eq(userSessions.id, tenant.context.sessionId));
    await expect(
      listAuthorizationDecisions(database, tenant.context, tenant.organizationId, 1),
    ).rejects.toMatchObject({ code: 'unauthenticated' });
  });

  it('rejects inconsistent stored decision evidence before human rendering', async () => {
    const tenant = await createTenant('evidence-integrity');
    await publishPolicy(tenant);
    const result = await authorizeAgentAction(
      database,
      tenant.rawCredential,
      'phase5-evidence-integrity',
      requestBody(500),
      rateLimit,
    );
    if (result.status !== 'decided') throw new Error('Decision missing');
    await database.db
      .update(authorizationDecisions)
      .set({ policySnapshotHash: Buffer.alloc(32, 7) })
      .where(eq(authorizationDecisions.id, result.response.decisionId));
    await expect(
      getAuthorizationDecision(
        database,
        tenant.context,
        tenant.organizationId,
        result.response.decisionId,
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('fails closed and persists a system-failure deny for corrupted applicable policy state', async () => {
    const tenant = await createTenant('corrupt-policy');
    await publishPolicy(tenant);
    await database.db
      .update(policyVersions)
      .set({ document: { rules: [], schemaVersion: 1 } })
      .where(eq(policyVersions.organizationId, tenant.organizationId));
    const result = await authorizeAgentAction(
      database,
      tenant.rawCredential,
      'phase5-corrupt-policy',
      requestBody(500),
      rateLimit,
    );
    expect(result).toMatchObject({
      response: { effect: 'deny', reasonCode: 'POLICY_EVALUATION_FAILED', systemFailure: true },
      status: 'decided',
    });
  });

  it('rejects an incomplete active-policy snapshot without retaining authorization state', async () => {
    const tenant = await createTenant('policy-overflow');
    const now = new Date();
    const document = JSON.parse(POLICY_DOCUMENT) as PolicyDocument;
    const policyRows = Array.from({ length: 33 }, (_, index) => ({
      activeVersionId: null,
      createdAt: now,
      createdByUserId: tenant.context.userId,
      description: null,
      displayName: `Overflow policy ${String(index).padStart(2, '0')}`,
      environmentId: tenant.environmentId,
      id: randomUUID(),
      key: `overflow-policy-${String(index).padStart(2, '0')}`,
      organizationId: tenant.organizationId,
      status: 'active' as const,
      updatedAt: now,
    }));
    await database.db.insert(policies).values(policyRows);
    const versionRows = policyRows.map((policy) => ({
      createdAt: now,
      createdByUserId: tenant.context.userId,
      document,
      documentHash: Buffer.from(hashPolicyDocument(document), 'hex'),
      draftRevision: 1,
      id: randomUUID(),
      organizationId: tenant.organizationId,
      policyId: policy.id,
      publishedAt: now,
      publishedByUserId: tenant.context.userId,
      status: 'published' as const,
      updatedAt: now,
      versionNumber: 1,
    }));
    await database.db.insert(policyVersions).values(versionRows);
    for (const [index, policy] of policyRows.entries()) {
      await database.db
        .update(policies)
        .set({ activeVersionId: versionRows[index]!.id })
        .where(and(eq(policies.organizationId, tenant.organizationId), eq(policies.id, policy.id)));
    }

    const key = 'phase5-policy-overflow-key';
    await expect(
      authorizeAgentAction(database, tenant.rawCredential, key, requestBody(500), rateLimit),
    ).rejects.toBeInstanceOf(IncompletePolicySnapshotError);
    const failedState = await database.pool.query<{
      decisions: number;
      rateLimits: number;
      requests: number;
    }>(
      `select
         (select count(*)::int from authorization_requests where organization_id = $1) as requests,
         (select count(*)::int from authorization_decisions where organization_id = $1) as decisions,
         (select count(*)::int from agent_authorization_rate_limits where organization_id = $1) as "rateLimits"`,
      [tenant.organizationId],
    );
    expect(failedState.rows[0]).toEqual({ decisions: 0, rateLimits: 0, requests: 0 });

    await archivePolicy(
      database,
      tenant.context,
      tenant.organizationId,
      policyRows[0]!.id,
      `phase5-overflow-archive-${randomUUID()}`,
    );
    await expect(
      authorizeAgentAction(database, tenant.rawCredential, key, requestBody(500), rateLimit),
    ).resolves.toMatchObject({ status: 'decided' });
  });

  it('uses fresh PostgreSQL time after lock acquisition when a credential expires', async () => {
    const tenant = await createTenant('expiry-lock');
    const expiresAt = new Date(Date.now() + 1_200);
    const expiring = await issueAgentCredential(
      database,
      tenant.context,
      tenant.organizationId,
      { agentId: tenant.agentId, expiresAt, label: 'Short-lived lock test' },
      `phase5-expiry-credential-${randomUUID()}`,
    );
    const blocker = await database.pool.connect();
    let committed = false;
    try {
      await blocker.query('begin');
      await blocker.query('select id from organizations where id = $1 for update', [
        tenant.organizationId,
      ]);
      const authorization = authorizeAgentAction(
        database,
        expiring.rawToken,
        'phase5-expiry-lock-key',
        requestBody(1),
        rateLimit,
      );
      let blocked = false;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const waiting = await database.pool.query<{ blocked: boolean }>(
          `select exists (
             select 1 from pg_stat_activity
              where datname = current_database()
                and wait_event_type = 'Lock'
                and query like '%from "organizations"%for share%'
           ) as blocked`,
        );
        if (waiting.rows[0]?.blocked === true) {
          blocked = true;
          break;
        }
        await delay(10);
      }
      expect(blocked).toBe(true);
      for (;;) {
        const clock = await database.pool.query<{ expired: boolean }>(
          'select clock_timestamp() >= $1::timestamptz as expired',
          [expiresAt],
        );
        if (clock.rows[0]?.expired === true) break;
        await delay(20);
      }
      await blocker.query('commit');
      committed = true;
      await expect(authorization).resolves.toEqual({ status: 'unauthenticated' });
    } finally {
      if (!committed) await blocker.query('rollback').catch(() => undefined);
      blocker.release();
    }
    const state = await database.pool.query<{
      decisions: number;
      lastUsedAt: Date | null;
      rateLimits: number;
      requests: number;
    }>(
      `select
         (select count(*)::int from authorization_requests where organization_id = $1) as requests,
         (select count(*)::int from authorization_decisions where organization_id = $1) as decisions,
         (select count(*)::int from agent_authorization_rate_limits where organization_id = $1 and credential_id = $2) as "rateLimits",
         (select last_used_at from agent_credentials where id = $2) as "lastUsedAt"`,
      [tenant.organizationId, expiring.credential.id],
    );
    expect(state.rows[0]).toEqual({ decisions: 0, lastUsedAt: null, rateLimits: 0, requests: 0 });
  });

  it('refreshes PostgreSQL time after a blocked rate-limit bucket lock', async () => {
    const tenant = await createTenant('rate-window-lock');
    const limited = { maximumRequests: 1, windowSeconds: 1 } as const;
    await expect(
      authorizeAgentAction(
        database,
        tenant.rawCredential,
        'phase5-rate-window-first',
        requestBody(1),
        limited,
      ),
    ).resolves.toMatchObject({ status: 'decided' });
    const [credential] = await database.db
      .select({ id: agentCredentials.id })
      .from(agentCredentials)
      .where(
        and(
          eq(agentCredentials.organizationId, tenant.organizationId),
          eq(agentCredentials.agentId, tenant.agentId),
        ),
      );
    if (credential === undefined) throw new Error('Credential missing');
    const clock = await database.pool.query<{ now: Date }>('select clock_timestamp() as now');
    const boundary = new Date((clock.rows[0]?.now.getTime() ?? Date.now()) + 400);
    await database.db
      .update(agentAuthorizationRateLimits)
      .set({ windowStartedAt: new Date(boundary.getTime() - 1_000) })
      .where(
        and(
          eq(agentAuthorizationRateLimits.organizationId, tenant.organizationId),
          eq(agentAuthorizationRateLimits.credentialId, credential.id),
        ),
      );
    const blocker = await database.pool.connect();
    let committed = false;
    try {
      await blocker.query('begin');
      await blocker.query(
        'select credential_id from agent_authorization_rate_limits where organization_id = $1 and credential_id = $2 for update',
        [tenant.organizationId, credential.id],
      );
      const authorization = authorizeAgentAction(
        database,
        tenant.rawCredential,
        'phase5-rate-window-second',
        requestBody(2),
        limited,
      );
      let blocked = false;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const waiting = await database.pool.query<{ blocked: boolean }>(
          `select exists (
             select 1 from pg_stat_activity
              where datname = current_database()
                and wait_event_type = 'Lock'
                and query like '%agent_authorization_rate_limits%for update%'
           ) as blocked`,
        );
        if (waiting.rows[0]?.blocked === true) {
          blocked = true;
          break;
        }
        await delay(10);
      }
      expect(blocked).toBe(true);
      for (;;) {
        const current = await database.pool.query<{ crossed: boolean }>(
          'select clock_timestamp() >= $1::timestamptz as crossed',
          [boundary],
        );
        if (current.rows[0]?.crossed === true) break;
        await delay(20);
      }
      await blocker.query('commit');
      committed = true;
      await expect(authorization).resolves.toMatchObject({ status: 'decided' });
    } finally {
      if (!committed) await blocker.query('rollback').catch(() => undefined);
      blocker.release();
    }
    const [bucket] = await database.db
      .select({
        requestCount: agentAuthorizationRateLimits.requestCount,
        windowStartedAt: agentAuthorizationRateLimits.windowStartedAt,
      })
      .from(agentAuthorizationRateLimits)
      .where(
        and(
          eq(agentAuthorizationRateLimits.organizationId, tenant.organizationId),
          eq(agentAuthorizationRateLimits.credentialId, credential.id),
        ),
      );
    expect(bucket?.requestCount).toBe(1);
    expect(bucket?.windowStartedAt.getTime()).toBeGreaterThanOrEqual(boundary.getTime());
    await expect(
      authorizeAgentAction(
        database,
        tenant.rawCredential,
        'phase5-rate-window-third',
        requestBody(3),
        limited,
      ),
    ).resolves.toMatchObject({ retryAfterSeconds: 1, status: 'rate_limited' });
  });

  it('rolls back authorization when a credential expires behind the rate-limit lock', async () => {
    const tenant = await createTenant('late-expiry-rate-lock');
    const expiresAt = new Date(Date.now() + 1_500);
    const expiring = await issueAgentCredential(
      database,
      tenant.context,
      tenant.organizationId,
      { agentId: tenant.agentId, expiresAt, label: 'Late rate-lock expiry' },
      `phase5-late-rate-expiry-${randomUUID()}`,
    );
    const clock = await database.pool.query<{ now: Date }>('select clock_timestamp() as now');
    const bucketTime = clock.rows[0]?.now;
    if (bucketTime === undefined) throw new Error('Rate fixture clock is unavailable');
    await database.db.insert(agentAuthorizationRateLimits).values({
      agentId: tenant.agentId,
      credentialId: expiring.credential.id,
      organizationId: tenant.organizationId,
      requestCount: 1,
      updatedAt: bucketTime,
      windowStartedAt: bucketTime,
    });
    const blocker = await database.pool.connect();
    try {
      await blocker.query('begin');
      await blocker.query(
        'select credential_id from agent_authorization_rate_limits where organization_id = $1 and credential_id = $2 for update',
        [tenant.organizationId, expiring.credential.id],
      );
      const pending = authorizeAgentAction(
        database,
        expiring.rawToken,
        'phase5-late-expiry-rate-key',
        requestBody(1),
        rateLimit,
      );
      let waiting = false;
      for (let attempt = 0; attempt < 120; attempt += 1) {
        const result = await database.pool.query<{ waiting: boolean }>(
          `select exists (
             select 1 from pg_stat_activity
              where datname = current_database()
                and wait_event_type = 'Lock'
                and query like '%from "agent_authorization_rate_limits"%for update%'
           ) as waiting`,
        );
        if (result.rows[0]?.waiting === true) {
          waiting = true;
          break;
        }
        await delay(10);
      }
      expect(waiting).toBe(true);
      for (;;) {
        const expired = await database.pool.query<{ expired: boolean }>(
          'select clock_timestamp() >= $1::timestamptz as expired',
          [expiresAt],
        );
        if (expired.rows[0]?.expired === true) break;
        await delay(10);
      }
      await blocker.query('commit');
      await expect(pending).resolves.toEqual({ status: 'unauthenticated' });
    } finally {
      await blocker.query('rollback').catch(() => undefined);
      blocker.release();
    }
    const state = await database.pool.query<{
      decisions: number;
      lastUsedAt: Date | null;
      rateCount: number;
      rateRequests: number;
      requests: number;
    }>(
      `select
         (select count(*)::int from authorization_requests where organization_id = $1) as requests,
         (select count(*)::int from authorization_decisions where organization_id = $1) as decisions,
         (select count(*)::int from agent_authorization_rate_limits where organization_id = $1 and credential_id = $2) as "rateCount",
         (select request_count::int from agent_authorization_rate_limits where organization_id = $1 and credential_id = $2) as "rateRequests",
         (select last_used_at from agent_credentials where organization_id = $1 and id = $2) as "lastUsedAt"`,
      [tenant.organizationId, expiring.credential.id],
    );
    expect(state.rows[0]).toEqual({
      decisions: 0,
      lastUsedAt: null,
      rateCount: 1,
      rateRequests: 1,
      requests: 0,
    });
  });

  it('rolls back reservations on insertion and pre-commit connection failures', async () => {
    const tenant = await createTenant('rollback-faults');
    const insertionKey = 'phase5-insertion-failure';
    await expect(
      authorizeAgentActionForTest(
        database,
        tenant.rawCredential,
        insertionKey,
        requestBody(1),
        rateLimit,
        {
          afterRequestReserved: () => {
            throw new Error('synthetic decision insertion failure');
          },
        },
      ),
    ).rejects.toThrow('synthetic decision insertion failure');
    await expect(
      authorizeAgentAction(database, tenant.rawCredential, insertionKey, requestBody(1), rateLimit),
    ).resolves.toMatchObject({ response: { idempotentReplay: false }, status: 'decided' });

    const commitKey = 'phase5-precommit-failure';
    await expect(
      authorizeAgentActionForTest(
        database,
        tenant.rawCredential,
        commitKey,
        requestBody(2),
        rateLimit,
        {
          beforeCommit: () => {
            throw Object.assign(new Error('synthetic connection loss before commit'), {
              code: '57P01',
            });
          },
        },
      ),
    ).rejects.toThrow();
    const persisted = await database.pool.query<{ decisions: number; requests: number }>(
      `select
         (select count(*)::int from authorization_requests where organization_id = $1) as requests,
         (select count(*)::int from authorization_decisions where organization_id = $1) as decisions`,
      [tenant.organizationId],
    );
    expect(persisted.rows[0]).toEqual({ decisions: 1, requests: 1 });
    await expect(
      authorizeAgentAction(database, tenant.rawCredential, commitKey, requestBody(2), rateLimit),
    ).resolves.toMatchObject({ response: { idempotentReplay: false }, status: 'decided' });
  });

  it('rejects invalid service inputs without database side effects', async () => {
    const tenant = await createTenant('invalid-service');
    await expect(
      authorizeAgentAction(database, tenant.rawCredential, 'short', requestBody(1), rateLimit),
    ).resolves.toEqual({ status: 'invalid_request' });
    await expect(
      authorizeAgentAction(database, tenant.rawCredential, 'phase5-invalid-rate', requestBody(1), {
        maximumRequests: 0,
        windowSeconds: 60,
      }),
    ).resolves.toEqual({ status: 'invalid_request' });
    const rows = await database.db
      .select({ id: authorizationRequests.id })
      .from(authorizationRequests)
      .where(eq(authorizationRequests.organizationId, tenant.organizationId));
    expect(rows).toHaveLength(0);
  });
});
