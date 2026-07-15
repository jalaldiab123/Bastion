import type { NextRequest, NextResponse } from 'next/server';

import { createIncident } from '@bastion/db';
import { createIncidentInputSchema, DomainError } from '@bastion/shared';

import { controlPlaneMutation } from '../../../../../server/control-plane';
import { singleFormValue } from '../../../../../server/http';

export const runtime = 'nodejs';

export function POST(request: NextRequest): Promise<NextResponse> {
  return controlPlaneMutation(request, {
    failurePath: '/app/incidents',
    maxFormBytes: 8 * 1_024,
    operation: 'incident_create',
    run: async ({ context, database, form, requestId }) => {
      if (
        [...form.keys()].some(
          (key) => !['environmentId', 'severity', 'summary', 'title'].includes(key),
        )
      ) {
        throw new DomainError('invalid_input');
      }
      const organizationId = context.activeOrganization?.id;
      if (organizationId === undefined) throw new DomainError('not_found');
      const input = createIncidentInputSchema.parse({
        environmentId: singleFormValue(form, 'environmentId'),
        severity: singleFormValue(form, 'severity'),
        summary: singleFormValue(form, 'summary'),
        title: singleFormValue(form, 'title'),
      });
      await createIncident(database, context, organizationId, input, requestId);
    },
    successPath: '/app/incidents',
  });
}
