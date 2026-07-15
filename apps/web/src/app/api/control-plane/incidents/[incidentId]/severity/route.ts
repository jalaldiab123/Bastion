import type { NextRequest, NextResponse } from 'next/server';

import { changeIncidentSeverity } from '@bastion/db';
import { DomainError, opaqueIdSchema, updateIncidentSeverityInputSchema } from '@bastion/shared';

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
    operation: 'incident_severity_change',
    run: async ({ context, database, form, requestId }) => {
      if (
        !parsedId.success ||
        [...form.keys()].some((key) => !['expectedVersion', 'severity'].includes(key))
      ) {
        throw new DomainError('invalid_input');
      }
      const organizationId = context.activeOrganization?.id;
      if (organizationId === undefined) throw new DomainError('not_found');
      const input = updateIncidentSeverityInputSchema.parse({
        expectedVersion: singleFormValue(form, 'expectedVersion'),
        incidentId: parsedId.data,
        severity: singleFormValue(form, 'severity'),
      });
      await changeIncidentSeverity(database, context, organizationId, input, requestId);
    },
    successPath: path,
  });
}
