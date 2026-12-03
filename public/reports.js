// Results entry and draft reports for a job.
import { add, api, clear, el, when } from './common.js';

const msg = (text, kind = 'bad') => el('p', { class: `msg ${kind}`, role: 'alert' }, text);
const card = (title, ...body) => el('section', { class: 'card' }, el('h2', {}, title), el('div', { class: 'body' }, body));

const STATUS = { draft: 'Draft', tested: 'Waiting for approval', signed: 'Signed' };

// The Reports card on a job's page.
export async function drawReports(box, jobId, nav) {
  const d = await api('GET', `/api/job-reports/${jobId}`);
  if (!d.canAdd && !d.reports.length) { box.hidden = true; return; }
  const pick = el('select', {}, el('option', { value: '' }, 'Choose a report form…'), d.templates.map((t) => el('option', { value: t.id }, t.title)));
  const out = el('div');
  add(box,
    d.reports.length ? el('table', {}, el('tbody', {}, d.reports.map((r) => el('tr', {},
      el('td', {}, el('b', {}, r.title + (r.revision ? ` · Rev ${r.revision}` : '')), el('div', { class: 'hint' }, `${r.done} of ${r.rows} results entered · ${r.updatedBy || ''} ${when(r.updatedAt)}`)),
      el('td', {}, el('span', { class: `tag ${r.status === 'signed' ? '' : 'warn'}` }, STATUS[r.status])),
      el('td', {}, el('button', { class: 'btn small', type: 'button', onclick: () => nav(`report/${r.id}`) }, 'Open')))))) : null,
    d.canAdd ? el('div', { class: 'body' },
      d.reports.length ? null : el('p', { class: 'hint' }, 'Enter results here and the app drafts the report in the lab\'s Word layout.'),
      el('div', { class: 'row' }, pick, el('button', {
        class: 'btn', type: 'button', onclick: async () => {
          clear(out);
          if (!pick.value) { out.append(msg('Choose a report form first.')); return; }
          try { const r = await api('POST', `/api/job-reports/${jobId}`, { template: pick.value }); nav(`report/${r.id}`); } catch (err) { out.append(msg(err.message)); }
        },
      }, 'Start report')), out) : null);
}

export async function renderReport({ view, nav }, id) {
  const d = await api('GET', `/api/reports/${id}`);
  const lock = !d.canEdit;
  const inputs = Object.fromEntries(d.form.fields.map((f) => [f.key, el('input', { value: d.data.values[f.key] || '', disabled: lock, autocomplete: 'off' })]));
  const types = el('datalist', { id: 'bendTypes' }, d.form.types.map((t) => el('option', { value: t })));
  const results = el('datalist', { id: 'bendResults' }, d.form.results.map((t) => el('option', { value: t })));
  const rows = [];
  const list = el('div', { class: 'stack' });
  const addRow = (r = {}) => {
    if (rows.length >= d.form.maxRows) return;
    const row = { type: el('input', { list: 'bendTypes', value: r.type || '', placeholder: 'Type', disabled: lock }), result: el('input', { list: 'bendResults', value: r.result || '', placeholder: 'Result', disabled: lock }) };
    row.node = el('div', { class: 'grid' }, row.type, row.result, lock ? null : el('div', {}, el('button', { class: 'btn small', type: 'button', onclick: () => { rows.splice(rows.indexOf(row), 1); row.node.remove(); } }, 'Remove')));
    rows.push(row); list.append(row.node);
  };
  d.data.rows.forEach(addRow);
  const read = () => ({ values: Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value])), rows: rows.map((r) => ({ type: r.type.value, result: r.result.value })) });
  const out = el('div');
  const save = async () => { clear(out); await api('PUT', `/api/reports/${id}`, read()); };
  const act = (fn) => async (e) => { const b = e.currentTarget; b.disabled = true; try { await fn(); } catch (err) { out.append(msg(err.message)); } b.disabled = false; };

  add(view,
    el('div', { class: 'row' },
      el('button', { class: 'btn small', type: 'button', onclick: () => nav(`job/${d.job.id}`) }, `‹ ${d.job.labNumber}`), el('div', { class: 'grow' }),
      lock || d.revision ? null : el('button', { class: 'btn small', type: 'button', onclick: async () => { if (!window.confirm('Remove this report from the job?')) return; try { await api('DELETE', `/api/reports/${id}`); nav(`job/${d.job.id}`); } catch (err) { out.append(msg(err.message)); } } }, 'Remove report')),
    lock ? msg(d.status === 'draft' ? 'This job is archived, so the report can be opened but not changed.' : d.status === 'signed' ? 'This report is signed. It can no longer be changed; a signatory can start a revision.' : 'The tester has signed. The results are locked until a signatory approves the report or sends it back.', d.status === 'signed' ? 'ok' : 'warn') : null,
    card(d.form.title,
      el('p', { class: 'desc' }, d.job.materialDescription),
      el('dl', { class: 'facts' }, [['Customer', d.job.customer], ['Lab number', d.job.labNumber], ['Report number', d.job.reportNumber], ['Lab Letter', d.job.letter]].filter(([, v]) => v).map(([k, v]) => [el('dt', {}, k), el('dd', {}, v)])),
      el('div', { class: 'grid' }, d.form.fields.map((f) => el('label', { class: f.wide ? 'f wide' : 'f' }, f.label, inputs[f.key])))),
    card('Results', types, results,
      el('p', { class: 'hint' }, 'One line per specimen. Pick the wording from the lab\'s form or type your own.'),
      list, lock ? null : el('div', {}, el('button', { class: 'btn', type: 'button', onclick: () => addRow() }, 'Add a line'))),
    out,
    signingCard(d, { save: async () => { if (!lock) await save(); }, reload: async () => { clear(view); await renderReport({ view, nav }, id); } }),
    el('div', { class: 'row' },
      lock ? null : el('button', { class: 'btn primary', type: 'button', onclick: act(async () => { await save(); out.append(msg('Saved.', 'ok')); }) }, 'Save'),
      el('button', { class: 'btn', type: 'button', onclick: act(async () => { if (!lock) await save(); window.location.href = `/api/reports/${id}/draft.docx`; }) }, 'Download draft (Word)')),
    el('p', { class: 'hint' }, 'The draft is the lab\'s own report form as a Word file, for checking. The signed report is made as a PDF when the last signature goes on.'));
}

// A box to sign in with a finger, stylus or mouse. read() gives the signature as a
// PNG cropped to the ink, or null when nothing has been drawn.
function signaturePad() {
  const canvas = el('canvas', { class: 'sigpad', width: '1200', height: '400' });
  const ctx = canvas.getContext('2d');
  ctx.lineWidth = 8; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#14246b';
  let last = null; let inked = false;
  const at = (e) => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) * (canvas.width / r.width), (e.clientY - r.top) * (canvas.height / r.height)]; };
  canvas.addEventListener('pointerdown', (e) => { e.preventDefault(); canvas.setPointerCapture(e.pointerId); last = at(e); ctx.beginPath(); ctx.arc(last[0], last[1], 4, 0, Math.PI * 2); ctx.fillStyle = ctx.strokeStyle; ctx.fill(); inked = true; });
  canvas.addEventListener('pointermove', (e) => { if (!last) return; e.preventDefault(); const p = at(e); ctx.beginPath(); ctx.moveTo(last[0], last[1]); ctx.lineTo(p[0], p[1]); ctx.stroke(); last = p; });
  const stop = () => { last = null; };
  canvas.addEventListener('pointerup', stop); canvas.addEventListener('pointercancel', stop);
  return {
    node: canvas,
    clear() { ctx.clearRect(0, 0, canvas.width, canvas.height); inked = false; },
    read() {
      if (!inked) return null;
      const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let x0 = canvas.width; let y0 = canvas.height; let x1 = 0; let y1 = 0;
      for (let y = 0; y < canvas.height; y += 1) for (let x = 0; x < canvas.width; x += 1) if (px[(y * canvas.width + x) * 4 + 3] > 20) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      if (x1 - x0 < 60 || y1 - y0 < 20) return null; // a dot or a slip is not a signature
      const pad = 8; x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(canvas.width, x1 + pad); y1 = Math.min(canvas.height, y1 + pad);
      const cut = document.createElement('canvas'); cut.width = x1 - x0; cut.height = y1 - y0;
      cut.getContext('2d').drawImage(canvas, x0, y0, cut.width, cut.height, 0, 0, cut.width, cut.height);
      return cut.toDataURL('image/png');
    },
  };
}

function signingCard(d, { save, reload }) {
  const s = d.signing;
  const out = el('div');
  const run = (fn) => async (e) => { const b = e.currentTarget; b.disabled = true; clear(out); try { await fn(); await reload(); } catch (err) { out.append(msg(err.message)); b.disabled = false; } };
  const steps = el('table', {}, el('tbody', {}, s.steps.map((st) => el('tr', {},
    el('th', {}, st.label), el('td', {}, st.nameLine ? `${st.nameLine}, ${when(st.at)}` : (s.next === st.role ? 'Waiting for signature' : 'Not yet')),
    el('td', {}, el('span', { class: `tag ${st.nameLine ? '' : 'warn'}` }, st.nameLine ? 'Signed' : 'Open'))))));
  const body = [steps];
  if (s.file) body.push(el('div', {}, el('a', { class: 'btn primary', href: s.file.url, target: '_blank', rel: 'noopener' }, 'Open the signed report (PDF)'), el('span', { class: 'hint' }, `  ${s.file.name}, also under Files on the job.`)));
  if (s.canSign) {
    const pad = signaturePad();
    const title = el('input', { value: s.title || '', placeholder: 'For example: AWS CWI, or General Manager', maxlength: '60' });
    const remember = el('input', { type: 'checkbox', checked: !s.hasSaved });
    const name = () => el('p', { class: 'hint' }, 'Your name and title print under the signature. Signing locks the results.');
    const send = (extra) => run(async () => { await save(); await api('POST', `/api/reports/${d.id}/sign`, { title: title.value, ...extra() }); });
    body.push(el('div', { class: 'stack' },
      el('b', {}, `${s.nextLabel}: your signature`),
      el('label', { class: 'f' }, 'Title after your name', title),
      s.hasSaved ? el('div', { class: 'stack' },
        el('img', { class: 'sigsaved', src: `/api/me/signature.png?${Date.now()}`, alt: 'Your saved signature' }),
        el('div', { class: 'row' }, el('button', { class: 'btn primary', type: 'button', onclick: send(() => ({ useSaved: true })) }, 'Sign with my saved signature')),
        el('p', { class: 'hint' }, 'Or sign fresh below.')) : null,
      el('div', { class: 'sigwrap' }, pad.node),
      el('div', { class: 'row' },
        el('button', { class: `btn ${s.hasSaved ? '' : 'primary'}`, type: 'button', onclick: send(() => { const image = pad.read(); if (!image) throw new Error('Draw your signature in the box first.'); return { image, remember: remember.checked }; }) }, 'Sign'),
        el('button', { class: 'btn', type: 'button', onclick: () => pad.clear() }, 'Clear'),
        el('label', { class: 'check' }, remember, s.hasSaved ? 'Replace my saved signature with this one' : 'Keep this signature for next time')),
      name()));
  } else if (s.next) {
    body.push(el('p', { class: 'hint' }, s.next === 'tester' ? 'Waiting for the tester (a tech or a signatory) to sign.' : 'Waiting for a signatory to approve and sign.'));
  }
  const more = el('div', { class: 'row' },
    s.canSendBack ? el('button', { class: 'btn', type: 'button', onclick: run(async () => { await api('POST', `/api/reports/${d.id}/send-back`); }) }, 'Send back for correction') : null,
    s.canRevise ? el('button', { class: 'btn', type: 'button', onclick: run(async () => { if (!window.confirm('Start a revision? The signed PDF stays on the job, and the revision must be signed again.')) throw new Error('Nothing was changed.'); await api('POST', `/api/reports/${d.id}/revise`); }) }, 'Start a revision') : null);
  body.push(more, out);
  return el('section', { class: 'card' }, el('h2', {}, d.revision ? `Signatures · Rev ${d.revision}` : 'Signatures'), el('div', { class: 'body' }, body));
}
