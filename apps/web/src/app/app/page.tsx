import Link from 'next/link';
import { redirect } from 'next/navigation';

import { hasPermission } from '@bastion/auth';
import {
  listAgents,
  listApprovalRequests,
  listAuthorizationDecisions,
  listOrganizationEnvironments,
  listPolicies,
} from '@bastion/db';
import { EmptyState, MetricCard, PageHeader, StatusBadge } from '@bastion/ui';

import { currentPageSession } from '../../server/page-session';
import { getWebRuntime } from '../../server/runtime';

export const dynamic = 'force-dynamic';

export default async function OrganizationPage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ error?: string }> }>) {
  const session = await currentPageSession();
  if (session === null) redirect('/login');
  if (session.activeOrganization === undefined || session.role === undefined)
    redirect('/onboarding');
  const { error } = await searchParams;
  const runtime = getWebRuntime();
  const organizationId = session.activeOrganization.id;
  const [agents, environments, policies, decisions, pendingApprovals] = await Promise.all([
    listAgents(runtime.database, session, organizationId),
    listOrganizationEnvironments(runtime.database, session, organizationId),
    listPolicies(runtime.database, session, organizationId),
    listAuthorizationDecisions(runtime.database, session, organizationId, 1),
    listApprovalRequests(runtime.database, session, organizationId, 1, 'pending'),
  ]);
  const recentDecisions = decisions.items.slice(0, 5);
  const decisionCounts = {
    allow: decisions.items.filter((decision) => decision.effect === 'allow').length,
    approval_required: decisions.items.filter((decision) => decision.effect === 'approval_required')
      .length,
    deny: decisions.items.filter((decision) => decision.effect === 'deny').length,
  } as const;
  const decisionSampleSize = decisions.items.length;

  return (
    <>
      <PageHeader
        eyebrow="Organization overview"
        title={session.activeOrganization.name}
        description={
          <p>
            Current control-plane state for <strong>{session.activeOrganization.slug}</strong>.
            Every value below is loaded from this active organization.
          </p>
        }
      />
      {error !== undefined ? <p role="alert">The organization operation was rejected.</p> : null}
      <div className="metric-grid">
        <MetricCard
          detail={`${agents.length - agents.filter((agent) => agent.status === 'active').length} disabled`}
          label="Active agents"
          value={agents.filter((agent) => agent.status === 'active').length}
        />
        <MetricCard
          detail="Current organization"
          label="Active environments"
          value={environments.filter((environment) => environment.status === 'active').length}
        />
        <MetricCard
          detail="Published configuration"
          label="Active policies"
          value={policies.filter((policy) => policy.status === 'active').length}
        />
        <MetricCard
          detail={
            pendingApprovals.hasNextPage
              ? 'At least this many require review'
              : 'Current pending queue'
          }
          label="Pending approvals"
          value={pendingApprovals.items.length}
        />
        <MetricCard
          detail="Recent decision page"
          label="Recently denied"
          value={decisionCounts.deny}
        />
        <MetricCard
          detail="Bounded recent sample"
          label="Recent decisions"
          value={decisionSampleSize}
        />
      </div>
      <div className="dashboard-grid">
        <section className="panel">
          <div className="panel-header">
            <h2>Recent authorization decisions</h2>
            <Link href="/app/authorization-decisions">View all decisions</Link>
          </div>
          {recentDecisions.length === 0 ? (
            <EmptyState title="No authorization decisions">
              Decisions will appear after an authenticated agent proposes an action.
            </EmptyState>
          ) : (
            <div className="table-shell">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Decision</th>
                    <th>Agent</th>
                    <th>Action</th>
                    <th>Time</th>
                  </tr>
                </thead>
                <tbody>
                  {recentDecisions.map((decision) => (
                    <tr key={decision.decisionId}>
                      <td>
                        <StatusBadge status={decision.effect} />
                      </td>
                      <td>
                        <span className="table-primary">{decision.agentDisplayName}</span>
                        <span className="table-secondary">{decision.environmentName}</span>
                      </td>
                      <td>
                        <span className="table-primary">
                          {decision.tool} / {decision.action}
                        </span>
                        <span className="table-secondary">{decision.reasonCode}</span>
                      </td>
                      <td className="timestamp">
                        <time dateTime={decision.decidedAt.toISOString()}>
                          {decision.decidedAt.toLocaleString()}
                        </time>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <aside className="panel decision-mix-panel">
          <div className="panel-header">
            <h2>Recent decision mix</h2>
            <span>{decisionSampleSize} sampled</span>
          </div>
          {decisionSampleSize === 0 ? (
            <EmptyState title="No decision sample">Effect distribution appears here.</EmptyState>
          ) : (
            <div className="decision-mix" aria-label="Recent authorization decision effects">
              {(['allow', 'approval_required', 'deny'] as const).map((effect) => (
                <div className={`decision-mix__row decision-mix__row--${effect}`} key={effect}>
                  <div>
                    <StatusBadge status={effect} />
                    <strong>{decisionCounts[effect]}</strong>
                  </div>
                  <span>
                    <i
                      style={{ width: `${(decisionCounts[effect] / decisionSampleSize) * 100}%` }}
                    />
                  </span>
                </div>
              ))}
            </div>
          )}
        </aside>
      </div>
      <section className="panel organization-settings-panel">
        <div className="panel-header">
          <div>
            <p className="eyebrow">Control context</p>
            <h2>Organization settings</h2>
          </div>
          <StatusBadge status="active">{session.role.replaceAll('_', ' ')}</StatusBadge>
        </div>
        <dl className="detail-grid">
          <div>
            <dt>Organization</dt>
            <dd>{session.activeOrganization.name}</dd>
          </div>
          <div>
            <dt>Organization key</dt>
            <dd>{session.activeOrganization.slug}</dd>
          </div>
        </dl>
        {hasPermission(session.role, 'organization:update') ? (
          <form action="/api/control-plane/organizations/update" method="post">
            <label htmlFor="name">Display name</label>
            <input
              id="name"
              name="name"
              defaultValue={session.activeOrganization.name}
              minLength={2}
              maxLength={120}
              required
            />
            <button type="submit">Update organization</button>
          </form>
        ) : (
          <p className="notice">Your role has read-only access to organization settings.</p>
        )}
      </section>
    </>
  );
}
