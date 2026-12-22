'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  defaultMode,
  hintAction,
  modesFor,
  showMapToggle,
  type SwipeProblem,
  type SwipeTarget,
} from '@flatrimony/client';
import type { MessageKey } from '@flatrimony/i18n';
import type {
  DeckCard as Card,
  DiscoveryMode,
  EmptyHint,
  Me,
  SwipeResponse,
} from '@flatrimony/shared';
import { useConfig, useT } from '../../lib/client/app-context';
import {
  commuteZoneStatus,
  dailyLikeLimit,
  fetchHints,
  takePendingLimit,
  takePendingMatch,
} from '../../lib/client/discover';
import { useMe } from '../../lib/client/me';
import { saveMe } from '../../lib/client/onboarding';
import { useDeck } from '../../lib/client/useDeck';
import { MemberShell } from '../member/MemberShell';
import { Button, Notice } from '../ui';
import { DeckCard, profileHref } from './DeckCard';
import { DiscoverMap } from './DiscoverMap';
import { EmptyDeck, LimitDialog, MatchDialog, SuperLikeDialog } from './Dialogs';

type ViewKind = 'deck' | 'list' | 'map';

/** The Discover page: the member's pages frame around Discover. */
export function DiscoverScreen() {
  return <MemberShell>{(me) => <Discover me={me} />}</MemberShell>;
}

/**
 * Discover on the website (T4.6; FR-DISC-01, 04, 06, 08, 11, 12; design W02): the deck (one card,
 * Pass and Like buttons, ← and → on the keyboard) or the list (the same ranking), rooms or people
 * for members looking for a room, people for owners. The same API and rules as the Android app.
 */
export function Discover({ me }: { me: Me }) {
  const { t, locale } = useT();
  const { set } = useMe();
  const router = useRouter();
  const modes = modesFor(me.intent);
  const [mode, setMode] = useState<DiscoveryMode>(defaultMode(me.intent));
  const { webMapKey } = useConfig();
  const [chosenView, setView] = useState<ViewKind>('deck');
  // The map is off unless the founder set a key (WEB_MAP_ENABLED) and is for rooms only.
  const mapOn = showMapToggle(webMapKey !== '', mode);
  const view: ViewKind = chosenView === 'map' && !mapOn ? 'deck' : chosenView;
  const [matched, setMatched] = useState<{ card: SwipeTarget; answer: SwipeResponse } | null>(null);
  const [likeLimit, setLikeLimit] = useState<number | null>(null);
  const [notice, setNotice] = useState<{ tone: 'info' | 'error'; key: MessageKey } | null>(null);
  const [hints, setHints] = useState<EmptyHint[] | null>(null);
  const [applying, setApplying] = useState(false);
  const [superLiking, setSuperLiking] = useState(false);
  const movePass = me.entitlements.movePass.active;

  // Editing the profile is only in the Android app for now.
  const appOnly = () => setNotice({ tone: 'info', key: 'web.member.appOnly' });
  const verify = () => router.push(`/${locale}/verify`);

  const handlers = useMemo(
    () => ({
      matched: (_card: Card, answer: SwipeResponse) => setMatched({ card: _card, answer }),
      problem: (_card: Card, problem: SwipeProblem) => {
        if (problem.kind === 'limit') void dailyLikeLimit().then(setLikeLimit);
        else if (problem.kind === 'verify') router.push(`/${locale}/verify`);
        else if (problem.kind === 'profile') setNotice({ tone: 'info', key: 'web.member.appOnly' });
        else if (problem.kind === 'retry') setNotice({ tone: 'error', key: problem.message });
      },
    }),
    [router, locale],
  );
  const deck = useDeck(mode, locale, handlers);

  // Back from a profile: show the match or the limit that happened there.
  useEffect(() => {
    const made = takePendingMatch();
    if (made) setMatched(made);
    if (takePendingLimit()) void dailyLikeLimit().then(setLikeLimit);
  }, []);

  const empty = deck.status === 'ready' && deck.cards.length === 0 && !deck.hasMore;

  // A new office's commute zone is drawn in the background (T2.9): until it is, the deck can be
  // empty for that reason alone. Say so, check every 5 s (up to 10 minutes) and reload once drawn.
  const [zoneDrawing, setZoneDrawing] = useState(false);
  const reload = useRef(deck.reload);
  reload.current = deck.reload;
  useEffect(() => {
    if (!empty) {
      setZoneDrawing(false);
      return;
    }
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    let waited = false;
    const check = async () => {
      const status = await commuteZoneStatus();
      if (!live) return;
      if (status === 'computing' && tries++ < 120) {
        waited = true;
        setZoneDrawing(true);
        timer = setTimeout(() => void check(), 5000);
        return;
      }
      setZoneDrawing(false);
      if (waited && status === 'ready') void reload.current();
    };
    void check();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [empty, mode]);

  // Hints only when the deck is empty (FR-DISC-11).
  useEffect(() => {
    if (!empty) return;
    let live = true;
    void fetchHints(mode, locale).then((h) => live && setHints(h?.hints ?? []));
    return () => {
      live = false;
    };
  }, [empty, mode, locale]);

  const top = deck.cards[0];
  const answer = (action: 'like' | 'pass') => {
    if (!top) return;
    setNotice(null);
    if (action === 'like' && top.locked) return verify();
    void deck.swipe(top, action);
  };

  // ← pass, → like, while nothing else has the keyboard (a field, a dialog, a link or button).
  const answerRef = useRef(answer);
  answerRef.current = answer;
  const keysOn = view === 'deck' && !matched && likeLimit === null && !superLiking;
  useEffect(() => {
    if (!keysOn) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest('input, textarea, select, dialog, [contenteditable="true"]')) return;
      if (e.key === 'ArrowLeft') answerRef.current('pass');
      else if (e.key === 'ArrowRight') answerRef.current('like');
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [keysOn]);

  const applyHint = async (hint: EmptyHint) => {
    const action = hintAction(hint, me.preferences);
    if (action.kind === 'verify') return verify();
    if (action.kind === 'profile' || action.kind === 'areas') return appOnly();
    if (action.kind !== 'preferences') return;
    setApplying(true);
    const saved = await saveMe('/me/preferences', 'PUT', action.preferences, locale);
    setApplying(false);
    if (!saved.ok) return setNotice({ tone: 'error', key: saved.error });
    set(saved.me, saved.etag);
    setHints(null);
    setNotice({ tone: 'info', key: 'discover.empty.applied' });
    void deck.reload();
  };

  let body: React.ReactNode;
  if (view === 'map') body = <DiscoverMap />;
  else if (deck.status === 'loading' && deck.cards.length === 0)
    body = (
      <p className="muted" role="status">
        {t('state.loading')}
      </p>
    );
  else if (deck.status === 'error')
    body = (
      <div className="stack">
        <Notice tone="error">{t(deck.error ?? 'discover.errors.load')}</Notice>
        <Button variant="secondary" onClick={() => void deck.reload()}>
          {t('discover.errors.retry')}
        </Button>
      </div>
    );
  else if (empty)
    body = zoneDrawing ? (
      <section className="empty-deck" data-testid="deck-zone-drawing" aria-busy="true">
        <h2>{t('discover.empty.zoneTitle')}</h2>
        <p className="muted">{t('discover.empty.zoneBody')}</p>
      </section>
    ) : (
      <EmptyDeck hints={hints} busy={applying} onHint={(h) => void applyHint(h)} />
    );
  else if (view === 'list')
    body = (
      <div className="stack">
        <ul className="deck-list" data-testid="discover-list">
          {deck.cards.map((c) => (
            <li key={`${c.person.id}|${c.listing?.id ?? ''}`}>
              <DeckCard card={c} compact onVerify={c.locked ? verify : undefined} />
            </li>
          ))}
        </ul>
        {deck.hasMore ? (
          <Button variant="secondary" onClick={deck.loadMore} testId="discover-more">
            {t('web.member.showMore')}
          </Button>
        ) : null}
      </div>
    );
  else if (top)
    body = (
      <div className="deck">
        <DeckCard card={top} onVerify={top.locked ? verify : undefined} />
        <div className="deck-actions">
          {movePass ? (
            <button
              type="button"
              className="round round-small"
              aria-label={t('discover.actions.rewindLabel')}
              data-testid="deck-rewind"
              onClick={() =>
                void deck
                  .rewind()
                  .then((ok) => !ok && setNotice({ tone: 'info', key: 'discover.rewind.nothing' }))
              }
            >
              <span aria-hidden="true">↺</span>
            </button>
          ) : null}
          <button
            type="button"
            className="round round-pass"
            aria-label={t('discover.actions.passLabel', { name: top.person.displayName })}
            data-testid="deck-pass"
            onClick={() => answer('pass')}
          >
            <span aria-hidden="true">✕</span>
          </button>
          <button
            type="button"
            className="round round-like"
            aria-label={t('discover.actions.likeLabel', { name: top.person.displayName })}
            data-testid="deck-like"
            onClick={() => answer('like')}
          >
            <span aria-hidden="true">♥</span>
          </button>
          {movePass ? (
            <button
              type="button"
              className="round round-small"
              aria-label={t('discover.actions.superLikeLabel', { name: top.person.displayName })}
              data-testid="deck-super-like"
              onClick={() => setSuperLiking(true)}
            >
              <span aria-hidden="true">★</span>
            </button>
          ) : null}
        </div>
        <p className="muted small center">{t('web.member.keys')}</p>
        <Link className="btn btn-text" href={profileHref(locale, top)} data-testid="deck-open">
          {t('discover.card.openDetails', { name: top.person.displayName })}
        </Link>
      </div>
    );

  return (
    <div className="discover">
      <div className="discover-head">
        <h1>{t('tabs.discover')}</h1>
        <Segmented
          legend={t('discover.views.viewLabel')}
          value={view}
          onChange={setView}
          options={[
            { value: 'deck', label: t('discover.views.deck') },
            { value: 'list', label: t('discover.views.list') },
            ...(mapOn ? [{ value: 'map' as const, label: t('discover.views.map') }] : []),
          ]}
        />
      </div>
      {modes.length > 1 ? (
        <Segmented
          legend={t('discover.views.switchLabel')}
          value={mode}
          onChange={(m) => {
            setHints(null);
            setMode(m);
          }}
          options={modes.map((m) => ({ value: m, label: t(`discover.views.${m}`) }))}
        />
      ) : null}
      {notice ? <Notice tone={notice.tone}>{t(notice.key)}</Notice> : null}
      {body}
      <MatchDialog
        card={matched?.card ?? null}
        answer={matched?.answer ?? null}
        verified={me.isIdentityVerified}
        onClose={() => setMatched(null)}
        onVerify={() => {
          setMatched(null);
          verify();
        }}
        onSayHi={() => {
          const id = matched?.answer.match?.id;
          setMatched(null);
          router.push(id ? `/${locale}/chat/${id}` : `/${locale}/rishtas`);
        }}
      />
      <SuperLikeDialog
        open={superLiking}
        name={top?.person.displayName ?? ''}
        onClose={() => setSuperLiking(false)}
        onSend={(note) => {
          setSuperLiking(false);
          if (top) {
            setNotice(null);
            void deck.swipe(top, 'super_like', note);
          }
        }}
      />
      <LimitDialog
        open={likeLimit !== null}
        limit={likeLimit ?? 0}
        onClose={() => setLikeLimit(null)}
      />
    </div>
  );
}

/** Two or three choices as a segmented control (native radios). */
function Segmented<T extends string>({
  legend,
  value,
  onChange,
  options,
}: {
  legend: string;
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string }[];
}) {
  return (
    <fieldset className="segmented">
      <legend className="visually-hidden">{legend}</legend>
      {options.map((o) => (
        <label key={o.value}>
          <input
            type="radio"
            name={legend}
            checked={value === o.value}
            onChange={() => onChange(o.value)}
          />
          <span>{o.label}</span>
        </label>
      ))}
    </fieldset>
  );
}
