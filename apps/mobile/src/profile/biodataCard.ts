/**
 * The shareable Flat Biodata card (FR-BIO-10): a PNG the API draws from what other members already
 * see (never the number, surname or address), previewed here and handed to the share sheet for
 * WhatsApp or Instagram. On the web build it downloads instead.
 */
import { Platform } from 'react-native';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { fetchWithTimeout } from '@flatrimony/client';
import { config } from '../config';
import { supabase } from '../supabase';

export type CardResult =
  { ok: true; dataUri: string; bytes: Uint8Array } | { ok: false; reason: 'incomplete' | 'failed' };

const toBase64 = (bytes: Uint8Array) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

/** Draws the card in the member's language. */
export async function fetchBiodataCard(locale: 'en' | 'hi'): Promise<CardResult> {
  try {
    const session = supabase ? (await supabase.auth.getSession()).data.session : null;
    const res = await fetchWithTimeout(
      `${config.apiUrl}/v1/me/biodata-card.png?locale=${locale}`,
      {
        headers: {
          'x-app-platform': Platform.OS === 'web' ? 'web' : 'android',
          'x-app-version': config.appVersion,
          ...(session ? { authorization: `Bearer ${session.access_token}` } : {}),
        },
      },
      30_000,
    );
    if (res.status === 409) return { ok: false, reason: 'incomplete' };
    if (!res.ok) return { ok: false, reason: 'failed' };
    const bytes = new Uint8Array(await res.arrayBuffer());
    return { ok: true, bytes, dataUri: `data:image/png;base64,${toBase64(bytes)}` };
  } catch {
    return { ok: false, reason: 'failed' };
  }
}

/** The share sheet (Android), or a download (web). False when neither could start. */
export async function shareBiodataCard(card: { bytes: Uint8Array; dataUri: string }) {
  try {
    if (Platform.OS === 'web') {
      const a = document.createElement('a');
      a.href = card.dataUri;
      a.download = 'flat-biodata.png';
      a.click();
      return true;
    }
    const file = new File(Paths.cache, 'flat-biodata.png');
    if (file.exists) file.delete();
    file.create();
    file.write(card.bytes);
    if (!(await Sharing.isAvailableAsync())) return false;
    await Sharing.shareAsync(file.uri, { mimeType: 'image/png', dialogTitle: 'Flat Biodata' });
    return true;
  } catch {
    return false;
  }
}
