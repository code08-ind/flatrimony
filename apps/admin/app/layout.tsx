import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { headers } from 'next/headers';
import { Plus_Jakarta_Sans } from 'next/font/google';
import { ConfigProvider } from '../components/context';
import { ErrorReports } from '../components/ErrorReports';
import { publicConfig, webConfig } from '../lib/server/config';
import '@flatrimony/design-tokens/tokens.css';
import './globals.css';

const jakarta = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700', '800'],
  variable: '--font-latin',
  display: 'swap',
});

export const metadata: Metadata = {
  title: { default: 'Flatrimony Admin', template: '%s · Flatrimony Admin' },
  robots: { index: false, follow: false },
};

// Admin UI is English-only: it is used by moderators, not end users (FR-ADM-01).
export default async function RootLayout({ children }: { children: ReactNode }) {
  // Rendered per request: each page gets its CSP nonce (proxy.ts) and the runtime config.
  await headers();
  const config = webConfig();
  const c = publicConfig(config);
  return (
    <html lang="en" className={jakarta.variable}>
      <body>
        <ErrorReports options={config.errorReports} />
        <ConfigProvider config={{ supabaseUrl: c.supabaseUrl, supabaseAnonKey: c.supabaseAnonKey }}>
          {children}
        </ConfigProvider>
      </body>
    </html>
  );
}
