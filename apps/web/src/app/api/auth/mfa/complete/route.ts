import { NextResponse, type NextRequest } from 'next/server';

import { parseHumanToken, SESSION_COOKIE_NAME, sessionCookieOptions } from '@bastion/auth';
import { completeMfaLogin, HumanAuthenticationRateLimitError, resolveSession } from '@bastion/db';
import { DomainError } from '@bastion/shared';

import {
  challengeCookieOptions,
  challengeRateKey,
  MFA_CHALLENGE_COOKIE_NAME,
  NO_STORE_HEADERS,
} from '../../../../../server/human-auth-http';
import { mfaChallengeSchema } from '../../../../../server/human-auth-schemas';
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
    const input = mfaChallengeSchema.parse({ code: singleFormValue(form, 'code') });
    const rawChallengeToken = namedCookieFromRequest(request, MFA_CHALLENGE_COOKIE_NAME);
    const parsed =
      rawChallengeToken === undefined ? null : parseHumanToken(rawChallengeToken, 'mfa_challenge');
    if (rawChallengeToken === undefined || parsed === null)
      throw new DomainError('unauthenticated');
    const rawSessionToken = await completeMfaLogin(runtimeState.database, {
      challengeRateKey: challengeRateKey(runtimeState.humanAuth, parsed.id),
      clientUserAgent: request.headers.get('user-agent'),
      code: input.code,
      config: runtimeState.humanAuth,
      rawChallengeToken,
      recoveryRateKey: challengeRateKey(runtimeState.humanAuth, `recovery:${parsed.id}`),
      requestId: id,
    });
    const completedSession = await resolveSession(
      runtimeState.database,
      rawSessionToken,
      undefined,
      runtimeState.humanAuth.sessionIdleTtlSeconds * 1_000,
    );
    if (completedSession?.authenticationMethod === 'password_recovery') {
      await runtimeState.mail
        ?.send({ kind: 'recovery_code_used', recipient: completedSession.normalizedEmail })
        .catch(() => undefined);
    }
    const response = NextResponse.redirect(new URL('/app', runtimeState.config.origin), 303);
    response.cookies.set(
      SESSION_COOKIE_NAME,
      rawSessionToken,
      sessionCookieOptions(runtimeState.config.environment),
    );
    response.cookies.set(MFA_CHALLENGE_COOKIE_NAME, '', {
      ...challengeCookieOptions(runtimeState.config.environment, '/mfa', 0),
    });
    Object.entries(NO_STORE_HEADERS).forEach(([key, value]) => response.headers.set(key, value));
    return response;
  } catch (error) {
    runtimeState.logger.warn({ requestId: id, result: 'rejected' }, 'MFA challenge rejected');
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
    const url = new URL('/mfa/challenge', runtimeState.config.origin);
    url.searchParams.set('error', 'invalid_challenge');
    return NextResponse.redirect(url, { headers: NO_STORE_HEADERS, status: 303 });
  }
}
