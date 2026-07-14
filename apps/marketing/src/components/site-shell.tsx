import Link from 'next/link';
import type { ReactNode } from 'react';

import { BastionWordmark, Icon } from '@bastion/ui';

import { customerAppUrl, demoWorkspaceUrl, publicDemoEnabled } from '../lib/links';

const NAVIGATION = [
  { href: '/product', label: 'Product' },
  { href: '/security', label: 'Security' },
  { href: '/use-cases', label: 'Use cases' },
  { href: '/company', label: 'Company' },
] as const;

export function SiteHeader() {
  return (
    <header className="site-header">
      <div className="site-container site-header__inner">
        <Link aria-label="Bastion homepage" className="site-logo" href="/">
          <BastionWordmark />
        </Link>
        <nav aria-label="Primary navigation" className="desktop-navigation">
          {NAVIGATION.map((item) => (
            <Link href={item.href} key={item.href}>
              {item.label}
            </Link>
          ))}
        </nav>
        <div className="site-header__actions">
          {publicDemoEnabled() ? (
            <a className="button button--quiet desktop-login" href={demoWorkspaceUrl()}>
              Open demo workspace
            </a>
          ) : null}
          <a className="button button--quiet desktop-login" href={customerAppUrl()}>
            Customer login
          </a>
          <Link className="button button--primary" href="/contact">
            Request a demo
          </Link>
          <details className="mobile-navigation">
            <summary aria-label="Open navigation">
              <Icon name="menu" />
            </summary>
            <nav aria-label="Mobile navigation">
              {NAVIGATION.map((item) => (
                <Link href={item.href} key={item.href}>
                  {item.label}
                </Link>
              ))}
              <Link href="/contact">Request a demo</Link>
              {publicDemoEnabled() ? <a href={demoWorkspaceUrl()}>Open demo workspace</a> : null}
              <a href={customerAppUrl()}>Customer login</a>
            </nav>
          </details>
        </div>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="site-container site-footer__grid">
        <div>
          <BastionWordmark />
          <p>Control infrastructure for enterprise AI agents.</p>
        </div>
        <nav aria-label="Footer product links">
          <strong>Product</strong>
          <Link href="/product">Platform</Link>
          <Link href="/security">Security</Link>
          <Link href="/use-cases">Use cases</Link>
        </nav>
        <nav aria-label="Footer company links">
          <strong>Company</strong>
          <Link href="/company">About</Link>
          <Link href="/contact">Contact</Link>
          <a href={customerAppUrl()}>Customer login</a>
        </nav>
      </div>
      <div className="site-container site-footer__legal">
        <span>© 2026 Bastion. Development-stage product.</span>
        <span>No certification or production-readiness claims.</span>
      </div>
    </footer>
  );
}

export function MarketingPage({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <>
      <SiteHeader />
      <main>{children}</main>
      <SiteFooter />
    </>
  );
}

export function MarketingPageHeader({
  description,
  eyebrow,
  title,
}: Readonly<{ description: string; eyebrow: string; title: string }>) {
  return (
    <section className="page-hero">
      <div className="site-container page-hero__inner">
        <p className="eyebrow">{eyebrow}</p>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
    </section>
  );
}

export function SectionHeading({
  description,
  eyebrow,
  title,
}: Readonly<{ description?: string; eyebrow: string; title: string }>) {
  return (
    <header className="section-heading">
      <p className="eyebrow">{eyebrow}</p>
      <h2>{title}</h2>
      {description === undefined ? null : <p>{description}</p>}
    </header>
  );
}
