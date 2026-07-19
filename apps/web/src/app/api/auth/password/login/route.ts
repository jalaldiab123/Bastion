import { NextResponse, type NextRequest } from 'next/server';

import { SESSION_COOKIE_NAME, sessionCookieOptions } from '@bastion/auth';
import { HumanAuthenticationRateLimitError, loginWithPassword } from '@bastion/db';
import { DomainError } from '@bastion/shared';

import {
  authenticationRateKeys,
  challengeCookieOptions,
  MFA_CHALLENGE_COOKIE_NAME,
  NO_STORE_HEADERS,
} from '../../../../../server/human-auth-http';
import { passwordLoginSchema } from '../../../../../server/human-auth-schemas';
import { requestId, singleFormValue, validatedFormData } from '../../../../../server/http';
import { getWebRuntime } from '../../../../../server/runtime';

export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  const runtimeState = getWebRuntime();
  const id = requestId(request);
  try {
    if (runtimeState.config.humanAuthenticationMode !== 'password') {
      throw new DomainError('unauthenticated');
    }
    const form = await validatedFormData(request, runtimeState.config.origin, 2_048);
    const input = passwordLoginSchema.parse({
      email: singleFormValue(form, 'email'),
      password: singleFormValue(form, 'password'),
    });
    const keys = authenticationRateKeys(
      request,
      runtimeState.config,
      runtimeState.humanAuth,
      input.email,
    );
    const result = await loginWithPassword(runtimeState.database, {
      accountRateKey: keys.account,
      clientUserAgent: request.headers.get('user-agent'),
      config: runtimeState.humanAuth,
      networkRateKey: keys.network,
      normalizedEmail: input.email,
      password: input.password,
      requestId: id,
    });
    if (result.kind === 'rejected') throw new DomainError('unauthenticated');
    if (result.kind === 'mfa_required') {
      const response = NextResponse.redirect(
        new URL('/mfa/challenge', runtimeState.config.origin),
        303,
      );
      response.cookies.set(
        MFA_CHALLENGE_COOKIE_NAME,
        result.rawChallengeToken,
        challengeCookieOptions(
          runtimeState.config.environment,
          '/mfa',
          runtimeState.humanAuth.mfaChallengeTtlSeconds,
        ),
      );
      Object.entries(NO_STORE_HEADERS).forEach(([key, value]) => response.headers.set(key, value));
      return response;
    }
    const response = NextResponse.redirect(new URL('/app', runtimeState.config.origin), 303);
    response.cookies.set(
      SESSION_COOKIE_NAME,
      result.rawSessionToken,
      sessionCookieOptions(runtimeState.config.environment),
    );
    Object.entries(NO_STORE_HEADERS).forEach(([key, value]) => response.headers.set(key, value));
    return response;
  } catch (error) {
    runtimeState.logger.warn({ requestId: id, result: 'rejected' }, 'password login rejected');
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
    const url = new URL('/login', runtimeState.config.origin);
    url.searchParams.set('error', 'invalid_credentials');
    return NextResponse.redirect(url, { headers: NO_STORE_HEADERS, status: 303 });
  }
}
