import type { NextRequest, NextResponse } from 'next/server';

import { resolveApprovalRequest } from '@bastion/db';
import { DomainError } from '@bastion/shared';

import { controlPlaneMutation } from '../../../../../../server/control-plane';
import { getWebRuntime } from '../../../../../../server/runtime';

export const runtime = 'nodejs';

export function POST(
  request: NextRequest,
  { params }: Readonly<{ params: Promise<{ approvalRequestId: string }> }>,
): Promise<NextResponse> {
  return controlPlaneMutation(request, {
    failurePath: '/app/approvals',
    maxFormBytes: 4 * 1_024,
    operation: 'approval_approve',
    run: async ({ context, database, form }) => {
      const organizationId = context.activeOrganization?.id;
      if (organizationId === undefined) throw new DomainError('not_found');
      if ([...form.keys()].some((key) => key !== 'reviewerNote')) {
        throw new DomainError('invalid_input');
      }
      const notes = form.getAll('reviewerNote');
      if (notes.length > 1) throw new DomainError('invalid_input');
      const note = notes[0];
      if (note !== undefined && typeof note !== 'string') throw new DomainError('invalid_input');
      const { approvalRequestId } = await params;
      const { approvalValidityTtlSeconds } = getWebRuntime().config;
      await resolveApprovalRequest(
        database,
        context,
        organizationId,
        approvalRequestId,
        'approved',
        note ?? null,
        approvalValidityTtlSeconds,
      );
    },
    successPath: '/app/approvals',
  });
}
