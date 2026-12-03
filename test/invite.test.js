import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { buildMessage } from '../src/mail.js';
import { startApp } from './helpers.js';

const outbox = [];
let ctx; let admin; let tech;
before(async () => {
  ctx = await startApp({ mailSend: async (m) => { outbox.push(m); } });
  admin = await ctx.signedIn({ username: 'chris', roles: ['admin'], displayName: 'Orders Whlabs' });
  tech = await ctx.signedIn({ username: 'dustin', roles: ['tech'], displayName: 'Dustin' });
});
after(async () => { await ctx.stop(); });

test('adding a Google person can email them an invitation; it carries no secret', async () => {
  const r = await admin.post('/api/admin/users', { displayName: 'Jared Janik', authType: 'google', email: 'jared@whlabs.com', roles: ['tech'], department: 'Mechanical', withPin: false, invite: true });
  assert.equal(r.status, 201);
  assert.deepEqual(r.json.invite, { sent: true });
  assert.equal(r.json.user.inviteCount, 1);
  assert.ok(r.json.user.invitedAt);
  assert.equal(outbox.length, 1);
  const m = outbox[0];
  assert.equal(m.to, 'jared@whlabs.com');
  assert.equal(m.fromName, 'W.H. Laboratories');
  assert.match(m.subject, /added to the W\.H\. Laboratories app/);
  assert.match(m.text, /^Hi Jared,/);
  assert.match(m.text, /Orders Whlabs has added you/);
  assert.match(m.text, /Open it here: http:\/\/127\.0\.0\.1:\d+\n/);
  assert.match(m.text, /use your jared@whlabs\.com account/);
  assert.match(m.text, /Your access: tech · Mechanical\./);
  assert.doesNotMatch(m.text, /password is|PIN|token|\?/i);

  // without the tick box nothing is sent
  const quiet = await admin.post('/api/admin/users', { displayName: 'Ryan T', authType: 'google', email: 'ryan@whlabs.com', roles: ['office'], withPin: false });
  assert.equal(quiet.json.invite, null);
  assert.equal(outbox.length, 1);
});

test('an invitation can be sent again, but not twice within a minute, and only by an admin', async () => {
  const users = (await admin.get('/api/admin/users')).json.users;
  const jared = users.find((u) => u.email === 'jared@whlabs.com');
  const ryan = users.find((u) => u.email === 'ryan@whlabs.com');
  const dustin = users.find((u) => u.username === 'dustin');
  assert.equal((await tech.post(`/api/admin/users/${ryan.id}/invite`)).status, 403);
  assert.equal((await admin.post('/api/admin/users/999999/invite')).status, 404);
  assert.match((await admin.post(`/api/admin/users/${dustin.id}/invite`)).json.error, /no address/);

  assert.deepEqual([(await admin.post(`/api/admin/users/${ryan.id}/invite`)).json.sent, outbox.length], [true, 2]);
  assert.equal((await admin.post(`/api/admin/users/${jared.id}/invite`)).status, 429);
  await ctx.pool.query("UPDATE users SET invited_at = now() - interval '2 minutes' WHERE id = $1", [jared.id]);
  const again = (await admin.post(`/api/admin/users/${jared.id}/invite`)).json;
  assert.equal(again.sent, true);
  assert.equal(again.user.inviteCount, 2);
  assert.equal(outbox.length, 3);

  await admin.patch(`/api/admin/users/${ryan.id}`, { active: false });
  await ctx.pool.query('UPDATE users SET invited_at = NULL WHERE id = $1', [ryan.id]);
  assert.match((await admin.post(`/api/admin/users/${ryan.id}/invite`)).json.error, /turned off/);

  const log = (await ctx.pool.query("SELECT action FROM audit_log WHERE action LIKE 'user.invite%' ORDER BY id")).rows.map((r) => r.action);
  assert.deepEqual(log, ['user.invited', 'user.invited', 'user.invite_resent']);
});

test('when email cannot be sent, the admin is told why and given the wording, and nothing is marked as invited', async () => {
  const real = ctx.config.mail.send;
  ctx.config.mail.send = async () => { throw new Error('Email is not set up yet: Google Workspace has not authorised the app to send mail as orders@whlabs.com.'); };
  const r = await admin.post('/api/admin/users', { displayName: 'Crystal A', authType: 'google', email: 'crystal@whlabs.com', roles: ['office'], withPin: false, invite: true });
  ctx.config.mail.send = real;
  assert.equal(r.status, 201); // the person is still added
  assert.equal(r.json.invite.sent, false);
  assert.match(r.json.invite.reason, /not set up yet/);
  assert.match(r.json.invite.message.text, /Hi Crystal,/);
  assert.equal(r.json.user.invitedAt, null);
});

test('mail headers cannot be forged through a name or subject', () => {
  const raw = buildMessage({ from: 'orders@whlabs.com', fromName: 'W.H. "Labs"\r\nBcc: x@evil.test', to: 'a@whlabs.com\r\nBcc: y@evil.test', subject: 'Hello\r\nBcc: z@evil.test — ✓', text: 'Line one\nLine two' });
  const [head, body] = raw.split('\r\n\r\n');
  assert.equal(head.split('\r\n').filter((l) => /^Bcc:/i.test(l)).length, 0);
  assert.match(head, /^Subject: =\?UTF-8\?B\?/m);
  assert.equal(Buffer.from(body, 'base64').toString(), 'Line one\r\nLine two');
});
