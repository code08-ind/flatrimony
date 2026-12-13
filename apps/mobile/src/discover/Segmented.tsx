import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { Locale } from '@flatrimony/i18n';
import { textStyle, theme } from '../theme';

export interface Segment<T extends string> {
  value: T;
  /** Shown, or (with an icon only) read by screen readers. */
  label: string;
  icon?: (selected: boolean) => ReactNode;
}

/**
 * A compact segmented control (docs/06 §3.3 controls): one choice of a few, as a radio group.
 * With `iconOnly`, segments show their icon and keep the label for screen readers.
 */
export function Segmented<T extends string>({
  segments,
  value,
  onChange,
  label,
  locale,
  iconOnly = false,
  stretch = false,
  testID,
}: {
  segments: Segment<T>[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  locale: Locale;
  iconOnly?: boolean;
  stretch?: boolean;
  /** Each segment gets `${testID}-${value}`. */
  testID?: string;
}) {
  return (
    <View
      style={[styles.track, stretch && styles.stretch]}
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
    >
      {segments.map((s) => {
        const selected = s.value === value;
        return (
          <Pressable
            key={s.value}
            onPress={() => onChange(s.value)}
            accessibilityRole="radio"
            accessibilityLabel={s.label}
            accessibilityState={{ checked: selected }}
            aria-checked={selected}
            testID={testID ? `${testID}-${s.value}` : undefined}
            style={[
              styles.segment,
              stretch && styles.flex,
              iconOnly && styles.iconSegment,
              selected && styles.selected,
            ]}
          >
            {/* The icon never takes the touch: on Android an SVG under the finger can keep a tap
                from reaching the segment inside a list header. */}
            {s.icon ? <View pointerEvents="none">{s.icon(selected)}</View> : null}
            {iconOnly ? null : (
              <Text
                style={[textStyle('label', locale), selected ? styles.selectedText : styles.text]}
              >
                {s.label}
              </Text>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    flexDirection: 'row',
    alignSelf: 'flex-start',
    padding: 3,
    gap: 2,
    borderRadius: theme.radius.full,
    backgroundColor: theme.color.bg.surface,
    borderWidth: 1,
    borderColor: theme.color.border.default,
  },
  stretch: { alignSelf: 'stretch' },
  flex: { flex: 1 },
  segment: {
    minHeight: 40,
    paddingHorizontal: theme.space['4'],
    borderRadius: theme.radius.full,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.space['2'],
  },
  iconSegment: { minWidth: 44, paddingHorizontal: theme.space['3'] },
  selected: { backgroundColor: theme.color.brand.primary },
  text: { color: theme.color.text.secondary },
  selectedText: { color: theme.color.white },
});
