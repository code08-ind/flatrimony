import { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Image,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { formatDate, formatINR } from '@flatrimony/i18n';
import type { SharingState } from '@flatrimony/shared';
import { textStyle, theme } from '../theme';
import { useT } from '../useT';
import { Check, Copy, House, MapPin, Phone } from '../ui/icons';

/**
 * Above the composer (docs/06 §8.9): the number chip — "Share my number" → "You shared · waiting
 * for Meera" → "Numbers shared" with theirs to call (FR-CHAT-03) — and, in a room match, the flat's
 * address in a room match: the seeker asks and the owner shares, in either order, and only then
 * the exact address and a map pin for both (FR-LST-06: both sides agree). Once shared, a copy
 * button beside each puts the number or the address on the clipboard (to save it or paste it in a
 * maps app).
 *
 * In a person match an owner can show one of their live rooms (T5.4 follow-up): "Show my room"
 * (a list when they have several), then a room card for both; its address then takes the same two
 * steps as a room match's.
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
  const { t, locale } = useT();
  const { contact, address, room, roomOptions } = state;
  const [picking, setPicking] = useState(false);
  // Nothing to share: no numbers while sign-in is by email, and no room or address between them.
  if (!contact.enabled && !address.place && !address.role && !room && roomOptions.length === 0)
    return null;
  return (
    <View style={styles.column}>
      {room ? <RoomCard room={room} name={name} /> : null}
      <View style={styles.bar}>
        {!contact.enabled ? null : contact.numbers ? (
          <View style={styles.pair}>
            <Pressable
              style={[styles.chip, styles.done]}
              onPress={() =>
                void Linking.openURL(`tel:${contact.numbers!.theirs.replace(/\s/g, '')}`)
              }
              accessibilityRole="button"
              accessibilityLabel={t('chat.share.call', { name, number: contact.numbers.theirs })}
              testID="share-numbers"
            >
              <Phone size={18} color={theme.semantic.status.verified.fg} weight="fill" />
              <Text style={[textStyle('label', locale), styles.primary, styles.shrink]} selectable>
                {t('chat.share.numbers', { name, number: contact.numbers.theirs })}
              </Text>
            </Pressable>
            <CopyButton
              value={contact.numbers.theirs.replace(/\s/g, '')}
              label={t('chat.share.copyNumber', { name })}
              testID="share-copy-number"
            />
          </View>
        ) : contact.mine ? (
          <View
            style={[styles.chip, styles.waiting]}
            accessible
            accessibilityLabel={t('chat.share.waiting', { name })}
            testID="share-waiting"
          >
            <Check size={18} color={theme.color.text.secondary} />
            <Text style={[textStyle('label', locale), styles.muted, styles.shrink]}>
              {t('chat.share.waiting', { name })}
            </Text>
          </View>
        ) : (
          <Pressable
            style={styles.chip}
            onPress={onShareNumber}
            disabled={busy}
            accessibilityRole="button"
            accessibilityState={{ disabled: busy }}
            testID="share-number"
          >
            <Phone size={18} color={theme.color.brand.primary} />
            <Text style={[textStyle('label', locale), styles.primary, styles.shrink]}>
              {contact.theirs ? t('chat.share.theirsFirst', { name }) : t('chat.share.number')}
            </Text>
          </Pressable>
        )}

        {address.place ? (
          <View style={styles.pair}>
            <Pressable
              style={[styles.chip, styles.done]}
              onPress={() => {
                const { lat, lng } = address.place!.location;
                void Linking.openURL(
                  Platform.OS === 'android'
                    ? `geo:${lat},${lng}?q=${lat},${lng}`
                    : `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`,
                );
              }}
              accessibilityRole="button"
              accessibilityLabel={t('chat.share.openMap', {
                address: address.place.address ?? t('chat.share.addressPin'),
              })}
              testID="share-address-place"
            >
              <MapPin size={18} color={theme.semantic.status.verified.fg} weight="fill" />
              <Text style={[textStyle('label', locale), styles.primary, styles.shrink]} selectable>
                {address.place.address ?? t('chat.share.addressPin')}
              </Text>
            </Pressable>
            <CopyButton
              value={
                address.place.address ??
                `${address.place.location.lat.toFixed(6)}, ${address.place.location.lng.toFixed(6)}`
              }
              label={t('chat.share.copyAddress')}
              testID="share-copy-address"
            />
          </View>
        ) : address.role === 'owner' ? (
          address.shared ? (
            <Waiting
              label={t('chat.share.offeredWaiting', { name })}
              testID="share-address-waiting"
            />
          ) : address.canShare ? (
            <Action
              label={
                address.requested ? t('chat.share.theyAsked', { name }) : t('chat.share.address')
              }
              busy={busy}
              onPress={onShareAddress}
              testID="share-address"
            />
          ) : address.requested ? (
            // Asked for, but the room has no address yet: say where to add it.
            <Waiting label={t('chat.share.noAddress')} testID="share-address-missing" />
          ) : null
        ) : address.role === 'seeker' ? (
          address.requested ? (
            <Waiting label={t('chat.share.requested', { name })} testID="share-address-waiting" />
          ) : (
            <Action
              label={
                address.shared ? t('chat.share.offered', { name }) : t('chat.share.requestAddress')
              }
              busy={busy}
              onPress={onRequestAddress}
              testID="share-address-request"
            />
          )
        ) : null}
        {!room && roomOptions.length > 0 ? (
          picking && roomOptions.length > 1 ? (
            roomOptions.map((o) => (
              <Pressable
                key={o.listingId}
                style={styles.chip}
                onPress={() => {
                  setPicking(false);
                  onShowRoom(o);
                }}
                disabled={busy}
                accessibilityRole="button"
                accessibilityLabel={t('chat.share.room.showThis', { title: o.title })}
                testID={`share-room-${o.listingId}`}
              >
                <House size={18} color={theme.color.brand.primary} />
                <Text
                  style={[textStyle('label', locale), styles.primary, styles.shrink]}
                  numberOfLines={1}
                >
                  {o.title}
                </Text>
              </Pressable>
            ))
          ) : (
            <Pressable
              style={styles.chip}
              onPress={() =>
                roomOptions.length === 1 ? onShowRoom(roomOptions[0]!) : setPicking(true)
              }
              disabled={busy}
              accessibilityRole="button"
              accessibilityState={{ disabled: busy }}
              testID="share-room"
            >
              <House size={18} color={theme.color.brand.primary} />
              <Text style={[textStyle('label', locale), styles.primary, styles.shrink]}>
                {t('chat.share.room.show')}
              </Text>
            </Pressable>
          )
        ) : null}
      </View>
    </View>
  );
}

/** The room shown in a person match: what Discover shows of it, never its address. */
function RoomCard({ room, name }: { room: NonNullable<SharingState['room']>; name: string }) {
  const { t, locale } = useT();
  const facts = [
    t('chat.share.room.bhk', { n: room.bhk }),
    t('chat.share.room.rent', { amount: formatINR(room.rentPerPersonInr, locale) }),
    ...(room.areaName ? [room.areaName] : []),
  ].join(' · ');
  return (
    <View
      style={[styles.roomCard, !room.live && styles.roomGone]}
      accessible
      accessibilityLabel={[
        room.mine ? t('chat.share.room.yours') : t('chat.share.room.theirs', { name }),
        room.title,
        facts,
        room.live
          ? t('chat.share.room.from', { date: formatDate(room.availableFrom, locale) })
          : t('chat.share.room.gone'),
      ].join(', ')}
      testID="share-room-card"
    >
      {room.coverUrl ? (
        <Image source={{ uri: room.coverUrl }} style={styles.roomCover} accessible={false} />
      ) : (
        <View style={[styles.roomCover, styles.roomCoverEmpty]}>
          <House size={24} color={theme.color.text.secondary} />
        </View>
      )}
      <View style={styles.roomText}>
        <Text style={[textStyle('caption', locale), styles.muted]}>
          {room.mine ? t('chat.share.room.yours') : t('chat.share.room.theirs', { name })}
        </Text>
        <Text style={[textStyle('label', locale), styles.primary]} numberOfLines={1}>
          {room.title}
        </Text>
        <Text style={[textStyle('caption', locale), styles.muted]} numberOfLines={2}>
          {facts}
        </Text>
        <Text style={[textStyle('caption', locale), styles.muted]}>
          {room.live
            ? t('chat.share.room.from', { date: formatDate(room.availableFrom, locale) })
            : t('chat.share.room.gone')}
        </Text>
      </View>
    </View>
  );
}

function Action({
  label,
  busy,
  onPress,
  testID,
}: {
  label: string;
  busy: boolean;
  onPress: () => void;
  testID: string;
}) {
  const { locale } = useT();
  return (
    <Pressable
      style={styles.chip}
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button"
      accessibilityState={{ disabled: busy }}
      testID={testID}
    >
      <MapPin size={18} color={theme.color.brand.primary} />
      <Text style={[textStyle('label', locale), styles.primary, styles.shrink]}>{label}</Text>
    </Pressable>
  );
}

/** Copies a shared number or address; the icon turns to a tick for 2 seconds ("Copied"). */
function CopyButton({ value, label, testID }: { value: string; label: string; testID: string }) {
  const { t } = useT();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  return (
    <Pressable
      style={[styles.copy, copied && styles.done]}
      onPress={async () => {
        try {
          await Clipboard.setStringAsync(value);
        } catch {
          return; // No clipboard (an old web browser): the text stays selectable.
        }
        setCopied(true);
        AccessibilityInfo.announceForAccessibility(t('chat.share.copied'));
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 2000);
      }}
      accessibilityRole="button"
      accessibilityLabel={copied ? t('chat.share.copied') : label}
      testID={testID}
    >
      {copied ? (
        <Check size={20} color={theme.semantic.status.verified.fg} weight="bold" />
      ) : (
        <Copy size={20} color={theme.color.text.primary} />
      )}
    </Pressable>
  );
}

function Waiting({ label, testID }: { label: string; testID: string }) {
  const { locale } = useT();
  return (
    <View
      style={[styles.chip, styles.waiting]}
      accessible
      accessibilityLabel={label}
      testID={testID}
    >
      <Check size={18} color={theme.color.text.secondary} />
      <Text style={[textStyle('label', locale), styles.muted, styles.shrink]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space['2'] },
  column: { gap: theme.space['2'] },
  roomCard: {
    flexDirection: 'row',
    gap: theme.space['3'],
    padding: theme.space['3'],
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.color.border.default,
    backgroundColor: theme.color.bg.surface,
  },
  roomGone: { opacity: 0.6 },
  roomCover: { width: 72, height: 72, borderRadius: theme.radius.md },
  roomCoverEmpty: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.color.bg.app,
  },
  roomText: { flex: 1, gap: 2 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space['2'],
    minHeight: 48,
    paddingHorizontal: theme.space['3'],
    paddingVertical: theme.space['2'],
    borderRadius: theme.radius.full,
    borderWidth: 1,
    borderColor: theme.color.border.strong,
    backgroundColor: theme.color.bg.surface,
    maxWidth: '100%',
  },
  done: {
    borderColor: theme.semantic.status.verified.fg,
    backgroundColor: theme.semantic.status.verified.bg,
  },
  waiting: { backgroundColor: theme.color.bg.app },
  primary: { color: theme.color.text.primary },
  muted: { color: theme.color.text.secondary },
  shrink: { flexShrink: 1 },
  pair: { flexDirection: 'row', alignItems: 'center', gap: theme.space['1'], maxWidth: '100%' },
  copy: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: theme.radius.full,
    borderWidth: 1,
    borderColor: theme.color.border.default,
    backgroundColor: theme.color.bg.surface,
  },
});
