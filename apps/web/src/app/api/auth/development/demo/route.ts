import { NextResponse, type NextRequest } from 'next/server';

import { SESSION_COOKIE_NAME, sessionCookieOptions } from '@bastion/auth';

import {
  requestId,
  safeErrorQuery,
  sessionCookieFromRequest,
  singleFormValue,
  validatedFormData,
} from '../../../../../server/http';
import {
  DevelopmentIdentityAdapter,
  loginDevelopmentDemoIdentity,
} from '../../../../../server/identity';
import { getWebRuntime } from '../../../../../server/runtime';

export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  const runtime = getWebRuntime();
  const id = requestId(request);
  try {
    const form = await validatedFormData(request, runtime.config.origin);
    if (singleFormValue(form, 'intent') !== 'enter_demo') throw new Error('invalid demo intent');
    const previousRawToken = sessionCookieFromRequest(request);
    const rawToken = await loginDevelopmentDemoIdentity({
      adapter: new DevelopmentIdentityAdapter(runtime.database),
      database: runtime.database,
      demoModeEnabled: runtime.config.demoModeEnabled,
      developmentAuthEnabled: runtime.config.developmentAuthEnabled,
      environment: runtime.config.environment,
      ...(previousRawToken === undefined ? {} : { previousRawToken }),
      requestId: id,
    });
    const response = NextResponse.redirect(new URL('/app', runtime.config.origin), 303);
    response.cookies.set(
      SESSION_COOKIE_NAME,
      rawToken,
      sessionCookieOptions(runtime.config.environment),
    );
    response.headers.set('cache-control', 'no-store');
    response.headers.set('x-request-id', id);
    return response;
  } catch (error) {
    runtime.logger.warn({ requestId: id, result: 'demo_login_failed' }, 'demo login rejected');
    const url = new URL('/login', runtime.config.origin);
    url.searchParams.set('error', safeErrorQuery(error));
    const response = NextResponse.redirect(url, 303);
    response.headers.set('cache-control', 'no-store');
    return response;
  }
}
