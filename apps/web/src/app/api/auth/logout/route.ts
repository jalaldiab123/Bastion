import { NextResponse, type NextRequest } from 'next/server';

import { clearedSessionCookieOptions, SESSION_COOKIE_NAME } from '@bastion/auth';
import { revokeSession, resolveSession } from '@bastion/db';

import { requestId, sessionCookieFromRequest, validatedFormData } from '../../../../server/http';
import { getWebRuntime } from '../../../../server/runtime';

export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  const runtime = getWebRuntime();
  const id = requestId(request);
  try {
    await validatedFormData(request, runtime.config.origin);
    const context = await resolveSession(runtime.database, sessionCookieFromRequest(request));
    if (context !== null) await revokeSession(runtime.database, context, id);
    const response = NextResponse.redirect(new URL('/login', runtime.config.origin), 303);
    response.cookies.set(
      SESSION_COOKIE_NAME,
      '',
      clearedSessionCookieOptions(runtime.config.environment),
    );
    response.headers.set('x-request-id', id);
    return response;
  } catch {
    runtime.logger.warn({ requestId: id, result: 'logout_failed' }, 'logout rejected');
    return NextResponse.json(
      { error: 'request_rejected' },
      { headers: { 'x-request-id': id }, status: 400 },
    );
  }
}
