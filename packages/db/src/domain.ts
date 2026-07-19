import { randomUUID } from 'node:crypto';

import { and, eq, isNull, lte, sql } from 'drizzle-orm';

import {
  parseSessionToken,
  SESSION_TOKEN_VERSION,
  SESSION_IDLE_TTL_MILLISECONDS,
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
  authenticatedAt?: Date;
  authenticationMethod?: 'development' | 'password' | 'password_mfa' | 'password_recovery';
  displayName: string;
  mfaVerifiedAt?: Date | null;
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

function databaseDate(value: Date | string): Date {
  const parsed = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(parsed.getTime())) throw new Error('invalid database timestamp');
  return parsed;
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
        .set({ revokedAt: now, revokedReason: 'rotation' })
        .where(and(eq(userSessions.id, previousSessionId), isNull(userSessions.revokedAt)));
    }
    await transaction.insert(userSessions).values({
      activeOrganizationId,
      authenticatedAt: now,
      authenticationMethod: 'development',
      clientLabel: 'Development session',
      createdAt: now,
      expiresAt: new Date(now.getTime() + SESSION_TTL_MILLISECONDS),
      id: issued.sessionId,
      idleExpiresAt: new Date(now.getTime() + SESSION_TTL_MILLISECONDS),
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
  suppliedNow?: Date,
  idleTtlMilliseconds: number = SESSION_IDLE_TTL_MILLISECONDS,
): Promise<SessionContext | null> {
  if (rawToken === undefined) return null;
  const parsed = parseSessionToken(rawToken);
  if (parsed === null) {
    verifySessionToken(rawToken);
    return null;
  }

  const [candidate] = await database.db
    .select()
    .from(userSessions)
    .where(eq(userSessions.id, parsed.sessionId))
    .limit(1);
  if (!verifySessionToken(rawToken, candidate?.tokenVerifier) || candidate === undefined)
    return null;
  return database.db.transaction(async (transaction) => {
    let organization: Readonly<{ id: string; name: string; role: Role; slug: string }> | undefined;
    if (candidate.activeOrganizationId !== null) {
      const scope = await transaction.execute<{
        id: string;
        name: string;
        role: Role;
        slug: string;
      }>(
        sql`select ${organizations.id} as "id", ${organizations.name} as "name", ${organizations.slug} as "slug", ${organizationMemberships.role} as "role" from ${organizations} inner join ${organizationMemberships} on ${organizationMemberships.organizationId} = ${organizations.id} and ${organizationMemberships.userId} = ${candidate.userId} and ${organizationMemberships.status} = 'active' where ${organizations.id} = ${candidate.activeOrganizationId} and ${organizations.status} = 'active' for share of ${organizations}, ${organizationMemberships}`,
      );
      organization = scope.rows[0];
    }
    const userResult = await transaction.execute<{
      displayName: string;
      normalizedEmail: string;
      status: string;
    }>(
      sql`select ${users.displayName} as "displayName", ${users.normalizedEmail} as "normalizedEmail", ${users.status} as "status" from ${users} where ${users.id} = ${candidate.userId} for share`,
    );
    const sessionResult = await transaction.execute<{
      activeOrganizationId: string | null;
      authenticatedAt: Date;
      authenticationMethod: 'development' | 'password' | 'password_mfa' | 'password_recovery';
      expiresAt: Date;
      id: string;
      idleExpiresAt: Date;
      lastUsedAt: Date;
      mfaVerifiedAt: Date | null;
      revokedAt: Date | null;
      tokenVerifier: string;
      userId: string;
      verifierVersion: number;
    }>(
      sql`select ${userSessions.id} as "id", ${userSessions.userId} as "userId", ${userSessions.activeOrganizationId} as "activeOrganizationId", ${userSessions.authenticatedAt} as "authenticatedAt", ${userSessions.authenticationMethod} as "authenticationMethod", ${userSessions.expiresAt} as "expiresAt", ${userSessions.idleExpiresAt} as "idleExpiresAt", ${userSessions.lastUsedAt} as "lastUsedAt", ${userSessions.mfaVerifiedAt} as "mfaVerifiedAt", ${userSessions.revokedAt} as "revokedAt", ${userSessions.tokenVerifier} as "tokenVerifier", ${userSessions.verifierVersion} as "verifierVersion" from ${userSessions} where ${userSessions.id} = ${candidate.id} for update`,
    );
    const session = sessionResult.rows[0];
    const user = userResult.rows[0];
    const databaseTimestamp =
      suppliedNow ??
      (await transaction.execute<{ now: Date | string }>(sql`select clock_timestamp() as "now"`))
        .rows[0]?.now;
    const now = databaseTimestamp === undefined ? undefined : databaseDate(databaseTimestamp);
    if (
      now === undefined ||
      session === undefined ||
      user?.status !== 'active' ||
      session.userId !== candidate.userId ||
      session.activeOrganizationId !== candidate.activeOrganizationId ||
      !verifySessionToken(rawToken, session.tokenVerifier) ||
      session.verifierVersion !== 1 ||
      session.revokedAt !== null ||
      databaseDate(session.expiresAt) <= now ||
      databaseDate(session.idleExpiresAt) <= now ||
      (session.activeOrganizationId !== null &&
        (organization === undefined ||
          organization.id !== session.activeOrganizationId ||
          organization.role === undefined))
    ) {
      return null;
    }
    if (
      databaseDate(session.lastUsedAt).getTime() <=
      now.getTime() - SESSION_TOUCH_INTERVAL_MILLISECONDS
    ) {
      await transaction
        .update(userSessions)
        .set({
          idleExpiresAt: new Date(
            Math.min(
              databaseDate(session.expiresAt).getTime(),
              now.getTime() + idleTtlMilliseconds,
            ),
          ),
          lastUsedAt: now,
        })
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
      ...(organization === undefined
        ? {}
        : {
            activeOrganization: {
              id: organization.id,
              name: organization.name,
              slug: organization.slug,
            },
            role: organization.role,
          }),
      authenticatedAt: databaseDate(session.authenticatedAt),
      authenticationMethod: session.authenticationMethod,
      displayName: user.displayName,
      mfaVerifiedAt: session.mfaVerifiedAt === null ? null : databaseDate(session.mfaVerifiedAt),
      normalizedEmail: user.normalizedEmail,
      sessionId: session.id,
      userId: candidate.userId,
    };
  });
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
      .set({ revokedAt: now, revokedReason: 'logout' })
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
      .set({ revokedAt: now, revokedReason: 'account_disabled' })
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
  _now: Date = new Date(),
): Promise<CreatedOrganization> {
  void _now;
  const organizationId = randomUUID();
  const membershipId = randomUUID();
  const environmentId = randomUUID();
  try {
    return await database.db.transaction(async (transaction) => {
      const activeUser = await transaction.execute<{ id: string }>(
        sql`select id from ${users} where ${users.id} = ${context.userId} and ${users.status} = 'active' for update`,
      );
      if (activeUser.rows.length !== 1) throw new DomainError('unauthenticated');
      const sessionResult = await transaction.execute<{
        expiresAt: Date | string;
        idleExpiresAt: Date | string;
        revokedAt: Date | null;
      }>(
        sql`select ${userSessions.expiresAt} as "expiresAt", ${userSessions.idleExpiresAt} as "idleExpiresAt", ${userSessions.revokedAt} as "revokedAt" from ${userSessions} where ${userSessions.id} = ${context.sessionId} and ${userSessions.userId} = ${context.userId} for update`,
      );
      const databaseTimestamp = (
        await transaction.execute<{ now: Date | string }>(sql`select clock_timestamp() as "now"`)
      ).rows[0]?.now;
      const session = sessionResult.rows[0];
      const now = databaseTimestamp === undefined ? undefined : databaseDate(databaseTimestamp);
      if (
        now === undefined ||
        session === undefined ||
        session.revokedAt !== null ||
        databaseDate(session.expiresAt) <= now ||
        databaseDate(session.idleExpiresAt) <= now
      ) {
        throw new DomainError('unauthenticated');
      }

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
