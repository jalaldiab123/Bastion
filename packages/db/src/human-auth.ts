import { randomUUID } from 'node:crypto';

import { and, desc, eq, isNull, sql } from 'drizzle-orm';

import {
  canGrantRole,
  decryptTotpSecret,
  encryptTotpSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  hashPassword,
  hashRecoveryCode,
  issueHumanToken,
  issueSessionToken,
  isRecoveryCode,
  parseHumanToken,
  passwordNeedsRehash,
  performDummyPasswordVerification,
  safeClientLabel,
  totpSetupUri,
  validatePassword,
  verifyHumanToken,
  verifyPassword,
  verifyTotpCode,
  type IssuedHumanToken,
  type IssuedSessionToken,
} from '@bastion/auth';
import type { HumanAuthConfig } from '@bastion/config';
import {
  DomainError,
  type HumanAuthenticationMethod,
  type HumanAuthRateScope,
  type Role,
} from '@bastion/shared';

import { auditEventRow, createAuditEvent } from './audit-writer.js';
import type { SessionContext } from './domain.js';
import { hasDatabaseErrorCode } from './domain.js';
import type { DatabaseRuntime } from './index.js';
import {
  auditEvents,
  emailVerificationTokens,
  environments,
  humanAuthenticationRateLimits,
  humanMfaCredentials,
  humanMfaRecoveryCodes,
  humanPasswordCredentials,
  humanPreAuthenticationChallenges,
  organizationInvitations,
  organizationMemberships,
  organizations,
  passwordResetTokens,
  users,
  userSessions,
} from './schema.js';
import {
  authorizeTenantMutation,
  authorizeTenantRead,
  type TenantTransaction,
} from './tenant-access.js';

function configuredRateLimit(config: HumanAuthConfig): RateLimit {
  return Object.freeze({
    requests: config.rateLimitRequests,
    windowSeconds: config.rateLimitWindowSeconds,
  });
}

class InvalidHumanAuthenticationRollback extends Error {
  constructor() {
    super('invalid-human-authentication');
  }
}

export class HumanAuthenticationRateLimitError extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super('human-authentication-rate-limited');
  }
}

export type PasswordLoginResult =
  | Readonly<{ kind: 'authenticated'; rawSessionToken: string }>
  | Readonly<{ kind: 'mfa_required'; rawChallengeToken: string }>
  | Readonly<{ kind: 'rejected' }>;

export type OrganizationInvitationView = Readonly<{
  createdAt: Date;
  expiresAt: Date;
  id: string;
  normalizedEmail: string;
  role: Role;
  state: 'accepted' | 'expired' | 'pending' | 'revoked';
}>;

export type HumanSessionView = Readonly<{
  authenticationMethod: HumanAuthenticationMethod;
  clientLabel: string;
  createdAt: Date;
  current: boolean;
  expiresAt: Date;
  id: string;
  lastUsedAt: Date;
  revokedAt: Date | null;
}>;

export type HumanLinkTokenKind = 'invitation' | 'password_reset' | 'verification';

type RateLimit = Readonly<{ requests: number; windowSeconds: number }>;

type DatabaseTimestamp = Date | string;

type LockedMfaFactor = Readonly<{
  credential:
    | Readonly<{
        authenticationTag: Buffer;
        confirmedAt: Date | null;
        encryptedSecret: Buffer;
        keyId: string;
        lastAcceptedStep: number | null;
        nonce: Buffer;
      }>
    | undefined;
  recoveryCodeId: string | undefined;
}>;

function databaseDate(value: DatabaseTimestamp): Date {
  const parsed = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(parsed.getTime())) throw new Error('invalid database timestamp');
  return parsed;
}

async function databaseNow(transaction: TenantTransaction): Promise<Date> {
  const result = await transaction.execute<{ now: Date }>(sql`select clock_timestamp() as "now"`);
  const now = result.rows[0]?.now;
  if (now === undefined) throw new Error('database time unavailable');
  return databaseDate(now);
}

async function lockMfaFactor(
  transaction: TenantTransaction,
  userId: string,
  code: string | undefined,
): Promise<LockedMfaFactor> {
  const credential = await transaction.execute<{
    authenticationTag: Buffer;
    confirmedAt: Date | null;
    encryptedSecret: Buffer;
    keyId: string;
    lastAcceptedStep: number | null;
    nonce: Buffer;
  }>(
    sql`select ${humanMfaCredentials.authenticationTag} as "authenticationTag", ${humanMfaCredentials.confirmedAt} as "confirmedAt", ${humanMfaCredentials.encryptedSecret} as "encryptedSecret", ${humanMfaCredentials.keyId} as "keyId", ${humanMfaCredentials.lastAcceptedStep} as "lastAcceptedStep", ${humanMfaCredentials.nonce} as "nonce" from ${humanMfaCredentials} where ${humanMfaCredentials.userId} = ${userId} for update`,
  );
  if (code === undefined || !isRecoveryCode(code)) {
    return { credential: credential.rows[0], recoveryCodeId: undefined };
  }
  const recovery = await transaction.execute<{ id: string }>(
    sql`select ${humanMfaRecoveryCodes.id} as "id" from ${humanMfaRecoveryCodes} where ${humanMfaRecoveryCodes.userId} = ${userId} and ${humanMfaRecoveryCodes.verifier} = ${hashRecoveryCode(code)} and ${humanMfaRecoveryCodes.consumedAt} is null and ${humanMfaRecoveryCodes.revokedAt} is null for update`,
  );
  return { credential: credential.rows[0], recoveryCodeId: recovery.rows[0]?.id };
}

async function consumeMfaFactor(
  transaction: TenantTransaction,
  locked: LockedMfaFactor,
  userId: string,
  code: string | undefined,
  config: HumanAuthConfig,
  now: Date,
): Promise<'recovery' | 'totp' | null> {
  const credential = locked.credential;
  if (credential === undefined || credential.confirmedAt === null || code === undefined) {
    return null;
  }
  if (isRecoveryCode(code)) {
    if (locked.recoveryCodeId === undefined) return null;
    const consumed = await transaction
      .update(humanMfaRecoveryCodes)
      .set({ consumedAt: now })
      .where(
        and(
          eq(humanMfaRecoveryCodes.id, locked.recoveryCodeId),
          eq(humanMfaRecoveryCodes.userId, userId),
          isNull(humanMfaRecoveryCodes.consumedAt),
          isNull(humanMfaRecoveryCodes.revokedAt),
        ),
      )
      .returning({ id: humanMfaRecoveryCodes.id });
    return consumed.length === 1 ? 'recovery' : null;
  }
  const key = config.mfaEncryptionKeys.get(credential.keyId);
  if (key === undefined) throw new Error('MFA key unavailable');
  const secret = decryptTotpSecret(
    {
      authenticationTag: credential.authenticationTag,
      ciphertext: credential.encryptedSecret,
      keyId: credential.keyId,
      nonce: credential.nonce,
      version: 1,
    },
    { id: credential.keyId, key },
    userId,
  );
  const step = verifyTotpCode(secret, code, now, credential.lastAcceptedStep);
  if (step === null) return null;
  await transaction
    .update(humanMfaCredentials)
    .set({ lastAcceptedStep: step, updatedAt: now })
    .where(eq(humanMfaCredentials.userId, userId));
  return 'totp';
}

async function consumeRateLimit(
  transaction: TenantTransaction,
  scope: HumanAuthRateScope,
  keyDigest: Buffer,
  now: Date,
  limit: RateLimit,
): Promise<void> {
  const current = await transaction.execute<{
    requestCount: number;
    windowStartedAt: Date;
  }>(
    sql`select ${humanAuthenticationRateLimits.requestCount} as "requestCount", ${humanAuthenticationRateLimits.windowStartedAt} as "windowStartedAt" from ${humanAuthenticationRateLimits} where ${humanAuthenticationRateLimits.scope} = ${scope} and ${humanAuthenticationRateLimits.keyDigest} = ${keyDigest} for update`,
  );
  const row = current.rows[0];
  if (row === undefined) {
    await transaction.insert(humanAuthenticationRateLimits).values({
      keyDigest,
      requestCount: 1,
      scope,
      updatedAt: now,
      windowStartedAt: now,
    });
    return;
  }
  const windowEndsAt = new Date(
    databaseDate(row.windowStartedAt).getTime() + limit.windowSeconds * 1_000,
  );
  if (windowEndsAt <= now) {
    await transaction
      .update(humanAuthenticationRateLimits)
      .set({ requestCount: 1, updatedAt: now, windowStartedAt: now })
      .where(
        and(
          eq(humanAuthenticationRateLimits.scope, scope),
          eq(humanAuthenticationRateLimits.keyDigest, keyDigest),
        ),
      );
    return;
  }
  if (row.requestCount >= limit.requests) {
    throw new HumanAuthenticationRateLimitError(
      Math.max(1, Math.ceil((windowEndsAt.getTime() - now.getTime()) / 1_000)),
    );
  }
  await transaction
    .update(humanAuthenticationRateLimits)
    .set({ requestCount: row.requestCount + 1, updatedAt: now })
    .where(
      and(
        eq(humanAuthenticationRateLimits.scope, scope),
        eq(humanAuthenticationRateLimits.keyDigest, keyDigest),
      ),
    );
}

async function activeOrganizationForUser(
  transaction: TenantTransaction,
  userId: string,
): Promise<string | null> {
  const result = await transaction.execute<{ organizationId: string }>(
    sql`select ${organizationMemberships.organizationId} as "organizationId" from ${organizationMemberships} inner join ${organizations} on ${organizations.id} = ${organizationMemberships.organizationId} where ${organizationMemberships.userId} = ${userId} and ${organizationMemberships.status} = 'active' and ${organizations.status} = 'active' order by ${organizationMemberships.createdAt}, ${organizationMemberships.id} limit 1`,
  );
  return result.rows[0]?.organizationId ?? null;
}

async function insertHumanSession(
  transaction: TenantTransaction,
  input: Readonly<{
    activeOrganizationId: string | null;
    clientLabel: string;
    config: HumanAuthConfig;
    issued: IssuedSessionToken;
    method: Exclude<HumanAuthenticationMethod, 'development'>;
    mfaVerifiedAt?: Date;
    now: Date;
    userId: string;
  }>,
): Promise<void> {
  await transaction.insert(userSessions).values({
    activeOrganizationId: input.activeOrganizationId,
    authenticatedAt: input.now,
    authenticationMethod: input.method,
    clientLabel: input.clientLabel,
    createdAt: input.now,
    expiresAt: new Date(input.now.getTime() + input.config.absoluteSessionTtlSeconds * 1_000),
    id: input.issued.sessionId,
    idleExpiresAt: new Date(input.now.getTime() + input.config.sessionIdleTtlSeconds * 1_000),
    lastUsedAt: input.now,
    ...(input.mfaVerifiedAt === undefined ? {} : { mfaVerifiedAt: input.mfaVerifiedAt }),
    revokedAt: null,
    tokenVerifier: input.issued.verifier,
    userId: input.userId,
    verifierVersion: 1,
  });
}

function invitationState(
  row: {
    acceptedAt: Date | null;
    expiresAt: Date;
    revokedAt: Date | null;
  },
  now: Date,
): OrganizationInvitationView['state'] {
  if (row.acceptedAt !== null) return 'accepted';
  if (row.revokedAt !== null) return 'revoked';
  return databaseDate(row.expiresAt) <= now ? 'expired' : 'pending';
}

async function preverifyChallengeToken(
  database: DatabaseRuntime,
  challengeId: string,
  challengeType:
    'invitation_exchange' | 'mfa_login' | 'password_reset_exchange' | 'verification_exchange',
  rawChallengeToken: string,
): Promise<boolean> {
  const candidate = await database.db
    .select({ tokenVerifier: humanPreAuthenticationChallenges.tokenVerifier })
    .from(humanPreAuthenticationChallenges)
    .where(
      and(
        eq(humanPreAuthenticationChallenges.id, challengeId),
        eq(humanPreAuthenticationChallenges.type, challengeType),
      ),
    )
    .limit(1);
  return verifyHumanToken(rawChallengeToken, candidate[0]?.tokenVerifier);
}

export async function exchangeHumanLinkToken(
  database: DatabaseRuntime,
  rawToken: string,
  kind: HumanLinkTokenKind,
  challengeTtlSeconds: number,
): Promise<string> {
  const parsed = parseHumanToken(rawToken, kind);
  if (parsed === null) {
    verifyHumanToken(rawToken);
    throw new DomainError('unauthenticated');
  }
  const challenge = issueHumanToken('mfa_challenge');
  try {
    await database.db.transaction(async (transaction) => {
      if (kind === 'invitation') {
        const token = await transaction.execute<{
          acceptedAt: Date | null;
          expiresAt: Date;
          revokedAt: Date | null;
          tokenVerifier: Buffer;
        }>(
          sql`select ${organizationInvitations.tokenVerifier} as "tokenVerifier", ${organizationInvitations.expiresAt} as "expiresAt", ${organizationInvitations.acceptedAt} as "acceptedAt", ${organizationInvitations.revokedAt} as "revokedAt" from ${organizationInvitations} where ${organizationInvitations.id} = ${parsed.id} for update`,
        );
        const row = token.rows[0];
        const now = await databaseNow(transaction);
        if (
          row === undefined ||
          !verifyHumanToken(rawToken, row.tokenVerifier) ||
          row.acceptedAt !== null ||
          row.revokedAt !== null ||
          databaseDate(row.expiresAt) <= now
        ) {
          throw new InvalidHumanAuthenticationRollback();
        }
        await transaction
          .update(humanPreAuthenticationChallenges)
          .set({ revokedAt: now })
          .where(
            and(
              eq(humanPreAuthenticationChallenges.invitationId, parsed.id),
              eq(humanPreAuthenticationChallenges.type, 'invitation_exchange'),
              isNull(humanPreAuthenticationChallenges.consumedAt),
              isNull(humanPreAuthenticationChallenges.revokedAt),
            ),
          );
        await transaction.insert(humanPreAuthenticationChallenges).values({
          createdAt: now,
          expiresAt: new Date(now.getTime() + challengeTtlSeconds * 1_000),
          failureCount: 0,
          id: challenge.id,
          invitationId: parsed.id,
          tokenVerifier: challenge.verifier,
          type: 'invitation_exchange',
        });
        return;
      }
      const table = kind === 'password_reset' ? passwordResetTokens : emailVerificationTokens;
      const token = await transaction.execute<{
        consumedAt: Date | null;
        expiresAt: Date;
        id: string;
        revokedAt: Date | null;
        tokenVerifier: Buffer;
        userId: string;
      }>(
        sql`select ${table.userId} as "userId", ${table.tokenVerifier} as "tokenVerifier", ${table.expiresAt} as "expiresAt", ${table.consumedAt} as "consumedAt", ${table.revokedAt} as "revokedAt" from ${table} where ${table.id} = ${parsed.id} for update`,
      );
      const row = token.rows[0];
      const now = await databaseNow(transaction);
      if (
        row === undefined ||
        !verifyHumanToken(rawToken, row.tokenVerifier) ||
        row.consumedAt !== null ||
        row.revokedAt !== null ||
        databaseDate(row.expiresAt) <= now
      ) {
        throw new InvalidHumanAuthenticationRollback();
      }
      const challengeType =
        kind === 'password_reset' ? 'password_reset_exchange' : 'verification_exchange';
      await transaction
        .update(humanPreAuthenticationChallenges)
        .set({ revokedAt: now })
        .where(
          and(
            eq(humanPreAuthenticationChallenges.userId, row.userId),
            eq(humanPreAuthenticationChallenges.type, challengeType),
            isNull(humanPreAuthenticationChallenges.consumedAt),
            isNull(humanPreAuthenticationChallenges.revokedAt),
          ),
        );
      await transaction.insert(humanPreAuthenticationChallenges).values({
        createdAt: now,
        expiresAt: new Date(now.getTime() + challengeTtlSeconds * 1_000),
        failureCount: 0,
        id: challenge.id,
        tokenVerifier: challenge.verifier,
        type: challengeType,
        userId: row.userId,
      });
    });
    return challenge.rawToken;
  } catch (error) {
    if (error instanceof InvalidHumanAuthenticationRollback) {
      throw new DomainError('unauthenticated');
    }
    throw error;
  }
}

export async function bootstrapProductionOwner(
  database: DatabaseRuntime,
  input: Readonly<{
    displayEmail: string;
    displayName: string;
    invitationTtlSeconds: number;
    normalizedEmail: string;
    organizationName: string;
    organizationSlug: string;
  }>,
): Promise<Readonly<{ invitation: IssuedHumanToken; organizationId: string }>> {
  const invitation = issueHumanToken('invitation');
  try {
    return await database.db.transaction(async (transaction) => {
      const now = await databaseNow(transaction);
      const existing = await transaction.execute<{
        identityProvider: string;
        organizationId: string | null;
        status: string;
        userId: string;
      }>(
        sql`select ${users.id} as "userId", ${users.identityProvider} as "identityProvider", ${users.status} as "status", (select ${organizationInvitations.organizationId} from ${organizationInvitations} inner join ${organizations} on ${organizations.id} = ${organizationInvitations.organizationId} where ${organizationInvitations.normalizedEmail} = ${input.normalizedEmail} and ${organizationInvitations.source} = 'bootstrap' and ${organizations.status} = 'pending' order by ${organizationInvitations.createdAt} desc limit 1) as "organizationId" from ${users} where ${users.normalizedEmail} = ${input.normalizedEmail} for update`,
      );
      const prior = existing.rows[0];
      if (
        prior !== undefined &&
        (prior.identityProvider !== 'local_password' ||
          prior.status !== 'pending_verification' ||
          prior.organizationId === null)
      ) {
        throw new DomainError('conflict');
      }
      const userId = prior?.userId ?? randomUUID();
      let organizationId = prior?.organizationId ?? null;
      if (prior === undefined) {
        await transaction.insert(users).values({
          createdAt: now,
          displayEmail: input.displayEmail,
          displayName: input.displayName,
          id: userId,
          identityProvider: 'local_password',
          identitySubject: userId,
          normalizedEmail: input.normalizedEmail,
          securityUpdatedAt: now,
          status: 'pending_verification',
          updatedAt: now,
        });
      }
      if (organizationId === null) {
        organizationId = randomUUID();
        await transaction.insert(organizations).values({
          createdAt: now,
          createdByUserId: userId,
          id: organizationId,
          name: input.organizationName,
          slug: input.organizationSlug,
          status: 'pending',
          updatedAt: now,
        });
      }
      await transaction
        .update(organizationInvitations)
        .set({ revokedAt: now, updatedAt: now })
        .where(
          and(
            eq(organizationInvitations.organizationId, organizationId),
            eq(organizationInvitations.normalizedEmail, input.normalizedEmail),
            isNull(organizationInvitations.acceptedAt),
            isNull(organizationInvitations.revokedAt),
          ),
        );
      await transaction.insert(organizationInvitations).values({
        createdAt: now,
        expiresAt: new Date(now.getTime() + input.invitationTtlSeconds * 1_000),
        id: invitation.id,
        normalizedEmail: input.normalizedEmail,
        organizationId,
        role: 'owner',
        source: 'bootstrap',
        tokenVerifier: invitation.verifier,
        tokenVersion: 1,
        updatedAt: now,
      });
      return { invitation, organizationId };
    });
  } catch (error) {
    if (hasDatabaseErrorCode(error, '23505')) throw new DomainError('conflict');
    throw error;
  }
}

export async function listOrganizationInvitations(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
): Promise<readonly OrganizationInvitationView[]> {
  return database.db.transaction(async (transaction) => {
    await authorizeTenantRead(transaction, context, organizationId, 'invitations:view');
    const now = await databaseNow(transaction);
    const rows = await transaction
      .select({
        acceptedAt: organizationInvitations.acceptedAt,
        createdAt: organizationInvitations.createdAt,
        expiresAt: organizationInvitations.expiresAt,
        id: organizationInvitations.id,
        normalizedEmail: organizationInvitations.normalizedEmail,
        revokedAt: organizationInvitations.revokedAt,
        role: organizationInvitations.role,
      })
      .from(organizationInvitations)
      .where(eq(organizationInvitations.organizationId, organizationId))
      .orderBy(desc(organizationInvitations.createdAt), desc(organizationInvitations.id))
      .limit(100);
    return rows.map((row) => ({
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      id: row.id,
      normalizedEmail: row.normalizedEmail,
      role: row.role,
      state: invitationState(row, now),
    }));
  });
}

export async function createOrganizationInvitation(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  input: Readonly<{
    config: HumanAuthConfig;
    manageRateKey: Buffer;
    normalizedEmail: string;
    role: Role;
  }>,
  requestId: string,
): Promise<IssuedHumanToken> {
  const invitation = issueHumanToken('invitation');
  try {
    await database.db.transaction(async (transaction) => {
      const authorizationNow = await databaseNow(transaction);
      const { actorRole } = await authorizeTenantMutation(
        transaction,
        context,
        organizationId,
        'invitations:create',
        authorizationNow,
      );
      const rateNow = await databaseNow(transaction);
      await consumeRateLimit(
        transaction,
        'invitation_manage',
        input.manageRateKey,
        rateNow,
        configuredRateLimit(input.config),
      );
      const now = await databaseNow(transaction);
      if (!canGrantRole(actorRole, input.role)) throw new DomainError('forbidden');
      const existingMember = await transaction.execute<{ id: string }>(
        sql`select ${organizationMemberships.id} as "id" from ${organizationMemberships} inner join ${users} on ${users.id} = ${organizationMemberships.userId} where ${organizationMemberships.organizationId} = ${organizationId} and ${users.normalizedEmail} = ${input.normalizedEmail} limit 1`,
      );
      if (existingMember.rows.length !== 0) throw new DomainError('conflict');
      await transaction.insert(organizationInvitations).values({
        createdAt: now,
        expiresAt: new Date(now.getTime() + input.config.invitationTtlSeconds * 1_000),
        id: invitation.id,
        invitedByUserId: context.userId,
        normalizedEmail: input.normalizedEmail,
        organizationId,
        role: input.role,
        source: 'member',
        tokenVerifier: invitation.verifier,
        tokenVersion: 1,
        updatedAt: now,
      });
      await transaction.insert(auditEvents).values(
        auditEventRow(
          createAuditEvent({
            actorType: 'user',
            actorUserId: context.userId,
            eventType: 'invitation.created',
            metadata: { role: input.role, source: 'member' },
            now,
            organizationId,
            requestId,
            targetId: invitation.id,
            targetType: 'invitation',
          }),
        ),
      );
    });
    return invitation;
  } catch (error) {
    if (hasDatabaseErrorCode(error, '23505')) throw new DomainError('conflict');
    throw error;
  }
}

export async function revokeOrganizationInvitation(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  invitationId: string,
  requestId: string,
): Promise<void> {
  await database.db.transaction(async (transaction) => {
    const authorizationNow = await databaseNow(transaction);
    await authorizeTenantMutation(
      transaction,
      context,
      organizationId,
      'invitations:revoke',
      authorizationNow,
    );
    const now = await databaseNow(transaction);
    const changed = await transaction
      .update(organizationInvitations)
      .set({ revokedAt: now, updatedAt: now })
      .where(
        and(
          eq(organizationInvitations.organizationId, organizationId),
          eq(organizationInvitations.id, invitationId),
          eq(organizationInvitations.source, 'member'),
          isNull(organizationInvitations.acceptedAt),
          isNull(organizationInvitations.revokedAt),
        ),
      )
      .returning({ id: organizationInvitations.id, role: organizationInvitations.role });
    const row = changed[0];
    if (row === undefined) throw new DomainError('not_found');
    await transaction.insert(auditEvents).values(
      auditEventRow(
        createAuditEvent({
          actorType: 'user',
          actorUserId: context.userId,
          eventType: 'invitation.revoked',
          metadata: { role: row.role },
          now,
          organizationId,
          requestId,
          targetId: row.id,
          targetType: 'invitation',
        }),
      ),
    );
  });
}

export async function resendOrganizationInvitation(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  invitationId: string,
  config: HumanAuthConfig,
  manageRateKey: Buffer,
  requestId: string,
): Promise<Readonly<{ normalizedEmail: string; token: IssuedHumanToken }>> {
  const token = issueHumanToken('invitation');
  return database.db.transaction(async (transaction) => {
    const authorizationNow = await databaseNow(transaction);
    await authorizeTenantMutation(
      transaction,
      context,
      organizationId,
      'invitations:resend',
      authorizationNow,
    );
    const rateNow = await databaseNow(transaction);
    await consumeRateLimit(
      transaction,
      'invitation_manage',
      manageRateKey,
      rateNow,
      configuredRateLimit(config),
    );
    const invitation = await transaction.execute<{ normalizedEmail: string; role: Role }>(
      sql`select ${organizationInvitations.normalizedEmail} as "normalizedEmail", ${organizationInvitations.role} as "role" from ${organizationInvitations} where ${organizationInvitations.organizationId} = ${organizationId} and ${organizationInvitations.id} = ${invitationId} and ${organizationInvitations.source} = 'member' and ${organizationInvitations.acceptedAt} is null and ${organizationInvitations.revokedAt} is null for update`,
    );
    const row = invitation.rows[0];
    if (row === undefined) throw new DomainError('not_found');
    const now = await databaseNow(transaction);
    await transaction
      .update(humanPreAuthenticationChallenges)
      .set({ revokedAt: now })
      .where(
        and(
          eq(humanPreAuthenticationChallenges.invitationId, invitationId),
          isNull(humanPreAuthenticationChallenges.consumedAt),
          isNull(humanPreAuthenticationChallenges.revokedAt),
        ),
      );
    await transaction
      .update(organizationInvitations)
      .set({
        expiresAt: new Date(now.getTime() + config.invitationTtlSeconds * 1_000),
        tokenVerifier: token.verifier,
        tokenVersion: sql`${organizationInvitations.tokenVersion} + 1`,
        updatedAt: now,
      })
      .where(
        and(
          eq(organizationInvitations.organizationId, organizationId),
          eq(organizationInvitations.id, invitationId),
        ),
      );
    await transaction.insert(auditEvents).values(
      auditEventRow(
        createAuditEvent({
          actorType: 'user',
          actorUserId: context.userId,
          eventType: 'invitation.resent',
          metadata: { role: row.role },
          now,
          organizationId,
          requestId,
          targetId: invitationId,
          targetType: 'invitation',
        }),
      ),
    );
    return { normalizedEmail: row.normalizedEmail, token };
  });
}

export async function revokeUndeliveredInvitation(
  database: DatabaseRuntime,
  organizationId: string,
  invitationId: string,
): Promise<void> {
  await database.db.transaction(async (transaction) => {
    const now = await databaseNow(transaction);
    await transaction
      .update(organizationInvitations)
      .set({ revokedAt: now, updatedAt: now })
      .where(
        and(
          eq(organizationInvitations.organizationId, organizationId),
          eq(organizationInvitations.id, invitationId),
          isNull(organizationInvitations.acceptedAt),
          isNull(organizationInvitations.revokedAt),
        ),
      );
  });
}

export async function loginWithPassword(
  database: DatabaseRuntime,
  input: Readonly<{
    accountRateKey: Buffer;
    clientUserAgent: string | null;
    config: HumanAuthConfig;
    networkRateKey: Buffer;
    normalizedEmail: string;
    password: string;
    requestId: string;
  }>,
): Promise<PasswordLoginResult> {
  const candidate = await database.db
    .select({
      passwordHash: humanPasswordCredentials.passwordHash,
      userId: users.id,
    })
    .from(users)
    .innerJoin(humanPasswordCredentials, eq(humanPasswordCredentials.userId, users.id))
    .where(
      and(
        eq(users.normalizedEmail, input.normalizedEmail),
        eq(users.identityProvider, 'local_password'),
      ),
    )
    .limit(1);
  const candidateRow = candidate[0];
  const passwordVerified =
    candidateRow === undefined
      ? (await performDummyPasswordVerification(input.password), false)
      : await verifyPassword(candidateRow.passwordHash, input.password);
  const challenge = issueHumanToken('mfa_challenge');
  const issuedSession = issueSessionToken();
  return database.db.transaction(async (transaction) => {
    const rateNow = await databaseNow(transaction);
    await consumeRateLimit(
      transaction,
      'login_network',
      input.networkRateKey,
      rateNow,
      configuredRateLimit(input.config),
    );
    await consumeRateLimit(
      transaction,
      'login_account',
      input.accountRateKey,
      rateNow,
      configuredRateLimit(input.config),
    );
    const locked =
      candidateRow === undefined
        ? undefined
        : (
            await transaction.execute<{
              emailVerifiedAt: Date | null;
              passwordHash: string;
              status: string;
              userId: string;
            }>(
              sql`select ${users.id} as "userId", ${users.status} as "status", ${users.emailVerifiedAt} as "emailVerifiedAt", ${humanPasswordCredentials.passwordHash} as "passwordHash" from ${users} inner join ${humanPasswordCredentials} on ${humanPasswordCredentials.userId} = ${users.id} where ${users.id} = ${candidateRow.userId} and ${users.identityProvider} = 'local_password' for update of ${users}, ${humanPasswordCredentials}`,
            )
          ).rows[0];
    const valid =
      passwordVerified &&
      locked !== undefined &&
      locked.status === 'active' &&
      locked.emailVerifiedAt !== null &&
      locked.passwordHash === candidateRow?.passwordHash;
    if (!valid) {
      await transaction.insert(auditEvents).values(
        auditEventRow(
          createAuditEvent({
            actorType: 'anonymous',
            eventType: 'auth.password_login_failed',
            now: rateNow,
            outcome: 'failure',
            reasonCode: 'invalid_credentials',
            requestId: input.requestId,
            targetType: 'session',
          }),
        ),
      );
      return { kind: 'rejected' };
    }
    const mfa = await transaction.execute<{ confirmedAt: Date | null }>(
      sql`select ${humanMfaCredentials.confirmedAt} as "confirmedAt" from ${humanMfaCredentials} where ${humanMfaCredentials.userId} = ${locked.userId} for update`,
    );
    const now = await databaseNow(transaction);
    if (mfa.rows[0]?.confirmedAt !== null && mfa.rows[0]?.confirmedAt !== undefined) {
      await transaction
        .update(humanPreAuthenticationChallenges)
        .set({ revokedAt: now })
        .where(
          and(
            eq(humanPreAuthenticationChallenges.userId, locked.userId),
            eq(humanPreAuthenticationChallenges.type, 'mfa_login'),
            isNull(humanPreAuthenticationChallenges.consumedAt),
            isNull(humanPreAuthenticationChallenges.revokedAt),
          ),
        );
      await transaction.insert(humanPreAuthenticationChallenges).values({
        createdAt: now,
        expiresAt: new Date(now.getTime() + input.config.mfaChallengeTtlSeconds * 1_000),
        failureCount: 0,
        id: challenge.id,
        tokenVerifier: challenge.verifier,
        type: 'mfa_login',
        userId: locked.userId,
      });
      return { kind: 'mfa_required', rawChallengeToken: challenge.rawToken };
    }
    const activeOrganizationId = await activeOrganizationForUser(transaction, locked.userId);
    if (passwordNeedsRehash(locked.passwordHash)) {
      await transaction
        .update(humanPasswordCredentials)
        .set({ changedAt: now, passwordHash: await hashPassword(input.password) })
        .where(eq(humanPasswordCredentials.userId, locked.userId));
    }
    await insertHumanSession(transaction, {
      activeOrganizationId,
      clientLabel: safeClientLabel(input.clientUserAgent),
      config: input.config,
      issued: issuedSession,
      method: 'password',
      now,
      userId: locked.userId,
    });
    await transaction.insert(auditEvents).values(
      auditEventRow(
        createAuditEvent({
          actorType: 'user',
          actorUserId: locked.userId,
          eventType: 'auth.password_login_succeeded',
          metadata: { authenticationMethod: 'password' },
          now,
          ...(activeOrganizationId === null ? {} : { organizationId: activeOrganizationId }),
          requestId: input.requestId,
          targetId: issuedSession.sessionId,
          targetType: 'session',
        }),
      ),
    );
    return { kind: 'authenticated', rawSessionToken: issuedSession.rawToken };
  });
}

export async function completeMfaLogin(
  database: DatabaseRuntime,
  input: Readonly<{
    challengeRateKey: Buffer;
    clientUserAgent: string | null;
    code: string;
    config: HumanAuthConfig;
    rawChallengeToken: string;
    recoveryRateKey: Buffer;
    requestId: string;
  }>,
): Promise<string> {
  const parsed = parseHumanToken(input.rawChallengeToken, 'mfa_challenge');
  if (parsed === null) {
    verifyHumanToken(input.rawChallengeToken);
    throw new DomainError('unauthenticated');
  }
  const issuedSession = issueSessionToken();
  try {
    const authenticated = await database.db.transaction(async (transaction) => {
      const initialNow = await databaseNow(transaction);
      await consumeRateLimit(
        transaction,
        'mfa_challenge',
        input.challengeRateKey,
        initialNow,
        configuredRateLimit(input.config),
      );
      const challenge = await transaction.execute<{
        consumedAt: Date | null;
        expiresAt: Date;
        failureCount: number;
        revokedAt: Date | null;
        tokenVerifier: Buffer;
        userId: string | null;
      }>(
        sql`select ${humanPreAuthenticationChallenges.userId} as "userId", ${humanPreAuthenticationChallenges.tokenVerifier} as "tokenVerifier", ${humanPreAuthenticationChallenges.expiresAt} as "expiresAt", ${humanPreAuthenticationChallenges.consumedAt} as "consumedAt", ${humanPreAuthenticationChallenges.revokedAt} as "revokedAt", ${humanPreAuthenticationChallenges.failureCount} as "failureCount" from ${humanPreAuthenticationChallenges} where ${humanPreAuthenticationChallenges.id} = ${parsed.id} and ${humanPreAuthenticationChallenges.type} = 'mfa_login' for update`,
      );
      const row = challenge.rows[0];
      if (
        row === undefined ||
        !verifyHumanToken(input.rawChallengeToken, row.tokenVerifier) ||
        row.userId === null
      ) {
        throw new InvalidHumanAuthenticationRollback();
      }
      const user = await transaction.execute<{ status: string }>(
        sql`select ${users.status} as "status" from ${users} where ${users.id} = ${row.userId} and ${users.identityProvider} = 'local_password' for update`,
      );
      const mfa = await transaction.execute<{
        authenticationTag: Buffer;
        confirmedAt: Date | null;
        encryptedSecret: Buffer;
        envelopeVersion: number;
        keyId: string;
        lastAcceptedStep: number | null;
        nonce: Buffer;
      }>(
        sql`select ${humanMfaCredentials.authenticationTag} as "authenticationTag", ${humanMfaCredentials.confirmedAt} as "confirmedAt", ${humanMfaCredentials.encryptedSecret} as "encryptedSecret", ${humanMfaCredentials.envelopeVersion} as "envelopeVersion", ${humanMfaCredentials.keyId} as "keyId", ${humanMfaCredentials.lastAcceptedStep} as "lastAcceptedStep", ${humanMfaCredentials.nonce} as "nonce" from ${humanMfaCredentials} where ${humanMfaCredentials.userId} = ${row.userId} for update`,
      );
      const now = await databaseNow(transaction);
      const mfaRow = mfa.rows[0];
      if (
        user.rows[0]?.status !== 'active' ||
        row.revokedAt !== null ||
        row.consumedAt !== null ||
        databaseDate(row.expiresAt) <= now ||
        mfaRow?.confirmedAt === null ||
        mfaRow === undefined
      ) {
        throw new InvalidHumanAuthenticationRollback();
      }
      const keyBytes = input.config.mfaEncryptionKeys.get(mfaRow.keyId);
      if (keyBytes === undefined) throw new Error('MFA key unavailable');
      const secret = decryptTotpSecret(
        {
          authenticationTag: mfaRow.authenticationTag,
          ciphertext: mfaRow.encryptedSecret,
          keyId: mfaRow.keyId,
          nonce: mfaRow.nonce,
          version: 1,
        },
        { id: mfaRow.keyId, key: keyBytes },
        row.userId,
      );
      const step = verifyTotpCode(secret, input.code, now, mfaRow.lastAcceptedStep);
      let method: 'password_mfa' | 'password_recovery' = 'password_mfa';
      if (step === null) {
        let validRecovery = false;
        if (isRecoveryCode(input.code)) {
          await consumeRateLimit(
            transaction,
            'recovery_code',
            input.recoveryRateKey,
            now,
            configuredRateLimit(input.config),
          );
          const consumed = await transaction
            .update(humanMfaRecoveryCodes)
            .set({ consumedAt: now })
            .where(
              and(
                eq(humanMfaRecoveryCodes.userId, row.userId),
                eq(humanMfaRecoveryCodes.verifier, hashRecoveryCode(input.code)),
                isNull(humanMfaRecoveryCodes.consumedAt),
                isNull(humanMfaRecoveryCodes.revokedAt),
              ),
            )
            .returning({ id: humanMfaRecoveryCodes.id });
          validRecovery = consumed.length === 1;
        }
        if (!validRecovery) {
          const failureCount = Math.min(20, row.failureCount + 1);
          await transaction
            .update(humanPreAuthenticationChallenges)
            .set({
              failureCount,
              ...(failureCount >= 10 ? { revokedAt: now } : {}),
            })
            .where(eq(humanPreAuthenticationChallenges.id, parsed.id));
          return null;
        }
        method = 'password_recovery';
      } else {
        await transaction
          .update(humanMfaCredentials)
          .set({ lastAcceptedStep: step, updatedAt: now })
          .where(eq(humanMfaCredentials.userId, row.userId));
      }
      await transaction
        .update(humanPreAuthenticationChallenges)
        .set({ consumedAt: now })
        .where(eq(humanPreAuthenticationChallenges.id, parsed.id));
      const activeOrganizationId = await activeOrganizationForUser(transaction, row.userId);
      await insertHumanSession(transaction, {
        activeOrganizationId,
        clientLabel: safeClientLabel(input.clientUserAgent),
        config: input.config,
        issued: issuedSession,
        method,
        mfaVerifiedAt: now,
        now,
        userId: row.userId,
      });
      await transaction.insert(auditEvents).values(
        auditEventRow(
          createAuditEvent({
            actorType: 'user',
            actorUserId: row.userId,
            eventType:
              method === 'password_recovery'
                ? 'auth.recovery_code_used'
                : 'auth.password_login_succeeded',
            ...(method === 'password_recovery'
              ? {}
              : { metadata: { authenticationMethod: method } }),
            now,
            ...(activeOrganizationId === null ? {} : { organizationId: activeOrganizationId }),
            requestId: input.requestId,
            targetId: issuedSession.sessionId,
            targetType: 'session',
          }),
        ),
      );
      return issuedSession.rawToken;
    });
    if (authenticated === null) throw new DomainError('unauthenticated');
    return authenticated;
  } catch (error) {
    if (error instanceof InvalidHumanAuthenticationRollback) {
      throw new DomainError('unauthenticated');
    }
    throw error;
  }
}

export async function acceptOrganizationInvitation(
  database: DatabaseRuntime,
  input: Readonly<{
    acceptanceRateKey: Buffer;
    clientUserAgent: string | null;
    config: HumanAuthConfig;
    displayName: string;
    password: string;
    rawChallengeToken: string;
    requestId: string;
  }>,
): Promise<string> {
  const parsed = parseHumanToken(input.rawChallengeToken, 'mfa_challenge');
  if (parsed === null || !validatePassword(input.password)) {
    verifyHumanToken(input.rawChallengeToken);
    throw new DomainError('unauthenticated');
  }
  if (
    !(await preverifyChallengeToken(
      database,
      parsed.id,
      'invitation_exchange',
      input.rawChallengeToken,
    ))
  ) {
    throw new DomainError('unauthenticated');
  }
  const passwordHash = await hashPassword(input.password);
  const issuedSession = issueSessionToken();
  try {
    return await database.db.transaction(async (transaction) => {
      const rateNow = await databaseNow(transaction);
      await consumeRateLimit(
        transaction,
        'invitation_accept',
        input.acceptanceRateKey,
        rateNow,
        configuredRateLimit(input.config),
      );
      const candidate = await transaction.execute<{
        invitationId: string | null;
        organizationId: string;
        tokenVerifier: Buffer;
      }>(
        sql`select ${humanPreAuthenticationChallenges.invitationId} as "invitationId", ${humanPreAuthenticationChallenges.tokenVerifier} as "tokenVerifier", ${organizationInvitations.organizationId} as "organizationId" from ${humanPreAuthenticationChallenges} inner join ${organizationInvitations} on ${organizationInvitations.id} = ${humanPreAuthenticationChallenges.invitationId} where ${humanPreAuthenticationChallenges.id} = ${parsed.id} and ${humanPreAuthenticationChallenges.type} = 'invitation_exchange'`,
      );
      const candidateRow = candidate.rows[0];
      if (
        candidateRow === undefined ||
        candidateRow.invitationId === null ||
        !verifyHumanToken(input.rawChallengeToken, candidateRow.tokenVerifier)
      ) {
        throw new InvalidHumanAuthenticationRollback();
      }
      const organizationId = candidateRow.organizationId;
      const invitationId = candidateRow.invitationId;
      const organization = await transaction.execute<{ status: string }>(
        sql`select ${organizations.status} as "status" from ${organizations} where ${organizations.id} = ${organizationId} for update`,
      );
      const invitation = await transaction.execute<{
        acceptedAt: Date | null;
        expiresAt: Date;
        normalizedEmail: string;
        revokedAt: Date | null;
        role: Role;
        source: string;
        tokenVerifier: Buffer;
      }>(
        sql`select ${organizationInvitations.tokenVerifier} as "tokenVerifier", ${organizationInvitations.normalizedEmail} as "normalizedEmail", ${organizationInvitations.role} as "role", ${organizationInvitations.source} as "source", ${organizationInvitations.expiresAt} as "expiresAt", ${organizationInvitations.acceptedAt} as "acceptedAt", ${organizationInvitations.revokedAt} as "revokedAt" from ${organizationInvitations} where ${organizationInvitations.organizationId} = ${organizationId} and ${organizationInvitations.id} = ${invitationId} for update`,
      );
      const invitationRow = invitation.rows[0];
      if (invitationRow === undefined) {
        throw new InvalidHumanAuthenticationRollback();
      }
      const lockedChallenge = await transaction.execute<{
        consumedAt: Date | null;
        expiresAt: Date;
        revokedAt: Date | null;
        tokenVerifier: Buffer;
      }>(
        sql`select ${humanPreAuthenticationChallenges.tokenVerifier} as "tokenVerifier", ${humanPreAuthenticationChallenges.expiresAt} as "expiresAt", ${humanPreAuthenticationChallenges.consumedAt} as "consumedAt", ${humanPreAuthenticationChallenges.revokedAt} as "revokedAt" from ${humanPreAuthenticationChallenges} where ${humanPreAuthenticationChallenges.id} = ${parsed.id} and ${humanPreAuthenticationChallenges.invitationId} = ${invitationId} for update`,
      );
      const challengeRow = lockedChallenge.rows[0];
      const existingUser = await transaction.execute<{
        identityProvider: string;
        status: string;
        userId: string;
      }>(
        sql`select ${users.id} as "userId", ${users.identityProvider} as "identityProvider", ${users.status} as "status" from ${users} where ${users.normalizedEmail} = ${invitationRow.normalizedEmail} for update`,
      );
      const now = await databaseNow(transaction);
      if (
        invitationRow.acceptedAt !== null ||
        invitationRow.revokedAt !== null ||
        databaseDate(invitationRow.expiresAt) <= now ||
        challengeRow === undefined ||
        !verifyHumanToken(input.rawChallengeToken, challengeRow.tokenVerifier) ||
        challengeRow.consumedAt !== null ||
        challengeRow.revokedAt !== null ||
        databaseDate(challengeRow.expiresAt) <= now ||
        (invitationRow.source === 'bootstrap'
          ? organization.rows[0]?.status !== 'pending'
          : organization.rows[0]?.status !== 'active')
      ) {
        throw new InvalidHumanAuthenticationRollback();
      }
      const existing = existingUser.rows[0];
      if (existing !== undefined && existing.identityProvider !== 'local_password') {
        throw new InvalidHumanAuthenticationRollback();
      }
      const userId = existing?.userId ?? randomUUID();
      if (existing === undefined) {
        await transaction.insert(users).values({
          createdAt: now,
          displayEmail: invitationRow.normalizedEmail,
          displayName: input.displayName,
          emailVerifiedAt: now,
          id: userId,
          identityProvider: 'local_password',
          identitySubject: userId,
          normalizedEmail: invitationRow.normalizedEmail,
          securityUpdatedAt: now,
          status: 'active',
          updatedAt: now,
        });
      } else {
        if (existing.status !== 'pending_verification') {
          throw new InvalidHumanAuthenticationRollback();
        }
        await transaction
          .update(users)
          .set({
            displayName: input.displayName,
            emailVerifiedAt: now,
            securityUpdatedAt: now,
            status: 'active',
            updatedAt: now,
          })
          .where(eq(users.id, userId));
      }
      await transaction
        .insert(humanPasswordCredentials)
        .values({ changedAt: now, createdAt: now, passwordHash, userId })
        .onConflictDoUpdate({
          set: { changedAt: now, passwordHash },
          target: humanPasswordCredentials.userId,
        });
      const membershipId = randomUUID();
      await transaction.insert(organizationMemberships).values({
        createdAt: now,
        createdByUserId: userId,
        id: membershipId,
        organizationId,
        role: invitationRow.role,
        status: 'active',
        updatedAt: now,
        userId,
      });
      if (invitationRow.source === 'bootstrap') {
        await transaction
          .update(organizations)
          .set({ status: 'active', updatedAt: now })
          .where(eq(organizations.id, organizationId));
        await transaction.insert(environments).values({
          createdAt: now,
          createdByUserId: userId,
          id: randomUUID(),
          key: 'sandbox',
          name: 'Sandbox',
          organizationId,
          status: 'active',
          type: 'sandbox',
          updatedAt: now,
        });
      }
      await transaction
        .update(organizationInvitations)
        .set({ acceptedAt: now, acceptedByUserId: userId, updatedAt: now })
        .where(eq(organizationInvitations.id, invitationId));
      await transaction
        .update(humanPreAuthenticationChallenges)
        .set({ consumedAt: now })
        .where(eq(humanPreAuthenticationChallenges.id, parsed.id));
      await insertHumanSession(transaction, {
        activeOrganizationId: organizationId,
        clientLabel: safeClientLabel(input.clientUserAgent),
        config: input.config,
        issued: issuedSession,
        method: 'password',
        now,
        userId,
      });
      await transaction.insert(auditEvents).values(
        auditEventRow(
          createAuditEvent({
            actorType: 'user',
            actorUserId: userId,
            eventType: 'invitation.accepted',
            metadata: { role: invitationRow.role },
            now,
            organizationId,
            requestId: input.requestId,
            targetId: invitationId,
            targetType: 'invitation',
          }),
        ),
      );
      return issuedSession.rawToken;
    });
  } catch (error) {
    if (error instanceof InvalidHumanAuthenticationRollback) {
      throw new DomainError('unauthenticated');
    }
    if (hasDatabaseErrorCode(error, '23505')) throw new DomainError('conflict');
    throw error;
  }
}

export async function acceptOrganizationInvitationForExistingUser(
  database: DatabaseRuntime,
  context: SessionContext,
  rawChallengeToken: string,
  requestId: string,
): Promise<void> {
  const parsed = parseHumanToken(rawChallengeToken, 'mfa_challenge');
  if (parsed === null) {
    verifyHumanToken(rawChallengeToken);
    throw new DomainError('unauthenticated');
  }
  try {
    await database.db.transaction(async (transaction) => {
      const candidate = await transaction.execute<{
        invitationId: string | null;
        organizationId: string;
      }>(
        sql`select ${humanPreAuthenticationChallenges.invitationId} as "invitationId", ${organizationInvitations.organizationId} as "organizationId" from ${humanPreAuthenticationChallenges} inner join ${organizationInvitations} on ${organizationInvitations.id} = ${humanPreAuthenticationChallenges.invitationId} where ${humanPreAuthenticationChallenges.id} = ${parsed.id} and ${humanPreAuthenticationChallenges.type} = 'invitation_exchange'`,
      );
      const candidateRow = candidate.rows[0];
      if (candidateRow?.invitationId === null || candidateRow === undefined) {
        throw new InvalidHumanAuthenticationRollback();
      }
      const organizationId = candidateRow.organizationId;
      const invitationId = candidateRow.invitationId;
      const organization = await transaction.execute<{ status: string }>(
        sql`select ${organizations.status} as "status" from ${organizations} where ${organizations.id} = ${organizationId} for update`,
      );
      const invitation = await transaction.execute<{
        acceptedAt: Date | null;
        expiresAt: Date;
        normalizedEmail: string;
        revokedAt: Date | null;
        role: Role;
      }>(
        sql`select ${organizationInvitations.normalizedEmail} as "normalizedEmail", ${organizationInvitations.role} as "role", ${organizationInvitations.expiresAt} as "expiresAt", ${organizationInvitations.acceptedAt} as "acceptedAt", ${organizationInvitations.revokedAt} as "revokedAt" from ${organizationInvitations} where ${organizationInvitations.organizationId} = ${organizationId} and ${organizationInvitations.id} = ${invitationId} and ${organizationInvitations.source} = 'member' for update`,
      );
      const user = await transaction.execute<{
        emailVerifiedAt: Date | null;
        normalizedEmail: string;
        status: string;
      }>(
        sql`select ${users.normalizedEmail} as "normalizedEmail", ${users.status} as "status", ${users.emailVerifiedAt} as "emailVerifiedAt" from ${users} where ${users.id} = ${context.userId} and ${users.identityProvider} = 'local_password' for update`,
      );
      const session = await transaction.execute<{
        expiresAt: Date;
        idleExpiresAt: Date;
        revokedAt: Date | null;
      }>(
        sql`select ${userSessions.expiresAt} as "expiresAt", ${userSessions.idleExpiresAt} as "idleExpiresAt", ${userSessions.revokedAt} as "revokedAt" from ${userSessions} where ${userSessions.id} = ${context.sessionId} and ${userSessions.userId} = ${context.userId} for update`,
      );
      const challenge = await transaction.execute<{
        consumedAt: Date | null;
        expiresAt: Date;
        revokedAt: Date | null;
        tokenVerifier: Buffer;
      }>(
        sql`select ${humanPreAuthenticationChallenges.tokenVerifier} as "tokenVerifier", ${humanPreAuthenticationChallenges.expiresAt} as "expiresAt", ${humanPreAuthenticationChallenges.consumedAt} as "consumedAt", ${humanPreAuthenticationChallenges.revokedAt} as "revokedAt" from ${humanPreAuthenticationChallenges} where ${humanPreAuthenticationChallenges.id} = ${parsed.id} and ${humanPreAuthenticationChallenges.invitationId} = ${invitationId} for update`,
      );
      const now = await databaseNow(transaction);
      const invitationRow = invitation.rows[0];
      const userRow = user.rows[0];
      const sessionRow = session.rows[0];
      const challengeRow = challenge.rows[0];
      if (
        organization.rows[0]?.status !== 'active' ||
        invitationRow === undefined ||
        invitationRow.acceptedAt !== null ||
        invitationRow.revokedAt !== null ||
        databaseDate(invitationRow.expiresAt) <= now ||
        userRow?.status !== 'active' ||
        userRow.emailVerifiedAt === null ||
        userRow.normalizedEmail !== invitationRow.normalizedEmail ||
        sessionRow === undefined ||
        sessionRow.revokedAt !== null ||
        databaseDate(sessionRow.expiresAt) <= now ||
        databaseDate(sessionRow.idleExpiresAt) <= now ||
        challengeRow === undefined ||
        !verifyHumanToken(rawChallengeToken, challengeRow.tokenVerifier) ||
        challengeRow.consumedAt !== null ||
        challengeRow.revokedAt !== null ||
        databaseDate(challengeRow.expiresAt) <= now
      ) {
        throw new InvalidHumanAuthenticationRollback();
      }
      const membershipId = randomUUID();
      await transaction.insert(organizationMemberships).values({
        createdAt: now,
        createdByUserId: context.userId,
        id: membershipId,
        organizationId,
        role: invitationRow.role,
        status: 'active',
        updatedAt: now,
        userId: context.userId,
      });
      await transaction
        .update(organizationInvitations)
        .set({ acceptedAt: now, acceptedByUserId: context.userId, updatedAt: now })
        .where(eq(organizationInvitations.id, invitationId));
      await transaction
        .update(humanPreAuthenticationChallenges)
        .set({ consumedAt: now })
        .where(eq(humanPreAuthenticationChallenges.id, parsed.id));
      await transaction
        .update(userSessions)
        .set({ activeOrganizationId: organizationId })
        .where(eq(userSessions.id, context.sessionId));
      await transaction.insert(auditEvents).values(
        auditEventRow(
          createAuditEvent({
            actorType: 'user',
            actorUserId: context.userId,
            eventType: 'invitation.accepted',
            metadata: { role: invitationRow.role },
            now,
            organizationId,
            requestId,
            targetId: invitationId,
            targetType: 'invitation',
          }),
        ),
      );
    });
  } catch (error) {
    if (
      error instanceof InvalidHumanAuthenticationRollback ||
      hasDatabaseErrorCode(error, '23505')
    ) {
      throw new DomainError('unauthenticated');
    }
    throw error;
  }
}

export async function completeEmailVerification(
  database: DatabaseRuntime,
  rawChallengeToken: string,
): Promise<void> {
  const parsed = parseHumanToken(rawChallengeToken, 'mfa_challenge');
  if (parsed === null) {
    verifyHumanToken(rawChallengeToken);
    throw new DomainError('unauthenticated');
  }
  try {
    await database.db.transaction(async (transaction) => {
      const challenge = await transaction.execute<{
        consumedAt: Date | null;
        expiresAt: Date;
        revokedAt: Date | null;
        tokenVerifier: Buffer;
        userId: string | null;
      }>(
        sql`select ${humanPreAuthenticationChallenges.userId} as "userId", ${humanPreAuthenticationChallenges.tokenVerifier} as "tokenVerifier", ${humanPreAuthenticationChallenges.expiresAt} as "expiresAt", ${humanPreAuthenticationChallenges.consumedAt} as "consumedAt", ${humanPreAuthenticationChallenges.revokedAt} as "revokedAt" from ${humanPreAuthenticationChallenges} where ${humanPreAuthenticationChallenges.id} = ${parsed.id} and ${humanPreAuthenticationChallenges.type} = 'verification_exchange' for update`,
      );
      const challengeRow = challenge.rows[0];
      if (
        challengeRow === undefined ||
        challengeRow.userId === null ||
        !verifyHumanToken(rawChallengeToken, challengeRow.tokenVerifier)
      ) {
        throw new InvalidHumanAuthenticationRollback();
      }
      const user = await transaction.execute<{ status: string }>(
        sql`select ${users.status} as "status" from ${users} where ${users.id} = ${challengeRow.userId} and ${users.identityProvider} = 'local_password' for update`,
      );
      const token = await transaction.execute<{
        consumedAt: Date | null;
        expiresAt: Date;
        id: string;
        revokedAt: Date | null;
      }>(
        sql`select ${emailVerificationTokens.id} as "id", ${emailVerificationTokens.expiresAt} as "expiresAt", ${emailVerificationTokens.consumedAt} as "consumedAt", ${emailVerificationTokens.revokedAt} as "revokedAt" from ${emailVerificationTokens} where ${emailVerificationTokens.userId} = ${challengeRow.userId} and ${emailVerificationTokens.consumedAt} is null and ${emailVerificationTokens.revokedAt} is null order by ${emailVerificationTokens.createdAt} desc limit 1 for update`,
      );
      const now = await databaseNow(transaction);
      const tokenRow = token.rows[0];
      if (
        !['active', 'pending_verification'].includes(user.rows[0]?.status ?? '') ||
        tokenRow === undefined ||
        tokenRow.consumedAt !== null ||
        tokenRow.revokedAt !== null ||
        databaseDate(tokenRow.expiresAt) <= now ||
        challengeRow.consumedAt !== null ||
        challengeRow.revokedAt !== null ||
        databaseDate(challengeRow.expiresAt) <= now
      ) {
        throw new InvalidHumanAuthenticationRollback();
      }
      await transaction
        .update(users)
        .set({ emailVerifiedAt: now, status: 'active', updatedAt: now })
        .where(eq(users.id, challengeRow.userId));
      await transaction
        .update(emailVerificationTokens)
        .set({ consumedAt: now })
        .where(eq(emailVerificationTokens.id, tokenRow.id));
      await transaction
        .update(humanPreAuthenticationChallenges)
        .set({ consumedAt: now })
        .where(eq(humanPreAuthenticationChallenges.id, parsed.id));
    });
  } catch (error) {
    if (error instanceof InvalidHumanAuthenticationRollback)
      throw new DomainError('unauthenticated');
    throw error;
  }
}

export async function requestPasswordReset(
  database: DatabaseRuntime,
  input: Readonly<{
    accountRateKey: Buffer;
    config: HumanAuthConfig;
    networkRateKey: Buffer;
    normalizedEmail: string;
  }>,
): Promise<IssuedHumanToken | null> {
  const token = issueHumanToken('password_reset');
  return database.db.transaction(async (transaction) => {
    const now = await databaseNow(transaction);
    await consumeRateLimit(
      transaction,
      'forgot_password_network',
      input.networkRateKey,
      now,
      configuredRateLimit(input.config),
    );
    await consumeRateLimit(
      transaction,
      'forgot_password_account',
      input.accountRateKey,
      now,
      configuredRateLimit(input.config),
    );
    const user = await transaction.execute<{ userId: string }>(
      sql`select ${users.id} as "userId" from ${users} inner join ${humanPasswordCredentials} on ${humanPasswordCredentials.userId} = ${users.id} where ${users.normalizedEmail} = ${input.normalizedEmail} and ${users.identityProvider} = 'local_password' and ${users.status} = 'active' and ${users.emailVerifiedAt} is not null for update of ${users}, ${humanPasswordCredentials}`,
    );
    const userId = user.rows[0]?.userId;
    if (userId === undefined) return null;
    await transaction
      .update(passwordResetTokens)
      .set({ revokedAt: now })
      .where(
        and(
          eq(passwordResetTokens.userId, userId),
          isNull(passwordResetTokens.consumedAt),
          isNull(passwordResetTokens.revokedAt),
        ),
      );
    await transaction
      .update(humanPreAuthenticationChallenges)
      .set({ revokedAt: now })
      .where(
        and(
          eq(humanPreAuthenticationChallenges.userId, userId),
          eq(humanPreAuthenticationChallenges.type, 'password_reset_exchange'),
          isNull(humanPreAuthenticationChallenges.consumedAt),
          isNull(humanPreAuthenticationChallenges.revokedAt),
        ),
      );
    await transaction.insert(passwordResetTokens).values({
      createdAt: now,
      expiresAt: new Date(now.getTime() + input.config.passwordResetTtlSeconds * 1_000),
      id: token.id,
      tokenVerifier: token.verifier,
      userId,
    });
    return token;
  });
}

export async function completePasswordReset(
  database: DatabaseRuntime,
  rawChallengeToken: string,
  newPassword: string,
  resetRateKey: Buffer,
  config: HumanAuthConfig,
  requestId: string,
): Promise<string> {
  const parsed = parseHumanToken(rawChallengeToken, 'mfa_challenge');
  if (parsed === null || !validatePassword(newPassword)) {
    verifyHumanToken(rawChallengeToken);
    throw new DomainError('unauthenticated');
  }
  await database.db.transaction(async (transaction) => {
    const now = await databaseNow(transaction);
    await consumeRateLimit(
      transaction,
      'password_reset',
      resetRateKey,
      now,
      configuredRateLimit(config),
    );
  });
  if (
    !(await preverifyChallengeToken(
      database,
      parsed.id,
      'password_reset_exchange',
      rawChallengeToken,
    ))
  ) {
    throw new DomainError('unauthenticated');
  }
  const passwordHash = await hashPassword(newPassword);
  try {
    return await database.db.transaction(async (transaction) => {
      const challenge = await transaction.execute<{
        consumedAt: Date | null;
        expiresAt: Date;
        revokedAt: Date | null;
        tokenVerifier: Buffer;
        userId: string | null;
      }>(
        sql`select ${humanPreAuthenticationChallenges.userId} as "userId", ${humanPreAuthenticationChallenges.tokenVerifier} as "tokenVerifier", ${humanPreAuthenticationChallenges.expiresAt} as "expiresAt", ${humanPreAuthenticationChallenges.consumedAt} as "consumedAt", ${humanPreAuthenticationChallenges.revokedAt} as "revokedAt" from ${humanPreAuthenticationChallenges} where ${humanPreAuthenticationChallenges.id} = ${parsed.id} and ${humanPreAuthenticationChallenges.type} = 'password_reset_exchange' for update`,
      );
      const challengeRow = challenge.rows[0];
      if (
        challengeRow === undefined ||
        challengeRow.userId === null ||
        !verifyHumanToken(rawChallengeToken, challengeRow.tokenVerifier)
      ) {
        throw new InvalidHumanAuthenticationRollback();
      }
      const token = await transaction.execute<{
        consumedAt: Date | null;
        expiresAt: Date;
        id: string;
        revokedAt: Date | null;
        tokenVerifier: Buffer;
        userId: string;
      }>(
        sql`select ${passwordResetTokens.id} as "id", ${passwordResetTokens.userId} as "userId", ${passwordResetTokens.tokenVerifier} as "tokenVerifier", ${passwordResetTokens.expiresAt} as "expiresAt", ${passwordResetTokens.consumedAt} as "consumedAt", ${passwordResetTokens.revokedAt} as "revokedAt" from ${passwordResetTokens} where ${passwordResetTokens.userId} = ${challengeRow.userId} and ${passwordResetTokens.consumedAt} is null and ${passwordResetTokens.revokedAt} is null order by ${passwordResetTokens.createdAt} desc limit 1 for update`,
      );
      const row = token.rows[0];
      if (row === undefined) {
        throw new InvalidHumanAuthenticationRollback();
      }
      const user = await transaction.execute<{ normalizedEmail: string; status: string }>(
        sql`select ${users.normalizedEmail} as "normalizedEmail", ${users.status} as "status" from ${users} where ${users.id} = ${row.userId} and ${users.identityProvider} = 'local_password' for update`,
      );
      await transaction.execute(
        sql`select ${userSessions.id} from ${userSessions} where ${userSessions.userId} = ${row.userId} for update`,
      );
      const now = await databaseNow(transaction);
      if (
        user.rows[0]?.status !== 'active' ||
        row.consumedAt !== null ||
        row.revokedAt !== null ||
        databaseDate(row.expiresAt) <= now ||
        challengeRow.consumedAt !== null ||
        challengeRow.revokedAt !== null ||
        databaseDate(challengeRow.expiresAt) <= now
      ) {
        throw new InvalidHumanAuthenticationRollback();
      }
      await transaction
        .update(humanPasswordCredentials)
        .set({ changedAt: now, passwordHash })
        .where(eq(humanPasswordCredentials.userId, row.userId));
      await transaction
        .update(users)
        .set({ securityUpdatedAt: now, updatedAt: now })
        .where(eq(users.id, row.userId));
      await transaction
        .update(passwordResetTokens)
        .set({ consumedAt: now })
        .where(eq(passwordResetTokens.id, row.id));
      await transaction
        .update(humanPreAuthenticationChallenges)
        .set({ consumedAt: now })
        .where(eq(humanPreAuthenticationChallenges.id, parsed.id));
      await transaction
        .update(passwordResetTokens)
        .set({ revokedAt: now })
        .where(
          and(
            eq(passwordResetTokens.userId, row.userId),
            isNull(passwordResetTokens.consumedAt),
            isNull(passwordResetTokens.revokedAt),
          ),
        );
      await transaction
        .update(userSessions)
        .set({ revokedAt: now, revokedReason: 'password_reset' })
        .where(and(eq(userSessions.userId, row.userId), isNull(userSessions.revokedAt)));
      await transaction
        .update(humanPreAuthenticationChallenges)
        .set({ revokedAt: now })
        .where(
          and(
            eq(humanPreAuthenticationChallenges.userId, row.userId),
            isNull(humanPreAuthenticationChallenges.consumedAt),
            isNull(humanPreAuthenticationChallenges.revokedAt),
          ),
        );
      await transaction.insert(auditEvents).values(
        auditEventRow(
          createAuditEvent({
            actorType: 'user',
            actorUserId: row.userId,
            eventType: 'auth.password_reset_completed',
            now,
            requestId,
            targetId: row.userId,
            targetType: 'user',
          }),
        ),
      );
      return user.rows[0]!.normalizedEmail;
    });
  } catch (error) {
    if (error instanceof InvalidHumanAuthenticationRollback) {
      throw new DomainError('unauthenticated');
    }
    throw error;
  }
}

export async function beginMfaEnrollment(
  database: DatabaseRuntime,
  context: SessionContext,
  config: HumanAuthConfig,
): Promise<Readonly<{ setupUri: string }>> {
  const activeKeyId = config.activeMfaEncryptionKeyId;
  const key = activeKeyId === undefined ? undefined : config.mfaEncryptionKeys.get(activeKeyId);
  if (activeKeyId === undefined || key === undefined) throw new Error('MFA key unavailable');
  const secret = generateTotpSecret();
  const envelope = encryptTotpSecret(secret, { id: activeKeyId, key }, context.userId);
  await database.db.transaction(async (transaction) => {
    const user = await transaction.execute<{ status: string }>(
      sql`select ${users.status} as "status" from ${users} where ${users.id} = ${context.userId} and ${users.identityProvider} = 'local_password' for update`,
    );
    const existing = await transaction.execute<{ confirmedAt: Date | null }>(
      sql`select ${humanMfaCredentials.confirmedAt} as "confirmedAt" from ${humanMfaCredentials} where ${humanMfaCredentials.userId} = ${context.userId} for update`,
    );
    if (existing.rows[0]?.confirmedAt !== null && existing.rows[0] !== undefined) {
      throw new DomainError('conflict');
    }
    const session = await transaction.execute<{
      authenticatedAt: Date;
      expiresAt: Date;
      idleExpiresAt: Date;
      revokedAt: Date | null;
    }>(
      sql`select ${userSessions.authenticatedAt} as "authenticatedAt", ${userSessions.expiresAt} as "expiresAt", ${userSessions.idleExpiresAt} as "idleExpiresAt", ${userSessions.revokedAt} as "revokedAt" from ${userSessions} where ${userSessions.id} = ${context.sessionId} and ${userSessions.userId} = ${context.userId} for update`,
    );
    const now = await databaseNow(transaction);
    const activeSession = session.rows[0];
    if (
      user.rows[0]?.status !== 'active' ||
      activeSession === undefined ||
      activeSession.revokedAt !== null ||
      databaseDate(activeSession.expiresAt) <= now ||
      databaseDate(activeSession.idleExpiresAt) <= now ||
      now.getTime() - databaseDate(activeSession.authenticatedAt).getTime() >
        config.recentAuthenticationTtlSeconds * 1_000
    ) {
      throw new DomainError('unauthenticated');
    }
    await transaction
      .insert(humanMfaCredentials)
      .values({
        authenticationTag: envelope.authenticationTag,
        createdAt: now,
        encryptedSecret: envelope.ciphertext,
        envelopeVersion: 1,
        keyId: envelope.keyId,
        nonce: envelope.nonce,
        updatedAt: now,
        userId: context.userId,
      })
      .onConflictDoUpdate({
        set: {
          authenticationTag: envelope.authenticationTag,
          confirmedAt: null,
          encryptedSecret: envelope.ciphertext,
          envelopeVersion: 1,
          keyId: envelope.keyId,
          lastAcceptedStep: null,
          nonce: envelope.nonce,
          updatedAt: now,
        },
        target: humanMfaCredentials.userId,
      });
  });
  return { setupUri: totpSetupUri(secret, context.normalizedEmail) };
}

export async function confirmMfaEnrollment(
  database: DatabaseRuntime,
  context: SessionContext,
  code: string,
  config: HumanAuthConfig,
  clientUserAgent: string | null,
  requestId: string,
): Promise<Readonly<{ rawSessionToken: string; recoveryCodes: readonly string[] }>> {
  const replacement = issueSessionToken();
  return database.db.transaction(async (transaction) => {
    const user = await transaction.execute<{ status: string }>(
      sql`select ${users.status} as "status" from ${users} where ${users.id} = ${context.userId} and ${users.identityProvider} = 'local_password' for update`,
    );
    const mfa = await transaction.execute<{
      authenticationTag: Buffer;
      confirmedAt: Date | null;
      encryptedSecret: Buffer;
      keyId: string;
      nonce: Buffer;
    }>(
      sql`select ${humanMfaCredentials.authenticationTag} as "authenticationTag", ${humanMfaCredentials.confirmedAt} as "confirmedAt", ${humanMfaCredentials.encryptedSecret} as "encryptedSecret", ${humanMfaCredentials.keyId} as "keyId", ${humanMfaCredentials.nonce} as "nonce" from ${humanMfaCredentials} where ${humanMfaCredentials.userId} = ${context.userId} for update`,
    );
    await transaction.execute(
      sql`select ${humanMfaRecoveryCodes.id} from ${humanMfaRecoveryCodes} where ${humanMfaRecoveryCodes.userId} = ${context.userId} order by ${humanMfaRecoveryCodes.id} for update`,
    );
    const session = await transaction.execute<{
      activeOrganizationId: string | null;
      authenticatedAt: Date;
      expiresAt: Date;
      idleExpiresAt: Date;
      revokedAt: Date | null;
    }>(
      sql`select ${userSessions.activeOrganizationId} as "activeOrganizationId", ${userSessions.authenticatedAt} as "authenticatedAt", ${userSessions.expiresAt} as "expiresAt", ${userSessions.idleExpiresAt} as "idleExpiresAt", ${userSessions.revokedAt} as "revokedAt" from ${userSessions} where ${userSessions.id} = ${context.sessionId} and ${userSessions.userId} = ${context.userId} for update`,
    );
    const row = mfa.rows[0];
    if (row === undefined || row.confirmedAt !== null) throw new DomainError('conflict');
    const key = config.mfaEncryptionKeys.get(row.keyId);
    if (key === undefined) throw new Error('MFA key unavailable');
    const now = await databaseNow(transaction);
    const lockedSession = session.rows[0];
    if (
      user.rows[0]?.status !== 'active' ||
      lockedSession === undefined ||
      lockedSession.revokedAt !== null ||
      databaseDate(lockedSession.expiresAt) <= now ||
      databaseDate(lockedSession.idleExpiresAt) <= now ||
      now.getTime() - databaseDate(lockedSession.authenticatedAt).getTime() >
        config.recentAuthenticationTtlSeconds * 1_000
    ) {
      throw new DomainError('unauthenticated');
    }
    const secret = decryptTotpSecret(
      {
        authenticationTag: row.authenticationTag,
        ciphertext: row.encryptedSecret,
        keyId: row.keyId,
        nonce: row.nonce,
        version: 1,
      },
      { id: row.keyId, key },
      context.userId,
    );
    const step = verifyTotpCode(secret, code, now, null);
    if (step === null) throw new DomainError('unauthenticated');
    const recoveryCodes = generateRecoveryCodes();
    const batchId = randomUUID();
    await transaction
      .update(humanMfaCredentials)
      .set({ confirmedAt: now, lastAcceptedStep: step, updatedAt: now })
      .where(eq(humanMfaCredentials.userId, context.userId));
    await transaction.insert(humanMfaRecoveryCodes).values(
      recoveryCodes.map((recoveryCode) => ({
        batchId,
        createdAt: now,
        id: randomUUID(),
        userId: context.userId,
        verifier: hashRecoveryCode(recoveryCode),
      })),
    );
    await transaction
      .update(userSessions)
      .set({ revokedAt: now, revokedReason: 'mfa_change' })
      .where(and(eq(userSessions.userId, context.userId), isNull(userSessions.revokedAt)));
    await insertHumanSession(transaction, {
      activeOrganizationId: lockedSession.activeOrganizationId,
      clientLabel: safeClientLabel(clientUserAgent),
      config,
      issued: replacement,
      method: 'password_mfa',
      mfaVerifiedAt: now,
      now,
      userId: context.userId,
    });
    await transaction.insert(auditEvents).values(
      auditEventRow(
        createAuditEvent({
          actorType: 'user',
          actorUserId: context.userId,
          eventType: 'auth.mfa_enabled',
          now,
          ...(context.activeOrganization === undefined
            ? {}
            : { organizationId: context.activeOrganization.id }),
          requestId,
          targetId: context.userId,
          targetType: 'user',
        }),
      ),
    );
    return { rawSessionToken: replacement.rawToken, recoveryCodes };
  });
}

export async function regenerateMfaRecoveryCodes(
  database: DatabaseRuntime,
  context: SessionContext,
  currentPassword: string,
  mfaCode: string,
  config: HumanAuthConfig,
  clientUserAgent: string | null,
  requestId: string,
): Promise<Readonly<{ rawSessionToken: string; recoveryCodes: readonly string[] }>> {
  const candidate = await database.db
    .select({ passwordHash: humanPasswordCredentials.passwordHash })
    .from(humanPasswordCredentials)
    .where(eq(humanPasswordCredentials.userId, context.userId))
    .limit(1);
  const passwordVerified =
    candidate[0] === undefined
      ? (await performDummyPasswordVerification(currentPassword), false)
      : await verifyPassword(candidate[0].passwordHash, currentPassword);
  const replacement = issueSessionToken();
  try {
    return await database.db.transaction(async (transaction) => {
      const user = await transaction.execute<{ status: string }>(
        sql`select ${users.status} as "status" from ${users} where ${users.id} = ${context.userId} and ${users.identityProvider} = 'local_password' for update`,
      );
      const credential = await transaction.execute<{ passwordHash: string }>(
        sql`select ${humanPasswordCredentials.passwordHash} as "passwordHash" from ${humanPasswordCredentials} where ${humanPasswordCredentials.userId} = ${context.userId} for update`,
      );
      const lockedMfa = await lockMfaFactor(transaction, context.userId, mfaCode);
      await transaction.execute(
        sql`select ${humanMfaRecoveryCodes.id} from ${humanMfaRecoveryCodes} where ${humanMfaRecoveryCodes.userId} = ${context.userId} for update`,
      );
      const session = await transaction.execute<{
        activeOrganizationId: string | null;
        authenticatedAt: Date;
        expiresAt: Date;
        idleExpiresAt: Date;
        revokedAt: Date | null;
      }>(
        sql`select ${userSessions.activeOrganizationId} as "activeOrganizationId", ${userSessions.authenticatedAt} as "authenticatedAt", ${userSessions.expiresAt} as "expiresAt", ${userSessions.idleExpiresAt} as "idleExpiresAt", ${userSessions.revokedAt} as "revokedAt" from ${userSessions} where ${userSessions.id} = ${context.sessionId} and ${userSessions.userId} = ${context.userId} for update`,
      );
      const now = await databaseNow(transaction);
      const lockedSession = session.rows[0];
      if (
        !passwordVerified ||
        user.rows[0]?.status !== 'active' ||
        credential.rows[0]?.passwordHash !== candidate[0]?.passwordHash ||
        lockedSession === undefined ||
        lockedSession.revokedAt !== null ||
        databaseDate(lockedSession.expiresAt) <= now ||
        databaseDate(lockedSession.idleExpiresAt) <= now ||
        now.getTime() - databaseDate(lockedSession.authenticatedAt).getTime() >
          config.recentAuthenticationTtlSeconds * 1_000 ||
        lockedMfa.credential?.confirmedAt === null ||
        lockedMfa.credential === undefined
      ) {
        throw new InvalidHumanAuthenticationRollback();
      }
      const mfaFactor = await consumeMfaFactor(
        transaction,
        lockedMfa,
        context.userId,
        mfaCode,
        config,
        now,
      );
      if (mfaFactor === null) throw new InvalidHumanAuthenticationRollback();
      const recoveryCodes = generateRecoveryCodes();
      const batchId = randomUUID();
      await transaction
        .update(humanMfaRecoveryCodes)
        .set({ revokedAt: now })
        .where(
          and(
            eq(humanMfaRecoveryCodes.userId, context.userId),
            isNull(humanMfaRecoveryCodes.consumedAt),
            isNull(humanMfaRecoveryCodes.revokedAt),
          ),
        );
      await transaction.insert(humanMfaRecoveryCodes).values(
        recoveryCodes.map((recoveryCode) => ({
          batchId,
          createdAt: now,
          id: randomUUID(),
          userId: context.userId,
          verifier: hashRecoveryCode(recoveryCode),
        })),
      );
      await transaction
        .update(userSessions)
        .set({ revokedAt: now, revokedReason: 'mfa_change' })
        .where(and(eq(userSessions.userId, context.userId), isNull(userSessions.revokedAt)));
      await insertHumanSession(transaction, {
        activeOrganizationId: lockedSession.activeOrganizationId,
        clientLabel: safeClientLabel(clientUserAgent),
        config,
        issued: replacement,
        method: mfaFactor === 'recovery' ? 'password_recovery' : 'password_mfa',
        mfaVerifiedAt: now,
        now,
        userId: context.userId,
      });
      await transaction.insert(auditEvents).values(
        auditEventRow(
          createAuditEvent({
            actorType: 'user',
            actorUserId: context.userId,
            eventType: 'auth.mfa_recovery_regenerated',
            now,
            ...(context.activeOrganization === undefined
              ? {}
              : { organizationId: context.activeOrganization.id }),
            requestId,
            targetId: context.userId,
            targetType: 'user',
          }),
        ),
      );
      if (mfaFactor === 'recovery') {
        await transaction.insert(auditEvents).values(
          auditEventRow(
            createAuditEvent({
              actorType: 'user',
              actorUserId: context.userId,
              eventType: 'auth.recovery_code_used',
              now,
              ...(context.activeOrganization === undefined
                ? {}
                : { organizationId: context.activeOrganization.id }),
              requestId,
              targetId: context.userId,
              targetType: 'user',
            }),
          ),
        );
      }
      return { rawSessionToken: replacement.rawToken, recoveryCodes };
    });
  } catch (error) {
    if (error instanceof InvalidHumanAuthenticationRollback) {
      throw new DomainError('unauthenticated');
    }
    throw error;
  }
}

export async function changeHumanPassword(
  database: DatabaseRuntime,
  context: SessionContext,
  currentPassword: string,
  newPassword: string,
  mfaCode: string | undefined,
  config: HumanAuthConfig,
  clientUserAgent: string | null,
  requestId: string,
): Promise<string> {
  if (!validatePassword(newPassword)) throw new DomainError('invalid_input');
  const candidate = await database.db
    .select({ passwordHash: humanPasswordCredentials.passwordHash })
    .from(humanPasswordCredentials)
    .where(eq(humanPasswordCredentials.userId, context.userId))
    .limit(1);
  const verified =
    candidate[0] === undefined
      ? (await performDummyPasswordVerification(currentPassword), false)
      : await verifyPassword(candidate[0].passwordHash, currentPassword);
  const replacement = issueSessionToken();
  try {
    return await database.db.transaction(async (transaction) => {
      const user = await transaction.execute<{ status: string }>(
        sql`select ${users.status} as "status" from ${users} where ${users.id} = ${context.userId} and ${users.identityProvider} = 'local_password' for update`,
      );
      const credential = await transaction.execute<{ passwordHash: string }>(
        sql`select ${humanPasswordCredentials.passwordHash} as "passwordHash" from ${humanPasswordCredentials} where ${humanPasswordCredentials.userId} = ${context.userId} for update`,
      );
      const lockedMfa = await lockMfaFactor(transaction, context.userId, mfaCode);
      const session = await transaction.execute<{
        activeOrganizationId: string | null;
        authenticationMethod: HumanAuthenticationMethod;
        expiresAt: Date;
        idleExpiresAt: Date;
        mfaVerifiedAt: Date | null;
        revokedAt: Date | null;
      }>(
        sql`select ${userSessions.activeOrganizationId} as "activeOrganizationId", ${userSessions.authenticationMethod} as "authenticationMethod", ${userSessions.expiresAt} as "expiresAt", ${userSessions.idleExpiresAt} as "idleExpiresAt", ${userSessions.mfaVerifiedAt} as "mfaVerifiedAt", ${userSessions.revokedAt} as "revokedAt" from ${userSessions} where ${userSessions.id} = ${context.sessionId} and ${userSessions.userId} = ${context.userId} for update`,
      );
      const now = await databaseNow(transaction);
      const lockedSession = session.rows[0];
      if (
        !verified ||
        user.rows[0]?.status !== 'active' ||
        credential.rows[0]?.passwordHash !== candidate[0]?.passwordHash ||
        lockedSession === undefined ||
        lockedSession.revokedAt !== null ||
        databaseDate(lockedSession.expiresAt) <= now ||
        databaseDate(lockedSession.idleExpiresAt) <= now
      ) {
        throw new InvalidHumanAuthenticationRollback();
      }
      let mfaFactor: 'recovery' | 'totp' | null = null;
      if (lockedMfa.credential?.confirmedAt !== null && lockedMfa.credential !== undefined) {
        mfaFactor = await consumeMfaFactor(
          transaction,
          lockedMfa,
          context.userId,
          mfaCode,
          config,
          now,
        );
        if (mfaFactor === null) throw new InvalidHumanAuthenticationRollback();
      }
      await transaction
        .update(humanPasswordCredentials)
        .set({ changedAt: now, passwordHash: await hashPassword(newPassword) })
        .where(eq(humanPasswordCredentials.userId, context.userId));
      await transaction
        .update(users)
        .set({ securityUpdatedAt: now, updatedAt: now })
        .where(eq(users.id, context.userId));
      await transaction
        .update(userSessions)
        .set({ revokedAt: now, revokedReason: 'password_change' })
        .where(and(eq(userSessions.userId, context.userId), isNull(userSessions.revokedAt)));
      await insertHumanSession(transaction, {
        activeOrganizationId: lockedSession.activeOrganizationId,
        clientLabel: safeClientLabel(clientUserAgent),
        config,
        issued: replacement,
        method:
          mfaFactor === 'recovery'
            ? 'password_recovery'
            : mfaFactor === 'totp'
              ? 'password_mfa'
              : 'password',
        ...(mfaFactor === null ? {} : { mfaVerifiedAt: now }),
        now,
        userId: context.userId,
      });
      await transaction.insert(auditEvents).values(
        auditEventRow(
          createAuditEvent({
            actorType: 'user',
            actorUserId: context.userId,
            eventType: 'auth.password_changed',
            now,
            ...(context.activeOrganization === undefined
              ? {}
              : { organizationId: context.activeOrganization.id }),
            requestId,
            targetId: context.userId,
            targetType: 'user',
          }),
        ),
      );
      if (mfaFactor === 'recovery') {
        await transaction.insert(auditEvents).values(
          auditEventRow(
            createAuditEvent({
              actorType: 'user',
              actorUserId: context.userId,
              eventType: 'auth.recovery_code_used',
              now,
              ...(context.activeOrganization === undefined
                ? {}
                : { organizationId: context.activeOrganization.id }),
              requestId,
              targetId: context.userId,
              targetType: 'user',
            }),
          ),
        );
      }
      return replacement.rawToken;
    });
  } catch (error) {
    if (error instanceof InvalidHumanAuthenticationRollback) {
      throw new DomainError('unauthenticated');
    }
    throw error;
  }
}

export async function removeHumanMfa(
  database: DatabaseRuntime,
  context: SessionContext,
  currentPassword: string,
  mfaCode: string,
  config: HumanAuthConfig,
  clientUserAgent: string | null,
  requestId: string,
): Promise<string> {
  const candidate = await database.db
    .select({ passwordHash: humanPasswordCredentials.passwordHash })
    .from(humanPasswordCredentials)
    .where(eq(humanPasswordCredentials.userId, context.userId))
    .limit(1);
  const passwordVerified =
    candidate[0] === undefined
      ? (await performDummyPasswordVerification(currentPassword), false)
      : await verifyPassword(candidate[0].passwordHash, currentPassword);
  const replacement = issueSessionToken();
  try {
    return await database.db.transaction(async (transaction) => {
      const user = await transaction.execute<{ status: string }>(
        sql`select ${users.status} as "status" from ${users} where ${users.id} = ${context.userId} and ${users.identityProvider} = 'local_password' for update`,
      );
      const credential = await transaction.execute<{ passwordHash: string }>(
        sql`select ${humanPasswordCredentials.passwordHash} as "passwordHash" from ${humanPasswordCredentials} where ${humanPasswordCredentials.userId} = ${context.userId} for update`,
      );
      const lockedMfa = await lockMfaFactor(transaction, context.userId, mfaCode);
      const session = await transaction.execute<{
        activeOrganizationId: string | null;
        authenticatedAt: Date;
        expiresAt: Date;
        idleExpiresAt: Date;
        revokedAt: Date | null;
      }>(
        sql`select ${userSessions.activeOrganizationId} as "activeOrganizationId", ${userSessions.authenticatedAt} as "authenticatedAt", ${userSessions.expiresAt} as "expiresAt", ${userSessions.idleExpiresAt} as "idleExpiresAt", ${userSessions.revokedAt} as "revokedAt" from ${userSessions} where ${userSessions.id} = ${context.sessionId} and ${userSessions.userId} = ${context.userId} for update`,
      );
      const now = await databaseNow(transaction);
      const lockedSession = session.rows[0];
      if (
        !passwordVerified ||
        user.rows[0]?.status !== 'active' ||
        credential.rows[0]?.passwordHash !== candidate[0]?.passwordHash ||
        lockedSession === undefined ||
        lockedSession.revokedAt !== null ||
        databaseDate(lockedSession.expiresAt) <= now ||
        databaseDate(lockedSession.idleExpiresAt) <= now ||
        now.getTime() - databaseDate(lockedSession.authenticatedAt).getTime() >
          config.recentAuthenticationTtlSeconds * 1_000 ||
        lockedMfa.credential?.confirmedAt === null ||
        lockedMfa.credential === undefined
      ) {
        throw new InvalidHumanAuthenticationRollback();
      }
      const mfaFactor = await consumeMfaFactor(
        transaction,
        lockedMfa,
        context.userId,
        mfaCode,
        config,
        now,
      );
      if (mfaFactor === null) throw new InvalidHumanAuthenticationRollback();
      await transaction
        .update(humanMfaCredentials)
        .set({ confirmedAt: null, lastAcceptedStep: null, updatedAt: now })
        .where(eq(humanMfaCredentials.userId, context.userId));
      await transaction
        .update(humanMfaRecoveryCodes)
        .set({ revokedAt: now })
        .where(
          and(
            eq(humanMfaRecoveryCodes.userId, context.userId),
            isNull(humanMfaRecoveryCodes.consumedAt),
            isNull(humanMfaRecoveryCodes.revokedAt),
          ),
        );
      await transaction
        .update(userSessions)
        .set({ revokedAt: now, revokedReason: 'mfa_change' })
        .where(and(eq(userSessions.userId, context.userId), isNull(userSessions.revokedAt)));
      await insertHumanSession(transaction, {
        activeOrganizationId: lockedSession.activeOrganizationId,
        clientLabel: safeClientLabel(clientUserAgent),
        config,
        issued: replacement,
        method: 'password',
        now,
        userId: context.userId,
      });
      await transaction.insert(auditEvents).values(
        auditEventRow(
          createAuditEvent({
            actorType: 'user',
            actorUserId: context.userId,
            eventType: 'auth.mfa_disabled',
            now,
            ...(context.activeOrganization === undefined
              ? {}
              : { organizationId: context.activeOrganization.id }),
            requestId,
            targetId: context.userId,
            targetType: 'user',
          }),
        ),
      );
      if (mfaFactor === 'recovery') {
        await transaction.insert(auditEvents).values(
          auditEventRow(
            createAuditEvent({
              actorType: 'user',
              actorUserId: context.userId,
              eventType: 'auth.recovery_code_used',
              now,
              ...(context.activeOrganization === undefined
                ? {}
                : { organizationId: context.activeOrganization.id }),
              requestId,
              targetId: context.userId,
              targetType: 'user',
            }),
          ),
        );
      }
      return replacement.rawToken;
    });
  } catch (error) {
    if (error instanceof InvalidHumanAuthenticationRollback) {
      throw new DomainError('unauthenticated');
    }
    throw error;
  }
}

export async function listHumanSessions(
  database: DatabaseRuntime,
  context: SessionContext,
): Promise<readonly HumanSessionView[]> {
  return database.db.transaction(async (transaction) => {
    const user = await transaction.execute<{ status: string }>(
      sql`select ${users.status} as "status" from ${users} where ${users.id} = ${context.userId} and ${users.identityProvider} = 'local_password' for share`,
    );
    const active = await transaction.execute<{
      expiresAt: Date;
      idleExpiresAt: Date;
      revokedAt: Date | null;
    }>(
      sql`select ${userSessions.expiresAt} as "expiresAt", ${userSessions.idleExpiresAt} as "idleExpiresAt", ${userSessions.revokedAt} as "revokedAt" from ${userSessions} where ${userSessions.id} = ${context.sessionId} and ${userSessions.userId} = ${context.userId} for share`,
    );
    const now = await databaseNow(transaction);
    const activeSession = active.rows[0];
    if (
      user.rows[0]?.status !== 'active' ||
      activeSession === undefined ||
      activeSession.revokedAt !== null ||
      databaseDate(activeSession.expiresAt) <= now ||
      databaseDate(activeSession.idleExpiresAt) <= now
    ) {
      throw new DomainError('unauthenticated');
    }
    const rows = await transaction
      .select({
        authenticationMethod: userSessions.authenticationMethod,
        clientLabel: userSessions.clientLabel,
        createdAt: userSessions.createdAt,
        expiresAt: userSessions.expiresAt,
        id: userSessions.id,
        lastUsedAt: userSessions.lastUsedAt,
        revokedAt: userSessions.revokedAt,
      })
      .from(userSessions)
      .where(eq(userSessions.userId, context.userId))
      .orderBy(desc(userSessions.createdAt), desc(userSessions.id))
      .limit(100);
    return rows.map((row) => ({ ...row, current: row.id === context.sessionId }));
  });
}

export async function revokeOwnHumanSession(
  database: DatabaseRuntime,
  context: SessionContext,
  sessionId: string,
  requestId: string,
): Promise<void> {
  await database.db.transaction(async (transaction) => {
    const user = await transaction.execute<{ status: string }>(
      sql`select ${users.status} as "status" from ${users} where ${users.id} = ${context.userId} and ${users.identityProvider} = 'local_password' for update`,
    );
    const current = await transaction.execute<{
      expiresAt: Date;
      idleExpiresAt: Date;
      revokedAt: Date | null;
    }>(
      sql`select ${userSessions.expiresAt} as "expiresAt", ${userSessions.idleExpiresAt} as "idleExpiresAt", ${userSessions.revokedAt} as "revokedAt" from ${userSessions} where ${userSessions.id} = ${context.sessionId} and ${userSessions.userId} = ${context.userId} for update`,
    );
    const now = await databaseNow(transaction);
    const currentSession = current.rows[0];
    if (
      user.rows[0]?.status !== 'active' ||
      currentSession === undefined ||
      currentSession.revokedAt !== null ||
      databaseDate(currentSession.expiresAt) <= now ||
      databaseDate(currentSession.idleExpiresAt) <= now
    ) {
      throw new DomainError('unauthenticated');
    }
    const changed = await transaction
      .update(userSessions)
      .set({ revokedAt: now, revokedReason: 'user_revoked' })
      .where(
        and(
          eq(userSessions.id, sessionId),
          eq(userSessions.userId, context.userId),
          isNull(userSessions.revokedAt),
        ),
      )
      .returning({ id: userSessions.id });
    if (changed.length !== 1) throw new DomainError('not_found');
    await transaction.insert(auditEvents).values(
      auditEventRow(
        createAuditEvent({
          actorType: 'user',
          actorUserId: context.userId,
          eventType: 'session.revoked',
          now,
          ...(context.activeOrganization === undefined
            ? {}
            : { organizationId: context.activeOrganization.id }),
          reasonCode: 'user_revoked',
          requestId,
          targetId: sessionId,
          targetType: 'session',
        }),
      ),
    );
  });
}

export async function revokeOtherHumanSessions(
  database: DatabaseRuntime,
  context: SessionContext,
  requestId: string,
): Promise<number> {
  return database.db.transaction(async (transaction) => {
    const user = await transaction.execute<{ status: string }>(
      sql`select ${users.status} as "status" from ${users} where ${users.id} = ${context.userId} and ${users.identityProvider} = 'local_password' for update`,
    );
    const current = await transaction.execute<{
      expiresAt: Date;
      idleExpiresAt: Date;
      revokedAt: Date | null;
    }>(
      sql`select ${userSessions.expiresAt} as "expiresAt", ${userSessions.idleExpiresAt} as "idleExpiresAt", ${userSessions.revokedAt} as "revokedAt" from ${userSessions} where ${userSessions.id} = ${context.sessionId} and ${userSessions.userId} = ${context.userId} for update`,
    );
    const now = await databaseNow(transaction);
    const currentSession = current.rows[0];
    if (
      user.rows[0]?.status !== 'active' ||
      currentSession === undefined ||
      currentSession.revokedAt !== null ||
      databaseDate(currentSession.expiresAt) <= now ||
      databaseDate(currentSession.idleExpiresAt) <= now
    ) {
      throw new DomainError('unauthenticated');
    }
    const changed = await transaction
      .update(userSessions)
      .set({ revokedAt: now, revokedReason: 'revoke_all' })
      .where(
        and(
          eq(userSessions.userId, context.userId),
          sql`${userSessions.id} <> ${context.sessionId}`,
          isNull(userSessions.revokedAt),
        ),
      )
      .returning({ id: userSessions.id });
    if (changed.length !== 0) {
      await transaction.insert(auditEvents).values(
        auditEventRow(
          createAuditEvent({
            actorType: 'user',
            actorUserId: context.userId,
            eventType: 'session.revoked',
            now,
            ...(context.activeOrganization === undefined
              ? {}
              : { organizationId: context.activeOrganization.id }),
            reasonCode: 'revoke_all',
            requestId,
            targetId: context.sessionId,
            targetType: 'session',
          }),
        ),
      );
    }
    return changed.length;
  });
}

export async function validateConfiguredMfaKeyIds(
  database: DatabaseRuntime,
  configuredKeyIds: ReadonlySet<string>,
): Promise<void> {
  const rows = await database.db
    .selectDistinct({ keyId: humanMfaCredentials.keyId })
    .from(humanMfaCredentials);
  if (rows.some((row) => !configuredKeyIds.has(row.keyId))) {
    throw new Error('MFA encryption key unavailable');
  }
}
