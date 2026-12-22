import { headers } from 'next/headers';
import { defaultLocale, t } from '@flatrimony/i18n';
import '@flatrimony/design-tokens/tokens.css';
import './globals.css';
import { StatusPage } from '../components/StatusPage';

/** An address outside the two languages (/xyz): no layout above it has an <html> element. */
export default async function NotFound() {
  // Rendered per request, so its scripts get the page's nonce (proxy.ts).
  await headers();
  return (
    <html lang={defaultLocale}>
      <body>
        <StatusPage
          locale={defaultLocale}
          title={t(defaultLocale, 'state.notFoundTitle')}
          body={t(defaultLocale, 'state.notFoundBody')}
        />
      </body>
    </html>
  );
}
