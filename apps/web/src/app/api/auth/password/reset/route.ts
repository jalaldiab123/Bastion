import { NextResponse, type NextRequest } from 'next/server';

import { parseHumanToken } from '@bastion/auth';
import { completePasswordReset, HumanAuthenticationRateLimitError } from '@bastion/db';
import { DomainError } from '@bastion/shared';

import {
  challengeCookieOptions,
  challengeRateKey,
  NO_STORE_HEADERS,
  RESET_CHALLENGE_COOKIE_NAME,
} from '../../../../../server/human-auth-http';
import { resetPasswordSchema } from '../../../../../server/human-auth-schemas';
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
    if (runtimeState.config.humanAuthenticationMode !== 'password')
      throw new DomainError('unauthenticated');
    const form = await validatedFormData(request, runtimeState.config.origin, 1_024);
    const input = resetPasswordSchema.parse({ password: singleFormValue(form, 'password') });
    const challenge = namedCookieFromRequest(request, RESET_CHALLENGE_COOKIE_NAME);
    if (challenge === undefined) throw new DomainError('unauthenticated');
    const parsed = parseHumanToken(challenge, 'mfa_challenge');
    if (parsed === null) throw new DomainError('unauthenticated');
    const normalizedEmail = await completePasswordReset(
      runtimeState.database,
      challenge,
      input.password,
      challengeRateKey(runtimeState.humanAuth, `password-reset:${parsed.id}`),
      runtimeState.humanAuth,
      id,
    );
    await runtimeState.mail
      ?.send({ kind: 'password_changed', recipient: normalizedEmail })
      .catch(() => undefined);
    const response = NextResponse.redirect(
      new URL('/login?reset=complete', runtimeState.config.origin),
      303,
    );
    response.cookies.set(RESET_CHALLENGE_COOKIE_NAME, '', {
      ...challengeCookieOptions(runtimeState.config.environment, '/reset-password', 0),
    });
    Object.entries(NO_STORE_HEADERS).forEach(([key, value]) => response.headers.set(key, value));
    return response;
  } catch (error) {
    runtimeState.logger.warn(
      { requestId: id, result: 'rejected' },
      'password reset completion rejected',
    );
    if (error instanceof HumanAuthenticationRateLimitError) {
      return NextResponse.json(
        { error: 'request_rejected' },
        {
          headers: {
            ...NO_STORE_HEADERS,
            'Retry-After': String(error.retryAfterSeconds),
            'x-request-id': id,
          },
          status: 429,
        },
      );
    }
    const url = new URL('/reset-password', runtimeState.config.origin);
    url.searchParams.set('error', 'invalid_or_expired_reset');
    return NextResponse.redirect(url, { headers: NO_STORE_HEADERS, status: 303 });
  }
}
