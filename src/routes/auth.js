// Sign-in: Google, app password, and PIN on an enrolled tablet.
import express from 'express';
import { OAuth2Client } from 'google-auth-library';
import { audit } from '../audit.js';
import {
  DUMMY_HASH, hashSecret, passwordProblem, pinProblem, randomToken, signToken, verifySecret, verifyToken,
} from '../secrets.js';
import {
  COOKIE, clearCookie, issueSession, publicUser, requireUser, setCookie,
} from '../session.js';

export const PIN_MAX_FAILS = 5;
export const PASSWORD_MAX_FAILS = 10;
export const LOCK_MINUTES = 15;

function baseUrl(config, req) {
  return config.publicUrl || `${req.protocol}://${req.get('host')}`;
}

// Exchanges the code Google sends back for the signed-in person's details.
// Replaceable in tests through config.google.exchangeCode.
async function exchangeWithGoogle(config, code, redirectUri) {
  const client = new OAuth2Client(config.google.clientId, config.google.clientSecret, redirectUri);
  const { tokens } = await client.getToken(code);
  const ticket = await client.verifyIdToken({ idToken: tokens.id_token, audience: config.google.clientId });
  return ticket.getPayload();
}

export function authRoutes({ config, pool }) {
  const router = express.Router();
  const googleReady = Boolean(config.google.clientId && config.google.clientSecret);

  router.get('/auth/options', (req, res) => {
    res.json({ google: googleReady, hostedDomain: config.google.hostedDomain });
  });

  // ---- Google ----

  router.get('/auth/google', (req, res) => {
    if (!googleReady) return res.redirect('/login?error=google_off');
    const state = randomToken(18);
    setCookie(res, config, COOKIE.oauth, signToken({ s: state, exp: Date.now() + 10 * 60 * 1000 }, config.sessionSecret), 10 * 60 * 1000);
    const params = new URLSearchParams({
      client_id: config.google.clientId,
      redirect_uri: `${baseUrl(config, req)}/auth/google/callback`,
      response_type: 'code',
      scope: 'openid email profile',
      hd: config.google.hostedDomain,
      prompt: 'select_account',
      state,
    });
    res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
  });

  router.get('/auth/google/callback', async (req, res) => {
    const saved = verifyToken(req.cookies[COOKIE.oauth], config.sessionSecret);
    clearCookie(res, config, COOKIE.oauth);
    if (!googleReady || !saved || !req.query.state || saved.s !== req.query.state || !req.query.code) {
      return res.redirect('/login?error=google_failed');
    }
    let profile;
    try {
      const exchange = config.google.exchangeCode || ((code, uri) => exchangeWithGoogle(config, code, uri));
      profile = await exchange(String(req.query.code), `${baseUrl(config, req)}/auth/google/callback`);
    } catch {
      return res.redirect('/login?error=google_failed');
    }
    const email = String(profile?.email || '').toLowerCase();
    // The hd claim is checked here; the hd parameter above is only a hint to Google.
    if (!email || profile.email_verified !== true || String(profile.hd || '').toLowerCase() !== config.google.hostedDomain) {
      await audit(pool, req, 'login.google.rejected', { detail: { email, reason: 'wrong_domain' }, userId: null });
      return res.redirect('/login?error=wrong_domain');
    }

    let row = (await pool.query("SELECT * FROM users WHERE auth_type = 'google' AND lower(email) = $1", [email])).rows[0];
    if (!row && email === config.bootstrapAdminEmail) {
      const admins = await pool.query("SELECT 1 FROM users WHERE active AND 'admin' = ANY(roles) LIMIT 1");
      if (admins.rowCount === 0) {
        row = (await pool.query(
          `INSERT INTO users (display_name, auth_type, email, roles) VALUES ($1, 'google', $2, ARRAY['admin'])
           ON CONFLICT DO NOTHING RETURNING *`,
          [profile.name || email, email],
        )).rows[0];
        if (row) await audit(pool, req, 'user.bootstrap_admin', { entity: 'user', entityId: row.id, userId: row.id });
      }
    }
    if (!row || !row.active) {
      await audit(pool, req, 'login.google.rejected', { detail: { email, reason: row ? 'inactive' : 'not_added' }, userId: null });
      return res.redirect('/login?error=not_added');
    }
    await pool.query('UPDATE users SET last_login_at = now() WHERE id = $1', [row.id]);
    issueSession(res, config, row, 'full');
    await audit(pool, req, 'login.google', { userId: row.id });
    res.redirect('/');
  });

  // ---- app password ----

  router.post('/auth/password', async (req, res) => {
    const username = String(req.body?.username || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const fail = () => res.status(401).json({ error: 'That username or password is not right.' });
    if (!username || !password) return fail();

    const row = (await pool.query("SELECT * FROM users WHERE auth_type = 'local' AND lower(username) = $1", [username])).rows[0];
    if (!row || !row.active || !row.password_hash) {
      await verifySecret(password, DUMMY_HASH);
      return fail();
    }
    if (row.password_locked_until && new Date(row.password_locked_until) > new Date()) {
      return res.status(429).json({ error: `Too many tries. Wait ${LOCK_MINUTES} minutes or ask an admin to reset the password.` });
    }
    if (!(await verifySecret(password, row.password_hash))) {
      await pool.query(
        `UPDATE users SET failed_password_count = failed_password_count + 1,
           password_locked_until = CASE WHEN failed_password_count + 1 >= $2
             THEN now() + make_interval(mins => $3) ELSE password_locked_until END
         WHERE id = $1`,
        [row.id, PASSWORD_MAX_FAILS, LOCK_MINUTES],
      );
      await audit(pool, req, 'login.password.failed', { userId: row.id });
      return fail();
    }
    await pool.query(
      'UPDATE users SET failed_password_count = 0, password_locked_until = NULL, last_login_at = now() WHERE id = $1',
      [row.id],
    );
    issueSession(res, config, row, 'full');
    await audit(pool, req, 'login.password', { userId: row.id });
    res.json({ user: publicUser(row), mustChangePassword: row.must_change_password });
  });

  router.post('/auth/change-password', requireUser, async (req, res) => {
    if (req.user.authType !== 'local' || req.session.kind !== 'full') {
      return res.status(400).json({ error: 'This account does not use an app password.' });
    }
    const row = (await pool.query('SELECT * FROM users WHERE id = $1', [req.user.id])).rows[0];
    if (!(await verifySecret(String(req.body?.currentPassword || ''), row.password_hash))) {
      return res.status(400).json({ error: 'The current password is not right.' });
    }
    const next = String(req.body?.newPassword || '');
    const problem = passwordProblem(next);
    if (problem) return res.status(400).json({ error: problem });
    if (next === String(req.body?.currentPassword)) return res.status(400).json({ error: 'Choose a different password.' });
    const updated = (await pool.query(
      `UPDATE users SET password_hash = $2, must_change_password = false, session_version = session_version + 1,
         updated_at = now() WHERE id = $1 RETURNING *`,
      [row.id, await hashSecret(next)],
    )).rows[0];
    issueSession(res, config, updated, 'full');
    await audit(pool, req, 'user.password_changed', { entity: 'user', entityId: row.id });
    res.json({ ok: true });
  });

  // ---- tablet PIN ----

  // Who can sign in on this tablet. Only answers for an enrolled tablet.
  router.get('/api/tablet', async (req, res) => {
    if (!req.device) return res.json({ enrolled: false });
    await pool.query(
      "UPDATE devices SET last_seen_at = now() WHERE id = $1 AND (last_seen_at IS NULL OR last_seen_at < now() - interval '5 minutes')",
      [req.device.id],
    );
    const { rows } = await pool.query(
      'SELECT id, display_name, department FROM users WHERE active AND pin_hash IS NOT NULL ORDER BY lower(display_name)',
    );
    res.json({
      enrolled: true,
      deviceName: req.device.name,
      users: rows.map((r) => ({ id: String(r.id), displayName: r.display_name, department: r.department })),
    });
  });

  router.post('/auth/pin', async (req, res) => {
    if (!req.device) return res.status(403).json({ error: 'This device is not set up as a WH Labs tablet.' });
    const userId = String(req.body?.userId || '');
    const pin = String(req.body?.pin || '');
    const fail = () => res.status(401).json({ error: 'That PIN is not right.' });
    if (!/^\d+$/.test(userId) || !pin) return fail();

    const row = (await pool.query('SELECT * FROM users WHERE id = $1', [userId])).rows[0];
    if (!row || !row.active || !row.pin_hash) {
      await verifySecret(pin, DUMMY_HASH);
      return fail();
    }
    if (row.pin_locked_until && new Date(row.pin_locked_until) > new Date()) {
      return res.status(429).json({ error: `Too many tries. Wait ${LOCK_MINUTES} minutes or ask an admin to reset your PIN.` });
    }
    if (!(await verifySecret(pin, row.pin_hash))) {
      await pool.query(
        `UPDATE users SET failed_pin_count = failed_pin_count + 1,
           pin_locked_until = CASE WHEN failed_pin_count + 1 >= $2
             THEN now() + make_interval(mins => $3) ELSE pin_locked_until END
         WHERE id = $1`,
        [row.id, PIN_MAX_FAILS, LOCK_MINUTES],
      );
      await audit(pool, req, 'login.pin.failed', { userId: row.id });
      return fail();
    }
    await pool.query(
      'UPDATE users SET failed_pin_count = 0, pin_locked_until = NULL, last_login_at = now() WHERE id = $1',
      [row.id],
    );
    issueSession(res, config, row, 'pin', req.device.id);
    await audit(pool, req, 'login.pin', { userId: row.id });
    res.json({ user: publicUser(row), mustChangePin: row.must_change_pin });
  });

  router.post('/auth/change-pin', requireUser, async (req, res) => {
    const row = (await pool.query('SELECT * FROM users WHERE id = $1', [req.user.id])).rows[0];
    if (!row.pin_hash) return res.status(400).json({ error: 'This account has no PIN. Ask an admin to set one.' });
    if (!(await verifySecret(String(req.body?.currentPin || ''), row.pin_hash))) {
      return res.status(400).json({ error: 'The current PIN is not right.' });
    }
    const next = String(req.body?.newPin || '');
    const problem = pinProblem(next);
    if (problem) return res.status(400).json({ error: problem });
    if (next === String(req.body?.currentPin)) return res.status(400).json({ error: 'Choose a different PIN.' });
    await pool.query(
      'UPDATE users SET pin_hash = $2, must_change_pin = false, updated_at = now() WHERE id = $1',
      [row.id, await hashSecret(next)],
    );
    await audit(pool, req, 'user.pin_changed', { entity: 'user', entityId: row.id });
    res.json({ ok: true });
  });

  // ---- shared ----

  router.post('/auth/logout', async (req, res) => {
    if (req.user) await audit(pool, req, 'logout');
    clearCookie(res, config, COOKIE.session);
    res.json({ ok: true });
  });

  router.get('/api/me', (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Please sign in.' });
    res.json({ user: req.user, session: req.session, device: req.device, viewAs: req.viewAs ? { admin: req.viewAs.admin.displayName, until: req.viewAs.until } : null });
  });

  return router;
}
