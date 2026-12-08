import Link from 'next/link';
import { getMessage, t, type Locale, type MessageKey } from '@flatrimony/i18n';
import { WAITLIST_BUDGETS, WAITLIST_PERSONAS } from '@flatrimony/shared';
import { WaitlistForm, type WaitlistCopy } from './WaitlistForm';
import '../../app/landing.css';

/**
 * The landing page with the waitlist (W01; T0.4). Copy follows the design without its invented
 * details (statistics, metro lines, a "founding cohort" promise, a stock photo of a person: docs/09
 * #5, #6); the match card is a labelled example drawn in CSS. Areas come from the API's reference
 * data; without it the form offers "somewhere else" only.
 */
export function Landing({
  locale,
  areas,
}: {
  locale: Locale;
  areas: { slug: string; name: string; city: string }[];
}) {
  const m = (key: string) => getMessage(locale, `landing.${key}` as MessageKey);
  const other: Locale = locale === 'en' ? 'hi' : 'en';
  const copy: WaitlistCopy = {
    ...Object.fromEntries(
      [
        'persona',
        'area',
        'areaChoose',
        'areaOther',
        'budget',
        'budgetChoose',
        'contact',
        'contactPlaceholder',
        'contactInvalid',
        'personaRequired',
        'submit',
        'sending',
        'notice',
        'successTitle',
        'successBody',
        'rateLimited',
        'failed',
        'website',
        'optional',
      ].map((k) => [k, m(`form.${k}`)]),
    ),
    personas: Object.fromEntries(WAITLIST_PERSONAS.map((p) => [p, m(`form.personas.${p}`)])),
    budgets: Object.fromEntries(WAITLIST_BUDGETS.map((b) => [b, m(`form.budgets.${b}`)])),
  } as WaitlistCopy;

  // Areas under their city (the city names the onboarding uses), cities in first-seen order.
  const byCity = new Map<string, { slug: string; name: string }[]>();
  for (const a of areas) byCity.set(a.city, [...(byCity.get(a.city) ?? []), a]);
  const groups = [...byCity].map(([city, list]) => ({
    city: getMessage(locale, `onboarding.commute.cities.${city}` as MessageKey),
    areas: list,
  }));

  const why = ['digilocker', 'video', 'brokers', 'commute', 'women', 'safety'] as const;
  // Verified before chat (spec §2.1): DigiLocker first.
  const steps = ['verify', 'chat', 'meet'] as const;

  return (
    <div className="landing">
      <header className="landing-header">
        <Link href={`/${locale}`} className="landing-logo">
          <span className="landing-logo-mark" aria-hidden="true">
            F
          </span>
          {t(locale, 'app.name')}
        </Link>
        <nav aria-label={m('nav.label')} className="landing-nav">
          <a href="#how">{m('nav.how')}</a>
          <a href="#why">{m('nav.why')}</a>
        </nav>
        <div className="landing-actions">
          <Link href={`/${other}`} hrefLang={other} lang={other} className="landing-lang">
            {m('nav.language')}
          </Link>
          <Link href={`/${locale}/sign-in`} className="landing-signin" data-testid="get-started">
            {t(locale, 'web.getStarted')}
          </Link>
          <a href="#waitlist" className="pill primary landing-join">
            {m('nav.join')}
          </a>
        </div>
      </header>

      <main>
        <section className="landing-hero">
          <div className="landing-hero-text">
            <p className="landing-badge">
              <span aria-hidden="true" className="landing-dot" />
              {m('badge')}
            </p>
            <h1>
              {m('titleStart')} <span className="landing-accent">{m('titleEnd')}</span>
            </h1>
            <p className="landing-lead">
              {m('lead')} <strong>{m('notDating')}</strong>
            </p>
            <p className="landing-ctas">
              <a href="#waitlist" className="pill primary">
                {m('ctaJoin')}
              </a>
              <a href="#how" className="pill secondary">
                {m('ctaHow')}
              </a>
            </p>
            <ul className="landing-trust" aria-label={m('trust.label')}>
              <li>{m('trust.digilocker')}</li>
              <li>{m('trust.brokerFree')}</li>
              <li>{m('trust.womenOnly')}</li>
            </ul>
          </div>

          <figure className="landing-sample" aria-label={m('sample.label')}>
            <div className="sample-score">
              <span>{m('sample.matchScore')}</span>
              <strong>{t(locale, 'landing.sample.match', { percent: 94 })}</strong>
            </div>
            <div className="sample-card">
              <div className="sample-top">
                <span className="sample-chip">{m('sample.verified')}</span>
              </div>
              <div className="sample-body">
                <p className="sample-name">{m('sample.name')}</p>
                <p className="sample-rent">{m('sample.rent')}</p>
                <ul>
                  <li>{m('sample.sleep')}</li>
                  <li>{m('sample.clean')}</li>
                  <li>{m('sample.commute')}</li>
                </ul>
              </div>
            </div>
            <figcaption className="sample-caption">{m('sample.example')}</figcaption>
          </figure>
        </section>

        <section className="landing-section" aria-labelledby="vs-title">
          <h2 id="vs-title">{m('vs.title')}</h2>
          <p className="landing-section-lead">{m('vs.lead')}</p>
          <div className="vs-grid">
            {(['sleep', 'kitchen'] as const).map((k) => (
              <div className="vs-card" key={k}>
                <h3>{m(`vs.${k}`)}</h3>
                <div className="vs-pair">
                  <p className="vs-you">
                    <span>{m('vs.you')}</span>
                    {m(`vs.${k}You`)}
                  </p>
                  <p className="vs-them">
                    <span>{m('vs.them')}</span>
                    {m(`vs.${k}Them`)}
                  </p>
                </div>
              </div>
            ))}
          </div>
          <p className="landing-note">{m('vs.note')}</p>
        </section>

        <section id="how" className="landing-section landing-band" aria-labelledby="how-title">
          <h2 id="how-title">{m('steps.title')}</h2>
          <p className="landing-section-lead">{m('steps.lead')}</p>
          <ol className="steps-grid">
            {steps.map((s, i) => (
              <li className="step-card" key={s}>
                <span className="step-number">
                  {t(locale, 'landing.steps.step', { number: String(i + 1).padStart(2, '0') })}
                </span>
                <h3>{m(`steps.${s}Title`)}</h3>
                <p>{m(`steps.${s}Body`)}</p>
              </li>
            ))}
          </ol>
        </section>

        <section id="why" className="landing-section" aria-labelledby="why-title">
          <h2 id="why-title">{m('why.title')}</h2>
          <ul className="why-grid">
            {why.map((w) => (
              <li className="why-card" key={w}>
                <h3>{m(`why.${w}Title`)}</h3>
                <p>{m(`why.${w}Body`)}</p>
              </li>
            ))}
          </ul>
        </section>

        <section id="waitlist" className="landing-waitlist" aria-labelledby="waitlist-title">
          <h2 id="waitlist-title">{m('form.title')}</h2>
          <p className="landing-section-lead">{m('form.lead')}</p>
          <div className="waitlist-card">
            <WaitlistForm locale={locale} areas={groups} copy={copy} />
          </div>
        </section>
      </main>

      <footer className="landing-footer">
        <div>
          <p className="landing-logo">{t(locale, 'app.name')}</p>
          <p className="muted-small">{m('footer.about')}</p>
          <p className="muted-small">{m('footer.emergency')}</p>
        </div>
        <nav aria-label={m('footer.legal')}>
          <p className="landing-footer-title">{m('footer.legal')}</p>
          <ul>
            {(['terms', 'privacy', 'community-standards', 'tenancy-guidelines'] as const).map(
              (p) => (
                <li key={p}>
                  <Link href={`/${locale}/${p}`}>{t(locale, `web.legalPage.titles.${p}`)}</Link>
                </li>
              ),
            )}
          </ul>
        </nav>
      </footer>
    </div>
  );
}
