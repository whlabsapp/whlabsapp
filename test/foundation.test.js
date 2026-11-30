import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, test } from 'node:test';
import { migrate } from '../scripts/migrate.js';
import { hashSecret, pinProblem, signToken, verifySecret, verifyToken } from '../src/secrets.js';
import { startApp } from './helpers.js';

let ctx;
let admin; // browser signed in as the first admin
before(async () => { ctx = await startApp(); });
after(async () => { await ctx.stop(); });

test('secrets: hashing, PIN rules, signed tokens', async () => {
  const hash = await hashSecret('482913');
  assert.ok(await verifySecret('482913', hash));
  assert.equal(await verifySecret('482914', hash), false);
  assert.equal(await verifySecret('482913', 'garbage'), false);

  assert.equal(pinProblem('4829'), null);
  assert.ok(pinProblem('123'));
  assert.ok(pinProblem('1111'));
  assert.ok(pinProblem('1234'));
  assert.ok(pinProblem('9876'));
  assert.ok(pinProblem('12a4'));

  const token = signToken({ u: '1', exp: Date.now() + 1000 }, 's'.repeat(32));
  assert.equal(verifyToken(token, 's'.repeat(32)).u, '1');
  assert.equal(verifyToken(token, 't'.repeat(32)), null);
  assert.equal(verifyToken(token.replace(/^./, 'x'), 's'.repeat(32)), null);
  assert.equal(verifyToken(signToken({ u: '1', exp: Date.now() - 1 }, 's'.repeat(32)), 's'.repeat(32)), null);
});

test('migrations can run twice without harm', async () => {
  await migrate(ctx.pool, undefined, () => {});
  const { rows } = await ctx.pool.query('SELECT count(*)::int AS n FROM schema_migrations');
  assert.equal(rows[0].n, fs.readdirSync(new URL('../db', import.meta.url)).filter((f) => f.endsWith('.sql')).length);
});

test('signed-out visitors are sent to sign in and get no data', async () => {
  const b = ctx.browser();
  assert.equal((await b.get('/')).location, '/login');
  assert.equal((await b.get('/api/me')).status, 401);
  assert.equal((await b.get('/api/admin/users')).status, 401);
  assert.equal((await b.get('/login')).status, 200);
  assert.deepEqual((await b.get('/api/tablet')).json, { enrolled: false });
  assert.equal((await b.get('/health')).json.ok, true);
});

test('Google sign-in: only whlabs.com, only people who were added; first admin is bootstrapped once', async () => {
  const outsider = ctx.browser();
  assert.match((await outsider.googleSignIn('someone@gmail.com')).location, /wrong_domain/);
  assert.match((await outsider.googleSignIn('spoof@whlabs.com')).location, /wrong_domain/);
  assert.match((await outsider.googleSignIn('ryan@whlabs.com')).location, /not_added/);
  assert.equal((await outsider.get('/api/me')).status, 401);

  // tampered state is refused
  const bad = ctx.browser();
  await bad.get('/auth/google');
  assert.match((await bad.get('/auth/google/callback?state=wrong&code=orders@whlabs.com')).location, /google_failed/);

  admin = ctx.browser();
  assert.equal((await admin.googleSignIn('orders@whlabs.com')).location, '/');
  const me = (await admin.get('/api/me')).json;
  assert.deepEqual(me.user.roles, ['admin']);
  assert.equal(me.session.kind, 'full');

  const admins = await ctx.pool.query("SELECT count(*)::int AS n FROM users WHERE 'admin' = ANY(roles)");
  assert.equal(admins.rows[0].n, 1);
});

test('requests that change things must come from our own pages', async () => {
  const noHeader = await admin.post('/api/admin/users', { displayName: 'X' }, { raw: true });
  assert.equal(noHeader.status, 403);
  const crossSite = await admin.post('/api/admin/users', { displayName: 'X' }, { headers: { Origin: 'https://evil.example' } });
  assert.equal(crossSite.status, 403);
});

let tech; // { id, tempPin }
test('admin adds a tech with an app account and gets a one-time temporary PIN', async () => {
  const bad = await admin.post('/api/admin/users', { displayName: 'A', authType: 'local', username: 'x', roles: ['tech'] });
  assert.equal(bad.status, 400);
  assert.equal((await admin.post('/api/admin/users', { displayName: 'Bob', authType: 'local', username: 'bob', roles: ['wizard'] })).status, 400);
  assert.equal((await admin.post('/api/admin/users', { displayName: 'Bob', authType: 'google', email: 'bob@gmail.com', roles: ['tech'] })).status, 400);
  // an admin app account needs a password, not only a PIN
  assert.equal((await admin.post('/api/admin/users', { displayName: 'Bob', authType: 'local', username: 'bob', roles: ['admin'] })).status, 400);

  const r = await admin.post('/api/admin/users', { displayName: 'Maria Lopez', authType: 'local', username: 'Maria', roles: ['tech'], department: 'NDE' });
  assert.equal(r.status, 201);
  assert.match(r.json.tempPin, /^\d{6}$/);
  assert.equal(r.json.tempPassword, null);
  assert.equal(r.json.user.username, 'maria');
  assert.equal(r.json.user.mustChangePin, true);
  tech = { id: r.json.user.id, tempPin: r.json.tempPin };

  assert.equal((await admin.post('/api/admin/users', { displayName: 'Other', authType: 'local', username: 'MARIA', roles: ['tech'] })).status, 409);

  // the PIN is stored only as a hash
  const row = (await ctx.pool.query('SELECT pin_hash FROM users WHERE id = $1', [tech.id])).rows[0];
  assert.ok(row.pin_hash.startsWith('scrypt$'));
  assert.ok(!row.pin_hash.includes(tech.tempPin));
});

let tablet; // browser enrolled as a tablet
test('a PIN works only on an enrolled tablet', async () => {
  const phone = ctx.browser();
  const off = await phone.post('/auth/pin', { userId: tech.id, pin: tech.tempPin });
  assert.equal(off.status, 403);

  // admin signs in on the tablet and enrols it
  tablet = ctx.browser();
  await tablet.googleSignIn('orders@whlabs.com');
  assert.equal((await tablet.post('/api/admin/devices', { name: 'x' })).status, 400);
  const enrol = await tablet.post('/api/admin/devices', { name: 'NDE tablet' });
  assert.equal(enrol.status, 201);
  assert.equal((await tablet.post('/api/admin/devices', { name: 'Again' })).status, 409);
  await tablet.post('/auth/logout');

  const list = (await tablet.get('/api/tablet')).json;
  assert.equal(list.enrolled, true);
  assert.equal(list.deviceName, 'NDE tablet');
  assert.deepEqual(list.users.map((u) => u.displayName), ['Maria Lopez']);
});

test('first PIN sign-in forces the tech to choose their own PIN', async () => {
  assert.equal((await tablet.post('/auth/pin', { userId: tech.id, pin: '000000' })).status, 401);
  const r = await tablet.post('/auth/pin', { userId: tech.id, pin: tech.tempPin });
  assert.equal(r.status, 200);
  assert.equal(r.json.mustChangePin, true);

  assert.equal((await tablet.post('/auth/change-pin', { currentPin: tech.tempPin, newPin: '1234' })).status, 400);
  assert.equal((await tablet.post('/auth/change-pin', { currentPin: '999999', newPin: '4829' })).status, 400);
  assert.equal((await tablet.post('/auth/change-pin', { currentPin: tech.tempPin, newPin: tech.tempPin })).status, 400);
  assert.equal((await tablet.post('/auth/change-pin', { currentPin: tech.tempPin, newPin: '4829' })).status, 200);

  const me = (await tablet.get('/api/me')).json;
  assert.equal(me.user.mustChangePin, false);
  assert.equal(me.session.kind, 'pin');
  assert.equal(me.device.name, 'NDE tablet');

  await tablet.post('/auth/logout');
  assert.equal((await tablet.get('/api/me')).status, 401);
  assert.equal((await tablet.post('/auth/pin', { userId: tech.id, pin: tech.tempPin })).status, 401);
  assert.equal((await tablet.post('/auth/pin', { userId: tech.id, pin: '4829' })).status, 200);
});

test('a tablet PIN session cannot do admin work, even for an admin', async () => {
  assert.equal((await tablet.get('/api/admin/users')).status, 403);

  // give the admin a PIN and sign in with it on the tablet
  const adminId = (await admin.get('/api/me')).json.user.id;
  const pin = (await admin.post(`/api/admin/users/${adminId}/reset-pin`)).json.tempPin;
  const t2 = ctx.browser();
  t2.cookies.set('wh_device', tablet.cookies.get('wh_device'));
  assert.equal((await t2.post('/auth/pin', { userId: adminId, pin })).status, 200);
  const blocked = await t2.get('/api/admin/users');
  assert.equal(blocked.status, 403);
  // and the same admin with a full sign-in still can
  assert.equal((await admin.get('/api/admin/users')).status, 200);
});

test('five wrong PINs lock the account until an admin resets it', async () => {
  const t = ctx.browser();
  t.cookies.set('wh_device', tablet.cookies.get('wh_device'));
  for (let i = 0; i < 5; i++) assert.equal((await t.post('/auth/pin', { userId: tech.id, pin: '555000' })).status, 401);
  assert.equal((await t.post('/auth/pin', { userId: tech.id, pin: '4829' })).status, 429);

  const users = (await admin.get('/api/admin/users')).json.users;
  assert.equal(users.find((u) => u.id === tech.id).pinLocked, true);

  const reset = await admin.post(`/api/admin/users/${tech.id}/reset-pin`);
  assert.match(reset.json.tempPin, /^\d{6}$/);
  assert.equal((await t.post('/auth/pin', { userId: tech.id, pin: '4829' })).status, 401);
  const ok = await t.post('/auth/pin', { userId: tech.id, pin: reset.json.tempPin });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.mustChangePin, true);
  assert.equal((await t.post('/auth/change-pin', { currentPin: reset.json.tempPin, newPin: '7306' })).status, 200);
});

test('app password: temporary password must be changed; turning someone off signs them out', async () => {
  const r = await admin.post('/api/admin/users', { displayName: 'Dana Office', authType: 'local', username: 'dana', roles: ['office'], withPin: false, withPassword: true });
  assert.equal(r.status, 201);
  assert.equal(r.json.tempPin, null);
  const temp = r.json.tempPassword;
  assert.ok(temp.length >= 12);

  const b = ctx.browser();
  assert.equal((await b.post('/auth/password', { username: 'dana', password: 'nope' })).status, 401);
  assert.equal((await b.post('/auth/password', { username: 'nobody', password: 'nope' })).status, 401);
  const login = await b.post('/auth/password', { username: 'DANA', password: temp });
  assert.equal(login.status, 200);
  assert.equal(login.json.mustChangePassword, true);

  assert.equal((await b.post('/auth/change-password', { currentPassword: temp, newPassword: 'short' })).status, 400);
  assert.equal((await b.post('/auth/change-password', { currentPassword: temp, newPassword: 'a-much-longer-password' })).status, 200);
  assert.equal((await b.get('/api/me')).json.user.mustChangePassword, false);
  // office role is not admin
  assert.equal((await b.get('/api/admin/users')).status, 403);

  const off = await admin.patch(`/api/admin/users/${r.json.user.id}`, { active: false });
  assert.equal(off.status, 200);
  assert.equal((await b.get('/api/me')).status, 401);
  assert.equal((await b.post('/auth/password', { username: 'dana', password: 'a-much-longer-password' })).status, 401);
});

test('the only admin cannot be turned off or demoted', async () => {
  const adminId = (await admin.get('/api/me')).json.user.id;
  assert.equal((await admin.patch(`/api/admin/users/${adminId}`, { active: false })).status, 400);
  assert.equal((await admin.patch(`/api/admin/users/${adminId}`, { roles: ['office'] })).status, 400);

  // with a second admin it is allowed
  const second = await admin.post('/api/admin/users', { displayName: 'Ryan', authType: 'google', email: 'ryan@whlabs.com', roles: ['admin', 'signatory'] });
  assert.equal(second.status, 201);
  assert.equal(second.json.tempPin, null);
  const ryan = ctx.browser();
  assert.equal((await ryan.googleSignIn('ryan@whlabs.com')).location, '/');
  assert.equal((await ryan.patch(`/api/admin/users/${adminId}`, { roles: ['office'] })).status, 200);
  // the demoted admin's session was ended
  assert.equal((await admin.get('/api/me')).status, 401);
  // restore for later tests
  assert.equal((await ryan.patch(`/api/admin/users/${adminId}`, { roles: ['admin'] })).status, 200);
  assert.equal((await admin.googleSignIn('orders@whlabs.com')).location, '/');
});

test('removing a tablet ends its sessions and its PIN sign-in', async () => {
  const t = ctx.browser();
  t.cookies.set('wh_device', tablet.cookies.get('wh_device'));
  assert.equal((await t.post('/auth/pin', { userId: tech.id, pin: '7306' })).status, 200);
  assert.equal((await t.get('/api/me')).status, 200);

  const devices = (await admin.get('/api/admin/devices')).json.devices;
  assert.equal(devices.length, 1);
  assert.equal((await admin.post(`/api/admin/devices/${devices[0].id}/revoke`)).status, 200);

  assert.equal((await t.get('/api/me')).status, 401);
  assert.deepEqual((await t.get('/api/tablet')).json, { enrolled: false });
  assert.equal((await t.post('/auth/pin', { userId: tech.id, pin: '7306' })).status, 403);
});

test('the audit log records who did what and on which tablet', async () => {
  const { entries } = (await admin.get('/api/admin/audit?limit=500')).json;
  const actions = entries.map((e) => e.action);
  for (const expected of ['user.bootstrap_admin', 'login.google', 'user.created', 'device.enrolled', 'login.pin', 'login.pin.failed', 'user.pin_changed', 'user.pin_reset', 'user.updated', 'device.revoked']) {
    assert.ok(actions.includes(expected), `missing ${expected}`);
  }
  const pinLogin = entries.find((e) => e.action === 'login.pin');
  assert.equal(pinLogin.deviceName, 'NDE tablet');
  assert.equal(pinLogin.userName, 'Maria Lopez');
});
