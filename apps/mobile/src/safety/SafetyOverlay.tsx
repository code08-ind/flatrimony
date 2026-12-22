/**
 * Around every screen while safety sharing is live (docs/06 §8.11): a banner at the top ("Sharing
 * live location · ends 7:45 PM · I'm safe"), who the texts could not reach, the link to send
 * yourself, and the floating SOS button. After an SOS, the result full screen: who was alerted and
 * a large "Call 112" (the only emergency number shown).
 */
import type { ReactNode } from 'react';
import { Linking, Modal, Pressable, Share, StyleSheet, Text, View } from 'react-native';
import { SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context';
import { alertOutcome, EMERGENCY_TEL, joinNames } from '@flatrimony/client';
import { formatTime } from '@flatrimony/i18n';
import { textStyle, theme } from '../theme';
import { useT } from '../useT';
import { Phone, ShareNetwork, ShieldCheck, WarningCircle } from '../ui/icons';
import { useSafety } from './SafetyProvider';
import { SosButton } from './SosButton';

/**
 * Wraps the app's screens: while sharing is live the banner sits above them (they move down, and
 * see no top inset of their own), the SOS button floats over them, and an SOS's result covers all.
 */
export function SafetyFrame({ children }: { children: ReactNode }) {
  const { t, locale } = useT();
  const insets = useSafeAreaInsets();
  const safety = useSafety();
  const s = safety.session;

  return (
    <View style={styles.frame}>
      {s && (
        <View style={[styles.bannerWrap, { paddingTop: insets.top + theme.space['2'] }]}>
          <View style={styles.banner} accessibilityRole="summary" testID="safety-banner">
            <ShieldCheck size={22} color={theme.color.white} weight="fill" />
            <Text style={[textStyle('body', locale), styles.bannerText]} numberOfLines={2}>
              {t('safety.share.banner', { time: formatTime(s.expiresAt, locale) })}
            </Text>
            <Pressable
              testID="safety-safe"
              accessibilityRole="button"
              accessibilityLabel={t('safety.share.safe')}
              onPress={() => void safety.end()}
              style={styles.safe}
            >
              <Text style={[textStyle('label', locale), styles.safeText]}>
                {t('safety.share.safe')}
              </Text>
            </Pressable>
          </View>
          {alertOutcome(s).unreached.map((name) => (
            <View key={name} style={styles.warn} accessibilityRole="alert">
              <WarningCircle size={18} color={theme.semantic.status.error.fg} weight="fill" />
              <Text style={[textStyle('caption', locale), styles.warnText]}>
                {t('safety.share.notReached', { name })}
              </Text>
            </View>
          ))}
          {safety.endFailed && (
            <View style={styles.warn} accessibilityRole="alert">
              <WarningCircle size={18} color={theme.semantic.status.error.fg} weight="fill" />
              <Text style={[textStyle('caption', locale), styles.warnText]}>
                {t('safety.share.endError')}
              </Text>
            </View>
          )}
          {safety.locationOff && (
            <View style={styles.warn} accessibilityRole="alert">
              <WarningCircle size={18} color={theme.semantic.status.error.fg} weight="fill" />
              <Text style={[textStyle('caption', locale), styles.warnText]}>
                {t('safety.share.locationOff')}
              </Text>
            </View>
          )}
          {safety.shareUrl && (
            <Pressable
              testID="safety-send-link"
              accessibilityRole="button"
              onPress={() => void Share.share({ message: safety.shareUrl! }).catch(() => {})}
              style={styles.link}
            >
              <ShareNetwork size={18} color={theme.color.brand.primary} />
              <Text style={[textStyle('label', locale), styles.linkText]}>
                {t('safety.share.sendLink')}
              </Text>
            </Pressable>
          )}
        </View>
      )}

      <SafeAreaInsetsContext.Provider value={s ? { ...insets, top: 0 } : insets}>
        <View style={styles.frame}>{children}</View>
      </SafeAreaInsetsContext.Provider>

      {s && !safety.sosResult && !safety.sosSending && (
        <View
          pointerEvents="box-none"
          style={[styles.fab, { bottom: insets.bottom + theme.size.dock + theme.space['4'] }]}
        >
          <SosButton onSos={() => void safety.sos(s.meetupId ?? undefined)} size={64} />
        </View>
      )}

      <SosResult />
    </View>
  );
}

/** After an SOS: who was alerted (or that it failed) and a large "Call 112". */
function SosResult() {
  const { t, locale } = useT();
  const safety = useSafety();
  const result = safety.sosResult;
  if (!result && !safety.sosSending) return null;
  const sent = result?.response ? alertOutcome(result.response.session) : null;
  const names = sent ? [...sent.reached, ...sent.trying] : [];
  const message = !result
    ? t('safety.sos.sending')
    : !result.response
      ? t('safety.sos.failed')
      : result.response.session.alerts.length === 0
        ? t('safety.sos.noContacts')
        : t('safety.sos.sentTo', { names: joinNames(names, locale) });
  return (
    <Modal visible animationType="fade" onRequestClose={safety.dismissSos}>
      <View style={styles.result} testID="sos-result">
        <WarningCircle size={56} color={theme.color.danger} weight="fill" />
        <Text style={[textStyle('h2', locale), styles.resultText]} accessibilityRole="alert">
          {message}
        </Text>
        {sent && sent.unreached.length > 0 && (
          <Text style={[textStyle('body', locale), styles.resultText]}>
            {sent.unreached.map((name) => t('safety.share.notReached', { name })).join('\n')}
          </Text>
        )}
        <Pressable
          testID="sos-call"
          accessibilityRole="button"
          accessibilityLabel={t('safety.sos.call')}
          onPress={() => void Linking.openURL(EMERGENCY_TEL).catch(() => {})}
          style={styles.call}
        >
          <Phone size={28} color={theme.color.white} weight="fill" />
          <Text style={[textStyle('h2', locale), styles.callText]}>{t('safety.sos.call')}</Text>
        </Pressable>
        {!result ? null : (
          <Pressable
            testID="sos-done"
            accessibilityRole="button"
            onPress={safety.dismissSos}
            style={styles.done}
          >
            <Text style={[textStyle('label', locale), styles.doneText]}>
              {t('safety.sos.done')}
            </Text>
          </Pressable>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  frame: { flex: 1 },
  bannerWrap: {
    paddingHorizontal: theme.space['4'],
    paddingBottom: theme.space['2'],
    gap: theme.space['2'],
    backgroundColor: theme.color.bg.app,
  },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space['3'],
    backgroundColor: theme.color.brand.primary,
    borderRadius: theme.radius.full,
    paddingLeft: theme.space['4'],
    paddingRight: theme.space['2'],
    paddingVertical: theme.space['2'],
  },
  bannerText: { flex: 1, color: theme.color.white },
  safe: {
    backgroundColor: theme.color.white,
    borderRadius: theme.radius.full,
    paddingHorizontal: theme.space['4'],
    minHeight: 48,
    justifyContent: 'center',
  },
  safeText: { color: theme.color.brand.primary },
  warn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space['2'],
    backgroundColor: theme.semantic.status.error.bg,
    borderRadius: theme.radius.lg,
    paddingHorizontal: theme.space['4'],
    paddingVertical: theme.space['2'],
  },
  warnText: { flex: 1, color: theme.semantic.status.error.fg },
  link: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: theme.space['2'],
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.full,
    paddingHorizontal: theme.space['4'],
    minHeight: 48,
  },
  linkText: { color: theme.color.brand.primary },
  fab: { position: 'absolute', right: theme.space['5'], zIndex: 10 },
  result: {
    flex: 1,
    backgroundColor: theme.color.bg.app,
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.space['5'],
    padding: theme.space['6'],
  },
  resultText: { color: theme.color.text.primary, textAlign: 'center' },
  call: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.space['3'],
    backgroundColor: theme.color.danger,
    borderRadius: theme.radius.full,
    alignSelf: 'stretch',
    minHeight: 72,
  },
  callText: { color: theme.color.white },
  done: { minHeight: 48, justifyContent: 'center', paddingHorizontal: theme.space['5'] },
  doneText: { color: theme.color.brand.primary },
});
