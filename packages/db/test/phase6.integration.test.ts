import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import { and, count, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { issueSessionToken } from '@bastion/auth';
import { parseDatabaseConfig } from '@bastion/config';
import type { DomainError, Role } from '@bastion/shared';

import {
  agentApprovalStatusRateLimits,
  agentAuthorizationRateLimits,
  agentCredentials,
  agents,
  approvalRequests,
  approvalResolutions,
  assertLocalDatabaseUrl,
  auditEvents,
  authorizationDecisions,
  authorizationRequests,
  authorizeAgentAction,
  createAgent,
  createDatabase,
  createDevelopmentSession,
  createOrganization,
  createPolicy,
  disableAgent,
  environments,
  getAgentApprovalStatus,
  getApprovalRequest,
  getPolicyDraft,
  issueAgentCredential,
  LegacyApprovalUnavailableError,
  listApprovalRequests,
  organizationMemberships,
  organizations,
  policies,
  policyVersions,
  publishPolicyVersion,
  revokeAgentCredential,
  resolveApprovalRequest,
  resolveSession,
  updatePolicyDraft,
  updateOrganizationEnvironmentStatus,
  updateOrganizationMemberStatus,
  userSessions,
  users,
  type DatabaseRuntime,
  type SessionContext,
} from '../src/index.js';
import { authorizeAgentActionForTest } from '../src/authorization.js';

const POLICY_DOCUMENT = JSON.stringify({
  rules: [
    {
      conditions: [],
      effect: 'approval_required',
      key: 'review-payment',
      match: { actions: ['review'], tools: ['invoice_payment'] },
      reasonCode: 'PAYMENT_REVIEW_REQUIRED',
    },
    {
      conditions: [],
      effect: 'allow',
      key: 'allow-payment',
      match: { actions: ['allow'], tools: ['invoice_payment'] },
      reasonCode: 'PAYMENT_ALLOWED',
    },
    {
      conditions: [],
      effect: 'deny',
      key: 'deny-payment',
      match: { actions: ['deny'], tools: ['invoice_payment'] },
      reasonCode: 'PAYMENT_DENIED',
    },
  ],
  schemaVersion: 1,
});

const authorizationRate = { maximumRequests: 100, windowSeconds: 60 } as const;
const approvalRate = { maximumRequests: 100, windowSeconds: 60 } as const;
const approvalConfig = { pendingTtlSeconds: 3_600 } as const;

type Tenant = Readonly<{
  agentId: string;
  context: SessionContext;
  credentialId: string;
  environmentId: string;
  organizationId: string;
  rawCredential: string;
}>;

describe.sequential('Phase 6 human approvals', () => {
  let database: DatabaseRuntime;
  const organizationIds: string[] = [];
  const sessionIds: string[] = [];
  const userIds: string[] = [];

  function body(
    action: 'allow' | 'deny' | 'review' | 'unknown' = 'review',
    context?: Readonly<Record<string, boolean | number | string | null>>,
  ): Buffer {
    return Buffer.from(
      JSON.stringify({
        action,
        ...(context === undefined ? {} : { approvalContext: context }),
        attributes: { private: 'raw-attribute-sentinel' },
        resourceType: 'invoice',
        schemaVersion: 1,
        tool: 'invoice_payment',
      }),
    );
  }

  async function createTenant(label: string): Promise<Tenant> {
    const userId = randomUUID();
    userIds.push(userId);
    const now = new Date();
    const identity = {
      displayName: `Phase 6 ${label}`,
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
    const issuedSession = issueSessionToken();
    sessionIds.push(issuedSession.sessionId);
    await createDevelopmentSession(
      database,
      identity,
      issuedSession,
      `phase6-session-${randomUUID()}`,
    );
    const initial = await resolveSession(database, issuedSession.rawToken);
    if (initial === null) throw new Error('Synthetic Phase 6 session failed');
    const created = await createOrganization(
      database,
      initial,
      { name: `Phase 6 ${label}`, slug: `phase6-${label.slice(0, 12)}-${randomUUID()}` },
      `phase6-organization-${randomUUID()}`,
    );
    organizationIds.push(created.organizationId);
    const context = await resolveSession(database, issuedSession.rawToken);
    if (context?.activeOrganization === undefined) throw new Error('Synthetic tenant failed');
    const agentId = await createAgent(
      database,
      context,
      created.organizationId,
      {
        description: 'Phase 6 approval test agent',
        displayName: `Phase 6 agent ${label}`,
        environmentId: created.environmentId,
        key: `phase6-${label.slice(0, 8)}-${randomUUID()}`,
      },
      `phase6-agent-${randomUUID()}`,
    );
    const credential = await issueAgentCredential(
      database,
      context,
      created.organizationId,
      { agentId, expiresAt: null, label: 'Phase 6 approval status credential' },
      `phase6-credential-${randomUUID()}`,
    );
    await publishPolicy({
      agentId,
      context,
      credentialId: credential.credential.id,
      environmentId: created.environmentId,
      organizationId: created.organizationId,
      rawCredential: credential.rawToken,
    });
    return {
      agentId,
      context,
      credentialId: credential.credential.id,
      environmentId: created.environmentId,
      organizationId: created.organizationId,
      rawCredential: credential.rawToken,
    };
  }

  async function publishPolicy(tenant: Tenant): Promise<void> {
    const policyId = await createPolicy(
      database,
      tenant.context,
      tenant.organizationId,
      {
        description: null,
        displayName: 'Phase 6 approval policy',
        environmentId: tenant.environmentId,
        key: `phase6-approval-${randomUUID()}`,
      },
      `phase6-policy-${randomUUID()}`,
    );
    const draft = await getPolicyDraft(database, tenant.context, tenant.organizationId, policyId);
    if (draft === null) throw new Error('Phase 6 draft missing');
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
      `phase6-policy-update-${randomUUID()}`,
    );
    await publishPolicyVersion(
      database,
      tenant.context,
      tenant.organizationId,
      policyId,
      draft.id,
      revision,
      `phase6-policy-publish-${randomUUID()}`,
    );
  }

  async function createSecondaryOwner(
    tenant: Tenant,
  ): Promise<Readonly<{ context: SessionContext; membershipId: string }>> {
    const userId = randomUUID();
    const membershipId = randomUUID();
    const now = new Date();
    userIds.push(userId);
    await database.db.insert(users).values({
      createdAt: now,
      displayName: 'Phase 6 secondary owner',
      id: userId,
      identityProvider: 'development',
      identitySubject: userId,
      normalizedEmail: `${userId}@example.test`,
      status: 'active',
      updatedAt: now,
    });
    const issuedSession = issueSessionToken();
    sessionIds.push(issuedSession.sessionId);
    await createDevelopmentSession(
      database,
      {
        displayName: 'Phase 6 secondary owner',
        normalizedEmail: `${userId}@example.test`,
        provider: 'development',
        subject: userId,
        userId,
        userStatus: 'active',
      },
      issuedSession,
      `phase6-secondary-session-${randomUUID()}`,
    );
    await database.db.insert(organizationMemberships).values({
      createdAt: now,
      createdByUserId: tenant.context.userId,
      id: membershipId,
      organizationId: tenant.organizationId,
      role: 'owner',
      status: 'active',
      updatedAt: now,
      userId,
    });
    await database.db
      .update(userSessions)
      .set({ activeOrganizationId: tenant.organizationId })
      .where(eq(userSessions.id, issuedSession.sessionId));
    const context = await resolveSession(database, issuedSession.rawToken);
    if (context?.activeOrganization?.id !== tenant.organizationId) {
      throw new Error('Secondary owner session failed');
    }
    return { context, membershipId };
  }

  async function createApproval(
    tenant: Tenant,
    key = `phase6-approval-${randomUUID()}`,
    context?: Readonly<Record<string, boolean | number | string | null>>,
  ) {
    const result = await authorizeAgentAction(
      database,
      tenant.rawCredential,
      key,
      body('review', context),
      authorizationRate,
      approvalConfig,
    );
    if (result.status !== 'decided' || result.response.approval === undefined) {
      throw new Error('Approval request creation failed');
    }
    return { key, response: result.response };
  }

  async function raceAtOrganizationLock(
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
          `select count(*)::int as waiting from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'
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

  beforeAll(() => {
    const config = parseDatabaseConfig(process.env);
    assertLocalDatabaseUrl(config.databaseUrl, 'Phase 6 integration tests');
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
        .delete(agentApprovalStatusRateLimits)
        .where(inArray(agentApprovalStatusRateLimits.organizationId, organizationIds));
      await database.db
        .delete(agentAuthorizationRateLimits)
        .where(inArray(agentAuthorizationRateLimits.organizationId, organizationIds));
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

  it('atomically creates one approval, persists only safe context, and replays dynamically', async () => {
    const tenant = await createTenant('atomic');
    const context = { amount: 1250, currency: 'USD', expedited: false, note: null };
    const created = await createApproval(tenant, 'phase6-atomic-approval', context);
    expect(created.response).toMatchObject({
      approval: { status: 'pending' },
      effect: 'approval_required',
      idempotentReplay: false,
      schemaVersion: 2,
    });
    expect(created.response).not.toHaveProperty('policySnapshotHash');
    const [stored] = await database.db
      .select({ context: approvalRequests.approvalContext })
      .from(approvalRequests)
      .where(eq(approvalRequests.authorizationDecisionId, created.response.decisionId));
    expect(stored?.context).toEqual(context);

    const replay = await authorizeAgentAction(
      database,
      tenant.rawCredential,
      created.key,
      body('review', context),
      authorizationRate,
      approvalConfig,
    );
    expect(replay).toMatchObject({
      response: {
        approval: {
          approvalRequestId: created.response.approval?.approvalRequestId,
          status: 'pending',
        },
        idempotentReplay: true,
        schemaVersion: 2,
      },
      status: 'decided',
    });

    const allow = await authorizeAgentAction(
      database,
      tenant.rawCredential,
      'phase6-allow-no-approval',
      body('allow', { shouldNotPersist: 'context-sentinel' }),
      authorizationRate,
      approvalConfig,
    );
    const deny = await authorizeAgentAction(
      database,
      tenant.rawCredential,
      'phase6-deny-no-approval',
      body('deny'),
      authorizationRate,
      approvalConfig,
    );
    const defaultDeny = await authorizeAgentAction(
      database,
      tenant.rawCredential,
      'phase6-default-deny-no-approval',
      body('unknown'),
      authorizationRate,
      approvalConfig,
    );
    expect(allow).toMatchObject({ response: { effect: 'allow', schemaVersion: 2 } });
    expect(deny).toMatchObject({ response: { effect: 'deny', schemaVersion: 2 } });
    expect(defaultDeny).toMatchObject({
      response: { defaulted: true, effect: 'deny', schemaVersion: 2 },
    });
    if (allow.status === 'decided') expect(allow.response.approval).toBeUndefined();
    if (deny.status === 'decided') expect(deny.response.approval).toBeUndefined();
    if (allow.status === 'decided') {
      const now = new Date();
      await expect(
        database.db.insert(approvalRequests).values({
          agentId: tenant.agentId,
          approvalContext: null,
          authorizationDecisionId: allow.response.decisionId,
          authorizationRequestId: allow.response.requestId,
          createdAt: now,
          decisionEffect: 'approval_required',
          environmentId: tenant.environmentId,
          id: randomUUID(),
          organizationId: tenant.organizationId,
          pendingExpiresAt: new Date(now.getTime() + 300_000),
          schemaVersion: 1,
        }),
      ).rejects.toMatchObject({ cause: expect.objectContaining({ code: '23503' }) });
    }
    const [approvalCount] = await database.db
      .select({ value: count() })
      .from(approvalRequests)
      .where(eq(approvalRequests.organizationId, tenant.organizationId));
    expect(approvalCount?.value).toBe(1);
    const auditMetadata = await database.db
      .select({ metadata: auditEvents.metadata })
      .from(auditEvents)
      .where(eq(auditEvents.organizationId, tenant.organizationId));
    expect(JSON.stringify(auditMetadata)).not.toContain('expedited');
    expect(JSON.stringify(auditMetadata)).not.toContain('context-sentinel');

    await expect(
      authorizeAgentAction(
        database,
        tenant.rawCredential,
        created.key,
        body('review', { ...context, amount: 1251 }),
        authorizationRate,
        approvalConfig,
      ),
    ).resolves.toEqual({ status: 'conflict' });
  });

  it('creates no approval for a complete-snapshot system-failure denial', async () => {
    const tenant = await createTenant('system-fail');
    await database.db
      .update(policyVersions)
      .set({ document: { rules: [], schemaVersion: 1 } })
      .where(eq(policyVersions.organizationId, tenant.organizationId));
    const result = await authorizeAgentAction(
      database,
      tenant.rawCredential,
      'phase6-system-failure-deny',
      body('review', { private: 'context-sentinel' }),
      authorizationRate,
      approvalConfig,
    );
    expect(result).toMatchObject({
      response: { effect: 'deny', reasonCode: 'POLICY_EVALUATION_FAILED', systemFailure: true },
      status: 'decided',
    });
    const [approvalCount] = await database.db
      .select({ value: count() })
      .from(approvalRequests)
      .where(eq(approvalRequests.organizationId, tenant.organizationId));
    expect(approvalCount?.value).toBe(0);
  });

  it('rolls back request and decision when approval insertion fails', async () => {
    const tenant = await createTenant('rollback');
    const before = await database.db
      .select({ value: count() })
      .from(authorizationRequests)
      .where(eq(authorizationRequests.organizationId, tenant.organizationId));
    await expect(
      authorizeAgentActionForTest(
        database,
        tenant.rawCredential,
        'phase6-approval-insert-failure',
        body(),
        authorizationRate,
        {
          beforeApprovalInsert: () => {
            throw new Error('synthetic approval insert failure');
          },
        },
        approvalConfig,
      ),
    ).rejects.toThrow('synthetic approval insert failure');
    const state = await database.pool.query<{
      approvals: number;
      decisions: number;
      requests: number;
    }>(
      `select
         (select count(*)::int from authorization_requests where organization_id = $1) as requests,
         (select count(*)::int from authorization_decisions where organization_id = $1) as decisions,
         (select count(*)::int from approval_requests where organization_id = $1) as approvals`,
      [tenant.organizationId],
    );
    expect(state.rows[0]).toEqual({
      approvals: 0,
      decisions: before[0]?.value ?? 0,
      requests: before[0]?.value ?? 0,
    });

    await expect(
      authorizeAgentActionForTest(
        database,
        tenant.rawCredential,
        'phase6-approval-commit-failure',
        body(),
        authorizationRate,
        {
          beforeCommit: () => {
            throw new Error('synthetic approval commit failure');
          },
        },
        approvalConfig,
      ),
    ).rejects.toThrow('synthetic approval commit failure');
    const [afterCommitFailure] = await database.db
      .select({ value: count() })
      .from(approvalRequests)
      .where(eq(approvalRequests.organizationId, tenant.organizationId));
    expect(afterCommitFailure?.value).toBe(0);
  });

  it('serializes identical authorization retries to one decision and approval', async () => {
    const tenant = await createTenant('auth-race');
    const blocker = await database.pool.connect();
    let committed = false;
    try {
      await blocker.query('begin');
      await blocker.query('select id from organizations where id = $1 for update', [
        tenant.organizationId,
      ]);
      const attempts = [
        authorizeAgentAction(
          database,
          tenant.rawCredential,
          'phase6-identical-concurrent',
          body(),
          authorizationRate,
          approvalConfig,
        ),
        authorizeAgentAction(
          database,
          tenant.rawCredential,
          'phase6-identical-concurrent',
          body(),
          authorizationRate,
          approvalConfig,
        ),
      ];
      let blocked = false;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const waiting = await database.pool.query<{ waiting: number }>(
          `select count(*)::int as waiting from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'
              and query like '%from "organizations"%for share%'`,
        );
        if ((waiting.rows[0]?.waiting ?? 0) >= 2) {
          blocked = true;
          break;
        }
        await delay(10);
      }
      expect(blocked).toBe(true);
      await blocker.query('commit');
      committed = true;
      const results = await Promise.all(attempts);
      expect(results.every((result) => result.status === 'decided')).toBe(true);
      expect(
        results
          .map((result) => (result.status === 'decided' ? result.response.idempotentReplay : null))
          .sort(),
      ).toEqual([false, true]);
    } finally {
      if (!committed) await blocker.query('rollback').catch(() => undefined);
      blocker.release();
    }
    const state = await database.pool.query<{
      approvals: number;
      decisions: number;
      requests: number;
    }>(
      `select
         (select count(*)::int from authorization_requests where organization_id = $1) as requests,
         (select count(*)::int from authorization_decisions where organization_id = $1) as decisions,
         (select count(*)::int from approval_requests where organization_id = $1) as approvals`,
      [tenant.organizationId],
    );
    expect(state.rows[0]).toEqual({ approvals: 1, decisions: 1, requests: 1 });
  });

  it('does not manufacture an approval for a legacy replay and permits a new attempt', async () => {
    const tenant = await createTenant('legacy');
    const legacy = await createApproval(tenant, 'phase6-legacy-replay');
    await database.db
      .delete(approvalRequests)
      .where(eq(approvalRequests.authorizationDecisionId, legacy.response.decisionId));
    await expect(
      authorizeAgentAction(
        database,
        tenant.rawCredential,
        legacy.key,
        body(),
        authorizationRate,
        approvalConfig,
      ),
    ).rejects.toBeInstanceOf(LegacyApprovalUnavailableError);
    const [missing] = await database.db
      .select({ value: count() })
      .from(approvalRequests)
      .where(eq(approvalRequests.authorizationDecisionId, legacy.response.decisionId));
    expect(missing?.value).toBe(0);
    const fresh = await createApproval(tenant, 'phase6-legacy-new-attempt');
    expect(fresh.response.approval?.approvalRequestId).toBeDefined();
  });

  it('creates one immutable human resolution and derives dynamic agent status', async () => {
    const tenant = await createTenant('resolution');
    const created = await createApproval(tenant);
    const approvalId = created.response.approval!.approvalRequestId;
    const [auditBefore] = await database.db
      .select({ value: count() })
      .from(auditEvents)
      .where(eq(auditEvents.organizationId, tenant.organizationId));
    await resolveApprovalRequest(
      database,
      tenant.context,
      tenant.organizationId,
      approvalId,
      'approved',
      'bounded reviewer note',
      900,
    );
    await expect(
      resolveApprovalRequest(
        database,
        tenant.context,
        tenant.organizationId,
        approvalId,
        'rejected',
        null,
        900,
      ),
    ).rejects.toMatchObject({ code: 'conflict' } satisfies Partial<DomainError>);
    const status = await getAgentApprovalStatus(
      database,
      tenant.rawCredential,
      approvalId,
      approvalRate,
    );
    expect(status).toMatchObject({
      response: {
        approvalRequestId: approvalId,
        status: 'approved',
      },
      status: 'found',
    });
    expect(status).not.toHaveProperty('response.reviewerNote');
    expect(status).not.toHaveProperty('response.approvalContext');
    const [resolution] = await database.db
      .select({ role: approvalResolutions.resolvedByRole })
      .from(approvalResolutions)
      .where(eq(approvalResolutions.approvalRequestId, approvalId));
    expect(resolution?.role).toBe('owner');
    const [auditAfter] = await database.db
      .select({ value: count() })
      .from(auditEvents)
      .where(eq(auditEvents.organizationId, tenant.organizationId));
    expect(auditAfter?.value).toBe(auditBefore?.value);

    const replay = await authorizeAgentAction(
      database,
      tenant.rawCredential,
      created.key,
      body(),
      authorizationRate,
      approvalConfig,
    );
    expect(replay).toMatchObject({
      response: { approval: { approvalRequestId: approvalId, status: 'approved' } },
      status: 'decided',
    });

    const [originalDecision] = await database.db
      .select({ effect: authorizationDecisions.effect })
      .from(authorizationDecisions)
      .where(eq(authorizationDecisions.id, created.response.decisionId));
    expect(originalDecision?.effect).toBe('approval_required');

    const rejected = await createApproval(tenant, 'phase6-resolution-rejected');
    const rejectedId = rejected.response.approval!.approvalRequestId;
    await resolveApprovalRequest(
      database,
      tenant.context,
      tenant.organizationId,
      rejectedId,
      'rejected',
      'rejection-note-sentinel',
      900,
    );
    await expect(
      getAgentApprovalStatus(database, tenant.rawCredential, rejectedId, approvalRate),
    ).resolves.toMatchObject({
      response: { reasonCode: 'REJECTED_BY_HUMAN', status: 'rejected', validUntil: null },
      status: 'found',
    });

    const validity = await createApproval(tenant, 'phase6-resolution-validity');
    const validityId = validity.response.approval!.approvalRequestId;
    await resolveApprovalRequest(
      database,
      tenant.context,
      tenant.organizationId,
      validityId,
      'approved',
      null,
      60,
    );
    const [validityResolution] = await database.db
      .select({ resolvedAt: approvalResolutions.resolvedAt })
      .from(approvalResolutions)
      .where(eq(approvalResolutions.approvalRequestId, validityId));
    if (validityResolution === undefined) throw new Error('Validity resolution missing');
    await database.db
      .update(approvalResolutions)
      .set({ approvedValidUntil: new Date(validityResolution.resolvedAt.getTime() + 1) })
      .where(eq(approvalResolutions.approvalRequestId, validityId));
    await expect(
      getAgentApprovalStatus(database, tenant.rawCredential, validityId, approvalRate),
    ).resolves.toMatchObject({ response: { status: 'expired' }, status: 'found' });
    await expect(
      listApprovalRequests(database, tenant.context, tenant.organizationId, 1, 'approved'),
    ).resolves.toMatchObject({
      items: [expect.objectContaining({ approvalRequestId: approvalId })],
    });
    await expect(
      listApprovalRequests(database, tenant.context, tenant.organizationId, 1, 'rejected'),
    ).resolves.toMatchObject({
      items: [expect.objectContaining({ approvalRequestId: rejectedId })],
    });
    await expect(
      listApprovalRequests(database, tenant.context, tenant.organizationId, 1, 'expired'),
    ).resolves.toMatchObject({
      items: [expect.objectContaining({ approvalRequestId: validityId })],
    });
  });

  it('rejects corrupted stored decision evidence before approval rendering', async () => {
    const tenant = await createTenant('evidence');
    const created = await createApproval(tenant);
    await database.db
      .update(authorizationDecisions)
      .set({ policySnapshotHash: Buffer.alloc(32, 9) })
      .where(eq(authorizationDecisions.id, created.response.decisionId));
    await expect(
      getApprovalRequest(
        database,
        tenant.context,
        tenant.organizationId,
        created.response.approval!.approvalRequestId,
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('uses current database role for every role and denies viewer resolution', async () => {
    const tenant = await createTenant('rbac');
    const roles: readonly Role[] = ['owner', 'admin', 'security_admin', 'operator', 'viewer'];
    for (const role of roles) {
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
        listApprovalRequests(database, tenant.context, tenant.organizationId, 1),
      ).resolves.toBeDefined();
      const created = await createApproval(tenant, `phase6-rbac-${role}`);
      const operation = resolveApprovalRequest(
        database,
        tenant.context,
        tenant.organizationId,
        created.response.approval!.approvalRequestId,
        'rejected',
        null,
        900,
      );
      if (role === 'viewer') {
        await expect(operation).rejects.toMatchObject({ code: 'forbidden' });
      } else {
        await expect(operation).resolves.toBeUndefined();
      }
    }
    await database.db
      .update(organizationMemberships)
      .set({ role: 'owner' })
      .where(
        and(
          eq(organizationMemberships.organizationId, tenant.organizationId),
          eq(organizationMemberships.userId, tenant.context.userId),
        ),
      );
  });

  it('revalidates membership and human session inside the resolution transaction', async () => {
    const tenant = await createTenant('human-state');
    const inactive = await createApproval(tenant, 'phase6-inactive-membership');
    await database.db
      .update(organizationMemberships)
      .set({ status: 'inactive', updatedAt: new Date() })
      .where(
        and(
          eq(organizationMemberships.organizationId, tenant.organizationId),
          eq(organizationMemberships.userId, tenant.context.userId),
        ),
      );
    await expect(
      resolveApprovalRequest(
        database,
        tenant.context,
        tenant.organizationId,
        inactive.response.approval!.approvalRequestId,
        'approved',
        null,
        900,
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
    await database.db
      .update(organizationMemberships)
      .set({ role: 'owner', status: 'active', updatedAt: new Date() })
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
      resolveApprovalRequest(
        database,
        tenant.context,
        tenant.organizationId,
        inactive.response.approval!.approvalRequestId,
        'approved',
        null,
        900,
      ),
    ).rejects.toMatchObject({ code: 'unauthenticated' });
  });

  it('enforces tenant and agent scope for human and credential access', async () => {
    const tenantA = await createTenant('tenant-a');
    const tenantB = await createTenant('tenant-b');
    const created = await createApproval(tenantB);
    const approvalId = created.response.approval!.approvalRequestId;
    await expect(
      getApprovalRequest(database, tenantA.context, tenantA.organizationId, approvalId),
    ).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      resolveApprovalRequest(
        database,
        tenantA.context,
        tenantA.organizationId,
        approvalId,
        'approved',
        null,
        900,
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      listApprovalRequests(database, tenantA.context, tenantA.organizationId, 1),
    ).resolves.toMatchObject({ items: [] });
    await expect(
      getAgentApprovalStatus(database, tenantA.rawCredential, approvalId, approvalRate),
    ).resolves.toEqual({ status: 'not_found' });
    await expect(
      getAgentApprovalStatus(database, tenantB.rawCredential, randomUUID(), approvalRate),
    ).resolves.toEqual({ status: 'not_found' });
  });

  it('rejects expired requests and permits rejection when the agent is disabled', async () => {
    const tenant = await createTenant('expiry-disable');
    const expired = await createApproval(tenant, 'phase6-expired-resolution');
    const expiredId = expired.response.approval!.approvalRequestId;
    const [row] = await database.db
      .select({ createdAt: approvalRequests.createdAt })
      .from(approvalRequests)
      .where(eq(approvalRequests.id, expiredId));
    if (row === undefined) throw new Error('Approval row missing');
    await database.db
      .update(approvalRequests)
      .set({ pendingExpiresAt: new Date(row.createdAt.getTime() + 1) })
      .where(eq(approvalRequests.id, expiredId));
    await expect(
      resolveApprovalRequest(
        database,
        tenant.context,
        tenant.organizationId,
        expiredId,
        'approved',
        null,
        900,
      ),
    ).rejects.toMatchObject({ code: 'conflict' });
    await expect(
      getAgentApprovalStatus(database, tenant.rawCredential, expiredId, approvalRate),
    ).resolves.toMatchObject({ response: { status: 'expired' }, status: 'found' });

    const disabled = await createApproval(tenant, 'phase6-disabled-agent');
    const disabledId = disabled.response.approval!.approvalRequestId;
    await database.db
      .update(agents)
      .set({ disabledAt: new Date(), status: 'disabled', updatedAt: new Date() })
      .where(and(eq(agents.organizationId, tenant.organizationId), eq(agents.id, tenant.agentId)));
    await expect(
      resolveApprovalRequest(
        database,
        tenant.context,
        tenant.organizationId,
        disabledId,
        'approved',
        null,
        900,
      ),
    ).rejects.toMatchObject({ code: 'conflict' });
    await expect(
      resolveApprovalRequest(
        database,
        tenant.context,
        tenant.organizationId,
        disabledId,
        'rejected',
        null,
        900,
      ),
    ).resolves.toBeUndefined();
    await database.db
      .update(agents)
      .set({ disabledAt: null, status: 'active', updatedAt: new Date() })
      .where(and(eq(agents.organizationId, tenant.organizationId), eq(agents.id, tenant.agentId)));

    const disabledEnvironment = await createApproval(tenant, 'phase6-disabled-environment');
    const environmentApprovalId = disabledEnvironment.response.approval!.approvalRequestId;
    await database.db
      .update(environments)
      .set({ status: 'disabled', updatedAt: new Date() })
      .where(
        and(
          eq(environments.organizationId, tenant.organizationId),
          eq(environments.id, tenant.environmentId),
        ),
      );
    await expect(
      resolveApprovalRequest(
        database,
        tenant.context,
        tenant.organizationId,
        environmentApprovalId,
        'approved',
        null,
        900,
      ),
    ).rejects.toMatchObject({ code: 'conflict' });
    await expect(
      resolveApprovalRequest(
        database,
        tenant.context,
        tenant.organizationId,
        environmentApprovalId,
        'rejected',
        null,
        900,
      ),
    ).resolves.toBeUndefined();
    await database.db
      .update(environments)
      .set({ status: 'active', updatedAt: new Date() })
      .where(
        and(
          eq(environments.organizationId, tenant.organizationId),
          eq(environments.id, tenant.environmentId),
        ),
      );
  });

  it('authenticates before polling rate consumption and applies a separate durable bucket', async () => {
    const tenant = await createTenant('poll-rate');
    const created = await createApproval(tenant);
    const approvalId = created.response.approval!.approvalRequestId;
    await expect(
      getAgentApprovalStatus(database, 'malformed-token', approvalId, {
        maximumRequests: 1,
        windowSeconds: 60,
      }),
    ).resolves.toEqual({ status: 'unauthenticated' });
    const [before] = await database.db
      .select({ value: count() })
      .from(agentApprovalStatusRateLimits)
      .where(eq(agentApprovalStatusRateLimits.organizationId, tenant.organizationId));
    expect(before?.value).toBe(0);
    await expect(
      getAgentApprovalStatus(database, tenant.rawCredential, approvalId, {
        maximumRequests: 1,
        windowSeconds: 60,
      }),
    ).resolves.toMatchObject({ status: 'found' });
    await expect(
      getAgentApprovalStatus(database, tenant.rawCredential, approvalId, {
        maximumRequests: 1,
        windowSeconds: 60,
      }),
    ).resolves.toMatchObject({ status: 'rate_limited' });
    const [authorizationBucket] = await database.db
      .select({ value: count() })
      .from(agentAuthorizationRateLimits)
      .where(eq(agentAuthorizationRateLimits.organizationId, tenant.organizationId));
    expect(authorizationBucket?.value).toBe(1);
  });

  it('revalidates rotated, revoked, expired, and disabled credential state for polling', async () => {
    const tenant = await createTenant('poll-state');
    const created = await createApproval(tenant);
    const approvalId = created.response.approval!.approvalRequestId;
    const rotated = await issueAgentCredential(
      database,
      tenant.context,
      tenant.organizationId,
      { agentId: tenant.agentId, expiresAt: null, label: 'Rotated Phase 6 poll credential' },
      `phase6-poll-rotate-${randomUUID()}`,
    );
    await expect(
      getAgentApprovalStatus(database, rotated.rawToken, approvalId, approvalRate),
    ).resolves.toMatchObject({ response: { status: 'pending' }, status: 'found' });
    await revokeAgentCredential(
      database,
      tenant.context,
      tenant.organizationId,
      tenant.agentId,
      rotated.credential.id,
      `phase6-poll-revoke-${randomUUID()}`,
    );
    const [bucketBeforeRevoked] = await database.db
      .select({ value: count() })
      .from(agentApprovalStatusRateLimits)
      .where(eq(agentApprovalStatusRateLimits.credentialId, rotated.credential.id));
    await expect(
      getAgentApprovalStatus(database, rotated.rawToken, approvalId, approvalRate),
    ).resolves.toEqual({ status: 'unauthenticated' });
    const [bucketAfterRevoked] = await database.db
      .select({ value: count() })
      .from(agentApprovalStatusRateLimits)
      .where(eq(agentApprovalStatusRateLimits.credentialId, rotated.credential.id));
    expect(bucketAfterRevoked?.value).toBe(bucketBeforeRevoked?.value);

    const expiresAt = new Date(Date.now() + 500);
    const expiring = await issueAgentCredential(
      database,
      tenant.context,
      tenant.organizationId,
      { agentId: tenant.agentId, expiresAt, label: 'Expiring Phase 6 poll credential' },
      `phase6-poll-expiring-${randomUUID()}`,
    );
    while (Date.now() <= expiresAt.getTime()) await delay(20);
    await expect(
      getAgentApprovalStatus(database, expiring.rawToken, approvalId, approvalRate),
    ).resolves.toEqual({ status: 'unauthenticated' });
    const [expiredBucket] = await database.db
      .select({ value: count() })
      .from(agentApprovalStatusRateLimits)
      .where(eq(agentApprovalStatusRateLimits.credentialId, expiring.credential.id));
    expect(expiredBucket?.value).toBe(0);
    await expect(
      getAgentApprovalStatus(database, tenant.rawCredential, 'not-a-uuid', approvalRate),
    ).resolves.toEqual({ status: 'invalid_request' });

    await disableAgent(
      database,
      tenant.context,
      tenant.organizationId,
      tenant.agentId,
      `phase6-poll-disable-agent-${randomUUID()}`,
    );
    await expect(
      getAgentApprovalStatus(database, tenant.rawCredential, approvalId, approvalRate),
    ).resolves.toEqual({ status: 'unauthenticated' });

    const environmentTenant = await createTenant('poll-env');
    const environmentApproval = await createApproval(environmentTenant);
    await updateOrganizationEnvironmentStatus(
      database,
      environmentTenant.context,
      environmentTenant.organizationId,
      { environmentId: environmentTenant.environmentId, status: 'disabled' },
      `phase6-poll-disable-environment-${randomUUID()}`,
    );
    await expect(
      getAgentApprovalStatus(
        database,
        environmentTenant.rawCredential,
        environmentApproval.response.approval!.approvalRequestId,
        approvalRate,
      ),
    ).resolves.toEqual({ status: 'unauthenticated' });
  });

  it('rolls back polling when a credential expires behind the status-rate lock', async () => {
    const tenant = await createTenant('poll-late-expiry');
    const created = await createApproval(tenant);
    const approvalId = created.response.approval!.approvalRequestId;
    const expiresAt = new Date(Date.now() + 1_500);
    const expiring = await issueAgentCredential(
      database,
      tenant.context,
      tenant.organizationId,
      { agentId: tenant.agentId, expiresAt, label: 'Late polling expiry' },
      `phase6-poll-late-expiry-${randomUUID()}`,
    );
    const clock = await database.pool.query<{ now: Date }>('select clock_timestamp() as now');
    const bucketTime = clock.rows[0]?.now;
    if (bucketTime === undefined) throw new Error('Polling fixture clock is unavailable');
    await database.db.insert(agentApprovalStatusRateLimits).values({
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
        'select credential_id from agent_approval_status_rate_limits where organization_id = $1 and credential_id = $2 for update',
        [tenant.organizationId, expiring.credential.id],
      );
      const pending = getAgentApprovalStatus(database, expiring.rawToken, approvalId, approvalRate);
      let waiting = false;
      for (let attempt = 0; attempt < 120; attempt += 1) {
        const result = await database.pool.query<{ waiting: boolean }>(
          `select exists (
             select 1 from pg_stat_activity
              where datname = current_database()
                and wait_event_type = 'Lock'
                and query like '%from "agent_approval_status_rate_limits"%for update%'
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
      lastUsedAt: Date | null;
      rateCount: number;
      rateRequests: number;
    }>(
      `select
         (select count(*)::int from agent_approval_status_rate_limits where organization_id = $1 and credential_id = $2) as "rateCount",
         (select request_count::int from agent_approval_status_rate_limits where organization_id = $1 and credential_id = $2) as "rateRequests",
         (select last_used_at from agent_credentials where organization_id = $1 and id = $2) as "lastUsedAt"`,
      [tenant.organizationId, expiring.credential.id],
    );
    expect(state.rows[0]).toEqual({ lastUsedAt: null, rateCount: 1, rateRequests: 1 });
  });

  it('serializes concurrent approval and rejection to exactly one resolution', async () => {
    const tenant = await createTenant('resolution-race');
    const created = await createApproval(tenant);
    const approvalId = created.response.approval!.approvalRequestId;
    const blocker = await database.pool.connect();
    let committed = false;
    try {
      await blocker.query('begin');
      await blocker.query('select id from organizations where id = $1 for update', [
        tenant.organizationId,
      ]);
      const attempts = [
        resolveApprovalRequest(
          database,
          tenant.context,
          tenant.organizationId,
          approvalId,
          'approved',
          null,
          900,
        ),
        resolveApprovalRequest(
          database,
          tenant.context,
          tenant.organizationId,
          approvalId,
          'rejected',
          null,
          900,
        ),
      ];
      let blocked = false;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const waiting = await database.pool.query<{ waiting: number }>(
          `select count(*)::int as waiting from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'
              and query like '%from "organizations"%for update%'`,
        );
        if ((waiting.rows[0]?.waiting ?? 0) >= 2) {
          blocked = true;
          break;
        }
        await delay(10);
      }
      expect(blocked).toBe(true);
      await blocker.query('commit');
      committed = true;
      const settled = await Promise.allSettled(attempts);
      expect(settled.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(settled.filter((result) => result.status === 'rejected')).toHaveLength(1);
    } finally {
      if (!committed) await blocker.query('rollback').catch(() => undefined);
      blocker.release();
    }
    const [resolutionCount] = await database.db
      .select({ value: count() })
      .from(approvalResolutions)
      .where(eq(approvalResolutions.approvalRequestId, approvalId));
    expect(resolutionCount?.value).toBe(1);
  });

  it('uses lock barriers for duplicate approval, operational disable, and polling races', async () => {
    const duplicateTenant = await createTenant('double-approve');
    const duplicate = await createApproval(duplicateTenant);
    const duplicateId = duplicate.response.approval!.approvalRequestId;
    const duplicateResults = await raceAtOrganizationLock(duplicateTenant.organizationId, [
      () =>
        resolveApprovalRequest(
          database,
          duplicateTenant.context,
          duplicateTenant.organizationId,
          duplicateId,
          'approved',
          null,
          900,
        ),
      () =>
        resolveApprovalRequest(
          database,
          duplicateTenant.context,
          duplicateTenant.organizationId,
          duplicateId,
          'approved',
          null,
          900,
        ),
    ]);
    expect(duplicateResults.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(duplicateResults.filter((result) => result.status === 'rejected')).toHaveLength(1);

    const agentTenant = await createTenant('approve-disable');
    const agentApproval = await createApproval(agentTenant);
    const agentResults = await raceAtOrganizationLock(agentTenant.organizationId, [
      () =>
        resolveApprovalRequest(
          database,
          agentTenant.context,
          agentTenant.organizationId,
          agentApproval.response.approval!.approvalRequestId,
          'approved',
          null,
          900,
        ),
      () =>
        disableAgent(
          database,
          agentTenant.context,
          agentTenant.organizationId,
          agentTenant.agentId,
          `phase6-disable-race-${randomUUID()}`,
        ),
    ]);
    expect(agentResults[1]?.status).toBe('fulfilled');
    const agentResolution = agentResults[0];
    expect(['fulfilled', 'rejected']).toContain(agentResolution?.status);

    const environmentTenant = await createTenant('approve-env');
    const environmentApproval = await createApproval(environmentTenant);
    const environmentResults = await raceAtOrganizationLock(environmentTenant.organizationId, [
      () =>
        resolveApprovalRequest(
          database,
          environmentTenant.context,
          environmentTenant.organizationId,
          environmentApproval.response.approval!.approvalRequestId,
          'approved',
          null,
          900,
        ),
      () =>
        updateOrganizationEnvironmentStatus(
          database,
          environmentTenant.context,
          environmentTenant.organizationId,
          { environmentId: environmentTenant.environmentId, status: 'disabled' },
          `phase6-environment-race-${randomUUID()}`,
        ),
    ]);
    expect(environmentResults[1]?.status).toBe('fulfilled');
    expect(['fulfilled', 'rejected']).toContain(environmentResults[0]?.status);

    const pollTenant = await createTenant('poll-resolution');
    const pollApproval = await createApproval(pollTenant);
    const pollApprovalId = pollApproval.response.approval!.approvalRequestId;
    const pollResolutionResults = await raceAtOrganizationLock(pollTenant.organizationId, [
      () =>
        getAgentApprovalStatus(database, pollTenant.rawCredential, pollApprovalId, approvalRate),
      () =>
        resolveApprovalRequest(
          database,
          pollTenant.context,
          pollTenant.organizationId,
          pollApprovalId,
          'approved',
          null,
          900,
        ),
    ]);
    expect(pollResolutionResults.every((result) => result.status === 'fulfilled')).toBe(true);
    const polled =
      pollResolutionResults[0]?.status === 'fulfilled'
        ? (pollResolutionResults[0].value as Awaited<ReturnType<typeof getAgentApprovalStatus>>)
        : null;
    expect(polled).toMatchObject({ status: 'found' });
    if (polled?.status === 'found')
      expect(['pending', 'approved']).toContain(polled.response.status);

    const rateTenant = await createTenant('poll-concurrent');
    const rateApproval = await createApproval(rateTenant);
    const rateApprovalId = rateApproval.response.approval!.approvalRequestId;
    const pollResults = await raceAtOrganizationLock(rateTenant.organizationId, [
      () =>
        getAgentApprovalStatus(database, rateTenant.rawCredential, rateApprovalId, {
          maximumRequests: 1,
          windowSeconds: 60,
        }),
      () =>
        getAgentApprovalStatus(database, rateTenant.rawCredential, rateApprovalId, {
          maximumRequests: 1,
          windowSeconds: 60,
        }),
    ]);
    expect(pollResults.every((result) => result.status === 'fulfilled')).toBe(true);
    expect(
      pollResults
        .map((result) =>
          result.status === 'fulfilled'
            ? (result.value as Awaited<ReturnType<typeof getAgentApprovalStatus>>).status
            : 'rejected',
        )
        .sort(),
    ).toEqual(['found', 'rate_limited']);
  });

  it('serializes duplicate rejection and approval versus membership removal', async () => {
    const rejectionTenant = await createTenant('double-reject');
    const rejection = await createApproval(rejectionTenant);
    const rejectionId = rejection.response.approval!.approvalRequestId;
    const rejectionResults = await raceAtOrganizationLock(rejectionTenant.organizationId, [
      () =>
        resolveApprovalRequest(
          database,
          rejectionTenant.context,
          rejectionTenant.organizationId,
          rejectionId,
          'rejected',
          null,
          900,
        ),
      () =>
        resolveApprovalRequest(
          database,
          rejectionTenant.context,
          rejectionTenant.organizationId,
          rejectionId,
          'rejected',
          null,
          900,
        ),
    ]);
    expect(rejectionResults.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(rejectionResults.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const [rejectionResolution] = await database.db
      .select({ outcome: approvalResolutions.outcome })
      .from(approvalResolutions)
      .where(eq(approvalResolutions.approvalRequestId, rejectionId));
    expect(rejectionResolution?.outcome).toBe('rejected');

    const membershipTenant = await createTenant('membership-race');
    const secondaryOwner = await createSecondaryOwner(membershipTenant);
    const membershipApproval = await createApproval(membershipTenant);
    const membershipApprovalId = membershipApproval.response.approval!.approvalRequestId;
    const [actorMembership] = await database.db
      .select({ id: organizationMemberships.id })
      .from(organizationMemberships)
      .where(
        and(
          eq(organizationMemberships.organizationId, membershipTenant.organizationId),
          eq(organizationMemberships.userId, membershipTenant.context.userId),
        ),
      );
    if (actorMembership === undefined) throw new Error('Actor membership missing');
    const membershipResults = await raceAtOrganizationLock(membershipTenant.organizationId, [
      () =>
        resolveApprovalRequest(
          database,
          membershipTenant.context,
          membershipTenant.organizationId,
          membershipApprovalId,
          'approved',
          null,
          900,
        ),
      () =>
        updateOrganizationMemberStatus(
          database,
          secondaryOwner.context,
          membershipTenant.organizationId,
          { membershipId: actorMembership.id, status: 'inactive' },
          `phase6-membership-race-${randomUUID()}`,
        ),
    ]);
    expect(membershipResults[1]?.status).toBe('fulfilled');
    expect(['fulfilled', 'rejected']).toContain(membershipResults[0]?.status);
    const [inactiveMembership] = await database.db
      .select({ status: organizationMemberships.status })
      .from(organizationMemberships)
      .where(eq(organizationMemberships.id, actorMembership.id));
    expect(inactiveMembership?.status).toBe('inactive');
    const [membershipResolutionCount] = await database.db
      .select({ value: count() })
      .from(approvalResolutions)
      .where(eq(approvalResolutions.approvalRequestId, membershipApprovalId));
    expect(membershipResolutionCount?.value).toBe(
      membershipResults[0]?.status === 'fulfilled' ? 1 : 0,
    );
  });

  it('rejects approval when its human session is revoked while waiting on the tenant lock', async () => {
    const tenant = await createTenant('session-race');
    const created = await createApproval(tenant);
    const approvalId = created.response.approval!.approvalRequestId;
    const blocker = await database.pool.connect();
    let committed = false;
    try {
      await blocker.query('begin');
      await blocker.query('select id from organizations where id = $1 for update', [
        tenant.organizationId,
      ]);
      const resolution = resolveApprovalRequest(
        database,
        tenant.context,
        tenant.organizationId,
        approvalId,
        'approved',
        null,
        900,
      );
      let blocked = false;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const waiting = await database.pool.query<{ blocked: boolean }>(
          `select exists (
             select 1 from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock'
                and query like '%from "organizations"%for update%'
           ) as blocked`,
        );
        if (waiting.rows[0]?.blocked === true) {
          blocked = true;
          break;
        }
        await delay(10);
      }
      expect(blocked).toBe(true);
      await database.db
        .update(userSessions)
        .set({ revokedAt: new Date(), revokedReason: 'user_revoked' })
        .where(eq(userSessions.id, tenant.context.sessionId));
      await blocker.query('commit');
      committed = true;
      await expect(resolution).rejects.toMatchObject({ code: 'unauthenticated' });
    } finally {
      if (!committed) await blocker.query('rollback').catch(() => undefined);
      blocker.release();
    }
    const [resolutionCount] = await database.db
      .select({ value: count() })
      .from(approvalResolutions)
      .where(eq(approvalResolutions.approvalRequestId, approvalId));
    expect(resolutionCount?.value).toBe(0);
  });

  it('checks approval and rejection expiry with fresh PostgreSQL time after locking', async () => {
    for (const outcome of ['approved', 'rejected'] as const) {
      const tenant = await createTenant(`expiry-${outcome}`);
      const created = await createApproval(tenant);
      const approvalId = created.response.approval!.approvalRequestId;
      const [row] = await database.db
        .select({ createdAt: approvalRequests.createdAt })
        .from(approvalRequests)
        .where(eq(approvalRequests.id, approvalId));
      if (row === undefined) throw new Error('Approval row missing');
      const expiresAt = new Date(Math.max(Date.now() + 500, row.createdAt.getTime() + 1));
      await database.db
        .update(approvalRequests)
        .set({ pendingExpiresAt: expiresAt })
        .where(eq(approvalRequests.id, approvalId));
      const blocker = await database.pool.connect();
      let committed = false;
      try {
        await blocker.query('begin');
        await blocker.query(
          'select id from approval_requests where organization_id = $1 and id = $2 for update',
          [tenant.organizationId, approvalId],
        );
        const resolution = resolveApprovalRequest(
          database,
          tenant.context,
          tenant.organizationId,
          approvalId,
          outcome,
          null,
          900,
        );
        let blocked = false;
        for (let attempt = 0; attempt < 100; attempt += 1) {
          const waiting = await database.pool.query<{ blocked: boolean }>(
            `select exists (
               select 1 from pg_stat_activity
                where datname = current_database() and wait_event_type = 'Lock'
                  and query like '%from "approval_requests"%for update%'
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
          const current = await database.pool.query<{ expired: boolean }>(
            'select clock_timestamp() >= $1::timestamptz as expired',
            [expiresAt],
          );
          if (current.rows[0]?.expired === true) break;
          await delay(20);
        }
        await blocker.query('commit');
        committed = true;
        await expect(resolution).rejects.toMatchObject({ code: 'conflict' });
      } finally {
        if (!committed) await blocker.query('rollback').catch(() => undefined);
        blocker.release();
      }
      const [resolutionCount] = await database.db
        .select({ value: count() })
        .from(approvalResolutions)
        .where(eq(approvalResolutions.approvalRequestId, approvalId));
      expect(resolutionCount?.value).toBe(0);
    }
  });
});
