import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { adminRoutes } from './routes/admin.js';
import { authRoutes } from './routes/auth.js';
import { fileRoutes, resumeScan } from './routes/files.js';
import { intakeRoutes } from './routes/intake.js';
import { jobRoutes } from './routes/jobs.js';
import { reportRoutes } from './routes/reports.js';
import { referenceRoutes } from './routes/reference.js';
import { syncRoutes } from './routes/sync.js';
import { createStorage } from './storage.js';
import { audit } from './audit.js';
import { COOKIE, clearCookie, sessionMiddleware } from './session.js';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

// Small in-memory limiter for sign-in attempts per address. Each Cloud Run
// instance keeps its own count; the per-account lockouts in the database are
// the real protection, this only slows down guessing across many accounts.
function attemptLimiter({ windowMs, max }) {
  const hits = new Map();
  return function limit(req, res, next) {
    const now = Date.now();
    const key = req.ip || 'unknown';
    const entry = hits.get(key);
    if (!entry || entry.resetAt < now) {
      hits.set(key, { count: 1, resetAt: now + windowMs });
    } else if (++entry.count > max) {
      return res.status(429).json({ error: 'Too many attempts from this device. Wait a few minutes.' });
    }
    if (hits.size > 5000) for (const [k, v] of hits) if (v.resetAt < now) hits.delete(k);
    next();
  };
}

export function createApp({ config, pool }) {
  const app = express();
  const storage = createStorage(config);
  app.disable('x-powered-by');
  // Cloud Run sits behind one Google front end, which appends the real client
  // address to X-Forwarded-For; trust exactly that one hop.
  app.set('trust proxy', 1);

  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      'Content-Security-Policy':
        "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    });
    if (config.cookieSecure) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });

  // Not /healthz: Cloud Run reserves that path and answers it itself with a 404.
  app.get('/health', async (req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({ ok: true });
    } catch {
      res.status(503).json({ ok: false });
    }
  });

  app.use(express.json({ limit: '200kb' }));

  // Requests that change something must come from our own pages: same origin,
  // and carrying a header a plain cross-site form cannot set.
  app.use((req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const origin = req.get('origin');
    if (origin) {
      let host = null;
      try { host = new URL(origin).host; } catch { /* malformed */ }
      if (host !== req.get('host')) return res.status(403).json({ error: 'Request blocked.' });
    }
    if (req.get('x-wh-request') !== '1') return res.status(403).json({ error: 'Request blocked.' });
    next();
  });

  app.use(sessionMiddleware({ config, pool }));

  // While an admin is viewing as someone else, nothing can be changed, and that
  // person's saved signature is not shown. Stopping is the one thing allowed.
  app.use((req, res, next) => {
    if (!req.viewAs) return next();
    if (req.path === '/api/view-as/stop' || req.path === '/auth/logout') {
      // back to the admin's own view; what follows is recorded under the admin's name
      const seen = req.user.displayName;
      req.user = req.viewAs.admin; req.viewAs = null;
      clearCookie(res, config, COOKIE.viewAs);
      if (req.path === '/auth/logout') return next();
      return audit(pool, req, 'admin.view_as_stopped', { entity: 'user', detail: { viewed: seen } }).then(() => res.json({ ok: true }), next);
    }
    if (req.path === '/api/sync/tick') return res.json({ ok: true, skipped: true });
    if (req.path.startsWith('/api/me/signature')) return res.status(404).end();
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(403).json({ error: `You are viewing as ${req.user.displayName}. Nothing can be changed in this mode. Press "Stop viewing" first.` });
    next();
  });

  const signInLimit = attemptLimiter({ windowMs: 10 * 60 * 1000, max: 60 });
  app.use(['/auth/password', '/auth/pin'], signInLimit);

  app.use(authRoutes({ config, pool }));
  app.use(adminRoutes({ config, pool }));
  app.use(fileRoutes({ config, pool, storage }));
  app.use(intakeRoutes({ config, pool, storage }));
  app.use(jobRoutes({ config, pool }));
  app.use(reportRoutes({ config, pool, storage }));
  app.use(referenceRoutes({ config, pool }));
  app.use(syncRoutes({ config, pool }));

  // ---- pages ----
  const noStore = (res) => res.set('Cache-Control', 'no-store');
  app.get('/', resumeScan(config), (req, res) => {
    if (!req.user) return res.redirect('/login');
    noStore(res);
    res.sendFile(path.join(publicDir, 'app.html'));
  });
  app.get('/login', (req, res) => {
    noStore(res);
    res.sendFile(path.join(publicDir, 'login.html'));
  });
  app.use(express.static(publicDir, { index: false, maxAge: config.nodeEnv === 'production' ? '5m' : 0 }));

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
  app.use((req, res) => res.status(404).type('text').send('Not found'));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err?.type === 'entity.parse.failed' || err?.type === 'entity.too.large') {
      return res.status(400).json({ error: 'That request could not be read.' });
    }
    console.error(JSON.stringify({ severity: 'ERROR', message: err?.message, stack: err?.stack, path: req.path }));
    res.status(500).json({ error: 'Something went wrong on our side. Try again.' });
  });

  return app;
}
