import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startApp } from './helpers.js';

let ctx;
let admin; let office; let nde; let mech; let welder;
before(async () => {
  ctx = await startApp();
  admin = await ctx.signedIn({ username: 'boss', roles: ['admin'] });
  office = await ctx.signedIn({ username: 'crystal', roles: ['office'], department: 'Office', displayName: 'Crystal' });
  nde = await ctx.signedIn({ username: 'ndetech', roles: ['tech'], department: 'NDE', displayName: 'Nate NDE' });
  mech = await ctx.signedIn({ username: 'mechtech', roles: ['tech'], department: 'Mechanical' });
  welder = await ctx.signedIn({ username: 'welder', roles: ['tech'], department: 'Welding' });
});
after(async () => { await ctx.stop(); });

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: '2-digit', month: '2-digit', day: '2-digit' })
  .format(new Date()).replace(/^(\d\d)-(\d\d)-(\d\d)$/, '$1-$2$3');

const basicJob = (extra = {}) => ({
  customer: 'Gulf Coast Precast', materialDescription: '.5" SA 36 welded plate, 3G', poNumber: '111926', dueOn: '2026-12-04',
  tests: [{ category: 'NDE', test: 'VT', stage: 'Before PWHT', spec: 'ASME IX QW-194' }, { category: 'Bends', test: 'Side', quantity: '2' }],
  ...extra,
});

test('only office or admin can create a job; the request is checked', async () => {
  assert.equal((await nde.post('/api/jobs', basicJob())).status, 403);
  assert.equal((await ctx.browser().post('/api/jobs', basicJob())).status, 401);
  assert.equal((await office.post('/api/jobs', basicJob({ customer: '' }))).status, 400);
  assert.equal((await office.post('/api/jobs', basicJob({ materialDescription: '' }))).status, 400);
  assert.equal((await office.post('/api/jobs', basicJob({ dueOn: '12/04/2026' }))).status, 400);
  assert.equal((await office.post('/api/jobs', basicJob({ tests: [{ category: 'NDE', test: 'Sniff test' }] }))).status, 400);
  assert.equal((await office.post('/api/jobs', basicJob({ tests: [] }))).status, 400);
  assert.equal((await office.post('/api/jobs', basicJob({ customerEmail: 'not-an-email' }))).status, 400);
});

let practice;
test('before go-live, jobs get practice numbers that cannot be confused with real ones', async () => {
  const r = await office.post('/api/jobs', basicJob());
  assert.equal(r.status, 201);
  assert.equal(r.json.labNumber, `TEST-${today()}-01`);
  assert.equal(r.json.reportNumber, 'T1');
  practice = r.json.id;
  const d = (await office.get(`/api/jobs/${practice}`)).json;
  assert.equal(d.job.isTest, true);
  assert.equal(d.job.letter, 'A');
  assert.equal(d.job.customer, 'Gulf Coast Precast');
  assert.equal(d.job.dueOn, '2026-12-04');
  assert.deepEqual(d.departments.map((x) => [x.department, x.status]), [['NDE', 'TO-DO'], ['Mechanical', 'TO-DO']]);
  assert.equal(d.tests.length, 2);
  assert.equal(d.tests[0].spec, 'ASME IX QW-194');
});

test('going live continues the report number from the spreadsheet and only moves forward', async () => {
  assert.equal((await office.post('/api/admin/numbering', { nextReportNumber: 33907 })).status, 403);
  assert.equal((await admin.post('/api/admin/numbering', { nextReportNumber: 'abc' })).status, 400);
  const live = await admin.post('/api/admin/numbering', { nextReportNumber: 33907 });
  assert.deepEqual(live.json, { live: true, nextReportNumber: 33907 });

  const a = (await office.post('/api/jobs', basicJob())).json;
  assert.equal(a.labNumber, `${today()}-01`);
  assert.equal(a.reportNumber, '33907');
  const b = (await office.post('/api/jobs', basicJob({ customer: 'gulf coast precast' }))).json;
  assert.equal(b.labNumber, `${today()}-02`);
  assert.equal(b.reportNumber, '33908');

  assert.equal((await admin.post('/api/admin/numbering', { nextReportNumber: 33000 })).status, 400);
  assert.equal((await admin.post('/api/admin/numbering', { nextReportNumber: 33908 })).status, 400);
  assert.equal((await admin.post('/api/admin/numbering', { nextReportNumber: 34000 })).json.nextReportNumber, 34000);

  // the same customer typed in different case is one customer
  const customers = await ctx.pool.query('SELECT count(*)::int AS n FROM customers');
  assert.equal(customers.rows[0].n, 1);
});

test('thirty jobs created at the same moment all get different numbers, with no gaps', async () => {
  const results = await Promise.all(Array.from({ length: 30 }, (_, i) => office.post('/api/jobs', basicJob({ customer: `Customer ${i % 4}` }))));
  assert.ok(results.every((r) => r.status === 201));
  const labs = results.map((r) => r.json.labNumber).sort();
  const reports = results.map((r) => Number(r.json.reportNumber)).sort((x, y) => x - y);
  assert.equal(new Set(labs).size, 30);
  assert.deepEqual(reports, Array.from({ length: 30 }, (_, i) => 34000 + i));
  assert.equal(labs[0], `${today()}-03`);
  assert.equal(labs[29], `${today()}-32`);
  // letters rotate A to Z without I, O and X, then start again
  const { rows } = await ctx.pool.query("SELECT letter FROM jobs WHERE NOT is_test ORDER BY lab_number");
  const letters = rows.map((r) => r.letter).sort().join('');
  assert.equal(rows.length, 32);
  assert.ok(!/[IOX]/.test(letters));
  assert.equal(letters.match(/A/g).length, 2); // 23 letters, so A to J come round twice in 32 jobs
  assert.equal(letters.match(/Z/g).length, 1);
});

let jobId;
test('department status: techs change their own department, the office any', async () => {
  jobId = (await office.post('/api/jobs', basicJob({ rush: true }))).json.id;
  assert.equal((await nde.post(`/api/jobs/${jobId}/departments/NDE`, { status: 'IN PROGRESS' })).status, 200);
  assert.equal((await nde.post(`/api/jobs/${jobId}/departments/Mechanical`, { status: 'COMPLETE' })).status, 403);
  assert.equal((await nde.post(`/api/jobs/${jobId}/departments/NDE`, { status: 'DONE-ISH' })).status, 400);
  assert.equal((await nde.post(`/api/jobs/${jobId}/departments/Plumbing`, { status: 'COMPLETE' })).status, 404);
  assert.equal((await nde.post(`/api/jobs/${jobId}/departments/NDE`, { status: 'COMPLETE' })).status, 200);
  assert.equal((await office.post(`/api/jobs/${jobId}/departments/Mechanical`, { status: 'IN PROGRESS' })).status, 200);
  // a tech cannot put a department on a job that was not asked for
  assert.equal((await welder.post(`/api/jobs/${jobId}/departments/Welding`, { status: 'TO-DO' })).status, 403);

  const d = (await nde.get(`/api/jobs/${jobId}`)).json;
  const ndeRow = d.departments.find((x) => x.department === 'NDE');
  assert.equal(ndeRow.status, 'COMPLETE');
  assert.equal(ndeRow.updatedBy, 'Nate NDE');
  assert.equal(ndeRow.canSet, true);
  assert.equal(d.departments.find((x) => x.department === 'Mechanical').canSet, false);
  assert.equal(d.canManage, false);
  const moves = d.activity.filter((a) => a.action === 'job.department_status' && a.detail.department === 'NDE');
  assert.deepEqual(moves.map((m) => m.detail.to), ['COMPLETE', 'IN PROGRESS']);
});

test('adding a test puts the department back on the list', async () => {
  assert.equal((await nde.post(`/api/jobs/${jobId}/tests`, { category: 'NDE', test: 'LP' })).status, 403);
  assert.equal((await office.post(`/api/jobs/${jobId}/tests`, { category: 'NDE', test: 'LP', spec: 'QW-195' })).status, 201);
  assert.equal((await office.post(`/api/jobs/${jobId}/tests`, { category: 'Hardness', test: 'HV', details: 'min 11 readings' })).status, 201);
  let d = (await office.get(`/api/jobs/${jobId}`)).json;
  assert.equal(d.departments.find((x) => x.department === 'NDE').status, 'ADDITIONAL TEST');
  assert.equal(d.departments.find((x) => x.department === 'Metallurgical').status, 'TO-DO');
  assert.equal(d.departments.find((x) => x.department === 'Mechanical').status, 'IN PROGRESS');
  assert.equal(d.tests.length, 4);
  assert.equal((await office.get('/api/jobs/options')).json.catalog.find((c) => c.category === 'Heat treat').department, 'Mechanical');

  const hv = d.tests.find((t) => t.test === 'HV');
  assert.equal((await office.delete(`/api/jobs/${jobId}/tests/${hv.id}`)).status, 200);
  d = (await office.get(`/api/jobs/${jobId}`)).json;
  assert.equal(d.tests.length, 3);
});

test('notes can be added by anyone signed in and show who wrote them', async () => {
  assert.equal((await nde.post(`/api/jobs/${jobId}/notes`, { body: '   ' })).status, 400);
  assert.equal((await nde.post(`/api/jobs/${jobId}/notes`, { body: 'Coupon B has a visible crater crack.' })).status, 201);
  const d = (await mech.get(`/api/jobs/${jobId}`)).json;
  assert.equal(d.notes.length, 1);
  assert.equal(d.notes[0].by, 'Nate NDE');
});

test('welding jobs carry ordered steps that Welding marks off', async () => {
  const r = await office.post('/api/jobs', {
    jobType: 'welding', customer: 'Barr Field Services', materialDescription: '8" Sch 80 A106 spool', asme: true, asmeSerial: 'SER-9',
    operations: [{ description: 'Fit up', documentRef: 'DWG-12' }, { description: '' }, { description: 'Weld root and fill', documentRef: 'WPS-1204' }],
  });
  assert.equal(r.status, 201);
  let d = (await welder.get(`/api/jobs/${r.json.id}`)).json;
  assert.equal(d.job.jobType, 'welding');
  assert.equal(d.job.letter, ''); // only testing jobs get a letter
  assert.deepEqual(d.departments.map((x) => x.department), ['Welding']);
  assert.deepEqual(d.operations.map((o) => [o.seq, o.description]), [[1, 'Fit up'], [2, 'Weld root and fill']]);

  assert.equal((await nde.post(`/api/jobs/${r.json.id}/operations/${d.operations[0].id}`, { done: true })).status, 403);
  assert.equal((await welder.post(`/api/jobs/${r.json.id}/operations/${d.operations[0].id}`, { done: true })).status, 200);
  d = (await welder.get(`/api/jobs/${r.json.id}`)).json;
  assert.equal(d.operations[0].completedBy, 'welder');
  assert.equal(d.operations[1].completedAt, null);
});

test('the board lists open jobs, rush first then by due date, and can be searched', async () => {
  const late = (await office.post('/api/jobs', basicJob({ customer: 'Zeta Fab', dueOn: '2026-11-01', poNumber: 'ZF-77' }))).json;
  const { jobs } = (await nde.get('/api/jobs')).json;
  assert.equal(jobs[0].id, jobId); // the rush job
  const nonRush = jobs.filter((j) => !j.rush && j.dueOn);
  assert.equal(nonRush[0].id, late.id);
  assert.ok(jobs.every((j) => j.archivedAt === null));
  assert.equal(jobs.find((j) => j.id === jobId).departments.NDE, 'ADDITIONAL TEST');

  const found = (await nde.get('/api/jobs?q=zf-77')).json.jobs;
  assert.deepEqual(found.map((j) => j.id), [late.id]);
  assert.equal((await nde.get('/api/jobs?q=%25nomatch')).json.jobs.length, 0);
});

test('editing job details is for the office and is recorded', async () => {
  assert.equal((await nde.patch(`/api/jobs/${jobId}`, { poNumber: 'X' })).status, 403);
  assert.equal((await office.patch(`/api/jobs/${jobId}`, {})).status, 400);
  assert.equal((await office.patch(`/api/jobs/${jobId}`, { dueOn: 'soon' })).status, 400);
  assert.equal((await office.patch(`/api/jobs/${jobId}`, { poNumber: 'PO-9', reviewed: 'APPROVED - JN', rush: false, dueOn: '2026-12-10', letter: 'ZZ' })).status, 200);
  const d = (await office.get(`/api/jobs/${jobId}`)).json;
  assert.equal(d.job.poNumber, 'PO-9');
  assert.equal(d.job.reviewed, 'APPROVED - JN');
  assert.equal(d.job.rush, false);
  assert.equal(d.job.dueOn, '2026-12-10');
  assert.equal(d.job.letter, 'ZZ');
  assert.ok(d.activity.some((a) => a.action === 'job.updated' && a.userName === 'Crystal'));
  // saving again with the same values records nothing new
  assert.equal((await office.patch(`/api/jobs/${jobId}`, { poNumber: 'PO-9', rush: false })).status, 200);
  const again = (await office.get(`/api/jobs/${jobId}`)).json;
  assert.equal(again.activity.filter((x) => x.action === 'job.updated').length, 1);
  assert.deepEqual(Object.keys(d.activity.find((x) => x.action === 'job.updated').detail).sort(), ['due_on', 'letter', 'po_number', 'reviewed', 'rush']);
});

test('archive and restore', async () => {
  assert.equal((await nde.post(`/api/jobs/${jobId}/archive`)).status, 403);
  assert.equal((await office.post(`/api/jobs/${jobId}/archive`)).status, 200);
  assert.equal((await office.post(`/api/jobs/${jobId}/archive`)).status, 400);
  assert.ok(!(await nde.get('/api/jobs')).json.jobs.some((j) => j.id === jobId));
  assert.ok((await nde.get('/api/jobs?archived=1')).json.jobs.some((j) => j.id === jobId));
  // an archived job is frozen
  assert.equal((await nde.post(`/api/jobs/${jobId}/departments/NDE`, { status: 'COMPLETE' })).status, 400);
  assert.equal((await office.post(`/api/jobs/${jobId}/tests`, { category: 'NDE', test: 'MP' })).status, 404);

  assert.equal((await office.post(`/api/jobs/${jobId}/restore`)).status, 200);
  assert.equal((await office.post(`/api/jobs/${jobId}/restore`)).status, 400);
  assert.ok((await nde.get('/api/jobs')).json.jobs.some((j) => j.id === jobId));
});
