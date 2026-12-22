'use client';

import { useCallback, useState } from 'react';
import { wholeNumberTyped } from '@flatrimony/client';
import { formatINR, type MessageKey } from '@flatrimony/i18n';
import { DEPOSIT_LIMITS, type DepositShares, type Me } from '@flatrimony/shared';
import { useT } from '../../lib/client/app-context';
import { acknowledgeDeposit, fetchDeposits, putDeposits } from '../../lib/client/stay';
import { MemberShell } from '../member/MemberShell';
import { Button, Notice } from '../ui';
import { GharPage, TextField, useOnOpen, useStayFor } from './pieces';

export function DepositsScreen() {
  return <MemberShell>{(me) => <Deposits me={me} />}</MemberShell>;
}

type Draft = Record<string, { amount: string; paidTo: string }>;

/**
 * Deposits on the website (v1.1; FR-MOVE-03; docs/06 §8.14), as on Android: what each member paid
 * as deposit and to whom, recorded by one member and confirmed by each for their own share. No
 * bank or card details, ever.
 */
function Deposits({ me }: { me: Me }) {
  const { t, locale } = useT();
  const { stay, load: loadStay, unreadable, living } = useStayFor(me.id);
  const [shares, setShares] = useState<DepositShares | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<MessageKey | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const s = await loadStay();
    if (!s) return;
    const res = await fetchDeposits(s.id);
    if (res.ok) setShares(res.data);
    else setError('deposits.error');
  }, [loadStay]);
  useOnOpen(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const edit = () =>
    setDraft(
      Object.fromEntries(
        living.map((m) => {
          const s = shares?.data.find((x) => x.userId === m.userId);
          return [m.userId, { amount: s ? String(s.amountInr) : '', paidTo: s?.paidTo ?? '' }];
        }),
      ),
    );

  const save = async () => {
    if (!stay || !draft) return;
    const list = living.map((m) => ({
      userId: m.userId,
      amountInr: wholeNumberTyped(draft[m.userId]?.amount ?? ''),
      paidTo: draft[m.userId]?.paidTo.trim() ?? '',
    }));
    if (
      list.some(
        (x) =>
          !Number.isFinite(x.amountInr) || x.amountInr > DEPOSIT_LIMITS.maxAmountInr || !x.paidTo,
      )
    )
      return setError('deposits.invalid');
    setBusy(true);
    try {
      const res = await putDeposits(stay.id, list);
      if (res.ok) {
        setShares(res.data);
        setDraft(null);
        setError(null);
        setSaved(true);
      } else setError('deposits.error');
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    if (!stay) return;
    setBusy(true);
    try {
      const res = await acknowledgeDeposit(stay.id);
      if (res.ok) setShares(res.data);
      else setError('deposits.error');
    } finally {
      setBusy(false);
    }
  };

  const mine = shares?.data.find((s) => s.userId === me.id);

  return (
    <GharPage
      title={t('deposits.title')}
      intro={t('deposits.intro')}
      failed={unreadable ? () => void load() : undefined}
    >
      {error ? <Notice tone="error">{t(error)}</Notice> : null}
      {saved && !error ? <Notice tone="info">{t('deposits.saved')}</Notice> : null}
      {shares === null && !error ? (
        <p className="muted" role="status">
          {t('state.loading')}
        </p>
      ) : null}
      {shares && !draft && shares.data.length === 0 ? (
        <p className="muted" data-testid="deposits-none">
          {t('deposits.none')}
        </p>
      ) : null}
      {shares && !draft ? (
        <ul className="cards-list">
          {shares.data.map((s) => (
            <li key={s.userId} className="panel" data-testid={`deposit-${s.userId}`}>
              <p className="label">{s.displayName}</p>
              <p className="h3">{formatINR(s.amountInr, locale)}</p>
              <p className="muted">
                {t('deposits.paidTo')}: {s.paidTo}
              </p>
              <p className={s.acknowledged ? 'small done' : 'muted small'}>
                {s.acknowledged ? t('deposits.confirmed') : t('deposits.notConfirmed')}
              </p>
            </li>
          ))}
        </ul>
      ) : null}
      {shares && !draft && mine && !mine.acknowledged ? (
        <Button busy={busy} onClick={() => void confirm()} testId="deposit-confirm">
          {t('deposits.confirm')}
        </Button>
      ) : null}
      {shares && !draft && stay?.status === 'active' ? (
        <Button variant="secondary" onClick={edit} testId="deposit-edit">
          {t(shares.data.length ? 'deposits.edit' : 'deposits.add')}
        </Button>
      ) : null}
      {draft ? (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {living.map((m) => (
            <fieldset
              key={m.userId}
              className="panel stack"
              data-testid={`deposit-form-${m.userId}`}
            >
              <legend className="label">{m.displayName}</legend>
              <TextField
                label={t('deposits.amount')}
                value={draft[m.userId]?.amount ?? ''}
                onChange={(v) =>
                  setDraft((d) => ({ ...d!, [m.userId]: { ...d![m.userId]!, amount: v } }))
                }
                inputMode="numeric"
                testId={`deposit-amount-${m.userId}`}
              />
              <TextField
                label={t('deposits.paidTo')}
                value={draft[m.userId]?.paidTo ?? ''}
                onChange={(v) =>
                  setDraft((d) => ({ ...d!, [m.userId]: { ...d![m.userId]!, paidTo: v } }))
                }
                maxLength={DEPOSIT_LIMITS.paidToMaxChars}
                placeholder={t('deposits.paidToPlaceholder')}
                testId={`deposit-paid-to-${m.userId}`}
              />
            </fieldset>
          ))}
          <div className="actions">
            <Button type="submit" busy={busy} testId="deposit-save">
              {t('deposits.save')}
            </Button>
            <Button variant="secondary" onClick={() => setDraft(null)}>
              {t('common.cancel')}
            </Button>
          </div>
        </form>
      ) : null}
    </GharPage>
  );
}
