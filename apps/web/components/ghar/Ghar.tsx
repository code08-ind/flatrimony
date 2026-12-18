'use client';

import Link from 'next/link';
import { useCallback, useState } from 'react';
import { formatDate, formatPaise } from '@flatrimony/i18n';
import type {
  Bills,
  Chore,
  DepositShares,
  HouseAgreement,
  Me,
  MoveInLog,
  Nudges,
} from '@flatrimony/shared';
import { useT } from '../../lib/client/app-context';
import {
  fetchAgreements,
  fetchBills,
  fetchChores,
  fetchDeposits,
  fetchMoveInLog,
  fetchNudges,
} from '../../lib/client/stay';
import { MemberShell } from '../member/MemberShell';
import { StayUnreadable, useOnOpen, useStayFor } from './pieces';

export function GharScreen() {
  return <MemberShell>{(me) => <Ghar me={me} />}</MemberShell>;
}

/**
 * Ghar on the website (v1.1, v1.2; docs/06 §5.1, §8.14), as on Android: the shared home while the
 * member lives in a stay — who lives there, chores, bills, the home chat, nudges, the move-in log,
 * deposits and the house agreement, each with how it stands.
 */
function Ghar({ me }: { me: Me }) {
  const { t, locale } = useT();
  const { stay, load, living, unreadable } = useStayFor(me.id);
  const [log, setLog] = useState<MoveInLog | null | undefined>(undefined);
  const [deposits, setDeposits] = useState<DepositShares | null>(null);
  const [agreement, setAgreement] = useState<HouseAgreement | null | undefined>(undefined);
  const [chores, setChores] = useState<Chore[] | null>(null);
  const [bills, setBills] = useState<Bills | null>(null);
  const [nudges, setNudges] = useState<Nudges | null>(null);

  const open = useCallback(() => {
    void (async () => {
      const s = await load();
      if (!s) return;
      const [res, dep, agr, ch, bl, nd] = await Promise.all([
        fetchMoveInLog(s.id),
        fetchDeposits(s.id),
        fetchAgreements(s.id),
        fetchChores(s.id),
        fetchBills(s.id),
        fetchNudges(s.id),
      ]);
      if (nd.ok) setNudges(nd.data);
      if (ch.ok) setChores(ch.data.data);
      if (bl.ok) setBills(bl.data);
      if (res.ok) setLog(res.data);
      if (dep.ok) setDeposits(dep.data);
      if (agr.ok) setAgreement(agr.data.data[0] ?? null);
    })();
  }, [load]);
  useOnOpen(open);

  if (unreadable && stay === undefined)
    return (
      <div className="stack ghar">
        <h1>{t('ghar.title')}</h1>
        <StayUnreadable onRetry={open} />
      </div>
    );
  if (stay === undefined)
    return (
      <p className="muted" role="status">
        {t('state.loading')}
      </p>
    );
  if (stay === null)
    return (
      <div className="stack ghar">
        <h1>{t('ghar.title')}</h1>
        <p data-testid="ghar-none">{t('stay.empty')}</p>
        <Link className="btn btn-secondary" href={`/${locale}/rishtas`}>
          {t('tabs.rishtas')}
        </Link>
      </div>
    );

  const myChore = chores?.find((c) => c.assignee.userId === me.id);
  const moveIn = !log
    ? t('ghar.moveInNone')
    : log.lockedAt
      ? t('ghar.moveInLocked', { date: formatDate(log.lockedAt, locale) })
      : log.waitingFor.length && log.signatures.length
        ? t('ghar.moveInWaiting', { names: log.waitingFor.map((w) => w.displayName).join(', ') })
        : t('ghar.moveInPhotos', { count: log.items.length });
  const money = (p: number) => formatPaise(p, locale);

  const tiles: { href: string; title: string; status?: string; mine?: boolean; id: string }[] = [
    {
      id: 'members',
      href: 'profile/stay',
      title: t('ghar.members'),
      status: living.map((m) => m.displayName).join(', '),
    },
    {
      id: 'chores',
      href: 'ghar/chores',
      title: t('chores.tile'),
      mine: !!myChore,
      ...(chores
        ? {
            status:
              chores.length === 0
                ? t('chores.tileNone')
                : myChore
                  ? t('chores.tileMine', { title: myChore.title })
                  : t('chores.tileOthers', { count: chores.length }),
          }
        : {}),
    },
    {
      id: 'bills',
      href: 'ghar/bills',
      title: t('bills.tile'),
      mine: (bills?.youOwePaise ?? 0) > 0,
      ...(bills
        ? {
            status:
              bills.data.length === 0
                ? t('bills.tileNone')
                : bills.youOwePaise > 0
                  ? t('bills.tileOwe', { amount: money(bills.youOwePaise) })
                  : bills.owedToYouPaise > 0
                    ? t('bills.tileOwed', { amount: money(bills.owedToYouPaise) })
                    : t('bills.tileSettled'),
          }
        : {}),
    },
    { id: 'chat', href: 'ghar/chat', title: t('homeChat.tile'), status: t('homeChat.tileSub') },
    {
      id: 'nudge',
      href: 'ghar/nudge',
      title: t('nudges.tile'),
      ...(nudges ? { status: t('nudges.tileSub', { count: nudges.leftToday }) } : {}),
    },
    {
      id: 'move-in',
      href: 'ghar/move-in',
      title: t('ghar.moveIn'),
      ...(log !== undefined ? { status: moveIn } : {}),
    },
    {
      id: 'deposits',
      href: 'ghar/deposits',
      title: t('deposits.tile'),
      ...(deposits
        ? {
            status:
              deposits.data.length === 0
                ? t('deposits.tileNone')
                : deposits.allAcknowledged
                  ? t('deposits.tileDone')
                  : t('deposits.tileWaiting'),
          }
        : {}),
    },
    {
      id: 'agreement',
      href: 'ghar/agreement',
      title: t('agreement.tile'),
      ...(agreement !== undefined
        ? {
            status: !agreement
              ? t('agreement.tileNone')
              : agreement.allSigned
                ? t('agreement.tileDone')
                : t('agreement.tileWaiting', {
                    names: agreement.waitingFor.map((w) => w.displayName).join(', '),
                  }),
          }
        : {}),
    },
  ];

  return (
    <div className="stack ghar">
      <h1>{t('ghar.title')}</h1>
      <p className="muted">{t('ghar.intro')}</p>
      <ul className="tiles" data-testid="ghar-tiles">
        {tiles.map((tile) => (
          <li key={tile.id}>
            <Link className="tile" href={`/${locale}/${tile.href}`} data-testid={`ghar-${tile.id}`}>
              <span className="tile-title">{tile.title}</span>
              {tile.status ? (
                <span
                  className={tile.mine ? 'tile-status mine' : 'tile-status'}
                  data-testid={`ghar-${tile.id}-status`}
                >
                  {tile.status}
                </span>
              ) : null}
              <span className="tile-arrow" aria-hidden="true">
                →
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
