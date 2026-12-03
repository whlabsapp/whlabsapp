import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { unzip } from '../src/convert.js';
import { fillDocx, zip } from '../src/docx.js';
import { startApp } from './helpers.js';

let ctx; let office; let tech; let jobId; let lab; let reportNo;
before(async () => {
  ctx = await startApp();
  office = await ctx.signedIn({ username: 'jenni', roles: ['office'], displayName: 'Jenni' });
  tech = await ctx.signedIn({ username: 'jared', roles: ['tech'], department: 'Mechanical', displayName: 'Jared Janik' });
  const r = await office.post('/api/jobs', { customer: 'Konecranes NDT Company', customerRep: 'David Gonzales', customerEmail: 'david1.gonzales@konecranes.com', poNumber: 'Verbal',
    materialDescription: '1" A36 Welded plate w/Backing, 4G, Ramon Ramirez', form: { 'bends.side': '2', 'bends.spec': 'AWS D14.1' } });
  jobId = r.json.id; lab = r.json.labNumber; reportNo = r.json.reportNumber;
});
after(async () => { await ctx.stop(); });

const documentXml = (docx) => unzip(docx).get('word/document.xml')().toString('utf8');
const words = (xml) => [...xml.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join('|');

test('a zip written by the app reads back the same', () => {
  const made = zip([{ name: 'a.txt', data: Buffer.from('hello') }, { name: 'dir/b.xml', data: Buffer.from('<x/>'.repeat(500)) }]);
  const back = unzip(made);
  assert.deepEqual([...back.keys()], ['a.txt', 'dir/b.xml']);
  assert.equal(back.get('a.txt')().toString(), 'hello');
  assert.equal(back.get('dir/b.xml')().length, 2000);
});

test('a report starts from the job, the reference lists and the bends on the traveler', async () => {
  assert.equal((await ctx.browser().get(`/api/job-reports/${jobId}`)).status, 401);
  const list = (await tech.get(`/api/job-reports/${jobId}`)).json;
  assert.equal(list.canAdd, true);
  assert.deepEqual(list.templates.map((t) => t.id), ['bend-aws-d1.1', 'bend-aws-d14.1']);
  assert.equal((await tech.post(`/api/job-reports/${jobId}`, { template: 'nope' })).status, 400);

  const id = (await tech.post(`/api/job-reports/${jobId}`, { template: 'bend-aws-d14.1' })).json.id;
  const r = (await tech.get(`/api/reports/${id}`)).json;
  assert.equal(r.job.labNumber, lab);
  const v = r.data.values;
  assert.equal(v.company, 'Konecranes NDT Company');
  assert.equal(v.attention, 'David Gonzales');
  assert.equal(v.poNumber, 'Verbal');
  assert.equal(v.standard, 'AWS D14.1, 2005');
  assert.equal(v.equipment, 'Satec HVP Retrofit SN: 120HVP-1089'); // from the equipment list
  assert.equal(v.workInstruction, 'Mechanical 112 Rev. 0');        // from the work instructions
  assert.equal(v.testedBy, 'Jared Janik');
  assert.match(v.dateReceived, /^\d{2}-\d{2}-\d{4}$/);
  assert.deepEqual(r.data.rows, [{ type: 'Side Bend', result: '' }, { type: 'Side Bend', result: '' }]);

  // results are entered and saved; unknown fields are dropped, too many rows refused
  v.welder = 'Ramon Ramirez'; v.position = '4G'; v.dateReported = '10-06-2026'; v.couponDescription = '1" thick A36 plate, welded to same, with backing.';
  const rows = [{ type: 'Side Bend', result: 'Acceptable, 9.28' }, { type: 'Side Bend', result: 'Rejected, <open defect> & "tear"' }];
  assert.equal((await tech.put(`/api/reports/${id}`, { values: v, rows: Array(13).fill(rows[0]) })).status, 400);
  assert.equal((await tech.put(`/api/reports/${id}`, { values: { ...v, labNumber: 'HACK', nonsense: 'x' }, rows })).status, 200);
  const saved = (await tech.get(`/api/reports/${id}`)).json.data;
  assert.equal(saved.values.nonsense, undefined);
  assert.equal(saved.values.labNumber, undefined);
  assert.deepEqual((await tech.get(`/api/job-reports/${jobId}`)).json.reports.map((x) => [x.title, x.done, x.rows]), [['Guided bend test, AWS D14.1', 2, 2]]);

  // the draft is the lab's Word form with every value in place and nothing left unfilled
  const dl = await tech.download(`/api/reports/${id}/draft.docx`);
  assert.equal(dl.status, 200);
  assert.match(dl.headers.get('content-disposition'), /Bend%20Test%20AWS%20D14\.1%20DRAFT\.docx/);
  const xml = documentXml(dl.body);
  const seen = words(xml);
  for (const want of ['Konecranes NDT Company', lab, reportNo, 'Ramon Ramirez', '4G', 'AWS D14.1, 2005', 'Satec HVP Retrofit SN: 120HVP-1089', 'Jared Janik', 'Acceptable, 9.28', 'Tested by:', 'Eric Wynn, General Manager']) assert.ok(seen.includes(want), want);
  assert.ok(seen.includes('Rejected, &lt;open defect&gt; &amp; "tear"'));
  assert.doesNotMatch(xml, /\{\{|rIdSig/); // nothing unfilled, and no signature on a draft
  assert.equal(xml.match(/Side Bend/g).length, 2);
  assert.doesNotMatch(xml, /<w:drawing>(?:(?!<\/w:drawing>)[\s\S])*image2/); // no signature picture
  assert.ok(![...unzip(dl.body).keys()].some((n) => /image[23]/.test(n)));

  // a tech cannot remove a report; the office can; archived jobs are frozen
  assert.equal((await tech.delete(`/api/reports/${id}`)).status, 403);
  await office.post(`/api/jobs/${jobId}/archive`);
  assert.equal((await tech.put(`/api/reports/${id}`, { values: v, rows })).status, 409);
  assert.equal((await tech.post(`/api/job-reports/${jobId}`, { template: 'bend-aws-d1.1' })).status, 409);
  assert.equal((await tech.download(`/api/reports/${id}/draft.docx`)).status, 200);
  assert.equal((await office.delete(`/api/reports/${id}`)).status, 200);
  assert.equal((await tech.get(`/api/reports/${id}`)).status, 404);
});

test('the result row repeats once per result, or disappears when there are none', async () => {
  const job = (await office.post('/api/jobs', { customer: 'ECS', materialDescription: '8" pipe', form: { 'bends.face': '2', 'bends.root': '2' } })).json;
  const id = (await tech.post(`/api/job-reports/${job.id}`, { template: 'bend-aws-d1.1' })).json.id;
  const r = (await tech.get(`/api/reports/${id}`)).json;
  assert.deepEqual(r.data.rows.map((x) => x.type), ['Transverse Face Bend, Figure 6.8', 'Transverse Face Bend, Figure 6.8', 'Transverse Root Bend, Figure 6.8', 'Transverse Root Bend, Figure 6.8']);
  assert.equal(documentXml((await tech.download(`/api/reports/${id}/draft.docx`)).body).match(/Transverse (Face|Root) Bend/g).length, 4);
  await tech.put(`/api/reports/${id}`, { values: r.data.values, rows: [] });
  const empty = documentXml((await tech.download(`/api/reports/${id}/draft.docx`)).body);
  assert.doesNotMatch(empty, /\{\{|Transverse/);
  assert.match(empty, /RESULT/);

  const weld = (await office.post('/api/jobs', { jobType: 'welding', customer: 'ECS', materialDescription: 'weld', operations: [{ description: 'Weld' }] })).json;
  assert.equal((await tech.get(`/api/job-reports/${weld.id}`)).json.canAdd, false);
  assert.equal((await tech.post(`/api/job-reports/${weld.id}`, { template: 'bend-aws-d1.1' })).status, 400);
});

test('filling keeps a template valid when values hold XML characters', () => {
  const tpl = zip([{ name: 'word/document.xml', data: Buffer.from('<w:tbl><w:tr><w:t>{{r.type}}</w:t></w:tr></w:tbl><w:t>{{a}}</w:t><w:t>{{missing}}</w:t>') }]);
  assert.equal(documentXml(fillDocx(tpl, { a: 'A & <B>' }, [{ type: '1' }, { type: '2' }])), '<w:tbl><w:tr><w:t>1</w:t></w:tr><w:tr><w:t>2</w:t></w:tr></w:tbl><w:t>A &amp; &lt;B&gt;</w:t><w:t></w:t>');
});
