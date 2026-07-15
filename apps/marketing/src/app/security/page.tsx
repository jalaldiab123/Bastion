import { Icon } from '@bastion/ui';

import { MarketingPage, MarketingPageHeader, SectionHeading } from '../../components/site-shell';

const CONTROLS = [
  [
    'lock',
    'Verifier-only credentials',
    'Agent credentials are generated with high entropy, shown once, and stored only as fixed-length verifiers.',
  ],
  [
    'layers',
    'Tenant isolation',
    'Organization context comes from authenticated state and every tenant-owned operation is scoped server-side.',
  ],
  [
    'policies',
    'Deterministic policies',
    'A bounded language excludes arbitrary JavaScript, SQL, regular expressions, and customer executable code.',
  ],
  [
    'decisions',
    'Durable decisions',
    'Authorization records retain bounded evidence and exact policy versions without raw attributes by default.',
  ],
  [
    'approvals',
    'Single-resolution approvals',
    'A pending approval can be resolved once, expires safely, and never becomes an execution permit.',
  ],
  [
    'shield',
    'Fail-closed operation',
    'Invalid identity, missing policy, malformed input, dependency failure, and conflicting state never produce an allow.',
  ],
  [
    'activity',
    'Telemetry data controls',
    'Environment-level rules can reject optional execution references, result metadata, and approval context or restrict object keys to a normalized allowlist.',
  ],
  [
    'activity',
    'Governed investigations',
    'Tenant-scoped history and manual incidents join committed lifecycle records without creating a competing mutable history projection.',
  ],
] as const;

export default function SecurityPage() {
  return (
    <MarketingPage>
      <MarketingPageHeader
        eyebrow="Security"
        title="Security boundaries designed into the control path."
        description="Bastion minimizes stored action data, verifies every identity and tenant boundary server-side, and treats operational failure as denial—not permission."
      />
      <section className="section section--bordered">
        <div className="site-container security-grid">
          {CONTROLS.map(([icon, title, description]) => (
            <article className="security-card" key={title}>
              <span>
                <Icon name={icon} />
              </span>
              <h2>{title}</h2>
              <p>{description}</p>
            </article>
          ))}
        </div>
      </section>
      <section className="section">
        <div className="site-container split-section">
          <SectionHeading
            eyebrow="Data posture"
            title="Metadata first. Secrets out."
            description="Authorization stores exact, bounded evidence needed to explain a decision. Raw policy attributes, bearer credentials, cookies, and authorization headers are excluded from normal records and logs."
          />
          <div className="boundary-card">
            <h2>Honest assurance boundary</h2>
            <p>
              Bastion is a development-stage product. It is not represented as certified, compliant,
              penetration-tested, production-ready, or covered by an uptime guarantee.
            </p>
            <p>
              Independent review, enterprise identity, operational hardening, and formal assurance
              remain future work.
            </p>
          </div>
        </div>
      </section>
    </MarketingPage>
  );
}
