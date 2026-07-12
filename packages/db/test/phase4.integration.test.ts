import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { issueSessionToken } from '@bastion/auth';
import { parseDatabaseConfig } from '@bastion/config';
import type { DomainError } from '@bastion/shared';

import {
  activatePolicyVersion,
  agents,
  archivePolicy,
  assertLocalDatabaseUrl,
  auditEvents,
  createAgent,
  createDatabase,
  createDevelopmentSession,
  createOrganization,
  createPolicy,
  createPolicyDraft,
  environments,
  getPolicy,
  getPolicyDraft,
  listAdministrativeActivity,
  listPolicies,
  listPolicyVersions,
  organizationMemberships,
  organizations,
  policies,
  policyVersions,
  publishPolicyVersion,
  reactivatePolicy,
  resolveSession,
  simulatePolicies,
  updatePolicy,
  updatePolicyDraft,
  userSessions,
  users,
  type DatabaseRuntime,
  type SessionContext,
} from '../src/index.js';

const POLICY_DOCUMENT = JSON.stringify({
  rules: [
    {
      conditions: [{ operator: 'gte', path: 'attributes.amount', value: 10000 }],
      effect: 'deny',
      key: 'high-amount-deny',
      match: { actions: ['create'], tools: ['invoice_payment'] },
      reasonCode: 'HIGH_AMOUNT_DENIED',
    },
    {
      conditions: [{ operator: 'gte', path: 'attributes.amount', value: 1000 }],
      effect: 'approval_required',
      key: 'middle-amount-review',
      match: { actions: ['create'], tools: ['invoice_payment'] },
      reasonCode: 'REVIEW_REQUIRED',
    },
    {
      conditions: [{ operator: 'lt', path: 'attributes.amount', value: 1000 }],
      effect: 'allow',
      key: 'low-amount-allow',
      match: { actions: ['create'], tools: ['invoice_payment'] },
      reasonCode: 'LOW_AMOUNT_ALLOWED',
    },
  ],
  schemaVersion: 1,
});

const DENY_POLICY_DOCUMENT = JSON.stringify({
  rules: [
    {
      conditions: [],
      effect: 'deny',
      key: 'deny-all',
      match: { actions: ['create'], tools: ['invoice_payment'] },
      reasonCode: 'DENY_ALL',
    },
  ],
  schemaVersion: 1,
});

describe.sequential('Phase 4 policy foundation', () => {
  let database: DatabaseRuntime;
  const organizationIds: string[] = [];
  const requestIds: string[] = [];
  const sessionIds: string[] = [];
  const userIds: string[] = [];

  function requestId(label: string): string {
    const value = `phase4-${label}-${randomUUID()}`;
    requestIds.push(value);
    return value;
  }

  async function createTenant(label: string): Promise<{
    agentId: string;
    context: SessionContext;
    environmentId: string;
    organizationId: string;
  }> {
    const userId = randomUUID();
    userIds.push(userId);
    const now = new Date();
    const identity = {
      displayName: `Synthetic ${label}`,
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
    const issued = issueSessionToken();
    sessionIds.push(issued.sessionId);
    await createDevelopmentSession(database, identity, issued, requestId('session'));
    const initial = await resolveSession(database, issued.rawToken);
    if (initial === null) throw new Error('Synthetic session failed');
    const created = await createOrganization(
      database,
      initial,
      {
        name: `Policy ${label} ${randomUUID()}`,
        slug: `policy-${label.slice(0, 12)}-${randomUUID()}`,
      },
      requestId('organization'),
    );
    organizationIds.push(created.organizationId);
    const context = await resolveSession(database, issued.rawToken);
    if (context?.activeOrganization === undefined) throw new Error('Synthetic tenant failed');
    const agentId = await createAgent(
      database,
      context,
      created.organizationId,
      {
        description: 'Phase 4 simulation agent',
        displayName: `Policy Agent ${label}`,
        environmentId: created.environmentId,
        key: `policy-agent-${label}`,
      },
      requestId('agent'),
    );
    return {
      agentId,
      context,
      environmentId: created.environmentId,
      organizationId: created.organizationId,
    };
  }

  async function createPublishedPolicy(
    tenant: Awaited<ReturnType<typeof createTenant>>,
    key: string,
    document: string = POLICY_DOCUMENT,
  ): Promise<{ policyId: string; versionId: string }> {
    const policyId = await createPolicy(
      database,
      tenant.context,
      tenant.organizationId,
      {
        description: null,
        displayName: key,
        environmentId: tenant.environmentId,
        key,
      },
      requestId(`${key}-create`),
    );
    const draft = await getPolicyDraft(database, tenant.context, tenant.organizationId, policyId);
    if (draft === null) throw new Error('Initial draft was not created');
    const revision = await updatePolicyDraft(
      database,
      tenant.context,
      tenant.organizationId,
      {
        document,
        expectedRevision: draft.draftRevision,
        policyId,
        versionId: draft.id,
      },
      requestId(`${key}-update`),
    );
    await publishPolicyVersion(
      database,
      tenant.context,
      tenant.organizationId,
      policyId,
      draft.id,
      revision,
      requestId(`${key}-publish`),
    );
    return { policyId, versionId: draft.id };
  }

  async function raceBehindOrganizationLock<T>(
    organizationId: string,
    operations: readonly (() => Promise<T>)[],
  ): Promise<PromiseSettledResult<T>[]> {
    const blocker = await database.pool.connect();
    let committed = false;
    try {
      await blocker.query('begin');
      await blocker.query('select id from organizations where id = $1 for update', [
        organizationId,
      ]);
      const pending = operations.map((operation) => operation());
      await delay(25);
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
    assertLocalDatabaseUrl(config.databaseUrl, 'Integration tests');
    database = createDatabase(config);
  });

  afterAll(async () => {
    if (organizationIds.length > 0) {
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
      await database.db.delete(agents).where(inArray(agents.organizationId, organizationIds));
    }
    if (requestIds.length > 0) {
      await database.db.delete(auditEvents).where(inArray(auditEvents.requestId, requestIds));
    }
    if (sessionIds.length > 0) {
      await database.db.delete(userSessions).where(inArray(userSessions.id, sessionIds));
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

  it('publishes immutable versions and simulates precedence and default deny', async () => {
    const tenant = await createTenant('lifecycle');
    const policyId = await createPolicy(
      database,
      tenant.context,
      tenant.organizationId,
      {
        description: 'Synthetic policy',
        displayName: 'Invoice thresholds',
        environmentId: tenant.environmentId,
        key: 'invoice-thresholds',
      },
      requestId('policy'),
    );
    const [draft] = await listPolicyVersions(
      database,
      tenant.context,
      tenant.organizationId,
      policyId,
    );
    if (draft === undefined) throw new Error('Draft was not created');
    expect(draft).not.toHaveProperty('document');
    await database.db
      .update(policyVersions)
      .set({ documentHash: Buffer.alloc(32, 1) })
      .where(eq(policyVersions.id, draft.id));
    await expect(
      listPolicyVersions(database, tenant.context, tenant.organizationId, policyId),
    ).resolves.toEqual([expect.not.objectContaining({ document: expect.anything() })]);
    await expect(
      getPolicyDraft(database, tenant.context, tenant.organizationId, policyId),
    ).rejects.toThrow('Policy document integrity check failed');
    const revision = await updatePolicyDraft(
      database,
      tenant.context,
      tenant.organizationId,
      { document: POLICY_DOCUMENT, expectedRevision: 1, policyId, versionId: draft.id },
      requestId('draft'),
    );
    expect(revision).toBe(2);
    await publishPolicyVersion(
      database,
      tenant.context,
      tenant.organizationId,
      policyId,
      draft.id,
      revision,
      requestId('publish'),
    );

    for (const [amount, effect] of [
      [999, 'allow'],
      [1000, 'approval_required'],
      [10000, 'deny'],
    ] as const) {
      await expect(
        simulatePolicies(database, tenant.context, tenant.organizationId, {
          action: 'create',
          agentId: tenant.agentId,
          attributes: JSON.stringify({ amount }),
          environmentId: tenant.environmentId,
          tool: 'invoice_payment',
        }),
      ).resolves.toMatchObject({ defaulted: false, effect });
    }
    await expect(
      simulatePolicies(database, tenant.context, tenant.organizationId, {
        action: 'unknown',
        agentId: tenant.agentId,
        attributes: '{}',
        environmentId: tenant.environmentId,
        tool: 'invoice_payment',
      }),
    ).resolves.toMatchObject({ defaulted: true, effect: 'deny' });
    await expect(
      updatePolicyDraft(
        database,
        tenant.context,
        tenant.organizationId,
        { document: POLICY_DOCUMENT, expectedRevision: revision, policyId, versionId: draft.id },
        requestId('immutable'),
      ),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
  });

  it('rejects stale concurrent draft saves without false success events', async () => {
    const tenant = await createTenant('concurrency');
    const policyId = await createPolicy(
      database,
      tenant.context,
      tenant.organizationId,
      {
        description: null,
        displayName: 'Concurrent policy',
        environmentId: tenant.environmentId,
        key: 'concurrent-policy',
      },
      requestId('concurrent-policy'),
    );
    const [draft] = await listPolicyVersions(
      database,
      tenant.context,
      tenant.organizationId,
      policyId,
    );
    if (draft === undefined) throw new Error('Draft was not created');
    const firstRequest = requestId('concurrent-first');
    const secondRequest = requestId('concurrent-second');
    const results = await Promise.allSettled([
      updatePolicyDraft(
        database,
        tenant.context,
        tenant.organizationId,
        { document: POLICY_DOCUMENT, expectedRevision: 1, policyId, versionId: draft.id },
        firstRequest,
      ),
      updatePolicyDraft(
        database,
        tenant.context,
        tenant.organizationId,
        { document: POLICY_DOCUMENT, expectedRevision: 1, policyId, versionId: draft.id },
        secondRequest,
      ),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result) => result.status === 'rejected');
    expect(rejected?.status === 'rejected' ? rejected.reason : undefined).toMatchObject({
      code: 'stale_revision',
    });
    const audit = await database.db
      .select()
      .from(auditEvents)
      .where(inArray(auditEvents.requestId, [firstRequest, secondRequest]));
    expect(audit).toHaveLength(1);
    expect(audit[0]?.eventType).toBe('policy.draft_updated');
  });

  it('enforces tenant scope and preserves published history through archive and activation', async () => {
    const tenantA = await createTenant('tenant-a');
    const tenantB = await createTenant('tenant-b');
    const policyA = await createPolicy(
      database,
      tenantA.context,
      tenantA.organizationId,
      {
        description: null,
        displayName: 'Tenant A policy',
        environmentId: tenantA.environmentId,
        key: 'shared-policy-key',
      },
      requestId('tenant-a-policy'),
    );
    const policyB = await createPolicy(
      database,
      tenantB.context,
      tenantB.organizationId,
      {
        description: null,
        displayName: 'Tenant B policy',
        environmentId: tenantB.environmentId,
        key: 'shared-policy-key',
      },
      requestId('tenant-b-policy'),
    );
    const draftB = await getPolicyDraft(database, tenantB.context, tenantB.organizationId, policyB);
    if (draftB === null) throw new Error('Tenant B draft was not created');
    await expect(
      getPolicy(database, tenantA.context, tenantA.organizationId, policyB),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    await expect(
      getPolicy(database, tenantA.context, tenantB.organizationId, policyB),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    await expect(listPolicies(database, tenantA.context, tenantA.organizationId)).resolves.toEqual([
      expect.objectContaining({ id: policyA }),
    ]);
    await expect(
      updatePolicy(
        database,
        tenantA.context,
        tenantA.organizationId,
        { description: null, displayName: 'Cross tenant', policyId: policyB },
        requestId('cross-tenant-update'),
      ),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    await expect(
      createPolicyDraft(
        database,
        tenantA.context,
        tenantA.organizationId,
        policyB,
        requestId('cross-tenant-draft-create'),
      ),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    await expect(
      updatePolicyDraft(
        database,
        tenantA.context,
        tenantA.organizationId,
        {
          document: POLICY_DOCUMENT,
          expectedRevision: draftB.draftRevision,
          policyId: policyB,
          versionId: draftB.id,
        },
        requestId('cross-tenant-draft-update'),
      ),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    await expect(
      publishPolicyVersion(
        database,
        tenantA.context,
        tenantA.organizationId,
        policyB,
        draftB.id,
        draftB.draftRevision,
        requestId('cross-tenant-publish'),
      ),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    await expect(
      activatePolicyVersion(
        database,
        tenantA.context,
        tenantA.organizationId,
        policyB,
        draftB.id,
        requestId('cross-tenant-activate'),
      ),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    await expect(
      archivePolicy(
        database,
        tenantA.context,
        tenantA.organizationId,
        policyB,
        requestId('cross-tenant-archive'),
      ),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    await expect(
      reactivatePolicy(
        database,
        tenantA.context,
        tenantA.organizationId,
        policyB,
        requestId('cross-tenant-reactivate'),
      ),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    await expect(
      listPolicyVersions(database, tenantA.context, tenantA.organizationId, policyB),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    await expect(
      getPolicyDraft(database, tenantA.context, tenantA.organizationId, policyB),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    await expect(
      simulatePolicies(database, tenantA.context, tenantA.organizationId, {
        action: 'create',
        agentId: tenantB.agentId,
        attributes: '{}',
        environmentId: tenantB.environmentId,
        tool: 'invoice_payment',
      }),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    await expect(
      listAdministrativeActivity(database, tenantA.context, tenantB.organizationId, 1),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);

    const [draft] = await listPolicyVersions(
      database,
      tenantA.context,
      tenantA.organizationId,
      policyA,
    );
    if (draft === undefined) throw new Error('Draft was not created');
    const revision = await updatePolicyDraft(
      database,
      tenantA.context,
      tenantA.organizationId,
      { document: POLICY_DOCUMENT, expectedRevision: 1, policyId: policyA, versionId: draft.id },
      requestId('tenant-a-draft'),
    );
    await publishPolicyVersion(
      database,
      tenantA.context,
      tenantA.organizationId,
      policyA,
      draft.id,
      revision,
      requestId('tenant-a-publish'),
    );
    const nextDraftId = await createPolicyDraft(
      database,
      tenantA.context,
      tenantA.organizationId,
      policyA,
      requestId('tenant-a-new-draft'),
    );
    await expect(
      activatePolicyVersion(
        database,
        tenantA.context,
        tenantA.organizationId,
        policyA,
        nextDraftId,
        requestId('activate-draft'),
      ),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    await archivePolicy(
      database,
      tenantA.context,
      tenantA.organizationId,
      policyA,
      requestId('archive'),
    );
    await expect(
      getPolicyDraft(database, tenantA.context, tenantA.organizationId, policyA),
    ).resolves.toMatchObject({ id: nextDraftId });
    await reactivatePolicy(
      database,
      tenantA.context,
      tenantA.organizationId,
      policyA,
      requestId('reactivate'),
    );
    await activatePolicyVersion(
      database,
      tenantA.context,
      tenantA.organizationId,
      policyA,
      draft.id,
      requestId('reactivate-version'),
    );
    const [stored] = await database.db.select().from(policies).where(eq(policies.id, policyA));
    expect(stored).toMatchObject({ activeVersionId: draft.id, status: 'active' });
  });

  it('serializes concurrent draft creation with one safe conflict and one audit event', async () => {
    const tenant = await createTenant('draft-create-race');
    const published = await createPublishedPolicy(tenant, 'draft-create-race');
    const firstRequest = requestId('draft-create-first');
    const secondRequest = requestId('draft-create-second');
    const results = await raceBehindOrganizationLock(tenant.organizationId, [
      () =>
        createPolicyDraft(
          database,
          tenant.context,
          tenant.organizationId,
          published.policyId,
          firstRequest,
        ),
      () =>
        createPolicyDraft(
          database,
          tenant.context,
          tenant.organizationId,
          published.policyId,
          secondRequest,
        ),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result) => result.status === 'rejected');
    expect(rejected?.status === 'rejected' ? rejected.reason : undefined).toMatchObject({
      code: 'conflict',
    });
    const drafts = await database.db
      .select()
      .from(policyVersions)
      .where(
        and(
          eq(policyVersions.organizationId, tenant.organizationId),
          eq(policyVersions.policyId, published.policyId),
          eq(policyVersions.status, 'draft'),
        ),
      );
    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.document).toEqual(JSON.parse(POLICY_DOCUMENT));
    const audit = await database.db
      .select()
      .from(auditEvents)
      .where(inArray(auditEvents.requestId, [firstRequest, secondRequest]));
    expect(audit.map((event) => event.eventType)).toEqual(['policy.draft_created']);
  });

  it('allows only one concurrent publication of the same draft', async () => {
    const tenant = await createTenant('publish-race');
    const published = await createPublishedPolicy(tenant, 'publish-race');
    const versionId = await createPolicyDraft(
      database,
      tenant.context,
      tenant.organizationId,
      published.policyId,
      requestId('publish-race-draft'),
    );
    const revision = await updatePolicyDraft(
      database,
      tenant.context,
      tenant.organizationId,
      {
        document: DENY_POLICY_DOCUMENT,
        expectedRevision: 1,
        policyId: published.policyId,
        versionId,
      },
      requestId('publish-race-update'),
    );
    const firstRequest = requestId('publish-race-first');
    const secondRequest = requestId('publish-race-second');
    const results = await raceBehindOrganizationLock(tenant.organizationId, [
      () =>
        publishPolicyVersion(
          database,
          tenant.context,
          tenant.organizationId,
          published.policyId,
          versionId,
          revision,
          firstRequest,
        ),
      () =>
        publishPolicyVersion(
          database,
          tenant.context,
          tenant.organizationId,
          published.policyId,
          versionId,
          revision,
          secondRequest,
        ),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result) => result.status === 'rejected');
    expect(rejected?.status === 'rejected' ? rejected.reason : undefined).toMatchObject({
      code: 'not_found',
    });
    await expect(
      getPolicy(database, tenant.context, tenant.organizationId, published.policyId),
    ).resolves.toMatchObject({
      activeVersionId: versionId,
    });
    const [version] = await database.db
      .select()
      .from(policyVersions)
      .where(eq(policyVersions.id, versionId));
    expect(version).toMatchObject({ status: 'published' });
    const audit = await database.db
      .select()
      .from(auditEvents)
      .where(inArray(auditEvents.requestId, [firstRequest, secondRequest]));
    expect(audit.filter((event) => event.eventType === 'policy.version_published')).toHaveLength(1);
    expect(audit.filter((event) => event.eventType === 'policy.version_activated')).toHaveLength(1);
  });

  it('keeps publish-versus-archive state coherent and excludes the archived policy', async () => {
    const tenant = await createTenant('publish-archive-race');
    const published = await createPublishedPolicy(tenant, 'publish-archive-race');
    const versionId = await createPolicyDraft(
      database,
      tenant.context,
      tenant.organizationId,
      published.policyId,
      requestId('publish-archive-draft'),
    );
    const revision = await updatePolicyDraft(
      database,
      tenant.context,
      tenant.organizationId,
      {
        document: DENY_POLICY_DOCUMENT,
        expectedRevision: 1,
        policyId: published.policyId,
        versionId,
      },
      requestId('publish-archive-update'),
    );
    const publishRequest = requestId('publish-archive-publish');
    const archiveRequest = requestId('publish-archive-archive');
    const results = await raceBehindOrganizationLock(tenant.organizationId, [
      () =>
        publishPolicyVersion(
          database,
          tenant.context,
          tenant.organizationId,
          published.policyId,
          versionId,
          revision,
          publishRequest,
        ),
      () =>
        archivePolicy(
          database,
          tenant.context,
          tenant.organizationId,
          published.policyId,
          archiveRequest,
        ),
    ]);
    expect(results[1]?.status).toBe('fulfilled');
    const policy = await getPolicy(
      database,
      tenant.context,
      tenant.organizationId,
      published.policyId,
    );
    expect(policy.status).toBe('archived');
    expect([published.versionId, versionId]).toContain(policy.activeVersionId);
    const active = await database.db
      .select()
      .from(policyVersions)
      .where(eq(policyVersions.id, policy.activeVersionId!));
    expect(active[0]?.status).toBe('published');
    await expect(
      simulatePolicies(database, tenant.context, tenant.organizationId, {
        action: 'create',
        agentId: tenant.agentId,
        attributes: '{}',
        environmentId: tenant.environmentId,
        tool: 'invoice_payment',
      }),
    ).resolves.toMatchObject({ defaulted: true, effect: 'deny' });
    const audit = await database.db
      .select()
      .from(auditEvents)
      .where(inArray(auditEvents.requestId, [publishRequest, archiveRequest]));
    expect(audit.filter((event) => event.eventType === 'policy.archived')).toHaveLength(1);
    expect(audit.filter((event) => event.eventType === 'policy.version_published')).toHaveLength(
      results[0]?.status === 'fulfilled' ? 1 : 0,
    );
    expect(audit.filter((event) => event.eventType === 'policy.version_activated')).toHaveLength(
      results[0]?.status === 'fulfilled' ? 1 : 0,
    );
  });

  it('serializes publication against older-version activation', async () => {
    const tenant = await createTenant('publish-activate-race');
    const first = await createPublishedPolicy(tenant, 'publish-activate-race');
    const nextId = await createPolicyDraft(
      database,
      tenant.context,
      tenant.organizationId,
      first.policyId,
      requestId('publish-activate-next'),
    );
    const nextRevision = await updatePolicyDraft(
      database,
      tenant.context,
      tenant.organizationId,
      {
        document: DENY_POLICY_DOCUMENT,
        expectedRevision: 1,
        policyId: first.policyId,
        versionId: nextId,
      },
      requestId('publish-activate-update'),
    );
    const publishRequest = requestId('publish-activate-publish');
    const activateRequest = requestId('publish-activate-old');
    const results = await raceBehindOrganizationLock(tenant.organizationId, [
      () =>
        publishPolicyVersion(
          database,
          tenant.context,
          tenant.organizationId,
          first.policyId,
          nextId,
          nextRevision,
          publishRequest,
        ),
      () =>
        activatePolicyVersion(
          database,
          tenant.context,
          tenant.organizationId,
          first.policyId,
          first.versionId,
          activateRequest,
        ),
    ]);
    expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
    const policy = await getPolicy(database, tenant.context, tenant.organizationId, first.policyId);
    expect([first.versionId, nextId]).toContain(policy.activeVersionId);
    const [active] = await database.db
      .select()
      .from(policyVersions)
      .where(eq(policyVersions.id, policy.activeVersionId!));
    expect(active?.status).toBe('published');
    const audit = await database.db
      .select()
      .from(auditEvents)
      .where(inArray(auditEvents.requestId, [publishRequest, activateRequest]));
    expect(audit.every((event) => event.outcome === 'success')).toBe(true);
  });

  it('serializes duplicate policy creation to one policy, draft, and audit event', async () => {
    const tenant = await createTenant('duplicate-policy-race');
    const firstRequest = requestId('duplicate-policy-first');
    const secondRequest = requestId('duplicate-policy-second');
    const input = {
      description: null,
      displayName: 'Duplicate policy race',
      environmentId: tenant.environmentId,
      key: 'duplicate-policy-race',
    };
    const results = await raceBehindOrganizationLock(tenant.organizationId, [
      () => createPolicy(database, tenant.context, tenant.organizationId, input, firstRequest),
      () => createPolicy(database, tenant.context, tenant.organizationId, input, secondRequest),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result) => result.status === 'rejected');
    expect(rejected?.status === 'rejected' ? rejected.reason : undefined).toMatchObject({
      code: 'conflict',
    });
    const matching = await database.db
      .select()
      .from(policies)
      .where(
        and(
          eq(policies.organizationId, tenant.organizationId),
          eq(policies.environmentId, tenant.environmentId),
          eq(policies.key, input.key),
        ),
      );
    expect(matching).toHaveLength(1);
    const drafts = await database.db
      .select()
      .from(policyVersions)
      .where(eq(policyVersions.policyId, matching[0]!.id));
    expect(drafts).toHaveLength(1);
    const audit = await database.db
      .select()
      .from(auditEvents)
      .where(inArray(auditEvents.requestId, [firstRequest, secondRequest]));
    expect(audit.map((event) => event.eventType)).toEqual(['policy.created']);
  });

  it('simulation racing publication observes one complete committed version', async () => {
    const tenant = await createTenant('simulation-publish-race');
    const first = await createPublishedPolicy(
      tenant,
      'simulation-publish-race',
      JSON.stringify({
        rules: [
          {
            conditions: [],
            effect: 'allow',
            key: 'allow-all',
            match: { actions: ['create'], tools: ['invoice_payment'] },
            reasonCode: 'ALLOW_ALL',
          },
        ],
        schemaVersion: 1,
      }),
    );
    const nextId = await createPolicyDraft(
      database,
      tenant.context,
      tenant.organizationId,
      first.policyId,
      requestId('simulation-publish-draft'),
    );
    const revision = await updatePolicyDraft(
      database,
      tenant.context,
      tenant.organizationId,
      {
        document: DENY_POLICY_DOCUMENT,
        expectedRevision: 1,
        policyId: first.policyId,
        versionId: nextId,
      },
      requestId('simulation-publish-update'),
    );
    const results = await raceBehindOrganizationLock(tenant.organizationId, [
      async () => {
        await publishPolicyVersion(
          database,
          tenant.context,
          tenant.organizationId,
          first.policyId,
          nextId,
          revision,
          requestId('simulation-publish-publish'),
        );
        return null;
      },
      async () =>
        simulatePolicies(database, tenant.context, tenant.organizationId, {
          action: 'create',
          agentId: tenant.agentId,
          attributes: '{}',
          environmentId: tenant.environmentId,
          tool: 'invoice_payment',
        }),
    ]);
    expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
    const simulation = results[1];
    if (simulation?.status !== 'fulfilled' || simulation.value === null)
      throw new Error('Simulation failed');
    expect(['allow', 'deny']).toContain(simulation.value.effect);
    expect(new Set(simulation.value.matchedRules.map((rule) => rule.policyVersion)).size).toBe(1);
    expect(simulation.value.matchedRules[0]?.policyVersion).toBe(
      simulation.value.effect === 'allow' ? 1 : 2,
    );
  });
});
