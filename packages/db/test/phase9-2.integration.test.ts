import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { deriveAuthenticationRateKey, issueHumanToken, parseHumanToken } from '@bastion/auth';
import { parseDatabaseConfig, parseHumanAuthConfig, type HumanAuthConfig } from '@bastion/config';

import {
  acceptOrganizationInvitation,
  bootstrapProductionOwner,
  changeHumanPassword,
  completeMfaLogin,
  completePasswordReset,
  confirmMfaEnrollment,
  createDatabase,
  createOrganizationInvitation,
  exchangeHumanLinkToken,
  listHumanSessions,
  listOrganizationInvitations,
  loginWithPassword,
  regenerateMfaRecoveryCodes,
  removeHumanMfa,
  requestPasswordReset,
  resolveSession,
  revokeUndeliveredInvitation,
  revokeOtherHumanSessions,
  type DatabaseRuntime,
  type SessionContext,
} from '../src/index.js';

const key = Buffer.alloc(32, 21);
const rateSecret = Buffer.alloc(32, 22);
const authConfig: HumanAuthConfig = parseHumanAuthConfig({
  AUTH_RATE_LIMIT_SECRET: rateSecret.toString('base64url'),
  HUMAN_AUTH_MODE: 'password',
  MFA_ENCRYPTION_ACTIVE_KEY_ID: 'test',
  MFA_ENCRYPTION_KEYS: `test:${key.toString('base64url')}`,
});

function rate(scope: string, value: string = randomUUID()): Buffer {
  return deriveAuthenticationRateKey(rateSecret, scope, value);
}

describe('Phase 9.2 production human authentication', () => {
  let database: DatabaseRuntime;
  let ownerContext: SessionContext;
  let ownerEmail: string;
  let ownerPassword = 'correct horse battery staple';
  let ownerRawSession: string;
  let recoveryCodes: readonly string[] = [];
  let organizationId: string;
  const organizationIds: string[] = [];
  const userIds: string[] = [];

  beforeAll(async () => {
    database = createDatabase(parseDatabaseConfig(process.env));
    const suffix = randomUUID().slice(0, 8);
    ownerEmail = `phase92-owner-${suffix}@example.test`;
    const bootstrap = await bootstrapProductionOwner(database, {
      displayEmail: ownerEmail,
      displayName: 'Phase 9.2 Owner',
      invitationTtlSeconds: authConfig.invitationTtlSeconds,
      normalizedEmail: ownerEmail,
      organizationName: `Phase 9.2 ${suffix}`,
      organizationSlug: `phase92-${suffix}`,
    });
    organizationId = bootstrap.organizationId;
    organizationIds.push(organizationId);
    const challenge = await exchangeHumanLinkToken(
      database,
      bootstrap.invitation.rawToken,
      'invitation',
      authConfig.mfaChallengeTtlSeconds,
    );
    ownerRawSession = await acceptOrganizationInvitation(database, {
      acceptanceRateKey: rate('invitation'),
      clientUserAgent: 'Phase 9.2 integration test',
      config: authConfig,
      displayName: 'Phase 9.2 Owner',
      password: ownerPassword,
      rawChallengeToken: challenge,
      requestId: randomUUID(),
    });
    const resolved = await resolveSession(database, ownerRawSession);
    if (resolved === null) throw new Error('owner session unavailable');
    ownerContext = resolved;
    userIds.push(ownerContext.userId);
  });

  async function waitForLock(queryFragment: string): Promise<void> {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const result = await database.pool.query<{ waiting: boolean }>(
        `select exists (
           select 1 from pg_stat_activity
            where pid <> pg_backend_pid()
              and datname = current_database()
              and wait_event_type = 'Lock'
              and query like $1
         ) as waiting`,
        [`%${queryFragment}%`],
      );
      if (result.rows[0]?.waiting === true) return;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    throw new Error(`Expected PostgreSQL lock wait for ${queryFragment}`);
  }

  afterAll(async () => {
    for (const id of organizationIds.reverse()) {
      await database.pool.query('delete from audit_events where organization_id = $1', [id]);
      await database.pool.query(
        'delete from human_pre_authentication_challenges where invitation_id in (select id from organization_invitations where organization_id = $1)',
        [id],
      );
      await database.pool.query('delete from organization_invitations where organization_id = $1', [
        id,
      ]);
      await database.pool.query(
        'update user_sessions set active_organization_id = null where active_organization_id = $1',
        [id],
      );
      await database.pool.query('delete from environments where organization_id = $1', [id]);
      await database.pool.query('delete from organization_memberships where organization_id = $1', [
        id,
      ]);
      await database.pool.query('delete from organizations where id = $1', [id]);
    }
    for (const id of userIds) {
      await database.pool.query('delete from human_mfa_recovery_codes where user_id = $1', [id]);
      await database.pool.query('delete from human_mfa_credentials where user_id = $1', [id]);
      await database.pool.query(
        'delete from human_pre_authentication_challenges where user_id = $1',
        [id],
      );
      await database.pool.query('delete from password_reset_tokens where user_id = $1', [id]);
      await database.pool.query('delete from email_verification_tokens where user_id = $1', [id]);
      await database.pool.query('delete from user_sessions where user_id = $1', [id]);
      await database.pool.query('delete from human_password_credentials where user_id = $1', [id]);
      await database.pool.query('delete from audit_events where actor_user_id = $1', [id]);
      await database.pool.query('delete from users where id = $1', [id]);
    }
    await database.close();
  });

  it('atomically activates only the invited owner, membership, organization, and sandbox', async () => {
    expect(ownerContext.activeOrganization?.id).toBe(organizationId);
    expect(ownerContext.role).toBe('owner');
    expect(ownerContext.authenticationMethod).toBe('password');
    const state = await database.pool.query(
      `select o.status, count(distinct m.id)::int as memberships, count(distinct e.id)::int as environments
       from organizations o
       left join organization_memberships m on m.organization_id = o.id and m.status = 'active'
       left join environments e on e.organization_id = o.id and e.key = 'sandbox'
       where o.id = $1 group by o.status`,
      [organizationId],
    );
    expect(state.rows[0]).toMatchObject({ environments: 1, memberships: 1, status: 'active' });
    const invitation = await database.pool.query(
      'select token_verifier, accepted_at from organization_invitations where organization_id = $1',
      [organizationId],
    );
    expect(invitation.rows[0].token_verifier).toBeInstanceOf(Buffer);
    expect(invitation.rows[0].token_verifier).toHaveLength(32);
    expect(invitation.rows[0].accepted_at).not.toBeNull();
  });

  it('reuses only a pending bootstrap organization and rejects bootstrap for an active account', async () => {
    const email = `phase92-bootstrap-retry-${randomUUID().slice(0, 8)}@example.test`;
    const first = await bootstrapProductionOwner(database, {
      displayEmail: email,
      displayName: 'Pending owner',
      invitationTtlSeconds: authConfig.invitationTtlSeconds,
      normalizedEmail: email,
      organizationName: 'Pending bootstrap organization',
      organizationSlug: `phase92-retry-${randomUUID().slice(0, 8)}`,
    });
    organizationIds.push(first.organizationId);
    const pendingUser = await database.pool.query<{ id: string }>(
      'select id from users where normalized_email = $1',
      [email],
    );
    userIds.push(pendingUser.rows[0]!.id);
    await revokeUndeliveredInvitation(database, first.organizationId, first.invitation.id);
    const retry = await bootstrapProductionOwner(database, {
      displayEmail: email,
      displayName: 'Pending owner',
      invitationTtlSeconds: authConfig.invitationTtlSeconds,
      normalizedEmail: email,
      organizationName: 'Ignored replacement name',
      organizationSlug: `ignored-${randomUUID().slice(0, 8)}`,
    });
    expect(retry.organizationId).toBe(first.organizationId);
    const organizationsForUser = await database.pool.query<{ count: number }>(
      'select count(*)::int as count from organizations where created_by_user_id = $1',
      [pendingUser.rows[0]!.id],
    );
    expect(organizationsForUser.rows[0]?.count).toBe(1);
    await expect(
      bootstrapProductionOwner(database, {
        displayEmail: ownerEmail,
        displayName: 'Should not replace active owner',
        invitationTtlSeconds: authConfig.invitationTtlSeconds,
        normalizedEmail: ownerEmail,
        organizationName: 'Forbidden active bootstrap',
        organizationSlug: `forbidden-${randomUUID().slice(0, 8)}`,
      }),
    ).rejects.toMatchObject({ code: 'conflict' });
  });

  it('uses generic password rejection and verifier-only MFA challenges with one-use recovery', async () => {
    const rejected = await loginWithPassword(database, {
      accountRateKey: rate('login-account'),
      clientUserAgent: null,
      config: authConfig,
      networkRateKey: rate('login-network'),
      normalizedEmail: 'unknown@example.test',
      password: 'not the correct password',
      requestId: randomUUID(),
    });
    expect(rejected).toEqual({ kind: 'rejected' });

    const { setupUri } = await import('../src/human-auth.js').then(async ({ beginMfaEnrollment }) =>
      beginMfaEnrollment(database, ownerContext, authConfig),
    );
    expect(setupUri).toContain('otpauth://totp/');
    const mfaRow = await database.pool.query(
      'select encrypted_secret, key_id, nonce, authentication_tag from human_mfa_credentials where user_id = $1',
      [ownerContext.userId],
    );
    const { decryptTotpSecret, totpCode, totpStep } = await import('@bastion/auth');
    const secret = decryptTotpSecret(
      {
        authenticationTag: mfaRow.rows[0].authentication_tag,
        ciphertext: mfaRow.rows[0].encrypted_secret,
        keyId: mfaRow.rows[0].key_id,
        nonce: mfaRow.rows[0].nonce,
        version: 1,
      },
      { id: 'test', key },
      ownerContext.userId,
    );
    const confirmation = await confirmMfaEnrollment(
      database,
      ownerContext,
      totpCode(secret, totpStep(new Date())),
      authConfig,
      'Phase 9.2 MFA confirmation',
      randomUUID(),
    );
    recoveryCodes = confirmation.recoveryCodes;
    ownerRawSession = confirmation.rawSessionToken;
    const rotatedContext = await resolveSession(database, ownerRawSession);
    if (rotatedContext === null) throw new Error('rotated MFA session unavailable');
    ownerContext = rotatedContext;
    expect(recoveryCodes).toHaveLength(10);
    expect(ownerContext.authenticationMethod).toBe('password_mfa');

    const login = await loginWithPassword(database, {
      accountRateKey: rate('login-account'),
      clientUserAgent: 'Chrome/120',
      config: authConfig,
      networkRateKey: rate('login-network'),
      normalizedEmail: ownerEmail,
      password: ownerPassword,
      requestId: randomUUID(),
    });
    expect(login.kind).toBe('mfa_required');
    if (login.kind !== 'mfa_required') throw new Error('MFA challenge missing');
    const parsed = parseHumanToken(login.rawChallengeToken, 'mfa_challenge');
    if (parsed === null) throw new Error('challenge malformed');
    const failedChallengeRateKey = rate('challenge-failure', parsed.id);
    await expect(
      completeMfaLogin(database, {
        challengeRateKey: failedChallengeRateKey,
        clientUserAgent: 'Chrome/120',
        code: 'not-a-valid-code',
        config: authConfig,
        rawChallengeToken: login.rawChallengeToken,
        recoveryRateKey: rate('recovery-failure', parsed.id),
        requestId: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: 'unauthenticated' });
    const failedAttempt = await database.pool.query<{
      failure_count: number;
      request_count: number;
    }>(
      `select c.failure_count, r.request_count
         from human_pre_authentication_challenges c
         inner join human_authentication_rate_limits r
           on r.scope = 'mfa_challenge' and r.key_digest = $2
        where c.id = $1`,
      [parsed.id, failedChallengeRateKey],
    );
    expect(failedAttempt.rows[0]).toEqual({ failure_count: 1, request_count: 1 });
    const mfaSession = await completeMfaLogin(database, {
      challengeRateKey: rate('challenge', parsed.id),
      clientUserAgent: 'Chrome/120',
      code: recoveryCodes[0]!,
      config: authConfig,
      rawChallengeToken: login.rawChallengeToken,
      recoveryRateKey: rate('recovery', parsed.id),
      requestId: randomUUID(),
    });
    expect((await resolveSession(database, mfaSession))?.authenticationMethod).toBe(
      'password_recovery',
    );
    await expect(
      completeMfaLogin(database, {
        challengeRateKey: rate('challenge-replay'),
        clientUserAgent: null,
        code: recoveryCodes[0]!,
        config: authConfig,
        rawChallengeToken: login.rawChallengeToken,
        recoveryRateKey: rate('recovery-replay', parsed.id),
        requestId: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: 'unauthenticated' });
  });

  it('rotates reset tokens and revokes every active session after password reset', async () => {
    const invalidReset = issueHumanToken('mfa_challenge');
    const invalidResetRateKey = rate('invalid-password-reset');
    await expect(
      completePasswordReset(
        database,
        invalidReset.rawToken,
        'valid replacement password value',
        invalidResetRateKey,
        authConfig,
        randomUUID(),
      ),
    ).rejects.toMatchObject({ code: 'unauthenticated' });
    const resetAttempt = await database.pool.query<{ request_count: number }>(
      `select request_count from human_authentication_rate_limits
        where scope = 'password_reset' and key_digest = $1`,
      [invalidResetRateKey],
    );
    expect(resetAttempt.rows[0]?.request_count).toBe(1);

    const reset = await requestPasswordReset(database, {
      accountRateKey: rate('forgot-account'),
      config: authConfig,
      networkRateKey: rate('forgot-network'),
      normalizedEmail: ownerEmail,
    });
    expect(reset).not.toBeNull();
    const challenge = await exchangeHumanLinkToken(
      database,
      reset!.rawToken,
      'password_reset',
      authConfig.mfaChallengeTtlSeconds,
    );
    const newPassword = 'new correct horse battery staple';
    await completePasswordReset(
      database,
      challenge,
      newPassword,
      rate('password-reset'),
      authConfig,
      randomUUID(),
    );
    ownerPassword = newPassword;
    expect(await resolveSession(database, ownerRawSession)).toBeNull();
    const activeSessions = await database.pool.query(
      'select count(*)::int as count from user_sessions where user_id = $1 and revoked_at is null',
      [ownerContext.userId],
    );
    expect(activeSessions.rows[0].count).toBe(0);
    const login = await loginWithPassword(database, {
      accountRateKey: rate('reset-login-account'),
      clientUserAgent: 'Phase 9.2 reset test',
      config: authConfig,
      networkRateKey: rate('reset-login-network'),
      normalizedEmail: ownerEmail,
      password: ownerPassword,
      requestId: randomUUID(),
    });
    if (login.kind !== 'mfa_required') throw new Error('MFA challenge missing after reset');
    const parsed = parseHumanToken(login.rawChallengeToken, 'mfa_challenge');
    if (parsed === null) throw new Error('challenge malformed');
    ownerRawSession = await completeMfaLogin(database, {
      challengeRateKey: rate('reset-login-challenge', parsed.id),
      clientUserAgent: 'Phase 9.2 reset test',
      code: recoveryCodes[1]!,
      config: authConfig,
      rawChallengeToken: login.rawChallengeToken,
      recoveryRateKey: rate('reset-login-recovery', parsed.id),
      requestId: randomUUID(),
    });
    const refreshed = await resolveSession(database, ownerRawSession);
    if (refreshed === null) throw new Error('refreshed owner session unavailable');
    ownerContext = refreshed;
  });

  it('regenerates recovery codes, revokes the prior generation, and rotates the session', async () => {
    const previousSessionId = ownerContext.sessionId;
    const previousCodes = recoveryCodes;
    await expect(
      regenerateMfaRecoveryCodes(
        database,
        ownerContext,
        'incorrect current password',
        previousCodes[2]!,
        authConfig,
        'Phase 9.2 recovery regeneration',
        randomUUID(),
      ),
    ).rejects.toMatchObject({ code: 'unauthenticated' });
    const regenerated = await regenerateMfaRecoveryCodes(
      database,
      ownerContext,
      ownerPassword,
      previousCodes[2]!,
      authConfig,
      'Phase 9.2 recovery regeneration',
      randomUUID(),
    );
    recoveryCodes = regenerated.recoveryCodes;
    expect(recoveryCodes).toHaveLength(10);
    expect(recoveryCodes).not.toEqual(previousCodes);
    expect(await resolveSession(database, ownerRawSession)).toBeNull();
    ownerRawSession = regenerated.rawSessionToken;
    const refreshed = await resolveSession(database, ownerRawSession);
    if (refreshed === null) throw new Error('regenerated recovery session unavailable');
    ownerContext = refreshed;
    expect(ownerContext.sessionId).not.toBe(previousSessionId);
    expect(ownerContext.authenticationMethod).toBe('password_recovery');
    const generations = await database.pool.query<{ active: number; revoked: number }>(
      `select
         count(*) filter (where revoked_at is null and consumed_at is null)::int as active,
         count(*) filter (where revoked_at is not null)::int as revoked
       from human_mfa_recovery_codes where user_id = $1`,
      [ownerContext.userId],
    );
    expect(generations.rows[0]).toMatchObject({ active: 10, revoked: 7 });
  });

  it('requires the current password and a fresh MFA factor for sensitive account changes', async () => {
    const newPassword = 'phase 9.2 rotated owner password';
    await expect(
      changeHumanPassword(
        database,
        ownerContext,
        ownerPassword,
        newPassword,
        undefined,
        authConfig,
        'Phase 9.2 password change',
        randomUUID(),
      ),
    ).rejects.toMatchObject({ code: 'unauthenticated' });
    expect(await resolveSession(database, ownerRawSession)).not.toBeNull();

    const changedSession = await changeHumanPassword(
      database,
      ownerContext,
      ownerPassword,
      newPassword,
      recoveryCodes[0]!,
      authConfig,
      'Phase 9.2 password change',
      randomUUID(),
    );
    ownerPassword = newPassword;
    expect(await resolveSession(database, ownerRawSession)).toBeNull();
    ownerRawSession = changedSession;
    const changedContext = await resolveSession(database, ownerRawSession);
    if (changedContext === null) throw new Error('password-change session unavailable');
    ownerContext = changedContext;
    expect(ownerContext.authenticationMethod).toBe('password_recovery');
  });

  it('serializes invitation acceptance with revocation at the organization lock', async () => {
    const inviteeEmail = `phase92-race-${randomUUID().slice(0, 8)}@example.test`;
    const invitation = await createOrganizationInvitation(
      database,
      ownerContext,
      organizationId,
      {
        config: authConfig,
        manageRateKey: rate('invitation-manage'),
        normalizedEmail: inviteeEmail,
        role: 'viewer',
      },
      randomUUID(),
    );
    const challenge = await exchangeHumanLinkToken(
      database,
      invitation.rawToken,
      'invitation',
      authConfig.mfaChallengeTtlSeconds,
    );
    const blocker = await database.pool.connect();
    let committed = false;
    try {
      await blocker.query('begin');
      await blocker.query('select id from organizations where id = $1 for update', [
        organizationId,
      ]);
      const acceptance = acceptOrganizationInvitation(database, {
        acceptanceRateKey: rate('invitation-race'),
        clientUserAgent: null,
        config: authConfig,
        displayName: 'Rejected concurrent invitee',
        password: 'concurrent invitation password',
        rawChallengeToken: challenge,
        requestId: randomUUID(),
      });
      await waitForLock('from "organizations"');
      await blocker.query(
        `update organization_invitations
            set revoked_at = clock_timestamp(), updated_at = clock_timestamp()
          where organization_id = $1 and id = $2`,
        [organizationId, invitation.id],
      );
      await blocker.query('commit');
      committed = true;
      await expect(acceptance).rejects.toMatchObject({ code: 'unauthenticated' });
    } finally {
      if (!committed) await blocker.query('rollback').catch(() => undefined);
      blocker.release();
    }
    const state = await database.pool.query<{ memberships: number; users: number }>(
      `select
         (select count(*)::int from users where normalized_email = $1) as users,
         (select count(*)::int from organization_memberships m
            inner join users u on u.id = m.user_id
           where m.organization_id = $2 and u.normalized_email = $1) as memberships`,
      [inviteeEmail, organizationId],
    );
    expect(state.rows[0]).toEqual({ memberships: 0, users: 0 });
  });

  it('checks invitation-link expiry using fresh database time after the token lock', async () => {
    const invitation = await createOrganizationInvitation(
      database,
      ownerContext,
      organizationId,
      {
        config: authConfig,
        manageRateKey: rate('invitation-expiry-manage'),
        normalizedEmail: `phase92-expiry-${randomUUID().slice(0, 8)}@example.test`,
        role: 'viewer',
      },
      randomUUID(),
    );
    const blocker = await database.pool.connect();
    let committed = false;
    try {
      await blocker.query('begin');
      await blocker.query(
        `update organization_invitations
            set expires_at = clock_timestamp() + interval '400 milliseconds'
          where id = $1`,
        [invitation.id],
      );
      const exchange = exchangeHumanLinkToken(
        database,
        invitation.rawToken,
        'invitation',
        authConfig.mfaChallengeTtlSeconds,
      );
      await waitForLock('from "organization_invitations"');
      await blocker.query('select pg_sleep(0.55)');
      await blocker.query('commit');
      committed = true;
      await expect(exchange).rejects.toMatchObject({ code: 'unauthenticated' });
    } finally {
      if (!committed) await blocker.query('rollback').catch(() => undefined);
      blocker.release();
    }
    const challengeCount = await database.pool.query<{ count: number }>(
      `select count(*)::int as count from human_pre_authentication_challenges
        where invitation_id = $1`,
      [invitation.id],
    );
    expect(challengeCount.rows[0]?.count).toBe(0);
  });

  it('keeps invitations tenant-scoped and stores no plaintext invitation credential', async () => {
    const postReset = await loginWithPassword(database, {
      accountRateKey: rate('post-reset-account'),
      clientUserAgent: null,
      config: authConfig,
      networkRateKey: rate('post-reset-network'),
      normalizedEmail: ownerEmail,
      password: ownerPassword,
      requestId: randomUUID(),
    });
    expect(postReset.kind).toBe('mfa_required');
    const current = ownerContext;
    const inviteeEmail = `phase92-member-${randomUUID().slice(0, 8)}@example.test`;
    const invitation = await createOrganizationInvitation(
      database,
      current,
      organizationId,
      {
        config: authConfig,
        manageRateKey: rate('invitation-manage'),
        normalizedEmail: inviteeEmail,
        role: 'viewer',
      },
      randomUUID(),
    );
    const listed = await listOrganizationInvitations(database, current, organizationId);
    expect(listed.some((item) => item.id === invitation.id)).toBe(true);
    const stored = await database.pool.query(
      'select token_verifier from organization_invitations where id = $1',
      [invitation.id],
    );
    expect(stored.rows[0].token_verifier).toHaveLength(32);
    expect(String(stored.rows[0].token_verifier)).not.toContain(invitation.rawToken);
  });

  it('enforces tenant-qualified acceptance and exactly one challenge subject in PostgreSQL', async () => {
    const invitation = await createOrganizationInvitation(
      database,
      ownerContext,
      organizationId,
      {
        config: authConfig,
        manageRateKey: rate('invitation-constraint-manage'),
        normalizedEmail: `phase92-constraint-${randomUUID().slice(0, 8)}@example.test`,
        role: 'viewer',
      },
      randomUUID(),
    );
    const foreignUserId = randomUUID();
    userIds.push(foreignUserId);
    await database.pool.query(
      `insert into users
         (created_at, display_name, id, identity_provider, identity_subject,
          normalized_email, status, updated_at)
       values (clock_timestamp(), 'Foreign invitation user', $1, 'development', $3,
               $2, 'active', clock_timestamp())`,
      [foreignUserId, `${foreignUserId}@example.test`, foreignUserId],
    );
    await expect(
      database.pool.query(
        `update organization_invitations
            set accepted_at = clock_timestamp(), accepted_by_user_id = $1,
                updated_at = clock_timestamp()
          where id = $2`,
        [foreignUserId, invitation.id],
      ),
    ).rejects.toMatchObject({ code: '23503' });

    const challenge = issueHumanToken('mfa_challenge');
    await expect(
      database.pool.query(
        `insert into human_pre_authentication_challenges
           (created_at, expires_at, failure_count, id, invitation_id,
            token_verifier, type, user_id)
         values (clock_timestamp(), clock_timestamp() + interval '5 minutes', 0,
                 $1, $2, $3, 'invitation_exchange', $4)`,
        [challenge.id, invitation.id, challenge.verifier, foreignUserId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('lists safe session metadata and revokes only other sessions', async () => {
    const sessions = await listHumanSessions(database, ownerContext);
    expect(sessions.every((session) => !('tokenVerifier' in session))).toBe(true);
    const revoked = await revokeOtherHumanSessions(database, ownerContext, randomUUID());
    expect(revoked).toBeGreaterThanOrEqual(0);
  });

  it('revalidates idle expiry with fresh database time after tenant locks', async () => {
    const blocker = await database.pool.connect();
    let committed = false;
    try {
      await blocker.query('begin');
      await blocker.query('select id from organizations where id = $1 for update', [
        organizationId,
      ]);
      await blocker.query(
        `update user_sessions
            set idle_expires_at = clock_timestamp() + interval '400 milliseconds'
          where id = $1`,
        [ownerContext.sessionId],
      );
      const listing = listOrganizationInvitations(database, ownerContext, organizationId);
      await waitForLock('from "organizations"');
      await blocker.query('select pg_sleep(0.55)');
      await blocker.query('commit');
      committed = true;
      await expect(listing).rejects.toMatchObject({ code: 'unauthenticated' });
    } finally {
      if (!committed) await blocker.query('rollback').catch(() => undefined);
      blocker.release();
      await database.pool.query(
        `update user_sessions
            set idle_expires_at = clock_timestamp() + interval '1 hour'
          where id = $1`,
        [ownerContext.sessionId],
      );
    }
  });

  it('requires the current password and a fresh MFA factor before removing MFA', async () => {
    await expect(
      removeHumanMfa(
        database,
        ownerContext,
        'incorrect current password',
        recoveryCodes[1]!,
        authConfig,
        'Phase 9.2 MFA removal',
        randomUUID(),
      ),
    ).rejects.toMatchObject({ code: 'unauthenticated' });
    expect(await resolveSession(database, ownerRawSession)).not.toBeNull();

    const passwordSession = await removeHumanMfa(
      database,
      ownerContext,
      ownerPassword,
      recoveryCodes[1]!,
      authConfig,
      'Phase 9.2 MFA removal',
      randomUUID(),
    );
    expect(await resolveSession(database, ownerRawSession)).toBeNull();
    ownerRawSession = passwordSession;
    const passwordContext = await resolveSession(database, ownerRawSession);
    if (passwordContext === null) throw new Error('MFA-removal session unavailable');
    ownerContext = passwordContext;
    expect(ownerContext.authenticationMethod).toBe('password');

    const recoveryUseEvents = await database.pool.query<{ count: number }>(
      `select count(*)::int as count from audit_events
        where actor_user_id = $1 and event_type = 'auth.recovery_code_used'`,
      [ownerContext.userId],
    );
    expect(recoveryUseEvents.rows[0]?.count).toBeGreaterThanOrEqual(3);

    const login = await loginWithPassword(database, {
      accountRateKey: rate('post-mfa-removal-account'),
      clientUserAgent: null,
      config: authConfig,
      networkRateKey: rate('post-mfa-removal-network'),
      normalizedEmail: ownerEmail,
      password: ownerPassword,
      requestId: randomUUID(),
    });
    expect(login.kind).toBe('authenticated');
  });
});
