// Results entry, draft reports and signing on a job.
import crypto from 'node:crypto';
import express from 'express';
import { audit } from '../audit.js';
import { withTransaction } from '../db.js';
import { pngSize } from '../docx.js';
import { docxToPdf } from '../pdf.js';
import { buildReport, cleanReport, describeTemplate, REPORT_TEMPLATES, startReport, templateList } from '../reports.js';
import { requireSettled } from '../session.js';

const isId = (v) => /^\d+$/.test(String(v));
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const JOB = `SELECT j.*, to_char(j.received_on, 'YYYY-MM-DD') AS received_on, c.name AS customer_name FROM jobs j JOIN customers c ON c.id = j.customer_id`;
const ROLE_LABEL = { tester: 'Tested by', signatory: 'Approved by' };
const has = (user, ...roles) => roles.some((r) => user.roles.includes(r));
// The tester is a tech or a signatory; only a signatory approves a report.
const maySign = (user, role) => (role === 'tester' ? has(user, 'tech', 'signatory') : has(user, 'signatory'));
const today = () => { const d = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date()); return `${d.slice(5, 7)}-${d.slice(8, 10)}-${d.slice(0, 4)}`; };

// A drawn signature arrives as a PNG data URL from the signature pad.
function readSignature(dataUrl) {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) return null;
  const png = Buffer.from(m[1], 'base64');
  const size = pngSize(png);
  return size && png.length <= 140 * 1024 && size.width >= 40 && size.width <= 2400 && size.height >= 15 && size.height <= 1200 ? png : null;
}

export function reportRoutes({ config, pool, storage }) {
  const router = express.Router();
  router.use(['/api/job-reports', '/api/reports', '/api/me/signature'], requireSettled);
  const openJob = async (id, db = pool) => (isId(id) ? (await db.query(`${JOB} WHERE j.id = $1`, [id])).rows[0] : null);
  const load = async (id, db = pool, lock = '') => (isId(id) ? (await db.query(`SELECT * FROM reports WHERE id = $1 AND deleted_at IS NULL ${lock}`, [id])).rows[0] : null);
  const signaturesOf = async (report, db = pool) => (await db.query(
    `SELECT s.role, s.name_line, s.image, s.signed_at, s.user_id, u.display_name FROM report_signatures s JOIN users u ON u.id = s.user_id
     WHERE s.report_id = $1 AND s.revision = $2`, [report.id, report.revision])).rows;
  const nextRole = (report, signatures) => REPORT_TEMPLATES[report.template].signers.find((role) => !signatures.some((s) => s.role === role)) || null;

  router.get('/api/job-reports/:jobId', async (req, res) => {
    const job = await openJob(req.params.jobId);
    if (!job) return res.status(404).json({ error: 'No such job.' });
    const { rows } = await pool.query(
      `SELECT r.id, r.template, r.status, r.revision, r.updated_at, u.display_name, jsonb_array_length(r.data->'rows') AS n,
              (SELECT count(*) FROM jsonb_array_elements(r.data->'rows') x WHERE x->>'result' <> '')::int AS done
       FROM reports r LEFT JOIN users u ON u.id = r.updated_by WHERE r.job_id = $1 AND r.deleted_at IS NULL ORDER BY r.id`, [job.id]);
    res.json({
      canAdd: job.job_type === 'process' && !job.archived_at, templates: templateList(),
      reports: rows.map((r) => ({ id: String(r.id), title: REPORT_TEMPLATES[r.template]?.title || r.template, status: r.status, revision: r.revision, rows: r.n, done: r.done, updatedAt: r.updated_at, updatedBy: r.display_name })),
    });
  });

  router.post('/api/job-reports/:jobId', async (req, res) => {
    const job = await openJob(req.params.jobId);
    if (!job) return res.status(404).json({ error: 'No such job.' });
    const template = String(req.body?.template || '');
    if (!REPORT_TEMPLATES[template]) return res.status(400).json({ error: 'Choose a report form.' });
    if (job.job_type !== 'process') return res.status(400).json({ error: 'Welding jobs do not have a test report.' });
    if (job.archived_at) return res.status(409).json({ error: 'This job is archived. Restore it to add a report.' });
    const reference = (await pool.query('SELECT kind, data FROM reference_items WHERE active ORDER BY id')).rows;
    const data = startReport(template, { job, form: job.form, reference, user: req.user });
    const row = (await pool.query('INSERT INTO reports (job_id, template, data, created_by, updated_by) VALUES ($1,$2,$3,$4,$4) RETURNING id', [job.id, template, JSON.stringify(data), req.user.id])).rows[0];
    await audit(pool, req, 'job.report_started', { entity: 'job', entityId: job.id, detail: { report: REPORT_TEMPLATES[template].title } });
    res.status(201).json({ id: String(row.id) });
  });

  router.get('/api/reports/:id', async (req, res) => {
    const report = await load(req.params.id);
    if (!report) return res.status(404).json({ error: 'No such report.' });
    const job = await openJob(report.job_id);
    const t = REPORT_TEMPLATES[report.template];
    const signatures = await signaturesOf(report);
    const next = job.archived_at ? null : nextRole(report, signatures);
    const me = (await pool.query('SELECT signature IS NOT NULL AS saved, signature_title FROM users WHERE id = $1', [req.user.id])).rows[0];
    const file = report.signed_file_id && report.status === 'signed' ? (await pool.query('SELECT id, name FROM job_files WHERE id = $1 AND removed_at IS NULL', [report.signed_file_id])).rows[0] : null;
    const tester = signatures.find((s) => s.role === 'tester');
    res.json({
      id: String(report.id), form: describeTemplate(report.template), data: report.data, status: report.status, revision: report.revision,
      canEdit: !job.archived_at && report.status === 'draft',
      job: { id: String(job.id), labNumber: job.lab_number, reportNumber: job.report_number, letter: job.letter, customer: job.customer_name, materialDescription: job.material_description },
      signing: {
        steps: t.signers.map((role) => { const s = signatures.find((x) => x.role === role); return { role, label: ROLE_LABEL[role], nameLine: s?.name_line || null, at: s?.signed_at || null }; }),
        next, nextLabel: next && ROLE_LABEL[next], canSign: Boolean(next) && maySign(req.user, next), hasSaved: me.saved, title: me.signature_title,
        canSendBack: !job.archived_at && report.status === 'tested' && (has(req.user, 'signatory', 'admin') || String(tester?.user_id) === req.user.id),
        canRevise: !job.archived_at && report.status === 'signed' && has(req.user, 'signatory', 'admin'),
        file: file ? { name: file.name, url: `/api/jobs/${job.id}/files/${file.id}` } : null,
      },
    });
  });

  router.put('/api/reports/:id', async (req, res) => {
    const report = await load(req.params.id);
    if (!report) return res.status(404).json({ error: 'No such report.' });
    const job = await openJob(report.job_id);
    if (job.archived_at) return res.status(409).json({ error: 'This job is archived. Restore it to change the report.' });
    if (report.status !== 'draft') return res.status(409).json({ error: 'This report has been signed and can no longer be changed. A signatory can send it back or start a revision.' });
    const data = cleanReport(report.template, req.body);
    if (!data) return res.status(400).json({ error: 'That report could not be saved. Check the result rows.' });
    await pool.query('UPDATE reports SET data = $2, updated_by = $3, updated_at = now() WHERE id = $1', [report.id, JSON.stringify(data), req.user.id]);
    await audit(pool, req, 'job.report_saved', { entity: 'job', entityId: job.id, detail: { report: REPORT_TEMPLATES[report.template].title, results: data.rows.filter((r) => r.result).length } });
    res.json({ ok: true });
  });

  router.get('/api/reports/:id/draft.docx', async (req, res) => {
    const report = await load(req.params.id);
    if (!report) return res.status(404).json({ error: 'No such report.' });
    const job = await openJob(report.job_id);
    const { name, buffer } = buildReport(report.template, job, report.data, { signatures: await signaturesOf(report), revision: report.revision });
    res.set({ 'Content-Type': DOCX, 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`, 'Cache-Control': 'private, no-store' });
    res.send(buffer);
  });

  // ---- signing ----

  router.get('/api/me/signature.png', async (req, res) => {
    const row = (await pool.query('SELECT signature FROM users WHERE id = $1', [req.user.id])).rows[0];
    if (!row?.signature) return res.status(404).end();
    res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'private, no-store' }).send(row.signature);
  });
  router.delete('/api/me/signature', async (req, res) => {
    await pool.query('UPDATE users SET signature = NULL WHERE id = $1', [req.user.id]);
    await audit(pool, req, 'user.signature_forgotten', { entity: 'user', entityId: req.user.id });
    res.json({ ok: true });
  });

  router.post('/api/reports/:id/sign', async (req, res) => {
    if (!isId(req.params.id)) return res.status(404).json({ error: 'No such report.' });
    const fail = (status, error) => Object.assign(new Error(error), { status });
    try {
      const done = await withTransaction(pool, async (db) => {
        const report = await load(req.params.id, db, 'FOR UPDATE');
        if (!report) throw fail(404, 'No such report.');
        const job = await openJob(report.job_id, db);
        if (job.archived_at) throw fail(409, 'This job is archived. Restore it before signing.');
        const t = REPORT_TEMPLATES[report.template];
        const before = await signaturesOf(report, db);
        const role = nextRole(report, before);
        if (!role) throw fail(409, 'This report is already signed.');
        if (!maySign(req.user, role)) throw fail(403, role === 'tester' ? 'The tester signs this report first: a tech or a signatory.' : 'Only a signatory can approve a report.');

        // a report is signed only when it is complete
        const data = report.data;
        if (!data.rows.length) throw fail(400, 'Add at least one result before signing.');
        if (data.rows.some((r) => !r.type || !r.result)) throw fail(400, 'Every result line needs a type and a result before signing.');
        if (!data.values.dateTested) throw fail(400, 'Enter the date tested before signing.');

        const me = (await db.query('SELECT signature, signature_title FROM users WHERE id = $1 FOR UPDATE', [req.user.id])).rows[0];
        const image = req.body?.useSaved ? me.signature : readSignature(req.body?.image);
        if (!image) throw fail(400, req.body?.useSaved ? 'You have no saved signature. Draw one.' : 'Draw your signature in the box first.');
        const title = req.body?.title === undefined ? me.signature_title : String(req.body.title).replace(/\s+/g, ' ').trim().slice(0, 60);
        const nameLine = [req.user.displayName, title].filter(Boolean).join(', ');
        await db.query('UPDATE users SET signature_title = $2, signature = CASE WHEN $3 THEN $4 ELSE signature END WHERE id = $1', [req.user.id, title, req.body?.remember === true && !req.body?.useSaved, image]);
        await db.query('INSERT INTO report_signatures (report_id, revision, role, user_id, name_line, image, device_id) VALUES ($1,$2,$3,$4,$5,$6,$7)',
          [report.id, report.revision, role, req.user.id, nameLine, image, req.device?.id ?? null]);

        const after = await signaturesOf(report, db);
        const complete = !nextRole(report, after);
        let file = null;
        if (complete) {
          // the approving signature dates the report, then the signed PDF is made and filed on the job
          if (!data.values.dateReported) { data.values.dateReported = today(); await db.query('UPDATE reports SET data = $2 WHERE id = $1', [report.id, JSON.stringify(data)]); }
          if (!storage) throw fail(503, 'File storage is not set up, so the signed report cannot be saved.');
          const built = buildReport(report.template, job, data, { signatures: after, revision: report.revision, final: true });
          const pdf = await docxToPdf(config, built.buffer);
          const key = `jobs/${job.id}/${crypto.randomUUID()}.pdf`;
          await storage.put(key, pdf, 'application/pdf');
          file = (await db.query(
            `INSERT INTO job_files (job_id, kind, name, content_type, size_bytes, storage_key, uploaded_by, device_id) VALUES ($1,'report',$2,'application/pdf',$3,$4,$5,$6) RETURNING id`,
            [job.id, `${built.name}.pdf`, pdf.length, key, req.user.id, req.device?.id ?? null])).rows[0];
        }
        await db.query('UPDATE reports SET status = $2, signed_file_id = COALESCE($3, signed_file_id), updated_by = $4, updated_at = now() WHERE id = $1', [report.id, complete ? 'signed' : 'tested', file?.id ?? null, req.user.id]);
        return { job, title: t.title, role, nameLine, complete, revision: report.revision };
      });
      await audit(pool, req, done.complete ? 'job.report_signed' : 'job.report_tester_signed', { entity: 'job', entityId: done.job.id, detail: { report: done.title, as: ROLE_LABEL[done.role], name: done.nameLine, revision: done.revision } });
      res.json({ ok: true, complete: done.complete });
    } catch (err) {
      if (err.status) return res.status(err.status).json({ error: err.message });
      if (err.code === '23505') return res.status(409).json({ error: 'Someone else has just signed this report. Open it again.' });
      if (/PDF/.test(err.message)) return res.status(502).json({ error: `${err.message} The report was not signed.` });
      throw err;
    }
  });

  // The tester's signature is taken off again so the results can be corrected.
  router.post('/api/reports/:id/send-back', async (req, res) => {
    const report = await load(req.params.id);
    if (!report) return res.status(404).json({ error: 'No such report.' });
    const job = await openJob(report.job_id);
    const tester = (await signaturesOf(report)).find((s) => s.role === 'tester');
    if (job.archived_at || report.status !== 'tested') return res.status(409).json({ error: 'This report is not waiting for approval.' });
    if (!has(req.user, 'signatory', 'admin') && String(tester?.user_id) !== req.user.id) return res.status(403).json({ error: 'Only a signatory or the tester who signed can send this back.' });
    await withTransaction(pool, async (db) => {
      await db.query('DELETE FROM report_signatures WHERE report_id = $1 AND revision = $2', [report.id, report.revision]);
      await db.query("UPDATE reports SET status = 'draft', updated_by = $2, updated_at = now() WHERE id = $1", [report.id, req.user.id]);
    });
    await audit(pool, req, 'job.report_sent_back', { entity: 'job', entityId: job.id, detail: { report: REPORT_TEMPLATES[report.template].title } });
    res.json({ ok: true });
  });

  // A signed report is never edited. A revision reopens it as Rev 1, Rev 2…; the
  // earlier signed PDF stays on the job, and the revision needs signing again.
  router.post('/api/reports/:id/revise', async (req, res) => {
    const report = await load(req.params.id);
    if (!report) return res.status(404).json({ error: 'No such report.' });
    const job = await openJob(report.job_id);
    if (job.archived_at || report.status !== 'signed') return res.status(409).json({ error: 'Only a signed report can be revised.' });
    if (!has(req.user, 'signatory', 'admin')) return res.status(403).json({ error: 'Only a signatory can start a revision.' });
    await pool.query("UPDATE reports SET status = 'draft', revision = revision + 1, updated_by = $2, updated_at = now() WHERE id = $1", [report.id, req.user.id]);
    await audit(pool, req, 'job.report_revision_started', { entity: 'job', entityId: job.id, detail: { report: REPORT_TEMPLATES[report.template].title, revision: report.revision + 1 } });
    res.json({ ok: true });
  });

  router.delete('/api/reports/:id', async (req, res) => {
    const report = await load(req.params.id);
    if (!report) return res.status(404).json({ error: 'No such report.' });
    if (!has(req.user, 'admin', 'office', 'signatory')) return res.status(403).json({ error: 'Only the office or a signatory can remove a report.' });
    if (report.status !== 'draft' || report.revision > 0) return res.status(409).json({ error: 'A report that has been signed cannot be removed.' });
    await pool.query('UPDATE reports SET deleted_at = now(), updated_by = $2 WHERE id = $1', [report.id, req.user.id]);
    await audit(pool, req, 'job.report_removed', { entity: 'job', entityId: report.job_id, detail: { report: REPORT_TEMPLATES[report.template]?.title } });
    res.json({ ok: true });
  });

  return router;
}
