// Mirrors the lab's DASHBOARD spreadsheet into the app until cutover day.
// One way only: the spreadsheet is the source of truth for the jobs it holds.
import { GoogleAuth } from 'google-auth-library';
import { DEPARTMENT_STATUSES, TRAVELER_FIELDS } from './catalog.js';
import { LAB_TIME_ZONE } from './numbering.js';

const DEPT_COLUMNS = { NDE: 'NDE', 'Metallurgical Lab': 'Metallurgical', 'Mechanical Lab': 'Mechanical', 'Chemical Lab': 'Chemical', Welding: 'Welding' };
const SYNC_LOCK = 771202;
const QUICK_EVERY_MS = 3 * 60 * 1000;

// Reads ranges from the spreadsheet as the app's own service account.
export function sheetsReader(config) {
  if (config.sheets.read) return config.sheets.read; // tests supply their own
  const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'] });
  const read = async (ranges) => {
    const token = await auth.getAccessToken();
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${config.sheets.id}/values:batchGet?majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE&${ranges.map((r) => `ranges=${encodeURIComponent(r)}`).join('&')}`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) {
      const err = new Error(res.status === 403 || res.status === 404 ? 'not_shared' : `Google Sheets answered ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return (await res.json()).valueRanges.map((v) => v.values || []);
  };
  read.account = async () => config.sheets.account;
  return read;
}

const clean = (v) => String(v ?? '').trim();
function isoDate(v) {
  const m = clean(v).match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (!m) return null;
  const iso = `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}
// A lab number carries its date: 26-1120-08 was received 2026-11-20.
function dateFromLab(lab) {
  const m = clean(lab).match(/^(\d{2})-(\d{2})(\d{2})-/);
  if (!m) return null;
  const iso = `20${m[1]}-${m[2]}-${m[3]}`;
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}
const fileId = (url) => (clean(url).match(/\/d\/([A-Za-z0-9_-]{20,})/) || [])[1] || '';

// Turns a DASHBOARD or Archived tab into job records keyed by header name.
export function readBoard(rows, { archived }) {
  if (!rows.length) return [];
  const head = rows[0].map(clean);
  const col = (name) => head.indexOf(name);
  const at = (row, name) => (col(name) < 0 ? '' : clean(row[col(name)]));
  const out = [];
  const seen = new Map();
  for (const row of rows.slice(1)) {
    const lab = at(row, 'Lab Number');
    if (!lab) continue;
    // The traveler file is unique per job even where a lab number was issued twice.
    let key = fileId(at(row, 'Process Traveler Link')) || `${lab}#${at(row, 'Report Number')}`;
    seen.set(key, (seen.get(key) || 0) + 1);
    if (seen.get(key) > 1) key = `${key}~${seen.get(key)}`;
    const departments = {};
    for (const [header, dept] of Object.entries(DEPT_COLUMNS)) {
      const status = at(row, header).toUpperCase();
      if (DEPARTMENT_STATUSES.includes(status)) departments[dept] = status;
    }
    const received = isoDate(at(row, 'Date Created')) || dateFromLab(lab);
    out.push({
      sheet_key: key, lab_number: lab, report_number: at(row, 'Report Number'),
      customer: at(row, 'Customer Name') || 'Unknown customer',
      material_description: at(row, 'Material Description'), po_number: at(row, 'PO Number'),
      due_on: isoDate(at(row, 'Due Date')), received_on: received,
      legacy_traveler_url: at(row, 'Process Traveler Link') || null, legacy_folder_url: at(row, 'Drive Folder') || null,
      sheet_notes: at(row, 'Notes'), reviewed: at(row, 'Reviewed'), outside_services: at(row, 'Outside Services'), billed: at(row, 'Billed'),
      prioritize: at(row, 'Prioritize') === 'TRUE', rush: at(row, 'Rush') === 'TRUE', letter: at(row, 'Letter').slice(0, 10),
      job_type: at(row, 'Traveler Type').toLowerCase() === 'welding' ? 'welding' : 'process',
      // On the Archived tab the "Archive" column holds the day it was archived.
      archived_on: archived ? isoDate(at(row, 'Archive')) || received : null,
      archived, departments,
    });
  }
  return out;
}

// The intake answers behind a traveler, from the "Process Traveler" tab (columns as in the lab's form).
export function readProcessForm(row) {
  const form = {};
  TRAVELER_FIELDS.forEach((f, i) => {
    const v = clean(row[15 + i]);
    if (!v) return;
    form[f.key] = f.type === 'check' ? true : v.slice(0, f.type === 'element' ? 12 : 200);
  });
  const yes = (i) => clean(row[i]) === 'Yes';
  return {
    form, customer_rep: clean(row[2]), tag_number: clean(row[4]), witness: yes(5), failure_analysis: yes(6), test_supervisor: clean(row[8]),
    nuclear: yes(11), litigation: yes(13), remarks: clean(row[112]), customer_email: clean(row[114]),
  };
}

// The same for the "Welding Traveler" tab: operations and ASME material identification.
export function readWeldingForm(row) {
  const operations = [];
  for (let i = 8; i < 34; i += 2) if (clean(row[i]) || clean(row[i + 1])) operations.push({ description: clean(row[i]) || '(no description)', document_ref: clean(row[i + 1]) });
  const materials = [];
  for (let i = 36; i + 5 < row.length + 6 && i < 156; i += 6) {
    const m = { item: clean(row[i]), heatNumber: clean(row[i + 1]), manufacturer: clean(row[i + 2]), thickness: clean(row[i + 3]), bore: clean(row[i + 4]), rf: clean(row[i + 5]) };
    if (Object.values(m).some(Boolean)) materials.push(m);
  }
  return { customer_rep: clean(row[2]), asme_serial: clean(row[4]), asme: /^yes/i.test(clean(row[35])), operations, materials: materials.slice(0, 20) };
}

const JOB_COLUMNS = `sheet_key text, lab_number text, report_number text, customer text, material_description text, po_number text,
  due_on date, received_on date, legacy_traveler_url text, legacy_folder_url text, sheet_notes text, reviewed text, outside_services text,
  billed text, prioritize boolean, rush boolean, letter text, job_type text, archived_on date, archived boolean, departments jsonb, detail jsonb`;

async function upsert(db, jobs) {
  for (let i = 0; i < jobs.length; i += 400) {
    const batch = JSON.stringify(jobs.slice(i, i + 400));
    await db.query(
      `INSERT INTO customers (name) SELECT DISTINCT ON (lower(x.customer)) x.customer FROM jsonb_to_recordset($1::jsonb) AS x(customer text)
       ON CONFLICT (lower(name)) DO NOTHING`, [batch]);
    // "detail" is only present the first time a job is seen (its intake answers); later runs leave those fields alone.
    await db.query(
      `INSERT INTO jobs (source, sheet_key, sheet_synced_at, lab_number, report_number, is_test, job_type, customer_id, material_description, po_number,
         due_on, received_on, legacy_traveler_url, legacy_folder_url, sheet_notes, reviewed, outside_services, billed, prioritize, rush, letter, archived_at,
         customer_rep, customer_email, tag_number, witness, failure_analysis, nuclear, litigation, test_supervisor, remarks, asme, asme_serial, form, materials)
       SELECT 'sheet', x.sheet_key, now(), x.lab_number, x.report_number, false, x.job_type, c.id, x.material_description, x.po_number,
         x.due_on, COALESCE(x.received_on, (now() AT TIME ZONE $2)::date), x.legacy_traveler_url, x.legacy_folder_url, x.sheet_notes, x.reviewed, x.outside_services, x.billed,
         x.prioritize, x.rush, x.letter, CASE WHEN x.archived THEN COALESCE(x.archived_on::timestamptz, now()) END,
         COALESCE(x.detail->>'customer_rep', ''), COALESCE(x.detail->>'customer_email', ''), COALESCE(x.detail->>'tag_number', ''),
         COALESCE((x.detail->>'witness')::boolean, false), COALESCE((x.detail->>'failure_analysis')::boolean, false), COALESCE((x.detail->>'nuclear')::boolean, false),
         COALESCE((x.detail->>'litigation')::boolean, false), COALESCE(x.detail->>'test_supervisor', ''), COALESCE(x.detail->>'remarks', ''),
         COALESCE((x.detail->>'asme')::boolean, false), COALESCE(x.detail->>'asme_serial', ''), COALESCE(x.detail->'form', '{}'::jsonb), COALESCE(x.detail->'materials', '[]'::jsonb)
       FROM jsonb_to_recordset($1::jsonb) AS x(${JOB_COLUMNS}) JOIN customers c ON lower(c.name) = lower(x.customer)
       ON CONFLICT (sheet_key) WHERE sheet_key IS NOT NULL DO UPDATE SET
         sheet_synced_at = now(), lab_number = EXCLUDED.lab_number, report_number = EXCLUDED.report_number, job_type = EXCLUDED.job_type, customer_id = EXCLUDED.customer_id,
         material_description = EXCLUDED.material_description, po_number = EXCLUDED.po_number, due_on = EXCLUDED.due_on, legacy_traveler_url = EXCLUDED.legacy_traveler_url,
         legacy_folder_url = EXCLUDED.legacy_folder_url, sheet_notes = EXCLUDED.sheet_notes, reviewed = EXCLUDED.reviewed, outside_services = EXCLUDED.outside_services,
         billed = EXCLUDED.billed, prioritize = EXCLUDED.prioritize, rush = CASE WHEN EXCLUDED.archived_at IS NULL THEN EXCLUDED.rush ELSE jobs.rush END,
         letter = CASE WHEN EXCLUDED.letter <> '' THEN EXCLUDED.letter ELSE jobs.letter END,
         archived_at = CASE WHEN EXCLUDED.archived_at IS NULL THEN NULL ELSE COALESCE(jobs.archived_at, EXCLUDED.archived_at) END, updated_at = now()
       WHERE jobs.source = 'sheet'`, [batch, LAB_TIME_ZONE]);
    await db.query(
      `DELETE FROM job_departments d USING jobs j, jsonb_to_recordset($1::jsonb) AS x(sheet_key text) WHERE j.sheet_key = x.sheet_key AND j.source = 'sheet' AND d.job_id = j.id`, [batch]);
    await db.query(
      `INSERT INTO job_departments (job_id, department, status)
       SELECT j.id, s.key, s.value FROM jsonb_to_recordset($1::jsonb) AS x(sheet_key text, departments jsonb)
       JOIN jobs j ON j.sheet_key = x.sheet_key AND j.source = 'sheet', jsonb_each_text(x.departments) AS s`, [batch]);
    await db.query(
      `INSERT INTO job_operations (job_id, seq, description, document_ref)
       SELECT j.id, o.ordinality, o.value->>'description', COALESCE(o.value->>'document_ref', '')
       FROM jsonb_to_recordset($1::jsonb) AS x(sheet_key text, detail jsonb) JOIN jobs j ON j.sheet_key = x.sheet_key AND j.source = 'sheet',
         jsonb_array_elements(COALESCE(x.detail->'operations', '[]'::jsonb)) WITH ORDINALITY AS o
       WHERE NOT EXISTS (SELECT 1 FROM job_operations e WHERE e.job_id = j.id)`, [batch]);
  }
}

export async function syncSettings(db) {
  const { rows } = await db.query("SELECT key, value FROM settings WHERE key IN ('sync_enabled', 'sync_state')");
  const get = (k) => rows.find((r) => r.key === k)?.value;
  return { enabled: get('sync_enabled') === true, state: get('sync_state') || {} };
}
async function saveState(db, patch) {
  await db.query(
    `INSERT INTO settings (key, value) VALUES ('sync_state', $1::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = settings.value || EXCLUDED.value, updated_at = now()`, [JSON.stringify(patch)]);
}

// Runs one sync. "full" also brings in the Archived tab. Returns a summary, or
// { skipped } when another sync is already running.
export async function runSync({ pool, read, full = false }) {
  const client = await pool.connect();
  try {
    const locked = (await client.query('SELECT pg_try_advisory_lock($1) AS ok', [SYNC_LOCK])).rows[0].ok;
    if (!locked) return { skipped: true };
    try {
      const started = Date.now();
      const tabs = await read(full ? ['DASHBOARD!A1:AE', 'Archived!A1:AD'] : ['DASHBOARD!A1:AE']);
      const open = readBoard(tabs[0], { archived: false });
      const archive = full ? readBoard(tabs[1], { archived: true }) : [];
      const openKeys = new Set(open.map((j) => j.sheet_key));
      const jobs = [...open, ...archive.filter((j) => !openKeys.has(j.sheet_key))];

      // Intake answers are fetched once, for jobs the app has not seen before.
      const known = new Set((await client.query("SELECT sheet_key FROM jobs WHERE source = 'sheet'")).rows.map((r) => r.sheet_key));
      const fresh = jobs.filter((j) => !known.has(j.sheet_key));
      if (fresh.length) {
        const [processLabs, weldingLabs] = await read(['Process Traveler!A1:A', 'Welding Traveler!A1:A']);
        const rowOf = (labs) => { const m = new Map(); labs.forEach((r, i) => { if (clean(r[0])) m.set(clean(r[0]), i + 1); }); return m; };
        const maps = { process: rowOf(processLabs), welding: rowOf(weldingLabs) };
        const wanted = fresh.map((j) => ({ job: j, row: maps[j.job_type].get(j.lab_number) })).filter((w) => w.row);
        for (let i = 0; i < wanted.length; i += 150) {
          const part = wanted.slice(i, i + 150);
          const got = await read(part.map((w) => (w.job.job_type === 'welding' ? `Welding Traveler!A${w.row}:FA${w.row}` : `Process Traveler!A${w.row}:DL${w.row}`)));
          part.forEach((w, n) => { const row = got[n][0] || []; w.job.detail = w.job.job_type === 'welding' ? readWeldingForm(row) : readProcessForm(row); });
        }
      }

      await client.query('BEGIN');
      await upsert(client, jobs);
      // A job that has left the DASHBOARD tab was archived in the spreadsheet.
      let left = 0;
      if (open.length) {
        left = (await client.query(
          "UPDATE jobs SET archived_at = now(), updated_at = now() WHERE source = 'sheet' AND archived_at IS NULL AND NOT (sheet_key = ANY($1::text[]))", [[...openKeys]])).rowCount;
      }
      await client.query('COMMIT');
      const summary = { at: new Date().toISOString(), open: open.length, archived: archive.length, added: fresh.length, left, seconds: Math.round((Date.now() - started) / 100) / 10 };
      await saveState(client, { [full ? 'lastFull' : 'lastQuick']: summary, lastQuickAt: summary.at, error: null });
      return summary;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      await saveState(client, { error: { at: new Date().toISOString(), message: err.message } });
      throw err;
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [SYNC_LOCK]);
    }
  } finally {
    client.release();
  }
}

// Called when someone opens the board: syncs if the last run is a few minutes old.
export async function syncIfStale({ pool, read }) {
  const { enabled, state } = await syncSettings(pool);
  if (!enabled) return { ran: false };
  if (state.lastQuickAt && Date.now() - Date.parse(state.lastQuickAt) < QUICK_EVERY_MS) return { ran: false };
  const summary = await runSync({ pool, read });
  return { ran: !summary.skipped, changed: Boolean(summary.added || summary.left), summary };
}
