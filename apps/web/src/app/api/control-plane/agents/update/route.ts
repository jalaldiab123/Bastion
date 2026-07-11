import type { NextRequest, NextResponse } from 'next/server';

import { updateAgent } from '@bastion/db';
import { DomainError, updateAgentInputSchema } from '@bastion/shared';

import { controlPlaneMutation } from '../../../../../server/control-plane';
import { singleFormValue } from '../../../../../server/http';

export const runtime = 'nodejs';

export function POST(request: NextRequest): Promise<NextResponse> {
  return controlPlaneMutation(request, {
    failurePath: '/app/agents',
    operation: 'agent_update',
    run: async ({ context, database, form, requestId }) => {
      const organizationId = context.activeOrganization?.id;
      if (organizationId === undefined) throw new DomainError('not_found');
      const input = updateAgentInputSchema.parse({
        agentId: singleFormValue(form, 'agentId'),
        description: singleFormValue(form, 'description'),
        displayName: singleFormValue(form, 'displayName'),
      });
      await updateAgent(database, context, organizationId, input, requestId);
    },
    successPath: '/app/agents',
  });
}
