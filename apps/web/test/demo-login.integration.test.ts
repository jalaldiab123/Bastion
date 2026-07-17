import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { parseDatabaseConfig } from '@bastion/config';
import {
  assertLocalDatabaseUrl,
  createDatabase,
  resolveSession,
  type DatabaseRuntime,
} from '@bastion/db';
import {
  DEVELOPMENT_DEMO_ORGANIZATION_ID,
  seedDevelopmentDemoWorkspace,
  seedDevelopmentUsers,
} from '@bastion/db/development-seed';

import {
  DevelopmentIdentityAdapter,
  loginDevelopmentDemoIdentity,
} from '../src/server/identity.js';

describe.sequential('development demo login', () => {
  let database: DatabaseRuntime;
  let createdSessionId: string | undefined;
  const missingIdentityRequestId = 'demo-login-missing-identity';

  beforeAll(async () => {
    const config = parseDatabaseConfig(process.env);
    assertLocalDatabaseUrl(config.databaseUrl, 'Demo login integration test');
    database = createDatabase(config);
    await seedDevelopmentUsers(database);
    await seedDevelopmentDemoWorkspace(database);
  });

  afterAll(async () => {
    await database.pool.query('delete from audit_events where request_id = $1', [
      missingIdentityRequestId,
    ]);
    if (createdSessionId !== undefined) {
      await database.pool.query('delete from audit_events where target_id = $1', [
        createdSessionId,
      ]);
      await database.pool.query('delete from user_sessions where id = $1', [createdSessionId]);
    }
    await database.close();
  });

  it('enters only the synthetic organization through the existing session architecture', async () => {
    const rawToken = await loginDevelopmentDemoIdentity({
      adapter: new DevelopmentIdentityAdapter(database),
      database,
      demoModeEnabled: true,
      developmentAuthEnabled: true,
      environment: 'development',
      requestId: 'demo-login-integration',
    });
    const session = await resolveSession(database, rawToken);
    createdSessionId = session?.sessionId;
    expect(session?.activeOrganization?.id).toBe(DEVELOPMENT_DEMO_ORGANIZATION_ID);
    expect(session?.role).toBe('owner');
    expect(rawToken).not.toContain('owner@bastion.local');
  });

  it('fails before identity lookup when the flag is absent or the environment is production', async () => {
    const adapter = new DevelopmentIdentityAdapter(database);
    await expect(
      loginDevelopmentDemoIdentity({
        adapter,
        database,
        demoModeEnabled: false,
        developmentAuthEnabled: true,
        environment: 'development',
        requestId: 'demo-login-disabled',
      }),
    ).rejects.toMatchObject({ code: 'development_auth_unavailable' });
    await expect(
      loginDevelopmentDemoIdentity({
        adapter,
        database,
        demoModeEnabled: true,
        developmentAuthEnabled: false,
        environment: 'production',
        requestId: 'demo-login-production',
      }),
    ).rejects.toMatchObject({ code: 'development_auth_unavailable' });
  });

  it('fails closed when the configured synthetic identity is unavailable', async () => {
    await expect(
      loginDevelopmentDemoIdentity({
        adapter: { authenticate: async () => null },
        database,
        demoModeEnabled: true,
        developmentAuthEnabled: true,
        environment: 'development',
        requestId: missingIdentityRequestId,
      }),
    ).rejects.toMatchObject({ code: 'unauthenticated' });
  });
});
