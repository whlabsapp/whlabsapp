import { api, clear, el } from './common.js';

const root = document.getElementById('root');
const ERRORS = {
  google_off: 'Google sign-in is not set up yet.',
  google_failed: 'Google sign-in did not finish. Try again.',
  wrong_domain: 'Use your WH Labs Google account.',
  not_added: 'Your account has not been added to this app. Ask an admin to add you.',
};

let options = { google: false };
let tablet = { enrolled: false };

function message(text, kind = 'bad') {
  return el('p', { class: `msg ${kind}`, role: 'alert' }, text);
}

// ---- screens ----

function home(notice) {
  clear(root);
  const params = new URLSearchParams(location.search);
  const err = ERRORS[params.get('error')];
  if (err) root.append(message(err));
  if (notice) root.append(notice);

  if (tablet.enrolled) {
    root.append(el('h1', {}, 'Who is signing in?'));
    if (tablet.users.length === 0) {
      root.append(el('p', { class: 'hint' }, 'Nobody has a PIN yet. An admin can add people under People.'));
    }
    root.append(el('div', { class: 'people' }, tablet.users.map((u) =>
      el('button', { class: 'person', type: 'button', onclick: () => pinScreen(u) },
        el('b', {}, u.displayName), el('span', {}, u.department || '')))));
  } else {
    root.append(el('h1', {}, 'Sign in'));
  }

  const other = el('section', { class: 'card' },
    el('h2', {}, tablet.enrolled ? 'Office sign-in' : 'Sign in'),
    el('div', { class: 'body' },
      options.google
        ? el('a', { class: 'btn primary', href: '/auth/google' }, 'Sign in with Google')
        : el('p', { class: 'hint' }, 'Google sign-in is not set up yet.'),
      passwordForm()));
  root.append(other);
}

function passwordForm() {
  const user = el('input', { autocomplete: 'username', autocapitalize: 'off', spellcheck: 'false' });
  const pass = el('input', { type: 'password', autocomplete: 'current-password' });
  const out = el('div');
  const btn = el('button', { class: 'btn', type: 'submit' }, 'Sign in with app password');
  return el('form', {
    class: 'stack',
    onsubmit: async (e) => {
      e.preventDefault();
      clear(out); btn.disabled = true;
      try {
        const r = await api('POST', '/auth/password', { username: user.value, password: pass.value });
        if (r.mustChangePassword) newPasswordScreen(pass.value);
        else location.href = '/';
      } catch (err) {
        out.append(message(err.message));
      } finally { btn.disabled = false; }
    },
  },
  el('p', { class: 'hint' }, 'For app accounts that were given a password.'),
  el('div', { class: 'grid' }, el('label', { class: 'f' }, 'Username', user), el('label', { class: 'f' }, 'Password', pass)),
  out, el('div', {}, btn));
}

function newPasswordScreen(current) {
  clear(root);
  const a = el('input', { type: 'password', autocomplete: 'new-password' });
  const b = el('input', { type: 'password', autocomplete: 'new-password' });
  const out = el('div');
  root.append(el('h1', {}, 'Choose your own password'),
    el('p', { class: 'hint' }, 'You signed in with a temporary password. Pick a new one with at least 10 characters.'),
    el('form', {
      class: 'card', onsubmit: async (e) => {
        e.preventDefault(); clear(out);
        if (a.value !== b.value) return out.append(message('The two passwords do not match.'));
        try {
          await api('POST', '/auth/change-password', { currentPassword: current, newPassword: a.value });
          location.href = '/';
        } catch (err) { out.append(message(err.message)); }
      },
    }, el('div', { class: 'body' },
      el('div', { class: 'grid' }, el('label', { class: 'f' }, 'New password', a), el('label', { class: 'f' }, 'Again', b)),
      out, el('div', {}, el('button', { class: 'btn primary', type: 'submit' }, 'Save password')))));
}

// A number pad that collects 4 to 6 digits, then calls done(pin).
function pinPad(title, hint, done, onBack) {
  clear(root);
  let pin = '';
  const dots = el('div', { class: 'dots', 'aria-hidden': 'true' });
  const out = el('div');
  const go = el('button', { class: 'btn primary', type: 'button', disabled: true }, 'Continue');
  const draw = () => {
    clear(dots);
    for (let i = 0; i < Math.max(4, pin.length); i++) dots.append(el('i', { class: i < pin.length ? 'on' : '' }));
    go.disabled = pin.length < 4;
  };
  const submit = async () => {
    if (pin.length < 4) return;
    go.disabled = true; clear(out);
    try { await done(pin); } catch (err) { out.append(message(err.message)); pin = ''; draw(); }
  };
  go.addEventListener('click', submit);
  const key = (label, fn, cls) => el('button', { type: 'button', class: cls || '', onclick: fn }, label);
  const press = (d) => () => { if (pin.length < 6) { pin += d; draw(); } };
  const pad = el('div', { class: 'pad' },
    ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => key(d, press(d))),
    key('Clear', () => { pin = ''; draw(); }, 'wide'), key('0', press('0')), key('⌫', () => { pin = pin.slice(0, -1); draw(); }));
  const onKey = (e) => {
    if (/^\d$/.test(e.key)) press(e.key)();
    else if (e.key === 'Backspace') { pin = pin.slice(0, -1); draw(); }
    else if (e.key === 'Enter') submit();
  };
  document.addEventListener('keydown', onKey);
  const leave = () => document.removeEventListener('keydown', onKey);
  root.append(el('div', { class: 'pinbox' },
    el('h1', {}, title), el('p', { class: 'hint' }, hint), dots, out, pad,
    el('div', { class: 'row' },
      el('button', { class: 'btn', type: 'button', onclick: () => { leave(); onBack(); } }, 'Back'), go)));
  draw();
  return leave;
}

function pinScreen(user) {
  const leave = pinPad(user.displayName, 'Enter your PIN.', async (pin) => {
    const r = await api('POST', '/auth/pin', { userId: user.id, pin });
    leave();
    if (r.mustChangePin) choosePin(pin);
    else location.href = '/';
  }, () => home());
}

function choosePin(current) {
  const first = pinPad('Choose your own PIN', 'That was a temporary PIN. Pick 4 to 6 digits only you know.', async (pin) => {
    first();
    const second = pinPad('Enter it again', 'Type the same PIN once more.', async (again) => {
      if (again !== pin) throw new Error('That did not match. Try again, or go Back to start over.');
      await api('POST', '/auth/change-pin', { currentPin: current, newPin: pin });
      second();
      location.href = '/';
    }, () => choosePin(current));
  }, async () => { await api('POST', '/auth/logout'); home(); });
}

// ---- start ----

try {
  [options, tablet] = await Promise.all([api('GET', '/auth/options'), api('GET', '/api/tablet')]);
  if (tablet.enrolled) document.getElementById('deviceName').textContent = tablet.deviceName;
  home();
} catch {
  clear(root).append(message('The app could not be reached. Check the connection and reload.'));
}
