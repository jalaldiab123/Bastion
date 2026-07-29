import { Icon, StatusBadge } from '@bastion/ui';

import { MarketingPage, MarketingPageHeader, SectionHeading } from '../../components/site-shell';

const FEATURES = [
  [
    'agents',
    'Agent identity',
    'Register environment-bound machine identities, issue one-time credentials, revoke access, and disable compromised agents.',
    'Available',
  ],
  [
    'decisions',
    'Runtime authorization',
    'Authenticate each proposal and return a durable allow, deny, or approval-required decision.',
    'Available',
  ],
  [
    'policies',
    'Policy control',
    'Author, publish, activate, archive, and simulate deterministic policies without customer executable code.',
    'Available',
  ],
  [
    'approvals',
    'Human approvals',
    'Queue exact bounded requests for approve-or-reject resolution and agent status polling.',
    'Available',
  ],
  [
    'activity',
    'Durable records',
    'Inspect tenant-scoped decisions, agent-reported execution outcomes, and administrative activity without exposing raw attributes or credentials.',
    'Available',
  ],
  [
    'executions',
    'Execution reporting',
    'Agents can report that an eligible decision started and later report one terminal outcome. Bastion does not execute or independently verify the action.',
    'Available',
  ],
  [
    'history',
    'Governed history',
    'Search the joined authorization, approval, execution, result, policy, and incident lifecycle for routed or reported actions.',
    'Available',
  ],
  [
    'observability',
    'Operational observability',
    'Analyze bounded tenant-scoped decision and reported-outcome cohorts without claiming complete network visibility.',
    'Available',
  ],
  [
    'incidents',
    'Manual incidents',
    'Create human-led investigations, link governed actions, and retain an append-only typed event timeline.',
    'Available',
  ],
  [
    'lock',
    'Telemetry data controls',
    'Reject, safely allow, or allowlist new optional context by environment with role-controlled visibility.',
    'Available',
  ],
  [
    'shield',
    'Security controls',
    'Fail closed with revocation, disable controls, bounded requests, strict tenancy, and server-side RBAC.',
    'Available',
  ],
] as const;

export default function ProductPage() {
  return (
    <MarketingPage>
      <MarketingPageHeader
        eyebrow="Product"
        title="A control plane for consequential agent actions."
        description="Bastion connects machine identity, bounded policy, human judgment, and durable evidence before external tools are called."
      />
      <section className="section section--bordered">
        <div className="site-container feature-list">
          {FEATURES.map(([icon, title, description, availability], index) => (
            <article className="feature-row" key={title}>
              <span className="feature-row__number">0{index + 1}</span>
              <span className="feature-row__icon">
                <Icon name={icon} />
              </span>
              <div>
                <h2>{title}</h2>
                <p>{description}</p>
              </div>
              <StatusBadge status="active" tone="success">
                {availability}
              </StatusBadge>
            </article>
          ))}
        </div>
      </section>
      <section className="section">
        <div className="site-container">
          <SectionHeading
            eyebrow="Request lifecycle"
            title="One coherent path from proposal to evidence."
          />
          <ol className="workflow">
            {[
              'Bastion authenticates the agent identity',
              'The authenticated agent proposes a bounded action',
              'Published policies evaluate deterministically',
              'An authorized human reviews the exact request when policy requires it',
              'The agent reports that eligible execution started',
              'The agent reports one succeeded or failed terminal result',
              'Governed history joins the committed authorization, approval, execution, result, policy, and incident relationships for tenant-scoped review and investigation',
            ].map((step, index) => (
              <li key={step}>
                <span>{index + 1}</span>
                <p>{step}</p>
              </li>
            ))}
          </ol>
          <p className="truth-boundary">
            This lifecycle includes only actions routed or reported through Bastion. Customer agents
            remain responsible for external execution, and reported outcomes are not independently
            verified by Bastion.
          </p>
          <div className="future-panel">
            <div>
              <p className="eyebrow">Available now / Upcoming next</p>
              <h2>Server SDKs with explicit lifecycle control</h2>
            </div>
            <p>
              Private pre-release TypeScript and Python SDKs wrap the existing agent API while
              preserving caller-owned idempotency and execution. Native tool integrations,
              independently verified execution, automated incident detection, advanced analytics,
              alerts, and export workflows remain planned capabilities—not current product claims.
              Governed history, bounded observability, manual incidents, and telemetry controls are
              available today.
            </p>
          </div>
        </div>
      </section>
    </MarketingPage>
  );
}
