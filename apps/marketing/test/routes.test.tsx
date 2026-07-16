import { renderToStaticMarkup } from 'react-dom/server';

import { describe, expect, it } from 'vitest';

import CompanyPage from '../src/app/company/page.js';
import ContactPage from '../src/app/contact/page.js';
import HomePage from '../src/app/page.js';
import ProductPage from '../src/app/product/page.js';
import SecurityPage from '../src/app/security/page.js';
import UseCasesPage from '../src/app/use-cases/page.js';
import { SiteHeader } from '../src/components/site-shell.js';
import { publicDemoEnabled } from '../src/lib/links.js';

const PAGES = [
  ['home', HomePage, 'Control every AI agent action routed through Bastion.'],
  ['product', ProductPage, 'A control plane for consequential agent actions.'],
  ['security', SecurityPage, 'Security boundaries designed into the control path.'],
  ['use cases', UseCasesPage, 'Controls that match the consequence of the action.'],
  ['company', CompanyPage, 'Make autonomous systems accountable to human intent.'],
  ['contact', ContactPage, 'See how Bastion fits your agent control boundary.'],
] as const;

describe('public marketing routes', () => {
  it.each(PAGES)('renders the %s route with one primary heading', (_name, Page, heading) => {
    const html = renderToStaticMarkup(<Page />);
    const primaryHeading = html.match(/<h1[^>]*>(.*?)<\/h1>/u)?.[1];
    expect(
      primaryHeading
        ?.replace(/<[^>]+>/gu, '')
        .replace(/\s+/gu, ' ')
        .trim(),
    ).toBe(heading);
    expect(html.match(/<h1/gu)).toHaveLength(1);
    expect(html).toContain('Primary navigation');
    expect(html).toContain('Footer product links');
  });

  it('links customer login to the private local application', () => {
    const previous = process.env.NEXT_PUBLIC_BASTION_APP_URL;
    process.env.NEXT_PUBLIC_BASTION_APP_URL = 'http://localhost:3000';
    try {
      const html = renderToStaticMarkup(<SiteHeader />);
      expect(html).toContain('href="http://localhost:3000"');
      expect(html).toContain('Customer login');
      expect(html).toContain('href="http://localhost:3000/login?demo=1"');
      expect(html).toContain('Open demo workspace');
    } finally {
      if (previous === undefined) delete process.env.NEXT_PUBLIC_BASTION_APP_URL;
      else process.env.NEXT_PUBLIC_BASTION_APP_URL = previous;
    }
  });

  it('exposes the demo entry only outside production builds', () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      expect(publicDemoEnabled()).toBe(false);
      expect(renderToStaticMarkup(<SiteHeader />)).not.toContain('Open demo workspace');
    } finally {
      process.env.NODE_ENV = previous;
    }
  });

  it('renders responsive navigation and accessible contact labels without pretending to submit', () => {
    const navigation = renderToStaticMarkup(<SiteHeader />);
    const contact = renderToStaticMarkup(<ContactPage />);
    expect(navigation).toContain('Open navigation');
    expect(navigation).toContain('Mobile navigation');
    expect(contact).toContain('for="contactName"');
    expect(contact).toContain('for="contactEmail"');
    expect(contact).toContain('for="contactCompany"');
    expect(contact).toContain('for="contactUseCase"');
    expect(contact).toContain('not connected to email, CRM, or a database');
  });

  it('keeps current and upcoming capabilities truthfully separated', () => {
    const html = renderToStaticMarkup(<ProductPage />);
    expect(html).toContain('Available');
    expect(html).toContain('Upcoming');
    expect(html).toContain('planned capabilities—not current product claims');
    expect(html).not.toMatch(/SOC 2|ISO 27001|HIPAA compliant|PCI certified|production-ready/iu);
  });

  it('avoids absolute immutability and latency claims across every public page', () => {
    for (const [, Page] of PAGES) {
      const html = renderToStaticMarkup(<Page />);
      expect(html).not.toMatch(/\bimmutable\b|\binstantly\b/iu);
    }
  });

  it('presents the complete control story without claiming execution capability', () => {
    const html = renderToStaticMarkup(<HomePage />);
    for (const section of [
      'The authority gap',
      'One governed system',
      'Machine identity',
      'Deterministic authority',
      'Human judgment',
      'Reported outcomes',
      'Operational context',
      'Execution reporting / Governed history',
      'Telemetry data controls',
      'Designed around boundaries',
    ]) {
      expect(html).toContain(section);
    }
    expect(html).toContain('It does not execute the payment');
    expect(html).toContain('Bastion does not independently verify the external action');
    expect(html).toContain('Manual incidents—not automatic threat-detection claims');
  });

  it('extends use cases through reported outcomes and searchable governed history', () => {
    const html = renderToStaticMarkup(<UseCasesPage />);
    expect(html).toContain('The agent reports that eligible execution started');
    expect(html).toContain('one succeeded or failed terminal result');
    expect(html).toContain('searchable governed history');
    expect(html).toContain('payment agent timeline');
    expect(html).toContain('observability or manual investigation');
    expect(html).toContain('Bastion does not execute or independently verify');
    expect(html).toContain('not automatic threat detection or automatic incident creation');
  });

  it('closes the product lifecycle with tenant-scoped governed history', () => {
    const html = renderToStaticMarkup(<ProductPage />);
    const resultStep = html.indexOf('one succeeded or failed terminal result');
    const historyStep = html.indexOf('Governed history joins the committed authorization');
    expect(resultStep).toBeGreaterThan(-1);
    expect(historyStep).toBeGreaterThan(resultStep);
    expect(html).toContain('only actions routed or reported through Bastion');
  });

  it('states execution-assertion and sensitive-telemetry boundaries on security', () => {
    const html = renderToStaticMarkup(<SecurityPage />);
    expect(html).toContain('Authenticated execution assertions');
    expect(html).toContain('does not execute or independently verify the external action');
    expect(html).toContain('Role-controlled telemetry visibility');
    expect(html).toContain('Restricted roles do not receive those values');
    expect(html).toContain('only actions routed or reported through Bastion');
    expect(html).toContain('rejected, safely allowed, or limited to a normalized allowlist');
  });

  it('labels fixed homepage operational figures as illustrative example data', () => {
    const html = renderToStaticMarkup(<HomePage />);
    expect(html).toContain('Illustrative interface');
    expect(html).toContain('Example data — not customer metrics');
  });

  it('markets Phase 7 and Phase 8 truthfully without unsupported enterprise claims', () => {
    const html = PAGES.map(([, Page]) => renderToStaticMarkup(<Page />)).join('\n');
    for (const capability of [
      'Execution reporting',
      'Governed history',
      'observability',
      'manual incidents',
      'telemetry controls',
    ]) {
      expect(html.toLowerCase()).toContain(capability.toLowerCase());
    }
    expect(html).not.toMatch(
      /Bastion (?:is|is currently) (?:SOC 2 certified|ISO 27001 certified|production[- ]ready)|Bastion guarantees uptime|Bastion (?:provides|delivers|performs) automatic (?:threat detection|incident response)|Bastion (?:provides|delivers) complete network visibility/iu,
    );
    expect(html).not.toMatch(
      /Bastion independently verifies (?:execution|the external action|external results)|Bastion automatically (?:detects threats|creates incidents|observes every action)/iu,
    );
  });
});
