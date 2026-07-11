import type { NextRequest, NextResponse } from 'next/server';

import { updateOrganizationName } from '@bastion/db';
import { DomainError, updateOrganizationInputSchema } from '@bastion/shared';

import { controlPlaneMutation } from '../../../../../server/control-plane';
import { singleFormValue } from '../../../../../server/http';

export const runtime = 'nodejs';

export function POST(request: NextRequest): Promise<NextResponse> {
  return controlPlaneMutation(request, {
    failurePath: '/app',
    operation: 'organization_update',
    run: async ({ context, database, form, requestId }) => {
      const organizationId = context.activeOrganization?.id;
      if (organizationId === undefined) throw new DomainError('not_found');
      const input = updateOrganizationInputSchema.parse({
        name: singleFormValue(form, 'name'),
      });
      await updateOrganizationName(database, context, organizationId, input.name, requestId);
    },
    successPath: '/app',
  });
}
