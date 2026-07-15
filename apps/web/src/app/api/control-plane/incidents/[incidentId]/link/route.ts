import type { NextRequest, NextResponse } from 'next/server';

import { linkIncidentAction } from '@bastion/db';
import { DomainError, linkIncidentActionInputSchema, opaqueIdSchema } from '@bastion/shared';

import { controlPlaneMutation } from '../../../../../../server/control-plane';
import { singleFormValue } from '../../../../../../server/http';

export const runtime = 'nodejs';

export async function POST(
  request: NextRequest,
  { params }: Readonly<{ params: Promise<{ incidentId: string }> }>,
): Promise<NextResponse> {
  const parsedId = opaqueIdSchema.safeParse((await params).incidentId);
  const path = parsedId.success ? (`/app/incidents/${parsedId.data}` as const) : '/app/incidents';
  return controlPlaneMutation(request, {
    failurePath: path,
    maxFormBytes: 4 * 1_024,
    operation: 'incident_action_link',
    run: async ({ context, database, form, requestId }) => {
      if (
        !parsedId.success ||
        [...form.keys()].some((key) => !['authorizationRequestId', 'expectedVersion'].includes(key))
      ) {
        throw new DomainError('invalid_input');
      }
      const organizationId = context.activeOrganization?.id;
      if (organizationId === undefined) throw new DomainError('not_found');
      const input = linkIncidentActionInputSchema.parse({
        authorizationRequestId: singleFormValue(form, 'authorizationRequestId'),
        expectedVersion: singleFormValue(form, 'expectedVersion'),
        incidentId: parsedId.data,
      });
      await linkIncidentAction(database, context, organizationId, input, requestId);
    },
    successPath: path,
  });
}
