import { NextResponse, type NextRequest } from 'next/server';

import { SESSION_COOKIE_NAME, sessionCookieOptions } from '@bastion/auth';
import { developmentLoginInputSchema } from '@bastion/shared';

import {
  requestId,
  safeErrorQuery,
  sessionCookieFromRequest,
  validatedFormData,
} from '../../../../../server/http';
import {
  DevelopmentIdentityAdapter,
  loginDevelopmentIdentity,
} from '../../../../../server/identity';
import { getWebRuntime } from '../../../../../server/runtime';

export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  const runtime = getWebRuntime();
  const id = requestId(request);
  try {
    const form = await validatedFormData(request, runtime.config.origin);
    const input = developmentLoginInputSchema.parse({ email: form.get('email') });
    const previousRawToken = sessionCookieFromRequest(request);
    const rawToken = await loginDevelopmentIdentity({
      adapter: new DevelopmentIdentityAdapter(runtime.database),
      database: runtime.database,
      developmentAuthEnabled: runtime.config.developmentAuthEnabled,
      normalizedEmail: input.email,
      ...(previousRawToken === undefined ? {} : { previousRawToken }),
      requestId: id,
    });
    const response = NextResponse.redirect(new URL('/onboarding', runtime.config.origin), 303);
    response.cookies.set(
      SESSION_COOKIE_NAME,
      rawToken,
      sessionCookieOptions(runtime.config.environment),
    );
    response.headers.set('x-request-id', id);
    return response;
  } catch (error) {
    runtime.logger.warn({ requestId: id, result: 'login_failed' }, 'development login rejected');
    const url = new URL('/login', runtime.config.origin);
    url.searchParams.set('error', safeErrorQuery(error));
    return NextResponse.redirect(url, 303);
  }
}
