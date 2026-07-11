import { NextResponse, type NextRequest } from 'next/server';

import { issueAgentCredential, resolveSession } from '@bastion/db';
import { DomainError, issueAgentCredentialInputSchema } from '@bastion/shared';

import {
  requestId,
  sessionCookieFromRequest,
  singleFormValue,
  validatedFormData,
} from '../../../../../server/http';
import { getWebRuntime } from '../../../../../server/runtime';

export const runtime = 'nodejs';

export const agentCredentialNoStoreHeaders = (requestIdValue: string): Record<string, string> => ({
  'cache-control': 'no-store',
  pragma: 'no-cache',
  'referrer-policy': 'no-referrer',
  'x-request-id': requestIdValue,
});

export async function POST(request: NextRequest): Promise<NextResponse> {
  const runtime = getWebRuntime();
  const id = requestId(request);
  try {
    const form = await validatedFormData(request, runtime.config.origin);
    const context = await resolveSession(runtime.database, sessionCookieFromRequest(request));
    if (context === null) {
      return NextResponse.json(
        { error: 'request_rejected' },
        { headers: agentCredentialNoStoreHeaders(id), status: 401 },
      );
    }
    const organizationId = context.activeOrganization?.id;
    if (organizationId === undefined) throw new DomainError('not_found');
    const input = issueAgentCredentialInputSchema.parse({
      agentId: singleFormValue(form, 'agentId'),
      expiresAt: singleFormValue(form, 'expiresAt'),
      label: singleFormValue(form, 'label'),
    });
    const issued = await issueAgentCredential(runtime.database, context, organizationId, input, id);
    return NextResponse.json(
      {
        credential: issued.rawToken,
        metadata: {
          createdAt: issued.credential.createdAt.toISOString(),
          expiresAt: issued.credential.expiresAt?.toISOString() ?? null,
          label: issued.credential.label,
          publicPrefix: issued.credential.publicPrefix,
        },
      },
      { headers: agentCredentialNoStoreHeaders(id), status: 201 },
    );
  } catch {
    runtime.logger.warn(
      { operation: 'agent_credential_issue', requestId: id, result: 'rejected' },
      'control-plane mutation rejected',
    );
    return NextResponse.json(
      { error: 'request_rejected' },
      { headers: agentCredentialNoStoreHeaders(id), status: 400 },
    );
  }
}
