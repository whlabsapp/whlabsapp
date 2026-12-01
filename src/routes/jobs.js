// Jobs: the board, department queues, the on-screen traveler, archive.
import express from 'express';
import { audit } from '../audit.js';
import { cleanForm, DEPARTMENT_STATUSES, describeField, formDepartments, JOB_DEPARTMENTS, OPEN_STATUSES, TRAVELER_FIELDS } from '../catalog.js';
import { withTransaction } from '../db.js';
import { issueNumbers, numberingState, setNextReportNumber } from '../numbering.js';
import { requireAdmin, requireSettled } from '../session.js';
import { syncSettings } from '../sheetsync.js';
import { linkIntake } from './intake.js';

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

// Material identification rows for ASME welding jobs. Returns null if malformed.
const MATERIAL_KEYS = ['item', 'heatNumber', 'manufacturer', 'thickness', 'bore', 'rf'];
function cleanMaterials(input) {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) return null;
  const rows = input.map((m) => Object.fromEntries(MATERIAL_KEYS.map((k) => [k, text(m?.[k], 120)]))).filter((m) => MATERIAL_KEYS.some((k) => m[k]));
  return rows.length > 20 ? null : rows;
}

const FLAGS = ['rush', 'prioritize', 'witness', 'failure_analysis', 'nuclear', 'litigation', 'asme'];
const camel = (s) => s.replace(/_(\w)/g, (m, c) => c.toUpperCase());

function jobSummary(r) {
  return {
    id: String(r.id),
    labNumber: r.lab_number,
    reportNumber: r.report_number,
    isTest: r.is_test,
    fromSheet: r.source === 'sheet',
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
    sheetNotes: r.sheet_notes,
    createdAt: r.created_at,
    createdBy: r.created_by_name,
  };
}

// Dates come back as plain YYYY-MM-DD text so no time zone can shift them.
const JOB_SELECT = `
  SELECT j.*, to_char(j.received_on, 'YYYY-MM-DD') AS received_on, to_char(j.due_on, 'YYYY-MM-DD') AS due_on,
         c.name AS customer_name, u.display_name AS created_by_name,
         COALESCE((SELECT jsonb_object_agg(d.department, d.status) FROM job_departments d WHERE d.job_id = j.id), '{}'::jsonb) AS departments
  FROM jobs j JOIN customers c ON c.id = j.customer_id LEFT JOIN users u ON u.id = j.created_by`;

export function jobRoutes({ pool }) {
  const router = express.Router();
  router.use('/api/jobs', requireSettled);

  // While the spreadsheet mirror is on, jobs that came from it are changed there, not here.
  // Notes and files are the exception: they exist only in the app.
  const mirrored = async (id) => {
    if (!isId(id)) return false;
    const job = (await pool.query('SELECT source FROM jobs WHERE id = $1', [id])).rows[0];
    return job?.source === 'sheet' && (await syncSettings(pool)).enabled;
  };
  router.use('/api/jobs/:id', async (req, res, next) => {
    if (req.method === 'GET' || /^\/(notes|files)(\/|$)/.test(req.path)) return next();
    if (await mirrored(req.params.id)) return res.status(409).json({ error: 'This job is still managed in the spreadsheet. Change it there; the app picks it up within a few minutes.' });
    next();
  });

  router.get('/api/jobs/options', async (req, res) => {
    const customers = (await pool.query('SELECT name FROM customers ORDER BY lower(name)')).rows.map((r) => r.name);
    res.json({
      departments: JOB_DEPARTMENTS,
      statuses: DEPARTMENT_STATUSES,
      openStatuses: OPEN_STATUSES,
      fields: TRAVELER_FIELDS,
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
    const form = cleanForm(jobType === 'welding' ? {} : b.form); // the welding traveler has no tests grid
    if (form === null) return res.status(400).json({ error: 'One of the tests is not on the traveler.' });
    const operations = Array.isArray(b.operations)
      ? b.operations.map((o) => ({ description: text(o?.description, 500), documentRef: text(o?.documentRef, 300) })).filter((o) => o.description)
      : [];
    if (operations.length > 13) return res.status(400).json({ error: 'The welding traveler has 13 operation lines.' });
    const materials = jobType === 'welding' ? cleanMaterials(b.materials) : [];
    if (materials === null) return res.status(400).json({ error: 'The material identification list is not valid (20 lines at most).' });
    const manual = Array.isArray(b.departments) ? [...new Set(b.departments.map(String))] : [];
    if (!manual.every((d) => JOB_DEPARTMENTS.includes(d))) return res.status(400).json({ error: 'Pick departments from the list.' });

    const departments = new Set([...manual, ...formDepartments(form)]);
    if (jobType === 'welding') departments.add('Welding');
    if (departments.size === 0) return res.status(400).json({ error: 'Tick at least one test, or tick a department.' });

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
           test_supervisor, remarks, created_by, letter, form, materials)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27)
         RETURNING id, lab_number, report_number`,
        [n.labNumber, n.reportNumber, n.isTest, jobType, customerId, text(b.customerRep, 120), email,
          text(b.customerPhone, 40), text(b.poNumber, 80), text(b.tagNumber, 120), material, n.receivedOn, dateOrNull(b.dueOn),
          bool(b.rush), bool(b.prioritize), bool(b.witness), bool(b.failureAnalysis), bool(b.nuclear),
          bool(b.litigation), bool(b.asme), text(b.asmeSerial, 80), text(b.testSupervisor, 80), text(b.remarks, 2000), req.user.id, n.letter, JSON.stringify(form), JSON.stringify(materials)],
      )).rows[0];
      for (const d of departments) {
        await db.query("INSERT INTO job_departments (job_id, department, status, updated_by) VALUES ($1, $2, 'TO-DO', $3)", [row.id, d, req.user.id]);
      }
      let seq = 1;
      for (const o of operations) {
        await db.query('INSERT INTO job_operations (job_id, seq, description, document_ref) VALUES ($1,$2,$3,$4)', [row.id, seq++, o.description, o.documentRef]);
      }
      await audit(db, req, 'job.created', { entity: 'job', entityId: row.id, detail: { labNumber: row.lab_number, reportNumber: row.report_number } });
      made.push(row);
     }
     // jobs created from a read request carry its documents with them
     if (b.intakeId !== undefined) await linkIntake(db, { intakeId: b.intakeId, proposal: Number(b.intakeProposal), jobIds: made.map((r) => r.id), userId: req.user.id });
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
    const readOnly = row.source === 'sheet' && (await syncSettings(pool)).enabled;
    const [operations, notes, departments, activity] = await Promise.all([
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
      form: row.form,
      materials: row.materials,
      operations: operations.rows.map((o) => ({ id: String(o.id), seq: o.seq, description: o.description, documentRef: o.document_ref, completedAt: o.completed_at, completedBy: o.completed_by_name })),
      notes: notes.rows.map((n) => ({ id: String(n.id), body: n.body, at: n.created_at, by: n.display_name })),
      departments: JOB_DEPARTMENTS.filter((d) => departments.rows.some((r) => r.department === d)).map((d) => {
        const r = departments.rows.find((x) => x.department === d);
        return { department: d, status: r.status, updatedAt: r.updated_at, updatedBy: r.display_name, canSet: !readOnly && canSetDepartment(req.user, d) };
      }),
      activity: activity.rows.map((a) => ({ at: a.at, action: a.action, detail: a.detail, userName: a.user_name, deviceName: a.device_name })),
      canManage: !readOnly && canManage(req.user),
      readOnly,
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
    if (b.materials !== undefined) {
      const materials = cleanMaterials(b.materials);
      if (materials === null) return res.status(400).json({ error: 'The material identification list is not valid (20 lines at most).' });
      asked += 1;
      if (JSON.stringify(materials) !== JSON.stringify(current.materials)) {
        params.push(JSON.stringify(materials)); sets.push(`materials = $${params.length}`); changed.materials = `${materials.length} line${materials.length === 1 ? '' : 's'}`;
      }
    }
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

  // Changing what is asked for. A department that gains work goes back on its list.
  router.put('/api/jobs/:id/form', requireManage, async (req, res) => {
    if (!isId(req.params.id)) return res.status(404).json({ error: 'No such job.' });
    const form = cleanForm(req.body?.form);
    if (form === null) return res.status(400).json({ error: 'One of the tests is not on the traveler.' });
    const result = await withTransaction(pool, async (db) => {
      const job = (await db.query('SELECT id, form FROM jobs WHERE id = $1 AND archived_at IS NULL FOR UPDATE', [req.params.id])).rows[0];
      if (!job) return { status: 404, error: 'No such open job.' };
      const before = job.form || {};
      const added = Object.keys(form).filter((k) => before[k] === undefined);
      const changed = Object.keys(form).filter((k) => before[k] !== undefined && before[k] !== form[k]);
      const removed = Object.keys(before).filter((k) => form[k] === undefined);
      if (!added.length && !changed.length && !removed.length) return { ok: true };
      await db.query('UPDATE jobs SET form = $2, updated_at = now() WHERE id = $1', [job.id, JSON.stringify(form)]);
      const gained = formDepartments(Object.fromEntries([...added, ...changed].map((k) => [k, form[k]])));
      for (const department of gained) {
        const current = (await db.query('SELECT status FROM job_departments WHERE job_id = $1 AND department = $2', [job.id, department])).rows[0];
        const next = !current || current.status === 'N/A' ? 'TO-DO' : current.status === 'COMPLETE' ? 'ADDITIONAL TEST' : current.status;
        if (current && next === current.status) continue;
        await db.query(
          `INSERT INTO job_departments (job_id, department, status, updated_by) VALUES ($1, $2, $3, $4)
           ON CONFLICT (job_id, department) DO UPDATE SET status = EXCLUDED.status, updated_by = EXCLUDED.updated_by, updated_at = now()`,
          [job.id, department, next, req.user.id],
        );
        await audit(db, req, 'job.department_status', { entity: 'job', entityId: job.id, detail: { department, from: current?.status ?? null, to: next } });
      }
      await audit(db, req, 'job.tests_changed', { entity: 'job', entityId: job.id, detail: { added: added.map(describeField), changed: changed.map(describeField), removed: removed.map(describeField) } });
      return { ok: true };
    });
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json(result);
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
