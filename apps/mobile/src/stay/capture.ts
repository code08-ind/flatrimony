/**
 * One move-in log photo (FR-MOVE-01): taken with the camera (camera-first, docs/06 §8.14), scaled
 * down and saved as JPEG, uploaded with the signed URL and confirmed with its room, note, the time
 * it was taken and, if the member chose, where. The API re-encodes it without metadata.
 */
import * as ImagePicker from 'expo-image-picker';
import * as Location from 'expo-location';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { fetchWithTimeout } from '@flatrimony/client';
import type { MoveInLog } from '@flatrimony/shared';
import { resizeFor } from '../profile/logic';
import { addMoveInItem, moveInUploadUrl, type StayResult } from './api';

/** One location fix within a few seconds, or none (the photo is added without a place). */
async function place(): Promise<{ lat: number; lng: number } | undefined> {
  try {
    const perm = await Location.requestForegroundPermissionsAsync();
    if (perm.status !== 'granted') return undefined;
    const fix = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
      new Promise<null>((r) => setTimeout(() => r(null), 8_000)),
    ]);
    return fix ? { lat: fix.coords.latitude, lng: fix.coords.longitude } : undefined;
  } catch {
    return undefined;
  }
}

export async function captureMoveInPhoto(
  stayId: string,
  logId: string,
  details: { roomLabel: string; note?: string; withPlace: boolean },
): Promise<StayResult<MoveInLog> | { ok: false; code: 'cancelled' }> {
  const picked = await ImagePicker.launchCameraAsync({
    mediaTypes: ['images'],
    quality: 1,
    exif: false,
  });
  if (picked.canceled || !picked.assets[0]) return { ok: false, code: 'cancelled' };
  const takenAt = new Date().toISOString();
  const asset = picked.assets[0];
  try {
    const context = ImageManipulator.manipulate(asset.uri);
    const size = resizeFor(asset.width, asset.height);
    if (size) context.resize(size);
    const image = await context.renderAsync();
    const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.85 });
    const blob = await (await fetch(saved.uri)).blob();
    const url = await moveInUploadUrl(logId, blob.size);
    if (!url.ok) return url;
    const put = await fetchWithTimeout(
      url.data.uploadUrl,
      { method: 'PUT', headers: { 'content-type': 'image/jpeg' }, body: blob },
      60_000,
    );
    if (!put.ok) return { ok: false, code: 'upload' };
    const location = details.withPlace ? await place() : undefined;
    return addMoveInItem(stayId, logId, {
      storageKey: url.data.storageKey,
      roomLabel: details.roomLabel,
      ...(details.note ? { note: details.note } : {}),
      takenAt,
      ...(location ? { location } : {}),
    });
  } catch {
    return { ok: false, code: 'upload' };
  }
}
