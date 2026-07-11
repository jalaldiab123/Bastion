import { randomUUID } from 'node:crypto';

import { and, count, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { issueSessionToken, SESSION_TTL_MILLISECONDS } from '@bastion/auth';
import { parseDatabaseConfig } from '@bastion/config';
import type { DomainError } from '@bastion/shared';

import {
  auditEvents,
  createDatabase,
  createDevelopmentSession,
  createOrganization,
  DEVELOPMENT_USERS,
  disableUser,
  environments,
  findDevelopmentIdentity,
  organizationMemberships,
  organizations,
  recordDevelopmentLoginFailure,
  resolveSession,
  revokeSession,
  seedDevelopmentUsers,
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

describe.sequential('Checkpoint 2A PostgreSQL foundation', () => {
  let database: DatabaseRuntime;
  const developmentViewerId = '10000000-0000-4000-8000-000000000005';
  const sessionIds: string[] = [];
  const organizationIds: string[] = [];
  const requestIds: string[] = [];
  const temporaryUserIds: string[] = [];

  beforeAll(() => {
    const config = parseDatabaseConfig(process.env);
    assertSafeIntegrationTarget(config.databaseUrl);
    database = createDatabase(config);
  });

  afterAll(async () => {
    await database.db
      .update(users)
      .set({ status: 'active', updatedAt: new Date() })
      .where(eq(users.id, developmentViewerId));
    if (requestIds.length > 0) {
      await database.db.delete(auditEvents).where(inArray(auditEvents.requestId, requestIds));
    }
    if (temporaryUserIds.length > 0) {
      await database.db.delete(auditEvents).where(inArray(auditEvents.targetId, temporaryUserIds));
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
    if (temporaryUserIds.length > 0) {
      await database.db.delete(users).where(inArray(users.id, temporaryUserIds));
    }
    await database.close();
  });

  it('seeds exactly five development identities idempotently', async () => {
    await seedDevelopmentUsers(database);
    await seedDevelopmentUsers(database);
    const [result] = await database.db
      .select({ count: count() })
      .from(users)
      .where(
        inArray(
          users.id,
          DEVELOPMENT_USERS.map((user) => user.id),
        ),
      );
    expect(result?.count).toBe(5);

    await database.db
      .update(users)
      .set({ status: 'disabled', updatedAt: new Date() })
      .where(eq(users.id, developmentViewerId));
    await seedDevelopmentUsers(database);
    const [viewer] = await database.db
      .select({ status: users.status })
      .from(users)
      .where(eq(users.id, developmentViewerId));
    expect(viewer?.status).toBe('disabled');
  });

  it('stores only a verifier and rejects expired or revoked sessions', async () => {
    const identity = await findDevelopmentIdentity(database, 'owner@bastion.local');
    expect(identity).not.toBeNull();
    if (identity === null) return;

    const requestId = `phase2a-session-${randomUUID()}`;
    requestIds.push(requestId);
    const issued = issueSessionToken();
    sessionIds.push(issued.sessionId);
    await createDevelopmentSession(database, identity, issued, requestId);

    const [stored] = await database.db
      .select()
      .from(userSessions)
      .where(eq(userSessions.id, issued.sessionId));
    expect(stored?.tokenVerifier).toBe(issued.verifier);
    expect(JSON.stringify(stored)).not.toContain(issued.rawToken);
    const context = await resolveSession(database, issued.rawToken);
    expect(context?.userId).toBe(identity.userId);

    if (context !== null) await revokeSession(database, context, requestId);
    await expect(resolveSession(database, issued.rawToken)).resolves.toBeNull();

    const expired = issueSessionToken();
    sessionIds.push(expired.sessionId);
    const oldNow = new Date(Date.now() - SESSION_TTL_MILLISECONDS - 1_000);
    await createDevelopmentSession(database, identity, expired, requestId, undefined, oldNow);
    await expect(resolveSession(database, expired.rawToken)).resolves.toBeNull();
  });

  it('disables a user, revokes every session, and audits atomically', async () => {
    const userId = randomUUID();
    const duplicateUserId = randomUUID();
    const normalizedEmail = `${randomUUID()}@example.test`;
    temporaryUserIds.push(userId, duplicateUserId);
    const now = new Date();
    await database.db.insert(users).values({
      createdAt: now,
      displayName: 'Synthetic Disabled User',
      id: userId,
      identityProvider: 'test',
      identitySubject: randomUUID(),
      normalizedEmail,
      status: 'active',
      updatedAt: now,
    });
    await expect(
      database.db.insert(users).values({
        createdAt: now,
        displayName: 'Duplicate Synthetic User',
        id: duplicateUserId,
        identityProvider: 'test',
        identitySubject: randomUUID(),
        normalizedEmail,
        status: 'active',
        updatedAt: now,
      }),
    ).rejects.toBeDefined();
    const identity = {
      displayName: 'Synthetic Disabled User',
      normalizedEmail,
      provider: 'test',
      subject: 'disabled',
      userId,
      userStatus: 'active' as const,
    };
    const issued = issueSessionToken();
    sessionIds.push(issued.sessionId);
    const requestId = `phase2a-disable-${randomUUID()}`;
    requestIds.push(requestId);
    await createDevelopmentSession(database, identity, issued, requestId);

    await disableUser(database, userId);
    await expect(resolveSession(database, issued.rawToken)).resolves.toBeNull();
    const [session] = await database.db
      .select({ revokedAt: userSessions.revokedAt })
      .from(userSessions)
      .where(eq(userSessions.id, issued.sessionId));
    expect(session?.revokedAt).toBeInstanceOf(Date);
    const [eventCount] = await database.db
      .select({ count: count() })
      .from(auditEvents)
      .where(and(eq(auditEvents.eventType, 'user.disabled'), eq(auditEvents.targetId, userId)));
    expect(eventCount?.count).toBe(1);

    const rejectedSession = issueSessionToken();
    sessionIds.push(rejectedSession.sessionId);
    await expect(
      createDevelopmentSession(database, identity, rejectedSession, requestId),
    ).rejects.toMatchObject({ code: 'unauthenticated' } satisfies Partial<DomainError>);
    const [rejectedCount] = await database.db
      .select({ count: count() })
      .from(userSessions)
      .where(eq(userSessions.id, rejectedSession.sessionId));
    expect(rejectedCount?.count).toBe(0);
  });

  it('creates organization, owner, sandbox, active scope, and audit rows atomically', async () => {
    const identity = await findDevelopmentIdentity(database, 'owner@bastion.local');
    expect(identity).not.toBeNull();
    if (identity === null) return;
    const issued = issueSessionToken();
    sessionIds.push(issued.sessionId);
    const requestId = `phase2a-org-${randomUUID()}`;
    requestIds.push(requestId);
    await createDevelopmentSession(database, identity, issued, requestId);
    const context = await resolveSession(database, issued.rawToken);
    expect(context).not.toBeNull();
    if (context === null) return;

    const slug = `org-${randomUUID()}`;
    const created = await createOrganization(
      database,
      context,
      { name: 'Synthetic Organization', slug },
      requestId,
    );
    organizationIds.push(created.organizationId);

    const [membership] = await database.db
      .select()
      .from(organizationMemberships)
      .where(eq(organizationMemberships.id, created.membershipId));
    expect(membership).toMatchObject({ role: 'owner', status: 'active', userId: identity.userId });
    const [environment] = await database.db
      .select()
      .from(environments)
      .where(eq(environments.id, created.environmentId));
    expect(environment).toMatchObject({ key: 'sandbox', status: 'active', type: 'sandbox' });
    const refreshed = await resolveSession(database, issued.rawToken);
    expect(refreshed?.activeOrganization?.id).toBe(created.organizationId);
    expect(refreshed?.role).toBe('owner');

    const [eventCount] = await database.db
      .select({ count: count() })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.organizationId, created.organizationId),
          eq(auditEvents.requestId, requestId),
        ),
      );
    expect(eventCount?.count).toBe(4);

    await expect(
      createOrganization(database, context, { name: 'Duplicate', slug }, requestId),
    ).rejects.toMatchObject({ code: 'conflict' } satisfies Partial<DomainError>);
    const [organizationCount] = await database.db
      .select({ count: count() })
      .from(organizations)
      .where(eq(organizations.slug, slug));
    expect(organizationCount?.count).toBe(1);
    const [unchangedEventCount] = await database.db
      .select({ count: count() })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.organizationId, created.organizationId),
          eq(auditEvents.requestId, requestId),
        ),
      );
    expect(unchangedEventCount?.count).toBe(4);
  });

  it('records a generic failed login event without identity metadata', async () => {
    const requestId = `phase2a-failed-login-${randomUUID()}`;
    requestIds.push(requestId);
    await recordDevelopmentLoginFailure(database, requestId);
    const [row] = await database.db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.requestId, requestId));
    expect(row).toMatchObject({
      actorType: 'anonymous',
      eventType: 'auth.development_login_failed',
      outcome: 'failure',
    });
    expect(row?.metadata).toEqual({});
    expect(row?.organizationId).toBeNull();
  });
});
