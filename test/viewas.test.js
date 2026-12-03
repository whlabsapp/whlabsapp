import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startApp } from './helpers.js';

let ctx; let admin; let tech; let techId; let jobId;
before(async () => {
  ctx = await startApp();
  admin = await ctx.signedIn({ username: 'chris', roles: ['admin', 'office'], displayName: 'Chris' });
  tech = await ctx.signedIn({ username: 'dustin', roles: ['tech'], department: 'Metallurgical', displayName: 'Dustin' });
  techId = (await tech.get('/api/me')).json.user.id;
  jobId = (await admin.post('/api/jobs', { customer: 'ECS', materialDescription: 'bar', form: { 'hardness.HR': true } })).json.id;
});
after(async () => { await ctx.stop(); });

test('only an admin can view as someone, and never as themselves or someone turned off', async () => {
  assert.equal((await tech.post(`/api/admin/view-as/${techId}`)).status, 403);
  const me = (await admin.get('/api/me')).json;
  assert.equal(me.viewAs, null);
  assert.equal((await admin.post(`/api/admin/view-as/${me.user.id}`)).status, 400);
  assert.equal((await admin.post('/api/admin/view-as/999999')).status, 404);
});

test('viewing as a person shows what they see and refuses every change', async () => {
  assert.equal((await admin.post(`/api/admin/view-as/${techId}`)).status, 200);
  const me = (await admin.get('/api/me')).json;
  assert.equal(me.user.displayName, 'Dustin');
  assert.deepEqual(me.user.roles, ['tech']);
  assert.equal(me.viewAs.admin, 'Chris');

  // their view: no admin screens, no office actions, their own department's buttons
  assert.equal((await admin.get('/api/admin/users')).status, 403);
  assert.equal((await admin.get('/api/intakes')).status, 403);
  const job = (await admin.get(`/api/jobs/${jobId}`)).json;
  assert.equal(job.canManage, false);
  assert.equal(job.departments.find((d) => d.department === 'Metallurgical').canSet, true);

  // but nothing can be done in their name
  const refused = await admin.post(`/api/jobs/${jobId}/departments/Metallurgical`, { status: 'COMPLETE' });
  assert.equal(refused.status, 403);
  assert.match(refused.json.error, /viewing as Dustin/);
  assert.equal((await admin.post(`/api/jobs/${jobId}/notes`, { body: 'hello' })).status, 403);
  assert.equal((await admin.post(`/api/job-reports/${jobId}`, { template: 'bend-aws-d1.1' })).status, 403);
  assert.equal((await admin.download('/api/me/signature.png')).status, 404);
  assert.equal((await admin.post('/api/sync/tick')).status, 200); // the board's background refresh is skipped quietly
  assert.equal((await admin.get(`/api/jobs/${jobId}`)).json.notes.length, 0);

  // the person being viewed is not affected, and the admin's other screens come back on stopping
  assert.equal((await tech.get('/api/me')).json.viewAs, null);
  assert.equal((await admin.post('/api/view-as/stop')).status, 200);
  const back = (await admin.get('/api/me')).json;
  assert.equal(back.user.displayName, 'Chris');
  assert.equal(back.viewAs, null);
  assert.equal((await admin.get('/api/admin/users')).status, 200);

  const log = (await ctx.pool.query("SELECT a.action, u.display_name, a.detail FROM audit_log a JOIN users u ON u.id = a.user_id WHERE a.action LIKE 'admin.view_as%' ORDER BY a.id")).rows;
  assert.deepEqual(log.map((r) => [r.action, r.display_name, r.detail.viewed]), [['admin.view_as_started', 'Chris', 'Dustin'], ['admin.view_as_stopped', 'Chris', 'Dustin']]);
});

test('a View as cookie is useless to anyone but the admin it was made for', async () => {
  await admin.post(`/api/admin/view-as/${techId}`);
  const cookie = admin.cookies.get('wh_viewas');
  await admin.post('/api/view-as/stop');
  const adminId = (await admin.get('/api/me')).json.user.id;
  tech.cookies.set('wh_viewas', cookie);                     // a tech holding the admin's cookie stays themselves
  assert.equal((await tech.get('/api/me')).json.viewAs, null);
  tech.cookies.delete('wh_viewas');
  await ctx.pool.query('UPDATE users SET roles = $2 WHERE id = $1', [adminId, ['office']]); // admin role taken away
  admin.cookies.set('wh_viewas', cookie);
  assert.equal((await admin.get('/api/me')).json.user.displayName, 'Chris');
  assert.equal((await admin.get('/api/me')).json.viewAs, null);
});
