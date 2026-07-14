import { randomUUID } from 'node:crypto';

import { and, eq, isNull, lte, sql } from 'drizzle-orm';

import {
  parseSessionToken,
  SESSION_TOKEN_VERSION,
  SESSION_TOUCH_INTERVAL_MILLISECONDS,
  SESSION_TTL_MILLISECONDS,
  verifySessionToken,
  type IssuedSessionToken,
  type VerifiedHumanIdentity,
} from '@bastion/auth';
import { DomainError, type Role } from '@bastion/shared';

import type { DatabaseRuntime } from './index.js';
import { auditEventRow as auditRow, createAuditEvent as event } from './audit-writer.js';
import {
  auditEvents,
  environments,
  organizationMemberships,
  organizations,
  users,
  userSessions,
} from './schema.js';

export type SessionContext = Readonly<{
  activeOrganization?: Readonly<{ id: string; name: string; slug: string }>;
  displayName: string;
  normalizedEmail: string;
  role?: Role;
  sessionId: string;
  userId: string;
}>;

export type CreatedOrganization = Readonly<{
  environmentId: string;
  membershipId: string;
  organizationId: string;
}>;

export function hasDatabaseErrorCode(error: unknown, expectedCode: string): boolean {
  const visited = new Set<object>();
  let current = error;
  for (let depth = 0; depth < 4; depth += 1) {
    if (typeof current !== 'object' || current === null || visited.has(current)) return false;
    visited.add(current);
    if ('code' in current && current.code === expectedCode) return true;
    current = 'cause' in current ? current.cause : undefined;
  }
  return false;
}

export async function listDevelopmentIdentities(
  database: DatabaseRuntime,
): Promise<readonly VerifiedHumanIdentity[]> {
  const rows = await database.db
    .select()
    .from(users)
    .where(and(eq(users.identityProvider, 'development'), eq(users.status, 'active')))
    .orderBy(users.normalizedEmail);
  return rows.map((row) => ({
    displayName: row.displayName,
    normalizedEmail: row.normalizedEmail,
    provider: row.identityProvider,
    subject: row.identitySubject,
    userId: row.id,
    userStatus: row.status,
  }));
}

export async function findDevelopmentIdentity(
  database: DatabaseRuntime,
  normalizedEmail: string,
): Promise<VerifiedHumanIdentity | null> {
  const [row] = await database.db
    .select()
    .from(users)
    .where(
      and(
        eq(users.identityProvider, 'development'),
        eq(users.normalizedEmail, normalizedEmail),
        eq(users.status, 'active'),
      ),
    )
    .limit(1);
  return row
    ? {
        displayName: row.displayName,
        normalizedEmail: row.normalizedEmail,
        provider: row.identityProvider,
        subject: row.identitySubject,
        userId: row.id,
        userStatus: row.status,
      }
    : null;
}

export async function recordDevelopmentLoginFailure(
  database: DatabaseRuntime,
  requestId: string,
  now: Date = new Date(),
): Promise<void> {
  await database.db.insert(auditEvents).values(
    auditRow(
      event({
        actorType: 'anonymous',
        eventType: 'auth.development_login_failed',
        now,
        outcome: 'failure',
        reasonCode: 'invalid_development_identity',
        requestId,
        targetType: 'session',
      }),
    ),
  );
}

export async function createDevelopmentSession(
  database: DatabaseRuntime,
  identity: VerifiedHumanIdentity,
  issued: IssuedSessionToken,
  requestId: string,
  previousSessionId?: string,
  now: Date = new Date(),
): Promise<void> {
  await createDevelopmentSessionForOrganization(
    database,
    identity,
    issued,
    requestId,
    null,
    previousSessionId,
    now,
    false,
  );
}

export async function createDevelopmentDemoSession(
  database: DatabaseRuntime,
  identity: VerifiedHumanIdentity,
  issued: IssuedSessionToken,
  requestId: string,
  activeOrganizationId: string,
  previousSessionId?: string,
  now: Date = new Date(),
): Promise<void> {
  await createDevelopmentSessionForOrganization(
    database,
    identity,
    issued,
    requestId,
    activeOrganizationId,
    previousSessionId,
    now,
    true,
  );
}

async function createDevelopmentSessionForOrganization(
  database: DatabaseRuntime,
  identity: VerifiedHumanIdentity,
  issued: IssuedSessionToken,
  requestId: string,
  activeOrganizationId: string | null,
  previousSessionId: string | undefined,
  now: Date,
  serializeDevelopmentDemo: boolean,
): Promise<void> {
  await database.db.transaction(async (transaction) => {
    if (serializeDevelopmentDemo) {
      await transaction.execute(
        sql`select pg_advisory_xact_lock(hashtextextended('bastion-development-demo-workspace', 0))`,
      );
    }
    const activeUser = await transaction.execute<{ id: string }>(
      sql`select id from ${users} where ${users.id} = ${identity.userId} and ${users.status} = 'active' for update`,
    );
    if (activeUser.rows.length !== 1) throw new DomainError('unauthenticated');
    if (activeOrganizationId !== null) {
      const activeScope = await transaction.execute<{ id: string }>(
        sql`select ${organizations.id} as "id" from ${organizations} inner join ${organizationMemberships} on ${organizationMemberships.organizationId} = ${organizations.id} and ${organizationMemberships.userId} = ${identity.userId} and ${organizationMemberships.status} = 'active' where ${organizations.id} = ${activeOrganizationId} and ${organizations.status} = 'active' for share of ${organizations}, ${organizationMemberships}`,
      );
      if (activeScope.rows.length !== 1) throw new DomainError('development_auth_unavailable');
    }
    if (previousSessionId !== undefined) {
      await transaction
        .update(userSessions)
        .set({ revokedAt: now })
        .where(and(eq(userSessions.id, previousSessionId), isNull(userSessions.revokedAt)));
    }
    await transaction.insert(userSessions).values({
      activeOrganizationId,
      createdAt: now,
      expiresAt: new Date(now.getTime() + SESSION_TTL_MILLISECONDS),
      id: issued.sessionId,
      lastUsedAt: now,
      revokedAt: null,
      tokenVerifier: issued.verifier,
      userId: identity.userId,
      verifierVersion: 1,
    });
    await transaction.insert(auditEvents).values(
      auditRow(
        event({
          actorType: 'user',
          actorUserId: identity.userId,
          eventType: 'auth.development_login_succeeded',
          now,
          requestId,
          targetId: issued.sessionId,
          targetType: 'session',
        }),
      ),
    );
  });
}

export async function resolveSession(
  database: DatabaseRuntime,
  rawToken: string | undefined,
  now: Date = new Date(),
): Promise<SessionContext | null> {
  if (rawToken === undefined) return null;
  const parsed = parseSessionToken(rawToken);
  if (parsed === null) {
    verifySessionToken(rawToken);
    return null;
  }

  const [session] = await database.db
    .select()
    .from(userSessions)
    .where(eq(userSessions.id, parsed.sessionId))
    .limit(1);
  if (!verifySessionToken(rawToken, session?.tokenVerifier)) return null;
  if (
    session === undefined ||
    session.verifierVersion !== 1 ||
    session.revokedAt !== null ||
    session.expiresAt <= now
  ) {
    return null;
  }

  const [user] = await database.db
    .select()
    .from(users)
    .where(and(eq(users.id, session.userId), eq(users.status, 'active')))
    .limit(1);
  if (user === undefined) return null;

  let activeOrganization: SessionContext['activeOrganization'];
  let role: Role | undefined;
  if (session.activeOrganizationId !== null) {
    const [scope] = await database.db
      .select({
        id: organizations.id,
        name: organizations.name,
        role: organizationMemberships.role,
        slug: organizations.slug,
      })
      .from(organizations)
      .innerJoin(
        organizationMemberships,
        and(
          eq(organizationMemberships.organizationId, organizations.id),
          eq(organizationMemberships.userId, user.id),
          eq(organizationMemberships.status, 'active'),
        ),
      )
      .where(
        and(eq(organizations.id, session.activeOrganizationId), eq(organizations.status, 'active')),
      )
      .limit(1);
    if (scope === undefined) return null;
    activeOrganization = { id: scope.id, name: scope.name, slug: scope.slug };
    role = scope.role;
  }

  if (session.lastUsedAt.getTime() <= now.getTime() - SESSION_TOUCH_INTERVAL_MILLISECONDS) {
    await database.db
      .update(userSessions)
      .set({ lastUsedAt: now })
      .where(
        and(
          eq(userSessions.id, session.id),
          isNull(userSessions.revokedAt),
          lte(
            userSessions.lastUsedAt,
            new Date(now.getTime() - SESSION_TOUCH_INTERVAL_MILLISECONDS),
          ),
        ),
      );
  }

  return {
    ...(activeOrganization === undefined ? {} : { activeOrganization }),
    displayName: user.displayName,
    normalizedEmail: user.normalizedEmail,
    ...(role === undefined ? {} : { role }),
    sessionId: session.id,
    userId: user.id,
  };
}

export async function revokeSession(
  database: DatabaseRuntime,
  context: SessionContext,
  requestId: string,
  now: Date = new Date(),
): Promise<void> {
  await database.db.transaction(async (transaction) => {
    const revoked = await transaction
      .update(userSessions)
      .set({ revokedAt: now })
      .where(and(eq(userSessions.id, context.sessionId), isNull(userSessions.revokedAt)))
      .returning({ id: userSessions.id });
    if (revoked.length === 0) return;
    await transaction.insert(auditEvents).values(
      auditRow(
        event({
          actorType: 'user',
          actorUserId: context.userId,
          eventType: 'session.revoked',
          now,
          ...(context.activeOrganization === undefined
            ? {}
            : { organizationId: context.activeOrganization.id }),
          reasonCode: 'logout',
          requestId,
          targetId: context.sessionId,
          targetType: 'session',
        }),
      ),
    );
  });
}

export async function disableUser(
  database: DatabaseRuntime,
  userId: string,
  now: Date = new Date(),
): Promise<void> {
  await database.db.transaction(async (transaction) => {
    await transaction.execute(
      sql`select id from ${users} where ${users.id} = ${userId} for update`,
    );
    const changed = await transaction
      .update(users)
      .set({ status: 'disabled', updatedAt: now })
      .where(and(eq(users.id, userId), eq(users.status, 'active')))
      .returning({ id: users.id });
    if (changed.length === 0) throw new DomainError('not_found');
    await transaction
      .update(userSessions)
      .set({ revokedAt: now })
      .where(and(eq(userSessions.userId, userId), isNull(userSessions.revokedAt)));
    await transaction.insert(auditEvents).values(
      auditRow(
        event({
          actorType: 'system',
          eventType: 'user.disabled',
          now,
          targetId: userId,
          targetType: 'user',
        }),
      ),
    );
  });
}

export async function createOrganization(
  database: DatabaseRuntime,
  context: SessionContext,
  input: Readonly<{ name: string; slug: string }>,
  requestId: string,
  now: Date = new Date(),
): Promise<CreatedOrganization> {
  const organizationId = randomUUID();
  const membershipId = randomUUID();
  const environmentId = randomUUID();
  try {
    return await database.db.transaction(async (transaction) => {
      const activeUser = await transaction.execute<{ id: string }>(
        sql`select id from ${users} where ${users.id} = ${context.userId} and ${users.status} = 'active' for update`,
      );
      if (activeUser.rows.length !== 1) throw new DomainError('unauthenticated');
      const sessionResult = await transaction.execute<{ id: string }>(
        sql`select id from ${userSessions} where ${userSessions.id} = ${context.sessionId} and ${userSessions.userId} = ${context.userId} and ${userSessions.revokedAt} is null and ${userSessions.expiresAt} > ${now} for update`,
      );
      if (sessionResult.rows.length !== 1) throw new DomainError('unauthenticated');

      await transaction.insert(organizations).values({
        createdAt: now,
        createdByUserId: context.userId,
        id: organizationId,
        name: input.name,
        slug: input.slug,
        status: 'active',
        updatedAt: now,
      });
      await transaction.insert(organizationMemberships).values({
        createdAt: now,
        createdByUserId: context.userId,
        id: membershipId,
        organizationId,
        role: 'owner',
        status: 'active',
        updatedAt: now,
        userId: context.userId,
      });
      await transaction.insert(environments).values({
        createdAt: now,
        createdByUserId: context.userId,
        id: environmentId,
        key: 'sandbox',
        name: 'Sandbox',
        organizationId,
        status: 'active',
        type: 'sandbox',
        updatedAt: now,
      });
      await transaction
        .update(userSessions)
        .set({ activeOrganizationId: organizationId })
        .where(eq(userSessions.id, context.sessionId));

      await transaction.insert(auditEvents).values([
        auditRow(
          event({
            actorType: 'user',
            actorUserId: context.userId,
            eventType: 'organization.created',
            now,
            organizationId,
            requestId,
            targetId: organizationId,
            targetType: 'organization',
          }),
        ),
        auditRow(
          event({
            actorType: 'user',
            actorUserId: context.userId,
            eventType: 'membership.added',
            metadata: { role: 'owner' },
            now,
            organizationId,
            requestId,
            targetId: membershipId,
            targetType: 'membership',
          }),
        ),
        auditRow(
          event({
            actorType: 'user',
            actorUserId: context.userId,
            eventType: 'environment.created',
            metadata: { environmentType: 'sandbox' },
            now,
            organizationId,
            requestId,
            targetId: environmentId,
            targetType: 'environment',
          }),
        ),
        auditRow(
          event({
            actorType: 'user',
            actorUserId: context.userId,
            eventType: 'session.active_organization_changed',
            now,
            organizationId,
            requestId,
            targetId: context.sessionId,
            targetType: 'session',
          }),
        ),
      ]);
      return { environmentId, membershipId, organizationId };
    });
  } catch (error) {
    if (hasDatabaseErrorCode(error, '23505')) {
      throw new DomainError('conflict');
    }
    throw error;
  }
}

export { SESSION_TOKEN_VERSION };
