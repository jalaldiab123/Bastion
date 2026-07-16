import type { Metadata } from 'next';
import type { ReactNode } from 'react';

import '@bastion/ui/styles.css';
import './marketing.css';
import './premium.css';

export const metadata: Metadata = {
  description: 'Enterprise infrastructure for operating AI agents safely.',
  title: {
    default: 'Bastion — Control infrastructure for AI agents',
    template: '%s — Bastion',
  },
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
