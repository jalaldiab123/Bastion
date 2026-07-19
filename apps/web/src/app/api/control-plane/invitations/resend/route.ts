import type { NextRequest, NextResponse } from 'next/server';

import { resendOrganizationInvitation, revokeUndeliveredInvitation } from '@bastion/db';
import { DomainError } from '@bastion/shared';

import { controlPlaneMutation } from '../../../../../server/control-plane';
import { invitationManageRateKey } from '../../../../../server/human-auth-http';
import { invitationIdSchema } from '../../../../../server/human-auth-schemas';
import { singleFormValue } from '../../../../../server/http';
import { getWebRuntime } from '../../../../../server/runtime';

export const runtime = 'nodejs';

export function POST(request: NextRequest): Promise<NextResponse> {
  return controlPlaneMutation(request, {
    failurePath: '/app/members',
    operation: 'invitation_resend',
    run: async ({ context, database, form, requestId }) => {
      const runtimeState = getWebRuntime();
      const organizationId = context.activeOrganization?.id;
      if (organizationId === undefined || runtimeState.mail === undefined) {
        throw new DomainError('not_found');
      }
      const input = invitationIdSchema.parse({
        invitationId: singleFormValue(form, 'invitationId'),
      });
      const result = await resendOrganizationInvitation(
        database,
        context,
        organizationId,
        input.invitationId,
        runtimeState.humanAuth,
        invitationManageRateKey(runtimeState.humanAuth, organizationId, context.userId),
        requestId,
      );
      try {
        await runtimeState.mail.send({
          actionUrl: `${runtimeState.config.origin}/invitations/accept#${result.token.rawToken}`,
          kind: 'organization_invitation',
          ...(context.activeOrganization === undefined
            ? {}
            : { organizationName: context.activeOrganization.name }),
          recipient: result.normalizedEmail,
        });
      } catch {
        await revokeUndeliveredInvitation(database, organizationId, input.invitationId);
        throw new DomainError('conflict');
      }
    },
    successPath: '/app/members',
  });
}
