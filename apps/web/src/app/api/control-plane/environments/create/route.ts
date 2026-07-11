import type { NextRequest, NextResponse } from 'next/server';

import { createOrganizationEnvironment } from '@bastion/db';
import { createEnvironmentInputSchema, DomainError } from '@bastion/shared';

import { controlPlaneMutation } from '../../../../../server/control-plane';
import { singleFormValue } from '../../../../../server/http';

export const runtime = 'nodejs';

export function POST(request: NextRequest): Promise<NextResponse> {
  return controlPlaneMutation(request, {
    failurePath: '/app/environments',
    operation: 'environment_create',
    run: async ({ context, database, form, requestId }) => {
      const organizationId = context.activeOrganization?.id;
      if (organizationId === undefined) throw new DomainError('not_found');
      const input = createEnvironmentInputSchema.parse({
        key: singleFormValue(form, 'key'),
        name: singleFormValue(form, 'name'),
        type: singleFormValue(form, 'type'),
      });
      await createOrganizationEnvironment(database, context, organizationId, input, requestId);
    },
    successPath: '/app/environments',
  });
}
