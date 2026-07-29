import Link from 'next/link';

import { Icon, StatusBadge } from '@bastion/ui';

import { MarketingPage, SectionHeading } from '../components/site-shell';
import { demoWorkspaceUrl, publicDemoEnabled } from '../lib/links';

const LIFECYCLE = [
  ['Identity', 'Verified', 'agents'],
  ['Policy', 'Evaluated', 'policies'],
  ['Decision', 'Approval required', 'approvals'],
  ['Execution', 'Agent reported', 'executions'],
  ['History', 'Governed record', 'history'],
] as const;

const CONTROL_LAYERS = [
  ['01', 'Machine identity', 'Environment-bound credentials with central revocation.'],
  ['02', 'Deterministic authority', 'Versioned policy with deny-first precedence.'],
  ['03', 'Human judgment', 'Exact-request review for consequential actions.'],
  ['04', 'Reported outcomes', 'One start and one terminal result per decision.'],
  ['05', 'Operational context', 'Searchable history, analysis, and manual incidents.'],
] as const;

export default function HomePage() {
  return (
    <MarketingPage>
      <section className="hero hero--cinematic">
        <div aria-hidden="true" className="hero-atmosphere" />
        <div className="site-container hero-cinematic__inner">
          <div className="hero-cinematic__copy">
            <p className="hero-kicker">Enterprise infrastructure for governed AI agents</p>
            <h1>
              Control every <span>AI agent action routed through Bastion.</span>
            </h1>
            <p className="hero-cinematic__lead">
              Identity, policy, approvals, execution reporting, governed history, and incident
              investigation—joined in one deliberate control path, with private pre-release server
              SDKs for TypeScript and Python.
            </p>
            <div className="hero__actions">
              {publicDemoEnabled() ? (
                <a className="button button--primary" href={demoWorkspaceUrl()}>
                  Open live demo <Icon name="arrow" />
                </a>
              ) : (
                <Link className="button button--primary" href="/contact">
                  Request a demo <Icon name="arrow" />
                </Link>
              )}
              <Link className="button button--secondary" href="/product">
                Explore Bastion
              </Link>
            </div>
          </div>

          <div aria-label="Bastion governed action interface" className="control-stage" role="img">
            <div className="control-stage__halo" />
            <div className="control-stage__frame">
              <div className="control-stage__bar">
                <span className="control-stage__brand">B / CONTROL PATH</span>
                <span className="control-stage__signal">
                  <i /> Runtime connected
                </span>
                <span>Northstar Labs · Production</span>
              </div>
              <div className="control-stage__body">
                <aside className="control-stage__rail" aria-hidden="true">
                  <i className="is-active" />
                  <i />
                  <i />
                  <i />
                  <i />
                </aside>
                <div className="control-stage__content">
                  <div className="control-stage__title">
                    <div>
                      <span>Governed action / 7F2A</span>
                      <strong>payments.create</strong>
                    </div>
                    <StatusBadge status="approval_required" />
                  </div>
                  <div className="control-stage__lifecycle">
                    {LIFECYCLE.map(([label, state, icon], index) => (
                      <div
                        className={index < 2 ? 'is-complete' : index === 2 ? 'is-current' : ''}
                        key={label}
                      >
                        <span>{String(index + 1).padStart(2, '0')}</span>
                        <Icon name={icon} />
                        <strong>{label}</strong>
                        <small>{state}</small>
                      </div>
                    ))}
                  </div>
                  <div className="control-stage__lower">
                    <div className="control-stage__chart">
                      <div>
                        <span>Authorization volume</span>
                        <strong>Committed requests</strong>
                      </div>
                      <svg aria-hidden="true" viewBox="0 0 500 120">
                        <path d="M0 94 C40 92 42 58 82 61 S142 91 182 71 235 31 278 48 326 94 366 70 407 43 452 54 500 20 500 20" />
                        <path
                          className="is-fill"
                          d="M0 94 C40 92 42 58 82 61 S142 91 182 71 235 31 278 48 326 94 366 70 407 43 452 54 500 20 V120 H0Z"
                        />
                      </svg>
                    </div>
                    <div className="control-stage__review">
                      <span>Human review</span>
                      <strong>Payment exceeds autonomous threshold</strong>
                      <dl>
                        <div>
                          <dt>Agent</dt>
                          <dd>Invoice payment</dd>
                        </div>
                        <div>
                          <dt>Amount</dt>
                          <dd>USD 4,850</dd>
                        </div>
                        <div>
                          <dt>Expires</dt>
                          <dd>43 minutes</dd>
                        </div>
                      </dl>
                      <small>No action executed</small>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="hero-cinematic__foot">
            <span>01 — Governed autonomy</span>
            <p>Bastion authorizes and records. Customer agents execute in external systems.</p>
            <a href="#platform">Explore the control path ↓</a>
          </div>
        </div>
      </section>

      <section className="editorial-statement" id="platform">
        <div className="site-container editorial-statement__inner">
          <p className="eyebrow">The authority gap</p>
          <h2>
            AI agents can move at machine speed.{' '}
            <span>Enterprise authority cannot stay implicit.</span>
          </h2>
          <p>
            Bastion places a deterministic control boundary between an agent&apos;s intent and a
            customer&apos;s systems—without becoming the tool executor.
          </p>
        </div>
      </section>

      <section className="control-layers">
        <div className="site-container">
          <SectionHeading
            eyebrow="One governed system"
            title="A complete path from identity to investigation."
            description="Every layer preserves the tenant, agent, environment, and exact committed state that came before it."
          />
          <div className="control-layers__list">
            {CONTROL_LAYERS.map(([number, title, description]) => (
              <article key={number}>
                <span>{number}</span>
                <h3>{title}</h3>
                <p>{description}</p>
                <Icon name="arrow" />
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="product-chapter product-chapter--identity">
        <div className="site-container product-chapter__grid">
          <div className="product-chapter__copy">
            <p className="eyebrow">Identity / Control</p>
            <h2>Every agent enters with a bounded machine identity.</h2>
            <p>
              Register environment-scoped agents, issue high-entropy credentials once, rotate or
              revoke them centrally, and disable an agent without losing its administrative record.
            </p>
            <Link className="text-link" href="/product">
              Explore agent control <Icon name="arrow" />
            </Link>
          </div>
          <div
            className="identity-scene"
            aria-label="Agent identity control illustration"
            role="img"
          >
            <div className="identity-scene__rings" />
            <div className="identity-scene__core">
              <Icon name="agents" />
              <strong>invoice-payment-agent</strong>
              <span>Active identity</span>
            </div>
            <span className="identity-scene__tag is-environment">Production</span>
            <span className="identity-scene__tag is-credential">Credential verified</span>
            <span className="identity-scene__tag is-tenant">Northstar Labs</span>
          </div>
        </div>
      </section>

      <section className="product-chapter product-chapter--policy">
        <div className="site-container product-chapter__grid product-chapter__grid--reverse">
          <div className="policy-console" aria-label="Policy precedence illustration" role="img">
            <div className="policy-console__head">
              <span>invoice-payment-controls</span>
              <strong>Published · v4</strong>
            </div>
            <div className="policy-console__rule is-deny">
              <span>01</span>
              <StatusBadge status="deny" />
              <p>Blocked vendor or prohibited country</p>
            </div>
            <div className="policy-console__rule is-approval">
              <span>02</span>
              <StatusBadge status="approval_required" />
              <p>USD 1,000 up to USD 10,000</p>
            </div>
            <div className="policy-console__rule is-allow">
              <span>03</span>
              <StatusBadge status="allow" />
              <p>Small sandbox payment</p>
            </div>
            <small>No matching rule → default deny</small>
          </div>
          <div className="product-chapter__copy">
            <p className="eyebrow">Policy / Decision</p>
            <h2>Make authority explicit before the tool is called.</h2>
            <p>
              A bounded deterministic language returns allow, deny, or approval required. Deny
              overrides approval, approval overrides allow, and no match fails closed.
            </p>
          </div>
        </div>
      </section>

      <section className="product-chapter product-chapter--approval">
        <div className="site-container product-chapter__grid">
          <div className="product-chapter__copy">
            <p className="eyebrow">Human approval / Exact request</p>
            <h2>Bring judgment into the moment consequence changes.</h2>
            <p>
              Authorized reviewers inspect bounded context and record exactly one approve-or-reject
              resolution before expiry. Approval is workflow state—not an execution permit.
            </p>
          </div>
          <div className="approval-scene">
            <div className="approval-scene__top">
              <StatusBadge status="pending" />
              <span>Expires in 43 minutes</span>
            </div>
            <h3>Review invoice payment</h3>
            <dl>
              <div>
                <dt>Agent</dt>
                <dd>Invoice payment agent</dd>
              </div>
              <div>
                <dt>Action</dt>
                <dd>payments.create</dd>
              </div>
              <div>
                <dt>Reason</dt>
                <dd>Threshold requires review</dd>
              </div>
            </dl>
            <div className="approval-scene__actions">
              <span>Reject</span>
              <span>Approve</span>
            </div>
            <small>Bastion records the decision. It does not execute the payment.</small>
          </div>
        </div>
      </section>

      <section className="product-chapter product-chapter--history">
        <div className="site-container history-showcase">
          <div className="history-showcase__heading">
            <p className="eyebrow">Execution reporting / Governed history</p>
            <h2>Follow one action from proposal to reported outcome.</h2>
            <p>
              Search tenant-scoped records, inspect agent-specific timelines, and connect the exact
              authorization, approval, execution start, and terminal result.
            </p>
          </div>
          <div className="history-showcase__rail">
            {[
              ['14:03:10', 'Authorization', 'Action proposed', 'info'],
              ['14:03:11', 'Decision', 'Approval required', 'pending'],
              ['14:09:42', 'Human review', 'Approved', 'success'],
              ['14:10:05', 'Execution', 'Started — agent reported', 'info'],
              ['14:10:08', 'Result', 'Succeeded — agent reported', 'success'],
            ].map(([time, label, detail, tone]) => (
              <article key={label}>
                <time>{time}</time>
                <i className={`is-${tone}`} />
                <div>
                  <strong>{label}</strong>
                  <span>{detail}</span>
                </div>
              </article>
            ))}
          </div>
          <p className="truth-boundary">
            Execution reports are authenticated agent assertions. Bastion does not independently
            verify the external action.
          </p>
        </div>
      </section>

      <section className="operations-story">
        <div className="site-container operations-story__grid">
          <div className="operations-story__copy">
            <p className="eyebrow">Operations / Investigation</p>
            <h2>Turn committed records into operational context.</h2>
            <p>
              Bounded observability summarizes what moved through Bastion. Manual incidents connect
              governed actions, notes, severity, and status without claiming automatic detection.
            </p>
          </div>
          <div className="operations-console">
            <div className="operations-console__label">
              <span>Illustrative interface</span>
              <small>Example data — not customer metrics</small>
            </div>
            <div className="operations-console__metrics">
              <div>
                <span>Authorization volume</span>
                <strong>28</strong>
              </div>
              <div>
                <span>Execution success</span>
                <strong>83%</strong>
              </div>
              <div>
                <span>Open incidents</span>
                <strong>2</strong>
              </div>
            </div>
            <div className="operations-console__chart">
              <span>7-day routed activity</span>
              <svg aria-hidden="true" viewBox="0 0 600 180">
                <path d="M0 138 75 112 150 126 225 69 300 91 375 38 450 77 525 54 600 18" />
                <path
                  className="is-fill"
                  d="M0 138 75 112 150 126 225 69 300 91 375 38 450 77 525 54 600 18V180H0Z"
                />
              </svg>
            </div>
            <div className="operations-console__incident">
              <StatusBadge status="investigating" />
              <div>
                <strong>Repeated vendor-policy denials</strong>
                <span>3 governed actions linked · High severity</span>
              </div>
              <Icon name="arrow" />
            </div>
          </div>
        </div>
      </section>

      <section className="data-control-story">
        <div className="site-container data-control-story__grid">
          <div className="data-control-panel">
            <div>
              <span>External references</span>
              <strong>Allow safe</strong>
            </div>
            <div>
              <span>Result metadata</span>
              <strong>Allowlist</strong>
            </div>
            <div>
              <span>Approval context</span>
              <strong>Reject</strong>
            </div>
            <small>Protected secret-related keys remain blocked in every mode.</small>
          </div>
          <div>
            <p className="eyebrow">Telemetry data controls</p>
            <h2>Decide what optional context may enter the record.</h2>
            <p>
              Environment-level controls reject, safely allow, or allowlist new optional telemetry.
              Sensitive visibility remains role-controlled and changes are prospective only.
            </p>
          </div>
        </div>
      </section>

      <section className="security-manifesto">
        <div className="site-container">
          <p className="eyebrow">Designed around boundaries</p>
          <h2>
            Identity is verified. Policy is deterministic. Access is tenant scoped. Failure closes
            the path.
          </h2>
          <div className="security-manifesto__grid">
            <p>
              <span>01</span> Verifier-only machine credentials shown once.
            </p>
            <p>
              <span>02</span> Server-side sessions, RBAC, and organization scope.
            </p>
            <p>
              <span>03</span> No raw authorization attributes in normal durable records.
            </p>
            <p>
              <span>04</span> Manual incidents—not automatic threat-detection claims.
            </p>
          </div>
          <Link className="text-link" href="/security">
            Read the security principles <Icon name="arrow" />
          </Link>
        </div>
      </section>

      <section className="final-cta final-cta--cinematic">
        <div className="site-container final-cta__inner">
          <div>
            <p className="eyebrow">Bring agent authority under control</p>
            <h2>Give every consequential action a governed path.</h2>
          </div>
          <div className="hero__actions">
            {publicDemoEnabled() ? (
              <a className="button button--light" href={demoWorkspaceUrl()}>
                Open live demo <Icon name="arrow" />
              </a>
            ) : null}
            <Link className="button button--secondary" href="/contact">
              Request a demo
            </Link>
          </div>
        </div>
      </section>
    </MarketingPage>
  );
}
