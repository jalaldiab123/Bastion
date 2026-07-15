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
              'AI agent proposes an action',
              'Bastion verifies agent identity',
              'Published policies evaluate deterministically',
              'Bastion returns allow, deny, or approval required',
              'An authorized human reviews when needed',
              'The external agent remains responsible for execution',
              'The agent may report started and terminal execution state to Bastion',
            ].map((step, index) => (
              <li key={step}>
                <span>{index + 1}</span>
                <p>{step}</p>
              </li>
            ))}
          </ol>
          <div className="future-panel">
            <div>
              <p className="eyebrow">Upcoming</p>
              <h2>SDKs, integrations, and operational automation</h2>
            </div>
            <p>
              SDKs, native tool integrations, independently verified execution, automated incident
              detection, advanced analytics, alerts, and export workflows are planned
              capabilities—not current product claims. Governed history, bounded observability,
              manual incidents, and environment-level telemetry controls are available today.
            </p>
          </div>
        </div>
      </section>
    </MarketingPage>
  );
}
