import type { NextRequest, NextResponse } from 'next/server';

import { publishPolicyVersion } from '@bastion/db';
import { DomainError, publishPolicyVersionInputSchema } from '@bastion/shared';

import { controlPlaneMutation } from '../../../../../server/control-plane';
import { singleFormValue } from '../../../../../server/http';

export const runtime = 'nodejs';

export function POST(request: NextRequest): Promise<NextResponse> {
  return controlPlaneMutation(request, {
    failurePath: '/app/policies',
    operation: 'policy_version_publish',
    run: async ({ context, database, form, requestId }) => {
      const organizationId = context.activeOrganization?.id;
      if (organizationId === undefined) throw new DomainError('not_found');
      const input = publishPolicyVersionInputSchema.parse({
        expectedRevision: singleFormValue(form, 'expectedRevision'),
        policyId: singleFormValue(form, 'policyId'),
        versionId: singleFormValue(form, 'versionId'),
      });
      await publishPolicyVersion(
        database,
        context,
        organizationId,
        input.policyId,
        input.versionId,
        input.expectedRevision,
        requestId,
      );
    },
    successPath: '/app/policies',
  });
}
