import type { NextRequest, NextResponse } from 'next/server';

import { createAgent } from '@bastion/db';
import { createAgentInputSchema, DomainError } from '@bastion/shared';

import { controlPlaneMutation } from '../../../../../server/control-plane';
import { singleFormValue } from '../../../../../server/http';

export const runtime = 'nodejs';

export function POST(request: NextRequest): Promise<NextResponse> {
  return controlPlaneMutation(request, {
    failurePath: '/app/agents',
    operation: 'agent_create',
    run: async ({ context, database, form, requestId }) => {
      const organizationId = context.activeOrganization?.id;
      if (organizationId === undefined) throw new DomainError('not_found');
      const input = createAgentInputSchema.parse({
        description: singleFormValue(form, 'description'),
        displayName: singleFormValue(form, 'displayName'),
        environmentId: singleFormValue(form, 'environmentId'),
        key: singleFormValue(form, 'key'),
      });
      await createAgent(database, context, organizationId, input, requestId);
    },
    successPath: '/app/agents',
  });
}
