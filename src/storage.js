// Where uploaded files live: a Cloud Storage bucket in production, a folder on
// disk for local runs and tests. Nothing here is ever public; the app streams
// files to signed-in users.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { GoogleAuth } from 'google-auth-library';

function diskStorage(dir) {
  const full = (key) => path.join(dir, key);
  return {
    async put(key, buffer) {
      await fsp.mkdir(path.dirname(full(key)), { recursive: true });
      await fsp.writeFile(full(key), buffer);
    },
    async stream(key) { await fsp.access(full(key)); return fs.createReadStream(full(key)); },
  };
}

function bucketStorage(bucket) {
  const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/devstorage.read_write'] });
  const call = async (url, options = {}) => {
    const token = await auth.getAccessToken();
    const res = await fetch(url, { ...options, headers: { ...options.headers, Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`File storage answered ${res.status}`);
    return res;
  };
  const b = encodeURIComponent(bucket);
  return {
    async put(key, buffer, contentType) {
      await call(`https://storage.googleapis.com/upload/storage/v1/b/${b}/o?uploadType=media&name=${encodeURIComponent(key)}`, {
        method: 'POST', headers: { 'Content-Type': contentType }, body: buffer,
      });
    },
    async stream(key) {
      const res = await call(`https://storage.googleapis.com/storage/v1/b/${b}/o/${encodeURIComponent(key)}?alt=media`);
      return Readable.fromWeb(res.body);
    },
  };
}

export function createStorage(config) {
  if (config.files.bucket) return bucketStorage(config.files.bucket);
  if (config.files.dir) return diskStorage(config.files.dir);
  return null; // uploads are switched off
}
