'use client';

import { useCallback, useState } from 'react';
import { addDays, istToday, parseRupees, rupeesText } from '@flatrimony/client';
import { formatPaise, type MessageKey } from '@flatrimony/i18n';
import { BILL_LIMITS, equalShares, UpiVpa, type Bill, type Me } from '@flatrimony/shared';
import { useT } from '../../lib/client/app-context';
import {
  addBill,
  fetchBills,
  fetchUpiId,
  fetchUpiLink,
  removeUpiId,
  saveUpiId,
  settleShare,
} from '../../lib/client/stay';
import { QrCode } from '../listing/QrCode';
import { MemberShell } from '../member/MemberShell';
import { Modal } from '../member/Modal';
import { Button, Notice, RadioChips } from '../ui';
import { DayStepper, GharPage, TextField, useDay, useOnOpen, useStayFor } from './pieces';

export function BillsScreen() {
  return <MemberShell>{(me) => <Bills me={me} />}</MemberShell>;
}

interface Draft {
  title: string;
  amount: string;
  paidBy: string;
  custom: boolean;
  /** Custom split: each member's share as typed. */
  shares: Record<string, string>;
  dueOn: string | null;
}
type Shown = { tone: 'info' | 'error'; key: MessageKey; params?: Record<string, string> };

/**
 * Bills on the website (v1.2; FR-HOME-02; docs/06 §8.14), as on Android: what someone paid for
 * the home, split equally or by amounts. A debtor pays their share to the payer's UPI ID: on the
 * website a QR code to scan with any UPI app on the phone (and the UPI link itself, which opens a
 * UPI app on a phone), then marks it paid; the payer can mark it received. Each member saves their
 * own UPI ID here.
 */
function Bills({ me }: { me: Me }) {
  const { t, locale } = useT();
  const { stay, load: loadStay, unreadable, living, canWrite } = useStayFor(me.id);
  const [bills, setBills] = useState<Bill[] | null>(null);
  const [totals, setTotals] = useState({ owe: 0, owed: 0 });
  const [upi, setUpi] = useState<{ saved: string | null; text: string } | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [notice, setNotice] = useState<Shown | null>(null);
  const [busy, setBusy] = useState(false);
  const [paying, setPaying] = useState<{ uri: string; name: string; amount: string } | null>(null);
  const day = useDay();
  const today = istToday();
  const window = { min: addDays(today, -30), max: addDays(today, 90) };
  const money = (paise: number) => formatPaise(paise, locale);

  const load = useCallback(async () => {
    const s = await loadStay();
    if (!s) return;
    const [res, mine] = await Promise.all([fetchBills(s.id), fetchUpiId()]);
    if (res.ok) {
      setBills(res.data.data);
      setTotals({ owe: res.data.youOwePaise, owed: res.data.owedToYouPaise });
    } else setNotice({ tone: 'error', key: 'bills.error' });
    // A UPI ID being typed is kept when the page refreshes.
    if (mine.ok)
      setUpi((u) => ({
        saved: mine.data,
        text: u && u.text !== (u.saved ?? '') ? u.text : (mine.data ?? ''),
      }));
  }, [loadStay]);
  useOnOpen(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const run = async (work: () => Promise<{ ok: boolean }>, done?: Shown) => {
    if (busy) return false;
    setBusy(true);
    try {
      const res = await work();
      setNotice(res.ok ? (done ?? null) : { tone: 'error', key: 'bills.error' });
      await load();
      return res.ok;
    } finally {
      setBusy(false);
    }
  };

  const splitEvenly = (d: Draft): Record<string, string> => {
    const paise = parseRupees(d.amount);
    if (!paise) return {};
    const amounts = equalShares(paise, living.length);
    return Object.fromEntries(living.map((m, i) => [m.userId, rupeesText(amounts[i]!)]));
  };

  const save = async () => {
    if (!stay || !draft) return;
    const amountPaise = parseRupees(draft.amount);
    const title = draft.title.trim();
    if (!title || !amountPaise || !draft.paidBy)
      return setNotice({ tone: 'error', key: 'bills.invalid' });
    let split: 'equal' | { userId: string; amountPaise: number }[] = 'equal';
    if (draft.custom) {
      split = living.map((m) => ({
        userId: m.userId,
        amountPaise: draft.shares[m.userId]?.trim()
          ? (parseRupees(draft.shares[m.userId]!) ?? -1)
          : 0,
      }));
      if (
        split.some((s) => s.amountPaise < 0) ||
        split.reduce((n, s) => n + s.amountPaise, 0) !== amountPaise
      )
        return setNotice({
          tone: 'error',
          key: 'bills.customInvalid',
          params: { amount: money(amountPaise) },
        });
    }
    const ok = await run(() =>
      addBill(stay.id, { title, amountPaise, paidBy: draft.paidBy, dueOn: draft.dueOn, split }),
    );
    if (ok) setDraft(null);
  };

  const pay = async (b: Bill, shareId: string, amountPaise: number) => {
    const payer = b.paidBy?.displayName ?? '';
    const res = await fetchUpiLink(shareId);
    if (!res.ok) {
      if (res.code === 'bill.no_upi')
        return setNotice({ tone: 'info', key: 'bills.noUpi', params: { name: payer } });
      setNotice({ tone: 'error', key: 'bills.error' });
      return void load();
    }
    setPaying({ uri: res.data, name: payer, amount: money(amountPaise) });
  };

  const saveUpi = async () => {
    if (!upi) return;
    const vpa = UpiVpa.safeParse(upi.text.trim());
    if (!vpa.success) return setNotice({ tone: 'error', key: 'bills.upiInvalid' });
    await run(() => saveUpiId(vpa.data), { tone: 'info', key: 'bills.upiSaved' });
  };

  // One primary button a page (docs/06 §3.3): the first share the member can pay.
  const firstPayable = bills?.flatMap((b) =>
    b.paidBy && b.paidBy.userId !== me.id
      ? b.shares.filter((s) => s.userId === me.id && s.status === 'pending')
      : [],
  )[0]?.id;

  return (
    <GharPage
      title={t('bills.title')}
      intro={t('bills.intro')}
      failed={unreadable ? () => void load() : undefined}
    >
      {notice ? <Notice tone={notice.tone}>{t(notice.key, notice.params)}</Notice> : null}
      {bills === null && !notice ? (
        <p className="muted" role="status">
          {t('state.loading')}
        </p>
      ) : null}
      {bills && !draft ? (
        <dl className="panel totals" data-testid="bills-totals">
          <div>
            <dt className="muted small">{t('bills.youOwe')}</dt>
            <dd className="h3" data-testid="bills-owe">
              {money(totals.owe)}
            </dd>
          </div>
          <div>
            <dt className="muted small">{t('bills.owedToYou')}</dt>
            <dd className="h3" data-testid="bills-owed">
              {money(totals.owed)}
            </dd>
          </div>
        </dl>
      ) : null}
      {bills && !draft && bills.length === 0 ? (
        <p data-testid="bills-none">{t('bills.none')}</p>
      ) : null}
      {bills && !draft && canWrite ? (
        <Button
          variant="secondary"
          onClick={() =>
            setDraft({
              title: '',
              amount: '',
              paidBy: me.id,
              custom: false,
              shares: {},
              dueOn: null,
            })
          }
          testId="bill-add"
        >
          {t('bills.add')}
        </Button>
      ) : null}
      {bills && !draft ? (
        <ul className="cards-list">
          {bills.map((b) => {
            const payerIsMe = b.paidBy?.userId === me.id;
            return (
              <li key={b.id} className="panel" data-testid={`bill-${b.title}`}>
                <div className="panel-head">
                  <h2 className="h3">{b.title}</h2>
                  <span className="h3">{money(b.amountPaise)}</span>
                </div>
                <p className="muted small">
                  {b.paidBy
                    ? t('bills.paidByLine', {
                        name: payerIsMe ? t('bills.you') : b.paidBy.displayName,
                        amount: money(b.amountPaise),
                      })
                    : t('bills.paidByGone', { amount: money(b.amountPaise) })}
                  {b.dueOn ? ` · ${t('bills.dueOn', { date: day(b.dueOn) })}` : ''}
                </p>
                <ul className="shares">
                  {b.shares.map((s) => {
                    const mine = s.userId === me.id;
                    const pending = s.status === 'pending';
                    return (
                      <li key={s.id} data-testid={`share-${s.displayName}`}>
                        <div className="share-row">
                          <span>{mine ? t('bills.you') : s.displayName}</span>
                          <span>{money(s.amountPaise)}</span>
                          <span
                            className={pending ? 'muted small' : 'small done'}
                            data-testid="share-status"
                          >
                            {pending ? t('bills.pending') : t('bills.settled')}
                          </span>
                        </div>
                        {mine && pending && b.paidBy && !payerIsMe && canWrite ? (
                          <div className="actions">
                            <Button
                              variant={s.id === firstPayable ? 'primary' : 'secondary'}
                              busy={busy}
                              onClick={() => void pay(b, s.id, s.amountPaise)}
                              testId="share-pay"
                            >
                              {t('bills.payUpi', { amount: money(s.amountPaise) })}
                            </Button>
                            <button
                              type="button"
                              className="link"
                              onClick={() => void run(() => settleShare(s.id))}
                              data-testid="share-paid"
                            >
                              {t('bills.markPaid')}
                            </button>
                          </div>
                        ) : null}
                        {payerIsMe && !mine && pending && canWrite ? (
                          <button
                            type="button"
                            className="link"
                            onClick={() => void run(() => settleShare(s.id))}
                            data-testid="share-received"
                          >
                            {t('bills.markReceived')}
                            <span className="visually-hidden">: {s.displayName}</span>
                          </button>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </li>
            );
          })}
        </ul>
      ) : null}
      {draft ? (
        <form
          className="stack panel"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
          data-testid="bill-form"
        >
          <TextField
            label={t('bills.billTitle')}
            value={draft.title}
            onChange={(v) => setDraft((d) => ({ ...d!, title: v }))}
            maxLength={BILL_LIMITS.titleMaxChars}
            placeholder={t('bills.titlePlaceholder')}
            testId="bill-title"
          />
          <TextField
            label={t('bills.amount')}
            value={draft.amount}
            onChange={(v) => setDraft((d) => ({ ...d!, amount: v }))}
            inputMode="decimal"
            testId="bill-amount"
          />
          <RadioChips
            legend={t('bills.paidBy')}
            options={living.map((m) => ({
              value: m.userId,
              label: m.userId === me.id ? t('bills.you') : m.displayName,
            }))}
            value={draft.paidBy}
            onChange={(v) => setDraft((d) => ({ ...d!, paidBy: v }))}
          />
          <RadioChips
            legend={t('bills.split')}
            options={[
              { value: 'equal', label: t('bills.splitEqual') },
              { value: 'custom', label: t('bills.splitCustom') },
            ]}
            value={draft.custom ? 'custom' : 'equal'}
            onChange={(v) =>
              setDraft((d) =>
                v === 'custom'
                  ? { ...d!, custom: true, shares: splitEvenly(d!) }
                  : { ...d!, custom: false },
              )
            }
          />
          {draft.custom
            ? living.map((m) => (
                <TextField
                  key={m.userId}
                  label={t('bills.shareOf', {
                    name: m.userId === me.id ? t('bills.you') : m.displayName,
                  })}
                  value={draft.shares[m.userId] ?? ''}
                  onChange={(v) =>
                    setDraft((d) => ({ ...d!, shares: { ...d!.shares, [m.userId]: v } }))
                  }
                  inputMode="decimal"
                  testId={`bill-share-${m.userId}`}
                />
              ))
            : null}
          <label className="switch-row">
            <span>{t('bills.hasDue')}</span>
            <input
              type="checkbox"
              checked={draft.dueOn !== null}
              onChange={() => setDraft((d) => ({ ...d!, dueOn: d!.dueOn === null ? today : null }))}
              data-testid="bill-has-due"
            />
          </label>
          {draft.dueOn !== null ? (
            <DayStepper
              label={t('bills.dueLabel')}
              day={draft.dueOn}
              window={window}
              onChange={(d) => setDraft((x) => ({ ...x!, dueOn: d }))}
            />
          ) : null}
          <div className="actions">
            <Button type="submit" busy={busy} testId="bill-save">
              {t('bills.save')}
            </Button>
            <Button variant="secondary" onClick={() => setDraft(null)}>
              {t('bills.cancel')}
            </Button>
          </div>
        </form>
      ) : null}
      {upi && !draft ? (
        <section className="panel stack" data-testid="upi-card" aria-labelledby="upi-title">
          <h2 id="upi-title" className="h3">
            {t('bills.upiTitle')}
          </h2>
          <p className="muted small">{t('bills.upiIntro')}</p>
          <label className="field">
            <span className="visually-hidden">{t('bills.upiTitle')}</span>
            <input
              type="text"
              value={upi.text}
              onChange={(e) => setUpi((u) => ({ ...u!, text: e.target.value }))}
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              placeholder={t('bills.upiPlaceholder')}
              data-testid="upi-input"
            />
          </label>
          <div className="actions">
            <button
              type="button"
              className="link"
              onClick={() => void saveUpi()}
              disabled={busy || upi.text.trim() === (upi.saved ?? '')}
              data-testid="upi-save"
            >
              {t('bills.upiSave')}
            </button>
            {upi.saved ? (
              <button
                type="button"
                className="link muted"
                onClick={() => void run(() => removeUpiId())}
                disabled={busy}
                data-testid="upi-remove"
              >
                {t('bills.upiRemove')}
              </button>
            ) : null}
          </div>
        </section>
      ) : null}
      <Modal
        open={!!paying}
        onClose={() => setPaying(null)}
        labelledBy="upi-pay-title"
        testId="upi-pay"
      >
        {paying ? (
          <div className="stack upi-pay">
            <h2 id="upi-pay-title" className="h3">
              {t('bills.payUpi', { amount: paying.amount })}
            </h2>
            <p className="muted">{t('web.member.upiScan', { name: paying.name })}</p>
            <QrCode text={paying.uri} label={t('web.member.upiQr')} testId="upi-qr" />
            <a className="btn btn-secondary" href={paying.uri} data-testid="upi-open">
              {t('web.member.upiOpen')}
            </a>
            <Button variant="text" onClick={() => setPaying(null)}>
              {t('web.member.close')}
            </Button>
          </div>
        ) : null}
      </Modal>
    </GharPage>
  );
}
