// Jobs board, department queues, the on-screen traveler, new job form, archive.
import { add, api, clear, el, upload, when } from './common.js';
import { drawReports } from './reports.js';

let options = null; // departments, statuses, catalog, customers, canManage, myDepartment, numbering
const msg = (text, kind = 'bad') => el('p', { class: `msg ${kind}`, role: 'alert' }, text);
const card = (title, ...body) => el('section', { class: 'card' }, el('h2', {}, title), el('div', { class: 'body' }, body));

export async function loadOptions(force) {
  if (!options || force) options = await api('GET', '/api/jobs/options');
  return options;
}

const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const shortDate = (iso) => (iso ? `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}/${iso.slice(2, 4)}` : '');
function dueTag(job) {
  if (!job.dueOn) return el('span', { class: 'tag' }, 'No due date');
  const t = todayIso();
  const sts = Object.values(job.departments || {});
  const finished = sts.length > 0 && sts.every((st) => st === 'COMPLETE' || st === 'N/A');
  if (job.archivedAt || finished) return el('span', { class: 'tag' }, `Due ${shortDate(job.dueOn)}`);
  if (job.dueOn < t) return el('span', { class: 'tag off' }, `Overdue ${shortDate(job.dueOn)}`);
  if (job.dueOn === t) return el('span', { class: 'tag warn' }, 'Due today');
  return el('span', { class: 'tag' }, `Due ${shortDate(job.dueOn)}`);
}
const statusClass = (s) => ({ 'TO-DO': 'todo', 'IN PROGRESS': 'prog', COMPLETE: 'done', 'ADDITIONAL TEST': 'more', 'N/A': 'na' }[s] || 'na');
const deptChip = (d, s) => el('span', { class: `chip ${statusClass(s)}` }, el('b', {}, d), ' ', s);
function flags(job) {
  return [
    job.isTest ? el('span', { class: 'tag warn' }, 'Practice') : null,
    job.rush ? el('span', { class: 'tag off' }, 'Rush') : null,
    job.prioritize ? el('span', { class: 'tag warn' }, 'Priority') : null,
    job.witness ? el('span', { class: 'tag' }, 'Witness') : null,
    job.jobType === 'welding' ? el('span', { class: 'tag' }, 'Welding') : null,
  ];
}

function jobRow(job, nav) {
  const order = options.departments.filter((d) => job.departments[d]);
  // Past due with work still open pulses, as on the old board; finished or archived labs do not.
  const open = Object.values(job.departments).some((st) => st !== 'COMPLETE' && st !== 'N/A');
  const late = !job.archivedAt && open && job.dueOn && job.dueOn < todayIso();
  const cls = ['job', late && 'late', !job.archivedAt && job.rush && 'rush', !job.archivedAt && !job.rush && job.prioritize && 'pri'].filter(Boolean).join(' ');
  return el('button', { class: cls, type: 'button', onclick: () => nav(`job/${job.id}`) },
    el('div', { class: 'job-id' }, el('b', {}, job.labNumber), el('span', {}, `Report ${job.reportNumber}`), job.letter ? el('i', { class: 'letter' }, job.letter) : null),
    el('div', { class: 'job-main' },
      el('div', {}, el('b', {}, job.customer), ' ', flags(job), ' ', dueTag(job)),
      el('div', { class: 'job-desc' }, job.materialDescription),
      el('div', {}, order.map((d) => deptChip(d, job.departments[d])))));
}

// ---- board ----

const boardState = { q: '', department: undefined, showDone: false, customer: '', type: '', urgency: '' };

const tomorrowIso = () => { const d = new Date(); d.setDate(d.getDate() + 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
// How pressing a job is, by its due date: 'overdue', 'today', 'tomorrow' or ''.
const dueBucket = (job, today, tomorrow) => (!job.dueOn ? '' : job.dueOn < today ? 'overdue' : job.dueOn === today ? 'today' : job.dueOn === tomorrow ? 'tomorrow' : '');
const URGENCY = [
  { id: 'overdue', label: 'Overdue', tone: 'bad', test: (j, b) => b === 'overdue' },
  { id: 'today', label: 'Due today', tone: 'hot', test: (j, b) => b === 'today' },
  { id: 'tomorrow', label: 'Due tomorrow', tone: 'warn', test: (j, b) => b === 'tomorrow' },
  { id: 'rush', label: 'Rush', tone: 'bad', test: (j) => j.rush },
];

export async function renderBoard({ view, nav }) {
  await loadOptions(true);
  if (boardState.department === undefined) boardState.department = options.myDepartment || '';
  const { jobs } = await api('GET', '/api/jobs');
  const today = todayIso();
  const tomorrow = tomorrowIso();
  const bucket = new Map(jobs.map((j) => [j.id, dueBucket(j, today, tomorrow)]));
  const openFor = (job, d) => options.openStatuses.includes(job.departments[d]);

  const tabs = el('div', { class: 'dept-tabs', role: 'tablist' });
  const tiles = el('div', { class: 'tiles' });
  const listEl = el('div', { class: 'jobs' });
  const countEl = el('span', { class: 'hint' });
  const clearBtn = el('button', { class: 'btn small', type: 'button', onclick: () => { Object.assign(boardState, { q: '', customer: '', type: '', urgency: '' }); search.value = ''; customer.value = ''; type.value = ''; urgency.value = ''; draw(); } }, 'Clear filters');

  const draw = () => {
    const q = boardState.q.trim().toLowerCase();
    const d = boardState.department;
    // Everything except the urgency pick; the tiles count from this so their numbers stay put when one is tapped.
    const scope = jobs.filter((j) => {
      if (d && !(boardState.showDone ? j.departments[d] : openFor(j, d))) return false;
      if (boardState.customer && j.customer !== boardState.customer) return false;
      if (boardState.type && j.jobType !== boardState.type) return false;
      if (!q) return true;
      return [j.labNumber, j.reportNumber, j.customer, j.materialDescription, j.poNumber].some((v) => String(v).toLowerCase().includes(q));
    });
    const pick = URGENCY.find((u) => u.id === boardState.urgency);
    const shown = pick ? scope.filter((j) => pick.test(j, bucket.get(j.id))) : scope;

    clear(tabs).append(
      el('button', { type: 'button', role: 'tab', 'aria-selected': String(!d), onclick: () => { boardState.department = ''; draw(); } }, 'All labs', el('span', { class: 'count' }, jobs.length)),
      ...options.departments.map((x) => el('button', {
        type: 'button', role: 'tab', 'aria-selected': String(d === x), onclick: () => { boardState.department = x; draw(); },
      }, x, el('span', { class: 'count' }, jobs.filter((j) => openFor(j, x)).length))));

    clear(tiles).append(
      ...URGENCY.map((u) => {
        const n = scope.filter((j) => u.test(j, bucket.get(j.id))).length;
        return el('button', {
          type: 'button', class: `tile ${u.tone}${n ? '' : ' zero'}`, 'aria-pressed': String(boardState.urgency === u.id),
          onclick: () => { boardState.urgency = boardState.urgency === u.id ? '' : u.id; urgency.value = boardState.urgency; draw(); },
        }, el('b', {}, n), el('span', {}, u.label));
      }),
      el('button', { type: 'button', class: 'tile plain', 'aria-pressed': String(!boardState.urgency), onclick: () => { boardState.urgency = ''; urgency.value = ''; draw(); } },
        el('b', {}, scope.length), el('span', {}, d ? `Open for ${d}` : 'Open labs')));

    clear(listEl).append(...(shown.length ? shown.map((j) => jobRow(j, nav)) : [el('p', { class: 'empty' }, jobs.length ? 'No labs match.' : 'No open labs.')]));
    const filtered = Boolean(q || boardState.customer || boardState.type || boardState.urgency);
    countEl.textContent = `Showing ${shown.length} of ${d ? scope.length : jobs.length}${d ? ` for ${d}` : ' open labs'}`;
    if (filtered && !q && !boardState.customer && !boardState.type) countEl.textContent = `Showing ${shown.length} ${pick.label.toLowerCase()}${d ? ` for ${d}` : ''}`;
    clearBtn.hidden = !filtered;
  };

  const search = el('input', { type: 'search', placeholder: 'Search lab no., PO, customer, description', value: boardState.q, oninput: (e) => { boardState.q = e.target.value; draw(); } });
  const names = [...new Set(jobs.map((j) => j.customer))].sort((x, y) => x.localeCompare(y));
  if (boardState.customer && !names.includes(boardState.customer)) boardState.customer = '';
  const customer = el('select', { 'aria-label': 'Customer', onchange: (e) => { boardState.customer = e.target.value; draw(); } },
    el('option', { value: '' }, 'All customers'), names.map((n) => el('option', { value: n, selected: n === boardState.customer }, n)));
  const type = el('select', { 'aria-label': 'Kind of lab', onchange: (e) => { boardState.type = e.target.value; draw(); } },
    [['', 'All types'], ['process', 'Testing'], ['welding', 'Welding']].map(([v, l]) => el('option', { value: v, selected: v === boardState.type }, l)));
  const urgency = el('select', { 'aria-label': 'Urgency', onchange: (e) => { boardState.urgency = e.target.value; draw(); } },
    el('option', { value: '' }, 'All urgency'), URGENCY.map((u) => el('option', { value: u.id, selected: u.id === boardState.urgency }, u.label)));
  const showDone = el('input', { type: 'checkbox', checked: boardState.showDone, onchange: (e) => { boardState.showDone = e.target.checked; draw(); } });

  add(view,
    el('div', { class: 'board-head' },
      el('div', { class: 'board-title' },
        el('div', {}, el('h1', {}, 'Labs'), el('p', { class: 'hint' }, `Updated ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`)),
        el('div', { class: 'row' },
          el('button', { class: 'btn small', type: 'button', onclick: () => nav('jobs') }, 'Refresh'),
          options.canManage ? el('button', { class: 'btn primary', type: 'button', onclick: () => nav('new') }, 'New lab') : null)),
      tabs, tiles,
      el('div', { class: 'filters' }, el('div', { class: 'grow' }, search), customer, type, urgency, clearBtn)),
    options.numbering.live ? null : msg('Practice mode: new labs get TEST numbers. An admin switches to real numbers under Settings when the lab is ready to move over.', 'warn'),
    el('div', { class: 'row' }, countEl, el('label', { class: 'inline' }, showDone, 'Include finished work in a department view')),
    listEl);
  draw();
  // If the spreadsheet mirror is on and due, this brings the board up to date.
  if (!boardState.ticking) {
    boardState.ticking = true;
    api('POST', '/api/sync/tick').then((r) => { if (r && r.changed && location.hash.replace('#', '').split('/')[0] === 'jobs') nav('jobs'); }).catch(() => {}).finally(() => { boardState.ticking = false; });
  }
}

// ---- archive ----

export async function renderArchive({ view, nav }) {
  await loadOptions();
  const listEl = el('div', { class: 'jobs' });
  const note = el('p', { class: 'hint' });
  let timer = null;
  const load = async (q) => {
    const r = await api('GET', `/api/jobs?archived=1&q=${encodeURIComponent(q)}`);
    clear(listEl).append(...(r.jobs.length ? r.jobs.map((j) => jobRow(j, nav)) : [el('p', { class: 'empty' }, 'No archived labs match.')]));
    note.textContent = r.more ? 'Showing the 200 most recently archived. Search to narrow it down.' : `${r.jobs.length} archived lab${r.jobs.length === 1 ? '' : 's'}`;
  };
  const search = el('input', { type: 'search', placeholder: 'Search the archive', oninput: (e) => { clearTimeout(timer); timer = setTimeout(() => load(e.target.value).catch(() => {}), 300); } });
  add(view, search, note, listEl);
  await load('');
}

// ---- one job (the on-screen traveler) ----

export async function renderJob({ view, nav }, id) {
  await loadOptions();
  const d = await api('GET', `/api/jobs/${id}`);
  const { job } = d;
  const notice = el('div');
  const reload = async (fn) => {
    clear(notice);
    try { await fn(); clear(view); await renderJob({ view, nav }, id); } catch (err) { notice.append(msg(err.message)); window.scrollTo(0, 0); }
  };
  const archived = Boolean(job.archivedAt);

  add(view, 
    el('div', { class: 'row' },
      el('button', { class: 'btn small', type: 'button', onclick: () => nav(archived ? 'archive' : 'jobs') }, archived ? '‹ Archive' : '‹ Labs'),
      el('div', { class: 'grow' }),
      el('button', { class: 'btn small', type: 'button', onclick: () => nav(`print/${id}`) }, 'Print traveler'),
      d.canManage ? el('button', { class: 'btn small', type: 'button', onclick: () => nav(`edit/${id}`) }, 'Edit details') : null,
      d.canManage ? el('button', { class: 'btn small', type: 'button', onclick: () => reload(() => api('POST', `/api/jobs/${id}/${archived ? 'restore' : 'archive'}`)) }, archived ? 'Restore' : 'Archive') : null),
    notice,
    d.readOnly ? msg('This lab is mirrored from the spreadsheet and is view-only here until cutover. Change it in the spreadsheet; notes and files can be added here.', 'warn') : null,
    archived ? msg(d.readOnly ? `Archived ${when(job.archivedAt)}.` : `Archived ${when(job.archivedAt)}. Restore it to make changes.`, 'warn') : null);

  const info = [
    ['Customer', job.customer], ['Contact', [job.customerRep, job.customerPhone, job.customerEmail].filter(Boolean).join(' · ')],
    ['PO', job.poNumber], ['Tag / job no.', job.tagNumber], ['Received', shortDate(job.receivedOn)], ['Due', shortDate(job.dueOn)],
    ['Test supervisor', job.testSupervisor], ['Lab Letter', job.letter],
    ['Special', [job.witness && 'Customer witness', job.failureAnalysis && 'Failure analysis', job.nuclear && 'Nuclear 10CFR', job.litigation && 'Litigation', job.asme && `ASME${job.asmeSerial ? ` serial ${job.asmeSerial}` : ''}`].filter(Boolean).join(', ')],
    ['Reviewed', job.reviewed], ['Outside services', job.outsideServices], ['Billed', job.billed], ['Remarks', job.remarks], ['Spreadsheet notes', job.sheetNotes],
  ].filter(([, v]) => v);
  add(view, el('section', { class: 'card' },
    el('div', { class: 'jobhead' },
      el('div', { class: 'row' }, job.letter ? el('i', { class: 'letter big' }, job.letter) : null, el('div', {}, el('div', { class: 'lab' }, job.labNumber), el('div', { class: 'hint' }, `Report ${job.reportNumber}`))),
      el('div', {}, flags(job), ' ', dueTag(job))),
    el('div', { class: 'body' },
      el('p', { class: 'desc' }, job.materialDescription),
      el('dl', { class: 'facts' }, info.map(([k, v]) => [el('dt', {}, k), el('dd', {}, v)])),
      job.legacyTravelerUrl || job.legacyFolderUrl ? el('div', { class: 'row' },
        job.legacyTravelerUrl ? el('a', { class: 'btn small', href: job.legacyTravelerUrl, target: '_blank', rel: 'noopener' }, 'Old traveler sheet') : null,
        job.legacyFolderUrl ? el('a', { class: 'btn small', href: job.legacyFolderUrl, target: '_blank', rel: 'noopener' }, 'Drive folder') : null) : null)));

  // departments
  add(view, el('section', { class: 'card' }, el('h2', {}, 'Departments'),
    d.departments.length ? d.departments.map((x) => el('div', { class: 'dept' },
      el('div', {}, el('b', {}, x.department), el('div', { class: 'hint' }, x.updatedBy ? `${x.updatedBy}, ${when(x.updatedAt)}` : '')),
      x.canSet && !archived
        ? el('div', { class: 'seg' }, options.statuses.map((s) => el('button', {
          type: 'button', class: statusClass(s), 'aria-pressed': String(x.status === s),
          onclick: () => (x.status === s ? null : reload(() => api('POST', `/api/jobs/${id}/departments/${encodeURIComponent(x.department)}`, { status: s }))),
        }, s)))
        : deptChip(x.department, x.status))) : el('div', { class: 'body' }, el('p', { class: 'hint' }, 'No departments on this lab.'))));

  // tests requested
  const summary = testSummary(d.form);
  view.append(el('section', { class: 'card' }, el('h2', {}, 'Tests requested'),
    summary.length ? el('div', { class: 'scroll' }, el('table', {}, el('tbody', {}, summary.map(([what, dept, text]) => el('tr', {}, el('th', {}, what), el('td', {}, text), el('td', {}, dept))))))
      : el('div', { class: 'body' }, el('p', { class: 'hint' }, 'No tests ticked on the traveler.')),
    d.canManage && !archived ? el('div', { class: 'body' }, el('div', {}, el('button', { class: 'btn', type: 'button', onclick: () => nav(`tests/${id}`) }, 'Change tests'))) : null));

  // welding steps
  if (d.operations.length) {
    const canWeld = d.canManage || d.departments.some((x) => x.department === 'Welding' && x.canSet);
    add(view, el('section', { class: 'card' }, el('h2', {}, 'Operations'),
      d.operations.map((o) => el('label', { class: 'op' },
        el('input', { type: 'checkbox', checked: Boolean(o.completedAt), disabled: !canWeld || archived, onchange: (e) => reload(() => api('POST', `/api/jobs/${id}/operations/${o.id}`, { done: e.target.checked })) }),
        el('div', {}, el('b', {}, `${o.seq}. ${o.description}`),
          el('div', { class: 'hint' }, [o.documentRef && `Ref: ${o.documentRef}`, o.completedAt && `Done by ${o.completedBy}, ${when(o.completedAt)}`].filter(Boolean).join(' · ')))))));
  }

  if (d.materials.length) {
    view.append(el('section', { class: 'card' }, el('h2', {}, 'Material identification (ASME)'), el('div', { class: 'scroll' }, el('table', {},
      el('thead', {}, el('tr', {}, MATERIAL_COLS.map(([, l]) => el('th', {}, l)))),
      el('tbody', {}, d.materials.map((m) => el('tr', {}, MATERIAL_COLS.map(([k]) => el('td', {}, m[k])))))))));
  }

  // files
  const reportsCard = el('section', { class: 'card' }, el('h2', {}, 'Reports'));
  view.append(reportsCard);
  drawReports(reportsCard, id, nav).catch((err) => reportsCard.append(el('div', { class: 'body' }, msg(err.message))));
  const filesCard = el('section', { class: 'card' }, el('h2', {}, 'Files'));
  view.append(filesCard);
  drawFiles(filesCard, id, archived).catch((err) => filesCard.append(el('div', { class: 'body' }, msg(err.message))));

  // notes
  const noteBox = el('input', { placeholder: 'Add a note', maxlength: '2000' });
  add(view, card('Notes',
    d.notes.length ? d.notes.map((n) => el('div', { class: 'note' }, el('div', {}, n.body), el('div', { class: 'hint' }, `${n.by}, ${when(n.at)}`))) : el('p', { class: 'hint' }, 'No notes yet.'),
    el('form', { class: 'row', onsubmit: (e) => { e.preventDefault(); reload(() => api('POST', `/api/jobs/${id}/notes`, { body: noteBox.value })); } },
      el('div', { class: 'grow' }, noteBox), el('button', { class: 'btn', type: 'submit' }, 'Add note'))));

  // history
  const describe = (a) => {
    const x = a.detail || {};
    switch (a.action) {
      case 'job.created': return 'Created the lab';
      case 'job.department_status': return `${x.department}: ${x.from || 'new'} → ${x.to}`;
      case 'job.tests_changed': return ['added', 'changed', 'removed'].filter((k) => x[k] && x[k].length).map((k) => `${k[0].toUpperCase()}${k.slice(1)}: ${x[k].join(', ')}`).join('. ') || 'Changed the tests';
      case 'job.operation_done': return `Completed operation ${x.seq}`;
      case 'job.operation_undone': return `Un-ticked operation ${x.seq}`;
      case 'job.note_added': return 'Added a note';
      case 'job.file_added': return `Added file ${x.name}`;
      case 'job.file_removed': return `Removed file ${x.name}`;
      case 'job.updated': return `Edited ${Object.keys(x).map((k) => k.replace(/_/g, ' ')).join(', ')}`;
      case 'job.archived': return 'Archived the lab';
      case 'job.restored': return 'Restored the lab';
      default: return a.action;
    }
  };
  add(view, el('section', { class: 'card' }, el('h2', {}, 'History'), el('div', { class: 'scroll' }, el('table', {},
    el('tbody', {}, d.activity.map((a) => el('tr', {}, el('td', {}, when(a.at)), el('td', {}, a.userName || '—'), el('td', {}, describe(a)), el('td', {}, a.deviceName || ''))))))));
}

// ---- the traveler's "tests required" ----

// Fields grouped the way the traveler groups them: section, then row.
function groupedFields() {
  const sections = [];
  for (const f of options.fields) {
    let sec = sections.find((x) => x.title === f.section);
    if (!sec) sections.push(sec = { title: f.section, rows: [] });
    let row = sec.rows.find((x) => x.label === f.row);
    if (!row) sec.rows.push(row = { label: f.row, fields: [] });
    row.fields.push(f);
  }
  return sections;
}

// One line per traveler row that has anything asked for: [what, department, detail].
export function testSummary(form) {
  const out = [];
  for (const sec of groupedFields()) {
    for (const row of sec.rows) {
      const parts = row.fields.filter((f) => form[f.key] !== undefined).map((f) => (f.type === 'check' ? f.label : f.type === 'element' ? form[f.key] : `${f.label}: ${form[f.key]}`));
      if (parts.length) out.push([[sec.title, row.label].filter(Boolean).join(' · '), row.fields.find((f) => f.dept)?.dept || '', parts.join(', ')]);
    }
  }
  return out;
}

function formEditor(initial = {}) {
  const inputs = new Map();
  const node = el('div', { class: 'tform' }, groupedFields().map((sec) => el('fieldset', {}, el('legend', {}, sec.title),
    sec.rows.map((row) => el('div', { class: 'trow' },
      row.label ? el('div', { class: 'trow-label' }, row.label) : null,
      el('div', { class: 'trow-fields' }, row.fields.map((f) => {
        if (f.type === 'check') {
          const box = el('input', { type: 'checkbox', checked: initial[f.key] === true });
          inputs.set(f.key, box);
          return el('label', { class: 'tchk' }, box, f.label);
        }
        const input = el('input', { value: initial[f.key] || '', maxlength: f.type === 'element' ? '12' : '200', placeholder: f.type === 'element' ? 'Element' : '' });
        inputs.set(f.key, input);
        return el('label', { class: `ttext${f.type === 'element' ? ' small' : ''}${/spec|etch|location/i.test(f.label) ? ' wide' : ''}` }, f.type === 'element' ? null : f.label, input);
      })))))));
  const read = () => {
    const form = {};
    for (const [key, input] of inputs) {
      if (input.type === 'checkbox') { if (input.checked) form[key] = true; } else if (input.value.trim()) form[key] = input.value.trim();
    }
    return form;
  };
  return { node, read };
}

export async function renderEditTests({ view, nav }, id) {
  await loadOptions();
  const d = await api('GET', `/api/jobs/${id}`);
  if (!d.canManage) { add(view, msg('Only office staff can change the tests.')); return; }
  const editor = formEditor(d.form);
  const out = el('div');
  add(view, el('form', {
    class: 'stack', onsubmit: async (e) => {
      e.preventDefault(); clear(out);
      try { await api('PUT', `/api/jobs/${id}/form`, { form: editor.read() }); nav(`job/${id}`); } catch (err) { out.append(msg(err.message)); }
    },
  },
  card(`Tests required: ${d.job.labNumber}`, el('p', { class: 'hint' }, 'Laid out like the traveler. A department that gains work goes back on its list; one that had finished is marked ADDITIONAL TEST.'), editor.node),
  out, el('div', { class: 'row' }, el('button', { class: 'btn primary', type: 'submit' }, 'Save'), el('button', { class: 'btn', type: 'button', onclick: () => nav(`job/${id}`) }, 'Cancel'))));
}

// ---- material identification (ASME welding jobs) ----

const MATERIAL_COLS = [['item', 'Item'], ['heatNumber', 'Heat number'], ['manufacturer', 'Manufacturer'], ['thickness', 'Measured thickness'], ['bore', 'Bore'], ['rf', 'RF']];

function materialsEditor(initial = []) {
  const rows = [];
  const body = el('tbody');
  const addRow = (m = {}) => {
    if (rows.length >= 20) return;
    const inputs = Object.fromEntries(MATERIAL_COLS.map(([k]) => [k, el('input', { value: m[k] || '', maxlength: '120' })]));
    rows.push(inputs);
    body.append(el('tr', {}, MATERIAL_COLS.map(([k]) => el('td', {}, inputs[k]))));
  };
  initial.forEach(addRow);
  while (rows.length < 3) addRow();
  const node = el('div', { class: 'stack' },
    el('div', { class: 'scroll' }, el('table', { class: 'mat' }, el('thead', {}, el('tr', {}, MATERIAL_COLS.map(([, l]) => el('th', {}, l)))), body)),
    el('div', {}, el('button', { class: 'btn small', type: 'button', onclick: () => addRow() }, 'Add a line')));
  const read = () => rows.map((r) => Object.fromEntries(MATERIAL_COLS.map(([k]) => [k, r[k].value.trim()]))).filter((m) => MATERIAL_COLS.some(([k]) => m[k]));
  return { node, read };
}

// ---- new job / edit details ----

const FLAG_LABELS = [['rush', 'Rush / overtime'], ['prioritize', 'Prioritize'], ['witness', 'Customer witness'], ['failureAnalysis', 'Failure analysis'], ['nuclear', 'Nuclear 10CFR'], ['litigation', 'Litigation'], ['asme', 'ASME']];

function detailFields(job = {}) {
  const f = {
    customerRep: el('input', { value: job.customerRep || '' }), customerPhone: el('input', { value: job.customerPhone || '', inputmode: 'tel' }),
    customerEmail: el('input', { value: job.customerEmail || '', type: 'email', autocapitalize: 'off' }),
    poNumber: el('input', { value: job.poNumber || '' }), tagNumber: el('input', { value: job.tagNumber || '' }),
    dueOn: el('input', { type: 'date', value: job.dueOn || '' }), testSupervisor: el('input', { value: job.testSupervisor || '' }),
    asmeSerial: el('input', { value: job.asmeSerial || '' }),
  };
  const material = el('textarea', { rows: '3' }, job.materialDescription || '');
  const remarks = el('textarea', { rows: '2' }, job.remarks || '');
  const boxes = Object.fromEntries(FLAG_LABELS.map(([k]) => [k, el('input', { type: 'checkbox', checked: Boolean(job[k]) })]));
  // Each traveler asks for different things; only the fields on the chosen one show.
  const PROCESS_ONLY = ['tagNumber', 'testSupervisor', 'witness', 'failureAnalysis', 'nuclear', 'litigation', 'remarks'];
  const WELDING_ONLY = ['asmeSerial', 'asme'];
  const wrap = {};
  const lab = (key, text, input) => { wrap[key] = el('label', { class: 'f' }, text, input); return wrap[key]; };
  const nodes = [
    el('label', { class: 'f' }, 'Material description', material),
    el('div', { class: 'grid' },
      lab('customerRep', 'Customer rep', f.customerRep), lab('customerPhone', 'Phone', f.customerPhone), lab('customerEmail', 'Email', f.customerEmail),
      lab('poNumber', 'PO number', f.poNumber), lab('tagNumber', 'Tag / job number', f.tagNumber), lab('dueOn', 'Due date', f.dueOn),
      lab('testSupervisor', 'Test supervisor', f.testSupervisor), lab('asmeSerial', 'ASME code serial number', f.asmeSerial)),
    el('div', { class: 'checks' }, FLAG_LABELS.map(([k, l]) => { wrap[k] = el('label', {}, boxes[k], l); return wrap[k]; })),
    lab('remarks', 'Remarks', remarks),
  ];
  const setType = (type) => {
    for (const k of PROCESS_ONLY) wrap[k].hidden = type === 'welding';
    for (const k of WELDING_ONLY) wrap[k].hidden = type !== 'welding';
  };
  setType(job.jobType || 'process');
  const shown = (k) => !wrap[k] || !wrap[k].hidden;
  const read = () => ({
    materialDescription: material.value, remarks: shown('remarks') ? remarks.value : '',
    ...Object.fromEntries(Object.entries(f).map(([k, n]) => [k, shown(k) ? n.value : ''])),
    ...Object.fromEntries(Object.entries(boxes).map(([k, n]) => [k, shown(k) && n.checked])),
  });
  return { nodes, read, setType, asmeBox: boxes.asme };
}

// arg is empty for a blank form, or "<intake id>-<proposal number>" to start from a read request.
export async function renderNewJob({ view, nav }, arg) {
  await loadOptions(true);
  if (!options.canManage) { add(view, msg('Only office staff can create labs.')); return; }
  let from = null; // { intake, n, p } when pre-filled from a read request
  const m = String(arg || '').match(/^(\d+)-(\d+)$/);
  if (m) {
    const intake = await api('GET', `/api/intakes/${m[1]}`);
    const p = intake.result?.jobs?.[Number(m[2])];
    if (p) from = { intake, n: Number(m[2]), p };
  }
  const p = from ? from.p : {};
  const back = from ? 'intake' : 'jobs';
  const type = el('select', {}, el('option', { value: 'process' }, 'Testing (process traveler)'), el('option', { value: 'welding', selected: p.jobType === 'welding' }, 'Welding'));
  // an existing customer is matched whatever its capitals, so the same company is not added twice
  const known = options.customers.find((c) => c.toLowerCase() === String(p.customer || '').toLowerCase());
  const customer = el('input', { list: 'customers', autocomplete: 'off', value: known || p.customer || '' });
  const customers = el('datalist', { id: 'customers' }, options.customers.map((c) => el('option', { value: c })));
  const fields = detailFields({ ...p, jobType: p.jobType || 'process' });
  const editor = formEditor(p.form || {});
  const deptBoxes = options.departments.map((d) => el('input', { type: 'checkbox', value: d }));
  const ops = [];
  const opList = el('div', { class: 'stack' });
  const addOp = () => { if (ops.length >= 13) return; const o = { description: el('input', { placeholder: 'Description of operation' }), documentRef: el('input', { placeholder: 'Document reference' }) }; ops.push(o); opList.append(el('div', { class: 'grid' }, o.description, o.documentRef)); };
  (p.operations || []).forEach((o) => { addOp(); const last = ops[ops.length - 1]; last.description.value = o.description; last.documentRef.value = o.documentRef || ''; });
  if (!ops.length) addOp();
  const opCard = card('Operations', opList, el('div', {}, el('button', { class: 'btn', type: 'button', onclick: addOp }, 'Add another step')));
  opCard.hidden = true;
  const testsCard = card('Tests required', el('p', { class: 'hint' }, 'Laid out like the traveler: tick the boxes and fill in the same blanks.'), editor.node);
  const sync = () => {
    const welding = type.value === 'welding';
    fields.setType(type.value);
    opCard.hidden = !welding;
    testsCard.hidden = welding;
    matCard.hidden = !(welding && fields.asmeBox.checked); // page 2 of the traveler is for ASME jobs only
  };
  type.addEventListener('change', sync);
  fields.asmeBox.addEventListener('change', sync);
  const mats = materialsEditor();
  const matCard = card('Material identification (ASME only)', el('p', { class: 'hint' }, 'Prints on page 2 of the welding traveler when ASME is ticked.'), mats.node);
  matCard.hidden = true;
  const copies = el('input', { type: 'number', min: '1', max: '20', value: String(p.coupons || 1), inputmode: 'numeric' });
  const out = el('div');
  const save = el('button', { class: 'btn primary', type: 'submit' }, 'Create lab');

  add(view, el('form', {
    class: 'stack', onsubmit: async (e) => {
      e.preventDefault(); clear(out); save.disabled = true;
      try {
        const r = await api('POST', '/api/jobs', {
          jobType: type.value, customer: customer.value, ...fields.read(), form: type.value === 'welding' ? {} : editor.read(), copies: Number(copies.value) || 1,
          departments: deptBoxes.filter((b) => b.checked).map((b) => b.value),
          operations: type.value === 'welding' ? ops.map((o) => ({ description: o.description.value, documentRef: o.documentRef.value })) : [],
          materials: type.value === 'welding' && fields.asmeBox.checked ? mats.read() : [],
          ...(from ? { intakeId: from.intake.id, intakeProposal: from.n } : {}),
        });
        if (from && from.intake.result.jobs.length > 1) { nav(`intake/${from.intake.id}`); return; } // on to the request's next job
        if (r.jobs.length === 1) { nav(`job/${r.id}`); return; }
        clear(view);
        add(view, card(`${r.jobs.length} labs created`,
          el('p', { class: 'hint' }, 'Each coupon has its own lab number, report number and Lab Letter. Open each one to adjust its description or print its traveler.'),
          r.jobs.map((j) => el('button', { class: 'btn', type: 'button', onclick: () => nav(`job/${j.id}`) }, `${j.labNumber} · Report ${j.reportNumber}`)),
          el('div', {}, el('button', { class: 'btn primary', type: 'button', onclick: () => nav('jobs') }, 'Back to labs'))));
      } catch (err) { out.append(msg(err.message)); save.disabled = false; }
    },
  },
  el('div', { class: 'row' }, el('button', { class: 'btn small', type: 'button', onclick: () => nav(from ? `intake/${from.intake.id}` : 'jobs') }, from ? '‹ Back to the request' : '‹ Labs')),
  from ? card('Read from the request: check everything before creating',
    el('p', { class: 'hint' }, 'The fields below were filled in from the customer\'s documents. Open them side by side and correct anything that is wrong or missing.'),
    el('div', { class: 'row' }, from.intake.files.map((f) => el('a', { class: 'btn small', href: `/api/intakes/${from.intake.id}/files/${f.id}`, target: '_blank', rel: 'noopener' }, f.name))),
    p.check && p.check.length ? el('div', {}, el('b', {}, 'Please verify:'), el('ul', { class: 'plain' }, p.check.map((c) => el('li', {}, c)))) : null) : null,
  card('New lab',
    options.numbering.live ? null : msg('Practice mode: this lab will get a TEST number.', 'warn'),
    el('div', { class: 'grid' }, el('label', { class: 'f' }, 'Kind of lab', type), el('label', { class: 'f' }, 'Customer', customer, customers)),
    fields.nodes),
  testsCard,
  opCard, matCard,
  card('How many coupons?', el('p', { class: 'hint' }, 'When one request covers several coupons (for example one per welder), enter how many. Each gets its own lab with the details above.'),
    el('div', { class: 'grid' }, el('label', { class: 'f' }, 'Labs to create', copies))),
  card('Departments', el('p', { class: 'hint' }, 'Welding labs go to Welding, and testing labs to every department with a test ticked. Tick any others that need to see this lab.'),
    el('div', { class: 'checks' }, options.departments.map((d, i) => el('label', {}, deptBoxes[i], d)))),
  out, el('div', { class: 'row' }, save, el('button', { class: 'btn', type: 'button', onclick: () => nav(from ? `intake/${from.intake.id}` : back) }, 'Cancel'))));
  sync();
}

export async function renderEditJob({ view, nav }, id) {
  await loadOptions();
  const { job, canManage } = await api('GET', `/api/jobs/${id}`);
  if (!canManage) { add(view, msg('Only office staff can edit lab details.')); return; }
  const fields = detailFields(job);
  const extra = { letter: el('input', { value: job.letter, maxlength: '10' }), reviewed: el('input', { value: job.reviewed }), outsideServices: el('input', { value: job.outsideServices }), billed: el('input', { value: job.billed }) };
  const full = await api('GET', `/api/jobs/${id}`);
  const mats = job.jobType === 'welding' ? materialsEditor(full.materials) : null;
  const out = el('div');
  add(view, el('form', {
    class: 'stack', onsubmit: async (e) => {
      e.preventDefault(); clear(out);
      try {
        await api('PATCH', `/api/jobs/${id}`, { ...fields.read(), ...Object.fromEntries(Object.entries(extra).map(([k, n]) => [k, n.value])), ...(mats ? { materials: mats.read() } : {}) });
        nav(`job/${id}`);
      } catch (err) { out.append(msg(err.message)); }
    },
  },
  card(`Edit ${job.labNumber}`, el('p', { class: 'hint' }, `${job.customer}. The customer, lab number and report number cannot be changed here.`), fields.nodes,
    el('div', { class: 'grid' },
      el('label', { class: 'f' }, 'Lab Letter', extra.letter), el('label', { class: 'f' }, 'Reviewed', extra.reviewed),
      el('label', { class: 'f' }, 'Outside services', extra.outsideServices), el('label', { class: 'f' }, 'Billed', extra.billed))),
  mats ? card('Material identification (ASME only)', mats.node) : null,
  out, el('div', { class: 'row' }, el('button', { class: 'btn primary', type: 'submit' }, 'Save'), el('button', { class: 'btn', type: 'button', onclick: () => nav(`job/${id}`) }, 'Cancel'))));
}

// ---- numbering (admin settings) ----

export async function renderSettings({ view }) {
  const state = await api('GET', '/api/admin/numbering');
  const next = el('input', { inputmode: 'numeric', placeholder: 'e.g. 33907' });
  const out = el('div');
  let armed = false;
  const btn = el('button', { class: 'btn primary', type: 'submit' }, state.live ? 'Move next report number forward' : 'Switch to real numbers');
  add(view, card('Lab and report numbers',
    state.live
      ? msg(`Real numbering is on. The next report number is ${state.nextReportNumber}. Lab numbers restart at 01 each day.`, 'ok')
      : msg('Practice mode. Labs created now get TEST lab numbers and T report numbers, so nothing collides with the spreadsheet.', 'warn'),
    el('form', {
      class: 'stack', onsubmit: async (e) => {
        e.preventDefault(); clear(out);
        if (!state.live && !armed) { armed = true; btn.textContent = 'Tap again to switch (this cannot be undone here)'; return; }
        try {
          await api('POST', '/api/admin/numbering', { nextReportNumber: Number(next.value) });
          options = null; clear(view); await renderSettings({ view });
        } catch (err) { out.append(msg(err.message)); armed = false; btn.textContent = state.live ? 'Move next report number forward' : 'Switch to real numbers'; }
      },
    },
    el('p', { class: 'hint' }, state.live
      ? 'Use this only if report numbers were also issued somewhere else and the app needs to skip past them.'
      : 'Do this on the day the lab stops creating labs in the spreadsheet. Enter the report number the next real lab should get: one more than the last one issued there.'),
    el('label', { class: 'f' }, 'Next report number', next), out, el('div', {}, btn))));
}

// ---- files on a job ----

const sizeText = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

async function drawFiles(cardEl, id, archived) {
  const d = await api('GET', `/api/jobs/${id}/files`);
  const body = el('div', { class: 'body' });
  const redraw = async () => { while (cardEl.children.length > 1) cardEl.lastChild.remove(); await drawFiles(cardEl, id, archived); };
  if (!d.enabled) { cardEl.append(el('div', { class: 'body' }, el('p', { class: 'hint' }, 'File storage is not set up on this copy of the app.'))); return; }
  const label = Object.fromEntries(d.kinds.map((k) => [k.id, k.label]));
  if (d.files.length) {
    cardEl.append(el('div', { class: 'scroll' }, el('table', {}, el('tbody', {}, d.files.map((f) => el('tr', {},
      el('td', {}, el('a', { href: `/api/jobs/${id}/files/${f.id}`, target: '_blank', rel: 'noopener' }, f.name), el('div', { class: 'hint' }, label[f.kind])),
      el('td', {}, sizeText(f.size)), el('td', {}, `${f.by}, ${when(f.at)}`),
      el('td', {}, d.canRemove && !archived ? el('button', { class: 'btn small', type: 'button', onclick: async () => { await api('DELETE', `/api/jobs/${id}/files/${f.id}`); await redraw(); } }, 'Remove') : null)))))));
  } else {
    body.append(el('p', { class: 'hint' }, 'No files yet. Add the customer\'s PO, shipping papers, and the scanned traveler when the work is done.'));
  }
  if (!archived) {
    const kind = el('select', {}, d.kinds.map((k) => el('option', { value: k.id }, k.label)));
    const pick = el('input', { type: 'file', accept: d.accept, multiple: true });
    const out = el('div');
    const btn = el('button', { class: 'btn', type: 'submit' }, 'Add files');
    body.append(el('form', {
      class: 'stack', onsubmit: async (e) => {
        e.preventDefault(); clear(out);
        const list = [...pick.files];
        if (!list.length) { out.append(msg('Choose a file, or take a photo, first.')); return; }
        const big = list.find((f) => f.size > d.maxBytes);
        if (big) { out.append(msg(`${big.name} is too big (25 MB at most).`)); return; }
        btn.disabled = true;
        try {
          for (const [i, f] of list.entries()) {
            btn.textContent = `Adding ${i + 1} of ${list.length}…`;
            await upload(`/api/jobs/${id}/files?kind=${encodeURIComponent(kind.value)}&name=${encodeURIComponent(f.name)}`, f);
          }
          await redraw();
        } catch (err) { out.append(msg(err.message)); btn.disabled = false; btn.textContent = 'Add files'; }
      },
    },
    el('div', { class: 'grid' }, el('label', { class: 'f' }, 'What is it?', kind), el('label', { class: 'f' }, 'File or photo', pick)),
    out, el('div', {}, btn)));
  }
  cardEl.append(body);
}

// ---- printed traveler ----

const box = (on) => el('span', { class: `tick${on ? ' on' : ''}` }, on ? '✓' : '');

const usDate = (iso) => (iso ? `${iso.slice(5, 7)}-${iso.slice(8, 10)}-${iso.slice(0, 4)}` : '');

// The values the lab's script writes into the traveler sheet, by cell address.
function travelerCells(job, form) {
  const v = {
    F4: job.customer, F5: job.customerRep, F6: job.poNumber, F7: job.tagNumber, C12: job.letter,
    T2: job.labNumber, T3: job.reportNumber, T4: job.customerEmail, T5: job.testSupervisor, T6: usDate(job.receivedOn), T7: usDate(job.dueOn),
    F11: job.materialDescription, E43: job.remarks,
  };
  const yesNo = (flag, yes, no) => { v[flag ? yes : no] = true; };
  yesNo(job.witness, 'F8', 'H8'); yesNo(job.failureAnalysis, 'F9', 'H9');
  yesNo(job.nuclear, 'V8', 'X8'); yesNo(job.rush, 'V9', 'X9'); yesNo(job.litigation, 'V10', 'X10');
  for (const f of options.fields) {
    const value = form[f.key];
    if (value === undefined) continue;
    if (f.type === 'element') { v[f.cell] = true; v[f.head] = value; } else v[f.cell] = value;
  }
  return v;
}

// Draws a template sheet as one table per printed page.
function travelerSheet(tpl, values, { logo, qr, highlight, numbersRight = [], top = [] } = {}) {
  const starts = [1, ...(tpl.breaks || [])];
  return starts.map((first, i) => {
    let last = (starts[i + 1] || tpl.rows.length + 1) - 1;
    // blank spacer rows at the foot of a page would only push it onto another sheet of paper
    const used = (r) => tpl.cells.some((c) => c.r <= r && r <= c.r + (c.rs || 1) - 1 && (c.v || c.chk || c.b || c.rs));
    while (last > first && !used(last)) last -= 1;
    const table = el('table', { class: 'tv' });
    table.style.width = `${tpl.cols.reduce((a, b) => a + b, 0)}px`;
    const colgroup = el('colgroup');
    for (const w of tpl.cols) { const c = el('col'); c.style.width = `${w}px`; colgroup.append(c); }
    table.append(colgroup);
    const trs = new Map();
    for (let r = first; r <= last; r += 1) { const tr = el('tr'); tr.style.height = `${tpl.rows[r - 1]}px`; table.append(tr); trs.set(r, tr); }
    for (const c of tpl.cells) {
      if (c.r < first || c.r > last) continue;
      const td = el('td');
      if (c.cs) td.colSpan = c.cs;
      if (c.rs) td.rowSpan = c.rs;
      td.style.borderWidth = (c.b || [0, 0, 0, 0]).map((x) => `${x}px`).join(' ');
      td.style.fontSize = `${c.fs || 10}pt`;
      if (c.bold) td.style.fontWeight = '700';
      if (c.u) td.style.textDecoration = 'underline';
      if (c.ha) td.style.textAlign = c.ha;
      if (c.bg) td.style.background = c.bg;
      td.style.verticalAlign = c.va === 'center' ? 'middle' : c.va || 'bottom';
      if (c.wrap) td.classList.add('tvw');
      const value = values[c.a];
      if (c.chk) {
        td.classList.add('chk');
        td.append(el('span', { class: `tvbox${value === true ? ' on' : ''}` }, value === true ? '✓' : ''));
        if (value === true) td.classList.add('hl');
      } else if (c.a === logo) {
        td.append(el('img', { class: 'tv-logo', src: '/traveler-logo.png', alt: 'WHL' }));
      } else if (qr && c.a === qr.cell) {
        td.append(el('img', { class: 'tv-qr', src: qr.src, alt: 'QR code: scan to update status' }));
      } else if (value !== undefined && value !== null && value !== '') {
        td.textContent = String(value);
        if (highlight && highlight(c)) td.classList.add('hl');
        if (top.includes(c.a)) td.style.verticalAlign = 'top';
        if (numbersRight.includes(c.a) && /^\d+$/.test(String(value))) td.style.textAlign = 'right';
      } else if (c.v) {
        td.textContent = c.v;
        if (!c.wrap) td.classList.add('tvo'); // labels spill into the empty cells beside them, as in Sheets
      }
      trs.get(c.r).append(td);
    }
    return el('div', { class: 'tv-sheet' }, table);
  });
}

// The cells the lab's script fills on the welding traveler (and its ASME second page).
function weldingCells(job, d) {
  const v = {};
  const head = (row) => Object.assign(v, {
    [`E${row}`]: job.customer, [`E${row + 1}`]: job.customerRep, [`E${row + 2}`]: job.poNumber, [`G${row + 3}`]: job.asmeSerial,
    [`O${row}`]: job.labNumber, [`O${row + 2}`]: usDate(job.receivedOn), [`F${row + 5}`]: job.materialDescription,
  });
  head(6);
  d.operations.forEach((o, i) => { v[`B${18 + i}`] = o.description; v[`H${18 + i}`] = o.documentRef; });
  if (job.asme) {
    head(42);
    d.materials.forEach((m, i) => { const r = 54 + i; Object.assign(v, { [`B${r}`]: m.item, [`F${r}`]: m.heatNumber, [`J${r}`]: m.manufacturer, [`N${r}`]: m.thickness, [`Q${r}`]: m.bore, [`R${r}`]: m.rf }); });
  }
  return v;
}

const templates = {};
async function template(name) {
  if (!templates[name]) templates[name] = await (await fetch(`/traveler-${name}.json`)).json();
  return templates[name];
}

export async function renderPrint({ view, nav }, id) {
  await loadOptions();
  const d = await api('GET', `/api/jobs/${id}`);
  const { job } = d;
  const bar = el('div', { class: 'row noprint' },
    el('button', { class: 'btn small', type: 'button', onclick: () => nav(`job/${id}`) }, '‹ Back to lab'),
    el('div', { class: 'grow' }),
    el('button', { class: 'btn primary', type: 'button', onclick: () => window.print() }, 'Print'));
  let sheets;
  if (job.jobType === 'welding') {
    sheets = travelerSheet(await template(job.asme ? 'asme' : 'welding'), weldingCells(job, d), { top: ['F11', 'F47'] });
  } else {
    const values = travelerCells(job, d.form);
    sheets = travelerSheet(await template('template'), values, {
      logo: 'B2', qr: { cell: 'V43', src: `/api/jobs/${id}/qr.svg` }, highlight: (c) => c.r >= 16 && c.r <= 41, numbersRight: ['T3'],
    });
  }
  add(view, bar, el('div', { class: `tv-page ${job.jobType !== 'welding' ? 'tv-process' : job.asme ? 'tv-asme' : 'tv-weld'}` }, sheets));
}
