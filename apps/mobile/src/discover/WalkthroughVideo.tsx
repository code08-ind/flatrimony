import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useEventListener } from 'expo';
import { useVideoPlayer, VideoView } from 'expo-video';
import { textStyle, theme } from '../theme';
import { useT } from '../useT';

/** The owner's walkthrough, filmed in the app (FR-LST-04): plays when asked to, never by itself. */
export function WalkthroughVideo({ uri }: { uri: string }) {
  const { t, locale } = useT();
  const [failed, setFailed] = useState(false);
  const player = useVideoPlayer(uri);
  useEventListener(player, 'statusChange', ({ status }) => {
    if (status === 'error') setFailed(true);
  });
  return (
    <View style={styles.block}>
      <Text style={[textStyle('label', locale), styles.muted]}>{t('discover.detail.video')}</Text>
      {failed ? (
        <Text style={[textStyle('body', locale), styles.muted]}>
          {t('discover.detail.videoError')}
        </Text>
      ) : (
        <VideoView
          player={player}
          style={styles.video}
          nativeControls
          contentFit="contain"
          accessibilityLabel={t('discover.detail.video')}
          testID="detail-video"
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  block: { gap: theme.space['2'] },
  muted: { color: theme.color.text.secondary },
  video: {
    width: '100%',
    aspectRatio: 4 / 3,
    borderRadius: theme.radius.lg,
    backgroundColor: theme.color.text.primary,
  },
});
