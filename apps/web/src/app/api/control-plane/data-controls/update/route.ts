import type { NextRequest, NextResponse } from 'next/server';

import { updateTelemetryDataControls } from '@bastion/db';
import { DomainError, updateTelemetryDataControlsInputSchema } from '@bastion/shared';

import { controlPlaneMutation } from '../../../../../server/control-plane';
import { singleFormValue } from '../../../../../server/http';

export const runtime = 'nodejs';

const FIELDS = [
  'approvalContextAllowedKeys',
  'approvalContextBlockedKeys',
  'approvalContextMode',
  'environmentId',
  'expectedVersion',
  'externalReferenceMode',
  'resultMetadataAllowedKeys',
  'resultMetadataBlockedKeys',
  'resultMetadataMode',
] as const;

function keyList(value: FormDataEntryValue | null): readonly string[] {
  if (typeof value !== 'string') throw new DomainError('invalid_input');
  return value
    .split(/[\n,]/u)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export function POST(request: NextRequest): Promise<NextResponse> {
  return controlPlaneMutation(request, {
    failurePath: '/app/data-controls',
    maxFormBytes: 16 * 1_024,
    operation: 'data_controls_update',
    run: async ({ context, database, form, requestId }) => {
      if ([...form.keys()].some((key) => !(FIELDS as readonly string[]).includes(key))) {
        throw new DomainError('invalid_input');
      }
      const organizationId = context.activeOrganization?.id;
      if (organizationId === undefined) throw new DomainError('not_found');
      const input = updateTelemetryDataControlsInputSchema.parse({
        approvalContextAllowedKeys: keyList(singleFormValue(form, 'approvalContextAllowedKeys')),
        approvalContextBlockedKeys: keyList(singleFormValue(form, 'approvalContextBlockedKeys')),
        approvalContextMode: singleFormValue(form, 'approvalContextMode'),
        environmentId: singleFormValue(form, 'environmentId'),
        expectedVersion: singleFormValue(form, 'expectedVersion'),
        externalReferenceMode: singleFormValue(form, 'externalReferenceMode'),
        resultMetadataAllowedKeys: keyList(singleFormValue(form, 'resultMetadataAllowedKeys')),
        resultMetadataBlockedKeys: keyList(singleFormValue(form, 'resultMetadataBlockedKeys')),
        resultMetadataMode: singleFormValue(form, 'resultMetadataMode'),
      });
      await updateTelemetryDataControls(database, context, organizationId, input, requestId);
    },
    successPath: '/app/data-controls',
  });
}
