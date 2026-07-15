import Link from 'next/link';

import { Icon, StatusBadge } from '@bastion/ui';

import { MarketingPage, SectionHeading } from '../components/site-shell';
import { demoWorkspaceUrl, publicDemoEnabled } from '../lib/links';

const FLOW_STEPS = [
  ['01', 'Agent identity', 'Credential and lifecycle state verified'],
  ['02', 'Policy evaluation', 'Deny-first deterministic rules evaluated'],
  ['03', 'Human judgment', 'Higher-risk action held for review'],
  ['04', 'Execution report', 'Agent-reported lifecycle state retained'],
] as const;

const SECURITY_PRINCIPLES = [
  ['Fail closed', 'Missing identity, invalid state, or unavailable policy never produces allow.'],
  ['Tenant scoped', 'Organization and environment boundaries remain part of every protected read.'],
  ['Metadata first', 'Raw authorization attributes are excluded from normal durable records.'],
] as const;

export default function HomePage() {
  return (
    <MarketingPage>
      <section className="hero hero--premium">
        <div aria-hidden="true" className="hero-orbit hero-orbit--one" />
        <div aria-hidden="true" className="hero-orbit hero-orbit--two" />
        <div className="site-container hero__grid">
          <div className="hero__copy">
            <p className="hero-kicker">Enterprise agent control</p>
            <h1>
              Control every <span>AI agent action</span>
            </h1>
            <p>
              Identity, policy enforcement, human approvals, and durable decision records for
              enterprise AI systems.
            </p>
            <div className="hero__actions">
              <Link className="button button--primary" href="/contact">
                Request a demo <Icon name="arrow" />
              </Link>
              <Link className="button button--secondary" href="/product">
                Explore Bastion
              </Link>
              {publicDemoEnabled() ? (
                <a className="button button--quiet" href={demoWorkspaceUrl()}>
                  Open demo workspace
                </a>
              ) : null}
            </div>
            <p className="hero__note">
              Bastion authorizes and records. Customer agents execute externally.
            </p>
          </div>
          <div aria-label="Bastion authorization workflow" className="hero-product" role="img">
            <div className="hero-product__chrome">
              <span className="window-dots" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              <span>Live control path</span>
              <StatusBadge status="active">Identity verified</StatusBadge>
            </div>
            <div className="hero-product__body">
              <div className="hero-product__request">
                <span>Invoice Payment Agent</span>
                <strong>payment.create</strong>
                <small>Production · Atlas Components · USD 4,850</small>
              </div>
              <div className="hero-flow">
                <div className="hero-flow__node is-complete">
                  <Icon name="agents" />
                  <span>Identity</span>
                  <strong>Verified</strong>
                </div>
                <div className="hero-flow__line" />
                <div className="hero-flow__node is-complete">
                  <Icon name="policies" />
                  <span>Policy</span>
                  <strong>Evaluated</strong>
                </div>
                <div className="hero-flow__line" />
                <div className="hero-flow__node is-pending">
                  <Icon name="approvals" />
                  <span>Decision</span>
                  <strong>Approval required</strong>
                </div>
              </div>
              <div className="hero-approval">
                <div>
                  <span>Human review</span>
                  <strong>Payment exceeds autonomous threshold</strong>
                </div>
                <div className="hero-approval__actions">
                  <span>Reject</span>
                  <span className="is-primary">Approve</span>
                </div>
              </div>
            </div>
            <div className="hero-product__footer">
              <span>Exact request held</span>
              <span>No action executed</span>
            </div>
          </div>
        </div>
      </section>

      <section className="section section--risk">
        <div className="site-container risk-layout">
          <SectionHeading
            eyebrow="The control gap"
            title="Autonomy without authority boundaries becomes operational risk."
            description="Agents can call consequential tools faster than traditional review processes can respond. Bastion introduces a bounded control point before the action reaches customer systems."
          />
          <div className="risk-stack">
            <article>
              <span>01</span>
              <strong>Shared credentials</strong>
              <p>Actions lose accountable machine identity.</p>
            </article>
            <article>
              <span>02</span>
              <strong>Implicit authority</strong>
              <p>Tool access becomes broader than business intent.</p>
            </article>
            <article>
              <span>03</span>
              <strong>Missing review</strong>
              <p>High-consequence actions bypass human judgment.</p>
            </article>
          </div>
        </div>
      </section>

      <section className="section section--bordered">
        <div className="site-container">
          <SectionHeading
            eyebrow="Bastion control flow"
            title="One governed path from identity to reported outcome."
          />
          <div className="flow-rail">
            {FLOW_STEPS.map(([number, title, description]) => (
              <article key={number}>
                <span>{number}</span>
                <Icon
                  name={
                    number === '03'
                      ? 'approvals'
                      : number === '02'
                        ? 'policies'
                        : number === '01'
                          ? 'agents'
                          : 'decisions'
                  }
                />
                <h3>{title}</h3>
                <p>{description}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="section feature-story">
        <div className="site-container feature-story__grid">
          <div>
            <p className="eyebrow">01 / Agent identity</p>
            <h2>Every agent enters with its own bounded identity.</h2>
            <p>
              Register environment-scoped agents, issue credentials once, revoke access centrally,
              and disable compromised identities without changing customer tools.
            </p>
            <Link className="text-link" href="/product">
              Explore agent control <Icon name="arrow" />
            </Link>
          </div>
          <div className="identity-visual">
            <div className="identity-core">
              <Icon name="agents" />
              <span>invoice-payment-agent</span>
              <strong>Active</strong>
            </div>
            <div className="identity-ring identity-ring--one" />
            <div className="identity-ring identity-ring--two" />
            <span className="identity-chip identity-chip--environment">Production</span>
            <span className="identity-chip identity-chip--credential">Credential scoped</span>
          </div>
        </div>
      </section>

      <section className="section section--dark feature-story">
        <div className="site-container feature-story__grid feature-story__grid--reverse">
          <div className="policy-visual">
            <div className="policy-line">
              <StatusBadge status="deny" />
              <span>Blocked vendor</span>
              <strong>First precedence</strong>
            </div>
            <div className="policy-line">
              <StatusBadge status="approval_required" />
              <span>USD 1,000–9,999</span>
              <strong>Human review</strong>
            </div>
            <div className="policy-line">
              <StatusBadge status="allow" />
              <span>Small sandbox payment</span>
              <strong>Explicit allow</strong>
            </div>
            <div className="policy-default">
              <Icon name="shield" />
              No matching rule → default deny
            </div>
          </div>
          <div>
            <p className="eyebrow">02 / Policy authorization</p>
            <h2>Deterministic policy makes authority explicit.</h2>
            <p>
              Bounded, versioned rules return allow, deny, or approval required. Deny takes
              precedence and no match fails closed.
            </p>
          </div>
        </div>
      </section>

      <section className="section feature-story">
        <div className="site-container feature-story__grid">
          <div>
            <p className="eyebrow">03 / Human approvals</p>
            <h2>Bring judgment into the exact moment it matters.</h2>
            <p>
              Authorized employees inspect bounded context, see which policy required review, and
              record one approve-or-reject resolution before expiry.
            </p>
          </div>
          <div className="approval-visual">
            <span className="approval-visual__label">Pending review · expires in 43 minutes</span>
            <h3>Approve invoice payment?</h3>
            <dl>
              <div>
                <dt>Vendor</dt>
                <dd>Atlas Components</dd>
              </div>
              <div>
                <dt>Amount</dt>
                <dd>USD 4,850</dd>
              </div>
              <div>
                <dt>Policy</dt>
                <dd>invoice-payment-controls</dd>
              </div>
            </dl>
            <div>
              <span className="mock-button mock-button--danger">Reject</span>
              <span className="mock-button mock-button--success">Approve</span>
            </div>
            <small>Approval records a human decision. Bastion does not execute the action.</small>
          </div>
        </div>
      </section>

      <section className="section section--bordered">
        <div className="site-container records-layout">
          <SectionHeading
            eyebrow="04 / Durable records"
            title="A decision record your team can actually inspect."
            description="Retain the effect, reason, agent, environment, exact policy versions, matched rule identifiers, and timestamp—without rendering raw attributes or secrets."
          />
          <div className="record-strip">
            <span>ALLOW</span>
            <strong>PAYMENT_ALLOWED</strong>
            <span>invoice-payment-agent</span>
            <span>v1 · allow-small-payment</span>
            <time>22:18:04</time>
          </div>
          <div className="record-strip is-denied">
            <span>DENY</span>
            <strong>PAYMENT_BLOCKED</strong>
            <span>invoice-payment-agent</span>
            <span>v1 · deny-blocked-payment</span>
            <time>22:08:11</time>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="site-container kill-switch">
          <div className="kill-switch__visual">
            <Icon name="lock" />
            <span>Agent disabled</span>
            <strong>All active credentials revoked</strong>
          </div>
          <div>
            <p className="eyebrow">05 / Containment</p>
            <h2>Revoke credentials. Disable agents. Close the path.</h2>
            <p>
              Security administrators can stop an agent from authenticating while retaining its
              administrative history.
            </p>
          </div>
        </div>
      </section>

      <section className="section section--scenario">
        <div className="site-container">
          <SectionHeading
            eyebrow="Example control"
            title="One payment workflow. Three explicit outcomes."
          />
          <div className="scenario-grid">
            <article>
              <span>&lt; USD 1,000</span>
              <StatusBadge status="allow" />
              <p>Approved vendor · permitted country · sandbox</p>
            </article>
            <article>
              <span>USD 1,000–9,999</span>
              <StatusBadge status="approval_required" />
              <p>Approved vendor · permitted country</p>
            </article>
            <article>
              <span>≥ USD 10,000</span>
              <StatusBadge status="deny" />
              <p>Or blocked vendor, prohibited country, unauthorized action</p>
            </article>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="site-container">
          <SectionHeading
            eyebrow="Security principles"
            title="Boundaries designed into the control path."
          />
          <div className="principle-grid principle-grid--premium">
            {SECURITY_PRINCIPLES.map(([title, description], index) => (
              <article key={title}>
                <span>0{index + 1}</span>
                <h2>{title}</h2>
                <p>{description}</p>
              </article>
            ))}
          </div>
          <p className="telemetry-boundary">
            Bastion governs and records actions routed through its authorization and telemetry
            layer. Governed history and bounded observability are derived from those committed
            records; execution reports remain assertions supplied by the agent.
          </p>
        </div>
      </section>

      <section className="section final-cta">
        <div className="site-container final-cta__inner">
          <div>
            <p className="eyebrow">Bring consequential agents under control</p>
            <h2>Give every proposed action a trusted path to a decision.</h2>
          </div>
          <div className="hero__actions">
            <Link className="button button--light" href="/contact">
              Request a demo <Icon name="arrow" />
            </Link>
            {publicDemoEnabled() ? (
              <a className="button button--secondary" href={demoWorkspaceUrl()}>
                Open demo workspace
              </a>
            ) : null}
          </div>
        </div>
      </section>
    </MarketingPage>
  );
}
