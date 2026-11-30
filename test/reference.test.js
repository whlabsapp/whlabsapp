import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startApp } from './helpers.js';

let ctx; let office; let tech;
before(async () => {
  ctx = await startApp();
  office = await ctx.signedIn({ username: 'crystal', roles: ['office'], displayName: 'Crystal' });
  tech = await ctx.signedIn({ username: 'dustin', roles: ['tech'], department: 'Metallurgical' });
});
after(async () => { await ctx.stop(); });

test('reference lists start with what the lab reports already cite; anyone signed in can read them', async () => {
  assert.equal((await ctx.browser().get('/api/reference')).status, 401);
  const d = (await tech.get('/api/reference')).json;
  assert.equal(d.canEdit, false);
  assert.deepEqual(d.kinds.map((k) => k.id), ['equipment', 'consumable', 'instruction', 'certification']);
  assert.ok(d.items.some((i) => i.kind === 'equipment' && i.data.serial === 'FRT10109'));
  assert.ok(d.items.some((i) => i.kind === 'instruction' && i.data.code === 'LP 201' && i.data.revision === 'H'));
});

test('the office keeps the lists: add, correct, retire', async () => {
  const good = { name: 'Vickers hardness tester', model: 'Wilson VH1202', serial: 'VH-221', department: 'Metallurgical', calibrationDue: '2027-03-15', extra: 'dropped' };
  assert.equal((await tech.post('/api/reference/equipment', { data: good })).status, 403);
  assert.equal((await office.post('/api/reference/gadgets', { data: good })).status, 404);
  assert.equal((await office.post('/api/reference/equipment', { data: { model: 'x' } })).status, 400);
  assert.equal((await office.post('/api/reference/equipment', { data: { ...good, calibrationDue: '3/15/27' } })).status, 400);
  assert.equal((await office.post('/api/reference/equipment', { data: { ...good, department: 'Plumbing' } })).status, 400);
  const made = await office.post('/api/reference/equipment', { data: good });
  assert.equal(made.status, 201);

  assert.equal((await office.patch(`/api/reference/consumable/${made.json.id}`, { active: false })).status, 404); // wrong list
  assert.equal((await office.patch(`/api/reference/equipment/${made.json.id}`, {})).status, 400);
  assert.equal((await office.patch(`/api/reference/equipment/${made.json.id}`, { data: { ...good, calibrationDue: '2028-03-15' } })).status, 200);
  assert.equal((await office.patch(`/api/reference/equipment/${made.json.id}`, { active: false })).status, 200);

  const item = (await tech.get('/api/reference')).json.items.find((i) => i.id === made.json.id);
  assert.deepEqual(item.data, { name: 'Vickers hardness tester', model: 'Wilson VH1202', serial: 'VH-221', department: 'Metallurgical', calibrationDue: '2028-03-15' });
  assert.equal(item.active, false);
  assert.equal(item.updatedBy, 'Crystal');
  const { rows } = await ctx.pool.query("SELECT action FROM audit_log WHERE entity = 'reference' ORDER BY id");
  assert.deepEqual(rows.map((r) => r.action), ['reference.added', 'reference.changed', 'reference.changed']);
});
