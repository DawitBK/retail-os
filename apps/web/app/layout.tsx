import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Retail OS', template: '%s · Retail OS' },
  description: 'Point of sale, inventory with weighted-average cost and double-entry accounting.',
  robots: { index: false, follow: false },
};

// A page prepared at build time could not carry the nonce its own scripts need (lib/csp.ts).
export const dynamic = 'force-dynamic';

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
