import { api, clear, el, when } from './common.js';
import { renderIntake } from './intake.js';
import { renderReference } from './reference.js';
import { renderReport } from './reports.js';
import { renderSync } from './sync.js';
import { renderArchive, renderBoard, renderEditJob, renderEditTests, renderJob, renderNewJob, renderPrint, renderSettings } from './jobs.js';

const view = document.getElementById('view');
const tabsEl = document.getElementById('tabs');
let me = null;
let adminOptions = null;

const msg = (text, kind = 'bad') => el('p', { class: `msg ${kind}`, role: 'alert' }, text);
const card = (title, ...body) => el('section', { class: 'card' }, el('h2', {}, title), el('div', { class: 'body' }, body));

async function signOut() {
  try { await api('POST', '/auth/logout'); } catch { /* go anyway */ }
  location.href = '/login';
}
document.getElementById('signOut').addEventListener('click', signOut);

// ---- tabs ----

const ctx = { view, nav: (route) => { if (location.hash === `#${route}`) route_(); else location.hash = route; } };
const isAdmin = () => me.user.roles.includes('admin') && me.session.kind === 'full';
const canManage = () => me.user.roles.includes('admin') || me.user.roles.includes('office');
const TABS = [
  { id: 'jobs', label: 'Labs', show: () => true, render: () => renderBoard(ctx) },
  { id: 'intake', label: 'Intake', show: () => canManage(), render: (id) => renderIntake(ctx, id) },
  { id: 'archive', label: 'Archive', show: () => true, render: () => renderArchive(ctx) },
  { id: 'reference', label: 'Reference', show: () => true, render: () => renderReference(ctx) },
  { id: 'settings', label: 'Settings', show: () => isAdmin(), render: (section) => renderSettingsSection(section) },
];
// What lives under Settings (admins only).
const SETTINGS = [
  { id: 'numbering', label: 'Numbering', render: () => renderSettings(ctx) },
  { id: 'spreadsheet', label: 'Spreadsheet', render: () => renderSync(ctx) },
  { id: 'people', label: 'People', render: renderPeople },
  { id: 'tablets', label: 'Tablets', render: renderTablets },
  { id: 'activity', label: 'Activity', render: renderActivity },
];
// Screens that are not tabs: which tab stays lit, and what to draw.
const PAGES = {
  job: { tab: 'jobs', render: (id) => renderJob(ctx, id) },
  edit: { tab: 'jobs', render: (id) => renderEditJob(ctx, id) },
  new: { tab: 'jobs', render: (arg) => renderNewJob(ctx, arg) },
  tests: { tab: 'jobs', render: (id) => renderEditTests(ctx, id) },
  print: { tab: 'jobs', render: (id) => renderPrint(ctx, id) },
  report: { tab: 'jobs', render: (id) => renderReport(ctx, id) },
  account: { tab: null, render: renderHome },
};
const subnavEl = document.getElementById('subnav');

function renderSettingsSection(section) {
  const current = SETTINGS.find((x) => x.id === section) || SETTINGS[0];
  subnavEl.hidden = false;
  for (const x of SETTINGS) {
    subnavEl.append(el('button', { type: 'button', 'aria-current': x.id === current.id ? 'page' : null, onclick: () => ctx.nav(`settings/${x.id}`) }, x.label));
  }
  return current.render();
}

let drawn = 0;
function route_() {
  const [name, arg] = location.hash.replace(/^#/, '').split('/');
  const page = PAGES[name];
  const tab = page ? TABS.find((t) => t.id === page.tab) : TABS.find((t) => t.id === name && t.show()) || TABS[0];
  clear(tabsEl);
  for (const t of TABS.filter((x) => x.show())) {
    tabsEl.append(el('button', { type: 'button', 'aria-current': tab && t.id === tab.id ? 'page' : null, onclick: () => ctx.nav(t.id) }, t.label));
  }
  clear(subnavEl).hidden = true;
  document.getElementById('userMenu').open = false;
  clear(view);
  window.scrollTo(0, 0);
  const mine = ++drawn;
  Promise.resolve().then(() => (page ? page.render(arg) : tab.render(arg))).catch((err) => {
    if (mine !== drawn) return;
    if (err.status === 401) location.href = '/login';
    else clear(view).append(msg(err.message));
  });
}
window.addEventListener('hashchange', route_);

// ---- home ----

async function renderHome() {
  const u = me.user;
  const rows = [
    ['Signed in as', u.displayName],
    ['Roles', u.roles.join(', ')],
    ['Department', u.department || 'None'],
    ['This session', me.session.kind === 'pin' ? `Tablet PIN on ${me.device ? me.device.name : 'a tablet'}` : 'Full sign-in'],
  ];
  view.append(card('My account',
    el('table', {}, el('tbody', {}, rows.map(([k, v]) => el('tr', {}, el('th', {}, k), el('td', {}, v))))),
    u.hasPin ? changePinForm() : el('p', { class: 'hint' }, 'You do not have a tablet PIN. An admin can give you one.')));
}

function changePinForm() {
  const cur = el('input', { type: 'password', inputmode: 'numeric', autocomplete: 'off', maxlength: '6' });
  const a = el('input', { type: 'password', inputmode: 'numeric', autocomplete: 'off', maxlength: '6' });
  const b = el('input', { type: 'password', inputmode: 'numeric', autocomplete: 'off', maxlength: '6' });
  const out = el('div');
  return el('form', {
    class: 'stack', onsubmit: async (e) => {
      e.preventDefault(); clear(out);
      if (a.value !== b.value) return out.append(msg('The two new PINs do not match.'));
      try {
        await api('POST', '/auth/change-pin', { currentPin: cur.value, newPin: a.value });
        cur.value = a.value = b.value = '';
        out.append(msg('PIN changed.', 'ok'));
      } catch (err) { out.append(msg(err.message)); }
    },
  },
  el('div', { class: 'grid' },
    el('label', { class: 'f' }, 'Current PIN', cur), el('label', { class: 'f' }, 'New PIN', a), el('label', { class: 'f' }, 'New PIN again', b)),
  out, el('div', {}, el('button', { class: 'btn', type: 'submit' }, 'Change my PIN')));
}

// ---- people ----

// Shows a temporary PIN or password once, large enough to copy down.
function onceBox(person, tempPin, tempPassword) {
  if (!tempPin && !tempPassword) return null;
  return el('div', { class: 'once', role: 'status' },
    el('b', {}, `Give this to ${person} now. It is shown only this once.`),
    tempPin ? el('div', {}, 'Temporary PIN: ', el('code', {}, tempPin)) : null,
    tempPassword ? el('div', {}, 'Temporary password: ', el('code', {}, tempPassword)) : null,
    el('p', { class: 'hint' }, 'They will be asked to choose their own the first time they use it.'));
}

async function renderPeople() {
  adminOptions = adminOptions || await api('GET', '/api/admin/options');
  const { users } = await api('GET', '/api/admin/users');
  const notice = el('div');

  // add form
  const name = el('input', { autocomplete: 'off' });
  const type = el('select', {}, el('option', { value: 'local' }, 'App account (no email needed)'), el('option', { value: 'google' }, `Google account (@${adminOptions.hostedDomain})`));
  const ident = el('input', { autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
  const identLabel = el('span', {}, 'Username');
  const dept = el('select', {}, el('option', { value: '' }, 'None'), adminOptions.departments.map((d) => el('option', { value: d }, d)));
  const roleBoxes = adminOptions.roles.map((r) => el('input', { type: 'checkbox', value: r, checked: r === 'tech' }));
  const withPin = el('input', { type: 'checkbox', checked: true });
  const withPassword = el('input', { type: 'checkbox' });
  const passwordWrap = el('label', {}, withPassword, 'Also give a password (for signing in away from the tablets)');
  const withInvite = el('input', { type: 'checkbox', checked: true });
  const inviteWrap = el('label', { hidden: true }, withInvite, 'Email them an invitation');
  type.addEventListener('change', () => {
    const g = type.value === 'google';
    identLabel.textContent = g ? 'Email' : 'Username';
    passwordWrap.hidden = g;
    withPin.checked = !g;
    inviteWrap.hidden = !g;
  });
  const addOut = el('div');
  const form = el('form', {
    class: 'stack', onsubmit: async (e) => {
      e.preventDefault(); clear(addOut); clear(notice);
      const g = type.value === 'google';
      try {
        const r = await api('POST', '/api/admin/users', {
          displayName: name.value, authType: type.value,
          email: g ? ident.value : undefined, username: g ? undefined : ident.value,
          department: dept.value, roles: roleBoxes.filter((b) => b.checked).map((b) => b.value),
          withPin: withPin.checked, withPassword: !g && withPassword.checked, invite: g && withInvite.checked,
        });
        const box = onceBox(r.user.displayName, r.tempPin, r.tempPassword);
        clear(view); await renderPeople();
        view.prepend(box || msg(`Added ${r.user.displayName}.${r.invite?.sent ? ` An invitation was emailed to ${r.user.email}.` : ''}`, 'ok'));
        if (r.invite && !r.invite.sent) view.prepend(inviteNotSent(r.user, r.invite));
        window.scrollTo(0, 0);
      } catch (err) { addOut.append(msg(err.message)); }
    },
  },
  el('div', { class: 'grid' },
    el('label', { class: 'f' }, 'Name', name), el('label', { class: 'f' }, 'Signs in with', type),
    el('label', { class: 'f' }, identLabel, ident), el('label', { class: 'f' }, 'Department', dept)),
  el('div', { class: 'checks' }, adminOptions.roles.map((r, i) => el('label', {}, roleBoxes[i], r))),
  el('div', { class: 'checks' }, el('label', {}, withPin, 'Give a tablet PIN'), passwordWrap, inviteWrap),
  el('p', { class: 'hint' }, 'Roles: admin manages people and tablets; office creates and edits labs; signatory releases final reports; tech enters results.'),
  addOut, el('div', {}, el('button', { class: 'btn primary', type: 'submit' }, 'Add person')));

  // What the admin sees when the email could not go out: why, and the wording to pass on by hand.
  const inviteNotSent = (u, r) => el('div', { class: 'msg warn', role: 'alert' },
    el('b', {}, `The invitation to ${u.email} was not sent. `), r.reason,
    el('p', {}, 'Until email is set up you can send this yourself:'),
    el('pre', { class: 'invite' }, `Subject: ${r.message.subject}\n\n${r.message.text}`));
  const invite = async (u, button) => {
    clear(notice); button.disabled = true;
    try {
      const r = await api('POST', `/api/admin/users/${u.id}/invite`);
      clear(view); await renderPeople();
      view.prepend(r.sent ? msg(`Invitation emailed to ${u.email}.`, 'ok') : inviteNotSent(u, r));
      window.scrollTo(0, 0);
    } catch (err) { notice.append(msg(err.message)); button.disabled = false; window.scrollTo(0, 0); }
  };
  const act = async (fn) => {
    clear(notice);
    try {
      const r = await fn();
      clear(view); await renderPeople();
      const box = r && onceBox(r.user.displayName, r.tempPin, r.tempPassword);
      if (box) { view.prepend(box); window.scrollTo(0, 0); }
    } catch (err) { notice.append(msg(err.message)); window.scrollTo(0, 0); }
  };

  const table = el('table', {},
    el('thead', {}, el('tr', {}, ['Name', 'Signs in with', 'Roles', '', 'Last sign-in', ''].map((h) => el('th', {}, h)))),
    el('tbody', {}, users.map((u) => el('tr', { class: u.active ? '' : 'off' },
      el('td', {}, el('b', {}, u.displayName), el('div', { class: 'hint' }, u.department || '')),
      el('td', {}, u.authType === 'google' ? u.email : u.username,
        el('div', {},
          u.authType === 'google' ? el('span', { class: 'tag' }, 'Google') : null,
          u.invitedAt && !u.lastLoginAt ? el('span', { class: 'tag warn', title: `Sent ${u.inviteCount} time${u.inviteCount === 1 ? '' : 's'}` }, `Invited ${when(u.invitedAt)}`) : null,
          u.hasPin ? el('span', { class: 'tag' }, u.mustChangePin ? 'Temp PIN' : 'PIN') : null,
          u.hasPassword ? el('span', { class: 'tag' }, u.mustChangePassword ? 'Temp password' : 'Password') : null,
          u.pinLocked || u.passwordLocked ? el('span', { class: 'tag warn' }, 'Locked') : null,
          u.active ? null : el('span', { class: 'tag off' }, 'Off'))),
      el('td', {}, u.roles.map((r) => el('span', { class: 'tag' }, r))),
      el('td', {}, u.active && u.id !== me.user.id ? el('button', { class: 'btn small', type: 'button', onclick: async () => { try { await api('POST', `/api/admin/view-as/${u.id}`); location.href = '/'; } catch (err) { clear(notice).append(msg(err.message)); } } }, 'View as') : null),
      el('td', {}, when(u.lastLoginAt)),
      el('td', {}, el('div', { class: 'acts' },
        el('button', { class: 'btn small', type: 'button', onclick: () => editPerson(u) }, 'Edit'),
        u.email && u.active && !u.lastLoginAt ? el('button', { class: 'btn small', type: 'button', onclick: (e) => invite(u, e.currentTarget) }, u.invitedAt ? 'Resend invite' : 'Invite') : null,
        el('button', { class: 'btn small', type: 'button', onclick: () => act(() => api('POST', `/api/admin/users/${u.id}/reset-pin`)) }, u.hasPin ? 'Reset PIN' : 'Give PIN'),
        u.authType === 'local' ? el('button', { class: 'btn small', type: 'button', onclick: () => act(() => api('POST', `/api/admin/users/${u.id}/reset-password`)) }, u.hasPassword ? 'Reset password' : 'Give password') : null,
        el('button', { class: `btn small ${u.active ? 'danger' : ''}`, type: 'button', onclick: () => act(() => api('PATCH', `/api/admin/users/${u.id}`, { active: !u.active }).then(() => null)) }, u.active ? 'Turn off' : 'Turn on')))))));

  view.append(notice, card('Add a person', form), el('section', { class: 'card' }, el('h2', {}, `People (${users.length})`), el('div', { class: 'scroll' }, table)));
}

function editPerson(u) {
  clear(view);
  const name = el('input', { value: u.displayName });
  const dept = el('select', {}, el('option', { value: '' }, 'None'), adminOptions.departments.map((d) => el('option', { value: d, selected: d === u.department }, d)));
  const roleBoxes = adminOptions.roles.map((r) => el('input', { type: 'checkbox', value: r, checked: u.roles.includes(r) }));
  const out = el('div');
  view.append(card(`Edit ${u.displayName}`, el('form', {
    class: 'stack', onsubmit: async (e) => {
      e.preventDefault(); clear(out);
      try {
        await api('PATCH', `/api/admin/users/${u.id}`, { displayName: name.value, department: dept.value, roles: roleBoxes.filter((b) => b.checked).map((b) => b.value) });
        ctx.nav('settings/people');
      } catch (err) { out.append(msg(err.message)); }
    },
  },
  el('div', { class: 'grid' }, el('label', { class: 'f' }, 'Name', name), el('label', { class: 'f' }, 'Department', dept)),
  el('div', { class: 'checks' }, adminOptions.roles.map((r, i) => el('label', {}, roleBoxes[i], r))),
  out,
  el('div', { class: 'row' }, el('button', { class: 'btn primary', type: 'submit' }, 'Save'), el('button', { class: 'btn', type: 'button', onclick: () => ctx.nav('settings/people') }, 'Cancel')))));
}

// ---- tablets ----

async function renderTablets() {
  const { devices, thisDeviceId } = await api('GET', '/api/admin/devices');
  const out = el('div');
  const name = el('input', { placeholder: 'e.g. NDE tablet', autocomplete: 'off' });
  const enrol = thisDeviceId
    ? el('p', { class: 'msg ok' }, 'This device is set up as a tablet. People with a PIN can sign in on it from the sign-in screen.')
    : el('form', {
      class: 'stack', onsubmit: async (e) => {
        e.preventDefault(); clear(out);
        try { await api('POST', '/api/admin/devices', { name: name.value }); ctx.nav('settings/tablets'); } catch (err) { out.append(msg(err.message)); }
      },
    },
    el('p', { class: 'hint' }, 'Do this on the tablet itself. Afterwards its sign-in screen shows the list of people and asks only for a PIN. A PIN does not work on any device that has not been set up here.'),
    el('label', { class: 'f' }, 'Name for this tablet', name), out,
    el('div', {}, el('button', { class: 'btn primary', type: 'submit' }, 'Set up this device as a tablet')));

  const table = el('table', {},
    el('thead', {}, el('tr', {}, ['Tablet', 'Set up', 'Last used', ''].map((h) => el('th', {}, h)))),
    el('tbody', {}, devices.length ? devices.map((d) => el('tr', { class: d.revokedAt ? 'off' : '' },
      el('td', {}, el('b', {}, d.name), d.id === thisDeviceId ? el('span', { class: 'tag' }, 'This device') : null, d.revokedAt ? el('span', { class: 'tag off' }, 'Removed') : null),
      el('td', {}, `${when(d.enrolledAt)} by ${d.enrolledBy}`),
      el('td', {}, when(d.lastSeenAt)),
      el('td', {}, d.revokedAt ? null : el('button', {
        class: 'btn small danger', type: 'button', onclick: async (e) => {
          if (e.target.dataset.armed !== '1') { e.target.dataset.armed = '1'; e.target.textContent = 'Tap again to remove'; return; }
          try { await api('POST', `/api/admin/devices/${d.id}/revoke`); ctx.nav('settings/tablets'); } catch (err) { clear(out).append(msg(err.message)); }
        },
      }, 'Remove')))) : el('tr', {}, el('td', { colspan: '4' }, 'No tablets set up yet.'))));

  view.append(card('This device', enrol), el('section', { class: 'card' }, el('h2', {}, 'Tablets'), el('div', { class: 'scroll' }, table)));
}

// ---- activity ----

async function renderActivity() {
  const { entries } = await api('GET', '/api/admin/audit?limit=200');
  const table = el('table', {},
    el('thead', {}, el('tr', {}, ['When', 'Who', 'What', 'Where'].map((h) => el('th', {}, h)))),
    el('tbody', {}, entries.map((a) => el('tr', {},
      el('td', {}, when(a.at)), el('td', {}, a.userName || '—'),
      el('td', {}, a.action, a.entity ? ` (${a.entity} ${a.entityId})` : ''), el('td', {}, a.deviceName || '—')))));
  view.append(el('section', { class: 'card' }, el('h2', {}, 'Recent activity'), el('div', { class: 'scroll' }, table)));
}

// ---- start ----

try {
  me = await api('GET', '/api/me');
  // Someone still on a temporary PIN or password finishes that on the sign-in page.
  if ((me.session.kind === 'pin' && me.user.mustChangePin) || (me.session.kind === 'full' && me.user.authType === 'local' && me.user.mustChangePassword)) {
    await signOut();
  } else {
    document.getElementById('whoName').textContent = me.user.displayName;
    document.getElementById('whoRole').textContent = [...me.user.roles, me.user.department].filter(Boolean).filter((v, i, all) => all.findIndex((x) => x.toLowerCase() === v.toLowerCase()) === i).join(' · ');
    document.getElementById('whoInitials').textContent = me.user.displayName.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
    if (me.device) document.getElementById('deviceName').textContent = ` · ${me.device.name}`;
    document.getElementById('accountLink').addEventListener('click', () => ctx.nav('account'));
    // the menu closes when anything outside it is tapped
    document.addEventListener('click', (e) => { const m = document.getElementById('userMenu'); if (m.open && !m.contains(e.target)) m.open = false; });
    if (me.session.kind === 'pin') document.getElementById('signOut').textContent = 'Switch user';
    if (me.viewAs) {
      document.body.prepend(el('div', { class: 'viewas', role: 'status' },
        el('span', {}, el('b', {}, `Viewing as ${me.user.displayName}`), ` · view only, nothing can be changed · you are ${me.viewAs.admin}`),
        el('button', { class: 'btn small', type: 'button', onclick: async () => { await api('POST', '/api/view-as/stop'); location.href = '/#settings/people'; location.reload(); } }, 'Stop viewing')));
    }
    route_();
  }
} catch {
  location.href = '/login';
}
