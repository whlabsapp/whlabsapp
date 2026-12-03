import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { after, before, test } from 'node:test';
import zlib from 'node:zlib';
import { unzip } from '../src/convert.js';
import { pngSize } from '../src/docx.js';
import { docxToPdf } from '../src/pdf.js';
import { startApp } from './helpers.js';

// A real PNG: a dark diagonal stroke on a transparent background, like a drawn signature.
function png(width = 300, height = 100) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) if (Math.abs(x - y * 3) < 4) raw.set([20, 36, 107, 255], y * (width * 4 + 1) + 1 + x * 4);
  const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]); const out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(zlib.crc32(body), body.length + 4); return out; };
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const drawn = (w, h) => `data:image/png;base64,${png(w, h).toString('base64')}`;

const converted = []; // what the stand-in PDF converter was handed
let ctx; let office; let tech; let eric; let jobId; let lab; let id;
before(async () => {
  ctx = await startApp({ pdfConvert: async (docx) => { converted.push(docx); return Buffer.from('%PDF-1.7 stand-in'); } });
  office = await ctx.signedIn({ username: 'jenni', roles: ['office'], displayName: 'Jenni Nguyen' });
  tech = await ctx.signedIn({ username: 'jared', roles: ['tech'], department: 'Mechanical', displayName: 'Jared Janik' });
  eric = await ctx.signedIn({ username: 'eric', roles: ['signatory'], displayName: 'Eric Wynn' });
  const r = await office.post('/api/jobs', { customer: 'Konecranes NDT Company', materialDescription: '1" A36 Welded plate, 4G, Ramon Ramirez', form: { 'bends.side': '2' } });
  jobId = r.json.id; lab = r.json.labNumber;
  id = (await tech.post(`/api/job-reports/${jobId}`, { template: 'bend-aws-d14.1' })).json.id;
});
after(async () => { await ctx.stop(); });

const report = async (who = tech) => (await who.get(`/api/reports/${id}`)).json;
const xmlOf = (docx) => unzip(docx).get('word/document.xml')().toString('utf8');

test('a report cannot be signed until its results are complete, and only by the right people', async () => {
  let r = await report();
  assert.deepEqual(r.signing.steps.map((s) => [s.role, s.nameLine]), [['tester', null], ['signatory', null]]);
  assert.equal(r.signing.next, 'tester');
  assert.equal(r.signing.canSign, true);
  assert.equal((await report(office)).signing.canSign, false);
  assert.match((await tech.post(`/api/reports/${id}/sign`, { image: drawn() })).json.error, /type and a result/);
  r.data.rows.forEach((row) => { row.result = 'Acceptable, 9.28'; });
  await tech.put(`/api/reports/${id}`, r.data);

  assert.equal((await office.post(`/api/reports/${id}/sign`, { image: drawn() })).status, 403);
  assert.match((await tech.post(`/api/reports/${id}/sign`, {})).json.error, /Draw your signature/);
  assert.equal((await tech.post(`/api/reports/${id}/sign`, { image: 'data:image/png;base64,AAAA' })).status, 400);
  assert.equal((await tech.post(`/api/reports/${id}/sign`, { image: drawn(10, 5) })).status, 400); // a dot is not a signature
  assert.match((await tech.post(`/api/reports/${id}/sign`, { useSaved: true })).json.error, /no saved signature/);
});

test('the tester signs first; results lock; it can be sent back and signed again', async () => {
  const signed = await tech.post(`/api/reports/${id}/sign`, { image: drawn(), title: 'AWS CWI', remember: true });
  assert.deepEqual(signed.json, { ok: true, complete: false });
  let r = await report();
  assert.equal(r.status, 'tested');
  assert.equal(r.canEdit, false);
  assert.equal(r.signing.steps[0].nameLine, 'Jared Janik, AWS CWI');
  assert.equal(r.signing.next, 'signatory');
  assert.equal(r.signing.canSign, false); // a tech cannot approve
  assert.equal(r.signing.hasSaved, true);
  assert.equal((await tech.put(`/api/reports/${id}`, r.data)).status, 409);
  assert.equal((await tech.post(`/api/reports/${id}/sign`, { useSaved: true })).status, 403);
  assert.equal((await tech.download('/api/me/signature.png')).body.length, png().length);
  assert.equal((await eric.download('/api/me/signature.png')).status, 404); // each person's signature is their own

  // the draft now carries the tester's signature picture and name, and still no approver's
  const docx = (await tech.download(`/api/reports/${id}/draft.docx`)).body;
  assert.ok(unzip(docx).has('word/media/signature-tester.png'));
  assert.ok(!unzip(docx).has('word/media/signature-signatory.png'));
  assert.match(xmlOf(docx), /Jared Janik, AWS CWI/);
  assert.equal(xmlOf(docx).match(/rIdSig\w+/g).join(), 'rIdSigTester');

  assert.equal((await office.post(`/api/reports/${id}/send-back`)).status, 403);
  assert.equal((await tech.post(`/api/reports/${id}/send-back`)).status, 200);
  r = await report();
  assert.equal(r.status, 'draft');
  assert.equal(r.signing.steps[0].nameLine, null);
  assert.equal((await tech.post(`/api/reports/${id}/sign`, { useSaved: true })).json.complete, false); // title is remembered too
  assert.equal((await report()).signing.steps[0].nameLine, 'Jared Janik, AWS CWI');
});

test('the signatory approves: the signed PDF is made and filed on the job, and the report locks', async () => {
  assert.equal((await report(eric)).signing.canSign, true);
  converted.length = 0;
  const signed = await eric.post(`/api/reports/${id}/sign`, { image: drawn(400, 90), title: 'General Manager' });
  assert.deepEqual(signed.json, { ok: true, complete: true });
  const r = await report(eric);
  assert.equal(r.status, 'signed');
  assert.match(r.data.values.dateReported, /^\d{2}-\d{2}-\d{4}$/); // dated by the approving signature
  assert.equal(r.signing.steps[1].nameLine, 'Eric Wynn, General Manager');
  assert.equal(r.signing.file.name, `${lab} Bend Test AWS D14.1.pdf`);
  assert.equal(r.signing.hasSaved, false); // Eric did not ask to keep his signature

  // what went to the PDF converter: both signatures, both name lines, the report date
  assert.equal(converted.length, 1);
  const files = unzip(converted[0]);
  assert.ok(files.has('word/media/signature-tester.png') && files.has('word/media/signature-signatory.png'));
  const xml = xmlOf(converted[0]);
  assert.match(xml, /Jared Janik, AWS CWI/);
  assert.match(xml, /Eric Wynn, General Manager/);
  assert.ok(xml.includes(r.data.values.dateReported));
  assert.match(files.get('word/_rels/document.xml.rels')().toString(), /rIdSigSignatory" Type="[^"]+image" Target="media\/signature-signatory\.png"/);
  assert.match(files.get('[Content_Types].xml')().toString(), /Extension="png"/);

  const jobFiles = (await office.get(`/api/jobs/${jobId}/files`)).json.files;
  assert.deepEqual(jobFiles.map((f) => [f.kind, f.name]), [['report', `${lab} Bend Test AWS D14.1.pdf`]]);
  assert.equal((await office.download(r.signing.file.url)).body.toString(), '%PDF-1.7 stand-in');

  assert.equal((await tech.put(`/api/reports/${id}`, r.data)).status, 409);
  assert.equal((await eric.post(`/api/reports/${id}/sign`, { image: drawn() })).status, 409);
  assert.equal((await office.delete(`/api/reports/${id}`)).status, 409);
});

test('a revision reopens a signed report as Rev 1 and is signed again; the first PDF stays', async () => {
  assert.equal((await tech.post(`/api/reports/${id}/revise`)).status, 403);
  assert.equal((await eric.post(`/api/reports/${id}/revise`)).status, 200);
  let r = await report();
  assert.deepEqual([r.status, r.revision, r.canEdit, r.signing.next, r.signing.file], ['draft', 1, true, 'tester', null]);
  r.data.rows[1].result = 'Rejected';
  assert.equal((await tech.put(`/api/reports/${id}`, r.data)).status, 200);
  await tech.post(`/api/reports/${id}/sign`, { useSaved: true });
  assert.equal((await eric.post(`/api/reports/${id}/sign`, { image: drawn(), title: 'General Manager' })).json.complete, true);
  r = await report();
  assert.equal(r.signing.file.name, `${lab} Bend Test AWS D14.1 Rev1.pdf`);
  assert.equal((await office.get(`/api/jobs/${jobId}/files`)).json.files.length, 2);
  assert.equal((await office.delete(`/api/reports/${id}`)).status, 409);
});

test('if the PDF cannot be made, nothing is signed', async () => {
  const job = (await office.post('/api/jobs', { customer: 'ECS', materialDescription: 'pipe', form: { 'bends.side': '1' } })).json;
  const rid = (await tech.post(`/api/job-reports/${job.id}`, { template: 'bend-aws-d1.1' })).json.id; // this form needs only the signatory
  const r = (await tech.get(`/api/reports/${rid}`)).json;
  assert.deepEqual(r.signing.steps.map((s) => s.role), ['signatory']);
  r.data.rows[0].result = 'Acceptable, 6.10.3.3';
  await tech.put(`/api/reports/${rid}`, r.data);
  const real = ctx.config.pdf.convert;
  ctx.config.pdf.convert = async () => { throw new Error('The report could not be turned into a PDF. Try again in a moment.'); };
  const failed = await eric.post(`/api/reports/${rid}/sign`, { image: drawn() });
  ctx.config.pdf.convert = real;
  assert.equal(failed.status, 502);
  assert.match(failed.json.error, /was not signed/);
  const still = (await tech.get(`/api/reports/${rid}`)).json;
  assert.deepEqual([still.status, still.signing.steps[0].nameLine], ['draft', null]);
  assert.equal((await eric.post(`/api/reports/${rid}/sign`, { image: drawn() })).json.complete, true);
});

let office_installed = true;
try { execFileSync('soffice', ['--version'], { stdio: 'ignore' }); } catch { office_installed = false; }
test('LibreOffice turns the signed Word report into a PDF', { skip: !office_installed }, async () => {
  assert.deepEqual(pngSize(png(300, 100)), { width: 300, height: 100 });
  const pdf = await docxToPdf({}, converted[0]);
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.ok(pdf.length > 20000);
});
