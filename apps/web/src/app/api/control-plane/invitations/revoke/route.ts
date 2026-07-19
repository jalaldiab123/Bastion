import type { NextRequest, NextResponse } from 'next/server';

import { revokeOrganizationInvitation } from '@bastion/db';
import { DomainError } from '@bastion/shared';

import { controlPlaneMutation } from '../../../../../server/control-plane';
import { invitationIdSchema } from '../../../../../server/human-auth-schemas';
import { singleFormValue } from '../../../../../server/http';

export const runtime = 'nodejs';

export function POST(request: NextRequest): Promise<NextResponse> {
  return controlPlaneMutation(request, {
    failurePath: '/app/members',
    operation: 'invitation_revoke',
    run: async ({ context, database, form, requestId }) => {
      const organizationId = context.activeOrganization?.id;
      if (organizationId === undefined) throw new DomainError('not_found');
      const input = invitationIdSchema.parse({
        invitationId: singleFormValue(form, 'invitationId'),
      });
      await revokeOrganizationInvitation(
        database,
        context,
        organizationId,
        input.invitationId,
        requestId,
      );
    },
    successPath: '/app/members',
  });
}
