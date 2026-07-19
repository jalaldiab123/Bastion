import type { NextRequest, NextResponse } from 'next/server';

import { createOrganizationInvitation, revokeUndeliveredInvitation } from '@bastion/db';
import { DomainError } from '@bastion/shared';

import { controlPlaneMutation } from '../../../../../server/control-plane';
import { invitationManageRateKey } from '../../../../../server/human-auth-http';
import { invitationCreateSchema } from '../../../../../server/human-auth-schemas';
import { singleFormValue } from '../../../../../server/http';
import { getWebRuntime } from '../../../../../server/runtime';

export const runtime = 'nodejs';

export function POST(request: NextRequest): Promise<NextResponse> {
  return controlPlaneMutation(request, {
    failurePath: '/app/members',
    operation: 'invitation_create',
    run: async ({ context, database, form, requestId }) => {
      const runtimeState = getWebRuntime();
      const organizationId = context.activeOrganization?.id;
      if (
        organizationId === undefined ||
        runtimeState.config.humanAuthenticationMode !== 'password' ||
        runtimeState.mail === undefined
      ) {
        throw new DomainError('not_found');
      }
      const input = invitationCreateSchema.parse({
        email: singleFormValue(form, 'email'),
        role: singleFormValue(form, 'role'),
      });
      const token = await createOrganizationInvitation(
        database,
        context,
        organizationId,
        {
          config: runtimeState.humanAuth,
          manageRateKey: invitationManageRateKey(
            runtimeState.humanAuth,
            organizationId,
            context.userId,
          ),
          normalizedEmail: input.email,
          role: input.role,
        },
        requestId,
      );
      try {
        await runtimeState.mail.send({
          actionUrl: `${runtimeState.config.origin}/invitations/accept#${token.rawToken}`,
          kind: 'organization_invitation',
          ...(context.activeOrganization === undefined
            ? {}
            : { organizationName: context.activeOrganization.name }),
          recipient: input.email,
        });
      } catch {
        await revokeUndeliveredInvitation(database, organizationId, token.id);
        throw new DomainError('conflict');
      }
    },
    successPath: '/app/members',
  });
}
