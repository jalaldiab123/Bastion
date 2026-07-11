import { NextResponse, type NextRequest } from 'next/server';

import { createOrganization, resolveSession } from '@bastion/db';
import { createOrganizationInputSchema } from '@bastion/shared';

import {
  requestId,
  safeErrorQuery,
  sessionCookieFromRequest,
  validatedFormData,
} from '../../../../server/http';
import { getWebRuntime } from '../../../../server/runtime';

export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  const runtime = getWebRuntime();
  const id = requestId(request);
  try {
    const form = await validatedFormData(request, runtime.config.origin);
    const context = await resolveSession(runtime.database, sessionCookieFromRequest(request));
    if (context === null)
      return NextResponse.redirect(new URL('/login', runtime.config.origin), 303);
    const input = createOrganizationInputSchema.parse({
      name: form.get('name'),
      slug: form.get('slug'),
    });
    await createOrganization(runtime.database, context, input, id);
    return NextResponse.redirect(new URL('/app', runtime.config.origin), 303);
  } catch (error) {
    runtime.logger.warn(
      { requestId: id, result: 'organization_create_failed' },
      'organization creation rejected',
    );
    const url = new URL('/onboarding', runtime.config.origin);
    url.searchParams.set('error', safeErrorQuery(error));
    return NextResponse.redirect(url, 303);
  }
}
