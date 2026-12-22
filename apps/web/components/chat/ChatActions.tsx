'use client';

import { useState } from 'react';
import { ENUMS, SAFETY_REASONS } from '@flatrimony/shared';
import { useT } from '../../lib/client/app-context';
import { blockMember, sendReport, unmatch } from '../../lib/client/chat';
import { ConfirmDialog } from '../listing/pieces';
import { Modal } from '../member/Modal';
import { Button, Notice } from '../ui';

const SENT_SHOWN_MS = 3000;
type Reason = (typeof ENUMS.report_reason)[number];

/**
 * The chat's "More options" (T5.8; FR-CHAT-06, 07), as on Android: Report, Block and Unmatch. A
 * report picks a reason (safety reasons also show 112), adds optional details and can block too;
 * blocking and unmatching ask first and say what the other member learns.
 */
export function ChatActions({
  matchId,
  otherId,
  name,
  open,
  onEnded,
}: {
  matchId: string;
  otherId: string;
  name: string;
  open: boolean;
  onEnded: () => void;
}) {
  const { t } = useT();
  const [menu, setMenu] = useState(false);
  const [confirm, setConfirm] = useState<'block' | 'unmatch' | null>(null);
  const [reporting, setReporting] = useState(false);
  const [error, setError] = useState(false);

  const run = async (what: 'block' | 'unmatch') => {
    setConfirm(null);
    const done = what === 'block' ? await blockMember(otherId) : await unmatch(matchId);
    if (done) onEnded();
    else setError(true);
  };

  return (
    <div className="chat-more">
      <button
        type="button"
        className="icon-button"
        aria-label={t('moderation.menu', { name })}
        aria-expanded={menu}
        onClick={() => {
          setError(false);
          setMenu((m) => !m);
        }}
        data-testid="chat-more"
      >
        <span aria-hidden="true">⋮</span>
      </button>
      {menu ? (
        <ul className="menu" data-testid="chat-actions">
          <li>
            <button
              type="button"
              onClick={() => {
                setMenu(false);
                setReporting(true);
              }}
              data-testid="chat-report"
            >
              {t('moderation.report', { name })}
            </button>
          </li>
          <li>
            <button
              type="button"
              onClick={() => {
                setMenu(false);
                setConfirm('block');
              }}
              data-testid="chat-block"
            >
              {t('moderation.block', { name })}
            </button>
          </li>
          {open ? (
            <li>
              <button
                type="button"
                onClick={() => {
                  setMenu(false);
                  setConfirm('unmatch');
                }}
                data-testid="chat-unmatch"
              >
                {t('moderation.unmatch')}
              </button>
            </li>
          ) : null}
        </ul>
      ) : null}
      {error ? <Notice tone="error">{t('moderation.error')}</Notice> : null}
      <ConfirmDialog
        open={confirm !== null}
        title={
          confirm === 'block'
            ? t('moderation.blockTitle', { name })
            : t('moderation.unmatchTitle', { name })
        }
        body={
          confirm === 'block'
            ? t('moderation.blockBody', { name })
            : t('moderation.unmatchBody', { name })
        }
        confirmLabel={
          confirm === 'block' ? t('moderation.blockConfirm') : t('moderation.unmatchConfirm')
        }
        cancelLabel={t('common.cancel')}
        onConfirm={() => confirm && void run(confirm)}
        onCancel={() => setConfirm(null)}
      />
      <ReportDialog
        open={reporting}
        name={name}
        matchId={matchId}
        otherId={otherId}
        onClose={() => setReporting(false)}
        onBlocked={() => {
          setReporting(false);
          onEnded();
        }}
      />
    </div>
  );
}

/** What a report is about: the member, one of their rooms or one of their messages. */
export type ReportTarget = { type: 'user' | 'listing' | 'message'; id: string };
const REPORT_TITLE = {
  user: 'moderation.reportTitle',
  listing: 'moderation.reportRoomTitle',
  message: 'moderation.reportMessageTitle',
} as const;

export function ReportDialog({
  open,
  name,
  matchId,
  otherId,
  target = { type: 'user', id: otherId },
  blockByDefault = true,
  onClose,
  onBlocked,
}: {
  open: boolean;
  name: string;
  matchId?: string;
  otherId: string;
  target?: ReportTarget;
  /** Off between housemates: they still share a home, its bills and its chat. */
  blockByDefault?: boolean;
  onClose: () => void;
  onBlocked: () => void;
}) {
  const { t } = useT();
  const [reason, setReason] = useState<Reason | null>(null);
  const [details, setDetails] = useState('');
  const [alsoBlock, setAlsoBlock] = useState(blockByDefault);
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<'form' | 'sent' | 'error' | 'pick' | 'blockFailed'>('form');
  const [key, setKey] = useState(() => crypto.randomUUID());

  const reset = () => {
    setReason(null);
    setDetails('');
    setAlsoBlock(blockByDefault);
    setState('form');
    setKey(crypto.randomUUID());
  };
  const close = (blocked: boolean) => {
    reset();
    if (blocked) onBlocked();
    else onClose();
  };
  const edited = () => {
    if (state === 'error') setKey(crypto.randomUUID());
  };

  const send = async () => {
    if (!reason) return setState('pick');
    if (busy) return;
    setBusy(true);
    const sent = await sendReport(
      {
        targetType: target.type,
        targetId: target.id,
        reason,
        ...(details.trim() ? { details: details.trim() } : {}),
        ...(matchId ? { matchId } : {}),
      },
      key,
    );
    const blocked = sent && alsoBlock ? await blockMember(otherId) : false;
    setBusy(false);
    if (!sent) return setState('error');
    if (alsoBlock && !blocked) return setState('blockFailed');
    setState('sent');
    setTimeout(() => close(blocked), SENT_SHOWN_MS);
  };

  const retryBlock = async () => {
    if (busy) return;
    setBusy(true);
    const blocked = await blockMember(otherId);
    setBusy(false);
    if (blocked) {
      setState('sent');
      setTimeout(() => close(true), SENT_SHOWN_MS);
    }
  };

  const safety = reason !== null && (SAFETY_REASONS as readonly string[]).includes(reason);

  return (
    <Modal open={open} onClose={() => close(false)} labelledBy="report-title" testId="report-sheet">
      <div className="dialog-stack">
        <h2 id="report-title" className="h3">
          {t(REPORT_TITLE[target.type], { name })}
        </h2>
        {state === 'sent' ? (
          <Notice tone="info">{t('moderation.sent')}</Notice>
        ) : state === 'blockFailed' ? (
          <>
            <Notice tone="info">{t('moderation.sent')}</Notice>
            <Notice tone="error">{t('moderation.blockFailed', { name })}</Notice>
            <Button busy={busy} onClick={() => void retryBlock()} testId="report-retry-block">
              {t('moderation.block', { name })}
            </Button>
            <Button variant="secondary" onClick={() => close(false)}>
              {t('moderation.close')}
            </Button>
          </>
        ) : (
          <form
            className="dialog-stack"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <p className="muted">{t('moderation.reportIntro', { name })}</p>
            <fieldset className="reasons">
              <legend className="visually-hidden">{t(REPORT_TITLE[target.type], { name })}</legend>
              {ENUMS.report_reason.map((r) => (
                <label key={r} className="reason">
                  <input
                    type="radio"
                    name="reason"
                    checked={reason === r}
                    onChange={() => {
                      edited();
                      setReason(r);
                      setState('form');
                    }}
                    data-testid={`reason-${r}`}
                  />
                  <span>{t(`moderation.reasons.${r}`)}</span>
                </label>
              ))}
            </fieldset>
            {safety ? <Notice tone="error">{t('moderation.danger')}</Notice> : null}
            <label className="field">
              <span>{t('moderation.details')}</span>
              <textarea
                value={details}
                maxLength={1000}
                rows={3}
                onChange={(e) => {
                  edited();
                  setDetails(e.target.value);
                }}
                data-testid="report-details"
              />
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={alsoBlock}
                onChange={(e) => setAlsoBlock(e.target.checked)}
                data-testid="report-also-block"
              />
              <span>{t('moderation.alsoBlock', { name })}</span>
            </label>
            {state === 'pick' ? <Notice tone="error">{t('moderation.pickReason')}</Notice> : null}
            {state === 'error' ? <Notice tone="error">{t('moderation.error')}</Notice> : null}
            <Button type="submit" busy={busy} testId="report-send">
              {t('moderation.send')}
            </Button>
            <Button variant="secondary" onClick={() => close(false)} testId="report-cancel">
              {t('common.cancel')}
            </Button>
          </form>
        )}
      </div>
    </Modal>
  );
}
