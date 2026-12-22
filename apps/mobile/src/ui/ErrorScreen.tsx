import { StyleSheet, Text, View } from 'react-native';
import { textStyle, theme } from '../theme';
import { useT } from '../useT';
import { PrimaryButton } from './buttons';
import { WarningCircle } from './icons';

/** A screen that failed while rendering: say so and offer another try. */
export function ErrorScreen({ onRetry }: { onRetry: () => void }) {
  const { t, locale } = useT();
  return (
    <View style={styles.wrap} accessibilityRole="alert">
      <WarningCircle size={40} color={theme.color.danger} />
      <Text style={[textStyle('h2', locale), styles.title]}>{t('state.errorTitle')}</Text>
      <Text style={[textStyle('body', locale), styles.body]}>{t('state.errorBody')}</Text>
      <PrimaryButton
        locale={locale}
        label={t('state.retry')}
        trailingArrow={false}
        onPress={onRetry}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.space['4'],
    padding: theme.layout.screenPaddingMobile,
    backgroundColor: theme.color.bg.app,
  },
  title: { color: theme.color.text.primary, textAlign: 'center' },
  body: { color: theme.color.text.secondary, textAlign: 'center' },
});
