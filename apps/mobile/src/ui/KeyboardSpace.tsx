import type { ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, StyleSheet } from 'react-native';

/**
 * Keeps what is inside above the keyboard. The app draws edge to edge, where Android no longer
 * shrinks the window for the keyboard by itself, so the space is added here. (Not on the web
 * preview: browsers scroll the field into view.)
 */
export function KeyboardSpace({ children }: { children: ReactNode }) {
  return (
    <KeyboardAvoidingView
      style={styles.fill}
      behavior={Platform.OS === 'web' ? undefined : 'padding'}
    >
      {children}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
