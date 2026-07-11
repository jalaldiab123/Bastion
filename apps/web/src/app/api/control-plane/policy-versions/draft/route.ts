import type { NextRequest, NextResponse } from 'next/server';

import { createPolicyDraft } from '@bastion/db';
import { DomainError, policyIdInputSchema } from '@bastion/shared';

import { controlPlaneMutation } from '../../../../../server/control-plane';
import { singleFormValue } from '../../../../../server/http';

export const runtime = 'nodejs';

export function POST(request: NextRequest): Promise<NextResponse> {
  return controlPlaneMutation(request, {
    failurePath: '/app/policies',
    operation: 'policy_draft_create',
    run: async ({ context, database, form, requestId }) => {
      const organizationId = context.activeOrganization?.id;
      if (organizationId === undefined) throw new DomainError('not_found');
      const input = policyIdInputSchema.parse({ policyId: singleFormValue(form, 'policyId') });
      await createPolicyDraft(database, context, organizationId, input.policyId, requestId);
    },
    successPath: '/app/policies',
  });
}
