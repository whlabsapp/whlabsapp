// Jobs: the board, department queues, the on-screen traveler, archive.
import express from 'express';
import { audit } from '../audit.js';
import { DEPARTMENT_STATUSES, JOB_DEPARTMENTS, OPEN_STATUSES, TEST_CATALOG } from '../catalog.js';
import { withTransaction } from '../db.js';
import { issueNumbers, numberingState, setNextReportNumber } from '../numbering.js';
import { requireAdmin, requireSettled } from '../session.js';

const text = (v, max = 500) => String(v ?? '').trim().slice(0, max);
const bool = (v) => v === true;
const dateOrNull = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
const isId = (v) => /^\d+$/.test(String(v));

const canManage = (user) => user.roles.includes('admin') || user.roles.includes('office');
// Office and admin can update any department; a tech only their own.
const canSetDepartment = (user, department) => canManage(user) || (user.roles.includes('tech') && user.department === department);

function requireManage(req, res, next) {
  requireSettled(req, res, () => {
    if (!canManage(req.user)) return res.status(403).json({ error: 'Only office staff can do that.' });
    next();
  });
}

const FLAGS = ['rush', 'prioritize', 'witness', 'failure_analysis', 'nuclear', 'litigation', 'asme'];
const camel = (s) => s.replace(/_(\w)/g, (m, c) => c.toUpperCase());

function jobSummary(r) {
  return {
    id: String(r.id),
    labNumber: r.lab_number,
    reportNumber: r.report_number,
    isTest: r.is_test,
    jobType: r.job_type,
    customer: r.customer_name,
    materialDescription: r.material_description,
    poNumber: r.po_number,
    receivedOn: r.received_on,
    dueOn: r.due_on,
    rush: r.rush,
    prioritize: r.prioritize,
    witness: r.witness,
    reviewed: r.reviewed,
    outsideServices: r.outside_services,
    billed: r.billed,
    letter: r.letter,
    archivedAt: r.archived_at,
    departments: r.departments || {},
  };
}

function jobDetail(r) {
  return {
    ...jobSummary(r),
    customerRep: r.customer_rep,
    customerEmail: r.customer_email,
    customerPhone: r.customer_phone,
    tagNumber: r.tag_number,
    failureAnalysis: r.failure_analysis,
    nuclear: r.nuclear,
    litigation: r.litigation,
    asme: r.asme,
    asmeSerial: r.asme_serial,
    testSupervisor: r.test_supervisor,
    remarks: r.remarks,
    legacyTravelerUrl: r.legacy_traveler_url,
    legacyFolderUrl: r.legacy_folder_url,
    createdAt: r.created_at,
    createdBy: r.created_by_name,
  };
}

// Dates come back as plain YYYY-MM-DD text so no time zone can shift them.
const JOB_SELECT = `
  SELECT j.*, to_char(j.received_on, 'YYYY-MM-DD') AS received_on, to_char(j.due_on, 'YYYY-MM-DD') AS due_on,
         c.name AS customer_name, u.display_name AS created_by_name,
         COALESCE((SELECT jsonb_object_agg(d.department, d.status) FROM job_departments d WHERE d.job_id = j.id), '{}'::jsonb) AS departments
  FROM jobs j JOIN customers c ON c.id = j.customer_id JOIN users u ON u.id = j.created_by`;

function cleanTests(input) {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 200) return null;
  const out = [];
  for (const t of input) {
    const entry = TEST_CATALOG.find((c) => c.category === t?.category);
    if (!entry || !entry.tests.includes(t.test)) return null;
    const department = t.department === undefined || t.department === '' ? entry.department : t.department;
    if (!JOB_DEPARTMENTS.includes(department)) return null;
    const stage = text(t.stage, 40);
    if (!entry.stages.includes(stage)) return null;
    out.push({ department, category: entry.category, test: t.test, stage, quantity: text(t.quantity, 40), spec: text(t.spec, 300), details: text(t.details, 1000) });
  }
  return out;
}

export function jobRoutes({ pool }) {
  const router = express.Router();
  router.use('/api/jobs', requireSettled);

  router.get('/api/jobs/options', async (req, res) => {
    const customers = (await pool.query('SELECT name FROM customers ORDER BY lower(name)')).rows.map((r) => r.name);
    res.json({
      departments: JOB_DEPARTMENTS,
      statuses: DEPARTMENT_STATUSES,
      openStatuses: OPEN_STATUSES,
      catalog: TEST_CATALOG,
      customers,
      canManage: canManage(req.user),
      myDepartment: JOB_DEPARTMENTS.includes(req.user.department) ? req.user.department : null,
      numbering: await numberingState(pool),
    });
  });

  // Open jobs (the board), or the archive when ?archived=1.
  router.get('/api/jobs', async (req, res) => {
    const archived = req.query.archived === '1';
    const q = text(req.query.q, 100).toLowerCase();
    const params = [];
    let where = archived ? 'j.archived_at IS NOT NULL' : 'j.archived_at IS NULL';
    if (q) {
      params.push(`%${q.replace(/[\\%_]/g, '\\$&')}%`);
      where += ` AND (lower(j.lab_number) LIKE $1 OR lower(j.report_number) LIKE $1 OR lower(c.name) LIKE $1
        OR lower(j.material_description) LIKE $1 OR lower(j.po_number) LIKE $1)`;
    }
    const limit = archived ? 200 : 1000;
    const order = archived
      ? 'j.archived_at DESC'
      : 'j.rush DESC, j.prioritize DESC, j.due_on ASC NULLS LAST, j.lab_number ASC';
    const { rows } = await pool.query(`${JOB_SELECT} WHERE ${where} ORDER BY ${order} LIMIT ${limit + 1}`, params);
    res.json({ jobs: rows.slice(0, limit).map(jobSummary), more: rows.length > limit });
  });

  router.post('/api/jobs', requireManage, async (req, res) => {
    const b = req.body || {};
    const jobType = b.jobType === 'welding' ? 'welding' : 'process';
    const customer = text(b.customer, 120);
    const material = text(b.materialDescription, 1000);
    if (customer.length < 2) return res.status(400).json({ error: 'Enter the customer.' });
    if (material.length < 2) return res.status(400).json({ error: 'Enter the material description.' });
    if (b.dueOn && !dateOrNull(b.dueOn)) return res.status(400).json({ error: 'The due date is not a valid date.' });
    const email = text(b.customerEmail, 200);
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'Check the customer email address.' });
    const tests = cleanTests(b.tests);
    if (tests === null) return res.status(400).json({ error: 'One of the tests is not on the list.' });
    const operations = Array.isArray(b.operations)
      ? b.operations.map((o) => ({ description: text(o?.description, 500), documentRef: text(o?.documentRef, 300) })).filter((o) => o.description)
      : [];
    if (operations.length > 50) return res.status(400).json({ error: 'Too many operations.' });
    const manual = Array.isArray(b.departments) ? [...new Set(b.departments.map(String))] : [];
    if (!manual.every((d) => JOB_DEPARTMENTS.includes(d))) return res.status(400).json({ error: 'Pick departments from the list.' });

    const departments = new Set([...manual, ...tests.map((t) => t.department)]);
    if (jobType === 'welding') departments.add('Welding');
    if (departments.size === 0) return res.status(400).json({ error: 'Add at least one test, or tick a department.' });

    // One request often covers several coupons; each gets its own job, numbers and letter.
    const copies = b.copies === undefined ? 1 : Number(b.copies);
    if (!Number.isInteger(copies) || copies < 1 || copies > 20) return res.status(400).json({ error: 'Create between 1 and 20 jobs at a time.' });

    const created = await withTransaction(pool, async (db) => {
     const made = [];
     for (let c = 0; c < copies; c += 1) {
      const customerId = (await db.query(
        `INSERT INTO customers (name) VALUES ($1)
         ON CONFLICT (lower(name)) DO UPDATE SET name = customers.name RETURNING id`,
        [customer],
      )).rows[0].id;
      const n = await issueNumbers(db, { withLetter: jobType === 'process' });
      const row = (await db.query(
        `INSERT INTO jobs (lab_number, report_number, is_test, job_type, customer_id, customer_rep, customer_email,
           customer_phone, po_number, tag_number, material_description, received_on, due_on,
           rush, prioritize, witness, failure_analysis, nuclear, litigation, asme, asme_serial,
           test_supervisor, remarks, created_by, letter)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)
         RETURNING id, lab_number, report_number`,
        [n.labNumber, n.reportNumber, n.isTest, jobType, customerId, text(b.customerRep, 120), email,
          text(b.customerPhone, 40), text(b.poNumber, 80), text(b.tagNumber, 120), material, n.receivedOn, dateOrNull(b.dueOn),
          bool(b.rush), bool(b.prioritize), bool(b.witness), bool(b.failureAnalysis), bool(b.nuclear),
          bool(b.litigation), bool(b.asme), text(b.asmeSerial, 80), text(b.testSupervisor, 80), text(b.remarks, 2000), req.user.id, n.letter],
      )).rows[0];
      for (const d of departments) {
        await db.query("INSERT INTO job_departments (job_id, department, status, updated_by) VALUES ($1, $2, 'TO-DO', $3)", [row.id, d, req.user.id]);
      }
      let i = 0;
      for (const t of tests) {
        await db.query(
          `INSERT INTO job_tests (job_id, department, category, test, stage, quantity, spec, details, position, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [row.id, t.department, t.category, t.test, t.stage, t.quantity, t.spec, t.details, i++, req.user.id],
        );
      }
      let seq = 1;
      for (const o of operations) {
        await db.query('INSERT INTO job_operations (job_id, seq, description, document_ref) VALUES ($1,$2,$3,$4)', [row.id, seq++, o.description, o.documentRef]);
      }
      await audit(db, req, 'job.created', { entity: 'job', entityId: row.id, detail: { labNumber: row.lab_number, reportNumber: row.report_number } });
      made.push(row);
     }
     return made;
    });
    const job = created[0];
    res.status(201).json({
      id: String(job.id), labNumber: job.lab_number, reportNumber: job.report_number,
      jobs: created.map((r) => ({ id: String(r.id), labNumber: r.lab_number, reportNumber: r.report_number })),
    });
  });

  router.get('/api/jobs/:id', async (req, res) => {
    if (!isId(req.params.id)) return res.status(404).json({ error: 'No such job.' });
    const row = (await pool.query(`${JOB_SELECT} WHERE j.id = $1`, [req.params.id])).rows[0];
    if (!row) return res.status(404).json({ error: 'No such job.' });
    const [tests, operations, notes, departments, activity] = await Promise.all([
      pool.query('SELECT * FROM job_tests WHERE job_id = $1 ORDER BY position, id', [row.id]),
      pool.query(`SELECT o.*, u.display_name AS completed_by_name FROM job_operations o
                  LEFT JOIN users u ON u.id = o.completed_by WHERE o.job_id = $1 ORDER BY o.seq`, [row.id]),
      pool.query(`SELECT n.id, n.body, n.created_at, u.display_name FROM job_notes n JOIN users u ON u.id = n.user_id
                  WHERE n.job_id = $1 ORDER BY n.created_at, n.id`, [row.id]),
      pool.query(`SELECT d.department, d.status, d.updated_at, u.display_name FROM job_departments d
                  LEFT JOIN users u ON u.id = d.updated_by WHERE d.job_id = $1`, [row.id]),
      pool.query(`SELECT a.at, a.action, a.detail, u.display_name AS user_name, d.name AS device_name FROM audit_log a
                  LEFT JOIN users u ON u.id = a.user_id LEFT JOIN devices d ON d.id = a.device_id
                  WHERE a.entity = 'job' AND a.entity_id = $1 ORDER BY a.id DESC LIMIT 100`, [String(row.id)]),
    ]);
    res.json({
      job: jobDetail(row),
      tests: tests.rows.map((t) => ({ id: String(t.id), department: t.department, category: t.category, test: t.test, stage: t.stage, quantity: t.quantity, spec: t.spec, details: t.details })),
      operations: operations.rows.map((o) => ({ id: String(o.id), seq: o.seq, description: o.description, documentRef: o.document_ref, completedAt: o.completed_at, completedBy: o.completed_by_name })),
      notes: notes.rows.map((n) => ({ id: String(n.id), body: n.body, at: n.created_at, by: n.display_name })),
      departments: JOB_DEPARTMENTS.filter((d) => departments.rows.some((r) => r.department === d)).map((d) => {
        const r = departments.rows.find((x) => x.department === d);
        return { department: d, status: r.status, updatedAt: r.updated_at, updatedBy: r.display_name, canSet: canSetDepartment(req.user, d) };
      }),
      activity: activity.rows.map((a) => ({ at: a.at, action: a.action, detail: a.detail, userName: a.user_name, deviceName: a.device_name })),
      canManage: canManage(req.user),
    });
  });

  router.patch('/api/jobs/:id', requireManage, async (req, res) => {
    if (!isId(req.params.id)) return res.status(404).json({ error: 'No such job.' });
    const b = req.body || {};
    const current = (await pool.query("SELECT *, to_char(due_on, 'YYYY-MM-DD') AS due_on FROM jobs WHERE id = $1", [req.params.id])).rows[0];
    if (!current) return res.status(404).json({ error: 'No such job.' });
    const sets = [];
    const params = [req.params.id];
    const changed = {};
    let asked = 0;
    // Only what actually changed is saved and recorded.
    const put = (column, value) => {
      asked += 1;
      if (String(current[column] ?? '') === String(value ?? '')) return;
      params.push(value); sets.push(`${column} = $${params.length}`); changed[column] = value;
    };

    const TEXTS = { customerRep: ['customer_rep', 120], customerEmail: ['customer_email', 200], customerPhone: ['customer_phone', 40], poNumber: ['po_number', 80], tagNumber: ['tag_number', 120], asmeSerial: ['asme_serial', 80], testSupervisor: ['test_supervisor', 80], letter: ['letter', 10], remarks: ['remarks', 2000], reviewed: ['reviewed', 80], outsideServices: ['outside_services', 80], billed: ['billed', 80] };
    for (const [key, [column, max]] of Object.entries(TEXTS)) if (b[key] !== undefined) put(column, text(b[key], max));
    if (b.materialDescription !== undefined) {
      const m = text(b.materialDescription, 1000);
      if (m.length < 2) return res.status(400).json({ error: 'Enter the material description.' });
      put('material_description', m);
    }
    if (b.dueOn !== undefined) {
      if (b.dueOn !== null && b.dueOn !== '' && !dateOrNull(b.dueOn)) return res.status(400).json({ error: 'The due date is not a valid date.' });
      put('due_on', dateOrNull(b.dueOn));
    }
    for (const column of FLAGS) if (b[camel(column)] !== undefined) put(column, bool(b[camel(column)]));
    if (asked === 0) return res.status(400).json({ error: 'Nothing to change.' });
    if (sets.length === 0) return res.json({ ok: true });

    const row = (await pool.query(`UPDATE jobs SET ${sets.join(', ')}, updated_at = now() WHERE id = $1 RETURNING id`, params)).rows[0];
    if (!row) return res.status(404).json({ error: 'No such job.' });
    await audit(pool, req, 'job.updated', { entity: 'job', entityId: row.id, detail: changed });
    res.json({ ok: true });
  });

  router.post('/api/jobs/:id/departments/:department', async (req, res) => {
    const { id, department } = req.params;
    const status = String(req.body?.status || '');
    if (!isId(id) || !JOB_DEPARTMENTS.includes(department)) return res.status(404).json({ error: 'No such job or department.' });
    if (!DEPARTMENT_STATUSES.includes(status)) return res.status(400).json({ error: 'Pick a status from the list.' });
    if (!canSetDepartment(req.user, department)) return res.status(403).json({ error: `Only ${department} staff or the office can change this.` });
    const result = await withTransaction(pool, async (db) => {
      const job = (await db.query('SELECT id, archived_at FROM jobs WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!job) return { status: 404, error: 'No such job.' };
      if (job.archived_at) return { status: 400, error: 'This job is archived. Restore it first.' };
      const before = (await db.query('SELECT status FROM job_departments WHERE job_id = $1 AND department = $2', [id, department])).rows[0];
      // Only the office can bring a new department onto a job.
      if (!before && !canManage(req.user)) return { status: 403, error: `${department} is not on this job. Ask the office to add it.` };
      if (before?.status === status) return { ok: true };
      await db.query(
        `INSERT INTO job_departments (job_id, department, status, updated_by) VALUES ($1, $2, $3, $4)
         ON CONFLICT (job_id, department) DO UPDATE SET status = EXCLUDED.status, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [id, department, status, req.user.id],
      );
      await audit(db, req, 'job.department_status', { entity: 'job', entityId: id, detail: { department, from: before?.status ?? null, to: status } });
      return { ok: true };
    });
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json(result);
  });

  router.post('/api/jobs/:id/operations/:opId', async (req, res) => {
    const { id, opId } = req.params;
    if (!isId(id) || !isId(opId)) return res.status(404).json({ error: 'No such step.' });
    if (!canSetDepartment(req.user, 'Welding')) return res.status(403).json({ error: 'Only Welding staff or the office can change this.' });
    const done = req.body?.done === true;
    const row = (await pool.query(
      `UPDATE job_operations o SET completed_at = CASE WHEN $3 THEN now() ELSE NULL END, completed_by = CASE WHEN $3 THEN $4::bigint ELSE NULL END
       FROM jobs j WHERE o.id = $2 AND o.job_id = $1 AND j.id = o.job_id AND j.archived_at IS NULL RETURNING o.seq`,
      [id, opId, done, req.user.id],
    )).rows[0];
    if (!row) return res.status(404).json({ error: 'No such step, or the job is archived.' });
    await audit(pool, req, done ? 'job.operation_done' : 'job.operation_undone', { entity: 'job', entityId: id, detail: { seq: row.seq } });
    res.json({ ok: true });
  });

  router.post('/api/jobs/:id/notes', async (req, res) => {
    if (!isId(req.params.id)) return res.status(404).json({ error: 'No such job.' });
    const body = text(req.body?.body, 2000);
    if (!body) return res.status(400).json({ error: 'Type a note first.' });
    const job = (await pool.query('SELECT id FROM jobs WHERE id = $1', [req.params.id])).rows[0];
    if (!job) return res.status(404).json({ error: 'No such job.' });
    await pool.query('INSERT INTO job_notes (job_id, user_id, device_id, body) VALUES ($1, $2, $3, $4)', [job.id, req.user.id, req.device?.id ?? null, body]);
    await audit(pool, req, 'job.note_added', { entity: 'job', entityId: job.id });
    res.status(201).json({ ok: true });
  });

  router.post('/api/jobs/:id/tests', requireManage, async (req, res) => {
    if (!isId(req.params.id)) return res.status(404).json({ error: 'No such job.' });
    const tests = cleanTests([req.body]);
    if (!tests) return res.status(400).json({ error: 'That test is not on the list.' });
    const t = tests[0];
    const result = await withTransaction(pool, async (db) => {
      const job = (await db.query('SELECT id FROM jobs WHERE id = $1 AND archived_at IS NULL FOR UPDATE', [req.params.id])).rows[0];
      if (!job) return { status: 404, error: 'No such open job.' };
      const pos = (await db.query('SELECT COALESCE(max(position), -1) + 1 AS p FROM job_tests WHERE job_id = $1', [job.id])).rows[0].p;
      await db.query(
        `INSERT INTO job_tests (job_id, department, category, test, stage, quantity, spec, details, position, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [job.id, t.department, t.category, t.test, t.stage, t.quantity, t.spec, t.details, pos, req.user.id],
      );
      // New work for a department that had finished, or was not on the job, puts it back on their list.
      const current = (await db.query('SELECT status FROM job_departments WHERE job_id = $1 AND department = $2', [job.id, t.department])).rows[0];
      const next = !current || current.status === 'N/A' ? 'TO-DO' : current.status === 'COMPLETE' ? 'ADDITIONAL TEST' : current.status;
      if (!current || next !== current.status) {
        await db.query(
          `INSERT INTO job_departments (job_id, department, status, updated_by) VALUES ($1, $2, $3, $4)
           ON CONFLICT (job_id, department) DO UPDATE SET status = EXCLUDED.status, updated_by = EXCLUDED.updated_by, updated_at = now()`,
          [job.id, t.department, next, req.user.id],
        );
      }
      await audit(db, req, 'job.test_added', { entity: 'job', entityId: job.id, detail: { department: t.department, category: t.category, test: t.test } });
      return { ok: true };
    });
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.status(201).json(result);
  });

  router.delete('/api/jobs/:id/tests/:testId', requireManage, async (req, res) => {
    const { id, testId } = req.params;
    if (!isId(id) || !isId(testId)) return res.status(404).json({ error: 'No such test.' });
    const row = (await pool.query(
      `DELETE FROM job_tests t USING jobs j WHERE t.id = $2 AND t.job_id = $1 AND j.id = t.job_id AND j.archived_at IS NULL
       RETURNING t.department, t.category, t.test`, [id, testId])).rows[0];
    if (!row) return res.status(404).json({ error: 'No such test, or the job is archived.' });
    await audit(pool, req, 'job.test_removed', { entity: 'job', entityId: id, detail: row });
    res.json({ ok: true });
  });

  for (const [path, archive] of [['archive', true], ['restore', false]]) {
    router.post(`/api/jobs/:id/${path}`, requireManage, async (req, res) => {
      if (!isId(req.params.id)) return res.status(404).json({ error: 'No such job.' });
      const row = (await pool.query(
        `UPDATE jobs SET archived_at = ${archive ? 'now()' : 'NULL'}, archived_by = ${archive ? '$2' : 'NULL'}, updated_at = now()
         WHERE id = $1 AND archived_at IS ${archive ? 'NULL' : 'NOT NULL'} RETURNING id`,
        archive ? [req.params.id, req.user.id] : [req.params.id],
      )).rows[0];
      if (!row) return res.status(400).json({ error: archive ? 'That job is already archived.' : 'That job is not archived.' });
      await audit(pool, req, archive ? 'job.archived' : 'job.restored', { entity: 'job', entityId: row.id });
      res.json({ ok: true });
    });
  }

  // ---- numbering (admin) ----

  router.get('/api/admin/numbering', requireAdmin, async (req, res) => {
    res.json(await numberingState(pool));
  });

  router.post('/api/admin/numbering', requireAdmin, async (req, res) => {
    const next = Number(req.body?.nextReportNumber);
    const result = await withTransaction(pool, async (db) => {
      await db.query('LOCK TABLE counters IN EXCLUSIVE MODE');
      const problem = await setNextReportNumber(db, next, req.user.id);
      if (problem) return { error: problem };
      await audit(db, req, 'numbering.set', { detail: { nextReportNumber: next } });
      return numberingState(db);
    });
    if (result.error) return res.status(400).json({ error: result.error });
    res.json(result);
  });

  return router;
}
