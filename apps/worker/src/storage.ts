/** Supabase Storage with the service-role key (server side only, like the API). */
import { StorageClient } from '@supabase/storage-js';
import { AwsClient } from 'aws4fetch';
import type { ObjectRemover } from './tasks/photo-uploads.js';

export function supabaseStorage(supabaseUrl: string, serviceRoleKey: string): ObjectRemover {
  const client = new StorageClient(`${supabaseUrl.replace(/\/$/, '')}/storage/v1`, {
    apikey: serviceRoleKey,
    authorization: `Bearer ${serviceRoleKey}`,
  });
  return {
    async remove(bucket, keys) {
      if (keys.length === 0) return;
      const { error } = await client.from(bucket).remove(keys);
      if (error) throw error;
    },
  };
}

/** Objects in any bucket: what the privacy jobs need (T6.5). Server side only. */
export interface ObjectStore {
  download(bucket: string, key: string): Promise<Buffer | null>;
  upload(bucket: string, key: string, data: Buffer, contentType: string): Promise<void>;
  remove(bucket: string, keys: string[]): Promise<void>;
  /** Object keys under a folder (recursively, one level of sub-folders deep is enough here). */
  list(bucket: string, prefix: string): Promise<string[]>;
}

export function supabaseObjects(supabaseUrl: string, serviceRoleKey: string): ObjectStore {
  const client = new StorageClient(`${supabaseUrl.replace(/\/$/, '')}/storage/v1`, {
    apikey: serviceRoleKey,
    authorization: `Bearer ${serviceRoleKey}`,
  });
  const list = async (bucket: string, prefix: string): Promise<string[]> => {
    const { data, error } = await client.from(bucket).list(prefix, { limit: 1000 });
    if (error) throw error;
    const out: string[] = [];
    for (const o of data) {
      const key = `${prefix}/${o.name}`;
      if (o.id) out.push(key);
      else out.push(...(await list(bucket, key))); // a folder
    }
    return out;
  };
  return {
    async download(bucket, key) {
      const { data, error } = await client.from(bucket).download(key);
      if (error) {
        const status = (error as { statusCode?: string }).statusCode;
        if (status === '404' || /not found/i.test(error.message)) return null;
        throw error;
      }
      return Buffer.from(await data.arrayBuffer());
    },
    async upload(bucket, key, data, contentType) {
      const { error } = await client.from(bucket).upload(key, data, { contentType, upsert: true });
      if (error) throw error;
    },
    async remove(bucket, keys) {
      for (let i = 0; i < keys.length; i += 100) {
        const { error } = await client.from(bucket).remove(keys.slice(i, i + 100));
        if (error) throw error;
      }
    },
    list,
  };
}

/** Walkthrough videos in Cloudflare R2, through its S3 API like the API's lib/video-storage.ts. */
export interface VideoRemover {
  remove(keys: string[]): Promise<void>;
}

export function r2Videos(settings: {
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  fetchImpl?: typeof fetch;
}): VideoRemover {
  const aws = new AwsClient({
    accessKeyId: settings.accessKeyId,
    secretAccessKey: settings.secretAccessKey,
    service: 's3',
    region: settings.region,
  });
  const doFetch = settings.fetchImpl ?? fetch;
  const base = `${settings.endpoint.replace(/[/]$/, '')}/${settings.bucket}`;
  return {
    async remove(keys) {
      for (const key of keys) {
        const path = key.split('/').map(encodeURIComponent).join('/');
        const res = await doFetch(await aws.sign(`${base}/${path}`, { method: 'DELETE' }), {
          signal: AbortSignal.timeout(15_000),
        });
        // Already gone is done (S3 answers 204 for a missing key; some answer 404).
        if (!res.ok && res.status !== 404) throw new Error(`video storage DELETE ${res.status}`);
      }
    },
  };
}
