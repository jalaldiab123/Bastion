import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import { getExecution } from '@bastion/db';
import { PageHeader, StatusBadge } from '@bastion/ui';

import { currentPageSession } from '../../../../server/page-session';
import { getWebRuntime } from '../../../../server/runtime';

export const dynamic = 'force-dynamic';

function displayValue(value: boolean | number | string | null): string {
  return value === null ? 'null' : String(value);
}

export default async function ExecutionDetailPage({
  params,
}: Readonly<{ params: Promise<{ executionId: string }> }>) {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization === undefined || session.role === undefined)
    redirect('/onboarding');
  if (!hasPermission(session.role, 'executions:view')) redirect('/app');
  const { executionId } = await params;
  let execution;
  try {
    execution = await getExecution(
      getWebRuntime().database,
      session,
      session.activeOrganization.id,
      executionId,
    );
  } catch {
    notFound();
  }

  return (
    <>
      <PageHeader
        actions={
          <Link className="button-link" href="/app/executions">
            Back to executions
          </Link>
        }
        eyebrow="Agent-reported lifecycle"
        title="Execution report"
        description={
          <p>
            Execution status is reported by the agent. Bastion did not execute or independently
            verify the action.
          </p>
        }
      />
      <section className="panel">
        <div className="panel-header">
          <h2>Execution summary</h2>
          <StatusBadge status={execution.status} />
        </div>
        <dl className="detail-grid">
          <dt>Execution ID</dt>
          <dd>{execution.executionId}</dd>
          <dt>Agent</dt>
          <dd>
            <Link href={`/app/agents/${execution.agentId}`}>{execution.agentDisplayName}</Link>
          </dd>
          <dt>Environment</dt>
          <dd>{execution.environmentName}</dd>
          <dt>Tool and action</dt>
          <dd>
            {execution.tool} / {execution.action}
          </dd>
          <dt>Resource type</dt>
          <dd>{execution.resourceType ?? 'Not supplied'}</dd>
          <dt>External reference</dt>
          <dd>
            {execution.sensitiveTelemetryRedacted
              ? 'Redacted for this role'
              : (execution.externalReference ?? 'Not supplied')}
          </dd>
          <dt>Authorization decision</dt>
          <dd>
            <Link href={`/app/authorization-decisions/${execution.authorizationDecisionId}`}>
              {execution.authorizationDecisionId}
            </Link>
          </dd>
          <dt>Approval</dt>
          <dd>
            {execution.approvalRequestId === null ? (
              'Not required'
            ) : (
              <Link href={`/app/approvals/${execution.approvalRequestId}`}>
                {execution.approvalRequestId}
              </Link>
            )}
          </dd>
          <dt>Started</dt>
          <dd>
            <time dateTime={execution.startedAt.toISOString()}>
              {execution.startedAt.toLocaleString()}
            </time>
          </dd>
          <dt>Reported terminal result</dt>
          <dd>
            {execution.reportedAt === null ? (
              'Not reported'
            ) : (
              <time dateTime={execution.reportedAt.toISOString()}>
                {execution.reportedAt.toLocaleString()}
              </time>
            )}
          </dd>
          <dt>Result code</dt>
          <dd>{execution.resultCode ?? 'Not supplied'}</dd>
        </dl>
      </section>
      <section className="panel">
        <h2>Reported result metadata</h2>
        <p>Bounded agent-supplied display data. Bastion has not independently verified it.</p>
        {execution.sensitiveTelemetryRedacted ? (
          <p>Optional telemetry is redacted for this role.</p>
        ) : execution.resultMetadata.length === 0 ? (
          <p>No result metadata was supplied.</p>
        ) : (
          <dl className="detail-grid">
            {execution.resultMetadata.map((item) => (
              <div key={item.key}>
                <dt>{item.key}</dt>
                <dd>{displayValue(item.value)}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>
      <section className="panel">
        <h2>Matched policy rules</h2>
        {execution.matchedRules.length === 0 ? <p>No matched rule evidence exists.</p> : null}
        <ul>
          {execution.matchedRules.map((rule) => (
            <li key={`${rule.policyVersionId}:${rule.ruleKey}`}>
              {rule.policyKey} v{rule.policyVersion} / {rule.ruleKey}: {rule.effect} (
              {rule.reasonCode})
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
