import type { NextRequest, NextResponse } from 'next/server';

import { updatePolicy } from '@bastion/db';
import { DomainError, updatePolicyInputSchema } from '@bastion/shared';

import { controlPlaneMutation } from '../../../../../server/control-plane';
import { singleFormValue } from '../../../../../server/http';

export const runtime = 'nodejs';

export function POST(request: NextRequest): Promise<NextResponse> {
  return controlPlaneMutation(request, {
    failurePath: '/app/policies',
    operation: 'policy_update',
    run: async ({ context, database, form, requestId }) => {
      const organizationId = context.activeOrganization?.id;
      if (organizationId === undefined) throw new DomainError('not_found');
      const input = updatePolicyInputSchema.parse({
        description: singleFormValue(form, 'description'),
        displayName: singleFormValue(form, 'displayName'),
        policyId: singleFormValue(form, 'policyId'),
      });
      await updatePolicy(database, context, organizationId, input, requestId);
    },
    successPath: '/app/policies',
  });
}
