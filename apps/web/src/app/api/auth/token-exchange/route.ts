import { NextResponse, type NextRequest } from 'next/server';

import { exchangeHumanLinkToken } from '@bastion/db';
import { DomainError } from '@bastion/shared';

import {
  challengeCookieOptions,
  INVITATION_CHALLENGE_COOKIE_NAME,
  NO_STORE_HEADERS,
  RESET_CHALLENGE_COOKIE_NAME,
  VERIFICATION_CHALLENGE_COOKIE_NAME,
} from '../../../../server/human-auth-http';
import { tokenExchangeSchema } from '../../../../server/human-auth-schemas';
import { requestId, validatedJsonBody } from '../../../../server/http';
import { getWebRuntime } from '../../../../server/runtime';

export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  const runtimeState = getWebRuntime();
  const id = requestId(request);
  try {
    if (runtimeState.config.humanAuthenticationMode !== 'password')
      throw new DomainError('unauthenticated');
    const input = tokenExchangeSchema.parse(
      await validatedJsonBody(request, runtimeState.config.origin, 512),
    );
    const challenge = await exchangeHumanLinkToken(
      runtimeState.database,
      input.token,
      input.kind,
      runtimeState.humanAuth.mfaChallengeTtlSeconds,
    );
    const definition =
      input.kind === 'invitation'
        ? {
            cookie: INVITATION_CHALLENGE_COOKIE_NAME,
            path: '/invitations' as const,
            redirectTo: '/invitations/accept',
          }
        : input.kind === 'password_reset'
          ? {
              cookie: RESET_CHALLENGE_COOKIE_NAME,
              path: '/reset-password' as const,
              redirectTo: '/reset-password',
            }
          : {
              cookie: VERIFICATION_CHALLENGE_COOKIE_NAME,
              path: '/verify-email' as const,
              redirectTo: '/verify-email',
            };
    const response = NextResponse.json(
      { redirectTo: definition.redirectTo, status: 'exchanged' },
      { headers: { ...NO_STORE_HEADERS, 'x-request-id': id } },
    );
    response.cookies.set(
      definition.cookie,
      challenge,
      challengeCookieOptions(
        runtimeState.config.environment,
        definition.path,
        runtimeState.humanAuth.mfaChallengeTtlSeconds,
      ),
    );
    return response;
  } catch {
    runtimeState.logger.warn({ requestId: id, result: 'rejected' }, 'link token exchange rejected');
    return NextResponse.json(
      { error: 'invalid_or_expired_link' },
      { headers: { ...NO_STORE_HEADERS, 'x-request-id': id }, status: 400 },
    );
  }
}
