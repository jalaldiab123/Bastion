import { NextResponse, type NextRequest } from 'next/server';

import { revokeOwnHumanSession, resolveSession } from '@bastion/db';
import { DomainError } from '@bastion/shared';

import { NO_STORE_HEADERS } from '../../../../../server/human-auth-http';
import { sessionIdSchema } from '../../../../../server/human-auth-schemas';
import {
  requestId,
  sessionCookieFromRequest,
  singleFormValue,
  validatedFormData,
} from '../../../../../server/http';
import { getWebRuntime } from '../../../../../server/runtime';

export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  const runtimeState = getWebRuntime();
  const id = requestId(request);
  try {
    const form = await validatedFormData(request, runtimeState.config.origin, 512);
    const input = sessionIdSchema.parse({ sessionId: singleFormValue(form, 'sessionId') });
    const context = await resolveSession(runtimeState.database, sessionCookieFromRequest(request));
    if (context === null) throw new DomainError('unauthenticated');
    await revokeOwnHumanSession(runtimeState.database, context, input.sessionId, id);
    await runtimeState.mail
      ?.send({ kind: 'session_revoked', recipient: context.normalizedEmail })
      .catch(() => undefined);
    return NextResponse.redirect(new URL('/account/sessions', runtimeState.config.origin), {
      headers: NO_STORE_HEADERS,
      status: 303,
    });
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
