import { redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import { listTelemetryDataControls } from '@bastion/db';
import { PageHeader, StatusBadge } from '@bastion/ui';

import { currentPageSession } from '../../../server/page-session';
import { getWebRuntime } from '../../../server/runtime';

export const dynamic = 'force-dynamic';

function lines(values: readonly string[]): string {
  return values.join('\n');
}

export default async function DataControlsPage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ error?: string }> }>) {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization === undefined || session.role === undefined)
    redirect('/onboarding');
  if (!hasPermission(session.role, 'data_controls:view')) redirect('/app');
  const controls = await listTelemetryDataControls(
    getWebRuntime().database,
    session,
    session.activeOrganization.id,
  );
  const canManage = hasPermission(session.role, 'data_controls:manage');
  const { error } = await searchParams;
  return (
    <>
      <PageHeader
        eyebrow="Control"
        title="Optional telemetry data controls"
        description={
          <p>
            Environment-scoped capture rules for new optional metadata. Changes do not rewrite,
            delete, or retroactively redact existing records.
          </p>
        }
      />
      <p className="notice">
        Raw authorization attributes are never persisted by these controls. Built-in secret-related
        keys remain blocked in every mode.
      </p>
      {error === undefined ? null : <p role="alert">The data-control update was rejected.</p>}
      <div className="card-grid">
        {controls.map((control) => (
          <section className="panel" key={control.environmentId}>
            <div className="panel-header">
              <h2>{control.environmentName}</h2>
              <StatusBadge status={control.version === 0 ? 'draft' : 'active'}>
                {control.version === 0 ? 'Default settings' : `Version ${control.version}`}
              </StatusBadge>
            </div>
            {canManage ? (
              <form action="/api/control-plane/data-controls/update" method="post">
                <input type="hidden" name="environmentId" value={control.environmentId} />
                <input type="hidden" name="expectedVersion" value={control.version} />
                <label>
                  External references
                  <select name="externalReferenceMode" defaultValue={control.externalReferenceMode}>
                    <option value="allow_safe">Allow safe</option>
                    <option value="reject">Reject</option>
                  </select>
                </label>
                <label>
                  Result metadata
                  <select name="resultMetadataMode" defaultValue={control.resultMetadataMode}>
                    <option value="allow_safe">Allow safe</option>
                    <option value="allowlist">Allowlist</option>
                    <option value="reject">Reject</option>
                  </select>
                </label>
                <label>
                  Allowed result keys
                  <textarea
                    name="resultMetadataAllowedKeys"
                    defaultValue={lines(control.resultMetadataAllowedKeys)}
                    rows={3}
                  />
                </label>
                <label>
                  Blocked result keys
                  <textarea
                    name="resultMetadataBlockedKeys"
                    defaultValue={lines(control.resultMetadataBlockedKeys)}
                    rows={3}
                  />
                </label>
                <label>
                  Approval context
                  <select name="approvalContextMode" defaultValue={control.approvalContextMode}>
                    <option value="allow_safe">Allow safe</option>
                    <option value="allowlist">Allowlist</option>
                    <option value="reject">Reject</option>
                  </select>
                </label>
                <label>
                  Allowed approval keys
                  <textarea
                    name="approvalContextAllowedKeys"
                    defaultValue={lines(control.approvalContextAllowedKeys)}
                    rows={3}
                  />
                </label>
                <label>
                  Blocked approval keys
                  <textarea
                    name="approvalContextBlockedKeys"
                    defaultValue={lines(control.approvalContextBlockedKeys)}
                    rows={3}
                  />
                </label>
                <button type="submit">Save controls</button>
              </form>
            ) : (
              <dl className="detail-grid">
                <dt>External reference</dt>
                <dd>{control.externalReferenceMode}</dd>
                <dt>Result metadata</dt>
                <dd>{control.resultMetadataMode}</dd>
                <dt>Approval context</dt>
                <dd>{control.approvalContextMode}</dd>
              </dl>
            )}
          </section>
        ))}
      </div>
    </>
  );
}
