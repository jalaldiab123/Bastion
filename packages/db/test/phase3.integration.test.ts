import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import { and, count, eq, inArray, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { issueAgentCredentialToken, issueSessionToken } from '@bastion/auth';
import { parseDatabaseConfig } from '@bastion/config';
import type { DomainError, Role } from '@bastion/shared';

import {
  addOrganizationMember,
  agentCredentials,
  agents,
  assertLocalDatabaseUrl,
  auditEvents,
  authenticateAgentCredential,
  createAgent,
  createDatabase,
  createDevelopmentSession,
  createOrganization,
  disableAgent,
  environments,
  getAgent,
  issueAgentCredential,
  listAdministrativeActivity,
  listAgentCredentials,
  listAgents,
  organizationMemberships,
  organizations,
  reactivateAgent,
  resolveSession,
  revokeAgentCredential,
  switchActiveOrganization,
  updateAgent,
  updateOrganizationEnvironmentStatus,
  updateOrganizationMemberStatus,
  users,
  userSessions,
  type DatabaseRuntime,
} from '../src/index.js';

describe.sequential('Phase 3 agent identity foundation', () => {
  let database: DatabaseRuntime;
  const organizationIds: string[] = [];
  const requestIds: string[] = [];
  const sessionIds: string[] = [];
  const userIds: string[] = [];

  function requestId(label: string): string {
    const value = `phase3-${label}-${randomUUID()}`;
    requestIds.push(value);
    return value;
  }

  async function createUser(label: string) {
    const id = randomUUID();
    userIds.push(id);
    const now = new Date();
    const identity = {
      displayName: `Synthetic ${label}`,
      normalizedEmail: `${id}@example.test`,
      provider: 'development',
      subject: id,
      userId: id,
      userStatus: 'active' as const,
    };
    await database.db.insert(users).values({
      createdAt: now,
      displayName: identity.displayName,
      id,
      identityProvider: identity.provider,
      identitySubject: identity.subject,
      normalizedEmail: identity.normalizedEmail,
      status: 'active',
      updatedAt: now,
    });
    return identity;
  }

  async function createSession(identity: Awaited<ReturnType<typeof createUser>>) {
    const issued = issueSessionToken();
    sessionIds.push(issued.sessionId);
    await createDevelopmentSession(database, identity, issued, requestId('session'));
    const context = await resolveSession(database, issued.rawToken);
    if (context === null) throw new Error('Synthetic session creation failed');
    return { context, issued };
  }

  async function createTenant(label: string) {
    const identity = await createUser(`${label} Owner`);
    const session = await createSession(identity);
    const created = await createOrganization(
      database,
      session.context,
      { name: `${label} ${randomUUID()}`, slug: `${label.toLowerCase()}-${randomUUID()}` },
      requestId('organization'),
    );
    organizationIds.push(created.organizationId);
    const context = await resolveSession(database, session.issued.rawToken);
    if (context === null || context.activeOrganization === undefined) {
      throw new Error('Synthetic tenant creation failed');
    }
    return { ...created, context, identity, issued: session.issued };
  }

  async function addActor(
    tenant: Awaited<ReturnType<typeof createTenant>>,
    label: string,
    role: Role,
  ) {
    const identity = await createUser(label);
    const session = await createSession(identity);
    const membershipId = await addOrganizationMember(
      database,
      tenant.context,
      tenant.organizationId,
      { role, userId: identity.userId },
      requestId('membership'),
      true,
    );
    await switchActiveOrganization(
      database,
      session.context,
      tenant.organizationId,
      requestId('switch'),
    );
    const context = await resolveSession(database, session.issued.rawToken);
    if (context === null) throw new Error('Synthetic actor scoping failed');
    return { context, identity, issued: session.issued, membershipId };
  }

  async function registerAgent(
    tenant: Awaited<ReturnType<typeof createTenant>>,
    key = `agent-${randomUUID()}`,
  ) {
    return createAgent(
      database,
      tenant.context,
      tenant.organizationId,
      {
        description: 'Synthetic Phase 3 agent',
        displayName: `Agent ${randomUUID()}`,
        environmentId: tenant.environmentId,
        key,
      },
      requestId('agent'),
    );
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
        .delete(agentCredentials)
        .where(inArray(agentCredentials.organizationId, organizationIds));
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
    if (userIds.length > 0) {
      await database.db.delete(users).where(inArray(users.id, userIds));
    }
    await database.close();
  });

  it('registers immutable tenant/environment-bound agents and denies cross-tenant access', async () => {
    const tenantA = await createTenant('agent-a');
    const tenantB = await createTenant('agent-b');
    const agentA = await registerAgent(tenantA);
    const agentB = await registerAgent(tenantB);
    const credentialB = await issueAgentCredential(
      database,
      tenantB.context,
      tenantB.organizationId,
      { agentId: agentB, expiresAt: null, label: 'Tenant B credential' },
      requestId('tenant-b-credential'),
    );

    await expect(
      listAgents(database, tenantA.context, tenantA.organizationId),
    ).resolves.toHaveLength(1);
    await expect(
      getAgent(database, tenantA.context, tenantA.organizationId, agentA),
    ).resolves.toMatchObject({
      environmentId: tenantA.environmentId,
      id: agentA,
      status: 'active',
    });
    await expect(
      getAgent(database, tenantA.context, tenantA.organizationId, agentB),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    await expect(
      getAgent(database, tenantA.context, tenantB.organizationId, agentB),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    await expect(
      updateAgent(
        database,
        tenantA.context,
        tenantA.organizationId,
        { agentId: agentB, description: null, displayName: 'Cross tenant' },
        requestId('cross-update'),
      ),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    await expect(
      listAgentCredentials(database, tenantA.context, tenantA.organizationId, agentB),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    await expect(
      issueAgentCredential(
        database,
        tenantA.context,
        tenantA.organizationId,
        { agentId: agentB, expiresAt: null, label: 'Cross tenant' },
        requestId('cross-issue'),
      ),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    await expect(
      revokeAgentCredential(
        database,
        tenantA.context,
        tenantA.organizationId,
        agentB,
        credentialB.credential.id,
        requestId('cross-revoke'),
      ),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);

    const [stored] = await database.db.select().from(agents).where(eq(agents.id, agentA));
    expect(stored).toMatchObject({
      environmentId: tenantA.environmentId,
      organizationId: tenantA.organizationId,
    });

    const inconsistent = issueAgentCredentialToken();
    const constraintNow = new Date();
    await expect(
      database.db.insert(agentCredentials).values({
        agentId: agentB,
        createdAt: constraintNow,
        createdByUserId: tenantA.identity.userId,
        expiresAt: null,
        id: inconsistent.credentialId,
        label: 'Rejected ownership mismatch',
        lastUsedAt: null,
        organizationId: tenantA.organizationId,
        publicPrefix: inconsistent.publicPrefix,
        revokedAt: null,
        revokedByUserId: null,
        verifier: inconsistent.verifier,
        verifierVersion: 1,
      }),
    ).rejects.toBeDefined();
  });

  it('issues once, authenticates, throttles use metadata, and never persists plaintext', async () => {
    const tenant = await createTenant('credential-lifecycle');
    const agentId = await registerAgent(tenant);
    const now = new Date('2026-07-11T08:00:00.000Z');
    const issued = await issueAgentCredential(
      database,
      tenant.context,
      tenant.organizationId,
      { agentId, expiresAt: null, label: 'Primary synthetic credential' },
      requestId('credential-issue'),
      now,
    );

    const [stored] = await database.db
      .select()
      .from(agentCredentials)
      .where(eq(agentCredentials.id, issued.credential.id));
    expect(stored?.verifier).toHaveLength(32);
    expect(JSON.stringify(stored)).not.toContain(issued.rawToken);
    expect(
      await listAgentCredentials(database, tenant.context, tenant.organizationId, agentId),
    ).toEqual([issued.credential]);

    const authenticated = await authenticateAgentCredential(database, issued.rawToken);
    expect(authenticated).toMatchObject({
      authenticated: true,
      context: {
        agentId,
        credentialId: issued.credential.id,
        environmentId: tenant.environmentId,
        organizationId: tenant.organizationId,
      },
    });
    const [firstUse] = await database.db
      .select({ lastUsedAt: agentCredentials.lastUsedAt })
      .from(agentCredentials)
      .where(eq(agentCredentials.id, issued.credential.id));
    expect(firstUse?.lastUsedAt).toBeInstanceOf(Date);

    await authenticateAgentCredential(database, issued.rawToken);
    const [throttled] = await database.db
      .select({ lastUsedAt: agentCredentials.lastUsedAt })
      .from(agentCredentials)
      .where(eq(agentCredentials.id, issued.credential.id));
    expect(throttled?.lastUsedAt).toEqual(firstUse?.lastUsedAt);

    const tokenParts = issued.rawToken.split('.');
    const secret = tokenParts[2] ?? '';
    const alteredFirstCharacter = secret.startsWith('a') ? 'b' : 'a';
    const invalidToken = `${tokenParts[0]}.${tokenParts[1]}.${alteredFirstCharacter}${secret.slice(1)}`;
    await expect(authenticateAgentCredential(database, invalidToken)).resolves.toMatchObject({
      authenticated: false,
      reason: 'invalid_credential',
    });
    const [failedUse] = await database.db
      .select({ lastUsedAt: agentCredentials.lastUsedAt })
      .from(agentCredentials)
      .where(eq(agentCredentials.id, issued.credential.id));
    expect(failedUse?.lastUsedAt).toEqual(firstUse?.lastUsedAt);

    const staleLastUsedAt = new Date(Date.now() - 360_000);
    await database.db
      .update(agentCredentials)
      .set({ lastUsedAt: staleLastUsedAt })
      .where(eq(agentCredentials.id, issued.credential.id));
    await authenticateAgentCredential(database, issued.rawToken);
    const [touched] = await database.db
      .select({ lastUsedAt: agentCredentials.lastUsedAt })
      .from(agentCredentials)
      .where(eq(agentCredentials.id, issued.credential.id));
    expect(touched?.lastUsedAt).not.toBeNull();
    expect(touched?.lastUsedAt?.getTime()).toBeGreaterThan(staleLastUsedAt.getTime());

    const nonexistent = issueAgentCredentialToken();
    await expect(authenticateAgentCredential(database, nonexistent.rawToken)).resolves.toEqual({
      authenticated: false,
      reason: 'invalid_credential',
    });
  });

  it('rechecks the locked verifier and handles concurrent first use without lock upgrades', async () => {
    const tenant = await createTenant('transactional-verifier');
    const agentId = await registerAgent(tenant);
    const now = new Date('2026-07-11T09:00:00.000Z');
    const issued = await issueAgentCredential(
      database,
      tenant.context,
      tenant.organizationId,
      { agentId, expiresAt: null, label: 'Transactional verifier' },
      requestId('transactional-verifier'),
      now,
    );

    const blocker = await database.pool.connect();
    try {
      await blocker.query('begin');
      await blocker.query('select id from organizations where id = $1 for update', [
        tenant.organizationId,
      ]);
      const authentication = authenticateAgentCredential(database, issued.rawToken);

      let blocked = false;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const result = await database.pool.query<{ blocked: boolean }>(
          `select exists (
             select 1
             from pg_stat_activity
             where datname = current_database()
               and wait_event_type = 'Lock'
               and query like '%from "organizations"%for share%'
           ) as blocked`,
        );
        if (result.rows[0]?.blocked === true) {
          blocked = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(blocked).toBe(true);

      const replacement = issueAgentCredentialToken();
      await blocker.query('update agent_credentials set verifier = $1 where id = $2', [
        replacement.verifier,
        issued.credential.id,
      ]);
      await blocker.query('commit');
      await expect(authentication).resolves.toMatchObject({ authenticated: false });
    } finally {
      await blocker.query('rollback').catch(() => undefined);
      blocker.release();
    }

    const concurrent = await issueAgentCredential(
      database,
      tenant.context,
      tenant.organizationId,
      { agentId, expiresAt: null, label: 'Concurrent first use' },
      requestId('concurrent-first-use'),
      now,
    );
    const results = await Promise.all(
      Array.from({ length: 4 }, () => authenticateAgentCredential(database, concurrent.rawToken)),
    );
    expect(results.every((result) => result.authenticated)).toBe(true);
  });

  it('rejects a whoami credential that expires while waiting for the organization lock', async () => {
    const tenant = await createTenant('whoami-late-expiry');
    const agentId = await registerAgent(tenant);
    const issued = await issueAgentCredential(
      database,
      tenant.context,
      tenant.organizationId,
      { agentId, expiresAt: null, label: 'Late expiry credential' },
      requestId('late-expiry-credential'),
    );
    const expiration = await database.pool.query<{ expiresAt: Date }>(
      `update agent_credentials
          set expires_at = clock_timestamp() + interval '1200 milliseconds', last_used_at = null
        where organization_id = $1 and id = $2
      returning expires_at as "expiresAt"`,
      [tenant.organizationId, issued.credential.id],
    );
    const expiresAt = expiration.rows[0]?.expiresAt;
    if (expiresAt === undefined) throw new Error('Late-expiry fixture is unavailable');
    const blocker = await database.pool.connect();
    try {
      await blocker.query('begin');
      await blocker.query('select id from organizations where id = $1 for update', [
        tenant.organizationId,
      ]);
      const pending = authenticateAgentCredential(database, issued.rawToken);
      let waiting = false;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const result = await database.pool.query<{ waiting: boolean }>(
          `select exists (
             select 1 from pg_stat_activity
              where datname = current_database()
                and wait_event_type = 'Lock'
                and query like '%from "organizations"%for share%'
           ) as waiting`,
        );
        if (result.rows[0]?.waiting === true) {
          waiting = true;
          break;
        }
        await delay(10);
      }
      expect(waiting).toBe(true);
      let expired = false;
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const clock = await database.pool.query<{ expired: boolean }>(
          'select clock_timestamp() >= $1::timestamptz as expired',
          [expiresAt],
        );
        if (clock.rows[0]?.expired === true) {
          expired = true;
          break;
        }
        await delay(10);
      }
      expect(expired).toBe(true);
      await blocker.query('commit');
      await expect(pending).resolves.toEqual({
        authenticated: false,
        reason: 'invalid_credential',
      });
      const [stored] = await database.db
        .select({ lastUsedAt: agentCredentials.lastUsedAt })
        .from(agentCredentials)
        .where(eq(agentCredentials.id, issued.credential.id));
      expect(stored?.lastUsedAt).toBeNull();
    } finally {
      await blocker.query('rollback').catch(() => undefined);
      blocker.release();
    }
  });

  it('supports rotation, individual revocation, disable revocation, and safe reactivation', async () => {
    const tenant = await createTenant('rotation');
    const agentId = await registerAgent(tenant);
    const first = await issueAgentCredential(
      database,
      tenant.context,
      tenant.organizationId,
      { agentId, expiresAt: null, label: 'First' },
      requestId('first'),
    );
    const second = await issueAgentCredential(
      database,
      tenant.context,
      tenant.organizationId,
      { agentId, expiresAt: null, label: 'Second' },
      requestId('second'),
    );
    await revokeAgentCredential(
      database,
      tenant.context,
      tenant.organizationId,
      agentId,
      first.credential.id,
      requestId('revoke-first'),
    );
    await expect(authenticateAgentCredential(database, first.rawToken)).resolves.toMatchObject({
      authenticated: false,
    });
    await expect(authenticateAgentCredential(database, second.rawToken)).resolves.toMatchObject({
      authenticated: true,
    });

    await disableAgent(
      database,
      tenant.context,
      tenant.organizationId,
      agentId,
      requestId('disable'),
    );
    await expect(authenticateAgentCredential(database, second.rawToken)).resolves.toMatchObject({
      authenticated: false,
    });
    const [secondStored] = await database.db
      .select({ revokedAt: agentCredentials.revokedAt })
      .from(agentCredentials)
      .where(eq(agentCredentials.id, second.credential.id));
    expect(secondStored?.revokedAt).toBeInstanceOf(Date);

    await reactivateAgent(
      database,
      tenant.context,
      tenant.organizationId,
      agentId,
      requestId('reactivate'),
    );
    await expect(authenticateAgentCredential(database, first.rawToken)).resolves.toMatchObject({
      authenticated: false,
    });
    await expect(authenticateAgentCredential(database, second.rawToken)).resolves.toMatchObject({
      authenticated: false,
    });

    const replacement = await issueAgentCredential(
      database,
      tenant.context,
      tenant.organizationId,
      { agentId, expiresAt: null, label: 'Replacement' },
      requestId('replacement'),
    );
    await expect(
      authenticateAgentCredential(database, replacement.rawToken),
    ).resolves.toMatchObject({
      authenticated: true,
    });
  });

  it('enforces Phase 3 permissions using current database role and state', async () => {
    const tenant = await createTenant('rbac');
    const admin = await addActor(tenant, 'Phase 3 Admin', 'admin');
    const security = await addActor(tenant, 'Phase 3 Security', 'security_admin');
    const operator = await addActor(tenant, 'Phase 3 Operator', 'operator');
    const viewer = await addActor(tenant, 'Phase 3 Viewer', 'viewer');
    const agentId = await registerAgent(tenant);

    for (const actor of [admin, security, operator, viewer]) {
      await expect(
        listAgents(database, actor.context, tenant.organizationId),
      ).resolves.toBeDefined();
    }
    await expect(
      listAgentCredentials(database, security.context, tenant.organizationId, agentId),
    ).resolves.toEqual([]);
    for (const actor of [operator, viewer]) {
      await expect(
        listAgentCredentials(database, actor.context, tenant.organizationId, agentId),
      ).rejects.toMatchObject({ code: 'forbidden' } satisfies Partial<DomainError>);
      await expect(
        createAgent(
          database,
          actor.context,
          tenant.organizationId,
          {
            description: null,
            displayName: 'Denied agent',
            environmentId: tenant.environmentId,
            key: `denied-${randomUUID()}`,
          },
          requestId('denied-create'),
        ),
      ).rejects.toMatchObject({ code: 'forbidden' } satisfies Partial<DomainError>);
    }
    await expect(
      issueAgentCredential(
        database,
        security.context,
        tenant.organizationId,
        { agentId, expiresAt: null, label: 'Denied' },
        requestId('security-issue'),
      ),
    ).rejects.toMatchObject({ code: 'forbidden' } satisfies Partial<DomainError>);

    const issued = await issueAgentCredential(
      database,
      admin.context,
      tenant.organizationId,
      { agentId, expiresAt: null, label: 'Admin issued' },
      requestId('admin-issue'),
    );
    await revokeAgentCredential(
      database,
      security.context,
      tenant.organizationId,
      agentId,
      issued.credential.id,
      requestId('security-revoke'),
    );
    await disableAgent(
      database,
      security.context,
      tenant.organizationId,
      agentId,
      requestId('security-disable'),
    );
    await expect(
      reactivateAgent(
        database,
        security.context,
        tenant.organizationId,
        agentId,
        requestId('security-reactivate'),
      ),
    ).rejects.toMatchObject({ code: 'forbidden' } satisfies Partial<DomainError>);

    await updateOrganizationMemberStatus(
      database,
      tenant.context,
      tenant.organizationId,
      { membershipId: admin.membershipId, status: 'inactive' },
      requestId('disable-admin-membership'),
    );
    await expect(listAgents(database, admin.context, tenant.organizationId)).rejects.toMatchObject({
      code: 'not_found',
    } satisfies Partial<DomainError>);
  });

  it('fails authentication for expired, disabled-environment, and disabled-organization state', async () => {
    const tenant = await createTenant('inactive-scope');
    const agentId = await registerAgent(tenant);
    const now = new Date('2026-07-11T10:00:00.000Z');
    const expiring = await issueAgentCredential(
      database,
      tenant.context,
      tenant.organizationId,
      { agentId, expiresAt: new Date(now.getTime() + 60_000), label: 'Expiring' },
      requestId('expiring'),
      now,
    );
    await expect(authenticateAgentCredential(database, expiring.rawToken)).resolves.toMatchObject({
      authenticated: false,
    });

    const active = await issueAgentCredential(
      database,
      tenant.context,
      tenant.organizationId,
      { agentId, expiresAt: null, label: 'Scope state' },
      requestId('scope-state'),
      now,
    );
    await updateOrganizationEnvironmentStatus(
      database,
      tenant.context,
      tenant.organizationId,
      { environmentId: tenant.environmentId, status: 'disabled' },
      requestId('disable-environment'),
    );
    await expect(authenticateAgentCredential(database, active.rawToken)).resolves.toMatchObject({
      authenticated: false,
    });
    await updateOrganizationEnvironmentStatus(
      database,
      tenant.context,
      tenant.organizationId,
      { environmentId: tenant.environmentId, status: 'active' },
      requestId('enable-environment'),
    );
    await database.db
      .update(organizations)
      .set({ status: 'disabled', updatedAt: now })
      .where(eq(organizations.id, tenant.organizationId));
    await expect(authenticateAgentCredential(database, active.rawToken)).resolves.toMatchObject({
      authenticated: false,
    });
  });

  it('serializes duplicate creation and disable-versus-issuance without active credentials', async () => {
    const tenant = await createTenant('concurrency');
    const sharedKey = `shared-${randomUUID()}`;
    const creations = await Promise.allSettled([
      createAgent(
        database,
        tenant.context,
        tenant.organizationId,
        {
          description: null,
          displayName: 'Concurrent A',
          environmentId: tenant.environmentId,
          key: sharedKey,
        },
        requestId('concurrent-a'),
      ),
      createAgent(
        database,
        tenant.context,
        tenant.organizationId,
        {
          description: null,
          displayName: 'Concurrent B',
          environmentId: tenant.environmentId,
          key: sharedKey,
        },
        requestId('concurrent-b'),
      ),
    ]);
    expect(creations.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(creations.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const agentId = creations.find((result) => result.status === 'fulfilled')?.value;
    if (agentId === undefined) throw new Error('Concurrent agent creation failed unexpectedly');

    await Promise.allSettled([
      issueAgentCredential(
        database,
        tenant.context,
        tenant.organizationId,
        { agentId, expiresAt: null, label: 'Racing issuance' },
        requestId('racing-issue'),
      ),
      disableAgent(
        database,
        tenant.context,
        tenant.organizationId,
        agentId,
        requestId('racing-disable'),
      ),
    ]);
    const [storedAgent] = await database.db
      .select({ status: agents.status })
      .from(agents)
      .where(eq(agents.id, agentId));
    expect(storedAgent?.status).toBe('disabled');
    const [activeCredentials] = await database.db
      .select({ count: count() })
      .from(agentCredentials)
      .where(
        and(
          eq(agentCredentials.organizationId, tenant.organizationId),
          eq(agentCredentials.agentId, agentId),
          isNull(agentCredentials.revokedAt),
        ),
      );
    expect(activeCredentials?.count).toBe(0);
  });

  it('records only committed safe administrative events', async () => {
    const tenant = await createTenant('activity');
    const request = requestId('invalid-agent');
    await expect(
      createAgent(
        database,
        tenant.context,
        tenant.organizationId,
        {
          description: null,
          displayName: 'Invalid environment',
          environmentId: randomUUID(),
          key: `invalid-${randomUUID()}`,
        },
        request,
      ),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    const [falseAudits] = await database.db
      .select({ count: count() })
      .from(auditEvents)
      .where(eq(auditEvents.requestId, request));
    expect(falseAudits?.count).toBe(0);

    const agentId = await registerAgent(tenant);
    const issued = await issueAgentCredential(
      database,
      tenant.context,
      tenant.organizationId,
      { agentId, expiresAt: null, label: 'Activity credential' },
      requestId('activity-credential'),
    );
    const activity = await listAdministrativeActivity(
      database,
      tenant.context,
      tenant.organizationId,
      1,
    );
    expect(activity.items.some((item) => item.eventType === 'agent.created')).toBe(true);
    expect(activity.items.some((item) => item.eventType === 'agent.credential_issued')).toBe(true);
    expect(JSON.stringify(activity)).not.toContain(issued.rawToken);
  });
});
