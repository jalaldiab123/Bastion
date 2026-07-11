import type { NextRequest, NextResponse } from 'next/server';

import { updateOrganizationMemberRole } from '@bastion/db';
import { DomainError, updateMembershipRoleInputSchema } from '@bastion/shared';

import { controlPlaneMutation } from '../../../../../server/control-plane';
import { singleFormValue } from '../../../../../server/http';

export const runtime = 'nodejs';

export function POST(request: NextRequest): Promise<NextResponse> {
  return controlPlaneMutation(request, {
    failurePath: '/app/members',
    operation: 'membership_role_update',
    run: async ({ context, database, form, requestId }) => {
      const organizationId = context.activeOrganization?.id;
      if (organizationId === undefined) throw new DomainError('not_found');
      const input = updateMembershipRoleInputSchema.parse({
        membershipId: singleFormValue(form, 'membershipId'),
        role: singleFormValue(form, 'role'),
      });
      await updateOrganizationMemberRole(database, context, organizationId, input, requestId);
    },
    successPath: '/app/members',
  });
}
