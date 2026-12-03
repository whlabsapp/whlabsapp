// Results entry and draft reports for a job.
import { add, api, clear, el, when } from './common.js';

const msg = (text, kind = 'bad') => el('p', { class: `msg ${kind}`, role: 'alert' }, text);
const card = (title, ...body) => el('section', { class: 'card' }, el('h2', {}, title), el('div', { class: 'body' }, body));

// The Reports card on a job's page.
export async function drawReports(box, jobId, nav) {
  const d = await api('GET', `/api/job-reports/${jobId}`);
  if (!d.canAdd && !d.reports.length) { box.hidden = true; return; }
  const pick = el('select', {}, el('option', { value: '' }, 'Choose a report form…'), d.templates.map((t) => el('option', { value: t.id }, t.title)));
  const out = el('div');
  add(box,
    d.reports.length ? el('table', {}, el('tbody', {}, d.reports.map((r) => el('tr', {},
      el('td', {}, el('b', {}, r.title), el('div', { class: 'hint' }, `${r.done} of ${r.rows} results entered · ${r.updatedBy || ''} ${when(r.updatedAt)}`)),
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
      lock ? null : el('button', { class: 'btn small', type: 'button', onclick: async () => { if (!window.confirm('Remove this report from the job?')) return; try { await api('DELETE', `/api/reports/${id}`); nav(`job/${d.job.id}`); } catch (err) { out.append(msg(err.message)); } } }, 'Remove report')),
    lock ? msg('This job is archived, so the report can be opened but not changed.', 'warn') : null,
    card(d.form.title,
      el('p', { class: 'desc' }, d.job.materialDescription),
      el('dl', { class: 'facts' }, [['Customer', d.job.customer], ['Lab number', d.job.labNumber], ['Report number', d.job.reportNumber], ['Lab Letter', d.job.letter]].filter(([, v]) => v).map(([k, v]) => [el('dt', {}, k), el('dd', {}, v)])),
      el('div', { class: 'grid' }, d.form.fields.map((f) => el('label', { class: f.wide ? 'f wide' : 'f' }, f.label, inputs[f.key])))),
    card('Results', types, results,
      el('p', { class: 'hint' }, 'One line per specimen. Pick the wording from the lab\'s form or type your own.'),
      list, lock ? null : el('div', {}, el('button', { class: 'btn', type: 'button', onclick: () => addRow() }, 'Add a line'))),
    out,
    el('div', { class: 'row' },
      lock ? null : el('button', { class: 'btn primary', type: 'button', onclick: act(async () => { await save(); out.append(msg('Saved.', 'ok')); }) }, 'Save'),
      el('button', { class: 'btn', type: 'button', onclick: act(async () => { if (!lock) await save(); window.location.href = `/api/reports/${id}/draft.docx`; }) }, 'Download draft (Word)')),
    el('p', { class: 'hint' }, 'The draft is the lab\'s own report form, filled in and unsigned. Review it in Word and sign it as you do today.'));
}
