import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import { getGovernedHistory, listIncidents } from '@bastion/db';
import { PageHeader, StatusBadge } from '@bastion/ui';

import { currentPageSession } from '../../../../server/page-session';
import { getWebRuntime } from '../../../../server/runtime';

export const dynamic = 'force-dynamic';

function value(value: boolean | number | string | null): string {
  return value === null ? 'null' : String(value);
}

export default async function HistoryDetailPage({
  params,
}: Readonly<{ params: Promise<{ authorizationRequestId: string }> }>) {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization === undefined || session.role === undefined)
    redirect('/onboarding');
  if (!hasPermission(session.role, 'history:view')) redirect('/app');
  const runtime = getWebRuntime();
  const organizationId = session.activeOrganization.id;
  const { authorizationRequestId } = await params;
  let history;
  try {
    history = await getGovernedHistory(
      runtime.database,
      session,
      organizationId,
      authorizationRequestId,
      runtime.config.executionStartTtlSeconds,
    );
  } catch {
    notFound();
  }
  const incidentOptions = hasPermission(session.role, 'incidents:manage')
    ? (await listIncidents(runtime.database, session, organizationId, 1)).items
    : [];
  return (
    <>
      <PageHeader
        actions={
          <Link className="button-link" href="/app/history">
            Back to history
          </Link>
        }
        eyebrow="Governed lifecycle"
        title={`${history.tool} / ${history.action}`}
        description={
          <p>
            This history contains records routed or reported through Bastion. Execution events are
            agent-reported and are not independent proof of an external action.
          </p>
        }
      />
      <section className="panel">
        <div className="panel-header">
          <h2>Current state</h2>
          <StatusBadge status={history.lifecycleState}>
            {history.lifecycleState.replaceAll('_', ' ')}
          </StatusBadge>
        </div>
        <dl className="detail-grid">
          <dt>Authorization request</dt>
          <dd>{history.authorizationRequestId}</dd>
          <dt>Decision</dt>
          <dd>
            <Link href={`/app/authorization-decisions/${history.authorizationDecisionId}`}>
              {history.authorizationDecisionId}
            </Link>
          </dd>
          <dt>Agent</dt>
          <dd>{history.agentDisplayName}</dd>
          <dt>Environment</dt>
          <dd>{history.environmentName}</dd>
          <dt>Decision effect</dt>
          <dd>{history.authorizationEffect.replaceAll('_', ' ')}</dd>
          <dt>Reason</dt>
          <dd>{history.policyReason}</dd>
          <dt>Requested</dt>
          <dd>
            <time dateTime={history.receivedAt.toISOString()}>
              {history.receivedAt.toLocaleString()}
            </time>
          </dd>
        </dl>
      </section>
      <section className="panel">
        <h2>Lifecycle timeline</h2>
        <ol className="timeline">
          <li>
            <strong>Authorization requested</strong>
            <time>{history.receivedAt.toLocaleString()}</time>
          </li>
          <li>
            <strong>Decision committed: {history.authorizationEffect.replaceAll('_', ' ')}</strong>
            <span>{history.policyReason}</span>
          </li>
          {history.approvalRequestId === null ? null : (
            <li>
              <strong>Approval: {history.approvalState}</strong>
              {history.resolvedAt === null ? null : (
                <time>{history.resolvedAt.toLocaleString()}</time>
              )}
            </li>
          )}
          {history.executionId === null ? null : (
            <li>
              <strong>Execution start reported</strong>
              {history.startedAt === null ? null : (
                <time>{history.startedAt.toLocaleString()}</time>
              )}
            </li>
          )}
          {history.reportedAt === null ? null : (
            <li>
              <strong>Terminal result reported: {history.executionState}</strong>
              <time>{history.reportedAt.toLocaleString()}</time>
            </li>
          )}
        </ol>
      </section>
      <section className="panel">
        <h2>Matched policy rules</h2>
        {history.matchedRules.length === 0 ? (
          <p>No matched rules.</p>
        ) : (
          <ul>
            {history.matchedRules.map((rule) => (
              <li key={`${rule.policyVersionId}:${rule.ruleKey}`}>
                {rule.policyKey} v{rule.policyVersion} / {rule.ruleKey}: {rule.effect} (
                {rule.reasonCode})
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="panel">
        <h2>Optional telemetry</h2>
        {history.sensitiveTelemetryRedacted ? (
          <p>
            <StatusBadge status="disabled">Redacted</StatusBadge> Your role cannot view optional
            sensitive telemetry.
          </p>
        ) : (
          <>
            <dl className="detail-grid">
              <dt>External reference</dt>
              <dd>{history.externalReference ?? 'Not supplied'}</dd>
              <dt>Result code</dt>
              <dd>{history.resultCode ?? 'Not supplied'}</dd>
            </dl>
            <h3>Approval context</h3>
            {history.approvalContext.length === 0 ? (
              <p>Not supplied.</p>
            ) : (
              <dl>
                {history.approvalContext.map((item) => (
                  <div key={item.key}>
                    <dt>{item.key}</dt>
                    <dd>{value(item.value)}</dd>
                  </div>
                ))}
              </dl>
            )}
            <h3>Result metadata</h3>
            {history.resultMetadata.length === 0 ? (
              <p>Not supplied.</p>
            ) : (
              <dl>
                {history.resultMetadata.map((item) => (
                  <div key={item.key}>
                    <dt>{item.key}</dt>
                    <dd>{value(item.value)}</dd>
                  </div>
                ))}
              </dl>
            )}
          </>
        )}
      </section>
      <section className="panel">
        <h2>Linked incidents</h2>
        {history.incidents.length === 0 ? (
          <p>No incidents are linked.</p>
        ) : (
          <ul>
            {history.incidents.map((incident) => (
              <li key={incident.id}>
                <Link href={`/app/incidents/${incident.id}`}>{incident.title}</Link> —{' '}
                {incident.severity}, {incident.status}
              </li>
            ))}
          </ul>
        )}
        {incidentOptions.length > 0 ? (
          <div>
            <h3>Link to an existing incident</h3>
            {incidentOptions.map((incident) => (
              <form
                action={`/api/control-plane/incidents/${incident.id}/link`}
                method="post"
                key={incident.id}
              >
                <input
                  type="hidden"
                  name="authorizationRequestId"
                  value={history.authorizationRequestId}
                />
                <input type="hidden" name="expectedVersion" value={incident.version} />
                <button className="secondary" type="submit">
                  Link to {incident.title}
                </button>
              </form>
            ))}
          </div>
        ) : null}
      </section>
    </>
  );
}
