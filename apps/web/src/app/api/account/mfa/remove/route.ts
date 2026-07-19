import { NextResponse, type NextRequest } from 'next/server';

import { SESSION_COOKIE_NAME, sessionCookieOptions } from '@bastion/auth';
import { removeHumanMfa, resolveSession } from '@bastion/db';
import { DomainError } from '@bastion/shared';

import { NO_STORE_HEADERS } from '../../../../../server/human-auth-http';
import { sensitiveMfaActionSchema } from '../../../../../server/human-auth-schemas';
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
    const form = await validatedFormData(request, runtimeState.config.origin, 1_024);
    const input = sensitiveMfaActionSchema.parse({
      currentPassword: singleFormValue(form, 'currentPassword'),
      mfaCode: singleFormValue(form, 'mfaCode'),
    });
    const context = await resolveSession(runtimeState.database, sessionCookieFromRequest(request));
    if (context === null || context.authenticationMethod === 'development') {
      throw new DomainError('unauthenticated');
    }
    const token = await removeHumanMfa(
      runtimeState.database,
      context,
      input.currentPassword,
      input.mfaCode,
      runtimeState.humanAuth,
      request.headers.get('user-agent'),
      id,
    );
    await runtimeState.mail
      ?.send({ kind: 'mfa_disabled', recipient: context.normalizedEmail })
      .catch(() => undefined);
    const response = NextResponse.redirect(
      new URL('/account/security?mfa=removed', runtimeState.config.origin),
      303,
    );
    response.cookies.set(
      SESSION_COOKIE_NAME,
      token,
      sessionCookieOptions(runtimeState.config.environment),
    );
    Object.entries(NO_STORE_HEADERS).forEach(([key, value]) => response.headers.set(key, value));
    return response;
  } catch {
    return NextResponse.redirect(
      new URL('/account/security?error=request_rejected', runtimeState.config.origin),
      { headers: NO_STORE_HEADERS, status: 303 },
    );
  }
}
