import { NextResponse, type NextRequest } from 'next/server';

import {
  deriveAuthenticationRateKey,
  SESSION_COOKIE_NAME,
  sessionCookieOptions,
} from '@bastion/auth';
import { acceptOrganizationInvitation } from '@bastion/db';
import { DomainError } from '@bastion/shared';

import {
  challengeCookieOptions,
  INVITATION_CHALLENGE_COOKIE_NAME,
  NO_STORE_HEADERS,
} from '../../../../../server/human-auth-http';
import { invitationAcceptanceSchema } from '../../../../../server/human-auth-schemas';
import {
  namedCookieFromRequest,
  requestId,
  singleFormValue,
  validatedFormData,
} from '../../../../../server/http';
import { getWebRuntime } from '../../../../../server/runtime';

export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  const runtimeState = getWebRuntime();
  const id = requestId(request);
  try {
    if (
      runtimeState.config.humanAuthenticationMode !== 'password' ||
      runtimeState.humanAuth.rateLimitSecret === undefined
    ) {
      throw new DomainError('unauthenticated');
    }
    const form = await validatedFormData(request, runtimeState.config.origin, 2_048);
    const input = invitationAcceptanceSchema.parse({
      displayName: singleFormValue(form, 'displayName'),
      password: singleFormValue(form, 'password'),
    });
    const rawChallengeToken = namedCookieFromRequest(request, INVITATION_CHALLENGE_COOKIE_NAME);
    if (rawChallengeToken === undefined) throw new DomainError('unauthenticated');
    const rawSessionToken = await acceptOrganizationInvitation(runtimeState.database, {
      acceptanceRateKey: deriveAuthenticationRateKey(
        runtimeState.humanAuth.rateLimitSecret,
        'invitation_accept',
        rawChallengeToken,
      ),
      clientUserAgent: request.headers.get('user-agent'),
      config: runtimeState.humanAuth,
      displayName: input.displayName,
      password: input.password,
      rawChallengeToken,
      requestId: id,
    });
    const response = NextResponse.redirect(new URL('/app', runtimeState.config.origin), 303);
    response.cookies.set(
      SESSION_COOKIE_NAME,
      rawSessionToken,
      sessionCookieOptions(runtimeState.config.environment),
    );
    response.cookies.set(INVITATION_CHALLENGE_COOKIE_NAME, '', {
      ...challengeCookieOptions(runtimeState.config.environment, '/invitations', 0),
    });
    Object.entries(NO_STORE_HEADERS).forEach(([key, value]) => response.headers.set(key, value));
    return response;
  } catch {
    runtimeState.logger.warn(
      { requestId: id, result: 'rejected' },
      'invitation acceptance rejected',
    );
    const url = new URL('/invitations/accept', runtimeState.config.origin);
    url.searchParams.set('error', 'invalid_or_expired_invitation');
    return NextResponse.redirect(url, { headers: NO_STORE_HEADERS, status: 303 });
  }
}
