import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startApp } from './helpers.js';

// A small stand-in for the lab's spreadsheet: tabs of rows, read by A1 range like the real API.
const BOARD_HEAD = ['Lab Number', 'Report Number', 'Customer Name', 'Material Description', 'PO Number', 'Due Date', 'Process Traveler Link', 'Drive Folder', 'Notes',
  'NDE', 'Metallurgical Lab', 'Mechanical Lab', 'Chemical Lab', 'Welding', 'Reviewed', 'Outside Services', 'Billed', 'Archive', 'Prioritize', 'Rush', 'Letter', 'Date Created', 'Traveler Type'];
const ARCHIVE_HEAD = BOARD_HEAD.filter((h) => h !== 'Rush' && h !== 'Letter');
const link = (id) => `https://docs.google.com/spreadsheets/d/${id.padEnd(24, 'x')}/edit?usp=drivesdk`;
const boardRow = (o) => BOARD_HEAD.map((h) => o[h] ?? '');
const formRow = (lab, cells) => { const r = Array(115).fill(''); r[0] = lab; for (const [i, v] of Object.entries(cells)) r[i] = v; return r; };

const sheet = {
  DASHBOARD: [BOARD_HEAD,
    boardRow({ 'Lab Number': '26-1120-21', 'Report Number': '33905', 'Customer Name': 'Engineered Custom Solutions', 'Material Description': '8" Sch 120 pipe', 'PO Number': 'A13765', 'Due Date': '11/24/2026',
      'Process Traveler Link': link('trav21'), 'Drive Folder': 'https://drive.google.com/drive/folders/f21', 'Mechanical Lab': 'COMPLETE', 'Metallurgical Lab': 'N/A', Reviewed: ' APPROVED - JN', Rush: 'TRUE', Prioritize: 'FALSE', Letter: 'L', 'Date Created': '11-20-2026', 'Traveler Type': 'Process' }),
    // the same lab number issued twice, as in the real sheet
    boardRow({ 'Lab Number': '26-1120-20', 'Report Number': '33904', 'Customer Name': 'Engineered Custom Solutions', 'Material Description': 'Mockup', 'Process Traveler Link': link('trav20a'), 'Mechanical Lab': 'TO-DO', Letter: 'K', 'Date Created': '11-20-2026', 'Traveler Type': 'Process' }),
    boardRow({ 'Lab Number': '26-1120-20', 'Report Number': '33900', 'Customer Name': 'Gulf Coast Precast', 'Material Description': 'Rebar A706', 'Process Traveler Link': link('trav20b'), NDE: 'COMPLETE', 'Metallurgical Lab': 'in progress', Notes: 'EW- call customer', Letter: 'F', 'Date Created': '11-20-2026', 'Traveler Type': 'Process' }),
    boardRow({ 'Lab Number': '26-1120-01', 'Report Number': '', 'Customer Name': 'Cardinal NDT', 'Material Description': 'Spool repair', 'Process Traveler Link': link('weld01'), Welding: 'TO-DO', 'Traveler Type': 'Welding' }),
  ],
  Archived: [ARCHIVE_HEAD,
    ARCHIVE_HEAD.map((h) => ({ 'Lab Number': '26-1120-08', 'Report Number': '33892', 'Customer Name': 'Titanium Engineers', 'Material Description': '2.188" Dia', 'Process Traveler Link': link('trav08'), 'Metallurgical Lab': 'COMPLETE', Archive: '11-25-2026', 'Date Created': '11-20-2026', 'Traveler Type': 'Process' }[h] ?? '')),
  ],
  'Process Traveler': [['WO Number'],
    formRow('26-1120-21', { 2: 'Ian Brown', 5: 'No', 11: 'No', 95: '2', 96: 'D1.1', 112: 'Return coupons', 114: 'ian@example.com' }), // bends side + spec
    formRow('26-1120-08', { 2: 'Anna Giannetti', 97: 'X', 101: 'ASTM E18', 41: 'Ti' }), // hardness HR + spec, custom base element
  ],
  'Welding Traveler': [['WO Number'],
    (() => { const r = Array(60).fill(''); r[0] = '26-1120-01'; r[2] = 'Sam Ortiz'; r[4] = 'U-4471'; r[8] = 'Fit up'; r[9] = 'DWG-12'; r[10] = 'Weld out'; r[35] = 'Yes'; r[36] = 'Shell'; r[37] = 'H88213'; return r; })(),
  ],
};
let reads = 0;
const sheetRead = async (ranges) => ranges.map((range) => {
  reads += 1;
  const [tab, cells] = range.split('!');
  const rows = sheet[tab];
  if (!rows) throw Object.assign(new Error('not_shared'), { status: 403 });
  const one = cells.match(/^A(\d+):[A-Z]+\1$/);
  if (one) return [rows[Number(one[1]) - 1]];
  return cells === 'A1:A' ? rows.map((r) => [r[0]]) : rows;
});

let ctx; let admin; let tech;
before(async () => {
  ctx = await startApp({ sheetRead });
  admin = await ctx.signedIn({ username: 'boss', roles: ['admin', 'office'] });
  tech = await ctx.signedIn({ username: 'mech', roles: ['tech'], department: 'Mechanical' });
});
after(async () => { await ctx.stop(); });

test('a full import brings in open jobs, the archive and each job\'s intake answers', async () => {
  assert.equal((await tech.post('/api/admin/sync/run', { full: true })).status, 403);
  const r = await admin.post('/api/admin/sync/run', { full: true });
  assert.equal(r.status, 200);
  assert.deepEqual([r.json.summary.open, r.json.summary.archived, r.json.summary.added], [4, 1, 5]);
  assert.deepEqual(r.json.counts, { open: 4, archived: 1, practice: 0 });

  const { jobs } = (await tech.get('/api/jobs')).json;
  assert.equal(jobs.length, 4);
  assert.equal(jobs[0].labNumber, '26-1120-21'); // rush first
  assert.equal(jobs.filter((j) => j.labNumber === '26-1120-20').length, 2); // both rows of the repeated lab number
  const gulf = jobs.find((j) => j.customer === 'Gulf Coast Precast');
  assert.deepEqual(gulf.departments, { NDE: 'COMPLETE', Metallurgical: 'IN PROGRESS' });

  const d = (await admin.get(`/api/jobs/${jobs[0].id}`)).json;
  assert.equal(d.job.reportNumber, '33905');
  assert.equal(d.job.dueOn, '2026-11-24');
  assert.equal(d.job.receivedOn, '2026-11-20');
  assert.equal(d.job.letter, 'L');
  assert.equal(d.job.customerRep, 'Ian Brown');
  assert.equal(d.job.customerEmail, 'ian@example.com');
  assert.equal(d.job.remarks, 'Return coupons');
  assert.deepEqual(d.form, { 'bends.side': '2', 'bends.spec': 'D1.1' });
  assert.match(d.job.legacyTravelerUrl, /trav21/);

  const weld = (await admin.get(`/api/jobs/${jobs.find((j) => j.jobType === 'welding').id}`)).json;
  assert.equal(weld.job.asme, true);
  assert.equal(weld.job.asmeSerial, 'U-4471');
  assert.deepEqual(weld.operations.map((o) => [o.seq, o.description, o.documentRef]), [[1, 'Fit up', 'DWG-12'], [2, 'Weld out', '']]);
  assert.deepEqual(weld.materials, [{ item: 'Shell', heatNumber: 'H88213', manufacturer: '', thickness: '', bore: '', rf: '' }]);

  const old = (await admin.get('/api/jobs?archived=1')).json.jobs;
  assert.deepEqual(old.map((j) => j.labNumber), ['26-1120-08']);
  const od = (await admin.get(`/api/jobs/${old[0].id}`)).json;
  assert.equal(od.job.archivedAt.slice(0, 10), '2026-11-25');
  assert.deepEqual(od.form, { 'chem.base.o1': 'Ti', 'hardness.HR': true, 'hardness.spec': 'ASTM E18' });
});

test('while the mirror is on, spreadsheet jobs are view-only apart from notes and files', async () => {
  const id = (await tech.get('/api/jobs')).json.jobs[0].id;
  assert.equal((await tech.post(`/api/jobs/${id}/departments/Mechanical`, { status: 'TO-DO' })).status, 200); // mirror still off
  assert.equal((await admin.post('/api/admin/sync', { enabled: true })).json.enabled, true);
  assert.equal((await tech.post(`/api/jobs/${id}/departments/Mechanical`, { status: 'IN PROGRESS' })).status, 409);
  assert.equal((await admin.patch(`/api/jobs/${id}`, { poNumber: 'X' })).status, 409);
  assert.equal((await admin.put(`/api/jobs/${id}/form`, { form: {} })).status, 409);
  assert.equal((await admin.post(`/api/jobs/${id}/archive`)).status, 409);
  assert.equal((await tech.post(`/api/jobs/${id}/notes`, { body: 'Coupons on rack 3' })).status, 201);
  assert.equal((await tech.upload(`/api/jobs/${id}/files?kind=lab_scan&name=scan.pdf`, Buffer.from('%PDF'))).status, 201);
  const d = (await admin.get(`/api/jobs/${id}`)).json;
  assert.equal(d.readOnly, true);
  assert.equal(d.canManage, false);
  assert.ok(d.departments.every((x) => x.canSet === false));
  // jobs made in the app are unaffected
  const mine = await admin.post('/api/jobs', { customer: 'Test Customer', materialDescription: 'practice plate', form: { 'bends.side': '2' } });
  assert.equal((await tech.post(`/api/jobs/${mine.json.id}/departments/Mechanical`, { status: 'IN PROGRESS' })).status, 200);
});

test('the next sync picks up changes: edits, a new job, and a job archived in the spreadsheet', async () => {
  const before = (await tech.get('/api/jobs')).json.jobs.find((j) => j.labNumber === '26-1120-21');
  sheet.DASHBOARD[1][BOARD_HEAD.indexOf('Mechanical Lab')] = 'ADDITIONAL TEST';
  sheet.DASHBOARD[1][BOARD_HEAD.indexOf('PO Number')] = 'A13765-R1';
  sheet.DASHBOARD.splice(2, 1); // 26-1120-20 (33904) leaves the board
  sheet.DASHBOARD.push(boardRow({ 'Lab Number': '26-1130-01', 'Report Number': '33930', 'Customer Name': 'Halliburton', 'Material Description': 'EB weld', 'Process Traveler Link': link('trav30'), NDE: 'TO-DO', 'Date Created': '11-30-2026', 'Traveler Type': 'Process' }));

  assert.deepEqual((await tech.post('/api/sync/tick')).json, { ran: false }); // synced a moment ago, so not yet
  await ctx.pool.query(`UPDATE settings SET value = value || '{"lastQuickAt":"2026-01-01T00:00:00Z"}' WHERE key = 'sync_state'`);
  const tick = (await tech.post('/api/sync/tick')).json;
  assert.deepEqual([tick.ran, tick.changed], [true, true]);
  assert.deepEqual((await tech.post('/api/sync/tick')).json, { ran: false }); // not again for a few minutes
  const { jobs } = (await tech.get('/api/jobs')).json;
  const sheetJobs = jobs.filter((j) => j.fromSheet);
  assert.deepEqual(sheetJobs.map((j) => j.labNumber).sort(), ['26-1120-01', '26-1120-20', '26-1120-21', '26-1130-01']);
  const after = jobs.find((j) => j.id === before.id); // the same job, updated in place
  assert.equal(after.departments.Mechanical, 'ADDITIONAL TEST');
  assert.equal(after.poNumber, 'A13765-R1');
  const d = (await admin.get(`/api/jobs/${before.id}`)).json;
  assert.deepEqual(d.form, { 'bends.side': '2', 'bends.spec': 'D1.1' }); // intake answers kept
  assert.equal(d.notes.length, 1); // and the note added in the app
  assert.ok((await admin.get('/api/jobs?archived=1')).json.jobs.some((j) => j.reportNumber === '33904'));
});

test('cutover: turning the mirror off makes those jobs editable; a sheet that cannot be read is reported plainly', async () => {
  const id = (await tech.get('/api/jobs')).json.jobs.find((j) => j.labNumber === '26-1120-21').id;
  await admin.post('/api/admin/sync', { enabled: false });
  assert.deepEqual((await tech.post('/api/sync/tick')).json, { ran: false });
  assert.equal((await tech.post(`/api/jobs/${id}/departments/Mechanical`, { status: 'COMPLETE' })).status, 200);

  const saved = sheet.DASHBOARD; delete sheet.DASHBOARD;
  const r = await admin.post('/api/admin/sync/run', {});
  assert.equal(r.status, 502);
  assert.match(r.json.error, /Share it/);
  sheet.DASHBOARD = saved;
  assert.equal((await admin.get('/api/admin/sync')).json.state.error.message, 'not_shared');
});

test('practice jobs can be deleted for good; real and mirrored jobs stay', async () => {
  assert.equal((await admin.get('/api/admin/sync')).json.counts.practice, 1);
  assert.equal((await tech.delete('/api/admin/practice-jobs')).status, 403);
  assert.equal((await admin.request('DELETE', '/api/admin/practice-jobs', { confirm: 'yes' })).status, 400);
  assert.deepEqual((await admin.request('DELETE', '/api/admin/practice-jobs', { confirm: 'DELETE' })).json, { removed: 1 });
  const { jobs } = (await tech.get('/api/jobs')).json;
  assert.ok(jobs.length >= 4 && jobs.every((j) => j.fromSheet));
  const again = await admin.post('/api/jobs', { customer: 'Test Customer', materialDescription: 'practice plate', form: { 'bends.side': '2' } });
  assert.match(again.json.labNumber, /^TEST-.*-01$/); // practice numbering started over
});
