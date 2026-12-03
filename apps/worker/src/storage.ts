/** Supabase Storage with the service-role key (server side only, like the API). */
import { StorageClient } from '@supabase/storage-js';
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
