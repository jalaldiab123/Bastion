import type { Metadata } from 'next';
import type { ReactNode } from 'react';

import '@bastion/ui/styles.css';
import './styles.css';
import './premium.css';

export const metadata: Metadata = {
  description: 'Bastion private control plane for enterprise AI agents.',
  title: {
    default: 'Bastion Control Plane',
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
