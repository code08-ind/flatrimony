/**
 * The SOS button (docs/06 §6 `SafetyButton`, §8.11): hold for 2 seconds, with a filling ring and
 * haptics, to send an SOS. Letting go early cancels. Screen readers get a plain button that asks
 * first (docs/06 §12: SOS is also available without a long press).
 */
import { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import Svg, { Circle } from 'react-native-svg';
import { textStyle, theme } from '../theme';
import { useT } from '../useT';
import { confirmAction } from '../ui/confirm';
import { Siren } from '../ui/icons';

export const HOLD_MS = 2_000;
const AnimatedCircle = Animated.createAnimatedComponent(Circle);

export function SosButton({
  onSos,
  size = 72,
  testID = 'sos-button',
}: {
  onSos: () => void;
  size?: number;
  testID?: string;
}) {
  const { t, locale } = useT();
  const progress = useRef(new Animated.Value(0)).current;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [holding, setHolding] = useState(false);
  const [screenReader, setScreenReader] = useState(false);

  useEffect(() => {
    void AccessibilityInfo.isScreenReaderEnabled().then(setScreenReader);
    const sub = AccessibilityInfo.addEventListener('screenReaderChanged', setScreenReader);
    return () => {
      sub.remove();
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setHolding(false);
    progress.stopAnimation();
    Animated.timing(progress, { toValue: 0, duration: 150, useNativeDriver: false }).start();
  };

  const begin = () => {
    setHolding(true);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    Animated.timing(progress, {
      toValue: 1,
      duration: HOLD_MS,
      easing: Easing.linear,
      useNativeDriver: false,
    }).start();
    timer.current = setTimeout(() => {
      timer.current = null;
      setHolding(false);
      progress.setValue(0);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
      onSos();
    }, HOLD_MS);
  };

  // With a screen reader: a plain tap that asks first.
  const tapWithReader = async () => {
    const yes = await confirmAction({
      title: t('safety.sos.menu'),
      message: t('safety.sos.holdHint'),
      confirmLabel: t('safety.sos.menu'),
      cancelLabel: t('common.cancel'),
    });
    if (yes) onSos();
  };

  const stroke = 5;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  return (
    <View style={styles.wrap}>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={t('safety.sos.hold')}
        accessibilityHint={t('safety.sos.holdHint')}
        onPressIn={screenReader ? undefined : begin}
        onPressOut={screenReader ? undefined : cancel}
        onPress={screenReader ? () => void tapWithReader() : undefined}
        style={[
          styles.button,
          { width: size, height: size, borderRadius: size / 2 },
          holding && styles.holding,
        ]}
      >
        <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
          <AnimatedCircle
            cx={size / 2}
            cy={size / 2}
            r={r}
            stroke={theme.color.white}
            strokeWidth={stroke}
            fill="none"
            strokeDasharray={`${c} ${c}`}
            strokeDashoffset={progress.interpolate({ inputRange: [0, 1], outputRange: [c, 0] })}
            strokeLinecap="round"
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
          />
        </Svg>
        <Siren size={size * 0.33} color={theme.color.white} weight="fill" />
        <Text style={[textStyle('caption', locale), styles.label]}>SOS</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center' },
  button: {
    backgroundColor: theme.color.danger,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 6,
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
  },
  holding: { transform: [{ scale: 1.06 }] },
  label: { color: theme.color.white, fontFamily: 'PlusJakartaSans_800ExtraBold' },
});
