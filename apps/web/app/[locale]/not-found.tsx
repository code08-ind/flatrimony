'use client';

import { useParams } from 'next/navigation';
import { defaultLocale, isLocale, t } from '@flatrimony/i18n';
import { StatusPage } from '../../components/StatusPage';

export default function NotFound() {
  const params = useParams<{ locale?: string }>();
  const locale = isLocale(params.locale ?? '') ? (params.locale as 'en' | 'hi') : defaultLocale;
  return (
    <StatusPage
      locale={locale}
      title={t(locale, 'state.notFoundTitle')}
      body={t(locale, 'state.notFoundBody')}
    />
  );
}
