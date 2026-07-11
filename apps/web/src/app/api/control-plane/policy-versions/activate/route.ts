import type { NextRequest, NextResponse } from 'next/server';

import { activatePolicyVersion } from '@bastion/db';
import { DomainError, policyVersionInputSchema } from '@bastion/shared';

import { controlPlaneMutation } from '../../../../../server/control-plane';
import { singleFormValue } from '../../../../../server/http';

export const runtime = 'nodejs';

export function POST(request: NextRequest): Promise<NextResponse> {
  return controlPlaneMutation(request, {
    failurePath: '/app/policies',
    operation: 'policy_version_activate',
    run: async ({ context, database, form, requestId }) => {
      const organizationId = context.activeOrganization?.id;
      if (organizationId === undefined) throw new DomainError('not_found');
      const input = policyVersionInputSchema.parse({
        policyId: singleFormValue(form, 'policyId'),
        versionId: singleFormValue(form, 'versionId'),
      });
      await activatePolicyVersion(
        database,
        context,
        organizationId,
        input.policyId,
        input.versionId,
        requestId,
      );
    },
    successPath: '/app/policies',
  });
}
