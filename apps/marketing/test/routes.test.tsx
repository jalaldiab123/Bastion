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
  ['home', HomePage, 'Control every AI agent action'],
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
      'The control gap',
      'Bastion control flow',
      'Agent identity',
      'Policy authorization',
      'Human approvals',
      'Durable records',
      'Containment',
      'Example control',
      'Security principles',
    ]) {
      expect(html).toContain(section);
    }
    expect(html).toContain('Bastion does not execute the action');
    expect(html).toContain(
      'Bastion governs and records actions routed through its authorization and telemetry layer',
    );
  });
});
