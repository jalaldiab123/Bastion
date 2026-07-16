import { StatusBadge } from '@bastion/ui';

import { MarketingPage, MarketingPageHeader } from '../../components/site-shell';

const USE_CASES = [
  [
    'Payment agents',
    'Policy and review',
    'Gate a payment or refund by amount, vendor status, destination, and environment. Higher-risk proposals wait for an authorized human.',
    'Reported and retained',
    'The authenticated agent reports execution start and a succeeded or failed result. The routed lifecycle remains searchable in governed history and the payment agent timeline.',
  ],
  [
    'Support agents',
    'Policy and review',
    'Control refunds, customer-record updates, outbound messages, and privileged account actions, with human approval where policy requires it.',
    'Reported and retained',
    'Reported starts and outcomes join the original decision in governed history so authorized employees can review the support agent timeline.',
  ],
  [
    'Document agents',
    'Policy and review',
    'Constrain sharing, deletion, classification changes, and data-export attempts across regions or repositories before the action proceeds.',
    'Reported and retained',
    'When an eligible action is performed externally, the agent reports its start and terminal result for later governed-history review.',
  ],
  [
    'Procurement agents',
    'Policy and review',
    'Require review for new vendors, contract changes, purchase thresholds, or unusual destination countries.',
    'Reported and retained',
    'Agent-reported results remain linked to the policy decision and approval, supporting observability and manual incident investigation.',
  ],
  [
    'Operations agents',
    'Policy and review',
    'Apply explicit authorization and human review to infrastructure changes, account provisioning, and other privileged internal actions.',
    'Reported and retained',
    'Started, succeeded, and failed reports become searchable operational history and can be linked to a human-led incident.',
  ],
  [
    'Communication agents',
    'Policy and review',
    'Govern external messages by channel, audience, data classification, and escalation requirements.',
    'Reported and retained',
    'The agent reports the external attempt and outcome, preserving a searchable timeline for actions routed through Bastion.',
  ],
] as const;

const GOVERNED_LIFECYCLE = [
  'Agent identity is authenticated',
  'The agent proposes a bounded action',
  'Bastion evaluates the applicable published policy',
  'An authorized human reviews the exact request when required',
  'The agent reports that eligible execution started',
  'The agent reports one succeeded or failed terminal result',
  'The committed lifecycle becomes searchable governed history for observability or manual investigation',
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
          {USE_CASES.map(([title, policyLabel, policy, reportLabel, report]) => (
            <article key={title}>
              <h2>{title}</h2>
              <p>
                <strong>{policyLabel}:</strong> {policy}
              </p>
              <p>
                <strong>{reportLabel}:</strong> {report}
              </p>
            </article>
          ))}
        </div>
      </section>
      <section className="section">
        <div className="site-container">
          <div className="section-heading">
            <p className="eyebrow">Governed lifecycle</p>
            <h2>From proposed action to searchable operational context.</h2>
            <p>
              Policy enforcement, human judgment, and authenticated agent reporting remain joined to
              the exact routed action.
            </p>
          </div>
          <ol className="workflow">
            {GOVERNED_LIFECYCLE.map((step, index) => (
              <li key={step}>
                <span>{index + 1}</span>
                <p>{step}</p>
              </li>
            ))}
          </ol>
          <p className="truth-boundary">
            Bastion records actions routed or reported through its layer. Execution reports are
            authenticated agent assertions; Bastion does not execute or independently verify the
            external side effect. Observability and incidents are human review tools, not automatic
            threat detection or automatic incident creation.
          </p>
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
