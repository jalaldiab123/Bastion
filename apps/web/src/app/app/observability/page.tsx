import Link from 'next/link';
import { redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import { getObservabilitySummary } from '@bastion/db';
import { MetricCard, PageHeader } from '@bastion/ui';

import { currentPageSession } from '../../../server/page-session';
import { parseHistoryFilters } from '../../../server/phase8-query';
import { getWebRuntime } from '../../../server/runtime';

export const dynamic = 'force-dynamic';

function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}
function duration(value: number | null): string {
  return value === null ? 'No data' : `${Math.round(value)} ms`;
}

export default async function ObservabilityPage({
  searchParams,
}: Readonly<{ searchParams: Promise<Record<string, string | readonly string[] | undefined>> }>) {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization === undefined || session.role === undefined)
    redirect('/onboarding');
  if (!hasPermission(session.role, 'observability:view')) redirect('/app');
  const parsed = parseHistoryFilters(await searchParams);
  const summary = await getObservabilitySummary(
    getWebRuntime().database,
    session,
    session.activeOrganization.id,
    {
      start: parsed.start,
      end: parsed.end,
      ...(parsed.agentId === undefined ? {} : { agentId: parsed.agentId }),
      ...(parsed.environmentId === undefined ? {} : { environmentId: parsed.environmentId }),
      ...(parsed.tool === undefined ? {} : { tool: parsed.tool }),
      ...(parsed.action === undefined ? {} : { action: parsed.action }),
    },
  );
  const maximumDailyVolume = Math.max(1, ...summary.daily.map((day) => day.total));
  return (
    <>
      <PageHeader
        eyebrow="Operations"
        title="Observability"
        description={
          <p>
            Bounded historical analysis derived only from committed Bastion records. This is not
            live monitoring.
          </p>
        }
      />
      <form className="filter-bar panel" method="get">
        <label>
          Tool
          <input defaultValue={parsed.tool ?? ''} maxLength={64} name="tool" />
        </label>
        <label>
          Action
          <input defaultValue={parsed.action ?? ''} maxLength={64} name="action" />
        </label>
        <button type="submit">Apply filters</button>
      </form>
      <div className="metric-grid">
        <MetricCard
          label="Authorization requests"
          value={summary.authorizationCount}
          detail="Selected cohort"
        />
        <MetricCard
          label="Allowed"
          value={summary.effects.allow.count}
          detail={percent(summary.effects.allow.rate)}
        />
        <MetricCard
          label="Denied"
          value={summary.effects.deny.count}
          detail={percent(summary.effects.deny.rate)}
        />
        <MetricCard
          label="Approval required"
          value={summary.effects.approvalRequired.count}
          detail={percent(summary.effects.approvalRequired.rate)}
        />
        <MetricCard
          label="Execution success"
          value={summary.execution.succeeded}
          detail={percent(summary.execution.successRate)}
        />
        <MetricCard
          label="Unfinished executions"
          value={summary.execution.startedWithoutResult}
          detail="Started without a terminal result"
        />
      </div>
      <div className="dashboard-grid">
        <section className="panel observability-volume-panel">
          <div className="panel-header">
            <div>
              <p className="eyebrow">Selected cohort</p>
              <h2>Daily decision volume</h2>
            </div>
            <span>{summary.daily.length} UTC days</span>
          </div>
          <div className="volume-chart" aria-label="Daily authorization request volume">
            {summary.daily.map((day) => (
              <div key={day.day}>
                <span
                  aria-label={`${day.day}: ${day.total} authorization requests`}
                  style={{ height: `${Math.max(4, (day.total / maximumDailyVolume) * 100)}%` }}
                />
                <small>{day.day.slice(5)}</small>
              </div>
            ))}
          </div>
          <table className="data-table">
            <thead>
              <tr>
                <th>UTC day</th>
                <th>Total</th>
                <th>Allow</th>
                <th>Approval</th>
                <th>Deny</th>
              </tr>
            </thead>
            <tbody>
              {summary.daily.map((day) => (
                <tr key={day.day}>
                  <td>{day.day}</td>
                  <td>{day.total}</td>
                  <td>{day.allow}</td>
                  <td>{day.approvalRequired}</td>
                  <td>{day.deny}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section className="panel">
          <h2>Lifecycle timing</h2>
          <dl className="detail-grid">
            <dt>Median approval wait</dt>
            <dd>{duration(summary.approval.medianWaitMilliseconds)}</dd>
            <dt>Median authorization to start</dt>
            <dd>{duration(summary.authorizationToStartMedianMilliseconds)}</dd>
            <dt>Median execution duration</dt>
            <dd>{duration(summary.execution.medianDurationMilliseconds)}</dd>
          </dl>
        </section>
      </div>
      <section className="panel">
        <h2>Recent reported failures</h2>
        {summary.recentFailures.length === 0 ? (
          <p>No terminal failures were reported in this cohort.</p>
        ) : (
          <ul className="timeline">
            {summary.recentFailures.map((failure) => (
              <li key={failure.authorizationRequestId}>
                <Link href={`/app/history/${failure.authorizationRequestId}`}>
                  {failure.agentDisplayName}: {failure.tool} / {failure.action}
                </Link>
                <time dateTime={failure.occurredAt.toISOString()}>
                  {failure.occurredAt.toLocaleString()}
                </time>
              </li>
            ))}
          </ul>
        )}
      </section>
      <div className="dashboard-grid">
        <section className="panel">
          <h2>Top agents</h2>
          <ol>
            {summary.topAgents.map((item) => (
              <li key={item.agentDisplayName}>
                {item.agentDisplayName} <strong>{item.count}</strong>
              </li>
            ))}
          </ol>
        </section>
        <section className="panel">
          <h2>Top tools and actions</h2>
          <ol>
            {summary.topActions.map((item) => (
              <li key={`${item.tool}:${item.action}`}>
                {item.tool} / {item.action} <strong>{item.count}</strong>
              </li>
            ))}
          </ol>
        </section>
        <section className="panel">
          <h2>Repeated denials</h2>
          <ol>
            {summary.repeatedDenials.map((item) => (
              <li key={`${item.tool}:${item.action}`}>
                {item.tool} / {item.action} <strong>{item.count}</strong>
              </li>
            ))}
          </ol>
        </section>
      </div>
      <p className="table-secondary">
        Aggregates calculated as of {summary.asOf.toLocaleString()}.
      </p>
    </>
  );
}
