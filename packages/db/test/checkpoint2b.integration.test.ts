import { randomUUID } from 'node:crypto';

import { and, count, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { issueSessionToken } from '@bastion/auth';
import { parseDatabaseConfig } from '@bastion/config';
import type { DomainError, Role } from '@bastion/shared';

import {
  addOrganizationMember,
  auditEvents,
  createDatabase,
  createDevelopmentSession,
  createOrganization,
  createOrganizationEnvironment,
  disableUser,
  environments,
  listAdministrativeActivity,
  listAvailableOrganizations,
  listMembershipCandidates,
  listOrganizationEnvironments,
  listOrganizationMembers,
  organizationMemberships,
  organizations,
  resolveSession,
  revokeSession,
  switchActiveOrganization,
  updateOrganizationEnvironmentStatus,
  updateOrganizationMemberRole,
  updateOrganizationMemberStatus,
  users,
  userSessions,
  type DatabaseRuntime,
} from '../src/index.js';

function assertSafeIntegrationTarget(databaseUrl: string): void {
  const host = new URL(databaseUrl).hostname;
  if (!new Set(['127.0.0.1', '::1', 'localhost']).has(host) && process.env.BASTION_CI !== 'true') {
    throw new Error('Integration tests require a loopback database unless BASTION_CI=true');
  }
}

describe.sequential('Checkpoint 2B tenant administration', () => {
  let database: DatabaseRuntime;
  const organizationIds: string[] = [];
  const requestIds: string[] = [];
  const sessionIds: string[] = [];
  const userIds: string[] = [];

  function requestId(label: string): string {
    const value = `phase2b-${label}-${randomUUID()}`;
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
    expect(context).not.toBeNull();
    if (context === null) throw new Error('Synthetic session was not created');
    return { context, issued };
  }

  async function createTenant(label: string) {
    const identity = await createUser(`${label} Owner`);
    const session = await createSession(identity);
    const safeLabel = label.toLowerCase().replaceAll(' ', '-');
    const created = await createOrganization(
      database,
      session.context,
      { name: `${label} ${randomUUID()}`, slug: `${safeLabel}-${randomUUID()}` },
      requestId('organization'),
    );
    organizationIds.push(created.organizationId);
    const context = await resolveSession(database, session.issued.rawToken);
    expect(context?.activeOrganization?.id).toBe(created.organizationId);
    if (context === null || context.activeOrganization === undefined) {
      throw new Error('Synthetic tenant was not created');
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
    expect(context?.role).toBe(role);
    if (context === null) throw new Error('Synthetic member session was not scoped');
    return { context, identity, issued: session.issued, membershipId };
  }

  beforeAll(() => {
    const config = parseDatabaseConfig(process.env);
    assertSafeIntegrationTarget(config.databaseUrl);
    database = createDatabase(config);
  });

  afterAll(async () => {
    if (requestIds.length > 0) {
      await database.db.delete(auditEvents).where(inArray(auditEvents.requestId, requestIds));
    }
    if (userIds.length > 0) {
      await database.db.delete(auditEvents).where(inArray(auditEvents.targetId, userIds));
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

  it('denies cross-tenant reads, writes, activity, and organization switching', async () => {
    const tenantA = await createTenant('Isolation A');
    const tenantB = await createTenant('Isolation B');
    const memberB = await createUser('Isolation B Member');

    await expect(
      listOrganizationMembers(database, tenantA.context, tenantB.organizationId),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    await expect(
      listOrganizationEnvironments(database, tenantA.context, tenantB.organizationId),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    await expect(
      addOrganizationMember(
        database,
        tenantA.context,
        tenantB.organizationId,
        { role: 'viewer', userId: memberB.userId },
        requestId('cross-tenant-member'),
        true,
      ),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    await expect(
      updateOrganizationEnvironmentStatus(
        database,
        tenantA.context,
        tenantB.organizationId,
        { environmentId: tenantB.environmentId, status: 'disabled' },
        requestId('cross-tenant-environment'),
      ),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    await expect(
      listAdministrativeActivity(database, tenantA.context, tenantB.organizationId, 1),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    await expect(
      switchActiveOrganization(
        database,
        tenantA.context,
        tenantB.organizationId,
        requestId('cross-tenant-switch'),
      ),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    await expect(
      switchActiveOrganization(
        database,
        tenantA.context,
        randomUUID(),
        requestId('unknown-switch'),
      ),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
  });

  it('enforces role authority and current user, organization, membership, and session state', async () => {
    const tenant = await createTenant('Authorization');
    const admin = await addActor(tenant, 'Authorization Admin', 'admin');
    const viewer = await addActor(tenant, 'Authorization Viewer', 'viewer');
    const candidate = await createUser('Authorization Candidate');

    const disabledDevelopmentAdministrationRequest = requestId(
      'disabled-development-administration',
    );
    await expect(
      listMembershipCandidates(database, tenant.context, tenant.organizationId, false),
    ).rejects.toMatchObject({
      code: 'development_auth_unavailable',
    } satisfies Partial<DomainError>);
    await expect(
      addOrganizationMember(
        database,
        tenant.context,
        tenant.organizationId,
        { role: 'viewer', userId: candidate.userId },
        disabledDevelopmentAdministrationRequest,
        false,
      ),
    ).rejects.toMatchObject({
      code: 'development_auth_unavailable',
    } satisfies Partial<DomainError>);
    const [disabledAdministrationMemberships] = await database.db
      .select({ count: count() })
      .from(organizationMemberships)
      .where(
        and(
          eq(organizationMemberships.organizationId, tenant.organizationId),
          eq(organizationMemberships.userId, candidate.userId),
        ),
      );
    expect(disabledAdministrationMemberships?.count).toBe(0);
    const [disabledAdministrationAudits] = await database.db
      .select({ count: count() })
      .from(auditEvents)
      .where(eq(auditEvents.requestId, disabledDevelopmentAdministrationRequest));
    expect(disabledAdministrationAudits?.count).toBe(0);

    await expect(
      addOrganizationMember(
        database,
        admin.context,
        tenant.organizationId,
        { role: 'owner', userId: candidate.userId },
        requestId('admin-escalation'),
        true,
      ),
    ).rejects.toMatchObject({ code: 'forbidden' } satisfies Partial<DomainError>);
    await expect(
      updateOrganizationMemberRole(
        database,
        admin.context,
        tenant.organizationId,
        { membershipId: tenant.membershipId, role: 'admin' },
        requestId('admin-demote-owner'),
      ),
    ).rejects.toMatchObject({ code: 'forbidden' } satisfies Partial<DomainError>);
    await expect(
      updateOrganizationMemberStatus(
        database,
        admin.context,
        tenant.organizationId,
        { membershipId: tenant.membershipId, status: 'inactive' },
        requestId('admin-disable-owner'),
      ),
    ).rejects.toMatchObject({ code: 'forbidden' } satisfies Partial<DomainError>);
    await expect(
      createOrganizationEnvironment(
        database,
        viewer.context,
        tenant.organizationId,
        { key: `denied-${randomUUID()}`, name: 'Denied', type: 'sandbox' },
        requestId('viewer-write'),
      ),
    ).rejects.toMatchObject({ code: 'forbidden' } satisfies Partial<DomainError>);

    await updateOrganizationMemberStatus(
      database,
      tenant.context,
      tenant.organizationId,
      { membershipId: viewer.membershipId, status: 'inactive' },
      requestId('disable-viewer'),
    );
    await expect(
      listOrganizationMembers(database, viewer.context, tenant.organizationId),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    await expect(
      switchActiveOrganization(
        database,
        viewer.context,
        tenant.organizationId,
        requestId('inactive-switch'),
      ),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);

    await revokeSession(database, admin.context, requestId('revoke-admin'));
    await expect(
      listOrganizationMembers(database, admin.context, tenant.organizationId),
    ).rejects.toMatchObject({ code: 'unauthenticated' } satisfies Partial<DomainError>);
    await expect(listAvailableOrganizations(database, admin.context)).rejects.toMatchObject({
      code: 'unauthenticated',
    } satisfies Partial<DomainError>);
    await expect(
      switchActiveOrganization(
        database,
        admin.context,
        tenant.organizationId,
        requestId('revoked-switch'),
      ),
    ).rejects.toMatchObject({ code: 'unauthenticated' } satisfies Partial<DomainError>);
    await expect(
      createOrganizationEnvironment(
        database,
        admin.context,
        tenant.organizationId,
        { key: `stale-${randomUUID()}`, name: 'Stale', type: 'sandbox' },
        requestId('stale-session'),
      ),
    ).rejects.toMatchObject({ code: 'unauthenticated' } satisfies Partial<DomainError>);

    const disabledUser = await addActor(tenant, 'Authorization Disabled User', 'operator');
    await disableUser(database, disabledUser.identity.userId);
    await expect(
      listOrganizationEnvironments(database, disabledUser.context, tenant.organizationId),
    ).rejects.toMatchObject({ code: 'unauthenticated' } satisfies Partial<DomainError>);

    await database.db
      .update(organizations)
      .set({ status: 'disabled', updatedAt: new Date() })
      .where(eq(organizations.id, tenant.organizationId));
    await expect(
      listOrganizationEnvironments(database, tenant.context, tenant.organizationId),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    await expect(
      switchActiveOrganization(
        database,
        tenant.context,
        tenant.organizationId,
        requestId('disabled-organization-switch'),
      ),
    ).rejects.toMatchObject({ code: 'not_found' } satisfies Partial<DomainError>);
    await expect(resolveSession(database, tenant.issued.rawToken)).resolves.toBeNull();
  });

  it('serializes owner mutations and never leaves an active organization ownerless', async () => {
    const tenant = await createTenant('Owner Lock');
    const onlyOwnerRequest = requestId('only-owner');
    await expect(
      updateOrganizationMemberRole(
        database,
        tenant.context,
        tenant.organizationId,
        { membershipId: tenant.membershipId, role: 'admin' },
        onlyOwnerRequest,
      ),
    ).rejects.toMatchObject({ code: 'last_owner' } satisfies Partial<DomainError>);
    await expect(
      updateOrganizationMemberStatus(
        database,
        tenant.context,
        tenant.organizationId,
        { membershipId: tenant.membershipId, status: 'inactive' },
        onlyOwnerRequest,
      ),
    ).rejects.toMatchObject({ code: 'last_owner' } satisfies Partial<DomainError>);
    const [rejectedAudits] = await database.db
      .select({ count: count() })
      .from(auditEvents)
      .where(eq(auditEvents.requestId, onlyOwnerRequest));
    expect(rejectedAudits?.count).toBe(0);

    const secondOwner = await addActor(tenant, 'Owner Lock Second', 'owner');
    const firstRequest = requestId('concurrent-owner-one');
    const secondRequest = requestId('concurrent-owner-two');
    const results = await Promise.allSettled([
      updateOrganizationMemberStatus(
        database,
        tenant.context,
        tenant.organizationId,
        { membershipId: secondOwner.membershipId, status: 'inactive' },
        firstRequest,
      ),
      updateOrganizationMemberStatus(
        database,
        secondOwner.context,
        tenant.organizationId,
        { membershipId: tenant.membershipId, status: 'inactive' },
        secondRequest,
      ),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const [owners] = await database.db
      .select({ count: count() })
      .from(organizationMemberships)
      .where(
        and(
          eq(organizationMemberships.organizationId, tenant.organizationId),
          eq(organizationMemberships.role, 'owner'),
          eq(organizationMemberships.status, 'active'),
        ),
      );
    expect(owners?.count).toBe(1);
    const [mutationAudits] = await database.db
      .select({ count: count() })
      .from(auditEvents)
      .where(inArray(auditEvents.requestId, [firstRequest, secondRequest]));
    expect(mutationAudits?.count).toBe(1);
  });

  it('enforces organization-local environment uniqueness and preserves disabled rows', async () => {
    const tenantA = await createTenant('Environment A');
    const tenantB = await createTenant('Environment B');
    const sharedName = `Shared ${randomUUID()}`;
    const environmentA = await createOrganizationEnvironment(
      database,
      tenantA.context,
      tenantA.organizationId,
      { key: `a-${randomUUID()}`, name: sharedName, type: 'staging' },
      requestId('environment-a'),
    );
    await expect(
      createOrganizationEnvironment(
        database,
        tenantA.context,
        tenantA.organizationId,
        { key: `duplicate-${randomUUID()}`, name: sharedName.toUpperCase(), type: 'custom' },
        requestId('environment-duplicate'),
      ),
    ).rejects.toMatchObject({ code: 'conflict' } satisfies Partial<DomainError>);
    await expect(
      createOrganizationEnvironment(
        database,
        tenantB.context,
        tenantB.organizationId,
        { key: `b-${randomUUID()}`, name: sharedName, type: 'staging' },
        requestId('environment-b'),
      ),
    ).resolves.toBeTypeOf('string');

    await updateOrganizationEnvironmentStatus(
      database,
      tenantA.context,
      tenantA.organizationId,
      { environmentId: environmentA, status: 'disabled' },
      requestId('environment-disable'),
    );
    await updateOrganizationEnvironmentStatus(
      database,
      tenantA.context,
      tenantA.organizationId,
      { environmentId: environmentA, status: 'active' },
      requestId('environment-reactivate'),
    );
    const [preserved] = await database.db
      .select({ status: environments.status })
      .from(environments)
      .where(
        and(
          eq(environments.organizationId, tenantA.organizationId),
          eq(environments.id, environmentA),
        ),
      );
    expect(preserved?.status).toBe('active');

    await updateOrganizationEnvironmentStatus(
      database,
      tenantA.context,
      tenantA.organizationId,
      { environmentId: tenantA.environmentId, status: 'disabled' },
      requestId('default-sandbox-disable'),
    );
    await updateOrganizationEnvironmentStatus(
      database,
      tenantA.context,
      tenantA.organizationId,
      { environmentId: tenantA.environmentId, status: 'active' },
      requestId('default-sandbox-reactivate'),
    );
    const [defaultSandbox] = await database.db
      .select({ status: environments.status })
      .from(environments)
      .where(
        and(
          eq(environments.organizationId, tenantA.organizationId),
          eq(environments.id, tenantA.environmentId),
        ),
      );
    expect(defaultSandbox?.status).toBe('active');
  });

  it('returns bounded, newest-first administrative activity to authorized roles only', async () => {
    const tenant = await createTenant('Activity');
    const viewer = await addActor(tenant, 'Activity Viewer', 'viewer');
    const now = Date.now();
    for (let index = 0; index < 27; index += 1) {
      const id = requestId(`activity-${index}`);
      await database.db.insert(auditEvents).values({
        actorType: 'user',
        actorUserId: tenant.identity.userId,
        eventId: randomUUID(),
        eventType: 'organization.created',
        metadata: {},
        occurredAt: new Date(now + index),
        organizationId: tenant.organizationId,
        outcome: 'success',
        requestId: id,
        schemaVersion: 1,
        targetId: tenant.organizationId,
        targetType: 'organization',
      });
    }
    const first = await listAdministrativeActivity(
      database,
      tenant.context,
      tenant.organizationId,
      1,
    );
    expect(first.items).toHaveLength(25);
    expect(first.hasNextPage).toBe(true);
    expect(first.items[0]?.occurredAt.getTime()).toBeGreaterThan(
      first.items[24]?.occurredAt.getTime() ?? 0,
    );
    expect(first.items.every((item) => item.label === 'Organization created')).toBe(true);
    await expect(
      listAdministrativeActivity(database, viewer.context, tenant.organizationId, 1),
    ).rejects.toMatchObject({ code: 'forbidden' } satisfies Partial<DomainError>);
  });
});
