import { Stack } from 'expo-router';
import { theme } from '../../../src/theme';

/** A deep link into the stack keeps Ghar underneath it. */
export const unstable_settings = { anchor: 'index' };

/** Ghar (v1.1, docs/06 §8.14): the overview and the move-in log (deposits next). */
export default function GharLayout() {
  return (
    <Stack
      screenOptions={{ headerShown: false, contentStyle: { backgroundColor: theme.color.bg.app } }}
    />
  );
}
