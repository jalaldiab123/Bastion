import { NextResponse, type NextRequest } from 'next/server';

import { beginMfaEnrollment, resolveSession } from '@bastion/db';
import { DomainError } from '@bastion/shared';

import { NO_STORE_HEADERS } from '../../../../../server/human-auth-http';
import { requestId, sessionCookieFromRequest, validatedFormData } from '../../../../../server/http';
import { getWebRuntime } from '../../../../../server/runtime';

export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  const runtimeState = getWebRuntime();
  const id = requestId(request);
  try {
    await validatedFormData(request, runtimeState.config.origin, 256);
    const context = await resolveSession(
      runtimeState.database,
      sessionCookieFromRequest(request),
      undefined,
      runtimeState.humanAuth.sessionIdleTtlSeconds * 1_000,
    );
    if (context === null || context.authenticationMethod === 'development') {
      throw new DomainError('unauthenticated');
    }
    const result = await beginMfaEnrollment(runtimeState.database, context, runtimeState.humanAuth);
    return NextResponse.json(result, {
      headers: { ...NO_STORE_HEADERS, 'x-request-id': id },
    });
  } catch {
    return NextResponse.json(
      { error: 'request_rejected' },
      { headers: { ...NO_STORE_HEADERS, 'x-request-id': id }, status: 400 },
    );
  }
}
