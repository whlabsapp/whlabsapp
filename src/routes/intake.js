// Intake: upload a customer's request, have it read, review the proposed jobs.
import crypto from 'node:crypto';
import express from 'express';
import { audit } from '../audit.js';
import { convert } from '../convert.js';
import { readRequest } from '../extract.js';
import { requireSettled } from '../session.js';

const TYPES = {
  pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  txt: 'text/plain', csv: 'text/csv', eml: 'message/rfc822', msg: 'application/vnd.ms-outlook', doc: 'application/msword', xls: 'application/vnd.ms-excel', heic: 'image/heic',
};
const INLINE = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
const MAX_BYTES = 25 * 1024 * 1024;
const MAX_FILES = 10;
const isId = (v) => /^\d+$/.test(String(v));
const canManage = (user) => user.roles.includes('admin') || user.roles.includes('office');

async function buffer(stream) {
  const parts = [];
  for await (const chunk of stream) parts.push(chunk);
  return Buffer.concat(parts);
}

export function intakeRoutes({ config, pool, storage }) {
  const router = express.Router();
  const ready = () => Boolean(storage && (config.claude.apiKey || config.claude.call));
  router.use('/api/intakes', requireSettled, (req, res, next) => {
    if (!canManage(req.user)) return res.status(403).json({ error: 'Only office staff can take in requests.' });
    next();
  });

  const view = async (id) => {
    const row = (await pool.query('SELECT i.*, u.display_name FROM intakes i JOIN users u ON u.id = i.created_by WHERE i.id = $1', [id])).rows[0];
    if (!row) return null;
    const files = (await pool.query('SELECT id, name, content_type, size_bytes, read_as, detail FROM intake_files WHERE intake_id = $1 ORDER BY id', [id])).rows;
    return {
      id: String(row.id), status: row.status, note: row.note, result: row.result, usage: row.usage, error: row.error, created: row.created, by: row.display_name, at: row.created_at,
      files: files.map((f) => ({ id: String(f.id), name: f.name, size: Number(f.size_bytes), readAs: f.read_as, detail: f.detail, inline: INLINE.has(f.content_type) })),
    };
  };

  router.get('/api/intakes', async (req, res) => {
    const { rows } = await pool.query(
      `SELECT i.id, i.status, i.created_at, i.created, i.result->>'summary' AS summary, jsonb_array_length(COALESCE(i.result->'jobs', '[]'::jsonb)) AS jobs,
              u.display_name, (SELECT string_agg(f.name, ', ' ORDER BY f.id) FROM intake_files f WHERE f.intake_id = i.id) AS files
       FROM intakes i JOIN users u ON u.id = i.created_by WHERE i.status <> 'dismissed' ORDER BY i.id DESC LIMIT 50`);
    res.json({
      ready: ready(), accept: Object.keys(TYPES).map((x) => `.${x}`).join(','), maxBytes: MAX_BYTES, maxFiles: MAX_FILES, model: config.claude.model,
      intakes: rows.map((r) => ({ id: String(r.id), status: r.status, at: r.created_at, by: r.display_name, summary: r.summary || '', jobs: r.jobs, files: r.files || '', created: Object.values(r.created || {}).flat().length })),
    });
  });

  router.post('/api/intakes', async (req, res) => {
    if (!ready()) return res.status(503).json({ error: 'Reading requests is not set up yet (the Claude API key is missing).' });
    const note = String(req.body?.note ?? '').trim().slice(0, 20000);
    const row = (await pool.query('INSERT INTO intakes (note, created_by) VALUES ($1, $2) RETURNING id', [note, req.user.id])).rows[0];
    res.status(201).json({ id: String(row.id) });
  });

  router.post('/api/intakes/:id/files', express.raw({ type: () => true, limit: MAX_BYTES }), async (req, res) => {
    if (!storage) return res.status(503).json({ error: 'File storage is not set up.' });
    if (!isId(req.params.id)) return res.status(404).json({ error: 'No such request.' });
    const name = String(req.query.name || '').replace(/[\\/\u0000-\u001f"<>|:*?]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150);
    const ext = (name.match(/\.([A-Za-z0-9]+)$/) || [])[1]?.toLowerCase();
    if (!name || !TYPES[ext]) return res.status(400).json({ error: 'That kind of file cannot be added. Use a PDF, photo, Word, Excel or saved email file.' });
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ error: 'The file was empty.' });
    const intake = (await pool.query("SELECT id, (SELECT count(*) FROM intake_files f WHERE f.intake_id = i.id)::int AS n FROM intakes i WHERE id = $1 AND status = 'new'", [req.params.id])).rows[0];
    if (!intake) return res.status(404).json({ error: 'No such request, or it has already been read.' });
    if (intake.n >= MAX_FILES) return res.status(400).json({ error: `A request can have ${MAX_FILES} files at most.` });
    const key = `intake/${intake.id}/${crypto.randomUUID()}.${ext}`;
    await storage.put(key, req.body, TYPES[ext]);
    await pool.query('INSERT INTO intake_files (intake_id, name, content_type, size_bytes, storage_key) VALUES ($1,$2,$3,$4,$5)', [intake.id, name, TYPES[ext], req.body.length, key]);
    res.status(201).json({ ok: true });
  });

  // Converts each file, sends the lot to Claude, and stores what it proposes.
  router.post('/api/intakes/:id/read', async (req, res) => {
    if (!ready()) return res.status(503).json({ error: 'Reading requests is not set up yet (the Claude API key is missing).' });
    if (!isId(req.params.id)) return res.status(404).json({ error: 'No such request.' });
    const claimed = (await pool.query("UPDATE intakes SET status = 'new', error = NULL, updated_at = now() WHERE id = $1 AND status IN ('new', 'failed') RETURNING id, note", [req.params.id])).rows[0];
    if (!claimed) return res.status(409).json({ error: 'This request has already been read.' });
    const files = (await pool.query('SELECT * FROM intake_files WHERE intake_id = $1 ORDER BY id', [claimed.id])).rows;
    if (!files.length && !claimed.note) return res.status(400).json({ error: 'Add a file or paste the request text first.' });
    try {
      const documents = [];
      for (const f of files) {
        const data = await buffer(await storage.stream(f.storage_key));
        const c = await convert(f.name, data);
        const detail = c.mode === 'text' ? `${c.text.length.toLocaleString('en-US')} characters of text${c.pages ? ` from ${c.pages} page${c.pages === 1 ? '' : 's'}` : ''}`
          : c.mode === 'pdf' ? `scan, ${c.pages} page${c.pages === 1 ? '' : 's'} read as images` : c.mode === 'image' ? 'photo, read as an image' : c.reason;
        await pool.query('UPDATE intake_files SET read_as = $2, detail = $3 WHERE id = $1', [f.id, c.mode, detail]);
        if (c.mode === 'pdf' && c.pages > 100) throw new Error(`${f.name} has ${c.pages} scanned pages; 100 is the most that can be read at once.`);
        if (c.mode === 'text') documents.push({ name: f.name, mode: 'text', text: c.text.slice(0, 200000) });
        else if (c.mode !== 'skip') documents.push({ name: f.name, mode: c.mode, data, mediaType: c.mediaType });
      }
      if (!documents.length && !claimed.note) throw new Error('None of the files could be read automatically. Enter the job by hand; the files can still be attached to it.');
      const customers = (await pool.query('SELECT name FROM customers ORDER BY name LIMIT 1500')).rows.map((r) => r.name);
      const { proposal, usage } = await readRequest(config, { documents, note: claimed.note, customers });
      await pool.query("UPDATE intakes SET status = 'read', result = $2, usage = $3, updated_at = now() WHERE id = $1", [claimed.id, JSON.stringify(proposal), JSON.stringify(usage)]);
      await audit(pool, req, 'intake.read', { entity: 'intake', entityId: claimed.id, detail: { jobs: proposal.jobs.length, ...usage } });
    } catch (err) {
      await pool.query("UPDATE intakes SET status = 'failed', error = $2, updated_at = now() WHERE id = $1", [claimed.id, String(err.message).slice(0, 500)]);
    }
    res.json(await view(claimed.id));
  });

  router.get('/api/intakes/:id', async (req, res) => {
    const v = isId(req.params.id) ? await view(req.params.id) : null;
    if (!v) return res.status(404).json({ error: 'No such request.' });
    res.json(v);
  });

  router.get('/api/intakes/:id/files/:fileId', async (req, res) => {
    const { id, fileId } = req.params;
    if (!storage || !isId(id) || !isId(fileId)) return res.status(404).json({ error: 'No such file.' });
    const f = (await pool.query('SELECT * FROM intake_files WHERE id = $1 AND intake_id = $2', [fileId, id])).rows[0];
    if (!f) return res.status(404).json({ error: 'No such file.' });
    let stream;
    try { stream = await storage.stream(f.storage_key); } catch { return res.status(404).json({ error: 'That file could not be found in storage.' }); }
    res.set({
      'Content-Type': f.content_type, 'Content-Disposition': `${INLINE.has(f.content_type) ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      'Cache-Control': 'private, no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; sandbox",
    });
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  });

  router.post('/api/intakes/:id/dismiss', async (req, res) => {
    if (!isId(req.params.id)) return res.status(404).json({ error: 'No such request.' });
    const row = (await pool.query("UPDATE intakes SET status = 'dismissed', updated_at = now() WHERE id = $1 AND status <> 'dismissed' RETURNING id", [req.params.id])).rows[0];
    if (!row) return res.status(404).json({ error: 'No such request.' });
    await audit(pool, req, 'intake.dismissed', { entity: 'intake', entityId: row.id });
    res.json({ ok: true });
  });

  return router;
}

// Called inside the transaction that creates jobs from a proposal: attaches the
// request's documents to each new job and marks the proposal as used.
export async function linkIntake(db, { intakeId, proposal, jobIds, userId }) {
  if (!isId(intakeId) || !Number.isInteger(proposal) || proposal < 0) return;
  const intake = (await db.query("SELECT id, created FROM intakes WHERE id = $1 AND status IN ('read', 'used') FOR UPDATE", [intakeId])).rows[0];
  if (!intake) return;
  for (const jobId of jobIds) {
    await db.query(
      `INSERT INTO job_files (job_id, kind, name, content_type, size_bytes, storage_key, uploaded_by)
       SELECT $1, 'request', name, content_type, size_bytes, storage_key, $3 FROM intake_files WHERE intake_id = $2 ORDER BY id`, [jobId, intake.id, userId]);
  }
  const created = { ...intake.created, [proposal]: [...(intake.created[proposal] || []), ...jobIds.map(String)] };
  await db.query("UPDATE intakes SET status = 'used', created = $2, updated_at = now() WHERE id = $1", [intake.id, JSON.stringify(created)]);
}
