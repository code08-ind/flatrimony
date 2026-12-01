/**
 * Screenshots off on screens with chats or other members' profiles (FR-CHAT-08; docs/06 §8.9:
 * Android's FLAG_SECURE), while the screen is in front. The first time, the screen explains why
 * (`firstTime` is true once per install). Web and iPhone browsers cannot block screenshots: the
 * hook does nothing there.
 */
import { useCallback, useEffect, useState } from 'react';
import { Platform } from 'react-native';
import { useFocusEffect } from 'expo-router';
import * as ScreenCapture from 'expo-screen-capture';
import { storage } from '../storage';

const SEEN_KEY = 'flatrimony.secureScreenSeen';
const TAG = 'flatrimony-private-screen';

export function useSecureScreen(): { firstTime: boolean; dismiss: () => void } {
  const [firstTime, setFirstTime] = useState(false);

  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== 'android') return;
      void ScreenCapture.preventScreenCaptureAsync(TAG).catch(() => undefined);
      return () => {
        void ScreenCapture.allowScreenCaptureAsync(TAG).catch(() => undefined);
      };
    }, []),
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
