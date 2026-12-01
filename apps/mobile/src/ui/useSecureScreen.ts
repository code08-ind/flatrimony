/**
 * Screenshots off on screens with chats or other members' profiles (FR-CHAT-08; docs/06 §8.9:
 * Android's FLAG_SECURE), while the screen is in front. The first time, the screen explains why
 * (`firstTime` is true once per install). Web and iPhone browsers cannot block screenshots: the
 * hook does nothing there.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { useFocusEffect } from 'expo-router';
import * as ScreenCapture from 'expo-screen-capture';
import { storage } from '../storage';

const SEEN_KEY = 'flatrimony.secureScreenSeen';

export function useSecureScreen(): { firstTime: boolean; dismiss: () => void } {
  const [firstTime, setFirstTime] = useState(false);
  // A tag per screen: expo-screen-capture allows screenshots again only when no tag is left, so a
  // chat losing focus to a profile opened from it never lifts the profile's protection.
  const tag = useRef(`flatrimony-private-${Math.random().toString(36).slice(2)}`).current;

  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== 'android') return;
      void ScreenCapture.preventScreenCaptureAsync(tag).catch(() => undefined);
      return () => {
        void ScreenCapture.allowScreenCaptureAsync(tag).catch(() => undefined);
      };
    }, [tag]),
  );

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    let live = true;
    void storage
      .getItem(SEEN_KEY)
      .then((seen) => live && !seen && setFirstTime(true))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const dismiss = useCallback(() => {
    setFirstTime(false);
    void storage.setItem(SEEN_KEY, '1').catch(() => undefined);
  }, []);

  return { firstTime, dismiss };
}
