import type { NextRequest, NextResponse } from 'next/server';

import { updateOrganizationMemberStatus } from '@bastion/db';
import { DomainError, updateMembershipStatusInputSchema } from '@bastion/shared';

import { controlPlaneMutation } from '../../../../../server/control-plane';
import { singleFormValue } from '../../../../../server/http';

export const runtime = 'nodejs';

export function POST(request: NextRequest): Promise<NextResponse> {
  return controlPlaneMutation(request, {
    failurePath: '/app/members',
    operation: 'membership_status_update',
    run: async ({ context, database, form, requestId }) => {
      const organizationId = context.activeOrganization?.id;
      if (organizationId === undefined) throw new DomainError('not_found');
      const input = updateMembershipStatusInputSchema.parse({
        membershipId: singleFormValue(form, 'membershipId'),
        status: singleFormValue(form, 'status'),
      });
      await updateOrganizationMemberStatus(database, context, organizationId, input, requestId);
    },
    successPath: '/app/members',
  });
}
