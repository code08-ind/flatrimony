'use client';

import { useEffect, useRef, useState } from 'react';
import { formatDate, formatINR } from '@flatrimony/i18n';
import type { SharingState } from '@flatrimony/shared';
import { useT } from '../../lib/client/app-context';

/**
 * Above the composer (docs/06 §8.9), as on Android: the number — "Share my number" → "You shared ·
 * waiting for Meera" → their number to call (FR-CHAT-03) — and, in a room match, the flat's
 * address once both agree (FR-LST-06), with a map link. A copy button puts the number or address
 * on the clipboard. In a person match an owner can show one of their live rooms.
 */
export function ShareBar({
  state,
  name,
  busy,
  onShareNumber,
  onShareAddress,
  onRequestAddress,
  onShowRoom,
}: {
  state: SharingState;
  name: string;
  busy: boolean;
  onShareNumber: () => void;
  onShareAddress: () => void;
  onRequestAddress: () => void;
  onShowRoom: (room: { listingId: string; title: string }) => void;
}) {
  const { t } = useT();
  const { contact, address, room, roomOptions } = state;
  const [picking, setPicking] = useState(false);

  const action = (label: string, onClick: () => void, testId: string) => (
    <button
      type="button"
      className="share-chip"
      disabled={busy}
      onClick={onClick}
      data-testid={testId}
    >
      {label}
    </button>
  );
  const waiting = (label: string, testId: string) => (
    <span className="share-chip share-waiting" data-testid={testId}>
      <span aria-hidden="true">✓ </span>
      {label}
    </span>
  );

  let number: React.ReactNode = null;
  // No numbers to share while sign-in is by email.
  if (contact.enabled && contact.numbers) {
    const tel = contact.numbers.theirs.replace(/\s/g, '');
    number = (
      <span className="share-pair">
        <a
          className="share-chip share-done"
          href={`tel:${tel}`}
          title={t('chat.share.call', { name, number: contact.numbers.theirs })}
          data-testid="share-numbers"
        >
          {t('chat.share.numbers', { name, number: contact.numbers.theirs })}
        </a>
        <CopyButton
          value={tel}
          label={t('chat.share.copyNumber', { name })}
          testId="share-copy-number"
        />
      </span>
    );
  } else if (contact.enabled && contact.mine)
    number = waiting(t('chat.share.waiting', { name }), 'share-waiting');
  else if (contact.enabled)
    number = action(
      contact.theirs ? t('chat.share.theirsFirst', { name }) : t('chat.share.number'),
      onShareNumber,
      'share-number',
    );

  let place: React.ReactNode = null;
  if (address.place) {
    const { lat, lng } = address.place.location;
    const text = address.place.address ?? t('chat.share.addressPin');
    place = (
      <span className="share-pair">
        <a
          className="share-chip share-done"
          href={`https://www.google.com/maps/search/?api=1&query=${lat},${lng}`}
          target="_blank"
          rel="noopener noreferrer"
          title={t('chat.share.openMap', { address: text })}
          data-testid="share-address-place"
        >
          {text}
        </a>
        <CopyButton
          value={address.place.address ?? `${lat.toFixed(6)}, ${lng.toFixed(6)}`}
          label={t('chat.share.copyAddress')}
          testId="share-copy-address"
        />
      </span>
    );
  } else if (address.role === 'owner') {
    if (address.shared)
      place = waiting(t('chat.share.offeredWaiting', { name }), 'share-address-waiting');
    else if (address.canShare)
      place = action(
        address.requested ? t('chat.share.theyAsked', { name }) : t('chat.share.address'),
        onShareAddress,
        'share-address',
      );
    else if (address.requested) place = waiting(t('chat.share.noAddress'), 'share-address-missing');
  } else if (address.role === 'seeker') {
    place = address.requested
      ? waiting(t('chat.share.requested', { name }), 'share-address-waiting')
      : action(
          address.shared ? t('chat.share.offered', { name }) : t('chat.share.requestAddress'),
          onRequestAddress,
          'share-address-request',
        );
  }

  let rooms: React.ReactNode = null;
  if (!room && roomOptions.length > 0)
    rooms =
      picking && roomOptions.length > 1
        ? roomOptions.map((o) => (
            <button
              key={o.listingId}
              type="button"
              className="share-chip"
              disabled={busy}
              aria-label={t('chat.share.room.showThis', { title: o.title })}
              onClick={() => {
                setPicking(false);
                onShowRoom(o);
              }}
              data-testid={`share-room-${o.listingId}`}
            >
              {o.title}
            </button>
          ))
        : action(
            t('chat.share.room.show'),
            () => (roomOptions.length === 1 ? onShowRoom(roomOptions[0]!) : setPicking(true)),
            'share-room',
          );

  if (!number && !place && !rooms && !room) return null;
  return (
    <div className="share">
      {room ? <RoomCard room={room} name={name} /> : null}
      <div className="share-bar">
        {number}
        {place}
        {rooms}
      </div>
    </div>
  );
}

function RoomCard({ room, name }: { room: NonNullable<SharingState['room']>; name: string }) {
  const { t, locale } = useT();
  const facts = [
    t('chat.share.room.bhk', { n: room.bhk }),
    t('chat.share.room.rent', { amount: formatINR(room.rentPerPersonInr, locale) }),
    ...(room.areaName ? [room.areaName] : []),
  ].join(' · ');
  return (
    <div className={room.live ? 'room-card' : 'room-card room-gone'} data-testid="share-room-card">
      {room.coverUrl ? <img src={room.coverUrl} alt="" /> : <span className="room-cover" />}
      <span className="room-text">
        <span className="muted small">
          {room.mine ? t('chat.share.room.yours') : t('chat.share.room.theirs', { name })}
        </span>
        <strong>{room.title}</strong>
        <span className="muted small">{facts}</span>
        <span className="muted small">
          {room.live
            ? t('chat.share.room.from', { date: formatDate(room.availableFrom, locale) })
            : t('chat.share.room.gone')}
        </span>
      </span>
    </div>
  );
}

/** Copies a shared number or address; says "Copied" for 2 seconds. */
function CopyButton({ value, label, testId }: { value: string; label: string; testId: string }) {
  const { t } = useT();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  return (
    <button
      type="button"
      className="share-copy"
      aria-label={copied ? t('chat.share.copied') : label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
        } catch {
          return; // No clipboard: the text stays selectable.
        }
        setCopied(true);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 2000);
      }}
      data-testid={testId}
    >
      <span aria-hidden="true">{copied ? '✓' : '⧉'}</span>
      <span className="visually-hidden" role="status">
        {copied ? t('chat.share.copied') : ''}
      </span>
    </button>
  );
}
