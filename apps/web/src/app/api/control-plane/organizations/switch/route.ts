import type { NextRequest, NextResponse } from 'next/server';

import { switchActiveOrganization } from '@bastion/db';
import { switchOrganizationInputSchema } from '@bastion/shared';

import { controlPlaneMutation } from '../../../../../server/control-plane';
import { singleFormValue } from '../../../../../server/http';

export const runtime = 'nodejs';

export function POST(request: NextRequest): Promise<NextResponse> {
  return controlPlaneMutation(request, {
    failurePath: '/app',
    operation: 'organization_switch',
    run: async ({ context, database, form, requestId }) => {
      const input = switchOrganizationInputSchema.parse({
        organizationId: singleFormValue(form, 'organizationId'),
      });
      await switchActiveOrganization(database, context, input.organizationId, requestId);
    },
    successPath: '/app',
  });
}
