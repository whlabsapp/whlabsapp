// Results entry and draft reports on a job.
import express from 'express';
import { audit } from '../audit.js';
import { buildReport, cleanReport, describeTemplate, REPORT_TEMPLATES, startReport, templateList } from '../reports.js';
import { requireSettled } from '../session.js';

const isId = (v) => /^\d+$/.test(String(v));
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const JOB = `SELECT j.*, to_char(j.received_on, 'YYYY-MM-DD') AS received_on, c.name AS customer_name FROM jobs j JOIN customers c ON c.id = j.customer_id`;

export function reportRoutes({ pool }) {
  const router = express.Router();
  router.use(['/api/job-reports', '/api/reports'], requireSettled);
  // Welding jobs have no test report. Archived jobs are frozen like the rest of the job.
  const openJob = async (id) => (isId(id) ? (await pool.query(`${JOB} WHERE j.id = $1`, [id])).rows[0] : null);
  const load = async (id) => (isId(id) ? (await pool.query('SELECT * FROM reports WHERE id = $1 AND deleted_at IS NULL', [id])).rows[0] : null);

  router.get('/api/job-reports/:jobId', async (req, res) => {
    const job = await openJob(req.params.jobId);
    if (!job) return res.status(404).json({ error: 'No such job.' });
    const { rows } = await pool.query(
      `SELECT r.id, r.template, r.updated_at, u.display_name, jsonb_array_length(r.data->'rows') AS n,
              (SELECT count(*) FROM jsonb_array_elements(r.data->'rows') x WHERE x->>'result' <> '')::int AS done
       FROM reports r LEFT JOIN users u ON u.id = r.updated_by WHERE r.job_id = $1 AND r.deleted_at IS NULL ORDER BY r.id`, [job.id]);
    res.json({
      canAdd: job.job_type === 'process' && !job.archived_at, templates: templateList(),
      reports: rows.map((r) => ({ id: String(r.id), title: REPORT_TEMPLATES[r.template]?.title || r.template, rows: r.n, done: r.done, updatedAt: r.updated_at, updatedBy: r.display_name })),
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
    res.json({
      id: String(report.id), form: describeTemplate(report.template), data: report.data, canEdit: !job.archived_at,
      job: { id: String(job.id), labNumber: job.lab_number, reportNumber: job.report_number, letter: job.letter, customer: job.customer_name, materialDescription: job.material_description },
    });
  });

  router.put('/api/reports/:id', async (req, res) => {
    const report = await load(req.params.id);
    if (!report) return res.status(404).json({ error: 'No such report.' });
    const job = await openJob(report.job_id);
    if (job.archived_at) return res.status(409).json({ error: 'This job is archived. Restore it to change the report.' });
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
    const { name, buffer } = buildReport(report.template, job, report.data);
    res.set({ 'Content-Type': DOCX, 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`, 'Cache-Control': 'private, no-store' });
    res.send(buffer);
  });

  router.delete('/api/reports/:id', async (req, res) => {
    const report = await load(req.params.id);
    if (!report) return res.status(404).json({ error: 'No such report.' });
    if (!['admin', 'office', 'signatory'].some((r) => req.user.roles.includes(r))) return res.status(403).json({ error: 'Only the office or a signatory can remove a report.' });
    await pool.query('UPDATE reports SET deleted_at = now(), updated_by = $2 WHERE id = $1', [report.id, req.user.id]);
    await audit(pool, req, 'job.report_removed', { entity: 'job', entityId: report.job_id, detail: { report: REPORT_TEMPLATES[report.template]?.title } });
    res.json({ ok: true });
  });

  return router;
}
