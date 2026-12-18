/**
 * Live video tours in the chat (FR-SAFE-06): offered when one of the two is relocating. Starting
 * one opens the provider's room in the in-app browser and tells the other member; while a tour is
 * on, both see it here with Join and End. Checked every 15 s while the chat is open. The vendor is
 * Blocked: locally a test room stands in.
 */
import { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import { VideoTour, VideoTourState } from '@flatrimony/shared';
import { api } from '../api';
import { textStyle, theme } from '../theme';
import { useT } from '../useT';
import { PrimaryButton, SecondaryButton } from '../ui/buttons';
import { VideoCamera } from '../ui/icons';
import { Notice } from '../ui/Notice';

const POLL_MS = 15_000;

export function VideoTourBar({
  matchId,
  meId,
  name,
}: {
  matchId: string;
  meId: string | undefined;
  name: string;
}) {
  const { t, locale } = useT();
  const [state, setState] = useState<VideoTourState | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api(`/matches/${matchId}/video-tour`);
      const parsed = VideoTourState.safeParse(res.body);
      if (res.status === 200 && parsed.success) setState(parsed.data);
    } catch {
      // Next time.
    }
  }, [matchId]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  if (!state?.allowed) return null;

  const open = (url: string) =>
    WebBrowser.openBrowserAsync(url, { showInRecents: true }).catch(() => undefined);

  const start = async () => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const res = await api(`/matches/${matchId}/video-tours`, { method: 'POST' });
      const tour = VideoTour.safeParse(res.body);
      if (res.status !== 201 || !tour.success) return setFailed(true);
      setState({ allowed: true, tour: tour.data });
      await open(tour.data.joinUrl);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const end = async () => {
    setBusy(true);
    try {
      await api(`/matches/${matchId}/video-tours/end`, { method: 'POST' });
    } catch {
      // The tour ends by itself after 30 minutes.
    } finally {
      setBusy(false);
      void load();
    }
  };

  const tour = state.tour;
  return (
    <View style={styles.wrap} testID="video-tour">
      {failed ? <Notice tone="error" message={t('chat.videoTour.error')} locale={locale} /> : null}
      {tour ? (
        <View style={styles.card} testID="video-tour-live" accessibilityLiveRegion="polite">
          <Text style={[textStyle('label', locale), styles.primary]}>
            {tour.startedBy && tour.startedBy !== meId
              ? t('chat.videoTour.liveBy', { name })
              : t('chat.videoTour.live')}
          </Text>
          <Text style={[textStyle('caption', locale), styles.muted]}>
            {t('chat.videoTour.notice')}
          </Text>
          <PrimaryButton
            label={t('chat.videoTour.join')}
            onPress={() => void open(tour.joinUrl)}
            locale={locale}
            trailingArrow={false}
            testID="video-tour-join"
          />
          <SecondaryButton
            label={t('chat.videoTour.end')}
            onPress={() => void end()}
            disabled={busy}
            locale={locale}
            trailingArrow={false}
            testID="video-tour-end"
          />
        </View>
      ) : (
        <Pressable
          style={styles.chip}
          onPress={() => void start()}
          disabled={busy}
          accessibilityRole="button"
          accessibilityHint={t('chat.videoTour.hint')}
          testID="video-tour-start"
        >
          <VideoCamera size={18} color={theme.color.brand.primary} />
          <Text style={[textStyle('label', locale), styles.primary]}>
            {t('chat.videoTour.start')}
          </Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: theme.space['2'] },
  card: {
    gap: theme.space['2'],
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    padding: theme.space['3'],
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: theme.space['2'],
    minHeight: 40,
    paddingHorizontal: theme.space['3'],
    borderRadius: theme.radius.full,
    borderWidth: 1,
    borderColor: theme.color.border.default,
  },
  primary: { color: theme.color.text.primary },
  muted: { color: theme.color.text.secondary },
});
