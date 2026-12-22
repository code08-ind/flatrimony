import type { ReactNode } from 'react';
import { t, type Locale } from '@flatrimony/i18n';
import '../app/ui.css';

/** A page that is only a message and what to do next: errors and unknown addresses. */
export function StatusPage({
  locale,
  title,
  body,
  children,
}: {
  locale: Locale;
  title: string;
  body: string;
  children?: ReactNode;
}) {
  return (
    <main className="status-page">
      <h1>{title}</h1>
      <p>{body}</p>
      <div className="status-actions">
        {children}
        {/* A full load, not a client navigation: it also clears a broken page. */}
        <a className={`btn ${children ? 'btn-secondary' : 'btn-primary'}`} href={`/${locale}`}>
          {t(locale, 'state.goHome')}
        </a>
      </div>
    </main>
  );
}
