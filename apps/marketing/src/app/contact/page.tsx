import { ContactForm } from '../../components/contact-form';
import { MarketingPage, MarketingPageHeader } from '../../components/site-shell';

export default function ContactPage() {
  return (
    <MarketingPage>
      <MarketingPageHeader
        eyebrow="Contact"
        title="See how Bastion fits your agent control boundary."
        description="Tell us which actions your agents need to propose, which policies matter, and where human judgment belongs."
      />
      <section className="section section--bordered">
        <div className="site-container contact-grid">
          <div>
            <p className="eyebrow">Request a demo</p>
            <h2>Start with one consequential workflow.</h2>
            <p>
              We recommend a focused evaluation: one agent identity, one bounded action schema, and
              a small set of allow, deny, and approval rules.
            </p>
            <ul>
              <li>Architecture and trust-boundary review</li>
              <li>Representative policy walkthrough</li>
              <li>Human approval lifecycle demonstration</li>
              <li>Clear discussion of current and future capabilities</li>
            </ul>
          </div>
          <ContactForm />
        </div>
      </section>
    </MarketingPage>
  );
}
