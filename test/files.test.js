import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startApp } from './helpers.js';

let ctx; let office; let tech; let jobId; let lab;
before(async () => {
  ctx = await startApp();
  office = await ctx.signedIn({ username: 'jenni', roles: ['office'], displayName: 'Jenni' });
  tech = await ctx.signedIn({ username: 'dustin', roles: ['tech'], department: 'Metallurgical', displayName: 'Dustin' });
  const r = await office.post('/api/jobs', { customer: 'Titanium Engineers', materialDescription: '2.188" Dia x 1.00" Lg, Sample C', tests: [{ category: 'Hardness', test: 'HR', spec: 'ASTM E18' }] });
  jobId = r.json.id; lab = r.json.labNumber;
});
after(async () => { await ctx.stop(); });

const PDF = Buffer.from('%PDF-1.4\n% a small stand-in for a purchase order\n');

test('one request can create a job per coupon, each with its own numbers and letter', async () => {
  assert.equal((await office.post('/api/jobs', { customer: 'Konecranes', materialDescription: '1" A36 plate', copies: 0, tests: [{ category: 'Bends', test: 'Side' }] })).status, 400);
  assert.equal((await office.post('/api/jobs', { customer: 'Konecranes', materialDescription: '1" A36 plate', copies: 21, tests: [{ category: 'Bends', test: 'Side' }] })).status, 400);
  const r = await office.post('/api/jobs', { customer: 'Konecranes', materialDescription: '1" A36 plate', copies: 8, tests: [{ category: 'Bends', test: 'Side', quantity: '2' }] });
  assert.equal(r.status, 201);
  assert.equal(r.json.jobs.length, 8);
  assert.equal(new Set(r.json.jobs.map((j) => j.labNumber)).size, 8);
  assert.equal(new Set(r.json.jobs.map((j) => j.reportNumber)).size, 8);
  const { rows } = await ctx.pool.query('SELECT letter FROM jobs WHERE id = ANY($1::bigint[]) ORDER BY id', [r.json.jobs.map((j) => j.id)]);
  assert.equal(rows.map((x) => x.letter).join(''), 'BCDEFGHJ');
  const last = (await office.get(`/api/jobs/${r.json.jobs[7].id}`)).json;
  assert.equal(last.tests[0].quantity, '2');
  assert.deepEqual(last.departments.map((d) => d.department), ['Mechanical']);
});

test('files: anyone signed in can add and open them; only the office removes them', async () => {
  assert.equal((await ctx.browser().upload(`/api/jobs/${jobId}/files?kind=request&name=PO.pdf`, PDF)).status, 401);
  assert.equal((await tech.upload(`/api/jobs/${jobId}/files?kind=nonsense&name=PO.pdf`, PDF)).status, 400);
  assert.equal((await tech.upload(`/api/jobs/${jobId}/files?kind=request&name=virus.exe`, PDF)).status, 400);
  assert.equal((await tech.upload(`/api/jobs/${jobId}/files?kind=request&name=page.html`, PDF)).status, 400);
  assert.equal((await tech.upload(`/api/jobs/${jobId}/files?kind=request&name=PO.pdf`, Buffer.alloc(0))).status, 400);
  assert.equal((await tech.upload('/api/jobs/999999/files?kind=request&name=PO.pdf', PDF)).status, 404);

  const po = await office.upload(`/api/jobs/${jobId}/files?kind=request&name=${encodeURIComponent('PO 5260489.pdf')}`, PDF);
  assert.equal(po.status, 201);
  const scan = await tech.upload(`/api/jobs/${jobId}/files?kind=lab_scan&name=${encodeURIComponent('../../Lab Scan.JPG')}`, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]));
  assert.equal(scan.status, 201);

  const list = (await tech.get(`/api/jobs/${jobId}/files`)).json;
  assert.equal(list.enabled, true);
  assert.equal(list.canRemove, false);
  assert.deepEqual(list.files.map((f) => [f.kind, f.name, f.by, f.size]), [['request', 'PO 5260489.pdf', 'Jenni', PDF.length], ['lab_scan', '.. .. Lab Scan.JPG', 'Dustin', 7]]);

  const got = await tech.download(`/api/jobs/${jobId}/files/${po.json.id}`);
  assert.equal(got.status, 200);
  assert.equal(got.headers.get('content-type'), 'application/pdf');
  assert.match(got.headers.get('content-disposition'), /^inline; filename\*=UTF-8''PO%205260489\.pdf$/);
  assert.match(got.headers.get('content-security-policy'), /sandbox/);
  assert.deepEqual(got.body, PDF);
  // the type served comes from our list, whatever the upload claimed
  assert.equal((await tech.download(`/api/jobs/${jobId}/files/${scan.json.id}`)).headers.get('content-type'), 'image/jpeg');
  // a file cannot be fetched through another job, or without signing in
  assert.equal((await tech.download(`/api/jobs/999999/files/${po.json.id}`)).status, 404);
  assert.equal((await ctx.browser().download(`/api/jobs/${jobId}/files/${po.json.id}`)).status, 401);

  assert.equal((await tech.delete(`/api/jobs/${jobId}/files/${scan.json.id}`)).status, 403);
  assert.equal((await office.delete(`/api/jobs/${jobId}/files/${scan.json.id}`)).status, 200);
  assert.equal((await tech.download(`/api/jobs/${jobId}/files/${scan.json.id}`)).status, 404);
  assert.equal((await tech.get(`/api/jobs/${jobId}/files`)).json.files.length, 1);
  const history = (await office.get(`/api/jobs/${jobId}`)).json.activity.map((a) => a.action);
  assert.ok(history.includes('job.file_added') && history.includes('job.file_removed'));
});

test('the traveler QR code opens its job, after sign-in when needed', async () => {
  const qr = await tech.download(`/api/jobs/${jobId}/qr.svg`);
  assert.equal(qr.status, 200);
  assert.equal(qr.headers.get('content-type'), 'image/svg+xml; charset=utf-8');
  assert.match(qr.body.toString(), /^<svg /);
  assert.equal((await ctx.browser().download(`/api/jobs/${jobId}/qr.svg`)).status, 401);

  const signedIn = await tech.get(`/j/${lab}`, { raw: true });
  assert.equal(signedIn.status, 302);
  assert.equal(signedIn.location, `/#job/${jobId}`);
  assert.equal((await tech.get('/j/00-0000-00', { raw: true })).location, '/#jobs');
  assert.equal((await tech.get('/j/%3Cscript%3E', { raw: true })).location, '/');

  // signed out: sent to sign in, then on to the job that was scanned
  const b = ctx.browser();
  assert.equal((await b.get(`/j/${lab}`, { raw: true })).location, '/login');
  assert.equal((await b.post('/auth/password', { username: 'dustin', password: 'test-password-1' })).status, 200);
  const home = await b.get('/', { raw: true });
  assert.equal(home.location, `/j/${lab}`);
  assert.equal((await b.get(home.location, { raw: true })).location, `/#job/${jobId}`);
  assert.equal((await b.get('/', { raw: true })).status, 200); // and only once
});
