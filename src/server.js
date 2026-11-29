import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createPool } from './db.js';

const config = loadConfig();
const pool = createPool(config.db);
const app = createApp({ config, pool });

const server = app.listen(config.port, () => {
  console.log(JSON.stringify({ severity: 'INFO', message: `whlabsapp listening on ${config.port}` }));
});

// Cloud Run sends SIGTERM before stopping an instance.
process.on('SIGTERM', () => {
  server.close(() => pool.end().finally(() => process.exit(0)));
});
