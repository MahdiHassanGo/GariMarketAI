import type { Metadata } from 'next';
import { headers } from 'next/headers';
import './globals.css';

export const metadata: Metadata = {
  title: 'GariMarket AI — Bangladesh Car Search & Price Comparison',
  description: 'Search Bangladesh car listings, compare the cheapest price against 3-4 close-price models, and import Facebook posts safely.',
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  return (
    <html lang="en" data-csp-nonce={nonce}>
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
