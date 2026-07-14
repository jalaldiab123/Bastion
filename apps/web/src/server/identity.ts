import {
  issueSessionToken,
  type HumanIdentityAdapter,
  type VerifiedHumanIdentity,
} from '@bastion/auth';
import {
  createDevelopmentSession,
  createDevelopmentDemoSession,
  DEVELOPMENT_DEMO_IDENTITY_EMAIL,
  DEVELOPMENT_DEMO_ORGANIZATION_ID,
  findDevelopmentIdentity,
  recordDevelopmentLoginFailure,
  resolveSession,
  type DatabaseRuntime,
  type SessionContext,
} from '@bastion/db';
import { DomainError } from '@bastion/shared';
import type { NodeEnvironment } from '@bastion/config';

export class DevelopmentIdentityAdapter implements HumanIdentityAdapter {
  constructor(private readonly database: DatabaseRuntime) {}

  authenticate(normalizedEmail: string): Promise<VerifiedHumanIdentity | null> {
    return findDevelopmentIdentity(this.database, normalizedEmail);
  }
}

export async function loginDevelopmentIdentity(input: {
  adapter: HumanIdentityAdapter;
  database: DatabaseRuntime;
  developmentAuthEnabled: boolean;
  normalizedEmail: string;
  previousRawToken?: string;
  requestId: string;
}): Promise<string> {
  if (!input.developmentAuthEnabled) throw new DomainError('development_auth_unavailable');
  const identity = await input.adapter.authenticate(input.normalizedEmail);
  if (identity === null || identity.userStatus !== 'active') {
    await recordDevelopmentLoginFailure(input.database, input.requestId);
    throw new DomainError('unauthenticated');
  }
  const previous = await resolveSession(input.database, input.previousRawToken);
  const issued = issueSessionToken();
  await createDevelopmentSession(
    input.database,
    identity,
    issued,
    input.requestId,
    previous?.sessionId,
  );
  return issued.rawToken;
}

export async function loginDevelopmentDemoIdentity(input: {
  adapter: HumanIdentityAdapter;
  database: DatabaseRuntime;
  demoModeEnabled: boolean;
  developmentAuthEnabled: boolean;
  environment: NodeEnvironment;
  previousRawToken?: string;
  requestId: string;
}): Promise<string> {
  if (
    !input.demoModeEnabled ||
    !input.developmentAuthEnabled ||
    input.environment !== 'development'
  ) {
    throw new DomainError('development_auth_unavailable');
  }
  const identity = await input.adapter.authenticate(DEVELOPMENT_DEMO_IDENTITY_EMAIL);
  if (identity === null || identity.userStatus !== 'active') {
    await recordDevelopmentLoginFailure(input.database, input.requestId);
    throw new DomainError('unauthenticated');
  }
  const previous = await resolveSession(input.database, input.previousRawToken);
  const issued = issueSessionToken();
  await createDevelopmentDemoSession(
    input.database,
    identity,
    issued,
    input.requestId,
    DEVELOPMENT_DEMO_ORGANIZATION_ID,
    previous?.sessionId,
  );
  return issued.rawToken;
}

export async function resolveRawSession(
  database: DatabaseRuntime,
  rawToken: string | undefined,
): Promise<SessionContext | null> {
  return resolveSession(database, rawToken);
}
