// Reference lists: anyone signed in can read them; admin, office and signatories keep them.
import express from 'express';
import { audit } from '../audit.js';
import { cleanReference, REFERENCE_KINDS } from '../reference.js';
import { requireSettled } from '../session.js';

const canEdit = (user) => ['admin', 'office', 'signatory'].some((r) => user.roles.includes(r));
const isId = (v) => /^\d+$/.test(String(v));

export function referenceRoutes({ pool }) {
  const router = express.Router();
  router.use('/api/reference', requireSettled);

  router.get('/api/reference', async (req, res) => {
    const { rows } = await pool.query(
      `SELECT r.id, r.kind, r.data, r.active, r.updated_at, u.display_name FROM reference_items r
       LEFT JOIN users u ON u.id = r.updated_by ORDER BY r.active DESC, r.id`);
    res.json({
      canEdit: canEdit(req.user),
      kinds: REFERENCE_KINDS,
      items: rows.map((r) => ({ id: String(r.id), kind: r.kind, data: r.data, active: r.active, updatedAt: r.updated_at, updatedBy: r.display_name })),
    });
  });

  const kindOf = (req, res) => {
    const kind = REFERENCE_KINDS.find((k) => k.id === req.params.kind);
    if (!kind) res.status(404).json({ error: 'No such list.' });
    else if (!canEdit(req.user)) res.status(403).json({ error: 'Only the office, signatories or an admin can change the reference lists.' });
    else return kind;
    return null;
  };

  router.post('/api/reference/:kind', async (req, res) => {
    const kind = kindOf(req, res);
    if (!kind) return;
    const { data, error } = cleanReference(kind, req.body?.data);
    if (error) return res.status(400).json({ error });
    const row = (await pool.query('INSERT INTO reference_items (kind, data, created_by, updated_by) VALUES ($1, $2, $3, $3) RETURNING id', [kind.id, JSON.stringify(data), req.user.id])).rows[0];
    await audit(pool, req, 'reference.added', { entity: 'reference', entityId: row.id, detail: { kind: kind.id, ...data } });
    res.status(201).json({ id: String(row.id) });
  });

  router.patch('/api/reference/:kind/:id', async (req, res) => {
    const kind = kindOf(req, res);
    if (!kind) return;
    if (!isId(req.params.id)) return res.status(404).json({ error: 'No such line.' });
    const sets = ['updated_by = $3', 'updated_at = now()'];
    const params = [req.params.id, kind.id, req.user.id];
    const detail = { kind: kind.id };
    if (req.body?.data !== undefined) {
      const { data, error } = cleanReference(kind, req.body.data);
      if (error) return res.status(400).json({ error });
      params.push(JSON.stringify(data)); sets.push(`data = $${params.length}`); Object.assign(detail, data);
    }
    if (typeof req.body?.active === 'boolean') { params.push(req.body.active); sets.push(`active = $${params.length}`); detail.active = req.body.active; }
    if (sets.length === 2) return res.status(400).json({ error: 'Nothing to change.' });
    const row = (await pool.query(`UPDATE reference_items SET ${sets.join(', ')} WHERE id = $1 AND kind = $2 RETURNING id`, params)).rows[0];
    if (!row) return res.status(404).json({ error: 'No such line.' });
    await audit(pool, req, 'reference.changed', { entity: 'reference', entityId: row.id, detail });
    res.json({ ok: true });
  });

  return router;
}
