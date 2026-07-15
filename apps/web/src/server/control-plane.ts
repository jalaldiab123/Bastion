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

type ControlPlaneRedirectPath =
  | '/app'
  | '/app/agents'
  | '/app/approvals'
  | '/app/data-controls'
  | '/app/environments'
  | '/app/incidents'
  | `/app/incidents/${string}`
  | '/app/members'
  | '/app/policies';

const SAFE_CONTROL_PLANE_PATH =
  /^\/app(?:\/(?:agents|approvals|data-controls|environments|incidents(?:\/[0-9a-f-]{36})?|members|policies))?$/u;

function safeControlPlanePath(path: ControlPlaneRedirectPath): ControlPlaneRedirectPath {
  return SAFE_CONTROL_PLANE_PATH.test(path) ? path : '/app';
}

export async function controlPlaneMutation(
  request: NextRequest,
  options: Readonly<{
    failurePath: ControlPlaneRedirectPath;
    maxFormBytes?: number;
    operation: string;
    run: (input: MutationInput) => Promise<void>;
    successPath: ControlPlaneRedirectPath;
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
      new URL(safeControlPlanePath(options.successPath), runtime.config.origin),
      303,
    );
    response.headers.set('x-request-id', id);
    return response;
  } catch (error) {
    runtime.logger.warn(
      { operation: options.operation, requestId: id, result: 'rejected' },
      'control-plane mutation rejected',
    );
    const url = new URL(safeControlPlanePath(options.failurePath), runtime.config.origin);
    url.searchParams.set('error', safeErrorQuery(error));
    const response = NextResponse.redirect(url, 303);
    response.headers.set('x-request-id', id);
    return response;
  }
}
