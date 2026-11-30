// Files kept with a job, the QR code on the printed traveler, and the short
// address that QR code opens.
import crypto from 'node:crypto';
import express from 'express';
import QRCode from 'qrcode';
import { audit } from '../audit.js';
import { clearCookie, requireSettled, setCookie } from '../session.js';

export const FILE_KINDS = [
  ['request', 'Customer request / PO'],
  ['shipping', 'Shipping paperwork'],
  ['lab_scan', 'Lab scan (traveler with readings)'],
  ['report', 'Report'],
  ['invoice', 'Preliminary invoice'],
  ['other', 'Other'],
];
// What may be uploaded, and the type each is served as. The type always comes
// from this list, never from what the browser claims.
const TYPES = {
  pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', doc: 'application/msword',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xls: 'application/vnd.ms-excel',
  txt: 'text/plain', csv: 'text/csv', eml: 'message/rfc822', msg: 'application/vnd.ms-outlook',
};
const INLINE = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
const MAX_BYTES = 25 * 1024 * 1024;
const NEXT_COOKIE = 'wh_next';
const isId = (v) => /^\d+$/.test(String(v));
const canManage = (user) => user.roles.includes('admin') || user.roles.includes('office');

export function fileRoutes({ config, pool, storage }) {
  const router = express.Router();

  router.get('/api/jobs/:id/files', requireSettled, async (req, res) => {
    if (!isId(req.params.id)) return res.status(404).json({ error: 'No such job.' });
    const { rows } = await pool.query(
      `SELECT f.id, f.kind, f.name, f.content_type, f.size_bytes, f.created_at, u.display_name
       FROM job_files f JOIN users u ON u.id = f.uploaded_by
       WHERE f.job_id = $1 AND f.removed_at IS NULL ORDER BY f.created_at, f.id`, [req.params.id]);
    res.json({
      enabled: Boolean(storage),
      kinds: FILE_KINDS.map(([id, label]) => ({ id, label })),
      maxBytes: MAX_BYTES,
      accept: Object.keys(TYPES).map((x) => `.${x}`).join(','),
      canRemove: canManage(req.user),
      files: rows.map((f) => ({ id: String(f.id), kind: f.kind, name: f.name, size: Number(f.size_bytes), at: f.created_at, by: f.display_name, inline: INLINE.has(f.content_type) })),
    });
  });

  // The file is the request body; its name and kind are in the address.
  router.post('/api/jobs/:id/files', requireSettled, express.raw({ type: () => true, limit: MAX_BYTES }), async (req, res) => {
    if (!storage) return res.status(503).json({ error: 'File storage is not set up.' });
    if (!isId(req.params.id)) return res.status(404).json({ error: 'No such job.' });
    const kind = String(req.query.kind || '');
    if (!FILE_KINDS.some(([id]) => id === kind)) return res.status(400).json({ error: 'Pick what kind of file this is.' });
    const name = String(req.query.name || '').replace(/[\\/\u0000-\u001f"<>|:*?]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150);
    const ext = (name.match(/\.([A-Za-z0-9]+)$/) || [])[1]?.toLowerCase();
    if (!name || !TYPES[ext]) return res.status(400).json({ error: 'That kind of file cannot be added. Use a PDF, photo, Word or Excel file.' });
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ error: 'The file was empty.' });
    const job = (await pool.query('SELECT id, lab_number FROM jobs WHERE id = $1', [req.params.id])).rows[0];
    if (!job) return res.status(404).json({ error: 'No such job.' });

    const key = `jobs/${job.id}/${crypto.randomUUID()}.${ext}`;
    await storage.put(key, req.body, TYPES[ext]);
    const row = (await pool.query(
      `INSERT INTO job_files (job_id, kind, name, content_type, size_bytes, storage_key, uploaded_by, device_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [job.id, kind, name, TYPES[ext], req.body.length, key, req.user.id, req.device?.id ?? null])).rows[0];
    await audit(pool, req, 'job.file_added', { entity: 'job', entityId: job.id, detail: { kind, name } });
    res.status(201).json({ id: String(row.id) });
  });

  router.get('/api/jobs/:id/files/:fileId', requireSettled, async (req, res) => {
    const { id, fileId } = req.params;
    if (!storage || !isId(id) || !isId(fileId)) return res.status(404).json({ error: 'No such file.' });
    const f = (await pool.query('SELECT * FROM job_files WHERE id = $1 AND job_id = $2 AND removed_at IS NULL', [fileId, id])).rows[0];
    if (!f) return res.status(404).json({ error: 'No such file.' });
    let stream;
    try { stream = await storage.stream(f.storage_key); } catch { return res.status(404).json({ error: 'That file could not be found in storage.' }); }
    const safeName = encodeURIComponent(f.name);
    res.set({
      'Content-Type': f.content_type,
      'Content-Disposition': `${INLINE.has(f.content_type) ? 'inline' : 'attachment'}; filename*=UTF-8''${safeName}`,
      'Cache-Control': 'private, no-store',
      // A stored file is only ever shown, never allowed to run anything.
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; sandbox",
    });
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  });

  router.delete('/api/jobs/:id/files/:fileId', requireSettled, async (req, res) => {
    const { id, fileId } = req.params;
    if (!canManage(req.user)) return res.status(403).json({ error: 'Only office staff can remove a file.' });
    if (!isId(id) || !isId(fileId)) return res.status(404).json({ error: 'No such file.' });
    // The file itself is kept in storage; it just leaves the job.
    const row = (await pool.query(
      'UPDATE job_files SET removed_at = now(), removed_by = $3 WHERE id = $1 AND job_id = $2 AND removed_at IS NULL RETURNING name, kind',
      [fileId, id, req.user.id])).rows[0];
    if (!row) return res.status(404).json({ error: 'No such file.' });
    await audit(pool, req, 'job.file_removed', { entity: 'job', entityId: id, detail: row });
    res.json({ ok: true });
  });

  // ---- the QR code on the printed traveler ----

  router.get('/api/jobs/:id/qr.svg', requireSettled, async (req, res) => {
    if (!isId(req.params.id)) return res.status(404).json({ error: 'No such job.' });
    const job = (await pool.query('SELECT lab_number FROM jobs WHERE id = $1', [req.params.id])).rows[0];
    if (!job) return res.status(404).json({ error: 'No such job.' });
    const base = config.publicUrl || `${req.protocol}://${req.get('host')}`;
    const svg = await QRCode.toString(`${base}/j/${encodeURIComponent(job.lab_number)}`, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' });
    res.set({ 'Content-Type': 'image/svg+xml', 'Cache-Control': 'private, max-age=3600' }).send(svg);
  });

  // What the QR code opens: straight to that job, after sign-in if needed.
  router.get('/j/:lab', async (req, res) => {
    const lab = String(req.params.lab).slice(0, 40);
    if (!/^[A-Za-z0-9-]+$/.test(lab)) return res.redirect('/');
    if (!req.user) {
      setCookie(res, config, NEXT_COOKIE, lab, 15 * 60 * 1000);
      return res.redirect('/login');
    }
    const job = (await pool.query('SELECT id FROM jobs WHERE lab_number = $1', [lab])).rows[0];
    res.redirect(job ? `/#job/${job.id}` : '/#jobs');
  });

  return router;
}

// After signing in from a QR scan, carry on to the job that was scanned.
export function resumeScan(config) {
  return (req, res, next) => {
    const lab = req.cookies?.[NEXT_COOKIE];
    if (!lab || !req.user) return next();
    clearCookie(res, config, NEXT_COOKIE);
    if (!/^[A-Za-z0-9-]+$/.test(lab)) return next();
    res.redirect(`/j/${lab}`);
  };
}
