// Reference lists: equipment and calibration, NDE consumables, work instructions, certifications.
import { add, api, clear, el, when } from './common.js';

const msg = (text, kind = 'bad') => el('p', { class: `msg ${kind}`, role: 'alert' }, text);
const state = { kind: 'equipment', showOff: false };
const shortDate = (iso) => (iso ? `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}/${iso.slice(0, 4)}` : '');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const inDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

// 'late', 'soon' (within 30 days) or '' for a watched date.
const urgency = (iso) => (!iso ? '' : iso < today() ? 'late' : iso <= inDays(30) ? 'soon' : '');
const dateCell = (iso) => {
  const u = urgency(iso);
  return [shortDate(iso), u ? el('span', { class: `tag ${u === 'late' ? 'off' : 'warn'}` }, u === 'late' ? 'Overdue' : 'Due soon') : null];
};

export async function renderReference({ view }) {
  const d = await api('GET', '/api/reference');
  const kind = d.kinds.find((k) => k.id === state.kind) || d.kinds[0];
  const redraw = async () => { clear(view); await renderReference({ view }); };
  const flagged = (k) => d.items.filter((i) => i.kind === k.id && i.active && k.fields.some((f) => f.watch && urgency(i.data[f.key]))).length;

  const overdue = d.kinds.flatMap((k) => d.items.filter((i) => i.kind === k.id && i.active).flatMap((i) => k.fields.filter((f) => f.watch && urgency(i.data[f.key]) === 'late')
    .map((f) => `${k.title.map((t) => i.data[t]).filter(Boolean).join(' ')} (${f.label.toLowerCase()} ${shortDate(i.data[f.key])})`)));
  add(view,
    overdue.length ? msg(`Past due: ${overdue.join('; ')}.`) : null,
    el('div', { class: 'pills' }, d.kinds.map((k) => el('button', {
      type: 'button', class: 'pill', 'aria-pressed': String(k.id === kind.id), onclick: () => { state.kind = k.id; redraw(); },
    }, `${k.label} (${d.items.filter((i) => i.kind === k.id && i.active).length})`, flagged(k) ? ` · ${flagged(k)} to check` : ''))));

  const editing = el('div');
  const openForm = (item) => {
    const inputs = Object.fromEntries(kind.fields.map((f) => {
      const value = item ? item.data[f.key] || '' : '';
      const input = f.type === 'select'
        ? el('select', {}, el('option', { value: '' }, ''), f.options.map((o) => el('option', { value: o, selected: o === value }, o)))
        : el('input', { type: f.type === 'date' ? 'date' : 'text', value, maxlength: String(f.max || 120) });
      return [f.key, input];
    }));
    const out = el('div');
    clear(editing).append(el('section', { class: 'card' }, el('h2', {}, item ? `Edit ${kind.one}` : `Add a ${kind.one}`), el('form', {
      class: 'body', onsubmit: async (e) => {
        e.preventDefault(); clear(out);
        const data = Object.fromEntries(Object.entries(inputs).map(([k, n]) => [k, n.value]));
        try {
          if (item) await api('PATCH', `/api/reference/${kind.id}/${item.id}`, { data }); else await api('POST', `/api/reference/${kind.id}`, { data });
          await redraw();
        } catch (err) { out.append(msg(err.message)); }
      },
    },
    el('div', { class: 'grid' }, kind.fields.filter((f) => !f.wide).map((f) => el('label', { class: 'f' }, f.label, inputs[f.key]))),
    kind.fields.filter((f) => f.wide).map((f) => el('label', { class: 'f' }, f.label, inputs[f.key])),
    out, el('div', { class: 'row' }, el('button', { class: 'btn primary', type: 'submit' }, 'Save'), el('button', { class: 'btn', type: 'button', onclick: () => clear(editing) }, 'Cancel')))));
    editing.scrollIntoView({ block: 'nearest' });
  };

  const items = d.items.filter((i) => i.kind === kind.id && (state.showOff || i.active));
  const cols = kind.fields.filter((f) => !f.wide);
  const hidden = d.items.filter((i) => i.kind === kind.id && !i.active).length;
  add(view,
    el('div', { class: 'row' },
      d.canEdit ? el('button', { class: 'btn primary', type: 'button', onclick: () => openForm(null) }, `Add a ${kind.one}`) : el('span', { class: 'hint' }, 'The office and signatories keep these lists.'),
      hidden ? el('label', { class: 'inline' }, el('input', { type: 'checkbox', checked: state.showOff, onchange: (e) => { state.showOff = e.target.checked; redraw(); } }), `Show ${hidden} retired`) : null),
    editing,
    el('section', { class: 'card' }, el('h2', {}, kind.label),
      items.length ? el('div', { class: 'scroll' }, el('table', {},
        el('thead', {}, el('tr', {}, [...cols.map((f) => f.label), ''].map((h) => el('th', {}, h)))),
        el('tbody', {}, items.map((i) => el('tr', { class: i.active ? '' : 'off' },
          cols.map((f, n) => el('td', {}, f.type === 'date' ? dateCell(i.data[f.key]) : n === 0 ? el('b', {}, i.data[f.key]) : i.data[f.key],
            n === 0 && i.data.notes ? el('div', { class: 'hint' }, i.data.notes) : null,
            n === 0 && !i.active ? el('span', { class: 'tag' }, 'Retired') : null)),
          el('td', {}, d.canEdit ? el('div', { class: 'acts' },
            el('button', { class: 'btn small', type: 'button', onclick: () => openForm(i) }, 'Edit'),
            el('button', { class: 'btn small', type: 'button', onclick: async () => { await api('PATCH', `/api/reference/${kind.id}/${i.id}`, { active: !i.active }); await redraw(); } }, i.active ? 'Retire' : 'Bring back')) : null,
          i.updatedBy ? el('div', { class: 'hint' }, `${i.updatedBy}, ${when(i.updatedAt)}`) : null))))))
        : el('div', { class: 'body' }, el('p', { class: 'hint' }, `Nothing on this list yet.`))));
}
