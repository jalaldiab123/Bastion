import { renderToStaticMarkup } from 'react-dom/server';

import { describe, expect, it } from 'vitest';

import { BastionWordmark, EmptyState, PageHeader, StatusBadge } from '../src/index.js';

describe('shared Bastion visual primitives', () => {
  it('renders a text-bearing status badge so meaning does not rely on color', () => {
    const html = renderToStaticMarkup(<StatusBadge status="approval_required" />);
    expect(html).toContain('Approval Required');
    expect(html).toContain('status-badge--pending');
  });

  it('renders semantic headings and a text wordmark', () => {
    const html = renderToStaticMarkup(
      <>
        <BastionWordmark />
        <PageHeader eyebrow="Control" title="Policies" description={<p>Manage policies.</p>} />
        <EmptyState title="No policies">Create one when ready.</EmptyState>
      </>,
    );
    expect(html).toContain('Bastion');
    expect(html).toContain('<h1>Policies</h1>');
    expect(html).toContain('<h2>No policies</h2>');
  });
});
