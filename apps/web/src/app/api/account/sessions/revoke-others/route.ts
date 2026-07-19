import { NextResponse, type NextRequest } from 'next/server';

import { resolveSession, revokeOtherHumanSessions } from '@bastion/db';
import { DomainError } from '@bastion/shared';

import { NO_STORE_HEADERS } from '../../../../../server/human-auth-http';
import { requestId, sessionCookieFromRequest, validatedFormData } from '../../../../../server/http';
import { getWebRuntime } from '../../../../../server/runtime';

export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  const runtimeState = getWebRuntime();
  const id = requestId(request);
  try {
    await validatedFormData(request, runtimeState.config.origin, 256);
    const context = await resolveSession(runtimeState.database, sessionCookieFromRequest(request));
    if (context === null) throw new DomainError('unauthenticated');
    await revokeOtherHumanSessions(runtimeState.database, context, id);
    await runtimeState.mail
      ?.send({ kind: 'session_revoked', recipient: context.normalizedEmail })
      .catch(() => undefined);
    return NextResponse.redirect(
      new URL('/account/sessions?revoked=others', runtimeState.config.origin),
      {
        headers: NO_STORE_HEADERS,
        status: 303,
      },
    );
  } catch {
    return NextResponse.redirect(
      new URL('/account/sessions?error=request_rejected', runtimeState.config.origin),
      {
        headers: NO_STORE_HEADERS,
        status: 303,
      },
    );
  }
}
