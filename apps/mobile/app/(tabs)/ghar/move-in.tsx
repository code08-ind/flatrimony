import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { formatDate, formatTime, type MessageKey } from '@flatrimony/i18n';
import { MOVE_IN_LIMITS, type MoveInLog } from '@flatrimony/shared';
import { useMe } from '../../../src/me';
import {
  fetchMoveInLog,
  removeMoveInItem,
  signMoveInLog,
  startMoveInLog,
} from '../../../src/stay/api';
import { captureMoveInPhoto } from '../../../src/stay/capture';
import { exportMoveInPdf } from '../../../src/stay/exportPdf';
import { refreshStay } from '../../../src/stay/status';
import type { Stay } from '@flatrimony/shared';
import { textStyle, theme } from '../../../src/theme';
import { useT } from '../../../src/useT';
import { BackButton, PrimaryButton, SecondaryButton } from '../../../src/ui/buttons';
import { confirmAction } from '../../../src/ui/confirm';
import { Camera, LockSimple, MapPin } from '../../../src/ui/icons';
import { Notice } from '../../../src/ui/Notice';
import { Screen } from '../../../src/ui/Screen';

const ERRORS: Record<string, MessageKey> = {
  'move_in.locked': 'moveIn.errorLocked',
  'move_in.not_active': 'moveIn.notActive',
  // A photo processed in the background that was not added (docs/05 §8.17).
  'photo.explicit_content': 'moveIn.errorRefused',
  'photo.log_full': 'moveIn.errorFull',
  'photo.not_allowed': 'moveIn.notActive',
  'validation.failed': 'moveIn.errorPhoto',
  upload: 'moveIn.errorPhoto',
};

/**
 * Move-in log (v1.1; FR-MOVE-01, 02; docs/06 §8.14): camera-first photos per room or item with an
 * optional note and place; everyone living there signs; then it is locked with a fingerprint
 * (SHA-256) and read-only. A photo added after someone signed clears the signatures.
 */
export default function MoveInScreen() {
  const { t, locale } = useT();
  const { me } = useMe();
  const [stayId, setStayId] = useState<string | null>(null);
  const [stay, setStay] = useState<Stay | null>(null);
  const [log, setLog] = useState<MoveInLog | null | undefined>(undefined);
  const [room, setRoom] = useState('');
  const [note, setNote] = useState('');
  const [withPlace, setWithPlace] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const s = await refreshStay();
    if (!s) {
      setLog(null);
      return;
    }
    setStayId(s.id);
    setStay(s);
    const res = await fetchMoveInLog(s.id);
    if (res.ok) setLog(res.data);
    else setError('moveIn.error');
  }, []);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const run = async (
    work: () => Promise<{ ok: true; data: MoveInLog } | { ok: false; code: string }>,
  ) => {
    setBusy(true);
    try {
      const res = await work();
      if (res.ok) {
        setLog(res.data);
        setError(null);
        return true;
      }
      if (res.code !== 'cancelled') setError(ERRORS[res.code] ?? 'moveIn.error');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const take = async () => {
    if (!log) return;
    if (!room.trim()) return setError('moveIn.roomNeeded');
    if (!stayId) return;
    const added = await run(() =>
      captureMoveInPhoto(stayId, log.id, { roomLabel: room.trim(), note: note.trim(), withPlace }),
    );
    if (added) setNote('');
  };

  const remove = async (itemId: string) => {
    if (!log) return;
    const yes = await confirmAction({
      title: t('moveIn.removeTitle'),
      message: t('moveIn.removeBody'),
      confirmLabel: t('moveIn.remove'),
      cancelLabel: t('common.cancel'),
    });
    if (yes) await run(() => removeMoveInItem(log.id, itemId));
  };

  const sign = async () => {
    if (!log) return;
    const yes = await confirmAction({
      title: t('moveIn.signTitle'),
      message: t('moveIn.signBody'),
      confirmLabel: t('moveIn.sign'),
      cancelLabel: t('common.cancel'),
    });
    if (yes) await run(() => signMoveInLog(log.id));
  };

  const iSigned = !!log?.signatures.some((s) => s.userId === me?.id);

  return (
    <Screen>
      <BackButton
        label={t('common.back')}
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/ghar'))}
      />
      <Text style={textStyle('display', locale)} accessibilityRole="header">
        {t('moveIn.title')}
      </Text>
      <Text style={[textStyle('body', locale), styles.secondary]}>{t('moveIn.intro')}</Text>
      {error ? <Notice tone="error" message={t(error)} locale={locale} /> : null}
      {log === undefined && !error ? <ActivityIndicator color={theme.color.brand.primary} /> : null}

      {log === null && stayId ? (
        <PrimaryButton
          label={t('moveIn.start')}
          onPress={() => void run(() => startMoveInLog(stayId))}
          disabled={busy}
          locale={locale}
          trailingArrow={false}
          testID="move-in-start"
        />
      ) : null}

      {log?.lockedAt ? (
        <View style={[styles.card, styles.lockedCard]} testID="move-in-locked">
          <View style={styles.row}>
            <LockSimple size={20} color={theme.semantic.status.verified.fg} weight="fill" />
            <Text style={[textStyle('label', locale), styles.primary, styles.flex]}>
              {t('moveIn.locked', { date: formatDate(log.lockedAt, locale) })}
            </Text>
          </View>
          {log.contentHash ? (
            <Text style={[textStyle('caption', locale), styles.secondary]} selectable>
              {t('moveIn.hash', { hash: `${log.contentHash.slice(0, 16)}…` })}
            </Text>
          ) : null}
        </View>
      ) : null}

      {log && !log.lockedAt ? (
        <View style={styles.card} testID="move-in-add">
          <Text style={[textStyle('label', locale), styles.secondary]}>{t('moveIn.room')}</Text>
          <TextInput
            style={[textStyle('body', locale), styles.input]}
            value={room}
            onChangeText={setRoom}
            maxLength={MOVE_IN_LIMITS.roomMaxChars}
            placeholder={t('moveIn.roomPlaceholder')}
            placeholderTextColor={theme.color.text.secondary}
            accessibilityLabel={t('moveIn.room')}
            testID="move-in-room"
          />
          <Text style={[textStyle('label', locale), styles.secondary]}>{t('moveIn.note')}</Text>
          <TextInput
            style={[textStyle('body', locale), styles.input]}
            value={note}
            onChangeText={setNote}
            maxLength={MOVE_IN_LIMITS.noteMaxChars}
            placeholder={t('moveIn.notePlaceholder')}
            placeholderTextColor={theme.color.text.secondary}
            accessibilityLabel={t('moveIn.note')}
            testID="move-in-note"
          />
          <View style={styles.row}>
            <Text style={[textStyle('body', locale), styles.primary, styles.flex]}>
              {t('moveIn.withPlace')}
            </Text>
            <Switch
              value={withPlace}
              onValueChange={setWithPlace}
              trackColor={{ true: theme.color.brand.primary, false: theme.color.border.strong }}
              thumbColor={theme.color.white}
              accessibilityLabel={t('moveIn.withPlace')}
            />
          </View>
          <PrimaryButton
            label={t('moveIn.take')}
            onPress={() => void take()}
            disabled={busy}
            locale={locale}
            trailingArrow={false}
            testID="move-in-take"
          />
        </View>
      ) : null}

      {log && log.items.length === 0 ? (
        <Text style={[textStyle('body', locale), styles.secondary]}>{t('moveIn.none')}</Text>
      ) : null}
      {log?.items.map((item) => (
        <View key={item.id} style={styles.card} testID={`move-in-item-${item.id}`}>
          {item.url ? (
            <Image
              source={{ uri: item.url }}
              style={styles.photo}
              accessibilityLabel={item.roomLabel}
              resizeMode="cover"
            />
          ) : (
            <View style={[styles.photo, styles.noPhoto]}>
              <Camera size={28} color={theme.color.text.secondary} />
            </View>
          )}
          <Text style={[textStyle('label', locale), styles.primary]}>{item.roomLabel}</Text>
          {item.note ? (
            <Text style={[textStyle('body', locale), styles.primary]}>{item.note}</Text>
          ) : null}
          <Text style={[textStyle('caption', locale), styles.secondary]}>
            {t('moveIn.taken', {
              date: `${formatDate(item.takenAt, locale)}, ${formatTime(item.takenAt, locale)}`,
            })}
          </Text>
          {item.location ? (
            <View style={styles.row}>
              <MapPin size={14} color={theme.color.text.secondary} />
              <Text style={[textStyle('caption', locale), styles.secondary]}>
                {t('moveIn.placeAdded')}
              </Text>
            </View>
          ) : null}
          {!log.lockedAt && item.addedBy === me?.id ? (
            <Pressable
              onPress={() => void remove(item.id)}
              accessibilityRole="button"
              style={styles.link}
              testID={`move-in-remove-${item.id}`}
            >
              <Text style={[textStyle('label', locale), styles.brand]}>{t('moveIn.remove')}</Text>
            </Pressable>
          ) : null}
        </View>
      ))}

      {log && stay && log.items.length > 0 ? (
        <SecondaryButton
          label={t('moveIn.pdf.export')}
          onPress={() => {
            setBusy(true);
            void exportMoveInPdf(log, stay, t as Parameters<typeof exportMoveInPdf>[2], locale)
              .then((ok) => !ok && setError('moveIn.pdf.exportError'))
              .finally(() => setBusy(false));
          }}
          disabled={busy}
          locale={locale}
          trailingArrow={false}
          testID="move-in-export"
        />
      ) : null}
      {log && !log.lockedAt && log.items.length > 0 ? (
        <View style={styles.card} testID="move-in-sign-card">
          {log.waitingFor.length && log.signatures.length ? (
            <Text style={[textStyle('body', locale), styles.secondary]} testID="move-in-waiting">
              {t('moveIn.waiting', { names: log.waitingFor.map((w) => w.displayName).join(', ') })}
            </Text>
          ) : null}
          {iSigned ? (
            <Text style={[textStyle('body', locale), styles.primary]} testID="move-in-signed">
              {t('moveIn.signed')}
            </Text>
          ) : (
            <SecondaryButton
              label={t('moveIn.sign')}
              onPress={() => void sign()}
              disabled={busy}
              locale={locale}
              trailingArrow={false}
              testID="move-in-sign"
            />
          )}
        </View>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  primary: { color: theme.color.text.primary },
  secondary: { color: theme.color.text.secondary },
  brand: { color: theme.color.brand.primary },
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: theme.space['2'], minHeight: 32 },
  card: {
    gap: theme.space['2'],
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    padding: theme.space['4'],
  },
  lockedCard: { borderWidth: 1, borderColor: theme.semantic.status.verified.fg },
  input: {
    minHeight: 48,
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.color.border.strong,
    paddingHorizontal: theme.space['3'],
    color: theme.color.text.primary,
    backgroundColor: theme.color.bg.app,
  },
  photo: { width: '100%', aspectRatio: 4 / 3, borderRadius: theme.radius.md },
  noPhoto: { alignItems: 'center', justifyContent: 'center', backgroundColor: theme.color.bg.app },
  link: { minHeight: 48, justifyContent: 'center' },
});
