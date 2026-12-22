import Link from 'next/link';
import { getMessage, t, type Locale, type MessageKey } from '@flatrimony/i18n';
import { WAITLIST_BUDGETS, WAITLIST_PERSONAS } from '@flatrimony/shared';
import { Icon, Logo, type IconName } from './icons';
import { LandingMotion } from './LandingMotion';
import { WaitlistForm, type WaitlistCopy } from './WaitlistForm';
import '../../app/landing.css';

/**
 * The landing page with the waitlist, laid out as the design (W01; T0.4). Its wording follows the
 * design except where the design is not true of the product (founder decision, 9 Dec 2026):
 * DigiLocker comes before chat; no early-access promise; no claims about metro lines or sound in
 * walkthroughs (they are recorded without it); a drawn card instead of the unlicensed photo
 * (T0.13); no placeholder grievance officer or year. The women-only icon is purple: Rishta pink
 * is for likes only. Areas (the form and the footer's hubs) come from the API's reference data.
 */
export function Landing({
  locale,
  areas,
}: {
  locale: Locale;
  areas: { slug: string; name: string; city: string }[];
}) {
  const m = (key: string) => getMessage(locale, `landing.${key}` as MessageKey);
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

  // Verified before chat (spec §2.1): DigiLocker first.
  const steps: { key: string; icon: IconName; tone: string }[] = [
    { key: 'verify', icon: 'shieldCheck', tone: 'green' },
    { key: 'chat', icon: 'chats', tone: 'purple' },
    { key: 'meet', icon: 'coffee', tone: 'lime' },
  ];
  const why: { key: string; icon: IconName; tone: string }[] = [
    { key: 'digilocker', icon: 'idBadge', tone: 'purple' },
    { key: 'video', icon: 'video', tone: 'purple' },
    { key: 'brokers', icon: 'rupee', tone: 'green' },
    { key: 'commute', icon: 'train', tone: 'purple' },
    { key: 'women', icon: 'lockKey', tone: 'purple' },
    { key: 'safety', icon: 'handshake', tone: 'purple' },
  ];
  const vs = [
    { key: 'sleep', icon: 'moonStars' as IconName },
    { key: 'kitchen', icon: 'sparkle' as IconName },
  ];

  return (
    <div className="landing">
      <LandingMotion />
      <header className="lp-header">
        <div className="lp-wrap lp-header-row">
          <Link href={`/${locale}`} className="lp-brand">
            <Logo size={40} />
            <span>{t(locale, 'app.name')}</span>
          </Link>
          <nav aria-label={m('nav.label')} className="lp-nav">
            <a href="#how-it-works">{m('nav.how')}</a>
            <a href="#safety">{m('nav.safety')}</a>
            <a href="#why-different">{m('nav.owners')}</a>
            <a href="#waitlist-section">{m('nav.areas')}</a>
          </nav>
          <div className="lp-actions">
            <Link href={`/${locale}/sign-in`} className="lp-signin" data-testid="get-started">
              {t(locale, 'web.getStarted')}
            </Link>
            <nav className="lp-lang" aria-label={m('nav.languages')}>
              <Link
                href="/en"
                hrefLang="en"
                lang="en"
                aria-current={locale === 'en' ? 'page' : undefined}
              >
                EN
              </Link>
              <span aria-hidden="true">|</span>
              <Link
                href="/hi"
                hrefLang="hi"
                lang="hi"
                aria-current={locale === 'hi' ? 'page' : undefined}
              >
                हिन्दी
              </Link>
            </nav>
            <a href="#waitlist-section" className="lp-btn lp-btn-sm">
              {m('nav.join')}
            </a>
          </div>
        </div>
      </header>

      <main>
        <div className="lp-cream">
          <section className="lp-wrap lp-hero">
            <div className="lp-hero-text">
              <p className="lp-badge">
                <span className="lp-dot" aria-hidden="true" />
                {m('badge')}
              </p>
              <h1>
                {m('titleStart')}
                <br />
                <span className="lp-accent">
                  {m('titleEnd')}
                  <svg viewBox="0 0 200 12" preserveAspectRatio="none" aria-hidden="true">
                    <path d="M2 9.5C65 2.5 135 3 198 8.5" />
                  </svg>
                </span>
              </h1>
              <p className="lp-lead">
                {m('lead')} <strong>{m('notDating')}</strong>
              </p>
              <p className="lp-ctas">
                <a href="#waitlist-section" className="lp-btn lp-btn-lg">
                  <span>{m('ctaJoin')}</span>
                  <Icon name="arrowRight" size={18} />
                </a>
                <a href="#how-it-works" className="lp-btn-outline">
                  <Icon name="playCircle" size={22} />
                  <span>{m('ctaHow')}</span>
                </a>
              </p>
              <ul className="lp-trust" aria-label={m('trust.label')}>
                <li className="lp-tone-green">
                  <Icon name="shieldCheck" />
                  {m('trust.digilocker')}
                </li>
                <li className="lp-tone-purple">
                  <Icon name="prohibit" />
                  {m('trust.brokerFree')}
                </li>
                <li className="lp-tone-purple">
                  <Icon name="users" />
                  {m('trust.womenOnly')}
                </li>
              </ul>
            </div>

            <figure className="lp-phone-wrap" aria-label={m('sample.label')}>
              <div className="lp-phone-stack">
                <div className="lp-phone">
                  <div className="lp-photo">
                    <div className="lp-photo-scrim" />
                    <div className="lp-photo-top">
                      <span className="lp-chip-lime">
                        <Icon name="lightning" size={14} />
                        {t(locale, 'landing.sample.match', { percent: 94 })}
                      </span>
                      <span className="lp-chip-green">
                        <Icon name="checkCircle" size={14} />
                        {m('sample.verified')}
                      </span>
                    </div>
                    <div className="lp-photo-bottom">
                      <div className="lp-photo-row">
                        <div>
                          <p className="lp-photo-name">{m('sample.name')}</p>
                          <p className="lp-photo-role">{m('sample.role')}</p>
                        </div>
                        <p className="lp-photo-rent">{m('sample.rent')}</p>
                      </div>
                      <ul className="lp-photo-tags">
                        <li>{m('sample.sleep')}</li>
                        <li>{m('sample.clean')}</li>
                        <li>{m('sample.commute')}</li>
                      </ul>
                    </div>
                  </div>
                </div>
                <div className="lp-score" aria-hidden="true">
                  <span>{m('sample.matchScore')}</span>
                  <strong>94%</strong>
                  <em>✦ {m('sample.harmony')}</em>
                </div>
              </div>
            </figure>
          </section>
        </div>

        <section className="lp-section lp-white" aria-labelledby="vs-title">
          <div className="lp-wrap">
            <div className="lp-heading" data-reveal>
              <h2 id="vs-title">{m('vs.title')}</h2>
              <p>{m('vs.lead')}</p>
            </div>
            <div className="lp-vs-grid">
              {vs.map(({ key, icon }) => (
                <div className="lp-vs-card" key={key} data-reveal>
                  <div className="lp-vs-head">
                    <h3>{m(`vs.${key}.title`)}</h3>
                    <span className="lp-tone-purple">
                      <Icon name={icon} />
                    </span>
                  </div>
                  <div className="lp-vs-pair">
                    <div className={`lp-vs-a lp-vs-a-${key}`}>
                      <div>
                        <p className="lp-vs-title">{m(`vs.${key}.aTitle`)}</p>
                        <p className="lp-vs-body">{m(`vs.${key}.aBody`)}</p>
                      </div>
                      <span className="lp-vs-tag">{m(`vs.${key}.aTag`)}</span>
                    </div>
                    <div className={`lp-vs-b lp-vs-b-${key}`}>
                      <div>
                        <p className="lp-vs-title">{m(`vs.${key}.bTitle`)}</p>
                        <p className="lp-vs-body">{m(`vs.${key}.bBody`)}</p>
                      </div>
                      <span className="lp-vs-tag">{m(`vs.${key}.bTag`)}</span>
                    </div>
                  </div>
                  <div className="lp-vs-foot">
                    <span>{m(`vs.${key}.footLabel`)}</span>
                    <span className={`lp-vs-value lp-vs-value-${key}`}>
                      {m(`vs.${key}.footValue`)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section id="safety" className="lp-section lp-cream" aria-labelledby="how-title">
          <span id="how-it-works" className="lp-anchor" />
          <div className="lp-wrap">
            <div className="lp-heading" data-reveal>
              <h2 id="how-title">{m('steps.title')}</h2>
              <p>{m('steps.lead')}</p>
            </div>
            <ol className="lp-steps">
              {steps.map(({ key, icon, tone }, i) => (
                <li className={`lp-step lp-step-${tone}`} key={key} data-reveal>
                  <span className="lp-step-icon">
                    <Icon name={icon} />
                  </span>
                  <span className="lp-step-label">
                    {t(locale, 'landing.steps.step', { number: String(i + 1).padStart(2, '0') })}
                  </span>
                  <h3>{m(`steps.${key}Title`)}</h3>
                  <p>{m(`steps.${key}Body`)}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section id="why-different" className="lp-section lp-white" aria-labelledby="why-title">
          <div className="lp-wrap">
            <div className="lp-heading" data-reveal>
              <h2 id="why-title">{m('why.title')}</h2>
              <p>{m('why.lead')}</p>
            </div>
            <ul className="lp-why">
              {why.map(({ key, icon, tone }) => (
                <li className="lp-why-card" key={key} data-reveal>
                  <span className={`lp-why-icon lp-tone-${tone}`}>
                    <Icon name={icon} size={30} />
                  </span>
                  <h3>{m(`why.${key}Title`)}</h3>
                  <p>{m(`why.${key}Body`)}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section id="waitlist-section" className="lp-waitlist" aria-labelledby="waitlist-title">
          <div className="lp-waitlist-inner">
            <h2 id="waitlist-title" data-reveal>
              {m('form.title')}
            </h2>
            <p className="lp-waitlist-lead">{m('form.lead')}</p>
            <div className="lp-form-card" data-reveal>
              <WaitlistForm locale={locale} areas={groups} copy={copy} />
            </div>
          </div>
        </section>
      </main>

      <footer className="lp-footer">
        <div className="lp-wrap">
          <div className="lp-footer-grid" data-reveal>
            <div className="lp-footer-brand">
              <Link href={`/${locale}`} className="lp-brand lp-brand-sm">
                <Logo size={32} />
                <span>{t(locale, 'app.name')}</span>
              </Link>
              <p>{m('footer.about')}</p>
              <span className="lp-chip-green">
                <Icon name="shieldCheck" size={14} />
                {m('footer.badge')}
              </span>
            </div>
            {groups.length ? (
              <div>
                <p className="lp-footer-title">{m('footer.hubs')}</p>
                <ul>
                  {groups.slice(0, 4).map((g) => (
                    <li key={g.city}>
                      {g.areas
                        .slice(0, 2)
                        .map((a) => a.name)
                        .join(' & ')}
                      , {g.city}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <div>
              <p className="lp-footer-title">{m('footer.safety')}</p>
              <ul className="lp-footer-checks">
                {(['digilocker', 'women', 'brokers', 'report'] as const).map((k) => (
                  <li key={k}>
                    <span className="lp-tone-green">
                      <Icon name="check" size={16} />
                    </span>
                    {m(`footer.safetyItems.${k}`)}
                  </li>
                ))}
              </ul>
            </div>
            <nav aria-label={m('footer.legal')}>
              <p className="lp-footer-title">{m('footer.legal')}</p>
              <ul>
                {(
                  [
                    'tenancy-guidelines',
                    'privacy',
                    'terms',
                    'community-standards',
                    'refund-policy',
                    'grievance',
                  ] as const
                ).map((p) => (
                  <li key={p}>
                    <Link href={`/${locale}/${p}`}>{t(locale, `web.legalPage.titles.${p}`)}</Link>
                  </li>
                ))}
                <li>
                  <Link href={`/${locale}/delete-account`}>
                    {t(locale, 'web.deleteAccount.footerLink')}
                  </Link>
                </li>
                <li className="lp-footer-note">{m('footer.emergency')}</li>
              </ul>
            </nav>
          </div>
          <div className="lp-footer-bottom">
            <p>
              {t(locale, 'landing.footer.copyright', { year: String(new Date().getFullYear()) })}
            </p>
            <p>{m('footer.made')}</p>
          </div>
        </div>
      </footer>
    </div>
  );
}
