// The report forms the app can draft, and how a new report starts out.
// Each form is the lab's own Word file with markers in place of the values
// (templates/reports, built by scripts/build_report_template.py).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fillDocx } from './docx.js';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'templates', 'reports');

// The header block is the same on the lab's test reports.
const HEADER = [
  ['company', 'Company'], ['attention', 'Attention'], ['contact', 'Contact'], ['identification', 'Identification'],
  ['procedure', 'Procedure'], ['process', 'Process'], ['welder', 'Welder'], ['stamp', 'Stamp / ID'],
  ['dateReceived', 'Date received'], ['dateReported', 'Date reported'], ['poNumber', 'PO #'], ['filler', 'Filler'], ['position', 'Position'],
  ['couponDescription', 'Coupon description', 'wide'], ['couponCondition', 'Coupon condition', 'wide'],
];
const TEST = [['equipment', 'Equipment used', 'wide'], ['standard', 'Standard'], ['workInstruction', 'WHL work instruction'], ['dateTested', 'Date tested']];

// types and results are the choices on the lab's form; other wording can still be typed.
export const REPORT_TEMPLATES = {
  'bend-aws-d1.1': {
    title: 'Guided bend test, AWS D1.1', short: 'Bend Test AWS D1.1', standard: 'AWS D1.1 2025', fields: [...HEADER, ...TEST],
    signers: ['signatory'], signatoryLine: 'Eric Wynn, General Manager',
    types: ['Side Bend, Figure 6.9', 'Transverse Face Bend, Figure 6.8', 'Transverse Root Bend, Figure 6.8'],
    results: ['Acceptable, 6.10.3.3', 'Rejected, Incomplete Fusion', 'Rejected, Discontinuity >1/8"'],
  },
  'bend-aws-d14.1': {
    title: 'Guided bend test, AWS D14.1', short: 'Bend Test AWS D14.1', standard: 'AWS D14.1, 2005', fields: [...HEADER, ...TEST, ['testedBy', 'Tested by']],
    signers: ['tester', 'signatory'], signatoryLine: 'Eric Wynn, General Manager',
    types: ['Side Bend'], results: ['Acceptable, 9.28'],
  },
};
const LOCKED = ['labNumber', 'reportNumber', 'labLetter']; // always the job's own, never typed
const MAX_ROWS = 12;

const text = (v, n = 300) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const mdy = (ymd) => (/^\d{4}-\d{2}-\d{2}$/.test(String(ymd)) ? `${ymd.slice(5, 7)}-${ymd.slice(8, 10)}-${ymd.slice(0, 4)}` : '');
const today = () => mdy(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date()));

export function templateList() {
  return Object.entries(REPORT_TEMPLATES).map(([id, t]) => ({ id, title: t.title }));
}
export function describeTemplate(id) {
  const t = REPORT_TEMPLATES[id];
  return t && { id, title: t.title, fields: t.fields.map(([key, label, wide]) => ({ key, label, wide: Boolean(wide) })), types: t.types, results: t.results, maxRows: MAX_ROWS };
}

// Keeps only the fields the form has, as trimmed text.
export function cleanReport(id, input) {
  const t = REPORT_TEMPLATES[id];
  if (!t || !input || typeof input !== 'object') return null;
  const values = Object.fromEntries(t.fields.map(([key]) => [key, text(input.values?.[key], key === 'couponDescription' ? 600 : 300)]));
  if (!Array.isArray(input.rows ?? [])) return null;
  const rows = (input.rows || []).map((r) => ({ type: text(r?.type, 120), result: text(r?.result, 160) })).filter((r) => r.type || r.result);
  return rows.length > MAX_ROWS ? null : { values, rows };
}

// What a new report starts with: the job's details, the lab's usual equipment and
// work instruction from the reference lists, and one row per bend on the traveler.
export function startReport(id, { job, form, reference, user }) {
  const t = REPORT_TEMPLATES[id];
  const ref = (kind, test) => reference.find((r) => r.kind === kind && test(r.data))?.data;
  const machine = ref('equipment', (d) => /bend/i.test(d.name || ''));
  const instruction = ref('instruction', (d) => /bend/i.test(d.title || ''));
  const blank = 'Not Provided';
  const values = {
    company: job.customer_name, attention: job.customer_rep || '', contact: job.customer_email || '', identification: job.tag_number || '',
    procedure: blank, process: blank, welder: blank, stamp: blank, filler: blank, position: blank,
    dateReceived: mdy(job.received_on), dateReported: '', poNumber: job.po_number || '',
    couponDescription: job.material_description || '', couponCondition: 'As Received',
    equipment: machine ? [machine.model || machine.name, machine.serial && `SN: ${machine.serial}`].filter(Boolean).join(' ') : '',
    standard: t.standard, workInstruction: instruction ? `${instruction.code} Rev. ${instruction.revision}` : '',
    dateTested: today(), testedBy: user.displayName || '',
  };
  const rows = [];
  for (const [box, word] of [['bends.side', 'Side'], ['bends.face', 'Face'], ['bends.root', 'Root']]) {
    const count = Math.min(Number.parseInt(form?.[box], 10) || 0, MAX_ROWS);
    const type = t.types.find((x) => x.includes(word)) || `${word} Bend`;
    for (let i = 0; i < count && rows.length < MAX_ROWS; i += 1) rows.push({ type, result: '' });
  }
  return cleanReport(id, { values, rows });
}

const cache = new Map();
// signatures: rows of report_signatures for the report's current revision.
// The name under each signature is the signer's own; until the signatory signs,
// the line shows the name the lab's form prints.
export function buildReport(id, job, data, { signatures = [], revision = 0, final = false } = {}) {
  const t = REPORT_TEMPLATES[id];
  if (!cache.has(id)) cache.set(id, fs.readFileSync(path.join(DIR, `${id}.docx`)));
  const by = Object.fromEntries(signatures.map((s) => [s.role, s]));
  const values = {
    ...data.values, labNumber: job.lab_number, reportNumber: job.report_number, labLetter: job.letter || '',
    signatoryLine: by.signatory?.name_line || t.signatoryLine, ...(by.tester ? { testedBy: by.tester.name_line } : {}),
  };
  const base = `${job.lab_number} ${t.short}${revision ? ` Rev${revision}` : ''}`;
  return { name: final ? base : `${base} DRAFT.docx`, buffer: fillDocx(cache.get(id), values, data.rows, Object.fromEntries(signatures.map((s) => [s.role, s.image]))) };
}
export { LOCKED };
