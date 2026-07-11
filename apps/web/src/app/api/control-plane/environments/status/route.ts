import type { NextRequest, NextResponse } from 'next/server';

import { updateOrganizationEnvironmentStatus } from '@bastion/db';
import { DomainError, updateEnvironmentStatusInputSchema } from '@bastion/shared';

import { controlPlaneMutation } from '../../../../../server/control-plane';
import { singleFormValue } from '../../../../../server/http';

export const runtime = 'nodejs';

export function POST(request: NextRequest): Promise<NextResponse> {
  return controlPlaneMutation(request, {
    failurePath: '/app/environments',
    operation: 'environment_status_update',
    run: async ({ context, database, form, requestId }) => {
      const organizationId = context.activeOrganization?.id;
      if (organizationId === undefined) throw new DomainError('not_found');
      const input = updateEnvironmentStatusInputSchema.parse({
        environmentId: singleFormValue(form, 'environmentId'),
        status: singleFormValue(form, 'status'),
      });
      await updateOrganizationEnvironmentStatus(
        database,
        context,
        organizationId,
        input,
        requestId,
      );
    },
    successPath: '/app/environments',
  });
}
