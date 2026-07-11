import type { NextRequest, NextResponse } from 'next/server';

import { archivePolicy, reactivatePolicy } from '@bastion/db';
import { DomainError, policyIdInputSchema } from '@bastion/shared';

import { controlPlaneMutation } from '../../../../../server/control-plane';
import { singleFormValue } from '../../../../../server/http';

export const runtime = 'nodejs';

export function POST(request: NextRequest): Promise<NextResponse> {
  return controlPlaneMutation(request, {
    failurePath: '/app/policies',
    operation: 'policy_status',
    run: async ({ context, database, form, requestId }) => {
      const organizationId = context.activeOrganization?.id;
      if (organizationId === undefined) throw new DomainError('not_found');
      const input = policyIdInputSchema.parse({ policyId: singleFormValue(form, 'policyId') });
      const status = singleFormValue(form, 'status');
      if (status === 'archived') {
        await archivePolicy(database, context, organizationId, input.policyId, requestId);
      } else if (status === 'active') {
        await reactivatePolicy(database, context, organizationId, input.policyId, requestId);
      } else {
        throw new DomainError('invalid_input');
      }
    },
    successPath: '/app/policies',
  });
}
