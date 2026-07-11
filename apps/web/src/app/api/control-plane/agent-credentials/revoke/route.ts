import type { NextRequest, NextResponse } from 'next/server';

import { revokeAgentCredential } from '@bastion/db';
import { DomainError, revokeAgentCredentialInputSchema } from '@bastion/shared';

import { controlPlaneMutation } from '../../../../../server/control-plane';
import { singleFormValue } from '../../../../../server/http';

export const runtime = 'nodejs';

export function POST(request: NextRequest): Promise<NextResponse> {
  return controlPlaneMutation(request, {
    failurePath: '/app/agents',
    operation: 'agent_credential_revoke',
    run: async ({ context, database, form, requestId }) => {
      const organizationId = context.activeOrganization?.id;
      if (organizationId === undefined) throw new DomainError('not_found');
      const input = revokeAgentCredentialInputSchema.parse({
        agentId: singleFormValue(form, 'agentId'),
        credentialId: singleFormValue(form, 'credentialId'),
      });
      await revokeAgentCredential(
        database,
        context,
        organizationId,
        input.agentId,
        input.credentialId,
        requestId,
      );
    },
    successPath: '/app/agents',
  });
}
