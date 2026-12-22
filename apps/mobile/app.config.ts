import type { ExpoConfig } from 'expo/config';
import { withAndroidManifest, type ConfigPlugin } from 'expo/config-plugins';

/**
 * Env-driven Expo config (docs/03 §3). Only public values reach the bundle (docs/03 §5.1):
 * API base URL, Supabase anon key, Sentry DSN, PostHog key. Never put secrets here.
 *
 * The Android package id `in.flatrimony.app` follows the app's name, Flatrimony (T0.3, decided
 * 16 Dec 2026). It cannot change once the app is on Play.
 */
const APP_ENV = process.env.APP_ENV ?? 'local';

/**
 * The Expo (EAS) project the app belongs to: builds, credentials and push tokens (T5.7). Public,
 * not a secret; EAS_PROJECT_ID overrides it (a fork or a test project).
 */
const EAS_PROJECT_ID = process.env.EAS_PROJECT_ID ?? '3fb3d029-b986-4572-836c-efce79130d9a';

/**
 * Local builds only (the Android E2E run, docs/03 §8.1): the app talks to the local stack over
 * plain HTTP (the emulator reaches the host at 10.0.2.2), which Android blocks by default in release
 * builds. Staging and production builds never get this.
 */
const withLocalCleartext: ConfigPlugin = (cfg) =>
  withAndroidManifest(cfg, (mod) => {
    const app = mod.modResults.manifest.application?.[0];
    if (app) app.$['android:usesCleartextTraffic'] = 'true';
    return mod;
  });

/**
 * Maps SDK for Android key (Discover's map view, T16.5; FR-DISC-01). It ends up in the app's
 * manifest, so it is not a secret: restrict it in Google Cloud to this package id and the
 * signing certificate, and to the Maps SDK for Android API. Empty: the app has no Map toggle.
 */
const MAPS_ANDROID_API_KEY = (process.env.GOOGLE_MAPS_ANDROID_API_KEY ?? '').trim();

/**
 * Builds that upload their source maps to Sentry, so crash reports show our code rather than the
 * shrunk one. Only where all three are set (EAS builds and updates): without the token the upload
 * fails the build. Set or unset them everywhere at once: the plugin is part of the fingerprint
 * (runtimeVersion), so an update made without it never reaches builds made with it.
 */
const SENTRY_UPLOAD =
  process.env.SENTRY_ORG && process.env.SENTRY_PROJECT && process.env.SENTRY_AUTH_TOKEN
    ? { organization: process.env.SENTRY_ORG, project: process.env.SENTRY_PROJECT }
    : null;

const config: ExpoConfig = {
  name: APP_ENV === 'production' ? 'Flatrimony' : `Flatrimony (${APP_ENV})`,
  slug: 'flatrimony',
  scheme: 'flatrimony',
  version: '0.1.0',
  orientation: 'portrait',
  userInterfaceStyle: 'light',
  // 'web' is ONLY the local design-preview target for QA in a browser (there is no Android SDK on
  // the dev machine yet); the product web app is apps/web (Next.js).
  platforms: ['android', 'web'],
  // Flatrimony's own mark (assets/brand/mark.svg, original artwork): a home with two flatmates.
  icon: './assets/brand/icon.png',
  android: {
    adaptiveIcon: {
      foregroundImage: './assets/brand/adaptive-icon.png',
      // Android 13+ themed icons tint this one-colour version.
      monochromeImage: './assets/brand/monochrome-icon.png',
      backgroundColor: '#4A2FBD',
    },
    // Permissions a library may ask for and the app never uses: no sound recording, no drawing over
    // other apps, no location in the background.
    blockedPermissions: [
      'android.permission.RECORD_AUDIO',
      'android.permission.SYSTEM_ALERT_WINDOW',
      'android.permission.ACCESS_BACKGROUND_LOCATION',
    ],
    package: APP_ENV === 'production' ? 'in.flatrimony.app' : `in.flatrimony.app.${APP_ENV}`,
    // Firebase's client config for push (FCM, T5.7). It holds a Google API key, so it never goes
    // in the repo: EAS builds get it from the GOOGLE_SERVICES_JSON file variable (`eas env`).
    ...(process.env.GOOGLE_SERVICES_JSON
      ? { googleServicesFile: process.env.GOOGLE_SERVICES_JSON }
      : {}),
    // react-native-maps reads the key from the manifest (Expo writes it from this field).
    ...(MAPS_ANDROID_API_KEY ? { config: { googleMaps: { apiKey: MAPS_ANDROID_API_KEY } } } : {}),
  },
  runtimeVersion: { policy: 'fingerprint' },
  plugins: [
    'expo-router',
    // The launch screen: the mark on the app's background (Matcha milk), as the first screen.
    [
      'expo-splash-screen',
      { image: './assets/brand/splash-icon.png', imageWidth: 160, backgroundColor: '#F5F2EA' },
    ],
    'expo-font',
    'expo-localization',
    'expo-secure-store',
    // Google Play Billing for Move Pass and boosts bought in the app (T16.8). Play requires its own
    // billing for digital features unlocked in the app; the API verifies every purchase.
    'expo-iap',
    // The move-in log's PDF goes to the system share sheet (FR-MOVE-04).
    'expo-sharing',
    // Photos come from the system photo picker (no storage permission on Android 13+); the picker
    // never opens the camera (T2.11). Its `cameraPermission` stays unset: `false` would block
    // android.permission.CAMERA for the whole app, and the walkthrough recorder needs it (T3.11).
    ['expo-image-picker', { microphonePermission: false }],
    // The listing walkthrough is recorded in the app (T3.7; FR-LST-05), without sound: camera
    // permission only, no microphone.
    [
      'expo-camera',
      {
        cameraPermission:
          'Flatrimony uses the camera to record the walkthrough video of your flat.',
        microphonePermission: false,
        recordAudioAndroid: false,
      },
    ],
    'expo-video',
    // Push (T5.7): Android 13+ asks for the notification permission; channels are made in the
    // app. Tokens need the EAS project id (T1.12, Blocked) before any push can arrive.
    'expo-notifications',
    // Safety sharing (T5.6; FR-SAFE-02): location while the app is open only. Background location
    // needs Play's declaration and its own review (docs/07 T5.6), so it stays off.
    [
      'expo-location',
      {
        locationWhenInUsePermission:
          'Flatrimony shares your location with your trusted contacts while you share it during a visit, or send an SOS.',
        isAndroidBackgroundLocationEnabled: false,
        isAndroidForegroundServiceEnabled: false,
      },
    ],
    // Release builds go through R8 (docs/runbooks/security-checklist.md, T6.8): unused code and
    // resources are removed and class names obfuscated, so the APK is smaller and harder to read.
    // The Android E2E run (assembleRelease, journeys 1–4) exercises the shrunk build.
    [
      'expo-build-properties',
      {
        android: {
          enableMinifyInReleaseBuilds: true,
          enableShrinkResourcesInReleaseBuilds: true,
          // react-native-maps brings WorkManager 2.9.1 (and Room 2.5.0), which start with the app.
          // Their own rules keep these classes but not the constructors they are created with, and
          // the R8 in our Android Gradle plugin then removes those: the app crashed at launch.
          extraProguardRules: [
            '-keep class * extends androidx.room.RoomDatabase { <init>(); }',
            '-keep class * extends androidx.work.InputMerger { <init>(); }',
          ].join('\n'),
        },
      },
    ],
    ...(SENTRY_UPLOAD
      ? [['@sentry/react-native/expo', SENTRY_UPLOAD] as [string, typeof SENTRY_UPLOAD]]
      : []),
  ],
  experiments: { typedRoutes: true },
  extra: {
    appEnv: APP_ENV,
    apiUrl: process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:8080',
    webUrl: process.env.EXPO_PUBLIC_WEB_URL ?? 'http://localhost:3000',
    supabaseUrl: process.env.EXPO_PUBLIC_SUPABASE_URL ?? '',
    supabaseAnonKey: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '',
    sentryDsn: process.env.EXPO_PUBLIC_SENTRY_DSN ?? '',
    posthogKey: process.env.EXPO_PUBLIC_POSTHOG_KEY ?? '',
    // Play Integrity standard requests (T3.6/T3.7); empty until the Play Console project exists.
    playIntegrityCloudProject: process.env.EXPO_PUBLIC_PLAY_INTEGRITY_CLOUD_PROJECT ?? '',
    // Discover's map view exists only in builds made with a Maps key (the key itself is not here).
    mapEnabled: MAPS_ANDROID_API_KEY !== '',
    eas: { projectId: EAS_PROJECT_ID },
  },
};

// Only when APP_ENV=local is set explicitly (the E2E build does): a build that forgot APP_ENV never
// allows plain HTTP. Debug builds allow it anyway for Metro.
export default process.env.APP_ENV === 'local' ? withLocalCleartext(config) : config;
