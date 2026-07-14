import { StatusBadge } from '@bastion/ui';

import { MarketingPage, MarketingPageHeader } from '../../components/site-shell';

const USE_CASES = [
  [
    'Payment agents',
    'Gate payments by amount, vendor status, destination, and environment before a financial system is touched.',
  ],
  [
    'Support agents',
    'Control refunds, account changes, outbound messages, and access to sensitive customer records.',
  ],
  [
    'Document agents',
    'Constrain sharing, deletion, classification changes, and movement across regions or repositories.',
  ],
  [
    'Procurement agents',
    'Require review for new vendors, contract changes, purchase thresholds, or unusual destination countries.',
  ],
  [
    'Operations agents',
    'Apply explicit authorization to infrastructure changes, account provisioning, and high-impact internal workflows.',
  ],
  [
    'Communication agents',
    'Govern external messages by channel, audience, data classification, and escalation requirements.',
  ],
] as const;

export default function UseCasesPage() {
  return (
    <MarketingPage>
      <MarketingPageHeader
        eyebrow="Use cases"
        title="Controls that match the consequence of the action."
        description="Bastion is tool-agnostic authorization infrastructure. Teams define bounded policy around the actions their agents propose."
      />
      <section className="section section--bordered">
        <div className="site-container use-case-grid">
          {USE_CASES.map(([title, description]) => (
            <article key={title}>
              <h2>{title}</h2>
              <p>{description}</p>
            </article>
          ))}
        </div>
      </section>
      <section className="section">
        <div className="site-container example-policy">
          <div>
            <p className="eyebrow">Illustrative payment control</p>
            <h2>One action. Three explicit outcomes.</h2>
            <p>
              This example remains simulated. Bastion does not connect to a bank or payment
              processor.
            </p>
          </div>
          <div className="example-policy__rules">
            <article>
              <StatusBadge status="allow" />
              <div>
                <strong>Small payment</strong>
                <p>Approved vendor · permitted country · sandbox</p>
              </div>
            </article>
            <article>
              <StatusBadge status="approval_required" />
              <div>
                <strong>Large payment</strong>
                <p>Within review threshold · approved vendor</p>
              </div>
            </article>
            <article>
              <StatusBadge status="deny" />
              <div>
                <strong>Blocked vendor</strong>
                <p>Explicit deny overrides every other matched rule</p>
              </div>
            </article>
          </div>
        </div>
      </section>
    </MarketingPage>
  );
}
