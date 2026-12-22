import { StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { textStyle, theme } from '../src/theme';
import { useT } from '../src/useT';
import { PrimaryButton } from '../src/ui/buttons';

/** A link to a screen this version of the app does not have. */
export default function NotFound() {
  const { t, locale } = useT();
  const router = useRouter();
  return (
    <View style={styles.wrap}>
      <Text accessibilityRole="header" style={[textStyle('h2', locale), styles.title]}>
        {t('state.notFoundTitle')}
      </Text>
      <Text style={[textStyle('body', locale), styles.body]}>{t('state.notFoundBody')}</Text>
      <PrimaryButton
        locale={locale}
        label={t('state.goHome')}
        trailingArrow={false}
        onPress={() => router.replace('/')}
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
