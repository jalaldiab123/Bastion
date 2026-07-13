import { NextResponse, type NextRequest } from 'next/server';

import { resolveSession, type DatabaseRuntime, type SessionContext } from '@bastion/db';

import { requestId, safeErrorQuery, sessionCookieFromRequest, validatedFormData } from './http';
import { getWebRuntime } from './runtime';

type MutationInput = Readonly<{
  context: SessionContext;
  database: DatabaseRuntime;
  developmentAuthEnabled: boolean;
  form: FormData;
  requestId: string;
}>;

export async function controlPlaneMutation(
  request: NextRequest,
  options: Readonly<{
    failurePath:
      | '/app'
      | '/app/agents'
      | '/app/approvals'
      | '/app/environments'
      | '/app/members'
      | '/app/policies';
    maxFormBytes?: number;
    operation: string;
    run: (input: MutationInput) => Promise<void>;
    successPath:
      | '/app'
      | '/app/agents'
      | '/app/approvals'
      | '/app/environments'
      | '/app/members'
      | '/app/policies';
  }>,
): Promise<NextResponse> {
  const runtime = getWebRuntime();
  const id = requestId(request);
  try {
    const form = await validatedFormData(request, runtime.config.origin, options.maxFormBytes);
    const context = await resolveSession(runtime.database, sessionCookieFromRequest(request));
    if (context === null) {
      return NextResponse.redirect(new URL('/login', runtime.config.origin), 303);
    }
    await options.run({
      context,
      database: runtime.database,
      developmentAuthEnabled: runtime.config.developmentAuthEnabled,
      form,
      requestId: id,
    });
    const response = NextResponse.redirect(
      new URL(options.successPath, runtime.config.origin),
      303,
    );
    response.headers.set('x-request-id', id);
    return response;
  } catch (error) {
    runtime.logger.warn(
      { operation: options.operation, requestId: id, result: 'rejected' },
      'control-plane mutation rejected',
    );
    const url = new URL(options.failurePath, runtime.config.origin);
    url.searchParams.set('error', safeErrorQuery(error));
    const response = NextResponse.redirect(url, 303);
    response.headers.set('x-request-id', id);
    return response;
  }
}
