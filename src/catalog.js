// The "Tests required" part of the lab's Process Traveler, field for field.
// One list drives everything: the entry form, which departments a job goes to,
// and which cell each answer lands in on the printed traveler (the same cells
// the lab's spreadsheet script fills).

export const JOB_DEPARTMENTS = ['NDE', 'Metallurgical', 'Mechanical', 'Chemical', 'Welding'];
export const DEPARTMENT_STATUSES = ['TO-DO', 'IN PROGRESS', 'COMPLETE', 'ADDITIONAL TEST', 'N/A'];
// Statuses that mean the department still has work to do.
export const OPEN_STATUSES = ['TO-DO', 'IN PROGRESS', 'ADDITIONAL TEST'];

const COLS = ' ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const fields = [];
// type: 'check' is a tick box; 'text' is written in; 'element' is an extra
// chemistry element: its name goes in the header cell and its box is ticked.
const add = (section, row, key, type, label, cell, dept, extra = {}) => fields.push({ key, type, label, cell, dept, section, row, ...extra });

for (const [id, label, r] of [['before', 'Before PWHT', 16], ['after', 'After PWHT', 17]]) {
  for (const [t, col] of [['LP', 'E'], ['MP', 'G'], ['UT', 'I'], ['RT', 'K'], ['VT', 'M']]) add('NDE', label, `nde.${id}.${t}`, 'check', t, `${col}${r}`, 'NDE');
  add('NDE', label, `nde.${id}.spec`, 'text', 'Spec', `O${r}`, 'NDE');
}
for (const [id, label, col, dept] of [['rate', 'Heat rate', 'D', 'Mechanical'], ['temp', 'Hold temp', 'F', 'Mechanical'], ['time', 'Hold time', 'I', 'Mechanical'],
  ['cool', 'Cool rate', 'L', 'Mechanical'], ['quench', 'Quench type', 'N', 'Mechanical'], ['spec', 'Spec', 'R', null]]) add('Heat treat', '', `heat.${id}`, 'text', label, `${col}20`, dept);
for (const [id, label, r] of [['base', 'Base', 23], ['weld', 'Weld', 24]]) {
  ['C', 'Mn', 'P', 'S', 'Si', 'Mo', 'Ni', 'Cr'].forEach((e, i) => add('Chem', label, `chem.${id}.${e}`, 'check', e, `${COLS[4 + i]}${r}`, 'Chemical'));
  for (let i = 0; i < 10; i += 1) add('Chem', label, `chem.${id}.o${i + 1}`, 'element', `Other ${i + 1}`, `${COLS[12 + i]}${r}`, 'Chemical', { head: `${COLS[12 + i]}22` });
}
for (const [n, r] of [[1, 27], [2, 28]]) {
  const row = n === 1 ? 'Tensile' : 'Tensile (second)';
  for (const [t, col] of [['RST', 'E'], ['505', 'F'], ['350', 'H'], ['250', 'J']]) add('Tensile', row, `tensile.${n}.${t}`, 'check', t === 'RST' ? t : `.${t}`, `${col}${r}`, 'Mechanical');
  add('Tensile', row, `tensile.${n}.other`, 'text', 'Other', `L${r}`, 'Mechanical');
  add('Tensile', row, `tensile.${n}.long`, 'check', 'Long', `O${r}`, 'Mechanical');
  add('Tensile', row, `tensile.${n}.trans`, 'check', 'Trans', `Q${r}`, 'Mechanical');
  add('Tensile', row, `tensile.${n}.spec`, 'text', 'Spec', `S${r}`, 'Mechanical');
}
for (const [id, label, col, type] of [['sets', 'No. of sets', 'D', 'text'], ['inSet', 'No. in set', 'F', 'text'], ['location', 'Location', 'H', 'text'], ['temp', 'Temp', 'K', 'text'],
  ['size', 'Size', 'M', 'text'], ['long', 'Long', 'O', 'check'], ['trans', 'Trans', 'Q', 'check'], ['spec', 'Spec', 'S', 'text']]) add('CVN impacts', '', `cvn.${id}`, type, label, `${col}31`, 'Mechanical');
for (const [id, label, col] of [['root', 'Root', 'B'], ['face', 'Face', 'D'], ['side', 'Side', 'F'], ['spec', 'Spec', 'H']]) add('Bends', '', `bends.${id}`, 'text', label, `${col}35`, 'Mechanical');
for (const [t, col] of [['HR', 'O'], ['HV', 'P'], ['HK', 'Q'], ['HB', 'R']]) add('Hardness', '', `hardness.${t}`, 'check', t, `${col}35`, 'Metallurgical');
add('Hardness', '', 'hardness.spec', 'text', 'Spec', 'S35', 'Metallurgical');
for (const [id, label, col, type] of [['macro', 'Macro', 'F', 'check'], ['micro', 'Micro', 'I', 'check'], ['photo', 'Photo mag', 'L', 'check'],
  ['grain', 'Grain size', 'N', 'text'], ['etch', 'Etch test: type & spec', 'P', 'text']]) add('Metallography', '', `metal.${id}`, type, label, `${col}38`, 'Metallurgical');
for (const [id, label, col] of [['calibration', 'Calibration', 'D'], ['corrosion', 'Corrosion', 'H'], ['ferrite', 'Ferrite', 'L'],
  ['permeability', 'Magnetic permeability', 'O'], ['gradient', 'Field gradient', 'R']]) add('Other testing', '', `other.${id}`, 'text', label, `${col}41`, 'Metallurgical');

export const TRAVELER_FIELDS = fields;
const BY_KEY = new Map(fields.map((f) => [f.key, f]));

// Keeps only real answers: ticked boxes and non-empty text. Returns null if the
// input is not a traveler form at all.
export function cleanForm(input) {
  if (input === undefined || input === null) return {};
  if (typeof input !== 'object' || Array.isArray(input)) return null;
  const out = {};
  for (const [key, value] of Object.entries(input)) {
    const f = BY_KEY.get(key);
    if (!f) return null;
    if (f.type === 'check') { if (value === true) out[key] = true; } else {
      const text = String(value ?? '').trim().slice(0, f.type === 'element' ? 12 : 200);
      if (text) out[key] = text;
    }
  }
  return out;
}

// The departments a form sends a job to, in the lab's usual order.
export function formDepartments(form) {
  const set = new Set(Object.keys(form).map((k) => BY_KEY.get(k)?.dept).filter(Boolean));
  return JOB_DEPARTMENTS.filter((d) => set.has(d));
}

// "NDE Before PWHT: VT" style names, for the history.
export function describeField(key) {
  const f = BY_KEY.get(key);
  return f ? [f.section, f.row, f.label].filter(Boolean).join(' · ') : key;
}
