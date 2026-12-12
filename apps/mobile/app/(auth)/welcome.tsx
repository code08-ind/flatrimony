import { StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { SvgXml } from 'react-native-svg';
import type { Locale } from '@flatrimony/i18n';
import { legalUrl } from '../../src/config';
import { setAppLocale } from '../../src/i18n';
import { textStyle, theme } from '../../src/theme';
import { useT } from '../../src/useT';
import { PrimaryButton, SecondaryButton } from '../../src/ui/buttons';
import { LegalConsent } from '../../src/ui/LegalConsent';
import { LOGO_MARK_SVG } from '../../src/ui/logo-mark';
import { Screen } from '../../src/ui/Screen';

/**
 * M01 Welcome + language (FR-AUTH-05, FR-AUTH-07; docs/06 §8.1): the brand, one promise, and the
 * language choice that starts sign-up. Nothing else competes for attention: one hero, one headline,
 * one supporting line; the two language buttons and the legal line sit at the bottom.
 */
export default function Welcome() {
  const { t, raw, locale } = useT();

  const choose = async (next: Locale) => {
    await setAppLocale(next);
    router.push('/phone');
  };

  return (
    <Screen
      footer={
        <>
          <Text style={[textStyle('micro', locale), styles.overline]}>
            {t('welcome.chooseLanguage')}
          </Text>
          <View style={styles.languages}>
            <View style={styles.half}>
              <PrimaryButton
                testID="continue-en"
                locale="en"
                label={t('language.english')}
                accessibilityLabel={t('language.continueEnglish')}
                trailingArrow={false}
                onPress={() => void choose('en')}
              />
            </View>
            <View style={styles.half}>
              <SecondaryButton
                testID="continue-hi"
                locale="hi"
                label={t('language.hindi')}
                accessibilityLabel={t('language.continueHindi')}
                trailingArrow={false}
                onPress={() => void choose('hi')}
              />
            </View>
          </View>
          <LegalConsent
            text={raw('legal.consent')}
            locale={locale}
            termsUrl={legalUrl('terms', locale)}
            privacyUrl={legalUrl('privacy', locale)}
          />
        </>
      }
    >
      <View style={styles.hero}>
        <View style={styles.mark} accessibilityElementsHidden importantForAccessibility="no">
          <SvgXml xml={LOGO_MARK_SVG} width={96} height={96} />
        </View>
        <View style={styles.brand}>
          <Text style={styles.word} accessibilityRole="header">
            Flatrimony
          </Text>
          <Text style={[textStyle('body', locale), styles.secondary]}>{t('app.tagline')}</Text>
        </View>
        <View style={styles.claim}>
          <Text style={[textStyle('display', locale), styles.center]}>{t('app.notDating')}</Text>
          <Text style={[textStyle('bodyLg', locale), styles.center, styles.secondary]}>
            {t('app.promise')}
          </Text>
        </View>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  hero: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.space['8'],
    paddingVertical: theme.space['6'],
  },
  mark: {
    width: 168,
    height: 168,
    borderRadius: theme.radius.full,
    backgroundColor: theme.color.brand.primarySubtle,
    alignItems: 'center',
    justifyContent: 'center',
  },
  brand: { alignItems: 'center', gap: theme.space['1'] },
  word: {
    fontFamily: 'PlusJakartaSans_800ExtraBold',
    fontSize: 32,
    lineHeight: 38,
    color: theme.color.text.primary,
  },
  claim: { gap: theme.space['2'], maxWidth: 340 },
  center: { textAlign: 'center' },
  secondary: { color: theme.color.text.secondary },
  overline: { color: theme.color.text.secondary, textAlign: 'center', textTransform: 'uppercase' },
  languages: { flexDirection: 'row', gap: theme.space['3'] },
  half: { flex: 1 },
});
