import type { NextRequest, NextResponse } from 'next/server';

import { addOrganizationMember } from '@bastion/db';
import { addMembershipInputSchema, DomainError } from '@bastion/shared';

import { controlPlaneMutation } from '../../../../../server/control-plane';
import { singleFormValue } from '../../../../../server/http';

export const runtime = 'nodejs';

export function POST(request: NextRequest): Promise<NextResponse> {
  return controlPlaneMutation(request, {
    failurePath: '/app/members',
    operation: 'membership_add',
    run: async ({ context, database, developmentAuthEnabled, form, requestId }) => {
      const organizationId = context.activeOrganization?.id;
      if (organizationId === undefined) throw new DomainError('not_found');
      const input = addMembershipInputSchema.parse({
        role: singleFormValue(form, 'role'),
        userId: singleFormValue(form, 'userId'),
      });
      await addOrganizationMember(
        database,
        context,
        organizationId,
        input,
        requestId,
        developmentAuthEnabled,
      );
    },
    successPath: '/app/members',
  });
}
