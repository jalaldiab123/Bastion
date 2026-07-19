import { NextResponse, type NextRequest } from 'next/server';

import { acceptOrganizationInvitationForExistingUser, resolveSession } from '@bastion/db';
import { DomainError } from '@bastion/shared';

import {
  challengeCookieOptions,
  INVITATION_CHALLENGE_COOKIE_NAME,
  NO_STORE_HEADERS,
} from '../../../../../server/human-auth-http';
import {
  namedCookieFromRequest,
  requestId,
  sessionCookieFromRequest,
  validatedFormData,
} from '../../../../../server/http';
import { getWebRuntime } from '../../../../../server/runtime';

export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  const runtimeState = getWebRuntime();
  const id = requestId(request);
  try {
    await validatedFormData(request, runtimeState.config.origin, 256);
    const context = await resolveSession(runtimeState.database, sessionCookieFromRequest(request));
    const challenge = namedCookieFromRequest(request, INVITATION_CHALLENGE_COOKIE_NAME);
    if (context === null || challenge === undefined) throw new DomainError('unauthenticated');
    await acceptOrganizationInvitationForExistingUser(
      runtimeState.database,
      context,
      challenge,
      id,
    );
    const response = NextResponse.redirect(new URL('/app', runtimeState.config.origin), 303);
    response.cookies.set(INVITATION_CHALLENGE_COOKIE_NAME, '', {
      ...challengeCookieOptions(runtimeState.config.environment, '/invitations', 0),
    });
    Object.entries(NO_STORE_HEADERS).forEach(([key, value]) => response.headers.set(key, value));
    return response;
  } catch {
    return NextResponse.redirect(
      new URL(
        '/invitations/accept?error=invalid_or_expired_invitation',
        runtimeState.config.origin,
      ),
      { headers: NO_STORE_HEADERS, status: 303 },
    );
  }
}
