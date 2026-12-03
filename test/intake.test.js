import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, test } from 'node:test';
import zlib from 'node:zlib';
import { convert } from '../src/convert.js';
import { matchCustomer, tidyProposal } from '../src/extract.js';
import { startApp } from './helpers.js';

// A stand-in for the Claude API: records what it was sent and answers with a canned proposal.
const sent = [];
let answer;
const claudeCall = async (config, body) => {
  sent.push(body);
  if (answer instanceof Error) throw answer;
  return { model: 'claude-sonnet-5-5', usage: { input_tokens: 6000, output_tokens: 800 }, content: answer };
};
const PROPOSAL = {
  summary: 'Two welder qualification coupons for bend testing.',
  questions: ['Which code edition applies?'],
  jobs: [
    { jobType: 'process', customer: 'titanium engineers', customerRep: 'Tia', poNumber: '5260489', dueOn: '2026-12-04', materialDescription: '3/8" A36 plate, 3G, Welder: J. Jones', rush: true,
      form: { 'bends.side': 2, 'bends.spec': 'ASME IX', 'nde.before.VT': 'yes', 'made.up': true, 'hardness.HR': false }, coupons: 2, check: ['Welder stamp is hard to read'] },
    { jobType: 'welding', customer: 'Titanium Engineers', materialDescription: 'Weld test plate', dueOn: 'next week', operations: [{ description: 'Weld per WPS-1', documentRef: 'WPS-1' }, { description: '' }], form: { 'bends.side': '2' } },
  ],
};
const PDF = Buffer.from('%PDF-1.4\n% a scan with nothing to extract\n');

let ctx; let office; let tech;
before(async () => {
  ctx = await startApp({ claudeCall });
  office = await ctx.signedIn({ username: 'jenni', roles: ['office'], displayName: 'Jenni' });
  tech = await ctx.signedIn({ username: 'dustin', roles: ['tech'], department: 'Mechanical', displayName: 'Dustin' });
  await office.post('/api/jobs', { customer: 'Titanium Engineers', materialDescription: 'earlier job', form: { 'hardness.HR': true } });
});
after(async () => { await ctx.stop(); });

// The smallest possible .docx: a zip holding word/document.xml.
function docx(xml) {
  const name = Buffer.from('word/document.xml'); const data = zlib.deflateRawSync(Buffer.from(xml));
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18); local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(data.length, 20); central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + name.length, 12); end.writeUInt32LE(30 + name.length + data.length, 16);
  return Buffer.concat([local, name, data, central, name, end]);
}

test('the converter pulls text out of Word files and emails, and passes scans and photos on', async () => {
  const word = await convert('request.docx', docx('<w:document><w:body><w:p><w:r><w:t>Please test 2 side bends</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>PO</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>A&amp;B 77</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>'));
  assert.deepEqual(word, { mode: 'text', text: 'Please test 2 side bends\nPO | A&B 77' });
  const mail = await convert('order.eml', Buffer.from('From: Tia <tia@example.com>\r\nSubject: Rush job\r\nContent-Type: multipart/alternative; boundary="b1"\r\n\r\n--b1\r\nContent-Type: text/plain\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nNeed 2 side bends =\r\nby Friday\r\n--b1\r\nContent-Type: text/html\r\n\r\n<p>ignored</p>\r\n--b1--\r\n'));
  assert.match(mail.text, /From: Tia <tia@example.com>/);
  assert.match(mail.text, /Subject: Rush job/);
  assert.match(mail.text, /Need 2 side bends by Friday/);
  assert.doesNotMatch(mail.text, /ignored/);
  assert.deepEqual(await convert('photo.JPG', Buffer.from('x')), { mode: 'image', mediaType: 'image/jpeg' });
  assert.equal((await convert('old.doc', Buffer.from('x'))).mode, 'skip');
  assert.equal((await convert('broken.docx', Buffer.from('not a zip'))).mode, 'skip');
  assert.equal((await convert('broken.pdf', Buffer.from('not a pdf'))).mode, 'skip');
});

test('what the AI proposes is cut down to the fields and traveler boxes that exist', () => {
  const p = tidyProposal(PROPOSAL);
  assert.deepEqual(p.jobs[0].form, { 'nde.before.VT': true, 'bends.side': '2', 'bends.spec': 'ASME IX' });
  assert.equal(p.jobs[0].coupons, 2);
  assert.equal(p.jobs[0].dueOn, '2026-12-04');
  assert.equal(p.jobs[1].dueOn, '');
  assert.deepEqual(p.jobs[1].form, {});
  assert.deepEqual(p.jobs[1].operations, [{ description: 'Weld per WPS-1', documentRef: 'WPS-1' }]);
  assert.deepEqual(tidyProposal(null), { summary: '', jobs: [], questions: [] });
  assert.equal(tidyProposal({ jobs: Array(50).fill({ customer: 'x', materialDescription: 'y' }) }).jobs.length, 30);
});

test('intake: the office uploads a request, it is read, and jobs created from it carry its documents', async () => {
  assert.equal((await tech.get('/api/intakes')).status, 403);
  assert.equal((await ctx.browser().get('/api/intakes')).status, 401);
  assert.equal((await office.get('/api/intakes')).json.ready, true);

  const id = (await office.post('/api/intakes', { note: 'Customer says it is a rush.' })).json.id;
  assert.equal((await office.upload(`/api/intakes/${id}/files?name=virus.exe`, PDF)).status, 400);
  assert.equal((await office.upload(`/api/intakes/${id}/files?name=PO.pdf`, Buffer.alloc(0))).status, 400);
  assert.equal((await office.upload(`/api/intakes/${id}/files?name=PO.pdf`, PDF)).status, 201);
  assert.equal((await office.upload(`/api/intakes/${id}/files?name=notes.txt`, Buffer.from('Two coupons, side bends to ASME IX'))).status, 201);
  assert.equal((await office.upload(`/api/intakes/${id}/files?name=old.doc`, Buffer.from('x'))).status, 201);

  // a failure is kept, shown, and can be retried
  answer = new Error('The Claude API answered 529');
  let r = (await office.post(`/api/intakes/${id}/read`)).json;
  assert.equal(r.status, 'failed');
  assert.match(r.error, /529/);
  answer = [{ type: 'text', text: 'I could not use the tool.' }];
  assert.match((await office.post(`/api/intakes/${id}/read`)).json.error, /without recording any labs/);

  sent.length = 0;
  answer = [{ type: 'text', text: 'Recording.' }, { type: 'tool_use', name: 'record_request', input: PROPOSAL }];
  r = (await office.post(`/api/intakes/${id}/read`)).json;
  assert.equal(r.status, 'read');
  assert.equal(r.result.jobs.length, 2);
  assert.deepEqual(r.usage, { model: 'claude-sonnet-5-5', inputTokens: 6000, outputTokens: 800, dollars: 0.02 });
  assert.deepEqual(r.files.map((f) => f.readAs), ['skip', 'text', 'skip']); // the stand-in PDF is not a real one
  assert.equal((await office.post(`/api/intakes/${id}/read`)).status, 409);

  // what went to the API: the text file as text, the staff note, a tool it may choose, and no forced choice
  const body = sent[0];
  assert.equal(body.model, 'claude-sonnet-5-5');
  assert.deepEqual(body.tool_choice, { type: 'auto' });
  assert.equal(body.tools[0].name, 'record_request');
  const texts = body.messages[0].content.map((c) => c.text).join('\n');
  assert.match(texts, /Document: notes\.txt\n\nTwo coupons, side bends to ASME IX/);
  assert.match(texts, /Customer says it is a rush\./);
  assert.match(body.system, /bends\.side/);
  assert.doesNotMatch(texts, /existing customers/);
  assert.equal(r.result.jobs[0].customer, 'Titanium Engineers'); // read as 'titanium engineers', matched to the existing customer

  // the office reviews, then creates: two coupons from the first proposal
  const made = await office.post('/api/jobs', { ...r.result.jobs[0], customer: 'Titanium Engineers', copies: 2, intakeId: id, intakeProposal: 0 });
  assert.equal(made.status, 201);
  assert.equal(made.json.jobs.length, 2);
  for (const j of made.json.jobs) {
    const job = (await office.get(`/api/jobs/${j.id}`)).json;
    assert.equal(job.form['bends.side'], '2');
    const files = (await office.get(`/api/jobs/${j.id}/files`)).json.files;
    assert.deepEqual(files.map((f) => f.name).sort(), ['PO.pdf', 'notes.txt', 'old.doc']);
    assert.ok(files.every((f) => f.kind === 'request'));
    const dl = await office.download(`/api/jobs/${j.id}/files/${files.find((f) => f.name === 'notes.txt').id}`);
    assert.equal(dl.body.toString(), 'Two coupons, side bends to ASME IX');
  }
  const after = (await office.get(`/api/intakes/${id}`)).json;
  assert.equal(after.status, 'used');
  assert.deepEqual(after.created['0'], made.json.jobs.map((j) => String(j.id)));
  assert.equal((await office.get('/api/intakes')).json.intakes[0].created, 2);

  // a job made without a request is untouched by all this
  const plain = await office.post('/api/jobs', { customer: 'Konecranes', materialDescription: 'plate', form: { 'hardness.HR': true }, intakeId: '999999', intakeProposal: 0 });
  assert.equal((await office.get(`/api/jobs/${plain.json.id}/files`)).json.files.length, 0);

  assert.equal((await office.post(`/api/intakes/${id}/dismiss`)).status, 200);
  assert.equal((await office.get('/api/intakes')).json.intakes.length, 0);
});

test('a request with nothing in it is not sent anywhere', async () => {
  const id = (await office.post('/api/intakes', {})).json.id;
  sent.length = 0;
  assert.equal((await office.post(`/api/intakes/${id}/read`)).status, 400);
  assert.equal(sent.length, 0);
});

test('real text PDFs are read here; scans are sent as they are', { skip: !fs.existsSync('/tmp/intake/grayloc-po.pdf') }, async () => {
  const text = await convert('grayloc-po.pdf', fs.readFileSync('/tmp/intake/grayloc-po.pdf'));
  assert.equal(text.mode, 'text');
  assert.match(text.text, /PH00098809/);
  assert.deepEqual(await convert('titanium-po.pdf', fs.readFileSync('/tmp/intake/titanium-po.pdf')), { mode: 'pdf', pages: 1 });
});

test('customer names read from a request are matched to existing customers when unambiguous', () => {
  const list = ['Konecranes NDT Company', 'Glex, Inc.', 'Houston Plating', 'Houston Process and Design', 'ASRC Federal Systems Solutions'];
  assert.equal(matchCustomer('KONECRANES', list), 'Konecranes NDT Company');
  assert.equal(matchCustomer('Glex Inc', list), 'Glex, Inc.');
  assert.equal(matchCustomer('ASRC Federal', list), 'ASRC Federal Systems Solutions');
  assert.equal(matchCustomer('Houston', list), 'Houston'); // two candidates: left as read
  assert.equal(matchCustomer('Barr Field Services', list), 'Barr Field Services');
});
