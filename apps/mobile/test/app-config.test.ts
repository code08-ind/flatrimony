import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExpoConfig } from 'expo/config';
import { LOGO_MARK_SVG } from '../src/ui/logo-mark';

/** Loads app.config.ts as a build with this APP_ENV would. */
async function configFor(appEnv: string | undefined): Promise<ExpoConfig & { mods?: unknown }> {
  vi.resetModules();
  vi.stubEnv('APP_ENV', appEnv);
  return (await import('../app.config')).default;
}

afterEach(() => vi.unstubAllEnvs());

describe('app.config: plain HTTP only for local builds (T2.12)', () => {
  it('local builds (the Android E2E run) add the cleartext manifest change', async () => {
    const local = await configFor('local');
    expect(local.mods).toBeDefined();
  });

  it.each(['staging', 'production', undefined])(
    '%s builds never allow cleartext traffic',
    async (env) => {
      const config = await configFor(env);
      expect(config.mods).toBeUndefined();
      expect(JSON.stringify(config)).not.toContain('usesCleartextTraffic');
    },
  );
});

describe('app.config: Android permissions', () => {
  const pluginOptions = (config: ExpoConfig, name: string) => {
    const entry = config.plugins?.find((p) => (Array.isArray(p) ? p[0] : p) === name);
    return (Array.isArray(entry) ? entry[1] : {}) as Record<string, unknown>;
  };

  it('nothing blocks the camera the walkthrough recorder needs (T3.11)', async () => {
    const config = await configFor('production');
    // expo-image-picker's `cameraPermission: false` removes CAMERA from the merged manifest.
    expect(pluginOptions(config, 'expo-image-picker').cameraPermission).not.toBe(false);
    expect(pluginOptions(config, 'expo-camera').cameraPermission).toEqual(expect.any(String));
    expect(config.android?.blockedPermissions ?? []).not.toContain('android.permission.CAMERA');
  });

  it('no microphone anywhere (walkthroughs are silent)', async () => {
    const config = await configFor('production');
    expect(pluginOptions(config, 'expo-image-picker').microphonePermission).toBe(false);
    expect(pluginOptions(config, 'expo-camera').microphonePermission).toBe(false);
  });
});

describe('app.config: the icon and launch screen are our own artwork (T0.13)', () => {
  it('every icon file exists, and the mark references nothing outside itself', async () => {
    const { existsSync, readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const config = await configFor('production');
    const root = join(__dirname, '..');
    const splash = (config.plugins ?? []).find(
      (p) => Array.isArray(p) && p[0] === 'expo-splash-screen',
    ) as [string, { image: string }] | undefined;
    const files = [
      config.icon,
      config.android?.adaptiveIcon?.foregroundImage,
      config.android?.adaptiveIcon?.monochromeImage,
      splash?.[1].image,
    ];
    for (const f of files) {
      expect(f).toBeTruthy();
      expect(existsSync(join(root, f!)), f).toBe(true);
    }
    // The icons are drawn from this file (scripts/brand-images.mjs), the logo on the app's screens.
    const mark = readFileSync(join(root, '../../docs/assets/logo/flatrimony-mark.svg'), 'utf8');
    expect(mark).not.toMatch(/href|<image|url\(/);
    const shapes = (svg: string) => svg.match(/ d="[^"]+"/g);
    expect(shapes(LOGO_MARK_SVG)).toEqual(shapes(mark));
  });
});

describe('app.config: the Maps key (T16.5)', () => {
  it('without a key: no map key in the manifest, and the Map toggle is off', async () => {
    vi.stubEnv('GOOGLE_MAPS_ANDROID_API_KEY', '');
    const config = await configFor('production');
    expect(config.android?.config?.googleMaps).toBeUndefined();
    expect((config.extra as { mapEnabled: boolean }).mapEnabled).toBe(false);
  });

  it('with a key: it goes in the Android config, and the toggle shows', async () => {
    vi.stubEnv('GOOGLE_MAPS_ANDROID_API_KEY', ' test-maps-key ');
    const config = await configFor('production');
    expect(config.android?.config?.googleMaps?.apiKey).toBe('test-maps-key');
    expect((config.extra as { mapEnabled: boolean }).mapEnabled).toBe(true);
    // The key reaches the manifest only; the JavaScript bundle's public config never carries it.
    expect(JSON.stringify(config.extra)).not.toContain('test-maps-key');
  });
});

describe('app.config: the shrunk release build', () => {
  it('keeps the constructors WorkManager needs at launch (react-native-maps)', async () => {
    const plugins = (await configFor('production')).plugins ?? [];
    const entry = plugins.find((p) => Array.isArray(p) && p[0] === 'expo-build-properties');
    const rules = (entry as [string, { android: { extraProguardRules: string } }])[1].android
      .extraProguardRules;
    expect(rules).toContain('extends androidx.room.RoomDatabase { <init>(); }');
    expect(rules).toContain('extends androidx.work.InputMerger { <init>(); }');
  });
});

describe('app.config: source maps for Sentry', () => {
  const hasSentry = (config: ExpoConfig) => JSON.stringify(config.plugins).includes('sentry');

  it('are uploaded only by builds that have the organisation, the project and the token', async () => {
    expect(hasSentry(await configFor('production'))).toBe(false);
    vi.stubEnv('SENTRY_ORG', 'org');
    vi.stubEnv('SENTRY_PROJECT', 'app');
    expect(hasSentry(await configFor('production'))).toBe(false);
    vi.stubEnv('SENTRY_AUTH_TOKEN', 'token-value');
    const config = await configFor('production');
    expect(hasSentry(config)).toBe(true);
    // The token is read from the environment by the upload; it must never enter the app's config.
    expect(JSON.stringify(config)).not.toContain('token-value');
  });
});
