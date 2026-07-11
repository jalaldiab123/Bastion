import { randomUUID } from 'node:crypto';

import { eq, inArray } from 'drizzle-orm';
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
      { name: `Policy ${label} ${randomUUID()}`, slug: `policy-${label}-${randomUUID()}` },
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
    await expect(
      getPolicyDraft(database, tenant.context, tenant.organizationId, policyId),
    ).resolves.toMatchObject({ document: { schemaVersion: 1 }, id: draft.id });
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
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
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
    await expect(
      getPolicy(database, tenantA.context, tenantA.organizationId, policyB),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    await expect(
      getPolicy(database, tenantA.context, tenantB.organizationId, policyB),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    await expect(listPolicies(database, tenantA.context, tenantA.organizationId)).resolves.toEqual([
      expect.objectContaining({ id: policyA }),
    ]);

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
});
