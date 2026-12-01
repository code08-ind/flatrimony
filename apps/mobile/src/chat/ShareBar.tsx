import { Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import type { SharingState } from '@flatrimony/shared';
import { textStyle, theme } from '../theme';
import { useT } from '../useT';
import { Check, MapPin, Phone } from '../ui/icons';

/**
 * Above the composer (docs/06 §8.9): the number chip — "Share my number" → "You shared · waiting
 * for Meera" → "Numbers shared" with theirs to call (FR-CHAT-03) — and, in a room match, the flat's
 * address: the owner's "Share the flat's address", then the exact address and a map pin for both
 * (FR-LST-06).
 */
export function ShareBar({
  state,
  name,
  busy,
  onShareNumber,
  onShareAddress,
}: {
  state: SharingState;
  name: string;
  busy: boolean;
  onShareNumber: () => void;
  onShareAddress: () => void;
}) {
  const { t, locale } = useT();
  const { contact, address } = state;
  return (
    <View style={styles.bar}>
      {contact.numbers ? (
        <Pressable
          style={[styles.chip, styles.done]}
          onPress={() => void Linking.openURL(`tel:${contact.numbers!.theirs.replace(/\s/g, '')}`)}
          accessibilityRole="button"
          accessibilityLabel={t('chat.share.call', { name, number: contact.numbers.theirs })}
          testID="share-numbers"
        >
          <Phone size={18} color={theme.semantic.status.verified.fg} weight="fill" />
          <Text style={[textStyle('label', locale), styles.primary]} selectable>
            {t('chat.share.numbers', { name, number: contact.numbers.theirs })}
          </Text>
        </Pressable>
      ) : contact.mine ? (
        <View style={[styles.chip, styles.waiting]} testID="share-waiting">
          <Check size={18} color={theme.color.text.secondary} />
          <Text style={[textStyle('label', locale), styles.muted]}>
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
          <Text style={[textStyle('label', locale), styles.primary]}>
            {contact.theirs ? t('chat.share.theirsFirst', { name }) : t('chat.share.number')}
          </Text>
        </Pressable>
      )}

      {address.place ? (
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
      ) : address.canShare && !address.shared ? (
        <Pressable
          style={styles.chip}
          onPress={onShareAddress}
          disabled={busy}
          accessibilityRole="button"
          accessibilityState={{ disabled: busy }}
          testID="share-address"
        >
          <MapPin size={18} color={theme.color.brand.primary} />
          <Text style={[textStyle('label', locale), styles.primary]}>
            {t('chat.share.address')}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space['2'] },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space['2'],
    minHeight: 40,
    paddingHorizontal: theme.space['3'],
    paddingVertical: theme.space['2'],
    borderRadius: theme.radius.full,
    borderWidth: 1,
    borderColor: theme.color.border.default,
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
});
