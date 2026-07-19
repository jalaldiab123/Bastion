import { NextResponse, type NextRequest } from 'next/server';

import { completeEmailVerification } from '@bastion/db';
import { DomainError } from '@bastion/shared';

import {
  challengeCookieOptions,
  NO_STORE_HEADERS,
  VERIFICATION_CHALLENGE_COOKIE_NAME,
} from '../../../../../server/human-auth-http';
import { namedCookieFromRequest, validatedFormData } from '../../../../../server/http';
import { getWebRuntime } from '../../../../../server/runtime';

export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  const runtimeState = getWebRuntime();
  try {
    await validatedFormData(request, runtimeState.config.origin, 256);
    const challenge = namedCookieFromRequest(request, VERIFICATION_CHALLENGE_COOKIE_NAME);
    if (challenge === undefined) throw new DomainError('unauthenticated');
    await completeEmailVerification(runtimeState.database, challenge);
    const response = NextResponse.redirect(
      new URL('/login?verified=true', runtimeState.config.origin),
      303,
    );
    response.cookies.set(VERIFICATION_CHALLENGE_COOKIE_NAME, '', {
      ...challengeCookieOptions(runtimeState.config.environment, '/verify-email', 0),
    });
    Object.entries(NO_STORE_HEADERS).forEach(([key, value]) => response.headers.set(key, value));
    return response;
  } catch {
    return NextResponse.redirect(
      new URL('/verify-email?error=invalid', runtimeState.config.origin),
      {
        headers: NO_STORE_HEADERS,
        status: 303,
      },
    );
  }
}
