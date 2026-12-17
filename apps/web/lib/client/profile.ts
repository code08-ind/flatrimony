'use client';

/**
 * Editing the Flat Biodata on the website (T2.11; docs/05 §8.3), as the Android app does: every
 * save sends If-Match (docs/05 §6.2), so an edit made from an older copy cannot undo a newer change
 * from another device; on 412 the latest profile is loaded and the page asks to check and save
 * again. Photos go through the signed upload URL and are processed in the background.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchWithTimeout,
  photoErrorKey,
  pollUpload,
  profileSaveErrorKey,
  readMe,
} from '@flatrimony/client';
import type { MessageKey } from '@flatrimony/i18n';
import { Me, PhotoUploadStatus, PhotoUploadUrlResponse, ReferenceData } from '@flatrimony/shared';
import { api, NetworkError, problemCode } from './api';
import { useT } from './app-context';
import { toJpeg } from './listings';
import { useMe } from './me';

export function useProfileSave() {
  const { etag, set, refresh } = useMe();
  const { locale } = useT();
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const [saved, setSaved] = useState(false);

  const save = useCallback(
    async (path: string, method: 'PUT' | 'PATCH' | 'DELETE', body?: unknown): Promise<boolean> => {
      if (inFlight.current) return false;
      inFlight.current = true;
      setBusy(true);
      setError(null);
      setSaved(false);
      try {
        const res = await api(path, {
          method,
          ...(body !== undefined ? { body } : {}),
          locale,
          ...(etag ? { ifMatch: etag } : {}),
        });
        if (res.status === 200 || res.status === 201) {
          const parsed = Me.safeParse(res.body);
          if (parsed.success) {
            set(parsed.data, res.etag);
            setSaved(true);
            return true;
          }
          setError('onboarding.errors.generic');
          return false;
        }
        if (res.status === 204) {
          await refresh();
          setSaved(true);
          return true;
        }
        if (res.status === 412) await refresh();
        const fields = (res.body as { errors?: { code?: unknown }[] } | null)?.errors ?? [];
        setError(
          profileSaveErrorKey(
            res.status,
            problemCode(res.body),
            fields.map((f) => String(f.code)),
          ),
        );
        return false;
      } catch (err) {
        setError(profileSaveErrorKey(err instanceof NetworkError ? 'network' : 500));
        return false;
      } finally {
        inFlight.current = false;
        setBusy(false);
      }
    },
    [etag, set, refresh, locale],
  );
  return { save, busy, error, saved };
}

/** Areas and scenario questions in the page's language (GET /reference). */
export function useReference() {
  const { locale } = useT();
  const [data, setData] = useState<ReferenceData | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    setFailed(false);
    try {
      const res = await api('/reference', { locale });
      const parsed = ReferenceData.safeParse(res.body);
      if (!parsed.success) throw new Error('reference');
      setData(parsed.data);
    } catch {
      setFailed(true);
    }
  }, [locale]);
  useEffect(() => {
    void load();
  }, [load]);
  return { data, failed, retry: load };
}

type Done = { ok: true } | { ok: false; error: MessageKey; status?: number };

/**
 * A photo the member picked becomes a JPEG of at most 1600 px drawn on a canvas (upright, without
 * its metadata), is PUT with the signed URL and confirmed at `position`; the API processes it in
 * the background (T1.14) and this waits until it is on the profile.
 */
export async function addProfilePhoto(
  file: File,
  position: number,
  ifMatch?: string,
): Promise<Done> {
  let blob: Blob;
  try {
    blob = await toJpeg(file);
  } catch {
    return { ok: false, error: 'profile.photos.errors.format' };
  }
  try {
    const url = await api('/me/photos/upload-url', {
      method: 'POST',
      body: { contentType: 'image/jpeg', sizeBytes: blob.size },
    });
    const parsed = PhotoUploadUrlResponse.safeParse(url.body);
    if (url.status !== 200 || !parsed.success)
      return { ok: false, error: photoErrorKey(url.status, url.body), status: url.status };
    const put = await fetchWithTimeout(
      parsed.data.uploadUrl,
      { method: 'PUT', headers: { 'content-type': 'image/jpeg' }, body: blob },
      60_000,
    );
    if (!put.ok)
      return {
        ok: false,
        error:
          put.status === 413 ? 'profile.photos.errors.tooLarge' : 'profile.photos.errors.failed',
      };
    const confirm = await api('/me/photos', {
      method: 'POST',
      body: { storageKey: parsed.data.storageKey, position },
      ...(ifMatch ? { ifMatch } : {}),
    });
    const queued = PhotoUploadStatus.safeParse(confirm.body);
    if (confirm.status !== 202 || !queued.success)
      return {
        ok: false,
        error: photoErrorKey(confirm.status, confirm.body),
        status: confirm.status,
      };
    const upload = await pollUpload(async () => {
      const res = await api(`/me/photo-uploads/${queued.data.id}`);
      const status = PhotoUploadStatus.safeParse(res.body);
      return res.status === 200 && status.success ? status.data : null;
    });
    if (upload === 'timeout') return { ok: false, error: 'profile.photos.errors.stillProcessing' };
    if (upload.status === 'done') return { ok: true };
    return {
      ok: false,
      error: photoErrorKey(422, { errors: [{ code: upload.error ?? undefined }] }),
    };
  } catch {
    return { ok: false, error: 'profile.photos.errors.failed' };
  }
}

/** New photo order (the first is the main photo); the updated profile, or why not. */
export async function reorderPhotos(photoIds: string[], ifMatch?: string) {
  const res = await api('/me/photos/order', {
    method: 'PATCH',
    body: { photoIds },
    ...(ifMatch ? { ifMatch } : {}),
  });
  const me = res.status === 200 ? readMe(res.body) : null;
  return me
    ? ({ ok: true, me, etag: res.etag } as const)
    : ({
        ok: false,
        error: photoErrorKey(res.status, res.body, 'reorder'),
        status: res.status,
      } as const);
}

export async function removePhoto(id: string, ifMatch?: string): Promise<Done> {
  const res = await api(`/me/photos/${id}`, {
    method: 'DELETE',
    ...(ifMatch ? { ifMatch } : {}),
  });
  return res.status === 204
    ? { ok: true }
    : { ok: false, error: photoErrorKey(res.status, res.body, 'remove'), status: res.status };
}
