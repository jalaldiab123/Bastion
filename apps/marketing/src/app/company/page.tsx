import { MarketingPage, MarketingPageHeader, SectionHeading } from '../../components/site-shell';

export default function CompanyPage() {
  return (
    <MarketingPage>
      <MarketingPageHeader
        eyebrow="Company"
        title="Make autonomous systems accountable to human intent."
        description="Bastion exists to give enterprises a precise control boundary between an AI agent’s proposal and a consequential external action."
      />
      <section className="section section--bordered">
        <div className="site-container company-grid">
          <div>
            <SectionHeading
              eyebrow="Mission"
              title="Agents should move quickly without moving blindly."
            />
            <p>
              Enterprise agents need identities, bounded authority, revocation, human judgment, and
              durable records. Bastion brings those controls into one coherent authorization path.
            </p>
          </div>
          <blockquote>
            “The question is not whether agents can act. It is whether every action has a trusted
            identity, an explicit policy decision, and an accountable path.”
          </blockquote>
        </div>
      </section>
      <section className="section">
        <div className="site-container principle-grid">
          <article>
            <span>01</span>
            <h2>Control before execution</h2>
            <p>Authorization occurs before the external agent reaches a consequential tool.</p>
          </article>
          <article>
            <span>02</span>
            <h2>Evidence over promises</h2>
            <p>Decisions retain bounded, explainable policy evidence tied to the exact request.</p>
          </article>
          <article>
            <span>03</span>
            <h2>Honest observability</h2>
            <p>
              Bastion governs and records actions routed through its authorization and telemetry
              layer. It cannot observe actions that bypass that boundary.
            </p>
          </article>
        </div>
      </section>
    </MarketingPage>
  );
}
