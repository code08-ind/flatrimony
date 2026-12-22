'use client';

import { useEffect } from 'react';
import { useParams } from 'next/navigation';
import { defaultLocale, isLocale, t } from '@flatrimony/i18n';
import { reportBrowserError } from '@flatrimony/error-reporting/browser';
import { StatusPage } from '../../components/StatusPage';

/** A page that failed while rendering: say so, offer another try, and report it. */
export default function ErrorPage({ error, reset }: { error: Error; reset: () => void }) {
  const params = useParams<{ locale?: string }>();
  const locale = isLocale(params.locale ?? '') ? (params.locale as 'en' | 'hi') : defaultLocale;
  useEffect(() => reportBrowserError(error), [error]);
  return (
    <StatusPage
      locale={locale}
      title={t(locale, 'state.errorTitle')}
      body={t(locale, 'state.errorBody')}
    >
      <button type="button" className="btn btn-primary" onClick={reset}>
        {t(locale, 'state.retry')}
      </button>
    </StatusPage>
  );
}
