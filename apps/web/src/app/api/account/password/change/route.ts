import { NextResponse, type NextRequest } from 'next/server';

import { SESSION_COOKIE_NAME, sessionCookieOptions } from '@bastion/auth';
import { changeHumanPassword, resolveSession } from '@bastion/db';
import { DomainError } from '@bastion/shared';
import { z } from 'zod';

import { NO_STORE_HEADERS } from '../../../../../server/human-auth-http';
import {
  requestId,
  sessionCookieFromRequest,
  singleFormValue,
  validatedFormData,
} from '../../../../../server/http';
import { getWebRuntime } from '../../../../../server/runtime';

const schema = z
  .object({
    currentPassword: z.string().max(256),
    mfaCode: z.string().max(27).optional(),
    newPassword: z.string().min(12).max(256),
  })
  .strict();

export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  const runtimeState = getWebRuntime();
  const id = requestId(request);
  try {
    const form = await validatedFormData(request, runtimeState.config.origin, 1_024);
    const input = schema.parse({
      currentPassword: singleFormValue(form, 'currentPassword'),
      mfaCode: singleFormValue(form, 'mfaCode'),
      newPassword: singleFormValue(form, 'newPassword'),
    });
    const context = await resolveSession(runtimeState.database, sessionCookieFromRequest(request));
    if (context === null || context.authenticationMethod === 'development') {
      throw new DomainError('unauthenticated');
    }
    const token = await changeHumanPassword(
      runtimeState.database,
      context,
      input.currentPassword,
      input.newPassword,
      input.mfaCode,
      runtimeState.humanAuth,
      request.headers.get('user-agent'),
      id,
    );
    await runtimeState.mail
      ?.send({ kind: 'password_changed', recipient: context.normalizedEmail })
      .catch(() => undefined);
    const response = NextResponse.redirect(
      new URL('/account/security?password=changed', runtimeState.config.origin),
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
