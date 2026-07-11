import type { NextRequest, NextResponse } from 'next/server';

import { disableAgent, reactivateAgent } from '@bastion/db';
import { DomainError, updateAgentStatusInputSchema } from '@bastion/shared';

import { controlPlaneMutation } from '../../../../../server/control-plane';
import { singleFormValue } from '../../../../../server/http';

export const runtime = 'nodejs';

export function POST(request: NextRequest): Promise<NextResponse> {
  return controlPlaneMutation(request, {
    failurePath: '/app/agents',
    operation: 'agent_status_update',
    run: async ({ context, database, form, requestId }) => {
      const organizationId = context.activeOrganization?.id;
      if (organizationId === undefined) throw new DomainError('not_found');
      const input = updateAgentStatusInputSchema.parse({
        agentId: singleFormValue(form, 'agentId'),
        status: singleFormValue(form, 'status'),
      });
      if (input.status === 'active') {
        await reactivateAgent(database, context, organizationId, input.agentId, requestId);
      } else {
        await disableAgent(database, context, organizationId, input.agentId, requestId);
      }
    },
    successPath: '/app/agents',
  });
}
