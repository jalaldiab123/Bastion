import { NextResponse, type NextRequest } from 'next/server';

import { resolveSession, simulatePolicies } from '@bastion/db';
import { DomainError, simulatePolicyInputSchema } from '@bastion/shared';

import {
  requestId,
  sessionCookieFromRequest,
  singleFormValue,
  validatedFormData,
} from '../../../../../server/http';
import { getWebRuntime } from '../../../../../server/runtime';

export const runtime = 'nodejs';

function response(body: unknown, status: number, id: string): NextResponse {
  return NextResponse.json(body, {
    headers: { 'cache-control': 'no-store', 'x-request-id': id },
    status,
  });
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const runtimeState = getWebRuntime();
  const id = requestId(request);
  try {
    const form = await validatedFormData(request, runtimeState.config.origin, 64 * 1_024);
    const context = await resolveSession(runtimeState.database, sessionCookieFromRequest(request));
    if (context === null) return response({ error: 'unauthenticated' }, 401, id);
    const organizationId = context.activeOrganization?.id;
    if (organizationId === undefined) throw new DomainError('not_found');
    const input = simulatePolicyInputSchema.parse({
      action: singleFormValue(form, 'action'),
      agentId: singleFormValue(form, 'agentId'),
      attributes: singleFormValue(form, 'attributes'),
      environmentId: singleFormValue(form, 'environmentId'),
      resourceType: singleFormValue(form, 'resourceType') ?? undefined,
      tool: singleFormValue(form, 'tool'),
    });
    const result = await simulatePolicies(runtimeState.database, context, organizationId, {
      action: input.action,
      agentId: input.agentId,
      attributes: input.attributes,
      environmentId: input.environmentId,
      ...(input.resourceType === undefined ? {} : { resourceType: input.resourceType }),
      tool: input.tool,
    });
    return response(result, 200, id);
  } catch {
    runtimeState.logger.warn(
      { operation: 'policy_simulate', requestId: id, result: 'rejected' },
      'control-plane simulation rejected',
    );
    return response({ error: 'request_rejected' }, 400, id);
  }
}
