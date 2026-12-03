// Test harness: a real Postgres database, the real app, and a tiny browser stand-in.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createPool } from '../src/db.js';
import { migrate } from '../scripts/migrate.js';
import { hashSecret } from '../src/secrets.js';

// Fake Google: the "code" in the callback is the email; these are the profiles.
export const GOOGLE_PROFILES = {
  'orders@whlabs.com': { email: 'orders@whlabs.com', email_verified: true, hd: 'whlabs.com', name: 'Orders Desk' },
  'ryan@whlabs.com': { email: 'ryan@whlabs.com', email_verified: true, hd: 'whlabs.com', name: 'Ryan' },
  'someone@gmail.com': { email: 'someone@gmail.com', email_verified: true, name: 'Outsider' },
  'spoof@whlabs.com': { email: 'spoof@whlabs.com', email_verified: true, hd: 'elsewhere.com', name: 'Spoof' },
};

export async function startApp({ sheetRead, claudeCall, pdfConvert, mailSend } = {}) {
  const config = loadConfig({
    NODE_ENV: 'test',
    SESSION_SECRET: 'test-secret-test-secret-test-secret-1234',
    DB_HOST: process.env.DB_HOST || 'localhost',
    DB_PORT: process.env.DB_PORT || '5432',
    DB_NAME: process.env.DB_NAME || 'whlabsapp_test',
    DB_USER: process.env.DB_USER || 'whlabsapp',
    DB_PASSWORD: process.env.DB_PASSWORD || 'whlabsapp',
    GOOGLE_CLIENT_ID: 'test-client',
    GOOGLE_CLIENT_SECRET: 'test-secret',
    BOOTSTRAP_ADMIN_EMAIL: 'orders@whlabs.com',
    FILES_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'whl-files-')),
  });
  if (!config.db.database.endsWith('_test')) throw new Error('Tests only run against a database whose name ends in _test');
  config.google.exchangeCode = async (code) => {
    const profile = GOOGLE_PROFILES[code];
    if (!profile) throw new Error('bad code');
    return profile;
  };
  if (sheetRead) config.sheets.read = sheetRead; // a stand-in for the lab's spreadsheet
  if (claudeCall) config.claude.call = claudeCall; // a stand-in for the Claude API
  if (pdfConvert) config.pdf.convert = pdfConvert; // a stand-in for LibreOffice
  if (mailSend) config.mail.send = mailSend; // a stand-in for the lab's mailbox
  const pool = createPool(config.db);
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(pool, undefined, () => {});
  const app = createApp({ config, pool });
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    config, pool, base,
    browser: () => new Browser(base),
    // Creates an app account directly and returns a browser signed in as it.
    async signedIn({ username, roles, department = null, displayName = username }) {
      await pool.query(
        `INSERT INTO users (display_name, auth_type, username, roles, department, password_hash)
         VALUES ($1, 'local', $2, $3, $4, $5)`,
        [displayName, username, roles, department, await hashSecret('test-password-1')],
      );
      const b = new Browser(base);
      const r = await b.post('/auth/password', { username, password: 'test-password-1' });
      if (r.status !== 200) throw new Error(`sign-in failed for ${username}`);
      return b;
    },
    async stop() {
      await new Promise((resolve) => server.close(resolve));
      await pool.end();
    },
  };
}

// Keeps cookies between requests like a browser would.
export class Browser {
  constructor(base) { this.base = base; this.cookies = new Map(); }

  async request(method, path, body, { headers = {}, raw = false } = {}) {
    const res = await fetch(this.base + path, {
      method,
      redirect: 'manual',
      headers: {
        ...(raw ? {} : { 'X-WH-Request': '1' }),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(this.cookies.size ? { Cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ') } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair, ...attrs] = line.split(';');
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      const gone = attrs.some((a) => a.trim().toLowerCase() === 'max-age=0');
      if (gone || value === '') this.cookies.delete(name); else this.cookies.set(name, value);
    }
    let json = null;
    const text = await res.text();
    try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json, text, location: res.headers.get('location') };
  }

  get(path, opts) { return this.request('GET', path, undefined, opts); }
  post(path, body = {}, opts) { return this.request('POST', path, body, opts); }
  patch(path, body = {}, opts) { return this.request('PATCH', path, body, opts); }
  put(path, body = {}, opts) { return this.request('PUT', path, body, opts); }
  delete(path, opts) { return this.request('DELETE', path, undefined, opts); }

  // Sends bytes as the request body, the way the page uploads a file.
  async upload(path, buffer) {
    const res = await fetch(this.base + path, {
      method: 'POST', redirect: 'manual', body: buffer,
      headers: { 'X-WH-Request': '1', 'Content-Type': 'application/octet-stream', Cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ') },
    });
    let json = null;
    try { json = await res.json(); } catch { /* not json */ }
    return { status: res.status, json };
  }

  async download(path) {
    const res = await fetch(this.base + path, { redirect: 'manual', headers: { Cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ') } });
    return { status: res.status, headers: res.headers, body: Buffer.from(await res.arrayBuffer()) };
  }

  // Walks the Google redirect and returns where the callback sends the browser.
  async googleSignIn(email) {
    const start = await this.get('/auth/google');
    const state = new URL(start.location).searchParams.get('state');
    return this.get(`/auth/google/callback?state=${encodeURIComponent(state)}&code=${encodeURIComponent(email)}`);
  }
}
