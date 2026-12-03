// Settings → Spreadsheet: the one-way mirror of the lab's DASHBOARD sheet, and removing practice jobs.
import { add, api, clear, el, when } from './common.js';

const msg = (text, kind = 'bad') => el('p', { class: `msg ${kind}`, role: 'alert' }, text);
const card = (title, ...body) => el('section', { class: 'card' }, el('h2', {}, title), el('div', { class: 'body' }, body));

export async function renderSync({ view }) {
  const d = await api('GET', '/api/admin/sync');
  const redraw = async () => { clear(view); await renderSync({ view }); };
  const out = el('div');
  const busy = (btn, label) => { btn.disabled = true; btn.textContent = label; };
  const run = (full) => async (e) => {
    clear(out);
    const btn = e.currentTarget; const old = btn.textContent;
    busy(btn, full ? 'Importing… this can take a minute' : 'Syncing…');
    try {
      const r = await api('POST', '/api/admin/sync/run', { full });
      await redraw();
      view.prepend(msg(`Done in ${r.summary.seconds}s: ${r.summary.open} open lab${r.summary.open === 1 ? '' : 's'}${full ? `, ${r.summary.archived} archived` : ''}, ${r.summary.added} new to the app.`, 'ok'));
    } catch (err) { out.append(msg(err.message)); btn.disabled = false; btn.textContent = old; }
  };
  const last = (s) => (s ? `${when(s.at)} (${s.open} open${s.archived ? `, ${s.archived} archived` : ''}, ${s.added} new, ${s.seconds}s)` : 'never');

  add(view, card('Spreadsheet mirror',
    d.enabled
      ? msg('On. The app copies the DASHBOARD spreadsheet every few minutes while someone has the Labs board open. Labs from the spreadsheet are view-only here; notes and files can still be added.', 'ok')
      : msg('Off. Labs brought in from the spreadsheet can be edited in the app, and nothing more is copied from it.', 'warn'),
    d.state.error ? msg(`Last problem, ${when(d.state.error.at)}: ${d.state.error.message === 'not_shared' ? 'the app could not open the spreadsheet.' : d.state.error.message}`) : null,
    el('table', {}, el('tbody', {},
      el('tr', {}, el('th', {}, 'In the app from the spreadsheet'), el('td', {}, `${d.counts.open} open, ${d.counts.archived} archived`)),
      el('tr', {}, el('th', {}, 'Last quick sync'), el('td', {}, last(d.state.lastQuick))),
      el('tr', {}, el('th', {}, 'Last full import'), el('td', {}, last(d.state.lastFull))),
      el('tr', {}, el('th', {}, 'Spreadsheet'), el('td', {}, el('a', { href: `https://docs.google.com/spreadsheets/d/${d.sheetId}/edit`, target: '_blank', rel: 'noopener' }, 'DASHBOARD - Process Traveler'))),
      el('tr', {}, el('th', {}, 'App account to share it with'), el('td', {}, d.account || 'shown once the app is running on Google Cloud')))),
    out,
    el('div', { class: 'row' },
      el('button', { class: 'btn primary', type: 'button', onclick: run(true) }, 'Full import (open labs and archive)'),
      el('button', { class: 'btn', type: 'button', onclick: run(false) }, 'Sync open labs now'),
      el('button', {
        class: 'btn', type: 'button', onclick: async () => { await api('POST', '/api/admin/sync', { enabled: !d.enabled }); await redraw(); },
      }, d.enabled ? 'Turn the mirror off (cutover)' : 'Turn the mirror on')),
    el('p', { class: 'hint' }, 'One way only: nothing in the app is written back to the spreadsheet. Turn the mirror off on the day the lab stops using the spreadsheet; from then on those labs are edited here.')));

  const confirm = el('input', { placeholder: 'Type DELETE', autocomplete: 'off', autocapitalize: 'characters' });
  const delOut = el('div');
  add(view, card('Practice labs',
    el('p', {}, d.counts.practice ? `There ${d.counts.practice === 1 ? 'is 1 practice lab' : `are ${d.counts.practice} practice labs`} with TEST numbers.` : 'There are no practice labs.'),
    d.counts.practice ? el('form', {
      class: 'stack', onsubmit: async (e) => {
        e.preventDefault(); clear(delOut);
        try { const r = await api('DELETE', '/api/admin/practice-jobs', { confirm: confirm.value.trim() }); await redraw(); view.prepend(msg(`Removed ${r.removed} practice lab${r.removed === 1 ? '' : 's'}.`, 'ok')); } catch (err) { delOut.append(msg(err.message)); }
      },
    },
    el('p', { class: 'hint' }, 'This removes every TEST lab with its notes and files for good, and starts practice numbering over. Real labs are not touched. It cannot be undone.'),
    el('div', { class: 'grid' }, el('label', { class: 'f' }, 'To confirm', confirm)), delOut,
    el('div', {}, el('button', { class: 'btn danger', type: 'submit' }, 'Delete all practice labs'))) : null));
}
