import type { NextRequest, NextResponse } from 'next/server';

import { updatePolicyDraft } from '@bastion/db';
import { DomainError, updatePolicyDraftInputSchema } from '@bastion/shared';

import { controlPlaneMutation } from '../../../../../server/control-plane';
import { singleFormValue } from '../../../../../server/http';

export const runtime = 'nodejs';

export function POST(request: NextRequest): Promise<NextResponse> {
  return controlPlaneMutation(request, {
    failurePath: '/app/policies',
    maxFormBytes: 128 * 1_024,
    operation: 'policy_draft_update',
    run: async ({ context, database, form, requestId }) => {
      const organizationId = context.activeOrganization?.id;
      if (organizationId === undefined) throw new DomainError('not_found');
      const input = updatePolicyDraftInputSchema.parse({
        document: singleFormValue(form, 'document'),
        expectedRevision: singleFormValue(form, 'expectedRevision'),
        policyId: singleFormValue(form, 'policyId'),
        versionId: singleFormValue(form, 'versionId'),
      });
      await updatePolicyDraft(database, context, organizationId, input, requestId);
    },
    successPath: '/app/policies',
  });
}
