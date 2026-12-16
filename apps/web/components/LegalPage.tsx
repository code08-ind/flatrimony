import type { Metadata } from 'next';
import Link from 'next/link';
import { Fragment, type ReactNode } from 'react';
import { isLocale, t, type Locale } from '@flatrimony/i18n';
import {
  LEGAL_PAGES,
  localHref,
  publishedLegal,
  type Block,
  type Inline,
  type LegalPageId,
} from '../lib/legal';
import '../app/legal.css';

export { LEGAL_PAGES, type LegalPageId };

const title = (page: LegalPageId, locale: Locale) => t(locale, `web.legalPage.titles.${page}`);

export function legalMetadata(page: LegalPageId) {
  return async ({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> => {
    const { locale } = await params;
    if (!isLocale(locale)) return {};
    return {
      title: `${title(page, locale)} · ${t(locale, 'app.name')}`,
      alternates: { languages: { en: `/en/${page}`, hi: `/hi/${page}` } },
    };
  };
}

function Inlines({ v, locale }: { v: Inline[]; locale: Locale }): ReactNode {
  return v.map((n, i) =>
    n.t === 'text' ? (
      <Fragment key={i}>{n.v}</Fragment>
    ) : n.t === 'strong' ? (
      <strong key={i}>
        <Inlines v={n.v} locale={locale} />
      </strong>
    ) : n.href.startsWith('/') ? (
      <Link key={i} href={localHref(n.href, locale)}>
        <Inlines v={n.v} locale={locale} />
      </Link>
    ) : (
      <a key={i} href={n.href} rel="noopener noreferrer" target="_blank">
        <Inlines v={n.v} locale={locale} />
      </a>
    ),
  );
}

function Blocks({ blocks, locale }: { blocks: Block[]; locale: Locale }) {
  return blocks.map((b, i) => {
    switch (b.t) {
      case 'h2':
        return (
          <h2 key={i}>
            <Inlines v={b.v} locale={locale} />
          </h2>
        );
      case 'h3':
        return (
          <h3 key={i}>
            <Inlines v={b.v} locale={locale} />
          </h3>
        );
      case 'p':
        return (
          <p key={i}>
            {b.lines.map((line, j) => (
              <Fragment key={j}>
                {j > 0 ? <br /> : null}
                <Inlines v={line} locale={locale} />
              </Fragment>
            ))}
          </p>
        );
      case 'ul':
        return (
          <ul key={i}>
            {b.items.map((item, j) => (
              <li key={j}>
                <Inlines v={item.v} locale={locale} />
                {item.sub.length > 0 ? (
                  <ul>
                    {item.sub.map((sub, k) => (
                      <li key={k}>
                        <Inlines v={sub} locale={locale} />
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        );
      case 'table':
        return (
          <div key={i} className="legal-table" role="region" tabIndex={0}>
            <table>
              <thead>
                <tr>
                  {b.head.map((c, j) => (
                    <th key={j} scope="col">
                      <Inlines v={c} locale={locale} />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {b.rows.map((row, j) => (
                  <tr key={j}>
                    {row.map((c, k) => (
                      <td key={k}>
                        <Inlines v={c} locale={locale} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
    }
  });
}

/**
 * Terms, Privacy Policy, Community Standards, Tenancy Guidelines, Refund Policy and Grievance
 * Redressal (W07–W10 and the PRD's refund and grievance pages). The text (content/legal/policies)
 * was reviewed against Indian law (docs/07 T0.15); a page shows it once every company detail is
 * filled in (lib/legal.ts), and until then a "being prepared" note. The 112 note is always there.
 */
export function LegalPage({ page, locale }: { page: LegalPageId; locale: Locale }) {
  const other: Locale = locale === 'en' ? 'hi' : 'en';
  const doc = publishedLegal(page, locale);
  return (
    <main className="legal">
      <div className="legal-top">
        <nav className="legal-crumbs" aria-label={t(locale, 'web.legalPage.breadcrumb')}>
          <ol>
            <li>
              <Link href={`/${locale}`}>{t(locale, 'web.legalPage.home')}</Link>
            </li>
            <li>{t(locale, 'web.legalPage.legal')}</li>
            <li aria-current="page">{title(page, locale)}</li>
          </ol>
        </nav>
        <Link className="legal-lang" href={`/${other}/${page}`} hrefLang={other} lang={other}>
          {t(locale, 'web.legalPage.otherLanguage')}
        </Link>
      </div>
      <h1>{title(page, locale)}</h1>
      {doc?.meta ? (
        <p className="legal-meta">
          <Inlines v={doc.meta} locale={locale} />
        </p>
      ) : null}
      {doc ? null : (
        <p className="legal-note" role="note">
          {t(locale, 'web.legalPage.preparing')}
        </p>
      )}
      <aside className="legal-emergency" aria-label={t(locale, 'web.legalPage.emergencyTitle')}>
        <p className="legal-emergency-title">{t(locale, 'web.legalPage.emergencyTitle')}</p>
        <p>{t(locale, 'web.legalPage.emergency', { number: '112' })}</p>
      </aside>
      {doc ? (
        <article className="legal-body">
          <Blocks blocks={doc.blocks} locale={locale} />
        </article>
      ) : null}
      <nav className="legal-links" aria-label={t(locale, 'web.legalPage.legal')}>
        <ul>
          {LEGAL_PAGES.filter((p) => p !== page).map((p) => (
            <li key={p}>
              <Link href={`/${locale}/${p}`}>{title(p, locale)}</Link>
            </li>
          ))}
        </ul>
      </nav>
    </main>
  );
}
