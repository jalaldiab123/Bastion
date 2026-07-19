import { NextResponse, type NextRequest } from 'next/server';

import { SESSION_COOKIE_NAME, sessionCookieOptions } from '@bastion/auth';
import { confirmMfaEnrollment, resolveSession } from '@bastion/db';
import { DomainError } from '@bastion/shared';

import { NO_STORE_HEADERS } from '../../../../../server/human-auth-http';
import { mfaConfirmSchema } from '../../../../../server/human-auth-schemas';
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
    const input = mfaConfirmSchema.parse({ code: singleFormValue(form, 'code') });
    const context = await resolveSession(
      runtimeState.database,
      sessionCookieFromRequest(request),
      undefined,
      runtimeState.humanAuth.sessionIdleTtlSeconds * 1_000,
    );
    if (context === null || context.authenticationMethod === 'development') {
      throw new DomainError('unauthenticated');
    }
    const result = await confirmMfaEnrollment(
      runtimeState.database,
      context,
      input.code,
      runtimeState.humanAuth,
      request.headers.get('user-agent'),
      id,
    );
    await runtimeState.mail
      ?.send({ kind: 'mfa_enabled', recipient: context.normalizedEmail })
      .catch(() => undefined);
    const response = NextResponse.json(
      { recoveryCodes: result.recoveryCodes, status: 'enabled' },
      { headers: { ...NO_STORE_HEADERS, 'x-request-id': id } },
    );
    response.cookies.set(
      SESSION_COOKIE_NAME,
      result.rawSessionToken,
      sessionCookieOptions(runtimeState.config.environment),
    );
    return response;
  } catch {
    return NextResponse.json(
      { error: 'request_rejected' },
      { headers: { ...NO_STORE_HEADERS, 'x-request-id': id }, status: 400 },
    );
  }
}
