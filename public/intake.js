// Intake: hand the app a customer's request, check what it understood, create the jobs.
import { add, api, clear, el, upload, when } from './common.js';
import { loadOptions, testSummary } from './jobs.js';

const msg = (text, kind = 'bad') => el('p', { class: `msg ${kind}`, role: 'alert' }, text);
const card = (title, ...body) => el('section', { class: 'card' }, el('h2', {}, title), el('div', { class: 'body' }, body));
const STATUS = { new: ['Not read yet', 'warn'], read: ['Ready to review', 'warn'], failed: ['Could not be read', 'off'], used: ['Jobs created', ''] };
const money = (d) => (d === null || d === undefined ? '' : d < 0.01 ? 'under 1 cent' : `about $${d.toFixed(2)}`);

export async function renderIntake({ view, nav }, id) {
  await loadOptions();
  if (id) return renderOne({ view, nav }, id);
  const d = await api('GET', '/api/intakes');
  if (!d.ready) add(view, msg('Reading requests is not switched on yet: the Claude API key has not reached the app. Jobs can still be entered by hand.', 'warn'));

  const pick = el('input', { type: 'file', accept: d.accept, multiple: true });
  const note = el('textarea', { rows: '5', placeholder: 'Paste the customer\'s email here, or type what they asked for at the counter.' });
  const out = el('div');
  const go = el('button', { class: 'btn primary', type: 'submit', disabled: !d.ready }, 'Read this request');
  add(view, el('form', {
    class: 'stack', onsubmit: async (e) => {
      e.preventDefault(); clear(out);
      const files = [...pick.files];
      if (!files.length && !note.value.trim()) { out.append(msg('Add the customer\'s files, paste their email, or both.')); return; }
      if (files.length > d.maxFiles) { out.append(msg(`Add ${d.maxFiles} files at most.`)); return; }
      const big = files.find((f) => f.size > d.maxBytes);
      if (big) { out.append(msg(`${big.name} is too big (25 MB at most).`)); return; }
      go.disabled = true;
      try {
        const made = await api('POST', '/api/intakes', { note: note.value });
        for (const [i, f] of files.entries()) {
          go.textContent = `Adding file ${i + 1} of ${files.length}…`;
          await upload(`/api/intakes/${made.id}/files?name=${encodeURIComponent(f.name)}`, f);
        }
        go.textContent = 'Reading… this takes up to a minute';
        await api('POST', `/api/intakes/${made.id}/read`);
        nav(`intake/${made.id}`);
      } catch (err) { out.append(msg(err.message)); go.disabled = false; go.textContent = 'Read this request'; }
    },
  },
  card('New request',
    el('p', { class: 'hint' }, 'Add everything the customer sent: the PO, their form, photos of handwritten notes, a saved email. The app reads it and fills in the job for you to check. Nothing is created until you say so.'),
    el('label', { class: 'f' }, 'Files or photos', pick),
    el('label', { class: 'f' }, 'Email text or your own notes (optional)', note),
    out, el('div', {}, go))));

  add(view, el('section', { class: 'card' }, el('h2', {}, 'Recent requests'),
    d.intakes.length ? el('div', { class: 'scroll' }, el('table', {}, el('tbody', {}, d.intakes.map((i) => {
      const [label, tone] = STATUS[i.status] || [i.status, ''];
      return el('tr', {},
        el('td', {}, el('b', {}, i.summary || i.files || 'Pasted text'), el('div', { class: 'hint' }, [i.files, `${i.by}, ${when(i.at)}`].filter(Boolean).join(' · '))),
        el('td', {}, el('span', { class: `tag ${tone}` }, i.status === 'used' ? `${i.created} job${i.created === 1 ? '' : 's'} created` : label)),
        el('td', {}, el('button', { class: 'btn small', type: 'button', onclick: () => nav(`intake/${i.id}`) }, 'Open')));
    })))) : el('div', { class: 'body' }, el('p', { class: 'hint' }, 'No requests yet.'))));
}

async function renderOne({ view, nav }, id) {
  const d = await api('GET', `/api/intakes/${id}`);
  const redo = async (fn) => { try { await fn(); clear(view); await renderOne({ view, nav }, id); } catch (err) { view.prepend(msg(err.message)); } };
  add(view, el('div', { class: 'row' },
    el('button', { class: 'btn small', type: 'button', onclick: () => nav('intake') }, '‹ Requests'), el('div', { class: 'grow' }),
    el('button', { class: 'btn small', type: 'button', onclick: async () => { await api('POST', `/api/intakes/${id}/dismiss`); nav('intake'); } }, 'Remove from the list')));

  add(view, card('What was sent',
    d.files.length ? el('table', {}, el('tbody', {}, d.files.map((f) => el('tr', {},
      el('td', {}, el('a', { href: `/api/intakes/${id}/files/${f.id}`, target: '_blank', rel: 'noopener' }, f.name)),
      el('td', {}, f.detail || ''))))) : null,
    d.note ? el('div', {}, el('b', {}, 'Typed in:'), el('p', { class: 'desc small' }, d.note.length > 600 ? `${d.note.slice(0, 600)}…` : d.note)) : null,
    d.usage ? el('p', { class: 'hint' }, `Read by ${d.usage.model}: ${d.usage.inputTokens.toLocaleString('en-US')} tokens in, ${d.usage.outputTokens.toLocaleString('en-US')} out${d.usage.dollars === null ? '' : `, ${money(d.usage.dollars)}`}.`) : null));

  if (d.status === 'failed' || d.status === 'new') {
    add(view, d.status === 'failed' ? msg(`This request could not be read: ${d.error}`) : msg('This request has not been read yet.', 'warn'),
      el('div', {}, el('button', { class: 'btn primary', type: 'button', onclick: (e) => { e.currentTarget.disabled = true; e.currentTarget.textContent = 'Reading…'; redo(() => api('POST', `/api/intakes/${id}/read`)); } }, 'Read it now')));
    return;
  }
  const r = d.result;
  add(view, card('What is being asked', el('p', { class: 'desc' }, r.summary || 'No summary.'),
    r.questions.length ? el('div', {}, el('b', {}, 'To ask the customer before starting:'), el('ul', { class: 'plain' }, r.questions.map((q) => el('li', {}, q)))) : null));
  if (!r.jobs.length) add(view, msg('No jobs could be made out from this request. Enter the job by hand; the files above can be attached to it afterwards.', 'warn'));

  r.jobs.forEach((j, n) => {
    const made = d.created[n] || [];
    const tests = j.jobType === 'welding' ? j.operations.map((o, i) => [`Operation ${i + 1}`, '', [o.description, o.documentRef].filter(Boolean).join(' · ')]) : testSummary(j.form);
    const flags = [j.rush && 'Rush', j.witness && 'Customer witness', j.failureAnalysis && 'Failure analysis', j.nuclear && 'Nuclear 10CFR', j.litigation && 'Litigation', j.asme && 'ASME'].filter(Boolean);
    const facts = [['Customer', j.customer], ['Contact', [j.customerRep, j.customerPhone, j.customerEmail].filter(Boolean).join(' · ')], ['PO', j.poNumber], ['Tag / job no.', j.tagNumber],
      ['Due', j.dueOn], ['Special', flags.join(', ')], ['Coupons', j.coupons > 1 ? `${j.coupons} identical` : ''], ['Remarks', j.remarks]].filter(([, v]) => v);
    add(view, el('section', { class: 'card' },
      el('h2', {}, `Job ${n + 1} of ${r.jobs.length}: ${j.jobType === 'welding' ? 'welding' : 'testing'}`),
      el('div', { class: 'body' },
        el('p', { class: 'desc' }, j.materialDescription || '(no description found)'),
        el('dl', { class: 'facts' }, facts.map(([k, v]) => [el('dt', {}, k), el('dd', {}, v)])),
        tests.length ? el('table', {}, el('tbody', {}, tests.map(([what, dept, text]) => el('tr', {}, el('th', {}, what), el('td', {}, text), el('td', {}, dept)))))
          : el('p', { class: 'hint' }, 'No tests could be matched to the traveler.'),
        j.check.length ? el('div', { class: 'msg warn' }, el('b', {}, 'Please verify: '), el('ul', { class: 'plain' }, j.check.map((c) => el('li', {}, c)))) : null,
        made.length ? msg(`Created: ${made.length} job${made.length === 1 ? '' : 's'}.`, 'ok') : null,
        el('div', { class: 'row' },
          el('button', { class: `btn ${made.length ? '' : 'primary'}`, type: 'button', onclick: () => nav(`new/${id}-${n}`) }, made.length ? 'Create another from this' : 'Review and create'),
          made.map((jobId) => el('button', { class: 'btn small', type: 'button', onclick: () => nav(`job/${jobId}`) }, 'Open job'))))));
  });
}
