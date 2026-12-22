'use client';

import { useEffect } from 'react';
import { defaultLocale, t } from '@flatrimony/i18n';
import { reportBrowserError } from '@flatrimony/error-reporting/browser';
import '@flatrimony/design-tokens/tokens.css';
import './globals.css';
import { StatusPage } from '../components/StatusPage';

/** The last resort: the layout itself failed, so this replaces the whole document. */
export default function GlobalError({ error, reset }: { error: Error; reset: () => void }) {
  const locale =
    typeof window !== 'undefined' && window.location.pathname.startsWith('/hi')
      ? 'hi'
      : defaultLocale;
  useEffect(() => reportBrowserError(error), [error]);
  return (
    <html lang={locale}>
      <body>
        <StatusPage
          locale={locale}
          title={t(locale, 'state.errorTitle')}
          body={t(locale, 'state.errorBody')}
        >
          <button type="button" className="btn btn-primary" onClick={reset}>
            {t(locale, 'state.retry')}
          </button>
        </StatusPage>
      </body>
    </html>
  );
}
