import { cookies } from 'next/headers';

import { SESSION_COOKIE_NAME } from '@bastion/auth';
import { resolveSession, type SessionContext } from '@bastion/db';

import { getWebRuntime } from './runtime';

export async function currentPageSession(): Promise<SessionContext | null> {
  const store = await cookies();
  return resolveSession(getWebRuntime().database, store.get(SESSION_COOKIE_NAME)?.value);
}
