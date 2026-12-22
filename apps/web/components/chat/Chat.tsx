'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  activeMeetup,
  joinNames,
  blockerNotice,
  MESSAGE_MAX_CHARS,
  type SendProblem,
} from '@flatrimony/client';
import type { MessageKey } from '@flatrimony/i18n';
import type { DecisionState, Me, Meetup, SharingState } from '@flatrimony/shared';
import { useT } from '../../lib/client/app-context';
import {
  cancelMeetup,
  checkInMeetup,
  fetchDecision,
  fetchMeetups,
  fetchSharing,
  proposeMeetup,
  respondMeetup,
  sendDecision,
  share,
  shareRoom,
} from '../../lib/client/chat';
import { fetchContacts, useSafety } from '../../lib/client/safety';
import { useChat } from '../../lib/client/useChat';
import { ConfirmDialog } from '../listing/pieces';
import { MemberShell } from '../member/MemberShell';
import { VideoTourBar } from './VideoTour';
import { Notice } from '../ui';
import { ChatActions, ReportDialog } from './ChatActions';
import { DecisionCard, MeetupCard, MeetupPlanner } from './Meetups';
import { MessageItem, PendingItem } from './Message';
import { Avatar } from './Rishtas';
import { ShareBar } from './ShareBar';

export function ChatScreen({ matchId }: { matchId: string }) {
  return <MemberShell>{(me) => <Chat me={me} matchId={matchId} />}</MemberShell>;
}

/** Icebreaker prompts (FR-CHAT-09), shown while the chat is empty. */
const ICEBREAKERS = [
  'chat.icebreakers.one',
  'chat.icebreakers.two',
  'chat.icebreakers.three',
  'chat.icebreakers.four',
  'chat.icebreakers.five',
] as const;

type Pending =
  | { kind: 'share'; what: 'contact' | 'address' | 'request' }
  | { kind: 'room'; room: { listingId: string; title: string } };

/**
 * A chat on the website (T5.3; FR-CHAT-01, 02, 03, 05, 06, 07, 09; docs/06 §8.9), as on Android:
 * the header (the other member, match %, status, more options), the messages oldest at the top
 * with receipts, warnings and photos, sharing numbers, the flat's address and a room, and the
 * composer (Enter sends, Shift+Enter starts a new line) or why the caller cannot write yet.
 */
export function Chat({ me, matchId }: { me: Me; matchId: string }) {
  const { t, locale } = useT();
  const router = useRouter();
  const [draft, setDraft] = useState('');
  const [notice, setNotice] = useState<MessageKey | null>(null);
  const handlers = useMemo(
    () => ({
      problem: (p: SendProblem) => {
        if (p.kind === 'verify') return router.push(`/${locale}/verify`);
        if (p.kind === 'reload' && p.message !== 'chat.errors.gone') return;
        setNotice(p.message);
      },
    }),
    [router, locale],
  );
  const chat = useChat(matchId, me.id, locale, handlers);
  const match = chat.match;
  const name = match?.other.displayName ?? '';

  // What each member shared: on open, and again when a share note arrives or the match changes.
  const [sharing, setSharing] = useState<SharingState | null>(null);
  const [reported, setReported] = useState<string | null>(null);
  const [sharingBusy, setSharingBusy] = useState(false);
  const [asking, setAsking] = useState<Pending | null>(null);
  const shareNotes = chat.messages.filter((m) => m.kind === 'contact_share').length;
  const sharingSeq = useRef(0);
  useEffect(() => {
    const seq = ++sharingSeq.current;
    void fetchSharing(matchId).then((res) => {
      if (seq === sharingSeq.current && res.ok) setSharing(res.data);
    });
  }, [matchId, shareNotes, match?.status, match?.other.verified]);

  // Pehli Mulaqat (FR-MEET-01..03): the match's meet-ups and "Still interested?", on open and
  // again whenever a meet-up or system note arrives or the match changes.
  const [meetups, setMeetups] = useState<Meetup[]>([]);
  const [decision, setDecision] = useState<DecisionState | null>(null);
  const [planning, setPlanning] = useState(false);
  const [planKey, setPlanKey] = useState(0);
  const [planProblem, setPlanProblem] = useState<MessageKey | null>(null);
  const [meetupBusy, setMeetupBusy] = useState(false);
  // "Share live location" on a meet-up (T5.6; FR-SAFE-02): asks first, naming who gets the link.
  const safety = useSafety();
  const [shareAsk, setShareAsk] = useState<{ meetupId: string; names: string } | null>(null);
  const shareLocation = async (meetupId: string) => {
    const contacts = await fetchContacts();
    if (!contacts.ok) return setNotice('safety.share.error');
    if (contacts.data.data.length === 0) return router.push(`/${locale}/profile/safety`);
    setShareAsk({
      meetupId,
      names: joinNames(
        contacts.data.data.map((c) => c.name),
        locale,
      ),
    });
  };
  // "Suggest another time": the proposal to decline once the new plan is sent (not before).
  const [suggestFor, setSuggestFor] = useState<string | null>(null);
  const openPlanner = (declineFirst: string | null = null) => {
    setPlanProblem(null);
    setSuggestFor(declineFirst);
    setPlanKey((k) => k + 1);
    setPlanning(true);
  };
  const meetupNotes = chat.messages.filter(
    (m) => m.kind === 'meetup' || m.kind === 'system',
  ).length;
  const meetupSeq = useRef(0);
  const loadMeetups = useMemo(
    () => async () => {
      const seq = ++meetupSeq.current;
      const [list, dec] = await Promise.all([fetchMeetups(matchId), fetchDecision(matchId)]);
      if (seq !== meetupSeq.current) return;
      if (list.ok) setMeetups(list.data.data);
      if (dec.ok) setDecision(dec.data);
    },
    [matchId],
  );
  // Read once the match and its first messages are in (not once per step of opening the chat),
  // then again when a meet-up note arrives or the match's status changes.
  const opened = match !== null && chat.status !== 'loading';
  useEffect(() => {
    if (opened) void loadMeetups();
  }, [loadMeetups, opened, meetupNotes, match?.status]);
  const withBusy = async (work: () => Promise<{ ok: boolean; problem?: MessageKey }>) => {
    setMeetupBusy(true);
    try {
      const res = await work();
      void loadMeetups();
      void chat.reload();
      if (!res.ok && res.problem) setNotice(res.problem);
    } catch {
      setNotice('chat.errors.generic');
    } finally {
      setMeetupBusy(false);
    }
  };
  const propose = async (plan: { startsAt: string; placeName: string; isFlatVisit: boolean }) => {
    setMeetupBusy(true);
    try {
      if (suggestFor) {
        const declined = await respondMeetup(suggestFor, false);
        if (!declined.ok) return setPlanProblem(declined.problem);
        setSuggestFor(null);
      }
      const res = await proposeMeetup(matchId, plan);
      if (!res.ok) return setPlanProblem(res.problem);
      setPlanning(false);
      void loadMeetups();
      void chat.reload();
    } finally {
      setMeetupBusy(false);
    }
  };

  const doShare = async (p: Pending) => {
    setAsking(null);
    setSharingBusy(true);
    setNotice(null);
    const seq = ++sharingSeq.current;
    const res =
      p.kind === 'share'
        ? await share(matchId, p.what)
        : await shareRoom(matchId, p.room.listingId);
    setSharingBusy(false);
    if (res.ok) {
      if (seq === sharingSeq.current) setSharing(res.state);
      return;
    }
    handlers.problem(res.problem);
    void chat.reload();
  };

  const confirmWords = (p: Pending): [string, string, string] => {
    if (p.kind === 'room')
      return [
        t('chat.share.room.confirmTitle', { title: p.room.title, name }),
        t('chat.share.room.confirmBody', { name }),
        t('chat.share.room.confirm'),
      ];
    const words: Record<typeof p.what, [MessageKey, MessageKey]> = {
      contact: ['chat.share.confirmNumberTitle', 'chat.share.confirmNumberBody'],
      address: ['chat.share.confirmAddressTitle', 'chat.share.confirmAddressBody'],
      request: sharing?.address.shared
        ? ['chat.share.confirmShowTitle', 'chat.share.confirmShowBody']
        : ['chat.share.confirmRequestTitle', 'chat.share.confirmRequestBody'],
    };
    return [t(words[p.what][0], { name }), t(words[p.what][1], { name }), t('chat.share.confirm')];
  };

  // Oldest at the top; the view follows new messages while the member is at the bottom.
  const list = useRef<HTMLOListElement>(null);
  const atBottom = useRef(true);
  const count = chat.messages.length + chat.pending.length;
  useLayoutEffect(() => {
    const el = list.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [count]);

  const photoInput = useRef<HTMLInputElement>(null);
  const sending = useRef(false);
  const send = () => {
    const body = draft.trim();
    if (!body || sending.current) return;
    sending.current = true;
    setTimeout(() => (sending.current = false), 300);
    setNotice(null);
    setDraft('');
    atBottom.current = true;
    chat.send(body);
  };

  const back = `/${locale}/rishtas`;
  if (chat.status === 'loading' && !match)
    return (
      <p className="muted" role="status">
        {t('state.loading')}
      </p>
    );
  if (chat.status === 'gone' || (chat.status === 'error' && !match))
    return (
      <div className="stack">
        <Link className="back-link" href={back}>
          <span aria-hidden="true">←</span>
          {t('chat.back')}
        </Link>
        <h1>{t(chat.status === 'gone' ? 'chat.errors.gone' : 'chat.loadError')}</h1>
        {chat.status === 'error' ? (
          <button type="button" className="btn btn-secondary" onClick={() => void chat.reload()}>
            {t('chat.retry')}
          </button>
        ) : null}
      </div>
    );

  const blocker = match ? blockerNotice(match.chatBlocker) : null;
  const ordered = [...chat.messages].reverse();
  const pending = [...chat.pending].reverse();

  return (
    <div className="chat">
      <header className="chat-head">
        <Link className="back-link" href={back} aria-label={t('chat.back')}>
          <span aria-hidden="true">←</span>
        </Link>
        {match ? (
          <>
            <Link
              href={`/${locale}/profiles/${match.other.id}?match=${match.id}`}
              className="chat-who"
              aria-label={t('chat.viewProfile', { name })}
              data-testid="chat-header"
            >
              <Avatar match={match} size={44} />
            </Link>
            <div className="chat-who-text">
              <h1 className="h3">
                {name}
                {match.other.verified ? (
                  <span className="verified inline" title={t('chat.verified')}>
                    <span aria-hidden="true">✓</span>
                    <span className="visually-hidden">{t('chat.verified')}</span>
                  </span>
                ) : null}
              </h1>
              <p className="muted small">
                {t('chat.match', { score: match.rishta.score })} ·{' '}
                {t(`chat.status.${match.status}`)}
              </p>
            </div>
            <ChatActions
              matchId={match.id}
              otherId={match.other.id}
              name={name}
              open={match.status !== 'closed'}
              onEnded={() => router.replace(back)}
            />
            <ReportDialog
              open={reported !== null}
              name={name}
              matchId={match.id}
              otherId={match.other.id}
              target={{ type: 'message', id: reported ?? '' }}
              onClose={() => setReported(null)}
              onBlocked={() => router.replace(back)}
            />
          </>
        ) : null}
      </header>

      <ol
        className="messages"
        ref={list}
        // Scrolls with the keyboard too (WCAG 2.1.1).
        tabIndex={0}
        aria-label={t('tabs.rishtas')}
        aria-live="polite"
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
        data-testid="chat-messages"
      >
        <li className="msg-note">{t('chat.timeline')}</li>
        {chat.hasOlder ? (
          <li className="center">
            <button type="button" className="btn btn-text" onClick={() => void chat.loadOlder()}>
              {t('web.member.olderMessages')}
            </button>
          </li>
        ) : null}
        {ordered.length === 0 && pending.length === 0 && match && !blocker ? (
          <li className="chat-empty">
            <p className="muted">{t('chat.empty', { name })}</p>
            <p className="label">{t('chat.icebreakers.title')}</p>
            <div className="icebreakers" data-testid="chat-icebreakers">
              {ICEBREAKERS.map((key) => (
                <button
                  key={key}
                  type="button"
                  className="share-chip"
                  onClick={() => setDraft(t(key))}
                >
                  {t(key)}
                </button>
              ))}
            </div>
          </li>
        ) : null}
        {ordered.map((m) => {
          const proposal =
            m.kind === 'meetup' && m.metadata.event === 'proposed'
              ? meetups.find((mu) => mu.id === m.metadata.meetupId)
              : undefined;
          return proposal ? (
            <MeetupCard
              key={m.id}
              meetup={proposal}
              me={me.id}
              name={name}
              busy={meetupBusy}
              onAnswer={(accept) => void withBusy(() => respondMeetup(proposal.id, accept))}
              onSuggest={() => openPlanner(proposal.id)}
              onCancel={() => void withBusy(() => cancelMeetup(proposal.id))}
              onCheckIn={() => void withBusy(() => checkInMeetup(proposal.id))}
              sharing={!!safety.session}
              onShareLocation={() => void shareLocation(proposal.id)}
            />
          ) : (
            <MessageItem
              key={m.id}
              message={m}
              me={me.id}
              otherName={name}
              onReport={setReported}
            />
          );
        })}
        {pending.map((p) => (
          <PendingItem
            key={p.clientId}
            pending={p}
            onRetry={() => {
              setNotice(null);
              chat.retry(p.clientId);
            }}
          />
        ))}
      </ol>

      <div className="chat-foot">
        {notice ? <Notice tone="error">{t(notice, { name })}</Notice> : null}
        {blocker && match ? (
          <div className="locked" data-testid="chat-blocker">
            <p>{t(blocker, { name })}</p>
            {match.chatBlocker === 'verification.required' ? (
              <Link
                className="btn btn-primary"
                href={`/${locale}/verify`}
                data-testid="chat-verify"
              >
                {t('chat.blocker.verifyButton')}
              </Link>
            ) : null}
          </div>
        ) : (
          <>
            {match && decision && (decision.open || match.status === 'moving_in') ? (
              <DecisionCard
                name={name}
                mine={decision.mine}
                pakka={match.status === 'moving_in'}
                busy={meetupBusy}
                onAnswer={(yes) => void withBusy(() => sendDecision(matchId, yes))}
                stayHref={`/${locale}/profile/stay?match=${matchId}`}
              />
            ) : null}
            {match && match.status !== 'closed' && !blocker ? (
              <VideoTourBar matchId={matchId} meId={me.id} name={name} />
            ) : null}
            {match ? (
              <div className="share-bar">
                {!activeMeetup(meetups, new Date()) &&
                match.status !== 'moving_in' &&
                !(decision?.open && decision.mine === null) ? (
                  <button
                    type="button"
                    className="share-chip"
                    onClick={() => openPlanner()}
                    data-testid="meetup-plan"
                  >
                    {t('meetup.plan')}
                  </button>
                ) : null}
                <Link
                  className="share-chip"
                  href={`/${locale}/chat/${matchId}/house-rules`}
                  data-testid="house-rules-open"
                >
                  {t('houseRules.chip')}
                </Link>
              </div>
            ) : null}
            {sharing && match ? (
              <ShareBar
                state={sharing}
                name={name}
                busy={sharingBusy}
                onShareNumber={() => setAsking({ kind: 'share', what: 'contact' })}
                onShareAddress={() => setAsking({ kind: 'share', what: 'address' })}
                onRequestAddress={() => setAsking({ kind: 'share', what: 'request' })}
                onShowRoom={(room) => setAsking({ kind: 'room', room })}
              />
            ) : null}
            <form
              className="composer"
              onSubmit={(e) => {
                e.preventDefault();
                send();
              }}
            >
              <input
                ref={photoInput}
                type="file"
                accept="image/*"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  setNotice(null);
                  atBottom.current = true;
                  chat.sendPhoto(file);
                }}
                data-testid="chat-photo-input"
              />
              <button
                type="button"
                className="icon-button"
                aria-label={t('chat.photo.send')}
                disabled={!match}
                onClick={() => photoInput.current?.click()}
                data-testid="chat-photo"
              >
                <span aria-hidden="true">🖼</span>
              </button>
              <label className="composer-field">
                <span className="visually-hidden">{t('chat.placeholder')}</span>
                <textarea
                  value={draft}
                  rows={1}
                  maxLength={MESSAGE_MAX_CHARS}
                  placeholder={t('chat.placeholder')}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      send();
                    }
                  }}
                  data-testid="chat-input"
                />
              </label>
              <button
                type="submit"
                className="send"
                aria-label={t('chat.sendLabel')}
                disabled={!draft.trim() || !match}
                data-testid="chat-send"
              >
                <span aria-hidden="true">➤</span>
              </button>
            </form>
          </>
        )}
      </div>
      <MeetupPlanner
        key={planKey}
        open={planning}
        roomMatch={match?.kind === 'room'}
        busy={meetupBusy}
        problem={planProblem}
        onClose={() => setPlanning(false)}
        onPropose={(plan) => void propose(plan)}
      />
      <ConfirmDialog
        open={shareAsk !== null}
        title={t('safety.share.confirmTitle')}
        body={t('safety.share.confirmBody', { names: shareAsk?.names ?? '' })}
        confirmLabel={t('safety.share.confirm')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => {
          const id = shareAsk?.meetupId;
          setShareAsk(null);
          if (id)
            void safety.start(id).then((r) => {
              if (!r.ok) setNotice(r.problem);
            });
        }}
        onCancel={() => setShareAsk(null)}
      />
      {asking ? (
        <ConfirmDialog
          open
          title={confirmWords(asking)[0]}
          body={confirmWords(asking)[1]}
          confirmLabel={confirmWords(asking)[2]}
          cancelLabel={t('chat.share.cancel')}
          onConfirm={() => void doShare(asking)}
          onCancel={() => setAsking(null)}
        />
      ) : null}
    </div>
  );
}
