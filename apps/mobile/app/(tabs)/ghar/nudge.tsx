import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { formatDate, formatTime, type MessageKey } from '@flatrimony/i18n';
import { NUDGE_TEMPLATES, type NudgeTemplate, type Nudges, type Stay } from '@flatrimony/shared';
import { fetchNudges, sendNudge } from '../../../src/stay/api';
import { refreshStay } from '../../../src/stay/status';
import { textStyle, theme } from '../../../src/theme';
import { useT } from '../../../src/useT';
import { BackButton } from '../../../src/ui/buttons';
import { BellRinging } from '../../../src/ui/icons';
import { Notice } from '../../../src/ui/Notice';
import { Screen } from '../../../src/ui/Screen';

/**
 * Send a nudge (v1.2; FR-HOME-03; docs/06 §8.14): a template reminder to everyone else living
 * there. Nobody sees who sent it (the copy says so, and says when there are only two of you).
 * Three a day per member.
 */
export default function NudgeScreen() {
  const { t, locale } = useT();
  const [stay, setStay] = useState<Stay | null>(null);
  const [nudges, setNudges] = useState<Nudges | null>(null);
  const [notice, setNotice] = useState<{ tone: 'info' | 'error'; key: MessageKey } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const s = await refreshStay();
    setStay(s);
    if (!s) return;
    const res = await fetchNudges(s.id);
    if (res.ok) setNudges(res.data);
    else setNotice({ tone: 'error', key: 'nudges.error' });
  }, []);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const living = stay?.members.filter((m) => !m.leftOn) ?? [];
  const canSend = stay?.status === 'active' && (nudges?.leftToday ?? 0) > 0;

  const send = async (template: NudgeTemplate) => {
    if (!stay || busy) return;
    setBusy(true);
    try {
      const res = await sendNudge(stay.id, template);
      if (res.ok) setNotice({ tone: 'info', key: 'nudges.sent' });
      else if (res.code === 'nudge.daily_limit') setNotice({ tone: 'info', key: 'nudges.limit' });
      else setNotice({ tone: 'error', key: 'nudges.error' });
      await load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <BackButton
        label={t('common.back')}
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/ghar'))}
      />
      <Text style={textStyle('display', locale)} accessibilityRole="header">
        {t('nudges.title')}
      </Text>
      <Text style={[textStyle('body', locale), styles.secondary]}>{t('nudges.intro')}</Text>
      {living.length === 2 ? (
        <Text style={[textStyle('caption', locale), styles.secondary]} testID="nudge-two">
          {t('nudges.twoOfYou')}
        </Text>
      ) : null}
      {notice ? <Notice tone={notice.tone} message={t(notice.key)} locale={locale} /> : null}
      {nudges === null && !notice ? <ActivityIndicator color={theme.color.brand.primary} /> : null}

      {nudges ? (
        <>
          <Text
            style={[textStyle('label', locale), canSend ? styles.brand : styles.secondary]}
            accessibilityLiveRegion="polite"
            testID="nudge-left"
          >
            {t('nudges.left', { count: nudges.leftToday })}
          </Text>
          {NUDGE_TEMPLATES.map((tpl) => (
            <Pressable
              key={tpl}
              style={({ pressed }) => [
                styles.option,
                !canSend && styles.disabled,
                pressed && styles.pressed,
              ]}
              onPress={() => void send(tpl)}
              disabled={!canSend || busy}
              accessibilityRole="button"
              accessibilityState={{ disabled: !canSend || busy }}
              testID={`nudge-${tpl}`}
            >
              <BellRinging size={22} color={theme.color.brand.primary} />
              <Text style={[textStyle('body', locale), styles.primary, styles.flex]}>
                {t(`nudges.templates.${tpl}`)}
              </Text>
            </Pressable>
          ))}

          <Text style={[textStyle('h3', locale), styles.primary]} accessibilityRole="header">
            {t('nudges.recent')}
          </Text>
          {nudges.data.length === 0 ? (
            <Text style={[textStyle('body', locale), styles.secondary]}>{t('nudges.none')}</Text>
          ) : (
            <View style={styles.recent} testID="nudge-recent">
              {nudges.data.map((n, i) => (
                <View key={`${n.createdAt}-${i}`} style={styles.row}>
                  <Text style={[textStyle('body', locale), styles.primary, styles.flex]}>
                    {t(`nudges.templates.${n.template}`)}
                  </Text>
                  <Text style={[textStyle('caption', locale), styles.secondary]}>
                    {formatDate(n.createdAt, locale)}, {formatTime(n.createdAt, locale)}
                  </Text>
                </View>
              ))}
            </View>
          )}
        </>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  primary: { color: theme.color.text.primary },
  secondary: { color: theme.color.text.secondary },
  brand: { color: theme.color.brand.primary },
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: theme.space['3'] },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space['3'],
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    padding: theme.space['4'],
    minHeight: 56,
  },
  disabled: { opacity: 0.5 },
  pressed: { opacity: 0.85 },
  recent: { gap: theme.space['2'] },
});
