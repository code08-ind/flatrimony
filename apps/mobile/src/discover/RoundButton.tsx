import type { ReactNode } from 'react';
import { Pressable, StyleSheet } from 'react-native';
import { theme } from '../theme';

/** A round icon button (the deck's like and pass), with a label for screen readers. */
export function RoundButton({
  label,
  icon,
  onPress,
  disabled = false,
  large = false,
  testID,
}: {
  label: string;
  icon: ReactNode;
  onPress: () => void;
  disabled?: boolean;
  large?: boolean;
  testID?: string;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        large && styles.large,
        pressed && styles.pressed,
        disabled && styles.disabled,
      ]}
    >
      {icon}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    width: 64,
    height: 64,
    borderRadius: theme.radius.full,
    backgroundColor: theme.color.bg.surface,
    alignItems: 'center',
    justifyContent: 'center',
    ...theme.elevation['1'],
  },
  large: { width: 76, height: 76 },
  pressed: { transform: [{ scale: 0.94 }] },
  disabled: { opacity: 0.5 },
});
