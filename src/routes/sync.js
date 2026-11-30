// Spreadsheet mirror controls (admin), the board's "sync if stale" call, and removing practice jobs.
import express from 'express';
import { audit } from '../audit.js';
import { withTransaction } from '../db.js';
import { requireAdmin, requireSettled } from '../session.js';
import { runSync, sheetsReader, syncIfStale, syncSettings } from '../sheetsync.js';

const friendly = (err) => (err.message === 'not_shared'
  ? 'The app cannot open the spreadsheet yet. Share it (Viewer) with the app account shown below, and make sure the Google Sheets API is turned on for the project.'
  : `The spreadsheet could not be read: ${err.message}`);

export function syncRoutes({ config, pool }) {
  const router = express.Router();
  const read = sheetsReader(config);

  const status = async () => {
    const s = await syncSettings(pool);
    const counts = (await pool.query(
      `SELECT count(*) FILTER (WHERE source = 'sheet' AND archived_at IS NULL)::int AS open,
              count(*) FILTER (WHERE source = 'sheet' AND archived_at IS NOT NULL)::int AS archived,
              count(*) FILTER (WHERE is_test)::int AS practice FROM jobs`)).rows[0];
    return { enabled: s.enabled, state: s.state, counts, sheetId: config.sheets.id, account: read.account ? await read.account() : '' };
  };

  router.get('/api/admin/sync', requireAdmin, async (req, res) => res.json(await status()));

  router.post('/api/admin/sync', requireAdmin, async (req, res) => {
    if (typeof req.body?.enabled !== 'boolean') return res.status(400).json({ error: 'Nothing to change.' });
    await pool.query(
      `INSERT INTO settings (key, value, updated_by) VALUES ('sync_enabled', $1::jsonb, $2)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`, [JSON.stringify(req.body.enabled), req.user.id]);
    await audit(pool, req, req.body.enabled ? 'sync.turned_on' : 'sync.turned_off', {});
    res.json(await status());
  });

  router.post('/api/admin/sync/run', requireAdmin, async (req, res) => {
    try {
      const summary = await runSync({ pool, read, full: req.body?.full === true });
      if (summary.skipped) return res.status(409).json({ error: 'A sync is already running. Try again in a minute.' });
      await audit(pool, req, req.body?.full ? 'sync.full_import' : 'sync.run', { detail: summary });
      res.json({ summary, ...(await status()) });
    } catch (err) {
      res.status(502).json({ error: friendly(err) });
    }
  });

  // Any signed-in person's board asks for this; it does nothing unless the mirror is on and stale.
  router.post('/api/sync/tick', requireSettled, async (req, res) => {
    try { res.json(await syncIfStale({ pool, read })); } catch { res.json({ ran: false, failed: true }); }
  });

  // Practice (TEST) jobs can be removed for good once they are no longer wanted.
  router.delete('/api/admin/practice-jobs', requireAdmin, async (req, res) => {
    if (req.body?.confirm !== 'DELETE') return res.status(400).json({ error: 'Type DELETE to confirm.' });
    const removed = await withTransaction(pool, async (db) => {
      const ids = (await db.query('SELECT id FROM jobs WHERE is_test FOR UPDATE')).rows.map((r) => r.id);
      if (!ids.length) return 0;
      for (const table of ['job_files', 'job_notes', 'job_operations', 'job_departments', 'job_tests']) await db.query(`DELETE FROM ${table} WHERE job_id = ANY($1::bigint[])`, [ids]);
      await db.query('DELETE FROM jobs WHERE id = ANY($1::bigint[])', [ids]);
      // practice numbering starts over
      await db.query("DELETE FROM counters WHERE key = 'report-test' OR key = 'letter-test' OR key LIKE 'lab-test:%'");
      await audit(db, req, 'practice_jobs.deleted', { detail: { jobs: ids.length } });
      return ids.length;
    });
    res.json({ removed });
  });

  return router;
}
