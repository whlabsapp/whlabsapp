// Applies db/NNN_*.sql files in order, once each. Safe to run on every deploy.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.js';
import { createPool } from '../src/db.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export async function migrate(pool, dir = path.join(here, '..', 'db'), log = console.log) {
  await pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    filename text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`);
  const files = fs.readdirSync(dir).filter((f) => /^\d+_.*\.sql$/.test(f)).sort();
  const client = await pool.connect();
  try {
    // One migrator at a time, even if two deploys overlap.
    await client.query('SELECT pg_advisory_lock(7420251)');
    const done = new Set((await client.query('SELECT filename FROM schema_migrations')).rows.map((r) => r.filename));
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = fs.readFileSync(path.join(dir, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file]);
        await client.query('COMMIT');
        log(`applied ${file}`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file} failed: ${err.message}`);
      }
    }
    await client.query('SELECT pg_advisory_unlock(7420251)');
  } finally {
    client.release();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // The migrator only needs database settings; give SESSION_SECRET a placeholder
  // so the job does not need that secret mounted.
  const config = loadConfig({ SESSION_SECRET: 'x'.repeat(32), ...process.env });
  const pool = createPool(config.db);
  try {
    await migrate(pool);
    console.log('migrations up to date');
  } finally {
    await pool.end();
  }
}
