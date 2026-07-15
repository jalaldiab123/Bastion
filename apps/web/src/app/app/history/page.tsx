import Link from 'next/link';
import { redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import {
  listAgents,
  listGovernedHistory,
  listOrganizationEnvironments,
  listPolicies,
} from '@bastion/db';
import { EmptyState, PageHeader, StatusBadge } from '@bastion/ui';

import { currentPageSession } from '../../../server/page-session';
import { parseHistoryFilters } from '../../../server/phase8-query';
import { getWebRuntime } from '../../../server/runtime';

export const dynamic = 'force-dynamic';

type Query = Record<string, string | readonly string[] | undefined>;

function nextHref(query: Query, cursor: string): string {
  const parameters = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (typeof value === 'string' && key !== 'cursor') parameters.set(key, value);
  }
  parameters.set('cursor', cursor);
  return `/app/history?${parameters.toString()}`;
}

export default async function HistoryPage({
  searchParams,
}: Readonly<{ searchParams: Promise<Query> }>) {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization === undefined || session.role === undefined)
    redirect('/onboarding');
  if (!hasPermission(session.role, 'history:view')) redirect('/app');
  const runtime = getWebRuntime();
  const organizationId = session.activeOrganization.id;
  const query = await searchParams;
  const filters = parseHistoryFilters(query);
  const [history, agents, environments, policies] = await Promise.all([
    listGovernedHistory(
      runtime.database,
      session,
      organizationId,
      filters,
      runtime.config.executionStartTtlSeconds,
    ),
    listAgents(runtime.database, session, organizationId),
    listOrganizationEnvironments(runtime.database, session, organizationId),
    listPolicies(runtime.database, session, organizationId),
  ]);

  return (
    <>
      <PageHeader
        eyebrow="Operations"
        title="Governed action history"
        description={
          <p>
            Routed authorization and agent-reported execution records, joined into one tenant-scoped
            lifecycle.
          </p>
        }
      />
      <p className="notice">
        Execution reports are agent assertions. Bastion did not execute or independently verify the
        external action.
      </p>
      <form className="filter-bar panel" method="get">
        <label>
          Environment
          <select name="environmentId" defaultValue={filters.environmentId ?? ''}>
            <option value="">All</option>
            {environments.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Agent
          <select name="agentId" defaultValue={filters.agentId ?? ''}>
            <option value="">All</option>
            {agents.map((item) => (
              <option key={item.id} value={item.id}>
                {item.displayName}
              </option>
            ))}
          </select>
        </label>
        <label>
          Effect
          <select name="effect" defaultValue={filters.authorizationEffect ?? ''}>
            <option value="">All</option>
            <option value="allow">Allow</option>
            <option value="approval_required">Approval required</option>
            <option value="deny">Deny</option>
          </select>
        </label>
        <label>
          Lifecycle
          <select name="lifecycleState" defaultValue={filters.lifecycleState ?? ''}>
            <option value="">All</option>
            <option value="denied">Denied</option>
            <option value="awaiting_approval">Awaiting approval</option>
            <option value="approved_not_started">Approved, not started</option>
            <option value="started">Started</option>
            <option value="succeeded">Succeeded</option>
            <option value="failed">Failed</option>
          </select>
        </label>
        <label>
          Policy
          <select name="policyId" defaultValue={filters.policyId ?? ''}>
            <option value="">All</option>
            {policies.map((item) => (
              <option key={item.id} value={item.id}>
                {item.displayName}
              </option>
            ))}
          </select>
        </label>
        <label>
          Tool
          <input defaultValue={filters.tool ?? ''} maxLength={64} name="tool" />
        </label>
        <label>
          Action
          <input defaultValue={filters.action ?? ''} maxLength={64} name="action" />
        </label>
        <label>
          Approval state
          <select name="approvalState" defaultValue={filters.approvalState ?? ''}>
            <option value="">All</option>
            <option value="pending">Pending</option>
            <option value="approved">Approved</option>
            <option value="rejected">Rejected</option>
            <option value="expired">Expired</option>
            <option value="none">No approval</option>
            <option value="unavailable">Unavailable</option>
          </select>
        </label>
        <label>
          Execution
          <select name="executionOutcome" defaultValue={filters.executionOutcome ?? ''}>
            <option value="">All</option>
            <option value="none">Not started</option>
            <option value="started">Started</option>
            <option value="succeeded">Succeeded</option>
            <option value="failed">Failed</option>
          </select>
        </label>
        <label>
          Incident link
          <select
            name="incidentLinked"
            defaultValue={
              filters.incidentLinked === undefined ? '' : String(filters.incidentLinked)
            }
          >
            <option value="">All</option>
            <option value="true">Linked</option>
            <option value="false">Not linked</option>
          </select>
        </label>
        <button type="submit">Apply filters</button>
      </form>
      {history.items.length === 0 ? (
        <EmptyState title="No governed actions">
          No routed actions matched this bounded time window.
        </EmptyState>
      ) : (
        <div className="table-shell">
          <table className="data-table">
            <thead>
              <tr>
                <th>Lifecycle</th>
                <th>Agent</th>
                <th>Action</th>
                <th>Decision</th>
                <th>Latest event</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {history.items.map((item) => (
                <tr key={item.authorizationRequestId}>
                  <td>
                    <StatusBadge status={item.lifecycleState}>
                      {item.lifecycleState.replaceAll('_', ' ')}
                    </StatusBadge>
                    {item.incidentLinked ? (
                      <span className="table-secondary">Linked incident</span>
                    ) : null}
                  </td>
                  <td>
                    <span className="table-primary">{item.agentDisplayName}</span>
                    <span className="table-secondary">{item.environmentName}</span>
                  </td>
                  <td>
                    <span className="table-primary">
                      {item.tool} / {item.action}
                    </span>
                    <span className="table-secondary">
                      {item.resourceType ?? 'No resource type'}
                    </span>
                  </td>
                  <td>
                    <StatusBadge status={item.authorizationEffect} />
                    <span className="table-secondary">{item.policyReason}</span>
                  </td>
                  <td className="timestamp">
                    <time dateTime={item.latestLifecycleAt.toISOString()}>
                      {item.latestLifecycleAt.toLocaleString()}
                    </time>
                  </td>
                  <td>
                    <Link
                      className="table-link"
                      href={`/app/history/${item.authorizationRequestId}`}
                    >
                      View timeline
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {history.nextCursor === null ? null : (
        <nav aria-label="History pages" className="pagination">
          <Link href={nextHref(query, history.nextCursor)}>Older actions</Link>
        </nav>
      )}
      <p className="table-secondary">
        Lifecycle state calculated as of {history.asOf.toLocaleString()}.
      </p>
    </>
  );
}
