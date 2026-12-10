import { Platform, StyleSheet, Switch, Text, View } from 'react-native';
import { useMe } from '../me';
import { useProfileSave } from './save';
import { textStyle, theme } from '../theme';
import { useT } from '../useT';
import { Notice } from '../ui/Notice';

/**
 * "Hide my age" (FR-PRIV-04): Discover cards and profile detail show other members no age. Saves at
 * once (PATCH /me { hideAge }); the switch shows the saved state, so a failed save flips back.
 */
export function HideAgeRow() {
  const { t, locale } = useT();
  const { me } = useMe();
  const saving = useProfileSave();
  if (!me) return null;
  return (
    <View style={styles.card} testID="hide-age">
      <View style={styles.row}>
        <View style={styles.text}>
          <Text style={[textStyle('h3', locale), { color: theme.color.text.primary }]}>
            {t('profile.hideAge.title')}
          </Text>
          <Text style={[textStyle('body', locale), { color: theme.color.text.secondary }]}>
            {t('profile.hideAge.sub')}
          </Text>
        </View>
        <Switch
          value={me.hideAge ?? false}
          disabled={saving.busy}
          accessibilityLabel={t('profile.hideAge.title')}
          testID="hide-age-switch"
          onValueChange={(hideAge) =>
            void saving.save('/me', 'PATCH', { hideAge }, { leave: false })
          }
          trackColor={{ false: theme.color.border.default, true: theme.color.brand.primary }}
          thumbColor={Platform.OS === 'android' ? theme.color.white : undefined}
        />
      </View>
      {saving.error && <Notice tone="error" locale={locale} message={t(saving.error)} />}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    padding: theme.layout.cardPadding,
    gap: theme.space['2'],
    ...theme.elevation['1'],
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: theme.space['3'] },
  text: { flex: 1, gap: theme.space['1'] },
});
