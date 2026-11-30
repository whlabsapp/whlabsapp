// The reference lists reports draw on, and what each line holds.
import { JOB_DEPARTMENTS } from './catalog.js';

const notes = { key: 'notes', label: 'Notes', type: 'text', max: 400, wide: true };
export const REFERENCE_KINDS = [
  { id: 'equipment', label: 'Equipment', one: 'piece of equipment', title: ['name', 'model'], fields: [
    { key: 'name', label: 'What it is', type: 'text', required: true },
    { key: 'model', label: 'Make / model', type: 'text' },
    { key: 'serial', label: 'Serial number', type: 'text' },
    { key: 'department', label: 'Department', type: 'select', options: JOB_DEPARTMENTS },
    { key: 'calibrationDue', label: 'Calibration due', type: 'date', watch: true },
    notes] },
  { id: 'consumable', label: 'NDE consumables', one: 'consumable', title: ['type', 'name'], fields: [
    { key: 'type', label: 'Type', type: 'select', options: ['Penetrant', 'Developer', 'Cleaner / remover', 'Magnetic particles', 'Couplant', 'Film', 'Other'], required: true },
    { key: 'name', label: 'Product', type: 'text', required: true },
    { key: 'batch', label: 'Batch / lot', type: 'text' },
    { key: 'expiresOn', label: 'Expires', type: 'date', watch: true },
    notes] },
  { id: 'instruction', label: 'Work instructions', one: 'work instruction', title: ['code', 'title'], fields: [
    { key: 'code', label: 'Number', type: 'text', required: true },
    { key: 'revision', label: 'Revision', type: 'text', required: true },
    { key: 'title', label: 'Title', type: 'text' },
    { key: 'department', label: 'Department', type: 'select', options: JOB_DEPARTMENTS },
    notes] },
  { id: 'certification', label: 'Certifications', one: 'certification', title: ['person', 'method'], fields: [
    { key: 'person', label: 'Person', type: 'text', required: true },
    { key: 'method', label: 'Method', type: 'select', options: ['LP', 'MP', 'UT', 'RT', 'VT', 'CWI', 'Other'], required: true },
    { key: 'level', label: 'Level', type: 'select', options: ['I', 'II', 'III', 'N/A'] },
    { key: 'expiresOn', label: 'Expires', type: 'date', watch: true },
    notes] },
];

// Returns { data } or { error } for one line of the given kind.
export function cleanReference(kind, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'Nothing to save.' };
  const data = {};
  for (const f of kind.fields) {
    const raw = String(input[f.key] ?? '').trim();
    if (!raw) {
      if (f.required) return { error: `Fill in "${f.label}".` };
      continue;
    }
    if (f.type === 'date') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || Number.isNaN(Date.parse(raw))) return { error: `"${f.label}" is not a valid date.` };
      data[f.key] = raw;
    } else if (f.type === 'select') {
      if (!f.options.includes(raw)) return { error: `Pick "${f.label}" from the list.` };
      data[f.key] = raw;
    } else {
      data[f.key] = raw.slice(0, f.max || 120);
    }
  }
  return { data };
}
